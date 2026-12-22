/**
 * Pure-silver account of a wholesale party (shopkeeper / line member), kept apart from the
 * money ledger (invoices + payments). Every change runs inside a transaction with the party row
 * locked, so balances are never computed from a stale read and never go below zero.
 */
import { eq, sql } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../config/db.js';
import { SILVER_DEBITS, silverLedger, wholesaleParties, type SilverEntryType } from '../models/schema.js';
import { badRequest, notFound } from '../utils/errors.js';
import { fromPureUnits, toPureUnits, valueOfPure } from '../utils/silver.js';
import { fromPaise, toPaise } from '../utils/money.js';

/** Entries that move silver without a rupee figure of their own (valued at the day's rate). */
const UNPRICED_TYPES = new Set<SilverEntryType>(['purchase', 'issue', 'product_return']);

/** Silver rate in force on a date (the earliest rate if the date is before every rate). */
async function silverRateFor(db: DbOrTx, date: Date): Promise<string | null> {
  const r = await db.execute<{ rate: string }>(sql`
    SELECT silver_rate_per_gram::text AS rate FROM gold_rates
    ORDER BY (effective_date <= ${date.toISOString()}) DESC,
             CASE WHEN effective_date <= ${date.toISOString()} THEN effective_date END DESC NULLS LAST,
             effective_date ASC, id DESC
    LIMIT 1
  `);
  return r.rows[0]?.rate ?? null;
}

/** Credits within this much of the balance clear it exactly (cash conversions leave 0.1 mg dust). */
const DUST = 10n; // 0.0010 g

export interface SilverBalance {
  debit: bigint; // pure grams owed (0.1 mg units)
  credit: bigint; // pure grams paid back
  outstanding: bigint;
}

export async function silverBalance(db: DbOrTx, partyId: number): Promise<SilverBalance> {
  const r = await db.execute<{ debit: string; credit: string }>(sql`
    SELECT COALESCE(sum(pure_weight) FILTER (WHERE entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS debit,
           COALESCE(sum(pure_weight) FILTER (WHERE entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS credit
    FROM silver_ledger WHERE party_id = ${partyId}
  `);
  const debit = toPureUnits(r.rows[0].debit);
  const credit = toPureUnits(r.rows[0].credit);
  return { debit, credit, outstanding: debit - credit };
}

/** The parent bill of a bill (itself when it is a parent). */
export async function rootBillId(db: DbOrTx, invoiceId: number): Promise<number> {
  const r = await db.execute<{ root: number }>(sql`SELECT COALESCE(parent_invoice_id, id) AS root FROM invoices WHERE id = ${invoiceId}`);
  if (!r.rows[0]) throw notFound('Bill');
  return Number(r.rows[0].root);
}

/** SQL filter for the ledger rows of a parent bill and all its child bills. */
export const billGroupFilter = (rootId: number) =>
  sql`invoice_id IN (SELECT id FROM invoices WHERE id = ${rootId} OR parent_invoice_id = ${rootId})`;

export interface BillGroupBalance extends SilverBalance {
  amountDebit: bigint; // rupees (paise) billed
  amountCredit: bigint; // rupees (paise) paid, incl. the value of silver / products returned
  amountOutstanding: bigint;
}

/**
 * Both balances of a parent bill with its child bills: pure silver (0.1 mg units) and rupees (paise).
 * Pass any bill of the group; the parent is found first.
 */
export async function billBalance(db: DbOrTx, invoiceId: number): Promise<BillGroupBalance> {
  const root = await rootBillId(db, invoiceId);
  const r = await db.execute<{ debit: string; credit: string; adebit: string; acredit: string }>(sql`
    SELECT COALESCE(sum(pure_weight) FILTER (WHERE entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS debit,
           COALESCE(sum(pure_weight) FILTER (WHERE entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS credit,
           COALESCE(sum(amount) FILTER (WHERE entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS adebit,
           COALESCE(sum(amount) FILTER (WHERE entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS acredit
    FROM silver_ledger WHERE ${billGroupFilter(root)}
  `);
  const debit = toPureUnits(r.rows[0].debit);
  const credit = toPureUnits(r.rows[0].credit);
  const amountDebit = toPaise(r.rows[0].adebit);
  const amountCredit = toPaise(r.rows[0].acredit);
  return { debit, credit, outstanding: debit - credit, amountDebit, amountCredit, amountOutstanding: amountDebit - amountCredit };
}

/** Receipt number prefixes: PR = payment receipt, SR = silver return receipt, ADJ = adjustment. */
const RECEIPT_PREFIX: Partial<Record<SilverEntryType, string>> = {
  cash: 'PR',
  return: 'SR',
  adjust_add: 'ADJ',
  adjust_less: 'ADJ',
};

/** Locks the party row for the rest of the transaction (serialises balance changes). */
export async function lockParty(tx: Tx, partyId: number) {
  const r = await tx.execute<{ id: number; name: string; party_type: string; is_active: boolean }>(
    sql`SELECT id, name, party_type, is_active FROM wholesale_parties WHERE id = ${partyId} FOR UPDATE`,
  );
  if (!r.rows[0]) throw notFound('Party');
  return r.rows[0];
}

export interface SilverEntryInput {
  partyId: number;
  type: SilverEntryType;
  date?: Date;
  grossWeight?: string | null;
  touch?: string | null;
  amount?: string | null;
  silverRate?: string | null;
  pure: bigint;
  distributionId?: number | null;
  invoiceId?: number | null;
  pieces?: number | null;
  notes?: string | null;
  clientRef?: string | null;
  userId: number;
}

/**
 * Adds one ledger entry. The caller must hold the party lock (lockParty).
 * A credit may not take the balance below zero; a credit within 0.001 g of the balance clears it exactly.
 * With a clientRef, repeating the same request returns the first entry instead of adding it again.
 */
export async function addSilverEntry(tx: Tx, e: SilverEntryInput) {
  // Only an adjustment may carry rupees alone (pure 0 g); every other entry moves pure silver.
  const rupeeOnlyAdjust = (e.type === 'adjust_add' || e.type === 'adjust_less') && e.pure === 0n && toPaise(e.amount ?? '0') > 0n;
  if (e.pure <= 0n && !rupeeOnlyAdjust) throw badRequest('invalid_weight', 'The pure silver weight must be greater than zero');
  if (e.clientRef) {
    const [dup] = await tx.select().from(silverLedger).where(eq(silverLedger.clientRef, e.clientRef));
    if (dup) {
      if (dup.partyId !== e.partyId) throw badRequest('duplicate_request', 'This request was already used for another account');
      return { entry: dup, duplicate: true };
    }
  }
  let pure = e.pure;
  if (!SILVER_DEBITS.includes(e.type) && !rupeeOnlyAdjust) {
    // A credit against a bill may not exceed that bill's balance (nor the account's).
    const account = (await silverBalance(tx, e.partyId)).outstanding;
    const bill = e.invoiceId ? (await billBalance(tx, e.invoiceId)).outstanding : account;
    const outstanding = bill < account ? bill : account;
    if (pure > outstanding + DUST) {
      throw badRequest(
        'exceeds_outstanding',
        `This credits ${fromPureUnits(pure)} g of pure silver but only ${fromPureUnits(outstanding > 0n ? outstanding : 0n)} g is outstanding`,
        { outstanding: fromPureUnits(outstanding), requested: fromPureUnits(pure) },
      );
    }
    if (pure > outstanding) pure = outstanding; // clears the last fraction of a milligram
    if (pure <= 0n) throw badRequest('nothing_outstanding', 'There is no pure silver outstanding for this account');
  }
  // Silver given / issued on a distribution / products returned carry no rupees of their own:
  // value them at that day's silver rate, so the rupee balance moves with the silver
  // (otherwise cash paid against silver given shows as money owed to the party).
  let amount = e.amount ?? null;
  let silverRate = e.silverRate ?? null;
  if (amount === null && UNPRICED_TYPES.has(e.type)) {
    const rate = await silverRateFor(tx, e.date ?? new Date());
    if (rate && Number(rate) > 0) {
      amount = fromPaise(valueOfPure(pure, rate));
      silverRate = rate;
    }
  }
  // Payments, silver returns and adjustments each get their own receipt number.
  const prefix = RECEIPT_PREFIX[e.type];
  let receiptNumber: string | null = null;
  if (prefix) {
    const seq = await tx.execute<{ n: string }>(sql.raw(`SELECT nextval('silver_receipt_seq')::text AS n`));
    receiptNumber = `SMJ-${prefix}-${(e.date ?? new Date()).getFullYear()}-${String(Number(seq.rows[0].n)).padStart(5, '0')}`;
  }
  const [entry] = await tx
    .insert(silverLedger)
    .values({
      receiptNumber,
      partyId: e.partyId,
      entryType: e.type,
      entryDate: e.date ?? new Date(),
      grossWeight: e.grossWeight ?? null,
      touch: e.touch ?? null,
      amount,
      silverRate,
      pureWeight: fromPureUnits(pure),
      distributionId: e.distributionId ?? null,
      invoiceId: e.invoiceId ?? null,
      pieces: e.pieces ?? null,
      notes: e.notes ?? null,
      clientRef: e.clientRef ?? null,
      createdBy: e.userId,
    })
    .returning();
  await tx.update(wholesaleParties).set({ updatedAt: new Date() }).where(eq(wholesaleParties.id, e.partyId));
  return { entry, duplicate: false };
}
