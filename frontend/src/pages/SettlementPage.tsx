import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Printer } from 'lucide-react';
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
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
        <Link to={`/wholesale/parties/${s.party_id}?tab=settlement`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
          <ArrowLeft className="h-4 w-4" /> {s.party_name}
        </Link>
        <Button icon={Printer} onClick={() => window.print()}>
          {t('common.print')}
        </Button>
      </div>
      <SettlementReceipt settlement={s} />
    </div>
  );
}
