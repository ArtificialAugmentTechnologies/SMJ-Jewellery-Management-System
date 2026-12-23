import { desc, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../config/db.js';
import { goldRates } from '../models/schema.js';

/**
 * Whether migration 0018 (gold_rates.gold_entered) has been applied. Until it is, rates are read and
 * saved without that column so the app keeps working; the gold rate then always shows as entered.
 */
let goldEnteredColumn: Promise<boolean> | null = null;
export function hasGoldEnteredColumn(db: DbOrTx): Promise<boolean> {
  goldEnteredColumn ??= db
    .execute<{ ok: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'gold_rates' AND column_name = 'gold_entered') AS ok`,
    )
    .then((r) => {
      const rows = (Array.isArray(r) ? r : (r as { rows: { ok: boolean }[] }).rows) as { ok: boolean }[];
      const ok = !!rows[0]?.ok;
      if (!ok) goldEnteredColumn = null; // Check again later: the migration may run while the server is up.
      return ok;
    })
    .catch(() => {
      goldEnteredColumn = null;
      return false;
    });
  return goldEnteredColumn;
}

/** The columns of a rate row, with gold_entered only when the column exists. */
export async function rateColumns(db: DbOrTx) {
  const base = {
    id: goldRates.id,
    goldRatePerGram: goldRates.goldRatePerGram,
    silverRatePerGram: goldRates.silverRatePerGram,
    effectiveDate: goldRates.effectiveDate,
    updatedBy: goldRates.updatedBy,
    createdAt: goldRates.createdAt,
  };
  return (await hasGoldEnteredColumn(db)) ? { ...base, goldEntered: goldRates.goldEntered } : base;
}

/** The latest rate whose effective date has been reached is "today's rate". */
export async function getCurrentRate(db: DbOrTx) {
  const [rate] = await db
    .select(await rateColumns(db))
    .from(goldRates)
    .where(lte(goldRates.effectiveDate, sql`now()`))
    .orderBy(desc(goldRates.effectiveDate), desc(goldRates.id))
    .limit(1);
  return (rate ?? null) as (Omit<typeof goldRates.$inferSelect, 'goldEntered'> & { goldEntered?: boolean }) | null;
}
