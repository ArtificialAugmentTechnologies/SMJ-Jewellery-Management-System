import { useState, type FormEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Download, FileDown, Lock, Pencil, Undo2, Wallet } from 'lucide-react';
import { useI18n } from '../i18n';
import { useAuth, useMode, useToast } from '../context/AppProviders';
import { api } from '../lib/api';
import { useAsync, useDebounced } from '../lib/hooks';
import { dateInputToIso, formatDateTime, formatMoney, formatWeight, num } from '../lib/format';
import { localName } from '../lib/transliterate';
import { downloadCsv, downloadInvoicePdf } from '../lib/exporters';
import { PAYMENT_METHODS, type Invoice, type InvoiceRow, type PaymentMethod } from '../lib/types';
import { Button, Card, CardHeader, DataTable, Input, Modal, PageHeader, PageLoader, Select } from '../components/ui';
import { PaymentBadge } from '../components/badges';
import InvoiceView from '../components/billing/InvoiceView';
import BillingFlow from '../components/billing/BillingFlow';
import PrintBillButton from '../components/billing/PrintBillButton';
import { PurchaseHistory } from './PurchasePage';

interface ListResponse {
  data: InvoiceRow[];
  total: number;
  sum_grand_total: string;
  sum_weight: string;
  sum_gst: string;
}

/** Billing History follows the mode: sales bills for Retail / Wholesale, purchase bills for Purchase. */
export default function BillingPage() {
  const { mode } = useMode();
  return mode === 'purchase' ? <PurchaseHistory /> : <SalesHistory />;
}

function SalesHistory() {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  // Filters can be preset from the URL, e.g. a dashboard card links to /billing?type=retail.
  const [params] = useSearchParams();
  const [search, setSearch] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  // The Retail / Wholesale switch decides which bills are listed.
  const { mode: type } = useMode();
  const [gst, setGst] = useState(params.get('gst') ?? '');
  const [statusInput, setStatus] = useState(params.get('status') ?? '');
  // Retail has no unpaid / outstanding bills to filter by; those apply to wholesale only.
  const status = type === 'retail' && (statusInput === 'unpaid' || statusInput === 'outstanding') ? '' : statusInput;
  const [from, setFrom] = useState(params.get('from') ?? '');
  const [to, setTo] = useState(params.get('to') ?? '');
  const [limit, setLimit] = useState(50);
  const dSearch = useDebounced(search);
  const dNo = useDebounced(invoiceNo);
  const { data, loading } = useAsync(
    () =>
      api.get<ListResponse>('/invoices', {
        search: dSearch,
        invoice_number: dNo,
        type,
        gst,
        payment_status: status,
        from: dateInputToIso(from),
        to: dateInputToIso(to, 1),
        limit,
      }),
    [dSearch, dNo, type, gst, status, from, to, limit],
  );
  const rows = data?.data ?? [];

  const clear = () => {
    setSearch('');
    setInvoiceNo('');
    setGst('');
    setStatus('');
    setFrom('');
    setTo('');
  };

  function exportCsv() {
    downloadCsv(
      `billing-history-${type}-${new Date().toISOString().slice(0, 10)}`,
      ['Invoice Number', 'Type', 'Customer / Party', 'Mobile', 'Invoice Date', 'Total Weight (g)', 'GST', 'Grand Total', 'Paid', 'Payment Status'],
      rows.map((r) => [r.invoice_number, r.invoice_type, r.owner_name, r.owner_mobile, formatDateTime(r.invoice_date), num(r.total_weight).toFixed(3), num(r.gst_amount).toFixed(2), num(r.grand_total).toFixed(2), num(r.amount_paid).toFixed(2), r.payment_status]),
    );
  }

  return (
    <div>
      <PageHeader
        title={t('billing.title')}
        subtitle={t(`invoiceTypes.${type}`)}
        actions={
          <Button variant="outline" icon={FileDown} onClick={exportCsv} disabled={!rows.length}>
            {t('common.exportCsv')}
          </Button>
        }
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <Input label={t('billing.customerName')} placeholder={t('billing.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} wrapClassName="lg:col-span-2" />
          <Input label={t('billing.invoiceNumber')} placeholder="SMJ-R-…" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
          <Select
            label={t('billing.gst')}
            value={gst}
            onChange={(e) => setGst(e.target.value)}
            placeholder={t('common.all')}
            options={[
              { value: 'yes', label: t('billing.withGst') },
              { value: 'no', label: t('billing.withoutGst') },
            ]}
          />
          <Input label={t('common.from')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input label={t('common.to')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <Select
            label={t('payment.status')}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            placeholder={t('common.all')}
            // "Unpaid" and "Outstanding" are for wholesale (credit) bills only.
            options={[
              ...(type === 'wholesale' ? (['paid', 'partial', 'unpaid'] as const) : (['paid', 'partial'] as const)).map((s) => ({
                value: s,
                label: t(`paymentStatus.${s}`),
              })),
              ...(type === 'wholesale' ? [{ value: 'outstanding', label: t('dashboard.outstanding') }] : []),
            ]}
          />
          <div className="flex items-end lg:col-span-5">
            <Button variant="ghost" size="sm" onClick={clear}>
              {t('common.clear')}
            </Button>
            {data && (
              <p className="tabular ml-auto text-sm text-muted">
                {t('billing.totals', { count: data.total, weight: formatWeight(data.sum_weight), amount: formatMoney(data.sum_grand_total) })}
                {num(data.sum_gst) > 0 && ` · ${t('billing.gstTotal', { amount: formatMoney(data.sum_gst) })}`}
              </p>
            )}
          </div>
        </div>
        <DataTable
          rows={rows}
          loading={loading && !data}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/billing/${r.id}`)}
          empty={t('common.noData')}
          columns={[
            { key: 'n', header: t('billing.invoiceNumber'), render: (r) => <span className="font-medium whitespace-nowrap">{r.invoice_number}</span> },
            {
              key: 'c',
              header: t('billing.customerName'),
              render: (r) => (
                <div>
                  <p>{localName(lang, r.owner_name, r.owner_name_ta, r.owner_name_hi)}</p>
                  <p className="text-xs text-muted md:hidden">{r.owner_mobile}</p>
                </div>
              ),
            },
            { key: 'm', header: t('common.mobile'), render: (r) => r.owner_mobile, hideSm: true },
            { key: 'd', header: t('invoice.date'), render: (r) => <span className="whitespace-nowrap">{formatDateTime(r.invoice_date, lang)}</span>, hideSm: true },
            { key: 'w', header: t('totals.totalWeight'), align: 'right', render: (r) => num(r.total_weight).toFixed(3), hideSm: true },
            { key: 'gst', header: t('billing.gst'), align: 'right', render: (r) => (num(r.gst_amount) > 0 ? <span className="tabular">{formatMoney(r.gst_amount)}</span> : <span className="text-muted">—</span>), hideSm: true },
            { key: 'g', header: t('totals.grandTotal'), align: 'right', render: (r) => <span className="tabular font-medium">{formatMoney(r.grand_total)}</span> },
            { key: 's', header: t('payment.status'), render: (r) => <PaymentBadge status={r.payment_status} /> },
          ]}
        />
        {data && rows.length < data.total && (
          <div className="mt-4 flex items-center justify-between text-sm text-muted">
            <span>{t('common.showing', { count: rows.length, total: data.total })}</span>
            <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + 50)}>
              {t('common.loadMore')}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

export function InvoicePage() {
  const { id } = useParams();
  const { t, te, lang } = useI18n();
  const notify = useToast();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const { data: inv, loading, setData, error } = useAsync(() => api.get<{ data: Invoice }>(`/invoices/${id}`).then((r) => r.data), [id]);
  const [payOpen, setPayOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);

  if (loading && !inv) return <PageLoader />;
  if (!inv) return <p className="py-10 text-center text-muted">{error ? te(error) : t('invoice.notFound')}</p>;
  const balance = num(inv.grandTotal) - num(inv.amountPaid);

  async function addPayment(e: FormEvent) {
    e.preventDefault();
    if (!inv) return;
    if (!(num(amount) > 0) || num(amount) > balance + 0.0001) {
      notify(t('payment.exceeds'), 'error');
      return;
    }
    setSaving(true);
    try {
      const r = await api.post<{ data: Invoice }>(`/invoices/${inv.id}/payments`, { amount, method, reference: reference || null });
      setData(r.data);
      setPayOpen(false);
      setAmount('');
      setReference('');
      notify(t('payment.recorded'));
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const paid = inv.payments.filter((p) => p.paymentMethod !== 'silver_account');
  return (
    <div>
      <div className="no-print mb-4 flex flex-wrap items-center gap-2">
        <PrintBillButton />
        <Button variant="secondary" icon={Download} onClick={() => downloadInvoicePdf(inv)}>
          {t('common.downloadPdf')}
        </Button>
        {/* Silver bill: never edited; payments, silver returns and adjustments go on its own account. */}
        {inv.silverBill ? (
          <>
            <Button variant="outline" icon={Wallet} onClick={() => navigate(`/wholesale/bills/${inv.id}`)}>
              {t('billAccount.open')}
            </Button>
            {/* Pieces brought back (e.g. 5 of 10 chains): a child bill on the parent, back into stock. */}
            <Button variant="outline" icon={Undo2} onClick={() => navigate(`/wholesale/bills/${inv.parentInvoiceId ?? inv.id}/child?return=product`)}>
              {t('childBill.returnProducts')}
            </Button>
          </>
        ) : (
          balance > 0 && (
            <Button
              variant="outline"
              icon={Wallet}
              onClick={() => {
                setAmount(String(Number(balance.toFixed(2))));
                setPayOpen(true);
              }}
            >
              {t('payment.record')}
            </Button>
          )
        )}
        {inv.silverBill ? (
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted">
            <Lock className="h-3.5 w-3.5" /> {t('billAccount.locked')}
          </span>
        ) : isAdmin ? (
          <Button variant="outline" icon={Pencil} onClick={() => navigate(`/billing/${inv.id}/edit`)}>
            {t('retail.editBill')}
          </Button>
        ) : (
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted">
            <Lock className="h-3.5 w-3.5" /> {t('invoice.immutable')}
          </span>
        )}
      </div>
      <InvoiceView invoice={inv} />

      {/* Money actually taken (a balance carried on the silver account is already in the bill above). */}
      {(!inv.silverBill || paid.length > 0) && (
        <Card className="no-print mt-5">
          <CardHeader title={t('payment.history')} />
          <DataTable
            rows={paid}
            rowKey={(r) => r.id}
            empty={t('payment.noPayments')}
            columns={[
              { key: 'd', header: t('common.date'), render: (r) => formatDateTime(r.paymentDate, lang) },
              { key: 'm', header: t('payment.method'), render: (r) => t(`paymentMethods.${r.paymentMethod}`) },
              { key: 'r', header: t('payment.reference'), render: (r) => r.paymentReference ?? '—', hideSm: true },
              { key: 'u', header: t('stock.recordedBy'), render: (r) => r.receivedByName ?? '—', hideSm: true },
              { key: 'a', header: t('invoice.amount'), align: 'right', render: (r) => <span className="tabular font-medium">{formatMoney(r.amount)}</span> },
            ]}
          />
        </Card>
      )}

      <Modal
        open={payOpen}
        onClose={() => setPayOpen(false)}
        title={t('payment.record')}
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setPayOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="pay-form" loading={saving}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form id="pay-form" onSubmit={addPayment} className="space-y-3">
          <p className="tabular text-sm text-muted">
            {t('payment.balance')}: <span className="font-semibold text-ink">{formatMoney(balance)}</span>
          </p>
          <Input label={t('payment.amount')} type="number" min="0.01" step="0.01" max={balance.toFixed(2)} required value={amount} onChange={(e) => setAmount(e.target.value)} prefix="₹" />
          <Select label={t('payment.method')} value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(`paymentMethods.${m}`) }))} />
          <Input label={t('payment.reference')} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} />
        </form>
      </Modal>
    </div>
  );
}

/** Admin: edit a saved bill with the same step-by-step flow used to create it. */
export function InvoiceEditPage() {
  const { id } = useParams();
  const { t, te, lang } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const { data: inv, loading, error } = useAsync(() => api.get<{ data: Invoice }>(`/invoices/${id}`).then((r) => r.data), [id]);

  if (!isAdmin) return <p className="py-10 text-center text-muted">{t('invoice.immutable')}</p>;
  if (loading && !inv) return <PageLoader />;
  if (!inv) return <p className="py-10 text-center text-muted">{error ? te(error) : t('invoice.notFound')}</p>;
  const owner = inv.customer ?? inv.party;
  if (!owner) return null;

  return (
    <div>
      <PageHeader title={`${t('retail.editBill')} · ${inv.invoiceNumber}`} />
      <BillingFlow
        type={inv.invoiceType}
        owner={{ ...owner, address: inv.party?.address ?? null, partyType: inv.party?.partyType }}
        ownerStepLabel={t('retail.steps.customer')}
        ownerCard={
          <Card className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-medium text-ink">{localName(lang, owner.name, inv.customer?.nameTa, inv.customer?.nameHi)}</p>
              <p className="text-sm text-muted">{owner.mobileNumber}</p>
            </div>
            <span className="tabular text-sm font-semibold text-gold-700 dark:text-gold-300">{inv.invoiceNumber}</span>
          </Card>
        }
        onChangeOwner={() => navigate(`/billing/${inv.id}`)}
        onNewBill={() => navigate(inv.invoiceType === 'retail' ? '/retail' : '/wholesale/new-bill')}
        editInvoice={inv}
      />
    </div>
  );
}
