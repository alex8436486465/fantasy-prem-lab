import { getBootstrap, getFixtureMap, esc, money, num, statusPill, showError, fmtDate } from './core.js';

const $ = (id) => document.getElementById(id);

function list(el, players, metric, extra = () => '') {
  el.innerHTML = players.length
    ? players.map((p) => `
      <li>
        <span class="pill">${esc(p.pos)}</span>
        <span class="name"><b>${esc(p.web_name)}</b> <span class="muted small">${esc(p.teamObj?.short_name)} · ${money(p.price)}</span> ${statusPill(p)}</span>
        ${extra(p)}
        <span class="metric">${metric(p)}</span>
      </li>`).join('')
    : '<li class="muted">Nothing to show yet.</li>';
}

function startCountdown(deadlineIso) {
  const el = $('countdown');
  const end = new Date(deadlineIso).getTime();
  const tick = () => {
    const ms = Math.max(0, end - Date.now());
    const parts = [
      [Math.floor(ms / 864e5), 'days'],
      [Math.floor(ms / 36e5) % 24, 'hrs'],
      [Math.floor(ms / 6e4) % 60, 'mins'],
      [Math.floor(ms / 1e3) % 60, 'secs'],
    ];
    el.innerHTML = parts.map(([v, l]) => `<div><b>${String(v).padStart(2, '0')}</b><span>${l}</span></div>`).join('');
    if (ms === 0) clearInterval(timer);
  };
  tick();
  const timer = setInterval(tick, 1000);
}

async function main() {
  let data;
  try {
    data = await getBootstrap();
  } catch (err) {
    showError($('gw-stats'), err);
    return;
  }
  const { current, next, players, byId } = data;

  // Hero
  if (next) {
    $('gw-title').textContent = `${next.name} dashboard`;
    $('deadline-label').textContent = `${next.name} deadline: ${fmtDate(next.deadline_time)}`;
    startCountdown(next.deadline_time);
  } else {
    $('deadline-label').textContent = 'The season is over. See you next season!';
  }

  const gw = current;
  $('gw-stats').innerHTML = gw ? `
    <div class="stat"><span class="label">${esc(gw.name)} average</span><span class="value">${gw.average_entry_score ?? '–'}</span><span class="sub">${gw.finished ? 'final' : 'in progress'}</span></div>
    <div class="stat"><span class="label">Highest score</span><span class="value">${gw.highest_score ?? '–'}</span><span class="sub">pts</span></div>
    <div class="stat"><span class="label">Most captained</span><span class="value" style="font-size:1.2rem">${esc(byId.get(gw.most_captained)?.web_name ?? '–')}</span></div>
    <div class="stat"><span class="label">Managers</span><span class="value" style="font-size:1.2rem">${num(data.total_players)}</span></div>`
    : '<p class="muted">The season hasn\'t started yet.</p>';

  const available = players.filter((p) => p.status === 'a' || (p.status === 'd' && (p.chance_of_playing_next_round ?? 0) >= 75));

  // Captain shortlist: ep_next scaled by fixture ease, doubles counted.
  try {
    const fx = await getFixtureMap();
    const nextGw = next?.id;
    const scored = available.map((p) => {
      const games = fx.get(p.team)?.get(nextGw) || [];
      const ease = games.reduce((s, g) => s + (6 - g.fdr) / 3, 0); // fdr 3 -> 1.0x
      return { p, games, score: p.epNext * (games.length ? ease / games.length : 0) * Math.max(1, games.length * 0.9) };
    }).filter((s) => s.games.length).sort((a, b) => b.score - a.score).slice(0, 6);
    list($('captains'), scored.map((s) => s.p), (p) => scored.find((s) => s.p === p).score.toFixed(1), (p) => {
      const games = scored.find((s) => s.p === p).games;
      return games.map((g) => `<span class="fdr fdr-${g.fdr}" style="min-width:48px">${esc(data.teams.get(g.opp)?.short_name)} (${g.home ? 'H' : 'A'})</span>`).join(' ');
    });
  } catch (err) {
    showError($('captains'), err);
  }

  const top = (arr, key, n = 8) => [...arr].sort((a, b) => b[key] - a[key]).slice(0, n);

  list($('form'), top(players, 'formN'), (p) => p.form);
  list($('transfers-in'), top(players, 'transfers_in_event'), (p) => num(p.transfers_in_event));
  const movers = players.filter((p) => p.cost_change_event !== 0).sort((a, b) => b.cost_change_event - a.cost_change_event);
  list($('prices'), movers.slice(0, 10), (p) =>
    `<span class="pill ${p.cost_change_event > 0 ? 'up' : 'down'}">${p.cost_change_event > 0 ? '▲' : '▼'} ${money(Math.abs(p.cost_change_event) / 10)}</span>`);
  list($('value'), top(players.filter((p) => p.minutes >= 450), 'valuePts'), (p) => p.valuePts.toFixed(1));
  list($('diffs'), top(available.filter((p) => p.sel < 5 && p.formN >= 5), 'formN'), (p) => `${p.sel}%`);
}

main();
