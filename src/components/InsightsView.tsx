import React, { useState } from 'react';
import { Activity, Clock, Flame, Shuffle, Sparkles } from 'lucide-react';
import type { AnalyticsSource, HourlyProfileSlot, InsightsData } from '../../shared/types';
import { formatDuration, hexToRgba } from '../lib/format';
import { PeriodRecapCard } from './PeriodRecapCard';

interface InsightsViewProps {
  rangeDays: number;
  onChangeRange: (days: number) => void;
  source: AnalyticsSource;
  onChangeSource: (src: AnalyticsSource) => void;
  data: InsightsData | null;
  loading: boolean;
}

const RANGES = [
  { label: '7 Days', days: 7 },
  { label: '30 Days', days: 30 },
  { label: '90 Days', days: 90 },
  { label: '1 Year', days: 365 },
  { label: 'All Time', days: 2000 },
];

export const InsightsView: React.FC<InsightsViewProps> = ({
  rangeDays,
  onChangeRange,
  source,
  onChangeSource,
  data,
  loading,
}) => {
  const [selectedHour, setSelectedHour] = useState<number | null>(null);

  const effectiveSource = data?.effectiveSource ?? source;
  const showingAppsFallback = source === 'tag' && effectiveSource === 'app';

  const activeSlot: HourlyProfileSlot | null =
    data && selectedHour !== null ? data.hourlyProfile[selectedHour] : null;

  const maxActiveMin = data
    ? Math.max(10, ...data.hourlyProfile.map((h) => h.avgActiveMinutes))
    : 60;

  const maxTrendHours = data
    ? Math.max(2, ...data.dailyTrends.map((d) => d.activeHours))
    : 10;

  return (
    <div className="flex flex-col gap-5 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-zinc-100 tracking-tight">Smart Insights</h1>
          <p className="text-xs text-zinc-500 mt-0.5">
            High-signal patterns from your real history — no noisy dashboards
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="glass-card rounded-xl p-1 flex items-center gap-0.5">
            <button
              onClick={() => onChangeSource('tag')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                source === 'tag'
                  ? 'bg-indigo-500/25 text-indigo-100 border border-indigo-400/30'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Tags
            </button>
            <button
              onClick={() => onChangeSource('app')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                source === 'app'
                  ? 'bg-sky-500/25 text-sky-100 border border-sky-400/30'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Applications
            </button>
          </div>

          <div className="glass-card rounded-xl p-1 flex items-center gap-1">
            {RANGES.map((r) => (
              <button
                key={r.days}
                onClick={() => onChangeRange(r.days)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  rangeDays === r.days
                    ? 'bg-indigo-500/25 text-indigo-200 border border-indigo-400/30'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading && !data ? (
        <div className="glass-panel rounded-2xl h-64 flex items-center justify-center text-xs text-zinc-500">
          Analyzing your patterns...
        </div>
      ) : data ? (
        <>
          {/* 4 Minimalist KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="glass-panel rounded-2xl p-4 flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>Avg Active / Day</span>
                <Clock className="w-3.5 h-3.5 text-indigo-400" />
              </div>
              <div className="text-2xl font-semibold text-zinc-100">{data.avgDailyActiveHours}h</div>
              <div className="text-[11px] text-zinc-500">{data.totalActiveHours}h total in period</div>
            </div>

            <div className="glass-panel rounded-2xl p-4 flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>Deep Work / Day</span>
                <Flame className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-semibold text-emerald-300">{data.avgDeepWorkHours}h</span>
                {typeof data.avgDeepWorkPct === 'number' && (
                  <span className="text-xs font-mono text-emerald-300/80">{data.avgDeepWorkPct}%</span>
                )}
              </div>
              <div className="text-[11px] text-zinc-500">Focused blocks ≥ 25 min</div>
            </div>

            <div className="glass-panel rounded-2xl p-4 flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>Peak Activity Hour</span>
                <Sparkles className="w-3.5 h-3.5 text-sky-400" />
              </div>
              <div className="text-2xl font-semibold text-sky-300">
                {data.peakFocusHour !== null ? `${String(data.peakFocusHour).padStart(2, '0')}:00` : '—'}
              </div>
              <div className="text-[11px] text-zinc-500">
                {data.peakFocusHour !== null && data.hourlyProfile[data.peakFocusHour]?.dominantTag
                  ? `Usually ${data.hourlyProfile[data.peakFocusHour].dominantTag}`
                  : 'Highest average screen presence'}
              </div>
            </div>

            <div className="glass-panel rounded-2xl p-4 flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>Context Switches</span>
                <Shuffle className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <div className="text-2xl font-semibold text-zinc-100">{data.avgSwitchesPerHour}/hr</div>
              <div className="text-[11px] text-zinc-500">Lower = deeper sustained focus</div>
            </div>
          </div>

          {/* SIGNATURE FEATURE: Average Day Profile by Hour */}
          <div className="glass-panel rounded-2xl p-6 flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                  <Activity className="w-4 h-4 text-indigo-400" />
                  Average Day Profile by Hour
                </h2>
                <p className="text-xs text-zinc-500 mt-0.5">
                  {showingAppsFallback
                    ? 'No tags for this device/period yet — automatically showing Applications (largest always on top)'
                    : `Which ${effectiveSource === 'app' ? 'applications' : 'tags'} dominate each hour of your typical day — largest always on top`}
                </p>
              </div>
              {activeSlot && (
                <div className="glass-card rounded-xl px-3.5 py-2 text-xs flex items-center gap-3">
                  <span className="font-mono text-indigo-300 font-medium">
                    {String(activeSlot.hour).padStart(2, '0')}:00 – {String((activeSlot.hour + 1) % 24).padStart(2, '0')}:00
                  </span>
                  <span className="text-zinc-500">•</span>
                  <span className="text-zinc-300">{activeSlot.avgActiveMinutes}m avg active</span>
                </div>
              )}
            </div>

            {/* 24-Hour Stacked Proportional Tag Columns (dominant tag always on top!) */}
            <div
              style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}
              className="grid gap-1.5 items-end h-56 pt-4"
            >
              {data.hourlyProfile.map((slot) => {
                const heightPct = Math.max(6, Math.round((slot.avgActiveMinutes / maxActiveMin) * 100));
                const isSelected = selectedHour === slot.hour;
                // breakdown is sorted descending by share; in a flex-col (top-to-bottom),
                // index 0 (largest/dominant tag) naturally sits at the very TOP of the bar!
                const segments = slot.breakdown.filter((b) => b.share > 0.01);
                const sumShare = segments.reduce((acc, s) => acc + s.share, 0) || 1;

                return (
                  <div
                    key={slot.hour}
                    onMouseEnter={() => setSelectedHour(slot.hour)}
                    onClick={() => setSelectedHour(slot.hour)}
                    className="flex flex-col items-center justify-end h-full gap-1.5 cursor-pointer group"
                  >
                    <div className="w-full flex-1 flex items-end">
                      <div
                        style={{ height: `${heightPct}%` }}
                        className={`w-full rounded-t-md overflow-hidden flex flex-col transition-all duration-150 ${
                          isSelected
                            ? 'ring-1 ring-white/40 brightness-125 scale-y-[1.03] shadow-lg'
                            : 'group-hover:brightness-110'
                        }`}
                      >
                        {segments.length > 0 ? (
                          segments.map((seg, idx) => {
                            const segPct = (seg.share / sumShare) * 100;
                            const isTop = idx === 0;
                            return (
                              <div
                                key={seg.tagName}
                                title={`${String(slot.hour).padStart(2, '0')}:00 — ${seg.tagName}: ${Math.round(seg.share * 100)}% (${seg.avgMinutes}m avg)`}
                                style={{
                                  height: `${segPct}%`,
                                  backgroundColor: hexToRgba(seg.color, isSelected ? 0.9 : 0.72),
                                  borderTopColor: isTop ? seg.color : 'rgba(9, 9, 13, 0.45)',
                                }}
                                className={`w-full shrink-0 ${isTop ? 'border-t-2' : 'border-t'}`}
                              />
                            );
                          })
                        ) : (
                          <div className="w-full h-full bg-white/[0.06] border-t border-white/[0.1]" />
                        )}
                      </div>
                    </div>
                    <span
                      className={`text-[10px] font-mono ${
                        isSelected ? 'text-zinc-100 font-semibold' : 'text-zinc-500'
                      }`}
                    >
                      {String(slot.hour).padStart(2, '0')}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Hourly Detail Strip */}
            <div className="glass-card rounded-xl p-4 min-h-[72px] flex flex-wrap items-center justify-between gap-4">
              {activeSlot ? (
                <>
                  <div className="flex items-center gap-3">
                    <div
                      className="w-3 h-10 rounded-full"
                      style={{ backgroundColor: activeSlot.dominantColor || '#52525b' }}
                    />
                    <div>
                      <div className="text-xs text-zinc-400">
                        At <span className="font-mono text-zinc-200">{String(activeSlot.hour).padStart(2, '0')}:00</span> you usually do:
                      </div>
                      <div className="text-base font-semibold text-zinc-100">
                        {activeSlot.dominantTag ?? 'Untagged / Inactive'}
                        {activeSlot.dominantTag && (
                          <span className="text-xs font-normal text-zinc-400 ml-2">
                            ({Math.round(activeSlot.dominantShare * 100)}% of tagged time)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeSlot.breakdown.map((b) => (
                      <div
                        key={b.tagName}
                        className="px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 border border-white/[0.07]"
                        style={{ backgroundColor: hexToRgba(b.color, 0.14) }}
                      >
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: b.color }} />
                        <span className="text-zinc-200">{b.tagName}</span>
                        <span className="text-zinc-400 font-mono text-[11px]">{Math.round(b.share * 100)}%</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                  <span className="text-zinc-500 mr-1">Typical Rhythm:</span>
                  {[9, 11, 14, 17, 20, 23].map((h) => {
                    const s = data.hourlyProfile[h];
                    if (!s?.dominantTag) return null;
                    return (
                      <button
                        key={h}
                        onClick={() => setSelectedHour(h)}
                        className="px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.07] hover:border-white/[0.15] flex items-center gap-1.5"
                      >
                        <span className="font-mono text-zinc-400">{String(h).padStart(2, '0')}:00</span>
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: s.dominantColor || '#818cf8' }} />
                        <span className="text-zinc-200">{s.dominantTag}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Daily Focus Trend + Tag Distribution */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 glass-panel rounded-2xl p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-medium text-zinc-200">Daily Active vs Deep Work</h3>
                  <p className="text-[11px] text-zinc-500">Recent {data.dailyTrends.length} days</p>
                </div>
                <div className="flex items-center gap-4 text-[11px] text-zinc-400">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-indigo-400/35 border border-indigo-400/50" /> Active Hours
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400/75" /> Deep Work
                  </span>
                </div>
              </div>

              <div className="flex items-end gap-1 h-40 pt-2">
                {data.dailyTrends.map((pt) => {
                  const actH = Math.round((pt.activeHours / maxTrendHours) * 100);
                  const deepH = Math.round((pt.deepWorkHours / maxTrendHours) * 100);
                  return (
                    <div
                      key={pt.date}
                      title={`${pt.date}: ${pt.activeHours}h active, ${pt.deepWorkHours}h deep work, ${pt.switchesPerHour} switches/hr${pt.topTag ? ` • Top: ${pt.topTag}` : ''}`}
                      className="flex-1 h-full flex items-end justify-center relative group"
                    >
                      <div
                        style={{ height: `${Math.max(2, actH)}%` }}
                        className="w-full max-w-[18px] rounded-t bg-indigo-400/25 border-t border-indigo-400/40 relative overflow-hidden transition-all group-hover:bg-indigo-400/40"
                      >
                        <div
                          style={{ height: `${actH > 0 ? Math.min(100, Math.round((deepH / actH) * 100)) : 0}%` }}
                          className="absolute bottom-0 left-0 right-0 bg-emerald-400/70"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-between text-[10px] font-mono text-zinc-500">
                <span>{data.dailyTrends[0]?.date}</span>
                <span>{data.dailyTrends[data.dailyTrends.length - 1]?.date}</span>
              </div>
            </div>

            {/* Tag / App Distribution */}
            <div className="glass-panel rounded-2xl p-5 flex flex-col gap-3">
              <h3 className="text-sm font-medium text-zinc-200">
                {effectiveSource === 'app' ? 'Applications Share' : 'Tag Share'}
              </h3>
              {data.tagDistribution.length === 0 ? (
                <div className="flex-1 flex items-center justify-center text-xs text-zinc-500">
                  No tags in this period yet
                </div>
              ) : (
                <div className="flex flex-col gap-2.5 max-h-52 overflow-y-auto pr-1">
                  {(() => {
                    const total = data.tagDistribution.reduce((a, b) => a + b.durationSec, 0) || 1;
                    return data.tagDistribution.slice(0, 10).map((t) => {
                      const pct = Math.round((t.durationSec / total) * 100);
                      return (
                        <div key={t.name} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-xs">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
                              <span className="text-zinc-200 truncate">{t.name}</span>
                            </div>
                            <span className="text-zinc-400 font-mono text-[11px] shrink-0">
                              {formatDuration(t.durationSec)} · {pct}%
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-white/[0.05] overflow-hidden">
                            <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: t.color }} />
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
            </div>
          </div>
          {/* AI Timeline Story & Period Recap */}
          <PeriodRecapCard />
        </>
      ) : null}
    </div>
  );
};
