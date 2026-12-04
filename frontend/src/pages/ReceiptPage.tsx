import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Printer } from 'lucide-react';
import { useI18n } from '../i18n';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate, formatDateTime, formatMoney } from '../lib/format';
import { formatGrams, formatKg } from '../lib/silver';
import { useStoreDetails } from '../lib/store';
import { localName } from '../lib/transliterate';
import type { SilverReceipt } from '../lib/types';
import { Button, PageLoader } from '../components/ui';
import { Logo } from '../components/layout/AppLayout';

/** Printable receipt for one payment, pure silver return or adjustment on a bill. */
export default function ReceiptPage() {
  const { id } = useParams();
  const { t, lang } = useI18n();
  const store = useStoreDetails();
  const { data: r, loading } = useAsync(() => api.get<{ data: SilverReceipt }>(`/wholesale/receipts/${id}`).then((x) => x.data), [id]);
  if (loading && !r) return <PageLoader />;
  if (!r) return null;
  const titleKey = r.entry_type === 'cash' ? 'receipt.paymentTitle' : r.entry_type === 'return' ? 'receipt.returnTitle' : 'receipt.adjustTitle';
  const back = r.invoice_id ? `/wholesale/bills/${r.invoice_id}` : `/wholesale/parties/${r.party_id}`;

  return (
    <div>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
        <Link to={back} className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
          <ArrowLeft className="h-4 w-4" /> {r.invoice_number ?? localName(lang, r.party_name)}
        </Link>
        <Button icon={Printer} onClick={() => window.print()}>
          {t('common.print')}
        </Button>
      </div>

      <article className="print-area mx-auto max-w-2xl rounded-2xl border border-line bg-surface p-5 sm:p-8">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-gold-400 pb-4">
          <div className="flex items-center gap-3">
            <Logo size={48} />
            <div>
              <h2 className="font-display text-xl font-semibold text-ink">{store.name}</h2>
              <p className="text-xs text-muted">{[store.address, store.phone].filter(Boolean).join(' · ')}</p>
              {store.gstin && <p className="text-xs font-medium text-ink">GSTIN: {store.gstin}</p>}
            </div>
          </div>
          <div className="text-right">
            <p className="font-display text-lg font-semibold uppercase tracking-wide text-gold-700 dark:text-gold-300">{t(titleKey)}</p>
            <p className="tabular text-sm font-semibold text-ink">{r.receipt_number ?? `#${r.id}`}</p>
          </div>
        </header>

        <section className="grid gap-4 py-4 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t('receipt.receivedFrom')}</p>
            <p className="mt-1 font-semibold text-ink">{localName(lang, r.party_name)}</p>
            <p className="text-muted">
              {t(`partyTypes.${r.party_type}`)} · {r.party_mobile}
            </p>
          </div>
          <div className="sm:text-right">
            <p className="text-muted">
              {t('common.date')}: <span className="font-medium text-ink">{formatDateTime(r.entry_date, lang)}</span>
            </p>
            {r.invoice_number && (
              <p className="text-muted">
                {t('receipt.againstBill')}: <span className="font-medium text-ink">{r.invoice_number}</span>
                {r.invoice_date ? ` (${formatDate(r.invoice_date, lang)})` : ''}
              </p>
            )}
          </div>
        </section>

        <dl className="tabular space-y-1.5 rounded-lg bg-surface-2/70 px-4 py-3 text-sm">
          {r.entry_type === 'cash' && (
            <>
              <Row label={t('silver.amount')} value={formatMoney(r.amount)} />
              <Row label={t('silver.rate')} value={`${formatMoney(r.silver_rate)}/g`} />
            </>
          )}
          {r.entry_type === 'return' && (
            <>
              <Row label={t('silver.physicalWeight')} value={`${formatGrams(r.gross_weight)} (${formatKg(r.gross_weight)})`} />
              <Row label={t('silver.touch')} value={`${Number(r.touch)}%`} />
            </>
          )}
          <Row label={t('silver.working')} value={r.working} />
          <Row label={t('silver.pureWeight')} value={`${formatGrams(r.pure_weight)} (${formatKg(r.pure_weight)})`} strong />
          <Row label={t('silver.balanceBefore')} value={formatKg(r.balance_before)} />
          <Row label={t('silver.balanceAfter')} value={`${formatKg(r.balance_after)} (${formatGrams(r.balance_after)})`} strong />
        </dl>
        {r.notes && (
          <p className="mt-3 text-sm text-muted">
            <span className="font-medium text-ink">{r.entry_type.startsWith('adjust') ? t('silver.reason') : t('common.remarks')}:</span> {r.notes}
          </p>
        )}
        <footer className="mt-10 grid grid-cols-2 gap-6 text-xs text-muted">
          <div className="border-t border-line pt-2">{t('settlement.partySignature')}</div>
          <div className="border-t border-line pt-2 text-right">
            {t('settlement.authorised')}
            {r.created_by_name ? ` · ${r.created_by_name}` : ''}
          </div>
        </footer>
      </article>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string | null; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? 'font-semibold' : ''}`}>
      <dt className={strong ? 'text-ink' : 'text-muted'}>{label}</dt>
      <dd className="text-right text-ink">{value ?? '—'}</dd>
    </div>
  );
}
