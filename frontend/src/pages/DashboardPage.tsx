import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, BadgePercent, Boxes, Clock, Coins, Gem, IndianRupee, PackagePlus, Receipt, Scale, ShoppingBag, ShoppingCart, Truck, Users, Wallet } from 'lucide-react';
import { useI18n } from '../i18n';
import { useAuth, useMode, useRate } from '../context/AppProviders';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDateTime, formatInt, formatMoney, formatMonth, formatWeight, num, toDateInput } from '../lib/format';
import { localName } from '../lib/transliterate';
import { formatKg } from '../lib/silver';
import { purchaseSide } from '../lib/ledger';
import { goldRateText, type GoldRate, type InvoiceRow, type PurchaseRow } from '../lib/types';
import { Button, Card, CardHeader, DataTable, PageHeader, PageLoader, StatCard, cx } from '../components/ui';
import { PaymentBadge } from '../components/badges';
import { PieChart, TrendChart } from '../components/TrendChart';
import { SideTag, signedGrams, signedMoney } from '../components/billing/Ledger';

interface Summary {
  total_customers: number;
  total_products: number;
  available_stock: number | string;
  available_weight: string;
  retail_count: number;
  retail_total: string;
  wholesale_count: number;
  wholesale_total: string;
  today_sales: string;
  today_count: number | string;
  monthlySales: { month: string; total: string; invoices: number | string }[];
  /** Last 12 weeks (period = Monday, YYYY-MM-DD) and last 5 years (period = YYYY), oldest first. */
  weeklySales?: { period: string; total: string; invoices: number | string }[];
  yearlySales?: { period: string; total: string; invoices: number | string }[];
  outstanding: string;
  active_parties: number;
  /** Pure silver owed by shopkeepers / line members (grams), and physical silver given / received. */
  silver_outstanding?: string;
  silver_gross_given?: string;
  silver_gross_received?: string;
  gst_count: number | string;
  gst_amount: string;
  gst_sales: string;
  currentRate: GoldRate | null;
  recentTransactions: InvoiceRow[];
}

export default function DashboardPage() {
  const { t, lang } = useI18n();
  const { isAdmin } = useAuth();
  const { mode: appMode } = useMode();
  // Sales figures follow Retail / Wholesale; Purchase mode has its own figures below.
  const mode = appMode === 'retail' ? 'retail' : 'wholesale';
  const retail = mode === 'retail';
  const navigate = useNavigate();
  // Sales figures, the chart and recent bills follow the Retail / Wholesale switch.
  const purchaseMode = appMode === 'purchase';
  const { data, loading } = useAsync(
    () => (purchaseMode ? Promise.resolve(null) : api.get<{ data: Summary }>('/dashboard', { type: mode }).then((r) => r.data)),
    [mode, purchaseMode],
  );
  const { rate: liveRate } = useRate();

  if (loading && !data && !purchaseMode) return <PageLoader />;
  const d = purchaseMode ? null : data;
  const rate = purchaseMode ? liveRate : d?.currentRate;

  return (
    <div>
      <PageHeader title={t('dashboard.title')} />

      {/* Today's rates */}
      <section className="mb-6 grid gap-4 lg:grid-cols-3">
        <div className="gold-gradient relative overflow-hidden rounded-2xl p-5 text-white shadow-md shadow-gold-800/20 lg:col-span-2 sm:p-6">
          <div className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10" />
          <div className="absolute -bottom-16 right-20 h-40 w-40 rounded-full bg-white/10" />
          <div className="relative flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="flex items-center gap-2 text-sm font-medium text-white/85">
                <Coins className="h-4 w-4" /> {t('rate.todaySilver')}
              </p>
              <p className="tabular mt-2 text-4xl font-semibold sm:text-5xl">
                {rate ? formatMoney(rate.silverRatePerGram) : t('rate.notSet')}
              </p>
              <p className="text-sm text-white/80">{t('rate.perGram')}</p>
            </div>
            <div className="rounded-xl bg-white/15 px-4 py-3 backdrop-blur-sm">
              <p className="text-xs font-medium text-white/85">{t('rate.todayGold')}</p>
              <p className="tabular mt-1 text-2xl font-semibold">{rate ? goldRateText(rate, formatMoney) : '—'}</p>
              <p className="text-xs text-white/80">{t('rate.perGram')}</p>
            </div>
          </div>
          <div className="relative mt-5 flex flex-wrap items-center justify-between gap-3 text-sm text-white/85">
            <span className="flex items-center gap-2">
              <Clock className="h-4 w-4" />
              {rate ? t('rate.updatedAt', { date: formatDateTime(rate.effectiveDate, lang) }) : t('rate.notSetHint')}
            </span>
            {isAdmin && (
              <Link to="/gold-rate" className="max-md:hidden rounded-lg bg-white/20 px-3 py-1.5 font-medium text-white transition hover:bg-white/30">
                {t('rate.update')}
              </Link>
            )}
          </div>
        </div>
        <Card className="max-md:hidden">
          <CardHeader title={t('dashboard.quickActions')} />
          <div className="grid gap-2">
            {appMode === 'purchase' ? (
              <Button icon={ShoppingCart} onClick={() => navigate('/purchase')} className="justify-start">
                {t('purchase.newBill')}
              </Button>
            ) : retail ? (
              <Button icon={ShoppingBag} onClick={() => navigate('/retail')} className="justify-start">
                {t('dashboard.newRetailBill')}
              </Button>
            ) : (
              <Button icon={Truck} onClick={() => navigate('/wholesale/new-bill')} className="justify-start">
                {t('dashboard.newWholesaleBill')}
              </Button>
            )}
            {isAdmin && !purchaseMode && (
              <Button variant="outline" icon={PackagePlus} onClick={() => navigate('/stock')} className="justify-start">
                {t('dashboard.stockInward')}
              </Button>
            )}
          </div>
        </Card>
      </section>

      {d && (
        <section className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="max-md:hidden [&>*]:h-full">
          {retail ? (
            <StatCard label={t('dashboard.totalCustomers')} value={formatInt(d.total_customers)} icon={Users} tone="blue" to="/customers" action={t('dashboard.viewAll')} />
          ) : (
            <StatCard label={t('dashboard.wholesaleAccounts')} value={formatInt(d.active_parties)} icon={Users} tone="blue" to="/wholesale" action={t('dashboard.viewAll')} />
          )}
          </div>
          <StatCard
            label={t(retail ? 'dashboard.retailSales' : 'dashboard.wholesaleSales')}
            value={formatMoney(retail ? d.retail_total : d.wholesale_total)}
            sub={t('dashboard.invoicesCount', { count: retail ? d.retail_count : d.wholesale_count })}
            icon={retail ? ShoppingBag : Truck}
            tone={retail ? 'gold' : 'green'}
            to="/billing"
            action={t('dashboard.viewAll')}
          />
          <div className="max-md:hidden [&>*]:h-full">
          <StatCard label={t('dashboard.totalProducts')} value={formatInt(d.total_products)} icon={Gem} tone="slate" to="/products" action={t('dashboard.viewAll')} />
          </div>
          <div className="max-md:hidden [&>*]:h-full">
          <StatCard
            label={t('dashboard.availableStock')}
            value={`${formatInt(d.available_stock)} ${t('common.pieces')}`}
            sub={formatWeight(d.available_weight)}
            icon={Boxes}
            tone="blue"
            to="/stock?tab=history"
            action={t('dashboard.viewAll')}
          />
          </div>
          <StatCard
            label={t('dashboard.todaySales')}
            value={formatMoney(d.today_sales)}
            sub={t('dashboard.invoicesCount', { count: num(d.today_count) })}
            icon={IndianRupee}
            tone="gold"
            to={`/billing?from=${toDateInput()}`}
            action={t('dashboard.viewAll')}
          />
          <StatCard
            label={t('dashboard.gstBills')}
            value={formatInt(num(d.gst_count))}
            sub={`${t('dashboard.gstCollected', { amount: formatMoney(d.gst_amount) })} · ${formatMoney(d.gst_sales)}`}
            icon={BadgePercent}
            tone="green"
            to="/billing?gst=yes"
            action={t('dashboard.viewAll')}
          />
          {/* Outstanding (credit) balances only exist on wholesale bills. */}
          {!retail && (
            <StatCard
              label={t('dashboard.outstanding')}
              value={formatMoney(d.outstanding)}
              icon={Wallet}
              tone={num(d.outstanding) > 0 ? 'rose' : 'green'}
              to="/billing?status=outstanding"
              action={t('dashboard.viewAll')}
            />
          )}
          {/* Pure silver owed by shopkeepers / line members, with the physical silver given and received. */}
          {!retail && (
            <StatCard
              label={t('silver.pureOutstanding')}
              value={formatKg(d.silver_outstanding)}
              sub={`${t('silver.physical')}: ${formatKg(d.silver_gross_given)} ↑ · ${formatKg(d.silver_gross_received)} ↓`}
              icon={Scale}
              tone={num(d.silver_outstanding) > 0 ? 'rose' : 'green'}
              to="/reports?report=silver-balance"
              action={t('dashboard.viewAll')}
            />
          )}
          {/* Spans the leftover columns so the card grid stays even in both modes. */}
          <div className={retail ? 'sm:col-span-2 [&>*]:h-full' : 'sm:col-span-2 xl:col-span-4 [&>*]:h-full'}>
            <StatCard
              label={t('nav.billing')}
              value={formatInt(retail ? d.retail_count : d.wholesale_count)}
              icon={Receipt}
              tone="slate"
              to="/billing"
              action={t('dashboard.viewAll')}
            />
          </div>
        </section>
      )}

      {d && d.monthlySales?.length > 0 && <MonthlySales months={d.monthlySales} />}

      {d && <WeeklyYearlySales weekly={d.weeklySales ?? []} yearly={d.yearlySales ?? []} />}

      {purchaseMode && <PurchaseDashboard />}

      {!purchaseMode && (
      <Card>
        <CardHeader
          title={t('dashboard.recentTransactions')}
          actions={
            <Link to="/billing" className="inline-flex items-center gap-1 text-sm font-medium text-gold-700 hover:underline dark:text-gold-300">
              {t('dashboard.viewAll')} <ArrowRight className="h-4 w-4" />
            </Link>
          }
        />
        <DataTable
          rows={d?.recentTransactions ?? []}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/billing/${r.id}`)}
          empty={t('common.noData')}
          columns={[
            { key: 'no', header: t('billing.invoiceNumber'), render: (r) => <span className="font-medium">{r.invoice_number}</span> },
            { key: 'name', header: t('common.name'), render: (r) => localName(lang, r.owner_name, r.owner_name_ta, r.owner_name_hi) },
            { key: 'date', header: t('common.date'), render: (r) => formatDateTime(r.invoice_date, lang), hideSm: true },
            { key: 'total', header: t('totals.grandTotal'), align: 'right', render: (r) => <span className="tabular font-medium">{formatMoney(r.grand_total)}</span> },
            { key: 'status', header: t('common.status'), render: (r) => <PaymentBadge status={r.payment_status} /> },
          ]}
        />
      </Card>
      )}
    </div>
  );
}

/**
 * Last 12 months of sales as one bar per month (oldest left). Hovering, focusing or tapping a bar
 * shows that month's total and bill count in the header; the current month is shown by default.
 */
function MonthlySales({ months }: { months: Summary['monthlySales'] }) {
  const { t, lang } = useI18n();
  const series = [...months].reverse(); // API is newest first
  const [picked, setPicked] = useState(series[series.length - 1].month);
  const sel = series.find((m) => m.month === picked) ?? series[series.length - 1];
  const max = Math.max(...series.map((m) => num(m.total)), 0);
  const short = (ym: string) => {
    const [y, m] = ym.split('-').map(Number);
    return new Intl.DateTimeFormat(lang === 'ta' ? 'ta-IN' : lang === 'hi' ? 'hi-IN' : 'en-IN', { month: 'short' }).format(new Date(y, m - 1, 1));
  };

  return (
    <Card className="animate-fade-in mb-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-ink">{t('dashboard.monthlySales')}</h2>
          <p className="text-xs text-muted">{t('dashboard.monthlyHint')}</p>
        </div>
        <div className="text-right" aria-live="polite">
          <p className="text-xs font-medium uppercase tracking-wide text-muted">{formatMonth(sel.month, lang)}</p>
          <p className="tabular text-2xl font-semibold text-ink">{formatMoney(sel.total)}</p>
          <p className="text-xs text-muted">{t('dashboard.invoicesCount', { count: num(sel.invoices) })}</p>
        </div>
      </div>

      <div className="relative">
        {/* Recessive baseline grid: top and middle guides */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-40 border-t border-dashed border-line/70" aria-hidden />
        <div className="pointer-events-none absolute inset-x-0 top-20 border-t border-dashed border-line/70" aria-hidden />
        <ul className="relative flex h-40 items-end gap-[2px] border-b border-line" role="list">
          {series.map((m) => {
            const value = num(m.total);
            const h = max > 0 ? Math.max((value / max) * 100, value > 0 ? 3 : 0) : 0;
            const active = m.month === sel.month;
            return (
              <li key={m.month} className="flex h-full flex-1 items-end">
                <button
                  type="button"
                  onMouseEnter={() => setPicked(m.month)}
                  onFocus={() => setPicked(m.month)}
                  onClick={() => setPicked(m.month)}
                  aria-label={`${formatMonth(m.month, lang)}: ${formatMoney(m.total)}, ${t('dashboard.invoicesCount', { count: num(m.invoices) })}`}
                  aria-pressed={active}
                  className="group flex h-full w-full items-end justify-center rounded-t px-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/60 sm:px-1.5"
                >
                  <span
                    className={cx(
                      'block w-full max-w-10 rounded-t-[4px] transition-[height,background-color] duration-500',
                      active ? 'bg-gold-600 dark:bg-gold-400' : 'bg-gold-300 group-hover:bg-gold-400 dark:bg-gold-700 dark:group-hover:bg-gold-600',
                    )}
                    style={{ height: h > 0 ? `${h}%` : '2px' }}
                  />
                </button>
              </li>
            );
          })}
        </ul>
        <ol className="mt-2 flex gap-[2px]" aria-hidden>
          {series.map((m) => (
            <li
              key={m.month}
              className={cx('flex-1 truncate text-center text-[10px] sm:text-xs', m.month === sel.month ? 'font-semibold text-ink' : 'text-muted')}
            >
              {short(m.month)}
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}

const intlLang = (lang: string) => (lang === 'ta' ? 'ta-IN' : lang === 'hi' ? 'hi-IN' : 'en-IN');

/** Last 12 weeks of sales as a blue line and the last 5 years as a pie chart, side by side on wide screens. */
function WeeklyYearlySales({ weekly, yearly }: { weekly: NonNullable<Summary['weeklySales']>; yearly: NonNullable<Summary['yearlySales']> }) {
  const { t, lang } = useI18n();
  if (!weekly.length && !yearly.length) return null;
  const day = (ymd: string, opts: Intl.DateTimeFormatOptions) => {
    const [y, m, dd] = ymd.split('-').map(Number);
    return new Intl.DateTimeFormat(intlLang(lang), opts).format(new Date(y, m - 1, dd));
  };
  const weekEnd = (ymd: string) => {
    const [y, m, dd] = ymd.split('-').map(Number);
    const e = new Date(y, m - 1, dd + 6);
    return `${e.getFullYear()}-${String(e.getMonth() + 1).padStart(2, '0')}-${String(e.getDate()).padStart(2, '0')}`;
  };
  return (
    <section className="mb-6 grid gap-4 lg:grid-cols-2">
      {weekly.length > 0 && (
        <TrendChart
          title={t('dashboard.weeklySales')}
          hint={t('dashboard.weeklyHint')}
          colors={['#3b82f6']}
          format={(v) => formatMoney(v)}
          points={weekly.map((w) => ({
            key: w.period,
            label: day(w.period, { day: 'numeric', month: 'short' }),
            title: `${day(w.period, { day: 'numeric', month: 'short' })} – ${day(weekEnd(w.period), { day: 'numeric', month: 'short', year: 'numeric' })}`,
            value: num(w.total),
            sub: t('dashboard.invoicesCount', { count: num(w.invoices) }),
          }))}
        />
      )}
      {yearly.length > 0 && (
        <PieChart
          title={t('dashboard.yearlySales')}
          hint={t('dashboard.yearlyHint')}
          format={(v) => formatMoney(v)}
          points={yearly.map((y) => ({
            key: y.period,
            label: y.period,
            title: y.period,
            value: num(y.total),
            sub: t('dashboard.invoicesCount', { count: num(y.invoices) }),
          }))}
        />
      )}
    </section>
  );
}

interface PurchaseSummary {
  purchase_count: number | string;
  total_weight: string;
  pure_in: string;
  pure_out: string;
  balance_pure: string;
  balance_amount: string;
  today_count: number | string;
  today_weight: string;
  supplier_count: number | string;
  monthly: { month: string; weight: string; pure: string; purchases: number | string }[];
  recent: PurchaseRow[];
}

/** Purchase mode: silver bought from suppliers, what was given back, what is still owed. */
function PurchaseDashboard() {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const { data: p, loading } = useAsync(() => api.get<{ data: PurchaseSummary }>('/purchases/summary').then((r) => r.data), []);
  if (loading && !p) return <PageLoader />;
  if (!p) return null;
  const bal = num(p.balance_pure);
  const g = (v: unknown) => `${signedGrams(num(v))} g`;
  return (
    <>
      <section className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label={t('purchase.dashTotal')}
          value={formatInt(num(p.purchase_count))}
          sub={t('purchase.dashSuppliers', { count: num(p.supplier_count) })}
          icon={ShoppingCart}
          tone="blue"
        />
        <StatCard label={t('purchase.dashWeight')} value={formatWeight(p.total_weight)} icon={Scale} tone="slate" />
        <StatCard label={t('purchase.pure1')} value={g(p.pure_in)} icon={Gem} tone="gold" />
        <StatCard label={t('purchase.pure2')} value={g(p.pure_out)} icon={Coins} tone="green" />
        <StatCard
          label={t('purchase.dashToday')}
          value={formatInt(num(p.today_count))}
          sub={formatWeight(p.today_weight)}
          icon={Clock}
          tone="gold"
        />
        <div className="sm:col-span-2 xl:col-span-3 [&>*]:h-full">
          <StatCard
            label={t('purchase.balancePure')}
            value={`${g(bal)} · ${signedMoney(num(p.balance_amount))}`}
            sub={<SideTag pure={bal} positive={t('purchase.shopGives')} negative={t('purchase.supplierGives')} />}
            icon={Wallet}
            tone={Math.abs(bal) < 0.0005 ? 'green' : 'rose'}
          />
        </div>
      </section>

      {p.monthly.length > 0 && (
        <div className="mb-6">
          <TrendChart
            title={t('purchase.dashMonthly')}
            hint={t('purchase.dashMonthlyHint')}
            colors={['#3b82f6']}
            format={(v) => formatWeight(v)}
            points={p.monthly.map((m) => {
              const [y, mm] = m.month.split('-').map(Number);
              return {
                key: m.month,
                label: new Intl.DateTimeFormat(intlLang(lang), { month: 'short' }).format(new Date(y, mm - 1, 1)),
                title: formatMonth(m.month, lang),
                value: num(m.weight),
                sub: `${t('purchase.pure')}: ${signedGrams(num(m.pure))} · ${t('purchase.dashBills', { count: num(m.purchases) })}`,
              };
            })}
          />
        </div>
      )}

      <Card>
        <CardHeader
          title={t('purchase.recent')}
          actions={
            <Link to="/purchase" className="inline-flex items-center gap-1 text-sm font-medium text-gold-700 hover:underline dark:text-gold-300">
              {t('purchase.newPurchase')} <ArrowRight className="h-4 w-4" />
            </Link>
          }
        />
        <DataTable
          rows={p.recent}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/purchase/${r.id}`)}
          empty={t('purchase.none')}
          columns={[
            { key: 'no', header: t('purchase.number'), render: (r) => <span className="font-medium">{r.purchase_number}</span> },
            { key: 'name', header: t('purchase.supplier'), render: (r) => r.supplier_name },
            { key: 'date', header: t('purchase.date'), render: (r) => formatDateTime(r.purchase_date, lang), hideSm: true },
            { key: 'wt', header: t('purchase.weight'), align: 'right', render: (r) => <span className="tabular">{num(r.total_weight).toFixed(3)}</span>, hideSm: true },
            {
              key: 'bal',
              header: t('purchase.balancePure'),
              align: 'right',
              render: (r) => (
                <span className="tabular">
                  {signedGrams(num(r.balance_pure))}
                  <span className="block text-xs">
                    <SideTag pure={purchaseSide(r)} positive={t('purchase.shopGives')} negative={t('purchase.supplierGives')} />
                  </span>
                </span>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}
