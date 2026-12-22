import { useState, type FormEvent } from 'react';
import { KeyRound, Palette, Pencil, Printer, Store, UserPlus, Users } from 'lucide-react';
import { useI18n } from '../i18n';
import { useAuth, useTheme, useToast } from '../context/AppProviders';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { digitsOnly, formatDate } from '../lib/format';
import { saveStoreDetails, useStoreDetails, type StoreDetails } from '../lib/store';
import type { Role } from '../lib/types';
import { Badge, Button, Card, CardHeader, DataTable, InfoRow, Input, Modal, PageHeader, Select, cx } from '../components/ui';
import { LanguageToggle } from '../components/layout/AppLayout';
import { PaperSwitch } from '../components/billing/PrintBillButton';
import { LabelSettingsFields } from '../components/BarcodeLabels';
import { usePrintPrefs } from '../lib/print';

interface UserRow {
  id: number;
  name: string;
  email: string;
  mobileNumber: string | null;
  role: Role;
  isActive: boolean;
  createdAt: string;
}

const PASSWORD_RE = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;

export default function SettingsPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const { theme, setTheme } = useTheme();

  return (
    <div>
      <PageHeader title={t('settings.title')} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('settings.preferences')} icon={Palette} />
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm font-medium text-ink">{t('common.language')}</span>
              <LanguageToggle />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm font-medium text-ink">{t('common.theme')}</span>
              <div className="inline-flex rounded-lg border border-line p-0.5 text-xs font-medium">
                {(['light', 'dark'] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => setTheme(m)}
                    aria-pressed={theme === m}
                    className={cx('rounded-md px-3 py-1.5', theme === m ? 'bg-gold-100 text-gold-800 dark:bg-gold-900/60 dark:text-gold-100' : 'text-muted')}
                  >
                    {t(`common.${m}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </Card>
        <PrintingCard />
        <ChangePassword />
        <StoreCard />
        {isAdmin && <UsersCard />}
      </div>
    </div>
  );
}

/** Bill paper and sticker size for the printers on this computer. */
function PrintingCard() {
  const { t } = useI18n();
  const { billPaper } = usePrintPrefs();
  return (
    <Card>
      <CardHeader title={t('print.title')} subtitle={t('print.thisComputer')} icon={Printer} />
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-ink">{t('print.billPaper')}</p>
            <p className="text-xs text-muted">{t(`print.papers.${billPaper}`)}</p>
          </div>
          <PaperSwitch value={billPaper} />
        </div>
        <div className="border-t border-line pt-4">
          <p className="mb-3 text-sm font-medium text-ink">{t('labels.title')}</p>
          <LabelSettingsFields />
        </div>
      </div>
    </Card>
  );
}

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Shop details printed on bills; admins can edit them. */
function StoreCard() {
  const { t, te } = useI18n();
  const notify = useToast();
  const { isAdmin } = useAuth();
  const store = useStoreDetails();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<StoreDetails>(store);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const open = () => {
    setForm(store);
    setErrors({});
    setEditing(true);
  };
  const set = (k: keyof StoreDetails, value: string) => {
    setForm((f) => ({ ...f, [k]: value }));
    setErrors((e) => ({ ...e, [k]: '' }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!form.name.trim()) errs.name = t('errors.required');
    if (form.email.trim() && !EMAIL_RE.test(form.email.trim())) errs.email = t('errors.invalid_email');
    if (form.gstin.trim() && !GSTIN_RE.test(form.gstin.trim().toUpperCase())) errs.gstin = t('totals.gstinInvalid');
    setErrors(errs);
    if (Object.values(errs).some(Boolean)) return;
    setSaving(true);
    try {
      await saveStoreDetails(form);
      notify(t('settings.storeSaved'));
      setEditing(false);
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title={t('settings.store')}
        subtitle={t('settings.storeHint')}
        icon={Store}
        actions={
          isAdmin && (
            <Button variant="outline" size="sm" icon={Pencil} onClick={open}>
              {t('common.edit')}
            </Button>
          )
        }
      />
      <InfoRow label={t('common.name')} value={store.name} />
      <InfoRow label={t('common.address')} value={store.address || '—'} />
      <InfoRow label={t('common.mobile')} value={store.phone || '—'} />
      <InfoRow label={t('common.email')} value={store.email || '—'} />
      <InfoRow label="GSTIN" value={store.gstin || '—'} />

      <Modal
        open={editing}
        onClose={() => setEditing(false)}
        title={t('settings.editStore')}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="store-form" loading={saving}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form id="store-form" onSubmit={submit} className="space-y-3">
          <Input label={t('common.name')} required maxLength={120} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} autoFocus />
          <Input label={t('common.address')} maxLength={300} value={form.address} onChange={(e) => set('address', e.target.value)} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label={t('common.mobile')} inputMode="tel" maxLength={20} value={form.phone} onChange={(e) => set('phone', e.target.value)} />
            <Input label={t('common.email')} type="email" maxLength={255} value={form.email} onChange={(e) => set('email', e.target.value)} error={errors.email} />
          </div>
          <Input
            label="GSTIN"
            maxLength={15}
            placeholder="33ABCDE1234F1Z5"
            value={form.gstin}
            onChange={(e) => set('gstin', e.target.value.toUpperCase())}
            error={errors.gstin}
          />
        </form>
      </Modal>
    </Card>
  );
}

function ChangePassword() {
  const { t, te } = useI18n();
  const notify = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const mismatch = confirm && next !== confirm ? t('settings.passwordMismatch') : null;
  const weak = next && !PASSWORD_RE.test(next) ? t('settings.passwordHint') : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mismatch || weak) return;
    setSaving(true);
    try {
      await api.post('/auth/change-password', { current_password: current, new_password: next });
      notify(t('settings.passwordChanged'));
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader title={t('settings.changePassword')} icon={KeyRound} />
      <form onSubmit={submit} className="space-y-3">
        <Input label={t('settings.currentPassword')} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Input label={t('settings.newPassword')} type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} hint={t('settings.passwordHint')} error={weak} />
        <Input label={t('settings.confirmPassword')} type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} error={mismatch} />
        <div className="flex justify-end">
          <Button type="submit" loading={saving} disabled={!!mismatch || !!weak}>
            {t('common.update')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function UsersCard() {
  const { t, lang } = useI18n();
  const { user: me } = useAuth();
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const { data, loading, reload } = useAsync(() => api.get<{ data: UserRow[] }>('/users').then((r) => r.data), []);
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title={t('settings.users')}
        icon={Users}
        actions={
          <Button icon={UserPlus} size="sm" onClick={() => setEditing('new')}>
            {t('settings.addUser')}
          </Button>
        }
      />
      <DataTable
        rows={data ?? []}
        loading={loading && !data}
        rowKey={(r) => r.id}
        columns={[
          {
            key: 'n',
            header: t('common.name'),
            render: (r) => (
              <div>
                <p className="font-medium">
                  {r.name} {r.id === me?.id && <span className="text-xs text-muted">({t('settings.you')})</span>}
                </p>
                <p className="text-xs text-muted">{r.email}</p>
              </div>
            ),
          },
          { key: 'r', header: t('settings.role'), render: (r) => <Badge tone={r.role === 'admin' ? 'gold' : 'blue'}>{t(`roles.${r.role}`)}</Badge> },
          { key: 's', header: t('common.status'), render: (r) => <Badge tone={r.isActive ? 'green' : 'slate'}>{r.isActive ? t('common.active') : t('common.inactive')}</Badge> },
          { key: 'c', header: t('common.date'), render: (r) => formatDate(r.createdAt, lang), hideSm: true },
          {
            key: 'a',
            header: '',
            align: 'right',
            render: (r) => (
              <button onClick={() => setEditing(r)} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink" aria-label={t('common.edit')}>
                <Pencil className="h-4 w-4" />
              </button>
            ),
          },
        ]}
      />
      <UserModal
        user={editing === 'new' ? null : editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
    </Card>
  );
}

function UserModal({ user, open, onClose, onSaved }: { user: UserRow | null; open: boolean; onClose: () => void; onSaved: () => void }) {
  const { t, te } = useI18n();
  const notify = useToast();
  const [f, setF] = useState({ name: '', email: '', mobile_number: '', role: 'staff' as Role, password: '', is_active: true });
  const [saving, setSaving] = useState(false);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const marker = open ? String(user?.id ?? 'new') : null;
  if (marker !== openedFor) {
    setOpenedFor(marker);
    if (open)
      setF({
        name: user?.name ?? '',
        email: user?.email ?? '',
        mobile_number: user?.mobileNumber ?? '',
        role: user?.role ?? 'staff',
        password: '',
        is_active: user?.isActive ?? true,
      });
  }
  const weak = f.password && !PASSWORD_RE.test(f.password) ? t('settings.passwordHint') : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (weak || (!user && !f.password)) return;
    setSaving(true);
    try {
      if (user) {
        await api.patch(`/users/${user.id}`, {
          name: f.name,
          mobile_number: f.mobile_number || null,
          role: f.role,
          is_active: f.is_active,
          ...(f.password && { password: f.password }),
        });
      } else {
        await api.post('/users', { name: f.name, email: f.email, mobile_number: f.mobile_number || null, role: f.role, password: f.password });
      }
      notify(t('settings.userSaved'));
      onSaved();
    } catch (err) {
      notify(te(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={user ? t('settings.editUser') : t('settings.addUser')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="user-form" loading={saving} disabled={!!weak}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="user-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Input label={t('common.name')} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} wrapClassName="sm:col-span-2" />
        <Input label={t('common.email')} type="email" required disabled={!!user} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <Input label={t('common.mobile')} inputMode="numeric" value={f.mobile_number} onChange={(e) => setF({ ...f, mobile_number: digitsOnly(e.target.value) })} />
        <Select
          label={t('settings.role')}
          value={f.role}
          onChange={(e) => setF({ ...f, role: e.target.value as Role })}
          options={(['staff', 'admin'] as const).map((r) => ({ value: r, label: t(`roles.${r}`) }))}
        />
        <Input
          label={user ? t('settings.resetPassword') : t('settings.password')}
          type="password"
          autoComplete="new-password"
          required={!user}
          value={f.password}
          onChange={(e) => setF({ ...f, password: e.target.value })}
          error={weak}
          hint={t('settings.passwordHint')}
        />
        {user && (
          <label className="flex items-center gap-2 text-sm text-ink sm:col-span-2">
            <input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} className="h-4 w-4 accent-gold-600" />
            {t('common.active')}
          </label>
        )}
      </form>
    </Modal>
  );
}
