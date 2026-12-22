import React, { useEffect, useRef, useState } from 'react';
import { Download, Search } from 'lucide-react';
import type { DeviceFilter, SearchResult, TagDefinition, TimelineTrack } from '../../shared/types';
import { formatDuration, formatTimeWithSec } from '../lib/format';

interface SearchViewProps {
  tags: TagDefinition[];
  deviceFilter?: DeviceFilter;
  onJumpToDate: (dateStr: string) => void;
}

const ALL_TRACKS: Array<{ id: TimelineTrack; label: string }> = [
  { id: 'tag', label: 'Tags' },
  { id: 'app', label: 'Applications' },
  { id: 'document', label: 'Documents & URLs' },
  { id: 'usage', label: 'Usage' },
];

export const SearchView: React.FC<SearchViewProps> = ({ tags, deviceFilter = 'all', onJumpToDate }) => {
  const [query, setQuery] = useState('');
  const [tracks, setTracks] = useState<TimelineTrack[]>(['tag', 'app', 'document']);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [tagId, setTagId] = useState<number | null>(null);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const searchReq = useRef(0);
  const runSearch = async () => {
    const req = ++searchReq.current;
    setLoading(true);
    try {
      const res = await window.chronolens.searchActivities({
        query,
        tracks,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        tagId: tagId || undefined,
        deviceFilter,
        limit: 150,
        offset: 0,
      });
      if (req === searchReq.current) setResult(res);
    } finally {
      if (req === searchReq.current) setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      runSearch();
    }, 180);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, tracks, fromDate, toDate, tagId, deviceFilter]);

  const toggleTrack = (id: TimelineTrack) => {
    setTracks((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]
    );
  };

  const handleExport = async (format: 'csv' | 'json') => {
    setExportMsg(null);
    const res = await window.chronolens.exportData({
      format,
      query: {
        query,
        tracks,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        tagId: tagId || undefined,
      },
    });
    if (res.ok && res.path) {
      setExportMsg(`Exported to ${res.path}`);
    } else if (res.error && res.error !== 'Export cancelled') {
      setExportMsg(`Export failed: ${res.error}`);
    }
  };

  return (
    <div className="flex flex-col gap-5 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-zinc-100 tracking-tight">Search &amp; Export</h1>
          <p className="text-xs text-zinc-500 mt-0.5">
            Instant full-history search across applications, window titles, browser URLs, and tags
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => handleExport('csv')}
            className="glass-card glass-card-hover flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-zinc-200"
          >
            <Download className="w-3.5 h-3.5 text-indigo-400" />
            Export CSV
          </button>
          <button
            onClick={() => handleExport('json')}
            className="glass-card glass-card-hover flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-zinc-200"
          >
            <Download className="w-3.5 h-3.5 text-sky-400" />
            Export JSON
          </button>
        </div>
      </div>

      {exportMsg && (
        <div className="glass-card rounded-xl px-4 py-2 text-xs text-emerald-300 border-emerald-500/25">
          {exportMsg}
        </div>
      )}

      {/* Search & Filter Bar */}
      <div className="glass-panel rounded-2xl p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search app, window title, URL, tag, or note..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-sm text-zinc-100 outline-none focus:border-indigo-400/50"
            />
          </div>

          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 outline-none"
            title="From date"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 outline-none"
            title="To date"
          />

          <select
            value={tagId ?? ''}
            onChange={(e) => setTagId(e.target.value ? Number(e.target.value) : null)}
            className="px-3 py-2 rounded-xl bg-[#14141b] border border-white/[0.08] text-xs text-zinc-200 outline-none"
          >
            <option value="">All Tags</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {ALL_TRACKS.map((t) => {
              const active = tracks.includes(t.id);
              return (
                <button
                  key={t.id}
                  onClick={() => toggleTrack(t.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                    active
                      ? 'bg-indigo-500/20 border-indigo-400/35 text-indigo-200'
                      : 'bg-white/[0.02] border-white/[0.06] text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {result && (
            <div className="text-xs text-zinc-400">
              <span className="text-zinc-200 font-medium">{result.total.toLocaleString()}</span> matches • Total{' '}
              <span className="text-indigo-300 font-mono">{formatDuration(result.totalDurationSec)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Results Table */}
      <div className="glass-panel rounded-2xl overflow-hidden">
        <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-[#121218] border-b border-white/[0.07] text-zinc-400">
              <tr>
                <th className="py-2.5 px-4 font-medium">Date &amp; Time</th>
                <th className="py-2.5 px-3 font-medium">Track</th>
                <th className="py-2.5 px-3 font-medium">Name</th>
                <th className="py-2.5 px-3 font-medium">Detail / Title / URL</th>
                <th className="py-2.5 px-4 font-medium text-right">Duration</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.04]">
              {loading && !result ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-zinc-500">
                    Searching...
                  </td>
                </tr>
              ) : result && result.items.length > 0 ? (
                result.items.map((it) => {
                  const d = new Date(it.startTs);
                  const dStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                  return (
                    <tr
                      key={it.id}
                      onClick={() => onJumpToDate(dStr)}
                      className="hover:bg-white/[0.03] cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 px-4 font-mono text-zinc-400 whitespace-nowrap">
                        {dStr} <span className="text-zinc-500">{formatTimeWithSec(it.startTs)}</span>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="px-2 py-0.5 rounded-md bg-white/[0.05] text-zinc-300 uppercase text-[10px]">
                          {it.track}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-zinc-100 font-medium whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: it.color || '#818cf8' }}
                          />
                          {it.name}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-zinc-400 max-w-[420px] truncate">{it.detail || '—'}</td>
                      <td className="py-2.5 px-4 font-mono text-zinc-300 text-right whitespace-nowrap">
                        {formatDuration((it.endTs - it.startTs) / 1000)}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-zinc-500">
                    No matching activities found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
