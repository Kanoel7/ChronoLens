import React, { useState } from 'react';
import { Check, Trash2, X } from 'lucide-react';
import type { ActivityInterval, TagDefinition } from '../../shared/types';
import { formatTime } from '../lib/format';

interface TagBlockModalProps {
  mode: 'create' | 'edit';
  initialStartTs: number;
  initialEndTs: number;
  block?: ActivityInterval | null;
  tags: TagDefinition[];
  onClose: () => void;
  onSave: (payload: {
    id?: number;
    /** Undefined in edit mode when the user did not change the time. */
    startTs?: number;
    endTs?: number;
    tagName: string;
    notes: string;
    confirmAi?: boolean;
  }) => Promise<void>;
  onDelete?: (id: number) => Promise<void>;
}

function toTimeInput(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function applyTimeInput(baseTs: number, hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(baseTs);
  d.setHours(h || 0, m || 0, 0, 0);
  return d.getTime();
}

export const TagBlockModal: React.FC<TagBlockModalProps> = ({
  mode,
  initialStartTs,
  initialEndTs,
  block,
  tags,
  onClose,
  onSave,
  onDelete,
}) => {
  // Until the user types, follow the default: tags may still be loading when the window just opened
  const [typedTag, setTagName] = useState<string | null>(block?.name ?? null);
  const tagName = typedTag ?? (tags.find((t) => !t.isArchived)?.name || 'Vibe Coding');
  const [notes, setNotes] = useState(block?.detail ?? '');
  const origStartTs = block?.startTs ?? initialStartTs;
  const origEndTs = block?.endTs ?? initialEndTs;
  const [startStr, setStartStr] = useState(toTimeInput(origStartTs));
  const [endStr, setEndStr] = useState(toTimeInput(origEndTs));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tagName.trim()) return;
    setSaving(true);
    setError(null);
    try {
      // Each end keeps its own date, so blocks crossing midnight survive. Untouched times are left
      // exactly as stored: the timeline shows blocks clipped to the day and inputs drop seconds.
      const startChanged = startStr !== toTimeInput(origStartTs);
      const endChanged = endStr !== toTimeInput(origEndTs);
      const startTs = startChanged ? applyTimeInput(origStartTs, startStr) : origStartTs;
      // The end of a clipped block is midnight of the next day: "23:00" means the shown day
      let endTs = endChanged ? applyTimeInput(origEndTs - 1, endStr) : origEndTs;
      const endAdjusted = endTs <= startTs;
      if (endAdjusted) endTs = startTs + 5 * 60_000;
      await onSave({
        id: block?.id,
        startTs: !block || startChanged ? startTs : undefined,
        endTs: !block || endChanged || endAdjusted ? endTs : undefined,
        tagName: tagName.trim(),
        notes: notes.trim(),
        confirmAi: true,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="glass-panel rounded-2xl w-full max-w-md p-6 flex flex-col gap-5 border border-white/[0.12]">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">
              {mode === 'create' ? 'New Tag Block' : 'Edit Tag Block'}
            </h3>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              {formatTime(block?.startTs ?? initialStartTs)} – {formatTime(block?.endTs ?? initialEndTs)}
              {block?.isAiUnreviewed ? ' • AI Suggested' : ''}
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs text-zinc-400">Tag</label>
            <input
              type="text"
              value={tagName}
              onChange={(e) => setTagName(e.target.value)}
              placeholder="e.g. Vibe Coding, Job, Resting"
              autoFocus
              className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.09] text-sm text-zinc-100 outline-none focus:border-indigo-400/60"
            />
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-1 max-h-36 overflow-y-auto pr-1">
                {tags
                  .filter((t) => !t.isArchived)
                  .map((t) => (
                    <button
                      type="button"
                      key={t.id}
                      onClick={() => setTagName(t.name)}
                      className={`px-2 py-0.5 rounded-lg text-[11px] border flex items-center gap-1.5 transition-colors ${
                        tagName.toLowerCase() === t.name.toLowerCase()
                          ? 'bg-indigo-500/25 border-indigo-400/50 text-zinc-100'
                          : 'bg-white/[0.03] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.color }} />
                      {t.name}
                    </button>
                  ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-zinc-400">Start</label>
              <input
                type="time"
                value={startStr}
                onChange={(e) => setStartStr(e.target.value)}
                className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.09] text-sm text-zinc-100 outline-none focus:border-indigo-400/60"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-zinc-400">End</label>
              <input
                type="time"
                value={endStr}
                onChange={(e) => setEndStr(e.target.value)}
                className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.09] text-sm text-zinc-100 outline-none focus:border-indigo-400/60"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs text-zinc-400">Notes (optional)</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="What were you working on?"
              className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.09] text-sm text-zinc-100 outline-none focus:border-indigo-400/60 resize-none"
            />
          </div>

          {error && (
            <div className="text-xs text-rose-200 bg-rose-500/10 border border-rose-500/25 rounded-xl px-3 py-2">{error}</div>
          )}

          <div className="flex items-center justify-between pt-1">
            {mode === 'edit' && block && onDelete ? (
              <button
                type="button"
                onClick={async () => {
                  await onDelete(block.id);
                  onClose();
                }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-rose-300 bg-rose-500/10 border border-rose-500/20 hover:bg-rose-500/20"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-zinc-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-indigo-500/30 text-indigo-100 border border-indigo-400/40 hover:bg-indigo-500/40 disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Block'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
