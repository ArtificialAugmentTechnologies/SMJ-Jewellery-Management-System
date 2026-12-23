/** Local calendar date as YYYY-MM-DD (what a date input uses). */
export const toYmd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Bills may be dated today or up to 10 days back, never in the future (the server checks the same). */
export const BILL_DATE_PAST_DAYS = 10;
export const minBillDate = () => toYmd(new Date(Date.now() - BILL_DATE_PAST_DAYS * 86_400_000));

/** Keeps a typed date inside the allowed range (an edited bill may keep its own original date). */
export function clampBillDate(ymd: string, keep?: string) {
  const today = toYmd(new Date());
  if (!ymd) return today;
  if (keep && ymd === keep) return ymd;
  if (ymd > today) return today;
  if (ymd < minBillDate()) return minBillDate();
  return ymd;
}
