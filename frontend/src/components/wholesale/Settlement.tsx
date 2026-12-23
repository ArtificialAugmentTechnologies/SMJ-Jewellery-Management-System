import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, CircleAlert, FileCheck2 } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useAuth, useToast } from '../../context/AppProviders';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { formatDate, formatDateTime, formatMoney, num } from '../../lib/format';
import { formatGrams, formatKg } from '../../lib/silver';
import { useStoreDetails } from '../../lib/store';
import { localName } from '../../lib/transliterate';
import type { Settlement, SettlementCheck, SettlementSummary } from '../../lib/types';
import { Alert, Button, Card, CardHeader, DataTable, Textarea, cx } from '../ui';
import { Logo } from '../layout/AppLayout';

/**
 * Final settlement for a shopkeeper / line member. The Nil bill can only be created when every
 * piece is accounted for (sold or returned), no pure silver is owed and no money is owed.
 */
export function SettlementPanel({ partyId }: { partyId: number }) {
  const { t, te, lang } = useI18n();
  const { isAdmin } = useAuth();
  const notify = useToast();
  const navigate = useNavigate();
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const { data: check, loading } = useAsync(
    () => api.get<{ data: SettlementCheck }>(`/wholesale/parties/${partyId}/settlement`).then((r) => r.data),
    [partyId],
  );
  const { data: receipts } = useAsync(
    () => api.get<{ data: { id: number; receipt_number: string; settled_at: string; created_by_name: string | null }[] }>(`/wholesale/parties/${partyId}/settlements`).then((r) => r.data),
    [partyId],
  );

  async function settle() {
    setSaving(true);
    try {
      const r = await api.post<{ data: Settlement }>(`/wholesale/parties/${partyId}/settlement`, { notes: notes || null });
      notify(t('settlement.created', { number: r.data.receipt_number }));
      navigate(`/wholesale/settlements/${r.data.id}`);
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title={t('settlement.title')}
          subtitle={check?.since ? t('settlement.since', { date: formatDate(check.since, lang), receipt: check.previousReceipt ?? '' }) : t('settlement.hint')}
          icon={FileCheck2}
        />
        {loading && !check ? null : check ? (
          <>
            <ul className="mb-4 grid gap-2 sm:grid-cols-2">
              {check.checks.map((c) => (
                <li
                  key={c.key}
                  className={cx(
                    'flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm',
                    c.ok ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-900 dark:bg-emerald-900/20' : 'border-rose-200 bg-rose-50/60 dark:border-rose-900 dark:bg-rose-900/20',
                  )}
                >
                  {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />}
                  <span>
                    <span className="font-medium text-ink">{t(`settlement.check_${c.key}`)}</span>
                    <span className="block text-xs text-muted">
                      {c.key === 'pieces' && t('settlement.piecesValue', { count: c.value })}
                      {c.key === 'silver' && `${formatKg(c.value)} (${formatGrams(c.value)})`}
                      {c.key === 'money' && formatMoney(c.value)}
                      {c.key === 'activity' && (c.ok ? t('settlement.activityOk') : t('settlement.activityNone'))}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            <SummaryTables summary={check.summary} />
            {isAdmin && (
              <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
                <Textarea label={t('common.remarks')} rows={1} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} wrapClassName="min-w-0 flex-1" />
                <Button icon={FileCheck2} onClick={settle} loading={saving} disabled={!check.canSettle}>
                  {t('settlement.create')}
                </Button>
              </div>
            )}
            {!check.canSettle && <p className="mt-3 text-sm text-muted">{t('settlement.blocked')}</p>}
          </>
        ) : null}
      </Card>

      <Card>
        <CardHeader title={t('settlement.receipts')} />
        <DataTable
          rows={receipts ?? []}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/wholesale/settlements/${r.id}`)}
          empty={t('settlement.noReceipts')}
          columns={[
            { key: 'n', header: t('settlement.receiptNo'), render: (r) => <span className="font-medium">{r.receipt_number}</span> },
            { key: 'd', header: t('common.date'), render: (r) => formatDateTime(r.settled_at, lang) },
            { key: 'u', header: t('stock.recordedBy'), render: (r) => r.created_by_name ?? '—', hideSm: true },
          ]}
        />
      </Card>
    </div>
  );
}

/** Products, silver and money figures of a settlement (preview and receipt). */
export function SummaryTables({ summary }: { summary: SettlementSummary }) {
  const { t } = useI18n();
  const totals = summary.products.reduce(
    (a, p) => ({
      issued: a.issued + Number(p.issued),
      sold: a.sold + Number(p.sold),
      returned: a.returned + Number(p.returned),
      remaining: a.remaining + Number(p.remaining),
      gross: a.gross + num(p.gross_weight),
      pure: a.pure + num(p.pure_weight),
    }),
    { issued: 0, sold: 0, returned: 0, remaining: 0, gross: 0, pure: 0 },
  );
  return (
    <div className="space-y-4">
      {summary.products.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-y border-line bg-surface-2/70 text-xs uppercase tracking-wide text-muted">
                <th className="px-2 py-2 text-left">{t('stock.product')}</th>
                <th className="px-2 py-2 text-right">{t('distribution.itemsTaken')}</th>
                <th className="px-2 py-2 text-right">{t('distribution.itemsSold')}</th>
                <th className="px-2 py-2 text-right">{t('distribution.itemsReturned')}</th>
                <th className="px-2 py-2 text-right">{t('distribution.remainingItems')}</th>
                <th className="px-2 py-2 text-right">{t('silver.physicalWeight')}</th>
                <th className="px-2 py-2 text-right">{t('silver.pureWeight')}</th>
              </tr>
            </thead>
            <tbody>
              {summary.products.map((p) => (
                <tr key={p.product_id} className="border-b border-line">
                  <td className="px-2 py-2">
                    <p className="font-medium text-ink">{p.product_name}</p>
                    <p className="text-xs text-muted">{t(`categories.${p.category}`)}</p>
                  </td>
                  <td className="tabular px-2 py-2 text-right">{p.issued}</td>
                  <td className="tabular px-2 py-2 text-right">{p.sold}</td>
                  <td className="tabular px-2 py-2 text-right">{p.returned}</td>
                  <td className="tabular px-2 py-2 text-right font-semibold">{p.remaining}</td>
                  <td className="tabular px-2 py-2 text-right">{formatGrams(p.gross_weight)}</td>
                  <td className="tabular px-2 py-2 text-right">{num(p.pure_weight) > 0 ? formatGrams(p.pure_weight) : '—'}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="px-2 py-2">{t('common.total')}</td>
                <td className="tabular px-2 py-2 text-right">{totals.issued}</td>
                <td className="tabular px-2 py-2 text-right">{totals.sold}</td>
                <td className="tabular px-2 py-2 text-right">{totals.returned}</td>
                <td className="tabular px-2 py-2 text-right">{totals.remaining}</td>
                <td className="tabular px-2 py-2 text-right">{formatKg(totals.gross)}</td>
                <td className="tabular px-2 py-2 text-right">{totals.pure > 0 ? formatKg(totals.pure) : '—'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <dl className="tabular space-y-1 rounded-lg bg-surface-2/70 px-3 py-2.5 text-sm">
          <dt className="mb-1 font-semibold text-ink">{t('silver.account')}</dt>
          <Row label={t('silver.pureGiven')} value={formatKg(summary.silver.pure_debit)} />
          <Row label={t('silver.pureReceived')} value={formatKg(summary.silver.pure_credit)} />
          <Row label={t('silver.cashReceived')} value={formatMoney(summary.silver.cash_received)} />
          <Row label={t('silver.pureOutstanding')} value={formatKg(summary.silver.pure_outstanding)} strong />
        </dl>
        <dl className="tabular space-y-1 rounded-lg bg-surface-2/70 px-3 py-2.5 text-sm">
          <dt className="mb-1 font-semibold text-ink">{t('settlement.moneyAccount')}</dt>
          <Row label={t('settlement.bills', { count: summary.money.bills })} value={formatMoney(summary.money.total)} />
          <Row label={t('payment.paid')} value={formatMoney(summary.money.paid)} />
          <Row label={t('wholesale.outstanding')} value={formatMoney(summary.money.outstanding)} strong />
        </dl>
      </div>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cx('flex justify-between gap-3', strong && 'border-t border-line pt-1 font-semibold')}>
      <span className={strong ? 'text-ink' : 'text-muted'}>{label}</span>
      <span className="text-ink">{value}</span>
    </div>
  );
}

/** Printable Nil bill / settlement receipt. */
export function SettlementReceipt({ settlement: s }: { settlement: Settlement }) {
  const { t, lang } = useI18n();
  const store = useStoreDetails();
  return (
    <article className="print-area rounded-2xl border border-line bg-surface p-5 sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-gold-400 pb-4">
        <div className="flex items-center gap-3">
          <Logo size={52} />
          <div>
            <h2 className="font-display text-2xl font-semibold text-ink">{store.name}</h2>
            <p className="text-xs text-muted">{[store.address, store.phone, store.email].filter(Boolean).join(' · ')}</p>
            {store.gstin && <p className="text-xs font-medium text-ink">GSTIN: {store.gstin}</p>}
          </div>
        </div>
        <div className="text-right">
          <p className="font-display text-lg font-semibold uppercase tracking-wide text-gold-700 dark:text-gold-300">{t('settlement.receiptTitle')}</p>
          <p className="tabular text-sm font-semibold text-ink">{s.receipt_number}</p>
        </div>
      </header>
      <section className="grid gap-4 py-4 text-sm sm:grid-cols-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t('invoice.billedTo')}</p>
          <p className="mt-1 font-semibold text-ink">{localName(lang, s.party_name)}</p>
          <p className="text-muted">{t(`partyTypes.${s.party_type}`)} · {s.party_mobile}</p>
          {s.party_address && <p className="text-muted">{s.party_address}</p>}
        </div>
        <div className="sm:text-right">
          <p className="text-muted">
            {t('settlement.settledOn')}: <span className="font-medium text-ink">{formatDateTime(s.settled_at, lang)}</span>
          </p>
          {s.summary.since && (
            <p className="text-muted">
              {t('settlement.period')}: {formatDate(s.summary.since, lang)} – {formatDate(s.settled_at, lang)}
            </p>
          )}
        </div>
      </section>
      <SummaryTables summary={s.summary} />
      <div className="mt-5">
        <Alert icon={CheckCircle2}>{t('settlement.nil')}</Alert>
      </div>
      {s.notes && (
        <p className="mt-3 text-sm text-muted">
          <span className="font-medium text-ink">{t('common.remarks')}:</span> {s.notes}
        </p>
      )}
      <footer className="mt-10 grid grid-cols-2 gap-6 text-xs text-muted">
        <div className="border-t border-line pt-2">{t('settlement.partySignature')}</div>
        <div className="border-t border-line pt-2 text-right">{t('settlement.authorised')}</div>
      </footer>
    </article>
  );
}
