/**
 * Layout of barcode stickers on paper, in millimetres: how many fit across and down a sheet, and which
 * stickers go on which page. Pure functions, so the page count can be checked without printing.
 */

/** Sheet sizes (portrait, mm). 'roll' = a label printer: one sticker per label on the roll. */
export const PAPERS = {
  A4: { width: 210, height: 297 },
  A5: { width: 148, height: 210 },
  Letter: { width: 215.9, height: 279.4 },
} as const;
export type SheetPaper = keyof typeof PAPERS;
export type Paper = SheetPaper | 'roll';
export const PAPER_OPTIONS: Paper[] = ['A4', 'A5', 'Letter', 'roll'];

export interface LabelSettings {
  paper: Paper;
  /** Sticker size. */
  width: number;
  height: number;
  /** Blank edge around the sheet. */
  margin: number;
  /** Space between stickers across (X) and down (Y). */
  gapX: number;
  gapY: number;
}

/** A4 sheet of 40 × 25 mm stickers: 4 across, 10 down, 40 a page. */
export const DEFAULT_LABEL_SETTINGS: LabelSettings = { paper: 'A4', width: 40, height: 25, margin: 10, gapX: 3, gapY: 2 };

export const LABEL_PRESETS = [
  { id: '40x25', width: 40, height: 25 },
  { id: '30x15', width: 30, height: 15 },
] as const;

/** Allowed ranges, so a sticker can still hold a readable barcode. */
export const LIMITS = {
  width: { min: 20, max: 120 },
  height: { min: 12, max: 100 },
  margin: { min: 0, max: 30 },
  gapX: { min: 0, max: 20 },
  gapY: { min: 0, max: 20 },
} as const;

export type LayoutError = 'invalid_number' | 'out_of_range' | 'does_not_fit';

export interface SheetLayout {
  ok: boolean;
  error?: LayoutError;
  /** The field that is wrong, for out_of_range. */
  field?: keyof typeof LIMITS;
  cols: number;
  rows: number;
  perPage: number;
  /** The page as printed (the sticker itself for a roll). */
  pageWidth: number;
  pageHeight: number;
  margin: number;
}

/** Rounding slack, so 4 × 40 mm + 3 × 3 mm exactly filling a width still counts as fitting. */
const EPS = 1e-6;

export function sheetLayout(s: LabelSettings): SheetLayout {
  const bad = (error: LayoutError, field?: keyof typeof LIMITS): SheetLayout => ({
    ok: false, error, field, cols: 0, rows: 0, perPage: 0, pageWidth: 0, pageHeight: 0, margin: 0,
  });
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const v = s[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return bad('invalid_number', key);
    if (v < LIMITS[key].min || v > LIMITS[key].max) return bad('out_of_range', key);
  }
  if (s.paper === 'roll') {
    return { ok: true, cols: 1, rows: 1, perPage: 1, pageWidth: s.width, pageHeight: s.height, margin: 0 };
  }
  const paper = PAPERS[s.paper];
  if (!paper) return bad('invalid_number');
  const usableW = paper.width - 2 * s.margin;
  const usableH = paper.height - 2 * s.margin;
  // n stickers need n × size + (n − 1) × gap.
  const cols = Math.max(0, Math.floor((usableW + s.gapX + EPS) / (s.width + s.gapX)));
  const rows = Math.max(0, Math.floor((usableH + s.gapY + EPS) / (s.height + s.gapY)));
  if (cols < 1 || rows < 1) return bad('does_not_fit');
  return { ok: true, cols, rows, perPage: cols * rows, pageWidth: paper.width, pageHeight: paper.height, margin: s.margin };
}

/** Splits the stickers into pages of `perPage`, in order: left to right, then top to bottom. */
export function paginate<T>(items: T[], perPage: number): T[][] {
  if (perPage < 1) return [];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += perPage) pages.push(items.slice(i, i + perPage));
  return pages;
}

export function pageCount(labels: number, perPage: number) {
  return perPage < 1 || labels < 1 ? 0 : Math.ceil(labels / perPage);
}

/** Type sizes (pt) and barcode height (mm) that fit the sticker's height. */
export function labelMetrics(s: Pick<LabelSettings, 'width' | 'height'>) {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const padY = clamp(s.height * 0.05, 0.8, 1.5);
  // Side padding keeps the barcode's quiet zone clear of the sticker edge.
  const padX = clamp(s.width * 0.05, 1.5, 3);
  return {
    padX,
    padY,
    nameFont: Number(clamp(s.height * 0.32, 5, 8.5).toFixed(1)),
    smallFont: Number(clamp(s.height * 0.27, 4.5, 7).toFixed(1)),
    barcodeWidth: s.width - 2 * padX,
    barcodeHeight: Number(clamp(s.height * 0.38, 5, 22).toFixed(1)),
  };
}

/**
 * Styles for the sticker sheets, in physical millimetres (markup: .barcode-sheet > .barcode-page >
 * .barcode-label). On screen they shape the preview; when printing, only the sheets are shown, one page
 * per sheet, and no sticker is split across pages.
 */
export function labelCss(s: LabelSettings, layout: SheetLayout) {
  const m = labelMetrics(s);
  const roll = s.paper === 'roll';
  return `
.barcode-sheet { display: none; }
.barcode-page {
  box-sizing: border-box; width: ${layout.pageWidth}mm; height: ${layout.pageHeight}mm; padding: ${layout.margin}mm;
  display: grid; grid-template-columns: repeat(${layout.cols}, ${s.width}mm); grid-auto-rows: ${s.height}mm;
  column-gap: ${roll ? 0 : s.gapX}mm; row-gap: ${roll ? 0 : s.gapY}mm;
  align-content: start; justify-content: start; overflow: hidden; background: #fff;
}
.barcode-label {
  box-sizing: border-box; width: ${s.width}mm; height: ${s.height}mm; padding: ${m.padY}mm ${m.padX}mm;
  display: flex; flex-direction: column; align-items: center; justify-content: space-between;
  overflow: hidden; break-inside: avoid; page-break-inside: avoid; color: #000; background: #fff;
  font-family: Arial, 'Noto Sans Tamil', 'Noto Sans Devanagari', sans-serif; line-height: 1.15; text-align: center;
}
.barcode-label p { margin: 0; width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.barcode-label-name { font-size: ${m.nameFont}pt; font-weight: 700; }
.barcode-label-code { font-size: ${m.smallFont}pt; letter-spacing: 0.3pt; }
.barcode-label-info { font-size: ${m.smallFont}pt; }
.barcode-label-bars { flex: none; width: ${m.barcodeWidth}mm; height: ${m.barcodeHeight}mm; }
.barcode-label-bars svg { display: block; width: 100%; height: 100%; }
@media print {
  @page { size: ${layout.pageWidth}mm ${layout.pageHeight}mm; margin: 0; }
  html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
  body > *:not(.barcode-sheet) { display: none !important; }
  .barcode-sheet { display: block; }
  .barcode-sheet, .barcode-sheet * { visibility: visible !important; }
  /* A hair shorter than the paper, so rounding never pushes a sheet onto an extra blank page. */
  .barcode-sheet .barcode-page { height: ${(layout.pageHeight - 0.3).toFixed(2)}mm; break-after: page; page-break-after: always; break-inside: avoid; }
  .barcode-sheet .barcode-page:last-child { break-after: auto; page-break-after: auto; }
}`;
}

/** Settings read back from storage: anything missing or broken falls back to the default. */
export function cleanLabelSettings(raw: unknown): LabelSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof LabelSettings, unknown>>;
  const out = { ...DEFAULT_LABEL_SETTINGS };
  if (PAPER_OPTIONS.includes(r.paper as Paper)) out.paper = r.paper as Paper;
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const v = Number(r[key]);
    if (r[key] !== undefined && Number.isFinite(v) && v >= LIMITS[key].min && v <= LIMITS[key].max) out[key] = v;
  }
  return sheetLayout(out).ok ? out : { ...DEFAULT_LABEL_SETTINGS };
}
