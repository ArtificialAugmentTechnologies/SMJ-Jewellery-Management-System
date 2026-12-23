import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  BarChart3,
  Check,
  ChevronDown,
  Coins,
  Gem,
  Languages,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PackagePlus,
  Receipt,
  Settings,
  ShoppingBag,
  ScanBarcode,
  ShoppingCart,
  Store,
  Sun,
  Truck,
  Users,
  X,
} from 'lucide-react';
import { LANGS, useI18n, type Lang } from '../../i18n';
import { useAuth, useMode, useRate, useTheme, type Mode } from '../../context/AppProviders';
import { formatMoney } from '../../lib/format';
import { loadStoreDetails } from '../../lib/store';
import { phoneAllows, useIsPhone } from '../../lib/hooks';
import { goldRateText } from '../../lib/types';
import { cx } from '../ui';
import { DailyRateReminder, OPEN_RATE_REMINDER_EVENT, isRateStale } from './DailyRateReminder';

/** Developer credit shown in the sidebar and on the login page (not translated: it is a company name). */
export const CREDIT = 'Created by Artificial Augment Technologies';

export function Logo({ size = 40 }: { size?: number }) {
  return <img src="/logo-mark.png" width={size} height={size} alt="SMJ Jewellery" className="shrink-0 rounded-lg object-cover" />;
}

/** `only` = the menu item belongs to one mode and is hidden in the others; `hideIn` = hidden in these modes. */
const NAV: { to: string; key: string; icon: typeof LayoutDashboard; end?: boolean; only?: Mode; hideIn?: Mode[] }[] = [
  { to: '/', key: 'nav.dashboard', icon: LayoutDashboard, end: true },
  { to: '/retail', key: 'nav.retail', icon: ShoppingBag, only: 'retail' },
  { to: '/wholesale', key: 'nav.wholesale', icon: Truck, only: 'wholesale' },
  { to: '/purchase', key: 'nav.purchase', icon: ShoppingCart, only: 'purchase' },
  { to: '/customers', key: 'nav.customers', icon: Users, only: 'retail' },
  { to: '/external-purchases', key: 'nav.external', icon: Store, only: 'retail' },
  { to: '/products', key: 'nav.products', icon: Gem, hideIn: ['purchase'] },
  { to: '/scan', key: 'nav.scan', icon: ScanBarcode, hideIn: ['purchase'] },
  { to: '/stock', key: 'nav.stock', icon: PackagePlus, hideIn: ['purchase'] },
  { to: '/gold-rate', key: 'nav.goldRate', icon: Coins, hideIn: ['purchase'] },
  { to: '/billing', key: 'nav.billing', icon: Receipt },
  { to: '/reports', key: 'nav.reports', icon: BarChart3 },
  { to: '/settings', key: 'nav.settings', icon: Settings },
];

const LANG_LABELS: Record<Lang, { native: string; english: string }> = {
  en: { native: 'English', english: 'English' },
  hi: { native: 'हिन्दी', english: 'Hindi' },
  ta: { native: 'தமிழ்', english: 'Tamil' },
};

/** Language dropdown listing every supported language. */
export function LanguageToggle({ compact = false }: { compact?: boolean }) {
  const { lang, setLang, t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('common.language')}
        className="flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium text-ink transition-colors hover:bg-surface-2"
      >
        <Languages className="h-4 w-4 text-gold-600 dark:text-gold-300" />
        <span className={compact ? 'max-sm:hidden' : undefined}>{LANG_LABELS[lang].native}</span>
        <ChevronDown className={cx('h-3.5 w-3.5 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <ul
          role="listbox"
          aria-label={t('common.language')}
          className="animate-fade-in absolute right-0 z-50 mt-2 w-48 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-xl shadow-black/10"
        >
          {LANGS.map((l) => (
            <li key={l} role="option" aria-selected={lang === l}>
              <button
                type="button"
                onClick={() => {
                  setLang(l);
                  setOpen(false);
                }}
                className={cx(
                  'flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors',
                  lang === l ? 'bg-gold-50 text-gold-800 dark:bg-gold-900/40 dark:text-gold-100' : 'text-ink hover:bg-surface-2',
                )}
              >
                <span className="font-medium">{LANG_LABELS[l].native}</span>
                <span className="flex items-center gap-1.5 text-xs text-muted">
                  {l !== 'en' && LANG_LABELS[l].english}
                  {lang === l && <Check className="h-4 w-4 text-gold-600 dark:text-gold-300" />}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const { t } = useI18n();
  return (
    <button
      onClick={toggle}
      className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-muted transition-colors hover:text-ink"
      aria-label={theme === 'dark' ? t('common.light') : t('common.dark')}
      title={theme === 'dark' ? t('common.light') : t('common.dark')}
    >
      {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}

/** The page sections that belong to one mode only. */
function modeOfPath(path: string): Mode | null {
  if (path.startsWith('/retail') || path.startsWith('/customers') || path.startsWith('/external-purchases')) return 'retail';
  if (path.startsWith('/wholesale')) return 'wholesale';
  if (path.startsWith('/purchase')) return 'purchase';
  return null;
}

/** Retail / Wholesale switch in the top bar. Switching away from a page of the other mode returns to the dashboard. */
function ModeSwitch() {
  const { mode, setMode } = useMode();
  const phone = useIsPhone();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const choose = (m: Mode) => {
    if (m === mode) return;
    setMode(m);
    // Purchase is a billing screen of its own: open it straight away.
    if (m === 'purchase') return navigate('/purchase');
    const owner = modeOfPath(location.pathname);
    if (owner && owner !== m) navigate('/');
  };
  return (
    <div
      role="radiogroup"
      aria-label={t('dashboard.switchMode')}
      className="order-last flex w-full rounded-xl border border-line bg-surface p-1 shadow-sm sm:order-0 sm:w-auto"
    >
      {([
        ['retail', ShoppingBag],
        ['wholesale', Truck],
        ['purchase', ShoppingCart],
      ] as const)
        .filter(([m]) => !(phone && m === 'purchase'))
        .map(([m, Icon]) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          onClick={() => choose(m)}
          className={cx(
            'flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-base font-medium transition-colors sm:flex-none sm:px-4 sm:py-1.5 sm:text-sm',
            mode === m ? 'sidebar-gradient text-white shadow-sm' : 'text-muted hover:bg-surface-2 hover:text-ink',
          )}
        >
          <Icon className="h-4 w-4" />
          <span>{t(`invoiceTypes.${m}`)}</span>
        </button>
      ))}
    </div>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useI18n();
  const { user, logout } = useAuth();
  const { mode } = useMode();
  const phone = useIsPhone();
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-16 shrink-0 items-center gap-3 px-5">
        <Logo size={40} />
        <div className="min-w-0">
          <p className="font-display text-lg font-semibold leading-tight text-white">{t('app.name')}</p>
          <p className="text-[11px] leading-tight text-white/70">{t('app.tagline')}</p>
        </div>
      </div>
      <div className="glow-line glow-line-light" aria-hidden />
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-4" aria-label={t('nav.menu')}>
        {NAV.filter((n) => (!n.only || n.only === mode) && !n.hideIn?.includes(mode) && (!phone || phoneAllows(n.to))).map(({ to, key, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) =>
              cx(
                'group flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-all',
                isActive
                  ? 'bg-white/20 text-white shadow-sm ring-1 ring-white/25'
                  : 'text-white/75 hover:bg-white/10 hover:text-white',
              )
            }
          >
            {({ isActive }) => (
              <>
                <Icon className={cx('h-[18px] w-[18px] shrink-0', isActive ? 'text-white' : '')} />
                <span className="truncate">{t(key)}</span>
              </>
            )}
          </NavLink>
        ))}
      </nav>
      <p className="whitespace-nowrap px-3 pb-3 text-center text-[10px] tracking-tight text-white/60">{CREDIT}</p>
      <div className="border-t border-white/15 p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/20 text-sm font-semibold text-white">
            {user?.name?.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-white">{user?.name}</p>
            <p className="text-xs text-white/70">{user ? t(`roles.${user.role}`) : ''}</p>
          </div>
          <button onClick={logout} className="rounded-lg p-2 text-white/75 hover:bg-white/10 hover:text-white" title={t('nav.signOut')} aria-label={t('nav.signOut')}>
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

function RatePill() {
  const { rate } = useRate();
  const { t } = useI18n();
  if (!rate) {
    return (
      <NavLink to="/gold-rate" className="hidden rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 sm:block dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
        {t('rate.todayGold')}: {t('rate.notSet')}
      </NavLink>
    );
  }
  if (isRateStale(rate)) {
    return (
      <button
        type="button"
        onClick={() => window.dispatchEvent(new Event(OPEN_RATE_REMINDER_EVENT))}
        className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200"
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-orange-500" aria-hidden />
        <span className="max-sm:hidden">{t('reminder.due')}</span>
        <span className="tabular sm:hidden">{formatMoney(rate.silverRatePerGram)}</span>
      </button>
    );
  }
  return (
    <NavLink to="/gold-rate" className="flex items-center gap-3 rounded-lg border border-gold-200 bg-gold-50/70 px-3 py-1.5 text-xs dark:border-gold-800 dark:bg-gold-900/20">
      <span className="flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full bg-stone-400" />
        <span className="hidden text-muted md:inline">{t('rate.silver')}</span>
        <span className="tabular font-semibold text-gold-800 dark:text-gold-200">{formatMoney(rate.silverRatePerGram)}</span>
      </span>
      <span className="hidden items-center gap-1.5 sm:flex">
        <span className="h-2 w-2 rounded-full bg-amber-400" />
        <span className="hidden text-muted md:inline">{t('rate.gold')}</span>
        <span className="tabular font-semibold text-ink">{goldRateText(rate, formatMoney)}</span>
      </span>
    </NavLink>
  );
}

export default function AppLayout() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const { t } = useI18n();
  const { mode, setMode } = useMode();
  const phone = useIsPhone();

  useEffect(() => setOpen(false), [location.pathname]);
  // Shop details for bills (saved in Settings), loaded once after sign-in.
  useEffect(() => {
    void loadStoreDetails();
  }, []);
  // Opening a retail-only or wholesale-only page (e.g. from a link) switches the app to that mode.
  useEffect(() => {
    const owner = modeOfPath(location.pathname);
    if (owner && owner !== mode) setMode(owner);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  return (
    <div className="min-h-screen bg-bg">
      {/* Desktop sidebar */}
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-64 sidebar-gradient lg:block">
        <Sidebar />
      </aside>

      {/* Mobile drawer */}
      {open && (
        <div className="no-print fixed inset-0 z-40 lg:hidden">
          <div className="animate-fade-in absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="animate-slide-up absolute inset-y-0 left-0 w-72 max-w-[85vw] sidebar-gradient shadow-xl">
            <button
              onClick={() => setOpen(false)}
              className="absolute right-3 top-5 rounded-lg p-1.5 text-white/80 hover:bg-white/10"
              aria-label={t('common.close')}
            >
              <X className="h-5 w-5" />
            </button>
            <Sidebar onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}

      <div className="lg:pl-64">
        <header className="no-print sticky top-0 z-20 bg-bg/85 backdrop-blur">
          {/* Phones: two rows (logo + small buttons, then a full-width Retail / Wholesale switch). From sm up: one row. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-3 py-2 sm:h-16 sm:flex-nowrap sm:gap-3 sm:px-6 sm:py-0">
            <button
              onClick={() => setOpen(true)}
              className="-ml-1 rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-ink lg:hidden"
              aria-label={t('nav.menu')}
            >
              <Menu className="h-6 w-6" />
            </button>
            <div className="flex items-center gap-2 lg:hidden">
              <Logo size={28} />
              <span className="font-display font-semibold text-ink max-[380px]:hidden">SMJ</span>
            </div>
            <ModeSwitch />
            <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
              <RatePill />
              <LanguageToggle compact />
              <ThemeToggle />
            </div>
          </div>
          <div className="glow-line glow-line-brand" aria-hidden />
        </header>
        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:py-8">
          <BackButton />
          {phone && !phoneAllows(location.pathname) ? <PhoneOnlyNotice /> : <Outlet />}
        </main>
        <DailyRateReminder />
      </div>
    </div>
  );
}

/**
 * One Back button at the top of every page (not the Dashboard), the same in retail
 * and wholesale. It goes to the page you came from; opened directly, it goes home.
 */
function BackButton() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (pathname === '/') return null;
  // React Router numbers in-app history entries; 0 means this tab started on this page.
  const canGoBack = ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;
  return (
    <button
      type="button"
      onClick={() => (canGoBack ? navigate(-1) : navigate('/'))}
      className="no-print mb-4 inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-2 text-base font-medium text-ink shadow-sm transition-colors hover:bg-surface-2"
    >
      <ArrowLeft className="h-5 w-5" />
      {t('common.back')}
    </button>
  );
}

/** Shown on a phone instead of pages for making bills / managing stock (those are for a computer or tablet). */
function PhoneOnlyNotice() {
  const { t } = useI18n();
  return (
    <div className="rounded-2xl border border-line bg-surface p-6 text-center shadow-sm">
      <LayoutDashboard className="mx-auto h-10 w-10 text-gold-600 dark:text-gold-300" />
      <p className="mt-3 text-sm text-muted">{t('mobileOnly')}</p>
      <NavLink to="/" className="sidebar-gradient mt-4 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white">
        {t('nav.dashboard')}
      </NavLink>
    </div>
  );
}
