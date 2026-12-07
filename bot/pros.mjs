// Fetches the latest posts from the FPL creators on the Pros page and writes data/pros.json.
// Run by .github/workflows/pros-refresh.yml twice a day. The page reads the file from GitHub,
// so updates show up without redeploying the site.
//
// Uses the same OAuth 2.0 login as the posting bot (tweet.read + users.read scopes).
// Each run costs 1 user lookup (only when an account is new) plus one timeline read per creator,
// at 5 posts each, the API's minimum page size.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { refreshAccessToken, hasXSecrets } from './x-oauth.mjs';

export const CREATORS = ['BenCrellin', 'FPLFocal', 'FPLGeneral', 'LetsTalk_FPL', 'FFScout', 'FPL_Harry'];
const KEEP = 3; // posts kept per creator
const API = 'https://api.x.com/2';
const OUT = new URL('../data/pros.json', import.meta.url);

async function get(token, path) {
  const res = await fetch(API + path, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`X API ${res.status} on ${path.split('?')[0]}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

if (!hasXSecrets()) { console.log('::notice::X secrets not set, so nothing was fetched.'); process.exit(0); }

const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { creators: {} };
const token = await refreshAccessToken();

// User IDs rarely change, so only look up creators we don't know yet (one request for all of them).
const missing = CREATORS.filter((h) => !old.creators?.[h]?.id);
const ids = Object.fromEntries(CREATORS.filter((h) => old.creators?.[h]?.id).map((h) => [h, old.creators[h].id]));
if (missing.length) {
  const users = await get(token, `/users/by?usernames=${missing.join(',')}`);
  for (const u of users.data || []) {
    const h = CREATORS.find((c) => c.toLowerCase() === u.username.toLowerCase());
    if (h) ids[h] = u.id;
  }
}

const creators = {};
let failed = 0;
for (const handle of CREATORS) {
  const prev = old.creators?.[handle];
  if (!ids[handle]) { console.log(`::warning::@${handle} wasn't found on X.`); failed++; continue; }
  try {
    const r = await get(token, `/users/${ids[handle]}/tweets?max_results=5&exclude=replies,retweets&tweet.fields=created_at`);
    const posts = (r.data || []).slice(0, KEEP).map((t) => ({ id: t.id, created_at: t.created_at }));
    creators[handle] = { id: ids[handle], posts: posts.length ? posts : prev?.posts || [] };
    console.log(`@${handle}: ${posts.length} posts, newest ${posts[0]?.created_at ?? 'none'}`);
  } catch (err) {
    // Keep the previous posts so the page still has something to show.
    console.log(`::warning::@${handle}: ${err.message}`);
    creators[handle] = { id: ids[handle], posts: prev?.posts || [] };
    failed++;
    if (/\b(401|402|403|429)\b/.test(err.message)) break; // auth, billing or rate limit: stop for this run
  }
}
// Creators skipped after an error keep their old posts, plus any ID looked up this run.
for (const h of CREATORS) if (!creators[h] && (ids[h] || old.creators?.[h])) creators[h] = { id: ids[h] ?? old.creators[h].id, posts: old.creators?.[h]?.posts || [] };

// Only rewrite the file when the posts changed, so quiet days don't create commits.
if (JSON.stringify(creators) === JSON.stringify(old.creators)) {
  console.log(`No new posts (${failed} problem${failed === 1 ? '' : 's'}).`);
} else {
  mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ updated_at: new Date().toISOString(), creators }, null, 2) + '\n');
  console.log(`Wrote data/pros.json (${failed} problem${failed === 1 ? '' : 's'}).`);
}
if (failed === CREATORS.length) process.exitCode = 1;
