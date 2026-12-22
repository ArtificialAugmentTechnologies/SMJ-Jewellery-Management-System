/**
 * Printer settings for this computer: the paper bills are printed on and the size of the barcode
 * stickers. Kept in the browser (each counter has its own printer), so they need no server.
 */
import { useSyncExternalStore } from 'react';
import { cleanLabelSettings, DEFAULT_LABEL_SETTINGS, type LabelSettings } from './labelLayout';

/** thermal = 3-inch (80 mm) receipt roll; a4 = full A4 sheet. */
export const BILL_PAPERS = ['thermal', 'a4'] as const;
export type BillPaper = (typeof BILL_PAPERS)[number];

export interface PrintPrefs {
  billPaper: BillPaper;
  /** Barcode stickers: sticker size and how they are laid out on the paper. */
  labels: LabelSettings;
}

const KEY = 'smj.print';
const DEFAULTS: PrintPrefs = { billPaper: 'thermal', labels: DEFAULT_LABEL_SETTINGS };

function load(): PrintPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<PrintPrefs>;
    return {
      billPaper: BILL_PAPERS.includes(raw.billPaper as BillPaper) ? (raw.billPaper as BillPaper) : DEFAULTS.billPaper,
      labels: cleanLabelSettings(raw.labels),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

let snapshot = load();
const listeners = new Set<() => void>();

export function setPrintPrefs(change: Partial<PrintPrefs>) {
  snapshot = { ...snapshot, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(snapshot));
  } catch {
    // Private mode / storage full: the choice still holds until the page reloads.
  }
  listeners.forEach((l) => l());
}

export function usePrintPrefs(): PrintPrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

/** Width of the 3-inch roll and the part a thermal head prints on. */
export const THERMAL_MM = { paper: 80, printable: 72 };

/**
 * Prints the bill on the chosen paper. On the thermal roll the page is made exactly as long as the
 * bill, so the printer feeds and cuts right after it instead of after a full A4 length.
 */
export function printBill() {
  const receipt = document.querySelector<HTMLElement>('.thermal-sheet');
  if (snapshot.billPaper !== 'thermal' || !receipt) {
    window.print();
    return;
  }
  // Measured at its print width; px → mm at the CSS 96 dpi, plus a little feed before the cut.
  receipt.classList.add('thermal-measure');
  const heightMm = Math.ceil((receipt.scrollHeight * 25.4) / 96) + 10;
  receipt.classList.remove('thermal-measure');
  const style = document.createElement('style');
  style.textContent = `@media print { @page { size: ${THERMAL_MM.paper}mm ${heightMm}mm; margin: 0; } }`;
  document.head.appendChild(style);
  document.documentElement.classList.add('print-thermal');
  const done = () => {
    style.remove();
    document.documentElement.classList.remove('print-thermal');
  };
  window.addEventListener('afterprint', done, { once: true });
  window.print();
}
