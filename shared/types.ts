export type TimelineTrack = 'tag' | 'usage' | 'app' | 'document';
export type DevicePlatform = 'windows' | 'android' | 'ios' | 'other';
export type DeviceFilter = 'all' | 'pc' | 'android';

export interface DeviceInfo {
  id: string;
  name: string;
  platform: DevicePlatform;
  lastSyncAt: string | null;
}

export interface TagDefinition {
  id: number;
  name: string;
  color: string;
  parentId: number | null;
  isArchived: boolean;
  createdAt: string;
}

export interface ActivityInterval {
  id: number;
  deviceId?: string;
  track: TimelineTrack;
  startTs: number; // epoch ms (local wall clock or UTC epoch ms)
  endTs: number;   // epoch ms
  name: string;    // app display name, 'Active'/'Away', tag name, or domain/folder
  detail: string | null; // window title, full URL/path, or notes
  processName: string | null;
  color: string | null;
  tagId: number | null;
  source: 'tracker' | 'manictime' | 'manual' | 'ai' | 'rule';
  aiConfidence: number | null;
  isAiUnreviewed: boolean;
}

export interface DaySummaryApp {
  name: string;
  processName: string | null;
  color: string;
  durationSec: number;
}

export interface DaySummaryTag {
  tagId: number | null;
  name: string;
  color: string;
  durationSec: number;
  blockCount: number;
  hasAiBlocks: boolean;
}

export interface DayTimelineData {
  date: string; // YYYY-MM-DD
  dayStartTs: number;
  dayEndTs: number;
  usage: ActivityInterval[];
  apps: ActivityInterval[];
  documents: ActivityInterval[];
  tags: ActivityInterval[];
  totalActiveSec: number;
  totalAwaySec: number;
  totalTaggedSec: number;
  contextSwitches: number;
  topApps: DaySummaryApp[];
  topTags: DaySummaryTag[];
}

export interface HourlyTagBreakdown {
  tagName: string;
  color: string;
  avgMinutes: number;
  share: number; // 0..1
}

export interface HourlyProfileSlot {
  hour: number; // 0..23
  dominantTag: string | null;
  dominantColor: string | null;
  dominantShare: number;
  avgActiveMinutes: number;
  breakdown: HourlyTagBreakdown[];
}

export interface FocusTrendPoint {
  date: string;
  activeHours: number;
  taggedHours: number;
  deepWorkHours: number; // blocks >= 25 min
  switchesPerHour: number;
  topTag: string | null;
  topTagColor: string | null;
}

export type AnalyticsSource = 'tag' | 'app';

export interface InsightsData {
  rangeDays: number;
  source: AnalyticsSource;
  effectiveSource?: AnalyticsSource;
  fromDate: string;
  toDate: string;
  totalActiveHours: number;
  avgDailyActiveHours: number;
  avgDeepWorkHours: number;
  avgDeepWorkPct?: number;
  avgSwitchesPerHour: number;
  peakFocusHour: number | null;
  hourlyProfile: HourlyProfileSlot[];
  dailyTrends: FocusTrendPoint[];
  tagDistribution: DaySummaryTag[];
  topApps: DaySummaryApp[];
}

export type StatsGroupBy = 'day' | 'week' | 'month';

export interface StatsQuery {
  fromDate: string; // YYYY-MM-DD
  toDate: string;   // YYYY-MM-DD
  groupBy: StatsGroupBy;
  source?: AnalyticsSource;
  deviceFilter?: DeviceFilter;
}

export interface AvailableAiModel {
  id: string;
  label: string;
  description?: string;
  defaultReasoningLevel?: string;
  reasoningLevels?: string[];
}

export interface StatsTagSeries {
  tagName: string;
  color: string;
  totalHours: number;
  values: number[]; // hours per bucket, aligned with buckets[]
}

export interface StatsData {
  fromDate: string;
  toDate: string;
  groupBy: StatsGroupBy;
  effectiveSource?: AnalyticsSource;
  buckets: string[];       // e.g. ["2026-11-01", ...] or ["2026-W45", ...] or ["2026-01", ...]
  bucketLabels: string[];  // human-friendly short labels
  totalTaggedHours: number;
  series: StatsTagSeries[];
}

export interface TagRule {
  id: number;
  name: string;
  tagId: number;
  tagName?: string;
  tagColor?: string;
  matchApp: string | null;
  matchTitle: string | null;
  matchUrl: string | null;
  priority: number;
  enabled: boolean;
}

export interface SearchQuery {
  query: string;
  tracks: TimelineTrack[];
  fromDate?: string;
  toDate?: string;
  tagId?: number | null;
  deviceFilter?: DeviceFilter;
  limit?: number;
  offset?: number;
}

export interface SearchResult {
  items: ActivityInterval[];
  total: number;
  totalDurationSec: number;
}

export interface OpenAIAuthStatus {
  connected: boolean;
  mode: 'chatgpt-oauth' | 'api-key' | 'none';
  email: string | null;
  accountId: string | null;
  planType: string | null;
  expiresAt: number | null;
  hasCodexCliAuth: boolean;
}

export interface BackupInfo {
  filename: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
}

export interface AppSettings {
  dataDir: string;
  dbPath: string;
  dbSizeBytes: number;
  backupDir: string;
  backupEnabled: boolean;
  backupIntervalDays: number;
  backupRetentionCount: number;
  lastBackupAt: string | null;
  awayThresholdMinutes: number;
  awayDialogEnabled: boolean;
  awayDialogMinMinutes: number;
  autostartEnabled: boolean;
  globalHotkey: string;
  screenshotsEnabled: boolean;
  screenshotIntervalSec: number;
  screenshotRetentionDays: number;
  screenshotDir: string;
  aiModel: string;
  aiReasoningEffort: string;
  recapModel: string;
  recapReasoningEffort: string;
  recapLanguage: string;
  aiAutoTagEnabled: boolean;
  aiAutoTagTime: string; // "23:30"
  aiAllowNewTags: boolean;
  aiMode: 'chatgpt-oauth' | 'api-key';
  aiApiBaseUrl: string;
  aiHasApiKey: boolean;
  manicTimeDbPath: string;
}

export interface TrackerStatus {
  running: boolean;
  paused: boolean;
  currentApp: string | null;
  currentTitle: string | null;
  currentUrl: string | null;
  isAway: boolean;
  idleSeconds: number;
  lastTickAt: number | null;
}

export interface AwayReturnEvent {
  awayStartTs: number;
  awayEndTs: number;
  durationSec: number;
}

export interface ManicTimeImportProgress {
  phase: 'scanning' | 'tags' | 'usage' | 'apps' | 'documents' | 'done' | 'error';
  imported: number;
  total: number;
  message: string;
}

export interface ManicTimeImportResult {
  ok: boolean;
  tagsImported: number;
  usageImported: number;
  appsImported: number;
  documentsImported: number;
  skippedDuplicates: number;
  durationMs: number;
  error?: string;
}

export interface AiTagRunResult {
  ok: boolean;
  date: string;
  blocksCreated: number;
  modelUsed: string;
  summary?: string;
  error?: string;
}

export interface BatchAiTagRequest {
  fromDate: string;
  toDate: string;
  skipAlreadyTagged: boolean;
}

export interface BatchAiDayItem {
  date: string;
  status: 'pending' | 'running' | 'done' | 'skipped-tagged' | 'skipped-empty' | 'error' | 'cancelled';
  blocksCreated: number;
  message?: string;
}

export interface BatchAiTagProgress {
  currentIndex: number;
  totalDays: number;
  currentDate: string | null;
  items: BatchAiDayItem[];
  finished: boolean;
  cancelled: boolean;
}

export interface BatchAiTagResult {
  ok: boolean;
  totalDays: number;
  taggedDays: number;
  skippedDays: number;
  failedDays: number;
  totalBlocksCreated: number;
  cancelled: boolean;
  items: BatchAiDayItem[];
}

export interface PeriodRecapRequest {
  fromDate: string;
  toDate: string;
  language: string;
  model: string;
  reasoningEffort: string;
}

export interface PeriodRecapChapter {
  period: string;
  title: string;
  summary: string;
}

export interface PeriodRecapResult {
  ok: boolean;
  fromDate: string;
  toDate: string;
  language: string;
  modelUsed: string;
  granularity: 'day' | 'week' | 'month' | 'quarter';
  estimatedInputTokens: number;
  headline?: string;
  overview?: string;
  chapters?: PeriodRecapChapter[];
  highlights?: string[];
  error?: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  installerUrl: string | null;
  canSelfUpdateViaGit: boolean;
  checkedAt: string;
  error?: string;
}

export interface UpdateProgressEvent {
  stage: 'backup' | 'fetch' | 'install' | 'build' | 'download' | 'relaunch' | 'done' | 'error';
  message: string;
  percent: number;
}

// ---- Multi-Device Sync (Google Drive & Direct Wi-Fi LAN) ----

export interface SyncActivityRecord {
  track: TimelineTrack;
  startTs: number;
  endTs: number;
  name: string;
  detail: string | null;
  processName: string | null;
  color: string | null;
  tagName: string | null;
  source: 'tracker' | 'manictime' | 'manual' | 'ai' | 'rule';
  aiConfidence: number | null;
  isAiUnreviewed: boolean;
}

export interface DeviceDayBundle {
  version: 1;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  date: string;
  exportedAt: string;
  activities: SyncActivityRecord[];
}

/**
 * Compact yearly historical archive covering dates strictly before the recent daily window.
 * Tuple layout: [trackCode (0=usage,1=app,2=tag), startTs, endTs, name, color, tagName, sourceCode (0=tracker,1=manictime,2=manual,3=ai,4=rule)]
 */
export type CompactArchiveRow = [
  number,
  number,
  number,
  string,
  string | null,
  string | null,
  number
];

export interface DeviceArchiveBundle {
  version: 2;
  kind: 'archive';
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  year: string;
  fromDate: string;
  toDate: string;
  fromTs: number;
  toTs: number;
  exportedAt: string;
  rows: CompactArchiveRow[];
}

export interface DeviceSyncManifest {
  version: 2;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  updatedAt: string;
  recentCutoffDate: string;
  files: Record<string, { hash: string; count: number; updatedAt: string }>;
}

export interface SyncTagRecord {
  name: string;
  color: string;
  isArchived: boolean;
}

export interface SyncRuleRecord {
  name: string;
  tagName: string;
  matchApp: string | null;
  matchTitle: string | null;
  matchUrl: string | null;
  priority: number;
  enabled: boolean;
}

export interface AiCorrectionRecord {
  wrongTag: string;
  correctTag: string;
  apps: string[];
  sampleTitles: string[];
  notes?: string | null;
  createdAt?: string;
}

export interface TagsRulesBundle {
  version: 1;
  updatedAt: string;
  tags: SyncTagRecord[];
  rules: SyncRuleRecord[];
  corrections?: AiCorrectionRecord[];
}

export interface SyncStatus {
  pcDeviceId: string;
  pcDeviceName: string;
  googleDriveConnected: boolean;
  googleDriveEmail: string | null;
  googleDriveClientId: string;
  googleDriveHasSecret: boolean;
  googleDriveAuthMode?: 'builtin-proxy' | 'custom-byok' | null;
  lastSyncAt: string | null;
  devices: DeviceInfo[];
}

export interface SyncResult {
  ok: boolean;
  uploadedDays: number;
  uploadedArchives?: number;
  downloadedDays: number;
  downloadedArchives?: number;
  skippedFiles?: number;
  failedFiles?: number;
  importedIntervals: number;
  devicesFound: number;
  syncedAt: string;
  error?: string;
}

export interface CloudBackupArchiveInfo {
  year: string;
  fileId: string;
  fileName: string;
  sizeBytes: number;
  modifiedTime: string | null;
  hasLocalData: boolean;
}

export interface CloudBackupDeviceInfo {
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  isCurrentPc: boolean;
  updatedAt: string | null;
  recentDays: string[];
  missingRecentDays: string[];
  recentSizeBytes: number;
  archives: CloudBackupArchiveInfo[];
  localActivityCount: number;
}

export interface CloudBackupCatalog {
  ok: boolean;
  checkedAt: string;
  hasTagsRules: boolean;
  tagsRulesUpdatedAt: string | null;
  tagsCount?: number;
  rulesCount?: number;
  devices: CloudBackupDeviceInfo[];
  hasMissingPcHistory: boolean;
  error?: string;
}

export interface CloudRestoreDeviceSelection {
  deviceId: string;
  includeRecentDays: boolean;
  recentDates?: string[];
  archiveYears: string[];
}

export interface CloudRestoreRequest {
  restoreTagsRules: boolean;
  mode: 'fill-missing' | 'overwrite';
  selections: CloudRestoreDeviceSelection[];
}

export interface CloudRestoreResult {
  ok: boolean;
  mode: 'fill-missing' | 'overwrite';
  tagsRestored: boolean;
  restoredDays: number;
  restoredArchives: number;
  skippedDays: number;
  skippedArchives: number;
  failedFiles: number;
  importedIntervals: number;
  backupCreatedPath?: string | null;
  restoredAt: string;
  error?: string;
}
