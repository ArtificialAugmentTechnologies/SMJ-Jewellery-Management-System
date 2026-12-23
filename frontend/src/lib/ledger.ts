/**
 * Wholesale bill as an estimate-style ledger (shared by the screen and the PDF):
 * every line and everything received carries its pure silver (g) and amount (₹), and the
 * totals give the bill total, old balance and bill closing in the same two columns.
 * Signs: positive = owed by the party, negative = received from / owed to the party.
 */
import { num } from './format';
import { gstTypeOf, type Invoice, type Purchase } from './types';

export type LedgerLineKind = 'item' | 'silver' | 'cash' | 'product' | 'payment';

export interface LedgerRow {
  key: string;
  kind: LedgerLineKind;
  /** Product name (items), payment method (payments); empty for received silver / cash / products. */
  name: string;
  sub?: string | null;
  weight?: string | null;
  qty?: number | null;
  touch?: string | null;
  pure: number | null;
  amount: number | null;
  category?: string;
  metal?: string;
}

export type LedgerTotalKind = 'discount' | 'gst' | 'igst' | 'billTotal' | 'received' | 'old' | 'closing' | 'balance';

export interface LedgerSum {
  kind: LedgerTotalKind;
  pure?: number | null;
  amount?: number | null;
  /** For gst / igst: the rate. */
  rate?: number;
}

export function wholesaleLedger(inv: Invoice) {
  const lines: LedgerRow[] = inv.items.map((it, i) => ({
    key: `i${it.id ?? i}`,
    kind: 'item',
    name: it.productName,
    sub: it.description,
    category: it.category,
    metal: it.metal,
    weight: it.weight,
    qty: it.quantity,
    touch: it.touch,
    pure: it.pureWeight != null ? num(it.pureWeight) : null,
    amount: num(it.totalAmount),
  }));

  const received: LedgerRow[] = inv.silverBill
    ? (inv.silverReturns ?? []).map((r) => ({
        key: `r${r.id}`,
        kind: r.entry_type === 'cash' ? 'cash' : r.entry_type === 'return' ? 'silver' : 'product',
        name: r.product_name ?? '',
        sub: r.receipt_number,
        weight: r.gross_weight,
        qty: r.pieces,
        touch: r.touch,
        pure: -num(r.pure_weight),
        amount: r.amount != null ? -num(r.amount) : null,
      }))
    : [
        ...(inv.exchangeItems ?? [])
          .filter((e) => e.kind === 'silver')
          .map((e, i): LedgerRow => ({
            key: `e${i}`,
            kind: 'silver',
            name: '',
            weight: e.net_weight,
            touch: e.touch,
            pure: -(num(e.net_weight) * num(e.touch)) / 100,
            amount: -num(e.amount),
          })),
        ...inv.payments
          .filter((p) => p.paymentMethod !== 'silver_account')
          .map((p): LedgerRow => ({ key: `p${p.id}`, kind: 'payment', name: p.paymentMethod, sub: p.paymentReference, pure: null, amount: -num(p.amount) })),
      ];

  const hasPure = lines.some((l) => l.pure != null);
  const billPure = hasPure ? lines.reduce((a, l) => a + (l.pure ?? 0), 0) : null;
  const billAmount = num(inv.grandTotal) + num(inv.exchangeAmount);
  const inPure = received.some((r) => r.pure != null) ? received.reduce((a, r) => a + (r.pure ?? 0), 0) : null;
  const inAmount = received.reduce((a, r) => a + (r.amount ?? 0), 0);

  const totals: LedgerSum[] = [];
  if (num(inv.overallDiscount) > 0) totals.push({ kind: 'discount', amount: -num(inv.overallDiscount) });
  if (num(inv.gstAmount) > 0) totals.push({ kind: gstTypeOf(inv) === 'igst' ? 'igst' : 'gst', amount: num(inv.gstAmount), rate: num(inv.gstRate) });
  totals.push({ kind: 'billTotal', pure: billPure, amount: billAmount });
  if (received.length) totals.push({ kind: 'received', pure: inPure, amount: inAmount });

  const pb = inv.partyBalance;
  /** Signed final balance: > 0 the party has to give, < 0 the shop has to give. */
  let side: number;
  if (pb) {
    totals.push({ kind: 'old', pure: num(pb.old_pure), amount: num(pb.old_amount) });
    totals.push({ kind: 'closing', pure: num(pb.closing_pure), amount: num(pb.closing_amount) });
    side = isSettled(num(pb.closing_pure)) ? num(pb.closing_amount) : num(pb.closing_pure);
  } else {
    const balPure = billPure != null ? billPure + (inPure ?? 0) : null;
    const balAmount = billAmount + inAmount;
    totals.push({ kind: 'balance', pure: balPure, amount: balAmount });
    side = balPure != null && !isSettled(balPure) ? balPure : balAmount;
  }
  return { rows: [...lines, ...received], totals, side };
}

/** Rounds away float dust so "settled" is detected (0.5 mg / half a paisa). */
export const isSettled = (v: number) => Math.abs(v) < 0.0005;

/** Who has to give on a purchase bill: > 0 the shop, < 0 the supplier. Pure decides; once it is settled, the rupees (GST) do. */
export const purchaseSide = (p: Pick<Purchase, 'balance_pure' | 'balance_amount'>) =>
  isSettled(num(p.balance_pure)) ? num(p.balance_amount) : num(p.balance_pure);

/**
 * Purchase bill lines with signed pure and amount: bought items add (pure 1), returned metal and cash
 * take off (pure 2). Amounts are the pure silver valued at the bill's rate (cash is its own amount).
 */
export function purchaseLedger(p: Purchase) {
  const rate = num(p.silver_rate);
  const rows = p.lines.map((l) => {
    const pure = num(l.pure_weight);
    const sign = l.line_type === 'item' ? 1 : -1;
    return {
      key: l.id,
      kind: l.line_type,
      name: l.item_name,
      weight: l.weight,
      touch: l.touch,
      pure: sign * pure,
      amount: sign * (l.line_type === 'cash' ? num(l.amount) : Math.round(pure * rate * 100) / 100),
    };
  });
  const sum = (f: (r: (typeof rows)[number]) => boolean, k: 'pure' | 'amount') =>
    Math.abs(rows.filter(f).reduce((a, r) => a + r[k], 0));
  const gst = num(p.gst_amount);
  const amountIn = sum((r) => r.kind === 'item', 'amount');
  return {
    rows,
    pureIn: num(p.pure_in),
    pureOut: num(p.pure_out),
    amountIn,
    /** GST is in rupees only (the pure balance is unchanged), as on wholesale bills. */
    gst,
    igst: p.gst_type === 'igst',
    billTotal: amountIn + gst,
    side: purchaseSide(p),
    amountOut: sum((r) => r.kind !== 'item', 'amount'),
  };
}
