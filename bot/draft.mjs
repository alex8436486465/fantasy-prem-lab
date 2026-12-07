// Drafts the week's tweets from live FPL data and writes them to bot/queue/.
// Run by .github/workflows/tweet-draft.yml, which opens a pull request for approval.
//
//   node bot/draft.mjs            write any batch that's due
//   node bot/draft.mjs --print    print what would be drafted now, write nothing
//   node bot/draft.mjs --force    draft both batches for the next gameweek now
//
// Two batches per gameweek, so the time-sensitive tweets use fresh data:
//   early (from 4 days before the deadline): fixture runs, price risers
//   late  (from 30 hours before the deadline): injury watch, captain shortlist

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
function fixtureRuns() {
  const span = [gw, gw + 1, gw + 2, gw + 3, gw + 4];
  const rows = boot.teams.map((t) => {
    const g = span.flatMap((ev) => games(t.id, ev));
    const blanks = span.filter((ev) => !games(t.id, ev).length).length;
    const avg = g.length ? g.reduce((s, x) => s + x.fdr, 0) / g.length : 5;
    return { t, avg: avg + blanks * 0.5, first: games(t.id, gw)[0] };
  }).sort((a, b) => a.avg - b.avg).slice(0, 5);
  const lines = rows.map((r, i) => `${i + 1}. ${r.t.name} – avg ${r.avg.toFixed(1)}${r.first ? `, starting v ${opp(r.first)}` : ''}`);
  return fit(`Kindest fixture runs, GW${gw}–${gw + 4} 🟢`, lines, `Full ticker: ${SITE}/fixtures`, hashtags('#FPLFixtures'));
}

function priceRisers() {
  const up = players.filter((p) => p.cost_change_event > 0)
    .sort((a, b) => b.transfers_in_event - a.transfers_in_event).slice(0, 6);
  if (!up.length) return null;
  const lines = up.map((p) => `${p.web_name} (${teams.get(p.team).short_name}) £${(p.now_cost / 10).toFixed(1)}m ↑${(p.cost_change_event / 10).toFixed(1)}`);
  return fit(`Price risers since the last deadline 📈`, lines, `You only keep half of a rise when you sell. Here's why: ${SITE}/guides/how-fpl-selling-prices-work`, hashtags('#FPLPriceChanges'));
}

function injuryWatch() {
  const flagged = players.filter((p) => ['d', 'i', 's'].includes(p.status) && Number(p.selected_by_percent) >= 2)
    .sort((a, b) => Number(b.selected_by_percent) - Number(a.selected_by_percent)).slice(0, 7);
  if (!flagged.length) return null;
  const lines = flagged.map((p) => {
    const chance = p.status === 's' ? 'suspended' : p.chance_of_playing_next_round != null ? `${p.chance_of_playing_next_round}%` : 'doubt';
    // "Thigh injury - Unknown return date" -> "thigh injury, return unknown"; never cut a word in half.
    let note = (p.news || '').replace(/\s*-\s*\d+% chance of playing/i, '').replace(/\.$/, '')
      .replace(/\s*-\s*Unknown return date/i, ', return unknown').replace(/\s+-\s+/g, ', ')
      .replace(/, (Expected|Suspended|Loan)/g, (m, w) => ', ' + w.toLowerCase()).trim();
    note = note.charAt(0).toLowerCase() + note.slice(1);
    if (note.length > 40) note = note.slice(0, 40).replace(/[\s,]+\S*$/, '');
    return `${p.web_name} (${teams.get(p.team).short_name}, ${Number(p.selected_by_percent).toFixed(0)}% owned): ${chance}${note && p.status !== 's' ? ` – ${note}` : ''}`;
  });
  return fit(`GW${gw} injury watch 🩹 Most-owned players flagged by FPL:`, lines, `Check press conferences before the deadline. ${SITE}/players`, hashtags('#FPLInjuries', '#TeamNews'));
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
  return fit(`GW${gw} captain shortlist ⭐`, lines, `Form + points per game, adjusted for fixture difficulty. Check team news first! ${SITE}`, hashtags('#FPLCaptain'));
}

// ---- batches ----------------------------------------------------------------------
const BATCHES = {
  early: { opensAt: deadline - 96 * HOUR, tweets: [
    { kind: 'fixtures', build: fixtureRuns, postAt: deadline - 72 * HOUR },
    { kind: 'prices', build: priceRisers, postAt: deadline - 48 * HOUR },
  ] },
  late: { opensAt: deadline - 30 * HOUR, tweets: [
    { kind: 'injuries', build: injuryWatch, postAt: deadline - 20 * HOUR },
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
