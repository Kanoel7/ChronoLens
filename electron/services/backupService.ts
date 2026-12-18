import fs from 'fs';
import path from 'path';
import { Worker } from 'worker_threads';
import { BackupInfo } from '../../shared/types';
import { ChronoDatabase } from '../db/database';
import type { BackupWorkerInput } from './backupWorker';

function runBackupWorker(input: BackupWorkerInput): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'backupWorker.js'), { workerData: input });
    worker.once('message', (msg: { ok: boolean; error?: string }) => {
      if (msg.ok) resolve();
      else reject(new Error(msg.error || 'Backup failed'));
    });
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`Backup worker exited with code ${code}`)));
  });
}

export class BackupService {
  private timer: NodeJS.Timeout | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private scheduledRunning = false;

  constructor(private chronoDb: ChronoDatabase) {}

  public startScheduler(): void {
    this.stopScheduler();
    // Check every 30 minutes if scheduled backup is due
    this.timer = setInterval(() => {
      void this.checkAndRunScheduledBackup();
    }, 30 * 60 * 1000);
    // Also check 30s after startup
    this.startupTimer = setTimeout(() => void this.checkAndRunScheduledBackup(), 30_000);
  }

  public stopScheduler(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async checkAndRunScheduledBackup(): Promise<void> {
    const settings = this.chronoDb.getAppSettings();
    if (!settings.backupEnabled || this.scheduledRunning) return;

    const intervalMs = Math.max(1, settings.backupIntervalDays) * 24 * 60 * 60 * 1000;
    const lastMs = settings.lastBackupAt ? new Date(settings.lastBackupAt).getTime() : 0;
    if (!lastMs || Date.now() - lastMs >= intervalMs) {
      this.scheduledRunning = true;
      try {
        await this.createBackup('auto');
      } finally {
        this.scheduledRunning = false;
      }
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

  public async createBackup(
    kind: 'manual' | 'auto' | 'pre-restore' = 'manual'
  ): Promise<{ ok: boolean; backup?: BackupInfo; error?: string }> {
    let partialPath: string | null = null;
    try {
      const settings = this.chronoDb.getAppSettings();
      fs.mkdirSync(settings.backupDir, { recursive: true });

      const now = new Date();
      const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const ms = String(now.getMilliseconds()).padStart(3, '0');
      const rand = Math.random().toString(36).slice(2, 6);
      const filename = `chronolens-${kind}-${stamp}-${ms}-${rand}.db`;
      const targetPath = path.join(settings.backupDir, filename);
      // Only a complete, verified file gets the .db name that makes it show up as a backup
      partialPath = `${targetPath}.partial`;

      // Atomic hot backup (VACUUM INTO) + integrity_check, off the main thread
      this.chronoDb.flushOpenIntervals();
      await runBackupWorker({ sourcePath: this.chronoDb.getDbPath(), targetPath: partialPath });
      fs.renameSync(partialPath, targetPath);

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
      if (partialPath) fs.rmSync(partialPath, { force: true });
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

  public async restoreBackup(backupPath: string): Promise<{ ok: boolean; error?: string }> {
    let closed = false;
    try {
      if (!this.listBackups().some((b) => b.path === backupPath)) {
        return { ok: false, error: 'Backup file does not exist' };
      }

      // 1. Verify source backup integrity first
      await runBackupWorker({ sourcePath: null, targetPath: backupPath });

      // 2. Take an automatic safety backup of the current database; without it nothing is replaced
      const safety = await this.createBackup('pre-restore');
      if (!safety.ok) {
        return { ok: false, error: `Safety backup failed, nothing was changed: ${safety.error}` };
      }

      // 3. Swap database file cleanly
      const targetDbPath = this.chronoDb.getDbPath();
      this.chronoDb.close();
      closed = true;

      // Remove stale WAL/SHM files if present
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(targetDbPath + suffix)) {
          fs.unlinkSync(targetDbPath + suffix);
        }
      }

      fs.copyFileSync(backupPath, targetDbPath);
      this.chronoDb.open();
      return { ok: true };
    } catch (err) {
      if (closed) {
        try {
          this.chronoDb.open();
        } catch {
          // ignore
        }
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
