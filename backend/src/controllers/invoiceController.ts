import type { Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseBody, parseId, parseQuery, v } from '../middleware/validate.js';
import { ALL_CATEGORIES, METALS, PAYMENT_METHODS } from '../models/schema.js';
import { addPayment, createChildBill, createInvoice, getInvoiceDetail, updateInvoice } from '../services/invoiceService.js';

/** Date a product was bought from another shop: null = not bought yet; never in the future (a day's slack for time zones). */
export const externalPurchaseDate = z
  .union([z.null(), z.coerce.date()])
  .refine((d) => !d || d.getTime() <= Date.now() + 86_400_000, 'The purchase date cannot be in the future')
  .optional();

const itemSchema = z.object({
  product_id: z.coerce.number().int().positive().optional().nullable(),
  product_name: v.optionalText(150),
  category: z.enum(ALL_CATEGORIES),
  metal: z.enum(METALS).default('gold'),
  description: v.optionalText(1000),
  weight: v.decimal(3, { positive: true, max: 100_000 }),
  quantity: v.int(1, 10_000),
  making_charges: v.decimal(2, { max: 100_000_000 }).default('0'),
  discount: v.decimal(2, { max: 100_000_000 }).default('0'),
  /** Silver bills (shopkeeper / line member): purity % of the line; 100% when left out. */
  touch: v.decimal(2, { positive: true, max: 100 }).optional().nullable(),
  /** Retail "Others" line: bought from another shop. Tracked internally, never returned with the bill. */
  supplier_name: v.optionalText(150),
  purchase_date: externalPurchaseDate,
  external_purchase_id: z.coerce.number().int().positive().optional().nullable(),
  /** Piece labels scanned for this line: those exact pieces go out of stock. */
  piece_barcodes: z.array(v.barcode).max(10_000).optional(),
});

const paymentSchema = z.object({
  amount: v.decimal(2, { max: 1_000_000_000 }),
  method: z.enum(PAYMENT_METHODS),
  reference: v.optionalText(120),
});

const exchangeSchema = z.object({
  /** item = old jewellery; silver = pure silver given in exchange (gross × touch, valued at the rate). */
  kind: z.enum(['item', 'silver']).default('item'),
  item_name: z.string().trim().min(1, 'Enter the old item name').max(150),
  category: z.enum(ALL_CATEGORIES).optional().nullable(),
  metal: z.enum(METALS).optional().nullable(),
  /** Shop product it matches (name only; stock is not changed). */
  product_id: z.coerce.number().int().positive().optional().nullable(),
  description: v.optionalText(500),
  weight: v.decimal(3, { positive: true, max: 100_000 }),
  less_weight: v.decimal(3, { max: 100_000 }).default('0'),
  touch: v.decimal(2, { positive: true, max: 100 }),
  rate: v.decimal(2, { positive: true, max: 10_000_000 }),
  /** Category Others: pieces received (the weight is for all of them together). */
  quantity: v.int(1, 10_000).default(1),
  /** Category Others: purity as marked or stated (925, 22K). */
  purity: v.optionalText(20),
});

export const GST_TYPES = ['none', 'cgst_sgst', 'igst'] as const;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const gstin = z
  .string()
  .trim()
  .toUpperCase()
  .refine((s) => s === '' || GSTIN_RE.test(s), 'Enter a valid 15-character GSTIN')
  .transform((s) => s || null)
  .optional()
  .nullable();

/** GST fields for the service. A GST type with no rate uses 3% (GST on jewellery). */
function gstOf(body: { gst_rate: string; gst_type?: (typeof GST_TYPES)[number]; seller_gstin?: string | null; customer_gstin?: string | null }) {
  const type = body.gst_type ?? (Number(body.gst_rate) > 0 ? 'cgst_sgst' : 'none');
  const rate = type === 'none' ? '0' : Number(body.gst_rate) > 0 ? body.gst_rate : '3';
  return { gstType: type, gstRate: rate, sellerGstin: body.seller_gstin ?? null, customerGstin: body.customer_gstin ?? null };
}

const baseInvoiceSchema = {
  gold_rate_id: z.coerce.number().int().positive().optional().nullable(),
  items: z.array(itemSchema).min(1, 'Add at least one product').max(100),
  overall_discount: v.decimal(2, { max: 1_000_000_000 }).default('0'),
  /** Optional GST %, 0 = no GST. Indian GST on jewellery is 3%. */
  gst_rate: v.decimal(2, { max: 28 }).default('0'),
  /** CGST + SGST for Tamil Nadu customers, IGST for other states. Defaults from gst_rate when absent. */
  gst_type: z.enum(GST_TYPES).optional(),
  /** Shop's GSTIN (printed under the logo) and the customer's (printed beside the date). */
  seller_gstin: gstin,
  customer_gstin: gstin,
  /** Single payment (older clients). */
  payment: paymentSchema.optional().nullable(),
  /** Split payment, e.g. part cash + part UPI/GPay. Takes precedence over `payment`. */
  payments: z.array(paymentSchema).max(10).optional().nullable(),
  notes: v.optionalText(1000),
  /** Bill date; defaults to now. Today or up to 10 days back (never a future date). */
  invoice_date: v.dateTime,
  /** Old items the customer hands in; their value is deducted from the bill. */
  exchange_items: z.array(exchangeSchema).max(20).optional(),
};

type PaymentBody = z.infer<typeof paymentSchema>;
/** Normalises `payments` / legacy `payment` into one list (undefined = not given). */
function paymentsOf(body: { payment?: PaymentBody | null; payments?: PaymentBody[] | null }) {
  if (body.payments) return body.payments;
  if (body.payment) return [body.payment];
  if (body.payment === null || body.payments === null) return [];
  return undefined;
}

const retailSchema = z.object({ customer_id: z.coerce.number().int().positive(), ...baseInvoiceSchema });
const wholesaleSchema = z.object({ party_id: z.coerce.number().int().positive(), ...baseInvoiceSchema });

export async function createRetailInvoice(req: Request, res: Response) {
  const body = parseBody(retailSchema, req);
  const db = getDb();
  const invoice = await db.transaction((tx) =>
    createInvoice(tx, {
      type: 'retail',
      customerId: body.customer_id,
      goldRateId: body.gold_rate_id,
      items: body.items,
      overallDiscount: body.overall_discount,
      ...gstOf(body),
      payments: paymentsOf(body),
      notes: body.notes,
      invoiceDate: body.invoice_date,
      exchangeItems: body.exchange_items,
      userId: req.user!.id,
    }),
  );
  res.status(201).json({ data: await getInvoiceDetail(db, invoice.id) });
}

export async function createWholesaleInvoice(req: Request, res: Response) {
  const body = parseBody(wholesaleSchema, req);
  const db = getDb();
  const invoice = await db.transaction((tx) =>
    createInvoice(tx, {
      type: 'wholesale',
      partyId: body.party_id,
      goldRateId: body.gold_rate_id,
      items: body.items,
      overallDiscount: body.overall_discount,
      ...gstOf(body),
      payments: paymentsOf(body),
      notes: body.notes,
      invoiceDate: body.invoice_date,
      exchangeItems: body.exchange_items,
      userId: req.user!.id,
    }),
  );
  res.status(201).json({ data: await getInvoiceDetail(db, invoice.id) });
}

const { gold_rate_id: _ignored, ...editFields } = baseInvoiceSchema;
const updateSchema = z.object(editFields);

/** Edits a saved invoice (admin only). Number, date, owner and billed rates are kept. */
export async function editInvoice(req: Request, res: Response) {
  const id = parseId(req);
  const body = parseBody(updateSchema, req);
  const db = getDb();
  await db.transaction((tx) =>
    updateInvoice(tx, id, {
      items: body.items,
      overallDiscount: body.overall_discount,
      ...gstOf(body),
      payments: paymentsOf(body),
      notes: body.notes,
      invoiceDate: body.invoice_date,
      exchangeItems: body.exchange_items,
      userId: req.user!.id,
    }),
  );
  res.json({ data: await getInvoiceDetail(db, id) });
}

export async function getInvoice(req: Request, res: Response) {
  res.json({ data: await getInvoiceDetail(getDb(), parseId(req)) });
}

const listSchema = z.object({
  type: z.enum(['retail', 'wholesale']).optional(),
  search: z.string().trim().max(100).optional(), // invoice number, customer / party name or mobile
  invoice_number: z.string().trim().max(30).optional(),
  customer_id: z.coerce.number().int().positive().optional(),
  party_id: z.coerce.number().int().positive().optional(),
  // 'outstanding' = partly paid or unpaid (anything with a balance due).
  payment_status: z.enum(['paid', 'partial', 'unpaid', 'outstanding']).optional(),
  /** 'yes' = bills that charged GST, 'no' = bills without GST. */
  gst: z.enum(['yes', 'no']).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  ...v.pagination,
});

export async function listInvoices(req: Request, res: Response) {
  const q = parseQuery(listSchema, req);
  const f = [sql`TRUE`];
  if (q.type) f.push(sql`i.invoice_type = ${q.type}`);
  if (q.invoice_number) f.push(sql`i.invoice_number ILIKE ${'%' + q.invoice_number + '%'}`);
  if (q.customer_id) f.push(sql`i.customer_id = ${q.customer_id}`);
  if (q.party_id) f.push(sql`i.party_id = ${q.party_id}`);
  if (q.payment_status === 'outstanding') f.push(sql`i.payment_status IN ('partial', 'unpaid')`);
  else if (q.payment_status) f.push(sql`i.payment_status = ${q.payment_status}`);
  if (q.gst === 'yes') f.push(sql`i.gst_amount > 0`);
  if (q.gst === 'no') f.push(sql`i.gst_amount = 0`);
  if (q.from) f.push(sql`i.invoice_date >= ${q.from.toISOString()}`);
  if (q.to) f.push(sql`i.invoice_date < ${q.to.toISOString()}`);
  if (q.search) {
    const s = '%' + q.search + '%';
    f.push(sql`(i.invoice_number ILIKE ${s} OR c.name ILIKE ${s} OR c.mobile_number ILIKE ${s}
               OR p.name ILIKE ${s} OR p.mobile_number ILIKE ${s})`);
  }
  const where = sql.join(f, sql` AND `);
  const db = getDb();
  const rows = await db.execute(sql`
    SELECT i.id, i.invoice_number, i.invoice_type, i.invoice_date, i.total_weight, i.grand_total,
           i.amount_paid, i.payment_status, i.gst_amount,
           COALESCE(c.name, p.name) AS owner_name,
           c.name_ta AS owner_name_ta, c.name_hi AS owner_name_hi,
           COALESCE(c.mobile_number, p.mobile_number) AS owner_mobile
    FROM invoices i
    LEFT JOIN customers c ON c.id = i.customer_id
    LEFT JOIN wholesale_parties p ON p.id = i.party_id
    WHERE ${where}
    ORDER BY i.invoice_date DESC, i.id DESC
    LIMIT ${q.limit} OFFSET ${q.offset}
  `);
  const totals = await db.execute(sql`
    SELECT count(*) AS total, COALESCE(sum(i.grand_total), 0) AS sum_grand_total,
           COALESCE(sum(i.total_weight), 0) AS sum_weight, COALESCE(sum(i.gst_amount), 0) AS sum_gst
    FROM invoices i
    LEFT JOIN customers c ON c.id = i.customer_id
    LEFT JOIN wholesale_parties p ON p.id = i.party_id
    WHERE ${where}
  `);
  res.json({ data: rows.rows, ...totals.rows[0], total: Number(totals.rows[0].total) });
}

const addPaymentSchema = paymentSchema.extend({ date: v.dateTime });

export async function recordPayment(req: Request, res: Response) {
  const id = parseId(req);
  const body = parseBody(addPaymentSchema, req);
  const db = getDb();
  await db.transaction((tx) =>
    addPayment(tx, id, { amount: body.amount, method: body.method, reference: body.reference, date: body.date }, req.user!.id),
  );
  res.status(201).json({ data: await getInvoiceDetail(db, id) });
}

// Rs per gram, up to 5 decimals (a per-kg rate / 1000, e.g. 178.575).
const rate = v.decimal(5, { positive: true, max: 1_000_000 });
const childBillSchema = z.object({
  date: v.dateTime,
  /** Section A: silver / products taken on this visit. */
  items: z.array(itemSchema).max(100).default([]),
  /** Section B: returns - pure silver (gross + touch), cash, or product pieces. */
  returns: z
    .array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('silver'), gross_weight: v.decimal(3, { positive: true, max: 10_000_000 }), touch: v.decimal(2, { positive: true, max: 100 }), rate }),
        z.object({ type: z.literal('cash'), amount: v.decimal(2, { positive: true, max: 1_000_000_000 }), rate, method: z.enum(PAYMENT_METHODS).optional() }),
        // Pieces billed on this bill: valued as billed, so touch / rate are optional (and ignored).
        z.object({
          type: z.literal('product'),
          product_id: z.coerce.number().int().positive(),
          quantity: v.int(1, 100_000),
          touch: v.decimal(2, { positive: true, max: 100 }).optional(),
          rate: rate.optional(),
        }),
      ]),
    )
    .max(50)
    .default([]),
  notes: v.optionalText(1000),
});

/** A child bill on a parent silver bill (the parent itself is never changed). */
export async function createChild(req: Request, res: Response) {
  const parentId = parseId(req);
  const body = parseBody(childBillSchema, req);
  const db = getDb();
  const child = await db.transaction((tx) =>
    createChildBill(tx, { parentId, date: body.date, items: body.items, returns: body.returns, notes: body.notes, userId: req.user!.id }),
  );
  res.status(201).json({ data: await getInvoiceDetail(db, child.id) });
}
