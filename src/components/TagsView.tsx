import React, { useState } from 'react';
import { Check, Pencil, Plus, Tag, Trash2, Wand2, X } from 'lucide-react';
import type { TagDefinition, TagRule } from '../../shared/types';

interface TagsViewProps {
  tags: TagDefinition[];
  rules: TagRule[];
  onRefresh: () => Promise<void>;
}

const PRESET_COLORS = [
  '#818cf8', '#38bdf8', '#34d399', '#fbbf24', '#f472b6',
  '#a78bfa', '#2dd4bf', '#fb923c', '#60a5fa', '#ef4444',
];

export const TagsView: React.FC<TagsViewProps> = ({ tags, rules, onRefresh }) => {
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState(PRESET_COLORS[0]);

  const [error, setError] = useState<string | null>(null);

  // Inline tag editing state
  const [editingTagId, setEditingTagId] = useState<number | null>(null);
  const [editTagName, setEditTagName] = useState('');
  const [editTagColor, setEditTagColor] = useState('#818cf8');

  // Rule create/edit state
  const [editingRuleId, setEditingRuleId] = useState<number | null>(null);
  const [ruleName, setRuleName] = useState('');
  const [ruleTagId, setRuleTagId] = useState<number>(tags[0]?.id ?? 0);
  const [ruleApp, setRuleApp] = useState('');
  const [ruleTitle, setRuleTitle] = useState('');
  const [ruleUrl, setRuleUrl] = useState('');
  const [rulePriority, setRulePriority] = useState(10);

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    await window.chronolens.createTag({ name: newName.trim(), color: newColor });
    setNewName('');
    await onRefresh();
  };

  const startEditTag = (t: TagDefinition) => {
    setEditingTagId(t.id);
    setEditTagName(t.name);
    setEditTagColor(t.color);
  };

  const saveEditTag = async () => {
    if (!editingTagId || !editTagName.trim()) return;
    setError(null);
    try {
      await window.chronolens.updateTag(editingTagId, {
        name: editTagName.trim(),
        color: editTagColor,
      });
    } catch {
      setError(`A tag named "${editTagName.trim()}" already exists.`);
      return;
    }
    setEditingTagId(null);
    await onRefresh();
  };

  const handleColorChange = async (id: number, color: string) => {
    await window.chronolens.updateTag(id, { color });
    await onRefresh();
  };

  const handleDeleteTag = async (id: number) => {
    await window.chronolens.deleteTag(id);
    if (editingTagId === id) setEditingTagId(null);
    await onRefresh();
  };

  const startEditRule = (r: TagRule) => {
    setEditingRuleId(r.id);
    setRuleName(r.name);
    setRuleTagId(r.tagId);
    setRuleApp(r.matchApp ?? '');
    setRuleTitle(r.matchTitle ?? '');
    setRuleUrl(r.matchUrl ?? '');
    setRulePriority(r.priority);
  };

  const resetRuleForm = () => {
    setEditingRuleId(null);
    setRuleName('');
    setRuleApp('');
    setRuleTitle('');
    setRuleUrl('');
    setRulePriority(10);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetTagId = ruleTagId || tags[0]?.id;
    if (!ruleName.trim() || !targetTagId) return;
    await window.chronolens.saveTagRule({
      id: editingRuleId ?? undefined,
      name: ruleName.trim(),
      tagId: targetTagId,
      matchApp: ruleApp.trim() || null,
      matchTitle: ruleTitle.trim() || null,
      matchUrl: ruleUrl.trim() || null,
      priority: rulePriority,
      enabled: true,
    });
    resetRuleForm();
    await onRefresh();
  };

  const toggleRuleEnabled = async (r: TagRule) => {
    await window.chronolens.saveTagRule({
      id: r.id,
      name: r.name,
      tagId: r.tagId,
      matchApp: r.matchApp,
      matchTitle: r.matchTitle,
      matchUrl: r.matchUrl,
      priority: r.priority,
      enabled: !r.enabled,
    });
    await onRefresh();
  };

  return (
    <div className="flex flex-col gap-6 pb-8">
      <div>
        <h1 className="text-lg font-semibold text-zinc-100 tracking-tight">Tags &amp; Rules</h1>
        <p className="text-xs text-zinc-500 mt-0.5">
          Rename, recolor, or organize your semantic categories and auto-tagging rules
        </p>
      </div>

      {error && (
        <div className="text-xs text-rose-200 bg-rose-500/10 border border-rose-500/25 rounded-xl px-3 py-2">{error}</div>
      )}

      {/* Create Tag */}
      <form onSubmit={handleCreateTag} className="glass-panel rounded-2xl p-4 flex flex-wrap items-center gap-3">
        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New tag name (e.g. Vibe Coding, Deep Reading)..."
          className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-sm text-zinc-100 outline-none focus:border-indigo-400/60"
        />
        <div className="flex items-center gap-1.5">
          {PRESET_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setNewColor(c)}
              style={{ backgroundColor: c }}
              className={`w-5 h-5 rounded-full transition-transform ${
                newColor === c ? 'scale-125 ring-2 ring-white/70' : 'opacity-70 hover:opacity-100'
              }`}
            />
          ))}
        </div>
        <button
          type="submit"
          className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-indigo-500/25 text-indigo-100 border border-indigo-400/35 hover:bg-indigo-500/35"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Tag
        </button>
      </form>

      {/* Tags Grid */}
      <div className="glass-panel rounded-2xl p-5 flex flex-col gap-3">
        <div className="text-xs font-medium text-zinc-400 flex items-center gap-2">
          <Tag className="w-3.5 h-3.5 text-indigo-400" />
          All Tags ({tags.length}) — click pencil to rename
        </div>
        {tags.length === 0 ? (
          <div className="text-xs text-zinc-500 py-6 text-center">
            No tags yet. Create one above or import your existing tags from ManicTime in Settings.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {tags.map((t) => {
              const isEditing = editingTagId === t.id;
              return (
                <div
                  key={t.id}
                  className={`glass-card rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2 ${
                    isEditing ? 'border-indigo-400/50 bg-indigo-500/10' : ''
                  }`}
                >
                  {isEditing ? (
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <input
                        type="color"
                        value={editTagColor}
                        onChange={(e) => setEditTagColor(e.target.value)}
                        className="w-5 h-5 rounded cursor-pointer bg-transparent border-0 p-0 shrink-0"
                      />
                      <input
                        type="text"
                        value={editTagName}
                        onChange={(e) => setEditTagName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') saveEditTag();
                          if (e.key === 'Escape') setEditingTagId(null);
                        }}
                        autoFocus
                        className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-white/[0.06] border border-white/[0.14] text-xs text-zinc-100 outline-none"
                      />
                      <button
                        onClick={saveEditTag}
                        className="p-1.5 rounded-lg text-emerald-300 hover:bg-emerald-500/15"
                        title="Save"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => setEditingTagId(null)}
                        className="p-1.5 rounded-lg text-zinc-400 hover:bg-white/[0.06]"
                        title="Cancel"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="color"
                          value={t.color}
                          onChange={(e) => handleColorChange(t.id, e.target.value)}
                          className="w-5 h-5 rounded cursor-pointer bg-transparent border-0 p-0 shrink-0"
                          title="Change tag color"
                        />
                        <span
                          onDoubleClick={() => startEditTag(t)}
                          className="text-sm text-zinc-200 truncate cursor-pointer"
                          title="Double-click to rename"
                        >
                          {t.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          onClick={() => startEditTag(t)}
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-indigo-300 hover:bg-indigo-500/10 transition-colors"
                          title="Rename tag"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteTag(t.id)}
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                          title="Delete tag"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Deterministic Rules (Full Create + Edit + Toggle) */}
      <div className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs font-medium text-zinc-300 flex items-center gap-2">
              <Wand2 className="w-3.5 h-3.5 text-sky-400" />
              {editingRuleId ? 'Edit Auto-Tag Rule' : 'Optional Exact Rules'}
            </div>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              Match by application name, window title, or browser URL. Edit or toggle existing rules anytime.
            </p>
          </div>
          {editingRuleId && (
            <button
              onClick={resetRuleForm}
              className="text-xs text-zinc-400 hover:text-zinc-200 flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" />
              Cancel edit
            </button>
          )}
        </div>

        {tags.length > 0 && (
          <form onSubmit={handleSaveRule} className="grid grid-cols-1 sm:grid-cols-6 gap-2.5">
            <input
              type="text"
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
              placeholder="Rule name"
              className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-100 outline-none focus:border-indigo-400/50"
            />
            <select
              value={ruleTagId || tags[0]?.id}
              onChange={(e) => setRuleTagId(Number(e.target.value))}
              className="px-3 py-2 rounded-xl bg-[#14141b] border border-white/[0.08] text-xs text-zinc-200 outline-none"
            >
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={ruleApp}
              onChange={(e) => setRuleApp(e.target.value)}
              placeholder="App contains (e.g. Unreal)"
              className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-100 outline-none"
            />
            <input
              type="text"
              value={ruleTitle}
              onChange={(e) => setRuleTitle(e.target.value)}
              placeholder="Title contains"
              className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-100 outline-none"
            />
            <input
              type="text"
              value={ruleUrl}
              onChange={(e) => setRuleUrl(e.target.value)}
              placeholder="URL contains"
              className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-100 outline-none"
            />
            <button
              type="submit"
              className="px-3 py-2 rounded-xl text-xs font-medium bg-indigo-500/25 hover:bg-indigo-500/35 text-indigo-100 border border-indigo-400/35"
            >
              {editingRuleId ? 'Save Rule' : 'Add Rule'}
            </button>
          </form>
        )}

        {rules.length > 0 && (
          <div className="flex flex-col gap-2">
            {rules.map((r) => (
              <div
                key={r.id}
                className={`glass-card rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                  !r.enabled ? 'opacity-50' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={r.enabled}
                    onChange={() => toggleRuleEnabled(r)}
                    className="accent-indigo-500 cursor-pointer"
                    title="Enable / disable rule"
                  />
                  <span className="font-medium text-zinc-200">{r.name}</span>
                  <span className="text-zinc-500">→</span>
                  <span
                    className="px-2 py-0.5 rounded text-zinc-100"
                    style={{ backgroundColor: `${r.tagColor || '#818cf8'}33` }}
                  >
                    {r.tagName}
                  </span>
                  {r.matchApp && <span className="text-zinc-400 font-mono">app:{r.matchApp}</span>}
                  {r.matchTitle && <span className="text-zinc-400 font-mono">title:{r.matchTitle}</span>}
                  {r.matchUrl && <span className="text-zinc-400 font-mono">url:{r.matchUrl}</span>}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => startEditRule(r)}
                    className="p-1.5 rounded-lg text-zinc-500 hover:text-indigo-300 hover:bg-indigo-500/10"
                    title="Edit rule"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={async () => {
                      await window.chronolens.deleteTagRule(r.id);
                      if (editingRuleId === r.id) resetRuleForm();
                      await onRefresh();
                    }}
                    className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
                    title="Delete rule"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
