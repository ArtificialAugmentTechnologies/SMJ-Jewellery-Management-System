import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { BarChart3, FileSpreadsheet, FileText, Loader2, Play, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { useMode, useToast, type Mode } from '../context/AppProviders';
import { api } from '../lib/api';
import { useDebounced } from '../lib/hooks';
import { dateInputToIso, digitsOnly, formatDate, formatDateTime, formatMoney, num, toDateInput } from '../lib/format';
import { downloadTablePdf } from '../lib/exporters';
import { downloadXlsx, type XlsxCell } from '../lib/xlsx';
import { FEATURES } from '../lib/features';
import { Button, Card, DataTable, EmptyState, Input, PageHeader, Select } from '../components/ui';
import { PaymentBadge } from '../components/badges';
import en from '../i18n/en';

const REPORTS = [
  'daily-sales',
  'monthly-sales',
  'retail-sales',
  'wholesale-sales',
  'customer-history',
  'product-sales',
  'stock-inward',
  'stock-outward',
  'returned-items',
  'outstanding-payments',
  'silver-balance',
  'silver-ledger',
  'settlements',
  'purchase-register',
  'purchase-daily',
  'purchase-suppliers',
  'purchase-items',
] as const;
type ReportName = (typeof REPORTS)[number];

/** Reports that belong to one side of the business; the rest are shown in both modes. */
const ONLY: Partial<Record<ReportName, Mode>> = {
  'retail-sales': 'retail',
  'customer-history': 'retail',
  'wholesale-sales': 'wholesale',
  'stock-outward': 'wholesale',
  'returned-items': 'wholesale',
  // Retail bills are paid at the counter; only wholesale bills carry a balance.
  'outstanding-payments': 'wholesale',
  // Pure-silver accounts of shopkeepers / line members, and their final settlements.
  'silver-balance': 'wholesale',
  'silver-ledger': 'wholesale',
  settlements: 'wholesale',
};

/** Purchase mode has only these reports (silver bought from suppliers); sales reports are hidden there. */
const PURCHASE_REPORTS: ReportName[] = ['purchase-register', 'purchase-daily', 'purchase-suppliers', 'purchase-items'];
const isPurchaseReport = (r: ReportName) => PURCHASE_REPORTS.includes(r);

/** Reports about stock issued to and returned by parties: shown only with stock distributions on. */
const DISTRIBUTION_REPORTS = new Set<ReportName>(['stock-outward', 'returned-items']);

const MONEY = new Set([
  'gst_amount', 'retail_total', 'wholesale_total', 'discount', 'grand_total', 'amount_paid', 'to_silver_account', 'gold_amount',
  'making_charges', 'gold_rate', 'total_amount', 'unit_price', 'balance', 'cash_received', 'amount', 'silver_rate', 'balance_amount',
]);
const WEIGHT = new Set(['total_weight', 'pure_weight', 'weight', 'gross_weight', 'gross_given', 'gross_received', 'pure_given', 'pure_received', 'pure_outstanding', 'pure_in', 'pure_out', 'balance_pure']);
const DATES = new Set(['invoice_date', 'movement_date', 'entry_date', 'settled_at', 'purchase_date']);
const INTS = new Set(['invoices', 'quantity', 'purchases']);
const isNumeric = (c: string) => MONEY.has(c) || WEIGHT.has(c) || INTS.has(c);
/** Data used for links only; never shown as a column or exported. */
const HIDDEN = new Set(['bill_refs', 'purchase_id']);
/** Long free text that may wrap; every other value stays on one line. */
const FREE_TEXT = new Set(['remarks', 'notes', 'supplier_details', 'description']);

type Row = Record<string, unknown>;
type BillRef = { id: number; number: string };

export default function ReportsPage() {
  const { t, te, lang } = useI18n();
  const notify = useToast();
  const navigate = useNavigate();
  const monthStart = new Date();
  monthStart.setDate(1);
  // A link may open a given report, e.g. /reports?report=silver-balance from the Dashboard.
  const [params] = useSearchParams();
  const linked = params.get('report') as ReportName | null;
  // Sales reports follow the Retail / Wholesale switch; Purchase mode has its own reports.
  const { mode: type } = useMode();
  const available = type === 'purchase'
    ? PURCHASE_REPORTS
    : REPORTS.filter((r) => !isPurchaseReport(r) && (!ONLY[r] || ONLY[r] === type) && (FEATURES.stockDistribution || !DISTRIBUTION_REPORTS.has(r)));
  const defaultReport: ReportName = type === 'purchase' ? 'purchase-register' : 'daily-sales';
  const [report, setReport] = useState<ReportName>(linked && available.includes(linked) ? linked : defaultReport);
  const [from, setFrom] = useState(toDateInput(monthStart));
  const [to, setTo] = useState(toDateInput());
  const [mobile, setMobile] = useState('');
  const debouncedMobile = useDebounced(mobile);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [ranFor, setRanFor] = useState<ReportName>(report);
  const [loading, setLoading] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const requestId = useRef(0);

  // Back to the defaults: the first report of this mode for this month so far.
  function clearFilters() {
    setReport(defaultReport);
    setFrom(toDateInput(monthStart));
    setTo(toDateInput());
    setMobile('');
  }

  // Switching mode: leave a report that the new mode does not have.
  useEffect(() => {
    if (!available.includes(report)) setReport(defaultReport);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type]);

  const supportsType = ['daily-sales', 'monthly-sales', 'product-sales', 'outstanding-payments'].includes(report);

  async function load() {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const r = await api.get<{ data: Row[] }>(`/reports/${report}`, {
        from: from ? dateInputToIso(from) : undefined,
        to: to ? dateInputToIso(to, 1) : undefined,
        type: supportsType ? type : undefined,
        mobile: report === 'customer-history' && debouncedMobile.length === 10 ? debouncedMobile : undefined,
      });
      if (id !== requestId.current) return; // a newer selection is already loading
      setRows(r.data);
      setRanFor(report);
      return r.data;
    } catch (err) {
      if (id === requestId.current) notify(te(err), 'error');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }

  // The report loads as soon as it is picked, or the dates / mode change: no button needed.
  useEffect(() => {
    if (!available.includes(report)) return; // the mode effect is about to switch the report
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, from, to, type, debouncedMobile]);

  // Generate Report opens the data as a sheet that can be downloaded as Excel or PDF.
  async function generate(e?: FormEvent) {
    e?.preventDefault();
    if (loading || ranFor !== report || !rows) await load();
    setSheetOpen(true);
  }

  const columns = rows && rows.length ? Object.keys(rows[0]).filter((c) => !HIDDEN.has(c)) : [];
  const billRefs = (r: Row) => (Array.isArray(r.bill_refs) ? (r.bill_refs as BillRef[]) : []);
  const openBill = (id: number) => navigate(`/billing/${id}`);
  /** Table cell: the person's name opens their (first) bill; each bill number opens that bill. */
  const renderCell = (c: string, r: Row) => {
    const refs = billRefs(r);
    if (c === 'purchase_number' && r.purchase_id)
      return (
        <button type="button" onClick={() => navigate(`/purchase/${r.purchase_id}`)} className="whitespace-nowrap font-medium text-gold-700 hover:underline dark:text-gold-300">
          {String(r[c])}
        </button>
      );
    if (c === 'payment_status') return <PaymentBadge status={r[c] as 'paid' | 'partial' | 'unpaid'} />;
    if (c === 'name' && refs.length)
      return (
        <button type="button" onClick={() => openBill(refs[0].id)} className="whitespace-nowrap text-left font-medium text-gold-700 hover:underline dark:text-gold-300">
          {display(c, r[c])}
        </button>
      );
    if (c === 'invoice_numbers' && refs.length)
      return (
        <span className="flex flex-col items-start gap-0.5">
          {refs.map((b) => (
            <button key={b.id} type="button" onClick={() => openBill(b.id)} className="whitespace-nowrap text-gold-700 hover:underline dark:text-gold-300">
              {b.number}
            </button>
          ))}
        </span>
      );
    return display(c, r[c]);
  };
  const label = (col: string, english = false) => (english ? (en.reports.columns as Record<string, string>)[col] ?? col : t(`reports.columns.${col}`));

  const display = (col: string, v: unknown): string => {
    if (v === null || v === undefined || v === '') return '—';
    if (MONEY.has(col)) return formatMoney(v);
    if (WEIGHT.has(col)) return num(v).toFixed(3);
    if (DATES.has(col)) return formatDateTime(v, lang);
    if (col === 'category') return t(`categories.${v}`);
    if (col === 'metal') return t(`metals.${v}`);
    if (col === 'invoice_type') return t(`invoiceTypes.${v}`);
    if (col === 'party_type') return t(`partyTypes.${v}`);
    if (col === 'entry_type') return t(`silver.types.${v}`);
    if (col === 'payment_status') return t(`paymentStatus.${v}`);
    if (col === 'touch') return `${Number(v)}%`;
    return String(v);
  };
  /** Plain English values for the PDF (its font has no Tamil / Hindi glyphs). */
  const plain = (col: string, v: unknown): string => {
    if (v === null || v === undefined) return '';
    if (MONEY.has(col)) return num(v).toFixed(2);
    if (WEIGHT.has(col)) return num(v).toFixed(3);
    if (DATES.has(col)) return formatDateTime(v);
    return String(v);
  };
  /** Excel cells: numbers stay numbers so the sheet can be summed and sorted. */
  const cell = (col: string, v: unknown): XlsxCell => {
    if (v === null || v === undefined || v === '') return null;
    if (isNumeric(col)) return num(v);
    if (col === 'touch') return Number(v);
    if (DATES.has(col)) return formatDateTime(v);
    return String(v);
  };

  const fileBase = `${ranFor}-${from || 'all'}-to-${to || 'all'}`;
  const sums = (() => {
    if (!rows || !rows.length) return null;
    const s: Record<string, number> = {};
    for (const c of columns) if (isNumeric(c)) s[c] = rows.reduce((a, r) => a + num(r[c]), 0);
    if (!Object.keys(s).length || columns.includes('gold_rate') || columns.includes('silver_rate')) return null;
    return s;
  })();
  const sumText = (c: string) => (MONEY.has(c) ? formatMoney(sums![c]) : WEIGHT.has(c) ? sums![c].toFixed(3) : String(sums![c]));
  const rangeText = `${from ? formatDate(dateInputToIso(from), lang) : '…'} – ${to ? formatDate(dateInputToIso(to), lang) : '…'}`;
  const titleEn = (en.reports.names as Record<string, string>)[ranFor];

  function exportExcel() {
    if (!rows) return;
    downloadXlsx(fileBase, {
      name: titleEn,
      title: [`SMJ Jewellery – ${titleEn}`, `${from || '…'} to ${to || '…'}`],
      headers: columns.map((c) => label(c, true)),
      rows: rows.map((r) => columns.map((c) => cell(c, r[c]))),
      footer: sums ? columns.map((c, i) => (c in sums ? sums[c] : i === 0 ? 'Total' : null)) : undefined,
      numberFormats: Object.fromEntries(
        columns.flatMap((c, i) => (MONEY.has(c) ? [[i, '#,##0.00']] : WEIGHT.has(c) ? [[i, '0.000']] : [])),
      ),
    });
  }

  function exportPdf() {
    if (!rows) return;
    const body = rows.map((r) => columns.map((c) => plain(c, r[c])));
    if (sums) body.push(columns.map((c, i) => (c in sums ? (MONEY.has(c) ? sums[c].toFixed(2) : WEIGHT.has(c) ? sums[c].toFixed(3) : String(sums[c])) : i === 0 ? 'Total' : '')));
    downloadTablePdf({
      title: titleEn,
      subtitle: `${from || '…'} to ${to || '…'}`,
      headers: columns.map((c) => label(c, true)),
      rows: body,
      filename: fileBase,
      numericColumns: columns.map((c, i) => (isNumeric(c) ? i : -1)).filter((i) => i >= 0),
    });
  }

  const exportButtons = (
    <div className="flex w-full flex-wrap gap-2 sm:w-auto *:flex-1 sm:*:flex-none">
      <Button variant="outline" icon={FileSpreadsheet} disabled={!rows?.length} onClick={exportExcel}>
        {t('reports.downloadExcel')}
      </Button>
      <Button variant="secondary" icon={FileText} disabled={!rows?.length} onClick={exportPdf}>
        {t('reports.downloadPdf')}
      </Button>
    </div>
  );

  return (
    <div>
      <PageHeader title={t('reports.title')} subtitle={`${t(`invoiceTypes.${type}`)} · ${t('reports.subtitle')}`} />
      <Card className="mb-5">
        <form onSubmit={generate} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-7">
          <Select
            label={t('reports.select')}
            value={report}
            onChange={(e) => setReport(e.target.value as ReportName)}
            options={available.map((r) => ({ value: r, label: t(`reports.names.${r}`) }))}
            wrapClassName="lg:col-span-2"
          />
          <Input label={t('common.from')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input label={t('common.to')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          {report === 'customer-history' && (
            <Input label={t('reports.mobileFilter')} inputMode="numeric" value={mobile} onChange={(e) => setMobile(digitsOnly(e.target.value))} />
          )}
          <div className="flex items-end gap-2 sm:col-span-2">
            <Button type="submit" icon={Play} className="flex-1 whitespace-nowrap">
              {t('reports.run')}
            </Button>
            <Button type="button" variant="outline" icon={X} onClick={clearFilters} title={t('common.clear')}>
              {t('common.clear')}
            </Button>
          </div>
        </form>
        <p className="mt-2 text-xs text-muted">{t('reports.autoHint')}</p>
      </Card>

      <Card>
        {rows === null ? (
          <EmptyState icon={BarChart3} title={t(`reports.names.${report}`)}>
            <Loader2 className="mx-auto h-5 w-5 animate-spin" />
          </EmptyState>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-ink">
                  {t(`reports.names.${ranFor}`)}
                  {loading && <Loader2 className="h-4 w-4 animate-spin text-muted" />}
                </h2>
                <p className="text-sm text-muted">
                  {rangeText} · {t('reports.rows', { count: rows.length })}
                </p>
              </div>
              {exportButtons}
            </div>
            <DataTable
              rows={rows}
              rowKey={(_, i) => i}
              empty={t('common.noData')}
              columns={columns.map((c) => ({
                key: c,
                // Long headings wrap to two lines so the table fits; short values stay on one line.
                header: <span className="inline-block max-w-28 whitespace-normal leading-tight">{label(c)}</span>,
                align: isNumeric(c) ? ('right' as const) : ('left' as const),
                className: FREE_TEXT.has(c) ? 'min-w-40' : isNumeric(c) || DATES.has(c) || c === 'period' ? 'whitespace-nowrap tabular' : 'whitespace-nowrap',
                render: (r: Row) => renderCell(c, r),
              }))}
              footer={
                sums ? (
                  <tr>
                    {columns.map((c, i) => (
                      <td key={c} className={`px-3 py-2.5 text-sm font-semibold text-ink ${c in sums ? 'tabular whitespace-nowrap text-right' : ''}`}>
                        {c in sums ? sumText(c) : i === 0 ? t('common.total') : ''}
                      </td>
                    ))}
                  </tr>
                ) : undefined
              }
            />
          </>
        )}
      </Card>

      {sheetOpen && rows && (
        <ReportSheet
          title={t(`reports.names.${ranFor}`)}
          subtitle={`${rangeText} · ${t('reports.rows', { count: rows.length })}`}
          headers={columns.map((c) => label(c))}
          numeric={columns.map(isNumeric)}
          rows={rows.map((r) => columns.map((c) => display(c, r[c])))}
          footer={sums ? columns.map((c, i) => (c in sums ? sumText(c) : i === 0 ? t('common.total') : '')) : undefined}
          actions={exportButtons}
          onClose={() => setSheetOpen(false)}
          closeLabel={t('common.close')}
        />
      )}
    </div>
  );
}

const colLetter = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** The report laid out like a spreadsheet (column letters, row numbers, grid lines), with Excel / PDF download. */
function ReportSheet({
  title,
  subtitle,
  headers,
  numeric,
  rows,
  footer,
  actions,
  onClose,
  closeLabel,
}: {
  title: string;
  subtitle: string;
  headers: string[];
  numeric: boolean[];
  rows: string[][];
  footer?: string[];
  actions: ReactNode;
  onClose: () => void;
  closeLabel: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const gridCell = 'border border-slate-300 px-2 py-1 dark:border-slate-600';
  const rowHead = 'border border-slate-300 bg-slate-100 px-2 py-1 text-center text-xs text-slate-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-400';

  return (
    <div className="no-print fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="animate-fade-in absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative flex h-full max-h-[92vh] w-full max-w-7xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <FileSpreadsheet className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-display text-lg font-semibold text-ink">{title}</h2>
              <p className="text-xs text-muted">{subtitle}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {actions}
            <button onClick={onClose} className="rounded-md p-2 text-muted hover:bg-surface-2 hover:text-ink" aria-label={closeLabel}>
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-white dark:bg-slate-900">
          <table className="border-collapse text-sm text-slate-800 dark:text-slate-100">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className={`${rowHead} w-10`} />
                {headers.map((_, i) => (
                  <th key={i} className={`${rowHead} min-w-24 font-normal`}>
                    {colLetter(i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className={rowHead}>1</td>
                {headers.map((h, i) => (
                  <td key={i} className={`${gridCell} whitespace-nowrap bg-violet-50 font-semibold dark:bg-violet-900/30 ${numeric[i] ? 'text-right' : ''}`}>
                    {h}
                  </td>
                ))}
              </tr>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  <td className={rowHead}>{ri + 2}</td>
                  {r.map((v, i) => (
                    <td key={i} className={`${gridCell} whitespace-nowrap ${numeric[i] ? 'tabular text-right' : ''}`}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
              {footer && (
                <tr>
                  <td className={rowHead}>{rows.length + 2}</td>
                  {footer.map((v, i) => (
                    <td key={i} className={`${gridCell} whitespace-nowrap bg-slate-50 font-semibold dark:bg-slate-800/60 ${numeric[i] ? 'tabular text-right' : ''}`}>
                      {v}
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
