import type { Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DbOrTx } from '../config/db.js';
import { parseBody, parseId, parseQuery, v } from '../middleware/validate.js';
import { SILVER_DEBITS, wholesaleSettlements } from '../models/schema.js';
import { addSilverEntry, billBalance, billGroupFilter, lockParty, rootBillId, silverBalance } from '../services/silverService.js';
import { getInvoiceDetail, rawSilverInward, returnableProducts, silverRateOn } from '../services/invoiceService.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { fromMilligrams, fromPaise, toMilligrams, toPaise } from '../utils/money.js';
import { explainCash, explainGross, fromPureUnits, pureFromCash, pureFromGross, toPureUnits, valueOfPure } from '../utils/silver.js';

const weight = v.decimal(3, { positive: true, max: 10_000_000 }); // grams
const touch = v.decimal(2, { positive: true, max: 100 });
/** Rs per gram, up to 5 decimals (a per-kg rate / 1000, e.g. 178.575). */
const silverRate = v.decimal(5, { positive: true, max: 1_000_000 });
/** Optional: the silver bill this payment / return is for (its balance is checked and reduced). */
const billId = z.coerce.number().int().positive().optional().nullable();

/**
 * One silver account entry. Silver given / returned: gross weight + touch -> pure weight.
 * Cash towards silver: amount + the rate used that day -> pure weight (the rate is stored).
 */
const entrySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('purchase'), gross_weight: weight, touch, date: v.dateTime, notes: v.optionalText(1000), client_ref: v.optionalText(64) }),
  // Silver returned: valued at the rate given, else the rate set for the return date.
  z.object({ type: z.literal('return'), gross_weight: weight, touch, silver_rate: silverRate.optional(), invoice_id: billId, date: v.dateTime, notes: v.optionalText(1000), client_ref: v.optionalText(64) }),
  z.object({
    type: z.literal('cash'),
    amount: v.decimal(2, { positive: true, max: 1_000_000_000 }),
    silver_rate: silverRate,
    invoice_id: billId,
    date: v.dateTime,
    notes: v.optionalText(1000),
    client_ref: v.optionalText(64),
  }),
]);

const DEBIT_TYPES = new Set<string>(SILVER_DEBITS);

type LedgerRow = Record<string, unknown> & {
  id: number;
  entry_type: string;
  pure_weight: string;
  gross_weight: string | null;
  touch: string | null;
  amount: string | null;
  silver_rate: string | null;
};

/** The working shown next to an entry, so staff can check every figure. */
function workingOf(row: LedgerRow, pure: bigint) {
  switch (row.entry_type) {
    case 'cash':
      return explainCash(String(row.amount), String(row.silver_rate), pure);
    case 'bill':
      // Older bills carried a rupee balance (amount ÷ rate); silver bills carry the lines' pure weight.
      return row.gross_weight
        ? `${fromMilligrams(toMilligrams(String(row.gross_weight)))} g → ${fromPureUnits(pure)} g pure`
        : explainCash(String(row.amount), String(row.silver_rate), pure);
    case 'adjust_add':
      return `+ ${fromPureUnits(pure)} g`;
    case 'adjust_less':
      return `− ${fromPureUnits(pure)} g`;
    default:
      return explainGross(String(row.gross_weight), String(row.touch), pure);
  }
}

/**
 * Ledger rows (oldest first) with the working and a running balance.
 * `where` picks the rows: a whole account (party) or a single bill.
 */
async function ledgerRows(where: ReturnType<typeof sql>, db: DbOrTx = getDb()) {
  const r = await db.execute<LedgerRow>(sql`
    SELECT l.id, l.entry_type, l.entry_date, l.receipt_number, l.gross_weight, l.touch, l.amount, l.silver_rate,
           l.pure_weight, l.pieces, l.distribution_id, l.invoice_id, i.invoice_number, l.notes, l.created_at,
           u.name AS created_by_name
    FROM silver_ledger l
    LEFT JOIN users u ON u.id = l.created_by
    LEFT JOIN invoices i ON i.id = l.invoice_id
    WHERE ${where}
    ORDER BY l.entry_date, l.id
  `);
  let running = 0n;
  let amountRunning = 0n;
  return r.rows.map((row) => {
    const pure = toPureUnits(row.pure_weight);
    const debit = DEBIT_TYPES.has(row.entry_type);
    running += debit ? pure : -pure;
    // Rupee balance alongside: billed amounts in, cash and the value of returned silver out.
    amountRunning += (debit ? 1n : -1n) * toPaise(row.amount ?? '0');
    return {
      ...row,
      direction: debit ? 'debit' : 'credit',
      working: workingOf(row, pure),
      balance_after: fromPureUnits(running),
      amount_balance_after: fromPaise(amountRunning),
    };
  });
}

/** Totals for the account: pure (owed / paid / outstanding) and physical weight given / received. */
async function accountSummary(partyId: number) {
  const db = getDb();
  const bal = await silverBalance(db, partyId);
  const phys = await db.execute<{ gross_given: string; gross_received: string; cash_total: string; cash_pure: string; return_pure: string; product_return_pure: string; amount_outstanding: string }>(sql`
    SELECT COALESCE(sum(gross_weight) FILTER (WHERE entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS gross_given,
           COALESCE(sum(gross_weight) FILTER (WHERE entry_type IN ('return', 'product_return')), 0)::text AS gross_received,
           COALESCE(sum(amount) FILTER (WHERE entry_type = 'cash'), 0)::text AS cash_total,
           COALESCE(sum(pure_weight) FILTER (WHERE entry_type = 'cash'), 0)::text AS cash_pure,
           COALESCE(sum(pure_weight) FILTER (WHERE entry_type = 'return'), 0)::text AS return_pure,
           COALESCE(sum(pure_weight) FILTER (WHERE entry_type = 'product_return'), 0)::text AS product_return_pure,
           -- Rupees: billed in, cash and the value of returned silver / products out (silver bills).
           (COALESCE(sum(amount) FILTER (WHERE entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)
             - COALESCE(sum(amount) FILTER (WHERE entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0))::text AS amount_outstanding
    FROM silver_ledger WHERE party_id = ${partyId}
  `);
  const p = phys.rows[0];
  return {
    pure_debit: fromPureUnits(bal.debit),
    pure_credit: fromPureUnits(bal.credit),
    pure_outstanding: fromPureUnits(bal.outstanding),
    gross_given: fromMilligrams(toMilligrams(p.gross_given)),
    gross_received: fromMilligrams(toMilligrams(p.gross_received)),
    cash_total: p.cash_total,
    cash_pure: fromPureUnits(toPureUnits(p.cash_pure)),
    return_pure: fromPureUnits(toPureUnits(p.return_pure)),
    product_return_pure: fromPureUnits(toPureUnits(p.product_return_pure)),
    amount_outstanding: fromPaise(toPaise(p.amount_outstanding)),
  };
}

export async function getSilverAccount(req: Request, res: Response) {
  const id = parseId(req);
  const party = await getDb().execute(sql`SELECT id FROM wholesale_parties WHERE id = ${id}`);
  if (!party.rows[0]) throw notFound('Party');
  res.json({ data: { summary: await accountSummary(id), entries: await ledgerRows(sql`l.party_id = ${id}`) } });
}

export async function addSilver(req: Request, res: Response) {
  const id = parseId(req);
  const body = parseBody(entrySchema, req);
  // Giving silver adds to what the party owes, so it is for admins; receiving silver / cash is open to staff.
  if (body.type === 'purchase' && req.user!.role !== 'admin') throw forbidden('Only an administrator can give silver on account');
  const result = await getDb().transaction(async (tx) => {
    const party = await lockParty(tx, id);
    if (body.type === 'purchase' && !party.is_active) throw badRequest('party_inactive', 'This wholesale party is inactive');
    const pure = body.type === 'cash' ? pureFromCash(body.amount, body.silver_rate) : pureFromGross(body.gross_weight, body.touch);
    const invoiceId = body.type !== 'purchase' && body.invoice_id ? body.invoice_id : null;
    const bill = invoiceId ? await assertSilverBill(tx, invoiceId, id) : null;
    const date = body.date ?? new Date();
    // Silver returned: value = pure x the rate given (else the rate set for the return date).
    const returnRate = body.type === 'return' ? await rateForReturn(tx, body.silver_rate, date) : null;
    const result = await addSilverEntry(tx, {
      partyId: id,
      invoiceId,
      type: body.type,
      date,
      grossWeight: body.type === 'cash' ? null : body.gross_weight,
      touch: body.type === 'cash' ? null : body.touch,
      amount: body.type === 'cash' ? body.amount : returnRate ? fromPaise(valueOfPure(pure, returnRate)) : null,
      silverRate: body.type === 'cash' ? body.silver_rate : returnRate,
      pure,
      notes: body.notes ?? null,
      clientRef: body.client_ref ?? null,
      userId: req.user!.id,
    });
    // The returned silver physically comes into the shop: Stock Inward (once, not on a repeated request).
    if (body.type === 'return' && !result.duplicate) {
      await rawSilverInward(tx, body.gross_weight, id, bill && invoiceId ? { id: invoiceId, invoiceNumber: bill.invoice_number } : null, req.user!.id, date);
    }
    return result;
  });
  res.status(result.duplicate ? 200 : 201).json({ data: { entry: result.entry, duplicate: result.duplicate, summary: await accountSummary(id) } });
}

/** Rate for a silver return: the one entered, else the rate set for the return date. */
async function rateForReturn(db: DbOrTx, given: string | undefined, date: Date) {
  const rate = given ?? (await silverRateOn(db, date));
  if (!rate || !(Number(rate) > 0)) throw badRequest('no_silver_rate', 'Enter the silver rate for this return');
  return rate;
}

/** GET /gold-rates/on?date= — the rates that applied on a date (for valuing a return). */
export async function rateOnDate(req: Request, res: Response) {
  const { date } = parseQuery(z.object({ date: z.coerce.date().optional() }), req);
  const rate = await silverRateOn(getDb(), date ?? new Date());
  res.json({ data: { silverRatePerGram: rate } });
}

/* ------------------------------------------------------- Silver bills --- */

/** The bill must be a silver bill (it opened a pure-silver balance) of this party. */
async function assertSilverBill(db: DbOrTx, invoiceId: number, partyId?: number) {
  const r = await db.execute<{ party_id: number; invoice_number: string; bill_day: string }>(sql`
    SELECT l.party_id, i.invoice_number, ((l.entry_date AT TIME ZONE 'Asia/Kolkata')::date)::text AS bill_day
    FROM silver_ledger l JOIN invoices i ON i.id = l.invoice_id
    WHERE l.invoice_id = ${invoiceId} AND l.entry_type = 'bill'
    LIMIT 1
  `);
  const bill = r.rows[0];
  if (!bill) throw badRequest('not_silver_bill', 'This bill has no pure-silver balance');
  if (partyId !== undefined && bill.party_id !== partyId) throw badRequest('wrong_bill', 'This bill belongs to another account');
  return bill;
}

/**
 * Both balances of a parent bill with its child bills, and how they are made up:
 *   pure  = original + taken later + adjustments(+) − cash ÷ rate − silver returned − products returned − adjustments(−)
 *   ₹     = original + taken later + adjustments(+) − cash − value of silver / products returned − adjustments(−)
 */
async function billSummary(invoiceId: number, db: DbOrTx = getDb()) {
  const root = await rootBillId(db, invoiceId);
  const r = await db.execute<Record<string, string>>(sql`
    SELECT COALESCE(sum(pure_weight)  FILTER (WHERE entry_type = 'bill' AND invoice_id = ${root}), 0)::text AS original_pure,
           COALESCE(sum(gross_weight) FILTER (WHERE entry_type = 'bill' AND invoice_id = ${root}), 0)::text AS original_gross,
           COALESCE(sum(amount)       FILTER (WHERE entry_type = 'bill' AND invoice_id = ${root}), 0)::text AS original_amount,
           COALESCE(sum(pure_weight)  FILTER (WHERE entry_type = 'bill' AND invoice_id <> ${root}), 0)::text AS taken_pure,
           COALESCE(sum(gross_weight) FILTER (WHERE entry_type = 'bill' AND invoice_id <> ${root}), 0)::text AS taken_gross,
           COALESCE(sum(amount)       FILTER (WHERE entry_type = 'bill' AND invoice_id <> ${root}), 0)::text AS taken_amount,
           COALESCE(sum(pure_weight)  FILTER (WHERE entry_type = 'adjust_add'), 0)::text AS adjust_add,
           COALESCE(sum(amount)       FILTER (WHERE entry_type = 'adjust_add'), 0)::text AS adjust_add_amount,
           COALESCE(sum(pure_weight)  FILTER (WHERE entry_type = 'adjust_less'), 0)::text AS adjust_less,
           COALESCE(sum(amount)       FILTER (WHERE entry_type = 'adjust_less'), 0)::text AS adjust_less_amount,
           COALESCE(sum(pure_weight)  FILTER (WHERE entry_type = 'cash'), 0)::text AS cash_pure,
           COALESCE(sum(amount)       FILTER (WHERE entry_type = 'cash'), 0)::text AS cash_total,
           COALESCE(sum(pure_weight)  FILTER (WHERE entry_type = 'return'), 0)::text AS return_pure,
           COALESCE(sum(gross_weight) FILTER (WHERE entry_type = 'return'), 0)::text AS return_gross,
           COALESCE(sum(amount)       FILTER (WHERE entry_type = 'return'), 0)::text AS return_value,
           COALESCE(sum(pure_weight)  FILTER (WHERE entry_type = 'product_return'), 0)::text AS product_return_pure,
           COALESCE(sum(gross_weight) FILTER (WHERE entry_type = 'product_return'), 0)::text AS product_return_gross,
           COALESCE(sum(amount)       FILTER (WHERE entry_type = 'product_return'), 0)::text AS product_return_value
    FROM silver_ledger WHERE ${billGroupFilter(root)}
  `);
  const s = r.rows[0];
  const bal = await billBalance(db, root);
  const p = (v: string) => fromPureUnits(toPureUnits(v));
  const g = (v: string) => fromMilligrams(toMilligrams(v));
  const m = (v: string) => fromPaise(toPaise(v));
  return {
    root_id: root,
    original_pure: p(s.original_pure),
    original_gross: g(s.original_gross),
    original_amount: m(s.original_amount),
    taken_pure: p(s.taken_pure),
    taken_gross: g(s.taken_gross),
    taken_amount: m(s.taken_amount),
    adjust_add: p(s.adjust_add),
    adjust_add_amount: m(s.adjust_add_amount),
    adjust_less: p(s.adjust_less),
    adjust_less_amount: m(s.adjust_less_amount),
    cash_pure: p(s.cash_pure),
    cash_total: m(s.cash_total),
    return_pure: p(s.return_pure),
    return_gross: g(s.return_gross),
    return_value: m(s.return_value),
    product_return_pure: p(s.product_return_pure),
    product_return_gross: g(s.product_return_gross),
    product_return_value: m(s.product_return_value),
    pure_credit: fromPureUnits(bal.credit),
    pure_outstanding: fromPureUnits(bal.outstanding),
    amount_outstanding: fromPaise(bal.amountOutstanding),
  };
}

/** Child bills of a parent, each with what was taken (section A) and returned (section B). */
async function childBills(root: number, db: DbOrTx = getDb()) {
  const r = await db.execute(sql`
    SELECT i.id, i.invoice_number, i.invoice_date, i.total_weight, i.grand_total,
           COALESCE(sum(l.pure_weight) FILTER (WHERE l.entry_type = 'bill'), 0) AS taken_pure,
           COALESCE(sum(l.pure_weight) FILTER (WHERE l.entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) AS returned_pure,
           COALESCE(sum(l.amount) FILTER (WHERE l.entry_type = 'cash'), 0) AS cash,
           COALESCE(sum(l.gross_weight) FILTER (WHERE l.entry_type IN ('return', 'product_return')), 0) AS returned_gross
    FROM invoices i LEFT JOIN silver_ledger l ON l.invoice_id = i.id
    WHERE i.parent_invoice_id = ${root}
    GROUP BY i.id
    ORDER BY i.invoice_date, i.id
  `);
  return r.rows;
}

/**
 * A parent silver bill with all its child bills: the original bill (never edited), both balances,
 * every entry of the group (oldest first, running balance) and the child bills. Opening a child bill
 * shows its parent's account.
 */
export async function getBillAccount(req: Request, res: Response) {
  const id = parseId(req);
  const db = getDb();
  const root = await rootBillId(db, id);
  await assertSilverBill(db, root);
  res.json({
    data: {
      invoice: await getInvoiceDetail(db, root),
      summary: await billSummary(root),
      children: await childBills(root),
      // Pieces billed on this bill group and how many can still come back.
      returnable: await returnableProducts(db, root),
      entries: await ledgerRows(sql`l.invoice_id IN (SELECT id FROM invoices WHERE id = ${root} OR parent_invoice_id = ${root})`),
    },
  });
}

const billEntrySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('cash'),
    amount: v.decimal(2, { positive: true, max: 1_000_000_000 }),
    silver_rate: silverRate,
    date: v.dateTime,
    notes: v.optionalText(1000),
    client_ref: v.optionalText(64),
  }),
  z.object({ type: z.literal('return'), gross_weight: weight, touch, silver_rate: silverRate.optional(), date: v.dateTime, notes: v.optionalText(1000), client_ref: v.optionalText(64) }),
  // Corrections: never by editing the bill, only as an adjustment with a reason (administrators).
  // An adjustment may correct the pure weight, the rupees, or both.
  z.object({
    type: z.enum(['adjust_add', 'adjust_less']),
    pure_weight: v.decimal(4, { max: 10_000_000 }).default('0'),
    amount: v.decimal(2, { max: 1_000_000_000 }).default('0'),
    date: v.dateTime,
    notes: z.string().trim().min(3, 'Give the reason for the adjustment').max(1000),
    client_ref: v.optionalText(64),
  }),
]);

/** Adds a payment, a pure silver return or an adjustment to a bill; each gets its own receipt. */
export async function addBillEntry(req: Request, res: Response) {
  const invoiceId = parseId(req);
  const body = parseBody(billEntrySchema, req);
  const adjust = body.type === 'adjust_add' || body.type === 'adjust_less';
  if (adjust && req.user!.role !== 'admin') throw forbidden('Only an administrator can make an adjustment');
  if (adjust && !(Number(body.pure_weight) > 0) && !(Number(body.amount) > 0)) {
    throw badRequest('empty_adjustment', 'Enter a pure weight or an amount to adjust');
  }
  const result = await getDb().transaction(async (tx) => {
    const bill = await assertSilverBill(tx, invoiceId);
    await lockParty(tx, bill.party_id);
    const pure =
      body.type === 'cash'
        ? pureFromCash(body.amount, body.silver_rate)
        : body.type === 'return'
          ? pureFromGross(body.gross_weight, body.touch)
          : toPureUnits(body.pure_weight);
    const date = body.date ?? new Date();
    // Nothing can be paid or returned on a bill before the day it was made: the receipt's
    // "balance before" would be wrong and the account would show money before the bill.
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
    if (day < bill.bill_day) {
      throw badRequest('date_before_bill', `This bill is dated ${bill.bill_day}. An entry on it cannot be dated earlier.`, { billDate: bill.bill_day });
    }
    const returnRate = body.type === 'return' ? await rateForReturn(tx, body.silver_rate, date) : null;
    const result = await addSilverEntry(tx, {
      partyId: bill.party_id,
      invoiceId,
      type: body.type,
      date,
      grossWeight: body.type === 'return' ? body.gross_weight : null,
      touch: body.type === 'return' ? body.touch : null,
      amount:
        body.type === 'cash'
          ? body.amount
          : returnRate
            ? fromPaise(valueOfPure(pure, returnRate))
            : adjust && Number(body.amount) > 0
              ? body.amount
              : null,
      silverRate: body.type === 'cash' ? body.silver_rate : returnRate,
      pure,
      notes: body.notes ?? null,
      clientRef: body.client_ref ?? null,
      userId: req.user!.id,
    });
    if (body.type === 'return' && !result.duplicate) {
      await rawSilverInward(tx, body.gross_weight, bill.party_id, { id: invoiceId, invoiceNumber: bill.invoice_number }, req.user!.id, date);
    }
    return result;
  });
  res.status(result.duplicate ? 200 : 201).json({
    data: { entry: result.entry, duplicate: result.duplicate, summary: await billSummary(invoiceId) },
  });
}

/** A printable receipt (payment / silver return / product return / adjustment) with the balance before and after. */
export async function getReceipt(req: Request, res: Response) {
  const id = parseId(req);
  const r = await getDb().execute<Record<string, unknown> & { invoice_id: number | null; party_id: number }>(sql`
    SELECT l.*, p.name AS party_name, p.mobile_number AS party_mobile, p.party_type, p.address AS party_address,
           i.invoice_number, i.invoice_date, u.name AS created_by_name
    FROM silver_ledger l
    JOIN wholesale_parties p ON p.id = l.party_id
    LEFT JOIN invoices i ON i.id = l.invoice_id
    LEFT JOIN users u ON u.id = l.created_by
    WHERE l.id = ${id}
  `);
  const entry = r.rows[0];
  if (!entry) throw notFound('Receipt');
  // Balance of the bill group (or the account) just after this entry, from its running ledger.
  let where = sql`l.party_id = ${entry.party_id}`;
  if (entry.invoice_id) {
    const root = await rootBillId(getDb(), entry.invoice_id);
    where = sql`l.invoice_id IN (SELECT id FROM invoices WHERE id = ${root} OR parent_invoice_id = ${root})`;
  }
  const rows = await ledgerRows(where);
  const idx = rows.findIndex((x) => Number(x.id) === id);
  const row = rows[idx];
  res.json({
    data: {
      ...entry,
      working: row?.working ?? null,
      direction: row?.direction ?? null,
      balance_before: idx > 0 ? rows[idx - 1].balance_after : '0.0000',
      balance_after: row?.balance_after ?? null,
      amount_balance_before: idx > 0 ? rows[idx - 1].amount_balance_after : '0.00',
      amount_balance_after: row?.amount_balance_after ?? null,
    },
  });
}

/** The party's parent silver bills, each with both balances of its group, and its child-bill count. */
export async function listPartyBills(req: Request, res: Response) {
  const id = parseId(req);
  const r = await getDb().execute(sql`
    SELECT i.id, i.invoice_number, i.invoice_date, i.total_weight, i.grand_total,
           (SELECT count(*) FROM invoices c WHERE c.parent_invoice_id = i.id) AS children,
           g.original_pure, g.pure_credit, g.pure_outstanding, g.amount_outstanding, g.transactions
    FROM invoices i
    JOIN LATERAL (
      SELECT COALESCE(sum(l.pure_weight) FILTER (WHERE l.entry_type = 'bill' AND l.invoice_id = i.id), 0) AS original_pure,
             COALESCE(sum(l.pure_weight) FILTER (WHERE l.entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) AS pure_credit,
             COALESCE(sum(l.pure_weight) FILTER (WHERE l.entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)
               - COALESCE(sum(l.pure_weight) FILTER (WHERE l.entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) AS pure_outstanding,
             COALESCE(sum(l.amount) FILTER (WHERE l.entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)
               - COALESCE(sum(l.amount) FILTER (WHERE l.entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) AS amount_outstanding,
             count(l.id) FILTER (WHERE l.entry_type <> 'bill') AS transactions,
             count(*) FILTER (WHERE l.entry_type = 'bill' AND l.invoice_id = i.id) AS opened
      FROM silver_ledger l
      WHERE l.invoice_id IN (SELECT id FROM invoices WHERE id = i.id OR parent_invoice_id = i.id)
    ) g ON g.opened > 0
    WHERE i.party_id = ${id} AND i.parent_invoice_id IS NULL
    ORDER BY i.invoice_date DESC, i.id DESC
  `);
  res.json({ data: r.rows });
}

/* ------------------------------------------------------------- Settlement --- */

/** Everything that must be clear before a final settlement, plus what the receipt will show. */
async function settlementCheck(partyId: number, db: DbOrTx = getDb()) {
  const partyRows = await db.execute<{ id: number; name: string; mobile_number: string; party_type: string; address: string | null }>(
    sql`SELECT id, name, mobile_number, party_type, address FROM wholesale_parties WHERE id = ${partyId}`,
  );
  const party = partyRows.rows[0];
  if (!party) throw notFound('Party');
  const last = await db.execute<{ settled_at: string; receipt_number: string }>(
    sql`SELECT settled_at, receipt_number FROM wholesale_settlements WHERE party_id = ${partyId} ORDER BY settled_at DESC LIMIT 1`,
  );
  const since = last.rows[0]?.settled_at ?? null;
  const sinceSql = since ? sql`> ${since}` : sql`IS NOT NULL`;

  // Products: every distribution to this account since the last settlement.
  const products = await db.execute<Record<string, string | number>>(sql`
    SELECT p.id AS product_id, p.product_name, p.category,
           sum(i.quantity_issued)::int AS issued, sum(i.quantity_sold)::int AS sold, sum(i.quantity_returned)::int AS returned,
           sum(i.quantity_issued - i.quantity_sold - i.quantity_returned)::int AS remaining,
           sum(i.weight)::text AS gross_weight, COALESCE(sum(i.pure_weight), 0)::text AS pure_weight
    FROM wholesale_distribution_items i
    JOIN wholesale_distributions d ON d.id = i.distribution_id
    JOIN products p ON p.id = i.product_id
    WHERE (d.party_id = ${partyId} OR d.line_member_id = ${partyId}) AND d.distribution_date ${sinceSql}
    GROUP BY p.id ORDER BY p.product_name
  `);
  // Pieces still with the party, across all time (an older open distribution also blocks settlement).
  const open = await db.execute<{ remaining: string }>(sql`
    SELECT COALESCE(sum(i.quantity_issued - i.quantity_sold - i.quantity_returned), 0)::text AS remaining
    FROM wholesale_distribution_items i JOIN wholesale_distributions d ON d.id = i.distribution_id
    WHERE d.party_id = ${partyId} OR d.line_member_id = ${partyId}
  `);
  const money = await db.execute<{ bills: string; total: string; paid: string; outstanding: string; all_outstanding: string }>(sql`
    SELECT count(*) FILTER (WHERE invoice_date ${sinceSql})::text AS bills,
           COALESCE(sum(grand_total) FILTER (WHERE invoice_date ${sinceSql}), 0)::text AS total,
           COALESCE(sum(amount_paid) FILTER (WHERE invoice_date ${sinceSql}), 0)::text AS paid,
           COALESCE(sum(grand_total - amount_paid) FILTER (WHERE invoice_date ${sinceSql}), 0)::text AS outstanding,
           COALESCE(sum(grand_total - amount_paid), 0)::text AS all_outstanding
    FROM invoices WHERE party_id = ${partyId}
  `);
  const silver = await db.execute<{ entries: string; debit: string; credit: string; cash: string }>(sql`
    SELECT count(*)::text AS entries,
           COALESCE(sum(pure_weight) FILTER (WHERE entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS debit,
           COALESCE(sum(pure_weight) FILTER (WHERE entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)::text AS credit,
           COALESCE(sum(amount) FILTER (WHERE entry_type = 'cash'), 0)::text AS cash
    FROM silver_ledger WHERE party_id = ${partyId} AND entry_date ${sinceSql}
  `);
  const bal = await silverBalance(db, partyId);
  const remaining = Number(open.rows[0].remaining);
  // Rupees owed: ordinary bills plus silver bills (billed − cash − value of silver returned).
  const silverMoney = await db.execute<{ owed: string }>(sql`
    SELECT (COALESCE(sum(amount) FILTER (WHERE entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)
          - COALESCE(sum(amount) FILTER (WHERE entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0))::text AS owed
    FROM silver_ledger WHERE party_id = ${partyId}
  `);
  const moneyOutstandingPaise = toPaise(money.rows[0].all_outstanding) + toPaise(silverMoney.rows[0].owed);
  const activity = products.rows.length + Number(money.rows[0].bills) + Number(silver.rows[0].entries);

  const checks = [
    { key: 'pieces', ok: remaining === 0, value: String(remaining) },
    { key: 'silver', ok: bal.outstanding <= 0n, value: fromPureUnits(bal.outstanding > 0n ? bal.outstanding : 0n) },
    { key: 'money', ok: moneyOutstandingPaise <= 0n, value: fromPaise(moneyOutstandingPaise) },
    { key: 'activity', ok: activity > 0, value: String(activity) },
  ];
  return {
    party,
    since,
    previousReceipt: last.rows[0]?.receipt_number ?? null,
    canSettle: checks.every((c) => c.ok),
    checks,
    summary: {
      products: products.rows,
      silver: {
        pure_debit: fromPureUnits(toPureUnits(silver.rows[0].debit)),
        pure_credit: fromPureUnits(toPureUnits(silver.rows[0].credit)),
        cash_received: silver.rows[0].cash,
        entries: Number(silver.rows[0].entries),
        pure_outstanding: fromPureUnits(bal.outstanding > 0n ? bal.outstanding : 0n),
      },
      money: {
        bills: Number(money.rows[0].bills),
        total: money.rows[0].total,
        paid: money.rows[0].paid,
        outstanding: fromPaise(moneyOutstandingPaise),
      },
      pieces_remaining: remaining,
    },
  };
}

export async function getSettlementCheck(req: Request, res: Response) {
  res.json({ data: await settlementCheck(parseId(req)) });
}

/** Creates the final Nil bill / settlement receipt; refused unless every check passes. */
export async function createSettlement(req: Request, res: Response) {
  const id = parseId(req);
  const { notes } = parseBody(z.object({ notes: v.optionalText(1000) }), req);
  const receipt = await getDb().transaction(async (tx) => {
    await lockParty(tx, id);
    const check = await settlementCheck(id, tx); // read inside the same transaction
    if (!check.canSettle) {
      throw conflict('not_settled', 'The account cannot be settled yet', { checks: check.checks });
    }
    const seq = await tx.execute<{ n: string }>(sql.raw(`SELECT nextval('settlement_receipt_seq')::text AS n`));
    const receiptNumber = `SMJ-S-${new Date().getFullYear()}-${String(Number(seq.rows[0].n)).padStart(5, '0')}`;
    const [row] = await tx
      .insert(wholesaleSettlements)
      .values({ receiptNumber, partyId: id, summary: { ...check.summary, since: check.since }, notes: notes ?? null, createdBy: req.user!.id })
      .returning();
    return row;
  });
  res.status(201).json({ data: await settlementDetail(receipt.id) });
}

async function settlementDetail(id: number) {
  const r = await getDb().execute(sql`
    SELECT s.*, p.name AS party_name, p.mobile_number AS party_mobile, p.party_type, p.address AS party_address,
           u.name AS created_by_name
    FROM wholesale_settlements s
    JOIN wholesale_parties p ON p.id = s.party_id
    LEFT JOIN users u ON u.id = s.created_by
    WHERE s.id = ${id}
  `);
  if (!r.rows[0]) throw notFound('Settlement');
  return r.rows[0];
}

export async function getSettlement(req: Request, res: Response) {
  res.json({ data: await settlementDetail(parseId(req)) });
}

export async function listSettlements(req: Request, res: Response) {
  const id = parseId(req);
  const r = await getDb().execute(sql`
    SELECT s.id, s.receipt_number, s.settled_at, u.name AS created_by_name
    FROM wholesale_settlements s LEFT JOIN users u ON u.id = s.created_by
    WHERE s.party_id = ${id} ORDER BY s.settled_at DESC
  `);
  res.json({ data: r.rows });
}
