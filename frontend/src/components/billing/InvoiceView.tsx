import { useI18n } from '../../i18n';
import { formatDateTime, formatMoney, formatPercent, formatWeight, num } from '../../lib/format';
import { localName } from '../../lib/transliterate';
import { useStoreDetails } from '../../lib/store';
import { gstTypeOf, type Invoice } from '../../lib/types';
import { PaymentBadge } from '../badges';
import { Logo } from '../layout/AppLayout';
import { cx } from '../ui';
import { LedgerTable, SideTag, type LedgerLine, type LedgerTotal } from './Ledger';
import ThermalReceipt from './ThermalReceipt';
import { usePrintPrefs } from '../../lib/print';
import { wholesaleLedger, type LedgerSum } from '../../lib/ledger';

/** Printable invoice. Rendered on screen and printed via window.print(). */
export default function InvoiceView({ invoice, draft = false }: { invoice: Invoice; draft?: boolean }) {
  const { t, lang } = useI18n();
  const STORE = useStoreDetails();
  const owner = invoice.customer ?? invoice.party;
  // A child bill that only brings products back is printed as a separate Return Bill.
  const isReturnBill =
    !!invoice.parentInvoiceId && invoice.items.length === 0 && !!invoice.silverReturns?.some((r) => r.entry_type === 'product_return');
  const title = invoice.invoiceType === 'retail' ? t('invoice.retailTitle') : isReturnBill ? t('invoice.returnTitle') : t('invoice.wholesaleTitle');
  const { billPaper } = usePrintPrefs();

  // A saved bill on the 80 mm roll: shown on screen as it will print. A draft keeps the full view.
  if (!draft && billPaper === 'thermal') {
    return (
      <ThermalReceipt
        preview
        invoice={invoice}
        title={title}
        cgstAmount={cgst(invoice)}
        wholesale={invoice.invoiceType === 'wholesale' ? wholesaleLines(invoice, t) : undefined}
      />
    );
  }

  return (
    <article className={cx('print-area relative overflow-hidden rounded-2xl border border-line bg-surface p-5 sm:p-8', draft && 'border-dashed')}>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-gold-400 pb-4">
        <div className="flex items-center gap-3">
          <Logo size={52} />
          <div>
            <h2 className="font-display text-2xl font-semibold text-ink">{STORE.name}</h2>
            <p className="text-xs text-muted">
              {[STORE.address, STORE.phone, STORE.email].filter(Boolean).join(' · ')}
            </p>
            {invoice.sellerGstin && <p className="text-xs font-medium text-ink">GSTIN: {invoice.sellerGstin}</p>}
          </div>
        </div>
        <div className="text-right">
          {draft && (
            <span className="mb-1.5 inline-block rounded-md border border-amber-400 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
              {t('retail.draft')}
            </span>
          )}
          <p className="font-display text-lg font-semibold uppercase tracking-wide text-gold-700 dark:text-gold-300">
            {title}
          </p>
          <p className="tabular text-sm font-semibold text-ink">{invoice.invoiceNumber}</p>
          {invoice.parentInvoice && (
            <p className="tabular text-xs text-muted">
              {t('invoice.againstBill')}: {invoice.parentInvoice.invoiceNumber}
            </p>
          )}
        </div>
      </header>

      <section className="grid gap-4 py-4 text-sm sm:grid-cols-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t('invoice.billedTo')}</p>
          <p className="mt-1 font-semibold text-ink">{localName(lang, owner?.name, invoice.customer?.nameTa, invoice.customer?.nameHi)}</p>
          <p className="text-muted">{t('common.mobile')}: {owner?.mobileNumber}</p>
          {owner?.email && <p className="text-muted">{owner.email}</p>}
          {invoice.party?.address && <p className="text-muted">{invoice.party.address}</p>}
          {invoice.party && <p className="text-xs text-muted">{t(`partyTypes.${invoice.party.partyType}`)}</p>}
        </div>
        <div className="sm:text-right">
          <p className="text-muted">
            {t('invoice.date')}: <span className="font-medium text-ink">{formatDateTime(invoice.invoiceDate, lang)}</span>
          </p>
          {invoice.customerGstin && (
            <p className="text-muted">
              {t('totals.customerGstin')}: <span className="font-medium text-ink">{invoice.customerGstin}</span>
            </p>
          )}
          <p className="text-muted">
            {t('payment.status')}: <PaymentBadge status={invoice.paymentStatus} />
          </p>
        </div>
      </section>

      {invoice.invoiceType === 'wholesale' ? (
        <WholesaleLedger invoice={invoice} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-y border-line bg-gold-50/70 text-xs uppercase tracking-wide text-gold-900 dark:bg-gold-900/20 dark:text-gold-200">
                  <th className="px-2 py-2 text-left">{t('invoice.sNo')}</th>
                  <th className="min-w-40 px-2 py-2 text-left">{t('invoice.product')}</th>
                  <th className="px-2 py-2 text-right">{t('invoice.weight')}</th>
                  <th className="px-2 py-2 text-right">{t('invoice.qty')}</th>
                  <th className="px-2 py-2 text-right">{t('invoice.rate')}</th>
                  <th className="px-2 py-2 text-right">{t('invoice.goldAmount')}</th>
                  <th className="px-2 py-2 text-right">{t('invoice.making')}</th>
                  <th className="px-2 py-2 text-right">{t('invoice.discount')}</th>
                  <th className="px-2 py-2 text-right">{t('invoice.amount')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {invoice.items.map((it, i) => (
                  <tr key={it.id ?? i} className="tabular">
                    <td className="px-2 py-2 text-muted">{i + 1}</td>
                    <td className="px-2 py-2">
                      <p className="font-medium text-ink">{it.productName}</p>
                      <p className="text-xs text-muted">
                        {t(`categories.${it.category}`)} · {t(`metals.${it.metal}`)}
                        {it.description ? ` · ${it.description}` : ''}
                      </p>
                    </td>
                    <td className="px-2 py-2 text-right">
                      {num(it.weight).toFixed(3)}
                      {/* Silver bill line: touch and pure weight (weight × qty × touch ÷ 100). */}
                      {it.touch && (
                        <span className="block whitespace-nowrap text-xs text-muted">
                          {num(it.touch)}% · {num(it.pureWeight).toFixed(3)} g {t('silver.pure')}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right">{it.quantity}</td>
                    <td className="px-2 py-2 text-right">{formatMoney(it.goldRate)}</td>
                    <td className="px-2 py-2 text-right">{formatMoney(it.goldAmount)}</td>
                    <td className="px-2 py-2 text-right">{formatMoney(it.makingCharges)}</td>
                    <td className="px-2 py-2 text-right">
                      {num(it.discount) ? (
                        <>
                          <span className="whitespace-nowrap">− {formatMoney(it.discount)}</span>
                          <span className="block text-xs text-muted">({formatPercent(it.discount, num(it.goldAmount) + num(it.makingCharges))})</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-2 py-2 text-right font-semibold text-ink">{formatMoney(it.totalAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Section B of a child bill: pure silver, cash and products returned, each with its receipt. */}
          {!!invoice.silverReturns?.length && (
            <div className="mt-4 overflow-x-auto">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t('childBill.sectionB')}</p>
              <table className="w-full min-w-[560px] text-sm">
                <thead>
                  <tr className="border-y border-line bg-surface-2/70 text-xs uppercase tracking-wide text-muted">
                    <th className="px-2 py-2 text-left">{t('receipt.number')}</th>
                    <th className="px-2 py-2 text-left">{t('common.type')}</th>
                    <th className="px-2 py-2 text-right">{t('silver.physicalWeight')}</th>
                    <th className="px-2 py-2 text-right">{t('silver.touch')}</th>
                    <th className="px-2 py-2 text-right">{t('silver.rate')}</th>
                    <th className="px-2 py-2 text-right">{t('silver.pureWeight')}</th>
                    <th className="px-2 py-2 text-right">{t('childBill.value')}</th>
                  </tr>
                </thead>
                <tbody>
                  {invoice.silverReturns.map((r) => (
                    <tr key={r.id} className="border-b border-line">
                      <td className="tabular px-2 py-2 text-xs">{r.receipt_number ?? '—'}</td>
                      <td className="px-2 py-2">
                        {t(`silver.types.${r.entry_type}`)}
                        {r.pieces ? <span className="text-xs text-muted"> · {r.pieces} {t('common.pieces')}</span> : null}
                      </td>
                      <td className="tabular px-2 py-2 text-right">{r.gross_weight ? `${num(r.gross_weight).toFixed(3)} g` : '—'}</td>
                      <td className="tabular px-2 py-2 text-right">{r.touch ? `${num(r.touch)}%` : '—'}</td>
                      <td className="tabular px-2 py-2 text-right">{r.silver_rate ? formatMoney(r.silver_rate) : '—'}</td>
                      <td className="tabular px-2 py-2 text-right">− {num(r.pure_weight).toFixed(3)} g</td>
                      <td className="tabular px-2 py-2 text-right font-semibold text-ink">{r.amount ? `− ${formatMoney(r.amount)}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Old items taken in exchange. */}
          {!!invoice.exchangeItems?.length && (
            <div className="mt-4 overflow-x-auto">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t('exchange.title')}</p>
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-y border-line bg-surface-2/70 text-xs uppercase tracking-wide text-muted">
                    <th className="px-2 py-2 text-left">{t('invoice.sNo')}</th>
                    <th className="min-w-36 px-2 py-2 text-left">{t('exchange.itemName')}</th>
                    <th className="px-2 py-2 text-right">{t('exchange.weight')}</th>
                    <th className="px-2 py-2 text-right">{t('exchange.lessWeight')}</th>
                    <th className="px-2 py-2 text-right">{t('exchange.netWeight')}</th>
                    <th className="px-2 py-2 text-right">{t('exchange.touch')}</th>
                    <th className="px-2 py-2 text-right">{t('exchange.rate')}</th>
                    <th className="px-2 py-2 text-right">{t('exchange.value')}</th>
                  </tr>
                </thead>
                <tbody>
                  {invoice.exchangeItems.map((e, i) => (
                    <tr key={i} className="border-b border-line align-top">
                      <td className="px-2 py-2 text-muted">{i + 1}</td>
                      <td className="px-2 py-2">
                        <p className="font-medium text-ink">{e.kind === 'silver' ? t('exchange.pureSilver') : e.item_name}</p>
                        <p className="text-xs text-muted">
                          {e.kind === 'silver'
                            ? // Pure weight = gross × touch ÷ 100
                              `${t('silver.pureWeight')}: ${num(e.net_weight).toFixed(3)} × ${num(e.touch)}% = ${((num(e.net_weight) * num(e.touch)) / 100).toFixed(3)} g`
                            : [e.category && t(`categories.${e.category}`), e.metal && t(`metals.${e.metal}`), e.description].filter(Boolean).join(' · ')}
                        </p>
                      </td>
                      <td className="tabular px-2 py-2 text-right">{num(e.weight).toFixed(3)}</td>
                      <td className="tabular px-2 py-2 text-right">{num(e.less_weight).toFixed(3)}</td>
                      <td className="tabular px-2 py-2 text-right">{num(e.net_weight).toFixed(3)}</td>
                      <td className="tabular px-2 py-2 text-right">{num(e.touch)}%</td>
                      <td className="tabular px-2 py-2 text-right">{formatMoney(e.rate)}</td>
                      <td className="tabular px-2 py-2 text-right font-semibold text-ink">{formatMoney(e.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <section className="mt-4 flex flex-col-reverse gap-6 sm:flex-row sm:justify-between">
            <div className="text-sm text-muted sm:max-w-xs">
              {invoice.notes && (
                <p>
                  <span className="font-medium text-ink">{t('common.notes')}:</span> {invoice.notes}
                </p>
              )}
              {invoice.createdByName && (
                <p className="mt-2 text-xs">
                  {t('invoice.preparedBy')}: {invoice.createdByName}
                </p>
              )}
            </div>
            <dl className="tabular w-full space-y-1 text-sm sm:w-80">
              <Row label={t('totals.totalWeight')} value={formatWeight(invoice.totalWeight)} />
              <Row label={t('totals.goldAmount')} value={formatMoney(invoice.goldAmount)} />
              <Row label={t('totals.makingCharges')} value={formatMoney(invoice.makingCharges)} />
              <Row label={t('totals.subtotal')} value={formatMoney(invoice.subtotal)} />
              <Row label={withPercent(t('totals.itemDiscount'), invoice.itemDiscount, invoice.subtotal)} value={`− ${formatMoney(invoice.itemDiscount)}`} />
              {num(invoice.overallDiscount) > 0 && (
                <Row
                  label={withPercent(t('totals.overallDiscountShort'), invoice.overallDiscount, num(invoice.subtotal) - num(invoice.itemDiscount))}
                  value={`− ${formatMoney(invoice.overallDiscount)}`}
                />
              )}
              {num(invoice.itemDiscount) > 0 && num(invoice.overallDiscount) > 0 && (
                <Row label={withPercent(t('totals.totalDiscount'), invoice.discount, invoice.subtotal)} value={`− ${formatMoney(invoice.discount)}`} />
              )}
              {num(invoice.gstAmount) > 0 && (
                <>
                  <Row label={t('totals.taxable')} value={formatMoney(num(invoice.subtotal) - num(invoice.discount))} />
                  {gstTypeOf(invoice) === 'igst' ? (
                    <Row label={`${t('totals.igst')} (${num(invoice.gstRate)}%)`} value={formatMoney(invoice.gstAmount)} />
                  ) : (
                    <>
                      <Row label={`${t('totals.cgst')} (${num(invoice.gstRate) / 2}%)`} value={formatMoney(cgst(invoice))} />
                      <Row label={`${t('totals.sgst')} (${num(invoice.gstRate) / 2}%)`} value={formatMoney(num(invoice.gstAmount) - cgst(invoice))} />
                    </>
                  )}
                </>
              )}
              {num(invoice.exchangeAmount) > 0 && (
                <>
                  <Row label={t('exchange.newItems')} value={formatMoney(num(invoice.grandTotal) + num(invoice.exchangeAmount))} />
                  <Row label={t('exchange.oldItems')} value={`− ${formatMoney(invoice.exchangeAmount)}`} />
                </>
              )}
              <div className="flex justify-between border-t-2 border-gold-400 pt-2 text-base font-semibold text-ink">
                <dt>{t('totals.grandTotal')}</dt>
                <dd>{formatMoney(invoice.grandTotal)}</dd>
              </div>
              <Row label={t('payment.paid')} value={formatMoney(invoice.amountPaid)} />
              {/* How the bill was paid, e.g. Cash ₹1,000 + GPay / UPI ₹520 (oldest first). */}
              {[...invoice.payments]
                .sort((a, b) => a.id - b.id)
                .map((p) => (
                  <div key={p.id} className="flex justify-between pl-3 text-xs">
                    <dt className="text-muted">
                      {t(`paymentMethods.${p.paymentMethod}`)}
                      {p.paymentReference ? ` · ${p.paymentReference}` : ''}
                    </dt>
                    <dd className="text-ink">{formatMoney(p.amount)}</dd>
                  </div>
                ))}
            </dl>
          </section>

        </>
      )}

      <footer className="mt-12 grid grid-cols-2 gap-8 text-xs text-muted">
        <div className="border-t border-line pt-2">{t('invoice.customerSignature')}</div>
        <div className="border-t border-line pt-2 text-right">{t('invoice.signature')}</div>
        <p className="col-span-2 text-center font-medium text-gold-700 dark:text-gold-300">{t('invoice.thankYou')}</p>
      </footer>
    </article>
  );
}

/** "Item Discounts (5%)": the discount as a share of the amount it was taken from. */
function withPercent(label: string, part: unknown, whole: unknown) {
  const pct = formatPercent(part, whole);
  return pct ? `${label} (${pct})` : label;
}

/** CGST gets the larger half when the paise split is odd (matches the billing screen). */
export function cgst(inv: Pick<Invoice, 'gstAmount'>) {
  const p = Math.round(num(inv.gstAmount) * 100);
  return (p - Math.floor(p / 2)) / 100;
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between">
      <dt className="text-muted">{label}</dt>
      <dd className={strong ? 'font-semibold text-red-600 dark:text-red-400' : 'text-ink'}>{value}</dd>
    </div>
  );
}

/**
 * Wholesale bill, laid out like a silver estimate: every line (and everything received) shows its
 * pure silver and amount in columns; the footer gives the bill total, the party's old balance and
 * the bill closing in the same two columns, with who has to give.
 */
function WholesaleLedger({ invoice }: { invoice: Invoice }) {
  const { t } = useI18n();
  const { lines, totals } = wholesaleLines(invoice, t);

  return (
    <>
      <LedgerTable lines={lines} totals={totals} />
      {(invoice.notes || invoice.createdByName) && (
        <div className="mt-4 space-y-1 text-sm text-muted">
          {invoice.notes && (
            <p>
              <span className="font-medium text-ink">{t('common.notes')}:</span> {invoice.notes}
            </p>
          )}
          {invoice.createdByName && (
            <p className="text-xs">
              {t('invoice.preparedBy')}: {invoice.createdByName}
            </p>
          )}
        </div>
      )}
    </>
  );
}

/** A wholesale bill's lines and totals, as the A4 ledger and the thermal receipt show them. */
function wholesaleLines(invoice: Invoice, t: ReturnType<typeof useI18n>['t']): { lines: LedgerLine[]; totals: LedgerTotal[] } {
  const { rows, totals: sums, side } = wholesaleLedger(invoice);
  const NAME = { silver: 'ledger.silverIn', cash: 'ledger.cashIn', product: 'ledger.productIn' } as const;
  const lines: LedgerLine[] = rows.map((r) => ({
    key: r.key,
    // Returned products show their name ("Silver Box Chain") with "Products returned" under it.
    name: r.kind === 'item' ? r.name : r.kind === 'payment' ? t(`paymentMethods.${r.name}`) : r.kind === 'product' && r.name ? r.name : t(NAME[r.kind]),
    sub:
      r.kind === 'item'
        ? [t(`categories.${r.category}`), t(`metals.${r.metal}`), r.sub].filter(Boolean).join(' · ')
        : r.kind === 'product' && r.name
          ? [t(NAME.product), r.sub].filter(Boolean).join(' · ')
          : (r.sub ?? undefined),
    weight: r.weight,
    qty: r.qty,
    touch: r.touch,
    pure: r.pure,
    amount: r.amount,
  }));
  const LABEL: Record<LedgerSum['kind'], string> = {
    discount: t('totals.overallDiscountShort'),
    gst: t('totals.gst'),
    igst: t('totals.igst'),
    billTotal: t('ledger.billTotal'),
    received: t('payment.received'),
    old: t('ledger.oldBalance'),
    closing: t('ledger.closing'),
    balance: t('payment.balance'),
  };
  const totals: LedgerTotal[] = sums.map((s) => {
    const final = s.kind === 'closing' || s.kind === 'balance';
    return {
      label: s.rate ? `${LABEL[s.kind]} (${s.rate}%)` : LABEL[s.kind],
      pure: s.pure,
      amount: s.amount,
      strong: final || s.kind === 'billTotal',
      side: final ? <SideTag pure={side} positive={t('ledger.partyGives')} negative={t('ledger.shopGives')} /> : undefined,
    };
  });
  return { lines, totals };
}
