import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Clock, Scale, ShoppingBag, Store } from 'lucide-react';
import { useI18n } from '../i18n';
import { useToast } from '../context/AppProviders';
import { api } from '../lib/api';
import { toYmd } from '../lib/billDate';
import { useAsync, useDebounced } from '../lib/hooks';
import { dateInputToIso, formatDate, formatDateTime, formatMoney, num } from '../lib/format';
import { localName } from '../lib/transliterate';
import { EXTERNAL_STATUSES, type ExternalPurchase, type ExternalStatus } from '../lib/types';
import { Alert, Badge, Button, Card, DataTable, Input, Modal, PageHeader, Select, Spinner, StatCard, Textarea } from '../components/ui';

interface ListResponse {
  data: ExternalPurchase[];
  total: number;
  summary: { products: number; weight: string; pending: number; completed: number };
}

const NO_FILTERS = { search: '', supplier: '', customer: '', product: '', status: '', from: '', to: '' };

/** Products bought from other shops for retail customers. Internal: the supplier is never on the bill. */
export default function ExternalPurchasesPage() {
  const { t, te, lang } = useI18n();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [limit, setLimit] = useState(50);
  const [openId, setOpenId] = useState<number | null>(null);
  const q = useDebounced(filters);
  const { data, loading, error, reload } = useAsync(
    () => api.get<ListResponse>('/external-purchases', { ...q, from: dateInputToIso(q.from), to: dateInputToIso(q.to, 1), limit }),
    [q, limit],
  );
  const set = (patch: Partial<typeof NO_FILTERS>) => setFilters((f) => ({ ...f, ...patch }));
  const rows = data?.data ?? [];
  const s = data?.summary;

  return (
    <div>
      <PageHeader title={t('external.title')} />
      <section className="mb-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
        <StatCard label={t('external.total')} value={data?.total ?? '—'} icon={Store} />
        <StatCard label={t('external.products')} value={s?.products ?? '—'} icon={ShoppingBag} tone="blue" />
        <StatCard label={t('external.weight')} value={s ? `${num(s.weight)} g` : '—'} icon={Scale} tone="slate" />
        <StatCard label={t('external.pending')} value={s?.pending ?? '—'} icon={Clock} tone="rose" />
        <StatCard label={t('external.completed')} value={s?.completed ?? '—'} icon={CheckCircle2} tone="green" />
      </section>
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input label={t('common.search')} placeholder={t('external.searchPlaceholder')} value={filters.search} onChange={(e) => set({ search: e.target.value })} />
          <Input label={t('external.supplier')} value={filters.supplier} onChange={(e) => set({ supplier: e.target.value })} />
          <Input label={t('billing.customerName')} value={filters.customer} onChange={(e) => set({ customer: e.target.value })} />
          <Input label={t('items.productName')} value={filters.product} onChange={(e) => set({ product: e.target.value })} />
          <Input label={t('external.saleFrom')} type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} />
          <Input label={t('external.saleTo')} type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} />
          <Select
            label={t('common.status')}
            value={filters.status}
            onChange={(e) => set({ status: e.target.value })}
            placeholder={t('common.all')}
            options={EXTERNAL_STATUSES.map((x) => ({ value: x, label: t(`external.status_${x}`) }))}
          />
          <div className="flex items-end">
            <Button variant="ghost" size="sm" onClick={() => setFilters(NO_FILTERS)}>
              {t('common.clear')}
            </Button>
          </div>
        </div>
        {error ? (
          <Alert tone="error">{te(error)}</Alert>
        ) : (
          <DataTable
            rows={rows}
            loading={loading && !data}
            rowKey={(r) => r.id}
            onRowClick={(r) => setOpenId(r.id)}
            empty={t('common.noData')}
            columns={[
              { key: 'n', header: t('external.id'), render: (r) => <span className="whitespace-nowrap font-medium">{r.purchase_number}</span> },
              { key: 'st', header: t('common.status'), render: (r) => <StatusBadge status={r.status} /> },
              { key: 'b', header: t('billing.invoiceNumber'), render: (r) => <span className="whitespace-nowrap">{r.invoice_number}</span>, hideSm: true },
              { key: 'c', header: t('billing.customerName'), render: (r) => localName(lang, r.customer_name ?? '', r.customer_name_ta, r.customer_name_hi) },
              { key: 'p', header: t('items.productName'), render: (r) => r.product_name },
              { key: 's', header: t('external.supplier'), render: (r) => r.supplier_name },
              {
                key: 'w',
                header: t('invoice.weight'),
                align: 'right',
                render: (r) => <span className="tabular">{num(r.total_weight).toFixed(3)}</span>,
                hideSm: true,
              },
              { key: 'q', header: t('items.quantity'), align: 'right', render: (r) => r.quantity, hideSm: true },
              { key: 'd', header: t('external.purchaseDate'), render: (r) => (r.purchase_date ? <span className="whitespace-nowrap">{formatDate(r.purchase_date, lang)}</span> : '—'), hideSm: true },
              { key: 'sd', header: t('external.saleDate'), render: (r) => <span className="whitespace-nowrap">{formatDate(r.sale_date, lang)}</span>, hideSm: true },
            ]}
          />
        )}
        {data && rows.length < data.total && (
          <div className="mt-4 flex items-center justify-between text-sm text-muted">
            <span>{t('common.showing', { count: rows.length, total: data.total })}</span>
            <Button variant="outline" size="sm" onClick={() => setLimit((l) => Math.min(l + 50, 500))}>
              {t('common.loadMore')}
            </Button>
          </div>
        )}
      </Card>
      {openId !== null && (
        <RecordModal
          key={openId}
          id={openId}
          onClose={() => setOpenId(null)}
          onSaved={() => {
            setOpenId(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: ExternalStatus }) {
  const { t } = useI18n();
  const tone = { pending: 'amber', purchased: 'blue', delivered: 'gold', completed: 'green' } as const;
  return <Badge tone={tone[status]}>{t(`external.status_${status}`)}</Badge>;
}

function RecordModal({ id, onClose, onSaved }: { id: number; onClose: () => void; onSaved: () => void }) {
  const { t, te } = useI18n();
  const { data, error } = useAsync(() => api.get<{ data: ExternalPurchase }>(`/external-purchases/${id}`).then((r) => r.data), [id]);
  if (data) return <RecordForm record={data} onClose={onClose} onSaved={onSaved} />;
  return (
    <Modal open onClose={onClose} title={t('external.details')}>
      {error ? (
        <Alert tone="error">{te(error)}</Alert>
      ) : (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      )}
    </Modal>
  );
}

/** The full record. What was sold belongs to the bill; the supplier, date, status and notes are kept here. */
function RecordForm({ record: r, onClose, onSaved }: { record: ExternalPurchase; onClose: () => void; onSaved: () => void }) {
  const { t, te, lang } = useI18n();
  const notify = useToast();
  const [form, setForm] = useState({
    supplier_name: r.supplier_name,
    status: r.status,
    purchase_date: r.purchase_date ? toYmd(new Date(r.purchase_date)) : '',
    notes: r.notes ?? '',
  });
  const [saving, setSaving] = useState(false);
  const today = toYmd(new Date());

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await api.patch(`/external-purchases/${r.id}`, {
        supplier_name: form.supplier_name,
        status: form.status,
        purchase_date: form.status === 'pending' ? null : dateInputToIso(form.purchase_date || today),
        notes: form.notes || null,
      });
      notify(t('external.saved'));
      onSaved();
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const row = (label: string, value: ReactNode) => (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 font-medium text-ink">{value}</dd>
    </div>
  );
  return (
    <Modal
      open
      onClose={onClose}
      title={`${t('external.details')} · ${r.purchase_number}`}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="external-form" loading={saving}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <dl className="tabular mb-5 grid grid-cols-2 gap-4 rounded-xl bg-surface-2/70 p-4 text-sm sm:grid-cols-3">
        {row(
          t('billing.invoiceNumber'),
          <Link to={`/billing/${r.invoice_id}`} className="text-gold-700 hover:underline dark:text-gold-300">
            {r.invoice_number}
          </Link>,
        )}
        {row(t('billing.customerName'), localName(lang, r.customer_name ?? '', r.customer_name_ta, r.customer_name_hi))}
        {row(t('common.mobile'), r.customer_mobile ?? '—')}
        {row(t('items.productName'), r.product_name)}
        {row(t('items.metal'), t(`metals.${r.metal}`))}
        {row(t('items.quantity'), r.quantity)}
        {row(t('items.weightPerPiece'), `${num(r.weight).toFixed(3)} g`)}
        {row(t('totals.totalWeight'), `${num(r.total_weight).toFixed(3)} g`)}
        {row(t('external.saleAmount'), r.sale_amount ? formatMoney(r.sale_amount) : '—')}
        {row(t('external.saleDate'), formatDateTime(r.sale_date, lang))}
        {row(t('stock.recordedBy'), r.created_by_name ?? '—')}
      </dl>
      <form id="external-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Input
          label={t('external.supplier')}
          required
          value={form.supplier_name}
          onChange={(e) => setForm({ ...form, supplier_name: e.target.value })}
          hint={t('external.private')}
          maxLength={150}
          wrapClassName="sm:col-span-2"
        />
        <Select
          label={t('common.status')}
          value={form.status}
          onChange={(e) => {
            const status = e.target.value as ExternalStatus;
            // Pending = not bought yet, so no date; otherwise it starts at today.
            setForm({ ...form, status, purchase_date: status === 'pending' ? '' : form.purchase_date || today });
          }}
          options={EXTERNAL_STATUSES.map((x) => ({ value: x, label: t(`external.status_${x}`) }))}
        />
        <Input
          label={t('external.purchaseDate')}
          type="date"
          max={today}
          disabled={form.status === 'pending'}
          value={form.purchase_date}
          onChange={(e) => setForm({ ...form, purchase_date: e.target.value })}
        />
        <Textarea label={t('common.notes')} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={1000} wrapClassName="sm:col-span-2" />
      </form>
    </Modal>
  );
}
