// js/pages/power-rankings.js
// power-rankings.html: team Elo ratings (js/domain/elo.js), carried across
// every season.
//
//   Rankings   one week of one season: rank, move since last week, rating,
//              the week's change, record and run differential to that point
//   Chart      every team's rating week by week this season
//   Upsets     the season's wins the ratings least expected
//   All time   the highest ratings any team has reached, and each team's
//              rating at the end of every season it played
//
// URL: power-rankings.html[?season=2026-fall][&week=3]

import { initPage, pageReady, showPageState, showPageError, siteUrl } from '../core/app.js';
import { getDisplaySeasonId } from '../core/config.js';
import { loadElo } from '../data/elo-history.js';
import { seasonWeeks, seasonPeaks, ELO, HIDDEN_TEAMS } from '../domain/elo.js';
import { lineChart, wireLineChart } from '../ui/line-chart.js';
import { escapeHtml as esc } from '../ui/format.js';
import { icon } from '../ui/icons.js';
import { TEAM_COLORS } from '../ui/stat-columns.js';
import { seasonLabel, seasonSortKey } from '../domain/season-ids.js';

const $ = (id) => document.getElementById(id);
const P = { elo: null, seasons: [], season: '', weeks: [], week: 0 };

const name = (k) => P.elo.names.get(k) || k;
const dot = (k) => `<span class="aces-team-dot"${TEAM_COLORS.has(k) ? ` data-team-color="${esc(k)}"` : ''}></span>`;
const teamLink = (k) => `<a class="pr-team" href="team.html?team=${encodeURIComponent(name(k))}">${dot(k)}${esc(name(k))}</a>`;
const signed = (n, digits = 0) => (n > 0 ? '+' : n < 0 ? '-' : '') + Math.abs(n).toFixed(digits);
const shortDay = (key) => {
  const [y, m, d] = String(key || '').split('-').map(Number);
  return y ? new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
};

// ---------------------------------------------------------------------------
// Rankings
// ---------------------------------------------------------------------------

/** W-L-T and runs for and against, per team, from the season's rated games through a day. */
function recordsThrough(endKey) {
  const out = new Map();
  const get = (k) => (out.has(k) ? out.get(k) : out.set(k, { w: 0, l: 0, t: 0, rf: 0, ra: 0 }).get(k));
  P.elo.games.filter((g) => g.seasonId === P.season && g.dateKey <= endKey).forEach((g) => {
    const h = get(g.homeKey), a = get(g.awayKey);
    h.rf += g.homeScore; h.ra += g.awayScore; a.rf += g.awayScore; a.ra += g.homeScore;
    if (g.result === 'tie') { h.t++; a.t++; } else if (g.result === 'home') { h.w++; a.l++; } else { a.w++; h.l++; }
  });
  return out;
}

function moveHtml(move) {
  if (!move) return '<span class="pr-move is-flat" title="No change">-</span>';
  return `<span class="pr-move ${move > 0 ? 'is-up' : 'is-down'}" title="${move > 0 ? 'Up' : 'Down'} ${Math.abs(move)} since last week">${icon(move > 0 ? 'arrow-up' : 'arrow-down')}${Math.abs(move)}</span>`;
}

function renderRankings() {
  const w = P.weeks[P.week];
  const prev = P.weeks[P.week - 1];
  const recs = recordsThrough(w.endKey);
  const rows = [...w.ratings].sort((a, b) => b[1] - a[1]);
  const weekSelect = `<span class="aces-select-wrap is-inline"><select class="aces-select is-sm" id="prWeek" aria-label="Week">
    ${P.weeks.map((x, i) => `<option value="${i}"${i === P.week ? ' selected' : ''}>${esc(x.label)} (through ${esc(shortDay(x.endKey))})</option>`).join('')}</select></span>`;
  $('prRankings').innerHTML = `<section class="aces-card pr-card">
    <div class="aces-card-head"><h2 class="aces-card-title">${icon('list')}${esc(seasonLabel(P.season))} power rankings</h2>${weekSelect}</div>
    <div class="aces-table-wrap"><table class="aces-table pr-table">
      <thead><tr><th class="is-num">#</th><th title="Places moved since last week">Move</th><th>Team</th>
        <th class="is-num" title="Elo rating; 1500 is average">Rating</th><th class="is-num" title="Rating change this week">Week</th>
        <th class="is-num">W-L</th><th class="is-num" title="Run differential">RD</th></tr></thead>
      <tbody>${rows.map(([k, r]) => {
        const rank = w.ranks.get(k);
        const move = prev?.ranks.has(k) ? prev.ranks.get(k) - rank : 0;
        const c = w.change.get(k) || 0;
        const rec = recs.get(k) || { w: 0, l: 0, t: 0, rf: 0, ra: 0 };
        const rd = rec.rf - rec.ra;
        return `<tr>
          <td class="is-num"><strong>${rank}</strong></td><td>${moveHtml(move)}</td><td>${teamLink(k)}</td>
          <td class="is-num"><strong>${Math.round(r)}</strong></td>
          <td class="is-num ${c >= 0.5 ? 'is-up' : c <= -0.5 ? 'is-down' : ''}">${Math.round(c) ? signed(Math.round(c)) : '-'}</td>
          <td class="is-num">${rec.w}-${rec.l}${rec.t ? `-${rec.t}` : ''}</td>
          <td class="is-num ${rd > 0 ? 'is-up' : rd < 0 ? 'is-down' : ''}">${signed(rd)}</td></tr>`;
      }).join('')}</tbody></table></div>
    <p class="pr-note">Ratings after every game through ${esc(shortDay(w.endKey))}, playoffs included. 1500 is an average team; a 100-point edge makes a team about a 64% favorite.</p>
  </section>`;
  $('prWeek').addEventListener('change', (e) => { P.week = Number(e.target.value); writeUrl(); renderRankings(); renderUpsets(); });
}

function renderChart() {
  const teams = [...P.weeks[P.weeks.length - 1].ratings.keys()].sort((a, b) => name(a).localeCompare(name(b)));
  const series = teams.map((k) => ({ key: k, label: name(k), values: P.weeks.map((w) => (w.ratings.has(k) ? Math.round(w.ratings.get(k)) : null)) }));
  $('prChart').innerHTML = `<section class="aces-card pr-card">
    <div class="aces-card-head"><h2 class="aces-card-title">${icon('chart-line')}Rating by week</h2></div>
    ${lineChart({ labels: P.weeks.map((w) => w.label.replace('Week ', 'W')), series, format: (v) => String(Math.round(v)), ariaLabel: 'Team ratings week by week' })}
    <p class="pr-note">Tap a team to pick out its line.</p>
  </section>`;
}

function renderUpsets() {
  const end = P.weeks[P.week].endKey;
  const list = P.elo.games
    .filter((g) => g.seasonId === P.season && g.dateKey <= end && g.result !== 'tie' && !HIDDEN_TEAMS.has(g.homeKey) && !HIDDEN_TEAMS.has(g.awayKey))
    .map((g) => ({ g, chance: g.result === 'home' ? g.homeChance : 1 - g.homeChance }))
    .filter((x) => x.chance < 0.5)
    .sort((a, b) => a.chance - b.chance)
    .slice(0, 5);
  $('prUpsets').innerHTML = `<section class="aces-card pr-card">
    <div class="aces-card-head"><h2 class="aces-card-title">${icon('zap')}Biggest upsets</h2></div>
    ${list.length ? `<ol class="pr-list">${list.map(({ g, chance }) => {
      const homeWon = g.result === 'home';
      const [wk, lk] = homeWon ? [g.homeKey, g.awayKey] : [g.awayKey, g.homeKey];
      const [ws, ls] = homeWon ? [g.homeScore, g.awayScore] : [g.awayScore, g.homeScore];
      return `<li><span class="pr-list-main">${teamLink(wk)} <span class="pr-muted">beat</span> ${teamLink(lk)} <strong>${ws}-${ls}</strong></span>
        <span class="pr-muted">${esc(shortDay(g.dateKey))}${g.type === 'playoff' ? ', playoffs' : ''} &middot; ${Math.round(chance * 100)}% chance</span></li>`;
    }).join('')}</ol>` : '<p class="pr-note">No upsets yet: every winner so far was the favorite.</p>'}
  </section>`;
}

// ---------------------------------------------------------------------------
// All time
// ---------------------------------------------------------------------------

function renderAllTime() {
  const peaks = seasonPeaks(P.elo);
  const best = [...peaks].sort((a, b) => b.peak - a.peak).slice(0, 10);
  const worst = [...peaks].filter((e) => e.games >= 5).sort((a, b) => a.end - b.end).slice(0, 5);
  const row = (e, v) => `<li><span class="pr-list-main">${teamLink(e.team)} <span class="pr-muted">${esc(seasonLabel(e.seasonId))}</span></span><strong>${Math.round(v)}</strong></li>`;

  // End-of-season rating for this season's teams, every season they played.
  const sids = [...P.elo.starts.keys()].filter((sid) => peaks.some((e) => e.seasonId === sid)).sort((a, b) => seasonSortKey(a) - seasonSortKey(b));
  const ends = new Map(peaks.map((e) => [`${e.seasonId}|${e.team}`, e.end]));
  const teams = [...P.weeks[P.weeks.length - 1].ratings.keys()].sort((a, b) => name(a).localeCompare(name(b)));
  const series = teams.map((k) => ({ key: k, label: name(k), values: sids.map((sid) => (ends.has(`${sid}|${k}`) ? Math.round(ends.get(`${sid}|${k}`)) : null)) }));

  $('prAllTime').innerHTML = `<section class="aces-card pr-card">
    <div class="aces-card-head"><h2 class="aces-card-title">${icon('crown')}Highest ratings ever</h2></div>
    <ol class="pr-list is-ranked">${best.map((e) => row(e, e.peak)).join('')}</ol>
    <p class="pr-note">Each team's peak rating within a season.</p>
  </section>
  <section class="aces-card pr-card">
    <div class="aces-card-head"><h2 class="aces-card-title">${icon('trending-down')}Lowest season-end ratings</h2></div>
    <ol class="pr-list is-ranked">${worst.map((e) => row(e, e.end)).join('')}</ol>
    <p class="pr-note">Seasons of 5+ rated games.</p>
  </section>
  <section class="aces-card pr-card pr-wide">
    <div class="aces-card-head"><h2 class="aces-card-title">${icon('chart-line')}Season-end rating over the years</h2></div>
    ${lineChart({ labels: sids.map((s) => seasonLabel(s).replace(/^20(\d\d) (\w).*$/, (m, y, c) => `${c}${y}`)), series, format: (v) => String(Math.round(v)), ariaLabel: 'Season-end ratings by season' })}
    <p class="pr-note">${esc(seasonLabel(P.season))} teams. S = summer, F = fall. Tap a team to pick out its line.</p>
  </section>`;
}

// ---------------------------------------------------------------------------

function renderHow() {
  $('prHow').innerHTML = `<details class="aces-card pr-card pr-how">
    <summary><h2 class="aces-card-title">${icon('info')}How the ratings work</h2>${icon('chevron-down')}</summary>
    <ul>
      <li>Every team starts at ${ELO.START}. After each game the winner takes rating points from the loser.</li>
      <li>Beating a stronger team moves the ratings more than beating a weaker one, and bigger wins count more, though a runaway win by a heavy favorite counts less.</li>
      <li>The home team gets a small edge (${ELO.HOME} points) when working out who was expected to win. A tie splits the result.</li>
      <li>Between seasons each rating is pulled ${Math.round((1 - ELO.CARRY) * 100)}% of the way back to ${ELO.START}, since rosters change through the drafts.</li>
      <li>Regular-season and playoff games count. Forfeits and games without a score don't.</li>
    </ul>
  </details>`;
}

function writeUrl() {
  const q = new URLSearchParams(location.search);
  q.set('season', P.season);
  if (P.week === P.weeks.length - 1) q.delete('week'); else q.set('week', String(P.week + 1));
  history.replaceState(history.state, '', `${location.pathname}?${q}`);
}

function selectSeason(sid, weekParam = null) {
  P.season = sid;
  P.weeks = seasonWeeks(P.elo, sid);
  const w = Number(weekParam);
  P.week = Number.isInteger(w) && w >= 1 && w <= P.weeks.length ? w - 1 : P.weeks.length - 1;
  $('prSeason').innerHTML = P.seasons.map((s) => `<option value="${esc(s)}"${s === sid ? ' selected' : ''}>${esc(seasonLabel(s))}</option>`).join('');
  $('prTitle').textContent = `${seasonLabel(sid)} Power Rankings`;
  document.title = `${seasonLabel(sid)} Power Rankings - Mountainside Aces`;
  renderRankings();
  renderChart();
  renderUpsets();
  renderAllTime();
}

async function main() {
  await initPage({ title: 'Power Rankings' });
  const q = new URLSearchParams(location.search);
  const [elo, display] = await Promise.all([loadElo(), getDisplaySeasonId().catch(() => '')]);
  P.elo = elo;
  P.seasons = [...elo.starts.keys()].filter((sid) => elo.games.some((g) => g.seasonId === sid)).sort((a, b) => seasonSortKey(b) - seasonSortKey(a));
  if (!P.seasons.length) {
    pageReady();
    showPageState({ title: 'No games yet', message: 'Power rankings start once games have scores.', actions: [{ label: 'Standings', href: siteUrl('current-season.html'), primary: true }] });
    return;
  }
  const asked = q.get('season');
  const sid = P.seasons.includes(asked) ? asked : P.seasons.includes(display) ? display : P.seasons[0];
  renderHow();
  selectSeason(sid, q.get('week'));
  $('prSeason').addEventListener('change', (e) => { selectSeason(e.target.value); writeUrl(); });
  [$('prChart'), $('prAllTime')].forEach(wireLineChart);
  pageReady();
}

main().catch((err) => { pageReady(); showPageError(err); });
