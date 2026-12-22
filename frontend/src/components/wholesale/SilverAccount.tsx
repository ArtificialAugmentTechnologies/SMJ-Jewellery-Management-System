import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowDownLeft, ArrowUpRight, Coins, Printer, Scale, Undo2 } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useAuth, useToast } from '../../context/AppProviders';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { formatDateTime, formatMoney, num, toDateTimeInput } from '../../lib/format';
import { formatGrams, formatKg, perGramFromKg, perKgFromGram, pureFromCash, pureFromGross, pureToGrams, toGrams, valueOfPure } from '../../lib/silver';
import { paiseToNumber } from '../../lib/money';
import type { PartyBill, SilverEntry, SilverEntryType, SilverSummary } from '../../lib/types';
import { Badge, Button, Card, CardHeader, DataTable, Input, Modal, Select, StatCard, Textarea, UnitToggle } from '../ui';

/** Ledger entry types shown by each history filter. */
const KINDS: Record<'all' | 'purchases' | 'returns' | 'cash', SilverEntryType[]> = {
  all: ['purchase', 'issue', 'bill', 'adjust_add', 'cash', 'return', 'product_return', 'adjust_less'],
  purchases: ['purchase', 'issue', 'bill'],
  returns: ['return', 'product_return'],
  cash: ['cash'],
};

/** Entries staff can add by hand. */
export type NewEntryType = Extract<SilverEntryType, 'purchase' | 'cash' | 'return' | 'adjust_add' | 'adjust_less'>;

/**
 * Pure-silver account of a shopkeeper / line member: what they owe in pure silver, what they have
 * paid back (cash converted at the day's rate, or silver returned at its touch), and the balance.
 * Physical (gross) weight and pure weight are always shown separately.
 */
export function SilverAccount({ partyId, onChanged }: { partyId: number; onChanged?: () => void }) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [adding, setAdding] = useState<NewEntryType | null>(null);
  const [kind, setKind] = useState<keyof typeof KINDS>('all');
  const { data, loading, reload } = useAsync(
    () => api.get<{ data: { summary: SilverSummary; entries: SilverEntry[] } }>(`/wholesale/parties/${partyId}/silver`).then((r) => r.data),
    [partyId],
  );
  // Open bills, so a payment / return can be put against the right bill.
  const { data: bills, reload: reloadBills } = useAsync(
    () => api.get<{ data: PartyBill[] }>(`/wholesale/parties/${partyId}/bills`).then((r) => r.data),
    [partyId],
  );
  const s = data?.summary;
  const outstanding = num(s?.pure_outstanding);
  // Product returns go against the bill the pieces were billed on (a child bill on it).
  const [pickBill, setPickBill] = useState(false);
  const openBills = (bills ?? []).filter((b) => num(b.pure_outstanding) > 0);
  const returnOn = (billId: number) => navigate(`/wholesale/bills/${billId}/child?return=product`);

  return (
    <div className="space-y-5">
      {s && (
        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label={t('silver.pureOutstanding')}
            value={formatKg(s.pure_outstanding)}
            sub={formatGrams(s.pure_outstanding)}
            icon={Scale}
            tone={outstanding > 0 ? 'rose' : 'green'}
          />
          <StatCard
            label={t('silver.pureGiven')}
            value={formatKg(s.pure_debit)}
            sub={`${t('silver.physical')}: ${formatKg(s.gross_given)}`}
            icon={ArrowUpRight}
            tone="blue"
          />
          <StatCard
            label={t('silver.pureReceived')}
            value={formatKg(s.pure_credit)}
            sub={`${t('silver.physical')}: ${formatKg(s.gross_received)}`}
            icon={ArrowDownLeft}
            tone="gold"
          />
          <StatCard
            label={t('billAccount.amountOutstanding')}
            value={formatMoney(s.amount_outstanding ?? 0)}
            sub={`${t('silver.cashReceived')}: ${formatMoney(s.cash_total)} = ${formatKg(s.cash_pure)} ${t('silver.pure')}`}
            icon={Coins}
            tone={num(s.amount_outstanding) > 0 ? 'rose' : 'green'}
          />
        </section>
      )}

      <Card>
        <CardHeader
          title={t('silver.ledger')}
          subtitle={t('silver.ledgerHint')}
          actions={
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" size="sm" icon={Printer} onClick={() => navigate(`/wholesale/parties/${partyId}/statement`)}>
                {t('statement.print')}
              </Button>
              {isAdmin && (
                <Button variant="outline" size="sm" icon={ArrowUpRight} onClick={() => setAdding('purchase')}>
                  {t('silver.add_purchase')}
                </Button>
              )}
              <Button variant="outline" size="sm" icon={Coins} onClick={() => setAdding('cash')} disabled={outstanding <= 0}>
                {t('silver.add_cash')}
              </Button>
              <Button size="sm" icon={ArrowDownLeft} onClick={() => setAdding('return')} disabled={outstanding <= 0}>
                {t('silver.add_return')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                icon={Undo2}
                disabled={openBills.length === 0}
                onClick={() => (openBills.length === 1 ? returnOn(openBills[0].id) : setPickBill(true))}
              >
                {t('childBill.returnProducts')}
              </Button>
            </div>
          }
        />
        {/* History by kind: purchases (silver taken), silver / product returns, cash payments. */}
        <div className="mb-3 flex flex-wrap gap-2">
          {(['all', 'purchases', 'returns', 'cash'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${kind === k ? 'border-gold-400 bg-gold-50 text-gold-800 dark:bg-gold-900/30 dark:text-gold-200' : 'border-line text-muted'}`}
            >
              {t(`silver.filter_${k}`)}
            </button>
          ))}
        </div>
        <SilverLedgerTable entries={(data?.entries ?? []).filter((e) => KINDS[kind].includes(e.entry_type))} loading={loading && !data} showBill showAmount />
        {kind !== 'all' && <p className="mt-2 text-xs text-muted">{t('silver.filterNote')}</p>}
      </Card>

      <Modal open={pickBill} onClose={() => setPickBill(false)} title={t('childBill.returnPickBill')}>
        <p className="mb-3 text-sm text-muted">{t('childBill.returnPickBillHint')}</p>
        <div className="space-y-2">
          {openBills.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => returnOn(b.id)}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-line px-4 py-3 text-left hover:border-gold-400 hover:bg-gold-50 dark:hover:bg-gold-900/20"
            >
              <span>
                <span className="block font-medium text-ink">{b.invoice_number}</span>
                <span className="text-xs text-muted">{formatDateTime(b.invoice_date)}</span>
              </span>
              <span className="tabular text-right text-sm text-ink">
                {formatGrams(b.pure_outstanding)}
                <span className="block text-xs text-muted">{formatMoney(b.amount_outstanding)}</span>
              </span>
            </button>
          ))}
        </div>
      </Modal>

      <SilverEntryModal
        endpoint={`/wholesale/parties/${partyId}/silver`}
        type={adding}
        outstanding={outstanding}
        amountOutstanding={num(s?.amount_outstanding)}
        bills={(bills ?? []).filter((b) => num(b.pure_outstanding) > 0)}
        onClose={() => setAdding(null)}
        onSaved={() => {
          setAdding(null);
          reload();
          reloadBills();
          onChanged?.();
        }}
      />
    </div>
  );
}

/** Ledger rows: date, type, receipt, (bill), physical weight / amount, working, pure ±, running balance. */
export function SilverLedgerTable({
  entries,
  loading,
  showBill,
  showAmount,
}: {
  entries: SilverEntry[];
  loading?: boolean;
  showBill?: boolean;
  /** Also show the running rupee balance (silver bills). */
  showAmount?: boolean;
}) {
  const { t, lang } = useI18n();
  return (
    <DataTable
      rows={entries}
      loading={loading}
      rowKey={(r) => r.id}
      empty={t('silver.noEntries')}
      columns={[
        { key: 'd', header: t('common.date'), render: (r) => formatDateTime(r.entry_date, lang) },
        {
          key: 't',
          header: t('common.type'),
          render: (r) => (
            <div>
              <Badge tone={r.direction === 'debit' ? 'amber' : 'green'}>{t(`silver.types.${r.entry_type}`)}</Badge>
              {r.notes && <p className="mt-1 max-w-[16rem] truncate text-xs text-muted">{r.notes}</p>}
            </div>
          ),
        },
        {
          key: 'rc',
          header: t('receipt.number'),
          hideSm: true,
          render: (r) =>
            r.receipt_number ? (
              <Link to={`/wholesale/receipts/${r.id}`} className="tabular text-xs font-medium text-gold-700 hover:underline dark:text-gold-300">
                {r.receipt_number}
              </Link>
            ) : (
              '—'
            ),
        },
        ...(showBill
          ? [
              {
                key: 'bill',
                header: t('invoice.number'),
                hideSm: true,
                render: (r: SilverEntry) =>
                  r.invoice_id ? (
                    <Link to={`/wholesale/bills/${r.invoice_id}`} className="tabular text-xs text-gold-700 hover:underline dark:text-gold-300">
                      {r.invoice_number}
                    </Link>
                  ) : (
                    <span className="text-xs text-muted">{t('silver.general')}</span>
                  ),
              },
            ]
          : []),
        {
          key: 'g',
          header: t('silver.physicalWeight'),
          align: 'right',
          hideSm: true,
          render: (r) => (r.gross_weight ? formatGrams(r.gross_weight) : r.amount ? formatMoney(r.amount) : '—'),
        },
        { key: 'w', header: t('silver.working'), hideSm: true, render: (r) => <span className="tabular text-xs text-muted">{r.working}</span> },
        {
          key: 'p',
          header: t('silver.pureWeight'),
          align: 'right',
          render: (r) => (
            <span className={r.direction === 'debit' ? 'tabular font-medium text-amber-700 dark:text-amber-300' : 'tabular font-medium text-emerald-700 dark:text-emerald-300'}>
              {r.direction === 'debit' ? '+' : '−'} {formatGrams(r.pure_weight)}
            </span>
          ),
        },
        { key: 'b', header: t('silver.balance'), align: 'right', render: (r) => <span className="tabular font-semibold">{formatKg(r.balance_after)}</span> },
        ...(showAmount
          ? [
              {
                key: 'ab',
                header: t('billAccount.amountColumn'),
                align: 'right' as const,
                render: (r: SilverEntry) => <span className="tabular font-semibold">{formatMoney(r.amount_balance_after ?? 0)}</span>,
              },
            ]
          : []),
      ]}
    />
  );
}

const newRef = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/**
 * Form for one silver entry, posted to `endpoint` (an account or a single bill). Everything is worked
 * out from what is typed — the deduction amount is never entered by hand:
 *   silver returned: pure = gross × touch ÷ 100;  value = pure × rate per kg ÷ 1000
 *   cash:            pure = amount ÷ (rate per kg ÷ 1000)
 * The rate defaults to the one set for the entry date and can be changed. Both balances are shown
 * before and after, so the figures can be checked before saving.
 */
export function SilverEntryModal({
  endpoint,
  type,
  outstanding,
  amountOutstanding,
  partyName,
  bills,
  onClose,
  onSaved,
}: {
  endpoint: string;
  type: NewEntryType | null;
  outstanding: number;
  /** Rupees owed (silver bills); shown before / after for returns and cash. */
  amountOutstanding?: number;
  partyName?: string;
  bills?: PartyBill[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, te } = useI18n();
  const notify = useToast();
  const blank = { gross: '', unit: 'g' as 'kg' | 'g', touch: '', amount: '', rateKg: '', pure: '', adjAmount: '', bill: '', date: toDateTimeInput(), notes: '' };
  const [f, setF] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [rateFor, setRateFor] = useState<string | null>(null); // the date the shown rate belongs to
  // One reference per opened form: a double click or retry is recorded once.
  const [ref, setRef] = useState(newRef);
  const [openedFor, setOpenedFor] = useState<NewEntryType | null>(null);
  if (type !== openedFor) {
    setOpenedFor(type);
    if (type) {
      setF({ ...blank, touch: type === 'purchase' ? '100' : '' });
      setRef(newRef());
      setRateFor(null);
    }
  }

  const isCash = type === 'cash';
  const isReturn = type === 'return';
  const isAdjust = type === 'adjust_add' || type === 'adjust_less';
  const usesRate = isCash || isReturn;

  // The rate that applied on the entry date (Rate Management), unless the user has typed one.
  const dayKey = f.date.slice(0, 10);
  useEffect(() => {
    if (!type || !usesRate || rateFor === dayKey) return;
    let live = true;
    api
      .get<{ data: { silverRatePerGram: string | null } }>('/gold-rates/on', { date: new Date(f.date).toISOString() })
      .then((r) => {
        if (!live) return;
        setRateFor(dayKey);
        if (r.data.silverRatePerGram) setF((x) => ({ ...x, rateKg: perKgFromGram(r.data.silverRatePerGram!) }));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [type, usesRate, dayKey, rateFor, f.date]);

  const grams = toGrams(f.gross, f.unit);
  const perGram = perGramFromKg(f.rateKg);
  const pureUnits = isAdjust ? 0n : isCash ? pureFromCash(f.amount, perGram) : pureFromGross(grams, f.touch);
  const pure = isAdjust ? num(f.pure) : pureToGrams(pureUnits);
  const value = isReturn ? paiseToNumber(valueOfPure(pureUnits, perGram)) : isCash ? num(f.amount) : 0;
  const credit = type === 'cash' || type === 'return' || type === 'adjust_less';
  // A payment / return against one bill is limited by that bill's balance.
  const bill = bills?.find((b) => String(b.id) === f.bill);
  const limit = bill ? Math.min(num(bill.pure_outstanding), outstanding) : outstanding;
  const tooMuch = credit && pure > limit + 0.001;
  const touchBad = !isCash && !isAdjust && f.touch !== '' && !(Number(f.touch) > 0 && Number(f.touch) <= 100);
  const rateBad = usesRate && !(num(f.rateKg) > 0);
  const reasonMissing = isAdjust && f.notes.trim().length < 3;
  const ready = (pure > 0 || (isAdjust && num(f.adjAmount) > 0)) && !tooMuch && !touchBad && !rateBad && !reasonMissing;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!type || !ready) return;
    setSaving(true);
    try {
      await api.post(endpoint, {
        type,
        ...(isCash
          ? { amount: f.amount, silver_rate: perGram }
          : isAdjust
            ? { pure_weight: f.pure || '0', ...(num(f.adjAmount) > 0 ? { amount: f.adjAmount } : {}) }
            : { gross_weight: grams, touch: f.touch, ...(isReturn ? { silver_rate: perGram } : {}) }),
        ...(bill ? { invoice_id: bill.id } : {}),
        date: new Date(f.date).toISOString(),
        notes: f.notes || null,
        client_ref: ref,
      });
      notify(t('silver.saved'));
      onSaved();
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const pureNow = bill ? num(bill.pure_outstanding) : outstanding;
  const pureAfter = credit ? pureNow - pure : pureNow + pure;
  const amountNow = bill ? num(bill.amount_outstanding) : amountOutstanding;

  return (
    <Modal
      open={!!type}
      onClose={onClose}
      title={type ? `${t(`silver.add_${type}`)}${partyName ? ` · ${partyName}` : ''}` : ''}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="silver-entry" loading={saving} disabled={!ready}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="silver-entry" onSubmit={submit} className="space-y-3">
        <p className="text-sm text-muted">{type && t(`silver.hint_${type}`)}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label={t('common.date')} type="datetime-local" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          {bills && bills.length > 0 && credit && !isAdjust && (
            <Select
              label={t('silver.againstBill')}
              value={f.bill}
              onChange={(e) => setF({ ...f, bill: e.target.value })}
              placeholder={t('silver.general')}
              options={bills.map((b) => ({ value: b.id, label: `${b.invoice_number} · ${formatKg(b.pure_outstanding)}` }))}
            />
          )}
        </div>
        {isCash && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label={t('silver.amount')} type="number" inputMode="decimal" min="0" step="0.01" required value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus />
            <Input label={t('silver.ratePerKg')} type="number" inputMode="decimal" min="0" step="0.01" required value={f.rateKg} onChange={(e) => setF({ ...f, rateKg: e.target.value })} hint={t('silver.rateOnDateHint')} error={f.rateKg && rateBad ? t('exchange.rateRequired') : null} />
          </div>
        )}
        {isAdjust && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label={t('silver.pureWeight')} type="number" inputMode="decimal" min="0" step="0.0001" value={f.pure} onChange={(e) => setF({ ...f, pure: e.target.value })} suffix="g" autoFocus />
            <Input label={t('silver.amount')} type="number" inputMode="decimal" min="0" step="0.01" value={f.adjAmount} onChange={(e) => setF({ ...f, adjAmount: e.target.value })} />
          </div>
        )}
        {!isCash && !isAdjust && (
          <div className="grid items-start gap-3 sm:grid-cols-2">
            <Input
              label={t('silver.grossWeight')}
              type="number"
              inputMode="decimal"
              min="0"
              step={f.unit === 'kg' ? '0.000001' : '0.001'}
              required
              value={f.gross}
              onChange={(e) => setF({ ...f, gross: e.target.value })}
              autoFocus
              suffix={
                <UnitToggle<'kg' | 'g'>
                  label={t('silver.unit')}
                  value={f.unit}
                  onChange={(u) => setF({ ...f, unit: u })}
                  options={[
                    { value: 'g', label: 'g', title: t('silver.grams') },
                    { value: 'kg', label: 'kg', title: t('silver.kilograms') },
                  ]}
                />
              }
            />
            <Input
              label={t('silver.touch')}
              type="number"
              inputMode="decimal"
              min="0"
              max="100"
              step="0.01"
              required
              value={f.touch}
              onChange={(e) => setF({ ...f, touch: e.target.value })}
              suffix="%"
              error={touchBad ? t('exchange.touchInvalid') : null}
            />
            {isReturn && (
              <Input
                label={t('silver.ratePerKg')}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                required
                value={f.rateKg}
                onChange={(e) => setF({ ...f, rateKg: e.target.value })}
                hint={t('silver.rateOnDateHint')}
                error={f.rateKg && rateBad ? t('exchange.rateRequired') : null}
                wrapClassName="sm:col-span-2"
              />
            )}
          </div>
        )}

        {/* Calculation, to check every figure before saving. */}
        <div className="tabular space-y-1 rounded-lg bg-surface-2/70 px-3 py-2.5 text-sm">
          {isCash && (
            <Line label={t('silver.working')} value={f.amount && f.rateKg ? `${formatMoney(num(f.amount))} ÷ ${formatMoney(num(f.rateKg))}/kg = ${formatGrams(pure)}` : '—'} />
          )}
          {!isCash && !isAdjust && (
            <>
              <Line label={t('silver.grossWeight')} value={f.gross ? `${formatKg(grams)} (${formatGrams(grams)})` : '—'} />
              <Line label={t('silver.step1')} value={f.gross && f.touch ? `${formatKg(grams)} × ${Number(f.touch)}% = ${formatKg(pure)}` : '—'} />
              {isReturn && (
                <Line label={t('silver.step2')} value={pure > 0 && f.rateKg ? `${formatKg(pure)} × ${formatMoney(num(f.rateKg))}/kg = ${formatMoney(value)}` : '—'} />
              )}
            </>
          )}
          <div className="flex justify-between border-t border-line pt-1 font-semibold">
            <span className="text-ink">{t('silver.pureWeight')}</span>
            <span className="text-gold-700 dark:text-gold-300">
              {formatKg(pure)} · {formatGrams(pure)}
            </span>
          </div>
          {(isReturn || isCash) && (
            <div className="flex justify-between font-semibold">
              <span className="text-ink">{isReturn ? t('silver.valueDeducted') : t('silver.amount')}</span>
              <span className="text-gold-700 dark:text-gold-300">{formatMoney(value)}</span>
            </div>
          )}
          <div className="mt-1 border-t border-line pt-1" />
          <Line label={t('silver.pureOutstanding')} value={`${formatKg(pureNow)} → ${formatKg(Math.max(0, pureAfter))}`} />
          {amountNow !== undefined && (usesRate || isAdjust) && (
            <Line
              label={t('billAccount.amountOutstanding')}
              value={`${formatMoney(amountNow)} → ${formatMoney(amountNow + (credit ? -1 : 1) * (isAdjust ? num(f.adjAmount) : value))}`}
            />
          )}
        </div>
        {tooMuch && <p className="text-sm text-rose-600">{t('silver.exceeds', { grams: formatGrams(limit) })}</p>}

        <Textarea
          label={isAdjust ? t('silver.reason') : t('common.remarks')}
          required={isAdjust}
          rows={1}
          maxLength={1000}
          value={f.notes}
          onChange={(e) => setF({ ...f, notes: e.target.value })}
          error={isAdjust && f.notes !== '' && reasonMissing ? t('silver.reasonRequired') : null}
        />
      </form>
    </Modal>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="text-right text-ink">{value}</span>
    </div>
  );
}
