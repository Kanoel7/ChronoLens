import React, { useEffect, useState } from 'react';
import { Check, Cloud, Copy, Laptop, RefreshCw, Smartphone, Wifi } from 'lucide-react';
import type { SyncResult, SyncStatus } from '../../shared/types';

interface SyncSettingsPanelProps {
  onDataChanged: () => Promise<void>;
}

export const SyncSettingsPanel: React.FC<SyncSettingsPanelProps> = ({ onDataChanged }) => {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    const s = await window.chronolens.getSyncStatus();
    setStatus(s);
    setClientId(s.googleDriveClientId || '');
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

  const handleCopyPairing = async () => {
    if (!status?.pairingUri) return;
    try {
      await navigator.clipboard.writeText(status.pairingUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setMsg('Copy failed — select and copy the URI manually.');
    }
  };

  const handleConnectDrive = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await window.chronolens.connectGoogleDrive(clientId);
      if (res.ok && res.status) {
        setStatus(res.status);
        setMsg(`Connected Google Drive (${res.status.googleDriveEmail || 'OK'})`);
      } else {
        setMsg(res.error || 'Google Drive sign-in failed');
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
        setMsg(
          `Drive Sync OK — uploaded ${res.uploadedDays}d, downloaded ${res.downloadedDays}d (${res.importedIntervals} intervals).`
        );
        await load();
        await onDataChanged();
      } else {
        setMsg(`Drive Sync failed: ${res.error}`);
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
          <Cloud className="w-4 h-4 text-indigo-400" />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Mobile & Cloud Sync (Android ↔ Windows)
            </h2>
            <p className="text-[11px] text-zinc-500">
              Sync freely via your personal Google Drive or instantly over local home Wi-Fi
            </p>
          </div>
        </div>
        {status.lastSyncAt && (
          <span className="text-[11px] text-emerald-300 font-mono">
            Last sync: {new Date(status.lastSyncAt).toLocaleTimeString()}
          </span>
        )}
      </div>

      {/* 1. Direct Wi-Fi LAN Sync */}
      <div className="glass-card rounded-xl p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wifi className="w-4 h-4 text-emerald-400" />
            <div>
              <div className="text-xs font-semibold text-zinc-100">
                Direct Wi-Fi LAN Sync (Zero Cloud Setup)
              </div>
              <div className="text-[11px] text-zinc-500">
                Paste the pairing code into ChronoLens Android → Sync tab
              </div>
            </div>
          </div>

          <button
            onClick={async () => {
              const next = await window.chronolens.updateSyncConfig({
                lanEnabled: !status.lanEnabled,
              });
              setStatus(next);
            }}
            className={`px-3 py-1 rounded-lg text-xs font-medium border transition-colors ${
              status.lanEnabled
                ? 'bg-emerald-500/20 border-emerald-400/35 text-emerald-200'
                : 'bg-white/[0.04] border-white/[0.1] text-zinc-400'
            }`}
          >
            {status.lanEnabled ? 'LAN Server ON' : 'LAN Server OFF'}
          </button>
        </div>

        {status.lanEnabled && status.pairingUri && (
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={status.pairingUri}
              className="flex-1 px-3 py-1.5 rounded-lg bg-black/30 border border-white/[0.08] text-[11px] font-mono text-zinc-300 select-all"
            />
            <button
              onClick={handleCopyPairing}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 text-xs font-medium text-emerald-100"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy Code'}
            </button>
          </div>
        )}
      </div>

      {/* 2. Google Drive Sync */}
      <div className="glass-card rounded-xl p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-zinc-100">
              Google Drive Sync (24/7 Cloud Sync)
            </div>
            <div className="text-[11px] text-zinc-500">
              {status.googleDriveConnected
                ? `Connected as ${status.googleDriveEmail || 'Google Account'} · Folder ChronoLens/`
                : 'Uses your own free Google Drive folder (ChronoLens/) with drive.file scope'}
            </div>
          </div>

          {status.googleDriveConnected ? (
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
                }}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] text-xs text-zinc-400 hover:text-zinc-200"
              >
                Disconnect
              </button>
            </div>
          ) : null}
        </div>

        {!status.googleDriveConnected && (
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Google OAuth Client ID (xxx.apps.googleusercontent.com)"
              className="flex-1 px-3 py-1.5 rounded-lg bg-black/30 border border-white/[0.1] text-xs font-mono text-zinc-200 outline-none focus:border-indigo-400"
            />
            <button
              disabled={busy || !clientId.trim()}
              onClick={handleConnectDrive}
              className="px-3.5 py-1.5 rounded-lg bg-indigo-500/25 hover:bg-indigo-500/35 border border-indigo-400/35 text-xs font-semibold text-indigo-100 disabled:opacity-40"
            >
              {busy ? 'Connecting...' : 'Sign in with Google'}
            </button>
          </div>
        )}
      </div>

      {msg && (
        <div className="text-xs text-indigo-200 glass-card rounded-xl px-3.5 py-2 border border-indigo-400/25">
          {msg}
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
