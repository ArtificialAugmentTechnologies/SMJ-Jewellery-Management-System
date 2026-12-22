import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Download, FileDown, Plus, Printer, Save, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { useRate, useToast } from '../context/AppProviders';
import { api } from '../lib/api';
import { useAsync, useDebounced } from '../lib/hooks';
import { dateInputToIso, formatDateTime, formatMoney, formatWeight, num } from '../lib/format';
import { discountPaise, paiseToNumber } from '../lib/money';
import { pureFromCash, pureFromGross, pureToGrams, valueOfPure } from '../lib/silver';
import { clampBillDate, minBillDate, toYmd } from '../lib/billDate';
import { purchaseLedger, purchaseSide } from '../lib/ledger';
import { downloadCsv, downloadPurchasePdf } from '../lib/exporters';
import { useStoreDetails } from '../lib/store';
import { GST_RATE, type GstType, type Product, type Purchase, type PurchaseRow } from '../lib/types';
import { Alert, Button, Card, CardHeader, DataTable, Input, PageHeader, PageLoader, Select, UnitToggle, cx } from '../components/ui';
import { Logo } from '../components/layout/AppLayout';
import { GstBox, checkGstin, gstinStateHint, rememberSellerGstin, rememberedSellerGstin } from '../components/billing/GstBox';
import { LedgerTable, SideTag, signedGrams, signedMoney } from '../components/billing/Ledger';

interface DraftLine {
  key: number;
  type: 'item' | 'metal' | 'cash';
  name: string;
  weight: string;
  touch: string;
  amount: string;
}

let seq = 1;
/** Dropdown value for "type a product name". */
const OTHER = '__other__';
const valid = (l: Omit<DraftLine, 'key'>) =>
  l.type === 'cash'
    ? Number(l.amount) > 0
    : Number(l.weight) > 0 && Number(l.touch) > 0 && Number(l.touch) <= 100 && (l.type !== 'item' || !!l.name.trim());

/** Purchase bill: name, date, products bought (pure 1), metal / cash given back (pure 2), balance. */
export default function PurchasePage() {
  const { t, te } = useI18n();
  const notify = useToast();
  const navigate = useNavigate();
  const { rate } = useRate();
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [date, setDate] = useState(() => toYmd(new Date()));
  const [rateText, setRateText] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [item, setItem] = useState({ name: '', weight: '', touch: '' });
  const [ret, setRet] = useState<{ type: 'metal' | 'cash'; weight: string; touch: string; amount: string }>({ type: 'metal', weight: '', touch: '', amount: '' });
  const [notes, setNotes] = useState('');
  const [gstType, setGstType] = useState<GstType>('none');
  // GST numbers printed on the bill: the shop's (under the logo) and the supplier's (beside the date).
  const [sellerGstinOn, setSellerGstinOn] = useState(false);
  const [sellerGstin, setSellerGstin] = useState(rememberedSellerGstin);
  const [supplierGstinOn, setSupplierGstinOn] = useState(false);
  const [supplierGstin, setSupplierGstin] = useState('');
  const sellerCheck = checkGstin(sellerGstinOn, sellerGstin);
  const supplierCheck = checkGstin(supplierGstinOn, supplierGstin);
  const gstinHint = gstinStateHint(gstType, supplierCheck.value);
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);

  // Today's silver rate per gram, unless typed.
  const silverRate = rateText || (rate ? String(Number(rate.silverRatePerGram)) : '');
  const { data: products } = useAsync(() => api.get<{ data: Product[] }>('/products', { metal: 'silver' }).then((r) => r.data), []);
  // Unique product names (stock and product list), A to Z.
  const productNames = useMemo(
    () => [...new Set((products ?? []).map((p) => p.productName.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [products],
  );
  const [manualName, setManualName] = useState(false);
  const recent = useAsync(() => api.get<{ data: PurchaseRow[] }>('/purchases', { limit: 20 }).then((r) => r.data), []);

  const pureOf = (l: Omit<DraftLine, 'key'>) =>
    l.type === 'cash' ? pureFromCash(l.amount, silverRate) : pureFromGross(l.weight, l.touch);
  const pureIn = lines.filter((l) => l.type === 'item').reduce((a, l) => a + pureOf(l), 0n);
  const pureOut = lines.filter((l) => l.type !== 'item').reduce((a, l) => a + pureOf(l), 0n);
  const balance = pureIn - pureOut;
  // GST (3%) on the value of the silver bought: added to the rupees, the pure balance is unchanged.
  const gst = gstType === 'none' ? 0n : discountPaise(valueOfPure(pureIn, silverRate), GST_RATE, 'percent');
  const balanceAmount = paiseToNumber((balance < 0n ? -valueOfPure(-balance, silverRate) : valueOfPure(balance, silverRate)) + gst);

  const itemLine = { type: 'item' as const, name: item.name, weight: item.weight, touch: item.touch, amount: '' };
  const retLine = { type: ret.type, name: '', weight: ret.weight, touch: ret.touch, amount: ret.amount };
  const add = (l: Omit<DraftLine, 'key'>, reset: () => void) => {
    if (!valid(l)) return;
    setLines((list) => [...list, { ...l, key: seq++ }]);
    reset();
  };

  // Draft bill shown live while typing (and exactly what the saved bill will show).
  const draft: Purchase = useMemo(
    () => ({
      id: 0,
      purchase_number: '—',
      supplier_name: name.trim(),
      supplier_mobile: mobile || null,
      purchase_date: new Date(`${date}T${new Date().toTimeString().slice(0, 8)}`).toISOString(),
      silver_rate: silverRate || '0',
      total_weight: '0',
      pure_in: String(pureToGrams(pureIn)),
      pure_out: String(pureToGrams(pureOut)),
      balance_pure: String(pureToGrams(balance)),
      balance_amount: String(balanceAmount),
      gst_type: gstType,
      gst_rate: gstType === 'none' ? '0' : GST_RATE,
      gst_amount: String(paiseToNumber(gst)),
      seller_gstin: sellerCheck.value || null,
      supplier_gstin: supplierCheck.value || null,
      notes: notes || null,
      lines: lines.map((l) => ({
        id: l.key,
        line_type: l.type,
        item_name: l.type === 'cash' ? t('purchase.cash') : l.name || t('purchase.metal'),
        weight: l.type === 'cash' ? null : l.weight,
        touch: l.type === 'cash' ? null : l.touch,
        amount: l.type === 'cash' ? l.amount : null,
        pure_weight: String(pureToGrams(pureOf(l))),
      })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [name, mobile, date, silverRate, lines, notes, gstType, sellerCheck.value, supplierCheck.value, t],
  );

  const errors = {
    name: !name.trim() ? t('purchase.supplier') : null,
    items: !lines.some((l) => l.type === 'item') ? t('purchase.needItem') : null,
    rate: !(Number(silverRate) > 0) ? t('exchange.rateRequired') : null,
    gst: sellerCheck.invalid || supplierCheck.invalid ? t('totals.gstinInvalid') : null,
  };
  const hasError = Object.values(errors).some(Boolean);

  async function save() {
    setTried(true);
    if (hasError) return;
    setSaving(true);
    try {
      const r = await api.post<{ data: Purchase }>('/purchases', {
        supplier_name: name.trim(),
        supplier_mobile: mobile.trim() || null,
        purchase_date: draft.purchase_date,
        silver_rate: Number(silverRate).toFixed(5).replace(/\.?0+$/, ''),
        notes: notes.trim() || null,
        gst_type: gstType,
        seller_gstin: sellerCheck.value || null,
        supplier_gstin: supplierCheck.value || null,
        lines: lines.map((l) =>
          l.type === 'cash'
            ? { type: 'cash', amount: l.amount }
            : { type: l.type, item_name: l.name.trim() || null, weight: l.weight, touch: l.touch },
        ),
      });
      rememberSellerGstin(sellerCheck.value);
      notify(t('purchase.saved', { number: r.data.purchase_number }));
      navigate(`/purchase/${r.data.id}`);
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const pureHint = (weight: string, touch: string) =>
    Number(weight) > 0 && Number(touch) > 0 ? `${t('purchase.pure')}: ${signedGrams(pureToGrams(pureFromGross(weight, touch)))}` : undefined;

  return (
    <div>
      <PageHeader title={t('purchase.newBill')} />
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5">
          <Card>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input label={t('purchase.supplier')} required value={name} onChange={(e) => setName(e.target.value)} maxLength={150} error={tried ? errors.name && t('common.required') : null} />
              <Input label={t('purchase.mobile')} inputMode="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} maxLength={15} />
              <Input
                label={t('purchase.date')}
                type="date"
                min={minBillDate()}
                max={toYmd(new Date())}
                value={date}
                onChange={(e) => setDate(clampBillDate(e.target.value))}
                hint={t('invoice.dateRange')}
              />
              <Input
                label={t('purchase.rate')}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={silverRate}
                onChange={(e) => setRateText(e.target.value)}
                error={tried ? errors.rate : null}
              />
            </div>
          </Card>

          {/* 1. Products bought: weight × touch = pure (pure 1). */}
          <Card>
            <CardHeader title={`1. ${t('purchase.products')}`} />
            <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start">
              {/* Products from stock in a dropdown; "Other" lets a name be typed for anything not in the list. */}
              <div className="min-w-0 space-y-2">
                <Select
                  label={t('purchase.productName')}
                  value={manualName ? OTHER : item.name}
                  onChange={(e) => {
                    const v = e.target.value;
                    setManualName(v === OTHER);
                    setItem({ ...item, name: v === OTHER ? '' : v });
                  }}
                  placeholder={t('purchase.pickProduct')}
                  options={[
                    ...productNames.map((n) => ({ value: n, label: n })),
                    { value: OTHER, label: t('purchase.otherProduct') },
                  ]}
                />
                {manualName && (
                  <Input
                    aria-label={t('purchase.productName')}
                    placeholder={t('purchase.typeProduct')}
                    autoComplete="off"
                    autoFocus
                    value={item.name}
                    onChange={(e) => setItem({ ...item, name: e.target.value })}
                    maxLength={150}
                  />
                )}
              </div>
              <Input label={t('purchase.weight')} type="number" inputMode="decimal" min="0" step="0.001" value={item.weight} onChange={(e) => setItem({ ...item, weight: e.target.value })} />
              <Input
                label={t('purchase.touch')}
                type="number"
                inputMode="decimal"
                min="0"
                max="100"
                step="0.01"
                value={item.touch}
                onChange={(e) => setItem({ ...item, touch: e.target.value })}
                hint={pureHint(item.weight, item.touch)}
              />
              <Button icon={Plus} className="sm:mt-6" disabled={!valid(itemLine)} onClick={() => add(itemLine, () => {
                setItem({ name: '', weight: '', touch: item.touch });
                setManualName(false);
              })}>
                {t('purchase.add')}
              </Button>
            </div>
            <LineList lines={lines.filter((l) => l.type === 'item')} pureOf={pureOf} onRemove={(k) => setLines((x) => x.filter((l) => l.key !== k))} />
            {tried && errors.items && <p className="mt-2 text-sm text-rose-600">{errors.items}</p>}
          </Card>

          {/* 2. Metal or cash given back: weight × touch (or cash ÷ rate) = pure (pure 2). */}
          <Card>
            <CardHeader
              title={`2. ${t('purchase.returns')}`}
              actions={
                <UnitToggle<'metal' | 'cash'>
                  label={t('purchase.returns')}
                  value={ret.type}
                  onChange={(type) => setRet({ ...ret, type })}
                  options={[
                    { value: 'metal', label: t('purchase.metal') },
                    { value: 'cash', label: t('purchase.cash') },
                  ]}
                />
              }
            />
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start">
              {ret.type === 'metal' ? (
                <>
                  <Input label={t('purchase.weight')} type="number" inputMode="decimal" min="0" step="0.001" value={ret.weight} onChange={(e) => setRet({ ...ret, weight: e.target.value })} />
                  <Input
                    label={t('purchase.touch')}
                    type="number"
                    inputMode="decimal"
                    min="0"
                    max="100"
                    step="0.01"
                    value={ret.touch}
                    onChange={(e) => setRet({ ...ret, touch: e.target.value })}
                    hint={pureHint(ret.weight, ret.touch)}
                  />
                </>
              ) : (
                <Input
                  label={t('purchase.amount')}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  value={ret.amount}
                  onChange={(e) => setRet({ ...ret, amount: e.target.value })}
                  wrapClassName="sm:col-span-2"
                  hint={
                    Number(ret.amount) > 0 && Number(silverRate) > 0
                      ? `${t('purchase.pure')}: ${signedGrams(pureToGrams(pureFromCash(ret.amount, silverRate)))}`
                      : undefined
                  }
                />
              )}
              <Button icon={Plus} className="sm:mt-6" disabled={!valid(retLine) || (ret.type === 'cash' && !(Number(silverRate) > 0))} onClick={() => add(retLine, () => setRet({ ...ret, weight: '', amount: '' }))}>
                {t('purchase.add')}
              </Button>
            </div>
            <LineList lines={lines.filter((l) => l.type !== 'item')} pureOf={pureOf} onRemove={(k) => setLines((x) => x.filter((l) => l.key !== k))} />
          </Card>

          {/* 3. GST, the same choices as a wholesale bill. */}
          <Card>
            <GstBox
              gstType={gstType}
              onGstType={setGstType}
              gst={gst}
              hints="purchase.gstTypes"
              gstins={[
                {
                  label: t('totals.sellerGstin'),
                  on: sellerGstinOn,
                  onToggle: setSellerGstinOn,
                  value: sellerGstin,
                  onChange: setSellerGstin,
                  error: sellerCheck.invalid ? t('totals.gstinInvalid') : null,
                },
                {
                  label: t('purchase.supplierGstin'),
                  on: supplierGstinOn,
                  onToggle: setSupplierGstinOn,
                  value: supplierGstin,
                  onChange: setSupplierGstin,
                  error: supplierCheck.invalid ? t('totals.gstinInvalid') : null,
                  hint: gstinHint ? t(gstinHint) : undefined,
                },
              ]}
            />
            {tried && errors.gst && <p className="mt-2 text-sm text-rose-600">{errors.gst}</p>}
          </Card>

          {/* 4. Balance: pure 1 − pure 2, and its value at today's rate (plus GST). */}
          <Card>
            <dl className="tabular divide-y divide-line text-sm">
              <SumRow label={t('purchase.pure1')} value={signedGrams(pureToGrams(pureIn))} />
              <SumRow label={t('purchase.pure2')} value={signedGrams(-pureToGrams(pureOut))} />
              <SumRow label={t('purchase.balancePure')} value={signedGrams(pureToGrams(balance))} strong />
              {gst > 0n && (
                <SumRow label={`${t(gstType === 'igst' ? 'totals.igst' : 'totals.gst')} (${GST_RATE}%)`} value={`+ ${formatMoney(paiseToNumber(gst))}`} />
              )}
              <SumRow label={`${t('purchase.balanceAmount')} (× ${silverRate ? formatMoney(silverRate) : '—'}${gst > 0n ? ` + ${t('totals.gst')}` : ''})`} value={signedMoney(balanceAmount)} strong />
            </dl>
            <p className="mt-2 text-right text-sm font-semibold">
              <SideTag pure={purchaseSide(draft)} positive={t('purchase.shopGives')} negative={t('purchase.supplierGives')} />
            </p>
            <Input wrapClassName="mt-3" label={t('common.notes')} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
            <div className="mt-4 flex justify-end">
              <Button icon={Save} onClick={save} loading={saving} disabled={tried && hasError} className="w-full sm:w-auto">
                {t('purchase.save')}
              </Button>
            </div>
          </Card>
        </div>

        <div className="min-w-0 xl:sticky xl:top-20">
          <PurchaseView purchase={draft} draft />
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader title={t('purchase.recent')} />
        <DataTable
          rows={recent.data ?? []}
          loading={recent.loading}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/purchase/${r.id}`)}
          empty={t('purchase.none')}
          columns={[
            { key: 'no', header: t('purchase.number'), render: (r) => <span className="font-medium">{r.purchase_number}</span> },
            { key: 'name', header: t('purchase.supplier'), render: (r) => r.supplier_name },
            { key: 'date', header: t('purchase.date'), render: (r) => formatDateTime(r.purchase_date), hideSm: true },
            { key: 'pure', header: t('purchase.balancePure'), align: 'right', render: (r) => <span className="tabular">{signedGrams(num(r.balance_pure))}</span> },
            {
              key: 'amt',
              header: t('purchase.balanceAmount'),
              align: 'right',
              render: (r) => (
                <span className="tabular">
                  {signedMoney(num(r.balance_amount))}
                  <span className="block text-xs">
                    <SideTag pure={purchaseSide(r)} positive={t('purchase.shopGives')} negative={t('purchase.supplierGives')} />
                  </span>
                </span>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}

function SumRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cx('flex justify-between gap-3 py-1.5', strong && 'font-semibold text-ink')}>
      <dt className={strong ? 'text-ink' : 'text-muted'}>{label}</dt>
      <dd className="text-ink">{value}</dd>
    </div>
  );
}

function LineList({ lines, pureOf, onRemove }: { lines: DraftLine[]; pureOf: (l: DraftLine) => bigint; onRemove: (key: number) => void }) {
  const { t } = useI18n();
  if (!lines.length) return null;
  return (
    <ul className="mt-3 divide-y divide-line rounded-xl border border-line">
      {lines.map((l) => (
        <li key={l.key} className="flex items-center gap-3 px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-ink">{l.type === 'cash' ? t('purchase.cash') : l.name || t('purchase.metal')}</p>
            <p className="tabular text-xs text-muted">
              {l.type === 'cash' ? formatMoney(l.amount) : `${num(l.weight).toFixed(3)} g × ${num(l.touch)}%`} = {signedGrams(pureToGrams(pureOf(l)))} g
            </p>
          </div>
          <button type="button" onClick={() => onRemove(l.key)} className="rounded-md p-1.5 text-muted hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20" aria-label={t('common.remove')}>
            <Trash2 className="h-4 w-4" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Printable purchase bill: lines with pure and amount in columns, then pure 1, pure 2 and the balance. */
export function PurchaseView({ purchase: p, draft = false }: { purchase: Purchase; draft?: boolean }) {
  const { t } = useI18n();
  const STORE = useStoreDetails();
  const { rows, pureIn, pureOut, amountIn, amountOut, gst, igst, billTotal, side } = purchaseLedger(p);
  const bal = num(p.balance_pure);
  return (
    <article className={cx('print-area rounded-2xl border border-line bg-surface p-4 sm:p-8', draft && 'border-dashed')}>
      <header className="border-b-2 border-gold-400 pb-4">
        <div className="flex min-w-0 items-center gap-3">
          <Logo size={48} />
          <div className="min-w-0">
            <h2 className="font-display text-xl font-semibold text-ink sm:text-2xl">{STORE.name}</h2>
            {STORE.address && <p className="text-xs text-muted">{STORE.address}</p>}
            {STORE.phone && <p className="text-xs text-muted">{STORE.phone}</p>}
            {p.seller_gstin && <p className="text-xs font-medium text-ink">GSTIN: {p.seller_gstin}</p>}
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-3 rounded-lg bg-gold-50/70 px-3 py-2 dark:bg-gold-900/20">
          <p className="font-display text-base font-semibold uppercase tracking-wide text-gold-700 dark:text-gold-300">{t('purchase.billTitle')}</p>
          {p.purchase_number && p.purchase_number !== '—' && <p className="tabular text-sm font-semibold text-ink">{p.purchase_number}</p>}
        </div>
      </header>
      <section className="grid grid-cols-2 gap-4 py-4 text-sm">
        <div className="min-w-0">
          <p className="text-xs uppercase tracking-wide text-muted">{t('purchase.supplier')}</p>
          <p className="truncate font-semibold text-ink">{p.supplier_name || '—'}</p>
          {p.supplier_mobile && <p className="text-muted">{p.supplier_mobile}</p>}
        </div>
        <div className="text-right">
          <p className="text-muted">
            {t('purchase.date')}: <span className="font-medium text-ink">{formatDateTime(p.purchase_date)}</span>
          </p>
          {p.supplier_gstin && (
            <p className="text-muted">
              {t('purchase.supplierGstin')}: <span className="font-medium text-ink">{p.supplier_gstin}</span>
            </p>
          )}
          <p className="text-muted">
            {t('purchase.rate')}: <span className="tabular font-medium text-ink">{formatMoney(p.silver_rate)}</span>
          </p>
        </div>
      </section>
      <LedgerTable
        showQty={false}
        compact
        lines={rows.map((r) => ({
          key: r.key,
          name: r.kind === 'cash' ? t('purchase.cash') : r.kind === 'metal' ? `${t('purchase.metal')} · ${r.name}` : r.name,
          weight: r.weight,
          touch: r.touch,
          pure: r.pure,
          amount: r.amount,
        }))}
        totals={[
          { label: t('purchase.pure1'), pure: pureIn, amount: amountIn },
          ...(gst > 0
            ? [
                { label: `${t(igst ? 'totals.igst' : 'totals.gst')} (${num(p.gst_rate)}%)`, amount: gst },
                { label: t('ledger.billTotal'), pure: pureIn, amount: billTotal, strong: true },
              ]
            : []),
          { label: t('purchase.pure2'), pure: -pureOut, amount: -amountOut },
          {
            label: t('ledger.closing'),
            pure: bal,
            amount: num(p.balance_amount),
            strong: true,
            side: <SideTag pure={side} positive={t('purchase.shopGives')} negative={t('purchase.supplierGives')} />,
          },
        ]}
      />
      {p.notes && (
        <p className="mt-4 text-sm text-muted">
          <span className="font-medium text-ink">{t('common.notes')}:</span> {p.notes}
        </p>
      )}
      <footer className="mt-12 grid grid-cols-2 gap-8 text-xs text-muted">
        <div className="border-t border-line pt-2">{t('invoice.customerSignature')}</div>
        <div className="border-t border-line pt-2 text-right">{t('invoice.signature')}</div>
      </footer>
    </article>
  );
}

/** A saved purchase bill with print / PDF. */
export function PurchaseDetailPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const { data, loading, error } = useAsync(() => api.get<{ data: Purchase }>(`/purchases/${id}`).then((r) => r.data), [id]);
  if (loading && !data) return <PageLoader />;
  if (error || !data) return <Alert tone="error">{t('common.noData')}</Alert>;
  return (
    <div>
      <div className="no-print mb-4 flex flex-wrap gap-2">
        <Button icon={Printer} onClick={() => window.print()}>
          {t('common.print')}
        </Button>
        <Button variant="secondary" icon={Download} onClick={() => downloadPurchasePdf(data)}>
          {t('common.downloadPdf')}
        </Button>
        <Link to="/purchase" className="sm:ml-auto">
          <Button variant="outline" icon={Plus}>
            {t('purchase.newPurchase')}
          </Button>
        </Link>
      </div>
      <PurchaseView purchase={data} />
    </div>
  );
}

/** Billing History in Purchase mode: purchase bills only (never retail / wholesale sales). */
export function PurchaseHistory() {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [limit, setLimit] = useState(50);
  const dSearch = useDebounced(search);
  const { data, loading } = useAsync(
    () =>
      api.get<{ data: PurchaseRow[]; total: number }>('/purchases', {
        search: dSearch,
        from: dateInputToIso(from),
        to: dateInputToIso(to, 1),
        limit,
      }),
    [dSearch, from, to, limit],
  );
  const rows = data?.data ?? [];
  const sumWeight = rows.reduce((a, r) => a + num(r.total_weight), 0);
  const sumPure = rows.reduce((a, r) => a + num(r.balance_pure), 0);

  function exportCsv() {
    downloadCsv(
      `purchase-history-${new Date().toISOString().slice(0, 10)}`,
      ['Purchase No.', 'Supplier', 'Mobile', 'Date', 'Weight (g)', 'Pure Bought (g)', 'Pure Returned (g)', 'Balance Pure (g)', 'GST', 'Balance Amount', 'Rate (Rs/g)'],
      rows.map((r) => [
        r.purchase_number,
        r.supplier_name,
        r.supplier_mobile ?? '',
        formatDateTime(r.purchase_date),
        num(r.total_weight).toFixed(3),
        num(r.pure_in).toFixed(3),
        num(r.pure_out).toFixed(3),
        num(r.balance_pure).toFixed(3),
        num(r.gst_amount).toFixed(2),
        num(r.balance_amount).toFixed(2),
        num(r.silver_rate).toFixed(2),
      ]),
    );
  }

  return (
    <div>
      <PageHeader
        title={t('billing.title')}
        subtitle={t('invoiceTypes.purchase')}
        actions={
          <Button variant="outline" icon={FileDown} onClick={exportCsv} disabled={!rows.length}>
            {t('common.exportCsv')}
          </Button>
        }
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input label={t('purchase.supplier')} placeholder={t('billing.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} wrapClassName="lg:col-span-2" />
          <Input label={t('common.from')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input label={t('common.to')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <div className="flex items-end lg:col-span-4">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearch('');
                setFrom('');
                setTo('');
              }}
            >
              {t('common.clear')}
            </Button>
            {data && (
              <p className="tabular ml-auto text-sm text-muted">
                {t('purchase.dashBills', { count: data.total })} · {formatWeight(sumWeight)} · {t('purchase.balancePure')}: {signedGrams(sumPure)} g
              </p>
            )}
          </div>
        </div>
        <DataTable
          rows={rows}
          loading={loading && !data}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/purchase/${r.id}`)}
          empty={t('purchase.none')}
          columns={[
            { key: 'no', header: t('purchase.number'), render: (r) => <span className="whitespace-nowrap font-medium">{r.purchase_number}</span> },
            {
              key: 'name',
              header: t('purchase.supplier'),
              render: (r) => (
                <div>
                  <p>{r.supplier_name}</p>
                  {r.supplier_mobile && <p className="text-xs text-muted md:hidden">{r.supplier_mobile}</p>}
                </div>
              ),
            },
            { key: 'mob', header: t('purchase.mobile'), render: (r) => r.supplier_mobile ?? '—', hideSm: true },
            { key: 'date', header: t('purchase.date'), render: (r) => <span className="whitespace-nowrap">{formatDateTime(r.purchase_date, lang)}</span>, hideSm: true },
            { key: 'wt', header: t('purchase.weight'), align: 'right', render: (r) => <span className="tabular">{num(r.total_weight).toFixed(3)}</span>, hideSm: true },
            { key: 'pure', header: t('purchase.balancePure'), align: 'right', render: (r) => <span className="tabular">{signedGrams(num(r.balance_pure))}</span> },
            { key: 'gst', header: t('totals.gst'), align: 'right', render: (r) => <span className="tabular">{num(r.gst_amount) > 0 ? formatMoney(r.gst_amount) : '—'}</span>, hideSm: true },
            {
              key: 'amt',
              header: t('purchase.balanceAmount'),
              align: 'right',
              render: (r) => (
                <span className="tabular">
                  {signedMoney(num(r.balance_amount))}
                  <span className="block text-xs">
                    <SideTag pure={purchaseSide(r)} positive={t('purchase.shopGives')} negative={t('purchase.supplierGives')} />
                  </span>
                </span>
              ),
            },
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
