import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Loader2,
  SkipForward,
  Sparkles,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import type { BatchAiTagProgress, BatchAiTagResult } from '../../shared/types';
import { formatDateStr } from '../lib/format';

interface BatchAiTagModalProps {
  onClose: () => void;
  onJumpToDate: (dateStr: string) => void;
  onDataUpdated: () => Promise<void>;
}

type RangePreset = 'last-3' | 'this-week' | 'last-7' | 'last-14' | 'this-month' | 'last-90' | 'custom';

function getPresetDates(preset: RangePreset): { fromDate: string; toDate: string } {
  const now = new Date();
  const today = formatDateStr(now);
  const y = now.getFullYear();
  const m = now.getMonth();

  switch (preset) {
    case 'last-3':
      return { fromDate: formatDateStr(new Date(y, m, now.getDate() - 2)), toDate: today };
    case 'this-week': {
      const day = now.getDay();
      const diff = day === 0 ? -6 : 1 - day;
      return { fromDate: formatDateStr(new Date(y, m, now.getDate() + diff)), toDate: today };
    }
    case 'last-7':
      return { fromDate: formatDateStr(new Date(y, m, now.getDate() - 6)), toDate: today };
    case 'last-14':
      return { fromDate: formatDateStr(new Date(y, m, now.getDate() - 13)), toDate: today };
    case 'this-month':
      return { fromDate: formatDateStr(new Date(y, m, 1)), toDate: today };
    case 'last-90':
      return { fromDate: formatDateStr(new Date(y, m, now.getDate() - 89)), toDate: today };
    default:
      return { fromDate: formatDateStr(new Date(y, m, now.getDate() - 6)), toDate: today };
  }
}

const PRESETS: Array<{ id: RangePreset; label: string }> = [
  { id: 'last-3', label: 'Last 3 Days' },
  { id: 'this-week', label: 'This Week' },
  { id: 'last-7', label: 'Last 7 Days' },
  { id: 'last-14', label: 'Last 14 Days' },
  { id: 'this-month', label: 'This Month' },
  { id: 'last-90', label: 'Last 3 Months' },
];

export const BatchAiTagModal: React.FC<BatchAiTagModalProps> = ({
  onClose,
  onJumpToDate,
  onDataUpdated,
}) => {
  const initial = useMemo(() => getPresetDates('last-7'), []);
  const [preset, setPreset] = useState<RangePreset>('last-7');
  const [fromDate, setFromDate] = useState(initial.fromDate);
  const [toDate, setToDate] = useState(initial.toDate);
  const [skipAlreadyTagged, setSkipAlreadyTagged] = useState(true);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BatchAiTagProgress | null>(null);
  const [result, setResult] = useState<BatchAiTagResult | null>(null);
  const [actionDoneMsg, setActionDoneMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsub = window.chronolens.onAiBatchProgress((p) => {
      setProgress(p);
    });
    return unsub;
  }, []);

  const dayCount = useMemo(() => {
    const [fy, fm, fd] = fromDate.split('-').map(Number);
    const [ty, tm, td] = toDate.split('-').map(Number);
    const diff = Math.round((new Date(ty, tm - 1, td).getTime() - new Date(fy, fm - 1, fd).getTime()) / 86_400_000) + 1;
    return Math.max(0, Math.min(366, diff));
  }, [fromDate, toDate]);

  const handleStart = async () => {
    if (dayCount <= 0) return;
    setRunning(true);
    setResult(null);
    setActionDoneMsg(null);
    try {
      const res = await window.chronolens.runAiAutoTagRange({
        fromDate,
        toDate,
        skipAlreadyTagged,
      });
      setResult(res);
      await onDataUpdated();
    } finally {
      setRunning(false);
    }
  };

  const handleConfirmAll = async () => {
    const count = await window.chronolens.confirmRangeAiTags(fromDate, toDate);
    setActionDoneMsg(`Confirmed ${count} AI tag blocks across ${fromDate} – ${toDate}.`);
    await onDataUpdated();
  };

  const handleDiscardAll = async () => {
    const count = await window.chronolens.discardRangeAiTags(fromDate, toDate);
    setActionDoneMsg(`Discarded ${count} unconfirmed AI tag blocks across ${fromDate} – ${toDate}.`);
    await onDataUpdated();
  };

  const pct =
    progress && progress.totalDays > 0
      ? Math.min(100, Math.round((progress.currentIndex / progress.totalDays) * 100))
      : 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="glass-panel rounded-2xl w-full max-w-xl p-6 flex flex-col gap-5 border border-white/[0.12] max-h-[85vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-indigo-300" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">AI Auto-Tag Multiple Days</h3>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Automatically tag a week, month, or any custom range — manual tags are always protected
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              if (running) window.chronolens.cancelAiBatch();
              onClose();
            }}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Range Picker */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                disabled={running}
                onClick={() => {
                  const r = getPresetDates(p.id);
                  setPreset(p.id);
                  setFromDate(r.fromDate);
                  setToDate(r.toDate);
                }}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-all disabled:opacity-40 ${
                  preset === p.id
                    ? 'bg-indigo-500/25 border-indigo-400/40 text-indigo-100'
                    : 'bg-white/[0.03] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="glass-card rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              <Calendar className="w-3.5 h-3.5 text-zinc-500" />
              <input
                type="date"
                disabled={running}
                value={fromDate}
                onChange={(e) => {
                  if (!e.target.value) return;
                  setPreset('custom');
                  setFromDate(e.target.value);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 outline-none"
              />
              <span className="text-zinc-500">→</span>
              <input
                type="date"
                disabled={running}
                value={toDate}
                onChange={(e) => {
                  if (!e.target.value) return;
                  setPreset('custom');
                  setToDate(e.target.value);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 outline-none"
              />
            </div>
            <span className="text-xs font-mono text-indigo-300">{dayCount} {dayCount === 1 ? 'day' : 'days'}</span>
          </div>

          <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={running}
              checked={skipAlreadyTagged}
              onChange={(e) => setSkipAlreadyTagged(e.target.checked)}
              className="accent-indigo-500"
            />
            Skip days that are already mostly tagged (≥ 65% of active time)
          </label>
        </div>

        {/* Live Progress & Per-Day Log */}
        {progress && (
          <div className="flex flex-col gap-2.5 min-h-0 flex-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-300">
                {running && progress.currentDate
                  ? `Tagging ${progress.currentDate} (${progress.currentIndex + 1}/${progress.totalDays})...`
                  : result
                    ? `Done: ${result.taggedDays} tagged, ${result.skippedDays} skipped${result.failedDays > 0 ? `, ${result.failedDays} failed` : ''}, ${result.totalBlocksCreated} blocks created`
                    : 'Preparing...'}
              </span>
              <span className="font-mono text-indigo-300">{pct}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
              <div
                className="h-full bg-indigo-400 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>

            <div className="glass-card rounded-xl p-2 flex flex-col gap-1 overflow-y-auto max-h-52">
              {progress.items.map((it) => (
                <div
                  key={it.date}
                  onClick={() => {
                    onJumpToDate(it.date);
                  }}
                  className="px-2.5 py-1.5 rounded-lg hover:bg-white/[0.04] flex items-center justify-between gap-2 text-xs cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {it.status === 'running' && <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />}
                    {it.status === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                    {(it.status === 'skipped-tagged' || it.status === 'skipped-empty') && (
                      <SkipForward className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    )}
                    {it.status === 'error' && <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />}
                    {(it.status === 'pending' || it.status === 'cancelled') && (
                      <span className="w-2 h-2 rounded-full bg-zinc-600 mx-0.5 shrink-0" />
                    )}
                    <span className="font-mono text-zinc-200 shrink-0">{it.date}</span>
                    {it.message && <span className="text-zinc-400 truncate">{it.message}</span>}
                  </div>
                  {it.status === 'done' && (
                    <span className="text-[11px] font-mono text-emerald-300 shrink-0">+{it.blocksCreated}</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {actionDoneMsg && (
          <div className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3.5 py-2">
            {actionDoneMsg}
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {result && result.totalBlocksCreated > 0 && !running ? (
            <div className="flex items-center gap-2">
              <button
                onClick={handleConfirmAll}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 hover:bg-emerald-500/25"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Confirm All
              </button>
              <button
                onClick={handleDiscardAll}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-rose-500/15 text-rose-300 border border-rose-500/25 hover:bg-rose-500/25"
              >
                <XCircle className="w-3.5 h-3.5" />
                Discard All
              </button>
            </div>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            {running ? (
              <button
                onClick={() => window.chronolens.cancelAiBatch()}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-rose-500/20 text-rose-200 border border-rose-500/30 hover:bg-rose-500/30"
              >
                <Square className="w-3 h-3 fill-current" />
                Stop
              </button>
            ) : (
              <>
                <button
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-zinc-200"
                >
                  Close
                </button>
                <button
                  onClick={handleStart}
                  disabled={dayCount <= 0}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-indigo-500/30 text-indigo-100 border border-indigo-400/40 hover:bg-indigo-500/40 disabled:opacity-40"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Auto-Tag {dayCount} {dayCount === 1 ? 'Day' : 'Days'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
