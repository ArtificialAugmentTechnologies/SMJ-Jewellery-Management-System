import { useI18n } from '../i18n';
import { transliterateName } from '../lib/transliterate';
import { Input } from './ui';

/**
 * Tamil and Hindi spellings of a customer's name. Each box shows the automatic spelling in grey;
 * staff type in it only to correct a wrong spelling. Left empty, the automatic one is used.
 */
export function LocalNameFields({
  name,
  nameTa,
  nameHi,
  onChange,
}: {
  name: string;
  nameTa: string;
  nameHi: string;
  onChange: (v: { nameTa: string; nameHi: string }) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Input
        label={t('customers.nameTa')}
        lang="ta"
        maxLength={120}
        placeholder={name.trim() ? transliterateName(name, 'ta') : ''}
        value={nameTa}
        onChange={(e) => onChange({ nameTa: e.target.value, nameHi })}
      />
      <Input
        label={t('customers.nameHi')}
        lang="hi"
        maxLength={120}
        placeholder={name.trim() ? transliterateName(name, 'hi') : ''}
        value={nameHi}
        onChange={(e) => onChange({ nameTa, nameHi: e.target.value })}
      />
      <p className="-mt-1 text-xs text-muted sm:col-span-2">{t('customers.localNameHint')}</p>
    </div>
  );
}
