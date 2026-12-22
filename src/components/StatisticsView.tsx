import React, { useEffect, useMemo, useState } from 'react';
import { BarChart2, Calendar, Check, Eye, TrendingUp } from 'lucide-react';
import type { AnalyticsSource, DeviceFilter, StatsData, StatsGroupBy } from '../../shared/types';
import { formatDateStr, hexToRgba } from '../lib/format';

type ChartMode = 'line' | 'bars';

type PresetId =
  | 'this-week'
  | 'last-7'
  | 'this-month'
  | 'last-30'
  | 'last-90'
  | 'this-year'
  | 'last-year'
  | 'all-time'
  | 'custom';

function computePresetRange(preset: PresetId): { fromDate: string; toDate: string; groupBy: StatsGroupBy } {
  const now = new Date();
  const today = formatDateStr(now);
  const y = now.getFullYear();
  const m = now.getMonth();

  switch (preset) {
    case 'this-week': {
      const day = now.getDay();
      const diff = day === 0 ? -6 : 1 - day;
      const mon = new Date(y, m, now.getDate() + diff);
      return { fromDate: formatDateStr(mon), toDate: today, groupBy: 'day' };
    }
    case 'last-7': {
      const d = new Date(y, m, now.getDate() - 6);
      return { fromDate: formatDateStr(d), toDate: today, groupBy: 'day' };
    }
    case 'this-month': {
      const first = new Date(y, m, 1);
      return { fromDate: formatDateStr(first), toDate: today, groupBy: 'day' };
    }
    case 'last-30': {
      const d = new Date(y, m, now.getDate() - 29);
      return { fromDate: formatDateStr(d), toDate: today, groupBy: 'day' };
    }
    case 'last-90': {
      const d = new Date(y, m, now.getDate() - 89);
      return { fromDate: formatDateStr(d), toDate: today, groupBy: 'week' };
    }
    case 'this-year': {
      return { fromDate: `${y}-01-01`, toDate: today, groupBy: 'month' };
    }
    case 'last-year': {
      return { fromDate: `${y - 1}-01-01`, toDate: `${y - 1}-12-31`, groupBy: 'month' };
    }
    case 'all-time': {
      return { fromDate: '2023-03-01', toDate: today, groupBy: 'month' };
    }
    default: {
      const d = new Date(y, m, now.getDate() - 29);
      return { fromDate: formatDateStr(d), toDate: today, groupBy: 'day' };
    }
  }
}

const PRESETS: Array<{ id: PresetId; label: string }> = [
  { id: 'this-week', label: 'This Week' },
  { id: 'last-7', label: '7d' },
  { id: 'this-month', label: 'This Month' },
  { id: 'last-30', label: '30d' },
  { id: 'last-90', label: '90d' },
  { id: 'this-year', label: 'This Year' },
  { id: 'last-year', label: 'Last Year' },
  { id: 'all-time', label: 'All Time' },
];

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    // Clamp control point Y so curves never dip below the baseline or wildly overshoot
    const minY = Math.min(p1.y, p2.y);
    const maxY = Math.max(p1.y, p2.y);
    const c1y = Math.max(minY, Math.min(maxY, cp1y));
    const c2y = Math.max(minY, Math.min(maxY, cp2y));

    d += ` C ${cp1x.toFixed(2)} ${c1y.toFixed(2)}, ${cp2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

export const StatisticsView: React.FC<{ deviceFilter?: DeviceFilter; syncVersion?: number }> = ({
  deviceFilter = 'all',
  syncVersion = 0,
}) => {
  const initial = useMemo(() => computePresetRange('this-month'), []);
  const [preset, setPreset] = useState<PresetId>('this-month');
  const [fromDate, setFromDate] = useState(initial.fromDate);
  const [toDate, setToDate] = useState(initial.toDate);
  const [groupBy, setGroupBy] = useState<StatsGroupBy>(initial.groupBy);
  const [source, setSource] = useState<AnalyticsSource>('tag');
  const [chartMode, setChartMode] = useState<ChartMode>('line');
  const [smooth, setSmooth] = useState(true);

  const [data, setData] = useState<StatsData | null>(null);
  const [loading, setLoading] = useState(false);

  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [initializedSelection, setInitializedSelection] = useState(false);
  const [hoveredTag, setHoveredTag] = useState<string | null>(null);
  const [hoverBucketIdx, setHoverBucketIdx] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    window.chronolens
      .getTagStatistics({ fromDate, toDate, groupBy, source, deviceFilter })
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setSelectedTags((prev) => {
          if (!initializedSelection || prev.size === 0) {
            setInitializedSelection(true);
            return new Set(res.series.slice(0, 5).map((s) => s.tagName));
          }
          // Keep existing selection if at least one selected tag exists in new data, else pick top 5
          const existingNames = new Set(res.series.map((s) => s.tagName));
          const intersection = Array.from(prev).filter((n) => existingNames.has(n));
          if (intersection.length > 0) return new Set(intersection);
          return new Set(res.series.slice(0, 5).map((s) => s.tagName));
        });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromDate, toDate, groupBy, source, deviceFilter, syncVersion]);

  const effectiveSource = data?.effectiveSource ?? source;
  const showingAppsFallback = source === 'tag' && effectiveSource === 'app';

  const applyPreset = (id: PresetId) => {
    const r = computePresetRange(id);
    setPreset(id);
    setFromDate(r.fromDate);
    setToDate(r.toDate);
    setGroupBy(r.groupBy);
  };

  const toggleTag = (name: string) => {
    setSelectedTags((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const visibleSeries = useMemo(() => {
    if (!data) return [];
    return data.series.filter((s) => selectedTags.has(s.tagName));
  }, [data, selectedTags]);

  // SVG chart geometry
  const W = 860;
  const H = 360;
  const PAD = { top: 22, right: 24, bottom: 38, left: 48 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const bucketCount = data?.buckets.length ?? 0;

  const maxHours = useMemo(() => {
    let m = 1;
    if (chartMode === 'bars') {
      for (let i = 0; i < bucketCount; i++) {
        let sum = 0;
        for (const s of visibleSeries) sum += s.values[i] || 0;
        if (sum > m) m = sum;
      }
    } else {
      for (const s of visibleSeries) {
        for (const v of s.values) {
          if (v > m) m = v;
        }
      }
    }
    // Round up nicely
    if (m <= 2) return Math.ceil(m * 2) / 2;
    if (m <= 10) return Math.ceil(m);
    if (m <= 50) return Math.ceil(m / 5) * 5;
    return Math.ceil(m / 10) * 10;
  }, [visibleSeries, chartMode, bucketCount]);

  const slotW = bucketCount > 0 ? plotW / bucketCount : plotW;
  const barW = Math.max(4, Math.min(36, slotW * 0.72));

  const xFor = (i: number) => {
    if (chartMode === 'bars') {
      return PAD.left + (i + 0.5) * slotW;
    }
    return bucketCount <= 1 ? PAD.left + plotW / 2 : PAD.left + (i / (bucketCount - 1)) * plotW;
  };
  const yFor = (val: number) => PAD.top + plotH - (val / maxHours) * plotH;

  const yTicks = useMemo(() => {
    const steps = 4;
    return Array.from({ length: steps + 1 }, (_, i) => {
      const val = (maxHours / steps) * i;
      return { val: Math.round(val * 10) / 10, y: yFor(val) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxHours]);

  const xLabelIndices = useMemo(() => {
    if (bucketCount === 0) return [];
    const maxLabels = 10;
    if (bucketCount <= maxLabels) return Array.from({ length: bucketCount }, (_, i) => i);
    const step = Math.ceil((bucketCount - 1) / (maxLabels - 1));
    const res: number[] = [];
    for (let i = 0; i < bucketCount; i += step) res.push(i);
    if (res[res.length - 1] !== bucketCount - 1) res.push(bucketCount - 1);
    return res;
  }, [bucketCount]);

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (bucketCount === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const clamped = Math.max(PAD.left, Math.min(W - PAD.right, relX));
    const idx =
      chartMode === 'bars'
        ? Math.floor(((clamped - PAD.left) / plotW) * bucketCount)
        : bucketCount <= 1
          ? 0
          : Math.round(((clamped - PAD.left) / plotW) * (bucketCount - 1));
    setHoverBucketIdx(Math.max(0, Math.min(bucketCount - 1, idx)));
  };

  return (
    <div className="flex flex-col gap-5 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-zinc-100 tracking-tight flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-indigo-400" />
            {effectiveSource === 'app' ? 'Application Statistics' : 'Tag Statistics'}
          </h1>
          <p className="text-xs text-zinc-500 mt-0.5">
            {showingAppsFallback
              ? 'No tag blocks for this device/period yet — automatically showing Applications'
              : `Compare ${effectiveSource === 'app' ? 'applications' : 'tags'} over any time window — grouped by day, week, or month`}
          </p>
        </div>

        {/* Source Toggle + Group By + Line Style */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="glass-card rounded-xl p-1 flex items-center gap-0.5">
            <button
              onClick={() => {
                setSource('tag');
                setInitializedSelection(false);
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                source === 'tag'
                  ? 'bg-indigo-500/25 text-indigo-100 border border-indigo-400/30'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Tags
            </button>
            <button
              onClick={() => {
                setSource('app');
                setInitializedSelection(false);
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                source === 'app'
                  ? 'bg-sky-500/25 text-sky-100 border border-sky-400/30'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Applications
            </button>
          </div>
          <div className="glass-card rounded-xl p-1 flex items-center gap-0.5">
            {(['day', 'week', 'month'] as StatsGroupBy[]).map((g) => (
              <button
                key={g}
                onClick={() => setGroupBy(g)}
                className={`px-3 py-1 rounded-lg text-xs font-medium capitalize transition-all ${
                  groupBy === g
                    ? 'bg-indigo-500/25 text-indigo-200 border border-indigo-400/30'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
                }`}
              >
                By {g}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Time Window Toolbar */}
      <div className="glass-panel rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => applyPreset(p.id)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all ${
                preset === p.id
                  ? 'bg-indigo-500/25 text-indigo-100 border border-indigo-400/35'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04] border border-transparent'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <Calendar className="w-3.5 h-3.5 text-zinc-500" />
          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              if (!e.target.value) return;
              setPreset('custom');
              setFromDate(e.target.value);
            }}
            className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 outline-none focus:border-indigo-400/50"
          />
          <span className="text-zinc-500">→</span>
          <input
            type="date"
            value={toDate}
            onChange={(e) => {
              if (!e.target.value) return;
              setPreset('custom');
              setToDate(e.target.value);
            }}
            className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 outline-none focus:border-indigo-400/50"
          />
        </div>
      </div>

      {/* Main Chart + Tag Selector Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        {/* Interactive Multi-Tag Chart (Line / Stacked Bars) */}
        <div className="xl:col-span-3 glass-panel rounded-2xl p-5 flex flex-col gap-3 relative">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <div className="text-zinc-300 font-medium">
                Hours per {groupBy}{' '}
                <span className="text-zinc-500 font-normal">
                  ({fromDate} — {toDate})
                </span>
              </div>
              {data && (
                <div className="text-zinc-400">
                  Total: <span className="font-mono text-indigo-300 font-medium">{data.totalTaggedHours}h</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {chartMode === 'line' && (
                <button
                  onClick={() => setSmooth((s) => !s)}
                  className={`glass-card px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                    smooth ? 'text-indigo-200 border-indigo-400/30' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                  title="Toggle smooth curve vs sharp line"
                >
                  {smooth ? 'Smooth' : 'Linear'}
                </button>
              )}
              <div className="glass-card rounded-xl p-0.5 flex items-center gap-0.5">
                <button
                  onClick={() => setChartMode('line')}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all ${
                    chartMode === 'line'
                      ? 'bg-indigo-500/25 text-indigo-100 border border-indigo-400/30'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                  title="Line chart"
                >
                  <TrendingUp className="w-3 h-3" />
                  Line
                </button>
                <button
                  onClick={() => setChartMode('bars')}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all ${
                    chartMode === 'bars'
                      ? 'bg-indigo-500/25 text-indigo-100 border border-indigo-400/30'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                  title="Stacked histogram (dominant tag on top)"
                >
                  <BarChart2 className="w-3 h-3" />
                  Bars
                </button>
              </div>
            </div>
          </div>

          {loading && !data ? (
            <div className="h-[360px] flex items-center justify-center text-xs text-zinc-500">
              Loading tag statistics...
            </div>
          ) : !data || data.series.length === 0 ? (
            <div className="h-[360px] flex flex-col items-center justify-center text-xs text-zinc-500 gap-1">
              <span>No tagged data in this time window.</span>
              <span className="text-[11px] text-zinc-600">Try a wider period or run AI Auto-Tag Day on Timeline.</span>
            </div>
          ) : (
            <div className="relative w-full">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="w-full h-[360px] overflow-visible select-none"
                onMouseMove={handleSvgMouseMove}
                onMouseLeave={() => setHoverBucketIdx(null)}
              >
                {/* Horizontal gridlines + Y labels */}
                {yTicks.map((t, i) => (
                  <g key={i}>
                    <line
                      x1={PAD.left}
                      x2={W - PAD.right}
                      y1={t.y}
                      y2={t.y}
                      stroke="rgba(255,255,255,0.06)"
                      strokeDasharray={i === 0 ? undefined : '3 4'}
                    />
                    <text
                      x={PAD.left - 10}
                      y={t.y + 4}
                      textAnchor="end"
                      fill="#71717a"
                      fontSize="11"
                      fontFamily="ui-monospace, monospace"
                    >
                      {t.val}h
                    </text>
                  </g>
                ))}

                {/* X-axis labels */}
                {xLabelIndices.map((idx) => (
                  <text
                    key={idx}
                    x={xFor(idx)}
                    y={H - 10}
                    textAnchor="middle"
                    fill="#71717a"
                    fontSize="11"
                    fontFamily="ui-monospace, monospace"
                  >
                    {data.bucketLabels[idx]}
                  </text>
                ))}

                {chartMode === 'line' ? (
                  <>
                    {/* Series Lines + Subtle Area under hovered series */}
                    {visibleSeries.map((s) => {
                      const pts = s.values.map((v, i) => ({ x: xFor(i), y: yFor(v) }));
                      const linePath = smooth
                        ? buildSmoothPath(pts)
                        : pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
                      const isDimmed = hoveredTag !== null && hoveredTag !== s.tagName;
                      const isFocused = hoveredTag === s.tagName;

                      const areaPath =
                        pts.length > 1
                          ? `${linePath} L ${pts[pts.length - 1].x.toFixed(2)} ${yFor(0).toFixed(2)} L ${pts[0].x.toFixed(2)} ${yFor(0).toFixed(2)} Z`
                          : '';

                      return (
                        <g key={s.tagName} style={{ opacity: isDimmed ? 0.16 : 1, transition: 'opacity 150ms ease' }}>
                          {isFocused && areaPath && (
                            <path d={areaPath} fill={hexToRgba(s.color, 0.14)} stroke="none" />
                          )}
                          <path
                            d={linePath}
                            fill="none"
                            stroke={s.color}
                            strokeWidth={isFocused ? 3 : 2}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          {bucketCount <= 35 &&
                            pts.map((p, i) =>
                              s.values[i] > 0 ? (
                                <circle
                                  key={i}
                                  cx={p.x}
                                  cy={p.y}
                                  r={hoverBucketIdx === i ? 4.5 : 2.5}
                                  fill={s.color}
                                  stroke="#09090d"
                                  strokeWidth={1.5}
                                />
                              ) : null
                            )}
                        </g>
                      );
                    })}

                    {/* Hover Crosshair */}
                    {hoverBucketIdx !== null && (
                      <g>
                        <line
                          x1={xFor(hoverBucketIdx)}
                          x2={xFor(hoverBucketIdx)}
                          y1={PAD.top}
                          y2={H - PAD.bottom}
                          stroke="rgba(129, 140, 248, 0.55)"
                          strokeWidth={1}
                          strokeDasharray="3 3"
                        />
                        {visibleSeries.map((s) => {
                          const val = s.values[hoverBucketIdx] || 0;
                          if (val <= 0) return null;
                          return (
                            <circle
                              key={s.tagName}
                              cx={xFor(hoverBucketIdx)}
                              cy={yFor(val)}
                              r={5}
                              fill={s.color}
                              stroke="#f4f4f5"
                              strokeWidth={1.5}
                            />
                          );
                        })}
                      </g>
                    )}
                  </>
                ) : (
                  /* Stacked Histogram Bars — smallest at bottom, dominant (largest) tag ALWAYS at the top */
                  <>
                    {hoverBucketIdx !== null && (
                      <rect
                        x={xFor(hoverBucketIdx) - slotW / 2}
                        y={PAD.top}
                        width={slotW}
                        height={plotH}
                        fill="rgba(255, 255, 255, 0.035)"
                        rx={4}
                      />
                    )}
                    {Array.from({ length: bucketCount }, (_, i) => {
                      const items = visibleSeries
                        .map((s) => ({ tagName: s.tagName, color: s.color, val: s.values[i] || 0 }))
                        .filter((x) => x.val > 0)
                        .sort((a, b) => a.val - b.val); // ascending so largest sits on TOP!

                      if (items.length === 0) return null;

                      const cx = xFor(i);
                      const barX = cx - barW / 2;
                      const isColHovered = hoverBucketIdx === i;
                      let cumVal = 0;

                      return (
                        <g key={i}>
                          {items.map((seg, segIdx) => {
                            const yBottom = yFor(cumVal);
                            cumVal += seg.val;
                            const yTop = yFor(cumVal);
                            const segH = Math.max(1.5, yBottom - yTop);
                            const isTop = segIdx === items.length - 1;
                            const isDimmed = hoveredTag !== null && hoveredTag !== seg.tagName;

                            return (
                              <g
                                key={seg.tagName}
                                style={{ opacity: isDimmed ? 0.18 : 1, transition: 'opacity 150ms ease' }}
                              >
                                <rect
                                  x={barX}
                                  y={yTop}
                                  width={barW}
                                  height={Math.max(1, segH - (segIdx > 0 ? 0.75 : 0))}
                                  rx={isTop ? Math.min(4, barW / 3) : 0}
                                  fill={hexToRgba(seg.color, isColHovered ? 0.92 : 0.74)}
                                />
                                {isTop && (
                                  <line
                                    x1={barX + 1}
                                    x2={barX + barW - 1}
                                    y1={yTop + 0.75}
                                    y2={yTop + 0.75}
                                    stroke={seg.color}
                                    strokeWidth={2}
                                    strokeLinecap="round"
                                  />
                                )}
                              </g>
                            );
                          })}
                        </g>
                      );
                    })}
                  </>
                )}
              </svg>

              {/* Hover Readout Strip */}
              <div className="mt-2 glass-card rounded-xl px-3.5 py-2.5 min-h-[42px] flex flex-wrap items-center gap-3 text-xs">
                {hoverBucketIdx !== null ? (
                  <>
                    <span className="font-mono text-indigo-300 font-medium shrink-0">
                      {groupBy === 'week' ? `Week of ${data.buckets[hoverBucketIdx]}` : data.buckets[hoverBucketIdx]}
                    </span>
                    <span className="text-zinc-600">|</span>
                    {visibleSeries
                      .map((s) => ({ name: s.tagName, color: s.color, hrs: s.values[hoverBucketIdx] || 0 }))
                      .filter((x) => x.hrs > 0)
                      .sort((a, b) => b.hrs - a.hrs)
                      .map((item) => (
                        <span key={item.name} className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: item.color }} />
                          <span className="text-zinc-200">{item.name}:</span>
                          <span className="font-mono text-zinc-300 font-medium">{item.hrs}h</span>
                        </span>
                      ))}
                    {visibleSeries.every((s) => (s.values[hoverBucketIdx] || 0) === 0) && (
                      <span className="text-zinc-500">No tagged hours in this {groupBy}</span>
                    )}
                  </>
                ) : (
                  <span className="text-zinc-500">
                    Hover across the chart to inspect exact hours per tag • Hover any tag on the right to isolate its curve
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Tag Checklist / Legend */}
        <div className="glass-panel rounded-2xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-300">
              {effectiveSource === 'app' ? 'Applications' : 'Tags'} ({data?.series.length ?? 0})
            </span>
            <div className="flex items-center gap-1.5 text-[11px]">
              <button
                onClick={() => data && setSelectedTags(new Set(data.series.slice(0, 5).map((s) => s.tagName)))}
                className="px-2 py-0.5 rounded-md bg-white/[0.04] hover:bg-white/[0.08] text-zinc-300"
              >
                Top 5
              </button>
              <button
                onClick={() => data && setSelectedTags(new Set(data.series.map((s) => s.tagName)))}
                className="px-2 py-0.5 rounded-md bg-white/[0.04] hover:bg-white/[0.08] text-zinc-300"
              >
                All
              </button>
              <button
                onClick={() => setSelectedTags(new Set())}
                className="px-2 py-0.5 rounded-md bg-white/[0.04] hover:bg-white/[0.08] text-zinc-400"
              >
                None
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 max-h-[380px] overflow-y-auto pr-1">
            {data?.series.map((s) => {
              const checked = selectedTags.has(s.tagName);
              const pct = data.totalTaggedHours > 0 ? Math.round((s.totalHours / data.totalTaggedHours) * 100) : 0;
              return (
                <div
                  key={s.tagName}
                  onMouseEnter={() => setHoveredTag(s.tagName)}
                  onMouseLeave={() => setHoveredTag(null)}
                  onClick={() => toggleTag(s.tagName)}
                  className={`rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 cursor-pointer border transition-all ${
                    checked
                      ? 'bg-white/[0.045] border-white/[0.1]'
                      : 'bg-transparent border-transparent opacity-50 hover:opacity-80'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      style={{
                        backgroundColor: checked ? s.color : 'transparent',
                        borderColor: s.color,
                      }}
                      className="w-4 h-4 rounded-md border flex items-center justify-center shrink-0"
                    >
                      {checked && <Check className="w-3 h-3 text-[#09090d] stroke-[3]" />}
                    </span>
                    <span className="text-xs text-zinc-200 truncate">{s.tagName}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[11px] font-mono text-zinc-300">{s.totalHours}h</span>
                    <span className="text-[10px] text-zinc-500">({pct}%)</span>
                    <button
                      type="button"
                      title="Solo this tag"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedTags(new Set([s.tagName]));
                      }}
                      className="p-1 rounded text-zinc-500 hover:text-indigo-300 hover:bg-white/[0.06]"
                    >
                      <Eye className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
