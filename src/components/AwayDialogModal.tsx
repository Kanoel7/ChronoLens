import React, { useMemo, useState } from 'react';
import { Clock, Coffee, X } from 'lucide-react';
import type { AwayReturnEvent, TagDefinition } from '../../shared/types';
import { formatDuration, formatTime } from '../lib/format';

interface AwayDialogModalProps {
  event: AwayReturnEvent;
  tags: TagDefinition[];
  onClose: () => void;
  onTagAway: (tagName: string, notes: string) => Promise<void>;
}

export const AwayDialogModal: React.FC<AwayDialogModalProps> = ({
  event,
  tags,
  onClose,
  onTagAway,
}) => {
  const activeTags = useMemo(() => tags.filter((t) => !t.isArchived), [tags]);
  const defaultTag = useMemo(() => {
    const rest = activeTags.find((t) => t.name.toLowerCase() === 'resting');
    return rest?.name ?? activeTags[0]?.name ?? '';
  }, [activeTags]);

  // Until the user types, follow the default: tags may still be loading when the window just opened
  const [typedTag, setTagName] = useState<string | null>(null);
  const tagName = typedTag ?? defaultTag;
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!tagName.trim()) return;
    setSaving(true);
    try {
      await onTagAway(tagName.trim(), notes.trim());
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="glass-panel rounded-2xl w-full max-w-md p-6 flex flex-col gap-4 border border-white/[0.12]">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-400/25 flex items-center justify-center">
              <Coffee className="w-5 h-5 text-amber-300" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Welcome back!</h3>
              <p className="text-xs text-zinc-400 flex items-center gap-1.5 mt-0.5">
                <Clock className="w-3 h-3" />
                Away for <span className="text-zinc-200 font-medium">{formatDuration(event.durationSec)}</span> (
                {formatTime(event.awayStartTs)} – {formatTime(event.awayEndTs)})
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <label className="text-xs text-zinc-400">Tag this away time (optional)</label>
          <input
            type="text"
            value={tagName}
            onChange={(e) => setTagName(e.target.value)}
            placeholder="Choose a tag below or type a new one..."
            className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.09] text-sm text-zinc-100 outline-none focus:border-indigo-400/60"
          />
          {activeTags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto pr-1 pt-0.5">
              {activeTags.map((t) => {
                const selected = tagName.toLowerCase() === t.name.toLowerCase();
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTagName(t.name)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] border flex items-center gap-1.5 transition-colors ${
                      selected
                        ? 'bg-indigo-500/25 border-indigo-400/50 text-indigo-100'
                        : 'bg-white/[0.03] border-white/[0.07] text-zinc-300 hover:text-zinc-100 hover:border-white/[0.15]'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
                    {t.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <input
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional note..."
          className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.09] text-xs text-zinc-200 outline-none focus:border-indigo-400/60"
        />

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-zinc-200"
          >
            Leave as Away
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !tagName.trim()}
            className="px-4 py-2 rounded-xl text-xs font-medium bg-indigo-500/30 text-indigo-100 border border-indigo-400/40 hover:bg-indigo-500/40 disabled:opacity-40"
          >
            {saving ? 'Tagging...' : 'Tag Away Time'}
          </button>
        </div>
      </div>
    </div>
  );
};
