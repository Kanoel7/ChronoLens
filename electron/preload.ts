import { contextBridge, ipcRenderer } from 'electron';
import type {
  ActivityInterval,
  AiTagRunResult,
  AnalyticsSource,
  AppSettings,
  AvailableAiModel,
  AwayReturnEvent,
  BackupInfo,
  BatchAiTagProgress,
  BatchAiTagRequest,
  BatchAiTagResult,
  DayTimelineData,
  InsightsData,
  ManicTimeImportProgress,
  ManicTimeImportResult,
  OpenAIAuthStatus,
  PeriodRecapRequest,
  PeriodRecapResult,
  SearchQuery,
  SearchResult,
  StatsData,
  StatsQuery,
  TagDefinition,
  TagRule,
  TrackerStatus,
} from '../shared/types';

export interface ChronoLensApi {
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<void>;
  windowClose: () => Promise<void>;
  appQuit: () => Promise<void>;

  getDayTimeline: (dateStr: string) => Promise<DayTimelineData>;
  getInsights: (rangeDays: number, source?: AnalyticsSource) => Promise<InsightsData>;
  getTagStatistics: (q: StatsQuery) => Promise<StatsData>;
  searchActivities: (q: SearchQuery) => Promise<SearchResult>;
  exportData: (opts: { format: 'csv' | 'json'; query: SearchQuery }) => Promise<{ ok: boolean; path?: string; error?: string }>;

  listTags: () => Promise<TagDefinition[]>;
  createTag: (input: { name: string; color?: string; parentId?: number | null }) => Promise<TagDefinition>;
  updateTag: (id: number, patch: { name?: string; color?: string; parentId?: number | null; isArchived?: boolean }) => Promise<TagDefinition | null>;
  deleteTag: (id: number) => Promise<void>;

  createTagBlock: (input: {
    startTs: number;
    endTs: number;
    tagId?: number | null;
    tagName: string;
    color?: string | null;
    notes?: string | null;
  }) => Promise<ActivityInterval>;
  updateTagBlock: (
    id: number,
    patch: { startTs?: number; endTs?: number; tagName?: string; tagId?: number; notes?: string | null; confirmAi?: boolean }
  ) => Promise<void>;
  deleteActivity: (id: number) => Promise<void>;
  confirmDayAiTags: (dateStr: string) => Promise<number>;
  discardDayAiTags: (dateStr: string) => Promise<number>;
  confirmRangeAiTags: (fromDate: string, toDate: string) => Promise<number>;
  discardRangeAiTags: (fromDate: string, toDate: string) => Promise<number>;

  listTagRules: () => Promise<TagRule[]>;
  saveTagRule: (rule: Omit<TagRule, 'id'> & { id?: number }) => Promise<TagRule>;
  deleteTagRule: (id: number) => Promise<void>;

  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings> & { aiApiKey?: string }) => Promise<AppSettings>;
  pickFolder: (defaultPath?: string) => Promise<string | null>;
  pickFile: (defaultPath?: string) => Promise<string | null>;
  moveDataDir: (newDir: string) => Promise<{ ok: boolean; error?: string }>;

  listBackups: () => Promise<BackupInfo[]>;
  createBackup: () => Promise<{ ok: boolean; backup?: BackupInfo; error?: string }>;
  restoreBackup: (backupPath: string) => Promise<{ ok: boolean; error?: string }>;

  importManicTime: (dbPath?: string) => Promise<ManicTimeImportResult>;
  onManicTimeProgress: (cb: (p: ManicTimeImportProgress) => void) => () => void;

  getAiAuthStatus: () => Promise<OpenAIAuthStatus>;
  listAiModels: () => Promise<{ ok: boolean; models: AvailableAiModel[]; live: boolean; error?: string }>;
  connectChatGpt: () => Promise<{ ok: boolean; status?: OpenAIAuthStatus; error?: string }>;
  importCodexCliAuth: () => Promise<{ ok: boolean; status?: OpenAIAuthStatus; error?: string }>;
  disconnectAi: () => Promise<OpenAIAuthStatus>;
  runAiAutoTagDay: (dateStr: string) => Promise<AiTagRunResult>;
  runAiAutoTagRange: (req: BatchAiTagRequest) => Promise<BatchAiTagResult>;
  cancelAiBatch: () => Promise<void>;
  onAiBatchProgress: (cb: (p: BatchAiTagProgress) => void) => () => void;
  generatePeriodRecap: (req: PeriodRecapRequest) => Promise<PeriodRecapResult>;

  getTrackerStatus: () => Promise<TrackerStatus>;
  setTrackerPaused: (paused: boolean) => Promise<TrackerStatus>;

  onTrackerStatus: (cb: (status: TrackerStatus) => void) => () => void;
  onAwayReturn: (cb: (evt: AwayReturnEvent) => void) => () => void;
  onQuickTagHotkey: (cb: () => void) => () => void;
}

const api: ChronoLensApi = {
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximize: () => ipcRenderer.invoke('window:maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  appQuit: () => ipcRenderer.invoke('app:quit'),

  getDayTimeline: (dateStr) => ipcRenderer.invoke('timeline:getDay', dateStr),
  getInsights: (rangeDays, source) => ipcRenderer.invoke('insights:get', rangeDays, source),
  getTagStatistics: (q) => ipcRenderer.invoke('stats:getTags', q),
  searchActivities: (q) => ipcRenderer.invoke('search:query', q),
  exportData: (opts) => ipcRenderer.invoke('export:data', opts),

  listTags: () => ipcRenderer.invoke('tags:list'),
  createTag: (input) => ipcRenderer.invoke('tags:create', input),
  updateTag: (id, patch) => ipcRenderer.invoke('tags:update', id, patch),
  deleteTag: (id) => ipcRenderer.invoke('tags:delete', id),

  createTagBlock: (input) => ipcRenderer.invoke('tagBlocks:create', input),
  updateTagBlock: (id, patch) => ipcRenderer.invoke('tagBlocks:update', id, patch),
  deleteActivity: (id) => ipcRenderer.invoke('activities:delete', id),
  confirmDayAiTags: (dateStr) => ipcRenderer.invoke('tagBlocks:confirmDayAi', dateStr),
  discardDayAiTags: (dateStr) => ipcRenderer.invoke('tagBlocks:discardDayAi', dateStr),
  confirmRangeAiTags: (fromDate, toDate) => ipcRenderer.invoke('tagBlocks:confirmRangeAi', fromDate, toDate),
  discardRangeAiTags: (fromDate, toDate) => ipcRenderer.invoke('tagBlocks:discardRangeAi', fromDate, toDate),

  listTagRules: () => ipcRenderer.invoke('rules:list'),
  saveTagRule: (rule) => ipcRenderer.invoke('rules:save', rule),
  deleteTagRule: (id) => ipcRenderer.invoke('rules:delete', id),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  pickFolder: (defaultPath) => ipcRenderer.invoke('dialog:pickFolder', defaultPath),
  pickFile: (defaultPath) => ipcRenderer.invoke('dialog:pickFile', defaultPath),
  moveDataDir: (newDir) => ipcRenderer.invoke('settings:moveDataDir', newDir),

  listBackups: () => ipcRenderer.invoke('backups:list'),
  createBackup: () => ipcRenderer.invoke('backups:create'),
  restoreBackup: (backupPath) => ipcRenderer.invoke('backups:restore', backupPath),

  importManicTime: (dbPath) => ipcRenderer.invoke('manictime:import', dbPath),
  onManicTimeProgress: (cb) => {
    const listener = (_e: unknown, p: ManicTimeImportProgress) => cb(p);
    ipcRenderer.on('manictime:progress', listener);
    return () => ipcRenderer.removeListener('manictime:progress', listener);
  },

  getAiAuthStatus: () => ipcRenderer.invoke('ai:authStatus'),
  listAiModels: () => ipcRenderer.invoke('ai:listModels'),
  connectChatGpt: () => ipcRenderer.invoke('ai:connectChatGpt'),
  importCodexCliAuth: () => ipcRenderer.invoke('ai:importCodexCli'),
  disconnectAi: () => ipcRenderer.invoke('ai:disconnect'),
  runAiAutoTagDay: (dateStr) => ipcRenderer.invoke('ai:autoTagDay', dateStr),
  runAiAutoTagRange: (req) => ipcRenderer.invoke('ai:autoTagRange', req),
  cancelAiBatch: () => ipcRenderer.invoke('ai:cancelBatch'),
  onAiBatchProgress: (cb) => {
    const listener = (_e: unknown, p: BatchAiTagProgress) => cb(p);
    ipcRenderer.on('ai:batchProgress', listener);
    return () => ipcRenderer.removeListener('ai:batchProgress', listener);
  },
  generatePeriodRecap: (req) => ipcRenderer.invoke('ai:generateRecap', req),

  getTrackerStatus: () => ipcRenderer.invoke('tracker:status'),
  setTrackerPaused: (paused) => ipcRenderer.invoke('tracker:setPaused', paused),

  onTrackerStatus: (cb) => {
    const listener = (_e: unknown, s: TrackerStatus) => cb(s);
    ipcRenderer.on('tracker:status', listener);
    return () => ipcRenderer.removeListener('tracker:status', listener);
  },
  onAwayReturn: (cb) => {
    const listener = (_e: unknown, evt: AwayReturnEvent) => cb(evt);
    ipcRenderer.on('tracker:awayReturn', listener);
    return () => ipcRenderer.removeListener('tracker:awayReturn', listener);
  },
  onQuickTagHotkey: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('hotkey:quickTag', listener);
    return () => ipcRenderer.removeListener('hotkey:quickTag', listener);
  },
};

contextBridge.exposeInMainWorld('chronolens', api);
