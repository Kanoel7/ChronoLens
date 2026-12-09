import fs from 'fs';
import path from 'path';
import { BackupInfo } from '../../shared/types';
import { ChronoDatabase } from '../db/database';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (location: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): { get(): Record<string, unknown> | undefined };
    close(): void;
  };
};

export class BackupService {
  private timer: NodeJS.Timeout | null = null;

  constructor(private chronoDb: ChronoDatabase) {}

  public startScheduler(): void {
    this.stopScheduler();
    // Check every 30 minutes if scheduled backup is due
    this.timer = setInterval(() => {
      this.checkAndRunScheduledBackup();
    }, 30 * 60 * 1000);
    // Also check 30s after startup
    setTimeout(() => this.checkAndRunScheduledBackup(), 30_000);
  }

  public stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public checkAndRunScheduledBackup(): void {
    const settings = this.chronoDb.getAppSettings();
    if (!settings.backupEnabled) return;

    const intervalMs = Math.max(1, settings.backupIntervalDays) * 24 * 60 * 60 * 1000;
    const lastMs = settings.lastBackupAt ? new Date(settings.lastBackupAt).getTime() : 0;
    if (!lastMs || Date.now() - lastMs >= intervalMs) {
      this.createBackup('auto');
    }
  }

  public listBackups(): BackupInfo[] {
    const settings = this.chronoDb.getAppSettings();
    if (!fs.existsSync(settings.backupDir)) return [];

    const files = fs
      .readdirSync(settings.backupDir)
      .filter((f) => f.endsWith('.db') && f.startsWith('chronolens-'))
      .map((filename) => {
        const fullPath = path.join(settings.backupDir, filename);
        const st = fs.statSync(fullPath);
        return {
          filename,
          path: fullPath,
          sizeBytes: st.size,
          createdAt: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return files;
  }

  public createBackup(kind: 'manual' | 'auto' | 'pre-restore' = 'manual'): { ok: boolean; backup?: BackupInfo; error?: string } {
    try {
      const settings = this.chronoDb.getAppSettings();
      fs.mkdirSync(settings.backupDir, { recursive: true });

      const now = new Date();
      const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const ms = String(now.getMilliseconds()).padStart(3, '0');
      const rand = Math.random().toString(36).slice(2, 6);
      const filename = `chronolens-${kind}-${stamp}-${ms}-${rand}.db`;
      const targetPath = path.join(settings.backupDir, filename);
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      const escaped = targetPath.replace(/'/g, "''");

      // Atomic hot backup via SQLite VACUUM INTO
      this.chronoDb.getRawDb().exec(`VACUUM INTO '${escaped}';`);

      // Verify backup integrity
      const verifyDb = new DatabaseSync(targetPath, { readOnly: true });
      const check = verifyDb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
      verifyDb.close();

      if (check?.integrity_check !== 'ok') {
        fs.unlinkSync(targetPath);
        throw new Error('Backup integrity_check failed');
      }

      if (kind !== 'pre-restore') {
        this.chronoDb.setSetting('lastBackupAt', new Date().toISOString());
        this.rotateBackups(settings.backupDir, settings.backupRetentionCount);
      }

      const st = fs.statSync(targetPath);
      return {
        ok: true,
        backup: {
          filename,
          path: targetPath,
          sizeBytes: st.size,
          createdAt: st.mtime.toISOString(),
        },
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private rotateBackups(backupDir: string, keepCount: number): void {
    const keep = Math.max(1, keepCount);
    const all = this.listBackups().filter((b) => !b.filename.includes('pre-restore'));
    if (all.length <= keep) return;

    for (const old of all.slice(keep)) {
      try {
        fs.unlinkSync(old.path);
      } catch {
        // ignore
      }
    }
  }

  public restoreBackup(backupPath: string): { ok: boolean; error?: string } {
    try {
      if (!fs.existsSync(backupPath)) {
        return { ok: false, error: 'Backup file does not exist' };
      }

      // 1. Verify source backup integrity first
      const verifyDb = new DatabaseSync(backupPath, { readOnly: true });
      const check = verifyDb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
      verifyDb.close();
      if (check?.integrity_check !== 'ok') {
        return { ok: false, error: 'Selected backup file failed integrity_check' };
      }

      // 2. Take an automatic safety backup of the current database
      this.createBackup('pre-restore');

      // 3. Swap database file cleanly
      const targetDbPath = this.chronoDb.getDbPath();
      this.chronoDb.close();

      // Remove stale WAL/SHM files if present
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(targetDbPath + suffix)) {
          fs.unlinkSync(targetDbPath + suffix);
        }
      }

      fs.copyFileSync(backupPath, targetDbPath);
      this.chronoDb.open();
      this.chronoDb.resetOpenTrackerIntervals();
      return { ok: true };
    } catch (err) {
      try {
        this.chronoDb.open();
      } catch {
        // ignore
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
