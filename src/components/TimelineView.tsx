import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Layers,
  Plus,
  Sparkles,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ActivityInterval, DayTimelineData, DeviceFilter, TagDefinition } from '../../shared/types';
import { formatDateStr, formatDuration, formatPrettyDate, formatTime, hexToRgba, shiftDateStr } from '../lib/format';
import { IntervalTrack } from './IntervalTrack';

interface TimelineViewProps {
  date: string;
  onChangeDate: (next: string) => void;
  deviceFilter?: DeviceFilter;
  data: DayTimelineData | null;
  tags: TagDefinition[];
  loading: boolean;
  aiRunning: boolean;
  aiMessage: string | null;
  onRunAiAutoTag: () => void;
  onOpenBatchAiTag: () => void;
  onConfirmAllAi: () => void;
  onDiscardAllAi: () => void;
  onOpenCreateBlock: (startTs: number, endTs: number) => void;
  onOpenEditBlock: (block: ActivityInterval) => void;
}

const HOUR_MS = 60 * 60 * 1000;

export const TimelineView: React.FC<TimelineViewProps> = ({
  date,
  onChangeDate,
  deviceFilter = 'pc',
  data,
  loading,
  aiRunning,
  aiMessage,
  onRunAiAutoTag,
  onOpenBatchAiTag,
  onConfirmAllAi,
  onDiscardAllAi,
  onOpenCreateBlock,
  onOpenEditBlock,
}) => {
  // 23 or 25 hours on days when the clock changes
  const dayMs = data ? data.dayEndTs - data.dayStartTs : 24 * HOUR_MS;
  const [zoom, setZoom] = useState<number>(1);
  const [hoverXRatio, setHoverXRatio] = useState<number | null>(null);
  const [hoverPx, setHoverPx] = useState<number | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [dragStartRatio, setDragStartRatio] = useState<number | null>(null);
  const [dragCurrentRatio, setDragCurrentRatio] = useState<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const trackContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingAnchorRef = useRef<{ ratio: number; clientOffsetX: number } | null>(null);
  const panStartRef = useRef<{ clientX: number; scrollLeft: number } | null>(null);

  // Smooth Right-Click (or Middle-Click) drag-to-pan across the zoomed timeline
  useEffect(() => {
    if (!isPanning) return;

    const onWindowMouseMove = (e: MouseEvent) => {
      const start = panStartRef.current;
      const el = scrollContainerRef.current;
      if (!start || !el) return;
      const dx = e.clientX - start.clientX;
      el.scrollLeft = Math.max(0, start.scrollLeft - dx);
    };

    const onWindowMouseUp = () => {
      panStartRef.current = null;
      setIsPanning(false);
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [isPanning]);

  // Smooth mouse-wheel zoom centered on cursor (Shift+Wheel pans horizontally)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (e.shiftKey) {
        // Horizontal pan
        if (Math.abs(e.deltaY) > 0) {
          e.preventDefault();
          el.scrollLeft += e.deltaY;
        }
        return;
      }

      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mouseOffsetX = e.clientX - rect.left;
      const currentScrollWidth = el.scrollWidth || rect.width;
      const cursorRatio = Math.max(0, Math.min(1, (el.scrollLeft + mouseOffsetX) / currentScrollWidth));

      const factor = e.deltaY < 0 ? 1.24 : 1 / 1.24;
      setZoom((prev) => {
        const next = Math.max(1, Math.min(24, Math.round(prev * factor * 100) / 100));
        if (next !== prev) {
          pendingAnchorRef.current = { ratio: cursorRatio, clientOffsetX: mouseOffsetX };
        }
        return next;
      });
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Keep the exact timestamp pinned under the cursor after zoom changes
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    const el = scrollContainerRef.current;
    if (!anchor || !el) return;
    pendingAnchorRef.current = null;
    const newScrollWidth = el.scrollWidth;
    el.scrollLeft = Math.max(0, anchor.ratio * newScrollWidth - anchor.clientOffsetX);
  }, [zoom]);

  const rulerTicks = useMemo(() => {
    const stepMin = zoom >= 11 ? 5 : zoom >= 5 ? 15 : zoom >= 2.2 ? 30 : 60;
    const totalMins = dayMs / 60_000;
    const [y, mo, d] = date.split('-').map(Number);
    const startTs = data?.dayStartTs ?? new Date(y, mo - 1, d).getTime();
    const ticks: Array<{ pct: number; label: string; isHour: boolean }> = [];
    for (let m = 0; m < totalMins; m += stepMin) {
      ticks.push({
        pct: (m / totalMins) * 100,
        label: formatTime(startTs + m * 60_000),
        isHour: m % 60 === 0,
      });
    }
    return ticks;
  }, [zoom, dayMs, date, data?.dayStartTs]);

  const hasUnreviewedAi = useMemo(
    () => Boolean(data?.tags.some((t) => t.isAiUnreviewed)),
    [data]
  );

  const hoverTs = useMemo(() => {
    if (hoverXRatio === null || !data) return null;
    return Math.round(data.dayStartTs + hoverXRatio * dayMs);
  }, [hoverXRatio, data, dayMs]);

  const hoverSnapshot = useMemo(() => {
    if (hoverTs === null || !data) return null;
    const findAt = (list: ActivityInterval[]) =>
      list.find((it) => it.startTs <= hoverTs && it.endTs >= hoverTs) || null;
    return {
      tag: findAt(data.tags),
      usage: findAt(data.usage),
      app: findAt(data.apps),
      doc: findAt(data.documents),
    };
  }, [hoverTs, data]);

  const getRatioFromMouse = (clientX: number): number => {
    const el = trackContainerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handleTimelineMouseDown = (e: React.MouseEvent) => {
    // Right mouse button (2) or Middle mouse button (1) -> grab & pan horizontally
    if (e.button === 2 || e.button === 1) {
      const el = scrollContainerRef.current;
      if (!el) return;
      e.preventDefault();
      panStartRef.current = { clientX: e.clientX, scrollLeft: el.scrollLeft };
      setIsPanning(true);
      setHoverXRatio(null);
      setHoverPx(null);
    }
  };

  const handleTagTrackMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || !data) return;
    const r = getRatioFromMouse(e.clientX);
    setDragStartRatio(r);
    setDragCurrentRatio(r);
  };

  const handleTrackMouseMove = (e: React.MouseEvent) => {
    if (isPanning) return;
    const el = trackContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const r = rect.width > 0 ? px / rect.width : 0;
    setHoverXRatio(r);
    setHoverPx(Math.round(px));
    if (dragStartRatio !== null) {
      setDragCurrentRatio(r);
    }
  };

  const handleTrackMouseUp = () => {
    if (dragStartRatio !== null && dragCurrentRatio !== null && data) {
      const a = Math.min(dragStartRatio, dragCurrentRatio);
      const b = Math.max(dragStartRatio, dragCurrentRatio);
      if (b - a > 0.003) {
        const startTs = Math.round(data.dayStartTs + a * dayMs);
        const endTs = Math.round(data.dayStartTs + b * dayMs);
        onOpenCreateBlock(startTs, endTs);
      }
    }
    setDragStartRatio(null);
    setDragCurrentRatio(null);
  };

  const renderTagBlocks = (items: ActivityInterval[], dayStartTs: number) => {
    return items.map((it) => {
      const leftPct = ((it.startTs - dayStartTs) / dayMs) * 100;
      const rawWidthPct = Math.max(((it.endTs - it.startTs) / dayMs) * 100, 0);
      const color = it.color || '#818cf8';
      const scaledWidthPct = rawWidthPct * zoom;
      const showLabel = scaledWidthPct > 3.2;
      const useGap = scaledWidthPct > 0.45;

      return (
        <div
          key={it.id}
          onClick={(e) => {
            e.stopPropagation();
            onOpenEditBlock(it);
          }}
          style={{
            left: `${leftPct}%`,
            width: useGap ? `calc(${rawWidthPct}% - 1px)` : `${rawWidthPct}%`,
            backgroundColor: hexToRgba(color, 0.26),
            boxShadow: `inset 2px 0 0 ${color}, inset 0 0 0 1px ${hexToRgba(color, 0.55)}`,
          }}
          className="absolute top-1 bottom-1 rounded-[4px] overflow-hidden min-w-0 p-0 cursor-pointer hover:brightness-125 flex items-center"
        >
          {showLabel && (
            <div className="flex items-center gap-1.5 px-2 min-w-0 w-full overflow-hidden">
              <span className="text-[11px] font-medium text-zinc-100 truncate">{it.name}</span>
              {it.isAiUnreviewed && (
                <span className="shrink-0 text-[9px] px-1 py-0.5 rounded bg-indigo-500/30 text-indigo-200 border border-indigo-400/30">
                  AI
                </span>
              )}
            </div>
          )}
        </div>
      );
    });
  };

  const todayStr = formatDateStr(new Date());

  return (
    <div className="flex flex-col gap-5 pb-8">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="glass-card rounded-xl p-1 flex items-center gap-1">
            <button
              onClick={() => onChangeDate(shiftDateStr(date, -1))}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors"
              title="Previous day"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              type="date"
              value={date}
              onChange={(e) => e.target.value && onChangeDate(e.target.value)}
              className="bg-transparent text-sm font-medium text-zinc-100 px-2 py-1 outline-none cursor-pointer"
            />
            <button
              onClick={() => onChangeDate(shiftDateStr(date, 1))}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors"
              title="Next day"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          {date !== todayStr && (
            <button
              onClick={() => onChangeDate(todayStr)}
              className="glass-card glass-card-hover px-3 py-1.5 rounded-xl text-xs font-medium text-zinc-300"
            >
              Today
            </button>
          )}
          <span className="text-sm text-zinc-400 ml-2 hidden sm:inline">{formatPrettyDate(date)}</span>
        </div>

        <div className="flex items-center gap-2">
          {hasUnreviewedAi && (
            <>
              <button
                onClick={onConfirmAllAi}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 hover:bg-emerald-500/25 transition-colors"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Confirm AI Tags
              </button>
              <button
                onClick={onDiscardAllAi}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-rose-500/15 text-rose-300 border border-rose-500/25 hover:bg-rose-500/25 transition-colors"
                title="Remove all unconfirmed AI tags for this day (keeps manual tags)"
              >
                <XCircle className="w-3.5 h-3.5" />
                Discard AI Tags
              </button>
            </>
          )}

          <div className="flex items-center rounded-xl overflow-hidden border border-indigo-400/30 bg-indigo-500/20">
            <button
              onClick={onRunAiAutoTag}
              disabled={aiRunning}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/30 disabled:opacity-50 transition-all"
            >
              <Sparkles className={`w-3.5 h-3.5 ${aiRunning ? 'animate-spin' : ''}`} />
              {aiRunning ? 'AI Tagging...' : 'AI Auto-Tag Day'}
            </button>
            <button
              onClick={onOpenBatchAiTag}
              disabled={aiRunning}
              title="AI Auto-Tag multiple days (week, month, custom range)"
              className="px-2 py-1.5 text-indigo-200 hover:bg-indigo-500/35 border-l border-indigo-400/25 disabled:opacity-50 transition-all"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            onClick={() => {
              const now = Date.now();
              if (date === todayStr || !data) {
                onOpenCreateBlock(now - 30 * 60_000, now);
                return;
              }
              // On another day, start from the same clock time of the day being viewed
              const clock = new Date(data.dayStartTs);
              clock.setHours(new Date(now).getHours(), new Date(now).getMinutes());
              const at = Math.max(data.dayStartTs + 30 * 60_000, clock.getTime());
              onOpenCreateBlock(at - 30 * 60_000, at);
            }}
            className="glass-card glass-card-hover flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-zinc-200"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Tag
          </button>

          <div className="glass-card rounded-xl p-1 flex items-center gap-0.5">
            <button
              onClick={() => setZoom((z) => Math.max(1, Math.round((z / 1.5) * 100) / 100))}
              disabled={zoom <= 1}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 disabled:opacity-30"
              title="Zoom out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setZoom(1)}
              className="text-[11px] font-mono text-zinc-300 hover:text-indigo-300 px-1.5 min-w-[40px] text-center"
              title="Click to reset zoom to 1x"
            >
              {zoom < 10 ? `${zoom.toFixed(1)}x` : `${Math.round(zoom)}x`}
            </button>
            <button
              onClick={() => setZoom((z) => Math.min(24, Math.round(z * 1.5 * 100) / 100))}
              disabled={zoom >= 24}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 disabled:opacity-30"
              title="Zoom in"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {aiMessage && (
        <div className="glass-card rounded-xl px-4 py-2.5 text-xs text-indigo-200 border-indigo-400/25 flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span>{aiMessage}</span>
        </div>
      )}

      {/* Multi-Track Visual Timeline */}
      <div className="glass-panel rounded-2xl p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between text-xs text-zinc-400">
          <span className="font-medium text-zinc-300">24-Hour Activity Timeline</span>
          <span className="text-[11px] text-zinc-500">
            Scroll to zoom • <span className="text-zinc-400">Right-drag</span> to pan • Left-drag on <span className="text-zinc-300">Tags</span> to create block
          </span>
        </div>

        <div
          ref={scrollContainerRef}
          onMouseDown={handleTimelineMouseDown}
          onContextMenu={(e) => e.preventDefault()}
          style={{ isolation: 'isolate', contain: 'paint' }}
          className={`overflow-x-auto pb-2 ${isPanning ? 'cursor-grabbing' : ''}`}
        >
          <div
            ref={trackContainerRef}
            style={{ width: `${zoom * 100}%`, minWidth: '100%' }}
            className="relative select-none"
            onMouseMove={handleTrackMouseMove}
            onMouseLeave={() => {
              setHoverXRatio(null);
              setHoverPx(null);
              if (dragStartRatio !== null) handleTrackMouseUp();
            }}
            onMouseUp={handleTrackMouseUp}
          >
            {/* Adaptive time ruler */}
            <div className="relative h-6 border-b border-white/[0.06] mb-2">
              {rulerTicks.map((t) => (
                <div
                  key={t.pct}
                  style={{ left: `${t.pct}%` }}
                  className={`absolute top-0 bottom-0 border-l pl-1.5 text-[10px] font-mono ${
                    t.isHour
                      ? 'border-white/[0.1] text-zinc-400'
                      : 'border-white/[0.04] text-zinc-600'
                  }`}
                >
                  {t.label}
                </div>
              ))}
            </div>

            {loading && !data ? (
              <div className="h-44 flex items-center justify-center text-xs text-zinc-500">Loading timeline...</div>
            ) : data ? (
              <div className="flex flex-col gap-2.5">
                {/* Track 1: Tags */}
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center justify-between">
                    <span>Tags ({data.tags.length})</span>
                    <span>{formatDuration(data.totalTaggedSec)}</span>
                  </div>
                  <div
                    onMouseDown={handleTagTrackMouseDown}
                    className="relative h-11 rounded-xl bg-white/[0.025] border border-white/[0.06] cursor-crosshair overflow-hidden"
                  >
                    {renderTagBlocks(data.tags, data.dayStartTs)}
                    {dragStartRatio !== null && dragCurrentRatio !== null && (
                      <div
                        style={{
                          left: `${Math.min(dragStartRatio, dragCurrentRatio) * 100}%`,
                          width: `${Math.abs(dragCurrentRatio - dragStartRatio) * 100}%`,
                        }}
                        className="absolute top-1 bottom-1 rounded-md bg-indigo-400/25 border border-indigo-400/70 pointer-events-none"
                      />
                    )}
                  </div>
                </div>

                {/* Track 2: Active / Away */}
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center justify-between">
                    <span>
                      {deviceFilter === 'android'
                        ? 'Mobile Usage'
                        : deviceFilter === 'all'
                          ? 'Combined Usage (PC + Mobile)'
                          : 'Computer Usage'}
                    </span>
                    <span>Active {formatDuration(data.totalActiveSec)}</span>
                  </div>
                  <div className="relative h-6 rounded-lg bg-white/[0.02] border border-white/[0.05] overflow-hidden">
                    <IntervalTrack items={data.usage} dayStartTs={data.dayStartTs} dayMs={dayMs} />
                  </div>
                </div>

                {/* Track 3: Applications */}
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center justify-between">
                    <span>Applications</span>
                    <span>{data.apps.length.toLocaleString()} intervals</span>
                  </div>
                  <div className="relative h-9 rounded-xl bg-white/[0.02] border border-white/[0.05] overflow-hidden">
                    <IntervalTrack items={data.apps} dayStartTs={data.dayStartTs} dayMs={dayMs} />
                  </div>
                </div>

                {/* Track 4: Documents / URLs */}
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center justify-between">
                    <span>Documents &amp; Browser Tabs</span>
                    <span>{data.documents.length.toLocaleString()} intervals</span>
                  </div>
                  <div className="relative h-7 rounded-lg bg-white/[0.02] border border-white/[0.05] overflow-hidden">
                    <IntervalTrack items={data.documents} dayStartTs={data.dayStartTs} dayMs={dayMs} />
                  </div>
                </div>
              </div>
            ) : null}

            {/* Vertical hover scrubber (GPU-composited integer transform prevents backdrop-filter repaint trails) */}
            {hoverPx !== null && !isPanning && (
              <div
                style={{
                  left: 0,
                  transform: `translate3d(${hoverPx}px, 0, 0)`,
                  willChange: 'transform',
                }}
                className="absolute top-6 bottom-0 w-px bg-indigo-400/75 pointer-events-none z-20"
              />
            )}
          </div>
        </div>

        {/* Live Hover Inspector Bar */}
        <div className="h-10 rounded-xl bg-white/[0.025] border border-white/[0.05] px-3.5 flex items-center gap-4 text-xs overflow-hidden">
          {hoverTs !== null && hoverSnapshot ? (
            <>
              <span className="font-mono text-indigo-300 font-medium shrink-0">{formatTime(hoverTs)}</span>
              <span className="text-zinc-600">|</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-zinc-500">Tag:</span>
                <span className="text-zinc-200 font-medium">{hoverSnapshot.tag?.name ?? '—'}</span>
              </div>
              <span className="text-zinc-600">|</span>
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <span className="text-zinc-500 shrink-0">App:</span>
                <span className="text-zinc-200 font-medium shrink-0">{hoverSnapshot.app?.name ?? '—'}</span>
                {hoverSnapshot.app?.detail && (
                  <span className="text-zinc-400 truncate">— {hoverSnapshot.app.detail}</span>
                )}
              </div>
              {hoverSnapshot.doc && (
                <>
                  <span className="text-zinc-600 hidden lg:inline">|</span>
                  <span className="text-sky-300/90 truncate max-w-[260px] hidden lg:inline">
                    {hoverSnapshot.doc.detail || hoverSnapshot.doc.name}
                  </span>
                </>
              )}
            </>
          ) : (
            <span className="text-zinc-500">Hover anywhere on the timeline to inspect apps, window titles, URLs, and tags</span>
          )}
        </div>
      </div>

      {/* Day Summary Cards */}
      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Quick Metrics */}
          <div className="glass-panel rounded-2xl p-5 flex flex-col justify-between gap-4">
            <div className="text-xs font-medium text-zinc-400 flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-indigo-400" />
              Day Pulse
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="glass-card rounded-xl p-3">
                <div className="text-[11px] text-zinc-500">Active Time</div>
                <div className="text-xl font-semibold text-zinc-100 mt-0.5">{formatDuration(data.totalActiveSec)}</div>
              </div>
              <div className="glass-card rounded-xl p-3">
                <div className="text-[11px] text-zinc-500">Tagged</div>
                <div className="text-xl font-semibold text-indigo-300 mt-0.5">{formatDuration(data.totalTaggedSec)}</div>
              </div>
              <div className="glass-card rounded-xl p-3">
                <div className="text-[11px] text-zinc-500">Away</div>
                <div className="text-lg font-medium text-zinc-300 mt-0.5">{formatDuration(data.totalAwaySec)}</div>
              </div>
              <div className="glass-card rounded-xl p-3">
                <div className="text-[11px] text-zinc-500">App Switches</div>
                <div className="text-lg font-medium text-zinc-300 mt-0.5">{data.contextSwitches}</div>
              </div>
            </div>
          </div>

          {/* Top Tags */}
          <div className="glass-panel rounded-2xl p-5 flex flex-col gap-3">
            <div className="text-xs font-medium text-zinc-400 flex items-center gap-2">
              <Layers className="w-3.5 h-3.5 text-indigo-400" />
              Tags Breakdown
            </div>
            {data.topTags.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-6 text-xs text-zinc-500 gap-2">
                <span>No tags for this day yet.</span>
                <span className="text-[11px] text-zinc-600">Drag on the Tags track or click AI Auto-Tag Day.</span>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5 max-h-48 overflow-y-auto pr-1">
                {data.topTags.map((t) => {
                  const pct = data.totalTaggedSec > 0 ? Math.round((t.durationSec / data.totalTaggedSec) * 100) : 0;
                  return (
                    <div key={t.name} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
                          <span className="text-zinc-200 truncate">{t.name}</span>
                        </div>
                        <span className="text-zinc-400 font-mono text-[11px] shrink-0">
                          {formatDuration(t.durationSec)} ({pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/[0.05] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${pct}%`, backgroundColor: t.color }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Top Apps */}
          <div className="glass-panel rounded-2xl p-5 flex flex-col gap-3">
            <div className="text-xs font-medium text-zinc-400">Top Applications</div>
            {data.topApps.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-xs text-zinc-500 py-6">
                No application activity recorded
              </div>
            ) : (
              <div className="flex flex-col gap-2 max-h-48 overflow-y-auto pr-1">
                {data.topApps.slice(0, 7).map((a) => {
                  const pct = data.totalActiveSec > 0 ? Math.min(100, Math.round((a.durationSec / data.totalActiveSec) * 100)) : 0;
                  return (
                    <div key={a.name} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: a.color }} />
                          <span className="text-zinc-200 truncate">{a.name}</span>
                        </div>
                        <span className="text-zinc-400 font-mono text-[11px] shrink-0">{formatDuration(a.durationSec)}</span>
                      </div>
                      <div className="h-1 rounded-full bg-white/[0.04] overflow-hidden">
                        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: a.color }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
