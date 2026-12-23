/**
 * CSV and PDF exports. PDFs use jsPDF's built-in Helvetica font, which has no
 * Tamil or ₹ glyphs, so PDF documents are always generated in English with "Rs.".
 */
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { gstTypeOf, type Invoice, type Purchase } from './types';
import { purchaseLedger, wholesaleLedger, type LedgerSum } from './ledger';
import { formatAmount, formatPercent, formatDate, formatDateTime, num } from './format';
import { STORE } from './store';

const GOLD: [number, number, number] = [184, 137, 47];
const DARK: [number, number, number] = [42, 34, 22];

export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  // BOM so Excel opens UTF-8 (Tamil names) correctly.
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  triggerDownload(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`);
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function drawLogo(doc: jsPDF, x: number, y: number, r: number) {
  doc.setFillColor(...GOLD);
  doc.circle(x, y, r, 'F');
  doc.setDrawColor(255, 248, 230);
  doc.setLineWidth(0.4);
  doc.circle(x, y, r - 1.2, 'S');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(r * 1.25);
  doc.text('SMJ', x, y + r * 0.22, { align: 'center' });
}

/** `gstin`: the shop GSTIN for this document (an invoice prints the one chosen on that bill). */
function header(doc: jsPDF, title: string, subtitle?: string, gstin: string | null = STORE.gstin) {
  const w = doc.internal.pageSize.getWidth();
  drawLogo(doc, 22, 20, 8);
  doc.setTextColor(...DARK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(STORE.name, 34, 18);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(110, 100, 80);
  const contact = [STORE.address, STORE.phone && `Ph: ${STORE.phone}`, STORE.email, gstin && `GSTIN: ${gstin}`]
    .filter(Boolean)
    .join('  |  ');
  if (contact) doc.text(doc.splitTextToSize(contact, w - 110), 34, 23);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(...GOLD);
  doc.text(title, w - 14, 18, { align: 'right' });
  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(110, 100, 80);
    doc.text(subtitle, w - 14, 23, { align: 'right' });
  }
  doc.setDrawColor(...GOLD);
  doc.setLineWidth(0.6);
  doc.line(14, 31, w - 14, 31);
}

const rs = (v: unknown) => `Rs. ${formatAmount(v)}`;

function pdfPct(label: string, part: unknown, whole: unknown) {
  const pct = formatPercent(part, whole);
  return pct ? `${label} (${pct})` : label;
}

export function buildInvoicePdf(inv: Invoice) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const w = doc.internal.pageSize.getWidth();
  header(doc, inv.invoiceType === 'retail' ? 'INVOICE' : 'WHOLESALE INVOICE', undefined, inv.sellerGstin ?? null);

  const owner = inv.customer ?? inv.party;
  doc.setTextColor(...DARK);
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.text('BILLED TO', 14, 39);
  doc.text('INVOICE DETAILS', w / 2 + 10, 39);
  doc.setFont('helvetica', 'normal');
  const ownerLines = [
    owner?.name ?? '',
    owner ? `Mobile: ${owner.mobileNumber}` : '',
    owner?.email ?? '',
    inv.party?.address ?? '',
  ].filter(Boolean);
  doc.text(ownerLines, 14, 44);
  const detailLines = [
    `Invoice No: ${inv.invoiceNumber}`,
    `Date: ${formatDateTime(inv.invoiceDate)}`,
    ...(inv.customerGstin ? [`Customer GSTIN: ${inv.customerGstin}`] : []),
    `Payment Status: ${inv.paymentStatus.toUpperCase()}`,
  ];
  doc.text(detailLines, w / 2 + 10, 44);

  if (inv.invoiceType === 'wholesale') {
    drawWholesaleLedger(doc, inv);
    pdfFooter(doc, inv);
    return doc;
  }

  autoTable(doc, {
    startY: 64,
    head: [['#', 'Product', 'Category', 'Weight (g)', 'Qty', 'Rate/g', 'Amt', 'Making', 'Discount', 'Total']],
    body: inv.items.map((it, i) => [
      i + 1,
      it.productName + (it.description ? `\n${it.description}` : ''),
      `${it.category}${it.metal === 'silver' ? ' (Silver)' : ''}`,
      num(it.weight).toFixed(3),
      it.quantity,
      formatAmount(it.goldRate),
      formatAmount(it.goldAmount),
      formatAmount(it.makingCharges),
      num(it.discount) ? `${formatAmount(it.discount)}
(${formatPercent(it.discount, num(it.goldAmount) + num(it.makingCharges))})` : '-',
      formatAmount(it.totalAmount),
    ]),
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 1.8, textColor: DARK, lineColor: [233, 224, 203] },
    headStyles: { fillColor: GOLD, textColor: [255, 255, 255], fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 7 },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right' },
      9: { halign: 'right', fontStyle: 'bold' },
    },
    margin: { left: 14, right: 14 },
  });

  const lastY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  // Old items taken in exchange.
  if (inv.exchangeItems?.length) {
    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...DARK);
    doc.text('OLD ITEMS IN EXCHANGE', 14, lastY() + 7);
    doc.setFont('helvetica', 'normal');
    autoTable(doc, {
      startY: lastY() + 9,
      head: [['#', 'Old Item', 'Weight (g)', 'Less (g)', 'Net (g)', 'Touch %', 'Rate/g', 'Value']],
      body: inv.exchangeItems.map((e, i) => [
        i + 1,
        e.item_name + (e.description ? `\n${e.description}` : ''),
        num(e.weight).toFixed(3),
        num(e.less_weight).toFixed(3),
        num(e.net_weight).toFixed(3),
        `${num(e.touch)}%`,
        formatAmount(e.rate),
        formatAmount(e.amount),
      ]),
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 1.8, textColor: DARK, lineColor: [233, 224, 203] },
      headStyles: { fillColor: [245, 240, 228], textColor: DARK, fontStyle: 'bold' },
      columnStyles: {
        0: { cellWidth: 7 },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right', fontStyle: 'bold' },
      },
      margin: { left: 14, right: 14 },
    });
  }

  let y = lastY() + 6;
  const totalsTop = y;
  const rows: [string, string][] = [
    ['Total Weight', `${num(inv.totalWeight).toFixed(3)} g`],
    ['Amount', rs(inv.goldAmount)],
    ['Making Charges', rs(inv.makingCharges)],
    ['Subtotal', rs(inv.subtotal)],
    [pdfPct('Item Discounts', inv.itemDiscount, inv.subtotal), `- ${rs(inv.itemDiscount)}`],
  ];
  if (num(inv.overallDiscount) > 0) {
    rows.push([pdfPct('Invoice Discount', inv.overallDiscount, num(inv.subtotal) - num(inv.itemDiscount)), `- ${rs(inv.overallDiscount)}`]);
    if (num(inv.itemDiscount) > 0) rows.push([pdfPct('Total Discount', inv.discount, inv.subtotal), `- ${rs(inv.discount)}`]);
  }
  if (num(inv.gstAmount) > 0) {
    const half = num(inv.gstRate) / 2;
    const c = Math.round(num(inv.gstAmount) * 100);
    const cg = (c - Math.floor(c / 2)) / 100;
    rows.push(['Taxable Value', rs(num(inv.subtotal) - num(inv.discount))]);
    if (gstTypeOf(inv) === 'igst') {
      rows.push([`IGST @ ${num(inv.gstRate)}%`, rs(inv.gstAmount)]);
    } else {
      rows.push([`CGST @ ${half}%`, rs(cg)]);
      rows.push([`SGST @ ${half}%`, rs(num(inv.gstAmount) - cg)]);
    }
  }
  if (num(inv.exchangeAmount) > 0) {
    rows.push(['New Items Total', rs(num(inv.grandTotal) + num(inv.exchangeAmount))]);
    rows.push(['Less: Old Items', `- ${rs(inv.exchangeAmount)}`]);
  }
  doc.setFontSize(9);
  for (const [k, v] of rows) {
    doc.setTextColor(110, 100, 80);
    doc.text(k, w - 80, y);
    doc.setTextColor(...DARK);
    doc.text(v, w - 14, y, { align: 'right' });
    y += 5.5;
  }
  doc.setDrawColor(...GOLD);
  doc.line(w - 80, y - 2, w - 14, y - 2);
  y += 3;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(...DARK);
  doc.text('Grand Total', w - 80, y);
  doc.text(rs(inv.grandTotal), w - 14, y, { align: 'right' });
  y += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('Paid', w - 80, y);
  doc.text(rs(inv.amountPaid), w - 14, y, { align: 'right' });

  if (inv.notes) {
    doc.setFontSize(8.5);
    doc.setTextColor(110, 100, 80);
    doc.text(doc.splitTextToSize(`Notes: ${inv.notes}`, 95), 14, totalsTop);
  }

  pdfFooter(doc, inv);
  return doc;
}

/** Signature lines and thank-you note at the foot of a bill (no drawn signature). */
function pdfFooter(doc: jsPDF, inv: Pick<Invoice, 'createdByName'>) {
  const w = doc.internal.pageSize.getWidth();
  const bottom = doc.internal.pageSize.getHeight() - 22;
  doc.setDrawColor(200, 190, 170);
  doc.line(14, bottom, 70, bottom);
  doc.line(w - 70, bottom, w - 14, bottom);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(110, 100, 80);
  doc.text('Customer Signature', 14, bottom + 5);
  doc.text('Authorised Signatory', w - 14, bottom + 5, { align: 'right' });
  doc.setTextColor(...GOLD);
  doc.text(`Thank you for shopping with ${STORE.name}!`, w / 2, bottom + 13, { align: 'center' });
  if (inv.createdByName) {
    doc.setTextColor(150, 140, 120);
    doc.text(`Prepared by ${inv.createdByName}`, 14, bottom - 4);
  }
}

const grams = (v: number | null | undefined) =>
  v == null ? '-' : `${v < 0 ? '- ' : ''}${Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 4 })}`;
const money = (v: number | null | undefined) => (v == null ? '-' : `${v < 0 ? '- ' : ''}${formatAmount(Math.abs(v))}`);
/** Who has to give, for a signed balance (positive = the other side). */
export const sideText = (v: number, positive: string, negative: string) =>
  Math.abs(v) < 0.0005 ? 'Settled' : v > 0 ? positive : negative;

const PDF_SUM_LABEL: Record<LedgerSum['kind'], string> = {
  discount: 'Discount',
  gst: 'GST',
  igst: 'IGST',
  billTotal: 'Bill Total',
  received: 'Received',
  old: 'Old Balance',
  closing: 'Bill Closing',
  balance: 'Balance',
};
const PDF_KIND_LABEL = { silver: 'Silver received', cash: 'Cash received', product: 'Products returned' } as const;

/** Shared table look for the estimate-style bills (wholesale and purchase). */
export function ledgerPdfTable(
  doc: jsPDF,
  startY: number,
  body: (string | number)[][],
  foot: { label: string; pure: string; amount: string; strong?: boolean }[],
  withQty = true,
) {
  const n = withQty ? 7 : 6;
  autoTable(doc, {
    startY,
    head: [['#', 'Item', 'Weight (g)', ...(withQty ? ['Qty'] : []), 'Touch %', 'Pure (g)', 'Amount (Rs.)']],
    body,
    foot: foot.map((f) => [
      { content: f.label, colSpan: n - 2, styles: { halign: 'right' as const, fontStyle: f.strong ? ('bold' as const) : ('normal' as const) } },
      { content: f.pure, styles: { halign: 'right' as const, fontStyle: f.strong ? ('bold' as const) : ('normal' as const) } },
      { content: f.amount, styles: { halign: 'right' as const, fontStyle: f.strong ? ('bold' as const) : ('normal' as const) } },
    ]),
    showFoot: 'lastPage',
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 1.8, textColor: DARK, lineColor: [233, 224, 203] },
    headStyles: { fillColor: GOLD, textColor: [255, 255, 255], fontStyle: 'bold' },
    footStyles: { fillColor: [252, 248, 238], textColor: DARK },
    columnStyles: Object.fromEntries(
      Array.from({ length: n }, (_, i) => [i, i === 0 ? { cellWidth: 8 } : i === 1 ? {} : { halign: 'right' as const }]),
    ),
    margin: { left: 14, right: 14 },
  });
  return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
}

function drawWholesaleLedger(doc: jsPDF, inv: Invoice) {
  const { rows, totals, side } = wholesaleLedger(inv);
  const body = rows.map((r, i) => [
    i + 1,
    (r.kind === 'item' ? r.name : r.kind === 'payment' ? r.name.replace(/_/g, ' ').toUpperCase() : PDF_KIND_LABEL[r.kind]) +
      (r.sub ? `\n${r.sub}` : ''),
    r.weight && num(r.weight) ? num(r.weight).toFixed(3) : '-',
    r.qty ?? '-',
    r.touch && num(r.touch) ? String(num(r.touch)) : '-',
    grams(r.pure),
    money(r.amount),
  ]);
  const foot = totals.map((t) => {
    const final = t.kind === 'closing' || t.kind === 'balance';
    const label = (t.rate ? `${PDF_SUM_LABEL[t.kind]} (${t.rate}%)` : PDF_SUM_LABEL[t.kind]) + (final ? ` - ${sideText(side, 'Party to give', 'Shop to give')}` : '');
    return { label, pure: t.pure === undefined ? '' : grams(t.pure), amount: t.amount === undefined ? '' : money(t.amount), strong: final || t.kind === 'billTotal' };
  });
  const y = ledgerPdfTable(doc, 64, body, foot);
  if (inv.notes) {
    doc.setFontSize(8.5);
    doc.setTextColor(110, 100, 80);
    doc.text(doc.splitTextToSize(`Notes: ${inv.notes}`, 180), 14, y + 7);
  }
}

export function downloadInvoicePdf(inv: Invoice) {
  buildInvoicePdf(inv).save(`${inv.invoiceNumber}.pdf`);
}

export function downloadTablePdf(opts: {
  title: string;
  subtitle?: string;
  headers: string[];
  rows: (string | number)[][];
  filename: string;
  numericColumns?: number[];
}) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: opts.headers.length > 7 ? 'landscape' : 'portrait' });
  header(doc, opts.title.toUpperCase(), opts.subtitle ?? `Generated ${formatDate(new Date())}`);
  const columnStyles: Record<number, { halign: 'right' }> = {};
  for (const i of opts.numericColumns ?? []) columnStyles[i] = { halign: 'right' };
  autoTable(doc, {
    startY: 36,
    head: [opts.headers],
    body: opts.rows,
    theme: 'striped',
    styles: { fontSize: 8, cellPadding: 1.6, textColor: DARK },
    headStyles: { fillColor: GOLD, textColor: [255, 255, 255] },
    alternateRowStyles: { fillColor: [252, 248, 238] },
    columnStyles,
    margin: { left: 14, right: 14 },
    didDrawPage: () => {
      const page = doc.getNumberOfPages();
      doc.setFontSize(8);
      doc.setTextColor(150, 140, 120);
      doc.text(`Page ${page}`, doc.internal.pageSize.getWidth() - 14, doc.internal.pageSize.getHeight() - 8, { align: 'right' });
    },
  });
  doc.save(opts.filename.endsWith('.pdf') ? opts.filename : `${opts.filename}.pdf`);
}

/** Purchase bill PDF: bought (pure 1) and returned metal / cash (pure 2), with the balance in pure and rupees. */
export function downloadPurchasePdf(p: Purchase) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const w = doc.internal.pageSize.getWidth();
  header(doc, 'PURCHASE BILL', undefined, p.seller_gstin);
  doc.setTextColor(...DARK);
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.text('NAME', 14, 39);
  doc.text('BILL DETAILS', w / 2 + 10, 39);
  doc.setFont('helvetica', 'normal');
  doc.text([p.supplier_name, p.supplier_mobile ? `Mobile: ${p.supplier_mobile}` : ''].filter(Boolean), 14, 44);
  doc.text(
    [
      `Purchase No: ${p.purchase_number}`,
      `Date: ${formatDateTime(p.purchase_date)}`,
      ...(p.supplier_gstin ? [`Supplier GSTIN: ${p.supplier_gstin}`] : []),
      `Rate: Rs. ${formatAmount(p.silver_rate)}/g`,
    ],
    w / 2 + 10,
    44,
  );
  const { rows, pureIn, pureOut, amountIn, amountOut, gst, igst, billTotal, side } = purchaseLedger(p);
  const body = rows.map((r, i) => [
    i + 1,
    r.kind === 'cash' ? 'Cash' : r.kind === 'metal' ? `Return: ${r.name}` : r.name,
    r.weight ? num(r.weight).toFixed(3) : '-',
    r.touch ? String(num(r.touch)) : '-',
    grams(r.pure),
    money(r.amount),
  ]);
  const bal = num(p.balance_pure);
  const y = ledgerPdfTable(
    doc,
    64,
    body,
    [
      { label: 'Pure (bought)', pure: grams(pureIn), amount: money(amountIn) },
      ...(gst > 0
        ? [
            { label: `${igst ? 'IGST' : 'GST'} (${num(p.gst_rate)}%)`, pure: '', amount: money(gst) },
            { label: 'Bill Total', pure: grams(pureIn), amount: money(billTotal), strong: true },
          ]
        : []),
      { label: 'Pure (returned)', pure: grams(-pureOut), amount: money(-amountOut) },
      {
        label: `Balance - ${sideText(side, 'Shop to give', 'Supplier to give')}`,
        pure: grams(bal),
        amount: money(num(p.balance_amount)),
        strong: true,
      },
    ],
    false,
  );
  if (p.notes) {
    doc.setFontSize(8.5);
    doc.setTextColor(110, 100, 80);
    doc.text(doc.splitTextToSize(`Notes: ${p.notes}`, 180), 14, y + 7);
  }
  pdfFooter(doc, { createdByName: p.created_by_name ?? null });
  doc.save(`${p.purchase_number}.pdf`);
}
