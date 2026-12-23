import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { useI18n } from '../i18n';
import { api, ApiError } from '../lib/api';
import { formatDateTime, num } from '../lib/format';
import type { ScanResult } from '../lib/types';
import { ScanInput } from '../components/ScanInput';
import { Alert, Badge, Card, DataTable, PageHeader } from '../components/ui';

interface ScanRow {
  key: number;
  at: string;
  code: string;
  tone: 'success' | 'warning' | 'error';
  message: string;
  productName?: string;
  /** Stock left after the scan. */
  left?: number;
  weight?: string;
}

let rowKey = 1;
const KEEP = 50;

/** Stock going out without a bill: every scan takes one piece off. (Billed pieces are scanned on the bill.) */
export default function ScanPage() {
  const { t, te, lang } = useI18n();
  const [rows, setRows] = useState<ScanRow[]>([]);
  const add = (row: Omit<ScanRow, 'key' | 'at'>) =>
    setRows((list) => [{ ...row, key: rowKey++, at: new Date().toISOString() }, ...list].slice(0, KEEP));

  async function scan(code: string) {
    try {
      const { data } = await api.post<{ data: ScanResult }>('/scan', { barcode: code });
      add({ code, tone: 'success', message: t('scan.done'), productName: data.product.productName, left: data.product.quantity, weight: data.product.weight });
    } catch (err) {
      const details = err instanceof ApiError ? (err.details as { productName?: string } | undefined) : undefined;
      add({
        code,
        tone: 'error',
        message: te(err),
        productName: details?.productName,
        left: err instanceof ApiError && err.code === 'out_of_stock' ? 0 : undefined,
      });
    }
  }

  const latest = rows[0];
  const look = {
    success: { icon: CheckCircle2, box: 'border-emerald-400 bg-emerald-500/10', text: 'text-emerald-600 dark:text-emerald-400' },
    warning: { icon: AlertTriangle, box: 'border-amber-400 bg-amber-500/10', text: 'text-amber-600 dark:text-amber-400' },
    error: { icon: XCircle, box: 'border-red-400 bg-red-500/10', text: 'text-red-600 dark:text-red-400' },
  };
  const Icon = latest && look[latest.tone].icon;

  return (
    <div>
      <PageHeader title={t('scan.title')} subtitle={t('scan.subtitle')} />
      <div className="space-y-5">
        <Alert tone="warning" icon={Info}>
          {t('scan.noBillWarning')}
        </Alert>
        <Card>
          <ScanInput
            autoFocus
            anywhere
            label={t('scan.label')}
            hint={t('scan.hint')}
            onScan={scan}
            onRepeat={(code) => add({ code, tone: 'warning', message: t('scan.repeated') })}
          />
          <div aria-live="assertive">
            {latest && Icon && (
              <div key={latest.key} className={`mt-4 flex items-center gap-4 rounded-xl border p-4 ${look[latest.tone].box}`}>
                <Icon className={`h-9 w-9 shrink-0 ${look[latest.tone].text}`} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-lg font-semibold text-ink">{latest.productName ?? latest.code}</p>
                  <p className={`text-sm font-medium ${look[latest.tone].text}`}>{latest.message}</p>
                </div>
                {latest.left !== undefined && (
                  <div className="text-right">
                    <p className="text-xs text-muted">{t('scan.left')}</p>
                    <p className="tabular text-3xl font-semibold text-ink">{latest.left}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>
        <Card>
          <h2 className="mb-3 text-sm font-semibold text-ink">{t('scan.recent')}</h2>
          <DataTable
            rows={rows}
            rowKey={(r) => r.key}
            empty={t('scan.none')}
            columns={[
              { key: 'd', header: t('common.date'), render: (r) => <span className="whitespace-nowrap">{formatDateTime(r.at, lang)}</span>, hideSm: true },
              { key: 'c', header: t('barcode.code'), render: (r) => <span className="tabular whitespace-nowrap">{r.code}</span> },
              { key: 'p', header: t('items.productName'), render: (r) => r.productName ?? '—' },
              { key: 'w', header: t('invoice.weight'), align: 'right', render: (r) => (r.weight ? num(r.weight).toFixed(3) : '—'), hideSm: true },
              { key: 'l', header: t('scan.left'), align: 'right', render: (r) => r.left ?? '—' },
              { key: 'm', header: t('common.status'), render: (r) => <Badge tone={r.tone === 'success' ? 'green' : r.tone === 'warning' ? 'amber' : 'red'}>{r.message}</Badge> },
            ]}
          />
        </Card>
      </div>
    </div>
  );
}
