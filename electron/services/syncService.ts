import crypto from 'crypto';
import http from 'http';
import os from 'os';
import { shell } from 'electron';
import type {
  DeviceDayBundle,
  SyncResult,
  SyncStatus,
  TagsRulesBundle,
} from '../../shared/types';
import { ChronoDatabase } from '../db/database';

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

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function dayBundleFilename(deviceId: string, date: string): string {
  const safeId = deviceId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `day-${safeId}-${date}.json`;
}

function parseDayBundleFilename(filename: string): { deviceId: string; date: string } | null {
  const m = filename.match(/^day-([a-zA-Z0-9_-]+)-(\d{4}-\d{2}-\d{2})\.json$/);
  if (!m) return null;
  return { deviceId: m[1], date: m[2] };
}

export class SyncService {
  private autoSyncTimer: NodeJS.Timeout | null = null;
  private activeOAuthServer: http.Server | null = null;
  private onDataSynced?: () => void;

  constructor(private chronoDb: ChronoDatabase, onDataSynced?: () => void) {
    this.onDataSynced = onDataSynced;
    if (!this.chronoDb.getSetting('pcDeviceName')) {
      this.chronoDb.setSetting('pcDeviceName', os.hostname() || 'Windows PC');
    }
  }

  public start(): void {
    // Periodic Google Drive sync every 15 minutes when connected
    this.autoSyncTimer = setInterval(() => {
      if (this.loadGoogleTokens()) {
        void this.syncGoogleDrive().catch(() => {});
      }
    }, 15 * 60_000);
  }

  public stop(): void {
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

  public getStatus(): SyncStatus {
    const pcName = this.getPcName();
    const clientId = this.chronoDb.getSetting('googleDriveClientId') || '';
    const hasSecret = Boolean(this.getGoogleClientSecret());
    const tokens = this.loadGoogleTokens();

    return {
      pcDeviceId: 'pc-local',
      pcDeviceName: pcName,
      googleDriveConnected: Boolean(tokens?.accessToken),
      googleDriveEmail: tokens?.email ?? null,
      googleDriveClientId: clientId,
      googleDriveHasSecret: hasSecret,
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
      res = await fetch(BUILTIN_OAUTH_PROXY_URL, {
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
      res = await fetch(GOOGLE_TOKEN_URL, {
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

  private async ensureDriveFolder(token: string): Promise<string> {
    const q = encodeURIComponent(
      `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
    );
    const res = await fetch(`${DRIVE_FILES_URL}?q=${q}&fields=files(id,name)&spaces=drive`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Drive folder query failed (${res.status})`);
    const data = (await res.json()) as { files?: Array<{ id: string }> };
    if (data.files && data.files.length > 0) return data.files[0].id;

    const createRes = await fetch(DRIVE_FILES_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: DRIVE_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    if (!createRes.ok) throw new Error(`Drive folder creation failed (${createRes.status})`);
    const created = (await createRes.json()) as { id: string };
    return created.id;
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
      const res = await fetch(`${DRIVE_UPLOAD_URL}/${existingId}?uploadType=media`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: jsonStr,
      });
      if (!res.ok) throw new Error(`Drive update ${filename} failed (${res.status})`);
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
    const res = await fetch(`${DRIVE_UPLOAD_URL}?uploadType=multipart`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    if (!res.ok) throw new Error(`Drive create ${filename} failed (${res.status})`);
  }

  public async syncGoogleDrive(): Promise<SyncResult> {
    const nowIso = new Date().toISOString();
    try {
      const token = await this.getValidGoogleAccessToken();
      const folderId = await this.ensureDriveFolder(token);
      const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
      const listRes = await fetch(
        `${DRIVE_FILES_URL}?q=${q}&fields=files(id,name,modifiedTime)&pageSize=400`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!listRes.ok) throw new Error(`Drive list failed (${listRes.status})`);
      const listJson = (await listRes.json()) as {
        files?: Array<{ id: string; name: string }>;
      };
      const files = listJson.files ?? [];
      const byName = new Map(files.map((f) => [f.name, f]));

      // 1. Merge remote tags & rules, then upload updated snapshot
      const remoteTagsFile = byName.get(TAGS_RULES_FILENAME);
      if (remoteTagsFile) {
        const r = await fetch(`${DRIVE_FILES_URL}/${remoteTagsFile.id}?alt=media`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (r.ok) {
          const parsed = (await r.json()) as TagsRulesBundle;
          if (parsed?.version === 1) this.chronoDb.importTagsRulesBundle(parsed);
        }
      }
      await this.uploadDriveJson(
        token,
        folderId,
        TAGS_RULES_FILENAME,
        remoteTagsFile?.id,
        this.chronoDb.exportTagsRulesBundle()
      );

      // 2. Upload PC day bundles (last 30 days)
      const localBundles = this.chronoDb.exportLocalDayBundles(30, this.getPcName());
      let uploadedDays = 0;
      for (const b of localBundles) {
        const fname = dayBundleFilename('pc-local', b.date);
        await this.uploadDriveJson(token, folderId, fname, byName.get(fname)?.id, b);
        uploadedDays++;
      }

      // 3. Download all non-PC (Android/mobile) day bundles
      let downloadedDays = 0;
      let importedIntervals = 0;
      const remoteDevices = new Set<string>();
      for (const f of files) {
        const parsed = parseDayBundleFilename(f.name);
        if (!parsed || parsed.deviceId === 'pc-local') continue;
        const r = await fetch(`${DRIVE_FILES_URL}/${f.id}?alt=media`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!r.ok) continue;
        const bundle = (await r.json()) as DeviceDayBundle;
        if (bundle?.version !== 1) continue;
        remoteDevices.add(bundle.deviceId);
        importedIntervals += this.chronoDb.importDeviceDayBundle(bundle);
        downloadedDays++;
      }

      this.chronoDb.setSetting('lastDeviceSyncAt', nowIso);
      this.onDataSynced?.();

      return {
        ok: true,
        uploadedDays,
        downloadedDays,
        importedIntervals,
        devicesFound: remoteDevices.size + 1,
        syncedAt: nowIso,
      };
    } catch (err) {
      return {
        ok: false,
        uploadedDays: 0,
        downloadedDays: 0,
        importedIntervals: 0,
        devicesFound: 1,
        syncedAt: nowIso,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
