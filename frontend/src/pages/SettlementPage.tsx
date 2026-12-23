import { useParams } from 'react-router-dom';
import { Printer } from 'lucide-react';
import { useI18n } from '../i18n';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import type { Settlement } from '../lib/types';
import { Button, PageLoader } from '../components/ui';
import { SettlementReceipt } from '../components/wholesale/Settlement';

/** Final settlement receipt (Nil bill) of a shopkeeper / line member, ready to print. */
export default function SettlementPage() {
  const { id } = useParams();
  const { t } = useI18n();
  const { data: s, loading } = useAsync(() => api.get<{ data: Settlement }>(`/wholesale/settlements/${id}`).then((r) => r.data), [id]);
  if (loading && !s) return <PageLoader />;
  if (!s) return null;
  return (
    <div>
      <div className="no-print mb-4 flex flex-wrap items-center justify-end gap-2">
        <Button icon={Printer} onClick={() => window.print()}>
          {t('common.print')}
        </Button>
      </div>
      <SettlementReceipt settlement={s} />
    </div>
  );
}
