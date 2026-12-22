import { Printer } from 'lucide-react';
import { useI18n } from '../../i18n';
import { BILL_PAPERS, printBill, setPrintPrefs, usePrintPrefs } from '../../lib/print';
import { Button, cx } from '../ui';

/** Print the bill, with the paper to print on beside it (3-inch roll by default, or A4). */
export default function PrintBillButton() {
  const { t } = useI18n();
  const { billPaper } = usePrintPrefs();
  return (
    <div className="inline-flex items-center gap-2">
      <Button icon={Printer} onClick={printBill}>
        {t('common.print')}
      </Button>
      <PaperSwitch value={billPaper} />
    </div>
  );
}

/** 80 mm roll / A4 choice; remembered on this computer. */
export function PaperSwitch({ value }: { value: (typeof BILL_PAPERS)[number] }) {
  const { t } = useI18n();
  return (
    <div className="inline-flex rounded-lg border border-line p-0.5 text-xs font-medium" role="group" aria-label={t('print.billPaper')}>
      {BILL_PAPERS.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => setPrintPrefs({ billPaper: p })}
          aria-pressed={value === p}
          title={t(`print.papers.${p}`)}
          className={cx('rounded-md px-2.5 py-1.5', value === p ? 'bg-gold-100 text-gold-800 dark:bg-gold-900/60 dark:text-gold-100' : 'text-muted')}
        >
          {t(`print.papersShort.${p}`)}
        </button>
      ))}
    </div>
  );
}
