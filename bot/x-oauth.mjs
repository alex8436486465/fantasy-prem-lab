// OAuth 2.0 helpers for the X API (user context).
// X apps created from December 2026 can't use OAuth 1.0a, so the bot posts with an
// OAuth 2.0 access token. Access tokens last about two hours. Refresh tokens are single-use:
// every refresh returns a new one, which must be saved straight away or the bot loses access.

export const AUTHORIZE_URL = 'https://x.com/i/oauth2/authorize';
export const TOKEN_URL = 'https://api.x.com/2/oauth2/token';
export const SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'offline.access'];

// Confidential clients ("Web App, Automated App or Bot") authenticate with HTTP Basic.
export async function tokenRequest(clientId, clientSecret, params) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (clientSecret) headers.Authorization = 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers,
    body: new URLSearchParams({ ...params, client_id: clientId }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    // Never echo the response in full: on success it holds tokens. On failure it holds only an error code.
    throw new Error(`X token endpoint ${res.status}: ${body.error || 'unknown_error'} ${body.error_description || ''}`.trim());
  }
  return body; // { access_token, refresh_token, expires_in, scope, token_type }
}

// Swap the stored refresh token (repo secret X_REFRESH_TOKEN) for an access token, and save the
// replacement refresh token before doing anything else. If saving fails, throw: the old token no
// longer works. Needs X_CLIENT_ID, X_CLIENT_SECRET, X_REFRESH_TOKEN and GH_TOKEN (a token allowed to
// write repo secrets). Workflows that call this share the "tweet-post" concurrency group, so two
// runs never refresh at once.
export async function refreshAccessToken(env = process.env) {
  const { spawnSync } = await import('node:child_process');
  const t = await tokenRequest(env.X_CLIENT_ID, env.X_CLIENT_SECRET, { grant_type: 'refresh_token', refresh_token: env.X_REFRESH_TOKEN });
  console.log(`::add-mask::${t.access_token}`);
  if (t.refresh_token) {
    console.log(`::add-mask::${t.refresh_token}`);
    const args = ['secret', 'set', 'X_REFRESH_TOKEN'];
    if (env.GITHUB_REPOSITORY) args.push('--repo', env.GITHUB_REPOSITORY);
    const r = spawnSync('gh', args, { input: t.refresh_token, encoding: 'utf8' });
    if (r.status !== 0) {
      throw new Error(`Couldn't save the new X refresh token (${(r.stderr || '').trim().slice(0, 200)}). ` +
        'Check GH_SECRETS_PAT has "Secrets: read and write" on this repo, then run node bot/authorize.mjs again.');
    }
  }
  return t.access_token;
}

export const hasXSecrets = (env = process.env) => Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET && env.X_REFRESH_TOKEN && env.GH_TOKEN);
