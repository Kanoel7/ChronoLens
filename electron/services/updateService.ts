import { app, shell } from 'electron';
import { exec, execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream } from 'stream/web';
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

/**
 * Resolves a Windows CLI tool even when the Electron GUI process has a minimal PATH
 * (e.g. launched from Start Menu, Startup, or with nvm/volta/scoop/custom installs).
 */
export function resolveWindowsTool(executableNames: string[], extraDirs: string[]): string | null {
  const envPathDirs = (process.env.PATH || process.env.Path || '')
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean);

  const searchDirs = Array.from(new Set([...envPathDirs, ...extraDirs.filter(Boolean)]));

  for (const dir of searchDirs) {
    for (const exe of executableNames) {
      const candidate = path.join(dir, exe);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore inaccessible paths
      }
    }
  }
  return null;
}

export function discoverBuildTools(): {
  gitExe: string | null;
  npmCmd: string | null;
  dotnetExe: string | null;
  enrichedEnv: NodeJS.ProcessEnv;
} {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const nodeDirs = [
    path.join(programFiles, 'nodejs'),
    path.join(programFilesX86, 'nodejs'),
    path.join(localAppData, 'Volta', 'bin'),
    path.join(home, 'scoop', 'shims'),
    path.join(appData, 'nvm', 'current'),
    'C:\\nvm4w\\nodejs',
    path.join(localAppData, 'Programs', 'nodejs'),
  ];

  const gitDirs = [
    path.join(programFiles, 'Git', 'cmd'),
    path.join(programFiles, 'Git', 'bin'),
    path.join(programFilesX86, 'Git', 'cmd'),
    'C:\\Apps\\Git\\cmd',
    path.join(localAppData, 'Programs', 'Git', 'cmd'),
    path.join(home, 'scoop', 'shims'),
  ];

  const dotnetDirs = [
    path.join(programFiles, 'dotnet'),
    path.join(home, '.dotnet'),
  ];

  const gitExe = resolveWindowsTool(['git.exe'], gitDirs);
  const npmCmd = resolveWindowsTool(['npm.cmd'], nodeDirs);
  const dotnetExe = resolveWindowsTool(['dotnet.exe'], dotnetDirs);

  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const systemDirs = [
    path.join(systemRoot, 'System32'),
    systemRoot,
    path.join(systemRoot, 'System32', 'Wbem'),
  ];

  const extraPathDirs = [
    ...[gitExe, npmCmd, dotnetExe]
      .filter((p): p is string => Boolean(p))
      .map((p) => path.dirname(p)),
    ...systemDirs,
  ];

  const currentPath = process.env.PATH || process.env.Path || '';
  const mergedPath = Array.from(new Set([...extraPathDirs, ...currentPath.split(path.delimiter).filter(Boolean)])).join(
    path.delimiter
  );

  const enrichedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: mergedPath,
    Path: mergedPath,
  };
  delete enrichedEnv.ELECTRON_RUN_AS_NODE;

  return { gitExe, npmCmd, dotnetExe, enrichedEnv };
}

export class UpdateService {
  private timer: NodeJS.Timeout | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private applying = false;
  /** SHA-256 GitHub computed for the installer of the last checked release. */
  private installerSha256: string | null = null;
  private lastResult: UpdateCheckResult | null = null;

  constructor(
    private appRoot: string,
    private backupService: BackupService,
    private onUpdateAvailable?: (res: UpdateCheckResult) => void,
    private onBeforeBuild?: () => void,
    private onApplyFailed?: () => void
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
    this.startupTimer = setTimeout(() => {
      this.checkForUpdates().catch(() => {});
    }, 3_000);
    this.timer = setInterval(() => {
      this.checkForUpdates().catch(() => {});
    }, 6 * 60 * 60 * 1000);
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

  private canRunGitUpdate(): boolean {
    if (app.isPackaged) return false;
    if (!fs.existsSync(path.join(this.appRoot, '.git'))) return false;
    const tools = discoverBuildTools();
    return Boolean(tools.gitExe && tools.npmCmd);
  }

  public async checkForUpdates(): Promise<UpdateCheckResult> {
    const currentVersion = this.getCurrentVersion();
    const canSelfUpdateViaGit = this.canRunGitUpdate();
    const checkedAt = new Date().toISOString();

    try {
      const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `ChronoLens/${currentVersion}`,
        },
        signal: AbortSignal.timeout(20_000),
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
        assets?: Array<{ name?: string; browser_download_url?: string; digest?: string | null }>;
      };

      const latestVersion = (json.tag_name || '').replace(/^v/i, '') || currentVersion;
      const updateAvailable = isNewerVersion(latestVersion, currentVersion);
      const exeAsset = (json.assets || []).find((a) => a.name && a.name.toLowerCase().endsWith('.exe'));
      this.installerSha256 = exeAsset?.digest?.match(/^sha256:([0-9a-f]{64})$/i)?.[1].toLowerCase() ?? null;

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

  private async runCmdUtf8(command: string, env: NodeJS.ProcessEnv): Promise<void> {
    await execAsync(`chcp 65001 >nul && ${command}`, {
      cwd: this.appRoot,
      env,
      windowsHide: true,
      maxBuffer: 15 * 1024 * 1024,
    });
  }

  private async downloadAndLaunchInstaller(
    latest: UpdateCheckResult,
    onProgress?: (p: UpdateProgressEvent) => void
  ): Promise<{ ok: boolean; error?: string }> {
    if (!latest.installerUrl) {
      const targetUrl = latest.releaseUrl || `https://github.com/${GITHUB_REPO}/releases/latest`;
      onProgress?.({ stage: 'download', message: 'Opening GitHub Release page...', percent: 100 });
      await shell.openExternal(targetUrl);
      return { ok: true };
    }

    onProgress?.({ stage: 'download', message: `Downloading ChronoLens v${latest.latestVersion}...`, percent: 30 });
    if (!latest.installerUrl.startsWith(`https://github.com/${GITHUB_REPO}/releases/download/`)) {
      throw new Error('Refusing to download an installer from an unexpected location');
    }
    const expectedSha256 = this.installerSha256;
    if (!expectedSha256) {
      throw new Error('GitHub did not provide a checksum for this installer. Please download it from the release page.');
    }
    const resp = await fetch(latest.installerUrl, {
      headers: { 'User-Agent': `ChronoLens/${latest.currentVersion}` },
    });
    if (!resp.ok || !resp.body) {
      throw new Error(`Failed to download installer (${resp.status})`);
    }

    const totalBytes = Number(resp.headers.get('content-length') || 0);
    // A fresh private directory, so nothing else can pre-place or swap the file
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronolens-update-'));
    const targetExe = path.join(targetDir, 'ChronoLens-Setup.exe');
    const hash = crypto.createHash('sha256');
    let downloaded = 0;
    let lastPct = -1;

    // pipeline() applies backpressure, so the installer is never buffered in memory
    await pipeline(
      Readable.fromWeb(resp.body as ReadableStream<Uint8Array>),
      new Transform({
        transform(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          downloaded += chunk.length;
          const pct = totalBytes > 0 ? Math.min(95, 30 + Math.round((downloaded / totalBytes) * 65)) : 30;
          if (pct !== lastPct) {
            lastPct = pct;
            onProgress?.({
              stage: 'download',
              message: `Downloading installer (${Math.round(downloaded / 1048576)} / ${Math.round(totalBytes / 1048576)} MB)...`,
              percent: pct,
            });
          }
          cb(null, chunk);
        },
      }),
      fs.createWriteStream(targetExe)
    );
    if (hash.digest('hex') !== expectedSha256) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      throw new Error('Downloaded installer failed SHA-256 verification. Nothing was installed.');
    }

    this.onBeforeBuild?.();
    onProgress?.({ stage: 'relaunch', message: 'Launching installer...', percent: 100 });
    const openErr = await shell.openPath(targetExe);
    if (openErr) {
      throw new Error(`Could not launch installer: ${openErr}`);
    }
    setTimeout(() => {
      app.quit();
    }, 700);
    return { ok: true };
  }

  public async applyUpdate(
    onProgress?: (p: UpdateProgressEvent) => void
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.applying) return { ok: false, error: 'An update is already in progress.' };
    this.applying = true;
    try {
      const res = await this.runUpdate(onProgress);
      if (!res.ok) this.onApplyFailed?.();
      return res;
    } finally {
      this.applying = false;
    }
  }

  private async runUpdate(
    onProgress?: (p: UpdateProgressEvent) => void
  ): Promise<{ ok: boolean; error?: string }> {
    const latest = this.lastResult?.ok ? this.lastResult : await this.checkForUpdates();
    const tools = discoverBuildTools();
    const canGit = !app.isPackaged && fs.existsSync(path.join(this.appRoot, '.git')) && Boolean(tools.gitExe && tools.npmCmd);

    try {
      // 1. Always take a verified safety backup before updating
      onProgress?.({ stage: 'backup', message: 'Creating verified pre-update database backup...', percent: 15 });
      const b = await this.backupService.createBackup('auto');
      if (!b.ok) {
        throw new Error(`Pre-update backup failed: ${b.error}`);
      }

      if (canGit && tools.gitExe && tools.npmCmd) {
        try {
          // 2. Pull latest release from GitHub
          onProgress?.({ stage: 'fetch', message: 'Pulling latest release from GitHub...', percent: 35 });
          await execFileAsync(tools.gitExe, ['fetch', '--tags', 'origin'], {
            cwd: this.appRoot,
            env: tools.enrichedEnv,
            windowsHide: true,
          });
          // Clean lockfile drift if any so fast-forward pull doesn't abort
          try {
            await execFileAsync(tools.gitExe, ['checkout', '--', 'package-lock.json'], {
              cwd: this.appRoot,
              env: tools.enrichedEnv,
              windowsHide: true,
            });
          } catch {
            // ignore
          }
          await execFileAsync(tools.gitExe, ['pull', '--ff-only', 'origin', 'main'], {
            cwd: this.appRoot,
            env: tools.enrichedEnv,
            windowsHide: true,
          });

          // 3. Install any updated dependencies using resolved absolute npm.cmd
          onProgress?.({ stage: 'install', message: 'Updating dependencies...', percent: 60 });
          await this.runCmdUtf8(`"${tools.npmCmd}" install`, tools.enrichedEnv);

          // 4. Stop background tracker so dist-tracker/ChronoLens.Tracker.exe is unlocked
          this.onBeforeBuild?.();
          await new Promise((r) => setTimeout(r, 500));

          // 5. Rebuild renderer, Electron backend (and tracker if dotnet SDK is available)
          onProgress?.({ stage: 'build', message: 'Building new version...', percent: 85 });
          await this.runCmdUtf8(`"${tools.npmCmd}" run build:renderer`, tools.enrichedEnv);
          await this.runCmdUtf8(`"${tools.npmCmd}" run build:electron`, tools.enrichedEnv);
          if (tools.dotnetExe) {
            await this.runCmdUtf8(`"${tools.npmCmd}" run build:tracker`, tools.enrichedEnv);
          }

          onProgress?.({ stage: 'relaunch', message: 'Update complete! Restarting ChronoLens...', percent: 100 });
          setTimeout(() => {
            app.relaunch({ args: app.isPackaged ? [] : [this.appRoot] });
            app.exit(0);
          }, 800);
          return { ok: true };
        } catch (gitErr) {
          // Automatic seamless fallback to standalone .exe installer if git/npm rebuild fails on this machine
          if (latest.installerUrl) {
            onProgress?.({
              stage: 'download',
              message: 'Switching to standalone installer download...',
              percent: 25,
            });
            return await this.downloadAndLaunchInstaller(latest, onProgress);
          }
          throw gitErr;
        }
      }

      // Packaged mode or missing git/npm -> download & launch standalone Windows .exe installer
      return await this.downloadAndLaunchInstaller(latest, onProgress);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onProgress?.({ stage: 'error', message: msg, percent: 0 });
      return { ok: false, error: msg };
    }
  }
}
