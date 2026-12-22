import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  CloudDownload,
  Database,
  History,
  Laptop,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Tag,
  X,
} from 'lucide-react';
import type {
  CloudBackupCatalog,
  CloudBackupDeviceInfo,
  CloudRestoreDeviceSelection,
  CloudRestoreResult,
} from '../../shared/types';
import { useKeepAlive } from '../lib/keepAlive';

interface CloudRestoreModalProps {
  initialCatalog?: CloudBackupCatalog | null;
  onClose: () => void;
  onRestored: () => Promise<void>;
}

interface DeviceDraft {
  includeRecentDays: boolean;
  onlyMissingRecent: boolean;
  archiveYears: string[];
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortDate(iso: string | null): string {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function buildInitialDrafts(
  catalog: CloudBackupCatalog,
  preset: 'missing' | 'all' | 'none'
): { restoreTagsRules: boolean; drafts: Record<string, DeviceDraft> } {
  const drafts: Record<string, DeviceDraft> = {};
  let anyMissing = false;

  for (const dev of catalog.devices) {
    if (preset === 'none') {
      drafts[dev.deviceId] = {
        includeRecentDays: false,
        onlyMissingRecent: false,
        archiveYears: [],
      };
      continue;
    }

    if (preset === 'all') {
      drafts[dev.deviceId] = {
        includeRecentDays: dev.recentDays.length > 0,
        onlyMissingRecent: false,
        archiveYears: dev.archives.map((a) => a.year),
      };
      continue;
    }

    // preset === 'missing'
    const hasMissingDays = dev.missingRecentDays.length > 0;
    const missingYears = dev.archives.filter((a) => !a.hasLocalData).map((a) => a.year);
    if (hasMissingDays || missingYears.length > 0) anyMissing = true;
    drafts[dev.deviceId] = {
      includeRecentDays: hasMissingDays,
      onlyMissingRecent: hasMissingDays && dev.missingRecentDays.length < dev.recentDays.length,
      archiveYears: missingYears,
    };
  }

  return {
    restoreTagsRules: preset === 'all' || (preset === 'missing' && anyMissing && catalog.hasTagsRules),
    drafts,
  };
}

export const CloudRestoreModal: React.FC<CloudRestoreModalProps> = ({
  initialCatalog,
  onClose,
  onRestored,
}) => {
  const [catalog, setCatalog] = useState<CloudBackupCatalog | null>(initialCatalog ?? null);
  const [loading, setLoading] = useState(!initialCatalog);
  const [error, setError] = useState<string | null>(null);

  const [restoreTagsRules, setRestoreTagsRules] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, DeviceDraft>>({});
  const [mode, setMode] = useState<'fill-missing' | 'overwrite'>('fill-missing');

  const [step, setStep] = useState<'select' | 'confirm' | 'done'>('select');
  const [confirmed, setConfirmed] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [result, setResult] = useState<CloudRestoreResult | null>(null);

  useKeepAlive(true);

  const applyCatalog = (cat: CloudBackupCatalog) => {
    setCatalog(cat);
    if (!cat.ok) {
      setError(cat.error || 'Could not inspect Google Drive folder.');
      return;
    }
    setError(null);
    const init = buildInitialDrafts(cat, 'missing');
    setRestoreTagsRules(init.restoreTagsRules);
    setDrafts(init.drafts);
  };

  const loadCatalog = async () => {
    setLoading(true);
    setError(null);
    try {
      const cat = await window.chronolens.inspectCloudBackup();
      applyCatalog(cat);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialCatalog) {
      applyCatalog(initialCatalog);
    } else {
      void loadCatalog();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyPreset = (preset: 'missing' | 'all' | 'none') => {
    if (!catalog) return;
    const init = buildInitialDrafts(catalog, preset);
    setRestoreTagsRules(init.restoreTagsRules);
    setDrafts(init.drafts);
  };

  const toggleRecentDays = (dev: CloudBackupDeviceInfo) => {
    setDrafts((prev) => {
      const cur = prev[dev.deviceId] ?? {
        includeRecentDays: false,
        onlyMissingRecent: false,
        archiveYears: [],
      };
      return {
        ...prev,
        [dev.deviceId]: {
          ...cur,
          includeRecentDays: !cur.includeRecentDays,
        },
      };
    });
  };

  const toggleOnlyMissingRecent = (devId: string) => {
    setDrafts((prev) => {
      const cur = prev[devId];
      if (!cur) return prev;
      return {
        ...prev,
        [devId]: {
          ...cur,
          onlyMissingRecent: !cur.onlyMissingRecent,
        },
      };
    });
  };

  const toggleArchiveYear = (devId: string, year: string) => {
    setDrafts((prev) => {
      const cur = prev[devId] ?? {
        includeRecentDays: false,
        onlyMissingRecent: false,
        archiveYears: [],
      };
      const exists = cur.archiveYears.includes(year);
      return {
        ...prev,
        [devId]: {
          ...cur,
          archiveYears: exists
            ? cur.archiveYears.filter((y) => y !== year)
            : [...cur.archiveYears, year].sort((a, b) => b.localeCompare(a)),
        },
      };
    });
  };

  const selections = useMemo<CloudRestoreDeviceSelection[]>(() => {
    if (!catalog) return [];
    const list: CloudRestoreDeviceSelection[] = [];
    for (const dev of catalog.devices) {
      const d = drafts[dev.deviceId];
      if (!d) continue;
      if (!d.includeRecentDays && d.archiveYears.length === 0) continue;
      const recentDates =
        d.includeRecentDays && d.onlyMissingRecent && dev.missingRecentDays.length > 0
          ? dev.missingRecentDays
          : undefined;
      list.push({
        deviceId: dev.deviceId,
        includeRecentDays: d.includeRecentDays,
        recentDates,
        archiveYears: d.archiveYears,
      });
    }
    return list;
  }, [catalog, drafts]);

  const summary = useMemo(() => {
    if (!catalog) {
      return { selectedDevices: 0, totalDays: 0, totalArchives: 0, hasSelection: false };
    }
    let totalDays = 0;
    let totalArchives = 0;
    for (const sel of selections) {
      const dev = catalog.devices.find((d) => d.deviceId === sel.deviceId);
      if (!dev) continue;
      if (sel.includeRecentDays) {
        totalDays += sel.recentDates ? sel.recentDates.length : dev.recentDays.length;
      }
      totalArchives += sel.archiveYears.length;
    }
    return {
      selectedDevices: selections.length,
      totalDays,
      totalArchives,
      hasSelection: restoreTagsRules || selections.length > 0,
    };
  }, [catalog, selections, restoreTagsRules]);

  const handleConfirmRestore = async () => {
    if (!confirmed || !summary.hasSelection) return;
    setRestoring(true);
    setError(null);
    try {
      const res = await window.chronolens.restoreFromCloud({
        restoreTagsRules,
        mode,
        selections,
      });
      setResult(res);
      if (res.ok) {
        setStep('done');
        await onRestored();
      } else {
        setError(res.error || 'Cloud restore failed.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={() => {
        if (!restoring) onClose();
      }}
    >
      <div
        className="w-full max-w-2xl max-h-[86vh] glass-panel rounded-2xl border border-white/[0.12] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-500/20 border border-sky-400/30 flex items-center justify-center">
              <CloudDownload className="w-4 h-4 text-sky-300" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                {step === 'select' && 'Restore History from Google Drive'}
                {step === 'confirm' && 'Confirm Cloud Restore'}
                {step === 'done' && 'Restore Complete'}
              </h3>
              <p className="text-[11px] text-zinc-400">
                {step === 'select' &&
                  'Choose which devices, recent days, and yearly archives to restore from ChronoLens/.'}
                {step === 'confirm' &&
                  'Please review the exact history below and confirm before writing to your local database.'}
                {step === 'done' && 'Your selected history has been restored to this PC.'}
              </p>
            </div>
          </div>
          <button
            disabled={restoring}
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] disabled:opacity-40"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 flex flex-col gap-4">
          {loading && (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
              <span className="text-xs">Scanning ChronoLens/ folder on Google Drive...</span>
            </div>
          )}

          {!loading && error && (
            <div className="rounded-xl px-3.5 py-3 border bg-rose-500/10 border-rose-400/30 text-xs text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!loading && catalog && catalog.ok && step === 'select' && (
            <>
              {catalog.devices.length === 0 && !catalog.hasTagsRules ? (
                <div className="py-10 text-center text-xs text-zinc-400">
                  No cloud backups were found in your Google Drive <span className="font-mono">ChronoLens/</span> folder yet.
                </div>
              ) : (
                <>
                  {/* Quick-select bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => applyPreset('missing')}
                        className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-[11px] font-medium text-sky-200"
                      >
                        Select Missing Only
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPreset('all')}
                        className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] text-[11px] text-zinc-200"
                      >
                        Select Everything
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPreset('none')}
                        className="px-2.5 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-[11px] text-zinc-400"
                      >
                        Clear
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadCatalog()}
                      className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-200"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Rescan Drive
                    </button>
                  </div>

                  {/* Tags & Rules card */}
                  {catalog.hasTagsRules && (
                    <label className="glass-card rounded-xl p-3.5 flex items-start gap-3 cursor-pointer hover:border-white/[0.15] transition-colors">
                      <input
                        type="checkbox"
                        checked={restoreTagsRules}
                        onChange={(e) => setRestoreTagsRules(e.target.checked)}
                        className="mt-0.5 accent-indigo-500 w-4 h-4 rounded"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <Tag className="w-3.5 h-3.5 text-indigo-300" />
                          <span className="text-xs font-semibold text-zinc-100">
                            Tags, Auto-Tag Rules &amp; AI Corrections
                          </span>
                          {catalog.tagsCount !== undefined && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-200">
                              {catalog.tagsCount} tags · {catalog.rulesCount ?? 0} rules
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Safely merges tags, colors, rules, and learned AI corrections from Drive (updated{' '}
                          {formatShortDate(catalog.tagsRulesUpdatedAt)}).
                        </p>
                      </div>
                    </label>
                  )}

                  {/* Per-device history cards */}
                  <div className="flex flex-col gap-3">
                    {catalog.devices.map((dev) => {
                      const draft = drafts[dev.deviceId] ?? {
                        includeRecentDays: false,
                        onlyMissingRecent: false,
                        archiveYears: [],
                      };
                      const oldestDay = dev.recentDays[dev.recentDays.length - 1];
                      const newestDay = dev.recentDays[0];
                      const partialMissing =
                        dev.missingRecentDays.length > 0 &&
                        dev.missingRecentDays.length < dev.recentDays.length;

                      return (
                        <div
                          key={dev.deviceId}
                          className="glass-card rounded-xl p-4 flex flex-col gap-3 border border-white/[0.08]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5">
                              <div
                                className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                                  dev.platform === 'windows'
                                    ? 'bg-sky-500/15 border border-sky-400/25'
                                    : 'bg-emerald-500/15 border border-emerald-400/25'
                                }`}
                              >
                                {dev.platform === 'windows' ? (
                                  <Laptop className="w-4 h-4 text-sky-300" />
                                ) : (
                                  <Smartphone className="w-4 h-4 text-emerald-300" />
                                )}
                              </div>
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-semibold text-zinc-100">
                                    {dev.deviceName}
                                  </span>
                                  {dev.isCurrentPc && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-200 font-medium">
                                      This PC (pc-local)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10.5px] text-zinc-400">
                                  Cloud updated: {formatShortDate(dev.updatedAt)} · Local DB:{' '}
                                  {dev.localActivityCount === 0 ? (
                                    <span className="text-amber-300 font-medium">empty on this PC</span>
                                  ) : (
                                    <span>{dev.localActivityCount.toLocaleString()} intervals</span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* Recent daily bundles */}
                          {dev.recentDays.length > 0 && (
                            <div className="rounded-lg bg-white/[0.03] border border-white/[0.06] p-3 flex flex-col gap-2">
                              <label className="flex items-start gap-2.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={draft.includeRecentDays}
                                  onChange={() => toggleRecentDays(dev)}
                                  className="mt-0.5 accent-sky-500 w-4 h-4"
                                />
                                <div className="flex-1 min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Calendar className="w-3.5 h-3.5 text-sky-300" />
                                    <span className="text-xs font-medium text-zinc-100">
                                      Recent Detailed History ({dev.recentDays.length} days)
                                    </span>
                                    <span className="text-[10px] text-zinc-400 font-mono">
                                      {oldestDay === newestDay
                                        ? newestDay
                                        : `${oldestDay} → ${newestDay}`}
                                    </span>
                                    <span className="text-[10px] text-zinc-500">
                                      ({formatBytes(dev.recentSizeBytes)})
                                    </span>
                                    {dev.missingRecentDays.length > 0 ? (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 font-medium">
                                        {dev.missingRecentDays.length} missing locally
                                      </span>
                                    ) : (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                        All present locally
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </label>

                              {draft.includeRecentDays && partialMissing && (
                                <label className="ml-6 flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={draft.onlyMissingRecent}
                                    onChange={() => toggleOnlyMissingRecent(dev.deviceId)}
                                    className="accent-sky-500"
                                  />
                                  <span>
                                    Restore only the {dev.missingRecentDays.length} missing days (faster)
                                  </span>
                                </label>
                              )}
                            </div>
                          )}

                          {/* Yearly archives */}
                          {dev.archives.length > 0 && (
                            <div className="flex flex-col gap-1.5">
                              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                                <History className="w-3.5 h-3.5 text-indigo-300" />
                                <span>Yearly Historical Archives</span>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {dev.archives.map((arch) => {
                                  const selected = draft.archiveYears.includes(arch.year);
                                  return (
                                    <button
                                      key={arch.year}
                                      type="button"
                                      onClick={() => toggleArchiveYear(dev.deviceId, arch.year)}
                                      className={`px-3 py-1.5 rounded-lg border text-xs flex items-center gap-2 transition-colors ${
                                        selected
                                          ? 'bg-indigo-500/25 border-indigo-400/50 text-indigo-100'
                                          : 'bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.06]'
                                      }`}
                                    >
                                      <span className="font-semibold font-mono">{arch.year}</span>
                                      <span className="text-[10px] text-zinc-400">
                                        {formatBytes(arch.sizeBytes)}
                                      </span>
                                      <span
                                        className={`text-[9.5px] px-1.5 py-0.5 rounded ${
                                          arch.hasLocalData
                                            ? 'bg-emerald-500/15 text-emerald-300'
                                            : 'bg-amber-500/20 text-amber-200'
                                        }`}
                                      >
                                        {arch.hasLocalData ? 'Local exists' : 'Missing'}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Restore Mode */}
                  <div className="rounded-xl bg-white/[0.03] border border-white/[0.08] p-3.5 flex flex-col gap-2.5">
                    <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                      <Database className="w-3.5 h-3.5 text-sky-300" />
                      How should local data be handled?
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => setMode('fill-missing')}
                        className={`text-left p-3 rounded-xl border transition-colors ${
                          mode === 'fill-missing'
                            ? 'bg-emerald-500/12 border-emerald-400/45 text-zinc-100'
                            : 'bg-white/[0.02] border-white/[0.08] text-zinc-400 hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Safe: Fill missing days only</span>
                        </div>
                        <p className="text-[10.5px] text-zinc-400 mt-1 leading-relaxed">
                          Recommended. Keeps every day already on this PC untouched and restores only missing dates.
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => setMode('overwrite')}
                        className={`text-left p-3 rounded-xl border transition-colors ${
                          mode === 'overwrite'
                            ? 'bg-amber-500/12 border-amber-400/45 text-zinc-100'
                            : 'bg-white/[0.02] border-white/[0.08] text-zinc-400 hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-300" />
                          <span>Overwrite selected ranges</span>
                        </div>
                        <p className="text-[10.5px] text-zinc-400 mt-1 leading-relaxed">
                          Replaces local intervals in the selected ranges with the cloud copy. Auto-creates a local SQLite backup first.
                        </p>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {/* Step 2: Explicit Confirmation */}
          {!loading && catalog && step === 'confirm' && (
            <div className="flex flex-col gap-4">
              <div
                className={`rounded-xl p-4 border flex items-start gap-3 ${
                  mode === 'overwrite'
                    ? 'bg-amber-500/10 border-amber-400/35 text-amber-100'
                    : 'bg-emerald-500/10 border-emerald-400/30 text-emerald-100'
                }`}
              >
                {mode === 'overwrite' ? (
                  <AlertTriangle className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
                ) : (
                  <ShieldCheck className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
                )}
                <div className="text-xs leading-relaxed">
                  <div className="font-semibold">
                    {mode === 'overwrite'
                      ? 'Overwrite mode selected (with automatic local backup)'
                      : 'Safe fill-missing mode selected'}
                  </div>
                  <p className="opacity-85 mt-1">
                    {mode === 'overwrite'
                      ? 'Selected date ranges will be replaced with the Google Drive snapshot. ChronoLens will automatically save a local pre-restore SQLite backup before modifying anything.'
                      : 'Existing local days will not be deleted or overwritten — only missing dates from your selection will be restored.'}
                  </p>
                </div>
              </div>

              <div className="glass-card rounded-xl p-4 flex flex-col gap-2.5">
                <div className="text-xs font-semibold text-zinc-200">
                  History you are about to restore:
                </div>
                <ul className="text-xs text-zinc-300 space-y-2">
                  {restoreTagsRules && (
                    <li className="flex items-center gap-2">
                      <Tag className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                      <span>
                        <strong>Tags, Rules &amp; AI Corrections</strong>
                        {catalog.tagsCount !== undefined
                          ? ` (${catalog.tagsCount} tags, ${catalog.rulesCount ?? 0} rules)`
                          : ''}
                      </span>
                    </li>
                  )}
                  {selections.map((sel) => {
                    const dev = catalog.devices.find((d) => d.deviceId === sel.deviceId);
                    if (!dev) return null;
                    const dayCount = sel.includeRecentDays
                      ? sel.recentDates
                        ? sel.recentDates.length
                        : dev.recentDays.length
                      : 0;
                    return (
                      <li key={sel.deviceId} className="flex items-start gap-2">
                        {dev.platform === 'windows' ? (
                          <Laptop className="w-3.5 h-3.5 text-sky-300 shrink-0 mt-0.5" />
                        ) : (
                          <Smartphone className="w-3.5 h-3.5 text-emerald-300 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <strong>{dev.deviceName}</strong>{' '}
                          <span className="text-zinc-500 font-mono text-[10.5px]">({dev.deviceId})</span>
                          <div className="text-[11px] text-zinc-400 mt-0.5">
                            {[
                              dayCount > 0
                                ? `${dayCount} recent day${dayCount === 1 ? '' : 's'}${
                                    sel.recentDates ? ' (missing only)' : ''
                                  }`
                                : null,
                              sel.archiveYears.length > 0
                                ? `Yearly archives: ${sel.archiveYears.join(', ')}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <label className="rounded-xl bg-white/[0.04] border border-white/[0.1] p-3.5 flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  disabled={restoring}
                  className="mt-0.5 accent-indigo-500 w-4 h-4"
                />
                <span className="text-xs text-zinc-200 leading-relaxed">
                  I confirm that I want to restore the selected history above from Google Drive into this PC.
                </span>
              </label>
            </div>
          )}

          {/* Step 3: Done */}
          {step === 'done' && result && (
            <div className="flex flex-col gap-4 py-2">
              <div className="rounded-xl p-4 bg-emerald-500/10 border border-emerald-400/30 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div className="text-xs text-emerald-100 space-y-1">
                  <div className="font-semibold text-sm">Cloud restore finished!</div>
                  <div>
                    Restored <strong>{result.restoredDays}</strong> recent day
                    {result.restoredDays === 1 ? '' : 's'},{' '}
                    <strong>{result.restoredArchives}</strong> yearly archive
                    {result.restoredArchives === 1 ? '' : 's'} (
                    <strong>{result.importedIntervals.toLocaleString()}</strong> intervals)
                    {result.tagsRestored ? ', plus tags & rules' : ''}.
                  </div>
                  {(result.skippedDays > 0 || result.skippedArchives > 0) && (
                    <div className="text-emerald-200/80 text-[11px]">
                      Kept existing local data untouched for {result.skippedDays} day(s) and{' '}
                      {result.skippedArchives} archive(s) already on this PC.
                    </div>
                  )}
                  {result.failedFiles > 0 && (
                    <div className="text-amber-200 text-[11px]">
                      {result.failedFiles} file(s) could not be downloaded — you can retry anytime.
                    </div>
                  )}
                  {result.backupCreatedPath && (
                    <div className="text-emerald-200/80 text-[11px] font-mono break-all pt-1">
                      Safety backup saved: {result.backupCreatedPath}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-white/[0.08] flex items-center justify-between gap-3 bg-black/20">
          {step === 'select' && (
            <>
              <div className="text-[11px] text-zinc-400">
                {summary.hasSelection
                  ? `Selected: ${summary.totalDays}d + ${summary.totalArchives}y archive${
                      restoreTagsRules ? ' + tags/rules' : ''
                    }`
                  : 'Select at least one item to restore'}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-zinc-300"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={loading || !summary.hasSelection}
                  onClick={() => {
                    setConfirmed(false);
                    setError(null);
                    setStep('confirm');
                  }}
                  className="px-4 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-xs font-semibold text-white disabled:opacity-40 transition-colors"
                >
                  Review &amp; Confirm →
                </button>
              </div>
            </>
          )}

          {step === 'confirm' && (
            <>
              <button
                type="button"
                disabled={restoring}
                onClick={() => {
                  setStep('select');
                  setConfirmed(false);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-zinc-300 disabled:opacity-40"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back
              </button>
              <button
                type="button"
                disabled={!confirmed || restoring}
                onClick={() => void handleConfirmRestore()}
                className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-semibold text-white disabled:opacity-40 transition-colors ${
                  mode === 'overwrite'
                    ? 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950'
                }`}
              >
                {restoring ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Restoring from Drive...
                  </>
                ) : (
                  <>
                    <CloudDownload className="w-3.5 h-3.5" />
                    Confirm &amp; Restore Now
                  </>
                )}
              </button>
            </>
          )}

          {step === 'done' && (
            <>
              <span className="text-[11px] text-zinc-400">
                Timeline, Statistics &amp; Insights are now updated.
              </span>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-xs font-semibold text-white"
              >
                Done
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
