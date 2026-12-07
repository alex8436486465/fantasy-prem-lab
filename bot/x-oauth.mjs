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
