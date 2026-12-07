// Posts approved tweets from bot/queue/ when they're due, and records the result in the file.
// Run by .github/workflows/tweet-post.yml. A tweet is approved once its file is merged into main.
//
// Auth is OAuth 2.0 (user context). Repository secrets, set once by `node bot/authorize.mjs`:
//   X_CLIENT_ID, X_CLIENT_SECRET, X_REFRESH_TOKEN
// plus GH_SECRETS_PAT (passed in as GH_TOKEN), which lets this script save the new refresh
// token X issues on every refresh. Without these it only reports what it would post (dry run).

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { refreshAccessToken, hasXSecrets } from './x-oauth.mjs';

const QUEUE = new URL('./queue/', import.meta.url);
const ENDPOINT = 'https://api.x.com/2/tweets';
const live = hasXSecrets();
const MAX_PER_RUN = 2; // never burst; anything else waits for the next run

async function postTweet(token, text) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`X API ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body.data.id;
}

// --check: prove the secrets work end to end (refresh, save the new token, ask X who we are). Posts nothing.
if (process.argv.includes('--check')) {
  if (!live) { console.log('::error::Some X/GitHub secrets are missing.'); process.exit(1); }
  try {
    const token = await refreshAccessToken();
    const res = await fetch('https://api.x.com/2/users/me', { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`X API ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
    console.log(`Login works: posting as @${body.data.username}. New refresh token saved. Nothing was posted.`);
  } catch (err) { console.log(`::error::${err.message}`); process.exit(1); }
  process.exit(0);
}

if (!existsSync(QUEUE)) { console.log('No queue yet.'); process.exit(0); }
if (!live) console.log('::notice::X secrets not set, so this is a dry run. Nothing will be posted.');

// First pass: expire stale tweets and collect the ones due now.
const now = Date.now();
const files = [];
const due = [];
for (const name of readdirSync(QUEUE).filter((f) => f.endsWith('.json')).sort()) {
  const entry = { name, file: new URL(name, QUEUE), changed: false };
  entry.doc = JSON.parse(readFileSync(entry.file, 'utf8'));
  files.push(entry);
  for (const t of entry.doc.tweets) {
    if (t.posted_id || t.skipped) continue;
    if (now >= Date.parse(t.expires_at)) { t.skipped = 'expired before it was approved or posted'; entry.changed = true; continue; }
    if (now >= Date.parse(t.post_at)) due.push({ entry, t });
  }
}

let posted = 0, failed = false;
if (due.length && !live) {
  for (const { entry, t } of due) console.log(`[dry run] ${entry.name} ${t.kind}:\n${t.text}\n`);
} else if (due.length) {
  // Only refresh when there's something to post, so the token rotates as little as possible.
  let token;
  try { token = await refreshAccessToken(); } catch (err) { console.log(`::error::${err.message}`); failed = true; }
  for (const { entry, t } of token ? due.slice(0, MAX_PER_RUN) : []) {
    try {
      t.posted_id = await postTweet(token, t.text);
      t.posted_at = new Date().toISOString();
      console.log(`Posted ${entry.name} ${t.kind}: https://x.com/i/status/${t.posted_id}`);
      posted++; entry.changed = true;
    } catch (err) {
      console.log(`::error::${entry.name} ${t.kind}: ${err.message}`);
      failed = true;
      if (/\b(401|403)\b/.test(err.message)) break; // bad token or permissions: stop, don't hammer the API
    }
  }
}

for (const e of files) if (e.changed) writeFileSync(e.file, JSON.stringify(e.doc, null, 2) + '\n');
console.log(`Done: ${posted} posted.`);
if (failed) process.exitCode = 1;
