import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../i18n';
import { formatDateTime, formatMoney, num } from '../../lib/format';
import { localName } from '../../lib/transliterate';
import { useStoreDetails } from '../../lib/store';
import { gstTypeOf, type Invoice } from '../../lib/types';
import { signedGrams, signedMoney, type LedgerLine, type LedgerTotal } from './Ledger';

/**
 * The bill laid out for a 3-inch (80 mm) thermal roll: one narrow column, black on white, like a
 * shop counter receipt. Hidden on screen; printBill() shows it instead of the A4 bill. Rendered
 * straight into <body> so nothing else on the page adds blank length to the roll.
 */
type ReceiptProps = {
  invoice: Invoice;
  title: string;
  cgstAmount: number;
  /** Wholesale bills: the same lines and totals as the A4 ledger. */
  wholesale?: { lines: LedgerLine[]; totals: LedgerTotal[] };
};

export default function ThermalReceipt({ preview, ...props }: ReceiptProps & { preview?: boolean }) {
  return (
    <>
      {/* On screen, at its real size, when the bill is printed on the roll. */}
      {preview && (
        <div className="no-print py-2">
          <div className="thermal-preview">
            <ReceiptBody {...props} />
          </div>
        </div>
      )}
      {/* The copy that is printed. */}
      {createPortal(
        <div className="thermal-sheet">
          <ReceiptBody {...props} />
        </div>,
        document.body,
      )}
    </>
  );
}

function ReceiptBody({ invoice, title, cgstAmount, wholesale }: ReceiptProps) {
  const { t, lang } = useI18n();
  const STORE = useStoreDetails();
  const owner = invoice.customer ?? invoice.party;
  const taxable = num(invoice.subtotal) - num(invoice.discount);

  return (
    <div className="thermal-receipt">
      <div className="tr-center">
        <p className="tr-shop">{STORE.name}</p>
        {STORE.address && <p>{STORE.address}</p>}
        {STORE.phone && <p>{t('common.mobile')}: {STORE.phone}</p>}
        {invoice.sellerGstin && <p>GSTIN: {invoice.sellerGstin}</p>}
        <p className="tr-title">{title}</p>
      </div>

      <Line label={t('invoice.number')} value={invoice.invoiceNumber} />
      {invoice.parentInvoice && <Line label={t('invoice.againstBill')} value={invoice.parentInvoice.invoiceNumber} />}
      <Line label={t('invoice.date')} value={formatDateTime(invoice.invoiceDate, lang)} />
      <Line label={t('invoice.billedTo')} value={localName(lang, owner?.name, invoice.customer?.nameTa, invoice.customer?.nameHi) ?? ''} />
      {owner?.mobileNumber && <Line label={t('common.mobile')} value={owner.mobileNumber} />}
      {invoice.customerGstin && <Line label={t('totals.customerGstin')} value={invoice.customerGstin} />}

      <hr />
      {wholesale ? (
        <>
          <Line label={t('ledger.item')} value={`${t('ledger.pure')} / ${t('ledger.amount')}`} bold />
          <hr />
          {wholesale.lines.map((l, i) => (
            <div key={l.key} className="tr-item">
              <p className="tr-bold">
                {i + 1}. {l.name}
              </p>
              {l.sub && <p className="tr-small">{l.sub}</p>}
              <Line
                label={[
                  l.weight != null && num(l.weight) ? `${num(l.weight).toFixed(3)} g` : '',
                  l.qty ? `× ${l.qty}` : '',
                  l.touch != null && num(l.touch) ? `@ ${num(l.touch)}%` : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                value={[l.pure != null ? `${signedGrams(l.pure)} g` : '', l.amount != null ? signedMoney(l.amount) : ''].filter(Boolean).join('  ')}
              />
            </div>
          ))}
          <hr />
          {wholesale.totals.map((r, i) => (
            <div key={i}>
              <Line
                label={r.label}
                value={[r.pure != null ? `${signedGrams(r.pure)} g` : '', r.amount != null ? signedMoney(r.amount) : ''].filter(Boolean).join('  ')}
                bold={r.strong}
              />
              {r.side && <p className="tr-right tr-small tr-bold">{r.side}</p>}
            </div>
          ))}
        </>
      ) : (
        <>
          <Line label={t('invoice.product')} value={t('invoice.amount')} bold />
          <hr />
          {invoice.items.map((it, i) => (
            <div key={it.id ?? i} className="tr-item">
              <p className="tr-bold">
                {i + 1}. {it.productName}
              </p>
              <Line
                label={`${num(it.weight).toFixed(3)} g × ${it.quantity} @ ${formatMoney(it.goldRate)}`}
                value={formatMoney(it.goldAmount)}
              />
              {it.touch && (
                <p className="tr-small">
                  {num(it.touch)}% · {num(it.pureWeight).toFixed(3)} g {t('silver.pure')}
                </p>
              )}
              {num(it.makingCharges) > 0 && <Line label={`+ ${t('invoice.making')}`} value={formatMoney(it.makingCharges)} small />}
              {num(it.discount) > 0 && <Line label={`− ${t('invoice.discount')}`} value={`− ${formatMoney(it.discount)}`} small />}
              {(num(it.makingCharges) > 0 || num(it.discount) > 0) && <Line label="" value={formatMoney(it.totalAmount)} bold />}
            </div>
          ))}

          {!!invoice.silverReturns?.length && (
            <>
              <hr />
              <p className="tr-bold">{t('childBill.sectionB')}</p>
              {invoice.silverReturns.map((r) => (
                <div key={r.id} className="tr-item">
                  <p>
                    {t(`silver.types.${r.entry_type}`)}
                    {r.receipt_number ? ` · ${r.receipt_number}` : ''}
                  </p>
                  <Line
                    label={[r.gross_weight ? `${num(r.gross_weight).toFixed(3)} g` : '', r.touch ? `@ ${num(r.touch)}%` : ''].filter(Boolean).join(' ')}
                    value={r.amount ? `− ${formatMoney(r.amount)}` : `− ${num(r.pure_weight).toFixed(3)} g`}
                  />
                </div>
              ))}
            </>
          )}

          {!!invoice.exchangeItems?.length && (
            <>
              <hr />
              <p className="tr-bold">{t('exchange.title')}</p>
              {invoice.exchangeItems.map((e, i) => (
                <div key={i} className="tr-item">
                  <p>
                    {i + 1}. {e.kind === 'silver' ? t('exchange.pureSilver') : e.item_name}
                  </p>
                  <Line label={`${num(e.net_weight).toFixed(3)} g @ ${num(e.touch)}% · ${formatMoney(e.rate)}`} value={`− ${formatMoney(e.amount)}`} />
                </div>
              ))}
            </>
          )}

          <hr />
          <Line label={t('totals.totalWeight')} value={`${num(invoice.totalWeight).toFixed(3)} g`} />
          <Line label={t('totals.subtotal')} value={formatMoney(invoice.subtotal)} />
          {num(invoice.discount) > 0 && <Line label={t('totals.totalDiscount')} value={`− ${formatMoney(invoice.discount)}`} />}
          {num(invoice.gstAmount) > 0 && (
            <>
              <Line label={t('totals.taxable')} value={formatMoney(taxable)} />
              {gstTypeOf(invoice) === 'igst' ? (
                <Line label={`${t('totals.igst')} ${num(invoice.gstRate)}%`} value={formatMoney(invoice.gstAmount)} />
              ) : (
                <>
                  <Line label={`${t('totals.cgst')} ${num(invoice.gstRate) / 2}%`} value={formatMoney(cgstAmount)} />
                  <Line label={`${t('totals.sgst')} ${num(invoice.gstRate) / 2}%`} value={formatMoney(num(invoice.gstAmount) - cgstAmount)} />
                </>
              )}
            </>
          )}
          {num(invoice.exchangeAmount) > 0 && (
            <>
              <Line label={t('exchange.newItems')} value={formatMoney(num(invoice.grandTotal) + num(invoice.exchangeAmount))} />
              <Line label={t('exchange.oldItems')} value={`− ${formatMoney(invoice.exchangeAmount)}`} />
            </>
          )}
          <hr className="tr-double" />
          <Line label={t('totals.grandTotal')} value={formatMoney(invoice.grandTotal)} big />
          <hr className="tr-double" />
          <Line label={t('payment.paid')} value={formatMoney(invoice.amountPaid)} />
          {[...invoice.payments]
            .sort((a, b) => a.id - b.id)
            .map((p) => (
              <Line
                key={p.id}
                label={`  ${t(`paymentMethods.${p.paymentMethod}`)}${p.paymentReference ? ` · ${p.paymentReference}` : ''}`}
                value={formatMoney(p.amount)}
                small
              />
            ))}
          {num(invoice.grandTotal) - num(invoice.amountPaid) > 0.005 && (
            <Line label={t('payment.balance')} value={formatMoney(num(invoice.grandTotal) - num(invoice.amountPaid))} bold />
          )}
        </>
      )}

      <hr />
      {invoice.notes && (
        <p>
          {t('common.notes')}: {invoice.notes}
        </p>
      )}
      {invoice.createdByName && (
        <p className="tr-small">
          {t('invoice.preparedBy')}: {invoice.createdByName}
        </p>
      )}
      <p className="tr-center tr-bold tr-thanks">{t('invoice.thankYou')}</p>
    </div>
  );
}

/** One receipt line: label on the left, value on the right. */
function Line({ label, value, bold, big, small }: { label: ReactNode; value: ReactNode; bold?: boolean; big?: boolean; small?: boolean }) {
  return (
    <div className={['tr-line', bold && 'tr-bold', big && 'tr-big', small && 'tr-small'].filter(Boolean).join(' ')}>
      <span>{label}</span>
      <span className="tr-value">{value}</span>
    </div>
  );
}
