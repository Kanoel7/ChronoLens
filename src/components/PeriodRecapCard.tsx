import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Calendar,
  Check,
  Copy,
  Globe,
  Loader2,
  Sparkles,
} from 'lucide-react';
import type { AvailableAiModel, PeriodRecapResult } from '../../shared/types';
import { formatDateStr } from '../lib/format';
import { useKeepAlive } from '../lib/keepAlive';

type RecapPreset = 'this-week' | 'this-month' | 'last-90' | 'this-year' | 'last-year' | 'all-time' | 'custom';

const PRESETS: Array<{ id: RecapPreset; label: string }> = [
  { id: 'this-week', label: 'This Week' },
  { id: 'this-month', label: 'This Month' },
  { id: 'last-90', label: '90d' },
  { id: 'this-year', label: 'This Year' },
  { id: 'last-year', label: 'Last Year' },
  { id: 'all-time', label: 'All Time' },
];

const LANGUAGES: Array<{ value: string; label: string }> = [
  { value: 'Russian', label: 'Русский' },
  { value: 'English', label: 'English' },
  { value: 'Ukrainian', label: 'Українська' },
  { value: 'German', label: 'Deutsch' },
  { value: 'Spanish', label: 'Español' },
  { value: 'French', label: 'Français' },
  { value: 'Polish', label: 'Polski' },
  { value: 'Japanese', label: '日本語' },
];

const EFFORT_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
};

function computePreset(id: RecapPreset): { fromDate: string; toDate: string } {
  const now = new Date();
  const today = formatDateStr(now);
  const y = now.getFullYear();
  const m = now.getMonth();

  switch (id) {
    case 'this-week': {
      const day = now.getDay();
      const diff = day === 0 ? -6 : 1 - day;
      return { fromDate: formatDateStr(new Date(y, m, now.getDate() + diff)), toDate: today };
    }
    case 'this-month':
      return { fromDate: formatDateStr(new Date(y, m, 1)), toDate: today };
    case 'last-90':
      return { fromDate: formatDateStr(new Date(y, m, now.getDate() - 89)), toDate: today };
    case 'this-year':
      return { fromDate: `${y}-01-01`, toDate: today };
    case 'last-year':
      return { fromDate: `${y - 1}-01-01`, toDate: `${y - 1}-12-31` };
    case 'all-time':
      return { fromDate: '2023-03-01', toDate: today };
    default:
      return { fromDate: `${y}-01-01`, toDate: today };
  }
}

export const PeriodRecapCard: React.FC = () => {
  const initial = useMemo(() => computePreset('this-year'), []);
  const [preset, setPreset] = useState<RecapPreset>('this-year');
  const [fromDate, setFromDate] = useState(initial.fromDate);
  const [toDate, setToDate] = useState(initial.toDate);

  const [models, setModels] = useState<AvailableAiModel[]>([]);
  const [model, setModel] = useState('gpt-6.2-sol');
  const [effort, setEffort] = useState('medium');
  const [language, setLanguage] = useState('Russian');

  const [generating, setGenerating] = useState(false);
  const [recap, setRecap] = useState<PeriodRecapResult | null>(null);
  const [copied, setCopied] = useState(false);
  useKeepAlive(generating || recap !== null);

  useEffect(() => {
    let active = true;
    Promise.all([
      window.chronolens.getSettings(),
      window.chronolens.listAiModels(),
    ]).then(([s, mRes]) => {
      if (!active) return;
      const list = mRes.models || [];
      setModels(list);
      const savedModel = s.recapModel || s.aiModel || list[0]?.id || 'gpt-6.2-sol';
      const validModel = list.length > 0 && !list.some((x) => x.id === savedModel) ? list[0].id : savedModel;
      setModel(validModel);
      setEffort(s.recapReasoningEffort || 'medium');
      setLanguage(s.recapLanguage || 'Russian');
    });
    return () => {
      active = false;
    };
  }, []);

  const selectedModelObj = models.find((m) => m.id === model);
  const availableEfforts = selectedModelObj?.reasoningLevels || ['low', 'medium', 'high', 'xhigh', 'max'];

  const handleModelChange = (nextModel: string) => {
    setModel(nextModel);
    const picked = models.find((m) => m.id === nextModel);
    const nextEfforts = picked?.reasoningLevels || ['low', 'medium', 'high'];
    const nextEffort = nextEfforts.includes(effort) ? effort : picked?.defaultReasoningLevel || nextEfforts[0];
    setEffort(nextEffort);
    window.chronolens.updateSettings({ recapModel: nextModel, recapReasoningEffort: nextEffort });
  };

  const handleEffortChange = (nextEffort: string) => {
    setEffort(nextEffort);
    window.chronolens.updateSettings({ recapReasoningEffort: nextEffort });
  };

  const handleLanguageChange = (nextLang: string) => {
    setLanguage(nextLang);
    window.chronolens.updateSettings({ recapLanguage: nextLang });
  };

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const res = await window.chronolens.generatePeriodRecap({
        fromDate,
        toDate,
        language,
        model,
        reasoningEffort: effort,
      });
      setRecap(res);
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = () => {
    if (!recap || !recap.ok) return;
    const text = [
      recap.headline || '',
      '',
      recap.overview || '',
      '',
      ...(recap.chapters || []).map((c) => `• ${c.period} — ${c.title}: ${c.summary}`),
      '',
      ...(recap.highlights || []).map((h) => `- ${h}`),
    ].join('\n');
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="glass-panel rounded-2xl p-6 flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-indigo-400" />
            AI Timeline Story &amp; Period Recap
          </h2>
          <p className="text-xs text-zinc-500 mt-0.5">
            Token-efficient chronological narrative of what you worked on and how your focus evolved over any period
          </p>
        </div>

        <button
          onClick={handleGenerate}
          disabled={generating}
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-medium bg-indigo-500/25 text-indigo-100 border border-indigo-400/35 hover:bg-indigo-500/35 disabled:opacity-50 transition-all"
        >
          {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          {generating ? 'Writing Recap...' : 'Generate Recap'}
        </button>
      </div>

      {/* Inline Controls: Period + Custom Dates + Model + Reasoning + Language */}
      <div className="glass-card rounded-xl p-3.5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  const r = computePreset(p.id);
                  setPreset(p.id);
                  setFromDate(r.fromDate);
                  setToDate(r.toDate);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all ${
                  preset === p.id
                    ? 'bg-indigo-500/25 text-indigo-100 border border-indigo-400/35'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <Calendar className="w-3.5 h-3.5 text-zinc-500" />
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                if (!e.target.value) return;
                setPreset('custom');
                setFromDate(e.target.value);
              }}
              className="px-2 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[11px] text-zinc-200 outline-none"
            />
            <span className="text-zinc-500">→</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                if (!e.target.value) return;
                setPreset('custom');
                setToDate(e.target.value);
              }}
              className="px-2 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[11px] text-zinc-200 outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/[0.06] text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-zinc-500">Model:</span>
            <select
              value={model}
              onChange={(e) => handleModelChange(e.target.value)}
              className="px-2.5 py-1 rounded-lg bg-[#14141c] border border-white/[0.1] text-xs text-zinc-100 outline-none cursor-pointer"
            >
              {models.length > 0 ? (
                models.map((m) => (
                  <option key={m.id} value={m.id} className="bg-[#14141c]">
                    {m.label}
                  </option>
                ))
              ) : (
                <option value={model}>{model}</option>
              )}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-zinc-500">Reasoning:</span>
            <select
              value={availableEfforts.includes(effort) ? effort : availableEfforts[0]}
              onChange={(e) => handleEffortChange(e.target.value)}
              className="px-2.5 py-1 rounded-lg bg-[#14141c] border border-white/[0.1] text-xs text-zinc-100 outline-none cursor-pointer"
            >
              {availableEfforts.map((lvl) => (
                <option key={lvl} value={lvl} className="bg-[#14141c]">
                  {EFFORT_LABELS[lvl] || lvl}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 ml-auto">
            <Globe className="w-3.5 h-3.5 text-zinc-500" />
            <span className="text-[11px] text-zinc-500">Language:</span>
            <select
              value={language}
              onChange={(e) => handleLanguageChange(e.target.value)}
              className="px-2.5 py-1 rounded-lg bg-[#14141c] border border-white/[0.1] text-xs text-zinc-100 outline-none cursor-pointer"
            >
              {LANGUAGES.map((l) => (
                <option key={l.value} value={l.value} className="bg-[#14141c]">
                  {l.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Recap Output */}
      {recap && !recap.ok && (
        <div className="rounded-xl px-4 py-3 text-xs bg-rose-500/10 border border-rose-500/25 text-rose-200">
          {recap.error}
        </div>
      )}

      {recap && recap.ok && (
        <div className="flex flex-col gap-4 select-text">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-zinc-100">{recap.headline}</h3>
              <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                {recap.fromDate} → {recap.toDate} • {recap.modelUsed} • ~{recap.estimatedInputTokens.toLocaleString()} input tokens ({recap.granularity} digest)
              </div>
            </div>
            <button
              onClick={handleCopy}
              className="glass-card glass-card-hover flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] text-zinc-300"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>

          {recap.overview && (
            <p className="text-sm text-zinc-300 leading-relaxed glass-card rounded-xl p-4">
              {recap.overview}
            </p>
          )}

          {recap.chapters && recap.chapters.length > 0 && (
            <div className="relative pl-5 flex flex-col gap-3.5 before:content-[''] before:absolute before:left-[7px] before:top-2 before:bottom-2 before:w-px before:bg-gradient-to-b before:from-indigo-400/50 before:via-sky-400/30 before:to-transparent">
              {recap.chapters.map((ch, idx) => (
                <div key={idx} className="relative glass-card rounded-xl p-3.5 flex flex-col gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-indigo-400 ring-4 ring-[#09090d] absolute -left-[22px] top-4" />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-400/25 text-[10px] font-mono text-indigo-200">
                      {ch.period}
                    </span>
                    <span className="text-xs font-semibold text-zinc-100">{ch.title}</span>
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed mt-0.5">{ch.summary}</p>
                </div>
              ))}
            </div>
          )}

          {recap.highlights && recap.highlights.length > 0 && (
            <div className="glass-card rounded-xl p-4 flex flex-col gap-2">
              <div className="text-[11px] uppercase tracking-wider text-zinc-500 font-medium">
                Key Highlights
              </div>
              <ul className="flex flex-col gap-1.5 text-xs text-zinc-300">
                {recap.highlights.map((h, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 mt-1.5 shrink-0" />
                    <span className="leading-relaxed">{h}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
