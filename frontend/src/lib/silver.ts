/**
 * Silver calculations for the Wholesale screens. Mirrors backend/src/utils/silver.ts exactly
 * (integer arithmetic, pure weight kept to 0.1 mg) so previews match what the server saves.
 */
import { toMg, toPaise, toRate } from './money';
import { num } from './format';

const divRound = (n: bigint, d: bigint) => (n * 2n + d) / (d * 2n);

/** Pure weight in 0.1 mg units = gross x touch / 100. */
export function pureFromGross(grossGrams: string, touchPercent: string): bigint {
  if (!(Number(grossGrams) > 0) || !(Number(touchPercent) > 0)) return 0n;
  return divRound(toMg(grossGrams) * toPaise(touchPercent), 1_000n);
}

/** Pure weight in 0.1 mg units = amount / rate per gram. */
export function pureFromCash(amount: string, ratePerGram: string): bigint {
  const rate = toRate(ratePerGram || '0');
  if (rate <= 0n || !(Number(amount) > 0)) return 0n;
  return divRound(toPaise(amount) * 10_000_000n, rate);
}

/** Value of pure silver (0.1 mg units) at a rate per gram, in paise (same rounding as the server). */
export function valueOfPure(pure: bigint, ratePerGram: string): bigint {
  if (pure <= 0n) return 0n;
  return divRound(pure * toRate(ratePerGram || '0'), 10_000_000n);
}

/** Rs per kg -> Rs per gram as an exact string (e.g. "200000" -> "200.00000", "178575" -> "178.57500"). */
export function perGramFromKg(perKg: string): string {
  const v = toRate(perKg || '0') / 1000n;
  const s = v.toString().padStart(6, '0');
  return `${s.slice(0, -5)}.${s.slice(-5)}`;
}

/** Rs per gram -> Rs per kg, for showing a stored rate per kg (e.g. "200.00000" -> "200000"). */
export const perKgFromGram = (perGram: string | number) => String(Math.round(num(perGram) * 1000 * 100) / 100);

/** Gross weight typed in kg or g -> grams string (3 decimals) for the server. */
export const toGrams = (value: string, unit: 'kg' | 'g') =>
  unit === 'kg' ? (Number(value || 0) * 1000).toFixed(3) : value;

/** 0.1 mg units -> grams as a number (display only). */
export const pureToGrams = (units: bigint) => Number(units) / 10_000;

/** "2.020 kg" — kilograms with 3 decimals (display rounding only). */
export const formatKg = (grams: unknown) => `${(num(grams) / 1000).toFixed(3)} kg`;
/** "2,019.998 g" — grams with 3 decimals. */
export const formatGrams = (grams: unknown) =>
  `${num(grams).toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} g`;
/**
 * Exact pure weight, nothing rounded away: all 4 decimals (0.1 mg, the stored
 * precision) when they are there, at least 3. "59.8235 g", "60.000 g".
 */
export const formatGramsExact = (grams: unknown) =>
  `${num(grams).toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 4 })} g`;
/** The same exact weight in kg (up to 7 decimals = 0.1 mg). "0.0598235 kg", "0.060 kg". */
export const formatKgExact = (grams: unknown) =>
  `${(num(grams) / 1000).toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 7 })} kg`;
/** "2.020 kg (2,019.998 g)" */
export const formatSilver = (grams: unknown) => `${formatKg(grams)} (${formatGrams(grams)})`;
