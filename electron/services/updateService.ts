import { app, shell } from 'electron';
import { exec, execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { UpdateCheckResult, UpdateProgressEvent } from '../../shared/types';
import { BackupService } from './backupService';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const GITHUB_REPO = 'Kanoel7/ChronoLens';

function parseSemver(v: string): [number, number, number] {
  const clean = v.trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((n) => parseInt(n, 10) || 0);
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function isNewerVersion(latest: string, current: string): boolean {
  const [a1, a2, a3] = parseSemver(latest);
  const [b1, b2, b3] = parseSemver(current);
  if (a1 !== b1) return a1 > b1;
  if (a2 !== b2) return a2 > b2;
  return a3 > b3;
}

export class UpdateService {
  private timer: NodeJS.Timeout | null = null;
  private lastResult: UpdateCheckResult | null = null;

  constructor(
    private appRoot: string,
    private backupService: BackupService,
    private onUpdateAvailable?: (res: UpdateCheckResult) => void,
    private onBeforeBuild?: () => void
  ) {}

  public getCurrentVersion(): string {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(this.appRoot, 'package.json'), 'utf-8')) as { version?: string };
      return pkg.version || app.getVersion() || '1.0.0';
    } catch {
      return app.getVersion() || '1.0.0';
    }
  }

  public getLastResult(): UpdateCheckResult | null {
    return this.lastResult;
  }

  public startScheduler(): void {
    this.stopScheduler();
    // Initial check 3s after launch, then every 6 hours
    setTimeout(() => {
      this.checkForUpdates().catch(() => {});
    }, 3_000);
    this.timer = setInterval(() => {
      this.checkForUpdates().catch(() => {});
    }, 6 * 60 * 60 * 1000);
  }

  public stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async checkForUpdates(): Promise<UpdateCheckResult> {
    const currentVersion = this.getCurrentVersion();
    const canSelfUpdateViaGit = !app.isPackaged && fs.existsSync(path.join(this.appRoot, '.git'));
    const checkedAt = new Date().toISOString();

    try {
      const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `ChronoLens/${currentVersion}`,
        },
      });

      if (resp.status === 404) {
        const res: UpdateCheckResult = {
          ok: true,
          currentVersion,
          latestVersion: currentVersion,
          updateAvailable: false,
          releaseName: null,
          releaseNotes: null,
          releaseUrl: `https://github.com/${GITHUB_REPO}/releases`,
          publishedAt: null,
          installerUrl: null,
          canSelfUpdateViaGit,
          checkedAt,
        };
        this.lastResult = res;
        return res;
      }

      if (!resp.ok) {
        throw new Error(`GitHub API returned ${resp.status}`);
      }

      const json = (await resp.json()) as {
        tag_name?: string;
        name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };

      const latestVersion = (json.tag_name || '').replace(/^v/i, '') || currentVersion;
      const updateAvailable = isNewerVersion(latestVersion, currentVersion);
      const exeAsset = (json.assets || []).find((a) => a.name && a.name.toLowerCase().endsWith('.exe'));

      const res: UpdateCheckResult = {
        ok: true,
        currentVersion,
        latestVersion,
        updateAvailable,
        releaseName: json.name || `v${latestVersion}`,
        releaseNotes: json.body || null,
        releaseUrl: json.html_url || `https://github.com/${GITHUB_REPO}/releases`,
        publishedAt: json.published_at || null,
        installerUrl: exeAsset?.browser_download_url || null,
        canSelfUpdateViaGit,
        checkedAt,
      };
      this.lastResult = res;
      if (updateAvailable) {
        this.onUpdateAvailable?.(res);
      }
      return res;
    } catch (err) {
      const res: UpdateCheckResult = {
        ok: false,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: `https://github.com/${GITHUB_REPO}/releases`,
        publishedAt: null,
        installerUrl: null,
        canSelfUpdateViaGit,
        checkedAt,
        error: err instanceof Error ? err.message : String(err),
      };
      this.lastResult = res;
      return res;
    }
  }

  public async applyUpdate(
    onProgress?: (p: UpdateProgressEvent) => void
  ): Promise<{ ok: boolean; error?: string }> {
    const latest = this.lastResult || (await this.checkForUpdates());
    const canGit = !app.isPackaged && fs.existsSync(path.join(this.appRoot, '.git'));

    try {
      // 1. Always take a verified safety backup before updating
      onProgress?.({ stage: 'backup', message: 'Creating verified pre-update database backup...', percent: 15 });
      const b = this.backupService.createBackup('auto');
      if (!b.ok) {
        throw new Error(`Pre-update backup failed: ${b.error}`);
      }

      if (canGit) {
        // 2. Pull latest release from GitHub
        onProgress?.({ stage: 'fetch', message: 'Pulling latest release from GitHub...', percent: 35 });
        await execFileAsync('git', ['fetch', '--tags', 'origin'], { cwd: this.appRoot, windowsHide: true });
        await execFileAsync('git', ['pull', '--ff-only', 'origin', 'main'], { cwd: this.appRoot, windowsHide: true });

        // 3. Install any updated dependencies (use exec/cmd.exe on Windows to avoid Node 22+ spawn EPERM on .cmd)
        onProgress?.({ stage: 'install', message: 'Updating dependencies...', percent: 60 });
        await execAsync('npm.cmd install', { cwd: this.appRoot, windowsHide: true, maxBuffer: 10 * 1024 * 1024 });

        // 4. Stop background tracker so dist-tracker/ChronoLens.Tracker.exe is unlocked during rebuild
        this.onBeforeBuild?.();
        await new Promise((r) => setTimeout(r, 400));

        // 5. Rebuild renderer, Electron backend & native tracker
        onProgress?.({ stage: 'build', message: 'Building new version...', percent: 85 });
        await execAsync('npm.cmd run build', { cwd: this.appRoot, windowsHide: true, maxBuffer: 10 * 1024 * 1024 });

        onProgress?.({ stage: 'relaunch', message: 'Update complete! Restarting ChronoLens...', percent: 100 });
        setTimeout(() => {
          app.relaunch({ args: app.isPackaged ? [] : [this.appRoot] });
          app.exit(0);
        }, 800);
        return { ok: true };
      }

      // Packaged mode without .git -> download Windows .exe installer directly with live progress and launch it
      if (latest.installerUrl) {
        onProgress?.({ stage: 'download', message: `Downloading ChronoLens v${latest.latestVersion}...`, percent: 30 });
        const resp = await fetch(latest.installerUrl, {
          headers: { 'User-Agent': `ChronoLens/${latest.currentVersion}` },
        });
        if (!resp.ok || !resp.body) {
          throw new Error(`Failed to download installer (${resp.status})`);
        }

        const totalBytes = Number(resp.headers.get('content-length') || 0);
        const targetExe = path.join(os.tmpdir(), `ChronoLens-Setup-${latest.latestVersion || 'latest'}.exe`);
        const out = fs.createWriteStream(targetExe);
        const reader = resp.body.getReader();
        let downloaded = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            out.write(Buffer.from(value));
            downloaded += value.byteLength;
            if (totalBytes > 0) {
              const pct = Math.min(95, 30 + Math.round((downloaded / totalBytes) * 65));
              onProgress?.({
                stage: 'download',
                message: `Downloading installer (${Math.round(downloaded / 1048576)} / ${Math.round(totalBytes / 1048576)} MB)...`,
                percent: pct,
              });
            }
          }
        }
        await new Promise<void>((resolve, reject) => {
          out.end(() => resolve());
          out.on('error', reject);
        });

        onProgress?.({ stage: 'relaunch', message: 'Launching installer...', percent: 100 });
        await shell.openPath(targetExe);
        setTimeout(() => {
          app.quit();
        }, 700);
        return { ok: true };
      }

      const targetUrl = latest.releaseUrl || `https://github.com/${GITHUB_REPO}/releases/latest`;
      onProgress?.({ stage: 'download', message: 'Opening GitHub Release page...', percent: 100 });
      await shell.openExternal(targetUrl);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onProgress?.({ stage: 'error', message: msg, percent: 0 });
      return { ok: false, error: msg };
    }
  }
}
