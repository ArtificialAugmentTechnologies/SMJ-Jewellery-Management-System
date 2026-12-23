import type { Request, Response } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseBody, parseQuery, v } from '../middleware/validate.js';
import { goldRates, users } from '../models/schema.js';
import { getCurrentRate, hasGoldEnteredColumn, rateColumns } from '../services/goldRateService.js';
import { badRequest } from '../utils/errors.js';

const createSchema = z.object({
  // Optional: when left out, the latest gold rate is carried forward (silver is the daily rate).
  gold_rate_per_gram: v.decimal(2, { positive: true, max: 10_000_000 }).optional().nullable(),
  silver_rate_per_gram: v.decimal(2, { positive: true, max: 10_000_000 }),
  effective_date: v.dateTime,
});

export async function currentRate(_req: Request, res: Response) {
  const rate = await getCurrentRate(getDb());
  let updatedByName: string | null = null;
  if (rate?.updatedBy) {
    const [u] = await getDb().select({ name: users.name }).from(users).where(eq(users.id, rate.updatedBy));
    updatedByName = u?.name ?? null;
  }
  res.json({ data: rate ? { ...rate, updatedByName } : null });
}

export async function rateHistory(req: Request, res: Response) {
  const { limit, offset } = parseQuery(z.object(v.pagination), req);
  const { updatedBy: _u, ...cols } = await rateColumns(getDb());
  const rows = await getDb()
    .select({ ...cols, updatedByName: users.name })
    .from(goldRates)
    .leftJoin(users, eq(users.id, goldRates.updatedBy))
    .orderBy(desc(goldRates.effectiveDate), desc(goldRates.id))
    .limit(limit)
    .offset(offset);
  res.json({ data: rows });
}

/** Rates are append-only: an update inserts a new row, so old invoices keep their rate. */
export async function createRate(req: Request, res: Response) {
  const body = parseBody(createSchema, req);
  // A rate cannot take effect in the future (2 minutes of leeway for clock differences).
  if (body.effective_date && body.effective_date.getTime() > Date.now() + 2 * 60 * 1000) {
    throw badRequest('future_effective_date', 'The effective date and time cannot be in the future.');
  }
  let gold = body.gold_rate_per_gram;
  if (!gold) {
    const current = await getCurrentRate(getDb());
    if (!current) throw badRequest('gold_rate_required', 'Enter the gold rate. There is no earlier gold rate to carry forward.');
    gold = current.goldRatePerGram;
  }
  const db = getDb();
  const effectiveDate = body.effective_date ?? new Date();
  if (!(await hasGoldEnteredColumn(db))) {
    // Before migration 0018 there is no gold_entered column. The ORM would still name it in the
    // insert (as DEFAULT), so write the row with plain SQL instead.
    const result = await db.execute<{ id: number }>(sql`
      INSERT INTO gold_rates (gold_rate_per_gram, silver_rate_per_gram, effective_date, updated_by)
      VALUES (${gold}, ${body.silver_rate_per_gram}, ${effectiveDate.toISOString()}, ${req.user!.id})
      RETURNING id`);
    const id = (Array.isArray(result) ? result : (result as { rows: { id: number }[] }).rows)[0]!.id;
    const [row] = await db.select(await rateColumns(db)).from(goldRates).where(eq(goldRates.id, id));
    res.status(201).json({ data: row });
    return;
  }
  const [row] = await db
    .insert(goldRates)
    .values({
      goldRatePerGram: gold,
      goldEntered: !!body.gold_rate_per_gram,
      silverRatePerGram: body.silver_rate_per_gram,
      effectiveDate,
      updatedBy: req.user!.id,
    })
    .returning(await rateColumns(db));
  res.status(201).json({ data: row });
}
