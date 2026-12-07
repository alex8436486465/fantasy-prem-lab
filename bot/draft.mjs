// Drafts the week's tweets from live FPL data and writes them to bot/queue/.
// Run by .github/workflows/tweet-draft.yml, which opens a pull request for approval.
//
//   node bot/draft.mjs            write any batch that's due
//   node bot/draft.mjs --print    print what would be drafted now, write nothing
//   node bot/draft.mjs --force    draft both batches for the next gameweek now
//
// Two batches per gameweek, so the time-sensitive tweets use fresh data:
//   early (from 4 days before the deadline): price risers
//   late  (from 30 hours before the deadline): transfer targets (uses fresh injury news), captain shortlist

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tweetLength } from './tweet-length.mjs';

const API = process.env.FPL_API || 'https://fantasypremlab.co.uk/api/fpl/';
const SITE = 'https://fantasypremlab.co.uk';
const QUEUE = new URL('./queue/', import.meta.url);
const HOUR = 3600e3;
const args = new Set(process.argv.slice(2));

async function get(path) {
  const res = await fetch(API + path, { headers: { 'User-Agent': 'FantasyPremLab-bot' } });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

const [boot, fixtures] = await Promise.all([get('bootstrap-static'), get('fixtures?future=1')]);
const next = boot.events.find((e) => e.is_next);
if (!next) { console.log('No upcoming gameweek (end of season?). Nothing to draft.'); process.exit(0); }

const gw = next.id;
const deadline = new Date(next.deadline_time).getTime();
const now = Date.now();
const teams = new Map(boot.teams.map((t) => [t.id, t]));
const players = boot.elements;

// team -> gameweek -> [{opp, home, fdr}]
const fx = new Map();
for (const f of fixtures) {
  if (!f.event) continue;
  for (const [team, opp, home, fdr] of [[f.team_h, f.team_a, true, f.team_h_difficulty], [f.team_a, f.team_h, false, f.team_a_difficulty]]) {
    if (!fx.has(team)) fx.set(team, new Map());
    const m = fx.get(team);
    if (!m.has(f.event)) m.set(f.event, []);
    m.get(f.event).push({ opp, home, fdr });
  }
}
const games = (team, ev) => fx.get(team)?.get(ev) || [];
const opp = (g) => `${teams.get(g.opp).short_name} (${g.home ? 'H' : 'A'})`;
const iso = (t) => new Date(t).toISOString();

// Hashtags in priority order: general FPL tags, then the topic's own.
const MIN_TAGS = 3, MAX_TAGS = 6;
const hashtags = (...topic) => ['#FPL', `#GW${gw}`, ...topic, '#FPLCommunity', '#FantasyPL', '#PremierLeague'];

// Keep adding lines while the tweet still fits (with at least MIN_TAGS hashtags),
// then add more hashtags while there's room.
function fit(head, lines, tail, tags = []) {
  const build = (used, n) => [head, '', ...used, '', tail, ...(n ? ['', tags.slice(0, n).join(' ')] : [])].join('\n');
  const minTags = Math.min(MIN_TAGS, tags.length);
  const used = [];
  for (const l of lines) {
    if (tweetLength(build([...used, l], minTags)) > 280) break;
    used.push(l);
  }
  if (!used.length) return null;
  let n = minTags;
  while (n < Math.min(MAX_TAGS, tags.length) && tweetLength(build(used, n + 1)) <= 280) n++;
  return build(used, n);
}

// ---- tweet builders ---------------------------------------------------------------
function priceRisers() {
  const up = players.filter((p) => p.cost_change_event > 0)
    .sort((a, b) => b.transfers_in_event - a.transfers_in_event).slice(0, 6);
  if (!up.length) return null;
  const lines = up.map((p) => `${p.web_name} (${teams.get(p.team).short_name}) £${(p.now_cost / 10).toFixed(1)}m ↑${(p.cost_change_event / 10).toFixed(1)}`);
  return fit(`Who's gone up since the last deadline 📈`, lines, `Sell one later and you only keep half the rise: ${SITE}/guides/how-fpl-selling-prices-work`, hashtags('#FPLPriceChanges'));
}

// Best players to bring in: fit (not flagged by FPL), playing regularly, in form, with kind fixtures.
// Score = (form + points per game) / 2 x fixture ease over the next three gameweeks.
// Doubles count twice, blanks count zero. One player per club and two per position, for a useful mix.
function transferTargets() {
  const span = [gw, gw + 1, gw + 2];
  const fit_ = (p) => p.status === 'a' || (p.status === 'd' && (p.chance_of_playing_next_round ?? 0) >= 75);
  const regular = (p) => p.minutes >= Math.max(1, gw - 1) * 90 * 0.5; // at least half the possible minutes
  const scored = players.filter((p) => fit_(p) && regular(p) && games(p.team, gw).length).map((p) => {
    const ease = span.reduce((s, ev) => s + games(p.team, ev).reduce((t, g) => t + (6 - g.fdr) / 3, 0), 0) / span.length;
    return { p, score: ((Number(p.form) + Number(p.points_per_game)) / 2) * ease };
  }).sort((a, b) => b.score - a.score);
  const clubs = new Set(), perPos = {};
  const picks = scored.filter(({ p }) => {
    if (clubs.has(p.team) || (perPos[p.element_type] || 0) >= 2) return false;
    clubs.add(p.team); perPos[p.element_type] = (perPos[p.element_type] || 0) + 1; return true;
  }).slice(0, 6);
  if (!picks.length) return null;
  const run = (team) => span.map((ev) => games(team, ev).map((g) => teams.get(g.opp).short_name[g.home ? 'toUpperCase' : 'toLowerCase']()).join('+') || 'blank').join(' ');
  const lines = picks.map(({ p }, i) => `${i + 1}. ${p.web_name} £${(p.now_cost / 10).toFixed(1)}m: ${run(p.team)}`);
  return fit(`GW${gw} transfer targets 🎯`, lines,
    `All fit and in form. Next 3 games shown, caps = home.\nPlan yours: ${SITE}/planner`, hashtags('#FPLTransfers'));
}

function captainShortlist() {
  const ok = (p) => p.status === 'a' || (p.status === 'd' && (p.chance_of_playing_next_round ?? 0) >= 75);
  const scored = players.filter(ok).map((p) => {
    const g = games(p.team, gw);
    const ease = g.reduce((s, x) => s + (6 - x.fdr) / 3, 0);
    return { p, g, score: Number(p.ep_next || 0) * (g.length ? ease / g.length : 0) * Math.max(1, g.length * 0.9) };
  }).filter((s) => s.g.length).sort((a, b) => b.score - a.score).slice(0, 3);
  if (!scored.length) return null;
  const lines = scored.map((s, i) => `${i + 1}. ${s.p.web_name} v ${s.g.map(opp).join(' & ')}`);
  return fit(`GW${gw} captain shortlist ⭐`, lines, `Picked on form and points per game, weighted for fixture difficulty. Wait for team news before you lock it in. ${SITE}`, hashtags('#FPLCaptain'));
}

// ---- batches ----------------------------------------------------------------------
const BATCHES = {
  early: { opensAt: deadline - 96 * HOUR, tweets: [
    { kind: 'prices', build: priceRisers, postAt: deadline - 48 * HOUR },
  ] },
  late: { opensAt: deadline - 30 * HOUR, tweets: [
    { kind: 'targets', build: transferTargets, postAt: deadline - 20 * HOUR },
    { kind: 'captain', build: captainShortlist, postAt: deadline - 5 * HOUR },
  ] },
};

const written = [];
for (const [name, b] of Object.entries(BATCHES)) {
  const file = new URL(`gw${gw}-${name}.json`, QUEUE);
  if (!args.has('--force') && !args.has('--print') && (now < b.opensAt || now > deadline)) continue;
  if (existsSync(file) && !args.has('--print')) continue;

  const tweets = b.tweets.map((t) => ({ kind: t.kind, text: t.build(), post_at: iso(Math.max(t.postAt, now)), expires_at: iso(deadline) }))
    .filter((t) => t.text);
  for (const t of tweets) t.length = tweetLength(t.text);
  const doc = { gameweek: gw, batch: name, deadline: iso(deadline), drafted_at: iso(now), tweets };

  if (args.has('--print')) {
    console.log(`\n=== GW${gw} ${name} batch ===`);
    for (const t of tweets) console.log(`\n[${t.kind}] posts ${t.post_at} (${t.length}/280)\n${t.text}`);
    continue;
  }
  mkdirSync(QUEUE, { recursive: true });
  writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  written.push(`bot/queue/gw${gw}-${name}.json`);
}

// Tell the workflow what was drafted.
if (process.env.GITHUB_OUTPUT && written.length) {
  writeFileSync(process.env.GITHUB_OUTPUT, `files=${written.join(' ')}\ngameweek=${gw}\nbatch=${written.map((f) => f.match(/-(\w+)\.json$/)[1]).join('-')}\n`, { flag: 'a' });
}
console.log(written.length ? `Drafted: ${written.join(', ')}` : 'Nothing due to draft.');
