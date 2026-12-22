import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  ExternalLink,
  KeyRound,
  Laptop,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import type { SyncResult, SyncStatus } from '../../shared/types';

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
  const [showGuide, setShowGuide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    const s = await window.chronolens.getSyncStatus();
    setStatus(s);
    setClientId(s.googleDriveClientId || '');
    if (!s.googleDriveConnected && !s.googleDriveClientId) {
      setShowGuide(true);
    }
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
      setMsg({ ok: true, text: 'JSON recognized — Client ID & Client Secret filled in automatically.' });
      return;
    }
    setClientId(val);
  };

  const handleConnectDrive = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await window.chronolens.connectGoogleDrive(
        clientId,
        clientSecret.trim() ? clientSecret : undefined
      );
      if (res.ok && res.status) {
        setStatus(res.status);
        setClientSecret('');
        setMsg({
          ok: true,
          text: `Connected Google Drive (${res.status.googleDriveEmail || 'OK'}). Running first sync...`,
        });
        const syncRes = await window.chronolens.runGoogleDriveSync();
        if (syncRes.ok) {
          setMsg({
            ok: true,
            text: `Synced with Google Drive — uploaded ${syncRes.uploadedDays}d, downloaded ${syncRes.downloadedDays}d (${syncRes.importedIntervals} intervals).`,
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
          text: `Drive Sync OK — uploaded ${res.uploadedDays}d, downloaded ${res.downloadedDays}d (${res.importedIntervals} intervals).`,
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

  if (!status) return null;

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
              Free 24/7 cloud sync via your personal Google Drive folder (<span className="font-mono">ChronoLens/</span>)
            </p>
          </div>
        </div>
        {status.lastSyncAt && (
          <span className="text-[11px] text-emerald-300 font-mono">
            Last sync: {new Date(status.lastSyncAt).toLocaleTimeString()}
          </span>
        )}
      </div>

      {/* Main Google Drive Card */}
      <div className="glass-card rounded-xl p-4 flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {status.googleDriveConnected && (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <div>
              <div className="text-xs font-semibold text-zinc-100">
                {status.googleDriveConnected
                  ? `Connected: ${status.googleDriveEmail || 'Google Account'}`
                  : 'Connect your Google Drive'}
              </div>
              <div className="text-[11px] text-zinc-400">
                {status.googleDriveConnected
                  ? 'Auto-syncs every 15 minutes with ChronoLens Android using drive.file scope'
                  : 'Use the exact same Desktop OAuth Client ID & Secret as on your Android phone'}
              </div>
            </div>
          </div>

          {status.googleDriveConnected && (
            <div className="flex items-center gap-2">
              <button
                disabled={busy}
                onClick={handleSyncDrive}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/25 hover:bg-indigo-500/35 border border-indigo-400/35 text-xs font-medium text-indigo-100 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                Sync Drive Now
              </button>
              <button
                onClick={async () => {
                  const s = await window.chronolens.disconnectGoogleDrive();
                  setStatus(s);
                  setMsg(null);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] text-xs text-zinc-400 hover:text-zinc-200"
              >
                Disconnect
              </button>
            </div>
          )}
        </div>

        {!status.googleDriveConnected && (
          <div className="flex flex-col gap-3">
            {/* Collapsible 2-min quick guide (matching Android app!) */}
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="w-full px-3 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.08] border border-white/[0.08] flex items-center justify-between text-xs font-medium text-indigo-200 transition-colors"
            >
              <span>Where to get Client ID &amp; Client Secret? (2-min quick guide)</span>
              {showGuide ? (
                <ChevronUp className="w-4 h-4 shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 shrink-0" />
              )}
            </button>

            {showGuide && (
              <div className="rounded-xl bg-black/30 border border-white/[0.08] p-3.5 text-xs text-zinc-300 space-y-2 leading-relaxed">
                <p className="text-zinc-400">
                  Already created credentials for your phone? Just paste the{' '}
                  <strong className="text-zinc-200">exact same Client ID &amp; Client Secret</strong>{' '}
                  (or paste the downloaded JSON into the first field) below — no need to create a second key!
                </p>
                <ol className="space-y-1 list-decimal list-inside text-zinc-300">
                  <li>
                    Open <strong>Google Cloud Console</strong> and create a project (e.g.{' '}
                    <span className="font-mono">ChronoLens</span>).
                  </li>
                  <li>
                    Go to <strong>APIs &amp; Services → Library</strong>, search{' '}
                    <strong>Google Drive API</strong>, and click <strong>Enable</strong>.
                  </li>
                  <li>
                    In <strong>OAuth consent screen</strong> choose <strong>External</strong> and add
                    your Gmail under <strong>Test users</strong>.
                  </li>
                  <li>
                    In <strong>Credentials → Create Credentials → OAuth client ID</strong> choose{' '}
                    <strong>Desktop app</strong>.
                  </li>
                  <li>
                    Copy <strong>Client ID</strong> + <strong>Client Secret</strong> (or paste the
                    downloaded JSON file text straight into the Client ID field below).
                  </li>
                </ol>
                <button
                  type="button"
                  onClick={() => void window.chronolens.openGoogleConsole()}
                  className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/25 hover:bg-indigo-500/35 border border-indigo-400/35 text-xs font-semibold text-indigo-100 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Google Cloud Console
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                <span>Google OAuth Client ID (or paste full JSON)</span>
                <input
                  type="text"
                  value={clientId}
                  onChange={(e) => handleClientIdChange(e.target.value)}
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  className="px-3 py-2 rounded-lg bg-black/30 border border-white/[0.1] text-xs font-mono text-zinc-200 outline-none focus:border-indigo-400"
                />
              </label>

              <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                <span className="flex items-center gap-1">
                  <KeyRound className="w-3 h-3 text-indigo-300" />
                  Client Secret {status.googleDriveHasSecret ? '(saved — leave blank to keep)' : '(GOCSPX-...)'}
                </span>
                <input
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder={status.googleDriveHasSecret ? '•••••••• (saved encrypted)' : 'GOCSPX-...'}
                  className="px-3 py-2 rounded-lg bg-black/30 border border-white/[0.1] text-xs font-mono text-zinc-200 outline-none focus:border-indigo-400"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] text-zinc-500">
                Stored encrypted locally using Windows DPAPI. Only accesses files created by ChronoLens.
              </span>
              <button
                disabled={busy || !clientId.trim()}
                onClick={handleConnectDrive}
                className="px-4 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-xs font-semibold text-white disabled:opacity-40 transition-colors shrink-0"
              >
                {busy ? 'Connecting...' : 'Sign in with Google'}
              </button>
            </div>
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
    </section>
  );
};
