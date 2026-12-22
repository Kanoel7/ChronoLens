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
  CloudBackupCatalog,
  CloudRestoreRequest,
  CloudRestoreResult,
  DayTimelineData,
  DeviceFilter,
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
  SyncResult,
  SyncStatus,
  TagDefinition,
  TagRule,
  TrackerStatus,
  UpdateCheckResult,
  UpdateProgressEvent,
} from '../shared/types';

export interface ChronoLensApi {
  /** Tells the main process that event listeners are attached, so queued events can be delivered. */
  rendererReady: () => Promise<void>;
  /** Keeps the hidden window loaded while it holds unsaved input or a running job. */
  setKeepAlive: (keep: boolean) => Promise<void>;
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<void>;
  windowClose: () => Promise<void>;
  appQuit: () => Promise<void>;

  getDayTimeline: (dateStr: string, deviceFilter?: DeviceFilter) => Promise<DayTimelineData>;
  getInsights: (rangeDays: number, source?: AnalyticsSource, deviceFilter?: DeviceFilter) => Promise<InsightsData>;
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
  ackAwayReturn: () => Promise<void>;
  onQuickTagHotkey: (cb: () => void) => () => void;

  checkForUpdates: () => Promise<UpdateCheckResult>;
  getLastUpdateCheck: () => Promise<UpdateCheckResult | null>;
  applyUpdate: () => Promise<{ ok: boolean; error?: string }>;
  openReleasePage: (url?: string) => Promise<void>;
  onUpdateAvailable: (cb: (res: UpdateCheckResult) => void) => () => void;
  onUpdateProgress: (cb: (p: UpdateProgressEvent) => void) => () => void;

  getSyncStatus: () => Promise<SyncStatus>;
  updateSyncConfig: (patch: { googleDriveClientId?: string; googleDriveClientSecret?: string; pcDeviceName?: string }) => Promise<SyncStatus>;
  connectGoogleDrive: (clientId?: string, clientSecret?: string) => Promise<{ ok: boolean; status?: SyncStatus; error?: string }>;
  disconnectGoogleDrive: () => Promise<SyncStatus>;
  runGoogleDriveSync: () => Promise<SyncResult>;
  inspectCloudBackup: () => Promise<CloudBackupCatalog>;
  restoreFromCloud: (req: CloudRestoreRequest) => Promise<CloudRestoreResult>;
  openGoogleConsole: () => Promise<void>;
  onSyncUpdated: (cb: (status: SyncStatus) => void) => () => void;
}

const api: ChronoLensApi = {
  rendererReady: () => ipcRenderer.invoke('renderer:ready'),
  setKeepAlive: (keep) => ipcRenderer.invoke('window:setKeepAlive', keep),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximize: () => ipcRenderer.invoke('window:maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  appQuit: () => ipcRenderer.invoke('app:quit'),

  getDayTimeline: (dateStr, deviceFilter) => ipcRenderer.invoke('timeline:getDay', dateStr, deviceFilter),
  getInsights: (rangeDays, source, deviceFilter) => ipcRenderer.invoke('insights:get', rangeDays, source, deviceFilter),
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
  ackAwayReturn: () => ipcRenderer.invoke('tracker:ackAway'),
  onQuickTagHotkey: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('hotkey:quickTag', listener);
    return () => ipcRenderer.removeListener('hotkey:quickTag', listener);
  },

  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  getLastUpdateCheck: () => ipcRenderer.invoke('updates:getLast'),
  applyUpdate: () => ipcRenderer.invoke('updates:apply'),
  openReleasePage: (url) => ipcRenderer.invoke('updates:openReleasePage', url),
  onUpdateAvailable: (cb) => {
    const listener = (_e: unknown, res: UpdateCheckResult) => cb(res);
    ipcRenderer.on('updates:available', listener);
    return () => ipcRenderer.removeListener('updates:available', listener);
  },
  onUpdateProgress: (cb) => {
    const listener = (_e: unknown, p: UpdateProgressEvent) => cb(p);
    ipcRenderer.on('updates:progress', listener);
    return () => ipcRenderer.removeListener('updates:progress', listener);
  },

  getSyncStatus: () => ipcRenderer.invoke('sync:getStatus'),
  updateSyncConfig: (patch) => ipcRenderer.invoke('sync:updateConfig', patch),
  connectGoogleDrive: (clientId, clientSecret) =>
    ipcRenderer.invoke('sync:connectGoogleDrive', clientId, clientSecret),
  disconnectGoogleDrive: () => ipcRenderer.invoke('sync:disconnectGoogleDrive'),
  runGoogleDriveSync: () => ipcRenderer.invoke('sync:runGoogleDrive'),
  inspectCloudBackup: () => ipcRenderer.invoke('sync:inspectCloudBackup'),
  restoreFromCloud: (req) => ipcRenderer.invoke('sync:restoreFromCloud', req),
  openGoogleConsole: () => ipcRenderer.invoke('sync:openGoogleConsole'),
  onSyncUpdated: (cb) => {
    const listener = (_e: unknown, s: SyncStatus) => cb(s);
    ipcRenderer.on('sync:updated', listener);
    return () => ipcRenderer.removeListener('sync:updated', listener);
  },
};

contextBridge.exposeInMainWorld('chronolens', api);
