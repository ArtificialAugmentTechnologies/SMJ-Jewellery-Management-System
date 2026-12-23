/**
 * Purchase bills: silver bought from a supplier, settled in pure silver.
 *
 *   item  (bought):        weight x touch / 100 = pure       -> pure 1
 *   metal (given back):    weight x touch / 100 = pure       -> pure 2
 *   cash  (paid):          amount / silver rate  = pure      -> pure 2
 *   balance pure   = pure 1 - pure 2     (> 0 the shop has to give, < 0 the supplier has to give)
 *   gst            = 3% of pure 1 x rate (optional; in rupees only, the pure balance is unchanged)
 *   balance amount = balance pure x the bill's silver rate + gst
 * Everything is recalculated here from the lines; client totals are never trusted.
 */
import type { Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseBody, parseId, parseQuery, v } from '../middleware/validate.js';
import { getCurrentRate } from '../services/goldRateService.js';
import { assertBillDate } from '../utils/billDate.js';
import { GST_TYPES, gstin } from './invoiceController.js';
import { badRequest, notFound } from '../utils/errors.js';
import { fromMilligrams, fromPaise, toMilligrams, toPaise } from '../utils/money.js';
import { fromPureUnits, pureFromCash, pureFromGross, valueOfPure } from '../utils/silver.js';

const weight = v.decimal(3, { positive: true, max: 10_000_000 });
const touch = v.decimal(2, { positive: true, max: 100 });

const lineSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('item'), item_name: z.string().trim().min(1, 'Enter the product name').max(150), weight, touch }),
  z.object({ type: z.literal('metal'), item_name: v.optionalText(150), weight, touch }),
  z.object({ type: z.literal('cash'), amount: v.decimal(2, { positive: true, max: 1_000_000_000 }) }),
]);

const createSchema = z.object({
  supplier_name: v.name,
  supplier_mobile: v.optionalText(15),
  purchase_date: v.dateTime,
  /** Rs per gram (5 decimals); defaults to today's silver rate. */
  silver_rate: v.decimal(5, { positive: true, max: 1_000_000 }).optional(),
  lines: z.array(lineSchema).min(1).max(100),
  notes: v.optionalText(1000),
  /** CGST + SGST for Tamil Nadu suppliers, IGST for other states; always 3%. */
  gst_type: z.enum(GST_TYPES).default('none'),
  /** Shop's GSTIN (printed under the logo) and the supplier's (printed beside the date). */
  seller_gstin: gstin,
  supplier_gstin: gstin,
});

/** GST on silver / jewellery: 3%. */
const GST_RATE = '3';

/** Signed value of pure silver (0.1 mg units) at a rate, in paise. */
const signedValue = (pure: bigint, rate: string) => (pure < 0n ? -valueOfPure(-pure, rate) : valueOfPure(pure, rate));

export async function createPurchase(req: Request, res: Response) {
  const body = parseBody(createSchema, req);
  if (!body.lines.some((l) => l.type === 'item')) throw badRequest('no_items', 'Add at least one product');
  assertBillDate(body.purchase_date);
  const db = getDb();
  const id = await db.transaction(async (tx) => {
    let rate = body.silver_rate;
    if (!rate) {
      rate = (await getCurrentRate(tx))?.silverRatePerGram;
      if (!rate || !(Number(rate) > 0)) throw badRequest('no_silver_rate', "Set today's silver rate first");
    }
    let pureIn = 0n;
    let pureOut = 0n;
    let weightMg = 0n;
    const rows = body.lines.map((l, i) => {
      if (l.type === 'cash') {
        const pure = pureFromCash(l.amount, rate!);
        pureOut += pure;
        return { type: 'cash', name: 'Cash', weight: null, touch: null, amount: fromPaise(toPaise(l.amount)), pure, i };
      }
      const pure = pureFromGross(l.weight, l.touch);
      if (l.type === 'item') {
        pureIn += pure;
        weightMg += toMilligrams(l.weight);
      } else pureOut += pure;
      const name = l.type === 'item' ? l.item_name : l.item_name || 'Silver';
      return { type: l.type, name, weight: fromMilligrams(toMilligrams(l.weight)), touch: l.touch, amount: null as string | null, pure, i };
    });
    const balance = pureIn - pureOut;
    // GST on the value of the silver bought, rounded half-up to the paisa (as on sales bills).
    const gstRate = body.gst_type === 'none' ? '0' : GST_RATE;
    const gst = (valueOfPure(pureIn, rate) * toPaise(gstRate) * 2n + 10000n) / 20000n;
    const seq = await tx.execute<{ n: string }>(sql.raw(`SELECT nextval('purchase_number_seq')::text AS n`));
    const date = body.purchase_date ?? new Date();
    const number = `SMJ-P-${date.getFullYear()}-${String(Number(seq.rows[0].n)).padStart(5, '0')}`;
    const ins = await tx.execute<{ id: number }>(sql`
      INSERT INTO purchases (purchase_number, supplier_name, supplier_mobile, purchase_date, silver_rate, total_weight,
                             pure_in, pure_out, balance_pure, balance_amount, notes, created_by,
                             gst_type, gst_rate, gst_amount, seller_gstin, supplier_gstin)
      VALUES (${number}, ${body.supplier_name}, ${body.supplier_mobile ?? null}, ${date.toISOString()}, ${rate}, ${fromMilligrams(weightMg)},
              ${fromPureUnits(pureIn)}, ${fromPureUnits(pureOut)}, ${fromPureUnits(balance)}, ${fromPaise(signedValue(balance, rate) + gst)},
              ${body.notes ?? null}, ${req.user!.id},
              ${body.gst_type}, ${gstRate}, ${fromPaise(gst)}, ${body.seller_gstin ?? null}, ${body.supplier_gstin ?? null})
      RETURNING id
    `);
    const purchaseId = ins.rows[0].id;
    for (const r of rows) {
      await tx.execute(sql`
        INSERT INTO purchase_lines (purchase_id, line_type, item_name, weight, touch, amount, pure_weight, sort_order)
        VALUES (${purchaseId}, ${r.type}, ${r.name}, ${r.weight}, ${r.touch}, ${r.amount}, ${fromPureUnits(r.pure)}, ${r.i})
      `);
    }
    return purchaseId;
  });
  res.status(201).json({ data: await purchaseDetail(id) });
}

async function purchaseDetail(id: number) {
  const db = getDb();
  const r = await db.execute(sql`
    SELECT p.*, u.name AS created_by_name FROM purchases p LEFT JOIN users u ON u.id = p.created_by WHERE p.id = ${id}
  `);
  if (!r.rows[0]) throw notFound('Purchase');
  const lines = await db.execute(sql`
    SELECT id, line_type, item_name, weight, touch, amount, pure_weight FROM purchase_lines WHERE purchase_id = ${id} ORDER BY sort_order, id
  `);
  return { ...r.rows[0], lines: lines.rows };
}

export async function getPurchase(req: Request, res: Response) {
  res.json({ data: await purchaseDetail(parseId(req)) });
}

/** Dashboard figures for Purchase mode: totals, today, last 12 months and the latest bills. */
export async function purchaseSummary(_req: Request, res: Response) {
  const db = getDb();
  const todayStart = sql`(date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')`;
  const [counts, monthly, recent] = await Promise.all([
    db.execute(sql`
      SELECT count(*)                                                      AS purchase_count,
             COALESCE(sum(total_weight), 0)                                AS total_weight,
             COALESCE(sum(pure_in), 0)                                     AS pure_in,
             COALESCE(sum(pure_out), 0)                                    AS pure_out,
             COALESCE(sum(balance_pure), 0)                                AS balance_pure,
             COALESCE(sum(balance_amount), 0)                              AS balance_amount,
             count(*) FILTER (WHERE purchase_date >= ${todayStart})        AS today_count,
             COALESCE(sum(total_weight) FILTER (WHERE purchase_date >= ${todayStart}), 0) AS today_weight,
             count(DISTINCT lower(supplier_name))                          AS supplier_count
      FROM purchases
    `),
    db.execute(sql`
      WITH months AS (
        SELECT generate_series(
                 date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') - interval '11 months',
                 date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata'),
                 interval '1 month') AS m
      )
      SELECT to_char(months.m, 'YYYY-MM') AS month,
             COALESCE(sum(p.total_weight), 0) AS weight,
             COALESCE(sum(p.pure_in), 0) AS pure,
             count(p.id) AS purchases
      FROM months
      LEFT JOIN purchases p
        ON p.purchase_date >= (months.m AT TIME ZONE 'Asia/Kolkata')
       AND p.purchase_date <  ((months.m + interval '1 month') AT TIME ZONE 'Asia/Kolkata')
      GROUP BY months.m
      ORDER BY months.m
    `),
    db.execute(sql`
      SELECT id, purchase_number, supplier_name, supplier_mobile, purchase_date, total_weight, pure_in, pure_out,
             balance_pure, balance_amount, silver_rate, gst_amount
      FROM purchases ORDER BY purchase_date DESC, id DESC LIMIT 8
    `),
  ]);
  res.json({ data: { ...counts.rows[0], monthly: monthly.rows, recent: recent.rows } });
}

const listSchema = z.object({
  search: z.string().trim().max(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  ...v.pagination,
});

export async function listPurchases(req: Request, res: Response) {
  const q = parseQuery(listSchema, req);
  const f = [sql`TRUE`];
  if (q.search) {
    const like = '%' + q.search + '%';
    f.push(sql`(supplier_name ILIKE ${like} OR purchase_number ILIKE ${like} OR supplier_mobile ILIKE ${like})`);
  }
  if (q.from) f.push(sql`purchase_date >= ${q.from.toISOString()}`);
  if (q.to) f.push(sql`purchase_date < ${q.to.toISOString()}`);
  const where = sql.join(f, sql` AND `);
  const db = getDb();
  const rows = await db.execute(sql`
    SELECT id, purchase_number, supplier_name, supplier_mobile, purchase_date, total_weight, pure_in, pure_out,
           balance_pure, balance_amount, silver_rate, gst_amount
    FROM purchases WHERE ${where}
    ORDER BY purchase_date DESC, id DESC LIMIT ${q.limit} OFFSET ${q.offset}
  `);
  const total = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM purchases WHERE ${where}`);
  res.json({ data: rows.rows, total: Number(total.rows[0].n) });
}
