import { getBootstrap, getJSON, esc, money, num, showError, skeleton } from './core.js';

const $ = (id) => document.getElementById(id);
const out = $('out');
const STORE = 'gwl:entryId';
const CHIP_NAMES = { wildcard: 'Wildcard', freehit: 'Free Hit', bboost: 'Bench Boost', '3xc': 'Triple Captain', manager: 'Assistant Manager' };

/** Single-series line chart of overall rank (lower is better, so the y-axis is inverted). */
function rankChart(history) {
  const pts = history.filter((h) => h.overall_rank);
  if (pts.length < 2) return '<p class="muted">Rank chart appears after two gameweeks.</p>';
  const W = 720, H = 260, m = { t: 16, r: 16, b: 28, l: 64 };
  const xs = pts.map((h) => h.event), ys = pts.map((h) => h.overall_rank);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [yMin, yMax] = [Math.min(...ys), Math.max(...ys)];
  // Log scale: rank moves from 5M to 4M matter less than 50k to 40k, and early-season ranks are huge.
  const lo = Math.log10(Math.max(1, yMin / 1.15)), hi = Math.log10(yMax * 1.15);
  const x = (v) => m.l + ((v - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
  const y = (v) => m.t + ((Math.log10(v) - lo) / (hi - lo)) * (H - m.t - m.b); // best rank at top
  const fmt = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(Math.round(v)));
  const ticks = Array.from({ length: 5 }, (_, i) => 10 ** (lo + ((hi - lo) * i) / 4));
  const d = pts.map((h, i) => `${i ? 'L' : 'M'}${x(h.event).toFixed(1)},${y(h.overall_rank).toFixed(1)}`).join('');
  const last = pts[pts.length - 1];

  return `<div class="chart" id="rank-chart">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Overall rank by gameweek, from ${num(pts[0].overall_rank)} to ${num(last.overall_rank)}">
      ${ticks.map((t) => `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join('')}
      ${pts.map((h) => `<text class="axis" x="${x(h.event)}" y="${H - 8}" text-anchor="middle">${pts.length > 20 && h.event % 2 ? '' : h.event}</text>`).join('')}
      <path class="line" d="${d}"/>
      <circle class="dot" r="4" cx="${x(last.event)}" cy="${y(last.overall_rank)}"/>
      <line class="crosshair" id="xh" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>
      <circle class="dot" id="xh-dot" r="5" visibility="hidden"/>
      <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent" id="hit"/>
    </svg>
    <div class="tooltip" id="tip" hidden></div>
  </div>
  <script type="application/json" id="chart-data">${JSON.stringify({ pts: pts.map((h) => [h.event, h.overall_rank, h.points]), W, x0, x1, ml: m.l, mr: m.r, lo, hi, mt: m.t, mb: m.b, H })}</script>`;
}

function wireChart() {
  const root = $('rank-chart');
  if (!root) return;
  const c = JSON.parse($('chart-data').textContent);
  const svg = root.querySelector('svg');
  const xh = $('xh'), dot = $('xh-dot'), tip = $('tip');
  const sx = (v) => c.ml + ((v - c.x0) / (c.x1 - c.x0 || 1)) * (c.W - c.ml - c.mr);
  const sy = (v) => c.mt + ((Math.log10(v) - c.lo) / (c.hi - c.lo)) * (c.H - c.mt - c.mb);
  const move = (e) => {
    const r = svg.getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * c.W;
    const near = c.pts.reduce((a, b) => (Math.abs(sx(b[0]) - vx) < Math.abs(sx(a[0]) - vx) ? b : a));
    const px = sx(near[0]), py = sy(near[1]);
    xh.setAttribute('x1', px); xh.setAttribute('x2', px); xh.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.innerHTML = `<b>GW${near[0]}</b> · rank ${num(near[1])} · ${near[2]} pts`;
    tip.style.left = `${(px / c.W) * r.width}px`;
    tip.style.top = `${(py / c.H) * r.height}px`;
  };
  const leave = () => { xh.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerleave', leave);
}

function pitch(picks, byId, liveMap) {
  const starters = picks.filter((p) => p.position <= 11);
  const bench = picks.filter((p) => p.position > 11);
  const shirt = (pk) => {
    const pl = byId.get(pk.element);
    const pts = liveMap ? (liveMap.get(pk.element) ?? 0) * (pk.multiplier || 1) : null;
    return `<div class="shirt">
      ${pk.is_captain ? `<span class="cap" title="Captain">${pk.multiplier === 3 ? '3x' : 'C'}</span>` : pk.is_vice_captain ? '<span class="cap vc" title="Vice captain">V</span>' : ''}
      <div class="pn">${esc(pl?.web_name ?? '?')}</div>
      <div class="pt">${esc(pl?.teamObj?.short_name ?? '')} · ${pts !== null ? `${pts} pts` : money(pl?.price ?? 0)}</div>
    </div>`;
  };
  const rows = [1, 2, 3, 4].map((t) => starters.filter((pk) => byId.get(pk.element)?.element_type === t));
  return `<div class="pitch">
    ${rows.map((r) => `<div class="pitch-row">${r.map(shirt).join('')}</div>`).join('')}
    <div class="pitch-row bench">${bench.map(shirt).join('')}</div>
  </div>`;
}

async function analyse(id) {
  skeleton(out, 6);
  try {
    const boot = await getBootstrap();
    const [entry, hist] = await Promise.all([
      getJSON(`entry/${id}`, { ttl: 120 }),
      getJSON(`entry/${id}/history`, { ttl: 300 }),
    ]);
    const gw = entry.current_event || boot.current?.id;
    let picksHtml = '<p class="muted">No picks yet this season.</p>';
    if (gw) {
      const [picks, live] = await Promise.all([
        getJSON(`entry/${id}/event/${gw}/picks`, { ttl: 300 }),
        getJSON(`event/${gw}/live`, { ttl: 60 }).catch(() => null),
      ]);
      const liveMap = live ? new Map(live.elements.map((e) => [e.id, e.stats.total_points])) : null;
      picksHtml = `${picks.active_chip ? `<p><span class="pill up">${esc(CHIP_NAMES[picks.active_chip] || picks.active_chip)} active</span></p>` : ''}
        ${pitch(picks.picks, boot.byId, liveMap)}`;
    }

    const h = hist.current;
    const best = h.length ? h.reduce((a, b) => (b.points > a.points ? b : a)) : null;
    const hits = h.reduce((s, r) => s + r.event_transfers_cost, 0);
    const benchPts = h.reduce((s, r) => s + r.points_on_bench, 0);
    const lastH = h[h.length - 1];

    out.innerHTML = `
      <section class="section">
        <h2>${esc(entry.name)}</h2>
        <div class="grid grid-4">
          <div class="card stat"><span class="label">Overall points</span><span class="value">${num(entry.summary_overall_points ?? 0)}</span></div>
          <div class="card stat"><span class="label">Overall rank</span><span class="value">${entry.summary_overall_rank ? num(entry.summary_overall_rank) : '–'}</span></div>
          <div class="card stat"><span class="label">GW${gw ?? ''} points</span><span class="value">${entry.summary_event_points ?? '–'}</span></div>
          <div class="card stat"><span class="label">Team value</span><span class="value">${lastH ? money(lastH.value / 10) : '–'}</span><span class="sub">${lastH ? `${money(lastH.bank / 10)} in bank` : ''}</span></div>
          <div class="card stat"><span class="label">Best gameweek</span><span class="value">${best ? best.points : '–'}</span><span class="sub">${best ? `GW${best.event}` : ''}</span></div>
          <div class="card stat"><span class="label">Points spent on hits</span><span class="value">${hits}</span></div>
          <div class="card stat"><span class="label">Points left on bench</span><span class="value">${benchPts}</span></div>
          <div class="card stat"><span class="label">Chips used</span><span class="value" style="font-size:1rem">${hist.chips.map((c) => `${esc(CHIP_NAMES[c.name] || c.name)} (GW${c.event})`).join('<br>') || 'None yet'}</span></div>
        </div>
      </section>
      <section class="section grid grid-2">
        <div class="card"><h2>GW${gw ?? ''} squad</h2>${picksHtml}</div>
        <div class="card"><h2>Overall rank <span class="muted small">log scale, higher is better</span></h2>${rankChart(h)}</div>
      </section>
      <section class="section">
        <h2>Gameweek history</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>GW</th><th class="num">Points</th><th class="num">Overall rank</th><th class="num">Transfers</th><th class="num">Hit</th><th class="num">Bench</th><th class="num">Value</th></tr></thead>
          <tbody>${[...h].reverse().map((r) => `<tr><td>${r.event}</td><td class="num"><b>${r.points}</b></td><td class="num">${r.overall_rank ? num(r.overall_rank) : '–'}</td>
            <td class="num">${r.event_transfers}</td><td class="num">${r.event_transfers_cost ? `-${r.event_transfers_cost}` : ''}</td><td class="num">${r.points_on_bench}</td><td class="num">${money(r.value / 10)}</td></tr>`).join('')}</tbody>
        </table></div>
      </section>`;
    wireChart();
  } catch (err) {
    showError(out, err);
  }
}

$('lookup').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = $('entry').value.trim();
  if (!/^\d{1,10}$/.test(id)) return;
  localStorage.setItem(STORE, id);
  history.replaceState(null, '', `?id=${id}`);
  analyse(id);
});

const initial = new URLSearchParams(location.search).get('id') || localStorage.getItem(STORE);
if (initial && /^\d{1,10}$/.test(initial)) {
  $('entry').value = initial;
  analyse(initial);
}
