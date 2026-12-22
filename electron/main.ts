import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  session,
  shell,
  Tray,
} from 'electron';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  AnalyticsSource,
  AppSettings,
  AwayReturnEvent,
  BatchAiTagRequest,
  CloudRestoreRequest,
  DeviceFilter,
  PeriodRecapRequest,
  SearchQuery,
  StatsQuery,
  TagRule,
  TrackerStatus,
} from '../shared/types';
import { ChronoDatabase, formatLocalDate } from './db/database';
import { AiTaggerService } from './services/aiTagger';
import { BackupService } from './services/backupService';
import { exportActivities } from './services/exportService';
import { importFromManicTime } from './services/manictimeImporter';
import { OpenAIAuthService } from './services/openaiAuth';
import { createSecretCodec } from './services/secretCodec';
import { SyncService } from './services/syncService';
import { resolveTrackerExePath, TrackerManager } from './services/trackerManager';
import { UpdateService } from './services/updateService';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

/**
 * The window exists only while it is used: after this long in the tray its renderer is destroyed,
 * leaving just the tracker and this process. Short hides keep the window (and its state) warm.
 */
const HIDDEN_WINDOW_TTL_MS = 60_000;
const RELEASES_URL = 'https://github.com/Kanoel7/ChronoLens/releases';

let unloadTimer: NodeJS.Timeout | null = null;
let rendererReady = false;
let keepWindowAlive = false; // the UI holds an unsaved draft or running job
let activeUiRequests = 0; // IPC calls still in flight (AI batch, import, update, sign-in, ...)
let pendingQuickTag = false;
let pendingAway: AwayReturnEvent | null = null;
let lastSentTrackerKey = '';

app.setName('ChronoLens');
app.setAppUserModelId('com.chronolens.app');

let chronoDb: ChronoDatabase;
let backupService: BackupService;
let authService: OpenAIAuthService;
let aiTagger: AiTaggerService;
let trackerManager: TrackerManager;
let updateService: UpdateService;
let syncService: SyncService;

const distIndex = path.join(__dirname, '..', '..', 'dist', 'index.html');
const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
const isDev = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL || process.env.NODE_ENV === 'development');

function resolveAssetPath(filename: string): string | null {
  const appRoot = path.resolve(__dirname, '..', '..');
  const candidates = [
    path.join(process.resourcesPath || '', 'assets', filename),
    path.join(appRoot, 'assets', filename),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function createTrayIcon(): Electron.NativeImage {
  const png = resolveAssetPath('tray-icon.png');
  const ico = resolveAssetPath('chronolens.ico');
  for (const p of [png, ico]) {
    if (p) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
    }
  }
  return nativeImage.createEmpty();
}

function createWindowIcon(): Electron.NativeImage | string {
  const icoPath = resolveAssetPath('chronolens.ico');
  if (icoPath) return icoPath;
  return createTrayIcon();
}

function sendToWindow(channel: string, payload?: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && rendererReady) {
    mainWindow.webContents.send(channel, payload);
  }
}

/** The UI shows only these fields, so ticks that change nothing visible are not sent. */
function sendTrackerStatus(status: TrackerStatus, force = false): void {
  if (!mainWindow?.isVisible() || mainWindow.isMinimized()) return;
  const key = JSON.stringify([status.running, status.paused, status.isAway, status.currentApp]);
  if (!force && key === lastSentTrackerKey) return;
  lastSentTrackerKey = key;
  sendToWindow('tracker:status', status);
}

/** Delivers events that happened while the window was closed or still loading. */
function deliverPendingEvents(): void {
  if (!rendererReady) return;
  sendTrackerStatus(trackerManager.getStatus(), true);
  if (pendingAway) sendToWindow('tracker:awayReturn', pendingAway);
  if (pendingQuickTag) {
    pendingQuickTag = false;
    sendToWindow('hotkey:quickTag');
  }
}

function cancelUnload(): void {
  if (unloadTimer) clearTimeout(unloadTimer);
  unloadTimer = null;
}

function scheduleUnload(): void {
  cancelUnload();
  unloadTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isVisible()) return;
    if (keepWindowAlive || activeUiRequests > 0) {
      scheduleUnload();
      return;
    }
    mainWindow.destroy();
  }, HIDDEN_WINDOW_TTL_MS);
}

function isAppUrl(url: string): boolean {
  if (url.split(/[?#]/)[0] === pathToFileURL(distIndex).href) return true;
  return !app.isPackaged && url.startsWith(devUrl);
}

function createWindow(): void {
  chronoDb.setUiActive(true);
  rendererReady = false;
  keepWindowAlive = false;
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    frame: false,
    transparent: false,
    backgroundColor: '#09090d',
    backgroundMaterial: 'mica',
    titleBarStyle: 'hidden',
    show: false,
    icon: createWindowIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow = win;

  win.once('ready-to-show', () => win.show());

  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('hide', scheduleUnload);
  win.on('show', () => {
    cancelUnload();
    deliverPendingEvents();
  });
  win.on('restore', deliverPendingEvents);
  win.on('closed', () => {
    cancelUnload();
    if (mainWindow !== win) return;
    mainWindow = null;
    rendererReady = false;
    keepWindowAlive = false;
    if (!isQuitting) chronoDb.setUiActive(false);
  });

  // The UI is a local page: it never navigates away or opens windows
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => {
    if (!isAppUrl(e.url)) e.preventDefault();
  });
  win.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) rendererReady = false;
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    console.warn('[Window] Renderer gone:', details.reason);
    const wasVisible = win.isVisible();
    win.destroy();
    if (wasVisible && !isQuitting) createWindow();
  });

  if (isDev || !fs.existsSync(distIndex)) {
    win.loadURL(devUrl).catch(() => {
      if (!win.isDestroyed() && fs.existsSync(distIndex)) void win.loadFile(distIndex);
    });
  } else {
    void win.loadFile(distIndex).catch(() => {});
  }
}

function showMainWindow(): void {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openQuickTag(): void {
  pendingQuickTag = true;
  if (mainWindow?.isVisible() && !mainWindow.isMinimized()) deliverPendingEvents();
  showMainWindow();
}

function setupTray(): void {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('ChronoLens — Time Intelligence');
  tray.on('double-click', () => showMainWindow());
  refreshTrayMenu();
}

function refreshTrayMenu(): void {
  if (!tray) return;
  const paused = trackerManager?.getStatus().paused ?? false;
  const menu = Menu.buildFromTemplate([
    { label: 'Open ChronoLens', click: () => showMainWindow() },
    {
      label: 'Quick Tag Now',
      click: () => openQuickTag(),
    },
    { type: 'separator' },
    {
      label: paused ? 'Resume Tracking' : 'Pause Tracking',
      click: () => {
        trackerManager.setPaused(!paused);
        refreshTrayMenu();
      },
    },
    {
      label: 'Run AI Auto-Tagger (Today)',
      click: () => {
        aiTagger.autoTagDay(formatLocalDate(Date.now())).catch(() => {});
      },
    },
    {
      label: 'Backup Database Now',
      click: () => {
        void backupService.createBackup('manual').then((res) => {
          tray?.displayBalloon({
            title: 'ChronoLens',
            content: res.ok ? 'Database backup created and verified.' : `Backup failed: ${res.error}`,
          });
        });
      },
    },
    { type: 'separator' },
    {
      label: 'Quit ChronoLens',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function registerGlobalHotkey(): void {
  globalShortcut.unregisterAll();
  const settings = chronoDb.getAppSettings();
  if (!settings.globalHotkey) return;
  try {
    globalShortcut.register(settings.globalHotkey, () => openQuickTag());
  } catch {
    // ignore invalid or busy hotkey
  }
}

function syncAutostart(): void {
  // An isolated profile (tests, side-by-side runs) must not take over the user's startup entry
  if (app.commandLine.hasSwitch('user-data-dir')) return;
  const settings = chronoDb.getAppSettings();
  const appRoot = path.resolve(__dirname, '..', '..');
  try {
    app.setLoginItemSettings({
      openAtLogin: settings.autostartEnabled,
      path: process.execPath,
      args: app.isPackaged ? ['--minimized'] : [appRoot, '--minimized'],
    });
  } catch {
    // ignore if OS blocks it
  }
}

/** ipcMain.handle that only serves our own page and tracks in-flight calls. */
function handle(
  channel: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  listener: (e: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown
): void {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!e.senderFrame || e.senderFrame.parent || !isAppUrl(e.senderFrame.url)) {
      throw new Error(`Blocked IPC call from an unexpected page: ${channel}`);
    }
    activeUiRequests++;
    try {
      return await listener(e, ...args);
    } finally {
      activeUiRequests--;
    }
  });
}

function registerIpcHandlers(): void {
  handle('renderer:ready', () => {
    rendererReady = true;
    deliverPendingEvents();
  });
  handle('window:setKeepAlive', (_e, keep: boolean) => {
    keepWindowAlive = Boolean(keep);
  });
  handle('tracker:ackAway', () => {
    pendingAway = null;
  });
  handle('window:minimize', () => mainWindow?.minimize());
  handle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  handle('window:close', () => mainWindow?.hide());
  handle('app:quit', () => {
    isQuitting = true;
    app.quit();
  });

  // Timeline, Insights & Statistics
  handle('timeline:getDay', (_e, dateStr: string, deviceFilter?: DeviceFilter) =>
    chronoDb.getDayTimeline(dateStr, deviceFilter ?? 'all')
  );
  handle('insights:get', (_e, rangeDays: number, source?: AnalyticsSource, deviceFilter?: DeviceFilter) =>
    chronoDb.getInsights(rangeDays, source ?? 'tag', deviceFilter ?? 'all')
  );
  handle('stats:getTags', (_e, q: StatsQuery) => chronoDb.getTagStatistics(q));
  handle('search:query', (_e, q: SearchQuery) => chronoDb.searchActivities(q));

  // Export CSV / JSON
  handle('export:data', async (_e, opts: { format: 'csv' | 'json'; query: SearchQuery }) => {
    try {
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Export ChronoLens Data',
        defaultPath: `chronolens-export-${formatLocalDate(Date.now())}.${opts.format}`,
        filters: [
          opts.format === 'csv'
            ? { name: 'CSV Spreadsheet', extensions: ['csv'] }
            : { name: 'JSON File', extensions: ['json'] },
        ],
      });
      if (canceled || !filePath) return { ok: false, error: 'Export cancelled' };

      await exportActivities(chronoDb, opts.query, opts.format === 'json' ? 'json' : 'csv', filePath);
      return { ok: true, path: filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // Tags & Tag Blocks
  handle('tags:list', () => chronoDb.listTags());
  handle('tags:create', (_e, input: { name: string; color?: string; parentId?: number | null }) =>
    chronoDb.ensureTag(input.name, input.color, input.parentId ?? null)
  );
  handle('tags:update', (_e, id: number, patch) => chronoDb.updateTag(id, patch));
  handle('tags:delete', (_e, id: number) => chronoDb.deleteTag(id));

  handle('tagBlocks:create', (_e, input) => chronoDb.createTagBlock(input));
  handle('tagBlocks:update', (_e, id: number, patch) => chronoDb.updateTagBlock(id, patch));
  handle('activities:delete', (_e, id: number) => chronoDb.deleteActivity(id));
  handle('tagBlocks:confirmDayAi', (_e, dateStr: string) => chronoDb.confirmAllAiTagsForDay(dateStr));
  handle('tagBlocks:discardDayAi', (_e, dateStr: string) => chronoDb.discardUnreviewedAiTagsForDay(dateStr));
  handle('tagBlocks:confirmRangeAi', (_e, fromDate: string, toDate: string) =>
    chronoDb.confirmAiTagsInRange(fromDate, toDate)
  );
  handle('tagBlocks:discardRangeAi', (_e, fromDate: string, toDate: string) =>
    chronoDb.discardUnreviewedAiTagsInRange(fromDate, toDate)
  );

  // Tag Rules
  handle('rules:list', () => chronoDb.listTagRules());
  handle('rules:save', (_e, rule: Omit<TagRule, 'id'> & { id?: number }) => chronoDb.saveTagRule(rule));
  handle('rules:delete', (_e, id: number) => chronoDb.deleteTagRule(id));

  // Settings & Data Dir
  handle('settings:get', () => chronoDb.getAppSettings());
  handle('settings:update', (_e, patch: Partial<AppSettings> & { aiApiKey?: string }) => {
    const updated = chronoDb.updateAppSettings(patch);
    trackerManager.pushConfig();
    if (patch.globalHotkey !== undefined) registerGlobalHotkey();
    if (patch.autostartEnabled !== undefined) syncAutostart();
    return updated;
  });
  handle('dialog:pickFolder', async (_e, defaultPath?: string) => {
    const res = await dialog.showOpenDialog({
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0] || null;
  });
  handle('dialog:pickFile', async (_e, defaultPath?: string) => {
    const res = await dialog.showOpenDialog({
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] }],
    });
    return res.canceled ? null : res.filePaths[0] || null;
  });
  handle('settings:moveDataDir', (_e, newDir: string) => chronoDb.moveDataDir(newDir));

  // Backups
  handle('backups:list', () => backupService.listBackups());
  handle('backups:create', () => backupService.createBackup('manual'));
  handle('backups:restore', (_e, backupPath: string) => backupService.restoreBackup(backupPath));

  // ManicTime Importer
  handle('manictime:import', async (_e, dbPath?: string) => {
    const targetPath = dbPath || chronoDb.getAppSettings().manicTimeDbPath;
    return importFromManicTime(chronoDb, targetPath, (progress) => {
      sendToWindow('manictime:progress', progress);
    });
  });

  // OpenAI / ChatGPT OAuth & AI Auto-Tagger
  handle('ai:authStatus', () => authService.getStatus());
  handle('ai:listModels', () => authService.listAvailableModels());
  handle('ai:connectChatGpt', () => authService.connectInBrowser());
  handle('ai:importCodexCli', () => authService.importFromCodexCli());
  handle('ai:disconnect', () => {
    authService.disconnect();
    return authService.getStatus();
  });
  handle('ai:autoTagDay', (_e, dateStr: string) => aiTagger.autoTagDay(dateStr));
  handle('ai:autoTagRange', (_e, req: BatchAiTagRequest) =>
    aiTagger.autoTagRange(req, (progress) => {
      sendToWindow('ai:batchProgress', progress);
    })
  );
  handle('ai:cancelBatch', () => {
    aiTagger.cancelBatch();
  });
  handle('ai:generateRecap', (_e, req: PeriodRecapRequest) => aiTagger.generatePeriodRecap(req));

  // Tracker
  handle('tracker:status', () => trackerManager.getStatus());
  handle('tracker:setPaused', (_e, paused: boolean) => {
    trackerManager.setPaused(paused);
    refreshTrayMenu();
    return trackerManager.getStatus();
  });

  // Multi-Device Sync (Google Drive)
  handle('sync:getStatus', () => syncService.getStatus());
  handle(
    'sync:updateConfig',
    (_e, patch: { googleDriveClientId?: string; googleDriveClientSecret?: string; pcDeviceName?: string }) =>
      syncService.updateConfig(patch)
  );
  handle('sync:connectGoogleDrive', (_e, clientId?: string, clientSecret?: string) =>
    syncService.connectGoogleDrive(clientId, clientSecret)
  );
  handle('sync:disconnectGoogleDrive', () => syncService.disconnectGoogleDrive());
  handle('sync:runGoogleDrive', () => syncService.syncGoogleDrive());
  handle('sync:inspectCloudBackup', () => syncService.inspectCloudBackup());
  handle('sync:restoreFromCloud', (_e, req: CloudRestoreRequest) =>
    syncService.restoreFromGoogleDrive(req)
  );
  handle('sync:openGoogleConsole', async () => {
    await shell.openExternal('https://console.cloud.google.com/apis/credentials');
  });

  // Auto-Updater (GitHub Releases)
  handle('updates:check', () => updateService.checkForUpdates());
  handle('updates:getLast', () => updateService.getLastResult());
  handle('updates:apply', () =>
    updateService.applyUpdate((progress) => {
      sendToWindow('updates:progress', progress);
    })
  );
  handle('updates:openReleasePage', async (_e, url?: string) => {
    await shell.openExternal(url?.startsWith(`${RELEASES_URL}/`) ? url : RELEASES_URL);
  });
}

// Single-instance lock
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  // Closing the window leaves the tracker running in the tray
  app.on('window-all-closed', () => {});

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
      cb(permission === 'clipboard-sanitized-write')
    );

    chronoDb = new ChronoDatabase();
    const secretCodec = createSecretCodec();
    if (secretCodec) chronoDb.setSecretCodec(secretCodec);
    backupService = new BackupService(chronoDb);
    authService = new OpenAIAuthService(chronoDb);
    aiTagger = new AiTaggerService(chronoDb, authService);
    syncService = new SyncService(
      chronoDb,
      () => {
        sendToWindow('sync:updated', syncService.getStatus());
      },
      async () => {
        const res = await backupService.createBackup('pre-restore');
        return res.ok ? res.backup?.path ?? null : null;
      }
    );

    const appRoot = path.resolve(__dirname, '..', '..');
    updateService = new UpdateService(
      appRoot,
      backupService,
      (res) => {
        sendToWindow('updates:available', res);
      },
      () => {
        trackerManager?.stop();
      },
      () => {
        trackerManager?.start();
      }
    );
    trackerManager = new TrackerManager(
      chronoDb,
      resolveTrackerExePath(appRoot),
      (awayEvt) => {
        pendingAway = awayEvt;
        if (mainWindow?.isVisible() && !mainWindow.isMinimized()) deliverPendingEvents();
        showMainWindow();
      },
      (status) => sendTrackerStatus(status)
    );

    registerIpcHandlers();
    // Launched with Windows: stay in the tray without paying for a window nobody looks at
    if (!process.argv.includes('--minimized')) createWindow();
    setupTray();
    registerGlobalHotkey();
    syncAutostart();

    trackerManager.start();
    backupService.startScheduler();
    aiTagger.startScheduler();
    updateService.startScheduler();
    syncService.start();
    powerMonitor.on('suspend', () => chronoDb.flushOpenIntervals());
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    trackerManager?.stop();
    backupService?.stopScheduler();
    aiTagger?.stopScheduler();
    updateService?.stopScheduler();
    syncService?.stop();
    chronoDb?.close();
  });
}
