import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  Camera,
  CheckCircle2,
  Database,
  FolderOpen,
  HardDrive,
  Import,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  AppSettings,
  AvailableAiModel,
  BackupInfo,
  ManicTimeImportProgress,
  ManicTimeImportResult,
  OpenAIAuthStatus,
  UpdateCheckResult,
} from '../../shared/types';
import { formatBytes } from '../lib/format';
import { SyncSettingsPanel } from './SyncSettingsPanel';

interface SettingsViewProps {
  onDataChanged: () => Promise<void>;
  onOpenUpdateModal?: (info: UpdateCheckResult) => void;
}

const DEFAULT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

const EFFORT_LABELS: Record<string, string> = {
  low: 'Low (Fast)',
  medium: 'Medium (Balanced)',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
};

const FALLBACK_MODELS: AvailableAiModel[] = [
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', description: 'Fast, go-to model for coding and everyday work.', defaultReasoningLevel: 'low', reasoningLevels: DEFAULT_EFFORTS },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', description: 'Most capable model for complex work.', defaultReasoningLevel: 'low', reasoningLevels: DEFAULT_EFFORTS },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', description: 'Efficient model for visual understanding and everyday work.', defaultReasoningLevel: 'low', reasoningLevels: DEFAULT_EFFORTS },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', description: 'Previous generation model for everyday work.', defaultReasoningLevel: 'low', reasoningLevels: DEFAULT_EFFORTS },
  { id: 'gpt-6-luna', label: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', defaultReasoningLevel: 'medium', reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
];

export const SettingsView: React.FC<SettingsViewProps> = ({ onDataChanged, onOpenUpdateModal }) => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [auth, setAuth] = useState<OpenAIAuthStatus | null>(null);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKeyBox, setShowApiKeyBox] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(false);
  const [models, setModels] = useState<AvailableAiModel[]>(FALLBACK_MODELS);
  const [modelsLive, setModelsLive] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(false);

  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<ManicTimeImportProgress | null>(null);
  const [importResult, setImportResult] = useState<ManicTimeImportResult | null>(null);

  const [storageMsg, setStorageMsg] = useState<string | null>(null);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [updateCheck, setUpdateCheck] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const loadModels = async (currentSettings?: AppSettings) => {
    setModelsLoading(true);
    try {
      const res = await window.chronolens.listAiModels();
      if (res.models && res.models.length > 0) {
        setModels(res.models);
        setModelsLive(res.live);
        const cur = currentSettings || settings;
        if (cur && res.live && !customModelMode && !res.models.some((m) => m.id === cur.aiModel)) {
          const first = res.models[0];
          const updated = await window.chronolens.updateSettings({
            aiModel: first.id,
            aiReasoningEffort: first.defaultReasoningLevel || 'low',
          });
          setSettings(updated);
        }
      }
    } finally {
      setModelsLoading(false);
    }
  };

  const loadAll = async () => {
    const [s, a, b] = await Promise.all([
      window.chronolens.getSettings(),
      window.chronolens.getAiAuthStatus(),
      window.chronolens.listBackups(),
    ]);
    setSettings(s);
    setAuth(a);
    setBackups(b);
    window.chronolens.getLastUpdateCheck().then((u) => u && setUpdateCheck(u));
    loadModels(s);
  };

  useEffect(() => {
    loadAll();
    const unsub = window.chronolens.onManicTimeProgress((p) => {
      setImportProgress(p);
    });
    return unsub;
  }, []);

  const update = async (patch: Partial<AppSettings> & { aiApiKey?: string }) => {
    const updated = await window.chronolens.updateSettings(patch);
    setSettings(updated);
    const a = await window.chronolens.getAiAuthStatus();
    setAuth(a);
  };

  const handleConnectChatGpt = async () => {
    setConnecting(true);
    setAuthMsg('Opening OpenAI sign-in in your browser...');
    try {
      const res = await window.chronolens.connectChatGpt();
      if (res.ok && res.status) {
        setAuth(res.status);
        setAuthMsg(`Connected as ${res.status.email || 'ChatGPT Account'}!`);
        loadModels();
      } else {
        setAuthMsg(res.error || 'Could not connect ChatGPT account.');
      }
    } finally {
      setConnecting(false);
    }
  };

  const handleImportCodexCli = async () => {
    const res = await window.chronolens.importCodexCliAuth();
    if (res.ok && res.status) {
      setAuth(res.status);
      setAuthMsg(`Imported existing ChatGPT session (${res.status.email || 'Active'}).`);
      loadModels();
    } else {
      setAuthMsg(res.error || 'Failed to import Codex CLI session.');
    }
  };

  const handleMoveDataDir = async () => {
    if (!settings) return;
    const picked = await window.chronolens.pickFolder(settings.dataDir);
    if (!picked) return;
    setStorageMsg('Safely migrating database and verifying integrity...');
    const res = await window.chronolens.moveDataDir(picked);
    if (res.ok) {
      setStorageMsg(`Database moved safely to ${picked}`);
      await loadAll();
      await onDataChanged();
    } else {
      setStorageMsg(`Move failed: ${res.error}`);
    }
  };

  const handleBackupNow = async () => {
    setBackupMsg('Creating verified hot backup...');
    const res = await window.chronolens.createBackup();
    if (res.ok && res.backup) {
      setBackupMsg(`Backup saved & verified: ${res.backup.filename}`);
      await loadAll();
    } else {
      setBackupMsg(`Backup failed: ${res.error}`);
    }
  };

  const handleRestore = async (backupPath: string) => {
    setBackupMsg('Restoring backup (taking safety snapshot first)...');
    const res = await window.chronolens.restoreBackup(backupPath);
    if (res.ok) {
      setBackupMsg('Database restored successfully!');
      await loadAll();
      await onDataChanged();
    } else {
      setBackupMsg(`Restore failed: ${res.error}`);
    }
  };

  const handleManicTimeImport = async () => {
    if (!settings) return;
    setImporting(true);
    setImportResult(null);
    try {
      const res = await window.chronolens.importManicTime(settings.manicTimeDbPath);
      setImportResult(res);
      await loadAll();
      await onDataChanged();
    } finally {
      setImporting(false);
    }
  };

  if (!settings) {
    return <div className="text-xs text-zinc-500 p-6">Loading settings...</div>;
  }

  return (
    <div className="flex flex-col gap-5 pb-10 max-w-4xl">
      <div>
        <h1 className="text-lg font-semibold text-zinc-100 tracking-tight">Settings</h1>
        <p className="text-xs text-zinc-500 mt-0.5">
          AI Auto-Tagger, ManicTime migration, resilient storage, backups, and tracker preferences
        </p>
      </div>

      {/* 1. ChatGPT Subscription & AI Auto-Tagger */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-4 h-4 text-indigo-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">AI Auto-Tagger (ChatGPT Subscription)</h2>
              <p className="text-[11px] text-zinc-500">
                Sign in with your ChatGPT Plus/Pro account in the browser and pick any ChatGPT model
              </p>
            </div>
          </div>
          {auth?.connected && (
            <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {auth.mode === 'chatgpt-oauth' ? auth.email || 'ChatGPT Connected' : 'API Key Active'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={handleConnectChatGpt}
            disabled={connecting}
            className="px-4 py-2 rounded-xl text-xs font-medium bg-indigo-500/25 text-indigo-100 border border-indigo-400/40 hover:bg-indigo-500/35 disabled:opacity-50 transition-all"
          >
            {connecting ? 'Waiting for browser sign-in...' : auth?.mode === 'chatgpt-oauth' ? 'Reconnect ChatGPT Account' : 'Connect ChatGPT Account'}
          </button>

          {auth?.hasCodexCliAuth && auth.mode !== 'chatgpt-oauth' && (
            <button
              onClick={handleImportCodexCli}
              className="glass-card glass-card-hover px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-200"
            >
              Use Existing Codex / ChatGPT Login
            </button>
          )}

          {auth?.connected && auth.mode === 'chatgpt-oauth' && (
            <button
              onClick={async () => {
                const st = await window.chronolens.disconnectAi();
                setAuth(st);
                setAuthMsg('Disconnected ChatGPT account.');
              }}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10"
            >
              <LogOut className="w-3.5 h-3.5" />
              Disconnect
            </button>
          )}

          <button
            onClick={() => setShowApiKeyBox((v) => !v)}
            className="ml-auto flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-200"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {showApiKeyBox ? 'Hide API Key fallback' : 'Use API Key instead'}
          </button>
        </div>

        {authMsg && <div className="text-xs text-indigo-200 bg-indigo-500/10 border border-indigo-400/20 rounded-xl px-3 py-2">{authMsg}</div>}

        {showApiKeyBox && (
          <div className="glass-card rounded-xl p-3.5 flex flex-wrap items-center gap-2.5">
            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="sk-... (OpenAI API key)"
              className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-100 outline-none"
            />
            <button
              onClick={async () => {
                await update({ aiApiKey: apiKeyInput, aiMode: 'api-key' });
                setApiKeyInput('');
                setAuthMsg('API key saved.');
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.08] hover:bg-white/[0.12] text-zinc-100"
            >
              Save Key
            </button>
          </div>
        )}

        {(() => {
          const selectedModelObj = models.find((m) => m.id === settings.aiModel);
          const availableEfforts = selectedModelObj?.reasoningLevels || DEFAULT_EFFORTS;
          return (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <span>Model</span>
                    {modelsLive && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[9px] border border-emerald-500/25">
                        LIVE
                      </span>
                    )}
                  </label>
                  <button
                    type="button"
                    onClick={() => loadModels()}
                    disabled={modelsLoading}
                    className="text-[10px] text-indigo-300 hover:text-indigo-200 flex items-center gap-1 disabled:opacity-50"
                    title="Refresh live models from your ChatGPT account"
                  >
                    <RefreshCw className={`w-2.5 h-2.5 ${modelsLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>
                <select
                  value={
                    customModelMode || !selectedModelObj
                      ? '__custom__'
                      : settings.aiModel
                  }
                  onChange={(e) => {
                    if (e.target.value === '__custom__') {
                      setCustomModelMode(true);
                    } else {
                      setCustomModelMode(false);
                      const picked = models.find((m) => m.id === e.target.value);
                      const nextEfforts = picked?.reasoningLevels || DEFAULT_EFFORTS;
                      const nextEffort = nextEfforts.includes(settings.aiReasoningEffort)
                        ? settings.aiReasoningEffort
                        : picked?.defaultReasoningLevel || nextEfforts[0] || 'low';
                      update({ aiModel: e.target.value, aiReasoningEffort: nextEffort });
                    }
                  }}
                  className="px-3 py-2 rounded-xl bg-[#14141c] border border-white/[0.1] text-xs text-zinc-100 outline-none focus:border-indigo-400/60 cursor-pointer"
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id} className="bg-[#14141c] text-zinc-100">
                      {m.label}
                    </option>
                  ))}
                  <option value="__custom__" className="bg-[#14141c] text-indigo-300">
                    Custom model ID...
                  </option>
                </select>
                {selectedModelObj?.description && !customModelMode && (
                  <span className="text-[10px] text-zinc-500 leading-snug">{selectedModelObj.description}</span>
                )}
                {(customModelMode || !selectedModelObj) && (
                  <input
                    type="text"
                    value={settings.aiModel}
                    onChange={(e) => update({ aiModel: e.target.value })}
                    placeholder="Enter custom model ID..."
                    className="px-3 py-1.5 rounded-xl bg-white/[0.04] border border-indigo-400/35 text-xs font-mono text-zinc-100 outline-none focus:border-indigo-400/70"
                  />
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] text-zinc-400">Reasoning Effort</label>
                <select
                  value={availableEfforts.includes(settings.aiReasoningEffort) ? settings.aiReasoningEffort : availableEfforts[0]}
                  onChange={(e) => update({ aiReasoningEffort: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-[#14141c] border border-white/[0.1] text-xs text-zinc-100 outline-none focus:border-indigo-400/60 cursor-pointer"
                >
                  {availableEfforts.map((lvl) => (
                    <option key={lvl} value={lvl} className="bg-[#14141c] text-zinc-100">
                      {EFFORT_LABELS[lvl] || lvl}
                    </option>
                  ))}
                </select>
                <span className="text-[10px] text-zinc-500 leading-snug">
                  Low/Medium is ideal for fast daily auto-tagging
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] text-zinc-400">Daily Auto-Tag Time</label>
                <input
                  type="time"
                  value={settings.aiAutoTagTime}
                  onChange={(e) => update({ aiAutoTagTime: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-100 outline-none"
                />
              </div>

              <div className="flex flex-col justify-center gap-2 pt-3">
                <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.aiAutoTagEnabled}
                    onChange={(e) => update({ aiAutoTagEnabled: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  Run automatically each evening
                </label>
                <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.aiAllowNewTags}
                    onChange={(e) => update({ aiAllowNewTags: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  Allow AI to invent new tags
                </label>
              </div>
            </div>
          );
        })()}
      </section>

      {/* 2. ManicTime Read-Only Incremental Importer */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <Import className="w-4 h-4 text-sky-400" />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">ManicTime History Migration (Strictly Read-Only)</h2>
            <p className="text-[11px] text-zinc-500">
              Safely imports all tags, active/away usage, applications, and documents since 2023. Re-running pulls only new entries without duplicates.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={settings.manicTimeDbPath}
            onChange={(e) => update({ manicTimeDbPath: e.target.value })}
            className="flex-1 min-w-[260px] px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs font-mono text-zinc-200 outline-none"
          />
          <button
            onClick={async () => {
              const p = await window.chronolens.pickFile(settings.manicTimeDbPath);
              if (p) await update({ manicTimeDbPath: p });
            }}
            className="glass-card glass-card-hover px-3 py-2 rounded-xl text-xs text-zinc-300 flex items-center gap-1.5"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Browse
          </button>
          <button
            onClick={handleManicTimeImport}
            disabled={importing}
            className="px-4 py-2 rounded-xl text-xs font-medium bg-sky-500/20 text-sky-200 border border-sky-400/35 hover:bg-sky-500/30 disabled:opacity-50"
          >
            {importing ? 'Importing...' : 'Import / Sync from ManicTime'}
          </button>
        </div>

        {importing && importProgress && (
          <div className="glass-card rounded-xl p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs text-zinc-300">
              <span>{importProgress.message}</span>
              <span className="font-mono text-sky-300">
                {importProgress.total > 0 ? Math.round((importProgress.imported / importProgress.total) * 100) : 0}%
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
              <div
                className="h-full bg-sky-400 transition-all"
                style={{
                  width: `${importProgress.total > 0 ? Math.min(100, Math.round((importProgress.imported / importProgress.total) * 100)) : 5}%`,
                }}
              />
            </div>
          </div>
        )}

        {importResult && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-xs border ${
              importResult.ok
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/25 text-rose-200'
            }`}
          >
            {importResult.ok ? (
              <span>
                Imported in {(importResult.durationMs / 1000).toFixed(1)}s: <b>{importResult.tagsImported.toLocaleString()}</b> tags,{' '}
                <b>{importResult.usageImported.toLocaleString()}</b> usage, <b>{importResult.appsImported.toLocaleString()}</b> apps,{' '}
                <b>{importResult.documentsImported.toLocaleString()}</b> documents (skipped {importResult.skippedDuplicates.toLocaleString()} existing).
              </span>
            ) : (
              <span>Import error: {importResult.error}</span>
            )}
          </div>
        )}
      </section>

      {/* 3. Database Location & Automated Backups */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <HardDrive className="w-4 h-4 text-emerald-400" />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Database Storage &amp; Automated Backups</h2>
            <p className="text-[11px] text-zinc-500">
              Stored outside the app install directory with versioned SQLite migrations so updates never lose history
            </p>
          </div>
        </div>

        <div className="glass-card rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Database className="w-4 h-4 text-zinc-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs text-zinc-200 font-mono truncate">{settings.dbPath}</div>
              <div className="text-[11px] text-zinc-500">Current database size: {formatBytes(settings.dbSizeBytes)}</div>
            </div>
          </div>
          <button
            onClick={handleMoveDataDir}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 border border-white/[0.08]"
          >
            Change / Move Drive or Folder...
          </button>
        </div>

        {storageMsg && <div className="text-xs text-emerald-300">{storageMsg}</div>}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2 flex flex-col gap-1">
            <label className="text-[11px] text-zinc-400">Backup Folder</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={settings.backupDir}
                onChange={(e) => update({ backupDir: e.target.value })}
                className="flex-1 px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs font-mono text-zinc-200 outline-none"
              />
              <button
                onClick={async () => {
                  const p = await window.chronolens.pickFolder(settings.backupDir);
                  if (p) await update({ backupDir: p });
                }}
                className="glass-card glass-card-hover px-3 py-2 rounded-xl text-xs text-zinc-300"
              >
                Pick
              </button>
            </div>
          </div>

          <div className="flex items-end gap-2">
            <button
              onClick={handleBackupNow}
              className="w-full flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-emerald-500/20 text-emerald-200 border border-emerald-500/30 hover:bg-emerald-500/30"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Backup Now
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-5 text-xs text-zinc-300">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.backupEnabled}
              onChange={(e) => update({ backupEnabled: e.target.checked })}
              className="accent-indigo-500"
            />
            Auto-backup every
          </label>
          <input
            type="number"
            min={1}
            max={90}
            value={settings.backupIntervalDays}
            onChange={(e) => update({ backupIntervalDays: Math.max(1, Number(e.target.value) || 7) })}
            className="w-16 px-2 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-center"
          />
          <span className="text-zinc-400">days, keep last</span>
          <input
            type="number"
            min={1}
            max={50}
            value={settings.backupRetentionCount}
            onChange={(e) => update({ backupRetentionCount: Math.max(1, Number(e.target.value) || 8) })}
            className="w-16 px-2 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-center"
          />
          <span className="text-zinc-400">copies (verified with integrity_check)</span>
        </div>

        {backupMsg && <div className="text-xs text-emerald-300">{backupMsg}</div>}

        {backups.length > 0 && (
          <div className="flex flex-col gap-1.5 max-h-40 overflow-y-auto">
            {backups.map((b) => (
              <div key={b.path} className="glass-card rounded-xl px-3 py-2 flex items-center justify-between text-xs">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono text-zinc-200 truncate">{b.filename}</span>
                  <span className="text-zinc-500 shrink-0">{formatBytes(b.sizeBytes)}</span>
                </div>
                <button
                  onClick={() => handleRestore(b.path)}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/20 hover:bg-amber-500/20 shrink-0"
                >
                  <RefreshCw className="w-3 h-3" />
                  Restore
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 4. Tracker, Away Dialog & Optional Screenshots */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <Camera className="w-4 h-4 text-amber-400" />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Windows Tracker &amp; Preferences</h2>
            <p className="text-[11px] text-zinc-500">
              Background tracking, browser tab URLs, Away dialog, global hotkey, and optional screenshots
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="flex flex-col gap-2.5">
            <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autostartEnabled}
                onChange={(e) => update({ autostartEnabled: e.target.checked })}
                className="accent-indigo-500"
              />
              Launch ChronoLens automatically with Windows
            </label>

            <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.awayDialogEnabled}
                onChange={(e) => update({ awayDialogEnabled: e.target.checked })}
                className="accent-indigo-500"
              />
              Show Away Dialog when returning to PC
            </label>

            {settings.awayDialogEnabled && (
              <div className="flex items-center gap-2 pl-5">
                <span className="text-zinc-400">Show popup only if away ≥ (minutes):</span>
                <input
                  type="number"
                  min={1}
                  max={480}
                  value={settings.awayDialogMinMinutes}
                  onChange={(e) => update({ awayDialogMinMinutes: Math.max(1, Number(e.target.value) || 20) })}
                  className="w-16 px-2 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-center text-zinc-100"
                />
              </div>
            )}

            <div className="flex items-center gap-2">
              <span className="text-zinc-400">Mark as Away after idle (minutes):</span>
              <input
                type="number"
                min={1}
                max={60}
                value={settings.awayThresholdMinutes}
                onChange={(e) => update({ awayThresholdMinutes: Math.max(1, Number(e.target.value) || 5) })}
                className="w-16 px-2 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-center text-zinc-100"
              />
            </div>

            <div className="flex items-center gap-2">
              <span className="text-zinc-400">Quick-Tag global hotkey:</span>
              <input
                type="text"
                value={settings.globalHotkey}
                onChange={(e) => update({ globalHotkey: e.target.value })}
                className="flex-1 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] font-mono text-zinc-200"
              />
            </div>
          </div>

          <div className="glass-card rounded-xl p-3.5 flex flex-col gap-2.5">
            <label className="flex items-center gap-2 text-zinc-200 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={settings.screenshotsEnabled}
                onChange={(e) => update({ screenshotsEnabled: e.target.checked })}
                className="accent-indigo-500"
              />
              Enable periodic screenshots (off by default)
            </label>
            <p className="text-[11px] text-zinc-500">
              Saves compressed JPEGs to disk when active. Disabled by default to save storage.
            </p>
            {settings.screenshotsEnabled && (
              <div className="flex items-center gap-2 pt-1">
                <span className="text-zinc-400">Interval (sec):</span>
                <input
                  type="number"
                  min={30}
                  max={3600}
                  value={settings.screenshotIntervalSec}
                  onChange={(e) => update({ screenshotIntervalSec: Math.max(30, Number(e.target.value) || 300) })}
                  className="w-20 px-2 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-center text-zinc-100"
                />
              </div>
            )}
          </div>
        </div>
      </section>
      {/* 4.5 Mobile & Cloud Sync (Android <-> Windows) */}
      <SyncSettingsPanel onDataChanged={onDataChanged} />

      {/* 5. App Updates (GitHub Releases) */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ArrowUpCircle className="w-4 h-4 text-indigo-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Software Updates (GitHub Releases)</h2>
              <p className="text-[11px] text-zinc-500">
                Automatically checks <span className="font-mono text-zinc-400">Kanoel7/ChronoLens</span> for new releases and backs up your database before updating
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={async () => {
                setCheckingUpdate(true);
                try {
                  const res = await window.chronolens.checkForUpdates();
                  setUpdateCheck(res);
                } finally {
                  setCheckingUpdate(false);
                }
              }}
              disabled={checkingUpdate}
              className="glass-card glass-card-hover flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-zinc-200 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
              {checkingUpdate ? 'Checking...' : 'Check for Updates'}
            </button>

            {updateCheck?.updateAvailable && (
              <button
                onClick={() => onOpenUpdateModal?.(updateCheck)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium bg-indigo-500/25 text-indigo-100 border border-indigo-400/35 hover:bg-indigo-500/35"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                Update to v{updateCheck.latestVersion}
              </button>
            )}
          </div>
        </div>

        {updateCheck && (
          <div className="text-xs text-zinc-400 glass-card rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
            <span>
              {updateCheck.error
                ? `Check failed: ${updateCheck.error}`
                : updateCheck.updateAvailable
                  ? `New version available: v${updateCheck.currentVersion} → v${updateCheck.latestVersion}`
                  : `You are up to date (v${updateCheck.currentVersion}).`}
            </span>
            <button
              onClick={() => window.chronolens.openReleasePage(updateCheck.releaseUrl || undefined)}
              className="text-[11px] text-indigo-300 hover:text-indigo-200"
            >
              GitHub Releases →
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
