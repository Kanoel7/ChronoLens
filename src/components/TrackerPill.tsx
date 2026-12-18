import React, { useEffect, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import type { TrackerStatus } from '../../shared/types';

/** Owns the live tracker state, so status updates re-render this pill and not the whole app. */
export const TrackerPill: React.FC = () => {
  const [tracker, setTracker] = useState<TrackerStatus | null>(null);

  useEffect(() => {
    window.chronolens.getTrackerStatus().then(setTracker);
    return window.chronolens.onTrackerStatus(setTracker);
  }, []);

  if (!tracker) return null;

  return (
    <button
      onClick={async () => setTracker(await window.chronolens.setTrackerPaused(!tracker.paused))}
      title={tracker.paused ? 'Resume tracking' : 'Pause tracking'}
      className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.07] text-[11px] text-zinc-300 transition-colors max-w-[300px]"
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          !tracker.running
            ? 'bg-rose-400'
            : tracker.paused
              ? 'bg-amber-400'
              : tracker.isAway
                ? 'bg-zinc-500'
                : 'bg-emerald-400 ring-2 ring-emerald-400/20'
        }`}
      />
      <span className="truncate">
        {!tracker.running
          ? 'Tracker Not Running'
          : tracker.paused
            ? 'Tracking Paused'
            : tracker.isAway
              ? 'Away'
              : tracker.currentApp || 'Tracking Active'}
      </span>
      {tracker.paused ? (
        <Play className="w-3 h-3 text-amber-300 shrink-0" />
      ) : (
        <Pause className="w-3 h-3 text-zinc-500 shrink-0" />
      )}
    </button>
  );
};
