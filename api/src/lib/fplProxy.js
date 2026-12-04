'use strict';
/**
 * FPL API proxy core.
 *
 * Why a proxy at all?
 *  - fantasy.premierleague.com does not send CORS headers, so browsers cannot call it directly.
 *  - We cache responses so many visitors cost us (and FPL) one upstream request.
 *  - We shrink the 1.8 MB bootstrap payload to only the fields the site uses.
 *
 * Security: only an allowlist of path shapes is forwarded (prevents the proxy from being
 * abused as an open relay / SSRF gadget), and query strings are rebuilt from known keys.
 */

const UPSTREAM = 'https://fantasy.premierleague.com/api/';
const UPSTREAM_TIMEOUT_MS = 8000;
const MAX_CACHE_ENTRIES = 500;

const ELEMENT_FIELDS = [
  'id', 'web_name', 'first_name', 'second_name', 'team', 'element_type', 'now_cost', 'total_points',
  'event_points', 'form', 'points_per_game', 'selected_by_percent', 'ep_next', 'minutes', 'starts',
  'goals_scored', 'assists', 'clean_sheets', 'bonus', 'ict_index', 'expected_goals', 'expected_assists',
  'expected_goal_involvements', 'cost_change_event', 'cost_change_start', 'transfers_in_event',
  'transfers_out_event', 'status', 'news', 'chance_of_playing_next_round',
];
const TEAM_FIELDS = [
  'id', 'name', 'short_name', 'strength', 'strength_overall_home', 'strength_overall_away',
  'strength_attack_home', 'strength_attack_away', 'strength_defence_home', 'strength_defence_away',
];
const EVENT_FIELDS = [
  'id', 'name', 'deadline_time', 'finished', 'is_current', 'is_next', 'average_entry_score',
  'highest_score', 'most_captained', 'most_selected', 'most_transferred_in', 'top_element',
];

const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

function slimBootstrap(d) {
  return {
    total_players: d.total_players,
    events: d.events.map((e) => pick(e, EVENT_FIELDS)),
    teams: d.teams.map((t) => pick(t, TEAM_FIELDS)),
    element_types: d.element_types.map((t) => pick(t, ['id', 'singular_name_short', 'plural_name'])),
    elements: d.elements.filter((e) => !e.removed).map((e) => pick(e, ELEMENT_FIELDS)),
  };
}

// Path allowlist. ttl = seconds a response stays fresh in our cache.
const ROUTES = [
  { re: /^bootstrap-static$/, ttl: 300, transform: slimBootstrap },
  { re: /^fixtures$/, ttl: 600, query: { event: /^\d{1,2}$/, future: /^[01]$/ } },
  { re: /^event-status$/, ttl: 60 },
  { re: /^event\/\d{1,2}\/live$/, ttl: 60 },
  { re: /^element-summary\/\d{1,4}$/, ttl: 600 },
  { re: /^entry\/\d{1,10}$/, ttl: 120 },
  { re: /^entry\/\d{1,10}\/history$/, ttl: 300 },
  { re: /^entry\/\d{1,10}\/transfers$/, ttl: 300 },
  { re: /^entry\/\d{1,10}\/event\/\d{1,2}\/picks$/, ttl: 300 },
];

const cache = new Map(); // key -> { body, status, fetchedAt, expiresAt }
const inflight = new Map(); // key -> Promise (request coalescing)
const stats = { hits: 0, misses: 0, stale: 0, errors: 0, lastUpstreamMs: null, startedAt: Date.now() };

function cacheSet(key, value) {
  if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value); // evict oldest
  cache.set(key, value);
}

function json(status, obj, extra = {}) {
  return {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
    body: typeof obj === 'string' ? obj : JSON.stringify(obj),
  };
}

async function fetchUpstream(url) {
  const t0 = Date.now();
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FantasyPremLab/1.0)', Accept: 'application/json' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  const ms = Date.now() - t0;
  stats.lastUpstreamMs = ms;
  if (!res.ok) {
    const err = new Error(`Upstream returned ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return { data: await res.json(), ms };
}

/**
 * @param {string} rawPath e.g. "entry/123/history"
 * @param {URLSearchParams} searchParams
 */
async function handleFpl(rawPath, searchParams) {
  const path = String(rawPath || '').replace(/^\/+|\/+$/g, '');
  const route = ROUTES.find((r) => r.re.test(path));
  if (!route) return json(404, { error: 'Unknown or disallowed endpoint' });

  // Rebuild query string from allowlisted keys only.
  const qs = new URLSearchParams();
  for (const [k, re] of Object.entries(route.query || {})) {
    const v = searchParams.get(k);
    if (v !== null && re.test(v)) qs.set(k, v);
  }
  const query = qs.toString();
  const key = path + (query ? `?${query}` : '');
  const url = `${UPSTREAM}${path}/${query ? `?${query}` : ''}`;

  const cacheHeaders = (state, dur) => ({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': `public, max-age=${Math.min(route.ttl, 60)}, stale-while-revalidate=${route.ttl}`,
    'X-Cache': state,
    'Server-Timing': state === 'MISS' ? `upstream;dur=${dur}` : `cache;desc="${state}";dur=0`,
  });

  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) {
    stats.hits++;
    return { status: 200, headers: { ...cacheHeaders('HIT'), Age: String(Math.round((now - hit.fetchedAt) / 1000)) }, body: hit.body };
  }

  stats.misses++;
  try {
    let p = inflight.get(key);
    if (!p) {
      p = fetchUpstream(url)
        .then(({ data, ms }) => {
          const body = JSON.stringify(route.transform ? route.transform(data) : data);
          cacheSet(key, { body, fetchedAt: Date.now(), expiresAt: Date.now() + route.ttl * 1000 });
          return { body, ms };
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    const { body, ms } = await p;
    return { status: 200, headers: cacheHeaders('MISS', ms), body };
  } catch (err) {
    stats.errors++;
    if (hit) {
      // stale-if-error: better old data than none.
      stats.stale++;
      return { status: 200, headers: cacheHeaders('STALE'), body: hit.body };
    }
    if (err.status === 404) return json(404, { error: 'Not found on FPL (check the ID)' });
    const status = err.name === 'TimeoutError' ? 504 : 502;
    return json(status, { error: 'The FPL API is unavailable right now. Please try again shortly.' });
  }
}

let lastProbe = null;
async function health(searchParams) {
  if (searchParams && searchParams.get('probe') === '1') {
    // Cache the probe for 30s so this endpoint can't be used to hammer FPL.
    if (!lastProbe || Date.now() - lastProbe.at > 30000) {
      try {
        const { ms } = await fetchUpstream(`${UPSTREAM}event-status/`);
        lastProbe = { at: Date.now(), ok: true, ms };
      } catch (e) {
        lastProbe = { at: Date.now(), ok: false, ms: null, error: e.message };
      }
    }
  }
  return json(200, {
    status: 'ok',
    time: new Date().toISOString(),
    uptimeSec: Math.round((Date.now() - stats.startedAt) / 1000),
    region: process.env.REGION_NAME || process.env.WEBSITE_SITE_NAME || 'local',
    runtime: `node ${process.version}`,
    cache: { entries: cache.size, hits: stats.hits, misses: stats.misses, staleServed: stats.stale, upstreamErrors: stats.errors },
    lastUpstreamMs: stats.lastUpstreamMs,
    probe: lastProbe,
  });
}

module.exports = { handleFpl, health, slimBootstrap, ROUTES };
