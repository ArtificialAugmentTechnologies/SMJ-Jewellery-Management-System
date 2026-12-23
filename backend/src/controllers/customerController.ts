import type { Request, Response } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseBody, parseId, parseQuery, v } from '../middleware/validate.js';
import { customers } from '../models/schema.js';
import { conflict, notFound } from '../utils/errors.js';

const createSchema = z.object({
  name: v.name,
  name_ta: v.optionalText(120),
  name_hi: v.optionalText(120),
  email: v.optionalEmail,
  mobile_number: v.mobile,
});

const updateSchema = z.object({
  name: v.name.optional(),
  name_ta: v.optionalText(120),
  name_hi: v.optionalText(120),
  email: v.optionalEmail,
  mobile_number: v.mobile.optional(),
});

const listSchema = z.object({
  search: z.string().trim().max(100).optional(),
  /** recent = newest customers first (default). */
  sort: z.enum(['recent', 'name', 'bills', 'purchases', 'last_purchase']).default('recent'),
  /** with = customers who have at least one bill, without = customers with none. */
  has_bills: z.enum(['with', 'without']).optional(),
  /** Customers who bought something in this period (`to` is exclusive). */
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  ...v.pagination,
});

const ORDER = {
  recent: sql`c.created_at DESC, c.id DESC`,
  name: sql`lower(c.name) ASC, c.id ASC`,
  bills: sql`COALESCE(s.invoice_count, 0) DESC, lower(c.name) ASC`,
  purchases: sql`COALESCE(s.total_purchases, 0) DESC, lower(c.name) ASC`,
  last_purchase: sql`s.last_purchase DESC NULLS LAST, lower(c.name) ASC`,
} as const;

export async function listCustomers(req: Request, res: Response) {
  const q = parseQuery(listSchema, req);
  const db = getDb();
  const f = [sql`TRUE`];
  if (q.search) {
    const s = '%' + q.search + '%';
    f.push(sql`(c.name ILIKE ${s} OR c.name_ta ILIKE ${s} OR c.name_hi ILIKE ${s} OR c.mobile_number ILIKE ${s} OR c.email ILIKE ${s})`);
  }
  if (q.has_bills === 'with') f.push(sql`EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id = c.id)`);
  if (q.has_bills === 'without') f.push(sql`NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id = c.id)`);
  if (q.from || q.to) {
    f.push(sql`EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id = c.id
                ${q.from ? sql`AND i.invoice_date >= ${q.from.toISOString()}` : sql``}
                ${q.to ? sql`AND i.invoice_date < ${q.to.toISOString()}` : sql``})`);
  }
  const where = sql.join(f, sql` AND `);
  // Totals per customer are computed once in a grouped join (each figure counts that customer's own bills).
  const rows = await db.execute(sql`
    SELECT c.id, c.name, c.name_ta AS "nameTa", c.name_hi AS "nameHi", c.email, c.mobile_number AS "mobileNumber", c.created_at AS "createdAt",
           COALESCE(s.invoice_count, 0)::int AS "invoiceCount",
           COALESCE(s.total_purchases, 0) AS "totalPurchases",
           s.last_purchase AS "lastPurchase"
    FROM customers c
    LEFT JOIN (
      SELECT customer_id, count(*) AS invoice_count, sum(grand_total) AS total_purchases, max(invoice_date) AS last_purchase
      FROM invoices WHERE customer_id IS NOT NULL GROUP BY customer_id
    ) s ON s.customer_id = c.id
    WHERE ${where}
    ORDER BY ${ORDER[q.sort]}
    LIMIT ${q.limit} OFFSET ${q.offset}
  `);
  const totals = await db.execute<{ total: number | string }>(sql`SELECT count(*) AS total FROM customers c WHERE ${where}`);
  res.json({ data: rows.rows, total: Number(totals.rows[0].total) });
}

async function customerWithHistory(id: number) {
  const db = getDb();
  const [customer] = await db.select().from(customers).where(eq(customers.id, id));
  if (!customer) return null;
  const invoicesResult = await db.execute(sql`
    SELECT id, invoice_number, invoice_date, total_weight, grand_total, amount_paid, payment_status
    FROM invoices WHERE customer_id = ${id}
    ORDER BY invoice_date DESC, id DESC
  `);
  const productsResult = await db.execute(sql`
    SELECT ii.id, ii.product_name, ii.category, ii.metal, ii.weight, ii.quantity, ii.total_amount,
           i.invoice_number, i.invoice_date, i.id AS invoice_id
    FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
    WHERE i.customer_id = ${id}
    ORDER BY i.invoice_date DESC, ii.id
    LIMIT 100
  `);
  const statsResult = await db.execute(sql`
    SELECT count(*) AS invoice_count,
           COALESCE(sum(grand_total), 0) AS total_purchases,
           COALESCE(sum(grand_total - amount_paid), 0) AS outstanding
    FROM invoices WHERE customer_id = ${id}
  `);
  return {
    ...customer,
    stats: statsResult.rows[0],
    invoices: invoicesResult.rows,
    purchasedProducts: productsResult.rows,
  };
}

/** Retail step 1: look up a customer by mobile number. */
export async function lookupByMobile(req: Request, res: Response) {
  const { mobile } = parseQuery(z.object({ mobile: v.mobile }), req);
  const [c] = await getDb().select({ id: customers.id }).from(customers).where(eq(customers.mobileNumber, mobile));
  res.json({ found: !!c, data: c ? await customerWithHistory(c.id) : null });
}

export async function getCustomer(req: Request, res: Response) {
  const data = await customerWithHistory(parseId(req));
  if (!data) throw notFound('Customer');
  res.json({ data });
}

export async function createCustomer(req: Request, res: Response) {
  const body = parseBody(createSchema, req);
  const db = getDb();
  const [existing] = await db.select().from(customers).where(eq(customers.mobileNumber, body.mobile_number));
  if (existing) {
    throw conflict('duplicate_mobile', 'A customer with this mobile number already exists', { customer: existing });
  }
  const [row] = await db
    .insert(customers)
    .values({
      name: body.name,
      nameTa: body.name_ta || null,
      nameHi: body.name_hi || null,
      email: body.email ?? null,
      mobileNumber: body.mobile_number,
    })
    .returning();
  res.status(201).json({ data: row });
}

export async function updateCustomer(req: Request, res: Response) {
  const id = parseId(req);
  const body = parseBody(updateSchema, req);
  const [row] = await getDb()
    .update(customers)
    .set({
      ...(body.name !== undefined && { name: body.name }),
      ...(body.name_ta !== undefined && { nameTa: body.name_ta || null }),
      ...(body.name_hi !== undefined && { nameHi: body.name_hi || null }),
      ...(body.email !== undefined && { email: body.email }),
      ...(body.mobile_number !== undefined && { mobileNumber: body.mobile_number }),
      updatedAt: new Date(),
    })
    .where(eq(customers.id, id))
    .returning();
  if (!row) throw notFound('Customer');
  res.json({ data: row });
}
