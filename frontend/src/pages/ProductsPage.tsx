import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Barcode as BarcodeIcon, Info, Pencil, Printer, Trash2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { useAuth, useToast } from '../context/AppProviders';
import { api } from '../lib/api';
import { useAsync, useDebounced } from '../lib/hooks';
import { formatDate, formatDateTime, formatMoney, num } from '../lib/format';
import { CATEGORIES, METALS, OTHERS, STOCK_UNITS, byWeight, type Category, type Metal, type Movement, type Product, type StockUnit } from '../lib/types';
import { Alert, Badge, Button, Card, DataTable, type Column, Input, Modal, PageHeader, Select, Spinner, Textarea } from '../components/ui';
import { MovementBadge } from '../components/badges';
import { BarcodeModal, ProductBarcode } from '../components/BarcodeLabels';

export default function ProductsPage() {
  const { t, te, lang } = useI18n();
  const { isAdmin } = useAuth();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  // When the product was added: '' = any time, else a number of days back (0 = today).
  const [added, setAdded] = useState('');
  // '' = the default order (by category and name).
  const [sort, setSort] = useState<'' | 'name' | 'newest' | 'oldest'>('');
  const debounced = useDebounced(search);
  const [editing, setEditing] = useState<Product | null>(null);
  const [viewing, setViewing] = useState<Product | null>(null);
  const [labelsFor, setLabelsFor] = useState<Product | null>(null);
  const { data, loading, error, reload } = useAsync(() => {
    let addedFrom: string | undefined;
    if (added !== '') {
      // From local midnight, N days back, so "Today" means this shop's today.
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - Number(added));
      addedFrom = d.toISOString();
    }
    // With a date filter and no chosen order, list the latest first.
    const order = sort || (added !== '' ? 'newest' : 'name');
    return api.get<{ data: Product[] }>('/products', { search: debounced, category, added_from: addedFrom, sort: order }).then((r) => r.data);
  }, [debounced, category, added, sort]);
  // The Others filter: items received in an old item exchange, with how each was weighed and valued.
  const grams = (v: unknown) => <span className="tabular whitespace-nowrap">{num(v).toFixed(3)} g</span>;
  const othersColumns: Column<Product>[] = [
    { key: 'xg', header: t('others.grossWeight'), align: 'right', render: (r) => grams(r.exchange?.grossWeight) },
    { key: 'xn', header: t('exchange.netWeight'), align: 'right', render: (r) => grams(r.exchange?.netWeight), hideSm: true },
    { key: 'xu', header: t('others.purityShort'), render: (r) => r.exchange?.purity || '—', hideSm: true },
    { key: 'xt', header: t('exchange.touch'), align: 'right', render: (r) => `${num(r.exchange?.touch)}%`, hideSm: true },
    { key: 'xp', header: t('silver.pureWeight'), align: 'right', render: (r) => grams(r.exchange?.pureWeight), hideSm: true },
    { key: 'xr', header: t('exchange.rate'), align: 'right', render: (r) => formatMoney(r.exchange?.rate ?? 0), hideSm: true },
    { key: 'xv', header: t('exchange.value'), align: 'right', render: (r) => <span className="font-medium">{formatMoney(r.exchange?.value ?? 0)}</span> },
    { key: 'xd', header: t('others.receivedDate'), render: (r) => <span className="whitespace-nowrap">{r.exchange ? formatDate(r.exchange.receivedDate, lang) : '—'}</span>, hideSm: true },
  ];

  return (
    <div>
      {/* Products are created through Stock Inward, not here. */}
      <PageHeader title={t('products.title')} />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <Input placeholder={t('products.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} wrapClassName="w-full sm:w-72" aria-label={t('common.search')} />
          <Select
            aria-label={t('items.category')}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder={t('products.allCategories')}
            options={[...CATEGORIES, OTHERS].map((c) => ({ value: c, label: t(`categories.${c}`) }))}
            wrapClassName="w-full sm:w-52"
          />
          <Select
            aria-label={t('products.addedFilter')}
            value={added}
            onChange={(e) => setAdded(e.target.value)}
            placeholder={t('common.all')}
            options={[
              { value: '0', label: t('products.addedToday') },
              { value: '7', label: t('products.addedDays', { days: 7 }) },
              { value: '30', label: t('products.addedDays', { days: 30 }) },
            ]}
            wrapClassName="w-full sm:w-44"
          />
          <Select
            aria-label={t('products.sortBy')}
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
            placeholder={t('common.all')}
            options={[
              { value: 'name', label: t('products.sortName') },
              { value: 'newest', label: t('products.sortNewest') },
              { value: 'oldest', label: t('products.sortOldest') },
            ]}
            wrapClassName="w-full sm:w-44"
          />
          <Button
            icon={X}
            onClick={() => {
              setSearch('');
              setCategory('');
              setAdded('');
              setSort('');
            }}
          >
            {t('common.clear')}
          </Button>
        </div>
        {/* A failed load must not look like an empty shop. */}
        {!!error && (
          <div className="mb-4">
            <Alert tone="error">{te(error)}</Alert>
          </div>
        )}
        <DataTable
          rows={data ?? []}
          loading={loading && !data}
          rowKey={(r) => r.id}
          onRowClick={setViewing}
          empty={t('common.noData')}
          columns={[
            {
              key: 'n',
              header: t('items.productName'),
              render: (r) => (
                <div>
                  <p className="font-medium">{r.productName}</p>
                  {r.description && <p className="max-w-xs truncate text-xs text-muted">{r.description}</p>}
                  <p className="font-mono text-xs text-muted">
                    {r.barcode} · {t('products.addedOn', { date: formatDate(r.createdAt, lang) })}
                  </p>
                </div>
              ),
            },
            ...(category === OTHERS ? [] : [{ key: 'c', header: t('items.category'), render: (r: Product) => t(`categories.${r.category}`) }]),
            { key: 'm', header: t('items.metal'), render: (r) => <Badge tone={r.metal === 'gold' ? 'gold' : 'slate'}>{t(`metals.${r.metal}`)}</Badge>, hideSm: true },
            ...(category === OTHERS ? [] : [{
              key: 'w',
              header: t('items.weightPerPiece'),
              align: 'right' as const,
              render: (r: Product) =>
                byWeight(r) ? (
                  // Sold by weight: no fixed piece weight.
                  <Badge tone="green">{t('products.soldBy_gram')}</Badge>
                ) : (
                  <div>
                    <p>{num(r.weight).toFixed(3)} g</p>
                    <p className="text-xs text-muted">{t('products.perPiece')}</p>
                  </div>
                ),
            }]),
            {
              key: 'q',
              header: t('products.inStock'),
              align: 'right',
              render: (r) =>
                byWeight(r) ? (
                  // Stock in grams: a 1 g sale takes 1 g off.
                  num(r.stockWeight) <= 0 ? (
                    <Badge tone="red">{t('products.outOfStock')}</Badge>
                  ) : (
                    <div>
                      <p className="font-semibold">{num(r.stockWeight).toFixed(3)} g</p>
                      <p className="text-xs text-muted">{t('products.gramsInStock')}</p>
                    </div>
                  )
                ) : r.quantity === 0 ? (
                  <Badge tone="red">{t('products.outOfStock')}</Badge>
                ) : (
                  <div>
                    <p className={r.quantity <= 3 ? 'font-semibold text-amber-600' : 'font-semibold'}>
                      {r.quantity} {t('common.pieces')}
                    </p>
                    {/* Total weight of the pieces in stock. */}
                    <p className="text-xs text-muted">{t('products.totalWeight', { weight: (num(r.weight) * r.quantity).toFixed(3) })}</p>
                  </div>
                ),
            },
            ...(category === OTHERS ? othersColumns : [{
              key: 'p',
              header: t('products.purchasePrice'),
              align: 'right' as const,
              hideSm: true,
              render: (r: Product) =>
                byWeight(r) ? (
                  <div>
                    <p>{formatMoney(r.purchasePrice)}</p>
                    <p className="text-xs text-muted">{t('products.perGram')}</p>
                  </div>
                ) : (
                  <div>
                    <p>{formatMoney(r.purchasePrice)}</p>
                    {/* What one piece cost, and the same as a rate per gram. */}
                    <p className="text-xs text-muted">
                      {t('products.perPiece')}
                      {num(r.weight) > 0 && num(r.purchasePrice) > 0 ? ` · ${formatMoney(num(r.purchasePrice) / num(r.weight))}/g` : ''}
                    </p>
                  </div>
                ),
            }]),
            {
              key: 'a',
              header: '',
              align: 'right',
              render: (r) => (
                <div className="flex justify-end">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setLabelsFor(r);
                    }}
                    className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink"
                    aria-label={t('barcode.generate')}
                    title={t('barcode.generate')}
                  >
                    <BarcodeIcon className="h-4 w-4" />
                  </button>
                  {isAdmin && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing(r);
                      }}
                      className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink"
                      aria-label={t('common.edit')}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ),
            },
          ]}
        />
      </Card>
      <ProductFormModal
        product={editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
      <ProductMovementsModal
        product={viewing}
        onClose={() => setViewing(null)}
        onPrintLabel={(p) => {
          setViewing(null);
          setLabelsFor(p);
        }}
      />
      {labelsFor && <BarcodeModal product={labelsFor} onClose={() => setLabelsFor(null)} />}
    </div>
  );
}

function ProductFormModal({ product, open, onClose, onSaved }: { product: Product | null; open: boolean; onClose: () => void; onSaved: () => void }) {
  const { t, te } = useI18n();
  const notify = useToast();
  const blank = { product_name: '', category: 'Ring' as Category, metal: 'silver' as Metal, description: '', weight: '', purchase_price: '0', stock_unit: 'piece' as StockUnit };
  const [form, setForm] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const marker = open ? String(product?.id ?? 'new') : null;
  if (marker !== openedFor) {
    setOpenedFor(marker);
    if (open)
      setForm(
        product
          ? {
              product_name: product.productName,
              category: product.category,
              metal: product.metal,
              description: product.description ?? '',
              weight: String(num(product.weight)),
              purchase_price: String(num(product.purchasePrice)),
              stock_unit: product.stockUnit ?? 'piece',
            }
          : blank,
      );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const body = { ...form, description: form.description || null, weight: form.weight || '0', purchase_price: form.purchase_price || '0' };
      if (product) await api.patch(`/products/${product.id}`, body);
      else await api.post('/products', body);
      notify(t('products.saved'));
      onSaved();
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  /** Deletes a product added by mistake; the server refuses one that has bills or stock history. */
  async function remove() {
    if (!product || !window.confirm(t('products.deleteConfirm', { name: product.productName }))) return;
    setSaving(true);
    try {
      await api.delete(`/products/${product.id}`);
      notify(t('products.deleted'));
      onSaved();
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={product ? t('products.edit') : t('products.add')}
      footer={
        <>
          {product && product.category !== OTHERS && (
            <Button variant="danger" icon={Trash2} onClick={remove} disabled={saving} className="mr-auto">
              {t('common.delete')}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="product-form" loading={saving}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="product-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Input label={t('items.productName')} required value={form.product_name} onChange={(e) => setForm({ ...form, product_name: e.target.value })} maxLength={150} wrapClassName="sm:col-span-2" />
        <Select
          label={t('items.category')}
          required
          value={form.category}
          // Others marks items received in an exchange; it is not given or taken away by hand.
          disabled={form.category === OTHERS}
          onChange={(e) => setForm({ ...form, category: e.target.value as Category })}
          options={(form.category === OTHERS ? [OTHERS] : CATEGORIES).map((c) => ({ value: c, label: t(`categories.${c}`) }))}
        />
        <Select
          label={t('items.metal')}
          value={form.metal}
          onChange={(e) => setForm({ ...form, metal: e.target.value as Metal })}
          options={METALS.map((m) => ({ value: m, label: t(`metals.${m}`) }))}
        />
        {/* Pieces (each piece has its own weight) or by weight (stock kept in grams, sold by the gram). */}
        <Select
          label={t('products.soldBy')}
          value={form.stock_unit}
          onChange={(e) => setForm({ ...form, stock_unit: e.target.value as StockUnit })}
          options={STOCK_UNITS.map((u) => ({ value: u, label: t(`products.soldBy_${u}`) }))}
          hint={t(`products.soldByHint_${form.stock_unit}`)}
          wrapClassName="sm:col-span-2"
        />
        {form.stock_unit === 'piece' && (
          <Input label={t('items.weightPerPiece')} type="number" min="0" step="0.001" required value={form.weight} onChange={(e) => setForm({ ...form, weight: e.target.value })} />
        )}
        <Input
          label={t(form.stock_unit === 'gram' ? 'products.purchasePricePerGram' : 'products.purchasePrice')}
          type="number"
          min="0"
          step="0.01"
          value={form.purchase_price}
          onChange={(e) => setForm({ ...form, purchase_price: e.target.value })}
        />
        <Textarea label={t('items.description')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} wrapClassName="sm:col-span-2" />
        <div className="sm:col-span-2">
          <Alert icon={Info}>{t('products.stockNote')}</Alert>
        </div>
      </form>
    </Modal>
  );
}

function ProductMovementsModal({ product, onClose, onPrintLabel }: { product: Product | null; onClose: () => void; onPrintLabel: (p: Product) => void }) {
  const { t, lang } = useI18n();
  const { data, loading } = useAsync(
    () =>
      product
        ? api.get<{ data: Product & { movements: (Movement & { movementType: Movement['movement_type']; movementDate: string; partyName: string | null; createdByName: string | null })[] } }>(`/products/${product.id}`).then((r) => r.data)
        : Promise.resolve(null),
    [product?.id],
  );
  return (
    <Modal open={!!product} onClose={onClose} title={product?.productName ?? ''} size="xl">
      {loading || !data ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap gap-2 text-sm">
            <Badge tone="gold">{t(`categories.${data.category}`)}</Badge>
            <Badge>{t(`metals.${data.metal}`)}</Badge>
            <Badge tone="green">
              {t('products.inStock')}: {data.quantity}
            </Badge>
          </div>
          <div className="mb-4 flex flex-wrap items-center gap-4">
            <ProductBarcode code={data.barcode} />
            <Button variant="outline" icon={Printer} onClick={() => onPrintLabel(data)}>
              {t('barcode.print')}
            </Button>
          </div>
          {/* Received in an old item exchange: how it was weighed and valued, and on which bill. */}
          {data.exchange && (
            <dl className="tabular mb-4 grid grid-cols-2 gap-3 rounded-xl bg-surface-2/70 p-4 text-sm sm:grid-cols-5">
              {(
                [
                  [t('others.pieces'), data.exchange.pieces],
                  [t('others.grossWeight'), `${num(data.exchange.grossWeight).toFixed(3)} g`],
                  [t('exchange.lessWeight'), `${num(data.exchange.lessWeight).toFixed(3)} g`],
                  [t('exchange.netWeight'), `${num(data.exchange.netWeight).toFixed(3)} g`],
                  [t('others.purity'), data.exchange.purity || '—'],
                  [t('exchange.touch'), `${num(data.exchange.touch)}%`],
                  [t('silver.pureWeight'), `${num(data.exchange.pureWeight).toFixed(3)} g`],
                  [t('exchange.rate'), formatMoney(data.exchange.rate)],
                  [t('exchange.value'), formatMoney(data.exchange.value)],
                  [t('others.receivedDate'), formatDate(data.exchange.receivedDate, lang)],
                  [
                    t('others.receivedOn'),
                    <Link key="bill" to={`/billing/${data.exchange.invoiceId}`} className="text-gold-700 hover:underline dark:text-gold-300">
                      {data.exchange.invoiceNumber}
                    </Link>,
                  ],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className="mt-0.5 font-medium text-ink">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <h3 className="mb-2 text-sm font-semibold text-ink">{t('products.movements')}</h3>
          <DataTable
            rows={data.movements}
            rowKey={(r) => r.id}
            empty={t('common.noData')}
            columns={[
              { key: 'd', header: t('common.date'), render: (r) => formatDateTime(r.movementDate, lang) },
              { key: 't', header: t('stock.movementType'), render: (r) => <MovementBadge type={r.movementType} /> },
              { key: 'q', header: t('items.quantity'), align: 'right', render: (r) => r.quantity },
              { key: 'w', header: t('invoice.weight'), align: 'right', render: (r) => num(r.weight).toFixed(3) },
              { key: 'p', header: t('stock.party'), render: (r) => r.partyName ?? '—', hideSm: true },
              { key: 'u', header: t('stock.recordedBy'), render: (r) => r.createdByName ?? '—', hideSm: true },
              { key: 'r', header: t('common.remarks'), render: (r) => <span className="text-muted">{r.remarks}</span>, hideSm: true },
            ]}
          />
        </>
      )}
    </Modal>
  );
}
