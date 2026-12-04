import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Printer } from 'lucide-react';
import { useI18n } from '../i18n';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate, formatDateTime, formatMoney, num } from '../lib/format';
import { formatGrams, formatKg } from '../lib/silver';
import { useStoreDetails } from '../lib/store';
import { localName } from '../lib/transliterate';
import type { PartyBill, PartyType, SilverEntry, SilverSummary } from '../lib/types';
import { Button, PageLoader } from '../components/ui';
import { Logo } from '../components/layout/AppLayout';

/** Printable customer statement: every bill with its balance, and the full silver ledger. */
export default function StatementPage() {
  const { id } = useParams();
  const { t, lang } = useI18n();
  const store = useStoreDetails();
  const { data, loading } = useAsync(
    () =>
      Promise.all([
        api.get<{ data: { name: string; mobileNumber: string; address: string | null; partyType: PartyType } }>(`/wholesale/parties/${id}`),
        api.get<{ data: { summary: SilverSummary; entries: SilverEntry[] } }>(`/wholesale/parties/${id}/silver`),
        api.get<{ data: PartyBill[] }>(`/wholesale/parties/${id}/bills`),
      ]).then(([p, s, b]) => ({ party: p.data, account: s.data, bills: b.data })),
    [id],
  );
  if (loading && !data) return <PageLoader />;
  if (!data) return null;
  const { party, account, bills } = data;

  return (
    <div>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
        <Link to={`/wholesale/parties/${id}`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
          <ArrowLeft className="h-4 w-4" /> {localName(lang, party.name)}
        </Link>
        <Button icon={Printer} onClick={() => window.print()}>
          {t('common.print')}
        </Button>
      </div>

      <article className="print-area rounded-2xl border border-line bg-surface p-5 sm:p-8">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-gold-400 pb-4">
          <div className="flex items-center gap-3">
            <Logo size={48} />
            <div>
              <h2 className="font-display text-xl font-semibold text-ink">{store.name}</h2>
              <p className="text-xs text-muted">{[store.address, store.phone].filter(Boolean).join(' · ')}</p>
            </div>
          </div>
          <div className="text-right">
            <p className="font-display text-lg font-semibold uppercase tracking-wide text-gold-700 dark:text-gold-300">{t('statement.title')}</p>
            <p className="text-sm text-muted">{formatDate(new Date().toISOString(), lang)}</p>
          </div>
        </header>

        <section className="flex flex-wrap items-end justify-between gap-4 py-4 text-sm">
          <div>
            <p className="font-semibold text-ink">{localName(lang, party.name)}</p>
            <p className="text-muted">
              {t(`partyTypes.${party.partyType}`)} · {party.mobileNumber}
            </p>
            {party.address && <p className="text-muted">{party.address}</p>}
          </div>
          <div className="text-right">
            <p className="text-xs uppercase tracking-wide text-muted">{t('statement.totalOutstanding')}</p>
            <p className="tabular text-2xl font-semibold text-ink">{formatKg(account.summary.pure_outstanding)}</p>
            <p className="tabular text-xs text-muted">{formatGrams(account.summary.pure_outstanding)}</p>
          </div>
        </section>

        {bills.length > 0 && (
          <>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t('statement.bills')}</h3>
            <Table
              head={[t('invoice.number'), t('common.date'), t('billAccount.original'), t('silver.pureReceived'), t('silver.pureOutstanding')]}
              rows={bills.map((b) => [b.invoice_number, formatDate(b.invoice_date, lang), formatGrams(b.original_pure), formatGrams(b.pure_credit), formatGrams(b.pure_outstanding)])}
              foot={['', t('common.total'), '', '', formatGrams(bills.reduce((a, b) => a + num(b.pure_outstanding), 0))]}
            />
          </>
        )}

        <h3 className="mb-1 mt-5 text-xs font-semibold uppercase tracking-wide text-muted">{t('statement.transactions')}</h3>
        <Table
          head={[t('common.date'), t('common.type'), t('receipt.number'), t('invoice.number'), t('silver.physicalWeight'), t('silver.touch'), t('silver.amount'), t('silver.pureWeight'), t('silver.balance')]}
          rows={account.entries.map((e) => [
            formatDateTime(e.entry_date, lang),
            t(`silver.types.${e.entry_type}`),
            e.receipt_number ?? '—',
            e.invoice_number ?? t('silver.general'),
            e.gross_weight ? formatGrams(e.gross_weight) : '—',
            e.touch ? `${Number(e.touch)}%` : '—',
            e.amount ? `${formatMoney(e.amount)}${e.silver_rate ? ` @ ${formatMoney(e.silver_rate)}/g` : ''}` : '—',
            `${e.direction === 'debit' ? '+' : '−'} ${formatGrams(e.pure_weight)}`,
            formatGrams(e.balance_after),
          ])}
        />
      </article>
    </div>
  );
}

function Table({ head, rows, foot }: { head: string[]; rows: string[][]; foot?: string[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-xs">
        <thead>
          <tr className="border-y border-line bg-surface-2/70 uppercase tracking-wide text-muted">
            {head.map((h, i) => (
              <th key={i} className={`px-2 py-2 ${i >= head.length - 3 ? 'text-right' : 'text-left'}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line">
              {r.map((c, j) => (
                <td key={j} className={`tabular px-2 py-1.5 ${j >= r.length - 3 ? 'text-right' : ''}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {foot && (
          <tfoot>
            <tr className="font-semibold">
              {foot.map((c, j) => (
                <td key={j} className={`tabular px-2 py-1.5 ${j >= foot.length - 3 ? 'text-right' : ''}`}>
                  {c}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
