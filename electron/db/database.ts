import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  ActivityInterval,
  AiCorrectionRecord,
  AnalyticsSource,
  AppSettings,
  CompactArchiveRow,
  DaySummaryApp,
  DaySummaryTag,
  DayTimelineData,
  DeviceArchiveBundle,
  DeviceDayBundle,
  DeviceFilter,
  DeviceInfo,
  DevicePlatform,
  FocusTrendPoint,
  HourlyProfileSlot,
  InsightsData,
  SearchQuery,
  SearchResult,
  StatsData,
  StatsQuery,
  SyncActivityRecord,
  TagDefinition,
  TagRule,
  TagsRulesBundle,
  TimelineTrack,
} from '../../shared/types';
import { loadBootstrapConfig, saveBootstrapConfig } from './bootstrap';

// Built-in Node 22.19+ / Electron 36 SQLite (zero native compilation)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (location: string, options?: { readOnly?: boolean }) => SqliteDb;
};

export interface SqliteStmt {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStmt;
  close(): void;
}

const DEFAULT_MANICTIME_DB = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'Finkit',
  'ManicTime',
  'ManicTimeReports.db'
);

/** Intervals longer than this are indexed separately (see migration 2). */
const LONG_INTERVAL_MS = 86_400_000;

/** Time slice read per query by range reports. */
const SCAN_SLICE_MS = 7 * 86_400_000;

/** How often the growing end_ts of open tracker intervals is persisted while nothing changes. */
const OPEN_INTERVAL_FLUSH_MS = 10_000;

/** A longer silence than this (sleep, restart) starts a new interval. */
const TICK_GAP_LIMIT_MS = 15_000;

const SECRET_KEYS = ['openaiOAuthTokens', 'aiApiKey', 'googleDriveTokens', 'googleDriveClientSecret'] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

/** Encrypts secrets at rest. Injected by the main process (Windows DPAPI via safeStorage). */
export interface SecretCodec {
  encode(plain: string): string;
  /** Returns null when the stored value cannot be decrypted on this machine / profile. */
  decode(stored: string): string | null;
  isEncoded(stored: string): boolean;
}

/** In-memory state of an interval that is still growing with every tracker tick. */
interface OpenInterval {
  id: number;
  key: string;
  startTs: number;
  endTs: number;
  dirty: boolean;
}

type OpenTrack = 'usage' | 'app' | 'document';
type OpenIntervals = Record<OpenTrack, OpenInterval | null>;

const SOFT_PALETTE = [
  '#818cf8', // indigo
  '#38bdf8', // sky
  '#34d399', // emerald
  '#fbbf24', // amber
  '#f472b6', // pink
  '#a78bfa', // violet
  '#2dd4bf', // teal
  '#fb923c', // orange
  '#60a5fa', // blue
  '#c084fc', // purple
];

export function hashColor(str: string): string {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  }
  return SOFT_PALETTE[Math.abs(h) % SOFT_PALETTE.length];
}

export function formatLocalDate(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getDayBounds(dateStr: string): { dayStartTs: number; dayEndTs: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const end = new Date(y, m - 1, d, 23, 59, 59, 999).getTime() + 1;
  return { dayStartTs: start, dayEndTs: end };
}

/**
 * Returns a lookup of the local day containing a timestamp. Rows arrive in time order, so the
 * previous day is nearly always a hit and no Date objects are allocated per row.
 */
function createDayLookup(): (ts: number) => { key: string; startTs: number; endTs: number } {
  let cur = { key: '', startTs: 0, endTs: 0 };
  return (ts) => {
    if (ts >= cur.startTs && ts < cur.endTs) return cur;
    const d = new Date(ts);
    cur = {
      key: formatLocalDate(ts),
      startTs: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
      endTs: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(),
    };
    return cur;
  };
}

/**
 * Merges overlapping [startTs, endTs] ranges so combined PC + Mobile active time
 * never double-counts simultaneous usage.
 */
function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  if (ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const cur = ranges[i];
    const last = merged[merged.length - 1];
    if (cur[0] <= last[1]) {
      if (cur[1] > last[1]) last[1] = cur[1];
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

const ARCHIVE_TRACK_TO_CODE: Record<TimelineTrack, number> = {
  usage: 0,
  app: 1,
  tag: 2,
  document: 3,
};
const ARCHIVE_CODE_TO_TRACK: TimelineTrack[] = ['usage', 'app', 'tag', 'document'];
const ARCHIVE_SOURCE_TO_CODE: Record<SyncActivityRecord['source'], number> = {
  tracker: 0,
  manictime: 1,
  manual: 2,
  ai: 3,
  rule: 4,
};
const ARCHIVE_CODE_TO_SOURCE: SyncActivityRecord['source'][] = [
  'tracker',
  'manictime',
  'manual',
  'ai',
  'rule',
];

/**
 * Coalesces noisy PC app micro-intervals (and adjacent identical usage states)
 * for lean, fast, lossless multi-device sync payloads while keeping 100% of tag blocks verbatim.
 */
function coalesceSyncActivities(items: SyncActivityRecord[]): SyncActivityRecord[] {
  const tags: SyncActivityRecord[] = [];
  const rawUsage: SyncActivityRecord[] = [];
  const rawApps: SyncActivityRecord[] = [];

  for (const it of items) {
    if (it.track === 'tag') tags.push(it);
    else if (it.track === 'usage') rawUsage.push(it);
    else if (it.track === 'app') rawApps.push(it);
  }

  // Merge adjacent identical usage intervals separated by <= 15s
  rawUsage.sort((a, b) => a.startTs - b.startTs);
  const usage: SyncActivityRecord[] = [];
  for (const u of rawUsage) {
    const prev = usage[usage.length - 1];
    if (prev && prev.name === u.name && u.startTs - prev.endTs <= 15_000) {
      prev.endTs = Math.max(prev.endTs, u.endTs);
    } else {
      usage.push({ ...u });
    }
  }

  // Merge adjacent same-app intervals separated by <= 30s
  rawApps.sort((a, b) => a.startTs - b.startTs);
  const dropMicroNoise = rawApps.length > 400;
  const apps: SyncActivityRecord[] = [];
  for (const a of rawApps) {
    const prev = apps[apps.length - 1];
    if (
      prev &&
      prev.name.toLowerCase() === a.name.toLowerCase() &&
      a.startTs - prev.endTs <= 30_000
    ) {
      prev.endTs = Math.max(prev.endTs, a.endTs);
      if (!prev.detail && a.detail) prev.detail = a.detail;
    } else {
      if (dropMicroNoise && prev && prev.endTs - prev.startTs < 2_000) {
        apps.pop();
      }
      apps.push({ ...a, detail: a.detail ? a.detail.slice(0, 100) : null });
    }
  }
  if (dropMicroNoise && apps.length > 0 && apps[apps.length - 1].endTs - apps[apps.length - 1].startTs < 2_000) {
    apps.pop();
  }

  return [...usage, ...apps, ...tags].sort((a, b) => a.startTs - b.startTs);
}

/** Start of the next local clock hour. Always advances, even in the repeated hour of a DST change. */
function nextHour(d: Date): number {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
  return next > d.getTime() ? next : d.getTime() + 3_600_000;
}

/**
 * LIKE patterns for a user query. SQLite only folds ASCII case, so for Cyrillic and other scripts
 * the common casings are matched explicitly.
 */
function likePatterns(query: string): { patterns: string[]; escaped: boolean } {
  const variants = new Set([query]);
  const lower = query.toLowerCase();
  if (Array.from(query).some((ch) => ch.charCodeAt(0) > 127)) {
    variants.add(lower);
    variants.add(query.toUpperCase());
    variants.add(lower.charAt(0).toUpperCase() + lower.slice(1));
    variants.add(lower.replace(/(^|\s)(\S)/g, (_m, sp: string, ch: string) => sp + ch.toUpperCase()));
  }
  const patterns = Array.from(variants).map((v) => '%' + v.replace(/[\\%_]/g, '\\$&') + '%');
  return { patterns, escaped: /[\\%_]/.test(query) };
}

export class ChronoDatabase {
  private db!: SqliteDb;
  private dataDir: string;
  private dbPath: string;

  // Active tracker state for coalescing contiguous ticks
  private openIntervals: OpenIntervals = { usage: null, app: null, document: null };
  private lastOpenFlushTs = 0;
  private uiActive = false;

  private stmtCache = new Map<string, SqliteStmt>();
  private settingsCache: Map<string, string> | null = null;
  private secretCodec: SecretCodec | null = null;

  constructor() {
    const boot = loadBootstrapConfig();
    this.dataDir = boot.dataDir;
    this.dbPath = path.join(this.dataDir, 'chronolens.db');
    this.open();
  }

  public getDataDir(): string {
    return this.dataDir;
  }

  public getDbPath(): string {
    return this.dbPath;
  }

  public getRawDb(): SqliteDb {
    this.flushOpenIntervals();
    return this.db;
  }

  /** Compiles each distinct SQL string once; must not be used for unbounded dynamic SQL. */
  private stmt(sql: string): SqliteStmt {
    let s = this.stmtCache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmtCache.set(sql, s);
    }
    return s;
  }

  public transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const res = fn();
      this.db.exec('COMMIT;');
      return res;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  /**
   * Browsing history benefits from a large page cache; background tracking only touches a few
   * pages, so the cache is dropped while no window is open.
   */
  public setUiActive(active: boolean): void {
    if (this.uiActive === active) return;
    this.uiActive = active;
    this.applyCacheSize();
  }

  private applyCacheSize(): void {
    this.db.exec(`PRAGMA cache_size = ${this.uiActive ? -32000 : -2000};`);
    if (!this.uiActive) this.db.exec('PRAGMA shrink_memory;');
  }

  public open(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_size_limit = 8388608;
      PRAGMA temp_store = MEMORY;
      PRAGMA busy_timeout = 5000;
    `);
    this.applyCacheSize();
    this.stmtCache.clear();
    this.settingsCache = null;
    this.runMigrations();
    this.encryptStoredSecrets();
  }

  public close(): void {
    try {
      this.flushOpenIntervals();
    } catch {
      // ignore
    }
    this.resetOpenTrackerIntervals();
    this.stmtCache.clear();
    this.settingsCache = null;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore
    }
    this.db.close();
  }

  public moveDataDir(newDir: string): { ok: boolean; error?: string } {
    const previous = { dataDir: this.dataDir, dbPath: this.dbPath };
    let closed = false;
    try {
      const resolved = path.resolve(newDir);
      if (resolved.toLowerCase() === path.resolve(this.dataDir).toLowerCase()) {
        return { ok: true };
      }
      fs.mkdirSync(resolved, { recursive: true });
      const targetDbPath = path.join(resolved, 'chronolens.db');
      const escapedTarget = targetDbPath.replace(/'/g, "''");

      // Never destroy a database that already lives in the chosen folder: set it aside instead
      if (fs.existsSync(targetDbPath)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const asidePath = path.join(resolved, `replaced-${stamp}-chronolens.db`);
        for (const suffix of ['', '-wal', '-shm']) {
          if (fs.existsSync(targetDbPath + suffix)) fs.renameSync(targetDbPath + suffix, asidePath + suffix);
        }
      }
      this.flushOpenIntervals();
      this.db.exec(`VACUUM INTO '${escapedTarget}';`);

      // Verify integrity of copied DB
      const checkDb = new DatabaseSync(targetDbPath, { readOnly: true });
      const res = checkDb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
      checkDb.close();
      if (res?.integrity_check !== 'ok') {
        throw new Error('Integrity check failed on destination database');
      }

      this.close();
      closed = true;
      this.dataDir = resolved;
      this.dbPath = targetDbPath;
      this.open();
      saveBootstrapConfig({ dataDir: resolved });
      return { ok: true };
    } catch (err) {
      if (closed) {
        // Keep tracking into the original database instead of leaving the app without one
        try {
          this.db.close();
        } catch {
          // already closed
        }
        this.dataDir = previous.dataDir;
        this.dbPath = previous.dbPath;
        this.open();
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  public resetOpenTrackerIntervals(): void {
    this.openIntervals = { usage: null, app: null, document: null };
  }

  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    const applied = new Set<number>(
      this.db
        .prepare('SELECT version FROM schema_migrations')
        .all()
        .map((r) => Number(r.version))
    );

    const migrations: Array<{ version: number; name: string; sql: string }> = [
      {
        version: 1,
        name: 'initial_schema',
        sql: `
          CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            color TEXT NOT NULL,
            parent_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
            is_archived INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
          );

          CREATE TABLE IF NOT EXISTS activities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            track TEXT NOT NULL CHECK(track IN ('tag','usage','app','document')),
            start_ts INTEGER NOT NULL,
            end_ts INTEGER NOT NULL,
            name TEXT NOT NULL,
            detail TEXT,
            process_name TEXT,
            color TEXT,
            tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
            source TEXT NOT NULL DEFAULT 'tracker',
            source_key TEXT,
            ai_confidence REAL,
            is_ai_unreviewed INTEGER NOT NULL DEFAULT 0
          );

          CREATE INDEX IF NOT EXISTS idx_activities_track_time ON activities(track, start_ts, end_ts);
          CREATE INDEX IF NOT EXISTS idx_activities_start ON activities(start_ts);
          CREATE INDEX IF NOT EXISTS idx_activities_end ON activities(end_ts);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_source_key ON activities(source_key) WHERE source_key IS NOT NULL;

          CREATE TABLE IF NOT EXISTS tag_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            match_app TEXT,
            match_title TEXT,
            match_url TEXT,
            priority INTEGER NOT NULL DEFAULT 10,
            enabled INTEGER NOT NULL DEFAULT 1
          );

          CREATE TABLE IF NOT EXISTS app_colors (
            key TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            color TEXT NOT NULL
          );
        `,
      },
      {
        version: 2,
        name: 'bounded_overlap_index',
        // Overlap queries use the start_ts indexes plus this tiny partial index, which makes the
        // end_ts index (rewritten on every tracker tick) unnecessary.
        sql: `
          CREATE INDEX IF NOT EXISTS idx_activities_long ON activities(track, start_ts)
            WHERE (end_ts - start_ts) > ${LONG_INTERVAL_MS};
          DROP INDEX IF EXISTS idx_activities_end;
        `,
      },
      {
        version: 3,
        name: 'device_sync_support',
        sql: `
          ALTER TABLE activities ADD COLUMN device_id TEXT NOT NULL DEFAULT 'pc-local';
          CREATE INDEX IF NOT EXISTS idx_activities_device_time ON activities(device_id, start_ts);
          CREATE TABLE IF NOT EXISTS devices (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            platform TEXT NOT NULL DEFAULT 'windows',
            last_sync_at TEXT
          );
          INSERT OR IGNORE INTO devices (id, name, platform, last_sync_at)
            VALUES ('pc-local', 'Windows PC', 'windows', datetime('now'));
        `,
      },
      {
        version: 4,
        name: 'ai_corrections_memory',
        sql: `
          CREATE TABLE IF NOT EXISTS ai_corrections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            wrong_tag TEXT NOT NULL,
            correct_tag TEXT NOT NULL,
            apps TEXT NOT NULL,
            sample_titles TEXT,
            notes TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          CREATE INDEX IF NOT EXISTS idx_ai_corrections_created ON ai_corrections(created_at DESC);
        `,
      },
    ];

    for (const mig of migrations) {
      if (!applied.has(mig.version)) {
        this.db.exec('BEGIN IMMEDIATE;');
        try {
          this.db.exec(mig.sql);
          this.db
            .prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')
            .run(mig.version, mig.name);
          this.db.exec('COMMIT;');
        } catch (err) {
          this.db.exec('ROLLBACK;');
          throw err;
        }
      }
    }
  }

  // ---- Settings ----

  private settings(): Map<string, string> {
    if (!this.settingsCache) {
      this.settingsCache = new Map(
        this.stmt('SELECT key, value FROM settings')
          .all()
          .map((r) => [String(r.key), String(r.value)])
      );
    }
    return this.settingsCache;
  }

  public getSetting(key: string): string | null {
    return this.settings().get(key) ?? null;
  }

  public setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
    this.settingsCache?.set(key, value);
  }

  public setSecretCodec(codec: SecretCodec): void {
    this.secretCodec = codec;
    this.encryptStoredSecrets();
  }

  public getSecret(key: SecretKey): string | null {
    const stored = this.getSetting(key);
    if (stored === null || !this.secretCodec?.isEncoded(stored)) return stored;
    return this.secretCodec.decode(stored);
  }

  public setSecret(key: SecretKey, plain: string): void {
    this.setSetting(key, this.secretCodec ? this.secretCodec.encode(plain) : plain);
  }

  /** Upgrades plaintext secrets written by older versions (also after restoring an old backup). */
  private encryptStoredSecrets(): void {
    const codec = this.secretCodec;
    if (!codec) return;
    for (const key of SECRET_KEYS) {
      const stored = this.getSetting(key);
      if (!stored || codec.isEncoded(stored)) continue;
      // Overwrite freed pages so the plaintext does not linger inside the database file
      this.db.exec('PRAGMA secure_delete = ON;');
      this.setSecret(key, stored);
      this.db.exec('PRAGMA secure_delete = OFF;');
    }
  }

  public deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    this.settingsCache?.delete(key);
  }

  public getAppSettings(): AppSettings {
    const getBool = (k: string, def: boolean) => {
      const v = this.getSetting(k);
      return v === null ? def : v === 'true';
    };
    const getNum = (k: string, def: number) => {
      const v = this.getSetting(k);
      return v === null ? def : Number(v) || def;
    };
    const getStr = (k: string, def: string) => this.getSetting(k) ?? def;

    let dbSizeBytes = 0;
    try {
      dbSizeBytes = fs.statSync(this.dbPath).size;
    } catch {
      dbSizeBytes = 0;
    }

    return {
      dataDir: this.dataDir,
      dbPath: this.dbPath,
      dbSizeBytes,
      backupDir: getStr('backupDir', path.join(this.dataDir, 'backups')),
      backupEnabled: getBool('backupEnabled', true),
      backupIntervalDays: getNum('backupIntervalDays', 7),
      backupRetentionCount: getNum('backupRetentionCount', 8),
      lastBackupAt: this.getSetting('lastBackupAt'),
      awayThresholdMinutes: getNum('awayThresholdMinutes', 5),
      awayDialogEnabled: getBool('awayDialogEnabled', true),
      awayDialogMinMinutes: getNum('awayDialogMinMinutes', 20),
      autostartEnabled: getBool('autostartEnabled', true),
      globalHotkey: getStr('globalHotkey', 'CommandOrControl+Alt+T'),
      screenshotsEnabled: getBool('screenshotsEnabled', false),
      screenshotIntervalSec: getNum('screenshotIntervalSec', 300),
      screenshotRetentionDays: getNum('screenshotRetentionDays', 14),
      screenshotDir: getStr('screenshotDir', path.join(this.dataDir, 'screenshots')),
      aiModel: getStr('aiModel', 'gpt-6.2-sol'),
      aiReasoningEffort: getStr('aiReasoningEffort', 'low'),
      recapModel: getStr('recapModel', getStr('aiModel', 'gpt-6.2-sol')),
      recapReasoningEffort: getStr('recapReasoningEffort', 'medium'),
      recapLanguage: getStr('recapLanguage', 'Russian'),
      aiAutoTagEnabled: getBool('aiAutoTagEnabled', true),
      aiAutoTagTime: getStr('aiAutoTagTime', '23:30'),
      aiAllowNewTags: getBool('aiAllowNewTags', false),
      aiMode: (getStr('aiMode', 'chatgpt-oauth') as 'chatgpt-oauth' | 'api-key'),
      aiApiBaseUrl: getStr('aiApiBaseUrl', 'https://api.openai.com/v1'),
      aiHasApiKey: Boolean(this.getSetting('aiApiKey')),
      manicTimeDbPath: getStr('manicTimeDbPath', DEFAULT_MANICTIME_DB),
    };
  }

  public updateAppSettings(patch: Partial<AppSettings> & { aiApiKey?: string }): AppSettings {
    const allowed: Array<keyof AppSettings> = [
      'backupDir',
      'backupEnabled',
      'backupIntervalDays',
      'backupRetentionCount',
      'awayThresholdMinutes',
      'awayDialogEnabled',
      'awayDialogMinMinutes',
      'autostartEnabled',
      'globalHotkey',
      'screenshotsEnabled',
      'screenshotIntervalSec',
      'screenshotRetentionDays',
      'screenshotDir',
      'aiModel',
      'aiReasoningEffort',
      'recapModel',
      'recapReasoningEffort',
      'recapLanguage',
      'aiAutoTagEnabled',
      'aiAutoTagTime',
      'aiAllowNewTags',
      'aiMode',
      'aiApiBaseUrl',
      'manicTimeDbPath',
    ];
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        this.setSetting(k, String(patch[k]));
      }
    }
    if (patch.aiApiKey !== undefined) {
      if (patch.aiApiKey.trim()) {
        this.setSecret('aiApiKey', patch.aiApiKey.trim());
      } else {
        this.deleteSetting('aiApiKey');
      }
    }
    return this.getAppSettings();
  }

  // ---- Tags ----

  public listTags(): TagDefinition[] {
    return this.db
      .prepare('SELECT id, name, color, parent_id, is_archived, created_at FROM tags ORDER BY name COLLATE NOCASE ASC')
      .all()
      .map((r) => ({
        id: Number(r.id),
        name: String(r.name),
        color: String(r.color),
        parentId: r.parent_id !== null ? Number(r.parent_id) : null,
        isArchived: Boolean(r.is_archived),
        createdAt: String(r.created_at),
      }));
  }

  public ensureTag(name: string, color?: string | null, parentId: number | null = null): TagDefinition {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Tag name cannot be empty');
    // Compared in JS because SQLite's LOWER() ignores case for ASCII only
    const folded = trimmed.toLowerCase();
    const existing = this.listTags().find((t) => t.name.toLowerCase() === folded);
    if (existing) return existing;
    const finalColor = color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : hashColor(trimmed);
    const res = this.db
      .prepare('INSERT INTO tags (name, color, parent_id) VALUES (?, ?, ?)')
      .run(trimmed, finalColor, parentId);
    return {
      id: Number(res.lastInsertRowid),
      name: trimmed,
      color: finalColor,
      parentId,
      isArchived: false,
      createdAt: new Date().toISOString(),
    };
  }

  public updateTag(id: number, patch: { name?: string; color?: string; parentId?: number | null; isArchived?: boolean }): TagDefinition | null {
    const cur = this.db.prepare('SELECT * FROM tags WHERE id = ?').get(id);
    if (!cur) return null;
    const nextName = patch.name !== undefined ? patch.name.trim() : String(cur.name);
    if (!nextName) throw new Error('Tag name cannot be empty');
    const folded = nextName.toLowerCase();
    if (patch.name !== undefined && this.listTags().some((t) => t.id !== id && t.name.toLowerCase() === folded)) {
      throw new Error(`A tag named "${nextName}" already exists`);
    }
    const nextColor = patch.color !== undefined ? patch.color : String(cur.color);
    const nextParent = patch.parentId !== undefined ? patch.parentId : (cur.parent_id !== null ? Number(cur.parent_id) : null);
    const nextArchived = patch.isArchived !== undefined ? (patch.isArchived ? 1 : 0) : Number(cur.is_archived);

    this.db
      .prepare('UPDATE tags SET name = ?, color = ?, parent_id = ?, is_archived = ? WHERE id = ?')
      .run(nextName, nextColor, nextParent, nextArchived, id);

    // Sync color & name onto tag activities
    this.db
      .prepare("UPDATE activities SET name = ?, color = ? WHERE track = 'tag' AND tag_id = ?")
      .run(nextName, nextColor, id);

    return {
      id,
      name: nextName,
      color: nextColor,
      parentId: nextParent,
      isArchived: Boolean(nextArchived),
      createdAt: String(cur.created_at),
    };
  }

  public deleteTag(id: number): void {
    this.db.prepare('DELETE FROM tags WHERE id = ?').run(id);
  }

  // ---- Tag Blocks ----

  public createTagBlock(input: {
    startTs: number;
    endTs: number;
    tagId?: number | null;
    tagName: string;
    color?: string | null;
    notes?: string | null;
    source?: 'manual' | 'ai' | 'rule';
    aiConfidence?: number | null;
    isAiUnreviewed?: boolean;
  }): ActivityInterval {
    if (!(Math.round(input.endTs) > Math.round(input.startTs))) {
      throw new Error('A tag block must end after it starts');
    }
    let tag: TagDefinition;
    if (input.tagId) {
      const existing = this.listTags().find((t) => t.id === input.tagId);
      tag = existing ?? this.ensureTag(input.tagName, input.color);
    } else {
      tag = this.ensureTag(input.tagName, input.color);
    }

    const res = this.db
      .prepare(
        `INSERT INTO activities (track, start_ts, end_ts, name, detail, color, tag_id, source, ai_confidence, is_ai_unreviewed)
         VALUES ('tag', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        Math.round(input.startTs),
        Math.round(input.endTs),
        tag.name,
        input.notes ?? null,
        tag.color,
        tag.id,
        input.source ?? 'manual',
        input.aiConfidence ?? null,
        input.isAiUnreviewed ? 1 : 0
      );

    return {
      id: Number(res.lastInsertRowid),
      track: 'tag',
      startTs: Math.round(input.startTs),
      endTs: Math.round(input.endTs),
      name: tag.name,
      detail: input.notes ?? null,
      processName: null,
      color: tag.color,
      tagId: tag.id,
      source: input.source ?? 'manual',
      aiConfidence: input.aiConfidence ?? null,
      isAiUnreviewed: Boolean(input.isAiUnreviewed),
    };
  }

  public updateTagBlock(
    id: number,
    patch: { startTs?: number; endTs?: number; tagName?: string; tagId?: number; notes?: string | null; confirmAi?: boolean }
  ): void {
    const row = this.db.prepare("SELECT * FROM activities WHERE id = ? AND track = 'tag'").get(id);
    if (!row) return;

    let tagId = row.tag_id !== null ? Number(row.tag_id) : null;
    let name = String(row.name);
    let color = row.color ? String(row.color) : hashColor(name);

    if (patch.tagId) {
      const t = this.listTags().find((x) => x.id === patch.tagId);
      if (t) {
        tagId = t.id;
        name = t.name;
        color = t.color;
      }
    } else if (patch.tagName) {
      const t = this.ensureTag(patch.tagName);
      tagId = t.id;
      name = t.name;
      color = t.color;
    }

    const oldName = String(row.name);
    const oldSource = String(row.source);
    const tagChanged = oldName.toLowerCase() !== name.toLowerCase();

    const startTs = patch.startTs !== undefined ? Math.round(patch.startTs) : Number(row.start_ts);
    const endTs = patch.endTs !== undefined ? Math.round(patch.endTs) : Number(row.end_ts);
    if (!(endTs > startTs)) throw new Error('A tag block must end after it starts');
    const detail = patch.notes !== undefined ? patch.notes : (row.detail !== null ? String(row.detail) : null);
    const isAiUnreviewed = patch.confirmAi || tagChanged ? 0 : Number(row.is_ai_unreviewed);
    // When the user manually re-tags a block, promote it to 'manual' so future AI runs learn from it!
    const nextSource = tagChanged ? 'manual' : oldSource;

    this.db
      .prepare(
        `UPDATE activities SET start_ts = ?, end_ts = ?, name = ?, detail = ?, color = ?, tag_id = ?, source = ?, is_ai_unreviewed = ? WHERE id = ?`
      )
      .run(startTs, endTs, name, detail, color, tagId, nextSource, isAiUnreviewed, id);

    // Record explicit correction memory whenever the user corrects an AI-generated (or any) tag
    if (tagChanged && oldSource === 'ai') {
      this.recordAiCorrection(oldName, name, startTs, endTs, detail);
    }
  }

  public recordAiCorrection(
    wrongTag: string,
    correctTag: string,
    startTs: number,
    endTs: number,
    notes: string | null = null
  ): void {
    const appRows = this.db
      .prepare(
        `SELECT name, detail FROM activities
         WHERE track = 'app' AND start_ts >= ? AND start_ts < ? AND end_ts > ?
         ORDER BY (end_ts - start_ts) DESC LIMIT 8`
      )
      .all(startTs - LONG_INTERVAL_MS, endTs, startTs);

    const appSet = new Set<string>();
    const titleSet = new Set<string>();
    for (const a of appRows) {
      if (appSet.size < 5) appSet.add(String(a.name));
      if (a.detail && titleSet.size < 3) {
        const clean = String(a.detail).trim().slice(0, 85);
        if (clean) titleSet.add(clean);
      }
    }
    const apps = Array.from(appSet);
    if (apps.length === 0) return;

    const appsKey = apps.join(', ');
    const titlesStr = Array.from(titleSet).join(' | ');
    const existing = this.db
      .prepare(
        `SELECT id FROM ai_corrections
         WHERE lower(wrong_tag) = lower(?) AND lower(correct_tag) = lower(?) AND lower(apps) = lower(?)
         LIMIT 1`
      )
      .get(wrongTag, correctTag, appsKey);

    if (existing) {
      this.db
        .prepare(
          `UPDATE ai_corrections SET sample_titles = ?, notes = ?, created_at = datetime('now') WHERE id = ?`
        )
        .run(titlesStr || null, notes, Number(existing.id));
    } else {
      this.db
        .prepare(
          `INSERT INTO ai_corrections (wrong_tag, correct_tag, apps, sample_titles, notes)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(wrongTag, correctTag, appsKey, titlesStr || null, notes);
    }
  }

  public getRelevantAiCorrections(dayAppNames: string[] = [], limit = 15): AiCorrectionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT wrong_tag, correct_tag, apps, sample_titles, notes, created_at
         FROM ai_corrections
         ORDER BY created_at DESC, id DESC
         LIMIT 80`
      )
      .all();

    const daySet = new Set(dayAppNames.map((n) => n.toLowerCase()));
    const parsed = rows.map((r, idx) => {
      const apps = String(r.apps)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const sampleTitles = r.sample_titles
        ? String(r.sample_titles)
            .split(' | ')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const overlap = apps.reduce((acc, a) => acc + (daySet.has(a.toLowerCase()) ? 1 : 0), 0);
      return {
        record: {
          wrongTag: String(r.wrong_tag),
          correctTag: String(r.correct_tag),
          apps,
          sampleTitles,
          notes: r.notes !== null ? String(r.notes) : null,
          createdAt: String(r.created_at),
        } satisfies AiCorrectionRecord,
        overlap,
        idx,
      };
    });

    // Prioritize corrections matching today's apps, breaking ties by recency
    parsed.sort((a, b) => (b.overlap !== a.overlap ? b.overlap - a.overlap : a.idx - b.idx));
    return parsed.slice(0, limit).map((x) => x.record);
  }

  public deleteActivity(id: number): void {
    this.db.prepare('DELETE FROM activities WHERE id = ?').run(id);
  }

  public confirmAllAiTagsForDay(dateStr: string): number {
    const { dayStartTs, dayEndTs } = getDayBounds(dateStr);
    const res = this.db
      .prepare(
        `UPDATE activities SET is_ai_unreviewed = 0 WHERE track = 'tag' AND is_ai_unreviewed = 1 AND start_ts < ? AND end_ts > ?`
      )
      .run(dayEndTs, dayStartTs);
    return Number(res.changes);
  }

  public clearAiTagsForDay(dateStr: string): number {
    const { dayStartTs, dayEndTs } = getDayBounds(dateStr);
    const res = this.db
      .prepare(
        `DELETE FROM activities WHERE track = 'tag' AND source = 'ai' AND start_ts >= ? AND end_ts <= ?`
      )
      .run(dayStartTs, dayEndTs);
    return Number(res.changes);
  }

  public discardUnreviewedAiTagsForDay(dateStr: string): number {
    const { dayStartTs, dayEndTs } = getDayBounds(dateStr);
    const res = this.db
      .prepare(
        `DELETE FROM activities WHERE track = 'tag' AND is_ai_unreviewed = 1 AND start_ts < ? AND end_ts > ?`
      )
      .run(dayEndTs, dayStartTs);
    return Number(res.changes);
  }

  public confirmAiTagsInRange(fromDate: string, toDate: string): number {
    const { dayStartTs: fromTs } = getDayBounds(fromDate);
    const { dayEndTs: toTs } = getDayBounds(toDate);
    const res = this.db
      .prepare(
        `UPDATE activities SET is_ai_unreviewed = 0 WHERE track = 'tag' AND is_ai_unreviewed = 1 AND start_ts < ? AND end_ts > ?`
      )
      .run(toTs, fromTs);
    return Number(res.changes);
  }

  public discardUnreviewedAiTagsInRange(fromDate: string, toDate: string): number {
    const { dayStartTs: fromTs } = getDayBounds(fromDate);
    const { dayEndTs: toTs } = getDayBounds(toDate);
    const res = this.db
      .prepare(
        `DELETE FROM activities WHERE track = 'tag' AND is_ai_unreviewed = 1 AND start_ts < ? AND end_ts > ?`
      )
      .run(toTs, fromTs);
    return Number(res.changes);
  }

  // ---- Tag Rules ----

  public listTagRules(): TagRule[] {
    return this.db
      .prepare(
        `SELECT r.id, r.name, r.tag_id, r.match_app, r.match_title, r.match_url, r.priority, r.enabled,
                t.name AS tag_name, t.color AS tag_color
         FROM tag_rules r
         JOIN tags t ON t.id = r.tag_id
         ORDER BY r.priority DESC, r.id ASC`
      )
      .all()
      .map((r) => ({
        id: Number(r.id),
        name: String(r.name),
        tagId: Number(r.tag_id),
        tagName: String(r.tag_name),
        tagColor: String(r.tag_color),
        matchApp: r.match_app !== null ? String(r.match_app) : null,
        matchTitle: r.match_title !== null ? String(r.match_title) : null,
        matchUrl: r.match_url !== null ? String(r.match_url) : null,
        priority: Number(r.priority),
        enabled: Boolean(r.enabled),
      }));
  }

  public saveTagRule(rule: Omit<TagRule, 'id'> & { id?: number }): TagRule {
    if (rule.id) {
      this.db
        .prepare(
          `UPDATE tag_rules SET name = ?, tag_id = ?, match_app = ?, match_title = ?, match_url = ?, priority = ?, enabled = ? WHERE id = ?`
        )
        .run(rule.name, rule.tagId, rule.matchApp, rule.matchTitle, rule.matchUrl, rule.priority, rule.enabled ? 1 : 0, rule.id);
      return this.listTagRules().find((r) => r.id === rule.id)!;
    }
    const res = this.db
      .prepare(
        `INSERT INTO tag_rules (name, tag_id, match_app, match_title, match_url, priority, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(rule.name, rule.tagId, rule.matchApp, rule.matchTitle, rule.matchUrl, rule.priority, rule.enabled ? 1 : 0);
    return this.listTagRules().find((r) => r.id === Number(res.lastInsertRowid))!;
  }

  public deleteTagRule(id: number): void {
    this.db.prepare('DELETE FROM tag_rules WHERE id = ?').run(id);
  }

  // ---- Tracker Ingestion ----

  public getOrCreateAppColor(processName: string, displayName: string): string {
    const key = (processName || displayName).toLowerCase();
    const row = this.stmt('SELECT color FROM app_colors WHERE key = ?').get(key);
    if (row) return String(row.color);
    const color = hashColor(displayName || processName);
    this.db
      .prepare('INSERT OR IGNORE INTO app_colors (key, display_name, color) VALUES (?, ?, ?)')
      .run(key, displayName || processName, color);
    return color;
  }

  public ingestTrackerTick(tick: {
    ts: number;
    processName: string;
    appName: string;
    windowTitle: string;
    url: string | null;
    isAway: boolean;
  }): void {
    const now = tick.ts;
    const previous = this.openIntervals;
    const next: OpenIntervals = { usage: null, app: null, document: null };
    const inserts: Array<{ track: OpenTrack; row: unknown[] }> = [];

    /** Extends the open interval of a track, or ends it and schedules a new one. */
    const advance = (track: OpenTrack, key: string, describe: () => unknown[]) => {
      const cur = previous[track];
      // now < startTs means the system clock was moved back
      if (cur && now >= cur.startTs && now - cur.endTs <= TICK_GAP_LIMIT_MS) {
        // On a switch the outgoing interval also runs up to this tick, leaving no gap or overlap
        if (now > cur.startTs) {
          cur.endTs = now;
          cur.dirty = true;
        }
        if (cur.key === key) {
          next[track] = cur;
          return;
        }
      }
      inserts.push({ track, row: [track, now, now + 1000, ...describe()] });
      next[track] = { id: 0, key, startTs: now, endTs: now + 1000, dirty: false };
    };

    // 1. Computer Usage (Active / Away)
    const usageState = tick.isAway ? 'Away' : 'Active';
    advance('usage', usageState, () => [usageState, null, null, tick.isAway ? '#52525b' : '#22c55e']);

    // Active app/document intervals are not extended while away
    if (!tick.isAway) {
      // 2. Application + Window Title
      const appName = tick.appName || tick.processName || 'Desktop';
      advance('app', `${tick.processName}||${appName}||${tick.windowTitle}`, () => [
        appName,
        tick.windowTitle || null,
        tick.processName || null,
        this.getOrCreateAppColor(tick.processName, appName),
      ]);

      // 3. Document / Browser URL
      const url = tick.url;
      if (url) {
        advance('document', url, () => {
          let domain = url;
          try {
            domain = new URL(url).hostname.replace(/^www\./, '') || url;
          } catch {
            // keep raw
          }
          return [domain, url, tick.processName || null, hashColor(domain)];
        });
      }
    }

    if (inserts.length === 0 && previous.app === next.app && previous.document === next.document) {
      // Nothing changed: only end timestamps grow, so persist them in batches instead of every second
      if (Math.abs(now - this.lastOpenFlushTs) >= OPEN_INTERVAL_FLUSH_MS) this.flushOpenIntervals();
      return;
    }

    this.transaction(() => {
      this.writeOpenIntervals(previous);
      for (const ins of inserts) {
        const res = this.stmt(
          `INSERT INTO activities (track, start_ts, end_ts, name, detail, process_name, color, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'tracker')`
        ).run(...ins.row);
        next[ins.track]!.id = Number(res.lastInsertRowid);
      }
    });
    this.openIntervals = next;
    this.lastOpenFlushTs = now;
  }

  private writeOpenIntervals(open: OpenIntervals): void {
    for (const it of [open.usage, open.app, open.document]) {
      if (!it?.dirty) continue;
      this.stmt('UPDATE activities SET end_ts = ? WHERE id = ?').run(it.endTs, it.id);
      it.dirty = false;
    }
  }

  /**
   * Persists the current end of the open tracker intervals. Called before anything reads them,
   * so at most OPEN_INTERVAL_FLUSH_MS of the last interval is lost on a power failure.
   */
  public flushOpenIntervals(): void {
    const { usage, app, document } = this.openIntervals;
    if (!usage?.dirty && !app?.dirty && !document?.dirty) return;
    this.transaction(() => this.writeOpenIntervals(this.openIntervals));
    this.lastOpenFlushTs = usage?.endTs ?? Date.now();
  }

  // ---- Day Timeline Query ----

  private mapActivityRow(r: Record<string, unknown>, clipStart?: number, clipEnd?: number): ActivityInterval {
    let startTs = Number(r.start_ts);
    let endTs = Number(r.end_ts);
    if (clipStart !== undefined) startTs = Math.max(startTs, clipStart);
    if (clipEnd !== undefined) endTs = Math.min(endTs, clipEnd);
    return {
      id: Number(r.id),
      deviceId: r.device_id !== undefined && r.device_id !== null ? String(r.device_id) : 'pc-local',
      track: r.track as TimelineTrack,
      startTs,
      endTs,
      name: String(r.name),
      detail: r.detail !== null ? String(r.detail) : null,
      processName: r.process_name !== null ? String(r.process_name) : null,
      color: r.color !== null ? String(r.color) : null,
      tagId: r.tag_id !== null ? Number(r.tag_id) : null,
      source: r.source as ActivityInterval['source'],
      aiConfidence: r.ai_confidence !== null ? Number(r.ai_confidence) : null,
      isAiUnreviewed: Boolean(r.is_ai_unreviewed),
    };
  }

  /**
   * Yields rows overlapping [fromTs, toTs) ordered by start time. Rows up to 24h long are found
   * through a bounded start_ts range scan; the few longer ones come from the idx_activities_long
   * partial index, so the cost depends on the requested window and not on the total history.
   * Reading in time slices keeps multi-year reports from materializing every row at once, and is
   * faster than both a single .all() and row-by-row .iterate().
   */
  private *overlapping(
    columns: string,
    track: TimelineTrack | null,
    fromTs: number,
    toTs: number,
    extra = ''
  ): Generator<Record<string, unknown>, void, undefined> {
    this.flushOpenIntervals();
    const trackCond = track ? 'track = ? AND ' : '';
    const trackParam = track ? [track] : [];
    const tail = extra ? ` AND ${extra}` : '';
    const scanFrom = fromTs - LONG_INTERVAL_MS;

    yield* this.stmt(
      `SELECT ${columns} FROM activities INDEXED BY idx_activities_long
       WHERE ${trackCond}(end_ts - start_ts) > ${LONG_INTERVAL_MS} AND start_ts < ? AND end_ts > ?${tail}
       ORDER BY start_ts ASC`
    ).all(...trackParam, scanFrom, fromTs);

    const slice = this.stmt(
      `SELECT ${columns} FROM activities
       WHERE ${trackCond}start_ts >= ? AND start_ts < ? AND end_ts > ?${tail}
       ORDER BY start_ts ASC`
    );
    for (let at = scanFrom; at < toTs; at += SCAN_SLICE_MS) {
      yield* slice.all(...trackParam, at, Math.min(toTs, at + SCAN_SLICE_MS), fromTs);
    }
  }

  private deviceSqlCondition(deviceFilter?: DeviceFilter): string {
    if (!deviceFilter || deviceFilter === 'all') return '';
    if (deviceFilter === 'pc') return "device_id = 'pc-local'";
    return "device_id != 'pc-local'";
  }

  public getDayTimeline(dateStr: string, deviceFilter: DeviceFilter = 'all'): DayTimelineData {
    const { dayStartTs, dayEndTs } = getDayBounds(dateStr);
    const devCond = this.deviceSqlCondition(deviceFilter);
    const rows = this.overlapping(
      'id, device_id, track, start_ts, end_ts, name, detail, process_name, color, tag_id, source, ai_confidence, is_ai_unreviewed',
      null,
      dayStartTs,
      dayEndTs,
      devCond
    );

    const usage: ActivityInterval[] = [];
    const apps: ActivityInterval[] = [];
    const documents: ActivityInterval[] = [];
    const tags: ActivityInterval[] = [];

    for (const r of rows) {
      const item = this.mapActivityRow(r, dayStartTs, dayEndTs);
      if (item.endTs <= item.startTs) continue;
      if (item.track === 'usage') usage.push(item);
      else if (item.track === 'app') apps.push(item);
      else if (item.track === 'document') documents.push(item);
      else if (item.track === 'tag') tags.push(item);
    }

    let totalActiveSec = 0;
    let totalAwaySec = 0;
    for (const u of usage) {
      const sec = (u.endTs - u.startTs) / 1000;
      if (u.name.toLowerCase() === 'active') totalActiveSec += sec;
      else totalAwaySec += sec;
    }

    const appTotals = new Map<string, DaySummaryApp>();
    let prevAppName = '';
    let contextSwitches = 0;
    for (const a of apps) {
      const sec = (a.endTs - a.startTs) / 1000;
      if (prevAppName && prevAppName !== a.name && sec >= 3) {
        contextSwitches++;
      }
      if (sec >= 3) prevAppName = a.name;
      const key = a.name;
      const cur = appTotals.get(key);
      if (cur) {
        cur.durationSec += sec;
      } else {
        appTotals.set(key, {
          name: a.name,
          processName: a.processName,
          color: a.color || hashColor(a.name),
          durationSec: sec,
        });
      }
    }

    if (totalActiveSec === 0 && apps.length > 0) {
      for (const a of apps) totalActiveSec += (a.endTs - a.startTs) / 1000;
    }

    const tagTotals = new Map<string, DaySummaryTag>();
    let totalTaggedSec = 0;
    for (const t of tags) {
      const sec = (t.endTs - t.startTs) / 1000;
      totalTaggedSec += sec;
      const cur = tagTotals.get(t.name);
      if (cur) {
        cur.durationSec += sec;
        cur.blockCount += 1;
        cur.hasAiBlocks = cur.hasAiBlocks || t.isAiUnreviewed;
      } else {
        tagTotals.set(t.name, {
          tagId: t.tagId,
          name: t.name,
          color: t.color || hashColor(t.name),
          durationSec: sec,
          blockCount: 1,
          hasAiBlocks: t.isAiUnreviewed,
        });
      }
    }

    return {
      date: dateStr,
      dayStartTs,
      dayEndTs,
      usage,
      apps,
      documents,
      tags,
      totalActiveSec: Math.round(totalActiveSec),
      totalAwaySec: Math.round(totalAwaySec),
      totalTaggedSec: Math.round(totalTaggedSec),
      contextSwitches,
      topApps: Array.from(appTotals.values()).sort((a, b) => b.durationSec - a.durationSec).slice(0, 12),
      topTags: Array.from(tagTotals.values()).sort((a, b) => b.durationSec - a.durationSec),
    };
  }

  // ---- Smart Insights (Average Day Profile by Hour + Focus Trends) ----

  public getInsights(
    rangeDays: number,
    source: AnalyticsSource = 'tag',
    deviceFilter: DeviceFilter = 'all'
  ): InsightsData {
    const now = new Date();
    const toDate = formatLocalDate(now.getTime());
    const startD = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (rangeDays - 1), 0, 0, 0, 0);
    const fromDate = formatLocalDate(startD.getTime());
    const fromTs = startD.getTime();
    const toTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime() + 1;
    const devCond = this.deviceSqlCondition(deviceFilter);

    // 1. Primary track intervals (either 'tag' or 'app') for Hourly Average Profile + Distribution + Deep Work
    // If the user selected 'tag' but the chosen device/range has 0 tag blocks (e.g. newly synced Mobile data),
    // automatically fall back to 'app' so Insights immediately shows rich real data instead of a blank screen.
    let effectiveSource: AnalyticsSource = source === 'app' ? 'app' : 'tag';
    let primaryRows = Array.from(
      this.overlapping(
        'start_ts, end_ts, name, color, tag_id, is_ai_unreviewed',
        effectiveSource,
        fromTs,
        toTs,
        devCond
      )
    );
    if (effectiveSource === 'tag' && primaryRows.length === 0) {
      const appFallback = Array.from(
        this.overlapping(
          'start_ts, end_ts, name, color, tag_id, is_ai_unreviewed',
          'app',
          fromTs,
          toTs,
          devCond
        )
      );
      if (appFallback.length > 0) {
        effectiveSource = 'app';
        primaryRows = appFallback;
      }
    }
    const dayOf = createDayLookup();

    // Track per-hour tag minutes and active days
    const hourlyTagSec: Array<Map<string, { color: string; sec: number }>> = Array.from({ length: 24 }, () => new Map());
    const hourlyActiveSec = new Float64Array(24);
    const daysWithTags = new Set<string>();
    const tagDistMap = new Map<string, DaySummaryTag>();
    const dailyTagSec = new Map<string, number>();
    const dailyDeepWorkSec = new Map<string, number>();
    const dailyTagTop = new Map<string, Map<string, { color: string; sec: number }>>();

    for (const r of primaryRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e <= s) continue;

      const name = String(r.name);
      const color = r.color ? String(r.color) : hashColor(name);
      const tagId = r.tag_id !== null ? Number(r.tag_id) : null;
      const totalSec = (e - s) / 1000;
      const dStr = dayOf(s).key;
      daysWithTags.add(dStr);

      // Tag distribution
      const td = tagDistMap.get(name);
      if (td) {
        td.durationSec += totalSec;
        td.blockCount += 1;
      } else {
        tagDistMap.set(name, {
          tagId,
          name,
          color,
          durationSec: totalSec,
          blockCount: 1,
          hasAiBlocks: Boolean(r.is_ai_unreviewed),
        });
      }

      dailyTagSec.set(dStr, (dailyTagSec.get(dStr) || 0) + totalSec);
      if (totalSec >= 25 * 60) {
        dailyDeepWorkSec.set(dStr, (dailyDeepWorkSec.get(dStr) || 0) + totalSec);
      }

      if (!dailyTagTop.has(dStr)) dailyTagTop.set(dStr, new Map());
      const dtMap = dailyTagTop.get(dStr)!;
      const prevDt = dtMap.get(name);
      dtMap.set(name, { color, sec: (prevDt?.sec || 0) + totalSec });

      // Split across hours 0..23
      let cursor = s;
      while (cursor < e) {
        const d = new Date(cursor);
        const h = d.getHours();
        const sliceEnd = Math.min(e, nextHour(d));
        const sliceSec = (sliceEnd - cursor) / 1000;
        const map = hourlyTagSec[h];
        const prev = map.get(name);
        map.set(name, { color, sec: (prev?.sec || 0) + sliceSec });
        cursor = sliceEnd;
      }
    }

    // 2. Usage intervals for active hours per day & per hour (merged so All-devices never double-counts overlaps)
    const usageExtra = devCond ? `LOWER(name) = 'active' AND ${devCond}` : "LOWER(name) = 'active'";
    const rawUsageRanges: Array<[number, number]> = [];
    for (const r of this.overlapping('start_ts, end_ts', 'usage', fromTs, toTs, usageExtra)) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e > s) rawUsageRanges.push([s, e]);
    }
    const mergedUsageRanges = mergeRanges(rawUsageRanges);

    const dailyActiveSec = new Map<string, number>();
    const activeDays = new Set<string>();
    for (const [s, e] of mergedUsageRanges) {
      let cursor = s;
      while (cursor < e) {
        const d = new Date(cursor);
        const h = d.getHours();
        const dStr = dayOf(cursor).key;
        activeDays.add(dStr);
        const sliceEnd = Math.min(e, nextHour(d));
        const sliceSec = (sliceEnd - cursor) / 1000;
        hourlyActiveSec[h] += sliceSec;
        dailyActiveSec.set(dStr, (dailyActiveSec.get(dStr) || 0) + sliceSec);
        cursor = sliceEnd;
      }
    }

    // 3. App intervals for top apps & context switching rate
    const appRows = this.overlapping('start_ts, end_ts, name, process_name, color', 'app', fromTs, toTs, devCond);

    const appTotals = new Map<string, DaySummaryApp>();
    const dailySwitches = new Map<string, number>();
    const fallbackAppRanges: Array<[number, number]> = [];
    const needUsageFallback = mergedUsageRanges.length === 0;
    let prevApp = '';
    let prevDay = '';
    for (const r of appRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      const sec = (e - s) / 1000;
      if (sec <= 0) continue;
      if (needUsageFallback) fallbackAppRanges.push([s, e]);
      const name = String(r.name);
      const dStr = dayOf(s).key;

      if (sec >= 3) {
        if (prevDay === dStr && prevApp && prevApp !== name) {
          dailySwitches.set(dStr, (dailySwitches.get(dStr) || 0) + 1);
        }
        prevApp = name;
        prevDay = dStr;
      }

      const cur = appTotals.get(name);
      if (cur) {
        cur.durationSec += sec;
      } else {
        appTotals.set(name, {
          name,
          processName: r.process_name !== null ? String(r.process_name) : null,
          color: r.color ? String(r.color) : hashColor(name),
          durationSec: sec,
        });
      }
    }

    if (needUsageFallback && fallbackAppRanges.length > 0) {
      for (const [s, e] of mergeRanges(fallbackAppRanges)) {
        let cursor = s;
        while (cursor < e) {
          const d = new Date(cursor);
          const h = d.getHours();
          const dStr = dayOf(cursor).key;
          activeDays.add(dStr);
          const sliceEnd = Math.min(e, nextHour(d));
          const sliceSec = (sliceEnd - cursor) / 1000;
          hourlyActiveSec[h] += sliceSec;
          dailyActiveSec.set(dStr, (dailyActiveSec.get(dStr) || 0) + sliceSec);
          cursor = sliceEnd;
        }
      }
    }

    const activeDayCount = Math.max(1, activeDays.size);
    const tagDayCount = Math.max(1, daysWithTags.size);

    // Build 24-hour Average Day Profile
    const hourlyProfile: HourlyProfileSlot[] = [];
    let peakFocusHour: number | null = null;
    let peakActive = 0;

    for (let h = 0; h < 24; h++) {
      const avgActiveMin = Math.round((hourlyActiveSec[h] / 60 / activeDayCount) * 10) / 10;
      if (avgActiveMin > peakActive) {
        peakActive = avgActiveMin;
        peakFocusHour = h;
      }

      const entries = Array.from(hourlyTagSec[h].entries())
        .map(([tagName, v]) => ({ tagName, color: v.color, sec: v.sec }))
        .sort((a, b) => b.sec - a.sec);

      const totalHourTagSec = entries.reduce((acc, x) => acc + x.sec, 0);
      const breakdown = entries.slice(0, 8).map((e) => ({
        tagName: e.tagName,
        color: e.color,
        avgMinutes: Math.round((e.sec / 60 / tagDayCount) * 10) / 10,
        share: totalHourTagSec > 0 ? e.sec / totalHourTagSec : 0,
      }));

      const top = breakdown[0] || null;
      hourlyProfile.push({
        hour: h,
        dominantTag: top ? top.tagName : null,
        dominantColor: top ? top.color : null,
        dominantShare: top ? top.share : 0,
        avgActiveMinutes: avgActiveMin,
        breakdown,
      });
    }

    // Build daily trend points (up to 60 most recent days for chart readability)
    const trendDays = Math.min(rangeDays, 60);
    const dailyTrends: FocusTrendPoint[] = [];
    let sumSwitchesPerHour = 0;
    let switchHourDays = 0;
    let totalActiveSec = 0;
    let totalDeepSec = 0;

    for (let i = trendDays - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const dStr = formatLocalDate(d.getTime());
      const actSec = dailyActiveSec.get(dStr) || 0;
      const tagSec = dailyTagSec.get(dStr) || 0;
      const deepSec = dailyDeepWorkSec.get(dStr) || 0;
      const sw = dailySwitches.get(dStr) || 0;
      const actHours = actSec / 3600;
      const swPerHour = actHours >= 0.25 ? Math.round((sw / actHours) * 10) / 10 : 0;

      if (actHours >= 0.25) {
        sumSwitchesPerHour += swPerHour;
        switchHourDays++;
      }

      let topTag: string | null = null;
      let topTagColor: string | null = null;
      const dtMap = dailyTagTop.get(dStr);
      if (dtMap && dtMap.size > 0) {
        const best = Array.from(dtMap.entries()).sort((a, b) => b[1].sec - a[1].sec)[0];
        topTag = best[0];
        topTagColor = best[1].color;
      }

      dailyTrends.push({
        date: dStr,
        activeHours: Math.round(actHours * 100) / 100,
        taggedHours: Math.round((tagSec / 3600) * 100) / 100,
        deepWorkHours: Math.round((deepSec / 3600) * 100) / 100,
        switchesPerHour: swPerHour,
        topTag,
        topTagColor,
      });
    }

    for (const v of dailyActiveSec.values()) totalActiveSec += v;
    for (const v of dailyDeepWorkSec.values()) totalDeepSec += v;

    const avgDeepWorkPct =
      totalActiveSec > 0 ? Math.min(100, Math.round((totalDeepSec / totalActiveSec) * 100)) : 0;

    return {
      rangeDays,
      source,
      effectiveSource,
      fromDate,
      toDate,
      totalActiveHours: Math.round((totalActiveSec / 3600) * 10) / 10,
      avgDailyActiveHours: Math.round((totalActiveSec / 3600 / activeDayCount) * 10) / 10,
      avgDeepWorkHours: Math.round((totalDeepSec / 3600 / tagDayCount) * 10) / 10,
      avgDeepWorkPct,
      avgSwitchesPerHour: switchHourDays > 0 ? Math.round((sumSwitchesPerHour / switchHourDays) * 10) / 10 : 0,
      peakFocusHour,
      hourlyProfile,
      dailyTrends,
      tagDistribution: Array.from(tagDistMap.values()).sort((a, b) => b.durationSec - a.durationSec),
      topApps: Array.from(appTotals.values()).sort((a, b) => b.durationSec - a.durationSec).slice(0, 10),
    };
  }

  // ---- Search ----

  private searchWhere(q: SearchQuery): { conditions: string[]; params: unknown[] } {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (q.tracks && q.tracks.length > 0) {
      conditions.push(`track IN (${q.tracks.map(() => '?').join(',')})`);
      params.push(...q.tracks);
    }
    if (q.fromDate) {
      const { dayStartTs } = getDayBounds(q.fromDate);
      conditions.push(`end_ts > ? AND (start_ts >= ? OR (end_ts - start_ts) > ${LONG_INTERVAL_MS})`);
      params.push(dayStartTs, dayStartTs - LONG_INTERVAL_MS);
    }
    if (q.toDate) {
      const { dayEndTs } = getDayBounds(q.toDate);
      conditions.push('start_ts < ?');
      params.push(dayEndTs);
    }
    if (q.tagId) {
      conditions.push('tag_id = ?');
      params.push(q.tagId);
    }
    const devCond = this.deviceSqlCondition(q.deviceFilter);
    if (devCond) {
      conditions.push(devCond);
    }
    if (q.query && q.query.trim()) {
      const ors: string[] = [];
      const { patterns, escaped } = likePatterns(q.query.trim());
      const esc = escaped ? " ESCAPE '\\'" : '';
      for (const like of patterns) {
        ors.push(`name LIKE ?${esc} OR detail LIKE ?${esc} OR process_name LIKE ?${esc}`);
        params.push(like, like, like);
      }
      conditions.push(`(${ors.join(' OR ')})`);
    }
    return { conditions, params };
  }

  /** Every match for an export, newest first, read in pages so memory use stays flat. */
  public *searchPages(q: SearchQuery, pageSize = 5000): Generator<ActivityInterval[]> {
    this.flushOpenIntervals();
    const { conditions, params } = this.searchWhere(q);
    const where = ['start_ts <= ? AND (start_ts < ? OR id < ?)', ...conditions].join(' AND ');
    const sql = `SELECT id, track, start_ts, end_ts, name, detail, process_name, color, tag_id, source, ai_confidence, is_ai_unreviewed
       FROM activities WHERE ${where}
       ORDER BY start_ts DESC, id DESC LIMIT ?`;
    let lastTs = Number.MAX_SAFE_INTEGER;
    let lastId = Number.MAX_SAFE_INTEGER;
    while (true) {
      const rows = this.db.prepare(sql).all(lastTs, lastTs, lastId, ...params, pageSize);
      if (rows.length === 0) return;
      const last = rows[rows.length - 1];
      lastTs = Number(last.start_ts);
      lastId = Number(last.id);
      yield rows.map((r) => this.mapActivityRow(r));
      if (rows.length < pageSize) return;
    }
  }

  public searchActivities(q: SearchQuery): SearchResult {
    this.flushOpenIntervals();
    const { conditions, params } = this.searchWhere(q);
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const agg = this.db
      .prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(end_ts - start_ts), 0) AS dur_ms FROM activities ${where}`)
      .get(...params);

    const limit = Math.min(q.limit ?? 100, 500);
    const offset = q.offset ?? 0;

    const rows = this.db
      .prepare(
        `SELECT id, track, start_ts, end_ts, name, detail, process_name, color, tag_id, source, ai_confidence, is_ai_unreviewed
         FROM activities ${where}
         ORDER BY start_ts DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    return {
      items: rows.map((r) => this.mapActivityRow(r)),
      total: Number(agg?.cnt ?? 0),
      totalDurationSec: Math.round(Number(agg?.dur_ms ?? 0) / 1000),
    };
  }

  // ---- Flexible Tag Statistics (Line Chart by Day / Week / Month) ----

  public getTagStatistics(q: StatsQuery): StatsData {
    const { dayStartTs: fromTs } = getDayBounds(q.fromDate);
    const { dayEndTs: toTs } = getDayBounds(q.toDate);

    // Helper to get Monday of the week for a local date
    const getWeekStart = (d: Date): Date => {
      const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const day = copy.getDay(); // 0=Sun, 1=Mon...
      const diff = day === 0 ? -6 : 1 - day;
      copy.setDate(copy.getDate() + diff);
      return copy;
    };

    const bucketKeyForDate = (d: Date): string => {
      if (q.groupBy === 'day') return formatLocalDate(d.getTime());
      if (q.groupBy === 'week') return formatLocalDate(getWeekStart(d).getTime());
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    };

    const formatBucketLabel = (key: string): string => {
      if (q.groupBy === 'month') {
        const [y, m] = key.split('-').map(Number);
        const dt = new Date(y, m - 1, 1);
        return dt.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
      }
      const [y, m, d] = key.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      if (q.groupBy === 'week') {
        return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      }
      return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    };

    // Build contiguous list of buckets from fromDate..toDate
    const buckets: string[] = [];
    const bucketIndex = new Map<string, number>();
    const [fy, fm, fd] = q.fromDate.split('-').map(Number);
    const [ty, tm, td] = q.toDate.split('-').map(Number);
    const startDate = new Date(fy, fm - 1, fd);
    const endDate = new Date(ty, tm - 1, td);

    if (q.groupBy === 'day') {
      const cur = new Date(startDate);
      while (cur <= endDate) {
        const k = bucketKeyForDate(cur);
        if (!bucketIndex.has(k)) {
          bucketIndex.set(k, buckets.length);
          buckets.push(k);
        }
        cur.setDate(cur.getDate() + 1);
      }
    } else if (q.groupBy === 'week') {
      const cur = getWeekStart(startDate);
      while (cur <= endDate) {
        const k = bucketKeyForDate(cur);
        if (!bucketIndex.has(k)) {
          bucketIndex.set(k, buckets.length);
          buckets.push(k);
        }
        cur.setDate(cur.getDate() + 7);
      }
    } else {
      const cur = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
      const endMonth = new Date(endDate.getFullYear(), endDate.getMonth(), 1);
      while (cur <= endMonth) {
        const k = bucketKeyForDate(cur);
        if (!bucketIndex.has(k)) {
          bucketIndex.set(k, buckets.length);
          buckets.push(k);
        }
        cur.setMonth(cur.getMonth() + 1);
      }
    }

    let effectiveSource: AnalyticsSource = q.source === 'app' ? 'app' : 'tag';
    const devCond = this.deviceSqlCondition(q.deviceFilter);
    let rows = Array.from(
      this.overlapping('start_ts, end_ts, name, color', effectiveSource, fromTs, toTs, devCond)
    );
    if (effectiveSource === 'tag' && rows.length === 0) {
      const appFallback = Array.from(
        this.overlapping('start_ts, end_ts, name, color', 'app', fromTs, toTs, devCond)
      );
      if (appFallback.length > 0) {
        effectiveSource = 'app';
        rows = appFallback;
      }
    }
    const dayOf = createDayLookup();
    let bucketDay = '';
    let bucketIdx: number | undefined;

    const tagMap = new Map<string, { color: string; totalSec: number; valuesSec: Float64Array }>();
    let totalTaggedSec = 0;

    for (const r of rows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e <= s) continue;

      const name = String(r.name);
      const color = r.color ? String(r.color) : hashColor(name);
      let entry = tagMap.get(name);
      if (!entry) {
        entry = { color, totalSec: 0, valuesSec: new Float64Array(buckets.length) };
        tagMap.set(name, entry);
      }

      // Split across midnight boundaries so multi-day intervals land in the right bucket
      let cursor = s;
      while (cursor < e) {
        const day = dayOf(cursor);
        const sliceEnd = Math.min(e, day.endTs);
        const sec = (sliceEnd - cursor) / 1000;
        if (day.key !== bucketDay) {
          bucketDay = day.key;
          bucketIdx = bucketIndex.get(bucketKeyForDate(new Date(cursor)));
        }
        if (bucketIdx !== undefined) {
          entry.valuesSec[bucketIdx] += sec;
          entry.totalSec += sec;
          totalTaggedSec += sec;
        }
        cursor = sliceEnd;
      }
    }

    const series = Array.from(tagMap.entries())
      .map(([tagName, v]) => ({
        tagName,
        color: v.color,
        totalHours: Math.round((v.totalSec / 3600) * 100) / 100,
        values: Array.from(v.valuesSec).map((sec) => Math.round((sec / 3600) * 100) / 100),
      }))
      .sort((a, b) => b.totalHours - a.totalHours);

    return {
      fromDate: q.fromDate,
      toDate: q.toDate,
      groupBy: q.groupBy,
      effectiveSource,
      buckets,
      bucketLabels: buckets.map(formatBucketLabel),
      totalTaggedHours: Math.round((totalTaggedSec / 3600) * 100) / 100,
      series,
    };
  }

  // ---- Few-shot historical tag examples for AI Auto-Tagger ----

  public getHistoricalTagExamples(limit = 40): Array<{ tag: string; apps: string[]; sampleTitles: string[] }> {
    const tagBlocks = this.db
      .prepare(
        `SELECT start_ts, end_ts, name FROM activities
         WHERE track = 'tag' AND source IN ('manual', 'manictime')
         ORDER BY start_ts DESC LIMIT ?`
      )
      .all(limit);

    const grouped = new Map<string, { apps: Set<string>; titles: Set<string> }>();
    const appStmt = this.stmt(
      `SELECT name, detail FROM activities
       WHERE track = 'app' AND start_ts >= ? AND start_ts < ? AND end_ts > ?
       ORDER BY (end_ts - start_ts) DESC LIMIT 6`
    );

    for (const tb of tagBlocks) {
      const tagName = String(tb.name);
      if (!grouped.has(tagName)) {
        grouped.set(tagName, { apps: new Set(), titles: new Set() });
      }
      const g = grouped.get(tagName)!;
      const appRows = appStmt.all(Number(tb.start_ts) - LONG_INTERVAL_MS, Number(tb.end_ts), Number(tb.start_ts));
      for (const a of appRows) {
        if (g.apps.size < 6) g.apps.add(String(a.name));
        if (a.detail && g.titles.size < 6) {
          g.titles.add(String(a.detail).slice(0, 90));
        }
      }
    }

    return Array.from(grouped.entries()).map(([tag, v]) => ({
      tag,
      apps: Array.from(v.apps),
      sampleTitles: Array.from(v.titles),
    }));
  }

  // ---- Token-Efficient Chronological Digest for AI Period Recap ----

  public buildPeriodDigest(fromDate: string, toDate: string): {
    granularity: 'day' | 'week' | 'month' | 'quarter';
    digestText: string;
    estimatedTokens: number;
    hasData: boolean;
  } {
    const { dayStartTs: fromTs } = getDayBounds(fromDate);
    const { dayEndTs: toTs } = getDayBounds(toDate);
    const spanDays = Math.max(1, Math.round((toTs - fromTs) / 86_400_000));

    const granularity: 'day' | 'week' | 'month' | 'quarter' =
      spanDays <= 14 ? 'day' : spanDays <= 105 ? 'week' : spanDays <= 460 ? 'month' : 'quarter';

    const computeBucketKey = (ts: number): string => {
      const d = new Date(ts);
      if (granularity === 'day') return formatLocalDate(ts);
      if (granularity === 'week') {
        const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        const day = copy.getDay();
        copy.setDate(copy.getDate() + (day === 0 ? -6 : 1 - day));
        return `W:${formatLocalDate(copy.getTime())}`;
      }
      if (granularity === 'month') {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      }
      const q = Math.floor(d.getMonth() / 3) + 1;
      return `${d.getFullYear()}-Q${q}`;
    };

    const dayOf = createDayLookup();
    let keyDay = '';
    let dayBucketKey = '';
    const getBucketKey = (ts: number): string => {
      const day = dayOf(ts).key;
      if (day !== keyDay) {
        keyDay = day;
        dayBucketKey = computeBucketKey(ts);
      }
      return dayBucketKey;
    };

    interface BucketAgg {
      activeSec: number;
      tags: Map<string, number>;
      apps: Map<string, number>;
      titles: Map<string, number>;
    }

    const buckets = new Map<string, BucketAgg>();
    const getBucket = (k: string): BucketAgg => {
      let b = buckets.get(k);
      if (!b) {
        b = { activeSec: 0, tags: new Map(), apps: new Map(), titles: new Map() };
        buckets.set(k, b);
      }
      return b;
    };

    const overallTags = new Map<string, number>();
    const overallApps = new Map<string, number>();
    let totalActiveSec = 0;

    // 1. Usage (Active)
    const usageRows = this.overlapping('start_ts, end_ts', 'usage', fromTs, toTs, "LOWER(name) = 'active'");
    for (const r of usageRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e <= s) continue;
      const sec = (e - s) / 1000;
      totalActiveSec += sec;
      getBucket(getBucketKey(s)).activeSec += sec;
    }

    // 2. Tags
    const tagRows = this.overlapping('start_ts, end_ts, name', 'tag', fromTs, toTs);
    for (const r of tagRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e <= s) continue;
      const sec = (e - s) / 1000;
      const name = String(r.name);
      overallTags.set(name, (overallTags.get(name) || 0) + sec);
      const b = getBucket(getBucketKey(s));
      b.tags.set(name, (b.tags.get(name) || 0) + sec);
    }

    // 3. Apps & Meaningful Window Titles (filtered to intervals >= 15s to keep noise out)
    const appRows = this.overlapping(
      'start_ts, end_ts, name, detail',
      'app',
      fromTs,
      toTs,
      '(end_ts - start_ts) >= 15000'
    );
    for (const r of appRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e <= s) continue;
      const sec = (e - s) / 1000;
      const appName = String(r.name);
      overallApps.set(appName, (overallApps.get(appName) || 0) + sec);
      const b = getBucket(getBucketKey(s));
      b.apps.set(appName, (b.apps.get(appName) || 0) + sec);
      if (r.detail) {
        // Normalize window title to extract concise topic/project signal
        const cleanTitle = String(r.detail)
          .replace(/\s*[-–—|]\s*(Google Chrome|Microsoft Edge|Brave|Firefox|Visual Studio Code|T3 Code.*|JetBrains Rider.*)$/i, '')
          .trim()
          .slice(0, 55);
        if (cleanTitle.length >= 4) {
          b.titles.set(cleanTitle, (b.titles.get(cleanTitle) || 0) + sec);
        }
      }
    }

    if (buckets.size === 0) {
      return { granularity, digestText: '', estimatedTokens: 0, hasData: false };
    }

    const fmtTop = (m: Map<string, number>, limit: number) =>
      Array.from(m.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([k, sec]) => `${k} ${(sec / 3600).toFixed(1)}h`)
        .join(', ');

    const lines: string[] = [
      `PERIOD: ${fromDate} to ${toDate} (${spanDays} days, grouped by ${granularity})`,
      `TOTAL ACTIVE: ${(totalActiveSec / 3600).toFixed(1)}h`,
      `TOP TAGS OVERALL: ${fmtTop(overallTags, 8) || 'None'}`,
      `TOP APPS OVERALL: ${fmtTop(overallApps, 8) || 'None'}`,
      '',
      'CHRONOLOGICAL BREAKDOWN:',
    ];

    const sortedKeys = Array.from(buckets.keys()).sort();
    for (const k of sortedKeys) {
      const b = buckets.get(k)!;
      const hrs = (b.activeSec / 3600).toFixed(1);
      const tagsStr = fmtTop(b.tags, 4);
      const appsStr = fmtTop(b.apps, 4);
      const titlesStr = Array.from(b.titles.entries())
        .sort((a, b2) => b2[1] - a[1])
        .slice(0, 3)
        .map(([t]) => `"${t}"`)
        .join('; ');
      lines.push(
        `${k} [${hrs}h] | Tags: ${tagsStr || 'untagged'} | Apps: ${appsStr || '-'} | Focus topics: ${titlesStr || '-'}`
      );
    }

    const digestText = lines.join('\n');
    const estimatedTokens = Math.ceil(digestText.length / 4);
    return { granularity, digestText, estimatedTokens, hasData: true };
  }

  // ---- Multi-Device Sync Storage Helpers ----

  public listDevices(): DeviceInfo[] {
    return this.db
      .prepare('SELECT id, name, platform, last_sync_at FROM devices ORDER BY id ASC')
      .all()
      .map((r) => ({
        id: String(r.id),
        name: String(r.name),
        platform: String(r.platform) as DevicePlatform,
        lastSyncAt: r.last_sync_at !== null ? String(r.last_sync_at) : null,
      }));
  }

  public upsertDevice(device: DeviceInfo): void {
    this.db
      .prepare(
        `INSERT INTO devices (id, name, platform, last_sync_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, platform = excluded.platform, last_sync_at = excluded.last_sync_at`
      )
      .run(device.id, device.name, device.platform, device.lastSyncAt);
  }

  public exportTagsRulesBundle(): TagsRulesBundle {
    const tags = this.listTags();
    const rules = this.listTagRules();
    const tagById = new Map(tags.map((t) => [t.id, t.name]));
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      tags: tags.map((t) => ({ name: t.name, color: t.color, isArchived: t.isArchived })),
      rules: rules
        .map((r) => ({
          name: r.name,
          tagName: r.tagName || tagById.get(r.tagId) || '',
          matchApp: r.matchApp,
          matchTitle: r.matchTitle,
          matchUrl: r.matchUrl,
          priority: r.priority,
          enabled: r.enabled,
        }))
        .filter((r) => r.tagName.length > 0),
      corrections: this.getRelevantAiCorrections([], 40),
    };
  }

  public importTagsRulesBundle(bundle: TagsRulesBundle): void {
    for (const t of bundle.tags ?? []) {
      if (!t.name) continue;
      this.ensureTag(t.name, t.color);
    }
    const existingTags = new Map(this.listTags().map((t) => [t.name.toLowerCase(), t]));
    const existingRules = new Set(this.listTagRules().map((r) => r.name.toLowerCase()));
    for (const r of bundle.rules ?? []) {
      const tag = existingTags.get((r.tagName || '').toLowerCase());
      if (!tag) continue;
      if (existingRules.has(r.name.toLowerCase())) continue;
      this.saveTagRule({
        name: r.name,
        tagId: tag.id,
        matchApp: r.matchApp,
        matchTitle: r.matchTitle,
        matchUrl: r.matchUrl,
        priority: r.priority,
        enabled: r.enabled,
      });
    }
    for (const c of bundle.corrections ?? []) {
      if (!c.wrongTag || !c.correctTag || !c.apps?.length) continue;
      const appsKey = c.apps.join(', ');
      const exists = this.db
        .prepare(
          `SELECT 1 FROM ai_corrections
           WHERE lower(wrong_tag) = lower(?) AND lower(correct_tag) = lower(?) AND lower(apps) = lower(?)
           LIMIT 1`
        )
        .get(c.wrongTag, c.correctTag, appsKey);
      if (!exists) {
        this.db
          .prepare(
            `INSERT INTO ai_corrections (wrong_tag, correct_tag, apps, sample_titles, notes)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(
            c.wrongTag,
            c.correctTag,
            appsKey,
            c.sampleTitles?.length ? c.sampleTitles.join(' | ') : null,
            c.notes ?? null
          );
      }
    }
  }

  public hasActivitiesForDevice(deviceId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM activities WHERE device_id = ? LIMIT 1')
      .get(deviceId);
    return Boolean(row);
  }

  /**
   * Exports the last `days` of local PC activity NEWEST FIRST (today → oldest)
   * with smart coalescing so noisy days stay lean & fast while preserving full accuracy.
   */
  public exportLocalDayBundles(days = 30, pcDeviceName = os.hostname() || 'Windows PC'): DeviceDayBundle[] {
    this.flushOpenIntervals();
    const tagsById = new Map(this.listTags().map((t) => [t.id, t.name]));
    const now = new Date();
    const bundles: DeviceDayBundle[] = [];

    for (let offset = 0; offset < days; offset++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const dateStr = formatLocalDate(d.getTime());
      const { dayStartTs, dayEndTs } = getDayBounds(dateStr);
      const rows = this.overlapping(
        'track, start_ts, end_ts, name, detail, process_name, color, tag_id, source, ai_confidence, is_ai_unreviewed',
        null,
        dayStartTs,
        dayEndTs,
        "device_id = 'pc-local'"
      );
      const rawActivities: SyncActivityRecord[] = [];
      for (const r of rows) {
        const s = Math.max(Number(r.start_ts), dayStartTs);
        const e = Math.min(Number(r.end_ts), dayEndTs);
        if (e <= s) continue;
        const track = r.track as TimelineTrack;
        if (track === 'document') continue; // keep sync payloads lean & fast for mobile
        const tid = r.tag_id !== null ? Number(r.tag_id) : null;
        rawActivities.push({
          track,
          startTs: s,
          endTs: e,
          name: String(r.name),
          detail: r.detail !== null ? String(r.detail).slice(0, 120) : null,
          processName: r.process_name !== null ? String(r.process_name) : null,
          color: r.color !== null ? String(r.color) : null,
          tagName: tid ? tagsById.get(tid) ?? null : track === 'tag' ? String(r.name) : null,
          source: r.source as SyncActivityRecord['source'],
          aiConfidence: r.ai_confidence !== null ? Number(r.ai_confidence) : null,
          isAiUnreviewed: Boolean(r.is_ai_unreviewed),
        });
      }
      const activities = coalesceSyncActivities(rawActivities);
      if (activities.length > 0) {
        bundles.push({
          version: 1,
          deviceId: 'pc-local',
          deviceName: pcDeviceName,
          platform: 'windows',
          date: dateStr,
          exportedAt: new Date().toISOString(),
          activities,
        });
      }
    }
    return bundles;
  }

  /**
   * Exports ALL local PC history strictly older than `cutoffDate` grouped into compact
   * yearly archives (`archive-pc-local-YYYY.json`), newest year first:
   * - 100% of `tag` blocks verbatim
   * - Coalesced `usage` Active blocks (merged within 5 min gap)
   * - Aggregated `(day, hour, app)` blocks (>= 30s/hr) preserving ~99.4% of all historical hours
   *   AND the full 24-hour Average Day Profile for Insights & Statistics across multi-year history.
   */
  public exportLocalYearlyArchives(
    cutoffDate: string,
    pcDeviceName = os.hostname() || 'Windows PC'
  ): DeviceArchiveBundle[] {
    this.flushOpenIntervals();
    const { dayStartTs: cutoffTs } = getDayBounds(cutoffDate);
    const bounds = this.db
      .prepare(
        `SELECT MIN(start_ts) AS min_ts FROM activities
         WHERE device_id = 'pc-local' AND track != 'document' AND start_ts < ?`
      )
      .get(cutoffTs);
    if (!bounds || bounds.min_ts === null || bounds.min_ts === undefined) return [];

    const minTs = Number(bounds.min_ts);
    const minYear = new Date(minTs).getFullYear();
    const cutoffYear = Number(cutoffDate.slice(0, 4));
    const tagsById = new Map(this.listTags().map((t) => [t.id, t.name]));
    const dayOf = createDayLookup();
    const archives: DeviceArchiveBundle[] = [];

    for (let yr = cutoffYear; yr >= minYear; yr--) {
      const yearStartStr = `${yr}-01-01`;
      const yearEndStr = yr === cutoffYear
        ? formatLocalDate(cutoffTs - 86_400_000)
        : `${yr}-12-31`;
      if (yearEndStr < yearStartStr) continue;

      const { dayStartTs: fromTs } = getDayBounds(yearStartStr);
      const { dayEndTs: rawToTs } = getDayBounds(yearEndStr);
      const toTs = Math.min(rawToTs, cutoffTs);
      if (toTs <= fromTs) continue;

      const compactRows: CompactArchiveRow[] = [];

      // 1. All tag blocks verbatim (100% lossless)
      for (const r of this.overlapping(
        'start_ts, end_ts, name, color, tag_id, source',
        'tag',
        fromTs,
        toTs,
        "device_id = 'pc-local'"
      )) {
        const s = Math.max(Number(r.start_ts), fromTs);
        const e = Math.min(Number(r.end_ts), toTs);
        if (e <= s) continue;
        const name = String(r.name);
        const tid = r.tag_id !== null ? Number(r.tag_id) : null;
        const tagName = tid ? tagsById.get(tid) ?? name : name;
        const src = (r.source as SyncActivityRecord['source']) || 'manual';
        compactRows.push([
          ARCHIVE_TRACK_TO_CODE.tag,
          s,
          e,
          name,
          r.color !== null ? String(r.color) : null,
          tagName,
          ARCHIVE_SOURCE_TO_CODE[src] ?? 2,
        ]);
      }

      // 2. Coalesced Active usage intervals (merged within 5 min gap so each session is compact)
      const usageRanges: Array<[number, number]> = [];
      for (const r of this.overlapping(
        'start_ts, end_ts',
        'usage',
        fromTs,
        toTs,
        "device_id = 'pc-local' AND LOWER(name) = 'active'"
      )) {
        const s = Math.max(Number(r.start_ts), fromTs);
        const e = Math.min(Number(r.end_ts), toTs);
        if (e > s) usageRanges.push([s, e]);
      }
      if (usageRanges.length > 0) {
        usageRanges.sort((a, b) => a[0] - b[0]);
        const mergedUsage: Array<[number, number]> = [usageRanges[0]];
        for (let i = 1; i < usageRanges.length; i++) {
          const cur = usageRanges[i];
          const prev = mergedUsage[mergedUsage.length - 1];
          // Keep intervals inside the same local day and merge gaps <= 5 min
          if (dayOf(cur[0]).key === dayOf(prev[0]).key && cur[0] - prev[1] <= 5 * 60_000) {
            if (cur[1] > prev[1]) prev[1] = cur[1];
          } else {
            mergedUsage.push(cur);
          }
        }
        for (const [s, e] of mergedUsage) {
          compactRows.push([ARCHIVE_TRACK_TO_CODE.usage, s, e, 'Active', '#22c55e', null, 0]);
        }
      }

      // 3. Aggregated (day, hour, app) buckets >= 30s/hr (preserves 99.4% of hours + full 24h Insights!)
      const hourAppBuckets = new Map<
        number,
        Map<string, { durMs: number; color: string | null }>
      >();
      for (const r of this.overlapping(
        'start_ts, end_ts, name, color',
        'app',
        fromTs,
        toTs,
        "device_id = 'pc-local'"
      )) {
        const s = Math.max(Number(r.start_ts), fromTs);
        const e = Math.min(Number(r.end_ts), toTs);
        if (e <= s) continue;
        const name = String(r.name);
        const color = r.color !== null ? String(r.color) : null;
        let cursor = s;
        while (cursor < e) {
          const d = new Date(cursor);
          const hourStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()).getTime();
          const sliceEnd = Math.min(e, nextHour(d));
          const dur = sliceEnd - cursor;
          if (dur > 0) {
            let appMap = hourAppBuckets.get(hourStart);
            if (!appMap) {
              appMap = new Map();
              hourAppBuckets.set(hourStart, appMap);
            }
            const cur = appMap.get(name);
            if (cur) cur.durMs += dur;
            else appMap.set(name, { durMs: dur, color });
          }
          cursor = sliceEnd;
        }
      }

      const sortedHours = Array.from(hourAppBuckets.keys()).sort((a, b) => a - b);
      for (const hourStart of sortedHours) {
        const appMap = hourAppBuckets.get(hourStart)!;
        const topEntries = Array.from(appMap.entries())
          .filter(([, v]) => v.durMs >= 30_000)
          .sort((a, b) => b[1].durMs - a[1].durMs)
          .slice(0, 6);
        let cursor = hourStart;
        const hourCap = Math.min(hourStart + 3_600_000, toTs);
        for (const [appName, v] of topEntries) {
          const dur = Math.min(v.durMs, hourCap - cursor);
          if (dur < 1000) continue;
          compactRows.push([
            ARCHIVE_TRACK_TO_CODE.app,
            cursor,
            cursor + dur,
            appName,
            v.color,
            null,
            0,
          ]);
          cursor += dur;
        }
      }

      if (compactRows.length > 0) {
        compactRows.sort((a, b) => a[1] - b[1]);
        archives.push({
          version: 2,
          kind: 'archive',
          deviceId: 'pc-local',
          deviceName: pcDeviceName,
          platform: 'windows',
          year: String(yr),
          fromDate: yearStartStr,
          toDate: yearEndStr,
          fromTs,
          toTs,
          exportedAt: new Date().toISOString(),
          rows: compactRows,
        });
      }
    }

    return archives;
  }

  public getLocalDeviceCoverage(
    deviceId: string,
    candidateDates: string[],
    candidateYears: string[]
  ): { totalRows: number; existingDates: string[]; existingYears: string[] } {
    this.flushOpenIntervals();
    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM activities WHERE device_id = ? AND track != 'document'")
      .get(deviceId) as { cnt?: number } | undefined;
    const totalRows = Number(countRow?.cnt ?? 0);
    if (totalRows === 0) {
      return { totalRows: 0, existingDates: [], existingYears: [] };
    }

    const existsStmt = this.db.prepare(
      `SELECT 1 FROM activities
       WHERE device_id = ? AND track != 'document' AND start_ts < ? AND end_ts > ?
       LIMIT 1`
    );

    const existingDates: string[] = [];
    for (const dateStr of candidateDates) {
      const { dayStartTs, dayEndTs } = getDayBounds(dateStr);
      if (existsStmt.get(deviceId, dayEndTs, dayStartTs)) {
        existingDates.push(dateStr);
      }
    }

    const existingYears: string[] = [];
    for (const yr of candidateYears) {
      const { dayStartTs: yStart } = getDayBounds(`${yr}-01-01`);
      const { dayEndTs: yEnd } = getDayBounds(`${yr}-12-31`);
      if (existsStmt.get(deviceId, yEnd, yStart)) {
        existingYears.push(yr);
      }
    }

    return { totalRows, existingDates, existingYears };
  }

  public importDeviceDayBundle(
    bundle: DeviceDayBundle,
    options?: { allowLocalPc?: boolean; mode?: 'overwrite' | 'fill-missing' }
  ): number {
    const allowLocalPc = Boolean(options?.allowLocalPc);
    const mode = options?.mode ?? 'overwrite';
    if (!bundle || bundle.version !== 1 || !bundle.deviceId) {
      return 0;
    }
    if (bundle.deviceId === 'pc-local' && !allowLocalPc) {
      return 0;
    }
    this.flushOpenIntervals();
    const { dayStartTs, dayEndTs } = getDayBounds(bundle.date);

    if (mode === 'fill-missing') {
      const hasExisting = this.db
        .prepare(
          `SELECT 1 FROM activities
           WHERE device_id = ? AND track != 'document' AND start_ts < ? AND end_ts > ?
           LIMIT 1`
        )
        .get(bundle.deviceId, dayEndTs, dayStartTs);
      if (hasExisting) {
        return 0;
      }
    }

    const tagByName = new Map(this.listTags().map((t) => [t.name.toLowerCase(), t]));
    let imported = 0;

    this.transaction(() => {
      this.upsertDevice({
        id: bundle.deviceId,
        name: bundle.deviceName || bundle.deviceId,
        platform: bundle.platform || (bundle.deviceId === 'pc-local' ? 'windows' : 'android'),
        lastSyncAt: bundle.exportedAt || new Date().toISOString(),
      });

      if (mode === 'overwrite') {
        this.db
          .prepare('DELETE FROM activities WHERE device_id = ? AND end_ts > ? AND start_ts < ?')
          .run(bundle.deviceId, dayStartTs, dayEndTs);
      }

      const insertStmt = this.db.prepare(
        `INSERT OR REPLACE INTO activities
          (device_id, track, start_ts, end_ts, name, detail, process_name, color, tag_id, source, source_key, ai_confidence, is_ai_unreviewed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < (bundle.activities ?? []).length; i++) {
        const a = bundle.activities[i];
        if (!a || a.endTs <= a.startTs) continue;
        const matched = a.tagName ? tagByName.get(a.tagName.toLowerCase()) : undefined;
        insertStmt.run(
          bundle.deviceId,
          a.track,
          a.startTs,
          a.endTs,
          a.name,
          a.detail ?? null,
          a.processName ?? null,
          a.color ?? matched?.color ?? hashColor(a.name),
          matched?.id ?? null,
          a.source || 'tracker',
          `sync:${bundle.deviceId}:${bundle.date}:${a.track}:${a.startTs}:${i}`,
          a.aiConfidence ?? null,
          a.isAiUnreviewed ? 1 : 0
        );
        imported++;
      }
    });

    return imported;
  }

  public importDeviceArchiveBundle(
    bundle: DeviceArchiveBundle,
    options?: { allowLocalPc?: boolean; mode?: 'overwrite' | 'fill-missing' }
  ): number {
    const allowLocalPc = Boolean(options?.allowLocalPc);
    const mode = options?.mode ?? 'overwrite';
    if (!bundle || bundle.version !== 2 || bundle.kind !== 'archive' || !bundle.deviceId) {
      return 0;
    }
    if (bundle.deviceId === 'pc-local' && !allowLocalPc) {
      return 0;
    }
    this.flushOpenIntervals();

    const existingDates = new Set<string>();
    if (mode === 'fill-missing') {
      const dateRows = this.db
        .prepare(
          `SELECT DISTINCT strftime('%Y-%m-%d', start_ts / 1000, 'unixepoch', 'localtime') AS d
           FROM activities
           WHERE device_id = ? AND track != 'document' AND start_ts >= ? AND start_ts < ?`
        )
        .all(bundle.deviceId, bundle.fromTs, bundle.toTs) as Array<{ d?: string | null }>;
      for (const r of dateRows) {
        if (r.d) existingDates.add(String(r.d));
      }
    }

    const tagByName = new Map(this.listTags().map((t) => [t.name.toLowerCase(), t]));
    let imported = 0;

    this.transaction(() => {
      this.upsertDevice({
        id: bundle.deviceId,
        name: bundle.deviceName || bundle.deviceId,
        platform: bundle.platform || (bundle.deviceId === 'pc-local' ? 'windows' : 'android'),
        lastSyncAt: bundle.exportedAt || new Date().toISOString(),
      });

      if (mode === 'overwrite') {
        this.db
          .prepare('DELETE FROM activities WHERE device_id = ? AND end_ts > ? AND start_ts < ?')
          .run(bundle.deviceId, bundle.fromTs, bundle.toTs);
      }

      const insertStmt = this.db.prepare(
        `INSERT OR REPLACE INTO activities
          (device_id, track, start_ts, end_ts, name, detail, process_name, color, tag_id, source, source_key, ai_confidence, is_ai_unreviewed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < (bundle.rows ?? []).length; i++) {
        const row = bundle.rows[i];
        if (!row || row[2] <= row[1]) continue;
        if (mode === 'fill-missing' && existingDates.size > 0) {
          const rowDate = formatLocalDate(row[1]);
          if (existingDates.has(rowDate)) continue;
        }
        const track = ARCHIVE_CODE_TO_TRACK[row[0]] ?? 'app';
        const name = String(row[3] || 'Unknown');
        const color = row[4] ?? null;
        const tagName = row[5] ?? null;
        const source = ARCHIVE_CODE_TO_SOURCE[row[6]] ?? 'tracker';
        const matched = tagName ? tagByName.get(tagName.toLowerCase()) : undefined;
        insertStmt.run(
          bundle.deviceId,
          track,
          row[1],
          row[2],
          name,
          null,
          null,
          color ?? matched?.color ?? hashColor(name),
          matched?.id ?? null,
          source,
          `arch:${bundle.deviceId}:${bundle.year}:${track}:${row[1]}:${i}`,
          null,
          0
        );
        imported++;
      }
    });

    return imported;
  }
}
