/**
 * Central silver calculation engine for the Wholesale module.
 *
 * All arithmetic is done on exact integers (no floating point):
 *   gross weight  -> milligrams          (grams with 3 decimals)
 *   touch         -> hundredths of a %   (85.5% -> 8550)
 *   money / rate  -> paise               (₹ with 2 decimals)
 *   pure weight   -> 0.1 mg units        (grams with 4 decimals)
 * Results are rounded half-up once, at the 4th decimal of a gram (0.1 mg), which is far below
 * anything a scale can show; display rounding (e.g. to 3 decimals or kg) happens only on screen.
 *
 * Formulas:
 *   1. Pure weight            = gross weight x touch / 100
 *   2. Gross weight           = pieces x weight per piece
 *   3. Pure silver equivalent = amount paid / silver rate per gram
 *   4. Outstanding pure       = debits (purchase, issue) - credits (cash, return, product return)
 *   5. Money outstanding      = bill total - payments          (kept in the invoices / payments ledger)
 */
import { fromMilligrams, toMilligrams, toPaise, toRate } from './money.js';

const PURE_SCALE = 4; // grams with 4 decimals

function divRound(n: bigint, d: bigint) {
  return (n * 2n + d) / (d * 2n);
}

/** Grams (4 decimals, as 0.1 mg units) -> "1700.0000". */
export function fromPureUnits(v: bigint): string {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const s = abs.toString().padStart(PURE_SCALE + 1, '0');
  return `${neg ? '-' : ''}${s.slice(0, -PURE_SCALE)}.${s.slice(-PURE_SCALE)}`;
}

/** "1700.0000" (grams) -> 0.1 mg units. */
export function toPureUnits(grams: string | number): bigint {
  const [i, f = ''] = String(grams).trim().split('.');
  const neg = i.startsWith('-');
  const units = BigInt(i.replace('-', '') || '0') * 10n ** BigInt(PURE_SCALE) + BigInt((f + '0000').slice(0, PURE_SCALE) || '0');
  return neg ? -units : units;
}

/** 1. Pure weight = gross x touch / 100. e.g. 2000 g x 85% = 1700.0000 g */
export function pureFromGross(grossGrams: string, touchPercent: string): bigint {
  const mg = toMilligrams(grossGrams);
  const touchX100 = toPaise(touchPercent); // 85 -> 8500
  // pure mg = mg x touchX100 / 10,000; in 0.1 mg units that is mg x touchX100 / 1,000.
  return divRound(mg * touchX100, 1_000n);
}

/** 2. Gross weight = pieces x weight per piece, as grams with 3 decimals. e.g. 10 x 15 = "150.000" */
export function grossFromPieces(pieces: number, weightPerPieceGrams: string): string {
  return fromMilligrams(toMilligrams(weightPerPieceGrams) * BigInt(pieces));
}

/** 3. Pure silver equivalent = amount / rate per gram. e.g. ₹50,000 / ₹178.57 = 280.0022 g */
export function pureFromCash(amountRupees: string, ratePerGram: string): bigint {
  const amount = toPaise(amountRupees);
  const rate = toRate(ratePerGram); // Rs per gram x 100,000
  if (rate <= 0n) throw new Error('Silver rate must be greater than zero');
  // grams = (paise / 100) / (rate / 100,000) = paise x 1,000 / rate; in 0.1 mg units x 10,000
  return divRound(amount * 10_000_000n, rate);
}

/**
 * Value of pure silver at a rate per gram: pure x rate, in paise.
 * e.g. 1,700 g x Rs 200/g (Rs 2,00,000/kg) = Rs 3,40,000.
 */
export function valueOfPure(pure: bigint, ratePerGram: string): bigint {
  // (0.1 mg units) x (Rs x 100,000 per g) = Rs x 10^-9  ->  paise: / 10^7
  return divRound(pure * toRate(ratePerGram), 10_000_000n);
}

/** Rs per kg -> Rs per gram, exactly (e.g. "178575" -> "178.575"). */
export function ratePerGramFromKg(perKg: string): string {
  return fromScaled5(toRate(perKg) / 1000n);
}
const fromScaled5 = (v: bigint) => {
  const s = v.toString().padStart(6, '0');
  return `${s.slice(0, -5)}.${s.slice(-5)}`;
};

/** 4. Outstanding = debits - credits (0.1 mg units). */
export function outstandingPure(debits: bigint, credits: bigint): bigint {
  return debits - credits;
}

/** Human-readable working shown to staff, e.g. "2000.000 g × 85% ÷ 100 = 1700.0000 g". */
export function explainGross(grossGrams: string, touchPercent: string, pure: bigint) {
  return `${fromMilligrams(toMilligrams(grossGrams))} g × ${Number(touchPercent)}% ÷ 100 = ${fromPureUnits(pure)} g`;
}
export function explainCash(amountRupees: string, ratePerGram: string, pure: bigint) {
  return `₹${amountRupees} ÷ ₹${ratePerGram}/g = ${fromPureUnits(pure)} g`;
}
