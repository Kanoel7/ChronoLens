import { parentPort, workerData } from 'worker_threads';
import type { SqliteDb } from '../db/database';

// Runs in a worker thread: copying and verifying a large database takes seconds and would
// otherwise freeze the window, tray and global hotkey.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (location: string, options?: { readOnly?: boolean }) => SqliteDb;
};

export interface BackupWorkerInput {
  /** When set, a consistent copy of this database is written to targetPath first. */
  sourcePath: string | null;
  /** Database file whose integrity is verified. */
  targetPath: string;
}

function run({ sourcePath, targetPath }: BackupWorkerInput): void {
  if (sourcePath) {
    const src = new DatabaseSync(sourcePath);
    try {
      src.exec('PRAGMA busy_timeout = 10000;');
      src.exec(`VACUUM INTO '${targetPath.replace(/'/g, "''")}';`);
    } finally {
      src.close();
    }
  }
  const db = new DatabaseSync(targetPath, { readOnly: true });
  try {
    const check = db.prepare('PRAGMA integrity_check').get();
    if (check?.integrity_check !== 'ok') throw new Error('integrity_check failed');
  } finally {
    db.close();
  }
}

try {
  run(workerData as BackupWorkerInput);
  parentPort?.postMessage({ ok: true });
} catch (err) {
  parentPort?.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
}
