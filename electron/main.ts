import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
} from 'electron';
import fs from 'fs';
import path from 'path';
import { AnalyticsSource, AppSettings, BatchAiTagRequest, PeriodRecapRequest, SearchQuery, StatsQuery, TagRule } from '../shared/types';
import { ChronoDatabase, formatLocalDate } from './db/database';
import { AiTaggerService } from './services/aiTagger';
import { BackupService } from './services/backupService';
import { importFromManicTime } from './services/manictimeImporter';
import { OpenAIAuthService } from './services/openaiAuth';
import { resolveTrackerExePath, TrackerManager } from './services/trackerManager';
import { UpdateService } from './services/updateService';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

app.setName('ChronoLens');
app.setAppUserModelId('com.chronolens.app');

let chronoDb: ChronoDatabase;
let backupService: BackupService;
let authService: OpenAIAuthService;
let aiTagger: AiTaggerService;
let trackerManager: TrackerManager;
let updateService: UpdateService;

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

function createWindow(): void {
  mainWindow = new BrowserWindow({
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
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (!process.argv.includes('--minimized')) {
      mainWindow?.show();
    }
  });

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
  const distIndex = path.join(__dirname, '..', '..', 'dist', 'index.html');

  if (isDev || !fs.existsSync(distIndex)) {
    mainWindow.loadURL(devUrl).catch(() => {
      if (fs.existsSync(distIndex)) {
        mainWindow?.loadFile(distIndex);
      }
    });
  } else {
    mainWindow.loadFile(distIndex);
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
      click: () => {
        showMainWindow();
        mainWindow?.webContents.send('hotkey:quickTag');
      },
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
        backupService.createBackup('manual');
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
    globalShortcut.register(settings.globalHotkey, () => {
      showMainWindow();
      mainWindow?.webContents.send('hotkey:quickTag');
    });
  } catch {
    // ignore invalid or busy hotkey
  }
}

function syncAutostart(): void {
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

function registerIpcHandlers(): void {
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('window:close', () => mainWindow?.hide());
  ipcMain.handle('app:quit', () => {
    isQuitting = true;
    app.quit();
  });

  // Timeline, Insights & Statistics
  ipcMain.handle('timeline:getDay', (_e, dateStr: string) => chronoDb.getDayTimeline(dateStr));
  ipcMain.handle('insights:get', (_e, rangeDays: number, source?: AnalyticsSource) =>
    chronoDb.getInsights(rangeDays, source ?? 'tag')
  );
  ipcMain.handle('stats:getTags', (_e, q: StatsQuery) => chronoDb.getTagStatistics(q));
  ipcMain.handle('search:query', (_e, q: SearchQuery) => chronoDb.searchActivities(q));

  // Export CSV / JSON
  ipcMain.handle('export:data', async (_e, opts: { format: 'csv' | 'json'; query: SearchQuery }) => {
    try {
      const res = chronoDb.searchActivities({ ...opts.query, limit: 50000, offset: 0 });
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

      if (opts.format === 'json') {
        fs.writeFileSync(filePath, JSON.stringify(res.items, null, 2), 'utf-8');
      } else {
        const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const header = 'Track,Start,End,DurationSeconds,Name,Detail,Process,Source';
        const rows = res.items.map((it) =>
          [
            esc(it.track),
            esc(new Date(it.startTs).toISOString()),
            esc(new Date(it.endTs).toISOString()),
            Math.round((it.endTs - it.startTs) / 1000),
            esc(it.name),
            esc(it.detail),
            esc(it.processName),
            esc(it.source),
          ].join(',')
        );
        fs.writeFileSync(filePath, [header, ...rows].join('\n'), 'utf-8');
      }
      return { ok: true, path: filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // Tags & Tag Blocks
  ipcMain.handle('tags:list', () => chronoDb.listTags());
  ipcMain.handle('tags:create', (_e, input: { name: string; color?: string; parentId?: number | null }) =>
    chronoDb.ensureTag(input.name, input.color, input.parentId ?? null)
  );
  ipcMain.handle('tags:update', (_e, id: number, patch) => chronoDb.updateTag(id, patch));
  ipcMain.handle('tags:delete', (_e, id: number) => chronoDb.deleteTag(id));

  ipcMain.handle('tagBlocks:create', (_e, input) => chronoDb.createTagBlock(input));
  ipcMain.handle('tagBlocks:update', (_e, id: number, patch) => chronoDb.updateTagBlock(id, patch));
  ipcMain.handle('activities:delete', (_e, id: number) => chronoDb.deleteActivity(id));
  ipcMain.handle('tagBlocks:confirmDayAi', (_e, dateStr: string) => chronoDb.confirmAllAiTagsForDay(dateStr));
  ipcMain.handle('tagBlocks:discardDayAi', (_e, dateStr: string) => chronoDb.discardUnreviewedAiTagsForDay(dateStr));
  ipcMain.handle('tagBlocks:confirmRangeAi', (_e, fromDate: string, toDate: string) =>
    chronoDb.confirmAiTagsInRange(fromDate, toDate)
  );
  ipcMain.handle('tagBlocks:discardRangeAi', (_e, fromDate: string, toDate: string) =>
    chronoDb.discardUnreviewedAiTagsInRange(fromDate, toDate)
  );

  // Tag Rules
  ipcMain.handle('rules:list', () => chronoDb.listTagRules());
  ipcMain.handle('rules:save', (_e, rule: Omit<TagRule, 'id'> & { id?: number }) => chronoDb.saveTagRule(rule));
  ipcMain.handle('rules:delete', (_e, id: number) => chronoDb.deleteTagRule(id));

  // Settings & Data Dir
  ipcMain.handle('settings:get', () => chronoDb.getAppSettings());
  ipcMain.handle('settings:update', (_e, patch: Partial<AppSettings> & { aiApiKey?: string }) => {
    const updated = chronoDb.updateAppSettings(patch);
    trackerManager.pushConfig();
    if (patch.globalHotkey !== undefined) registerGlobalHotkey();
    if (patch.autostartEnabled !== undefined) syncAutostart();
    return updated;
  });
  ipcMain.handle('dialog:pickFolder', async (_e, defaultPath?: string) => {
    const res = await dialog.showOpenDialog({
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0] || null;
  });
  ipcMain.handle('dialog:pickFile', async (_e, defaultPath?: string) => {
    const res = await dialog.showOpenDialog({
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] }],
    });
    return res.canceled ? null : res.filePaths[0] || null;
  });
  ipcMain.handle('settings:moveDataDir', (_e, newDir: string) => chronoDb.moveDataDir(newDir));

  // Backups
  ipcMain.handle('backups:list', () => backupService.listBackups());
  ipcMain.handle('backups:create', () => backupService.createBackup('manual'));
  ipcMain.handle('backups:restore', (_e, backupPath: string) => backupService.restoreBackup(backupPath));

  // ManicTime Importer
  ipcMain.handle('manictime:import', async (_e, dbPath?: string) => {
    const targetPath = dbPath || chronoDb.getAppSettings().manicTimeDbPath;
    return importFromManicTime(chronoDb, targetPath, (progress) => {
      mainWindow?.webContents.send('manictime:progress', progress);
    });
  });

  // OpenAI / ChatGPT OAuth & AI Auto-Tagger
  ipcMain.handle('ai:authStatus', () => authService.getStatus());
  ipcMain.handle('ai:listModels', () => authService.listAvailableModels());
  ipcMain.handle('ai:connectChatGpt', () => authService.connectInBrowser());
  ipcMain.handle('ai:importCodexCli', () => authService.importFromCodexCli());
  ipcMain.handle('ai:disconnect', () => {
    authService.disconnect();
    return authService.getStatus();
  });
  ipcMain.handle('ai:autoTagDay', (_e, dateStr: string) => aiTagger.autoTagDay(dateStr));
  ipcMain.handle('ai:autoTagRange', (_e, req: BatchAiTagRequest) =>
    aiTagger.autoTagRange(req, (progress) => {
      mainWindow?.webContents.send('ai:batchProgress', progress);
    })
  );
  ipcMain.handle('ai:cancelBatch', () => {
    aiTagger.cancelBatch();
  });
  ipcMain.handle('ai:generateRecap', (_e, req: PeriodRecapRequest) => aiTagger.generatePeriodRecap(req));

  // Tracker
  ipcMain.handle('tracker:status', () => trackerManager.getStatus());
  ipcMain.handle('tracker:setPaused', (_e, paused: boolean) => {
    trackerManager.setPaused(paused);
    refreshTrayMenu();
    return trackerManager.getStatus();
  });

  // Auto-Updater (GitHub Releases)
  ipcMain.handle('updates:check', () => updateService.checkForUpdates());
  ipcMain.handle('updates:getLast', () => updateService.getLastResult());
  ipcMain.handle('updates:apply', () =>
    updateService.applyUpdate((progress) => {
      mainWindow?.webContents.send('updates:progress', progress);
    })
  );
  ipcMain.handle('updates:openReleasePage', async (_e, url?: string) => {
    const { shell } = await import('electron');
    await shell.openExternal(url || 'https://github.com/Kanoel7/ChronoLens/releases');
  });
}

// Single-instance lock
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(() => {
    chronoDb = new ChronoDatabase();
    backupService = new BackupService(chronoDb);
    authService = new OpenAIAuthService(chronoDb);
    aiTagger = new AiTaggerService(chronoDb, authService);

    const appRoot = path.resolve(__dirname, '..', '..');
    updateService = new UpdateService(
      appRoot,
      backupService,
      (res) => {
        mainWindow?.webContents.send('updates:available', res);
      },
      () => {
        trackerManager?.stop();
      }
    );
    trackerManager = new TrackerManager(
      chronoDb,
      resolveTrackerExePath(appRoot),
      (awayEvt) => {
        showMainWindow();
        mainWindow?.webContents.send('tracker:awayReturn', awayEvt);
      },
      (status) => {
        mainWindow?.webContents.send('tracker:status', status);
      }
    );

    registerIpcHandlers();
    createWindow();
    setupTray();
    registerGlobalHotkey();
    syncAutostart();

    trackerManager.start();
    backupService.startScheduler();
    aiTagger.startScheduler();
    updateService.startScheduler();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    trackerManager?.stop();
    backupService?.stopScheduler();
    aiTagger?.stopScheduler();
    updateService?.stopScheduler();
    chronoDb?.close();
  });
}
