import { ChildProcessByStdio, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import type { Readable, Writable } from 'stream';
import { AwayReturnEvent, TrackerStatus } from '../../shared/types';
import { ChronoDatabase } from '../db/database';

interface TrackerTickMsg {
  type: 'tick' | 'ready' | 'error';
  ts?: number;
  processName?: string;
  appName?: string;
  windowTitle?: string;
  url?: string | null;
  idleSeconds?: number;
  screenshotPath?: string | null;
  message?: string;
}

export class TrackerManager {
  private proc: ChildProcessByStdio<Writable, Readable, null> | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private paused = false;
  private wasAway = false;
  private awayStartedAt: number | null = null;

  private status: TrackerStatus = {
    running: false,
    paused: false,
    currentApp: null,
    currentTitle: null,
    currentUrl: null,
    isAway: false,
    idleSeconds: 0,
    lastTickAt: null,
  };

  constructor(
    private chronoDb: ChronoDatabase,
    private trackerExePath: string,
    private onAwayReturn?: (evt: AwayReturnEvent) => void,
    private onStatusChange?: (status: TrackerStatus) => void
  ) {}

  public getStatus(): TrackerStatus {
    return { ...this.status };
  }

  public start(): void {
    if (this.proc) return;
    if (!fs.existsSync(this.trackerExePath)) {
      console.warn('[TrackerManager] Tracker executable not found:', this.trackerExePath);
      return;
    }

    this.stopping = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = spawn(this.trackerExePath, [], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    // A write racing with the tracker's exit emits EPIPE here, which would otherwise crash the app
    child.stdin.on('error', () => {});
    this.proc = child;
    this.status.running = true;
    this.pushConfig();

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as TrackerTickMsg;
        // Lines buffered before stop() must not reach a database that is being closed
        if (msg.type === 'tick' && msg.ts && this.proc === child) {
          this.handleTick(msg);
        }
      } catch (err) {
        console.warn('[TrackerManager] Tick ignored:', err instanceof Error ? err.message : err);
      }
    });

    let ended = false;
    const onEnd = () => {
      if (ended) return;
      ended = true;
      rl.close();
      if (this.proc !== child) return; // stopped on purpose or already replaced
      this.proc = null;
      this.status.running = false;
      this.onStatusChange?.(this.getStatus());
      if (!this.stopping) {
        this.restartTimer = setTimeout(() => this.start(), 3000);
      }
    };
    child.on('error', onEnd); // failed to launch (e.g. blocked by antivirus)
    child.on('exit', onEnd);
  }

  public stop(): void {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.proc) {
      try {
        this.proc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
      } catch {
        // ignore
      }
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.status.running = false;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    this.status.paused = paused;
    this.pushConfig();
    this.onStatusChange?.(this.getStatus());
  }

  public pushConfig(): void {
    if (!this.proc) return;
    const settings = this.chronoDb.getAppSettings();
    const payload = {
      cmd: 'config',
      screenshotsEnabled: settings.screenshotsEnabled,
      screenshotIntervalSec: settings.screenshotIntervalSec,
      screenshotQuality: 70,
      screenshotDir: settings.screenshotDir,
      paused: this.paused,
    };
    try {
      this.proc.stdin.write(JSON.stringify(payload) + '\n');
    } catch {
      // ignore
    }
  }

  private handleTick(msg: TrackerTickMsg): void {
    const settings = this.chronoDb.getAppSettings();
    const awayThresholdSec = Math.max(1, settings.awayThresholdMinutes) * 60;
    const awayDialogMinSec = Math.max(1, settings.awayDialogMinMinutes) * 60;
    const idleSec = msg.idleSeconds ?? 0;
    const isAway = idleSec >= awayThresholdSec;
    const ts = msg.ts ?? Date.now();

    // Detect Away -> Active return
    if (isAway && !this.wasAway) {
      this.wasAway = true;
      this.awayStartedAt = ts - idleSec * 1000;
    } else if (!isAway && this.wasAway) {
      this.wasAway = false;
      if (this.awayStartedAt && settings.awayDialogEnabled) {
        const durationSec = Math.round((ts - this.awayStartedAt) / 1000);
        if (durationSec >= awayDialogMinSec) {
          this.onAwayReturn?.({
            awayStartTs: this.awayStartedAt,
            awayEndTs: ts,
            durationSec,
          });
        }
      }
      this.awayStartedAt = null;
    }

    this.chronoDb.ingestTrackerTick({
      ts,
      processName: msg.processName || '',
      appName: msg.appName || 'Desktop',
      windowTitle: msg.windowTitle || '',
      url: msg.url ?? null,
      isAway,
    });

    this.status = {
      running: true,
      paused: this.paused,
      currentApp: msg.appName || null,
      currentTitle: msg.windowTitle || null,
      currentUrl: msg.url ?? null,
      isAway,
      idleSeconds: idleSec,
      lastTickAt: ts,
    };

    this.onStatusChange?.(this.getStatus());
  }
}

export function resolveTrackerExePath(appRoot: string): string {
  const candidates = [
    path.join(appRoot, 'dist-tracker', 'ChronoLens.Tracker.exe'),
    path.join(process.resourcesPath || appRoot, 'dist-tracker', 'ChronoLens.Tracker.exe'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}
