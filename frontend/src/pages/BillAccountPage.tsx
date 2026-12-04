import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowDownLeft, ArrowLeft, FilePlus2, FileText, IndianRupee, Printer, Scale, SlidersHorizontal } from 'lucide-react';
import { useI18n } from '../i18n';
import { useAuth } from '../context/AppProviders';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate, formatMoney, num } from '../lib/format';
import { formatGrams, formatKg } from '../lib/silver';
import { localName } from '../lib/transliterate';
import type { BillGroupSummary, ChildBillRow, Invoice, SilverEntry } from '../lib/types';
import { Button, Card, CardHeader, DataTable, PageHeader, PageLoader, StatCard } from '../components/ui';
import InvoiceView from '../components/billing/InvoiceView';
import { SilverEntryModal, SilverLedgerTable, type NewEntryType } from '../components/wholesale/SilverAccount';

/**
 * A parent silver bill with its child bills: the original bill exactly as created, both balances
 * (pure silver and rupees), how they were reached, every child bill and the full date-wise ledger.
 * Later visits are recorded as child bills; the parent is never edited.
 */
export default function BillAccountPage() {
  const { id } = useParams();
  const { t, lang } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [adding, setAdding] = useState<NewEntryType | null>(null);
  const [showBill, setShowBill] = useState(false);
  const { data, loading, reload } = useAsync(
    () =>
      api
        .get<{ data: { invoice: Invoice; summary: BillGroupSummary; children: ChildBillRow[]; entries: SilverEntry[] } }>(`/wholesale/bills/${id}`)
        .then((r) => r.data),
    [id],
  );
  if (loading && !data) return <PageLoader />;
  if (!data) return null;
  const { invoice: inv, summary: s, children, entries } = data;
  const outstanding = num(s.pure_outstanding);
  const party = inv.party!;

  return (
    <div>
      <Link to={`/wholesale/parties/${party.id}?tab=bills`} className="no-print mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> {localName(lang, party.name)}
      </Link>
      <PageHeader
        title={`${t('billAccount.title')} · ${inv.invoiceNumber}`}
        subtitle={`${localName(lang, party.name)} · ${t('billAccount.parentOn', { date: formatDate(inv.invoiceDate, lang) })}`}
        actions={
          <div className="no-print flex flex-wrap gap-2">
            <Button variant="outline" icon={FileText} onClick={() => setShowBill((v) => !v)}>
              {showBill ? t('billAccount.hideBill') : t('billAccount.showBill')}
            </Button>
            <Button icon={FilePlus2} onClick={() => navigate(`/wholesale/bills/${inv.id}/child`)}>
              {t('childBill.new')}
            </Button>
            {/* Corrections are never made by editing a bill: only these recorded adjustments. */}
            {isAdmin && (
              <>
                <Button variant="ghost" icon={SlidersHorizontal} onClick={() => setAdding('adjust_add')}>
                  {t('silver.add_adjust_add')}
                </Button>
                <Button variant="ghost" icon={SlidersHorizontal} onClick={() => setAdding('adjust_less')}>
                  {t('silver.add_adjust_less')}
                </Button>
              </>
            )}
          </div>
        }
      />

      <section className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('silver.pureOutstanding')} value={formatKg(s.pure_outstanding)} sub={formatGrams(s.pure_outstanding)} icon={Scale} tone={outstanding > 0 ? 'rose' : 'green'} />
        <StatCard
          label={t('billAccount.amountOutstanding')}
          value={formatMoney(s.amount_outstanding)}
          sub={num(s.amount_outstanding) < 0 ? t('childBill.advanceShort') : undefined}
          icon={IndianRupee}
          tone={num(s.amount_outstanding) > 0 ? 'rose' : 'green'}
        />
        <StatCard label={t('billAccount.original')} value={formatKg(s.original_pure)} sub={`${t('silver.physical')}: ${formatKg(s.original_gross)} · ${formatMoney(s.original_amount)}`} icon={FileText} tone="blue" />
        <StatCard
          label={t('billAccount.silverReturned')}
          value={formatKg(num(s.return_pure) + num(s.product_return_pure))}
          sub={`${t('silver.physical')}: ${formatKg(num(s.return_gross) + num(s.product_return_gross))}`}
          icon={ArrowDownLeft}
          tone="gold"
        />
      </section>

      {/* How both balances are reached, line by line. */}
      <Card className="mb-5">
        <div className="tabular grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
          <Head>{t('billAccount.pureColumn')}</Head>
          <Head>{t('billAccount.amountColumn')}</Head>
          <Row label={t('billAccount.original')} pure={`+ ${formatGrams(s.original_pure)}`} amount={`+ ${formatMoney(s.original_amount)}`} />
          {num(s.taken_pure) > 0 && <Row label={t('billAccount.takenLater')} pure={`+ ${formatGrams(s.taken_pure)}`} amount={`+ ${formatMoney(s.taken_amount)}`} />}
          {(num(s.adjust_add) > 0 || num(s.adjust_add_amount) > 0) && (
            <Row label={t('silver.types.adjust_add')} pure={`+ ${formatGrams(s.adjust_add)}`} amount={`+ ${formatMoney(s.adjust_add_amount)}`} />
          )}
          <Row label={t('billAccount.cash')} pure={`− ${formatGrams(s.cash_pure)}`} amount={`− ${formatMoney(s.cash_total)}`} />
          <Row label={t('billAccount.silverReturned')} pure={`− ${formatGrams(s.return_pure)}`} amount={`− ${formatMoney(s.return_value)}`} />
          {num(s.product_return_pure) > 0 && (
            <Row label={t('silver.types.product_return')} pure={`− ${formatGrams(s.product_return_pure)}`} amount={`− ${formatMoney(s.product_return_value)}`} />
          )}
          {(num(s.adjust_less) > 0 || num(s.adjust_less_amount) > 0) && (
            <Row label={t('silver.types.adjust_less')} pure={`− ${formatGrams(s.adjust_less)}`} amount={`− ${formatMoney(s.adjust_less_amount)}`} />
          )}
          <Row label={t('billAccount.currentBalance')} pure={`${formatGrams(s.pure_outstanding)} (${formatKg(s.pure_outstanding)})`} amount={formatMoney(s.amount_outstanding)} strong />
        </div>
      </Card>

      <Card className="mb-5">
        <CardHeader title={t('childBill.list')} subtitle={t('childBill.listHint')} />
        <DataTable
          rows={children}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/billing/${r.id}`)}
          empty={t('childBill.none')}
          columns={[
            { key: 'n', header: t('invoice.number'), render: (r) => <span className="font-medium">{r.invoice_number}</span> },
            { key: 'd', header: t('common.date'), render: (r) => formatDate(r.invoice_date, lang) },
            { key: 'a', header: t('childBill.taken'), align: 'right', render: (r) => (num(r.taken_pure) > 0 ? `+ ${formatGrams(r.taken_pure)}` : '—') },
            { key: 'r', header: t('childBill.returned'), align: 'right', render: (r) => (num(r.returned_pure) > 0 ? `− ${formatGrams(r.returned_pure)}` : '—') },
            { key: 'c', header: t('billAccount.cash'), align: 'right', hideSm: true, render: (r) => (num(r.cash) > 0 ? formatMoney(r.cash) : '—') },
            { key: 'g', header: t('silver.physicalWeight'), align: 'right', hideSm: true, render: (r) => (num(r.returned_gross) > 0 ? formatGrams(r.returned_gross) : '—') },
          ]}
        />
      </Card>

      <Card className="mb-5">
        <CardHeader title={t('billAccount.ledger')} subtitle={t('billAccount.ledgerHint')} />
        <SilverLedgerTable entries={entries} showBill showAmount />
      </Card>

      {showBill && (
        <div>
          <div className="no-print mb-2 flex justify-end">
            <Button variant="outline" size="sm" icon={Printer} onClick={() => window.print()}>
              {t('common.print')}
            </Button>
          </div>
          <InvoiceView invoice={inv} />
        </div>
      )}

      <SilverEntryModal
        endpoint={`/wholesale/bills/${inv.id}/entries`}
        type={adding}
        outstanding={outstanding}
        amountOutstanding={num(s.amount_outstanding)}
        partyName={localName(lang, party.name)}
        onClose={() => setAdding(null)}
        onSaved={() => {
          setAdding(null);
          reload();
        }}
      />
    </div>
  );
}

function Head({ children }: { children: string }) {
  return <p className="hidden text-xs font-semibold uppercase tracking-wide text-muted sm:block">{children}</p>;
}

function Row({ label, pure, amount, strong }: { label: string; pure: string; amount: string; strong?: boolean }) {
  const cls = strong ? 'border-t border-line pt-1 font-semibold' : '';
  return (
    <>
      <div className={`flex justify-between gap-3 ${cls}`}>
        <span className={strong ? 'text-ink' : 'text-muted'}>{label}</span>
        <span className="text-ink">{pure}</span>
      </div>
      <div className={`flex justify-between gap-3 ${cls}`}>
        <span className="text-muted sm:hidden">{label}</span>
        <span className="ml-auto text-ink">{amount}</span>
      </div>
    </>
  );
}
