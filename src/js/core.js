// Shared helpers: API client with caching, data shaping, formatting, page chrome.

const API_BASE = '/api/fpl';
const inflight = new Map();

/** GET an FPL endpoint through our proxy. Caches in sessionStorage for `ttl` seconds. */
export async function getJSON(path, { ttl = 300 } = {}) {
  const key = `gwl:${path}`;
  try {
    const cached = JSON.parse(sessionStorage.getItem(key));
    if (cached && Date.now() - cached.t < ttl * 1000) return cached.d;
  } catch { /* ignore bad cache */ }

  if (inflight.has(path)) return inflight.get(path);
  const p = fetch(`${API_BASE}/${path}`, { headers: { Accept: 'application/json' } })
    .then(async (r) => {
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${r.status})`);
      }
      return r.json();
    })
    .then((d) => {
      try { sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), d })); } catch { /* quota */ }
      return d;
    })
    .finally(() => inflight.delete(path));
  inflight.set(path, p);
  return p;
}

let bootstrapPromise;
/** Bootstrap data, enriched with lookups. */
export function getBootstrap() {
  bootstrapPromise ??= getJSON('bootstrap-static').then((raw) => {
    const teams = new Map(raw.teams.map((t) => [t.id, t]));
    const positions = new Map(raw.element_types.map((t) => [t.id, t.singular_name_short]));
    const players = raw.elements.map((e) => ({
      ...e,
      teamObj: teams.get(e.team),
      pos: positions.get(e.element_type),
      price: e.now_cost / 10,
      formN: parseFloat(e.form) || 0,
      ppg: parseFloat(e.points_per_game) || 0,
      sel: parseFloat(e.selected_by_percent) || 0,
      xg: parseFloat(e.expected_goals) || 0,
      xa: parseFloat(e.expected_assists) || 0,
      epNext: parseFloat(e.ep_next) || 0,
      valuePts: e.now_cost ? e.total_points / (e.now_cost / 10) : 0,
    }));
    const byId = new Map(players.map((p) => [p.id, p]));
    const current = raw.events.find((e) => e.is_current) || null;
    const next = raw.events.find((e) => e.is_next) || null;
    return { ...raw, teams, positions, players, byId, current, next };
  });
  return bootstrapPromise;
}

/** Upcoming fixtures, grouped by team id -> gw -> [{opp, home, fdr}] */
export async function getFixtureMap() {
  const fixtures = await getJSON('fixtures?future=1', { ttl: 600 });
  const map = new Map();
  for (const f of fixtures) {
    if (!f.event) continue; // unscheduled (postponed) fixture
    for (const [team, opp, home, fdr] of [
      [f.team_h, f.team_a, true, f.team_h_difficulty],
      [f.team_a, f.team_h, false, f.team_a_difficulty],
    ]) {
      if (!map.has(team)) map.set(team, new Map());
      const gw = map.get(team);
      if (!gw.has(f.event)) gw.set(f.event, []);
      gw.get(f.event).push({ opp, home, fdr, kickoff: f.kickoff_time });
    }
  }
  return map;
}

// ---------- formatting ----------
const escMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => escMap[c]);
export const money = (n) => `£${Number(n).toFixed(1)}m`;
export const num = (n) => Number(n).toLocaleString('en-GB');
export const fmtDate = (iso) =>
  new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function statusPill(p) {
  if (p.status === 'a') return '';
  const chance = p.chance_of_playing_next_round;
  const cls = p.status === 'd' ? 'warn' : 'down';
  const label = p.status === 'd' && chance != null ? `${chance}%` : ({ i: 'Injured', s: 'Suspended', u: 'Unavailable', n: 'Unavailable', d: 'Doubt' }[p.status] || p.status);
  return `<span class="pill ${cls}" title="${esc(p.news)}">${esc(label)}</span>`;
}

export function showError(el, err) {
  el.innerHTML = `<div class="error" role="alert">${esc(err.message || err)}</div>`;
}

export function skeleton(el, rows = 5) {
  el.innerHTML = Array.from({ length: rows }, () => '<div class="skeleton"></div>').join('');
}

// ---------- ads ----------
// The AdSense loader script is in each page's <head> (AdSense verification looks for it there).
// Manual ad units: create them in AdSense and paste each unit's slot ID into a page's
// data-ad-slot="". Slots left empty are hidden, and Auto ads (if enabled) place ads instead.
export const ADSENSE_CLIENT = 'ca-pub-2413812001976406';

export function initAds() {
  document.querySelectorAll('.ad-slot').forEach((slot) => {
    if (!slot.dataset.adSlot) slot.hidden = true;
  });
  document.querySelectorAll('.ad-slot[data-ad-slot]:not([data-ad-slot=""])').forEach((slot) => {
    slot.classList.add('has-ad');
    slot.innerHTML = `<ins class="adsbygoogle" style="display:block;width:100%" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${esc(slot.dataset.adSlot)}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
    (window.adsbygoogle = window.adsbygoogle || []).push({});
  });
}

// ---------- page chrome ----------
function markActiveNav() {
  // Pages are served at clean URLs (/planner), but old .html links still redirect.
  const norm = (p) => p.replace(/\.html$/, '').replace(/\/index$/, '/');
  const here = norm(location.pathname);
  document.querySelectorAll('.nav-links a').forEach((a) => {
    const target = norm(new URL(a.href).pathname);
    // A guide article highlights the Guides tab.
    if (target === here || (target === '/guides/' && here.startsWith('/guides/'))) a.setAttribute('aria-current', 'page');
  });
  const y = document.getElementById('year');
  if (y) y.textContent = new Date().getFullYear();
}

markActiveNav();
initAds();
