import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowDownLeft, ArrowUpRight, Coins, Package, Plus, Save, ShoppingBag, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { useRate, useToast } from '../context/AppProviders';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatMoney, num, toDateTimeInput } from '../lib/format';
import { paiseToNumber } from '../lib/money';
import { formatGrams, formatKg, perGramFromKg, perKgFromGram, pureFromCash, pureFromGross, pureToGrams, toGrams, valueOfPure } from '../lib/silver';
import { localName } from '../lib/transliterate';
import { minBillDate } from '../lib/billDate';
import { PAYMENT_METHODS, byWeight, type BillGroupSummary, type Invoice, type PaymentMethod, type Product, type ReturnableProduct } from '../lib/types';
import { Alert, Button, Card, CardHeader, Input, PageHeader, PageLoader, Select, UnitToggle } from '../components/ui';

type Taken = { key: number; product_id: string; quantity: string; weight: string; touch: string };
type Returned =
  | { key: number; type: 'silver'; gross: string; unit: 'kg' | 'g'; touch: string; rate: string }
  | { key: number; type: 'cash'; amount: string; rate: string; method: PaymentMethod }
  | { key: number; type: 'product'; product_id: string; quantity: string };

let seq = 1;
/** Rupee value of pure silver (0.1 mg units) at a rate per KG (same rounding as the server). */
const valueOf = (pure: bigint, rateKg: string) => paiseToNumber(valueOfPure(pure, perGramFromKg(rateKg)));
/** Half-up a × b ÷ c on bigints (same as the server). */
const share = (a: bigint, b: bigint, c: bigint) => (c === 0n ? 0n : (2n * a * b + c) / (2n * c));
const scaled = (v: string, places: number) => BigInt(Math.round(num(v) * 10 ** places));

/**
 * A child bill on a later visit, linked to the parent bill (which never changes):
 *  A. silver / products taken  (Stock Outward; adds to both balances)
 *  B. returned: pure silver (Stock Inward), cash (no stock), or product pieces billed on this bill
 *     (back into stock, valued exactly as they were billed; never more pieces than are left)
 * Opened with ?return=product, it starts with a product return line.
 */
export default function ChildBillPage() {
  const { id } = useParams();
  const { t, te, lang } = useI18n();
  const notify = useToast();
  const navigate = useNavigate();
  const { rate } = useRate();
  const [params] = useSearchParams();
  const today = rate ? String(Number(rate.silverRatePerGram)) : '';
  const { data, error } = useAsync(
    () =>
      api
        .get<{ data: { invoice: Invoice; summary: BillGroupSummary; returnable: ReturnableProduct[] } }>(`/wholesale/bills/${id}`)
        .then((r) => r.data),
    [id],
  );
  const { data: products, error: productsError } = useAsync(
    () => api.get<{ data: Product[] }>('/products', { limit: 500 }).then((r) => r.data.filter((p) => p.metal === 'silver')),
    [],
  );
  const [date, setDate] = useState(toDateTimeInput());
  const [taken, setTaken] = useState<Taken[]>([]);
  const [returned, setReturned] = useState<Returned[]>(() =>
    params.get('return') === 'product' ? [{ key: seq++, type: 'product', product_id: '', quantity: '1' }] : [],
  );
  const [saving, setSaving] = useState(false);
  // Returns are valued at the silver rate that applied on the bill date (per KG), editable per line.
  const [dayRateKg, setDayRateKg] = useState('');
  const dayKey = date.slice(0, 10);
  useEffect(() => {
    let live = true;
    api
      .get<{ data: { silverRatePerGram: string | null } }>('/gold-rates/on', { date: new Date(date).toISOString() })
      .then((r) => live && r.data.silverRatePerGram && setDayRateKg(perKgFromGram(r.data.silverRatePerGram)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKey]);

  // Show why the page cannot open instead of loading for ever.
  if (error || productsError) {
    return (
      <div className="space-y-3">
        <PageHeader title={t('childBill.title')} />
        <Alert tone="error">{te(error ?? productsError)}</Alert>
      </div>
    );
  }
  if (!data || !products) return <PageLoader />;
  const { invoice: parent, summary, returnable } = data;
  const productOf = (pid: string) => products.find((p) => p.id === Number(pid));
  const billedOf = (pid: string) => returnable.find((b) => b.product_id === Number(pid));
  // Pieces of each product asked for on earlier lines of this form (to split what is left in order).
  const earlierPieces = (index: number, pid: string) =>
    returned.slice(0, index).reduce((a, x) => a + (x.type === 'product' && x.product_id === pid ? Math.max(Math.floor(num(x.quantity)), 0) : 0), 0);

  // Section A: gross = weight × pieces (grams for raw silver); pure = gross × touch ÷ 100; ₹ = gross × today's rate.
  const takenCalc = taken.map((l) => {
    const p = productOf(l.product_id);
    const gross = p && byWeight(p) ? num(l.weight) : num(l.weight) * num(l.quantity || '0');
    const pure = gross > 0 && num(l.touch) > 0 ? pureFromGross(String(gross), l.touch) : 0n;
    return { gross, pure, amount: gross * num(today) };
  });
  // Section B: silver and products valued at the rate entered; cash converted at it.
  const returnedCalc = returned.map((r, i) => {
    if (r.type === 'cash') return { gross: 0, pure: pureFromCash(r.amount, perGramFromKg(r.rate)), value: num(r.amount) };
    if (r.type === 'product') {
      // Their share of what is still to come back, as billed (the server does the same).
      const b = billedOf(r.product_id);
      const before = b ? b.remaining_qty - earlierPieces(i, r.product_id) : 0;
      const q = Math.max(Math.floor(num(r.quantity)), 0);
      if (!b || before <= 0 || q <= 0 || q > before) return { gross: 0, pure: 0n, value: 0 };
      // Earlier lines of this form take their share first.
      const taken = earlierPieces(i, r.product_id);
      const left = BigInt(b.remaining_qty);
      const leftAfter = (x: bigint) => x - share(x, BigInt(taken), left);
      const qq = BigInt(q);
      const lb = BigInt(before);
      const grossMg = share(leftAfter(scaled(b.remaining_gross, 3)), qq, lb);
      const pure = share(leftAfter(scaled(b.remaining_pure, 4)), qq, lb);
      const paise = share(leftAfter(scaled(b.remaining_amount, 2)), qq, lb);
      return { gross: Number(grossMg) / 1000, pure, value: Number(paise) / 100 };
    }
    const gross = num(toGrams(r.gross, r.unit));
    const pure = gross > 0 && num(r.touch) > 0 ? pureFromGross(String(gross), r.touch) : 0n;
    return { gross, pure, value: valueOf(pure, r.rate) };
  });
  const takenPure = takenCalc.reduce((a, c) => a + c.pure, 0n);
  const returnedPure = returnedCalc.reduce((a, c) => a + c.pure, 0n);
  const takenAmount = takenCalc.reduce((a, c) => a + c.amount, 0);
  const returnedValue = returnedCalc.reduce((a, c) => a + c.value, 0);
  const pureBefore = num(summary.pure_outstanding);
  const pureAfter = pureBefore + pureToGrams(takenPure) - pureToGrams(returnedPure);
  const amountBefore = num(summary.amount_outstanding);
  const amountAfter = amountBefore + takenAmount - returnedValue;

  const takenErrors = taken.map((l, i) => {
    const p = productOf(l.product_id);
    if (!p) return t('items.selectCategory');
    if (!(takenCalc[i].gross > 0)) return t('items.invalidWeight');
    if (!(num(l.touch) > 0 && num(l.touch) <= 100)) return t('exchange.touchInvalid');
    if (byWeight(p) ? num(l.weight) > num(p.stockWeight) : num(l.quantity) > p.quantity) return t('childBill.notEnoughStock');
    return null;
  });
  const returnedErrors = returned.map((r, i) => {
    if (r.type === 'product') {
      const b = billedOf(r.product_id);
      if (!b) return t('childBill.returnPickProduct');
      const left = b.remaining_qty - earlierPieces(i, r.product_id);
      const q = num(r.quantity);
      if (!(q >= 1) || !Number.isInteger(q)) return t('items.invalidQuantity');
      if (q > left) return t('childBill.returnTooMany', { count: Math.max(left, 0) });
      return null;
    }
    if (!(num(r.rate) > 0)) return t('exchange.rateRequired');
    if (r.type === 'cash') return num(r.amount) > 0 ? null : t('payment.amountRequired');
    if (!(num(r.touch) > 0 && num(r.touch) <= 100)) return t('exchange.touchInvalid');
    return returnedCalc[i].pure > 0n ? null : t('items.invalidWeight');
  });
  const tooMuch = pureAfter < -0.001;
  const ready = (taken.length > 0 || returned.length > 0) && !takenErrors.some(Boolean) && !returnedErrors.some(Boolean) && !tooMuch;

  const setT = (key: number, patch: Partial<Taken>) => setTaken((l) => l.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const setR = (key: number, patch: Partial<Returned>) => setReturned((l) => l.map((x) => (x.key === key ? ({ ...x, ...patch } as Returned) : x)));
  const addReturn = (type: Returned['type']) =>
    setReturned((l) => [
      ...l,
      type === 'cash'
        ? { key: seq++, type, amount: '', rate: dayRateKg, method: 'cash' }
        : type === 'silver'
          ? { key: seq++, type, gross: '', unit: 'g', touch: '', rate: dayRateKg }
          : { key: seq++, type, product_id: '', quantity: '1' },
    ]);

  async function save() {
    if (!ready) return;
    setSaving(true);
    try {
      const r = await api.post<{ data: Invoice }>(`/wholesale/bills/${parent.id}/children`, {
        date: new Date(date).toISOString(),
        items: taken.map((l) => {
          const p = productOf(l.product_id)!;
          return {
            product_id: p.id,
            category: p.category,
            metal: 'silver',
            weight: l.weight,
            quantity: byWeight(p) ? 1 : Number(l.quantity),
            touch: l.touch,
            making_charges: '0',
            discount: '0',
          };
        }),
        returns: returned.map((x) =>
          x.type === 'cash'
            ? { type: 'cash', amount: x.amount, rate: perGramFromKg(x.rate), method: x.method }
            : x.type === 'silver'
              ? { type: 'silver', gross_weight: toGrams(x.gross, x.unit), touch: x.touch, rate: perGramFromKg(x.rate) }
              : { type: 'product', product_id: Number(x.product_id), quantity: Number(x.quantity) },
        ),
      });
      notify(t('childBill.saved', { number: r.data.invoiceNumber }));
      navigate(`/billing/${r.data.id}`);
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const removeBtn = (onClick: () => void) => (
    <button type="button" onClick={onClick} className="mt-6 rounded-lg p-2.5 text-muted hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-900/30" aria-label={t('common.remove')}>
      <Trash2 className="h-4 w-4" />
    </button>
  );

  return (
    <div>
      <PageHeader title={t('childBill.title')} subtitle={`${t('childBill.parent')}: ${parent.invoiceNumber} · ${localName(lang, parent.party?.name)}`} />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          <Card>
            <Input
              label={t('common.date')}
              type="datetime-local"
              min={`${minBillDate()}T00:00`}
              max={toDateTimeInput()}
              hint={t('invoice.dateRange')}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              wrapClassName="max-w-xs"
            />
          </Card>

          {/* What this customer bought on this bill (and its child bills): only these can come back. */}
          <Card>
            <CardHeader title={t('childBill.purchased')} subtitle={t('childBill.purchasedHint')} icon={ShoppingBag} />
            {returnable.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted">{t('childBill.purchasedNone')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="tabular w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                      <th className="py-2 pr-3 font-semibold">{t('stock.product')}</th>
                      <th className="py-2 pr-3 text-right font-semibold">{t('childBill.colBought')}</th>
                      <th className="py-2 pr-3 text-right font-semibold">{t('childBill.colReturned')}</th>
                      <th className="py-2 pr-3 text-right font-semibold">{t('childBill.colLeft')}</th>
                      <th className="py-2 pr-3 text-right font-semibold">{t('childBill.colPerPiece')}</th>
                      <th className="py-2 pr-3 text-right font-semibold">{t('silver.touch')}</th>
                      <th className="py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {returnable.map((b) => {
                      const inForm = returned.reduce((a, x) => a + (x.type === 'product' && x.product_id === String(b.product_id) ? Math.max(Math.floor(num(x.quantity)), 0) : 0), 0);
                      const free = b.remaining_qty - inForm;
                      return (
                        <tr key={b.product_id} className="border-b border-line last:border-0">
                          <td className="py-2 pr-3">
                            <span className="font-medium text-ink">{localName(lang, b.product_name)}</span>
                            <span className="block text-xs text-muted">{b.category}</span>
                          </td>
                          <td className="py-2 pr-3 text-right text-ink">{b.billed_qty}</td>
                          <td className="py-2 pr-3 text-right text-muted">{b.returned_qty}</td>
                          <td className="py-2 pr-3 text-right font-semibold text-ink">{b.remaining_qty}</td>
                          <td className="py-2 pr-3 text-right text-muted">{num(b.weight_per_piece).toFixed(3)} g</td>
                          <td className="py-2 pr-3 text-right text-muted">{num(b.touch)}%</td>
                          <td className="py-2 text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              icon={Undo2}
                              disabled={free <= 0}
                              onClick={() =>
                                setReturned((l) => {
                                  // Fill an empty product line first, else add one; start with every piece still free.
                                  const empty = l.find((x) => x.type === 'product' && !x.product_id);
                                  if (empty) return l.map((x) => (x.key === empty.key ? { ...x, product_id: String(b.product_id), quantity: String(free) } : x));
                                  return [...l, { key: seq++, type: 'product', product_id: String(b.product_id), quantity: String(free) }];
                                })
                              }
                            >
                              {t('childBill.returnThis')}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* Section A */}
          <Card>
            <CardHeader title={t('childBill.sectionA')} subtitle={t('childBill.sectionAHint')} icon={ArrowUpRight} />
            <div className="space-y-3">
              {taken.map((l, i) => {
                const p = productOf(l.product_id);
                const grams = p && byWeight(p);
                return (
                  <div key={l.key} className="rounded-xl border border-line p-3">
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_90px_110px_90px_auto]">
                      <Select
                        label={t('stock.product')}
                        value={l.product_id}
                        placeholder={t('stock.selectProduct')}
                        onChange={(e) => {
                          const np = productOf(e.target.value);
                          setT(l.key, { product_id: e.target.value, weight: np && !byWeight(np) ? String(num(np.weight)) : '', quantity: '1', touch: l.touch || '100' });
                        }}
                        options={products.map((pp) => ({
                          value: pp.id,
                          label: `${pp.productName} · ${byWeight(pp) ? `${num(pp.stockWeight).toFixed(3)} g` : t('items.available', { count: pp.quantity })}`,
                        }))}
                      />
                      <Input label={t('items.quantity')} type="number" min="1" disabled={!!grams} value={grams ? '1' : l.quantity} onChange={(e) => setT(l.key, { quantity: e.target.value })} />
                      <Input label={grams ? t('silver.grossWeight') : t('items.weightPerPiece')} type="number" min="0" step="0.001" value={l.weight} onChange={(e) => setT(l.key, { weight: e.target.value })} />
                      <Input label={t('silver.touch')} type="number" min="0" max="100" step="0.01" value={l.touch} onChange={(e) => setT(l.key, { touch: e.target.value })} suffix="%" />
                      {removeBtn(() => setTaken((x) => x.filter((y) => y.key !== l.key)))}
                    </div>
                    <p className="tabular mt-2 text-xs text-muted">
                      {formatGrams(takenCalc[i].gross)} × {num(l.touch)}% = <span className="font-medium text-ink">{formatGrams(pureToGrams(takenCalc[i].pure))}</span> {t('silver.pure')} ·{' '}
                      {formatGrams(takenCalc[i].gross)} × {formatMoney(num(today))} = <span className="font-medium text-ink">{formatMoney(takenCalc[i].amount)}</span>
                    </p>
                    {takenErrors[i] && <p className="mt-1 text-xs text-rose-600">{takenErrors[i]}</p>}
                  </div>
                );
              })}
              <Button variant="outline" size="sm" icon={Plus} onClick={() => setTaken((l) => [...l, { key: seq++, product_id: '', quantity: '1', weight: '', touch: '100' }])}>
                {t('childBill.addTaken')}
              </Button>
            </div>
          </Card>

          {/* Section B */}
          <Card>
            <CardHeader title={t('childBill.sectionB')} subtitle={t('childBill.sectionBHint')} icon={ArrowDownLeft} />
            <div className="space-y-3">
              {returned.map((r, i) => (
                <div key={r.key} className="rounded-xl border border-line p-3">
                  <p className="mb-2 text-sm font-semibold text-ink">{t(`childBill.return_${r.type}`)}</p>
                  {r.type === 'silver' && (
                    <div className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                      <Input
                        label={t('silver.grossWeight')}
                        type="number"
                        min="0"
                        step={r.unit === 'kg' ? '0.000001' : '0.001'}
                        value={r.gross}
                        onChange={(e) => setR(r.key, { gross: e.target.value })}
                        suffix={
                          <UnitToggle<'kg' | 'g'>
                            label={t('silver.unit')}
                            value={r.unit}
                            onChange={(u) => setR(r.key, { unit: u })}
                            options={[
                              { value: 'g', label: 'g', title: t('silver.grams') },
                              { value: 'kg', label: 'kg', title: t('silver.kilograms') },
                            ]}
                          />
                        }
                      />
                      <Input label={t('silver.touch')} type="number" min="0" max="100" step="0.01" value={r.touch} onChange={(e) => setR(r.key, { touch: e.target.value })} suffix="%" />
                      <Input label={t('silver.ratePerKg')} type="number" min="0" step="0.01" value={r.rate} onChange={(e) => setR(r.key, { rate: e.target.value })} />
                      {removeBtn(() => setReturned((x) => x.filter((y) => y.key !== r.key)))}
                    </div>
                  )}
                  {r.type === 'cash' && (
                    <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                      <Input label={t('silver.amount')} type="number" min="0" step="0.01" value={r.amount} onChange={(e) => setR(r.key, { amount: e.target.value })} />
                      <Input label={t('silver.ratePerKg')} type="number" min="0" step="0.01" value={r.rate} onChange={(e) => setR(r.key, { rate: e.target.value })} />
                      <Select
                        label={t('payment.method')}
                        value={r.method}
                        onChange={(e) => setR(r.key, { method: e.target.value as PaymentMethod })}
                        options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(`paymentMethods.${m}`) }))}
                      />
                      {removeBtn(() => setReturned((x) => x.filter((y) => y.key !== r.key)))}
                    </div>
                  )}
                  {r.type === 'product' && (
                    <>
                      <div className="grid gap-2 sm:grid-cols-[minmax(0,3fr)_110px_auto]">
                        <Select
                          label={t('childBill.returnProduct')}
                          value={r.product_id}
                          placeholder={returnable.some((b) => b.remaining_qty > 0) ? t('stock.selectProduct') : t('childBill.returnNone')}
                          onChange={(e) => {
                            const b = billedOf(e.target.value);
                            const left = b ? b.remaining_qty - earlierPieces(i, e.target.value) : 0;
                            setR(r.key, { product_id: e.target.value, quantity: String(Math.max(Math.min(num(r.quantity) || 1, left), 1)) });
                          }}
                          options={returnable
                            .filter((b) => b.remaining_qty > 0 || String(b.product_id) === r.product_id)
                            .map((b) => ({
                              value: b.product_id,
                              label: t('childBill.returnOption', {
                                name: localName(lang, b.product_name),
                                billed: b.billed_qty,
                                returned: b.returned_qty,
                                left: b.remaining_qty,
                              }),
                            }))}
                        />
                        <Input
                          label={t('childBill.returnPieces')}
                          type="number"
                          min="1"
                          step="1"
                          max={billedOf(r.product_id)?.remaining_qty}
                          value={r.quantity}
                          onChange={(e) => setR(r.key, { quantity: e.target.value })}
                        />
                        {removeBtn(() => setReturned((x) => x.filter((y) => y.key !== r.key)))}
                      </div>
                      {billedOf(r.product_id) && (
                        <p className="mt-2 text-xs text-muted">
                          {t('childBill.asBilled', {
                            weight: num(billedOf(r.product_id)!.weight_per_piece).toFixed(3),
                            touch: num(billedOf(r.product_id)!.touch),
                            rate: formatMoney(num(billedOf(r.product_id)!.rate) * 1000),
                          })}
                        </p>
                      )}
                    </>
                  )}
                  {r.type === 'product' ? (
                    <p className="tabular mt-1 text-xs text-muted">
                      {num(r.quantity) || 0} × {formatGrams(num(billedOf(r.product_id)?.weight_per_piece))} = {formatGrams(returnedCalc[i].gross)} →{' '}
                      <span className="font-medium text-ink">{formatGrams(pureToGrams(returnedCalc[i].pure))}</span> {t('silver.pure')} · {t('childBill.value')}{' '}
                      <span className="font-medium text-ink">{formatMoney(returnedCalc[i].value)}</span> · {t('childBill.backToStock')}
                    </p>
                  ) : (
                  <p className="tabular mt-2 text-xs text-muted">
                    {r.type === 'cash'
                      ? `${formatMoney(num(r.amount))} ÷ ${formatMoney(num(r.rate))}/kg = `
                      : `${formatGrams(returnedCalc[i].gross)} × ${num(r.touch)}% = `}
                    <span className="font-medium text-ink">{formatGrams(pureToGrams(returnedCalc[i].pure))}</span> {t('silver.pure')}
                    {r.type === 'silver' && (
                      <>
                        {' '}
                        · {formatKg(pureToGrams(returnedCalc[i].pure))} × {formatMoney(num(r.rate))}/kg = {t('childBill.value')}{' '}
                        <span className="font-medium text-ink">{formatMoney(returnedCalc[i].value)}</span>
                      </>
                    )}
                    {r.type === 'silver' && ` · ${t('childBill.toRawSilver')}`}
                  </p>
                  )}
                  {returnedErrors[i] && <p className="mt-1 text-xs text-rose-600">{returnedErrors[i]}</p>}
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" icon={ArrowDownLeft} onClick={() => addReturn('silver')}>
                  {t('childBill.return_silver')}
                </Button>
                <Button variant="outline" size="sm" icon={Coins} onClick={() => addReturn('cash')}>
                  {t('childBill.return_cash')}
                </Button>
                <Button variant="outline" size="sm" icon={Package} onClick={() => addReturn('product')}>
                  {t('childBill.return_product')}
                </Button>
              </div>
            </div>
          </Card>
        </div>

        {/* Both balances, before and after this child bill. */}
        <div className="space-y-4 xl:sticky xl:top-20 xl:self-start">
          <Card>
            <CardHeader title={t('childBill.summary')} />
            <dl className="tabular space-y-1 text-sm">
              <Row label={t('childBill.pureBefore')} value={formatGrams(pureBefore)} />
              <Row label={t('childBill.taken')} value={`+ ${formatGrams(pureToGrams(takenPure))}`} />
              <Row label={t('childBill.returned')} value={`− ${formatGrams(pureToGrams(returnedPure))}`} />
              <Row label={t('childBill.pureAfter')} value={`${formatGrams(pureAfter)} · ${formatKg(pureAfter)}`} strong />
              <div className="h-2" />
              <Row label={t('childBill.amountBefore')} value={formatMoney(amountBefore)} />
              <Row label={t('childBill.taken')} value={`+ ${formatMoney(takenAmount)}`} />
              <Row label={t('childBill.returnedValue')} value={`− ${formatMoney(returnedValue)}`} />
              <Row label={t('childBill.amountAfter')} value={formatMoney(amountAfter)} strong />
            </dl>
            {tooMuch && (
              <div className="mt-3">
                <Alert tone="error">{t('childBill.tooMuch')}</Alert>
              </div>
            )}
            {amountAfter < 0 && !tooMuch && <p className="mt-2 text-xs text-muted">{t('childBill.advance')}</p>}
            <Button icon={Save} className="mt-4 w-full" loading={saving} disabled={!ready} onClick={save}>
              {t('childBill.save')}
            </Button>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? 'border-t border-line pt-1 font-semibold' : ''}`}>
      <dt className={strong ? 'text-ink' : 'text-muted'}>{label}</dt>
      <dd className="text-right text-ink">{value}</dd>
    </div>
  );
}
