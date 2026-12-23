import { useId, useState } from 'react';
import { Card, cx } from './ui';

export interface TrendPoint {
  key: string;
  /** Short label under the axis. */
  label: string;
  /** Full label shown in the header when picked. */
  title: string;
  value: number;
  /** Shown under the value in the header (e.g. "4 bills"). */
  sub?: string;
}

const W = 600;
const H = 160;
const PAD = 8;

/**
 * Line chart with a multi-colour gradient line and a soft fill. Hovering, focusing or tapping a
 * point shows its value in the header; the latest point is shown by default.
 */
export function TrendChart({
  title,
  hint,
  points,
  colors,
  format,
}: {
  title: string;
  hint?: string;
  points: TrendPoint[];
  /** Gradient stops for the line, left to right. */
  colors: string[];
  format: (v: number) => string;
}) {
  const id = useId().replace(/:/g, '');
  const [picked, setPicked] = useState<string | null>(null);
  if (!points.length) return null;
  const sel = points.find((p) => p.key === picked) ?? points[points.length - 1];
  const max = Math.max(...points.map((p) => p.value), 0);
  const n = points.length;
  const x = (i: number) => (n === 1 ? W / 2 : PAD + (i * (W - PAD * 2)) / (n - 1));
  const y = (v: number) => (max > 0 ? H - PAD - (v / max) * (H - PAD * 2) : H - PAD);
  const xy = points.map((p, i) => [x(i), y(p.value)] as const);
  // Smooth curve through the points (monotone-ish cubic using mid-point control handles).
  const line = xy.reduce((d, [px, py], i) => {
    if (i === 0) return `M${px},${py}`;
    const [qx, qy] = xy[i - 1];
    const cx1 = qx + (px - qx) / 2;
    return `${d} C${cx1},${qy} ${cx1},${py} ${px},${py}`;
  }, '');

  return (
    <Card className="animate-fade-in">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-ink">{title}</h2>
          {hint && <p className="text-xs text-muted">{hint}</p>}
        </div>
        <div className="text-right" aria-live="polite">
          <p className="text-xs font-medium uppercase tracking-wide text-muted">{sel.title}</p>
          <p className="tabular text-2xl font-semibold" style={{ color: colors[colors.length - 1] }}>
            {format(sel.value)}
          </p>
          {sel.sub && <p className="text-xs text-muted">{sel.sub}</p>}
        </div>
      </div>

      <div className="relative h-40">
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-line/70" aria-hidden />
        <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-line/70" aria-hidden />
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible border-b border-line" aria-hidden>
          <defs>
            <linearGradient id={`l${id}`} x1="0" x2={W} y1="0" y2="0" gradientUnits="userSpaceOnUse">
              {colors.map((c, i) => (
                <stop key={i} offset={colors.length === 1 ? 0 : i / (colors.length - 1)} stopColor={c} />
              ))}
            </linearGradient>
          </defs>
          <path d={line} fill="none" stroke={`url(#l${id})`} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {/* Points: HTML dots so they stay round however wide the chart is. */}
        {points.map((p, i) => {
          const active = p.key === sel.key;
          const color = colors[Math.round((i / Math.max(n - 1, 1)) * (colors.length - 1))];
          return (
            <span
              key={p.key}
              className={cx('pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface transition-all', active ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5')}
              style={{ left: `${(xy[i][0] / W) * 100}%`, top: `${(xy[i][1] / H) * 100}%`, background: color, boxShadow: active ? `0 0 0 4px ${color}33` : undefined }}
              aria-hidden
            />
          );
        })}
        {/* Hit areas: one column per point. */}
        <ul className="absolute inset-0 flex" role="list">
          {points.map((p) => (
            <li key={p.key} className="h-full flex-1">
              <button
                type="button"
                onMouseEnter={() => setPicked(p.key)}
                onFocus={() => setPicked(p.key)}
                onClick={() => setPicked(p.key)}
                aria-label={`${p.title}: ${format(p.value)}${p.sub ? `, ${p.sub}` : ''}`}
                aria-pressed={p.key === sel.key}
                className="h-full w-full rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/60"
              />
            </li>
          ))}
        </ul>
      </div>
      <ol className="mt-2 flex" aria-hidden>
        {points.map((p) => (
          <li key={p.key} className={cx('flex-1 truncate text-center text-[10px] sm:text-xs', p.key === sel.key ? 'font-semibold text-ink' : 'text-muted')}>
            {p.label}
          </li>
        ))}
      </ol>
    </Card>
  );
}

const PIE_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'];

/**
 * Pie (donut) chart: one coloured slice per point, with a legend. Hovering, focusing or tapping a
 * slice or legend row shows its value in the middle; the latest point is shown by default.
 */
export function PieChart({ title, hint, points, format }: { title: string; hint?: string; points: TrendPoint[]; format: (v: number) => string }) {
  const [picked, setPicked] = useState<string | null>(null);
  if (!points.length) return null;
  const sel = points.find((p) => p.key === picked) ?? points[points.length - 1];
  const total = points.reduce((a, p) => a + Math.max(p.value, 0), 0);
  const R = 96;
  const r = 72;
  const C = 100;
  // Slices as annular sectors, clockwise from 12 o'clock.
  let start = 0;
  const slices = points.map((p, i) => {
    const frac = total > 0 ? Math.max(p.value, 0) / total : 0;
    const a0 = start * 2 * Math.PI;
    const a1 = (start + frac) * 2 * Math.PI;
    start += frac;
    const pt = (rad: number, a: number) => `${C + rad * Math.sin(a)},${C - rad * Math.cos(a)}`;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const d =
      frac >= 0.9999
        ? // A single full slice: two half rings.
          `M${pt(R, 0)} A${R},${R} 0 1 1 ${pt(R, Math.PI)} A${R},${R} 0 1 1 ${pt(R, 0)} L${pt(r, 0)} A${r},${r} 0 1 0 ${pt(r, Math.PI)} A${r},${r} 0 1 0 ${pt(r, 0)} Z`
        : `M${pt(R, a0)} A${R},${R} 0 ${large} 1 ${pt(R, a1)} L${pt(r, a1)} A${r},${r} 0 ${large} 0 ${pt(r, a0)} Z`;
    return { p, d, frac, color: PIE_COLORS[i % PIE_COLORS.length] };
  });

  return (
    <Card className="animate-fade-in">
      <div className="mb-4">
        <h2 className="font-semibold text-ink">{title}</h2>
        {hint && <p className="text-xs text-muted">{hint}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-6">
        <div className="relative h-56 w-56 shrink-0">
          <svg viewBox="0 0 200 200" className="h-full w-full" aria-hidden>
            {total > 0 ? (
              slices.map(({ p, d, frac, color }) =>
                frac > 0 ? (
                  <path
                    key={p.key}
                    d={d}
                    fill={color}
                    stroke="var(--surface, #fff)"
                    strokeWidth={2}
                    className="cursor-pointer transition-opacity"
                    opacity={p.key === sel.key ? 1 : 0.55}
                    onMouseEnter={() => setPicked(p.key)}
                    onClick={() => setPicked(p.key)}
                  />
                ) : null,
              )
            ) : (
              <circle cx={C} cy={C} r={(R + r) / 2} fill="none" stroke="currentColor" strokeWidth={R - r} className="text-line" />
            )}
          </svg>
          {/* Kept inside the hole (about 70% of the width) so long amounts never run onto the ring. */}
          <div className="pointer-events-none absolute inset-[20%] flex flex-col items-center justify-center text-center" aria-live="polite">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">{sel.title}</p>
            <p className="tabular w-full truncate text-sm font-semibold leading-tight text-ink">{format(sel.value)}</p>
            {sel.sub && <p className="w-full truncate text-[11px] text-muted">{sel.sub}</p>}
          </div>
        </div>
        <ul className="min-w-40 space-y-1" role="list">
          {slices.map(({ p, frac, color }) => (
            <li key={p.key}>
              <button
                type="button"
                onMouseEnter={() => setPicked(p.key)}
                onFocus={() => setPicked(p.key)}
                onClick={() => setPicked(p.key)}
                aria-pressed={p.key === sel.key}
                className={cx(
                  'flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/60',
                  p.key === sel.key ? 'bg-surface-2 font-semibold text-ink' : 'text-muted hover:bg-surface-2',
                )}
              >
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: color }} aria-hidden />
                <span className="flex-1">{p.label}</span>
                <span className="tabular text-xs">{total > 0 ? `${Math.round(frac * 100)}%` : '—'}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
