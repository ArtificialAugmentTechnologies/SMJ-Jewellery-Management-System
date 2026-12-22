import type { Request, Response } from 'express';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseQuery, v } from '../middleware/validate.js';
import { badRequest } from '../utils/errors.js';

const querySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(), // exclusive upper bound
  type: z.enum(['retail', 'wholesale']).optional(),
  customer_id: z.coerce.number().int().positive().optional(),
  mobile: v.mobile.optional(),
});
type Q = z.infer<typeof querySchema>;

function dateRange(column: SQL, q: Q) {
  const f: SQL[] = [];
  if (q.from) f.push(sql`${column} >= ${q.from.toISOString()}`);
  if (q.to) f.push(sql`${column} < ${q.to.toISOString()}`);
  return f;
}

const and = (parts: SQL[]) => (parts.length ? sql.join(parts, sql` AND `) : sql`TRUE`);

const reports: Record<string, (q: Q) => SQL> = {
  'daily-sales': (q) => salesByPeriod('day', q),
  'monthly-sales': (q) => salesByPeriod('month', q),

  'retail-sales': (q) => invoiceRegister({ ...q, type: 'retail' }),
  'wholesale-sales': (q) => invoiceRegister({ ...q, type: 'wholesale' }),

  'customer-history': (q) => {
    const f = dateRange(sql`i.invoice_date`, q);
    f.push(sql`i.invoice_type = 'retail'`);
    if (q.customer_id) f.push(sql`c.id = ${q.customer_id}`);
    if (q.mobile) f.push(sql`c.mobile_number = ${q.mobile}`);
    return sql`
      SELECT c.name AS customer_name, c.mobile_number, i.invoice_number, i.invoice_date,
             ii.product_name, ii.category, ii.weight, ii.quantity, ii.gold_rate, ii.total_amount
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      JOIN customers c ON c.id = i.customer_id
      WHERE ${and(f)}
      ORDER BY c.name, i.invoice_date DESC, ii.id`;
  },

  'product-sales': (q) => {
    const f = dateRange(sql`i.invoice_date`, q);
    if (q.type) f.push(sql`i.invoice_type = ${q.type}`);
    return sql`
      SELECT ii.category, ii.product_name, ii.metal,
             sum(ii.quantity) AS quantity,
             sum(ii.weight * ii.quantity) AS total_weight,
             sum(ii.gold_amount) AS gold_amount,
             sum(ii.making_charges) AS making_charges,
             sum(ii.discount) AS discount,
             sum(ii.total_amount) AS total_amount
      FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
      WHERE ${and(f)}
      GROUP BY ii.category, ii.product_name, ii.metal
      ORDER BY total_amount DESC`;
  },

  /* ---- Purchase mode: silver bought from suppliers (separate from retail / wholesale sales). ---- */
  'purchase-register': (q) => sql`
    SELECT id AS purchase_id, purchase_number, supplier_name, supplier_mobile, purchase_date, silver_rate,
           total_weight, pure_in, pure_out, balance_pure, gst_amount, balance_amount
    FROM purchases
    WHERE ${and(dateRange(sql`purchase_date`, q))}
    ORDER BY purchase_date DESC, id DESC`,

  'purchase-daily': (q) => sql`
    SELECT to_char(date_trunc('day', purchase_date AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') AS period,
           count(*) AS purchases, sum(total_weight) AS total_weight, sum(pure_in) AS pure_in,
           sum(pure_out) AS pure_out, sum(balance_pure) AS balance_pure, sum(balance_amount) AS balance_amount
    FROM purchases
    WHERE ${and(dateRange(sql`purchase_date`, q))}
    GROUP BY 1
    ORDER BY 1 DESC`,

  'purchase-suppliers': (q) => sql`
    SELECT min(supplier_name) AS supplier_name, max(supplier_mobile) AS supplier_mobile,
           count(*) AS purchases, sum(total_weight) AS total_weight, sum(pure_in) AS pure_in,
           sum(pure_out) AS pure_out, sum(balance_pure) AS balance_pure, sum(balance_amount) AS balance_amount
    FROM purchases
    WHERE ${and(dateRange(sql`purchase_date`, q))}
    GROUP BY lower(supplier_name)
    ORDER BY balance_pure DESC`,

  'purchase-items': (q) => {
    const f = dateRange(sql`p.purchase_date`, q);
    f.push(sql`l.line_type = 'item'`);
    return sql`
      SELECT l.item_name, count(DISTINCT p.id) AS purchases, sum(l.weight) AS total_weight, sum(l.pure_weight) AS pure_weight
      FROM purchase_lines l JOIN purchases p ON p.id = l.purchase_id
      WHERE ${and(f)}
      GROUP BY l.item_name
      ORDER BY total_weight DESC`;
  },

  'stock-inward': (q) => movementReport('inward', q),
  'stock-outward': (q) => movementReport('outward', q),
  'returned-items': (q) => movementReport('returned', q),

  'outstanding-payments': (q) => {
    const f = dateRange(sql`i.invoice_date`, q);
    f.push(sql`i.grand_total > i.amount_paid`);
    if (q.type) f.push(sql`i.invoice_type = ${q.type}`);
    return sql`
      SELECT i.invoice_number, i.invoice_type, i.invoice_date,
             COALESCE(c.name, p.name) AS name,
             COALESCE(c.mobile_number, p.mobile_number) AS mobile_number,
             p.party_type,
             i.grand_total, i.amount_paid, (i.grand_total - i.amount_paid) AS balance, i.payment_status
      FROM invoices i
      LEFT JOIN customers c ON c.id = i.customer_id
      LEFT JOIN wholesale_parties p ON p.id = i.party_id
      WHERE ${and(f)}
      ORDER BY i.invoice_date`;
  },

  // Pure-silver balance per shopkeeper / line member, from entries up to the "to" date.
  'silver-balance': (q) => {
    const f = dateRange(sql`l.entry_date`, { ...q, from: undefined });
    return sql`
      SELECT p.name, p.mobile_number, p.party_type,
             COALESCE(sum(l.gross_weight) FILTER (WHERE l.entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) AS gross_given,
             COALESCE(sum(l.pure_weight)  FILTER (WHERE l.entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) AS pure_given,
             COALESCE(sum(l.gross_weight) FILTER (WHERE l.entry_type IN ('return', 'product_return')), 0) AS gross_received,
             COALESCE(sum(l.amount)       FILTER (WHERE l.entry_type = 'cash'), 0) AS cash_received,
             COALESCE(sum(l.pure_weight)  FILTER (WHERE l.entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) AS pure_received,
             COALESCE(sum(l.pure_weight)  FILTER (WHERE l.entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0)
               - COALESCE(sum(l.pure_weight) FILTER (WHERE l.entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) AS pure_outstanding
      FROM silver_ledger l JOIN wholesale_parties p ON p.id = l.party_id
      WHERE ${and(f)}
      GROUP BY p.id
      ORDER BY pure_outstanding DESC, p.name`;
  },

  // Every silver account entry in the period, date-wise, with the working behind it.
  'silver-ledger': (q) => {
    const f = dateRange(sql`l.entry_date`, q);
    return sql`
      SELECT l.entry_date, p.name, p.party_type, l.entry_type,
             l.gross_weight, l.touch, l.amount, l.silver_rate,
             CASE WHEN l.entry_type IN ('purchase', 'issue', 'bill', 'adjust_add') THEN l.pure_weight END AS pure_given,
             CASE WHEN l.entry_type NOT IN ('purchase', 'issue', 'bill', 'adjust_add') THEN l.pure_weight END AS pure_received,
             l.pieces, l.notes
      FROM silver_ledger l JOIN wholesale_parties p ON p.id = l.party_id
      WHERE ${and(f)}
      ORDER BY l.entry_date, l.id`;
  },

  // Final settlement receipts (Nil bills).
  settlements: (q) => {
    const f = dateRange(sql`s.settled_at`, q);
    return sql`
      SELECT s.receipt_number, s.settled_at, p.name, p.mobile_number, p.party_type,
             (s.summary->'money'->>'total')::numeric AS grand_total,
             (s.summary->'money'->>'paid')::numeric AS amount_paid,
             (s.summary->'silver'->>'pure_debit')::numeric AS pure_given,
             (s.summary->'silver'->>'pure_credit')::numeric AS pure_received
      FROM wholesale_settlements s JOIN wholesale_parties p ON p.id = s.party_id
      WHERE ${and(f)}
      ORDER BY s.settled_at DESC`;
  },
};

/**
 * Per-invoice figures the sales reports need. A wholesale bill's unpaid part is
 * "paid" into the customer's silver account (payment_method = 'silver_account');
 * that is not money received, so it is split out of amount_paid.
 */
const INVOICE_FIGURES = sql`
  (SELECT COALESCE(sum(pm.amount), 0) FROM payments pm
    WHERE pm.invoice_id = i.id AND pm.payment_method = 'silver_account') AS to_silver,
  (SELECT COALESCE(sum(ii.pure_weight), 0) FROM invoice_items ii WHERE ii.invoice_id = i.id) AS pure_w`;

function salesByPeriod(unit: 'day' | 'month', q: Q) {
  const f = dateRange(sql`i.invoice_date`, q);
  if (q.type) f.push(sql`i.invoice_type = ${q.type}`);
  // Group in Indian Standard Time so "daily" matches the shop's business day.
  const period = sql.raw(`to_char(date_trunc('${unit}', x.invoice_date AT TIME ZONE 'Asia/Kolkata'), '${unit === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM'}')`);
  // Retail / wholesale split only when both kinds are in the report; pure silver only for wholesale.
  const split = q.type
    ? sql``
    : sql`COALESCE(sum(x.grand_total) FILTER (WHERE x.invoice_type = 'retail'), 0) AS retail_total,
          COALESCE(sum(x.grand_total) FILTER (WHERE x.invoice_type = 'wholesale'), 0) AS wholesale_total,`;
  const silver =
    q.type === 'retail'
      ? sql``
      : sql`sum(x.pure_w) AS pure_weight,`;
  const toSilver = q.type === 'retail' ? sql`` : sql`, sum(x.to_silver) AS to_silver_account`;
  return sql`
    WITH x AS (
      SELECT i.*, ${INVOICE_FIGURES},
             COALESCE(c.name, p.name, '—') AS person
      FROM invoices i
      LEFT JOIN customers c ON c.id = i.customer_id
      LEFT JOIN wholesale_parties p ON p.id = i.party_id
      WHERE ${and(f)}
    )
    SELECT ${period} AS period,
           x.person AS name,
           string_agg(x.invoice_number, ', ' ORDER BY x.invoice_date) AS invoice_numbers,
           -- Bills behind the row, so the page can link the name to them (not exported).
           json_agg(json_build_object('id', x.id, 'number', x.invoice_number) ORDER BY x.invoice_date) AS bill_refs,
           count(*) AS invoices,
           ${split}
           sum(x.total_weight) AS total_weight,
           ${silver}
           sum(x.discount) AS discount,
           sum(x.gst_amount) AS gst_amount,
           sum(x.grand_total) AS grand_total,
           sum(x.amount_paid - x.to_silver) AS amount_paid
           ${toSilver},
           sum(x.grand_total - x.amount_paid) AS balance
    FROM x
    GROUP BY 1, 2
    ORDER BY 1 DESC, 2`;
}

function invoiceRegister(q: Q) {
  const f = dateRange(sql`i.invoice_date`, q);
  f.push(sql`i.invoice_type = ${q.type!}`);
  const wholesale = q.type === 'wholesale';
  return sql`
    WITH x AS (
      SELECT i.*, ${INVOICE_FIGURES}
      FROM invoices i
      WHERE ${and(f)}
    )
    SELECT x.invoice_number, x.invoice_date,
           COALESCE(c.name, p.name) AS name,
           COALESCE(c.mobile_number, p.mobile_number) AS mobile_number,
           x.total_weight, ${wholesale ? sql`x.pure_w AS pure_weight,` : sql``}
           x.gold_amount, x.making_charges, x.discount, x.gst_amount, x.grand_total,
           (x.amount_paid - x.to_silver) AS amount_paid,
           ${wholesale ? sql`x.to_silver AS to_silver_account,` : sql``}
           (x.grand_total - x.amount_paid) AS balance,
           x.payment_status
    FROM x
    LEFT JOIN customers c ON c.id = x.customer_id
    LEFT JOIN wholesale_parties p ON p.id = x.party_id
    ORDER BY x.invoice_date DESC`;
}

function movementReport(type: 'inward' | 'outward' | 'returned', q: Q) {
  const f = dateRange(sql`m.movement_date`, q);
  f.push(sql`m.movement_type = ${type}`);
  // Stock put back by editing a saved bill is not a party return.
  if (type === 'returned') f.push(sql`m.reference_type IS DISTINCT FROM 'invoice'`);
  return sql`
    SELECT m.movement_date, p.product_name, p.category, m.quantity, m.weight,
           m.unit_price, m.supplier_details,
           COALESCE(tp.name, fp.name) AS party_name,
           u.name AS recorded_by, m.remarks
    FROM stock_movements m
    JOIN products p ON p.id = m.product_id
    LEFT JOIN wholesale_parties tp ON tp.id = m.to_party_id
    LEFT JOIN wholesale_parties fp ON fp.id = m.from_party_id
    LEFT JOIN users u ON u.id = m.created_by
    WHERE ${and(f)}
    ORDER BY m.movement_date DESC, m.id DESC`;
}

export const REPORT_NAMES = Object.keys(reports);

export async function runReport(req: Request, res: Response) {
  const name = String(req.params.report);
  const build = reports[name];
  if (!build) throw badRequest('unknown_report', `Unknown report "${name}"`);
  const q = parseQuery(querySchema, req);
  const result = await getDb().execute(sql`${build(q)} LIMIT 5000`);
  res.json({ report: name, data: result.rows });
}
