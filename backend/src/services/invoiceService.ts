import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../config/db.js';
import {
  ALL_CATEGORIES,
  OTHERS,
  customers,
  invoiceItems,
  invoices,
  payments,
  silverLedger,
  products,
  users,
  wholesaleParties,
} from '../models/schema.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';
import { calculateExchange, calculateLine, fromMilligrams, fromPaise, toMilligrams, toPaise, toRate } from '../utils/money.js';
import { getCurrentRate } from './goldRateService.js';
import { assertBillDate } from '../utils/billDate.js';
import { decrementStock, incrementStock, recordMovement, totalWeight } from './stockService.js';
import { addSilverEntry, billBalance, lockParty, silverBalance } from './silverService.js';
import { deleteOrphanedPurchases, externalPurchaseIds, saveExternalPurchase, syncExchangeProducts } from './othersService.js';
import { fromPureUnits, pureFromCash, pureFromGross, toPureUnits, valueOfPure } from '../utils/silver.js';

export interface InvoiceItemInput {
  product_id?: number | null;
  product_name?: string | null;
  category: (typeof ALL_CATEGORIES)[number];
  metal: 'gold' | 'silver';
  description?: string | null;
  weight: string;
  quantity: number;
  making_charges: string;
  discount: string;
  /** Purity % of the line (silver bills to shopkeepers / line members). */
  touch?: string | null;
  /** Retail "Others" line: the shop it was bought from (internal, never on the bill). */
  supplier_name?: string | null;
  /** When it was bought; null = not bought yet. */
  purchase_date?: Date | null;
  /** On edit: the line's existing tracking record, so it is updated rather than added again. */
  external_purchase_id?: number | null;
  /** Piece labels scanned for this line (at most `quantity`): those exact pieces go out of stock. */
  piece_barcodes?: string[];
}

export interface PaymentInput {
  amount: string;
  method: 'cash' | 'card' | 'upi' | 'bank_transfer' | 'cheque' | 'other';
  reference?: string | null;
}

export type GstType = 'none' | 'cgst_sgst' | 'igst';

/** Old item the customer gives in exchange (deducted from the bill). */
export interface ExchangeItemInput {
  kind?: 'item' | 'silver';
  item_name: string;
  category?: string | null;
  metal?: string | null;
  product_id?: number | null;
  description?: string | null;
  weight: string;
  /** Grams the manager deducts (stones, dirt, wastage). */
  less_weight: string;
  /** Purity %, e.g. 92.5. */
  touch: string;
  /** Rate per gram typed for the old item (not today's rate automatically). */
  rate: string;
  /** Category Others: pieces received. */
  quantity?: number;
  /** Category Others: purity as marked or stated (925, 22K); not used in the value. */
  purity?: string | null;
}

export interface CreateInvoiceInput {
  type: 'retail' | 'wholesale';
  customerId?: number;
  partyId?: number;
  goldRateId?: number | null;
  items: InvoiceItemInput[];
  overallDiscount: string;
  /** Total GST % (e.g. "3"); "0" or empty = no GST. */
  gstRate?: string;
  gstType?: GstType;
  sellerGstin?: string | null;
  customerGstin?: string | null;
  /** Bill date (defaults to now on create; kept as billed on edit when not given). */
  invoiceDate?: Date;
  /** Old items taken in exchange. On edit, leaving this out keeps the ones on the bill. */
  exchangeItems?: ExchangeItemInput[];
  /** Payments received with the bill; several when the customer splits it (e.g. cash + UPI). */
  payments?: PaymentInput[];
  notes?: string | null;
  userId: number;
}

/** Sum of payment amounts in paise; rejects zero/negative splits. */
function sumPayments(list: PaymentInput[]): bigint {
  let total = 0n;
  for (const p of list) {
    const amt = toPaise(p.amount);
    if (amt <= 0n) throw badRequest('invalid_payment', 'Each payment amount must be more than zero');
    total += amt;
  }
  return total;
}

async function insertPayments(tx: Tx, invoiceId: number, list: PaymentInput[], userId: number) {
  for (const p of list) {
    await tx.insert(payments).values({
      invoiceId,
      amount: fromPaise(toPaise(p.amount)),
      paymentMethod: p.method,
      paymentReference: p.reference ?? null,
      receivedBy: userId,
    });
  }
}

export function paymentStatus(paid: bigint, total: bigint): 'paid' | 'partial' | 'unpaid' {
  if (total === 0n || paid >= total) return 'paid';
  if (paid > 0n) return 'partial';
  return 'unpaid';
}

interface Line {
  item: InvoiceItemInput;
  productName: string;
  category: InvoiceItemInput['category'];
  metal: InvoiceItemInput['metal'];
  lineRate: string;
  calc: ReturnType<typeof calculateLine>;
  /** Silver bills: purity % and pure weight (weight x quantity x touch / 100), 0.1 mg units. */
  touch: string | null;
  pure: bigint | null;
}

/** Resolves products and recalculates every line and total on the server (client totals are never trusted). */
async function computeInvoice(
  tx: Tx,
  items: InvoiceItemInput[],
  overallDiscountInput: string,
  gstRateInput: string | undefined,
  rates: { gold: string; silver: string },
  exchangeInput: ExchangeItemInput[] = [],
  /** Shopkeeper / line member bill: silver lines get a touch (100% unless given) and a pure weight. */
  silverBill = false,
) {
  if (items.length === 0) throw badRequest('no_items', 'Add at least one product to the invoice');
  const lines: Line[] = [];
  for (const [index, item] of items.entries()) {
    let productName = item.product_name?.trim() || '';
    let category = item.category;
    let metal = item.metal;
    if (item.product_id) {
      const [product] = await tx.select().from(products).where(eq(products.id, item.product_id));
      if (!product) throw notFound(`Product on line ${index + 1}`);
      productName = productName || product.productName;
      category = product.category as typeof category;
      metal = product.metal as typeof metal;
    }
    if (!productName && category === OTHERS) throw badRequest('product_name_required', `Enter the product name on line ${index + 1}`);
    if (!productName) productName = item.description?.trim() || category;

    const lineRate = metal === 'silver' ? rates.silver : rates.gold;
    const calc = calculateLine({
      weight: item.weight,
      quantity: item.quantity,
      rate: lineRate,
      makingCharges: item.making_charges,
      discount: item.discount,
    });
    if (calc.total < 0n) {
      throw badRequest(
        'discount_exceeds_amount',
        `Discount on line ${index + 1} (${productName}) cannot exceed its subtotal`,
        { line: index + 1 },
      );
    }
    // Pure weight = weight x quantity x touch / 100 (silver lines of a silver bill).
    const touch = silverBill && metal === 'silver' ? item.touch || '100' : null;
    const pure = touch ? pureFromGross(fromMilligrams(calc.weightMg), touch) : null;
    lines.push({ item, productName, category, metal, lineRate, calc, touch, pure });
  }

  const sum = (pick: (l: Line) => bigint) => lines.reduce((acc, l) => acc + pick(l), 0n);
  const totalWeightMg = sum((l) => l.calc.weightMg);
  const goldAmount = sum((l) => l.calc.goldAmount);
  const makingCharges = sum((l) => l.calc.makingCharges);
  const subtotal = goldAmount + makingCharges;
  const itemDiscount = sum((l) => l.calc.discount);
  const overallDiscount = toPaise(overallDiscountInput || '0');
  const discount = itemDiscount + overallDiscount;
  const taxable = subtotal - discount;
  if (taxable < 0n) {
    throw badRequest('discount_exceeds_amount', 'Total discount cannot exceed the invoice subtotal');
  }
  // Optional GST on the taxable value, rounded half-up to the paisa.
  const gstRateX100 = toPaise(gstRateInput || '0'); // 3% -> 300
  const gstAmount = (taxable * gstRateX100 * 2n + 10000n) / 20000n;
  const billTotal = taxable + gstAmount;

  // Old items the customer hands in are deducted from the bill; grand total is what is left to pay.
  const exchangeItems = exchangeInput.map((e, index) => {
    const calc = calculateExchange({ weight: e.weight, lessWeight: e.less_weight, touch: e.touch, rate: e.rate });
    if (calc.netWeightMg <= 0n) {
      throw badRequest('exchange_weight_invalid', `Old item ${index + 1}: less weight must be smaller than the weight`, { line: index + 1 });
    }
    return {
      kind: e.kind ?? 'item',
      item_name: e.item_name.trim(),
      category: e.category ?? null,
      metal: e.metal ?? null,
      product_id: e.product_id ?? null,
      description: e.description?.trim() || null,
      weight: fromMilligrams(toMilligrams(e.weight)),
      less_weight: fromMilligrams(toMilligrams(e.less_weight || '0')),
      net_weight: fromMilligrams(calc.netWeightMg),
      touch: fromPaise(toPaise(e.touch)),
      rate: fromPaise(toPaise(e.rate)),
      amount: fromPaise(calc.amount),
      ...(e.category === OTHERS && e.kind !== 'silver' ? { quantity: e.quantity ?? 1, purity: e.purity?.trim() || null } : {}),
      amountPaise: calc.amount,
    };
  });
  const exchangeAmount = exchangeItems.reduce((a, e) => a + e.amountPaise, 0n);
  const grandTotal = billTotal - exchangeAmount;
  if (grandTotal < 0n) {
    throw badRequest('exchange_exceeds_total', 'Old item value cannot be more than the bill total');
  }

  return {
    lines,
    exchangeItems: exchangeItems.map(({ amountPaise: _p, ...rest }) => rest),
    totals: {
      totalWeightMg, goldAmount, makingCharges, subtotal, itemDiscount, overallDiscount, discount, gstRateX100, gstAmount,
      exchangeAmount, grandTotal,
    },
  };
}

/** Inserts invoice lines and deducts stock (with a "sold" movement) for lines linked to a product. */
async function writeLines(
  tx: Tx,
  invoice: { id: number; invoiceNumber: string; invoiceType: string; partyId: number | null; invoiceDate: Date },
  lines: Line[],
  userId: number,
  /** Silver bills give stock out to the party on account: logged as Stock Outward, not a sale. */
  movement: 'sold' | 'outward' = 'sold',
) {
  for (const line of lines) {
    const [row] = await tx.insert(invoiceItems).values({
      invoiceId: invoice.id,
      productId: line.item.product_id ?? null,
      productName: line.productName,
      category: line.category,
      metal: line.metal,
      description: line.item.description ?? null,
      weight: line.item.weight,
      quantity: line.item.quantity,
      goldRate: line.lineRate,
      goldAmount: fromPaise(line.calc.goldAmount),
      makingCharges: fromPaise(line.calc.makingCharges),
      discount: fromPaise(line.calc.discount),
      totalAmount: fromPaise(line.calc.total),
      touch: line.touch,
      pureWeight: line.pure !== null ? fromPureUnits(line.pure) : null,
    }).returning({ id: invoiceItems.id });

    // "Others" typed by hand: not from stock, so track which shop it was bought from.
    if (line.category === OTHERS && !line.item.product_id) {
      await saveExternalPurchase(tx, invoice, { ...line.item, id: row.id, productName: line.productName, metal: line.metal }, userId);
    }

    if (line.item.product_id) {
      // Scanned piece labels name the exact pieces that go; the rest are picked by the server.
      await decrementStock(tx, line.item.product_id, line.item.quantity, totalWeight(line.item.weight, line.item.quantity), {
        ref: { type: 'invoice', id: invoice.id },
        barcodes: line.item.piece_barcodes ?? [],
      });
      await recordMovement(tx, {
        productId: line.item.product_id,
        movementType: movement,
        quantity: line.item.quantity,
        weight: totalWeight(line.item.weight, line.item.quantity),
        toPartyId: invoice.invoiceType === 'wholesale' ? invoice.partyId : null,
        referenceType: 'invoice',
        referenceId: invoice.id,
        createdBy: userId,
        remarks: movement === 'outward' ? `Issued on silver bill ${invoice.invoiceNumber}` : `${invoice.invoiceType === 'retail' ? 'Retail' : 'Wholesale'} sale - ${invoice.invoiceNumber}`,
      });
    }
  }
}

/**
 * Creates a completed invoice in a single transaction:
 *  - snapshots today's gold/silver rate on every line,
 *  - recalculates every amount on the server (client totals are never trusted),
 *  - deducts inventory for lines linked to a product and logs a "sold" movement,
 *  - records an optional initial payment.
 */
export async function createInvoice(tx: Tx, input: CreateInvoiceInput) {
  assertBillDate(input.invoiceDate);
  const rate = await getCurrentRate(tx);
  if (!rate) throw conflict('no_gold_rate', "Today's gold rate has not been set. Ask an administrator to update it.");
  if (input.goldRateId && input.goldRateId !== rate.id) {
    throw conflict(
      'rate_changed',
      'The gold rate was updated while this bill was being prepared. Review the new rate and submit again.',
      { currentRate: rate },
    );
  }

  // Validate the owner.
  let silverParty = false;
  if (input.type === 'retail') {
    const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, input.customerId!));
    if (!c) throw notFound('Customer');
  } else {
    const [p] = await tx
      .select({ id: wholesaleParties.id, isActive: wholesaleParties.isActive, partyType: wholesaleParties.partyType })
      .from(wholesaleParties)
      .where(eq(wholesaleParties.id, input.partyId!));
    if (!p) throw notFound('Wholesale party');
    if (!p.isActive) throw badRequest('party_inactive', 'This wholesale party is inactive');
    // Shopkeepers / line members are billed in pure silver (see openSilverBill).
    silverParty = SILVER_ACCOUNT_TYPES.includes(p.partyType);
  }

  const paidNow = sumPayments(input.payments ?? []);
  const { lines, totals, exchangeItems } = await computeInvoice(tx, input.items, input.overallDiscount, input.gstRate, {
    gold: rate.goldRatePerGram,
    silver: rate.silverRatePerGram,
  }, input.exchangeItems ?? [], silverParty);
  const { totalWeightMg, goldAmount, makingCharges, subtotal, itemDiscount, overallDiscount, discount, gstRateX100, gstAmount, grandTotal } = totals;
  if (paidNow > grandTotal) {
    throw badRequest('payment_exceeds_total', 'Payment amount cannot exceed the grand total');
  }

  // Invoice number: SMJ-R-2026-00001 (retail) / SMJ-W-2026-00001 (wholesale)
  const seqName = input.type === 'retail' ? 'retail_invoice_seq' : 'wholesale_invoice_seq';
  const seqResult = await tx.execute<{ n: number | string }>(sql.raw(`SELECT nextval('${seqName}') AS n`));
  const seq = Number(seqResult.rows[0].n);
  const invoiceNumber = `SMJ-${input.type === 'retail' ? 'R' : 'W'}-${(input.invoiceDate ?? new Date()).getFullYear()}-${String(seq).padStart(5, '0')}`;

  const [invoice] = await tx
    .insert(invoices)
    .values({
      invoiceNumber,
      invoiceType: input.type,
      customerId: input.type === 'retail' ? input.customerId! : null,
      partyId: input.type === 'wholesale' ? input.partyId! : null,
      goldRateId: rate.id,
      goldRatePerGram: rate.goldRatePerGram,
      silverRatePerGram: rate.silverRatePerGram,
      totalWeight: fromMilligrams(totalWeightMg),
      goldAmount: fromPaise(goldAmount),
      makingCharges: fromPaise(makingCharges),
      subtotal: fromPaise(subtotal),
      itemDiscount: fromPaise(itemDiscount),
      overallDiscount: fromPaise(overallDiscount),
      discount: fromPaise(discount),
      gstRate: fromPaise(gstRateX100),
      gstType: gstRateX100 > 0n ? (input.gstType && input.gstType !== 'none' ? input.gstType : 'cgst_sgst') : 'none',
      sellerGstin: input.sellerGstin ?? null,
      customerGstin: input.customerGstin ?? null,
      gstAmount: fromPaise(gstAmount),
      exchangeItems,
      exchangeAmount: fromPaise(totals.exchangeAmount),
      grandTotal: fromPaise(grandTotal),
      amountPaid: fromPaise(paidNow),
      paymentStatus: paymentStatus(paidNow, grandTotal),
      notes: input.notes ?? null,
      createdBy: input.userId,
      ...(input.invoiceDate ? { invoiceDate: input.invoiceDate } : {}),
    })
    .returning();

  // Shopkeeper / line member with silver lines: a silver (parent) bill; its stock leaves as Stock Outward.
  const isSilverBill = silverParty && lines.every((l) => l.metal === 'silver');
  await writeLines(tx, invoice, lines, input.userId, isSilverBill ? 'outward' : 'sold');

  // Old items from other shops become products (category Others); the bill keeps their product ids.
  const received = await syncExchangeProducts(tx, invoice, exchangeItems, [], input.userId);
  if (received !== exchangeItems) await tx.update(invoices).set({ exchangeItems: received }).where(eq(invoices.id, invoice.id));

  await insertPayments(tx, invoice.id, input.payments ?? [], input.userId);

  // Silver bill: opens the bill's own pure-silver and rupee balances.
  const finalPaid =
    isSilverBill
      ? await openSilverBill(tx, invoice, lines, exchangeItems, input.payments ?? [], grandTotal, paidNow, input.userId)
      : paidNow;
  if (finalPaid !== paidNow) {
    const [updated] = await tx
      .update(invoices)
      .set({ amountPaid: fromPaise(finalPaid), paymentStatus: paymentStatus(finalPaid, grandTotal) })
      .where(eq(invoices.id, invoice.id))
      .returning();
    return updated;
  }
  return invoice;
}

/**
 * The raw silver stock item (category Bullion, kept in grams). Silver returned by customers is added
 * here; it is created the first time it is needed.
 */
export async function rawSilverProduct(tx: Tx) {
  const [found] = await tx
    .select()
    .from(products)
    .where(and(eq(products.category, 'Bullion'), eq(products.metal, 'silver'), eq(products.stockUnit, 'gram')))
    .orderBy(asc(products.id))
    .limit(1);
  if (found) return found;
  const [created] = await tx
    .insert(products)
    .values({ productName: 'Raw Silver', category: 'Bullion', metal: 'silver', stockUnit: 'gram', weight: '0', quantity: 0, purchasePrice: '0', description: 'Silver received from customers (gross grams)' })
    .returning();
  return created;
}

/** Silver brought back by a customer: Stock Inward of its gross grams into Raw Silver. */
export async function rawSilverInward(
  tx: Tx,
  grossGrams: string,
  partyId: number,
  inv: { id: number; invoiceNumber: string } | null,
  userId: number,
  date: Date,
) {
  const raw = await rawSilverProduct(tx);
  const grams = fromMilligrams(toMilligrams(grossGrams));
  await incrementStock(tx, raw.id, 1, grams);
  await recordMovement(tx, {
    productId: raw.id,
    movementType: 'inward',
    quantity: 1,
    weight: grams,
    fromPartyId: partyId,
    referenceType: inv ? 'invoice' : null,
    referenceId: inv?.id ?? null,
    movementDate: date,
    createdBy: userId,
    remarks: inv ? `Silver returned - ${inv.invoiceNumber}` : 'Silver returned (customer account)',
  });
}

/** The silver rate per gram that applied on a date (the last rate set on or before it; else the oldest). */
export async function silverRateOn(db: DbOrTx, date: Date): Promise<string | null> {
  const r = await db.execute<{ rate: string }>(sql`
    SELECT silver_rate_per_gram::text AS rate FROM gold_rates
    ORDER BY (effective_date <= ${date.toISOString()}) DESC,
             CASE WHEN effective_date <= ${date.toISOString()} THEN effective_date END DESC NULLS LAST,
             effective_date ASC, id DESC
    LIMIT 1
  `);
  return r.rows[0]?.rate ?? null;
}

export type ChildReturnInput =
  | { type: 'silver'; gross_weight: string; touch: string; rate: string }
  | { type: 'cash'; amount: string; rate: string; method?: string }
  /** Pieces of a product billed on this bill group; valued as billed (touch / rate are not used). */
  | { type: 'product'; product_id: number; quantity: number; touch?: string; rate?: string };

/** Half-up a × b ÷ c for non-negative bigints. */
const share = (a: bigint, b: bigint, c: bigint) => (c === 0n ? 0n : (2n * a * b + c) / (2n * c));

export interface ReturnableProduct {
  product_id: number;
  product_name: string;
  category: string;
  billed_qty: number;
  returned_qty: number;
  remaining_qty: number;
  /** Gross weight of one piece as billed (average over the group's lines), grams. */
  weight_per_piece: string;
  /** Average touch % as billed (pure ÷ gross). */
  touch: string;
  /** Rs per gram the pieces were billed at (amount ÷ gross). */
  rate: string;
  /** What the remaining pieces were billed at, still to come back. */
  remaining_gross: string;
  remaining_pure: string;
  remaining_amount: string;
}

/**
 * Products (by the piece) billed on a parent silver bill and its child bills, with how many pieces
 * have come back and what is left to return. Products sold by weight come back as a silver return.
 */
export async function returnableProducts(db: DbOrTx, rootId: number) {
  const r = await db.execute<{
    product_id: number; product_name: string; category: string; billed_qty: string; billed_gross: string; billed_pure: string; billed_amount: string;
    returned_qty: string;
  }>(sql`
    WITH grp AS (SELECT id FROM invoices WHERE id = ${rootId} OR parent_invoice_id = ${rootId}),
    billed AS (
      SELECT ii.product_id, max(p.product_name) AS product_name, max(p.category) AS category,
             sum(ii.quantity) AS qty, sum(ii.weight * ii.quantity) AS gross,
             sum(COALESCE(ii.pure_weight, ii.weight * ii.quantity * COALESCE(ii.touch, 100) / 100)) AS pure,
             sum(ii.total_amount) AS amount
      FROM invoice_items ii
      JOIN grp ON grp.id = ii.invoice_id
      JOIN products p ON p.id = ii.product_id
      WHERE ii.metal = 'silver' AND p.stock_unit <> 'gram'
      GROUP BY ii.product_id
    ),
    -- Pieces back so far: the stock movement every product return writes (no extra column needed).
    returned AS (
      SELECT m.product_id, sum(m.quantity) AS qty
      FROM stock_movements m JOIN grp ON grp.id = m.reference_id
      WHERE m.reference_type = 'invoice' AND m.movement_type = 'returned'
      GROUP BY m.product_id
    )
    SELECT b.product_id, b.product_name, b.category,
           b.qty::text AS billed_qty, b.gross::text AS billed_gross, b.pure::text AS billed_pure, b.amount::text AS billed_amount,
           COALESCE(r.qty, 0)::text AS returned_qty
    FROM billed b LEFT JOIN returned r ON r.product_id = b.product_id
    ORDER BY b.product_name
  `);
  return r.rows.map((x): ReturnableProduct => {
    const billedQty = Number(x.billed_qty);
    const returnedQty = Number(x.returned_qty);
    const gross = toMilligrams(x.billed_gross);
    const pure = toPureUnits(x.billed_pure);
    const amount = toPaise(x.billed_amount);
    const less = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
    // What has come back is valued as billed: its share of the billed totals.
    const back = (total: bigint) => share(total, BigInt(Math.min(returnedQty, billedQty)), BigInt(billedQty));
    return {
      product_id: Number(x.product_id),
      product_name: x.product_name,
      category: x.category,
      billed_qty: billedQty,
      returned_qty: returnedQty,
      remaining_qty: Math.max(billedQty - returnedQty, 0),
      weight_per_piece: fromMilligrams(share(gross, 1n, BigInt(billedQty))),
      // pure (0.1 mg) ÷ gross (mg) × 100 %, in hundredths: pure × 1000 ÷ gross
      touch: (Number(share(pure, 1000n, gross)) / 100).toFixed(2),
      // paise ÷ mg = Rs per g; to 5 decimals: amount × 1000 ÷ gross (in 1/100000 Rs)
      rate: (Number(share(amount, 1000n * 1000n, gross)) / 100_000).toFixed(5),
      remaining_gross: fromMilligrams(less(gross, back(gross))),
      remaining_pure: fromPureUnits(less(pure, back(pure))),
      remaining_amount: fromPaise(less(amount, back(amount))),
    };
  });
}

export interface ChildBillInput {
  parentId: number;
  date?: Date;
  /** Section A: silver / products taken on this visit (may be empty). */
  items: InvoiceItemInput[];
  /** Section B: what is brought back - pure silver, cash or products (may be empty). */
  returns: ChildReturnInput[];
  notes?: string | null;
  userId: number;
}

/** Rupee value of pure silver at a rate per gram: pure (0.1 mg units) x rate (paise) / 10,000, rounded. */
// (value of pure silver at a rate: valueOfPure in utils/silver)

/**
 * A child bill on a later visit, linked to its parent silver bill (which is never changed):
 *  A. silver / products taken  -> Stock Outward, adds to both balances (pure and rupees);
 *  B. returns:
 *     - pure silver: gross x touch / 100 = pure; valued at the day's rate; Stock Inward (Raw Silver)
 *     - cash: amount / the day's rate = pure equivalent; no stock movement
 *     - products: pieces back into their stock; pure = pieces x weight x touch / 100
 * Each return gets its own receipt. The pure balance of the bill group may not go below zero.
 */
export async function createChildBill(tx: Tx, input: ChildBillInput) {
  assertBillDate(input.date);
  if (!input.items.length && !input.returns.length) {
    throw badRequest('empty_child_bill', 'Add silver taken or something returned');
  }
  const [parent] = await tx.select().from(invoices).where(eq(invoices.id, input.parentId));
  if (!parent || parent.invoiceType !== 'wholesale' || !parent.partyId) throw notFound('Parent bill');
  if (parent.parentInvoiceId) throw badRequest('not_parent_bill', 'A child bill can only be added to a parent bill');
  const [opened] = await tx
    .select({ id: silverLedger.id })
    .from(silverLedger)
    .where(and(eq(silverLedger.invoiceId, parent.id), eq(silverLedger.entryType, 'bill')));
  if (!opened) throw badRequest('not_silver_bill', 'This bill has no pure-silver balance');
  const partyId = parent.partyId;
  await lockParty(tx, partyId);
  const rate = await getCurrentRate(tx);
  if (!rate) throw conflict('no_gold_rate', "Today's rate has not been set. Ask an administrator to update it.");
  const date = input.date ?? new Date();

  // Section A: priced at today's rate, every line silver with a touch.
  const computed = input.items.length
    ? await computeInvoice(tx, input.items, '0', '0', { gold: rate.goldRatePerGram, silver: rate.silverRatePerGram }, [], true)
    : null;
  if (computed && !computed.lines.every((l) => l.metal === 'silver')) {
    throw badRequest('silver_only', 'A child bill takes silver items only');
  }
  const t = computed?.totals;
  const grandTotal = t?.grandTotal ?? 0n;

  const children = await tx.execute<{ n: string }>(sql`SELECT count(*)::text AS n FROM invoices WHERE parent_invoice_id = ${parent.id}`);
  const invoiceNumber = `${parent.invoiceNumber}/C${Number(children.rows[0].n) + 1}`;
  const [child] = await tx
    .insert(invoices)
    .values({
      invoiceNumber,
      invoiceType: 'wholesale',
      partyId,
      parentInvoiceId: parent.id,
      goldRateId: rate.id,
      goldRatePerGram: rate.goldRatePerGram,
      silverRatePerGram: rate.silverRatePerGram,
      totalWeight: fromMilligrams(t?.totalWeightMg ?? 0n),
      goldAmount: fromPaise(t?.goldAmount ?? 0n),
      makingCharges: fromPaise(t?.makingCharges ?? 0n),
      subtotal: fromPaise(t?.subtotal ?? 0n),
      itemDiscount: fromPaise(t?.itemDiscount ?? 0n),
      overallDiscount: '0',
      discount: fromPaise(t?.discount ?? 0n),
      gstRate: '0',
      gstType: 'none',
      gstAmount: '0',
      grandTotal: fromPaise(grandTotal),
      // The rupees are carried on the silver bill's balances, not as an ordinary unpaid bill.
      amountPaid: fromPaise(grandTotal),
      paymentStatus: 'paid',
      notes: input.notes ?? null,
      createdBy: input.userId,
      invoiceDate: date,
    })
    .returning();

  if (computed) {
    await writeLines(tx, child, computed.lines, input.userId, 'outward');
    if (grandTotal > 0n) {
      await tx.insert(payments).values({
        invoiceId: child.id,
        amount: fromPaise(grandTotal),
        paymentMethod: 'silver_account',
        paymentReference: `Carried on bill ${parent.invoiceNumber}`,
        paymentDate: date,
        receivedBy: input.userId,
      });
    }
    const pure = computed.lines.reduce((a, l) => a + (l.pure ?? 0n), 0n);
    await addSilverEntry(tx, {
      partyId,
      invoiceId: child.id,
      type: 'bill',
      date,
      grossWeight: fromMilligrams(t!.totalWeightMg),
      amount: fromPaise(grandTotal),
      silverRate: rate.silverRatePerGram,
      pure,
      notes: `Child bill ${invoiceNumber}`,
      userId: input.userId,
    });
  }

  for (const r of input.returns) {
    if (r.type !== 'product' && toRate(r.rate) <= 0n) throw badRequest('no_silver_rate', 'Enter the silver rate for this return');
    if (r.type === 'cash') {
      await addSilverEntry(tx, {
        partyId,
        invoiceId: child.id,
        type: 'cash',
        date,
        amount: fromPaise(toPaise(r.amount)),
        silverRate: r.rate,
        pure: pureFromCash(r.amount, r.rate),
        notes: `Cash${r.method ? ` (${r.method})` : ''} - ${invoiceNumber}`,
        userId: input.userId,
      });
    } else if (r.type === 'silver') {
      const pure = pureFromGross(r.gross_weight, r.touch);
      await addSilverEntry(tx, {
        partyId,
        invoiceId: child.id,
        type: 'return',
        date,
        grossWeight: r.gross_weight,
        touch: r.touch,
        amount: fromPaise(valueOfPure(pure, r.rate)),
        silverRate: r.rate,
        pure,
        notes: `Pure silver returned - ${invoiceNumber}`,
        userId: input.userId,
      });
      await rawSilverInward(tx, r.gross_weight, partyId, child, input.userId, date);
    } else {
      const [product] = await tx.select().from(products).where(eq(products.id, r.product_id));
      if (!product) throw notFound('Product');
      if (product.stockUnit === 'gram') throw badRequest('sold_by_weight', 'Return silver by weight as a pure silver return');
      // Pieces come back at exactly what they were billed at: their share of the billed gross, pure
      // and amount (the last pieces take whatever is left, so a full return clears to the paisa).
      // Read inside the transaction, so earlier returns in this same bill are already counted.
      const billed = (await returnableProducts(tx, parent.id)).find((x) => x.product_id === product.id);
      if (!billed) throw badRequest('not_on_bill', `${product.productName} was not billed on ${parent.invoiceNumber}`);
      if (r.quantity > billed.remaining_qty) {
        throw badRequest(
          'return_exceeds_billed',
          `Only ${billed.remaining_qty} of ${billed.billed_qty} ${product.productName} can be returned on this bill`,
          { remaining: billed.remaining_qty, requested: r.quantity },
        );
      }
      const left = BigInt(billed.remaining_qty);
      const q = BigInt(r.quantity);
      const grossMg = share(toMilligrams(billed.remaining_gross), q, left);
      const pure = share(toPureUnits(billed.remaining_pure), q, left);
      const amount = share(toPaise(billed.remaining_amount), q, left);
      const gross = fromMilligrams(grossMg);
      const touch = Math.min(Math.max(Number(share(pure, 1000n, grossMg)) / 100, 0.01), 100).toFixed(2);
      await addSilverEntry(tx, {
        partyId,
        invoiceId: child.id,
        type: 'product_return',
        date,
        grossWeight: gross,
        touch,
        amount: fromPaise(amount),
        silverRate: billed.rate,
        pure,
        pieces: r.quantity,
        notes: `${product.productName} x ${r.quantity} returned - ${invoiceNumber}`,
        userId: input.userId,
      });
      // Pieces sold on the parent bill come back with their own labels.
      await incrementStock(tx, product.id, r.quantity, '0', { type: 'invoice', id: parent.id });
      await recordMovement(tx, {
        productId: product.id,
        movementType: 'returned',
        quantity: r.quantity,
        weight: gross,
        fromPartyId: partyId,
        referenceType: 'invoice',
        referenceId: child.id,
        movementDate: date,
        createdBy: input.userId,
        remarks: `Returned on child bill ${invoiceNumber}`,
      });
    }
  }
  return child;
}

/** Refuses to change a silver bill: payments, returns and corrections go on its own ledger instead. */
async function assertNotSilverBill(tx: Tx, invoiceId: number) {
  const [bill] = await tx
    .select({ id: silverLedger.id })
    .from(silverLedger)
    .where(and(eq(silverLedger.invoiceId, invoiceId), eq(silverLedger.entryType, 'bill')));
  const [child] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), sql`${invoices.parentInvoiceId} IS NOT NULL`));
  if (bill || child) {
    throw conflict(
      'bill_locked',
      'This silver bill cannot be changed. Add a payment, a pure silver return or an adjustment on the bill instead.',
    );
  }
}

/** Wholesale parties whose unpaid bill balances are carried in pure silver. */
const SILVER_ACCOUNT_TYPES = ['shopkeeper', 'line_member'];

/**
 * Opens the pure-silver balance of a shopkeeper / line member bill (all silver lines):
 *   original outstanding = sum of the lines' pure weight (weight x quantity x touch / 100)
 *   less pure silver given in exchange on the bill (gross x touch / 100)        -> silver return receipt
 *   less money paid with the bill, at the bill's silver rate (amount / rate)    -> payment receipt
 * The rupees left unpaid are recorded on the bill as 'silver_account' (carried in pure silver), so they
 * are not also counted as rupees outstanding. Returns the new amount paid on the bill.
 */
async function openSilverBill(
  tx: Tx,
  inv: { id: number; invoiceNumber: string; partyId: number | null; silverRatePerGram: string; invoiceDate: Date },
  lines: Line[],
  exchangeItems: { kind?: string; net_weight: string; touch: string; rate: string; amount: string }[],
  paid: PaymentInput[],
  grandTotal: bigint,
  paidNow: bigint,
  userId: number,
): Promise<bigint> {
  const partyId = inv.partyId!;
  await lockParty(tx, partyId);
  const billPure = lines.reduce((a, l) => a + (l.pure ?? 0n), 0n);
  const billGross = lines.reduce((a, l) => a + l.calc.weightMg, 0n);
  if (billPure <= 0n) return paidNow;
  const date = inv.invoiceDate;
  const silverIn = exchangeItems.filter((x) => x.kind === 'silver');
  // Rupees billed = the bill before the silver exchange was taken off (that is credited below).
  const exchangeValue = silverIn.reduce((a, e) => a + toPaise(e.amount), 0n);
  await addSilverEntry(tx, {
    partyId,
    invoiceId: inv.id,
    type: 'bill',
    date,
    grossWeight: fromMilligrams(billGross),
    amount: fromPaise(grandTotal + exchangeValue),
    silverRate: inv.silverRatePerGram,
    pure: billPure,
    notes: `Bill ${inv.invoiceNumber}`,
    userId,
  });
  for (const e of silverIn) {
    await addSilverEntry(tx, {
      partyId,
      invoiceId: inv.id,
      type: 'return',
      date,
      grossWeight: e.net_weight,
      touch: e.touch,
      amount: fromPaise(toPaise(e.amount)),
      silverRate: e.rate,
      pure: pureFromGross(e.net_weight, e.touch),
      notes: `Pure silver given with bill ${inv.invoiceNumber}`,
      userId,
    });
    // The silver physically comes into the shop.
    await rawSilverInward(tx, e.net_weight, partyId, inv, userId, date);
  }
  if (paid.length && toPaise(inv.silverRatePerGram) <= 0n) {
    throw badRequest('no_silver_rate', "Set today's silver rate before taking a payment on a silver bill");
  }
  for (const p of paid) {
    await addSilverEntry(tx, {
      partyId,
      invoiceId: inv.id,
      type: 'cash',
      date,
      amount: fromPaise(toPaise(p.amount)),
      silverRate: inv.silverRatePerGram,
      pure: pureFromCash(p.amount, inv.silverRatePerGram),
      notes: `Paid with bill ${inv.invoiceNumber} (${p.method})`,
      userId,
    });
  }
  const balance = grandTotal - paidNow;
  if (balance <= 0n) return paidNow;
  await tx.insert(payments).values({
    invoiceId: inv.id,
    amount: fromPaise(balance),
    paymentMethod: 'silver_account',
    paymentReference: `Carried on the bill's pure silver balance`,
    paymentDate: date,
    receivedBy: userId,
  });
  return grandTotal;
}

export interface UpdateInvoiceInput {
  items: InvoiceItemInput[];
  overallDiscount: string;
  gstRate?: string;
  gstType?: GstType;
  sellerGstin?: string | null;
  customerGstin?: string | null;
  /** Bill date (defaults to now on create; kept as billed on edit when not given). */
  invoiceDate?: Date;
  /** Old items taken in exchange. On edit, leaving this out keeps the ones on the bill. */
  exchangeItems?: ExchangeItemInput[];
  /** When given, replaces all recorded payments with these (the edit form holds what was paid). */
  payments?: PaymentInput[];
  notes?: string | null;
  userId: number;
}

/**
 * Edits a saved invoice in a single transaction. The invoice number, date, owner and the rate
 * snapshot stay as billed. Stock from the old lines is put back (logged as "returned"), then the
 * new lines are deducted, and every total is recalculated on the server.
 */
export async function updateInvoice(tx: Tx, id: number, input: UpdateInvoiceInput) {
  const locked = await tx.execute<{ id: number }>(sql`SELECT id FROM invoices WHERE id = ${id} FOR UPDATE`);
  if (!locked.rows[0]) throw notFound('Invoice');
  const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, id));
  // A silver bill is kept exactly as created; corrections are adjustments on its ledger.
  await assertNotSilverBill(tx, id);
  assertBillDate(input.invoiceDate, invoice.invoiceDate);

  // Put back stock taken by the old lines.
  const oldItems = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id));
  for (const old of oldItems) {
    if (!old.productId) continue;
    // The same pieces come back (and are given out again first when the lines are written again).
    await incrementStock(tx, old.productId, old.quantity, totalWeight(old.weight, old.quantity), { type: 'invoice', id });
    await recordMovement(tx, {
      productId: old.productId,
      movementType: 'returned',
      quantity: old.quantity,
      weight: totalWeight(old.weight, old.quantity),
      fromPartyId: invoice.invoiceType === 'wholesale' ? invoice.partyId : null,
      referenceType: 'invoice',
      referenceId: id,
      createdBy: input.userId,
      remarks: `Bill edited - ${invoice.invoiceNumber}`,
    });
  }
  await tx.delete(invoiceItems).where(eq(invoiceItems.invoiceId, id));

  const { lines, totals, exchangeItems } = await computeInvoice(tx, input.items, input.overallDiscount, input.gstRate, {
    gold: invoice.goldRatePerGram,
    silver: invoice.silverRatePerGram,
  }, input.exchangeItems ?? ((invoice.exchangeItems ?? []) as ExchangeItemInput[]));
  const billed = { ...invoice, invoiceDate: input.invoiceDate ?? invoice.invoiceDate };
  await writeLines(tx, billed, lines, input.userId);
  // Tracking records of "Others" lines taken off the bill go with them.
  if (oldItems.some((i) => i.category === OTHERS && !i.productId)) await deleteOrphanedPurchases(tx, id);
  const received = await syncExchangeProducts(tx, billed, exchangeItems, invoice.exchangeItems ?? [], input.userId);

  // Payments: the edit form states the total paid; otherwise keep what was recorded.
  let paid: bigint;
  if (input.payments) {
    paid = sumPayments(input.payments);
    if (paid > totals.grandTotal) throw badRequest('payment_exceeds_total', 'Payment amount cannot exceed the grand total');
    await tx.delete(payments).where(eq(payments.invoiceId, id));
    await insertPayments(tx, id, input.payments, input.userId);
  } else {
    paid = toPaise(invoice.amountPaid);
    if (paid > totals.grandTotal) {
      throw badRequest('payment_exceeds_total', 'Amount already paid is more than the new grand total. Update the payment too.');
    }
  }

  const [updated] = await tx
    .update(invoices)
    .set({
      totalWeight: fromMilligrams(totals.totalWeightMg),
      goldAmount: fromPaise(totals.goldAmount),
      makingCharges: fromPaise(totals.makingCharges),
      subtotal: fromPaise(totals.subtotal),
      itemDiscount: fromPaise(totals.itemDiscount),
      overallDiscount: fromPaise(totals.overallDiscount),
      discount: fromPaise(totals.discount),
      gstRate: fromPaise(totals.gstRateX100),
      gstType: totals.gstRateX100 > 0n ? (input.gstType && input.gstType !== 'none' ? input.gstType : 'cgst_sgst') : 'none',
      sellerGstin: input.sellerGstin === undefined ? invoice.sellerGstin : input.sellerGstin,
      customerGstin: input.customerGstin === undefined ? invoice.customerGstin : input.customerGstin,
      gstAmount: fromPaise(totals.gstAmount),
      exchangeItems: received,
      exchangeAmount: fromPaise(totals.exchangeAmount),
      grandTotal: fromPaise(totals.grandTotal),
      amountPaid: fromPaise(paid),
      paymentStatus: paymentStatus(paid, totals.grandTotal),
      notes: input.notes ?? invoice.notes,
      invoiceDate: input.invoiceDate ?? invoice.invoiceDate,
    })
    .where(eq(invoices.id, id))
    .returning();
  return updated;
}

/** Records an additional payment against an existing invoice (row-locked). */
export async function addPayment(tx: Tx, invoiceId: number, payment: PaymentInput & { date?: Date }, userId: number) {
  const locked = await tx.execute<{ id: number; grand_total: string; amount_paid: string }>(
    sql`SELECT id, grand_total, amount_paid FROM invoices WHERE id = ${invoiceId} FOR UPDATE`,
  );
  const inv = locked.rows[0];
  if (!inv) throw notFound('Invoice');
  await assertNotSilverBill(tx, invoiceId); // silver bills take payments on their own ledger
  const total = toPaise(inv.grand_total);
  const alreadyPaid = toPaise(inv.amount_paid);
  const amount = toPaise(payment.amount);
  if (amount <= 0n) throw badRequest('invalid_amount', 'Payment amount must be greater than zero');
  if (alreadyPaid + amount > total) {
    throw badRequest('payment_exceeds_total', `Payment exceeds the outstanding balance of ${fromPaise(total - alreadyPaid)}`);
  }
  const [row] = await tx
    .insert(payments)
    .values({
      invoiceId,
      amount: fromPaise(amount),
      paymentMethod: payment.method,
      paymentReference: payment.reference ?? null,
      paymentDate: payment.date ?? new Date(),
      receivedBy: userId,
    })
    .returning();
  const newPaid = alreadyPaid + amount;
  await tx
    .update(invoices)
    .set({ amountPaid: fromPaise(newPaid), paymentStatus: paymentStatus(newPaid, total) })
    .where(eq(invoices.id, invoiceId));
  return row;
}

/** Full invoice with items, payments, owner and creator - used for display / print. */
export async function getInvoiceDetail(db: DbOrTx, id: number) {
  const [inv] = await db
    .select({
      invoice: invoices,
      customer: {
        id: customers.id,
        name: customers.name,
        nameTa: customers.nameTa,
        nameHi: customers.nameHi,
        mobileNumber: customers.mobileNumber,
        email: customers.email,
      },
      party: {
        id: wholesaleParties.id,
        name: wholesaleParties.name,
        mobileNumber: wholesaleParties.mobileNumber,
        email: wholesaleParties.email,
        address: wholesaleParties.address,
        partyType: wholesaleParties.partyType,
      },
      createdByName: users.name,
    })
    .from(invoices)
    .leftJoin(customers, eq(customers.id, invoices.customerId))
    .leftJoin(wholesaleParties, eq(wholesaleParties.id, invoices.partyId))
    .leftJoin(users, eq(users.id, invoices.createdBy))
    .where(eq(invoices.id, id));
  if (!inv) throw notFound('Invoice');
  const itemRows = await db.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.id));
  // "Others" lines carry only the id of their tracking record; the supplier never goes out with a bill.
  const tracked = itemRows.some((i) => i.category === OTHERS && !i.productId) ? await externalPurchaseIds(db, id) : null;
  const items = tracked ? itemRows.map((i) => ({ ...i, externalPurchaseId: tracked.get(i.id) ?? null })) : itemRows;
  const paymentRows = await db
    .select({
      id: payments.id,
      amount: payments.amount,
      paymentMethod: payments.paymentMethod,
      paymentDate: payments.paymentDate,
      paymentReference: payments.paymentReference,
      receivedByName: users.name,
    })
    .from(payments)
    .leftJoin(users, eq(users.id, payments.receivedBy))
    .where(eq(payments.invoiceId, id))
    .orderBy(desc(payments.paymentDate));
  // Silver bills: parent / child links, the returns recorded on this bill (section B) and the
  // balances of the whole group (the parent with all its child bills).
  const rootId = inv.invoice.parentInvoiceId ?? id;
  const [rootOpened] = await db
    .select({ id: silverLedger.id })
    .from(silverLedger)
    .where(and(eq(silverLedger.invoiceId, rootId), eq(silverLedger.entryType, 'bill')));
  let silverBill = null;
  let parentInvoice = null;
  let childInvoices: unknown[] = [];
  let silverReturns: unknown[] = [];
  if (rootOpened) {
    const bal = await billBalance(db, rootId);
    const own = await db.execute<{ taken_pure: string; taken_gross: string; original: string }>(sql`
      SELECT COALESCE(sum(pure_weight) FILTER (WHERE entry_type = 'bill' AND invoice_id = ${id}), 0)::text AS taken_pure,
             COALESCE(sum(gross_weight) FILTER (WHERE entry_type = 'bill' AND invoice_id = ${id}), 0)::text AS taken_gross,
             COALESCE(sum(pure_weight) FILTER (WHERE entry_type = 'bill' AND invoice_id = ${rootId}), 0)::text AS original
      FROM silver_ledger WHERE invoice_id IN (${id}, ${rootId})
    `);
    silverBill = {
      original_pure: fromPureUnits(toPureUnits(own.rows[0].original)),
      taken_pure: fromPureUnits(toPureUnits(own.rows[0].taken_pure)),
      pure_credit: fromPureUnits(bal.credit),
      pure_outstanding: fromPureUnits(bal.outstanding),
      amount_outstanding: fromPaise(bal.amountOutstanding),
    };
    silverReturns = (
      await db.execute(sql`
        SELECT l.id, l.receipt_number, l.entry_type, l.entry_date, l.gross_weight, l.touch, l.pure_weight, l.amount, l.silver_rate, l.pieces, l.notes,
               -- Product returns: the product, from the stock movement written with the return.
               (SELECT p.product_name FROM stock_movements m JOIN products p ON p.id = m.product_id
                WHERE l.entry_type = 'product_return' AND m.reference_type = 'invoice' AND m.reference_id = l.invoice_id
                  AND m.movement_type = 'returned' AND m.quantity = l.pieces AND m.weight = l.gross_weight
                ORDER BY m.id LIMIT 1) AS product_name
        FROM silver_ledger l
        WHERE l.invoice_id = ${id} AND l.entry_type IN ('cash', 'return', 'product_return')
        ORDER BY l.entry_date, l.id
      `)
    ).rows;
    if (inv.invoice.parentInvoiceId) {
      const [p] = await db
        .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber, invoiceDate: invoices.invoiceDate })
        .from(invoices)
        .where(eq(invoices.id, inv.invoice.parentInvoiceId));
      parentInvoice = p ?? null;
    } else {
      childInvoices = await db
        .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber, invoiceDate: invoices.invoiceDate })
        .from(invoices)
        .where(eq(invoices.parentInvoiceId, id))
        .orderBy(asc(invoices.invoiceDate), asc(invoices.id));
    }
  }
  // Party's whole silver account around this bill (like an estimate's "Old balance" / "Bill closing"):
  // old = every entry made before this bill's first entry; closing = old + this bill's own entries.
  // Positive = the party has to give; negative = the shop has to give.
  let partyBalance = null;
  if (inv.invoice.partyId) {
    const r = await db.execute<{ first_id: number | null; old_pure: string; old_amount: string; bill_pure: string; bill_amount: string }>(sql`
      WITH first AS (SELECT min(id) AS id FROM silver_ledger WHERE invoice_id = ${id}),
      signed AS (
        SELECT l.id, l.invoice_id,
               CASE WHEN l.entry_type IN ('purchase', 'issue', 'bill', 'adjust_add') THEN 1 ELSE -1 END AS s,
               l.pure_weight,
               -- Older entries (silver given before bills carried rupees) have no amount: value their
               -- pure silver at their own rate, else at this bill's rate.
               COALESCE(l.amount, round(l.pure_weight * COALESCE(l.silver_rate, ${inv.invoice.silverRatePerGram}::numeric), 2)) AS amount
        FROM silver_ledger l WHERE l.party_id = ${inv.invoice.partyId}
      )
      SELECT (SELECT id FROM first) AS first_id,
             COALESCE(sum(s * pure_weight) FILTER (WHERE id < (SELECT id FROM first)), 0)::text AS old_pure,
             COALESCE(sum(s * amount) FILTER (WHERE id < (SELECT id FROM first)), 0)::text AS old_amount,
             COALESCE(sum(s * pure_weight) FILTER (WHERE invoice_id = ${id}), 0)::text AS bill_pure,
             COALESCE(sum(s * amount) FILTER (WHERE invoice_id = ${id}), 0)::text AS bill_amount
      FROM signed
    `);
    const b = r.rows[0];
    if (b?.first_id) {
      const oldPure = toPureUnits(b.old_pure);
      const oldAmount = toPaise(b.old_amount);
      partyBalance = {
        old_pure: fromPureUnits(oldPure),
        old_amount: fromPaise(oldAmount),
        closing_pure: fromPureUnits(oldPure + toPureUnits(b.bill_pure)),
        closing_amount: fromPaise(oldAmount + toPaise(b.bill_amount)),
      };
    }
  }
  return {
    ...inv.invoice,
    partyBalance,
    customer: inv.customer?.id ? inv.customer : null,
    party: inv.party?.id ? inv.party : null,
    createdByName: inv.createdByName,
    items,
    payments: paymentRows,
    silverBill,
    parentInvoice,
    childInvoices,
    silverReturns,
  };
}
