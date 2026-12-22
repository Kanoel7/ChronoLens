/**
 * ChronoLens Stateless Google OAuth Token Exchange Worker (Cloudflare Workers Free Tier)
 *
 * Security invariants:
 * - Stores ZERO user data, logs ZERO tokens, touches ZERO Google Drive files.
 * - Holds GOOGLE_CLIENT_SECRET exclusively as an encrypted Cloudflare Worker Secret.
 * - Strictly restricts token exchanges to ChronoLens's exact Desktop OAuth client & loopback redirect URI.
 */

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ALLOWED_REDIRECT_URI = 'http://127.0.0.1:43825/oauth/google';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/health') {
      return json({ ok: true, service: 'chronolens-oauth-proxy' });
    }

    if (request.method !== 'POST' || url.pathname !== '/oauth/google/token') {
      return json({ error: 'not_found' }, 404);
    }

    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return json({ error: 'server_misconfigured' }, 500);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'invalid_json' }, 400);
    }

    const grantType = body?.grant_type;
    const params = new URLSearchParams();
    params.set('client_id', env.GOOGLE_CLIENT_ID);
    params.set('client_secret', env.GOOGLE_CLIENT_SECRET);

    if (grantType === 'authorization_code') {
      if (!body.code || !body.code_verifier) {
        return json({ error: 'missing_code_or_verifier' }, 400);
      }
      if (body.redirect_uri !== ALLOWED_REDIRECT_URI) {
        return json({ error: 'invalid_redirect_uri' }, 400);
      }
      params.set('grant_type', 'authorization_code');
      params.set('code', String(body.code));
      params.set('code_verifier', String(body.code_verifier));
      params.set('redirect_uri', ALLOWED_REDIRECT_URI);
    } else if (grantType === 'refresh_token') {
      if (!body.refresh_token) {
        return json({ error: 'missing_refresh_token' }, 400);
      }
      params.set('grant_type', 'refresh_token');
      params.set('refresh_token', String(body.refresh_token));
    } else {
      return json({ error: 'unsupported_grant_type' }, 400);
    }

    const upstream = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  },
};
