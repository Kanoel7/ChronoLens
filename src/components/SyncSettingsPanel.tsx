import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudDownload,
  ExternalLink,
  KeyRound,
  Laptop,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import type { CloudBackupCatalog, SyncResult, SyncStatus } from '../../shared/types';
import { CloudRestoreModal } from './CloudRestoreModal';

interface SyncSettingsPanelProps {
  onDataChanged: () => Promise<void>;
}

function parseGoogleJson(raw: string): { clientId?: string; clientSecret?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      installed?: { client_id?: string; client_secret?: string };
      web?: { client_id?: string; client_secret?: string };
      client_id?: string;
      client_secret?: string;
    };
    const root = parsed.installed || parsed.web || parsed;
    if (root.client_id || root.client_secret) {
      return {
        clientId: root.client_id?.trim(),
        clientSecret: root.client_secret?.trim(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export const SyncSettingsPanel: React.FC<SyncSettingsPanelProps> = ({ onDataChanged }) => {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [cloudCatalog, setCloudCatalog] = useState<CloudBackupCatalog | null>(null);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);

  const checkCloudRestoreAvailability = async (connected: boolean) => {
    if (!connected) {
      setCloudCatalog(null);
      return;
    }
    try {
      const cat = await window.chronolens.inspectCloudBackup();
      if (cat.ok) setCloudCatalog(cat);
    } catch {
      // non-fatal
    }
  };

  const load = async () => {
    const s = await window.chronolens.getSyncStatus();
    setStatus(s);
    setClientId(s.googleDriveClientId || '');
    if (s.googleDriveClientId) {
      setShowAdvanced(true);
    }
    void checkCloudRestoreAvailability(s.googleDriveConnected);
  };

  useEffect(() => {
    void load();
    const unsub = window.chronolens.onSyncUpdated((s) => {
      setStatus(s);
      void onDataChanged();
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleClientIdChange = (val: string) => {
    const parsed = parseGoogleJson(val);
    if (parsed?.clientId) {
      setClientId(parsed.clientId);
      if (parsed.clientSecret) setClientSecret(parsed.clientSecret);
      setMsg({ ok: true, text: 'JSON recognized — custom Client ID & Secret filled in.' });
      return;
    }
    setClientId(val);
  };

  const formatSyncMessage = (prefix: string, res: SyncResult): string => {
    const parts = [
      `uploaded ${res.uploadedDays}d${res.uploadedArchives ? ` + ${res.uploadedArchives}y archive` : ''}`,
      `downloaded ${res.downloadedDays}d${res.downloadedArchives ? ` + ${res.downloadedArchives}y archive` : ''}`,
      `${res.importedIntervals} intervals`,
    ];
    if (res.skippedFiles) parts.push(`${res.skippedFiles} unchanged skipped`);
    if (res.failedFiles) parts.push(`${res.failedFiles} file warnings`);
    return `${prefix} — ${parts.join(', ')}.`;
  };

  const handleConnectDrive = async (forceBuiltin = false) => {
    setBusy(true);
    setMsg(null);
    try {
      const targetClientId = forceBuiltin ? '' : clientId.trim();
      const targetSecret = forceBuiltin ? '' : clientSecret.trim() ? clientSecret : undefined;
      if (forceBuiltin) {
        setClientId('');
        setClientSecret('');
      }
      const res = await window.chronolens.connectGoogleDrive(targetClientId, targetSecret);
      if (res.ok && res.status) {
        setStatus(res.status);
        setClientSecret('');
        setMsg({
          ok: true,
          text: `Connected Google Drive (${res.status.googleDriveEmail || 'OK'}). Syncing full history...`,
        });
        const syncRes = await window.chronolens.runGoogleDriveSync();
        if (syncRes.ok) {
          setMsg({
            ok: true,
            text: formatSyncMessage('Synced with Google Drive', syncRes),
          });
          await load();
          await onDataChanged();
        } else {
          setMsg({ ok: false, text: `Connected, but sync failed: ${syncRes.error}` });
        }
      } else {
        setMsg({ ok: false, text: res.error || 'Google Drive sign-in failed' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSyncDrive = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res: SyncResult = await window.chronolens.runGoogleDriveSync();
      if (res.ok) {
        setMsg({
          ok: true,
          text: formatSyncMessage('Drive Sync OK', res),
        });
        await load();
        await onDataChanged();
      } else {
        setMsg({ ok: false, text: `Drive Sync failed: ${res.error}` });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClearCustomKey = async () => {
    setClientId('');
    setClientSecret('');
    const s = await window.chronolens.updateSyncConfig({
      googleDriveClientId: '',
      googleDriveClientSecret: '',
    });
    setStatus(s);
    setMsg(null);
  };

  if (!status) return null;

  const usingCustomKey = Boolean(clientId.trim());

  return (
    <section className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center">
            <Cloud className="w-4 h-4 text-indigo-300" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Google Drive Sync (Android ↔ Windows)
            </h2>
            <p className="text-[11px] text-zinc-400">
              Free 1-click 24/7 sync through your personal Google Drive folder (<span className="font-mono">ChronoLens/</span>)
            </p>
          </div>
        </div>
        {status.lastSyncAt && (
          <span className="text-[11px] text-emerald-300 font-mono">
            Last sync: {new Date(status.lastSyncAt).toLocaleTimeString()}
          </span>
        )}
      </div>

      {/* Main 1-Click Google Drive Card */}
      <div className="glass-card rounded-xl p-4 flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {status.googleDriveConnected && (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <div>
              <div className="text-xs font-semibold text-zinc-100">
                {status.googleDriveConnected
                  ? `Connected: ${status.googleDriveEmail || 'Google Account'}`
                  : 'Sign in with Google to sync PC & Android'}
              </div>
              <div className="text-[11px] text-zinc-400 mt-0.5">
                {status.googleDriveConnected
                  ? 'Auto-syncs every 15 minutes using private drive.file scope'
                  : 'No API keys needed — sign into the same Google account on your phone and PC'}
              </div>
            </div>
          </div>

          {status.googleDriveConnected ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                disabled={busy}
                onClick={handleSyncDrive}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/25 hover:bg-indigo-500/35 border border-indigo-400/35 text-xs font-medium text-indigo-100 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                Sync Drive Now
              </button>
              <button
                disabled={busy}
                onClick={() => setRestoreModalOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-xs font-medium text-sky-100 disabled:opacity-50"
              >
                <CloudDownload className="w-3.5 h-3.5" />
                Restore from Cloud...
              </button>
              <button
                onClick={async () => {
                  const s = await window.chronolens.disconnectGoogleDrive();
                  setStatus(s);
                  setCloudCatalog(null);
                  setMsg(null);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] text-xs text-zinc-400 hover:text-zinc-200"
              >
                Disconnect
              </button>
            </div>
          ) : (
            <button
              disabled={busy}
              onClick={() => void handleConnectDrive(false)}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-xs font-semibold text-white disabled:opacity-40 transition-colors shrink-0"
            >
              <Cloud className="w-3.5 h-3.5" />
              {busy ? 'Connecting...' : 'Sign in with Google'}
            </button>
          )}
        </div>

        {/* Warn clearly if connected via a legacy/custom BYOK key so PC & Android never end up in separate drive.file folders */}
        {status.googleDriveConnected && status.googleDriveAuthMode === 'custom-byok' && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 text-[11px] text-amber-200 bg-amber-500/10 border border-amber-400/30 rounded-lg px-3 py-2.5">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
              <span>
                Connected via custom OAuth key (
                <span className="font-mono">...{status.googleDriveClientId.slice(-14)}</span>).
                Make sure Android uses the same mode — or switch both devices to built-in 1-click ChronoLens Sign-In.
              </span>
            </div>
            <button
              disabled={busy}
              onClick={() => void handleConnectDrive(true)}
              className="px-3 py-1.5 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/40 text-amber-100 font-semibold shrink-0 disabled:opacity-50"
            >
              Switch to Built-in Sign-In
            </button>
          </div>
        )}

        {/* Proactive banner when Google Drive contains PC history missing on this PC */}
        {status.googleDriveConnected && cloudCatalog?.hasMissingPcHistory && (() => {
          const pcDev = cloudCatalog.devices.find((d) => d.isCurrentPc);
          const missingDays = pcDev?.missingRecentDays.length ?? 0;
          const missingYears = pcDev?.archives.filter((a) => !a.hasLocalData).map((a) => a.year) ?? [];
          return (
            <div className="flex flex-wrap items-center justify-between gap-2.5 text-[11px] text-sky-100 bg-sky-500/12 border border-sky-400/35 rounded-lg px-3 py-2.5">
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <CloudDownload className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
                <span>
                  <strong>Cloud history for this PC is available on Google Drive</strong> (
                  {[
                    missingDays > 0 ? `${missingDays} missing recent day${missingDays === 1 ? '' : 's'}` : null,
                    missingYears.length > 0 ? `missing archive years: ${missingYears.join(', ')}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  ). Review and confirm what you want to restore — nothing is overwritten automatically.
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setRestoreModalOpen(true)}
                className="px-3 py-1.5 rounded-lg bg-sky-400/20 hover:bg-sky-400/30 border border-sky-300/40 text-sky-100 font-semibold shrink-0 disabled:opacity-50"
              >
                Review &amp; Restore...
              </button>
            </div>
          );
        })()}

        <div className="flex items-center gap-2 text-[11px] text-zinc-400 bg-white/[0.03] border border-white/[0.06] rounded-lg px-3 py-2">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>
            Private by design: ChronoLens only sees files it creates in <span className="font-mono text-zinc-200">ChronoLens/</span> (<span className="font-mono">drive.file</span>). Tokens are encrypted with Windows DPAPI.
          </span>
        </div>

        {/* Collapsible Advanced BYOK option (tucked away for self-hosters) */}
        {!status.googleDriveConnected && (
          <div className="pt-1 border-t border-white/[0.06] flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
              >
                <span>Advanced: Use your own Google OAuth key</span>
                {showAdvanced ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>

              {usingCustomKey && (
                <button
                  type="button"
                  onClick={() => void handleClearCustomKey()}
                  className="text-[11px] text-indigo-300 hover:underline"
                >
                  Reset to built-in sign-in
                </button>
              )}
            </div>

            {showAdvanced && (
              <div className="flex flex-col gap-2.5 pt-1">
                <p className="text-[11px] text-zinc-500">
                  Leave empty to use ChronoLens&apos;s built-in 1-click Google sign-in. Fill these only if you prefer your own Google Cloud Console project (or paste the downloaded JSON into Client ID).
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                    <span>Custom Client ID (optional)</span>
                    <input
                      type="text"
                      value={clientId}
                      onChange={(e) => handleClientIdChange(e.target.value)}
                      placeholder="Leave empty for built-in sign-in"
                      className="px-3 py-1.5 rounded-lg bg-black/30 border border-white/[0.1] text-xs font-mono text-zinc-200 outline-none focus:border-indigo-400"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                    <span className="flex items-center gap-1">
                      <KeyRound className="w-3 h-3 text-indigo-300" />
                      Custom Client Secret {status.googleDriveHasSecret ? '(saved)' : '(optional)'}
                    </span>
                    <input
                      type="password"
                      value={clientSecret}
                      onChange={(e) => setClientSecret(e.target.value)}
                      placeholder={status.googleDriveHasSecret ? '••••••••' : 'GOCSPX-...'}
                      className="px-3 py-1.5 rounded-lg bg-black/30 border border-white/[0.1] text-xs font-mono text-zinc-200 outline-none focus:border-indigo-400"
                    />
                  </label>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => void window.chronolens.openGoogleConsole()}
                    className="inline-flex items-center gap-1.5 text-[11px] text-indigo-300 hover:text-indigo-200"
                  >
                    <ExternalLink className="w-3 h-3" />
                    Open Google Cloud Console
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {msg && (
        <div
          className={`text-xs rounded-xl px-3.5 py-2.5 border ${
            msg.ok
              ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-200'
              : 'bg-rose-500/10 border-rose-400/25 text-rose-200'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Linked Devices */}
      <div className="flex flex-wrap gap-2">
        {status.devices.map((d) => (
          <div
            key={d.id}
            className="glass-card rounded-xl px-3 py-1.5 flex items-center gap-2 text-xs text-zinc-200"
          >
            {d.platform === 'windows' ? (
              <Laptop className="w-3.5 h-3.5 text-sky-300" />
            ) : (
              <Smartphone className="w-3.5 h-3.5 text-emerald-300" />
            )}
            <span className="font-medium">{d.name}</span>
            <span className="text-[10px] text-zinc-500">{d.platform}</span>
          </div>
        ))}
      </div>

      {restoreModalOpen && (
        <CloudRestoreModal
          initialCatalog={cloudCatalog}
          onClose={() => setRestoreModalOpen(false)}
          onRestored={async () => {
            await load();
            await onDataChanged();
          }}
        />
      )}
    </section>
  );
};
