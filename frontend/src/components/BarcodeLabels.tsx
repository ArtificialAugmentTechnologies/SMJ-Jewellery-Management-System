import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import Barcode from 'react-barcode';
import { ChevronLeft, ChevronRight, Printer } from 'lucide-react';
import { useI18n } from '../i18n';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDateTime, num } from '../lib/format';
import {
  LABEL_PRESETS,
  LIMITS,
  PAPER_OPTIONS,
  labelCss,
  pageCount,
  paginate,
  sheetLayout,
  type LabelSettings,
  type Paper,
  type SheetLayout,
} from '../lib/labelLayout';
import { setPrintPrefs, usePrintPrefs } from '../lib/print';
import { byWeight, type Product, type ProductPiece } from '../lib/types';
import { Alert, Button, Input, Modal, Select, Spinner, cx } from './ui';

/** Most stickers in one print. */
const MAX_LABELS = 2000;
/** CSS pixels per millimetre (96 dpi). */
const PX_PER_MM = 96 / 25.4;

/** Code 128 barcode with its number below; always dark on white so a scanner can read it. */
export function ProductBarcode({ code }: { code: string }) {
  return (
    <div className="inline-block rounded-lg bg-white p-2">
      <Barcode value={code} format="CODE128" width={2} height={56} fontSize={14} margin={8} background="#ffffff" lineColor="#000000" />
    </div>
  );
}

/**
 * One sticker: name, barcode, code, metal and weight. The price is left out: the only one stored is the
 * purchase cost. The barcode keeps a quiet zone of 10 bar widths on each side; it is scaled evenly along
 * its length to the sticker width (bar proportions stay exact) and only its bar height follows the sticker.
 */
function Label({ product, code }: { product: Product; code: string }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector('svg')?.setAttribute('preserveAspectRatio', 'none');
  });
  return (
    <div className="barcode-label">
      <p className="barcode-label-name">{product.productName}</p>
      <div ref={box} className="barcode-label-bars">
        <Barcode value={code} format="CODE128" renderer="svg" displayValue={false} width={1} height={40} margin={10} background="#ffffff" lineColor="#000000" />
      </div>
      <p className="barcode-label-code">{code}</p>
      <p className="barcode-label-info">
        {t(`metals.${product.metal}`)}
        {!byWeight(product) && num(product.weight) > 0 && ` · ${num(product.weight).toFixed(3)} g`}
      </p>
    </div>
  );
}

/** Stickers in pages, as printed. */
function Pages({ pages }: { pages: { product: Product; code: string }[][] }) {
  return (
    <>
      {pages.map((page, i) => (
        <div key={i} className="barcode-page">
          {page.map((l, j) => (
            <Label key={j} product={l.product} code={l.code} />
          ))}
        </div>
      ))}
    </>
  );
}

/** Sticker size, paper, margins and gaps, with what fits; remembered on this computer. */
export function LabelSettingsFields({ labels }: { labels?: number }) {
  const { t } = useI18n();
  const { labels: s } = usePrintPrefs();
  const layout = sheetLayout(s);
  const roll = s.paper === 'roll';
  const set = (change: Partial<LabelSettings>) => setPrintPrefs({ labels: { ...s, ...change } });
  const numberField = (key: keyof typeof LIMITS, label: string) => (
    <Input
      label={label}
      type="number"
      inputMode="decimal"
      min={LIMITS[key].min}
      max={LIMITS[key].max}
      step="0.5"
      value={Number.isFinite(s[key]) ? s[key] : ''}
      onChange={(e) => set({ [key]: e.target.value === '' ? Number.NaN : Number(e.target.value) })}
      error={!layout.ok && layout.field === key ? t('labels.range', { min: LIMITS[key].min, max: LIMITS[key].max }) : null}
    />
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-ink">{t('labels.presets')}</span>
        {LABEL_PRESETS.map((p) => (
          <Button
            key={p.id}
            size="sm"
            variant={s.width === p.width && s.height === p.height ? 'secondary' : 'outline'}
            onClick={() => set({ width: p.width, height: p.height })}
          >
            {p.width} × {p.height} mm
          </Button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          label={t('labels.paper')}
          wrapClassName="sm:col-span-3"
          value={s.paper}
          onChange={(e) => set({ paper: e.target.value as Paper })}
          options={PAPER_OPTIONS.map((p) => ({ value: p, label: t(`labels.papers.${p}`) }))}
        />
        {numberField('width', t('labels.width'))}
        {numberField('height', t('labels.height'))}
        {!roll && numberField('margin', t('labels.margin'))}
        {!roll && numberField('gapX', t('labels.gapX'))}
        {!roll && numberField('gapY', t('labels.gapY'))}
      </div>
      {layout.ok ? (
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink">
          {roll
            ? t('labels.rollSummary')
            : t('labels.summary', { cols: layout.cols, rows: layout.rows, perPage: layout.perPage })}
          {labels !== undefined && labels > 0 && <> · {t('labels.pages', { labels, pages: pageCount(labels, layout.perPage) })}</>}
        </p>
      ) : (
        layout.error !== 'out_of_range' && <Alert tone="error">{t(layout.error === 'does_not_fit' ? 'labels.doesNotFit' : 'labels.invalid')}</Alert>
      )}
      <p className="text-xs text-muted">{t('labels.printHint')}</p>
    </div>
  );
}

/** Page-by-page preview of what will print, scaled to fit the window. */
function Preview({ pages, settings, layout }: { pages: { product: Product; code: string }[][]; settings: LabelSettings; layout: SheetLayout }) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const page = Math.min(index, Math.max(pages.length - 1, 0));
  if (!layout.ok || !pages.length) return null;
  const width = Math.min(320, settings.paper === 'roll' ? layout.pageWidth * PX_PER_MM * 2.5 : 320);
  const scale = width / (layout.pageWidth * PX_PER_MM);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <p className="text-sm font-medium text-ink">{t('labels.preview')}</p>
        <div className="flex items-center gap-1 text-sm text-muted">
          <button type="button" className="rounded p-1 hover:bg-surface-2 disabled:opacity-40" disabled={page === 0} onClick={() => setIndex(page - 1)} aria-label={t('labels.prevPage')}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="tabular">{t('labels.pageOf', { page: page + 1, pages: pages.length })}</span>
          <button
            type="button"
            className="rounded p-1 hover:bg-surface-2 disabled:opacity-40"
            disabled={page >= pages.length - 1}
            onClick={() => setIndex(page + 1)}
            aria-label={t('labels.nextPage')}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="flex justify-center rounded-lg bg-surface-2 p-3">
        <div style={{ width, height: layout.pageHeight * PX_PER_MM * scale }} className="overflow-hidden shadow-md ring-1 ring-black/10">
          <div style={{ transform: `scale(${scale})`, transformOrigin: 'top left' }}>
            <Pages pages={[pages[page]]} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Settings, preview and the Print button for a list of stickers. */
function PrintPanel({ product, codes, onClose }: { product: Product; codes: string[]; onClose: () => void }) {
  const { t } = useI18n();
  const { labels: settings } = usePrintPrefs();
  const layout = sheetLayout(settings);
  const [printing, setPrinting] = useState(false);
  const pages = useMemo(
    () => (layout.ok ? paginate(codes.map((code) => ({ product, code })), layout.perPage) : []),
    [codes, product, layout.ok, layout.perPage],
  );
  const css = layout.ok ? labelCss(settings, layout) : '';
  const tooMany = codes.length > MAX_LABELS;

  function print() {
    if (!layout.ok || !codes.length || tooMany) return;
    // The sheets must be on the page before the print window opens.
    flushSync(() => setPrinting(true));
    window.addEventListener('afterprint', () => setPrinting(false), { once: true });
    window.print();
  }

  return (
    <>
      {css && <style>{css}</style>}
      <div className="mt-4 space-y-4 border-t border-line pt-4">
        <LabelSettingsFields labels={codes.length} />
        {tooMany && <Alert tone="error">{t('barcode.copiesInvalid', { max: MAX_LABELS })}</Alert>}
        <Preview pages={pages} settings={settings} layout={layout} />
      </div>
      <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="outline" onClick={onClose}>
          {t('common.close')}
        </Button>
        <Button icon={Printer} onClick={print} disabled={!layout.ok || !codes.length || tooMany}>
          {t('pieces.printCount', { count: codes.length })}
        </Button>
      </div>
      {printing &&
        createPortal(
          <div className="barcode-sheet">
            <style>{css}</style>
            <Pages pages={pages} />
          </div>,
          document.body,
        )}
    </>
  );
}

/** Which pieces by when they were added: '' = all, 'latest' = the last stock inward, else days back (0 = today). */
type AddedFilter = '' | 'latest' | '0' | '7' | '30';

/**
 * Stickers for a product. Products counted in pieces: one sticker per piece (or more copies), each with
 * that piece's own code, filtered by when it was added and by position (pieces 10 to 20). Products sold
 * by weight have no pieces: copies of the design code.
 */
export function BarcodeModal({ product, onClose }: { product: Product; onClose: () => void }) {
  const { t } = useI18n();
  const perPiece = !byWeight(product);
  return (
    <Modal open onClose={onClose} title={t('barcode.title')} size="lg">
      {perPiece ? <PieceLabels product={product} onClose={onClose} /> : <DesignLabels product={product} onClose={onClose} />}
    </Modal>
  );
}

/** Whole number in [min, max], else null. */
function wholeNumber(v: string, min: number, max: number) {
  const n = Number(v);
  return v.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/** One sticker per piece in stock, each with its own code. */
function PieceLabels({ product, onClose }: { product: Product; onClose: () => void }) {
  const { t, te, lang } = useI18n();
  const { data, loading, error } = useAsync(
    () => api.get<{ data: ProductPiece[] }>(`/products/${product.id}/pieces`).then((r) => r.data),
    [product.id],
  );
  const [added, setAdded] = useState<AddedFilter>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [copies, setCopies] = useState('1');

  // Pieces matching the "Added" filter, oldest first, numbered 1, 2, 3 ...
  const filtered = useMemo(() => {
    const all = data ?? [];
    if (added === '') return all;
    if (added === 'latest') {
      // One stock inward adds its pieces together, with the same time.
      const last = all.reduce((m, p) => (p.createdAt > m ? p.createdAt : m), '');
      return all.filter((p) => p.createdAt === last);
    }
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    since.setDate(since.getDate() - Number(added));
    return all.filter((p) => new Date(p.createdAt) >= since);
  }, [data, added]);

  const n = filtered.length;
  const start = from === '' ? 1 : Number(from);
  const end = to === '' ? n : Number(to);
  const rangeOk = Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end <= n && start <= end;
  const each = wholeNumber(copies, 1, 50);
  const codes = useMemo(() => {
    if (!rangeOk || !each) return [];
    return filtered.slice(start - 1, end).flatMap((p) => Array.from({ length: each }, () => p.barcode));
  }, [filtered, start, end, rangeOk, each]);

  return (
    <div>
      <div className="space-y-4">
        <div className="text-center">
          <p className="mb-2 font-medium text-ink">{product.productName}</p>
          <ProductBarcode code={codes[0] ?? filtered[0]?.barcode ?? product.barcode} />
          <p className="mt-1 text-xs text-muted">{t('pieces.eachOwnCode')}</p>
        </div>

        {loading && !data ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : error ? (
          <Alert tone="error">{te(error)}</Alert>
        ) : !data?.length ? (
          <Alert tone="info">{t('pieces.none')}</Alert>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-4">
              <Select
                label={t('pieces.added')}
                value={added}
                onChange={(e) => {
                  setAdded(e.target.value as AddedFilter);
                  setFrom('');
                  setTo('');
                }}
                options={[
                  { value: '', label: t('pieces.addedAll', { count: data.length }) },
                  { value: 'latest', label: t('pieces.addedLatest') },
                  { value: '0', label: t('products.addedToday') },
                  { value: '7', label: t('products.addedDays', { days: 7 }) },
                  { value: '30', label: t('products.addedDays', { days: 30 }) },
                ]}
              />
              <Input label={t('pieces.from')} type="number" inputMode="numeric" min="1" max={n} step="1" placeholder="1" value={from} onChange={(e) => setFrom(e.target.value)} />
              <Input label={t('pieces.to')} type="number" inputMode="numeric" min="1" max={n} step="1" placeholder={String(n)} value={to} onChange={(e) => setTo(e.target.value)} />
              <Input
                label={t('labels.copiesEach')}
                type="number"
                inputMode="numeric"
                min="1"
                max="50"
                step="1"
                value={copies}
                onChange={(e) => setCopies(e.target.value)}
                error={each ? null : t('labels.range', { min: 1, max: 50 })}
              />
            </div>
            {!rangeOk && n > 0 && <Alert tone="error">{t('pieces.rangeInvalid', { max: n })}</Alert>}

            {/* The pieces in the filter; the ones that will print are highlighted. */}
            <div className="max-h-48 overflow-y-auto rounded-lg border border-line">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-surface-2 text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-3 py-1.5 text-left">#</th>
                    <th className="px-3 py-1.5 text-left">{t('pieces.code')}</th>
                    <th className="px-3 py-1.5 text-right">{t('pieces.addedOn')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filtered.map((p, i) => {
                    const on = rangeOk && i + 1 >= start && i + 1 <= end;
                    return (
                      <tr key={p.id} className={cx('tabular', on ? 'bg-gold-50 text-ink dark:bg-gold-900/30' : 'text-muted')}>
                        <td className="px-3 py-1">{i + 1}</td>
                        <td className="px-3 py-1 font-mono">{p.barcode}</td>
                        <td className="whitespace-nowrap px-3 py-1 text-right text-xs">{formatDateTime(p.createdAt, lang)}</td>
                      </tr>
                    );
                  })}
                  {!n && (
                    <tr>
                      <td colSpan={3} className="px-3 py-4 text-center text-muted">
                        {t('pieces.noneAdded')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      <PrintPanel product={product} codes={codes} onClose={onClose} />
    </div>
  );
}

/** Products sold by weight have no pieces: copies of the design code. */
function DesignLabels({ product, onClose }: { product: Product; onClose: () => void }) {
  const { t } = useI18n();
  const [copies, setCopies] = useState('1');
  const count = wholeNumber(copies, 1, MAX_LABELS);
  const codes = useMemo(() => Array.from({ length: count ?? 0 }, () => product.barcode), [count, product.barcode]);
  return (
    <div>
      <div className="space-y-4">
        <div className="text-center">
          <p className="mb-2 font-medium text-ink">{product.productName}</p>
          <ProductBarcode code={product.barcode} />
        </div>
        <Input
          label={t('barcode.copies')}
          type="number"
          inputMode="numeric"
          min="1"
          max={MAX_LABELS}
          step="1"
          value={copies}
          onChange={(e) => setCopies(e.target.value)}
          error={count ? null : t('barcode.copiesInvalid', { max: MAX_LABELS })}
        />
      </div>
      <PrintPanel product={product} codes={codes} onClose={onClose} />
    </div>
  );
}
