import { getBootstrap, getFixtureMap, esc, showError } from './core.js';

const table = document.getElementById('ticker');
const spanSel = document.getElementById('span');
const sortSel = document.getElementById('sort');
let data, fx;

function render() {
  const start = data.next?.id ?? (data.current?.id ?? 1);
  const span = Number(spanSel.value);
  const gws = Array.from({ length: span }, (_, i) => start + i).filter((g) => g <= 38);

  const rows = [...data.teams.values()].map((team) => {
    const byGw = fx.get(team.id) || new Map();
    let total = 0, count = 0;
    for (const g of gws) {
      const games = byGw.get(g) || [];
      if (!games.length) { total += 5; count += 1; }              // blank = hard
      else games.forEach((m) => { total += m.fdr - 0.5; count += 1; }); // each extra game helps
    }
    const avg = count ? total / (count) : 5;
    return { team, byGw, score: avg - 0.25 * (count - gws.length) };
  });

  rows.sort(sortSel.value === 'name' ? (a, b) => a.team.name.localeCompare(b.team.name) : (a, b) => a.score - b.score);

  table.innerHTML = `
    <thead><tr><th>Team</th><th class="num">Rating</th>${gws.map((g) => `<th>GW${g}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(({ team, byGw, score }) => `
      <tr>
        <th scope="row" style="position:static">${esc(team.name)}</th>
        <td class="num">${score.toFixed(2)}</td>
        ${gws.map((g) => {
          const games = byGw.get(g) || [];
          return `<td>${games.length
            ? games.map((m) => `<div class="fdr fdr-${m.fdr}" title="Difficulty ${m.fdr}">${esc(data.teams.get(m.opp)?.short_name)} (${m.home ? 'H' : 'A'})</div>`).join('')
            : '<div class="fdr fdr-blank">Blank</div>'}</td>`;
        }).join('')}
      </tr>`).join('')}
    </tbody>`;
}

async function main() {
  try {
    [data, fx] = await Promise.all([getBootstrap(), getFixtureMap()]);
  } catch (err) {
    showError(table.querySelector('td'), err);
    return;
  }
  spanSel.addEventListener('change', render);
  sortSel.addEventListener('change', render);
  render();
}

main();
