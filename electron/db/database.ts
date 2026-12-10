import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  ActivityInterval,
  AnalyticsSource,
  AppSettings,
  DaySummaryApp,
  DaySummaryTag,
  DayTimelineData,
  FocusTrendPoint,
  HourlyProfileSlot,
  InsightsData,
  SearchQuery,
  SearchResult,
  StatsData,
  StatsQuery,
  TagDefinition,
  TagRule,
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

export class ChronoDatabase {
  private db!: SqliteDb;
  private dataDir: string;
  private dbPath: string;

  // Active tracker state for coalescing contiguous ticks
  private openUsageId: number | null = null;
  private openUsageState: string | null = null;
  private openUsageEndTs = 0;

  private openAppId: number | null = null;
  private openAppKey: string | null = null;
  private openAppEndTs = 0;

  private openDocId: number | null = null;
  private openDocKey: string | null = null;
  private openDocEndTs = 0;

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
    return this.db;
  }

  public open(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA cache_size = -32000;
      PRAGMA temp_store = MEMORY;
      PRAGMA busy_timeout = 5000;
    `);
    this.runMigrations();
  }

  public close(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore
    }
    this.db.close();
  }

  public moveDataDir(newDir: string): { ok: boolean; error?: string } {
    try {
      const resolved = path.resolve(newDir);
      if (resolved.toLowerCase() === path.resolve(this.dataDir).toLowerCase()) {
        return { ok: true };
      }
      fs.mkdirSync(resolved, { recursive: true });
      const targetDbPath = path.join(resolved, 'chronolens.db');
      const escapedTarget = targetDbPath.replace(/'/g, "''");

      if (fs.existsSync(targetDbPath)) {
        fs.unlinkSync(targetDbPath);
      }
      this.db.exec(`VACUUM INTO '${escapedTarget}';`);

      // Verify integrity of copied DB
      const checkDb = new DatabaseSync(targetDbPath, { readOnly: true });
      const res = checkDb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
      checkDb.close();
      if (res?.integrity_check !== 'ok') {
        throw new Error('Integrity check failed on destination database');
      }

      this.close();
      this.dataDir = resolved;
      this.dbPath = targetDbPath;
      saveBootstrapConfig({ dataDir: resolved });
      this.open();
      this.resetOpenTrackerIntervals();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  public resetOpenTrackerIntervals(): void {
    this.openUsageId = null;
    this.openUsageState = null;
    this.openAppId = null;
    this.openAppKey = null;
    this.openDocId = null;
    this.openDocKey = null;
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

  public getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? String(row.value) : null;
  }

  public setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  public deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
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
        this.setSetting('aiApiKey', patch.aiApiKey.trim());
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
    const existing = this.db
      .prepare('SELECT id, name, color, parent_id, is_archived, created_at FROM tags WHERE LOWER(name) = LOWER(?)')
      .get(trimmed);
    if (existing) {
      return {
        id: Number(existing.id),
        name: String(existing.name),
        color: String(existing.color),
        parentId: existing.parent_id !== null ? Number(existing.parent_id) : null,
        isArchived: Boolean(existing.is_archived),
        createdAt: String(existing.created_at),
      };
    }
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

    const startTs = patch.startTs !== undefined ? Math.round(patch.startTs) : Number(row.start_ts);
    const endTs = patch.endTs !== undefined ? Math.round(patch.endTs) : Number(row.end_ts);
    const detail = patch.notes !== undefined ? patch.notes : (row.detail !== null ? String(row.detail) : null);
    const isAiUnreviewed = patch.confirmAi ? 0 : Number(row.is_ai_unreviewed);

    this.db
      .prepare(
        `UPDATE activities SET start_ts = ?, end_ts = ?, name = ?, detail = ?, color = ?, tag_id = ?, is_ai_unreviewed = ? WHERE id = ?`
      )
      .run(startTs, endTs, name, detail, color, tagId, isAiUnreviewed, id);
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
    const row = this.db.prepare('SELECT color FROM app_colors WHERE key = ?').get(key);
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
    const gapLimitMs = 15_000; // if >15s gap (sleep/restart), start new interval

    // 1. Computer Usage (Active / Away)
    const usageState = tick.isAway ? 'Away' : 'Active';
    const usageColor = tick.isAway ? '#52525b' : '#22c55e';
    if (this.openUsageId !== null && this.openUsageState === usageState && now - this.openUsageEndTs <= gapLimitMs) {
      this.db.prepare('UPDATE activities SET end_ts = ? WHERE id = ?').run(now, this.openUsageId);
      this.openUsageEndTs = now;
    } else {
      const res = this.db
        .prepare(
          `INSERT INTO activities (track, start_ts, end_ts, name, color, source) VALUES ('usage', ?, ?, ?, ?, 'tracker')`
        )
        .run(now, now + 1000, usageState, usageColor);
      this.openUsageId = Number(res.lastInsertRowid);
      this.openUsageState = usageState;
      this.openUsageEndTs = now + 1000;
    }

    if (tick.isAway) {
      // Do not extend active app/document while away
      this.openAppId = null;
      this.openAppKey = null;
      this.openDocId = null;
      this.openDocKey = null;
      return;
    }

    // 2. Application + Window Title
    const appName = tick.appName || tick.processName || 'Desktop';
    const appKey = `${tick.processName}||${appName}||${tick.windowTitle}`;
    if (this.openAppId !== null && this.openAppKey === appKey && now - this.openAppEndTs <= gapLimitMs) {
      this.db.prepare('UPDATE activities SET end_ts = ? WHERE id = ?').run(now, this.openAppId);
      this.openAppEndTs = now;
    } else {
      const color = this.getOrCreateAppColor(tick.processName, appName);
      const res = this.db
        .prepare(
          `INSERT INTO activities (track, start_ts, end_ts, name, detail, process_name, color, source)
           VALUES ('app', ?, ?, ?, ?, ?, ?, 'tracker')`
        )
        .run(now, now + 1000, appName, tick.windowTitle || null, tick.processName || null, color);
      this.openAppId = Number(res.lastInsertRowid);
      this.openAppKey = appKey;
      this.openAppEndTs = now + 1000;
    }

    // 3. Document / Browser URL
    if (tick.url) {
      let domain = tick.url;
      try {
        domain = new URL(tick.url).hostname.replace(/^www\./, '');
      } catch {
        // keep raw
      }
      const docKey = `${domain}||${tick.url}`;
      if (this.openDocId !== null && this.openDocKey === docKey && now - this.openDocEndTs <= gapLimitMs) {
        this.db.prepare('UPDATE activities SET end_ts = ? WHERE id = ?').run(now, this.openDocId);
        this.openDocEndTs = now;
      } else {
        const res = this.db
          .prepare(
            `INSERT INTO activities (track, start_ts, end_ts, name, detail, process_name, color, source)
             VALUES ('document', ?, ?, ?, ?, ?, ?, 'tracker')`
          )
          .run(now, now + 1000, domain, tick.url, tick.processName || null, hashColor(domain));
        this.openDocId = Number(res.lastInsertRowid);
        this.openDocKey = docKey;
        this.openDocEndTs = now + 1000;
      }
    } else {
      this.openDocId = null;
      this.openDocKey = null;
    }
  }

  // ---- Day Timeline Query ----

  private mapActivityRow(r: Record<string, unknown>, clipStart?: number, clipEnd?: number): ActivityInterval {
    let startTs = Number(r.start_ts);
    let endTs = Number(r.end_ts);
    if (clipStart !== undefined) startTs = Math.max(startTs, clipStart);
    if (clipEnd !== undefined) endTs = Math.min(endTs, clipEnd);
    return {
      id: Number(r.id),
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

  public getDayTimeline(dateStr: string): DayTimelineData {
    const { dayStartTs, dayEndTs } = getDayBounds(dateStr);
    const rows = this.db
      .prepare(
        `SELECT id, track, start_ts, end_ts, name, detail, process_name, color, tag_id, source, ai_confidence, is_ai_unreviewed
         FROM activities
         WHERE start_ts < ? AND end_ts > ?
         ORDER BY start_ts ASC`
      )
      .all(dayEndTs, dayStartTs);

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

  public getInsights(rangeDays: number, source: AnalyticsSource = 'tag'): InsightsData {
    const now = new Date();
    const toDate = formatLocalDate(now.getTime());
    const startD = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (rangeDays - 1), 0, 0, 0, 0);
    const fromDate = formatLocalDate(startD.getTime());
    const fromTs = startD.getTime();
    const toTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime() + 1;

    // 1. Primary track intervals (either 'tag' or 'app') for Hourly Average Profile + Distribution + Deep Work
    const primaryTrack = source === 'app' ? 'app' : 'tag';
    const tagRows = this.db
      .prepare(
        `SELECT start_ts, end_ts, name, color, tag_id, is_ai_unreviewed
         FROM activities
         WHERE track = ? AND start_ts < ? AND end_ts > ?
         ORDER BY start_ts ASC`
      )
      .all(primaryTrack, toTs, fromTs);

    // Track per-hour tag minutes and active days
    const hourlyTagSec: Array<Map<string, { color: string; sec: number }>> = Array.from({ length: 24 }, () => new Map());
    const hourlyActiveSec = new Float64Array(24);
    const daysWithTags = new Set<string>();
    const tagDistMap = new Map<string, DaySummaryTag>();
    const dailyTagSec = new Map<string, number>();
    const dailyDeepWorkSec = new Map<string, number>();
    const dailyTagTop = new Map<string, Map<string, { color: string; sec: number }>>();

    for (const r of tagRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e <= s) continue;

      const name = String(r.name);
      const color = r.color ? String(r.color) : hashColor(name);
      const tagId = r.tag_id !== null ? Number(r.tag_id) : null;
      const totalSec = (e - s) / 1000;
      const dStr = formatLocalDate(s);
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
        const nextHourTs = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h + 1, 0, 0, 0).getTime();
        const sliceEnd = Math.min(e, nextHourTs);
        const sliceSec = (sliceEnd - cursor) / 1000;
        const map = hourlyTagSec[h];
        const prev = map.get(name);
        map.set(name, { color, sec: (prev?.sec || 0) + sliceSec });
        cursor = sliceEnd;
      }
    }

    // 2. Usage intervals for active hours per day & per hour
    const usageRows = this.db
      .prepare(
        `SELECT start_ts, end_ts, name
         FROM activities
         WHERE track = 'usage' AND LOWER(name) = 'active' AND start_ts < ? AND end_ts > ?
         ORDER BY start_ts ASC`
      )
      .all(toTs, fromTs);

    const dailyActiveSec = new Map<string, number>();
    const activeDays = new Set<string>();
    for (const r of usageRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e <= s) continue;

      let cursor = s;
      while (cursor < e) {
        const d = new Date(cursor);
        const h = d.getHours();
        const dStr = formatLocalDate(cursor);
        activeDays.add(dStr);
        const nextHourTs = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h + 1, 0, 0, 0).getTime();
        const sliceEnd = Math.min(e, nextHourTs);
        const sliceSec = (sliceEnd - cursor) / 1000;
        hourlyActiveSec[h] += sliceSec;
        dailyActiveSec.set(dStr, (dailyActiveSec.get(dStr) || 0) + sliceSec);
        cursor = sliceEnd;
      }
    }

    // 3. App intervals for top apps & context switching rate
    const appRows = this.db
      .prepare(
        `SELECT start_ts, end_ts, name, process_name, color
         FROM activities
         WHERE track = 'app' AND start_ts < ? AND end_ts > ?
         ORDER BY start_ts ASC`
      )
      .all(toTs, fromTs);

    const appTotals = new Map<string, DaySummaryApp>();
    const dailySwitches = new Map<string, number>();
    let prevApp = '';
    let prevDay = '';
    for (const r of appRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      const sec = (e - s) / 1000;
      if (sec <= 0) continue;
      const name = String(r.name);
      const dStr = formatLocalDate(s);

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

    return {
      rangeDays,
      source,
      fromDate,
      toDate,
      totalActiveHours: Math.round((totalActiveSec / 3600) * 10) / 10,
      avgDailyActiveHours: Math.round((totalActiveSec / 3600 / activeDayCount) * 10) / 10,
      avgDeepWorkHours: Math.round((totalDeepSec / 3600 / tagDayCount) * 10) / 10,
      avgSwitchesPerHour: switchHourDays > 0 ? Math.round((sumSwitchesPerHour / switchHourDays) * 10) / 10 : 0,
      peakFocusHour,
      hourlyProfile,
      dailyTrends,
      tagDistribution: Array.from(tagDistMap.values()).sort((a, b) => b.durationSec - a.durationSec),
      topApps: Array.from(appTotals.values()).sort((a, b) => b.durationSec - a.durationSec).slice(0, 10),
    };
  }

  // ---- Search ----

  public searchActivities(q: SearchQuery): SearchResult {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (q.tracks && q.tracks.length > 0) {
      conditions.push(`track IN (${q.tracks.map(() => '?').join(',')})`);
      params.push(...q.tracks);
    }
    if (q.fromDate) {
      const { dayStartTs } = getDayBounds(q.fromDate);
      conditions.push('end_ts > ?');
      params.push(dayStartTs);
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
    if (q.query && q.query.trim()) {
      const like = `%${q.query.trim()}%`;
      conditions.push('(name LIKE ? OR detail LIKE ? OR process_name LIKE ?)');
      params.push(like, like, like);
    }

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

    const statsTrack = q.source === 'app' ? 'app' : 'tag';
    const rows = this.db
      .prepare(
        `SELECT start_ts, end_ts, name, color
         FROM activities
         WHERE track = ? AND start_ts < ? AND end_ts > ?
         ORDER BY start_ts ASC`
      )
      .all(statsTrack, toTs, fromTs);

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
        const d = new Date(cursor);
        const nextDayTs = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
        const sliceEnd = Math.min(e, nextDayTs);
        const sec = (sliceEnd - cursor) / 1000;
        const bKey = bucketKeyForDate(d);
        const idx = bucketIndex.get(bKey);
        if (idx !== undefined) {
          entry.valuesSec[idx] += sec;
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
    const appStmt = this.db.prepare(
      `SELECT name, detail FROM activities
       WHERE track = 'app' AND start_ts < ? AND end_ts > ?
       ORDER BY (end_ts - start_ts) DESC LIMIT 6`
    );

    for (const tb of tagBlocks) {
      const tagName = String(tb.name);
      if (!grouped.has(tagName)) {
        grouped.set(tagName, { apps: new Set(), titles: new Set() });
      }
      const g = grouped.get(tagName)!;
      const appRows = appStmt.all(Number(tb.end_ts), Number(tb.start_ts));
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

    const getBucketKey = (ts: number): string => {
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
    const usageRows = this.db
      .prepare(
        `SELECT start_ts, end_ts FROM activities
         WHERE track = 'usage' AND LOWER(name) = 'active' AND start_ts < ? AND end_ts > ?`
      )
      .all(toTs, fromTs);
    for (const r of usageRows) {
      const s = Math.max(Number(r.start_ts), fromTs);
      const e = Math.min(Number(r.end_ts), toTs);
      if (e <= s) continue;
      const sec = (e - s) / 1000;
      totalActiveSec += sec;
      getBucket(getBucketKey(s)).activeSec += sec;
    }

    // 2. Tags
    const tagRows = this.db
      .prepare(
        `SELECT start_ts, end_ts, name FROM activities
         WHERE track = 'tag' AND start_ts < ? AND end_ts > ?`
      )
      .all(toTs, fromTs);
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
    const appRows = this.db
      .prepare(
        `SELECT start_ts, end_ts, name, detail FROM activities
         WHERE track = 'app' AND start_ts < ? AND end_ts > ? AND (end_ts - start_ts) >= 15000`
      )
      .all(toTs, fromTs);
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
}
