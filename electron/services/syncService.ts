import crypto from 'crypto';
import http from 'http';
import os from 'os';
import { shell } from 'electron';
import type {
  CloudBackupArchiveInfo,
  CloudBackupCatalog,
  CloudBackupDeviceInfo,
  CloudRestoreRequest,
  CloudRestoreResult,
  DeviceArchiveBundle,
  DeviceDayBundle,
  DevicePlatform,
  DeviceSyncManifest,
  SyncResult,
  SyncStatus,
  TagsRulesBundle,
} from '../../shared/types';
import { ChronoDatabase, formatLocalDate } from '../db/database';

const GOOGLE_OAUTH_PORT = 43825;
const GOOGLE_REDIRECT_URI = `http://127.0.0.1:${GOOGLE_OAUTH_PORT}/oauth/google`;
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file openid email';
const DRIVE_FOLDER_NAME = 'ChronoLens';
const TAGS_RULES_FILENAME = 'tags-rules.json';
const RECENT_DAY_WINDOW = 30;
const SYNC_CONCURRENCY = 4;

// Built-in ChronoLens public OAuth Client ID + stateless Cloudflare Worker token exchange
// (GOOGLE_CLIENT_SECRET never exists in source code or binaries; stores zero user data).
const BUILTIN_GOOGLE_CLIENT_ID =
  '270216637869-okrr51tt48hlj0o891cb7lqu61d23p13.apps.googleusercontent.com';
const BUILTIN_OAUTH_PROXY_URL =
  'https://chronolens-oauth.nhvwjfjbx.workers.dev/oauth/google/token';

interface StoredGoogleTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  email: string | null;
  authMode?: 'builtin-proxy' | 'custom-byok';
}

interface DriveFileEntry {
  id: string;
  name: string;
  modifiedTime?: string;
  size?: string;
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function safeDeviceId(deviceId: string): string {
  return deviceId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function dayBundleFilename(deviceId: string, date: string): string {
  return `day-${safeDeviceId(deviceId)}-${date}.json`;
}

function archiveBundleFilename(deviceId: string, year: string): string {
  return `archive-${safeDeviceId(deviceId)}-${year}.json`;
}

function manifestFilename(deviceId: string): string {
  return `manifest-${safeDeviceId(deviceId)}.json`;
}

function parseDayBundleFilename(filename: string): { deviceId: string; date: string } | null {
  const m = filename.match(/^day-([a-zA-Z0-9_-]+)-(\d{4}-\d{2}-\d{2})\.json$/);
  if (!m) return null;
  return { deviceId: m[1], date: m[2] };
}

function parseArchiveBundleFilename(filename: string): { deviceId: string; year: string } | null {
  const m = filename.match(/^archive-([a-zA-Z0-9_-]+)-(\d{4})\.json$/);
  if (!m) return null;
  return { deviceId: m[1], year: m[2] };
}

function parseManifestFilename(filename: string): { deviceId: string } | null {
  const m = filename.match(/^manifest-([a-zA-Z0-9_-]+)\.json$/);
  if (!m) return null;
  return { deviceId: m[1] };
}

function fingerprintPayload(payload: unknown): string {
  return crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 3
): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, init);
      if (res.ok || (res.status < 500 && res.status !== 429 && res.status !== 408)) {
        return res;
      }
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) {
      await sleep(350 * Math.pow(2, i));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

export class SyncService {
  private autoSyncTimer: NodeJS.Timeout | null = null;
  private startupSyncTimer: NodeJS.Timeout | null = null;
  private activeOAuthServer: http.Server | null = null;
  private syncInFlight: Promise<SyncResult> | null = null;
  private restoreInFlight: Promise<CloudRestoreResult> | null = null;
  private onDataSynced?: () => void;
  private onCreateSafetyBackup?: () => Promise<string | null>;

  constructor(
    private chronoDb: ChronoDatabase,
    onDataSynced?: () => void,
    onCreateSafetyBackup?: () => Promise<string | null>
  ) {
    this.onDataSynced = onDataSynced;
    this.onCreateSafetyBackup = onCreateSafetyBackup;
    if (!this.chronoDb.getSetting('pcDeviceName')) {
      this.chronoDb.setSetting('pcDeviceName', os.hostname() || 'Windows PC');
    }
  }

  public start(): void {
    // Quick initial sync shortly after launch so fresh Android/PC data appears automatically
    this.startupSyncTimer = setTimeout(() => {
      if (this.loadGoogleTokens()) {
        void this.syncGoogleDrive().catch(() => {});
      }
    }, 8_000);

    // Periodic Google Drive sync every 15 minutes when connected
    this.autoSyncTimer = setInterval(() => {
      if (this.loadGoogleTokens()) {
        void this.syncGoogleDrive().catch(() => {});
      }
    }, 15 * 60_000);
  }

  public stop(): void {
    if (this.startupSyncTimer) {
      clearTimeout(this.startupSyncTimer);
      this.startupSyncTimer = null;
    }
    if (this.autoSyncTimer) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
    if (this.activeOAuthServer) {
      try {
        this.activeOAuthServer.close();
      } catch {
        // ignore
      }
      this.activeOAuthServer = null;
    }
  }

  private getPcName(): string {
    return this.chronoDb.getSetting('pcDeviceName') || os.hostname() || 'Windows PC';
  }

  private loadGoogleTokens(): StoredGoogleTokens | null {
    const raw = this.chronoDb.getSecret('googleDriveTokens');
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredGoogleTokens;
    } catch {
      return null;
    }
  }

  private saveGoogleTokens(tokens: StoredGoogleTokens | null): void {
    if (!tokens) {
      this.chronoDb.deleteSetting('googleDriveTokens');
    } else {
      this.chronoDb.setSecret('googleDriveTokens', JSON.stringify(tokens));
    }
  }

  private getGoogleClientSecret(): string {
    return (this.chronoDb.getSecret('googleDriveClientSecret') || '').trim();
  }

  private loadImportedFileVersions(): Record<string, string> {
    const raw = this.chronoDb.getSetting('driveImportedFileVersions');
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private saveImportedFileVersions(map: Record<string, string>): void {
    this.chronoDb.setSetting('driveImportedFileVersions', JSON.stringify(map));
  }

  public getStatus(): SyncStatus {
    const pcName = this.getPcName();
    const clientId = this.chronoDb.getSetting('googleDriveClientId') || '';
    const hasSecret = Boolean(this.getGoogleClientSecret());
    const tokens = this.loadGoogleTokens();
    const inferredMode: 'builtin-proxy' | 'custom-byok' | null = tokens?.accessToken
      ? tokens.authMode ?? (clientId.trim() ? 'custom-byok' : 'builtin-proxy')
      : null;

    return {
      pcDeviceId: 'pc-local',
      pcDeviceName: pcName,
      googleDriveConnected: Boolean(tokens?.accessToken),
      googleDriveEmail: tokens?.email ?? null,
      googleDriveClientId: clientId,
      googleDriveHasSecret: hasSecret,
      googleDriveAuthMode: inferredMode,
      lastSyncAt: this.chronoDb.getSetting('lastDeviceSyncAt'),
      devices: this.chronoDb.listDevices(),
    };
  }

  public updateConfig(patch: {
    googleDriveClientId?: string;
    googleDriveClientSecret?: string;
    pcDeviceName?: string;
  }): SyncStatus {
    if (patch.googleDriveClientId !== undefined) {
      this.chronoDb.setSetting('googleDriveClientId', patch.googleDriveClientId.trim());
    }
    if (patch.googleDriveClientSecret !== undefined) {
      const secret = patch.googleDriveClientSecret.trim();
      if (secret) {
        this.chronoDb.setSecret('googleDriveClientSecret', secret);
      } else {
        this.chronoDb.deleteSetting('googleDriveClientSecret');
      }
    }
    if (patch.pcDeviceName !== undefined && patch.pcDeviceName.trim()) {
      this.chronoDb.setSetting('pcDeviceName', patch.pcDeviceName.trim());
    }
    return this.getStatus();
  }

  // ---- Google Drive OAuth 2.0 PKCE + REST API v3 ----

  public async connectGoogleDrive(
    clientIdInput?: string,
    clientSecretInput?: string
  ): Promise<{ ok: boolean; status?: SyncStatus; error?: string }> {
    const customClientId = (clientIdInput !== undefined
      ? clientIdInput
      : this.chronoDb.getSetting('googleDriveClientId') ?? ''
    ).trim();

    if (clientIdInput !== undefined) {
      this.chronoDb.setSetting('googleDriveClientId', customClientId);
    }
    if (clientSecretInput !== undefined) {
      const trimmedSec = clientSecretInput.trim();
      if (trimmedSec) {
        this.chronoDb.setSecret('googleDriveClientSecret', trimmedSec);
      } else if (!customClientId) {
        this.chronoDb.deleteSetting('googleDriveClientSecret');
      }
    } else if (!customClientId) {
      this.chronoDb.deleteSetting('googleDriveClientSecret');
    }

    const useCustom = Boolean(customClientId);
    const clientId = useCustom ? customClientId : BUILTIN_GOOGLE_CLIENT_ID;
    const customClientSecret = useCustom ? this.getGoogleClientSecret() : '';

    // Cleanly close any previous pending OAuth server before binding
    if (this.activeOAuthServer) {
      try {
        this.activeOAuthServer.close();
      } catch {
        // ignore
      }
      this.activeOAuthServer = null;
    }

    const verifier = base64Url(crypto.randomBytes(48));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64Url(crypto.randomBytes(16));

    let code: string;
    try {
      code = await new Promise<string>((resolve, reject) => {
        const server = http.createServer((req, res) => {
          try {
            const u = new URL(req.url || '/', `http://127.0.0.1:${GOOGLE_OAUTH_PORT}`);
            if (u.pathname !== '/oauth/google') {
              res.statusCode = 204;
              res.end();
              return;
            }
            const c = u.searchParams.get('code');
            const st = u.searchParams.get('state');
            const err = u.searchParams.get('error');
            const html = `<!doctype html><html><body style="background:#09090d;color:#f4f4f5;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center"><h2 style="color:#818cf8">ChronoLens Google Drive</h2><p>${
              c ? 'Connected! You can close this tab and return to ChronoLens.' : 'Sign-in cancelled.'
            }</p></div></body></html>`;
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Content-Length', Buffer.byteLength(html));
            res.setHeader('Connection', 'close');
            res.end(html);
            server.close();
            if (err || !c) reject(new Error(err || 'Sign-in cancelled'));
            else if (st !== state) reject(new Error('OAuth state mismatch'));
            else resolve(c);
          } catch (e) {
            server.close();
            reject(e);
          }
        });

        this.activeOAuthServer = server;
        const timer = setTimeout(() => {
          server.close();
          reject(new Error('Google sign-in timed out'));
        }, 180_000);

        server.on('close', () => {
          clearTimeout(timer);
          if (this.activeOAuthServer === server) {
            this.activeOAuthServer = null;
          }
        });
        server.on('error', (e) => reject(e));
        server.listen(GOOGLE_OAUTH_PORT, '127.0.0.1', () => {
          const params = new URLSearchParams({
            client_id: clientId,
            redirect_uri: GOOGLE_REDIRECT_URI,
            response_type: 'code',
            scope: DRIVE_SCOPE,
            access_type: 'offline',
            prompt: 'consent',
            code_challenge: challenge,
            code_challenge_method: 'S256',
            state,
          });
          void shell.openExternal(`${GOOGLE_AUTH_URL}?${params.toString()}`);
        });
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    let tokenRes: Response;
    if (useCustom) {
      const tokenParams = new URLSearchParams({
        client_id: customClientId,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: GOOGLE_REDIRECT_URI,
      });
      if (customClientSecret) {
        tokenParams.set('client_secret', customClientSecret);
      }
      tokenRes = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: tokenParams.toString(),
      });
    } else {
      tokenRes = await fetch(BUILTIN_OAUTH_PROXY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          redirect_uri: GOOGLE_REDIRECT_URI,
        }),
      });
    }

    if (!tokenRes.ok) {
      const errBody = await tokenRes.text().catch(() => '');
      if (errBody.includes('client_secret is missing')) {
        return {
          ok: false,
          error:
            'Google requires your Client Secret (GOCSPX-...) for custom Desktop OAuth keys. Paste Client Secret or clear custom fields to use built-in sign-in.',
        };
      }
      return {
        ok: false,
        error: `Google token exchange failed (${tokenRes.status}): ${errBody.slice(0, 160)}`,
      };
    }
    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    let email: string | null = null;
    try {
      const uRes = await fetch(GOOGLE_USERINFO_URL, {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (uRes.ok) {
        const uJson = (await uRes.json()) as { email?: string };
        email = uJson.email ?? null;
      }
    } catch {
      // optional
    }

    // Reset imported cache on fresh login so all files in the newly connected Drive folder are imported
    this.chronoDb.deleteSetting('driveImportedFileVersions');
    this.saveGoogleTokens({
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      expiresAt: Date.now() + (tokenJson.expires_in ?? 3500) * 1000,
      email,
      authMode: useCustom ? 'custom-byok' : 'builtin-proxy',
    });
    return { ok: true, status: this.getStatus() };
  }

  public disconnectGoogleDrive(): SyncStatus {
    this.saveGoogleTokens(null);
    this.chronoDb.deleteSetting('driveImportedFileVersions');
    return this.getStatus();
  }

  private async getValidGoogleAccessToken(): Promise<string> {
    const tokens = this.loadGoogleTokens();
    if (!tokens) throw new Error('Google Drive is not connected');
    if (Date.now() < tokens.expiresAt - 60_000) return tokens.accessToken;
    if (!tokens.refreshToken) throw new Error('Google Drive session expired — reconnect');

    const customClientId = (this.chronoDb.getSetting('googleDriveClientId') || '').trim();
    const useProxy = tokens.authMode === 'builtin-proxy' || !customClientId;

    let res: Response;
    if (useProxy) {
      res = await fetchWithRetry(BUILTIN_OAUTH_PROXY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token',
          refresh_token: tokens.refreshToken,
        }),
      });
    } else {
      const clientSecret = this.getGoogleClientSecret();
      const refreshParams = new URLSearchParams({
        client_id: customClientId,
        refresh_token: tokens.refreshToken,
        grant_type: 'refresh_token',
      });
      if (clientSecret) {
        refreshParams.set('client_secret', clientSecret);
      }
      res = await fetchWithRetry(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: refreshParams.toString(),
      });
    }

    if (!res.ok) throw new Error(`Google token refresh failed (${res.status})`);
    const parsed = (await res.json()) as { access_token: string; expires_in?: number };
    this.saveGoogleTokens({
      ...tokens,
      accessToken: parsed.access_token,
      expiresAt: Date.now() + (parsed.expires_in ?? 3500) * 1000,
    });
    return parsed.access_token;
  }

  /**
   * Finds ALL non-trashed `ChronoLens` folders ordered oldest-first so the canonical folder
   * is deterministic across devices, and any historical duplicate folders are still read cleanly.
   */
  private async ensureDriveFolders(
    token: string
  ): Promise<{ primaryId: string; allFolderIds: string[] }> {
    const q = encodeURIComponent(
      `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
    );
    const res = await fetchWithRetry(
      `${DRIVE_FILES_URL}?q=${q}&orderBy=createdTime+asc&fields=files(id,name,createdTime)&spaces=drive&pageSize=20`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) throw new Error(`Drive folder query failed (${res.status})`);
    const data = (await res.json()) as { files?: Array<{ id: string }> };
    if (data.files && data.files.length > 0) {
      const ids = data.files.map((f) => f.id);
      return { primaryId: ids[0], allFolderIds: ids };
    }

    const createRes = await fetchWithRetry(DRIVE_FILES_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: DRIVE_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    if (!createRes.ok) throw new Error(`Drive folder creation failed (${createRes.status})`);
    const created = (await createRes.json()) as { id: string };
    return { primaryId: created.id, allFolderIds: [created.id] };
  }

  /** Lists EVERY file in the folder(s) following all `nextPageToken` pages. */
  private async listAllFolderFiles(
    token: string,
    folderIds: string[]
  ): Promise<DriveFileEntry[]> {
    const byName = new Map<string, DriveFileEntry>();
    for (const folderId of folderIds) {
      let pageToken: string | undefined;
      do {
        const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
        const url =
          `${DRIVE_FILES_URL}?q=${q}&fields=nextPageToken,files(id,name,modifiedTime,size)&pageSize=1000` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
        const res = await fetchWithRetry(url, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`Drive list failed (${res.status})`);
        const data = (await res.json()) as {
          files?: DriveFileEntry[];
          nextPageToken?: string;
        };
        for (const f of data.files ?? []) {
          const prev = byName.get(f.name);
          if (!prev || (f.modifiedTime || '') > (prev.modifiedTime || '')) {
            byName.set(f.name, f);
          }
        }
        pageToken = data.nextPageToken;
      } while (pageToken);
    }
    return Array.from(byName.values());
  }

  private async downloadDriveJson<T>(token: string, fileId: string): Promise<T> {
    const res = await fetchWithRetry(`${DRIVE_FILES_URL}/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Drive download failed (${res.status})`);
    return (await res.json()) as T;
  }

  private async uploadDriveJson(
    token: string,
    folderId: string,
    filename: string,
    existingId: string | undefined,
    payload: unknown
  ): Promise<void> {
    const jsonStr = JSON.stringify(payload);
    if (existingId) {
      const res = await fetchWithRetry(`${DRIVE_UPLOAD_URL}/${existingId}?uploadType=media`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: jsonStr,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Drive update ${filename} failed (${res.status}): ${body.slice(0, 120)}`);
      }
      return;
    }
    const boundary = 'chronolens_pc_boundary_82a1';
    const meta = JSON.stringify({
      name: filename,
      parents: [folderId],
      mimeType: 'application/json',
    });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${jsonStr}\r\n` +
      `--${boundary}--`;
    const res = await fetchWithRetry(`${DRIVE_UPLOAD_URL}?uploadType=multipart`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Drive create ${filename} failed (${res.status}): ${errBody.slice(0, 120)}`);
    }
  }

  public syncGoogleDrive(): Promise<SyncResult> {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = this.runSyncGoogleDriveInternal().finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  private async runSyncGoogleDriveInternal(): Promise<SyncResult> {
    const nowIso = new Date().toISOString();
    try {
      const token = await this.getValidGoogleAccessToken();
      const { primaryId: folderId, allFolderIds } = await this.ensureDriveFolders(token);
      const files = await this.listAllFolderFiles(token, allFolderIds);
      const byName = new Map(files.map((f) => [f.name, f]));

      let uploadedDays = 0;
      let uploadedArchives = 0;
      let downloadedDays = 0;
      let downloadedArchives = 0;
      let skippedFiles = 0;
      let failedFiles = 0;
      let importedIntervals = 0;

      // 1. Merge remote tags, rules & AI corrections, then upload merged snapshot
      const remoteTagsFile = byName.get(TAGS_RULES_FILENAME);
      if (remoteTagsFile) {
        try {
          const parsed = await this.downloadDriveJson<TagsRulesBundle>(token, remoteTagsFile.id);
          if (parsed?.version === 1) this.chronoDb.importTagsRulesBundle(parsed);
        } catch {
          failedFiles++;
        }
      }
      await this.uploadDriveJson(
        token,
        folderId,
        TAGS_RULES_FILENAME,
        remoteTagsFile?.id,
        this.chronoDb.exportTagsRulesBundle()
      );

      // 2. Load our previous upload manifest so unchanged historical days/years are skipped!
      const pcManifestName = manifestFilename('pc-local');
      const existingManifestFile = byName.get(pcManifestName);
      let prevManifest: DeviceSyncManifest | null = null;
      if (existingManifestFile) {
        try {
          const parsed = await this.downloadDriveJson<DeviceSyncManifest>(
            token,
            existingManifestFile.id
          );
          if (parsed?.version === 2 && parsed.files) prevManifest = parsed;
        } catch {
          // treat as fresh manifest
        }
      }

      const now = new Date();
      const cutoffDate = formatLocalDate(
        new Date(now.getFullYear(), now.getMonth(), now.getDate() - (RECENT_DAY_WINDOW - 1)).getTime()
      );
      const preservedFiles: Record<string, { hash: string; count: number; updatedAt: string }> = {};
      if (prevManifest?.files) {
        for (const [fname, meta] of Object.entries(prevManifest.files)) {
          if (byName.has(fname)) {
            preservedFiles[fname] = meta;
          }
        }
      }
      const nextManifest: DeviceSyncManifest = {
        version: 2,
        deviceId: 'pc-local',
        deviceName: this.getPcName(),
        platform: 'windows',
        updatedAt: nowIso,
        recentCutoffDate: cutoffDate,
        files: preservedFiles,
      };

      // 3. Upload recent PC daily bundles NEWEST FIRST (today first!) with incremental skip + retry
      const localBundles = this.chronoDb.exportLocalDayBundles(RECENT_DAY_WINDOW, this.getPcName());
      const dayUploadTasks: Array<{
        fname: string;
        hash: string;
        count: number;
        bundle: DeviceDayBundle;
      }> = [];

      for (const b of localBundles) {
        const fname = dayBundleFilename('pc-local', b.date);
        const hash = fingerprintPayload(b.activities);
        const unchanged =
          Boolean(byName.get(fname)) && prevManifest?.files?.[fname]?.hash === hash;
        if (unchanged) {
          nextManifest.files[fname] = prevManifest!.files[fname];
          skippedFiles++;
        } else {
          dayUploadTasks.push({ fname, hash, count: b.activities.length, bundle: b });
        }
      }

      await runWithConcurrency(dayUploadTasks, SYNC_CONCURRENCY, async (task) => {
        try {
          await this.uploadDriveJson(
            token,
            folderId,
            task.fname,
            byName.get(task.fname)?.id,
            task.bundle
          );
          nextManifest.files[task.fname] = {
            hash: task.hash,
            count: task.count,
            updatedAt: nowIso,
          };
          uploadedDays++;
        } catch {
          failedFiles++;
        }
      });

      // 4. Upload ALL older PC history (>30 days) as compact yearly archives (2026, 2025, 2024, 2023...)
      const localArchives = this.chronoDb.exportLocalYearlyArchives(cutoffDate, this.getPcName());
      const archiveUploadTasks: Array<{
        fname: string;
        hash: string;
        count: number;
        archive: DeviceArchiveBundle;
      }> = [];

      for (const arch of localArchives) {
        const fname = archiveBundleFilename('pc-local', arch.year);
        const hash = fingerprintPayload({
          fromDate: arch.fromDate,
          toDate: arch.toDate,
          rows: arch.rows,
        });
        const unchanged =
          Boolean(byName.get(fname)) && prevManifest?.files?.[fname]?.hash === hash;
        if (unchanged) {
          nextManifest.files[fname] = prevManifest!.files[fname];
          skippedFiles++;
        } else {
          archiveUploadTasks.push({ fname, hash, count: arch.rows.length, archive: arch });
        }
      }

      await runWithConcurrency(archiveUploadTasks, SYNC_CONCURRENCY, async (task) => {
        try {
          await this.uploadDriveJson(
            token,
            folderId,
            task.fname,
            byName.get(task.fname)?.id,
            task.archive
          );
          nextManifest.files[task.fname] = {
            hash: task.hash,
            count: task.count,
            updatedAt: nowIso,
          };
          uploadedArchives++;
        } catch {
          failedFiles++;
        }
      });

      // Persist updated PC manifest if anything uploaded or no manifest existed yet
      if (uploadedDays > 0 || uploadedArchives > 0 || !existingManifestFile) {
        try {
          await this.uploadDriveJson(
            token,
            folderId,
            pcManifestName,
            existingManifestFile?.id,
            nextManifest
          );
        } catch {
          // non-fatal
        }
      }

      // 5. Inspect remote manifests so stale daily files already folded into archives are skipped
      const remoteCutoffs = new Map<string, string>();
      for (const f of files) {
        const mParsed = parseManifestFilename(f.name);
        if (!mParsed || mParsed.deviceId === 'pc-local') continue;
        try {
          const m = await this.downloadDriveJson<DeviceSyncManifest>(token, f.id);
          if (m?.version === 2 && m.recentCutoffDate) {
            remoteCutoffs.set(mParsed.deviceId, m.recentCutoffDate);
          }
        } catch {
          // optional
        }
      }

      // 6. Download ALL remote (Android/mobile) day bundles (NEWEST FIRST) & yearly archives!
      const importedVersions = this.loadImportedFileVersions();
      const remoteDevices = new Set<string>();
      const deviceHasLocalRows = new Map<string, boolean>();
      const ensureDeviceHasRows = (devId: string): boolean => {
        if (!deviceHasLocalRows.has(devId)) {
          deviceHasLocalRows.set(devId, this.chronoDb.hasActivitiesForDevice(devId));
        }
        return deviceHasLocalRows.get(devId)!;
      };

      const remoteDayFiles: Array<{ file: DriveFileEntry; deviceId: string; date: string }> = [];
      const remoteArchiveFiles: Array<{ file: DriveFileEntry; deviceId: string; year: string }> = [];

      for (const f of files) {
        const dayParsed = parseDayBundleFilename(f.name);
        if (dayParsed && dayParsed.deviceId !== 'pc-local') {
          remoteDevices.add(dayParsed.deviceId);
          const rCutoff = remoteCutoffs.get(dayParsed.deviceId);
          if (rCutoff && dayParsed.date < rCutoff) {
            const hasArchiveForYear = files.some(
              (af) => af.name === archiveBundleFilename(dayParsed.deviceId, dayParsed.date.slice(0, 4))
            );
            if (hasArchiveForYear) continue;
          }
          remoteDayFiles.push({ file: f, ...dayParsed });
          continue;
        }
        const archParsed = parseArchiveBundleFilename(f.name);
        if (archParsed && archParsed.deviceId !== 'pc-local') {
          remoteDevices.add(archParsed.deviceId);
          remoteArchiveFiles.push({ file: f, ...archParsed });
        }
      }

      // Sort newest days first & newest archives first
      remoteDayFiles.sort((a, b) => b.date.localeCompare(a.date));
      remoteArchiveFiles.sort((a, b) => b.year.localeCompare(a.year));

      // Import remote day bundles first (newest -> oldest)
      await runWithConcurrency(remoteDayFiles, SYNC_CONCURRENCY, async ({ file, deviceId }) => {
        const versionKey = `${file.modifiedTime || ''}:${file.size || ''}`;
        if (
          importedVersions[file.name] === versionKey &&
          ensureDeviceHasRows(deviceId)
        ) {
          skippedFiles++;
          return;
        }
        try {
          const bundle = await this.downloadDriveJson<DeviceDayBundle>(token, file.id);
          if (bundle?.version !== 1) return;
          importedIntervals += this.chronoDb.importDeviceDayBundle(bundle);
          importedVersions[file.name] = versionKey;
          deviceHasLocalRows.set(deviceId, true);
          downloadedDays++;
        } catch {
          failedFiles++;
        }
      });

      // Import remote yearly archives
      await runWithConcurrency(remoteArchiveFiles, SYNC_CONCURRENCY, async ({ file, deviceId }) => {
        const versionKey = `${file.modifiedTime || ''}:${file.size || ''}`;
        if (
          importedVersions[file.name] === versionKey &&
          ensureDeviceHasRows(deviceId)
        ) {
          skippedFiles++;
          return;
        }
        try {
          const archive = await this.downloadDriveJson<DeviceArchiveBundle>(token, file.id);
          if (archive?.version !== 2 || archive.kind !== 'archive') return;
          importedIntervals += this.chronoDb.importDeviceArchiveBundle(archive);
          importedVersions[file.name] = versionKey;
          deviceHasLocalRows.set(deviceId, true);
          downloadedArchives++;
        } catch {
          failedFiles++;
        }
      });

      this.saveImportedFileVersions(importedVersions);
      this.chronoDb.setSetting('lastDeviceSyncAt', nowIso);
      this.onDataSynced?.();

      return {
        ok: true,
        uploadedDays,
        uploadedArchives,
        downloadedDays,
        downloadedArchives,
        skippedFiles,
        failedFiles,
        importedIntervals,
        devicesFound: remoteDevices.size + 1,
        syncedAt: nowIso,
      };
    } catch (err) {
      return {
        ok: false,
        uploadedDays: 0,
        uploadedArchives: 0,
        downloadedDays: 0,
        downloadedArchives: 0,
        skippedFiles: 0,
        failedFiles: 0,
        importedIntervals: 0,
        devicesFound: 1,
        syncedAt: nowIso,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Scans the Google Drive `ChronoLens/` folder without modifying local data, returning
   * every device, recent daily range, yearly archive, and tags/rules snapshot available
   * to selectively restore, annotated with what is missing vs already present locally.
   */
  public async inspectCloudBackup(): Promise<CloudBackupCatalog> {
    const checkedAt = new Date().toISOString();
    try {
      const token = await this.getValidGoogleAccessToken();
      const { allFolderIds } = await this.ensureDriveFolders(token);
      const files = await this.listAllFolderFiles(token, allFolderIds);
      const byName = new Map(files.map((f) => [f.name, f]));

      // Tags & rules metadata
      const tagsFile = byName.get(TAGS_RULES_FILENAME);
      let tagsCount: number | undefined;
      let rulesCount: number | undefined;
      if (tagsFile) {
        try {
          const tr = await this.downloadDriveJson<TagsRulesBundle>(token, tagsFile.id);
          if (tr?.version === 1) {
            tagsCount = Array.isArray(tr.tags) ? tr.tags.length : 0;
            rulesCount = Array.isArray(tr.rules) ? tr.rules.length : 0;
          }
        } catch {
          // non-fatal — still show tags-rules file as available
        }
      }

      // Read all device manifests in parallel to get friendly names, platforms, and cutoffs
      const manifestFiles = files
        .map((f) => ({ file: f, parsed: parseManifestFilename(f.name) }))
        .filter((x): x is { file: DriveFileEntry; parsed: { deviceId: string } } => Boolean(x.parsed));

      const manifestsByDevice = new Map<string, DeviceSyncManifest>();
      await runWithConcurrency(manifestFiles, SYNC_CONCURRENCY, async ({ file, parsed }) => {
        try {
          const m = await this.downloadDriveJson<DeviceSyncManifest>(token, file.id);
          if (m?.version === 2) {
            manifestsByDevice.set(parsed.deviceId, m);
          }
        } catch {
          // optional
        }
      });

      const knownLocalDevices = new Map(this.chronoDb.listDevices().map((d) => [d.id, d]));

      type Bucket = {
        dayFiles: Array<{ date: string; file: DriveFileEntry }>;
        archiveFiles: Array<{ year: string; file: DriveFileEntry }>;
      };
      const byDevice = new Map<string, Bucket>();
      const getBucket = (devId: string): Bucket => {
        let b = byDevice.get(devId);
        if (!b) {
          b = { dayFiles: [], archiveFiles: [] };
          byDevice.set(devId, b);
        }
        return b;
      };

      for (const f of files) {
        const dayParsed = parseDayBundleFilename(f.name);
        if (dayParsed) {
          getBucket(dayParsed.deviceId).dayFiles.push({ date: dayParsed.date, file: f });
          continue;
        }
        const archParsed = parseArchiveBundleFilename(f.name);
        if (archParsed) {
          getBucket(archParsed.deviceId).archiveFiles.push({ year: archParsed.year, file: f });
        }
      }

      const devices: CloudBackupDeviceInfo[] = [];
      let hasMissingPcHistory = false;

      for (const [deviceId, bucket] of byDevice.entries()) {
        const manifest = manifestsByDevice.get(deviceId);
        const archiveYearsSet = new Set(bucket.archiveFiles.map((a) => a.year));

        // Filter out legacy daily files already folded into a yearly archive for that device
        const cutoff = manifest?.recentCutoffDate;
        const effectiveDays = bucket.dayFiles
          .filter((d) => !(cutoff && d.date < cutoff && archiveYearsSet.has(d.date.slice(0, 4))))
          .sort((a, b) => b.date.localeCompare(a.date));

        const sortedArchives = [...bucket.archiveFiles].sort((a, b) => b.year.localeCompare(a.year));
        const recentDates = effectiveDays.map((d) => d.date);
        const archiveYears = sortedArchives.map((a) => a.year);

        const localCov = this.chronoDb.getLocalDeviceCoverage(deviceId, recentDates, archiveYears);
        const existingDateSet = new Set(localCov.existingDates);
        const existingYearSet = new Set(localCov.existingYears);

        const missingRecentDays = recentDates.filter((d) => !existingDateSet.has(d));
        const recentSizeBytes = effectiveDays.reduce(
          (acc, d) => acc + (d.file.size ? Number(d.file.size) || 0 : 0),
          0
        );

        const archives: CloudBackupArchiveInfo[] = sortedArchives.map((a) => ({
          year: a.year,
          fileId: a.file.id,
          fileName: a.file.name,
          sizeBytes: a.file.size ? Number(a.file.size) || 0 : 0,
          modifiedTime: a.file.modifiedTime ?? null,
          hasLocalData: existingYearSet.has(a.year),
        }));

        const localDev = knownLocalDevices.get(deviceId);
        const isCurrentPc = deviceId === 'pc-local';
        const platform: DevicePlatform =
          manifest?.platform ??
          localDev?.platform ??
          (isCurrentPc ? 'windows' : deviceId.startsWith('ios') ? 'ios' : 'android');
        const deviceName =
          manifest?.deviceName ||
          localDev?.name ||
          (isCurrentPc ? this.getPcName() : deviceId);

        let updatedAt: string | null = manifest?.updatedAt ?? null;
        if (!updatedAt) {
          const latestMod = [...effectiveDays.map((d) => d.file.modifiedTime), ...sortedArchives.map((a) => a.file.modifiedTime)]
            .filter((x): x is string => Boolean(x))
            .sort()
            .pop();
          updatedAt = latestMod ?? null;
        }

        if (isCurrentPc && (missingRecentDays.length > 0 || archives.some((a) => !a.hasLocalData))) {
          hasMissingPcHistory = true;
        }

        devices.push({
          deviceId,
          deviceName,
          platform,
          isCurrentPc,
          updatedAt,
          recentDays: recentDates,
          missingRecentDays,
          recentSizeBytes,
          archives,
          localActivityCount: localCov.totalRows,
        });
      }

      devices.sort((a, b) => {
        if (a.isCurrentPc !== b.isCurrentPc) return a.isCurrentPc ? -1 : 1;
        return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      });

      return {
        ok: true,
        checkedAt,
        hasTagsRules: Boolean(tagsFile),
        tagsRulesUpdatedAt: tagsFile?.modifiedTime ?? null,
        tagsCount,
        rulesCount,
        devices,
        hasMissingPcHistory,
      };
    } catch (err) {
      return {
        ok: false,
        checkedAt,
        hasTagsRules: false,
        tagsRulesUpdatedAt: null,
        devices: [],
        hasMissingPcHistory: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Selectively restores chosen devices, recent days, yearly archives, and/or tags & rules
   * from Google Drive after explicit user confirmation. Supports both `pc-local` and mobile devices.
   */
  public restoreFromGoogleDrive(req: CloudRestoreRequest): Promise<CloudRestoreResult> {
    if (this.restoreInFlight) return this.restoreInFlight;
    this.restoreInFlight = this.runRestoreFromGoogleDriveInternal(req).finally(() => {
      this.restoreInFlight = null;
    });
    return this.restoreInFlight;
  }

  private async runRestoreFromGoogleDriveInternal(
    req: CloudRestoreRequest
  ): Promise<CloudRestoreResult> {
    const restoredAt = new Date().toISOString();
    const mode = req.mode === 'overwrite' ? 'overwrite' : 'fill-missing';

    // Wait for any in-flight background sync before touching SQLite
    if (this.syncInFlight) {
      try {
        await this.syncInFlight;
      } catch {
        // ignore
      }
    }

    const hasSelection =
      req.restoreTagsRules ||
      req.selections.some((s) => s.includeRecentDays || s.archiveYears.length > 0);
    if (!hasSelection) {
      return {
        ok: false,
        mode,
        tagsRestored: false,
        restoredDays: 0,
        restoredArchives: 0,
        skippedDays: 0,
        skippedArchives: 0,
        failedFiles: 0,
        importedIntervals: 0,
        restoredAt,
        error: 'No history items selected to restore.',
      };
    }

    try {
      const token = await this.getValidGoogleAccessToken();
      const { allFolderIds } = await this.ensureDriveFolders(token);
      const files = await this.listAllFolderFiles(token, allFolderIds);
      const byName = new Map(files.map((f) => [f.name, f]));

      // Create an automatic local SQLite safety backup before overwriting existing data
      let backupCreatedPath: string | null = null;
      if (mode === 'overwrite' && this.onCreateSafetyBackup) {
        try {
          backupCreatedPath = await this.onCreateSafetyBackup();
        } catch {
          // non-fatal
        }
      }

      let tagsRestored = false;
      let restoredDays = 0;
      let restoredArchives = 0;
      let skippedDays = 0;
      let skippedArchives = 0;
      let failedFiles = 0;
      let importedIntervals = 0;

      // 1. Restore tags, rules & AI corrections FIRST so restored intervals link cleanly to tag IDs
      if (req.restoreTagsRules) {
        const tagsFile = byName.get(TAGS_RULES_FILENAME);
        if (tagsFile) {
          try {
            const parsed = await this.downloadDriveJson<TagsRulesBundle>(token, tagsFile.id);
            if (parsed?.version === 1) {
              this.chronoDb.importTagsRulesBundle(parsed);
              tagsRestored = true;
            }
          } catch {
            failedFiles++;
          }
        }
      }

      // Inspect manifests for selected devices so we skip redundant pre-cutoff daily files
      const cutoffsByDevice = new Map<string, string>();
      for (const sel of req.selections) {
        const mf = byName.get(manifestFilename(sel.deviceId));
        if (!mf) continue;
        try {
          const m = await this.downloadDriveJson<DeviceSyncManifest>(token, mf.id);
          if (m?.version === 2 && m.recentCutoffDate) {
            cutoffsByDevice.set(sel.deviceId, m.recentCutoffDate);
          }
        } catch {
          // optional
        }
      }

      const importedVersions = this.loadImportedFileVersions();
      const dayTasks: Array<{ file: DriveFileEntry; deviceId: string; date: string }> = [];
      const archiveTasks: Array<{ file: DriveFileEntry; deviceId: string; year: string }> = [];

      for (const sel of req.selections) {
        if (sel.includeRecentDays) {
          const explicitDates =
            sel.recentDates && sel.recentDates.length > 0 ? new Set(sel.recentDates) : null;
          const cutoff = cutoffsByDevice.get(sel.deviceId);
          for (const f of files) {
            const parsed = parseDayBundleFilename(f.name);
            if (!parsed || parsed.deviceId !== sel.deviceId) continue;
            if (explicitDates && !explicitDates.has(parsed.date)) continue;
            if (!explicitDates && cutoff && parsed.date < cutoff) {
              const hasArch = byName.has(
                archiveBundleFilename(sel.deviceId, parsed.date.slice(0, 4))
              );
              if (hasArch) continue;
            }
            dayTasks.push({ file: f, deviceId: sel.deviceId, date: parsed.date });
          }
        }

        const uniqueYears = Array.from(new Set(sel.archiveYears)).sort((a, b) => b.localeCompare(a));
        for (const yr of uniqueYears) {
          const fname = archiveBundleFilename(sel.deviceId, yr);
          const f = byName.get(fname);
          if (f) {
            archiveTasks.push({ file: f, deviceId: sel.deviceId, year: yr });
          }
        }
      }

      // Newest first
      dayTasks.sort((a, b) => b.date.localeCompare(a.date));
      archiveTasks.sort((a, b) => b.year.localeCompare(a.year));

      await runWithConcurrency(dayTasks, SYNC_CONCURRENCY, async ({ file, deviceId }) => {
        try {
          const bundle = await this.downloadDriveJson<DeviceDayBundle>(token, file.id);
          if (bundle?.version !== 1) return;
          const count = this.chronoDb.importDeviceDayBundle(bundle, {
            allowLocalPc: true,
            mode,
          });
          if (count > 0) {
            restoredDays++;
            importedIntervals += count;
          } else {
            skippedDays++;
          }
          if (deviceId !== 'pc-local') {
            importedVersions[file.name] = `${file.modifiedTime || ''}:${file.size || ''}`;
          }
        } catch {
          failedFiles++;
        }
      });

      await runWithConcurrency(archiveTasks, SYNC_CONCURRENCY, async ({ file, deviceId }) => {
        try {
          const archive = await this.downloadDriveJson<DeviceArchiveBundle>(token, file.id);
          if (archive?.version !== 2 || archive.kind !== 'archive') return;
          const count = this.chronoDb.importDeviceArchiveBundle(archive, {
            allowLocalPc: true,
            mode,
          });
          if (count > 0) {
            restoredArchives++;
            importedIntervals += count;
          } else {
            skippedArchives++;
          }
          if (deviceId !== 'pc-local') {
            importedVersions[file.name] = `${file.modifiedTime || ''}:${file.size || ''}`;
          }
        } catch {
          failedFiles++;
        }
      });

      this.saveImportedFileVersions(importedVersions);
      this.chronoDb.setSetting('lastDeviceSyncAt', restoredAt);
      this.onDataSynced?.();

      return {
        ok: true,
        mode,
        tagsRestored,
        restoredDays,
        restoredArchives,
        skippedDays,
        skippedArchives,
        failedFiles,
        importedIntervals,
        backupCreatedPath,
        restoredAt,
      };
    } catch (err) {
      return {
        ok: false,
        mode,
        tagsRestored: false,
        restoredDays: 0,
        restoredArchives: 0,
        skippedDays: 0,
        skippedArchives: 0,
        failedFiles: 0,
        importedIntervals: 0,
        restoredAt,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
