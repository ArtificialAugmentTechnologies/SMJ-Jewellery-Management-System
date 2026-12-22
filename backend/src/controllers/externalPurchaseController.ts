import type { Request, Response } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseBody, parseId, parseQuery, v } from '../middleware/validate.js';
import { EXTERNAL_STATUSES, externalPurchases } from '../models/schema.js';
import { notFound } from '../utils/errors.js';
import { externalPurchaseDate } from './invoiceController.js';

const text = z.string().trim().max(150).optional();
const listSchema = z.object({
  /** Purchase ID, bill number, customer, mobile, product or supplier. */
  search: text,
  supplier: text,
  customer: text,
  product: text,
  status: z.enum(EXTERNAL_STATUSES).optional(),
  invoice_id: z.coerce.number().int().positive().optional(),
  /** Sale (bill) date. */
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  ...v.pagination,
});

const FROM = sql`
  FROM external_purchases e
  JOIN invoices i ON i.id = e.invoice_id
  LEFT JOIN customers c ON c.id = i.customer_id`;
const COLUMNS = sql`
  e.id, e.purchase_number, e.invoice_id, e.invoice_item_id, i.invoice_number, i.invoice_date AS sale_date,
  c.name AS customer_name, c.name_ta AS customer_name_ta, c.name_hi AS customer_name_hi, c.mobile_number AS customer_mobile,
  e.product_name, e.supplier_name, e.metal, e.weight, e.quantity, (e.weight * e.quantity) AS total_weight,
  e.purchase_date, e.status, e.notes, e.created_at`;

export async function listExternalPurchases(req: Request, res: Response) {
  const q = parseQuery(listSchema, req);
  const like = (s: string) => `%${s}%`;
  const f = [sql`TRUE`];
  if (q.search) {
    const s = like(q.search);
    f.push(sql`(e.purchase_number ILIKE ${s} OR i.invoice_number ILIKE ${s} OR c.name ILIKE ${s} OR c.mobile_number ILIKE ${s}
               OR e.product_name ILIKE ${s} OR e.supplier_name ILIKE ${s})`);
  }
  if (q.supplier) f.push(sql`e.supplier_name ILIKE ${like(q.supplier)}`);
  if (q.customer) f.push(sql`c.name ILIKE ${like(q.customer)}`);
  if (q.product) f.push(sql`e.product_name ILIKE ${like(q.product)}`);
  if (q.status) f.push(sql`e.status = ${q.status}`);
  if (q.invoice_id) f.push(sql`e.invoice_id = ${q.invoice_id}`);
  if (q.from) f.push(sql`i.invoice_date >= ${q.from.toISOString()}`);
  if (q.to) f.push(sql`i.invoice_date < ${q.to.toISOString()}`);
  const where = sql.join(f, sql` AND `);
  const db = getDb();
  const rows = await db.execute(sql`
    SELECT ${COLUMNS} ${FROM} WHERE ${where}
    ORDER BY i.invoice_date DESC, e.id DESC LIMIT ${q.limit} OFFSET ${q.offset}`);
  // Products and weight count what has actually been bought, so pending records are left out of them.
  const totals = await db.execute<Record<string, string | number>>(sql`
    SELECT count(*)::int AS total,
           COALESCE(sum(e.quantity) FILTER (WHERE e.status <> 'pending'), 0)::int AS products,
           COALESCE(sum(e.weight * e.quantity) FILTER (WHERE e.status <> 'pending'), 0) AS weight,
           count(*) FILTER (WHERE e.status = 'pending')::int AS pending,
           count(*) FILTER (WHERE e.status = 'completed')::int AS completed
    ${FROM} WHERE ${where}`);
  res.json({ data: rows.rows, total: Number(totals.rows[0].total), summary: totals.rows[0] });
}

async function detail(id: number) {
  const r = await getDb().execute(sql`
    SELECT ${COLUMNS}, ii.total_amount AS sale_amount, u.name AS created_by_name
    ${FROM}
    LEFT JOIN invoice_items ii ON ii.id = e.invoice_item_id
    LEFT JOIN users u ON u.id = e.created_by
    WHERE e.id = ${id}`);
  if (!r.rows[0]) throw notFound('External purchase');
  return r.rows[0];
}

export async function getExternalPurchase(req: Request, res: Response) {
  res.json({ data: await detail(parseId(req)) });
}

/** Product, weight and quantity belong to the bill and are changed there; this is the tracking part. */
const updateSchema = z.object({
  supplier_name: z.string().trim().min(1, 'Enter the supplier shop name').max(150).optional(),
  status: z.enum(EXTERNAL_STATUSES).optional(),
  purchase_date: externalPurchaseDate,
  notes: v.optionalText(1000),
});

export async function updateExternalPurchase(req: Request, res: Response) {
  const id = parseId(req);
  const body = parseBody(updateSchema, req);
  await getDb().transaction(async (tx) => {
    const [current] = await tx.select().from(externalPurchases).where(eq(externalPurchases.id, id)).for('update');
    if (!current) throw notFound('External purchase');
    const status = body.status ?? current.status;
    // Pending = not bought yet, so it has no purchase date; anything later has one (today unless given).
    const date = body.purchase_date === undefined ? current.purchaseDate : body.purchase_date;
    await tx
      .update(externalPurchases)
      .set({
        status,
        purchaseDate: status === 'pending' ? null : (date ?? new Date()),
        ...(body.supplier_name !== undefined && { supplierName: body.supplier_name }),
        ...(body.notes !== undefined && { notes: body.notes }),
        updatedAt: new Date(),
      })
      .where(eq(externalPurchases.id, id));
  });
  res.json({ data: await detail(id) });
}
