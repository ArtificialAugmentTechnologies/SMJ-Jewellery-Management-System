import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  History,
  Minus,
  Pencil,
  Plus,
  Printer,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { useAuth, useRate, useToast } from '../../context/AppProviders';
import { api, ApiError } from '../../lib/api';
import { calcExchange, calcLine, discountPaise, mgToNumber, paiseToNumber, paiseToString, toPaise, type DiscountMode } from '../../lib/money';
import { dateInputToIso, formatMoney, formatPercent, formatWeight, num } from '../../lib/format';
import { useAsync } from '../../lib/hooks';
import { formatGrams, formatGramsExact, formatKg, pureFromCash, pureFromGross, pureToGrams } from '../../lib/silver';
import { downloadInvoicePdf } from '../../lib/exporters';
import {
  CATEGORIES,
  METALS,
  OTHERS,
  PAYMENT_METHODS,
  type Category,
  type ExternalPurchase,
  type GoldRate,
  type Invoice,
  type Metal,
  type PaymentMethod,
  GST_RATE,
  gstTypeOf,
  byWeight,
  type GstType,
  type Product,
  type SilverSummary,
} from '../../lib/types';
import { Alert, Button, Card, CardHeader, Input, Select, Textarea, UnitToggle, cx } from '../ui';
import { GstBox, checkGstin, gstinStateHint, rememberSellerGstin, rememberedSellerGstin } from './GstBox';
import InvoiceView from './InvoiceView';
import PrintBillButton from './PrintBillButton';
import { ScanInput } from '../ScanInput';
import { clampBillDate, minBillDate, toYmd } from '../../lib/billDate';

/* ------------------------------------------------------------- Stepper --- */

export function Stepper({ steps, current, onStepClick }: { steps: string[]; current: number; onStepClick?: (i: number) => void }) {
  return (
    <ol className="no-print mb-6 grid grid-cols-4 gap-2">
      {steps.map((label, i) => {
        const done = i < current;
        const active = i === current;
        const clickable = onStepClick && i < current;
        return (
          <li key={label}>
            <button
              type="button"
              disabled={!clickable}
              onClick={() => clickable && onStepClick(i)}
              className={cx(
                'flex w-full flex-col items-center gap-1.5 rounded-xl border px-2 py-2.5 text-center transition-colors sm:flex-row sm:gap-3 sm:px-3 sm:text-left',
                active && 'border-gold-400 bg-gold-50 dark:border-gold-700 dark:bg-gold-900/30',
                done && 'border-line bg-surface hover:border-gold-300',
                !active && !done && 'border-line bg-surface opacity-60',
              )}
            >
              <span
                className={cx(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                  done ? 'bg-emerald-500 text-white' : active ? 'gold-gradient text-white' : 'bg-surface-2 text-muted',
                )}
              >
                {done ? <Check className="h-4 w-4" /> : i + 1}
              </span>
              <span className={cx('text-[11px] font-medium leading-tight sm:text-sm', active ? 'text-ink' : 'text-muted')}>{label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/* --------------------------------------------------------------- Types --- */

interface DraftItem {
  key: number;
  product_id: number | null;
  product_name: string;
  category: Category;
  metal: Metal;
  description: string;
  weight: string;
  quantity: string;
  making_charges: string;
  /** What the user typed: a percentage (default) or a rupee amount, per `discount_mode`. */
  discount: string;
  discount_mode: DiscountMode;
  /** Silver bills (shopkeeper / line member): purity % of the line; pure = weight × qty × touch ÷ 100. */
  touch: string;
  available?: number;
  /** Grams in stock, for a product sold by weight. */
  availableGrams?: number;
  /** Stock piece with its own weight: the weight comes from the product and cannot be typed over. */
  weightLocked?: boolean;
  /**
   * Retail "Others" line typed by hand: the shop it was bought from and when ('' = not bought yet).
   * Internal only, never on the bill. Undefined on a saved line until its record is loaded.
   */
  supplier_name?: string;
  purchase_date?: string;
  external_purchase_id?: number | null;
  /** Piece labels scanned for this line: those exact pieces go out of stock when the bill is saved. */
  piece_barcodes?: string[];
}

/** An "Others" line that is not from stock: bought from another shop for this customer. */
const isOutside = (it: { category: Category | ''; product_id: number | null }) => it.category === OTHERS && !it.product_id;

/** Line amounts in paise. A percentage discount applies to the item subtotal (gold + making). */
function computeLine(
  it: { weight: string; quantity: string | number; making_charges: string; discount: string; discount_mode: DiscountMode },
  rate: string,
) {
  const base = calcLine({ weight: it.weight, quantity: it.quantity, rate, making_charges: it.making_charges, discount: '0' });
  const discount = discountPaise(base.subtotal, it.discount, it.discount_mode);
  return { ...base, discount, total: base.subtotal - discount };
}
type LineCalc = ReturnType<typeof computeLine>;

/**
 * Bill totals. A percentage invoice discount applies to the amount after item discounts.
 * Optional GST applies to the taxable value (after all discounts). Mirrors the server calculation.
 */
function computeTotals(lines: LineCalc[], overallValue: string, overallMode: DiscountMode, gstRate: string | null, exchange = 0n) {
  const sum = (f: (c: LineCalc) => bigint) => lines.reduce((a, c) => a + f(c), 0n);
  const goldAmount = sum((c) => c.goldAmount);
  const making = sum((c) => c.making);
  const itemDiscount = sum((c) => c.discount);
  const subtotal = goldAmount + making;
  const overall = discountPaise(subtotal - itemDiscount, overallValue, overallMode);
  const discount = itemDiscount + overall;
  const taxable = subtotal - discount;
  const gst = gstRate ? discountPaise(taxable, gstRate, 'percent') : 0n;
  return {
    totalWeightMg: sum((c) => c.weightMg),
    goldAmount,
    making,
    subtotal,
    itemDiscount,
    overall,
    discount,
    taxable,
    gstRate: gstRate ?? '0',
    gst,
    /** New items total, before the old-item exchange is deducted. */
    billTotal: taxable + gst,
    exchange,
    /** What the customer pays: bill total − old items. */
    grandTotal: taxable + gst - exchange,
  };
}

function DiscountToggle({ value, onChange }: { value: DiscountMode; onChange: (m: DiscountMode) => void }) {
  const { t } = useI18n();
  return (
    <UnitToggle<DiscountMode>
      label={t('items.discountType')}
      value={value}
      onChange={onChange}
      options={[
        { value: 'amount', label: '₹', title: t('items.discountAmount') },
        { value: 'percent', label: '%', title: t('items.discountPercent') },
      ]}
    />
  );
}
export type BillTotals = ReturnType<typeof computeTotals>;

const pctTooHigh = (value: string, mode: DiscountMode) => mode === 'percent' && Number(value || 0) > 100;

type PayMode = 'full' | 'partial';

/** One part of the payment, e.g. ₹5,000 cash + ₹6,200 UPI/GPay. */
interface DraftExchange {
  key: number;
  /** item = old jewellery (category, pick from stock); silver = pure silver given (gross × touch, at a rate). */
  kind: 'item' | 'silver';
  category: Category | '';
  metal: Metal;
  /** Product picked from the shop's list (used for the name only; stock is not changed). */
  product_id: number | null;
  /** Picked product's name; empty = the category name is used. */
  item_name: string;
  description: string;
  weight: string;
  /** Grams the manager deducts (stones, dirt, wastage). */
  less_weight: string;
  /** Purity %, decimals allowed (e.g. 92.5). */
  touch: string;
  /** Rate per gram typed for the old item (not today's rate automatically). */
  rate: string;
  /** Category Others: pieces received (the weight is for all of them together). */
  quantity: string;
  /** Category Others: purity as marked or stated (925, 22K); for the record, the value uses the touch. */
  purity: string;
  /** Saved (calculation done): shown as a summary line and counted in the bill. */
  saved: boolean;
  /** Save was pressed with missing values: show every field error. */
  tried: boolean;
}

interface PaySplit {
  key: number;
  method: PaymentMethod;
  amount: string;
  reference: string;
  /** Typed by staff. Until then the last line on a full payment holds the rest of the bill. */
  edited: boolean;
}

const emptyItem = (category: Category | '' = ''): Omit<DraftItem, 'key' | 'category'> & { category: Category | '' } => ({
  product_id: null,
  product_name: '',
  category,
  metal: 'silver',
  description: '',
  weight: '',
  quantity: '1',
  making_charges: '0',
  discount: '',
  discount_mode: 'amount',
  touch: '100',
  supplier_name: '',
  purchase_date: toYmd(new Date()),
});

let keySeq = 1;

/** Turns a saved invoice's lines back into editable draft items (discounts as rupee amounts). */
const itemsFromInvoice = (inv: Invoice): DraftItem[] =>
  inv.items.map((it) => ({
    key: keySeq++,
    product_id: it.productId,
    product_name: it.productName,
    category: it.category,
    metal: it.metal,
    description: it.description ?? '',
    weight: String(Number(it.weight)),
    quantity: String(it.quantity),
    making_charges: String(Number(it.makingCharges)),
    discount: Number(it.discount) ? String(Number(it.discount)) : '',
    discount_mode: 'amount',
    touch: it.touch ? String(Number(it.touch)) : '100',
    external_purchase_id: it.externalPurchaseId,
  }));

/** The chosen bill date, keeping the time of day of the original bill (or now for a new one). */
function billDateIso(ymd: string, original?: string) {
  const d = original ? new Date(original) : new Date();
  const [y, m, day] = ymd.split("-").map(Number);
  if (y && m && day) d.setFullYear(y, m - 1, day);
  return d.toISOString();
}

/** Payments actually taken (money moved to the silver account is worked out again on save). */
const takenPayments = (inv: Invoice) => inv.payments.filter((p) => p.paymentMethod !== 'silver_account');

function payModeOf(inv: Invoice): PayMode {
  const paid = takenPayments(inv).reduce((a, p) => a + Number(p.amount), 0);
  if (paid > 0 && paid >= Number(inv.grandTotal)) return 'full';
  return 'partial'; // also covers a bill with nothing paid yet
}

/* ----------------------------------------------------------- Component --- */

export interface BillingOwner {
  id: number;
  name: string;
  nameTa?: string | null;
  nameHi?: string | null;
  mobileNumber: string;
  email: string | null;
  address?: string | null;
  partyType?: 'party' | 'shopkeeper' | 'line_member';
}

export default function BillingFlow({
  type,
  owner,
  ownerStepLabel,
  ownerCard,
  onChangeOwner,
  onNewBill,
  editInvoice = null,
}: {
  type: 'retail' | 'wholesale';
  owner: BillingOwner;
  ownerStepLabel: string;
  ownerCard: ReactNode;
  onChangeOwner: () => void;
  onNewBill: () => void;
  /** A saved invoice to edit (admin). Its number, date, owner and billed rates are kept. */
  editInvoice?: Invoice | null;
}) {
  const { t, te } = useI18n();
  const notify = useToast();
  const { isAdmin } = useAuth();
  const { rate: liveRate, refresh: refreshRate } = useRate();

  // The saved invoice being edited, if any. Edits keep the rate that was billed.
  const [editing, setEditing] = useState<Invoice | null>(editInvoice);
  const rate: GoldRate | null = useMemo(
    () =>
      editing
        ? {
            id: 0,
            goldRatePerGram: editing.goldRatePerGram,
            silverRatePerGram: editing.silverRatePerGram,
            effectiveDate: editing.invoiceDate,
            createdAt: editing.invoiceDate,
          }
        : liveRate,
    [editing, liveRate],
  );

  const [step, setStep] = useState(1); // 1 = products, 2 = discount/payment, 3 = bill
  const [items, setItems] = useState<DraftItem[]>(() => (editInvoice ? itemsFromInvoice(editInvoice) : []));
  const [form, setForm] = useState(emptyItem());
  const [editingKey, setEditingKey] = useState<number | null>(null);
  /** The "which product?" list under the Edit button, for bills with more than one product. */
  const [editMenu, setEditMenu] = useState(false);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [stock, setStock] = useState<Product[]>([]);
  // The overall invoice discount is no longer entered on new bills; an older bill being edited keeps its own.
  const [overallDiscount] = useState(() =>
    editInvoice && Number(editInvoice.overallDiscount) ? String(Number(editInvoice.overallDiscount)) : '',
  );
  const overallMode: DiscountMode = 'amount';
  const [gstType, setGstType] = useState<GstType>(() => (editInvoice ? gstTypeOf(editInvoice) : 'none'));
  // GST numbers printed on the bill: the shop's (under the logo) and the customer's (beside the date).
  const [sellerGstinOn, setSellerGstinOn] = useState(() => !!editInvoice?.sellerGstin);
  const [sellerGstin, setSellerGstin] = useState(() => editInvoice?.sellerGstin ?? rememberedSellerGstin());
  const [customerGstinOn, setCustomerGstinOn] = useState(() => !!editInvoice?.customerGstin);
  const [customerGstin, setCustomerGstin] = useState(() => editInvoice?.customerGstin ?? '');
  const [payMode, setPayMode] = useState<PayMode>(() => (editInvoice ? payModeOf(editInvoice) : 'full'));
  const [splits, setSplits] = useState<PaySplit[]>(() =>
    editInvoice && takenPayments(editInvoice).length
      ? // Oldest first, so the bill reads in the order the money came in.
        // On a fully paid bill the last amount is left empty so it keeps following the total.
        [...takenPayments(editInvoice)].reverse().map((p, i, all) => ({
          key: keySeq++,
          method: p.paymentMethod,
          amount: payModeOf(editInvoice) === 'full' && i === all.length - 1 ? '' : String(Number(p.amount)),
          edited: !(payModeOf(editInvoice) === 'full' && i === all.length - 1),
          reference: p.paymentReference ?? '',
        }))
      : [{ key: keySeq++, method: 'cash', amount: '', reference: '', edited: false }],
  );
  const updateSplit = (key: number, patch: Partial<PaySplit>) =>
    setSplits((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const [notes, setNotes] = useState(() => editInvoice?.notes ?? '');
  // Bill date (YYYY-MM-DD). Normally today; can be changed when the customer asks for another date.
  const [billDate, setBillDate] = useState(() => toYmd(editInvoice ? new Date(editInvoice.invoiceDate) : new Date()));
  // Old items the customer gives in exchange; their value comes off the bill.
  const [exchanges, setExchanges] = useState<DraftExchange[]>(() =>
    (editInvoice?.exchangeItems ?? []).map((e) => ({
      key: keySeq++,
      kind: e.kind ?? 'item',
      category: e.category ?? '',
      metal: e.metal ?? 'silver',
      product_id: e.product_id ?? null,
      quantity: String(e.quantity ?? 1),
      purity: e.purity ?? '',
      // Without a picked product the name was just the category; it is rebuilt from the category.
      item_name: e.product_id || e.category === OTHERS ? e.item_name : '',
      description: e.description ?? '',
      weight: String(Number(e.weight)),
      less_weight: Number(e.less_weight) ? String(Number(e.less_weight)) : '',
      touch: String(Number(e.touch)),
      rate: String(Number(e.rate)),
      saved: true,
      tried: false,
    })),
  );
  const updateExchange = (key: number, patch: Partial<DraftExchange>) =>
    setExchanges((list) => list.map((e) => (e.key === key ? { ...e, ...patch } : e)));
  /** Opens a new exchange line: an old item, or pure silver (valued at today's silver rate, editable). */
  const addExchange = (kind: DraftExchange['kind'] = 'item') =>
    setExchanges((list) => [
      ...list,
      {
        key: keySeq++,
        kind,
        category: '',
        metal: 'silver',
        product_id: null,
        item_name: '',
        description: '',
        weight: '',
        less_weight: '',
        touch: '',
        rate: kind === 'silver' && rate && Number(rate.silverRatePerGram) > 0 ? String(Number(rate.silverRatePerGram)) : '',
        quantity: '1',
        purity: '',
        saved: false,
        tried: false,
      },
    ]);
  const removeExchange = (key: number) => setExchanges((list) => list.filter((e) => e.key !== key));
  // Shop products per category for the old item's "Pick from stock" list (loaded once per category).
  const [exchangeStock, setExchangeStock] = useState<Partial<Record<Category, Product[]>>>({});
  useEffect(() => {
    const needed = [...new Set(exchanges.map((e) => e.category))].filter((c): c is Category => !!c && c !== OTHERS && !(c in exchangeStock));
    for (const c of needed) {
      setExchangeStock((s) => ({ ...s, [c]: [] }));
      api
        .get<{ data: Product[] }>('/products', { category: c })
        .then((r) => setExchangeStock((s) => ({ ...s, [c]: r.data })))
        .catch(() => undefined);
    }
  }, [exchanges, exchangeStock]);
  /** Name printed for an old item: the picked product, else the category. */
  const exchangeName = (e: DraftExchange) =>
    e.kind === 'silver' ? t('exchange.pureSilver') : e.item_name.trim() || (e.category ? t(`categories.${e.category}`) : '');
  const exchangeCalcs = useMemo(() => exchanges.map((e) => calcExchange(e)), [exchanges]);
  // Only saved old items count towards the bill.
  const exchangeTotal = exchangeCalcs.reduce((a, c, i) => (exchanges[i].saved ? a + c.amount : a), 0n);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Invoice | null>(null);

  const rateFor = (metal: Metal) => (rate ? (metal === 'silver' ? rate.silverRatePerGram : rate.goldRatePerGram) : '0');

  // Editing a saved bill: the supplier and purchase date of its "Others" lines are not part of the bill,
  // so they are loaded from the tracking records. (If that fails, saving keeps what is recorded.)
  useEffect(() => {
    if (!editing || !editing.items.some((i) => i.externalPurchaseId)) return;
    let live = true;
    api
      .get<{ data: ExternalPurchase[] }>('/external-purchases', { invoice_id: editing.id, limit: 500 })
      .then(({ data }) => {
        if (!live) return;
        const fill = <T extends { external_purchase_id?: number | null; supplier_name?: string }>(it: T): T => {
          const rec = it.supplier_name === undefined ? data.find((d) => d.id === it.external_purchase_id) : undefined;
          return rec ? { ...it, supplier_name: rec.supplier_name, purchase_date: rec.purchase_date ? toYmd(new Date(rec.purchase_date)) : '' } : it;
        };
        setItems((list) => list.map(fill));
        setForm(fill);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [editing]);

  // Stock items for the chosen category.
  useEffect(() => {
    if (!form.category) {
      setStock([]);
      return;
    }
    api
      .get<{ data: Product[] }>('/products', { category: form.category, in_stock: 'true' })
      .then((r) => setStock(r.data))
      .catch(() => setStock([]));
  }, [form.category]);

  const lineCalcs = useMemo(
    () => items.map((it) => computeLine(it, rateFor(it.metal))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, rate],
  );
  const totals = useMemo(
    () => computeTotals(lineCalcs, overallDiscount, overallMode, gstType !== 'none' ? GST_RATE : null, exchangeTotal),
    [lineCalcs, overallDiscount, overallMode, gstType, exchangeTotal],
  );
  // Per old item problems (by key); the bill can't go on until they're fixed.
  const exchangeErrors: Record<number, Record<string, string>> = {};
  exchanges.forEach((e, i) => {
    const errs: Record<string, string> = {};
    if (e.kind === 'item' && !e.category) errs.category = t('items.selectCategory');
    if (e.kind === 'item' && e.category === OTHERS) {
      if (!e.item_name.trim()) errs.item_name = t('others.nameRequired');
      if (!(Number(e.quantity) >= 1) || !Number.isInteger(Number(e.quantity))) errs.quantity = t('items.invalidQuantity');
    }
    if (!(Number(e.weight) > 0)) errs.weight = t('items.invalidWeight');
    else if (exchangeCalcs[i].netWeightMg <= 0n) errs.less_weight = t('exchange.lessTooHigh');
    if (!(Number(e.touch) > 0 && Number(e.touch) <= 100)) errs.touch = t('exchange.touchInvalid');
    if (!(Number(e.rate) > 0)) errs.rate = t('exchange.rateRequired');
    if (Object.keys(errs).length) exchangeErrors[e.key] = errs;
  });
  /** Saves an old item once its calculation is complete; otherwise shows what is missing. */
  const saveExchange = (key: number) =>
    updateExchange(key, exchangeErrors[key] ? { tried: true } : { saved: true, tried: false });
  const exchangeError = exchanges.some((e) => !e.saved)
    ? t('exchange.saveFirst')
    : totals.grandTotal < 0n
      ? t('exchange.exceedsBill')
      : null;
  const { value: sellerGstinValue, invalid: sellerGstinInvalid } = checkGstin(sellerGstinOn, sellerGstin);
  const { value: customerGstinValue, invalid: customerGstinInvalid } = checkGstin(customerGstinOn, customerGstin);
  const sellerGstinError = sellerGstinInvalid ? t('totals.gstinInvalid') : null;
  const customerGstinError = customerGstinInvalid ? t('totals.gstinInvalid') : null;
  const gstError = sellerGstinError ?? customerGstinError;
  const stateMismatch = gstinStateHint(gstType, customerGstinValue);
  const formCalc = computeLine(form, rateFor(form.metal));

  // Amount of each payment split. Every amount can be typed; on a full payment an empty last
  // amount means "the rest of the bill", so a plain cash bill needs no typing at all.
  const typedSum = splits.slice(0, -1).reduce((a, s) => a + toPaise(s.amount || '0'), 0n);
  const remainderPaise = totals.grandTotal > typedSum ? totals.grandTotal - typedSum : 0n;
  const splitPaise = useMemo(
    () =>
      splits.map((s, i) =>
        !s.edited && i === splits.length - 1 && payMode === 'full' ? remainderPaise : toPaise(s.amount || '0'),
      ),
    [splits, payMode, remainderPaise],
  );
  const splitSum = splitPaise.reduce((a, b) => a + b, 0n);
  const paidPaise = splitSum;
  const overallError =
    pctTooHigh(overallDiscount, overallMode) ? t('items.percentTooHigh') : totals.billTotal < 0n ? t('totals.discountTooHigh') : null;
  // Per-split problems (by split key). A partial bill may leave its last amount empty (nothing paid yet).
  const splitErrors: Record<number, string> = {};
  splits.forEach((s, i) => {
    const optional = payMode === 'partial' && i === splits.length - 1 && !s.amount;
    if (payMode === 'full' && i === splits.length - 1 && !s.edited && splitPaise[i] <= 0n) return; // nothing left: no error on the auto line
    if (!optional && splitPaise[i] <= 0n) splitErrors[s.key] = t('payment.amountRequired');
  });
  const shortBy = totals.grandTotal - splitSum;
  // Silver bill (shopkeeper / line member, silver lines): the bill opens its own pure-silver balance.
  //   original = Σ line weight × qty × touch ÷ 100
  //   less pure silver given in exchange (gross × touch ÷ 100) and money paid now (amount ÷ the bill's rate)
  // The server works out exactly the same on save; the rupees left unpaid are carried on that balance.
  const toSilverAccount = type === 'wholesale' && (owner.partyType === 'shopkeeper' || owner.partyType === 'line_member');
  const silverRate = rate?.silverRatePerGram ?? '0';
  const silverBill = toSilverAccount && !editing && items.length > 0 && items.every((it) => it.metal === 'silver');
  const linePureUnits = items.map((it, i) =>
    silverBill ? pureFromGross(String(mgToNumber(lineCalcs[i].weightMg)), it.touch || '100') : 0n,
  );
  const linePure = linePureUnits.map(pureToGrams);
  const billPureUnits = linePureUnits.reduce((a, b) => a + b, 0n);
  const exchangePureUnits = silverBill
    ? exchanges.reduce((a, e) => (e.saved && e.kind === 'silver' ? a + pureFromGross(e.weight, e.touch) : a), 0n)
    : 0n;
  const paidPureUnits = silverBill ? splitPaise.reduce((a, p) => (p > 0n ? a + pureFromCash(paiseToString(p), silverRate) : a), 0n) : 0n;
  const billOutstandingUnits = billPureUnits - exchangePureUnits - paidPureUnits;
  const silverBillError = silverBill && billOutstandingUnits < -10n ? t('billSilver.exceeds') : null;
  // The rupees not paid now are carried on the bill's pure balance (shown on the bill as such).
  const balanceToSilver = silverBill && shortBy > 0n ? shortBy : 0n;
  // On a silver bill any amount paid now is optional (there is no "full payment" in rupees).
  useEffect(() => {
    if (silverBill && payMode !== 'partial') setPayMode('partial');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [silverBill]);
  const payError =Object.values(splitErrors)[0]
    ?? (splitSum > totals.grandTotal
      ? t('payment.exceeds')
      : payMode === 'full' && shortBy > 0n
        ? t('payment.shortBy', { amount: formatMoney(paiseToNumber(shortBy)) })
        : null);

  /** Fixes the current payment line and opens a new one (e.g. cash first, then GPay). */
  function addSplit() {
    const lastIdx = splits.length - 1;
    if (splitPaise[lastIdx] <= 0n) return;
    setSplits((list) => {
      const fixed = list.map((s, i) => (i === lastIdx ? { ...s, amount: String(paiseToNumber(splitPaise[i])), edited: true } : s));
      const used = new Set(list.map((s) => s.method));
      const method = PAYMENT_METHODS.find((m) => !used.has(m)) ?? 'cash';
      return [...fixed, { key: keySeq++, method, amount: '', reference: '', edited: false }];
    });
  }
  const removeSplit = (key: number) => setSplits((list) => (list.length > 1 ? list.filter((s) => s.key !== key) : list));

  /* ---- item editor ---- */
  const setField = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    // A field's old error goes away as soon as it is changed.
    setFormErrors((e) => {
      if (!(k in e)) return e;
      const { [k as string]: _gone, ...rest } = e;
      return rest;
    });
  };

  /**
   * The weight always comes from the product: it is typed only for products sold by grams (or a
   * stock piece saved without a weight), and for wholesale manual lines. Retail bills have no
   * manual lines, so there the weight stays locked until a product is picked.
   */
  const retailBill = type === 'retail';
  // Retail "Others" without a stock product: name, weight and supplier are typed in.
  const outside = retailBill && isOutside(form);
  const weightLocked = outside
    ? false
    : form.product_id
    ? !!form.weightLocked || (form.available === undefined && form.availableGrams === undefined)
    : retailBill;

  function pickStock(productId: string) {
    setFormErrors({});
    if (!productId) {
      // The picked product's weight and stock figures go with it.
      setForm((f) => ({
        ...f,
        product_id: null,
        product_name: '',
        description: '',
        weight: f.product_id ? '' : f.weight,
        available: undefined,
        availableGrams: undefined,
        weightLocked: undefined,
      }));
      return;
    }
    const p = stock.find((s) => s.id === Number(productId));
    if (!p) return;
    // Sold by weight: type the grams the customer takes (quantity stays 1); stock goes down by those grams.
    const grams = byWeight(p);
    const ownWeight = !grams && Number(p.weight) > 0;
    setForm((f) => ({
      ...f,
      product_id: p.id,
      product_name: p.productName,
      metal: p.metal,
      weight: ownWeight ? String(Number(p.weight)) : grams || f.product_id ? '' : f.weight,
      weightLocked: ownWeight,
      quantity: grams ? '1' : f.quantity,
      description: p.description || '',
      available: grams ? undefined : p.quantity,
      availableGrams: grams ? Number(p.stockWeight) : undefined,
    }));
  }

  function validateForm() {
    const e: Record<string, string> = {};
    if (!form.category) e.category = t('items.selectCategory');
    // (A manual line of an older saved bill can still be edited.)
    if (outside) {
      if (!form.product_name.trim()) e.product_name = t('others.nameRequired');
      // Undefined = a saved line whose record is not loaded: the server keeps its supplier.
      if (!form.supplier_name?.trim() && !(form.external_purchase_id && form.supplier_name === undefined)) e.supplier_name = t('others.supplierRequired');
      if (form.purchase_date && form.purchase_date > toYmd(new Date())) e.purchase_date = t('others.dateFuture');
      if (!(Number(form.weight) > 0)) e.weight = t('items.invalidWeight');
    } else if (retailBill && !form.product_id && (!editingKey || items.find((i) => i.key === editingKey)?.product_id)) e.product = t('stock.selectProduct');
    else if (!(Number(form.weight) > 0)) e.weight = t('items.invalidWeight');
    if (toSilverAccount && form.metal === 'silver' && !(Number(form.touch) > 0 && Number(form.touch) <= 100)) e.touch = t('exchange.touchInvalid');
    if (!(Number(form.quantity) >= 1) || !Number.isInteger(Number(form.quantity))) e.quantity = t('items.invalidQuantity');
    if (pctTooHigh(form.discount, form.discount_mode)) e.discount = t('items.percentTooHigh');
    else if (formCalc.total < 0n) e.discount = t('items.discountTooHigh');
    if (form.product_id && form.available !== undefined) {
      const otherQty = items
        .filter((i) => i.product_id === form.product_id && i.key !== editingKey)
        .reduce((a, i) => a + Number(i.quantity), 0);
      if (Number(form.quantity) + otherQty > form.available) e.quantity = t('items.notEnoughStock', { count: form.available - otherQty });
    }
    if (form.product_id && form.availableGrams !== undefined && !e.weight) {
      // Grams already on other lines of this bill for the same product count too.
      const otherGrams = items
        .filter((i) => i.product_id === form.product_id && i.key !== editingKey)
        .reduce((a, i) => a + Number(i.weight) * Number(i.quantity), 0);
      const left = Math.max(0, form.availableGrams - otherGrams);
      if (Number(form.weight) * Number(form.quantity) > left + 1e-9) e.weight = t('items.notEnoughGrams', { grams: left.toFixed(3) });
    }
    setFormErrors(e);
    return Object.keys(e).length === 0;
  }

  function submitItem() {
    if (!validateForm()) return;
    const item: DraftItem = {
      ...(form as DraftItem),
      key: editingKey ?? keySeq++,
      product_name: ((form.product_id || outside) && form.product_name.trim()) || t(`categories.${form.category}`),
    };
    setItems((list) => (editingKey ? list.map((i) => (i.key === editingKey ? item : i)) : [...list, item]));
    setEditingKey(null);
    setForm(emptyItem(form.category));
    setFormErrors({});
    if (!editingKey) notify(t('items.added'), 'info');
  }

  function editItem(it: DraftItem) {
    setEditingKey(it.key);
    setForm({ ...it });
    setFormErrors({});
    setEditMenu(false);
    // A line from a saved bill does not carry its stock figures: load them so the quantity can be checked.
    if (it.product_id && it.available === undefined && it.availableGrams === undefined) {
      api
        .get<{ data: Product }>(`/products/${it.product_id}`)
        .then(({ data: p }) => {
          // Stock already taken by the bill being edited comes back when it is saved again.
          const billed = (editing?.items ?? []).filter((x) => x.productId === p.id);
          setForm((f) =>
            f.product_id !== p.id
              ? f
              : byWeight(p)
                ? { ...f, availableGrams: Number(p.stockWeight) + billed.reduce((a, x) => a + Number(x.weight) * Number(x.quantity), 0) }
                : { ...f, weightLocked: Number(p.weight) > 0, available: Number(p.quantity) + billed.reduce((a, x) => a + Number(x.quantity), 0) },
          );
        })
        .catch(() => undefined);
    }
  }

  // The bill as it stands now, for scans that arrive one right after another.
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  /**
   * A label was scanned: one piece of that product goes on the bill (again = one more). Stock itself goes
   * down when the bill is saved, like for any other line. Products without a fixed piece weight are only
   * picked in the form, where the grams are typed.
   */
  async function scanItem(code: string) {
    try {
      const { data } = await api.get<{ data: Product[] }>('/products', { barcode: code });
      const p = data[0];
      if (!p) throw new ApiError(404, 'unknown_barcode', `No product has the barcode ${code}`);
      // Stock already taken by the bill being edited comes back when it is saved again.
      const billed = (editing?.items ?? []).filter((x) => x.productId === p.id);
      if (byWeight(p) || !(Number(p.weight) > 0)) {
        const grams = byWeight(p);
        const available = grams
          ? Number(p.stockWeight) + billed.reduce((a, x) => a + Number(x.weight) * Number(x.quantity), 0)
          : p.quantity + billed.reduce((a, x) => a + Number(x.quantity), 0);
        if (!(available > 0)) throw new ApiError(409, 'out_of_stock', 'Out of stock');
        setForm({
          ...emptyItem(p.category),
          product_id: p.id,
          product_name: p.productName,
          metal: p.metal,
          description: p.description || '',
          weightLocked: false,
          ...(grams ? { availableGrams: available } : { available }),
        });
        setFormErrors({});
        notify(t('scan.typeWeight', { name: p.productName }), 'info');
        return;
      }
      const available = p.quantity + billed.reduce((a, x) => a + Number(x.quantity), 0);
      const list = itemsRef.current;
      const onBill = list.filter((i) => i.product_id === p.id);
      // A piece's own label: that exact piece, and only once.
      const piece = p.scannedPiece?.barcode;
      if (piece) {
        if (onBill.some((i) => i.piece_barcodes?.includes(piece))) {
          notify(t('pieces.alreadyOnBill', { code: piece }), 'error');
          return;
        }
        if (p.scannedPiece?.status !== 'in_stock') throw new ApiError(409, 'piece_not_in_stock', `Piece ${piece} is not in stock`);
      }
      const withPiece = (codes?: string[]) => (piece ? [...(codes ?? []), piece] : codes);
      if (onBill.reduce((a, i) => a + Number(i.quantity), 0) + 1 > available) {
        notify(`${p.productName}: ${t('items.notEnoughStock', { count: available })}`, 'error');
        return;
      }
      const line = onBill[0];
      const next: DraftItem[] = line
        ? list.map((i) =>
            i.key === line.key ? { ...i, quantity: String(Number(i.quantity) + 1), available, piece_barcodes: withPiece(i.piece_barcodes) } : i,
          )
        : [
            ...list,
            {
              ...emptyItem(),
              key: keySeq++,
              category: p.category,
              product_id: p.id,
              product_name: p.productName,
              metal: p.metal,
              description: p.description || '',
              weight: String(Number(p.weight)),
              weightLocked: true,
              available,
              piece_barcodes: withPiece(),
            },
          ];
      itemsRef.current = next;
      setItems(next);
      notify(t('scan.addedToBill', { name: p.productName, count: line ? Number(line.quantity) + 1 : 1 }), 'info');
    } catch (err) {
      notify(te(err), 'error');
    }
  }

  /** − / + on a line in the list: changes its quantity without opening the editor. */
  function changeQty(key: number, delta: number) {
    setItems((list) => {
      const it = list.find((i) => i.key === key);
      if (!it) return list;
      const next = Number(it.quantity) + delta;
      if (!Number.isInteger(next) || next < 1) return list;
      if (it.product_id && it.available !== undefined) {
        const other = list.filter((i) => i.product_id === it.product_id && i.key !== key).reduce((a, i) => a + Number(i.quantity), 0);
        if (next + other > it.available) {
          notify(t('items.notEnoughStock', { count: it.available - other }), 'error');
          return list;
        }
      }
      return list.map((i) => (i.key === key ? { ...i, quantity: String(next) } : i));
    });
  }

  function removeItem(key: number) {
    setItems((list) => list.filter((i) => i.key !== key));
    if (editingKey === key) {
      setEditingKey(null);
      setForm(emptyItem());
    }
  }

  const { data: silverAccount } = useAsync(
    () =>
      toSilverAccount && !editing
        ? api.get<{ data: { summary: SilverSummary } }>(`/wholesale/parties/${owner.id}/silver`).then((r) => r.data.summary)
        : Promise.resolve(null),
    [toSilverAccount, owner.id, editing],
  );

  /* ---- draft + save ---- */
  const draftInvoice: Invoice = useMemo(
    () => ({
      id: editing?.id ?? 0,
      invoiceNumber: editing?.invoiceNumber ?? '—',
      invoiceType: type,
      invoiceDate: billDateIso(billDate, editing?.invoiceDate),
      goldRatePerGram: rate?.goldRatePerGram ?? '0',
      silverRatePerGram: rate?.silverRatePerGram ?? '0',
      totalWeight: String(mgToNumber(totals.totalWeightMg)),
      goldAmount: String(paiseToNumber(totals.goldAmount)),
      makingCharges: String(paiseToNumber(totals.making)),
      subtotal: String(paiseToNumber(totals.subtotal)),
      itemDiscount: String(paiseToNumber(totals.itemDiscount)),
      overallDiscount: String(paiseToNumber(totals.overall)),
      discount: String(paiseToNumber(totals.discount)),
      gstRate: totals.gstRate,
      gstType,
      sellerGstin: sellerGstinValue || null,
      customerGstin: customerGstinValue || null,
      exchangeAmount: String(paiseToNumber(totals.exchange)),
      exchangeItems: exchanges.map((e, i) => ({
        item_name: exchangeName(e) || t('exchange.oldItem'),
        kind: e.kind,
        category: e.category || null,
        metal: e.metal,
        product_id: e.product_id,
        description: e.description.trim() || null,
        weight: e.weight || '0',
        less_weight: e.less_weight || '0',
        net_weight: String(mgToNumber(exchangeCalcs[i].netWeightMg)),
        touch: e.touch || '0',
        rate: e.rate || '0',
        amount: String(paiseToNumber(exchangeCalcs[i].amount)),
      })).filter((_, i) => exchanges[i].saved),
      gstAmount: String(paiseToNumber(totals.gst)),
      // Silver bill preview: its pure balance once saved.
      silverBill: silverBill
        ? {
            original_pure: String(pureToGrams(billPureUnits)),
            pure_credit: String(pureToGrams(billPureUnits - billOutstandingUnits)),
            pure_outstanding: String(pureToGrams(billOutstandingUnits)),
          }
        : null,
      // Silver bill preview: what comes in with it, and the party's balance before / after it.
      silverReturns: silverBill
        ? [
            ...exchanges
              .filter((e) => e.saved && e.kind === 'silver')
              .map((e, i) => ({
                id: -1 - i,
                receipt_number: null,
                entry_type: 'return' as const,
                entry_date: new Date().toISOString(),
                gross_weight: e.weight,
                touch: e.touch,
                pure_weight: String(pureToGrams(pureFromGross(e.weight, e.touch))),
                amount: String(paiseToNumber(calcExchange(e).amount)),
                silver_rate: e.rate,
                pieces: null,
                notes: null,
              })),
            ...splitPaise
              .map((amt, i) => ({ amt, i }))
              .filter(({ amt }) => amt > 0n)
              .map(({ amt, i }) => ({
                id: -100 - i,
                receipt_number: null,
                entry_type: 'cash' as const,
                entry_date: new Date().toISOString(),
                gross_weight: null,
                touch: null,
                pure_weight: String(pureToGrams(pureFromCash(paiseToString(amt), silverRate))),
                amount: String(paiseToNumber(amt)),
                silver_rate: silverRate,
                pieces: null,
                notes: null,
              })),
          ]
        : undefined,
      partyBalance:
        silverBill && silverAccount
          ? {
              old_pure: silverAccount.pure_outstanding,
              old_amount: silverAccount.amount_outstanding ?? '0',
              closing_pure: String(num(silverAccount.pure_outstanding) + pureToGrams(billOutstandingUnits)),
              closing_amount: String(num(silverAccount.amount_outstanding ?? 0) + paiseToNumber(totals.grandTotal - paidPaise)),
            }
          : null,
      grandTotal: String(paiseToNumber(totals.grandTotal)),
      amountPaid: String(paiseToNumber(paidPaise + balanceToSilver)),
      paymentStatus: paidPaise + balanceToSilver >= totals.grandTotal ? 'paid' : paidPaise > 0n ? 'partial' : 'unpaid',
      notes: notes || null,
      createdByName: null,
      customer:
        type === 'retail'
          ? { id: owner.id, name: owner.name, nameTa: owner.nameTa, nameHi: owner.nameHi, mobileNumber: owner.mobileNumber, email: owner.email }
          : null,
      party:
        type === 'wholesale'
          ? { id: owner.id, name: owner.name, mobileNumber: owner.mobileNumber, email: owner.email, address: owner.address ?? null, partyType: owner.partyType ?? 'party' }
          : null,
      items: items.map((it, i) => ({
        id: it.key,
        productId: it.product_id,
        productName: it.product_name,
        category: it.category,
        metal: it.metal,
        description: it.description || null,
        weight: it.weight,
        quantity: Number(it.quantity),
        goldRate: rateFor(it.metal),
        goldAmount: String(paiseToNumber(lineCalcs[i].goldAmount)),
        makingCharges: String(paiseToNumber(lineCalcs[i].making)),
        discount: String(paiseToNumber(lineCalcs[i].discount)),
        totalAmount: String(paiseToNumber(lineCalcs[i].total)),
        touch: silverBill ? it.touch || '100' : null,
        pureWeight: silverBill ? String(linePure[i]) : null,
      })),
      // The payment lines being entered, so the preview shows e.g. Cash ₹1,000 + GPay ₹520.
      payments: splits
        .map((s, i) => ({
          id: i + 1,
          amount: String(paiseToNumber(splitPaise[i])),
          paymentMethod: s.method,
          paymentDate: new Date().toISOString(),
          paymentReference: (s.method !== 'cash' && s.reference.trim()) || null,
          receivedByName: null,
        }))
        .filter((p) => Number(p.amount) > 0)
        // The unpaid balance, shown as moved to the silver account (as the saved bill will show it).
        .concat(
          balanceToSilver > 0n
            ? [
                {
                  id: splits.length + 1,
                  amount: String(paiseToNumber(balanceToSilver)),
                  paymentMethod: 'silver_account' as const,
                  paymentDate: new Date().toISOString(),
                  paymentReference: t('billSilver.carried'),
                  receivedByName: null,
                },
              ]
            : [],
        ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, totals, rate, notes, billDate, paidPaise, silverAccount, silverRate, balanceToSilver, silverBill, linePure, billPureUnits, billOutstandingUnits, splits, splitPaise, gstType, sellerGstinValue, customerGstinValue, exchanges, exchangeCalcs, owner, type, editing],
  );

  async function save() {
    if (!rate) return;
    setSaving(true);
    try {
      const fields = {
        // Percentages are converted to exact rupee amounts; the server stores and re-checks amounts.
        items: items.map((it, i) => ({
          product_id: it.product_id,
          product_name: it.product_name,
          category: it.category,
          metal: it.metal,
          description: it.description || null,
          weight: it.weight,
          quantity: Number(it.quantity),
          making_charges: it.making_charges || '0',
          discount: paiseToString(lineCalcs[i].discount),
          ...(silverBill ? { touch: it.touch || '100' } : {}),
          // A quantity lowered after scanning keeps only that many of the scanned pieces.
          ...(it.product_id && it.piece_barcodes?.length ? { piece_barcodes: it.piece_barcodes.slice(0, Number(it.quantity)) } : {}),
          ...(isOutside(it)
            ? {
                external_purchase_id: it.external_purchase_id ?? null,
                supplier_name: it.supplier_name?.trim() || undefined,
                purchase_date: it.purchase_date === undefined ? undefined : (dateInputToIso(it.purchase_date) ?? null),
              }
            : {}),
        })),
        overall_discount: paiseToString(totals.overall),
        gst_rate: gstType !== 'none' ? GST_RATE : '0',
        gst_type: gstType,
        seller_gstin: sellerGstinValue || null,
        customer_gstin: customerGstinValue || null,
        notes: notes || null,
        invoice_date: billDateIso(billDate, editing?.invoiceDate),
        exchange_items: exchanges.map((e) => ({
          kind: e.kind,
          // Stored in English so the saved bill reads the same in every language.
          item_name: e.kind === 'silver' ? 'Pure silver' : exchangeName(e),
          category: e.category || null,
          metal: e.metal,
          product_id: e.product_id,
          description: e.description.trim() || null,
          weight: e.weight,
          less_weight: e.less_weight || '0',
          touch: e.touch,
          rate: e.rate,
          ...(e.category === OTHERS ? { quantity: Number(e.quantity), purity: e.purity.trim() || null } : {}),
        })).filter((_, i) => exchanges[i].saved),
      };
      const paymentList = splits
        .map((s, i) => ({
          amount: paiseToString(splitPaise[i]),
          method: s.method,
          reference: (s.method !== 'cash' && s.reference.trim()) || null,
        }))
        .filter((_, i) => splitPaise[i] > 0n);
      const r = editing
        ? // Editing: the form holds what was paid, which replaces the recorded payments.
          await api.put<{ data: Invoice }>(`/invoices/${editing.id}`, { ...fields, payments: paymentList })
        : await api.post<{ data: Invoice }>(`/invoices/${type}`, {
            ...fields,
            [type === 'retail' ? 'customer_id' : 'party_id']: owner.id,
            gold_rate_id: rate.id,
            payments: paymentList,
          });
      setSaved(r.data);
      // Keep the ids the server gave "Others" lines and items, so "Edit bill" updates them instead of adding them again.
      setItems((list) => list.map((it, i) => (isOutside(it) ? { ...it, external_purchase_id: r.data.items[i]?.externalPurchaseId } : it)));
      setExchanges((list) =>
        list.filter((e) => e.saved).map((e, i) => (e.category === OTHERS ? { ...e, product_id: r.data.exchangeItems?.[i]?.product_id ?? null } : e)),
      );
      rememberSellerGstin(sellerGstinValue);
      notify(t(editing ? 'retail.invoiceUpdated' : 'retail.invoiceSaved', { number: r.data.invoiceNumber }));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'rate_changed') {
        await refreshRate();
        notify(t('rate.changed'), 'error');
      } else {
        notify(te(err), 'error');
      }
    } finally {
      setSaving(false);
    }
  }

  /** Live invoice preview shown beside the form while the bill is being built. */
  const livePreview = (
    <div className="no-print order-2 min-w-0 xl:sticky xl:top-20 xl:max-h-[calc(100vh-6rem)] xl:overflow-y-auto">
      <p className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted">
        <span className="relative flex h-2 w-2">
          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
        </span>
        {t('retail.livePreview')}
      </p>
      {/* Scaled slightly on wide screens so the whole invoice fits beside the form. */}
      <div className="xl:[zoom:0.72] 2xl:[zoom:0.85]">
        <InvoiceView invoice={draftInvoice} draft />
      </div>
    </div>
  );

  const steps = [ownerStepLabel, t('retail.steps.products'), t('retail.steps.discount'), t('retail.steps.bill')];
  const goToStep = (i: number) => {
    if (saved) return;
    if (i === 0) {
      if (!editing) onChangeOwner(); // the customer of a saved bill cannot be changed
    } else setStep(i);
  };

  /** Re-open a saved bill for changes (admin). */
  function editSaved() {
    if (!saved) return;
    setEditing(saved);
    setSaved(null);
    setStep(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ------------------------------------------------------------ render --- */

  if (saved) {
    return (
      <div>
        <Stepper steps={steps} current={4} />
        <div className="no-print mb-4 flex flex-wrap items-center gap-2">
          <PrintBillButton />
          <Button variant="secondary" icon={Download} onClick={() => downloadInvoicePdf(saved)}>
            {t('common.downloadPdf')}
          </Button>
          {isAdmin && (
            <Button variant="outline" icon={Pencil} onClick={editSaved}>
              {t('retail.editBill')}
            </Button>
          )}
          <Link to="/billing">
            <Button variant="outline" icon={History}>
              {t('retail.viewPrevious')}
            </Button>
          </Link>
          {/* Back to the first step (choose the customer / party). */}
          <Button variant="outline" icon={ArrowLeft} onClick={onNewBill} className="ml-auto">
            {t(type === 'retail' ? 'retail.backToRetail' : 'retail.backToWholesale')}
          </Button>
          <Button variant="ghost" icon={Plus} onClick={onNewBill}>
            {t('retail.newBill')}
          </Button>
        </div>
        <InvoiceView invoice={saved} />
      </div>
    );
  }

  return (
    <div>
      <Stepper steps={steps} current={step} onStepClick={goToStep} />

      <div className="no-print mb-4">{ownerCard}</div>

      {editing && (
        <div className="no-print mb-4">
          <Alert tone="warning" icon={Pencil}>
            {t('retail.editingNotice', { number: editing.invoiceNumber })}
          </Alert>
        </div>
      )}

      {!rate && (
        <div className="mb-4">
          <Alert tone="warning" icon={AlertTriangle}>
            {t('rate.notSetHint')}
          </Alert>
        </div>
      )}

      {step === 1 && (
        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[440px_minmax(0,1fr)]">
          {livePreview}
          <div className="order-1 space-y-5">
          <Card>
            <CardHeader
              title={editingKey ? t('items.updateProduct') : t('items.addProduct')}
              actions={
                items.length > 0 &&
                !editingKey && (
                  <Button
                    size="sm"
                    variant="outline"
                    icon={Pencil}
                    aria-expanded={items.length > 1 ? editMenu : undefined}
                    onClick={() => (items.length === 1 ? editItem(items[0]) : setEditMenu((o) => !o))}
                  >
                    {t('common.edit')}
                  </Button>
                )
              }
            />
            {/* Scan labels straight onto the bill (not while a line is open for editing). */}
            {type === 'retail' && !editingKey && (
              <div className="mb-4">
                <ScanInput anywhere label={t('scan.billLabel')} hint={t('scan.billHint')} onScan={scanItem} onRepeat={() => notify(t('scan.repeated'), 'info')} />
              </div>
            )}
            {/* More than one product on the bill: choose which one to edit. */}
            {editMenu && !editingKey && items.length > 1 && (
              <ul className="mb-4 divide-y divide-line rounded-xl border border-line">
                {items.map((it, i) => (
                  <li key={it.key}>
                    <button type="button" onClick={() => editItem(it)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink">{it.product_name}</span>
                        <span className="tabular block text-xs text-muted">
                          {Number(it.weight).toFixed(3)} g × {it.quantity}
                        </span>
                      </span>
                      <span className="tabular text-sm font-semibold text-ink">{formatMoney(paiseToNumber(lineCalcs[i].total))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label={t('items.category')}
                required
                value={form.category}
                onChange={(e) => {
                  setForm({ ...emptyItem(e.target.value as Category), making_charges: form.making_charges });
                  setFormErrors({});
                }}
                placeholder={t('items.selectCategory')}
                options={[...CATEGORIES, ...(retailBill ? [OTHERS] : [])].map((c) => ({ value: c, label: t(`categories.${c}`) }))}
                error={formErrors.category}
                wrapClassName="sm:col-span-2"
              />
              {/* Others: bought from another shop for this customer. The supplier is kept for tracking only. */}
              {outside && (
                <>
                  <Input
                    label={t('items.productName')}
                    required
                    value={form.product_name}
                    onChange={(e) => setField('product_name', e.target.value)}
                    error={formErrors.product_name}
                    maxLength={150}
                    wrapClassName="sm:col-span-2"
                  />
                  <Input
                    label={t('external.supplier')}
                    required
                    value={form.supplier_name ?? ''}
                    onChange={(e) => setField('supplier_name', e.target.value)}
                    error={formErrors.supplier_name}
                    hint={t('external.private')}
                    maxLength={150}
                  />
                  <Input
                    label={t('external.purchaseDate')}
                    type="date"
                    max={toYmd(new Date())}
                    value={form.purchase_date ?? ''}
                    onChange={(e) => setField('purchase_date', e.target.value)}
                    error={formErrors.purchase_date}
                    hint={t('others.dateHint')}
                  />
                </>
              )}
              {/* For Others, stock is only what came in through old item exchanges; hidden when there is none. */}
              {(form.category !== OTHERS || !!form.product_id || stock.length > 0) && (
              <Select
                label={t('items.fromStock')}
                hint={form.category === OTHERS ? t('others.fromStockHint') : retailBill ? undefined : t('items.fromStockHint')}
                required={retailBill && form.category !== OTHERS}
                error={formErrors.product}
                value={form.product_id ?? ''}
                onChange={(e) => pickStock(e.target.value)}
                disabled={!form.category}
                placeholder={t(retailBill && form.category !== OTHERS ? 'stock.selectProduct' : 'items.manualEntry')}
                options={[
                  ...stock.map((p) => ({
                    value: p.id,
                    label: byWeight(p)
                      ? `${p.productName} · ${t('items.gramsAvailable', { grams: Number(p.stockWeight).toFixed(3) })}`
                      : `${p.productName} · ${Number(p.weight).toFixed(3)} g · ${t('items.available', { count: p.quantity })}`,
                  })),
                  // A product already on a saved bill may now be out of stock; keep it selectable.
                  ...(form.product_id && !stock.some((p) => p.id === form.product_id)
                    ? [{ value: form.product_id, label: form.product_name }]
                    : []),
                ]}
                wrapClassName="sm:col-span-2"
              />
              )}
              <Select
                label={t('items.metal')}
                value={form.metal}
                disabled={!!form.product_id}
                onChange={(e) => setField('metal', e.target.value as Metal)}
                options={METALS.map((m) => ({ value: m, label: t(`metals.${m}`) }))}
              />
              <Input label={t('items.rate')} value={formatMoney(rateFor(form.metal))} readOnly disabled />
              <Input
                label={t('items.weight')}
                required
                type="number"
                inputMode="decimal"
                min="0"
                step="0.001"
                value={form.weight}
                readOnly={weightLocked}
                disabled={weightLocked}
                onChange={(e) => setField('weight', e.target.value)}
                error={formErrors.weight}
                hint={form.availableGrams !== undefined ? t('items.gramsAvailable', { grams: form.availableGrams.toFixed(3) }) : undefined}
              />
              {/* Shopkeeper / line member: purity of the line, for the bill's pure-silver balance. */}
              {toSilverAccount && form.metal === 'silver' && (
                <Input
                  label={t('silver.touch')}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="100"
                  step="0.01"
                  suffix="%"
                  value={form.touch}
                  onChange={(e) => setField('touch', e.target.value)}
                  error={formErrors.touch}
                  hint={
                    Number(form.weight) > 0 && Number(form.touch) > 0
                      ? `${t('silver.pureWeight')}: ${formatGrams(pureToGrams(pureFromGross(String(Number(form.weight) * Number(form.quantity || 1)), form.touch)))}`
                      : undefined
                  }
                />
              )}
              <Input
                label={t('items.quantity')}
                required
                type="number"
                inputMode="numeric"
                min="1"
                step="1"
                value={form.quantity}
                // Sold by weight: one line = the grams typed above.
                disabled={form.availableGrams !== undefined}
                onChange={(e) => setField('quantity', e.target.value)}
                error={formErrors.quantity}
                hint={form.available !== undefined ? t('items.available', { count: form.available }) : undefined}
              />
              <Input
                label={t('items.makingCharges')}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={form.making_charges}
                onChange={(e) => setField('making_charges', e.target.value)}
              />
              <Input
                label={t('items.discount')}
                type="number"
                inputMode="decimal"
                min="0"
                max={form.discount_mode === 'percent' ? 100 : undefined}
                step="0.01"
                placeholder="0"
                value={form.discount}
                onChange={(e) => setField('discount', e.target.value)}
                error={formErrors.discount}
                hint={
                  form.discount_mode === 'percent' && formCalc.discount > 0n
                    ? `= ${formatMoney(paiseToNumber(formCalc.discount))}`
                    : undefined
                }
                suffix={<DiscountToggle value={form.discount_mode} onChange={(m) => setField('discount_mode', m)} />}
              />
            </div>
            <div className="tabular mt-4 grid grid-cols-3 gap-2 rounded-xl bg-surface-2/70 p-3 text-center text-xs">
              <div>
                <p className="text-muted">{t('items.goldAmount')}</p>
                <p className="mt-0.5 font-semibold text-ink">{formatMoney(paiseToNumber(formCalc.goldAmount))}</p>
              </div>
              <div>
                <p className="text-muted">{t('items.subtotal')}</p>
                <p className="mt-0.5 font-semibold text-ink">{formatMoney(paiseToNumber(formCalc.subtotal))}</p>
              </div>
              <div>
                <p className="text-muted">{t('items.itemTotal')}</p>
                <p className={cx('mt-0.5 font-semibold', formCalc.total < 0n ? 'text-red-600' : 'text-gold-700 dark:text-gold-300')}>
                  {formatMoney(paiseToNumber(formCalc.total))}
                </p>
              </div>
            </div>
            <div className="mt-4 flex gap-2">
              <Button icon={editingKey ? Check : Plus} onClick={submitItem} disabled={!rate} className="flex-1">
                {editingKey ? t('items.updateProduct') : t('items.addProduct')}
              </Button>
              {editingKey && (
                <Button
                  variant="outline"
                  icon={X}
                  onClick={() => {
                    setEditingKey(null);
                    setForm(emptyItem());
                  }}
                >
                  {t('common.cancel')}
                </Button>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title={t('items.title')} subtitle={`${items.length} · ${formatWeight(mgToNumber(totals.totalWeightMg))}`} />
            {items.length === 0 ? (
              <p className="rounded-xl border border-dashed border-line py-10 text-center text-sm text-muted">{t('items.noItems')}</p>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {items.map((it, i) => (
                  <li key={it.key} className={cx('flex items-center gap-3 px-3 py-2.5', editingKey === it.key && 'bg-gold-50 dark:bg-gold-900/20')}>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink">{it.product_name}</p>
                      <p className="tabular text-xs text-muted">
                        {t(`metals.${it.metal}`)} · {Number(it.weight).toFixed(3)} g × {it.quantity}
                        {silverBill && ` · ${Number(it.touch || 100)}% = ${formatGrams(linePure[i])} ${t('silver.pure')}`}
                      </p>
                    </div>
                    {/* Quantity stepper (not for lines sold by weight, which are always 1). */}
                    {it.availableGrams === undefined && (
                      <div className="flex items-center rounded-lg border border-line" role="group" aria-label={t('items.quantity')}>
                        <button
                          type="button"
                          onClick={() => changeQty(it.key, -1)}
                          disabled={Number(it.quantity) <= 1 || editingKey === it.key}
                          className="rounded-l-lg p-1.5 text-muted hover:bg-surface-2 hover:text-ink disabled:opacity-40"
                          aria-label="−"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="tabular min-w-7 text-center text-sm font-semibold text-ink">{it.quantity}</span>
                        <button
                          type="button"
                          onClick={() => changeQty(it.key, 1)}
                          disabled={editingKey === it.key}
                          className="rounded-r-lg p-1.5 text-muted hover:bg-surface-2 hover:text-ink disabled:opacity-40"
                          aria-label="+"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    <span className="tabular text-sm font-semibold text-ink">{formatMoney(paiseToNumber(lineCalcs[i].total))}</span>
                    <div className="flex gap-0.5">
                      <button onClick={() => removeItem(it.key)} className="rounded-md p-1.5 text-muted hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20" aria-label={t('common.remove')}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted">
                {t('totals.grandTotal')}: <span className="tabular text-lg font-semibold text-ink">{formatMoney(paiseToNumber(totals.subtotal - totals.itemDiscount))}</span>
              </p>
              <div className="flex gap-2">
                {!editing && (
                  <Button variant="outline" icon={ArrowLeft} onClick={onChangeOwner}>
                    {t('common.back')}
                  </Button>
                )}
                <Button onClick={() => setStep(2)} disabled={items.length === 0 || !!editingKey}>
                  {t('common.next')} <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </Card>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[440px_minmax(0,1fr)]">
          {livePreview}
          <div className="order-1 space-y-5">
          <Card>
            <CardHeader title={t('totals.summary')} />
            <TotalsSummary totals={totals} />
            <div className="mt-4 grid gap-4">
              {overallError && <p className="text-sm text-red-600 dark:text-red-400">{overallError}</p>}
              <GstBox
                gstType={gstType}
                onGstType={setGstType}
                gst={totals.gst}
                gstins={[
                  { label: t('totals.sellerGstin'), on: sellerGstinOn, onToggle: setSellerGstinOn, value: sellerGstin, onChange: setSellerGstin, error: sellerGstinError },
                  {
                    label: t('totals.customerGstin'),
                    on: customerGstinOn,
                    onToggle: setCustomerGstinOn,
                    value: customerGstin,
                    onChange: setCustomerGstin,
                    error: customerGstinError,
                    hint: stateMismatch ? t(stateMismatch) : undefined,
                  },
                ]}
              />

              {/* Bill date: today by default; change it when the customer asks for another (e.g. a future) date. */}
              <div className="rounded-xl border border-line p-3">
                <Input
                  label={t('invoice.billDate')}
                  type="date"
                  value={billDate}
                  min={editing && billDate < minBillDate() ? billDate : minBillDate()}
                  max={toYmd(new Date())}
                  onChange={(e) => setBillDate(clampBillDate(e.target.value, editing ? toYmd(new Date(editing.invoiceDate)) : undefined))}
                  hint={t('invoice.dateRange')}
                />
              </div>
            </div>
          </Card>

          {/* Old items the customer hands in; their value is taken off the new bill. */}
          <Card>
            <CardHeader
              title={t(type === 'wholesale' ? 'exchange.silverTitle' : 'exchange.title')}
            />
            <div className="space-y-3">
              {exchanges.map((e, i) => {
                const calc = exchangeCalcs[i];
                const errs = exchangeErrors[e.key] ?? {};
                // Flag a field once something is typed in it, or after Save was pressed.
                const err = (field: keyof DraftExchange) => (e[field] || e.tried ? (errs[field] ?? null) : null);
                const list = e.category ? (exchangeStock[e.category] ?? []) : [];

                // Saved: a one-line summary with edit / remove, like the product list.
                if (e.saved) {
                  return (
                    <div key={e.key} className="flex items-center gap-3 rounded-xl border border-line p-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">{exchangeName(e)}</p>
                        <p className="tabular text-xs text-muted">
                          {e.kind === 'silver'
                            ? // gross × touch = pure, × rate = value
                              `${formatGrams(e.weight)} × ${Number(e.touch)}% = ${formatGrams(pureToGrams(pureFromGross(e.weight, e.touch)))} × ${formatMoney(Number(e.rate))}/g`
                            : `${t(`metals.${e.metal}`)}${e.category === OTHERS && e.purity.trim() ? ` · ${e.purity.trim()}` : ''} · ${mgToNumber(calc.netWeightMg).toFixed(3)} g × ${Number(e.touch)}% × ${formatMoney(Number(e.rate))}`}
                        </p>
                      </div>
                      <span className="tabular text-sm font-semibold text-ink">− {formatMoney(paiseToNumber(calc.amount))}</span>
                      <div className="flex gap-0.5">
                        <button
                          type="button"
                          onClick={() => updateExchange(e.key, { saved: false })}
                          className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink"
                          aria-label={t('common.edit')}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeExchange(e.key)}
                          className="rounded-md p-1.5 text-muted hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20"
                          aria-label={t('common.remove')}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                }

                // Pure silver given in exchange: gross × touch ÷ 100 = pure; pure × rate = value off the bill.
                if (e.kind === 'silver') {
                  const pureG = pureToGrams(pureFromGross(e.weight, e.touch));
                  return (
                    <div key={e.key} className="space-y-3 rounded-xl border border-line p-3">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-semibold text-ink">{t('exchange.pureSilver')}</p>
                        <button
                          type="button"
                          onClick={() => removeExchange(e.key)}
                          className="rounded-lg p-2 text-muted hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-900/30"
                          aria-label={t('common.remove')}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <Input
                          label={t('silver.grossWeight')}
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.001"
                          suffix="g"
                          value={e.weight}
                          onChange={(ev) => updateExchange(e.key, { weight: ev.target.value })}
                          error={err('weight')}
                        />
                        <Input
                          label={t('silver.touch')}
                          type="number"
                          inputMode="decimal"
                          min="0"
                          max="100"
                          step="0.01"
                          suffix="%"
                          value={e.touch}
                          onChange={(ev) => updateExchange(e.key, { touch: ev.target.value })}
                          error={err('touch')}
                        />
                        <Input
                          label={t('silver.rate')}
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.01"
                          value={e.rate}
                          onChange={(ev) => updateExchange(e.key, { rate: ev.target.value })}
                          error={err('rate')}
                        />
                      </div>
                      <div className="tabular space-y-1 rounded-lg bg-surface-2/70 px-3 py-2.5 text-sm">
                        <div className="flex justify-between gap-3">
                          <span className="text-muted">{t('silver.physicalWeight')}</span>
                          <span className="text-ink">{e.weight ? `${formatGrams(e.weight)} (${formatKg(e.weight)})` : '—'}</span>
                        </div>
                        <div className="flex justify-between gap-3">
                          <span className="text-muted">{t('silver.working')}</span>
                          <span className="text-ink">{e.weight && e.touch ? `${formatGrams(e.weight)} × ${Number(e.touch)} ÷ 100` : '—'}</span>
                        </div>
                        <div className="flex justify-between gap-3 font-medium">
                          <span className="text-ink">{t('silver.pureWeight')}</span>
                          <span className="text-ink">{`${formatGrams(pureG)} · ${formatKg(pureG)}`}</span>
                        </div>
                        <div className="flex justify-between gap-3">
                          <span className="text-muted">{t('silver.working')}</span>
                          <span className="text-ink">{pureG > 0 && e.rate ? `${formatGrams(pureG)} × ${formatMoney(Number(e.rate))}/g` : '—'}</span>
                        </div>
                        <div className="flex justify-between gap-3 border-t border-line pt-1 font-semibold">
                          <span className="text-ink">{t('exchange.valueOff')}</span>
                          <span className="text-gold-700 dark:text-gold-300">{calc.amount > 0n ? formatMoney(paiseToNumber(calc.amount)) : '—'}</span>
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <Button icon={Check} onClick={() => saveExchange(e.key)}>
                          {t('common.save')}
                        </Button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={e.key} className="space-y-3 rounded-xl border border-line p-3">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-semibold text-ink">
                        {t('exchange.oldItem')} {i + 1}
                      </p>
                      <button
                        type="button"
                        onClick={() => removeExchange(e.key)}
                        className="rounded-lg p-2 text-muted hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-900/30"
                        aria-label={t('common.remove')}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Select
                        label={t('items.category')}
                        required
                        value={e.category}
                        onChange={(ev) =>
                          updateExchange(e.key, { category: ev.target.value as Category, product_id: null, item_name: '' })
                        }
                        placeholder={t('items.selectCategory')}
                        options={[...CATEGORIES, OTHERS].map((c) => ({ value: c, label: t(`categories.${c}`) }))}
                        error={e.tried ? (errs.category ?? null) : null}
                        wrapClassName="sm:col-span-2"
                      />
                      {/* Others: jewellery from another shop. Its name is typed; on save it joins Products under Others. */}
                      {e.category === OTHERS ? (
                        <>
                          <Input
                            label={t('items.productName')}
                            required
                            value={e.item_name}
                            onChange={(ev) => updateExchange(e.key, { item_name: ev.target.value })}
                            error={e.tried ? (errs.item_name ?? null) : null}
                            hint={t('others.exchangeHint')}
                            maxLength={150}
                            wrapClassName="sm:col-span-2"
                          />
                          <Input
                            label={t('others.pieces')}
                            required
                            type="number"
                            inputMode="numeric"
                            min="1"
                            step="1"
                            value={e.quantity}
                            onChange={(ev) => updateExchange(e.key, { quantity: ev.target.value })}
                            error={errs.quantity ?? null}
                            hint={t('others.piecesHint')}
                          />
                          <Input
                            label={t('others.purity')}
                            value={e.purity}
                            onChange={(ev) => updateExchange(e.key, { purity: ev.target.value })}
                            hint={t('others.purityHint')}
                            maxLength={20}
                          />
                        </>
                      ) : (
                      /* Picking a product fills in its name, metal and weight (the weight can still be changed). */
                      <Select
                        label={t('items.fromStock')}
                        value={e.product_id ?? ''}
                        disabled={!e.category}
                        placeholder={t('items.manualEntry')}
                        onChange={(ev) => {
                          const p = list.find((s) => s.id === Number(ev.target.value));
                          updateExchange(
                            e.key,
                            p
                              ? {
                                  product_id: p.id,
                                  item_name: p.productName,
                                  metal: p.metal,
                                  weight: Number(p.weight) > 0 ? String(Number(p.weight)) : e.weight,
                                }
                              : { product_id: null, item_name: '' },
                          );
                        }}
                        options={[
                          ...list.map((p) => ({
                            value: p.id,
                            label: byWeight(p)
                              ? `${p.productName} · ${t('products.soldBy_gram')}`
                              : `${p.productName} · ${Number(p.weight).toFixed(3)} g · ${t('items.available', { count: p.quantity })}`,
                          })),
                          // A product on a saved bill may since have been removed; keep it selectable.
                          ...(e.product_id && !list.some((p) => p.id === e.product_id) ? [{ value: e.product_id, label: e.item_name }] : []),
                        ]}
                        wrapClassName="sm:col-span-2"
                      />
                      )}
                      <Select
                        label={t('items.metal')}
                        value={e.metal}
                        disabled={!!e.product_id && e.category !== OTHERS}
                        onChange={(ev) => updateExchange(e.key, { metal: ev.target.value as Metal })}
                        options={METALS.map((m) => ({ value: m, label: t(`metals.${m}`) }))}
                        wrapClassName="sm:col-span-2"
                      />
                    </div>

                    {/* Weight − less weight = net weight */}
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
                      <Input
                        label={t('exchange.weight')}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.001"
                        value={e.weight}
                        onChange={(ev) => updateExchange(e.key, { weight: ev.target.value })}
                        error={err('weight')}
                      />
                      <span className="pb-2.5 text-lg font-semibold text-muted">−</span>
                      <Input
                        label={t('exchange.lessWeight')}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.001"
                        placeholder="0"
                        value={e.less_weight}
                        onChange={(ev) => updateExchange(e.key, { less_weight: ev.target.value })}
                        error={err('less_weight')}
                      />
                      <span className="pb-2.5 text-lg font-semibold text-muted">=</span>
                      <Input
                        label={t('exchange.netWeight')}
                        readOnly
                        tabIndex={-1}
                        value={calc.netWeightMg > 0n ? mgToNumber(calc.netWeightMg).toFixed(3) : ''}
                        placeholder="0.000"
                      />
                    </div>

                    {/* Net weight × touch % × rate ÷ 100 = value */}
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
                      <Input
                        label={t('exchange.touch')}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        max="100"
                        step="0.01"
                        placeholder="92.5"
                        suffix="%"
                        value={e.touch}
                        onChange={(ev) => updateExchange(e.key, { touch: ev.target.value })}
                        error={err('touch')}
                      />
                      <span className="pb-2.5 text-lg font-semibold text-muted">×</span>
                      <Input
                        label={t('exchange.rate')}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.01"
                        value={e.rate}
                        onChange={(ev) => updateExchange(e.key, { rate: ev.target.value })}
                        error={err('rate')}
                      />
                      <span className="pb-2.5 text-lg font-semibold text-muted">=</span>
                      <Input
                        label={t('exchange.value')}
                        readOnly
                        tabIndex={-1}
                        value={calc.amount > 0n ? paiseToNumber(calc.amount).toFixed(2) : ''}
                        placeholder="0.00"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-muted">{t('exchange.formula')}</p>
                      <Button icon={Check} onClick={() => saveExchange(e.key)}>
                        {t('common.save')}
                      </Button>
                    </div>
                  </div>
                );
              })}

              {/* Retail takes old items in exchange; wholesale customers pay part of a bill in pure silver. */}
              {type === 'wholesale' ? (
                <Button variant="outline" icon={Plus} onClick={() => addExchange('silver')}>
                  {t('exchange.addSilver')}
                </Button>
              ) : (
                <Button variant="outline" icon={Plus} onClick={() => addExchange('item')}>
                  {t('exchange.add')}
                </Button>
              )}

              {totals.exchange > 0n && (
                <div className="tabular space-y-1 rounded-lg bg-surface-2/70 px-3 py-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted">{t('exchange.newItems')}</span>
                    <span className="text-ink">{formatMoney(paiseToNumber(totals.billTotal))}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted">{t('exchange.oldItems')}</span>
                    <span className="text-ink">− {formatMoney(paiseToNumber(totals.exchange))}</span>
                  </div>
                  <div className="flex justify-between border-t border-line pt-1 font-semibold">
                    <span className="text-ink">{t('exchange.finalAmount')}</span>
                    <span className="text-gold-700 dark:text-gold-300">{formatMoney(paiseToNumber(totals.grandTotal))}</span>
                  </div>
                </div>
              )}
              {exchangeError && <p className="text-sm text-rose-600">{exchangeError}</p>}
            </div>
          </Card>

          <Card>
            <CardHeader title={t('payment.title')} />
            <div className="grid gap-3">
              {/* Silver bills take whatever is paid now (optional); the rest stays on the bill's pure balance. */}
              <div className={cx('grid grid-cols-2 gap-2', silverBill && 'hidden')} role="radiogroup" aria-label={t('payment.status')}>
                {(['full', 'partial'] as PayMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={payMode === m}
                    onClick={() => setPayMode(m)}
                    className={cx(
                      'rounded-lg border px-3 py-2.5 text-sm font-medium transition-colors',
                      payMode === m ? 'border-gold-400 bg-gold-50 text-gold-900 dark:bg-gold-900/30 dark:text-gold-100' : 'border-line text-muted hover:text-ink',
                    )}
                  >
                    {t(m === 'full' ? 'payment.payFull' : 'payment.payPartial')}
                  </button>
                ))}
              </div>
              <div className="space-y-2">
                {splits.map((s, i) => {
                  const isLast = i === splits.length - 1;
                  // On a full payment the last line is filled with the amount still due until staff change it.
                  const autoFilled = isLast && payMode === 'full' && !s.edited;
                  return (
                    <div key={s.key} className="rounded-lg border border-line p-3">
                      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                        <Select
                          label={t('payment.method')}
                          value={s.method}
                          onChange={(e) => {
                            const method = e.target.value as PaymentMethod;
                            updateSplit(s.key, method === 'cash' ? { method, reference: '' } : { method });
                          }}
                          options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(`paymentMethods.${m}`) }))}
                        />
                        <Input
                          label={t('payment.amount')}
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.01"
                          placeholder="0"
                          value={autoFilled ? String(paiseToNumber(remainderPaise)) : s.amount}
                          onChange={(e) => updateSplit(s.key, { amount: e.target.value, edited: true })}
                        />
                        <div className="flex gap-1">
                          {isLast && (
                            <Button
                              icon={Plus}
                              onClick={addSplit}
                              disabled={splitPaise[i] <= 0n || splitSum >= totals.grandTotal || splits.length >= PAYMENT_METHODS.length}
                            >
                              {t('common.add')}
                            </Button>
                          )}
                          {splits.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeSplit(s.key)}
                              className="rounded-lg p-2.5 text-muted hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-900/30"
                              aria-label={t('common.remove')}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                      {/* Reference (UPI / card / cheque no.) is only asked for when it applies. */}
                      {s.method !== 'cash' && (
                        <Input
                          wrapClassName="mt-2"
                          label={t('payment.reference')}
                          value={s.reference}
                          onChange={(e) => updateSplit(s.key, { reference: e.target.value })}
                          maxLength={120}
                        />
                      )}
                    </div>
                  );
                })}
                <div className="tabular flex flex-wrap justify-between gap-2 rounded-lg bg-surface-2/70 px-3 py-2 text-sm">
                  <span className="text-muted">
                    {t('payment.received')}: <span className="font-semibold text-ink">{formatMoney(paiseToNumber(splitSum))}</span>
                  </span>
                  {/* Balance due is shown on wholesale bills (and while a full payment is still short). */}
                  {shortBy > 0n && (type === 'wholesale' || payMode === 'full') && (
                    <span className="text-muted">
                      {t('payment.balance')}: <span className="font-semibold text-ink">{formatMoney(paiseToNumber(shortBy))}</span>
                    </span>
                  )}
                </div>
                {payError && <p className="text-sm text-rose-600">{payError}</p>}
                {/*
                  Silver bill, kept simple for the counter: one short list in grams only.
                  Previous Balance + Current bill − silver given − paid now = Current balance.
                */}
                {silverBill &&
                  (() => {
                    const prev = silverAccount ? num(silverAccount.pure_outstanding) : 0;
                    const current = prev + pureToGrams(billOutstandingUnits);
                    const line = (label: string, value: string, cls = 'text-ink') => (
                      <div className="flex items-baseline justify-between gap-3 py-1.5">
                        <span className="text-muted">{label}</span>
                        <span className={`tabular font-medium ${cls}`}>{value}</span>
                      </div>
                    );
                    return (
                      <div className="rounded-xl border-2 border-gold-300 bg-gold-50/60 px-4 py-3 text-base dark:border-gold-800 dark:bg-gold-900/20">
                        <p className="mb-1 text-lg font-semibold text-ink">{t('billSilver.title')}</p>
                        <div className="divide-y divide-line">
                          {silverAccount && line(t('billSilver.previousBalance'), formatGramsExact(prev), prev > 0 ? 'text-red-600 dark:text-red-400' : 'text-ink')}
                          {line(t('billSilver.thisBill'), `+ ${formatGramsExact(pureToGrams(billPureUnits))}`)}
                          {exchangePureUnits > 0n && line(t('billSilver.exchangePure'), `− ${formatGramsExact(pureToGrams(exchangePureUnits))}`, 'text-emerald-700 dark:text-emerald-400')}
                          {paidPureUnits > 0n &&
                            line(`${t('billSilver.paidNow')} (${formatMoney(paiseToNumber(splitSum))})`, `− ${formatGramsExact(pureToGrams(paidPureUnits))}`, 'text-emerald-700 dark:text-emerald-400')}
                        </div>
                        <div className="mt-2 flex items-baseline justify-between gap-3 rounded-lg bg-surface px-3 py-2.5">
                          <span className="text-lg font-semibold text-ink">{t('billSilver.currentBalance')}</span>
                          <span className={`tabular text-2xl font-bold ${current > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                            {formatGramsExact(current)}
                          </span>
                        </div>
                        {silverBillError && <p className="mt-2 text-sm text-rose-600">{silverBillError}</p>}
                      </div>
                    );
                  })()}
              </div>
              <Textarea label={t('common.notes')} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" icon={ArrowLeft} onClick={() => setStep(1)}>
                {t('common.back')}
              </Button>
              <Button onClick={() => setStep(3)} disabled={!!overallError || !!payError || !!gstError || !!exchangeError || !!silverBillError}>
                {t('common.next')} <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </Card>
          </div>
        </div>
      )}

      {step === 3 && (
        <div>
          <div className="no-print mb-4">
            <Alert>{t('retail.reviewHint')}</Alert>
          </div>
          <div className="no-print mb-4 flex flex-wrap gap-2">
            <Button variant="outline" icon={ArrowLeft} onClick={() => setStep(2)}>
              {t('common.back')}
            </Button>
            <Button icon={Save} onClick={save} loading={saving} disabled={!rate || !!overallError || !!payError || !!gstError || !!exchangeError || !!silverBillError || items.length === 0}>
              {saving ? t('retail.savingInvoice') : editing ? t('retail.saveChanges') : t('retail.saveInvoice')}
            </Button>
            <Button variant="ghost" icon={Printer} disabled title={t('retail.saveInvoice')}>
              {t('common.print')}
            </Button>
            <Button variant="ghost" icon={Download} disabled title={t('retail.saveInvoice')}>
              {t('common.downloadPdf')}
            </Button>
            <Button variant="outline" icon={Pencil} onClick={() => setStep(1)}>
              {t('retail.editBill')}
            </Button>
          </div>
          <InvoiceView invoice={draftInvoice} draft />
        </div>
      )}
    </div>
  );
}

/** "Total Discount (5%)" from exact paise amounts. */
function pctLabel(label: string, part: bigint, whole: bigint) {
  const pct = formatPercent(paiseToNumber(part), paiseToNumber(whole));
  return pct ? `${label} (${pct})` : label;
}

export function TotalsSummary({ totals }: { totals: BillTotals }) {
  const { t } = useI18n();
  const row = (label: string, value: string, cls = '') => (
    <div className={cx('flex justify-between py-1.5 text-sm', cls)}>
      <span className="text-muted">{label}</span>
      <span className="tabular font-medium text-ink">{value}</span>
    </div>
  );
  return (
    <div className="divide-y divide-line">
      {row(t('totals.totalWeight'), formatWeight(mgToNumber(totals.totalWeightMg)))}
      {row(t('totals.goldAmount'), formatMoney(paiseToNumber(totals.goldAmount)))}
      {row(t('totals.makingCharges'), formatMoney(paiseToNumber(totals.making)))}
      {row(pctLabel(t('totals.itemDiscount'), totals.itemDiscount, totals.subtotal), `− ${formatMoney(paiseToNumber(totals.itemDiscount))}`)}
      {totals.overall > 0n && (
        <>
          {row(pctLabel(t('totals.overallDiscountShort'), totals.overall, totals.subtotal - totals.itemDiscount), `− ${formatMoney(paiseToNumber(totals.overall))}`)}
          {row(pctLabel(t('totals.totalDiscount'), totals.discount, totals.subtotal), `− ${formatMoney(paiseToNumber(totals.discount))}`)}
        </>
      )}
      {totals.gst > 0n && (
        <>
          {row(t('totals.taxable'), formatMoney(paiseToNumber(totals.taxable)))}
          {row(`${t('totals.gst')} (${Number(totals.gstRate)}%)`, `+ ${formatMoney(paiseToNumber(totals.gst))}`)}
        </>
      )}
      {totals.exchange > 0n && (
        <>
          {row(t('exchange.newItems'), formatMoney(paiseToNumber(totals.billTotal)))}
          {row(t('exchange.oldItems'), `− ${formatMoney(paiseToNumber(totals.exchange))}`)}
        </>
      )}
      <div className="flex items-baseline justify-between pt-3">
        <span className="font-semibold text-ink">{t('totals.grandTotal')}</span>
        <span className={cx('tabular text-2xl font-semibold', totals.grandTotal < 0n ? 'text-red-600' : 'text-gold-700 dark:text-gold-300')}>
          {formatMoney(paiseToNumber(totals.grandTotal))}
        </span>
      </div>
    </div>
  );
}
