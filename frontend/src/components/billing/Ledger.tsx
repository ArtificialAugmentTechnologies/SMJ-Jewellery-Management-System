import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { formatMoney, num } from '../../lib/format';
import { cx } from '../ui';

/**
 * Estimate-style bill table: each line shows its weight, touch, pure silver and amount in columns,
 * and the footer carries the totals and balances in the same Pure / Amount columns.
 */
export interface LedgerLine {
  key: string | number;
  name: ReactNode;
  sub?: ReactNode;
  weight?: unknown;
  qty?: number | null;
  touch?: unknown;
  /** Signed grams: negative = received / given back. null = not applicable. */
  pure?: number | null;
  /** Signed rupees. null = not applicable. */
  amount?: number | null;
}

export interface LedgerTotal {
  label: ReactNode;
  pure?: number | null;
  amount?: number | null;
  /** Bold row with a gold rule above (Bill Total, Bill Closing). */
  strong?: boolean;
  /** Who has to give, shown under the label. */
  side?: ReactNode;
}

const g = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 4 });
export const signedGrams = (v: number | null | undefined) => (v == null ? '—' : `${v < 0 ? '− ' : ''}${g(Math.abs(v))}`);
export const signedMoney = (v: number | null | undefined) => (v == null ? '—' : `${v < 0 ? '− ' : ''}${formatMoney(Math.abs(v))}`);

/** `compact` = tighter cells that fit a half-width bill preview without side scrolling. */
export function LedgerTable({
  lines,
  totals,
  showQty = true,
  compact = false,
}: {
  lines: LedgerLine[];
  totals: LedgerTotal[];
  showQty?: boolean;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const cols = showQty ? 7 : 6;
  const px = compact ? 'px-1.5' : 'px-2';
  return (
    <div className="-mx-1 overflow-x-auto px-1">
      <table className={cx('w-full text-sm', compact ? 'min-w-[420px]' : 'min-w-[600px]')}>
        <thead>
          <tr className="border-y border-line bg-gold-50/70 text-xs uppercase tracking-wide text-gold-900 dark:bg-gold-900/20 dark:text-gold-200">
            <th className={cx('w-8 py-2 text-left', px)}>#</th>
            <th className={cx('py-2 text-left', px)}>{t('ledger.item')}</th>
            <th className={cx('py-2 text-right', px)}>{t('ledger.weight')}</th>
            {showQty && <th className={cx('py-2 text-right', px)}>{t('invoice.qty')}</th>}
            <th className={cx('py-2 text-right', px)}>{t('ledger.touch')}</th>
            <th className={cx('py-2 text-right', px)}>{t('ledger.pure')}</th>
            <th className={cx('py-2 text-right', px)}>{t('ledger.amount')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {lines.map((l, i) => (
            <tr key={l.key} className="tabular align-top">
              <td className={cx('py-2 text-muted', px)}>{i + 1}</td>
              <td className={cx('py-2', px)}>
                <p className="font-medium text-ink">{l.name}</p>
                {l.sub && <p className="text-xs text-muted">{l.sub}</p>}
              </td>
              <td className={cx('py-2 text-right', px)}>{l.weight != null && num(l.weight) ? num(l.weight).toFixed(3) : '—'}</td>
              {showQty && <td className={cx('py-2 text-right', px)}>{l.qty ?? '—'}</td>}
              <td className={cx('py-2 text-right', px)}>{l.touch != null && num(l.touch) ? `${num(l.touch)}` : '—'}</td>
              <td className={cx(px, 'py-2 text-right', (l.pure ?? 0) < 0 && 'text-emerald-700 dark:text-emerald-400')}>{signedGrams(l.pure)}</td>
              <td className={cx(px, 'py-2 text-right font-medium', (l.amount ?? 0) < 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-ink')}>
                {signedMoney(l.amount)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="tabular">
          {totals.map((r, i) => (
            <tr key={i} className={cx(r.strong ? 'border-t-2 border-gold-400 text-base font-semibold text-ink' : 'border-t border-line text-ink')}>
              <td colSpan={cols - 2} className={cx('py-2 text-right', px)}>
                <span className={r.strong ? '' : 'text-muted'}>{r.label}</span>
                {r.side && <span className="block text-xs font-semibold">{r.side}</span>}
              </td>
              <td className={cx('whitespace-nowrap py-2 text-right', px)}>{r.pure === undefined ? '' : signedGrams(r.pure)}</td>
              <td className={cx('whitespace-nowrap py-2 text-right', px)}>{r.amount === undefined ? '' : signedMoney(r.amount)}</td>
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}

/** "Party to give" / "Shop to give" / "Settled" for a signed pure balance (positive = the other side gives). */
export function SideTag({ pure, positive, negative }: { pure: number; positive: string; negative: string }) {
  const { t } = useI18n();
  if (Math.abs(pure) < 0.0005) return <span className="text-emerald-700 dark:text-emerald-400">{t('ledger.settled')}</span>;
  return pure > 0 ? (
    <span className="text-red-600 dark:text-red-400">{positive}</span>
  ) : (
    <span className="text-emerald-700 dark:text-emerald-400">{negative}</span>
  );
}
