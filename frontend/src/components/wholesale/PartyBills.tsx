import { useNavigate } from 'react-router-dom';
import { Printer, Receipt } from 'lucide-react';
import { useI18n } from '../../i18n';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { formatDate, formatMoney, num } from '../../lib/format';
import { formatGrams, formatKg } from '../../lib/silver';
import type { PartyBill } from '../../lib/types';
import { Badge, Button, Card, CardHeader, DataTable } from '../ui';

/** A customer's silver bills, each with its own pure-silver balance, and the total across them. */
export function PartyBills({ partyId }: { partyId: number }) {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const { data, loading } = useAsync(() => api.get<{ data: PartyBill[] }>(`/wholesale/parties/${partyId}/bills`).then((r) => r.data), [partyId]);
  const bills = data ?? [];
  const total = bills.reduce((a, b) => a + num(b.pure_outstanding), 0);
  const totalAmount = bills.reduce((a, b) => a + num(b.amount_outstanding), 0);

  return (
    <Card>
      <CardHeader
        title={t('statement.bills')}
        subtitle={t('billAccount.billsHint')}
        icon={Receipt}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" icon={Printer} onClick={() => navigate(`/wholesale/parties/${partyId}/statement`)}>
              {t('statement.print')}
            </Button>
            <Button size="sm" icon={Receipt} onClick={() => navigate(`/wholesale/new-bill?party=${partyId}`)}>
              {t('wholesale.newBill')}
            </Button>
          </div>
        }
      />
      <DataTable
        rows={bills}
        loading={loading && !data}
        rowKey={(r) => r.id}
        onRowClick={(r) => navigate(`/wholesale/bills/${r.id}`)}
        empty={t('billAccount.noBills')}
        columns={[
          {
            key: 'n',
            header: t('invoice.number'),
            render: (r) => (
              <div>
                <p className="font-medium">{r.invoice_number}</p>
                {num(r.children) > 0 && <p className="text-xs text-muted">{t('childBill.count', { count: num(r.children) })}</p>}
              </div>
            ),
          },
          { key: 'd', header: t('common.date'), render: (r) => formatDate(r.invoice_date, lang) },
          { key: 'o', header: t('billAccount.original'), align: 'right', render: (r) => formatGrams(r.original_pure) },
          { key: 'c', header: t('silver.pureReceived'), align: 'right', hideSm: true, render: (r) => formatGrams(r.pure_credit) },
          {
            key: 'b',
            header: t('silver.pureOutstanding'),
            align: 'right',
            render: (r) => (
              <span className={num(r.pure_outstanding) > 0 ? 'tabular font-semibold text-amber-700 dark:text-amber-300' : 'tabular'}>
                {formatGrams(r.pure_outstanding)}
              </span>
            ),
          },
          {
            key: 'm',
            header: t('billAccount.amountOutstanding'),
            align: 'right',
            hideSm: true,
            render: (r) => <span className="tabular">{formatMoney(r.amount_outstanding ?? 0)}</span>,
          },
          {
            key: 's',
            header: t('common.status'),
            hideSm: true,
            render: (r) => (num(r.pure_outstanding) > 0 ? <Badge tone="amber">{t('billAccount.statusOpen')}</Badge> : <Badge tone="green">{t('billAccount.cleared')}</Badge>),
          },
        ]}
      />
      {bills.length > 0 && (
        <div className="tabular mt-3 flex justify-end gap-3 rounded-lg bg-surface-2/70 px-3 py-2 text-sm">
          <span className="text-muted">{t('statement.totalOutstanding')}</span>
          <span className="font-semibold text-ink">
            {formatGrams(total)} · {formatKg(total)} · {formatMoney(totalAmount)}
          </span>
        </div>
      )}
    </Card>
  );
}
