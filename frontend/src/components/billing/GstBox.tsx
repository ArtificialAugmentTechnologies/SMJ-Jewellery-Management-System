import { useI18n } from '../../i18n';
import { formatMoney } from '../../lib/format';
import { paiseToNumber } from '../../lib/money';
import { STORE } from '../../lib/store';
import { GSTIN_RE, type GstType } from '../../lib/types';
import { Input, cx } from '../ui';

const SELLER_GSTIN_KEY = 'smj.sellerGstin';
/** The shop GSTIN typed last time (so it is entered once), else the one configured for the store. */
export function rememberedSellerGstin() {
  try {
    return localStorage.getItem(SELLER_GSTIN_KEY) || STORE.gstin;
  } catch {
    return STORE.gstin;
  }
}
export function rememberSellerGstin(gstin: string) {
  if (!gstin) return;
  try {
    localStorage.setItem(SELLER_GSTIN_KEY, gstin);
  } catch {
    // Storage blocked: the GSTIN is simply typed again next time.
  }
}

/** A ticked GSTIN box: its value to save, and whether it is wrong. */
export function checkGstin(on: boolean, text: string) {
  const value = on ? text.trim().toUpperCase() : '';
  return { value, invalid: on && !GSTIN_RE.test(value) };
}

/** A GSTIN starts with the state code; Tamil Nadu is 33. Warn (don't block) when it doesn't fit the GST chosen. */
export function gstinStateHint(gstType: GstType, gstin: string) {
  if (!GSTIN_RE.test(gstin)) return null;
  if (gstType === 'cgst_sgst' && !gstin.startsWith('33')) return 'totals.gstinOtherState';
  if (gstType === 'igst' && gstin.startsWith('33')) return 'totals.gstinTamilNadu';
  return null;
}

export interface GstinField {
  label: string;
  on: boolean;
  onToggle: (on: boolean) => void;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  hint?: string;
}

/** GST choice (none / CGST & SGST / IGST) and the GST numbers printed on the bill. Used by sales and purchase bills. */
export function GstBox({
  gstType,
  onGstType,
  gst,
  hints = 'gstTypes',
  gstins,
}: {
  gstType: GstType;
  onGstType: (g: GstType) => void;
  /** GST in paise. */
  gst: bigint;
  /** i18n group for the line under each choice. */
  hints?: 'gstTypes' | 'purchase.gstTypes';
  gstins: GstinField[];
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2 rounded-xl border border-line p-3">
      <p className="text-sm font-medium text-ink">{t('totals.gst')}</p>
      {/* Two columns: No GST beside IGST, then CGST & SGST across the full width below them. */}
      <div role="radiogroup" aria-label={t('totals.gst')} className="grid gap-2 sm:grid-cols-2">
        {(['none', 'igst', 'cgst_sgst'] as GstType[]).map((g) => (
          <label
            key={g}
            className={cx(
              'flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors',
              g === 'cgst_sgst' && 'sm:col-span-2',
              gstType === g ? 'border-gold-400 bg-gold-50 dark:bg-gold-900/30' : 'border-line hover:border-gold-300',
            )}
          >
            <input
              type="radio"
              name="gst-type"
              checked={gstType === g}
              onChange={() => onGstType(g)}
              className="mt-0.5 h-4 w-4 accent-gold-600"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-ink">{t(`gstTypes.${g}`)}</span>
              <span className="block text-xs text-muted">{t(`${hints}.${g}Hint`)}</span>
            </span>
            {gstType === g && g !== 'none' && (
              <span className="tabular text-right text-xs text-muted">
                {g === 'cgst_sgst' ? (
                  <>
                    {t('totals.cgst')} 1.5%: {formatMoney(paiseToNumber(gst - gst / 2n))}
                    <br />
                    {t('totals.sgst')} 1.5%: {formatMoney(paiseToNumber(gst / 2n))}
                  </>
                ) : (
                  <>
                    {t('totals.igst')} 3%: {formatMoney(paiseToNumber(gst))}
                  </>
                )}
              </span>
            )}
          </label>
        ))}
      </div>

      {/* GST numbers printed on the bill. */}
      <div className="grid gap-2 pt-1 sm:grid-cols-2">
        {gstins.map((f) => (
          <div key={f.label} className="rounded-lg border border-line px-3 py-2.5">
            <label className="flex cursor-pointer items-center gap-3 text-sm font-medium text-ink">
              <input type="checkbox" checked={f.on} onChange={(e) => f.onToggle(e.target.checked)} className="h-4 w-4 accent-gold-600" />
              {f.label}
            </label>
            {f.on && (
              <Input
                wrapClassName="mt-2"
                aria-label={f.label}
                placeholder="33ABCDE1234F1Z5"
                maxLength={15}
                value={f.value}
                onChange={(e) => f.onChange(e.target.value.toUpperCase())}
                error={f.value ? f.error : null}
                hint={f.hint}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
