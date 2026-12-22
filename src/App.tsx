import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  BarChart3,
  Clock,
  Minus,
  Monitor,
  Power,
  Search,
  Settings,
  Smartphone,
  Square,
  Tag,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  ActivityInterval,
  AnalyticsSource,
  AwayReturnEvent,
  DayTimelineData,
  DeviceFilter,
  InsightsData,
  TagDefinition,
  TagRule,
  UpdateCheckResult,
} from '../shared/types';
import { AwayDialogModal } from './components/AwayDialogModal';
import { TagBlockModal } from './components/TagBlockModal';
import { TimelineView } from './components/TimelineView';
import { TrackerPill } from './components/TrackerPill';
import { formatDateStr } from './lib/format';
import { useKeepAlive } from './lib/keepAlive';

// Loaded on first use: most sessions only open the timeline
const BatchAiTagModal = lazy(() => import('./components/BatchAiTagModal').then((m) => ({ default: m.BatchAiTagModal })));
const InsightsView = lazy(() => import('./components/InsightsView').then((m) => ({ default: m.InsightsView })));
const SearchView = lazy(() => import('./components/SearchView').then((m) => ({ default: m.SearchView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
const StatisticsView = lazy(() => import('./components/StatisticsView').then((m) => ({ default: m.StatisticsView })));
const TagsView = lazy(() => import('./components/TagsView').then((m) => ({ default: m.TagsView })));
const UpdateModal = lazy(() => import('./components/UpdateModal').then((m) => ({ default: m.UpdateModal })));

type NavTab = 'timeline' | 'statistics' | 'insights' | 'search' | 'tags' | 'settings';

export default function App() {
  const [tab, setTab] = useState<NavTab>('timeline');
  const [deviceFilter, setDeviceFilter] = useState<DeviceFilter>('pc');
  const [date, setDate] = useState<string>(() => formatDateStr(new Date()));
  const [timeline, setTimeline] = useState<DayTimelineData | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);

  const [insightsRange, setInsightsRange] = useState<number>(30);
  const [insightsSource, setInsightsSource] = useState<AnalyticsSource>('tag');
  const [insights, setInsights] = useState<InsightsData | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);

  const [tags, setTags] = useState<TagDefinition[]>([]);
  const [rules, setRules] = useState<TagRule[]>([]);

  const [aiRunning, setAiRunning] = useState(false);
  const [aiMessage, setAiMessage] = useState<string | null>(null);

  const [blockModal, setBlockModal] = useState<{
    mode: 'create' | 'edit';
    startTs: number;
    endTs: number;
    block?: ActivityInterval | null;
  } | null>(null);

  const [awayEvent, setAwayEvent] = useState<AwayReturnEvent | null>(null);
  const [batchAiOpen, setBatchAiOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);

  const loadTagsAndRules = useCallback(async () => {
    const [t, r] = await Promise.all([
      window.chronolens.listTags(),
      window.chronolens.listTagRules(),
    ]);
    setTags(t);
    setRules(r);
  }, []);

  // Only the latest request may update the screen: answers can arrive after the user moved on
  const timelineReq = useRef(0);
  const shownDate = useRef(date);
  shownDate.current = date;
  const loadTimeline = useCallback(async (targetDate: string, devFilter: DeviceFilter = deviceFilter) => {
    if (targetDate !== shownDate.current) return;
    const req = ++timelineReq.current;
    setTimelineLoading(true);
    try {
      const data = await window.chronolens.getDayTimeline(targetDate, devFilter);
      if (req === timelineReq.current) setTimeline(data);
    } finally {
      if (req === timelineReq.current) setTimelineLoading(false);
    }
  }, [deviceFilter]);

  const insightsReq = useRef(0);
  const loadInsights = useCallback(async (days: number, src: AnalyticsSource, devFilter: DeviceFilter = deviceFilter) => {
    const req = ++insightsReq.current;
    setInsightsLoading(true);
    try {
      const data = await window.chronolens.getInsights(days, src, devFilter);
      if (req === insightsReq.current) setInsights(data);
    } finally {
      if (req === insightsReq.current) setInsightsLoading(false);
    }
  }, [deviceFilter]);

  useEffect(() => {
    loadTagsAndRules();
    window.chronolens.getLastUpdateCheck().then((res) => {
      if (res?.updateAvailable) setUpdateInfo(res);
    });

    const unsubAway = window.chronolens.onAwayReturn((evt) => setAwayEvent(evt));
    const unsubUpdate = window.chronolens.onUpdateAvailable((res) => {
      if (res.updateAvailable) setUpdateInfo(res);
    });
    const unsubQuickTag = window.chronolens.onQuickTagHotkey(() => {
      const now = Date.now();
      setBlockModal({ mode: 'create', startTs: now - 30 * 60_000, endTs: now });
    });
    const unsubSync = window.chronolens.onSyncUpdated(() => {
      setSyncVersion((v) => v + 1);
      void loadTagsAndRules();
    });
    window.chronolens.rendererReady();

    return () => {
      unsubAway();
      unsubUpdate();
      unsubQuickTag();
      unsubSync();
    };
  }, [loadTagsAndRules]);

  useEffect(() => {
    loadTimeline(date);
  }, [date, loadTimeline, syncVersion]);

  // Auto-refresh today's timeline every 15 seconds, only while it is actually on screen
  useEffect(() => {
    if (tab !== 'timeline') return;
    const refresh = () => {
      if (!document.hidden && date === formatDateStr(new Date())) loadTimeline(date);
    };
    const id = setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [tab, date, loadTimeline]);

  useKeepAlive(blockModal !== null || batchAiOpen);

  useEffect(() => {
    if (tab === 'insights') {
      loadInsights(insightsRange, insightsSource);
    }
  }, [tab, insightsRange, insightsSource, loadInsights, syncVersion]);

  const handleRunAiAutoTag = async () => {
    setAiRunning(true);
    setAiMessage(null);
    try {
      const res = await window.chronolens.runAiAutoTagDay(date);
      if (res.ok) {
        setAiMessage(
          `AI (${res.modelUsed}) created ${res.blocksCreated} semantic tag blocks${res.summary ? ` — ${res.summary}` : ''}`
        );
        await loadTimeline(date);
        await loadTagsAndRules();
      } else {
        setAiMessage(res.error || 'AI Auto-Tag failed.');
      }
    } finally {
      setAiRunning(false);
    }
  };

  const handleConfirmAllAi = async () => {
    await window.chronolens.confirmDayAiTags(date);
    setAiMessage(null);
    await loadTimeline(date);
  };

  const handleDiscardAllAi = async () => {
    await window.chronolens.discardDayAiTags(date);
    setAiMessage(null);
    await loadTimeline(date);
  };

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'timeline', label: 'Timeline', icon: <Clock className="w-4 h-4" /> },
    { id: 'statistics', label: 'Statistics', icon: <TrendingUp className="w-4 h-4" /> },
    { id: 'insights', label: 'Insights', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'search', label: 'Search', icon: <Search className="w-4 h-4" /> },
    { id: 'tags', label: 'Tags', icon: <Tag className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  return (
    <div className="app-canvas h-screen w-screen flex flex-col overflow-hidden text-zinc-100">
      {/* Frameless Glass Titlebar */}
      <header className="titlebar-drag h-11 shrink-0 px-4 flex items-center justify-between border-b border-white/[0.06] bg-[#0b0b10]/70">
        <div className="flex items-center gap-2.5">
          <div className="w-5 h-5 rounded-md bg-gradient-to-br from-indigo-400 to-sky-400 flex items-center justify-center shadow-sm shadow-indigo-500/30">
            <div className="w-2.5 h-2.5 rounded-full border-2 border-[#0b0b10]" />
          </div>
          <span className="text-xs font-semibold tracking-wide text-zinc-100">ChronoLens</span>
          <span className="text-[10px] text-zinc-500 font-mono">v{__APP_VERSION__}</span>
        </div>

        {/* Device Switcher (All / PC / Mobile) + Live Tracker Pill + Update Pill */}
        <div className="titlebar-no-drag flex items-center gap-2">
          <div className="flex items-center p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
            {(
              [
                { id: 'pc', label: 'PC', icon: <Monitor className="w-3 h-3" /> },
                { id: 'android', label: 'Mobile', icon: <Smartphone className="w-3 h-3" /> },
                { id: 'all', label: 'All' },
              ] as Array<{ id: DeviceFilter; label: string; icon?: React.ReactNode }>
            ).map((opt) => (
              <button
                key={opt.id}
                onClick={() => setDeviceFilter(opt.id)}
                className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-all ${
                  deviceFilter === opt.id
                    ? 'bg-indigo-500/25 text-indigo-100 border border-indigo-400/35'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                }`}
              >
                {opt.icon}
                {opt.label}
              </button>
            ))}
          </div>
          {updateInfo?.updateAvailable && (
            <button
              onClick={() => setUpdateModalOpen(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-500/25 hover:bg-indigo-500/35 border border-indigo-400/40 text-[11px] font-medium text-indigo-100 transition-all"
              title="A new GitHub Release is available"
            >
              <ArrowUpCircle className="w-3.5 h-3.5 text-indigo-300" />
              Update v{updateInfo.latestVersion}
            </button>
          )}
          <TrackerPill />
        </div>

        {/* Window Controls */}
        <div className="titlebar-no-drag flex items-center gap-1">
          <button
            onClick={() => window.chronolens.windowMinimize()}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => window.chronolens.windowMaximize()}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            onClick={() => window.chronolens.windowClose()}
            title="Minimize to System Tray"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-rose-500/20"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Main Body */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Minimalist Glass Sidebar */}
        <aside className="w-48 shrink-0 border-r border-white/[0.06] bg-[#0b0b10]/45 p-3 flex flex-col justify-between">
          <nav className="flex flex-col gap-1">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition-all ${
                    active
                      ? 'bg-indigo-500/20 text-indigo-100 border border-indigo-400/25 shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <span className={active ? 'text-indigo-300' : 'text-zinc-500'}>{item.icon}</span>
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex flex-col gap-2">
            <div className="glass-card rounded-xl p-3 text-[11px] text-zinc-500 flex flex-col gap-1">
              <div className="text-zinc-300 font-medium">Quick Tag</div>
              <div>
                Press <span className="font-mono text-zinc-300">Ctrl+Alt+T</span> anywhere
              </div>
            </div>
            {updateInfo?.updateAvailable && (
              <button
                onClick={() => setUpdateModalOpen(true)}
                className="flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-medium bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-100 border border-indigo-400/35 shadow-sm shadow-indigo-500/15 transition-all"
                title={`Update available: v${updateInfo.latestVersion}`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-300 shrink-0" />
                <ArrowUpCircle className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                <span className="truncate">Update v{updateInfo.latestVersion}</span>
              </button>
            )}
            <button
              onClick={() => window.chronolens.appQuit()}
              className="flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all"
              title="Exit ChronoLens completely (stops background tracker)"
            >
              <Power className="w-3.5 h-3.5" />
              Quit ChronoLens
            </button>
          </div>
        </aside>

        {/* Scrollable Content Stage */}
        <main className="flex-1 overflow-y-auto px-6 py-5">
          {tab === 'timeline' && (
            <TimelineView
              date={date}
              onChangeDate={setDate}
              deviceFilter={deviceFilter}
              data={timeline}
              tags={tags}
              loading={timelineLoading}
              aiRunning={aiRunning}
              aiMessage={aiMessage}
              onRunAiAutoTag={handleRunAiAutoTag}
              onOpenBatchAiTag={() => setBatchAiOpen(true)}
              onConfirmAllAi={handleConfirmAllAi}
              onDiscardAllAi={handleDiscardAllAi}
              onOpenCreateBlock={(startTs, endTs) => setBlockModal({ mode: 'create', startTs, endTs })}
              onOpenEditBlock={(block) =>
                setBlockModal({ mode: 'edit', startTs: block.startTs, endTs: block.endTs, block })
              }
            />
          )}

          <Suspense fallback={null}>
          {tab === 'statistics' && (
            <StatisticsView deviceFilter={deviceFilter} syncVersion={syncVersion} />
          )}

          {tab === 'insights' && (
            <InsightsView
              rangeDays={insightsRange}
              onChangeRange={setInsightsRange}
              source={insightsSource}
              onChangeSource={setInsightsSource}
              data={insights}
              loading={insightsLoading}
            />
          )}

          {tab === 'search' && (
            <SearchView
              tags={tags}
              deviceFilter={deviceFilter}
              onJumpToDate={(dStr) => {
                setDate(dStr);
                setTab('timeline');
              }}
            />
          )}

          {tab === 'tags' && (
            <TagsView tags={tags} rules={rules} onRefresh={loadTagsAndRules} />
          )}

          {tab === 'settings' && (
            <SettingsView
              onDataChanged={async () => {
                await Promise.all([loadTimeline(date), loadTagsAndRules()]);
              }}
              onOpenUpdateModal={(info) => {
                setUpdateInfo(info);
                setUpdateModalOpen(true);
              }}
            />
          )}
          </Suspense>
        </main>
      </div>

      {/* Tag Block Create / Edit Modal */}
      {blockModal && (
        <TagBlockModal
          key={`${blockModal.block?.id ?? 'new'}-${blockModal.startTs}`}
          mode={blockModal.mode}
          initialStartTs={blockModal.startTs}
          initialEndTs={blockModal.endTs}
          block={blockModal.block}
          tags={tags}
          onClose={() => setBlockModal(null)}
          onSave={async (payload) => {
            if (payload.id) {
              await window.chronolens.updateTagBlock(payload.id, {
                startTs: payload.startTs,
                endTs: payload.endTs,
                tagName: payload.tagName,
                notes: payload.notes || null,
                confirmAi: payload.confirmAi,
              });
            } else {
              await window.chronolens.createTagBlock({
                startTs: payload.startTs ?? blockModal.startTs,
                endTs: payload.endTs ?? blockModal.endTs,
                tagName: payload.tagName,
                notes: payload.notes || null,
              });
            }
            await Promise.all([loadTimeline(date), loadTagsAndRules()]);
          }}
          onDelete={async (id) => {
            await window.chronolens.deleteActivity(id);
            await loadTimeline(date);
          }}
        />
      )}

      {/* Batch Multi-Day AI Auto-Tag Modal */}
      <Suspense fallback={null}>
      {batchAiOpen && (
        <BatchAiTagModal
          onClose={() => setBatchAiOpen(false)}
          onJumpToDate={(dStr) => {
            setDate(dStr);
          }}
          onDataUpdated={async () => {
            await Promise.all([loadTimeline(date), loadTagsAndRules()]);
          }}
        />
      )}

      {/* Update Available Modal */}
      {updateModalOpen && updateInfo && (
        <UpdateModal updateInfo={updateInfo} onClose={() => setUpdateModalOpen(false)} />
      )}
      </Suspense>

      {/* Away Return Dialog */}
      {awayEvent && (
        <AwayDialogModal
          key={awayEvent.awayStartTs}
          event={awayEvent}
          tags={tags}
          onClose={() => {
            setAwayEvent(null);
            window.chronolens.ackAwayReturn();
          }}
          onTagAway={async (tagName, notes) => {
            await window.chronolens.createTagBlock({
              startTs: awayEvent.awayStartTs,
              endTs: awayEvent.awayEndTs,
              tagName,
              notes: notes || null,
            });
            await Promise.all([loadTimeline(date), loadTagsAndRules()]);
          }}
        />
      )}
    </div>
  );
}
