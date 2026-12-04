import { getBootstrap, getJSON, getFixtureMap, esc, money, statusPill, showError, skeleton } from './core.js';

const $ = (id) => document.getElementById(id);
const root = $('planner');
const HORIZON = 5;
const POS_LIMIT = { 1: 2, 2: 5, 3: 5, 4: 3 };
const CLUB_LIMIT = 3;
const HIT = 4;
const FDR_MULT = { 1: 1.3, 2: 1.15, 3: 1, 4: 0.85, 5: 0.7 };
// Official FPL rule: you keep £0.1m of profit for every £0.2m a player rises while you own him.
// A fall is passed on in full.
const SELL_STEP = 2, SELL_GAIN = 1; // in £0.1m units
const STORE_ID = 'gwl:entryId';
const planKey = (id) => `gwl:plan:${id}`;

let boot, fx;
let S = null; // planner state, see load()

// ---------- model ----------

/** Selling price in £m from purchase and current price, both in £0.1m units. */
function sellPrice(buy, now) {
  if (now <= buy) return now / 10;
  return (buy + Math.floor((now - buy) / SELL_STEP) * SELL_GAIN) / 10;
}

/** Projected points for one player in one gameweek. */
function proj(p, gw) {
  const games = fx.get(p.team)?.get(gw) || [];
  if (!games.length) return 0;
  const rate = 0.6 * p.formN + 0.4 * p.ppg;
  let avail = 1;
  if (p.status !== 'a') {
    const ch = p.chance_of_playing_next_round;
    if (gw === S.gws[0]) avail = (ch ?? (p.status === 'd' ? 50 : 0)) / 100;
    else avail = p.status === 'd' ? 1 : 0.5; // may be back later; unknown
  }
  return games.reduce((s, g) => s + rate * FDR_MULT[g.fdr], 0) * avail;
}

const projRest = (p, fromGw) => S.gws.filter((g) => g >= fromGw).reduce((s, g) => s + proj(p, g), 0);

/** Walk the plan: squad, bank and free transfers for every gameweek. Drops transfers that no longer make sense. */
function simulate() {
  let squad = [...S.base];
  let bank = S.bank;
  const sell = new Map(S.sell); // players bought within the plan sell for what they cost
  let ft = Math.max(0, Math.min(5, S.ftStart + S.ftAdjust));
  const out = {};
  for (const gw of S.gws) {
    const valid = [];
    for (const t of S.plan[gw] || []) {
      if (!squad.includes(t.out) || squad.includes(t.in)) continue; // stale after an earlier edit
      squad = squad.map((id) => (id === t.out ? t.in : id));
      bank += (sell.get(t.out) ?? boot.byId.get(t.out).price) - boot.byId.get(t.in).price;
      sell.set(t.in, boot.byId.get(t.in).price);
      valid.push(t);
    }
    S.plan[gw] = valid;
    const n = valid.length;
    const hits = Math.max(0, n - ft) * HIT;
    const players = squad.map((id) => boot.byId.get(id));
    const xi = bestXI(players, gw);
    const clubs = {};
    players.forEach((p) => { clubs[p.team] = (clubs[p.team] || 0) + 1; });
    const warnings = [];
    if (bank < -0.001) warnings.push(`Over budget by ${money(-bank)}`);
    Object.entries(clubs).filter(([, c]) => c > CLUB_LIMIT).forEach(([t]) => warnings.push(`More than ${CLUB_LIMIT} players from ${boot.teams.get(Number(t)).name}`));
    out[gw] = { squad: [...squad], bank, sell: new Map(sell), ft, n, hits, xi, warnings, net: xi.total - hits };
    ft = Math.min(5, Math.max(0, ft - n) + 1);
  }
  return out;
}

/** Best legal starting XI (1 GK, 3+ DEF, 2+ MID, 1+ FWD) and captain by projected points. */
function bestXI(players, gw) {
  const scored = players.map((p) => ({ p, x: proj(p, gw) })).sort((a, b) => b.x - a.x);
  const byPos = (t) => scored.filter((s) => s.p.element_type === t);
  const xi = [byPos(1)[0], ...byPos(2).slice(0, 3), ...byPos(3).slice(0, 2), ...byPos(4).slice(0, 1)].filter(Boolean);
  const rest = scored.filter((s) => s.p.element_type !== 1 && !xi.includes(s));
  xi.push(...rest.slice(0, 11 - xi.length));
  const cap = [...xi].sort((a, b) => b.x - a.x)[0];
  const total = xi.reduce((s, v) => s + v.x, 0) + (cap ? cap.x : 0);
  return { ids: new Set(xi.map((s) => s.p.id)), captain: cap?.p.id, total };
}

// ---------- persistence & sharing ----------

function encodePlan() {
  return S.gws.filter((g) => S.plan[g]?.length).map((g) => `${g}:${S.plan[g].map((t) => `${t.out}-${t.in}`).join(',')}`).join('|');
}
function decodePlan(str) {
  const plan = {};
  for (const part of (str || '').split('|')) {
    const [g, list] = part.split(':');
    if (!/^\d+$/.test(g) || !list) continue;
    plan[g] = list.split(',').map((x) => x.split('-').map(Number)).filter(([o, i]) => boot.byId.has(o) && boot.byId.has(i)).map(([o, i]) => ({ out: o, in: i }));
  }
  return plan;
}
function save() {
  localStorage.setItem(planKey(S.entryId), JSON.stringify({ plan: encodePlan(), ftAdjust: S.ftAdjust, from: S.gws[0] }));
}
function shareUrl() {
  const u = new URL(location.href);
  u.search = '';
  u.hash = `e=${S.entryId}&p=${encodeURIComponent(encodePlan())}`;
  return u.toString();
}

// ---------- loading ----------

function estimateFreeTransfers(history) {
  const chipWeeks = new Set(history.chips.filter((c) => c.name === 'wildcard' || c.name === 'freehit').map((c) => c.event));
  let ft = 0;
  history.current.forEach((h, i) => {
    if (i === 0) { ft = 1; return; } // transfers before your first deadline are free
    ft = chipWeeks.has(h.event) ? Math.min(5, ft + 1) : Math.min(5, Math.max(0, ft - h.event_transfers) + 1);
  });
  return ft || 1;
}

/**
 * Work out what each squad player was bought for, then their selling price.
 * Transfers made with a Free Hit are ignored because that squad reverted.
 * Players kept since the manager's first gameweek: the season start price if they joined in GW1,
 * otherwise their price in that gameweek (approximate: prices can move during a gameweek).
 */
async function purchasePrices(squad, entry, history, transfers) {
  const freeHit = new Set(history.chips.filter((c) => c.name === 'freehit').map((c) => c.event));
  const bought = new Map();
  [...transfers].filter((t) => !freeHit.has(t.event)).sort((a, b) => a.time.localeCompare(b.time))
    .forEach((t) => bought.set(t.element_in, t.element_in_cost));
  const approx = new Set();
  await Promise.all(squad.filter((id) => !bought.has(id)).map(async (id) => {
    const p = boot.byId.get(id);
    if (entry.started_event <= 1) { bought.set(id, p.now_cost - p.cost_change_start); return; }
    try {
      const s = await getJSON(`element-summary/${id}`, { ttl: 600 });
      const row = s.history.find((h) => h.round >= entry.started_event);
      bought.set(id, row ? row.value : p.now_cost);
    } catch { bought.set(id, p.now_cost); }
    approx.add(id);
  }));
  const sell = new Map(squad.map((id) => [id, sellPrice(bought.get(id), boot.byId.get(id).now_cost)]));
  return { sell, approx };
}

async function load(entryId, sharedPlan) {
  skeleton(root, 8);
  try {
    [boot, fx] = await Promise.all([getBootstrap(), getFixtureMap()]);
    if (!boot.next) { root.innerHTML = '<p class="muted">The season is over, so there are no gameweeks left to plan.</p>'; return; }
    const [entry, history, transfers] = await Promise.all([
      getJSON(`entry/${entryId}`, { ttl: 120 }),
      getJSON(`entry/${entryId}/history`, { ttl: 300 }),
      getJSON(`entry/${entryId}/transfers`, { ttl: 300 }).catch(() => []),
    ]);
    const lastGw = entry.current_event;
    let squad = [];
    let bank = 100;
    if (lastGw) {
      let picks = await getJSON(`entry/${entryId}/event/${lastGw}/picks`, { ttl: 300 });
      bank = picks.entry_history.bank / 10;
      // A Free Hit squad reverts next week, so plan from the week before.
      if (picks.active_chip === 'freehit' && lastGw > 1) picks = await getJSON(`entry/${entryId}/event/${lastGw - 1}/picks`, { ttl: 300 });
      squad = picks.picks.map((p) => p.element).filter((id) => boot.byId.has(id));
    }
    if (squad.length !== 15) { root.innerHTML = '<p class="error">This team doesn\'t have a full 15-player squad yet, so there\'s nothing to plan from.</p>'; return; }

    const { sell, approx } = await purchasePrices(squad, entry, history, transfers);
    const first = boot.next.id;
    const gws = Array.from({ length: HORIZON }, (_, i) => first + i).filter((g) => g <= 38);
    const saved = JSON.parse(localStorage.getItem(planKey(entryId)) || 'null');
    S = {
      entryId, name: entry.name, base: squad, bank, gws, sel: first, sell, approx,
      ftStart: estimateFreeTransfers(history),
      ftAdjust: saved && saved.from === first ? saved.ftAdjust || 0 : 0,
      plan: decodePlan(sharedPlan ?? (saved && saved.from === first ? saved.plan : '')),
    };
    render();
  } catch (err) {
    showError(root, err);
  }
}

// ---------- rendering ----------

function fixturePills(p, fromGw, count = 3) {
  return S.gws.filter((g) => g >= fromGw).slice(0, count).map((g) => {
    const games = fx.get(p.team)?.get(g) || [];
    if (!games.length) return '<span class="fdr fdr-blank" title="No fixture">–</span>';
    return games.map((m) => `<span class="fdr fdr-${m.fdr}" title="GW${g}, difficulty ${m.fdr}">${esc(boot.teams.get(m.opp)?.short_name)}${m.home ? '' : ' (a)'}</span>`).join('');
  }).join(' ');
}

function render() {
  const sim = simulate();
  save();
  const cur = sim[S.sel];
  const boughtThisGw = new Map((S.plan[S.sel] || []).map((t) => [t.in, t]));
  const boughtEarlier = new Set(S.gws.filter((g) => g < S.sel).flatMap((g) => (S.plan[g] || []).map((t) => t.in)));
  const totalNet = S.gws.reduce((s, g) => s + sim[g].net, 0);
  const totalHits = S.gws.reduce((s, g) => s + sim[g].hits, 0);

  const rows = [1, 2, 3, 4].map((type) => cur.squad.map((id) => boot.byId.get(id)).filter((p) => p.element_type === type)
    .sort((a, b) => proj(b, S.sel) - proj(a, S.sel))
    .map((p) => {
      const t = boughtThisGw.get(p.id);
      const tag = t ? '<span class="pill up">IN</span>' : boughtEarlier.has(p.id) ? '<span class="pill">planned</span>' : '';
      const role = p.id === cur.xi.captain ? '<span class="pill up" title="Suggested captain">C</span>' : cur.xi.ids.has(p.id) ? '' : '<span class="pill" title="Bench">bench</span>';
      return `<tr>
        <td><span class="pill">${esc(p.pos)}</span> <b>${esc(p.web_name)}</b> ${tag} ${role} ${statusPill(p)}</td>
        <td>${esc(p.teamObj?.short_name)}</td>
        <td class="num">${money(p.price)}</td>
        <td class="num">${money(cur.sell.get(p.id) ?? p.price)}${S.approx.has(p.id) && cur.sell.get(p.id) === S.sell.get(p.id) ? '<span class="muted" title="Estimated: bought before your transfer history starts">*</span>' : ''}</td>
        <td class="num">${proj(p, S.sel).toFixed(1)}</td>
        <td>${fixturePills(p, S.sel)}</td>
        <td class="num">${t
          ? `<button class="btn secondary small-btn" data-act="change" data-id="${p.id}">Change</button> <button class="btn secondary small-btn" data-act="undo" data-id="${p.id}">Undo</button>`
          : `<button class="btn secondary small-btn" data-act="out" data-id="${p.id}">Transfer out</button>`}</td>
      </tr>`;
    }).join('')).join('');

  root.innerHTML = `
    <section class="card section">
      <div class="planner-head">
        <div><h2 style="margin:0">${esc(S.name)}</h2><span class="muted small">Planning GW${S.gws[0]}–GW${S.gws[S.gws.length - 1]} · started from ${money(S.bank)} in the bank</span></div>
        <div class="planner-actions">
          <span class="ft-adjust">Free transfers now:
            <button class="btn secondary small-btn" data-act="ft-" aria-label="One fewer free transfer">−</button>
            <b>${sim[S.gws[0]].ft}</b>
            <button class="btn secondary small-btn" data-act="ft+" aria-label="One more free transfer">+</button>
          </span>
          <button class="btn secondary" data-act="share">Copy share link</button>
          <button class="btn secondary" data-act="reset">Reset plan</button>
        </div>
      </div>
      <p class="muted small" style="margin:10px 0 0">Whole plan: <b>${totalNet.toFixed(1)}</b> projected points after ${totalHits ? `<b>-${totalHits}</b> in hits` : 'no hits'}.</p>
    </section>

    <div class="tabs" role="tablist" aria-label="Gameweeks">
      ${S.gws.map((g) => `<button role="tab" class="tab" aria-selected="${g === S.sel}" data-act="gw" data-gw="${g}">
        <b>GW${g}</b><span>${sim[g].n} transfer${sim[g].n === 1 ? '' : 's'}${sim[g].hits ? ` · -${sim[g].hits}` : ''}</span><span>${sim[g].net.toFixed(1)} pts</span>
      </button>`).join('')}
    </div>

    <section class="grid grid-4 section" style="margin-top:14px">
      <div class="card stat"><span class="label">Bank after GW${S.sel} transfers</span><span class="value" style="${cur.bank < 0 ? 'color:var(--bad)' : ''}">${money(cur.bank)}</span></div>
      <div class="card stat"><span class="label">Free transfers</span><span class="value">${cur.ft}</span><span class="sub">${cur.n} used</span></div>
      <div class="card stat"><span class="label">Points hit</span><span class="value">${cur.hits ? `-${cur.hits}` : '0'}</span></div>
      <div class="card stat"><span class="label">Projected GW${S.sel} points</span><span class="value">${cur.net.toFixed(1)}</span><span class="sub">best XI with captain, after hits</span></div>
    </section>
    ${cur.warnings.map((w) => `<p class="error" role="alert">${esc(w)}</p>`).join('')}

    <div class="table-wrap section">
      <table>
        <thead><tr><th>Player</th><th>Team</th><th class="num">Price</th><th class="num" title="What you'd get if you sold now">Sell</th><th class="num">Proj. GW${S.sel}</th><th>Next fixtures</th><th class="num"></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="muted small">Captain and bench are suggested automatically from projected points. Selling prices use what you paid: you keep £0.1m of every £0.2m a player has risen, and lose any fall in full.</p>`;
}

// ---------- replacement picker ----------

let pickCtx = null;

function openPicker(outId, replacing) {
  const sim = simulate();
  const cur = sim[S.sel];
  const outP = boot.byId.get(outId);
  // When changing an existing transfer, budget and squad are measured without that transfer.
  const t = replacing ? S.plan[S.sel].find((x) => x.in === outId) : null;
  const leaving = t ? boot.byId.get(t.out) : outP;
  const budget = cur.bank + (cur.sell.get(outId) ?? outP.price);
  const squadAfter = cur.squad.filter((id) => id !== outId);
  const clubs = {};
  squadAfter.forEach((id) => { const p = boot.byId.get(id); clubs[p.team] = (clubs[p.team] || 0) + 1; });
  pickCtx = { outId, t, budget, squadAfter, clubs, type: outP.element_type };
  $('pick-title').textContent = t ? `Change replacement for ${leaving.web_name}` : `Replace ${outP.web_name}`;
  $('pick-sub').textContent = `${outP.pos} · up to ${money(budget)} · max ${CLUB_LIMIT} per club · projections cover GW${S.sel}–GW${S.gws[S.gws.length - 1]}`;
  $('pick-q').value = '';
  renderPicker();
  $('pick').showModal();
  $('pick-q').focus();
}

function renderPicker() {
  const { budget, squadAfter, clubs, type, t } = pickCtx;
  const q = $('pick-q').value.trim().toLowerCase();
  const sort = $('pick-sort').value;
  const key = { proj: (p) => projRest(p, S.sel), form: (p) => p.formN, price: (p) => p.price, sel: (p) => p.sel }[sort];
  const list = boot.players.filter((p) =>
    p.element_type === type &&
    !squadAfter.includes(p.id) &&
    (!t || p.id !== t.out) &&
    p.price <= budget + 1e-9 &&
    (clubs[p.team] || 0) < CLUB_LIMIT &&
    (!q || `${p.web_name} ${p.first_name} ${p.second_name}`.toLowerCase().includes(q)))
    .sort((a, b) => key(b) - key(a)).slice(0, 60);
  $('pick-list').innerHTML = list.map((p) => `
    <tr class="clickable" data-pick="${p.id}" tabindex="0">
      <td><b>${esc(p.web_name)}</b> ${statusPill(p)}</td>
      <td>${esc(p.teamObj?.short_name)}</td>
      <td class="num">${money(p.price)}</td>
      <td class="num">${p.form}</td>
      <td class="num">${projRest(p, S.sel).toFixed(1)}</td>
      <td>${fixturePills(p, S.sel)}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted">No affordable players match.</td></tr>';
}

function choose(inId) {
  const { outId, t } = pickCtx;
  if (t) t.in = inId;
  else (S.plan[S.sel] ||= []).push({ out: outId, in: inId });
  $('pick').close();
  render();
}

// ---------- events ----------

root.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || !S) return;
  const id = Number(b.dataset.id);
  switch (b.dataset.act) {
    case 'gw': S.sel = Number(b.dataset.gw); break;
    case 'out': return openPicker(id, false);
    case 'change': return openPicker(id, true);
    case 'undo': S.plan[S.sel] = S.plan[S.sel].filter((t) => t.in !== id); break;
    case 'ft+': S.ftAdjust++; break;
    case 'ft-': S.ftAdjust--; break;
    case 'reset': if (!confirm('Clear every planned transfer?')) return; S.plan = {}; S.ftAdjust = 0; break;
    case 'share': {
      const url = shareUrl();
      try { await navigator.clipboard.writeText(url); b.textContent = 'Link copied!'; } catch { prompt('Copy this link:', url); }
      setTimeout(() => { b.textContent = 'Copy share link'; }, 2000);
      return;
    }
    default: return;
  }
  render();
});

$('pick-q').addEventListener('input', renderPicker);
$('pick-sort').addEventListener('change', renderPicker);
$('pick-list').addEventListener('click', (e) => { const tr = e.target.closest('[data-pick]'); if (tr) choose(Number(tr.dataset.pick)); });
$('pick-list').addEventListener('keydown', (e) => { const tr = e.target.closest('[data-pick]'); if (tr && e.key === 'Enter') choose(Number(tr.dataset.pick)); });

$('lookup').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = $('entry').value.trim();
  if (!/^\d{1,10}$/.test(id)) return;
  localStorage.setItem(STORE_ID, id);
  history.replaceState(null, '', location.pathname);
  load(id);
});

// Start: shared link (#e=..&p=..) wins, then the team ID saved by this or the My Team page.
function start() {
  const h = new URLSearchParams(location.hash.slice(1));
  const sharedId = h.get('e');
  const startId = /^\d{1,10}$/.test(sharedId || '') ? sharedId : localStorage.getItem(STORE_ID);
  if (startId && /^\d{1,10}$/.test(startId)) {
    $('entry').value = startId;
    load(startId, sharedId ? h.get('p') || '' : undefined);
  }
}
addEventListener('hashchange', start);
start();
