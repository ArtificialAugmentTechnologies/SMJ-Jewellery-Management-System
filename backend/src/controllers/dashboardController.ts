import type { Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseQuery } from '../middleware/validate.js';
import { getCurrentRate } from '../services/goldRateService.js';

// Optional: limit the sales figures, chart and recent bills to retail or wholesale (the app's mode switch).
const summarySchema = z.object({ type: z.enum(['retail', 'wholesale']).optional() });

export async function summary(req: Request, res: Response) {
  const { type } = parseQuery(summarySchema, req);
  const db = getDb();
  const onlyType = type ? sql`AND invoice_type = ${type}` : sql``;
  const onlyTypeI = type ? sql`AND i.invoice_type = ${type}` : sql``;
  const [counts, recent, rate, monthly, weekly, yearly] = await Promise.all([
    db.execute(sql`
      SELECT
        (SELECT count(*) FROM customers)                                                   AS total_customers,
        (SELECT count(*) FROM products)                                                    AS total_products,
        (SELECT COALESCE(sum(quantity), 0) FROM products)                                  AS available_stock,
        (SELECT COALESCE(sum(weight * quantity), 0) + COALESCE(sum(stock_weight), 0) FROM products) AS available_weight,
        (SELECT count(*) FROM invoices WHERE invoice_type = 'retail')                      AS retail_count,
        (SELECT count(*) FROM invoices
           WHERE invoice_date >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata')
                                  AT TIME ZONE 'Asia/Kolkata') ${onlyType})              AS today_count,
        (SELECT COALESCE(sum(grand_total), 0) FROM invoices WHERE invoice_type = 'retail')    AS retail_total,
        (SELECT count(*) FROM invoices WHERE invoice_type = 'wholesale')                   AS wholesale_count,
        (SELECT COALESCE(sum(grand_total), 0) FROM invoices WHERE invoice_type = 'wholesale') AS wholesale_total,
        (SELECT COALESCE(sum(grand_total), 0) FROM invoices
           WHERE invoice_date >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata')
                                  AT TIME ZONE 'Asia/Kolkata') ${onlyType})              AS today_sales,
        (SELECT COALESCE(sum(grand_total - amount_paid), 0) FROM invoices WHERE TRUE ${onlyType}) AS outstanding,
        (SELECT count(*) FROM invoices WHERE gst_amount > 0 ${onlyType})                   AS gst_count,
        (SELECT COALESCE(sum(gst_amount), 0) FROM invoices WHERE gst_amount > 0 ${onlyType}) AS gst_amount,
        (SELECT COALESCE(sum(grand_total), 0) FROM invoices WHERE gst_amount > 0 ${onlyType}) AS gst_sales,
        (SELECT count(*) FROM wholesale_parties WHERE is_active)                           AS active_parties,
        -- Pure silver still owed by shopkeepers / line members, and the physical weight given out.
        (SELECT COALESCE(sum(CASE WHEN entry_type IN ('purchase', 'issue', 'bill', 'adjust_add') THEN pure_weight ELSE -pure_weight END), 0)
           FROM silver_ledger)                                                              AS silver_outstanding,
        (SELECT COALESCE(sum(gross_weight) FILTER (WHERE entry_type IN ('purchase', 'issue', 'bill', 'adjust_add')), 0) FROM silver_ledger) AS silver_gross_given,
        (SELECT COALESCE(sum(gross_weight) FILTER (WHERE entry_type IN ('return', 'product_return')), 0) FROM silver_ledger) AS silver_gross_received,
        (SELECT count(DISTINCT party_id) FROM silver_ledger)                               AS silver_accounts
    `),
    db.execute(sql`
      SELECT i.id, i.invoice_number, i.invoice_type, i.invoice_date, i.grand_total, i.payment_status,
             COALESCE(c.name, p.name) AS owner_name,
             c.name_ta AS owner_name_ta, c.name_hi AS owner_name_hi,
             COALESCE(c.mobile_number, p.mobile_number) AS owner_mobile
      FROM invoices i
      LEFT JOIN customers c ON c.id = i.customer_id
      LEFT JOIN wholesale_parties p ON p.id = i.party_id
      WHERE TRUE ${onlyTypeI}
      ORDER BY i.invoice_date DESC, i.id DESC
      LIMIT 8
    `),
    getCurrentRate(db),
    // Sales per calendar month (IST) for the last 12 months, newest first, including empty months.
    db.execute(sql`
      WITH months AS (
        SELECT generate_series(
                 date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') - interval '11 months',
                 date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata'),
                 interval '1 month') AS m
      )
      SELECT to_char(months.m, 'YYYY-MM') AS month,
             COALESCE(sum(i.grand_total), 0) AS total,
             count(i.id) AS invoices
      FROM months
      LEFT JOIN invoices i
        ON i.invoice_date >= (months.m AT TIME ZONE 'Asia/Kolkata')
       AND i.invoice_date <  ((months.m + interval '1 month') AT TIME ZONE 'Asia/Kolkata')
       ${onlyTypeI}
      GROUP BY months.m
      ORDER BY months.m DESC
    `),
    // Sales per week (Monday start, IST) for the last 12 weeks, oldest first, including empty weeks.
    db.execute(sql`
      WITH weeks AS (
        SELECT generate_series(
                 date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata') - interval '11 weeks',
                 date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata'),
                 interval '1 week') AS w
      )
      SELECT to_char(weeks.w, 'YYYY-MM-DD') AS period,
             COALESCE(sum(i.grand_total), 0) AS total,
             count(i.id) AS invoices
      FROM weeks
      LEFT JOIN invoices i
        ON i.invoice_date >= (weeks.w AT TIME ZONE 'Asia/Kolkata')
       AND i.invoice_date <  ((weeks.w + interval '1 week') AT TIME ZONE 'Asia/Kolkata')
       ${onlyTypeI}
      GROUP BY weeks.w
      ORDER BY weeks.w
    `),
    // Sales per calendar year (IST) for the last 5 years, oldest first, including empty years.
    db.execute(sql`
      WITH years AS (
        SELECT generate_series(
                 date_trunc('year', now() AT TIME ZONE 'Asia/Kolkata') - interval '4 years',
                 date_trunc('year', now() AT TIME ZONE 'Asia/Kolkata'),
                 interval '1 year') AS y
      )
      SELECT to_char(years.y, 'YYYY') AS period,
             COALESCE(sum(i.grand_total), 0) AS total,
             count(i.id) AS invoices
      FROM years
      LEFT JOIN invoices i
        ON i.invoice_date >= (years.y AT TIME ZONE 'Asia/Kolkata')
       AND i.invoice_date <  ((years.y + interval '1 year') AT TIME ZONE 'Asia/Kolkata')
       ${onlyTypeI}
      GROUP BY years.y
      ORDER BY years.y
    `),
  ]);
  res.json({
    data: {
      ...counts.rows[0],
      recentTransactions: recent.rows,
      currentRate: rate,
      monthlySales: monthly.rows,
      weeklySales: weekly.rows,
      yearlySales: yearly.rows,
    },
  });
}
