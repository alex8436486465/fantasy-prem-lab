import { getBootstrap, getJSON, esc, money, statusPill, showError, fmtDate } from './core.js';

const $ = (id) => document.getElementById(id);
const PAGE = 50;
let state = { key: 'total_points', dir: -1, shown: PAGE };
let data;

function filtered() {
  const q = $('q').value.trim().toLowerCase();
  const pos = $('pos').value;
  const team = $('team').value;
  const maxPrice = parseFloat($('price').value) || Infinity;
  const mins = parseInt($('mins').value, 10) || 0;
  return data.players
    .filter((p) =>
      (!q || `${p.web_name} ${p.first_name} ${p.second_name}`.toLowerCase().includes(q)) &&
      (!pos || String(p.element_type) === pos) &&
      (!team || String(p.team) === team) &&
      p.price <= maxPrice &&
      p.minutes >= mins)
    .sort((a, b) => (a[state.key] - b[state.key]) * state.dir || b.total_points - a.total_points);
}

function render() {
  const rows = filtered();
  const tbody = $('players').querySelector('tbody');
  tbody.innerHTML = rows.slice(0, state.shown).map((p) => `
    <tr class="clickable" data-id="${p.id}" tabindex="0">
      <td><b>${esc(p.web_name)}</b> ${statusPill(p)}</td>
      <td>${esc(p.teamObj?.short_name)}</td>
      <td>${esc(p.pos)}</td>
      <td class="num">${money(p.price)}</td>
      <td class="num"><b>${p.total_points}</b></td>
      <td class="num">${p.form}</td>
      <td class="num">${p.points_per_game}</td>
      <td class="num">${p.sel.toFixed(1)}</td>
      <td class="num">${p.minutes}</td>
      <td class="num">${p.xg.toFixed(2)}</td>
      <td class="num">${p.xa.toFixed(2)}</td>
      <td class="num">${p.valuePts.toFixed(1)}</td>
      <td class="num">${p.epNext.toFixed(1)}</td>
    </tr>`).join('') || '<tr><td colspan="13" class="muted">No players match those filters.</td></tr>';
  $('count').textContent = `Showing ${Math.min(state.shown, rows.length)} of ${rows.length} players`;
  $('more').hidden = rows.length <= state.shown;
}

async function openDetail(id) {
  const p = data.byId.get(id);
  const body = $('detail-body');
  body.innerHTML = `<h2 id="detail-title">${esc(p.first_name)} ${esc(p.second_name)}</h2>
    <p class="muted">${esc(p.teamObj?.name)} · ${esc(p.pos)} · ${money(p.price)} · ${p.sel}% owned</p>
    ${p.news ? `<p class="error" style="color:var(--warn)">${esc(p.news)}</p>` : ''}
    <div class="loading">Loading…</div>`;
  $('detail').showModal();
  try {
    const s = await getJSON(`element-summary/${id}`, { ttl: 600 });
    const recent = s.history.slice(-6).reverse();
    const upcoming = s.fixtures.slice(0, 6);
    body.querySelector('.loading').outerHTML = `
      <h3>Recent gameweeks</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>GW</th><th>Opp</th><th class="num">Mins</th><th class="num">G</th><th class="num">A</th><th class="num">Bonus</th><th class="num">Pts</th></tr></thead>
        <tbody>${recent.map((h) => `<tr><td>${h.round}</td><td>${esc(data.teams.get(h.opponent_team)?.short_name)} (${h.was_home ? 'H' : 'A'})</td>
          <td class="num">${h.minutes}</td><td class="num">${h.goals_scored}</td><td class="num">${h.assists}</td><td class="num">${h.bonus}</td><td class="num"><b>${h.total_points}</b></td></tr>`).join('') || '<tr><td colspan="7" class="muted">No games yet</td></tr>'}</tbody>
      </table></div>
      <h3 class="section">Next fixtures</h3>
      <div class="legend">${upcoming.map((f) => {
        const opp = data.teams.get(f.is_home ? f.team_a : f.team_h)?.short_name;
        return `<span class="fdr fdr-${f.difficulty}" title="${esc(fmtDate(f.kickoff_time))}">GW${f.event ?? '?'} ${esc(opp)} (${f.is_home ? 'H' : 'A'})</span>`;
      }).join('') || '<span class="muted">No fixtures scheduled</span>'}</div>`;
  } catch (err) {
    showError(body.querySelector('.loading'), err);
  }
}

async function main() {
  try {
    data = await getBootstrap();
  } catch (err) {
    showError($('players').querySelector('tbody td'), err);
    return;
  }
  for (const [id, name] of data.positions) $('pos').add(new Option(name, id));
  [...data.teams.values()].sort((a, b) => a.name.localeCompare(b.name)).forEach((t) => $('team').add(new Option(t.name, t.id)));
  for (let v = 4; v <= 15; v += 0.5) $('price').add(new Option(money(v), v));

  // Allow deep links like players.html?q=haaland
  const qp = new URLSearchParams(location.search).get('q');
  if (qp) $('q').value = qp;

  $('filters').addEventListener('input', () => { state.shown = PAGE; render(); });
  $('filters').addEventListener('reset', () => setTimeout(() => { state.shown = PAGE; render(); }));
  $('more').addEventListener('click', () => { state.shown += PAGE; render(); });

  document.querySelectorAll('th.sortable').forEach((th) => th.addEventListener('click', () => {
    const key = th.dataset.key;
    state.dir = state.key === key ? -state.dir : -1;
    state.key = key;
    document.querySelectorAll('th.sortable').forEach((h) => h.removeAttribute('aria-sort'));
    th.setAttribute('aria-sort', state.dir === -1 ? 'descending' : 'ascending');
    render();
  }));

  const tbody = $('players').querySelector('tbody');
  const pick = (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) openDetail(Number(tr.dataset.id)); };
  tbody.addEventListener('click', pick);
  tbody.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(e); });

  render();
}

main();
