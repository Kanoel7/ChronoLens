import type { ChronoLensApi } from '../../electron/preload';
import type {
  ActivityInterval,
  DayTimelineData,
  HourlyProfileSlot,
  InsightsData,
  StatsData,
  TagDefinition,
} from '../../shared/types';

/**
 * Synthetic demo data bridge used ONLY when running outside Electron (e.g. ?demo=1 in a browser)
 * for UI previews and documentation screenshots. Contains zero personal data.
 */
export function installDemoMockIfNeeded(): void {
  if (typeof window === 'undefined' || window.chronolens) return;

  const demoTags: TagDefinition[] = [
    { id: 1, name: 'Deep Coding', color: '#818cf8', parentId: null, isArchived: false, createdAt: '2026-01-01' },
    { id: 2, name: 'Product Design', color: '#f472b6', parentId: null, isArchived: false, createdAt: '2026-01-01' },
    { id: 3, name: 'Research & Docs', color: '#38bdf8', parentId: null, isArchived: false, createdAt: '2026-01-01' },
    { id: 4, name: 'Team Sync', color: '#fbbf24', parentId: null, isArchived: false, createdAt: '2026-01-01' },
    { id: 5, name: 'Break & Rest', color: '#34d399', parentId: null, isArchived: false, createdAt: '2026-01-01' },
  ];

  const buildDay = (dateStr: string): DayTimelineData => {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dayStartTs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
    const dayEndTs = dayStartTs + 86_400_000;
    const at = (h: number, min = 0) => dayStartTs + (h * 60 + min) * 60_000;

    const tags: ActivityInterval[] = [
      { id: 1, track: 'tag', startTs: at(9, 10), endTs: at(11, 25), name: 'Deep Coding', detail: 'Timeline renderer & SQLite queries', processName: null, color: '#818cf8', tagId: 1, source: 'ai', aiConfidence: 0.94, isAiUnreviewed: true },
      { id: 2, track: 'tag', startTs: at(11, 30), endTs: at(12, 15), name: 'Team Sync', detail: 'Weekly architecture review', processName: null, color: '#fbbf24', tagId: 4, source: 'manual', aiConfidence: null, isAiUnreviewed: false },
      { id: 3, track: 'tag', startTs: at(13, 15), endTs: at(15, 40), name: 'Product Design', detail: 'Glassmorphism theme & chart UX', processName: null, color: '#f472b6', tagId: 2, source: 'ai', aiConfidence: 0.91, isAiUnreviewed: true },
      { id: 4, track: 'tag', startTs: at(16, 0), endTs: at(18, 20), name: 'Deep Coding', detail: 'AI auto-tagger & OAuth flow', processName: null, color: '#818cf8', tagId: 1, source: 'ai', aiConfidence: 0.96, isAiUnreviewed: true },
      { id: 5, track: 'tag', startTs: at(19, 30), endTs: at(21, 10), name: 'Research & Docs', detail: 'Reading systems papers & release notes', processName: null, color: '#38bdf8', tagId: 3, source: 'manual', aiConfidence: null, isAiUnreviewed: false },
      { id: 6, track: 'tag', startTs: at(21, 20), endTs: at(22, 45), name: 'Break & Rest', detail: 'Music & evening unwind', processName: null, color: '#34d399', tagId: 5, source: 'ai', aiConfidence: 0.89, isAiUnreviewed: true },
    ];

    const usage: ActivityInterval[] = [
      { id: 10, track: 'usage', startTs: at(9, 5), endTs: at(12, 20), name: 'Active', detail: null, processName: null, color: '#22c55e', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 11, track: 'usage', startTs: at(12, 20), endTs: at(13, 10), name: 'Away', detail: null, processName: null, color: '#52525b', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 12, track: 'usage', startTs: at(13, 10), endTs: at(18, 25), name: 'Active', detail: null, processName: null, color: '#22c55e', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 13, track: 'usage', startTs: at(18, 25), endTs: at(19, 25), name: 'Away', detail: null, processName: null, color: '#52525b', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 14, track: 'usage', startTs: at(19, 25), endTs: at(22, 50), name: 'Active', detail: null, processName: null, color: '#22c55e', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
    ];

    const apps: ActivityInterval[] = [
      { id: 20, track: 'app', startTs: at(9, 10), endTs: at(10, 35), name: 'VS Code', detail: 'TimelineView.tsx — ChronoLens', processName: 'Code.exe', color: '#38bdf8', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 21, track: 'app', startTs: at(10, 35), endTs: at(11, 25), name: 'Windows Terminal', detail: 'npm run build', processName: 'WindowsTerminal.exe', color: '#a78bfa', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 22, track: 'app', startTs: at(11, 30), endTs: at(12, 15), name: 'Slack', detail: 'Huddle — Engineering', processName: 'slack.exe', color: '#fbbf24', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 23, track: 'app', startTs: at(13, 15), endTs: at(15, 0), name: 'Figma', detail: 'ChronoLens Design System', processName: 'Figma.exe', color: '#f472b6', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 24, track: 'app', startTs: at(15, 0), endTs: at(15, 40), name: 'Google Chrome', detail: 'Tailwind CSS v4 Docs', processName: 'chrome.exe', color: '#fb923c', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 25, track: 'app', startTs: at(16, 0), endTs: at(18, 20), name: 'VS Code', detail: 'aiTagger.ts — ChronoLens', processName: 'Code.exe', color: '#38bdf8', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 26, track: 'app', startTs: at(19, 30), endTs: at(21, 10), name: 'Google Chrome', detail: 'GitHub — Pull Requests & Docs', processName: 'chrome.exe', color: '#fb923c', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 27, track: 'app', startTs: at(21, 20), endTs: at(22, 45), name: 'Spotify', detail: 'Ambient Focus Radio', processName: 'Spotify.exe', color: '#34d399', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
    ];

    const documents: ActivityInterval[] = [
      { id: 30, track: 'document', startTs: at(15, 0), endTs: at(15, 40), name: 'tailwindcss.com', detail: 'https://tailwindcss.com/docs', processName: 'chrome.exe', color: '#38bdf8', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 31, track: 'document', startTs: at(19, 30), endTs: at(20, 25), name: 'github.com', detail: 'https://github.com/trending', processName: 'chrome.exe', color: '#818cf8', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
      { id: 32, track: 'document', startTs: at(20, 25), endTs: at(21, 10), name: 'electronjs.org', detail: 'https://www.electronjs.org/docs', processName: 'chrome.exe', color: '#2dd4bf', tagId: null, source: 'tracker', aiConfidence: null, isAiUnreviewed: false },
    ];

    return {
      date: dateStr,
      dayStartTs,
      dayEndTs,
      usage,
      apps,
      documents,
      tags,
      totalActiveSec: 39_600,
      totalAwaySec: 6_600,
      totalTaggedSec: 36_300,
      contextSwitches: 42,
      topApps: [
        { name: 'VS Code', processName: 'Code.exe', color: '#38bdf8', durationSec: 13_500 },
        { name: 'Google Chrome', processName: 'chrome.exe', color: '#fb923c', durationSec: 8_400 },
        { name: 'Figma', processName: 'Figma.exe', color: '#f472b6', durationSec: 6_300 },
        { name: 'Spotify', processName: 'Spotify.exe', color: '#34d399', durationSec: 5_100 },
        { name: 'Windows Terminal', processName: 'WindowsTerminal.exe', color: '#a78bfa', durationSec: 3_000 },
        { name: 'Slack', processName: 'slack.exe', color: '#fbbf24', durationSec: 2_700 },
      ],
      topTags: [
        { tagId: 1, name: 'Deep Coding', color: '#818cf8', durationSec: 16_500, blockCount: 2, hasAiBlocks: true },
        { tagId: 2, name: 'Product Design', color: '#f472b6', durationSec: 8_700, blockCount: 1, hasAiBlocks: true },
        { tagId: 3, name: 'Research & Docs', color: '#38bdf8', durationSec: 6_000, blockCount: 1, hasAiBlocks: false },
        { tagId: 5, name: 'Break & Rest', color: '#34d399', durationSec: 5_100, blockCount: 1, hasAiBlocks: true },
        { tagId: 4, name: 'Team Sync', color: '#fbbf24', durationSec: 2_700, blockCount: 1, hasAiBlocks: false },
      ],
    };
  };

  const buildInsights = (rangeDays: number): InsightsData => {
    const hourlyProfile: HourlyProfileSlot[] = Array.from({ length: 24 }, (_, h) => {
      if (h < 8 || h > 23) {
        return { hour: h, dominantTag: null, dominantColor: null, dominantShare: 0, avgActiveMinutes: 2, breakdown: [] };
      }
      if (h >= 9 && h <= 11) {
        return {
          hour: h,
          dominantTag: 'Deep Coding',
          dominantColor: '#818cf8',
          dominantShare: 0.72,
          avgActiveMinutes: 52,
          breakdown: [
            { tagName: 'Deep Coding', color: '#818cf8', avgMinutes: 37, share: 0.72 },
            { tagName: 'Team Sync', color: '#fbbf24', avgMinutes: 10, share: 0.19 },
            { tagName: 'Research & Docs', color: '#38bdf8', avgMinutes: 5, share: 0.09 },
          ],
        };
      }
      if (h === 12) {
        return {
          hour: h,
          dominantTag: 'Team Sync',
          dominantColor: '#fbbf24',
          dominantShare: 0.56,
          avgActiveMinutes: 34,
          breakdown: [
            { tagName: 'Team Sync', color: '#fbbf24', avgMinutes: 19, share: 0.56 },
            { tagName: 'Break & Rest', color: '#34d399', avgMinutes: 15, share: 0.44 },
          ],
        };
      }
      if (h >= 13 && h <= 15) {
        return {
          hour: h,
          dominantTag: 'Product Design',
          dominantColor: '#f472b6',
          dominantShare: 0.64,
          avgActiveMinutes: 48,
          breakdown: [
            { tagName: 'Product Design', color: '#f472b6', avgMinutes: 31, share: 0.64 },
            { tagName: 'Deep Coding', color: '#818cf8', avgMinutes: 12, share: 0.25 },
            { tagName: 'Research & Docs', color: '#38bdf8', avgMinutes: 5, share: 0.11 },
          ],
        };
      }
      if (h >= 16 && h <= 18) {
        return {
          hour: h,
          dominantTag: 'Deep Coding',
          dominantColor: '#818cf8',
          dominantShare: 0.78,
          avgActiveMinutes: 54,
          breakdown: [
            { tagName: 'Deep Coding', color: '#818cf8', avgMinutes: 42, share: 0.78 },
            { tagName: 'Research & Docs', color: '#38bdf8', avgMinutes: 12, share: 0.22 },
          ],
        };
      }
      if (h >= 19 && h <= 20) {
        return {
          hour: h,
          dominantTag: 'Research & Docs',
          dominantColor: '#38bdf8',
          dominantShare: 0.62,
          avgActiveMinutes: 38,
          breakdown: [
            { tagName: 'Research & Docs', color: '#38bdf8', avgMinutes: 24, share: 0.62 },
            { tagName: 'Deep Coding', color: '#818cf8', avgMinutes: 14, share: 0.38 },
          ],
        };
      }
      return {
        hour: h,
        dominantTag: 'Break & Rest',
        dominantColor: '#34d399',
        dominantShare: 0.74,
        avgActiveMinutes: 28,
        breakdown: [
          { tagName: 'Break & Rest', color: '#34d399', avgMinutes: 21, share: 0.74 },
          { tagName: 'Research & Docs', color: '#38bdf8', avgMinutes: 7, share: 0.26 },
        ],
      };
    });

    const dailyTrends = Array.from({ length: 24 }, (_, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      activeHours: Number((6.2 + Math.sin(i * 0.6) * 2.1 + (i % 3) * 0.4).toFixed(1)),
      taggedHours: Number((5.8 + Math.sin(i * 0.6) * 1.9).toFixed(1)),
      deepWorkHours: Number((3.4 + Math.cos(i * 0.5) * 1.3).toFixed(1)),
      switchesPerHour: 14.2,
      topTag: i % 3 === 0 ? 'Product Design' : 'Deep Coding',
      topTagColor: i % 3 === 0 ? '#f472b6' : '#818cf8',
    }));

    return {
      rangeDays,
      source: 'tag',
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      totalActiveHours: 248.4,
      avgDailyActiveHours: 8.3,
      avgDeepWorkHours: 4.4,
      avgSwitchesPerHour: 14.2,
      peakFocusHour: 16,
      hourlyProfile,
      dailyTrends,
      tagDistribution: [
        { tagId: 1, name: 'Deep Coding', color: '#818cf8', durationSec: 380_000, blockCount: 64, hasAiBlocks: false },
        { tagId: 2, name: 'Product Design', color: '#f472b6', durationSec: 195_000, blockCount: 38, hasAiBlocks: false },
        { tagId: 3, name: 'Research & Docs', color: '#38bdf8', durationSec: 142_000, blockCount: 31, hasAiBlocks: false },
        { tagId: 5, name: 'Break & Rest', color: '#34d399', durationSec: 98_000, blockCount: 28, hasAiBlocks: false },
        { tagId: 4, name: 'Team Sync', color: '#fbbf24', durationSec: 74_000, blockCount: 22, hasAiBlocks: false },
      ],
      topApps: [],
    };
  };

  const buildStats = (): StatsData => ({
    fromDate: '2026-01-01',
    toDate: '2026-12-01',
    groupBy: 'month',
    buckets: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'],
    bucketLabels: ['Jan 26', 'Feb 26', 'Mar 26', 'Apr 26', 'May 26', 'Jun 26', 'Jul 26', 'Aug 26', 'Sep 26', 'Oct 26', 'Nov 26', 'Dec 26'],
    totalTaggedHours: 1420.5,
    series: [
      { tagName: 'Deep Coding', color: '#818cf8', totalHours: 642.4, values: [42, 48, 56, 52, 61, 58, 49, 55, 64, 68, 59, 30] },
      { tagName: 'Product Design', color: '#f472b6', totalHours: 318.2, values: [18, 24, 29, 34, 28, 31, 25, 22, 29, 33, 30, 15] },
      { tagName: 'Research & Docs', color: '#38bdf8', totalHours: 234.6, values: [22, 19, 17, 21, 24, 18, 26, 20, 19, 17, 21, 11] },
      { tagName: 'Break & Rest', color: '#34d399', totalHours: 132.8, values: [11, 10, 12, 9, 11, 13, 14, 12, 10, 11, 12, 8] },
      { tagName: 'Team Sync', color: '#fbbf24', totalHours: 92.5, values: [8, 9, 7, 8, 9, 7, 6, 8, 9, 8, 8, 5] },
    ],
  });

  const noop = async () => {};
  window.chronolens = {
    windowMinimize: noop,
    windowMaximize: noop,
    windowClose: noop,
    appQuit: noop,
    getDayTimeline: async (d) => buildDay(d),
    getInsights: async (days) => buildInsights(days),
    getTagStatistics: async () => buildStats(),
    searchActivities: async () => ({ items: [], total: 0, totalDurationSec: 0 }),
    exportData: async () => ({ ok: true }),
    listTags: async () => demoTags,
    createTag: async (i) => ({ id: 99, name: i.name, color: i.color || '#818cf8', parentId: null, isArchived: false, createdAt: '' }),
    updateTag: async () => null,
    deleteTag: noop,
    createTagBlock: async (i) => ({ id: 99, track: 'tag', startTs: i.startTs, endTs: i.endTs, name: i.tagName, detail: i.notes ?? null, processName: null, color: '#818cf8', tagId: 1, source: 'manual', aiConfidence: null, isAiUnreviewed: false }),
    updateTagBlock: noop,
    deleteActivity: noop,
    confirmDayAiTags: async () => 0,
    discardDayAiTags: async () => 0,
    confirmRangeAiTags: async () => 0,
    discardRangeAiTags: async () => 0,
    listTagRules: async () => [],
    saveTagRule: async (r) => ({ ...r, id: 1 }),
    deleteTagRule: noop,
    getSettings: async () => ({
      dataDir: 'C:\\Users\\Demo\\AppData\\Local\\ChronoLens',
      dbPath: 'C:\\Users\\Demo\\AppData\\Local\\ChronoLens\\chronolens.db',
      dbSizeBytes: 48_200_000,
      backupDir: 'C:\\Users\\Demo\\AppData\\Local\\ChronoLens\\backups',
      backupEnabled: true,
      backupIntervalDays: 7,
      backupRetentionCount: 8,
      lastBackupAt: '2026-12-07T20:00:00Z',
      awayThresholdMinutes: 5,
      awayDialogEnabled: true,
      awayDialogMinMinutes: 20,
      autostartEnabled: true,
      globalHotkey: 'CommandOrControl+Alt+T',
      screenshotsEnabled: false,
      screenshotIntervalSec: 300,
      screenshotRetentionDays: 14,
      screenshotDir: '',
      aiModel: 'gpt-6.2-sol',
      aiReasoningEffort: 'low',
      recapModel: 'gpt-6.2-sol',
      recapReasoningEffort: 'medium',
      recapLanguage: 'English',
      aiAutoTagEnabled: true,
      aiAutoTagTime: '23:30',
      aiAllowNewTags: false,
      aiMode: 'chatgpt-oauth',
      aiApiBaseUrl: 'https://api.openai.com/v1',
      aiHasApiKey: false,
      manicTimeDbPath: '',
    }),
    updateSettings: async () => window.chronolens.getSettings(),
    pickFolder: async () => null,
    pickFile: async () => null,
    moveDataDir: async () => ({ ok: true }),
    listBackups: async () => [],
    createBackup: async () => ({ ok: true }),
    restoreBackup: async () => ({ ok: true }),
    importManicTime: async () => ({ ok: true, tagsImported: 0, usageImported: 0, appsImported: 0, documentsImported: 0, skippedDuplicates: 0, durationMs: 0 }),
    onManicTimeProgress: () => () => {},
    getAiAuthStatus: async () => ({ connected: true, mode: 'chatgpt-oauth', email: 'demo@chronolens.app', accountId: null, planType: 'plus', expiresAt: null, hasCodexCliAuth: false }),
    listAiModels: async () => ({
      ok: true,
      live: true,
      models: [
        { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', defaultReasoningLevel: 'low', reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', defaultReasoningLevel: 'medium', reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
      ],
    }),
    connectChatGpt: async () => ({ ok: true }),
    importCodexCliAuth: async () => ({ ok: true }),
    disconnectAi: async () => ({ connected: false, mode: 'none', email: null, accountId: null, planType: null, expiresAt: null, hasCodexCliAuth: false }),
    runAiAutoTagDay: async (date) => ({ ok: true, date, blocksCreated: 4, modelUsed: 'gpt-6.2-sol' }),
    runAiAutoTagRange: async () => ({ ok: true, totalDays: 0, taggedDays: 0, skippedDays: 0, failedDays: 0, totalBlocksCreated: 0, cancelled: false, items: [] }),
    cancelAiBatch: noop,
    onAiBatchProgress: () => () => {},
    generatePeriodRecap: async (req) => ({
      ok: true,
      fromDate: req.fromDate,
      toDate: req.toDate,
      language: req.language,
      modelUsed: req.model,
      granularity: 'month',
      estimatedInputTokens: 910,
      headline: 'A Year of Deep Engineering & Focused Craft',
      overview: 'Across the year, Deep Coding anchored your mornings and late afternoons while Product Design shaped your midday blocks.',
      chapters: [
        { period: 'Jan – Apr', title: 'Core Architecture & Foundations', summary: 'Built the core desktop shell, native Windows tracking pipeline, and resilient SQLite schema.' },
        { period: 'May – Aug', title: 'Visual Polish & Analytics', summary: 'Shifted focus toward glassmorphic timeline ergonomics, multi-tag line statistics, and hourly rhythm insights.' },
        { period: 'Sep – Dec', title: 'AI Automation & Release', summary: 'Integrated ChatGPT subscription OAuth, non-overlapping semantic auto-tagging, and token-efficient period recaps.' },
      ],
      highlights: [
        'Peak deep-work consistency between 09:00–11:30 and 16:00–18:30.',
        'Context switching stayed low at 14.2 switches/hr across deep coding sessions.',
      ],
    }),
    getTrackerStatus: async () => ({
      running: true,
      paused: false,
      currentApp: 'VS Code',
      currentTitle: 'ChronoLens',
      currentUrl: null,
      isAway: false,
      idleSeconds: 0,
      lastTickAt: Date.now(),
    }),
    setTrackerPaused: async () => window.chronolens.getTrackerStatus(),
    onTrackerStatus: () => () => {},
    onAwayReturn: () => () => {},
    ackAwayReturn: noop,
    rendererReady: noop,
    setKeepAlive: noop,
    onQuickTagHotkey: () => () => {},
    checkForUpdates: async () => ({
      ok: true,
      currentVersion: '1.0.0',
      latestVersion: '1.0.0',
      updateAvailable: false,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: 'https://github.com/Kanoel7/ChronoLens/releases',
      publishedAt: null,
      installerUrl: null,
      canSelfUpdateViaGit: true,
      checkedAt: new Date().toISOString(),
    }),
    getLastUpdateCheck: async () => null,
    applyUpdate: async () => ({ ok: true }),
    openReleasePage: noop,
    onUpdateAvailable: () => () => {},
    onUpdateProgress: () => () => {},
    getSyncStatus: async () => ({
      pcDeviceId: 'pc-local',
      pcDeviceName: 'Windows PC',
      googleDriveConnected: false,
      googleDriveEmail: null,
      googleDriveClientId: '',
      googleDriveHasSecret: false,
      lastSyncAt: null,
      devices: [{ id: 'pc-local', name: 'Windows PC', platform: 'windows', lastSyncAt: new Date().toISOString() }],
    }),
    updateSyncConfig: async () => window.chronolens.getSyncStatus(),
    connectGoogleDrive: async () => ({ ok: false, error: 'Demo mode' }),
    disconnectGoogleDrive: async () => window.chronolens.getSyncStatus(),
    runGoogleDriveSync: async () => ({
      ok: true,
      uploadedDays: 0,
      downloadedDays: 0,
      importedIntervals: 0,
      devicesFound: 1,
      syncedAt: new Date().toISOString(),
    }),
    inspectCloudBackup: async () => ({
      ok: false,
      checkedAt: new Date().toISOString(),
      hasTagsRules: false,
      tagsRulesUpdatedAt: null,
      devices: [],
      hasMissingPcHistory: false,
      error: 'Demo mode',
    }),
    restoreFromCloud: async (req) => ({
      ok: false,
      mode: req.mode,
      tagsRestored: false,
      restoredDays: 0,
      restoredArchives: 0,
      skippedDays: 0,
      skippedArchives: 0,
      failedFiles: 0,
      importedIntervals: 0,
      restoredAt: new Date().toISOString(),
      error: 'Demo mode',
    }),
    openGoogleConsole: noop,
    onSyncUpdated: () => () => {},
  } as ChronoLensApi;
}
