import { asc, desc, eq, sql } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../config/db.js';
import {
  customers,
  invoiceItems,
  invoices,
  payments,
  products,
  users,
  wholesaleParties,
} from '../models/schema.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';
import { calculateExchange, calculateLine, fromMilligrams, fromPaise, toMilligrams, toPaise } from '../utils/money.js';
import { getCurrentRate } from './goldRateService.js';
import { decrementStock, incrementStock, recordMovement, totalWeight } from './stockService.js';

export interface InvoiceItemInput {
  product_id?: number | null;
  product_name?: string | null;
  category: 'Tumbler' | 'Chain' | 'Anklet' | 'Ring';
  metal: 'gold' | 'silver';
  description?: string | null;
  weight: string;
  quantity: number;
  making_charges: string;
  discount: string;
}

export interface PaymentInput {
  amount: string;
  method: 'cash' | 'card' | 'upi' | 'bank_transfer' | 'cheque' | 'other';
  reference?: string | null;
}

export type GstType = 'none' | 'cgst_sgst' | 'igst';

/** Old item the customer gives in exchange (deducted from the bill). */
export interface ExchangeItemInput {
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
}

/** Resolves products and recalculates every line and total on the server (client totals are never trusted). */
async function computeInvoice(
  tx: Tx,
  items: InvoiceItemInput[],
  overallDiscountInput: string,
  gstRateInput: string | undefined,
  rates: { gold: string; silver: string },
  exchangeInput: ExchangeItemInput[] = [],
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
    lines.push({ item, productName, category, metal, lineRate, calc });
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
  invoice: { id: number; invoiceNumber: string; invoiceType: string; partyId: number | null },
  lines: Line[],
  userId: number,
) {
  for (const line of lines) {
    await tx.insert(invoiceItems).values({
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
    });

    if (line.item.product_id) {
      await decrementStock(tx, line.item.product_id, line.item.quantity, totalWeight(line.item.weight, line.item.quantity));
      await recordMovement(tx, {
        productId: line.item.product_id,
        movementType: 'sold',
        quantity: line.item.quantity,
        weight: totalWeight(line.item.weight, line.item.quantity),
        toPartyId: invoice.invoiceType === 'wholesale' ? invoice.partyId : null,
        referenceType: 'invoice',
        referenceId: invoice.id,
        createdBy: userId,
        remarks: `${invoice.invoiceType === 'retail' ? 'Retail' : 'Wholesale'} sale - ${invoice.invoiceNumber}`,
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
  if (input.type === 'retail') {
    const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, input.customerId!));
    if (!c) throw notFound('Customer');
  } else {
    const [p] = await tx
      .select({ id: wholesaleParties.id, isActive: wholesaleParties.isActive })
      .from(wholesaleParties)
      .where(eq(wholesaleParties.id, input.partyId!));
    if (!p) throw notFound('Wholesale party');
    if (!p.isActive) throw badRequest('party_inactive', 'This wholesale party is inactive');
  }

  const paidNow = sumPayments(input.payments ?? []);
  const { lines, totals, exchangeItems } = await computeInvoice(tx, input.items, input.overallDiscount, input.gstRate, {
    gold: rate.goldRatePerGram,
    silver: rate.silverRatePerGram,
  }, input.exchangeItems ?? []);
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

  await writeLines(tx, invoice, lines, input.userId);

  await insertPayments(tx, invoice.id, input.payments ?? [], input.userId);

  return invoice;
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

  // Put back stock taken by the old lines.
  const oldItems = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id));
  for (const old of oldItems) {
    if (!old.productId) continue;
    await incrementStock(tx, old.productId, old.quantity, totalWeight(old.weight, old.quantity));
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
  await writeLines(tx, invoice, lines, input.userId);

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
      exchangeItems,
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
  const items = await db.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.id));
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
  return {
    ...inv.invoice,
    customer: inv.customer?.id ? inv.customer : null,
    party: inv.party?.id ? inv.party : null,
    createdByName: inv.createdByName,
    items,
    payments: paymentRows,
  };
}
