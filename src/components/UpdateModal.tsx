import React, { useEffect, useState } from 'react';
import { ArrowUpCircle, ExternalLink, Loader2, ShieldCheck, X } from 'lucide-react';
import type { UpdateCheckResult, UpdateProgressEvent } from '../../shared/types';

interface UpdateModalProps {
  updateInfo: UpdateCheckResult;
  onClose: () => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({ updateInfo, onClose }) => {
  const [updating, setUpdating] = useState(false);
  const [progress, setProgress] = useState<UpdateProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return window.chronolens.onUpdateProgress((p) => {
      setProgress(p);
      if (p.stage === 'error') {
        setError(p.message);
        setUpdating(false);
      }
    });
  }, []);

  const handleUpdateNow = async () => {
    setUpdating(true);
    setError(null);
    const res = await window.chronolens.applyUpdate();
    if (!res.ok) {
      setError(res.error || 'Update failed.');
      setUpdating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="glass-panel rounded-2xl w-full max-w-lg p-6 flex flex-col gap-4 border border-indigo-400/25">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/35 flex items-center justify-center">
              <ArrowUpCircle className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                {updateInfo.releaseName && updateInfo.releaseName.toLowerCase().includes('chronolens')
                  ? `${updateInfo.releaseName} is available`
                  : `ChronoLens ${updateInfo.releaseName || `v${updateInfo.latestVersion}`} is available`}
              </h3>
              <p className="text-xs text-zinc-400 mt-0.5 font-mono">
                v{updateInfo.currentVersion} → v{updateInfo.latestVersion}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={updating}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {updateInfo.releaseNotes && (
          <div className="glass-card rounded-xl p-3.5 max-h-48 overflow-y-auto text-xs text-zinc-300 whitespace-pre-wrap leading-relaxed">
            {updateInfo.releaseNotes}
          </div>
        )}

        <div className="flex items-center gap-2 text-[11px] text-emerald-300/90 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>A verified SQLite database backup is automatically created before updating.</span>
        </div>

        {progress && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs text-zinc-300">
              <span>{progress.message}</span>
              <span className="font-mono text-indigo-300">{progress.percent}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
              <div
                className="h-full bg-indigo-400 transition-all duration-300"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="text-xs text-rose-200 bg-rose-500/10 border border-rose-500/25 rounded-xl px-3 py-2">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between pt-1">
          <button
            onClick={() => window.chronolens.openReleasePage(updateInfo.releaseUrl || undefined)}
            className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            View on GitHub
          </button>

          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              disabled={updating}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-zinc-200 disabled:opacity-40"
            >
              Later
            </button>
            <button
              onClick={handleUpdateNow}
              disabled={updating}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-indigo-500/30 text-indigo-100 border border-indigo-400/40 hover:bg-indigo-500/40 disabled:opacity-50"
            >
              {updating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUpCircle className="w-3.5 h-3.5" />}
              {updating
                ? 'Updating...'
                : updateInfo.canSelfUpdateViaGit || updateInfo.installerUrl
                  ? 'Update & Restart'
                  : 'Download Release'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
