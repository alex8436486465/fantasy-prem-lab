// Posts approved tweets from bot/queue/ when they're due, and records the result in the file.
// Run by .github/workflows/tweet-post.yml. A tweet is approved once its file is merged into main.
//
// Needs four secrets from an X developer app with Read and Write permission:
//   X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET
// Without them it only reports what it would post (dry run).

import { createHmac, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const QUEUE = new URL('./queue/', import.meta.url);
const ENDPOINT = 'https://api.x.com/2/tweets';
const { X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET } = process.env;
const live = Boolean(X_API_KEY && X_API_SECRET && X_ACCESS_TOKEN && X_ACCESS_SECRET);
const MAX_PER_RUN = 2; // never burst; anything else waits for the next run

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

// OAuth 1.0a user-context signature. With a JSON body, only the oauth_* params are signed.
function authHeader(method, url) {
  const oauth = {
    oauth_consumer_key: X_API_KEY,
    oauth_nonce: randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: X_ACCESS_TOKEN,
    oauth_version: '1.0',
  };
  const params = Object.keys(oauth).sort().map((k) => `${enc(k)}=${enc(oauth[k])}`).join('&');
  const base = [method, enc(url), enc(params)].join('&');
  oauth.oauth_signature = createHmac('sha1', `${enc(X_API_SECRET)}&${enc(X_ACCESS_SECRET)}`).update(base).digest('base64');
  return 'OAuth ' + Object.keys(oauth).sort().map((k) => `${enc(k)}="${enc(oauth[k])}"`).join(', ');
}

async function postTweet(text) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: authHeader('POST', ENDPOINT), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`X API ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body.data.id;
}

if (!existsSync(QUEUE)) { console.log('No queue yet.'); process.exit(0); }
if (!live) console.log('::notice::X API secrets not set, so this is a dry run. Nothing will be posted.');

const now = Date.now();
let posted = 0, failed = false;
for (const name of readdirSync(QUEUE).filter((f) => f.endsWith('.json')).sort()) {
  const file = new URL(name, QUEUE);
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  let changed = false;
  for (const t of doc.tweets) {
    if (t.posted_id || t.skipped) continue;
    if (now >= Date.parse(t.expires_at)) { t.skipped = 'expired before it was approved or posted'; changed = true; continue; }
    if (now < Date.parse(t.post_at)) continue;
    if (!live) { console.log(`[dry run] ${name} ${t.kind}:\n${t.text}\n`); continue; }
    if (posted >= MAX_PER_RUN) continue;
    try {
      t.posted_id = await postTweet(t.text);
      t.posted_at = new Date().toISOString();
      console.log(`Posted ${name} ${t.kind}: https://x.com/i/status/${t.posted_id}`);
      posted++; changed = true;
    } catch (err) {
      console.log(`::error::${name} ${t.kind}: ${err.message}`);
      failed = true;
      if (/\b(401|403)\b/.test(err.message)) break; // bad keys or permissions: stop, don't hammer the API
    }
  }
  if (changed) writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
}
console.log(`Done: ${posted} posted.`);
if (failed) process.exitCode = 1;
