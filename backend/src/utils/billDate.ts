import { badRequest } from './errors.js';

/** How many days back a bill may be dated. Future dates are never allowed. */
export const BILL_DATE_PAST_DAYS = 10;

/** Calendar day number in India (IST, UTC+5:30), so the rule follows the shop's own date. */
const IST_OFFSET_MS = 330 * 60 * 1000;
const istDay = (d: Date) => Math.floor((d.getTime() + IST_OFFSET_MS) / 86_400_000);

/**
 * Throws unless `date` is today or one of the previous 10 days (shop time).
 * `keep` = the bill's current date: an edit that leaves the day unchanged is always allowed.
 */
export function assertBillDate(date: Date | undefined, keep?: Date) {
  if (!date) return;
  if (keep && istDay(keep) === istDay(date)) return;
  const today = istDay(new Date());
  const day = istDay(date);
  if (day > today) throw badRequest('future_date', 'A bill cannot be dated in the future');
  if (day < today - BILL_DATE_PAST_DAYS) {
    throw badRequest('date_too_old', `A bill can be dated at most ${BILL_DATE_PAST_DAYS} days back`);
  }
}
