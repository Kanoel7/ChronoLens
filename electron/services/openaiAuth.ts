import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { shell } from 'electron';
import { AvailableAiModel, OpenAIAuthStatus } from '../../shared/types';
import { ChronoDatabase } from '../db/database';

const OPENAI_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const OPENAI_AUTH_URL = 'https://auth.openai.com/oauth/authorize';
const OPENAI_TOKEN_URL = 'https://auth.openai.com/oauth/token';
const REDIRECT_PORT = 1455;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/auth/callback`;
const OAUTH_SCOPE = 'openid profile email offline_access';

interface StoredOAuthTokens {
  accessToken: string;
  refreshToken: string;
  idToken?: string;
  expiresAt: number;
  email: string | null;
  accountId: string | null;
  planType: string | null;
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const json = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8');
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function extractClaims(accessToken: string, idToken?: string): {
  email: string | null;
  accountId: string | null;
  planType: string | null;
} {
  const accessPayload = decodeJwtPayload(accessToken) || {};
  const idPayload = idToken ? decodeJwtPayload(idToken) || {} : {};

  const authClaim =
    (accessPayload['https://api.openai.com/auth'] as Record<string, unknown> | undefined) ||
    (idPayload['https://api.openai.com/auth'] as Record<string, unknown> | undefined) ||
    {};

  const profileClaim =
    (accessPayload['https://api.openai.com/profile'] as Record<string, unknown> | undefined) || {};

  const email =
    (typeof idPayload.email === 'string' && idPayload.email) ||
    (typeof profileClaim.email === 'string' && profileClaim.email) ||
    (typeof accessPayload.email === 'string' && accessPayload.email) ||
    null;

  const accountId =
    (typeof authClaim.chatgpt_account_id === 'string' && authClaim.chatgpt_account_id) || null;

  const planType =
    (typeof authClaim.chatgpt_plan_type === 'string' && authClaim.chatgpt_plan_type) || null;

  return { email, accountId, planType };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function getCodexAuthPath(): string {
  return path.join(os.homedir(), '.codex', 'auth.json');
}

export class OpenAIAuthService {
  private activeServer: http.Server | null = null;
  private cancelSignIn: (() => void) | null = null;
  private refreshInFlight: Promise<{ accessToken: string; accountId: string | null }> | null = null;

  constructor(private chronoDb: ChronoDatabase) {}

  private loadTokens(): StoredOAuthTokens | null {
    const raw = this.chronoDb.getSecret('openaiOAuthTokens');
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredOAuthTokens;
    } catch {
      return null;
    }
  }

  private saveTokens(tokens: StoredOAuthTokens): void {
    this.chronoDb.setSecret('openaiOAuthTokens', JSON.stringify(tokens));
    this.chronoDb.setSetting('aiMode', 'chatgpt-oauth');
  }

  public disconnect(): void {
    this.chronoDb.deleteSetting('openaiOAuthTokens');
  }

  public getStatus(): OpenAIAuthStatus {
    const settings = this.chronoDb.getAppSettings();
    const hasCodexCliAuth = fs.existsSync(getCodexAuthPath());
    const tokens = this.loadTokens();

    if (tokens && tokens.accessToken) {
      return {
        connected: true,
        mode: 'chatgpt-oauth',
        email: tokens.email,
        accountId: tokens.accountId,
        planType: tokens.planType,
        expiresAt: tokens.expiresAt,
        hasCodexCliAuth,
      };
    }

    if (settings.aiHasApiKey) {
      return {
        connected: true,
        mode: 'api-key',
        email: null,
        accountId: null,
        planType: 'API Key',
        expiresAt: null,
        hasCodexCliAuth,
      };
    }

    return {
      connected: false,
      mode: 'none',
      email: null,
      accountId: null,
      planType: null,
      expiresAt: null,
      hasCodexCliAuth,
    };
  }

  public importFromCodexCli(): { ok: boolean; status?: OpenAIAuthStatus; error?: string } {
    try {
      const authPath = getCodexAuthPath();
      if (!fs.existsSync(authPath)) {
        return { ok: false, error: '~/.codex/auth.json not found' };
      }
      const parsed = JSON.parse(fs.readFileSync(authPath, 'utf-8')) as {
        tokens?: {
          access_token?: string;
          refresh_token?: string;
          id_token?: string;
          account_id?: string;
        };
      };
      const accessToken = parsed.tokens?.access_token;
      const refreshToken = parsed.tokens?.refresh_token;
      const idToken = parsed.tokens?.id_token;
      if (!accessToken || !refreshToken) {
        return { ok: false, error: 'No ChatGPT OAuth tokens found in ~/.codex/auth.json' };
      }
      const claims = extractClaims(accessToken, idToken);
      const accessPayload = decodeJwtPayload(accessToken);
      const exp = typeof accessPayload?.exp === 'number' ? accessPayload.exp * 1000 : Date.now() + 3600_000;

      this.saveTokens({
        accessToken,
        refreshToken,
        idToken,
        expiresAt: exp,
        email: claims.email,
        accountId: parsed.tokens?.account_id || claims.accountId,
        planType: claims.planType,
      });
      return { ok: true, status: this.getStatus() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  public async connectInBrowser(): Promise<{ ok: boolean; status?: OpenAIAuthStatus; error?: string }> {
    this.cancelSignIn?.();

    const verifier = base64Url(crypto.randomBytes(32));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64Url(crypto.randomBytes(16));

    const authUrl = new URL(OPENAI_AUTH_URL);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', OPENAI_CLIENT_ID);
    authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
    authUrl.searchParams.set('scope', OAUTH_SCOPE);
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('id_token_add_organizations', 'true');
    authUrl.searchParams.set('codex_cli_simplified_flow', 'true');
    authUrl.searchParams.set('originator', 'codex_cli_rs');

    return new Promise((resolve) => {
      let settled = false;
      const finish = (res: { ok: boolean; status?: OpenAIAuthStatus; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.cancelSignIn = null;
        this.stopServer();
        resolve(res);
      };
      this.cancelSignIn = () => finish({ ok: false, error: 'Sign-in was restarted.' });

      const timeout = setTimeout(() => {
        finish({ ok: false, error: 'Sign-in timed out after 3 minutes. Please try again.' });
      }, 180_000);

      const server = http.createServer(async (req, res) => {
        try {
          const url = new URL(req.url || '/', `http://localhost:${REDIRECT_PORT}`);
          if (url.pathname !== '/auth/callback') {
            res.writeHead(404);
            res.end('Not found');
            return;
          }

          const code = url.searchParams.get('code');
          const returnedState = url.searchParams.get('state');
          const errParam = url.searchParams.get('error');

          if (errParam) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<html><body style="background:#09090b;color:#f4f4f5;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh"><div><h2>Sign-in cancelled</h2><p>You can close this tab.</p></div></body></html>');
            clearTimeout(timeout);
            finish({ ok: false, error: `OpenAI sign-in error: ${errParam}` });
            return;
          }

          if (!code || returnedState !== state) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            res.end('Invalid OAuth state or missing authorization code.');
            return;
          }

          const body = new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: OPENAI_CLIENT_ID,
            code,
            code_verifier: verifier,
            redirect_uri: REDIRECT_URI,
          });

          const tokenResp = await fetch(OPENAI_TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
            signal: AbortSignal.timeout(30_000),
          });

          if (!tokenResp.ok) {
            const text = await tokenResp.text();
            res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<html><body style="background:#09090b;color:#f4f4f5;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh"><div><h2>Token exchange failed</h2><p>Please return to ChronoLens and try again.</p></div></body></html>');
            clearTimeout(timeout);
            finish({ ok: false, error: `Token exchange failed (${tokenResp.status}): ${text.slice(0, 200)}` });
            return;
          }

          const tokenJson = (await tokenResp.json()) as {
            access_token: string;
            refresh_token: string;
            id_token?: string;
            expires_in?: number;
          };

          const claims = extractClaims(tokenJson.access_token, tokenJson.id_token);
          const expiresAt = Date.now() + (tokenJson.expires_in ?? 3600) * 1000;

          this.saveTokens({
            accessToken: tokenJson.access_token,
            refreshToken: tokenJson.refresh_token,
            idToken: tokenJson.id_token,
            expiresAt,
            email: claims.email,
            accountId: claims.accountId,
            planType: claims.planType,
          });

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <html>
              <body style="background:#09090b;color:#f4f4f5;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
                <div style="text-align:center;padding:32px 40px;border-radius:16px;background:rgba(24,24,27,0.85);border:1px solid rgba(255,255,255,0.1)">
                  <h2 style="margin:0 0 8px;font-weight:600">Connected to ChronoLens</h2>
                  <p style="margin:0;color:#a1a1aa">ChatGPT account linked (${escapeHtml(claims.email || 'Active')}). You can close this tab.</p>
                </div>
              </body>
            </html>
          `);

          clearTimeout(timeout);
          finish({ ok: true, status: this.getStatus() });
        } catch (err) {
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('Sign-in failed. Please return to ChronoLens and try again.');
          finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      });

      server.on('error', (err) => {
        clearTimeout(timeout);
        finish({ ok: false, error: `Could not start OAuth callback server on port ${REDIRECT_PORT}: ${err.message}` });
      });

      this.activeServer = server;
      server.listen(REDIRECT_PORT, '127.0.0.1', () => {
        shell.openExternal(authUrl.toString());
      });
    });
  }

  public async getValidAccessToken(): Promise<{ accessToken: string; accountId: string | null }> {
    const tokens = this.loadTokens();
    if (!tokens) {
      throw new Error('ChatGPT account is not connected. Open Settings → AI Auto-Tagger to connect.');
    }

    // Refresh if expiring within 2 minutes
    if (Date.now() < tokens.expiresAt - 120_000) {
      return { accessToken: tokens.accessToken, accountId: tokens.accountId };
    }

    // Refresh tokens are single-use: concurrent callers must share one refresh request
    this.refreshInFlight ??= this.refreshTokens(tokens).finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  private async refreshTokens(tokens: StoredOAuthTokens): Promise<{ accessToken: string; accountId: string | null }> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: OPENAI_CLIENT_ID,
      refresh_token: tokens.refreshToken,
    });

    const resp = await fetch(OPENAI_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(30_000),
    });

    if (!resp.ok) {
      throw new Error(`ChatGPT token refresh failed (${resp.status}). Please reconnect in Settings.`);
    }

    const json = (await resp.json()) as {
      access_token: string;
      refresh_token?: string;
      id_token?: string;
      expires_in?: number;
    };

    const claims = extractClaims(json.access_token, json.id_token || tokens.idToken);
    const updated: StoredOAuthTokens = {
      accessToken: json.access_token,
      refreshToken: json.refresh_token || tokens.refreshToken,
      idToken: json.id_token || tokens.idToken,
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
      email: claims.email || tokens.email,
      accountId: claims.accountId || tokens.accountId,
      planType: claims.planType || tokens.planType,
    };
    this.saveTokens(updated);
    return { accessToken: updated.accessToken, accountId: updated.accountId };
  }

  public async listAvailableModels(): Promise<{ ok: boolean; models: AvailableAiModel[]; live: boolean; error?: string }> {
    const defaultEfforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
    const fallback: AvailableAiModel[] = [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', description: 'Fast, go-to model for coding and everyday work.', defaultReasoningLevel: 'low', reasoningLevels: defaultEfforts },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', description: 'Most capable model for complex work.', defaultReasoningLevel: 'low', reasoningLevels: defaultEfforts },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', description: 'Efficient model for visual understanding and everyday work.', defaultReasoningLevel: 'low', reasoningLevels: defaultEfforts },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', description: 'Previous generation model for everyday work.', defaultReasoningLevel: 'low', reasoningLevels: defaultEfforts },
      { id: 'gpt-6-luna', label: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', defaultReasoningLevel: 'medium', reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    ];

    const status = this.getStatus();
    if (!status.connected) {
      return { ok: true, models: fallback, live: false };
    }

    const found = new Map<string, AvailableAiModel>();
    const addModel = (m: AvailableAiModel) => {
      const cleanId = m.id.trim();
      if (!cleanId || cleanId.includes('reserved_gate') || cleanId === 'research') return;
      if (!found.has(cleanId)) {
        found.set(cleanId, { ...m, id: cleanId, label: m.label.trim() || cleanId });
      }
    };

    try {
      if (status.mode === 'chatgpt-oauth') {
        const { accessToken, accountId } = await this.getValidAccessToken();
        const headers: Record<string, string> = {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          originator: 'codex_cli_rs',
        };
        if (accountId) headers['chatgpt-account-id'] = accountId;

        const resp = await fetch('https://chatgpt.com/backend-api/codex/models?client_version=1.0.0', {
          headers,
          signal: AbortSignal.timeout(20_000),
        });
        if (resp.ok) {
          const json = (await resp.json()) as {
            models?: Array<{
              slug?: string;
              id?: string;
              display_name?: string;
              description?: string;
              visibility?: string;
              default_reasoning_level?: string;
              supported_reasoning_levels?: Array<string | { effort?: string; level?: string }>;
            }>;
          };
          for (const m of json.models || []) {
            const id = m.slug || m.id || '';
            if (!id || m.visibility === 'hide') continue;
            const efforts = (m.supported_reasoning_levels || [])
              .map((x) => (typeof x === 'string' ? x : x.effort || x.level || ''))
              .filter(Boolean);
            addModel({
              id,
              label: m.display_name || id,
              description: m.description,
              defaultReasoningLevel: m.default_reasoning_level || efforts[0] || 'medium',
              reasoningLevels: efforts.length > 0 ? efforts : ['low', 'medium', 'high'],
            });
          }
        }
      } else if (status.mode === 'api-key') {
        const apiKey = this.chronoDb.getSecret('aiApiKey');
        const settings = this.chronoDb.getAppSettings();
        const baseUrl = settings.aiApiBaseUrl.replace(/\/+$/, '');
        const resp = await fetch(`${baseUrl}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(20_000),
        });
        if (resp.ok) {
          const json = (await resp.json()) as { data?: Array<{ id?: string }> };
          const ids = (json.data || [])
            .map((m) => m.id || '')
            .filter((id) => id && !id.includes('embedding') && !id.includes('whisper') && !id.includes('tts') && !id.includes('dall-e') && !id.includes('moderation'))
            .sort((a, b) => b.localeCompare(a));
          for (const id of ids) {
            addModel({
              id,
              label: id,
              defaultReasoningLevel: 'medium',
              reasoningLevels: ['low', 'medium', 'high'],
            });
          }
        }
      }

      if (found.size > 0) {
        return { ok: true, models: Array.from(found.values()), live: true };
      }
      return { ok: true, models: fallback, live: false };
    } catch (err) {
      return {
        ok: true,
        models: fallback,
        live: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private stopServer(): void {
    if (this.activeServer) {
      try {
        this.activeServer.close();
      } catch {
        // ignore
      }
      this.activeServer = null;
    }
  }
}
