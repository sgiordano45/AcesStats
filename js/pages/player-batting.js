// js/pages/player-batting.js
// player.html Batting tab: season and career tables, the radial profile
// (held back from the Explore merge), career bests with hit streaks, and
// single-game highs from game-level stats (2025 on). The old page's Records
// tab is folded in here.

import { db, collection, getDocs, query, where } from '../core/firebase.js';
import { mountStatTable } from '../ui/table.js';
import { battingTableConfig, buildBattingRows, applyLeagueAdjusted } from '../ui/batting-stats.js';
import { applyTeamGames } from '../data/team-games.js';
import { seasonsObjectToArray } from '../data/player-stats.js';
import { radialChart } from '../ui/radial-chart.js';
import { QUALIFIERS, battingAverage, onBasePct, battingLine, plusStats } from '../domain/stats.js';
import { similarPlayers, CAREER_FEATURES, SEASON_FEATURES } from '../domain/similarity.js';
import { lineChart, wireLineChart } from '../ui/line-chart.js';
import { parseStatSeasonId, sortSeasonIds } from '../domain/season-ids.js';
import {
  esc, icon, fmtAvg, fmtRate, card, empty, emptyCard, seasonLabel, seasonSortKey,
  summaryConfig, gameDate, shortDate, slug, cap
} from './player-shared.js';

const isSubSeason = (s, key) => parseStatSeasonId(key).isSub || /^yes$/i.test(String(s.sub ?? '')) || s.sub === true;

export async function render(el, ctx) {
  if (ctx.placeholder) {
    el.innerHTML = emptyCard('No stats yet',
      'Stats show up here once you are on a roster and your first game is in. Your captain can help if something looks wrong.', 'softball');
    return;
  }

  const hasSubs = ctx.rows.some(r => r.sub);
  el.innerHTML = `
    ${ctx.name === 'Mike Streaman' ? chefCard() : ''}
    ${card('Seasons', '<div id="plBatTable"></div>', {
      iconName: 'table',
      extra: hasSubs ? `<div class="aces-segmented pl-subs" role="group" aria-label="Sub games">
        <button type="button" class="aces-segment" data-subs="all" aria-pressed="true">All</button>
        <button type="button" class="aces-segment" data-subs="regular" aria-pressed="false">No subs</button>
        <button type="button" class="aces-segment" data-subs="only" aria-pressed="false">Subs only</button></div>` : ''
    })}
    ${card('Career', '<div id="plCareerTable"></div>', { iconName: 'chart-bar' })}
    <div id="plForm"></div>
    <div id="plSimilar"></div>
    <div class="pl-two">
      <div id="plRadial">${card('Profile', '<span class="aces-skeleton is-row"></span><span class="aces-skeleton is-row"></span>', { iconName: 'target' })}</div>
      <div class="aces-stack">
        <div id="plBests"></div>
        <div id="plHighs"></div>
      </div>
    </div>`;

  // Seasons
  const name = ctx.name;
  const seasons = mountStatTable(el.querySelector('#plBatTable'),
    battingTableConfig({ id: 'bat', omit: ['name'], lead: ['season', 'team'], sort: '-season', hitTypes: 'some' }), {
      emptyMessage: 'No batting stats yet.',
      exportName: `aces-${slug(name)}-batting`,
      exportTitle: `${name} batting`
    });
  let subs = 'all';
  const apply = () => seasons.setRows(ctx.rows.filter(r => (subs === 'regular' ? !r.sub : subs === 'only' ? r.sub : true)));
  apply();
  applyTeamGames(ctx.rows).then(() => seasons.refresh()).catch(err => console.warn('[player] team games', err));
  el.querySelector('.pl-subs')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-subs]');
    if (!b) return;
    subs = b.dataset.subs;
    el.querySelectorAll('[data-subs]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    apply();
  });

  // Career
  const config = battingTableConfig({ id: 'car', omit: ['name', 'team', 'sub'], lead: ['season'] });
  const merge = config.combine.merge;
  const regular = ctx.rows.filter(r => !r.sub);
  const bpis = regular.map(r => r.acesBPI).filter(v => typeof v === 'number');
  const stored = ctx.player?.career?.acesBPI;
  const avgBPI = typeof stored === 'number' && stored ? stored : (bpis.length ? bpis.reduce((a, b) => a + b, 0) / bpis.length : null);
  const label = (row, text, key) => ({ ...row, seasonLabel: text, seasonKey: key, seasonCount: 2, team: '', teamKey: '', acesBPI: avgBPI });
  const careerRows = () => {
    const out = [];
    if (regular.length && hasSubs) out.push(label(merge(regular), 'Regular seasons', 2));
    if (ctx.rows.length) out.push(label(merge(ctx.rows), 'Career total', 1));
    return out;
  };
  const career = mountStatTable(el.querySelector('#plCareerTable'), summaryConfig(config), {
    useUrl: false, rows: careerRows(), emptyMessage: 'No batting stats yet.',
    exportName: `aces-${slug(name)}-career`, exportTitle: `${name} career`
  });

  // BA+, R/PA+ and OPS+ need each season's league rates (the shared league
  // read); the similar-players card needs the league too.
  const simHost = el.querySelector('#plSimilar');
  simHost.innerHTML = ctx.rows.length ? card('Similar players', '<span class="aces-skeleton is-row"></span><span class="aces-skeleton is-row"></span>', { iconName: 'users' }) : '';
  ctx.allPlayers().then((all) => {
    const league = buildBattingRows(all.filter(p => !p.migrated));
    applyLeagueAdjusted(ctx.rows, league);
    seasons.refresh();
    career.setRows(careerRows());
    if (ctx.rows.length) renderSimilar(simHost, ctx, league, merge);
  }).catch((err) => {
    console.warn('[player] league rates unavailable', err);
    simHost.innerHTML = '';
  });

  renderForm(el.querySelector('#plForm'), ctx);
  renderBests(el.querySelector('#plBests'), ctx);
  renderHighs(el.querySelector('#plHighs'), ctx);
  renderRadial(el.querySelector('#plRadial'), ctx);
}

// ---------------------------------------------------------------------------
// Recent form: rolling averages game by game (game-level stats, 2025 on)
// ---------------------------------------------------------------------------

const FORM_WINDOW = 5;     // games in each rolling average
const FORM_RECENT = 25;    // games in the "Last 25 games" view
const FORM_MIN = 3;        // games a season needs to be listed
const HOT_COLD = 0.05;     // last-5 OBP this far above / below the span's OBP: hot / cold

async function renderForm(host, ctx) {
  let games = [];
  try { games = (await ctx.battingGames()).filter(g => seasonSortKey(g.seasonId) >= seasonSortKey('2025-summer')); } catch (err) {
    console.warn('[player] game stats unavailable', err);
  }
  if (games.length < FORM_MIN) { host.innerHTML = ''; return; }
  const n = (g, k) => Number(g[k]) || 0;
  const bySeason = new Map();
  games.forEach(g => { const sid = parseStatSeasonId(g.seasonId).id; if (sid) (bySeason.get(sid) || bySeason.set(sid, []).get(sid)).push(g); });
  const seasons = sortSeasonIds([...bySeason.keys()]).filter(sid => bySeason.get(sid).length >= FORM_MIN);
  let scope = 'recent';

  const draw = () => {
    // Oldest first.
    const list = (scope === 'recent' ? games.slice(0, FORM_RECENT) : bySeason.get(scope)).slice().reverse();
    const labels = list.map(g => { const d = gameDate(g); return d ? `${d.getMonth() + 1}/${d.getDate()}` : ''; });
    const roll = (fn) => list.map((_, i) => {
      if (i < FORM_WINDOW - 1) return null;
      const win = list.slice(i - FORM_WINDOW + 1, i + 1);
      return fn(win);
    });
    const sum = (win, k) => win.reduce((t, g) => t + n(g, k), 0);
    const avgOf = (win) => { const ab = sum(win, 'atBats'); return ab ? sum(win, 'hits') / ab : null; };
    const obpOf = (win) => { const pa = sum(win, 'atBats') + sum(win, 'walks'); return pa ? (sum(win, 'hits') + sum(win, 'walks')) / pa : null; };
    const toDate = list.map((_, i) => avgOf(list.slice(0, i + 1)));
    const series = [
      { key: 'form-avg', label: `AVG, last ${FORM_WINDOW} games`, values: roll(avgOf) },
      { key: 'form-obp', label: `OBP, last ${FORM_WINDOW} games`, values: roll(obpOf) },
      { key: 'form-todate', label: scope === 'recent' ? 'AVG over the span' : 'Season AVG to date', values: toDate }
    ];
    const last = list.slice(-FORM_WINDOW);
    const spanObp = obpOf(list), lastObp = obpOf(last);
    const state = spanObp !== null && lastObp !== null && list.length >= FORM_WINDOW * 2
      ? (lastObp - spanObp >= HOT_COLD ? ['is-hot', 'flame', 'Heating up'] : spanObp - lastObp >= HOT_COLD ? ['is-cold', 'snowflake', 'Cooling off'] : null)
      : null;
    const lastLine = `${sum(last, 'hits')}-for-${sum(last, 'atBats')}, ${sum(last, 'walks')} BB, ${sum(last, 'runs')} R`;
    const controls = `<span class="aces-select-wrap is-inline"><select class="aces-select is-sm" data-form aria-label="Games shown">
        <option value="recent"${scope === 'recent' ? ' selected' : ''}>Last ${Math.min(FORM_RECENT, games.length)} games</option>
        ${seasons.map(sid => `<option value="${esc(sid)}"${scope === sid ? ' selected' : ''}>${esc(seasonLabel(sid))}</option>`).join('')}
      </select></span>`;
    const body = list.length >= FORM_WINDOW
      ? `<p class="pl-note pl-form-sum">${state ? `<span class="pl-form-state ${state[0]}">${icon(state[1])}${state[2]}</span>` : ''}
          Last ${last.length} games: <strong>${esc(lastLine)}</strong>${lastObp !== null ? ` (${fmtAvg(lastObp)} OBP${spanObp !== null ? ` vs ${fmtAvg(spanObp)} over the span` : ''})` : ''}.</p>
        <div class="pl-form-chart">${lineChart({ labels, series, format: (v) => fmtAvg(v), ariaLabel: `${ctx.name} rolling batting average and on-base percentage` })}</div>
        <p class="pl-note">Each point averages the ${FORM_WINDOW} games ending there. Tap a line's name to pick it out. From game-by-game stats (2025 on).</p>`
      : empty('Not enough games', `Rolling averages need ${FORM_WINDOW}+ games.`, 'chart-line');
    host.innerHTML = card('Recent form', body, { iconName: 'chart-line', extra: controls });
    host.querySelector('[data-form]').addEventListener('change', (e) => { scope = e.target.value; draw(); });
  };
  wireLineChart(host);
  draw();
}

// ---------------------------------------------------------------------------
// Similar players (js/domain/similarity.js)
// ---------------------------------------------------------------------------

const SIM_CAREER_MIN_PA = 50;
const SIM_SEASON_MIN_PA = 15;
const SIM_SHOWN = 8;

const paOf = (r) => r.atBats + r.walks;
const plusText = (v) => (typeof v === 'number' ? String(Math.round(v)) : '-');
const samePlayer = (ids, name) => (r) => (r.ids || []).some(id => ids.has(id)) || r.name === name;

/** One merged row per player, with the first and last season. */
function careerPool(league, merge) {
  const groups = new Map();
  for (const r of league) {
    const k = r.id || r.name;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const out = [];
  for (const group of groups.values()) {
    const keys = group.map(r => r.seasonKey);
    const first = group.find(r => r.seasonKey === Math.min(...keys));
    const last = group.find(r => r.seasonKey === Math.max(...keys));
    const team = group.filter(r => !r.sub).sort((a, b) => b.seasonKey - a.seasonKey)[0]?.team || '';
    out.push({ ...merge(group), span: first.seasonId === last.seasonId ? first.seasonLabel : `${first.seasonLabel} to ${last.seasonLabel}`, latestTeam: team });
  }
  return out;
}

function renderSimilar(host, ctx, league, merge) {
  const regular = ctx.rows.filter(r => !r.sub);
  const seasons = sortSeasonIds([...new Set(regular.map(r => r.seasonId))]);
  const ids = new Set(ctx.rows.flatMap(r => r.ids || []));
  const same = (r) => samePlayer(ids, ctx.name)(r);
  const careers = careerPool(league, merge).filter(r => paOf(r) >= SIM_CAREER_MIN_PA);
  const seasonPool = league.filter(r => !r.sub && paOf(r) >= SIM_SEASON_MIN_PA);
  let scope = 'career';

  const target = () => {
    if (scope === 'career') return { ...merge(ctx.rows), span: 'Career', latestTeam: '' };
    return regular.filter(r => r.seasonId === scope).sort((a, b) => paOf(b) - paOf(a))[0] || null;
  };

  const rowHtml = (r, score, me = false) => {
    const line = battingLine(r);
    const p = plusStats(r);
    const team = scope === 'career' ? r.latestTeam : r.team;
    const when = scope === 'career' ? r.span : r.seasonLabel;
    const who = me ? `<strong>${esc(ctx.name)}</strong>`
      : `<a href="player.html?${r.id ? `id=${encodeURIComponent(r.id)}` : `name=${encodeURIComponent(r.name)}`}${scope === 'career' ? '' : `&tab=batting`}">${esc(r.name)}</a>`;
    return `<tr${me ? ' class="is-me"' : ''}>
      <td>${team ? `<span class="aces-team-dot" data-team-color="${esc(String(team).toLowerCase())}"></span>` : ''}${who}<small class="pl-sim-when">${esc(when)}</small></td>
      <td class="is-num">${r.games}</td><td class="is-num">${paOf(r)}</td>
      <td class="is-num">${r.atBats ? fmtAvg(line.avg) : '-'}</td><td class="is-num">${paOf(r) ? fmtAvg(line.obp) : '-'}</td>
      <td class="is-num">${plusText(p.baPlus)}</td><td class="is-num">${plusText(p.rpaPlus)}</td>
      <td class="is-num"><strong>${me ? '' : score}</strong></td></tr>`;
  };

  const draw = () => {
    const me = target();
    const controls = `<span class="aces-select-wrap is-inline"><select class="aces-select is-sm" data-sim aria-label="Career or season">
        <option value="career"${scope === 'career' ? ' selected' : ''}>Career</option>
        ${seasons.map(s => `<option value="${esc(s)}"${scope === s ? ' selected' : ''}>${esc(seasonLabel(s))}</option>`).join('')}
      </select></span>`;
    const min = scope === 'career' ? SIM_CAREER_MIN_PA : SIM_SEASON_MIN_PA;
    let body;
    if (!me || paOf(me) < min) {
      body = empty('Not enough plate appearances yet', `Similar players need ${min}+ PA ${scope === 'career' ? 'in a career' : 'in the season'}.`, 'users');
    } else {
      const list = scope === 'career'
        ? similarPlayers(me, careers, CAREER_FEATURES, { limit: SIM_SHOWN, same })
        : similarPlayers(me, seasonPool, SEASON_FEATURES, { limit: SIM_SHOWN, same });
      body = list.length ? `<p class="pl-note">${scope === 'career'
          ? `Careers closest to his in games, plate appearances, hits, runs, BA+, R/PA+ and OBP (players with ${SIM_CAREER_MIN_PA}+ PA).`
          : `Seasons from any year closest to his ${esc(seasonLabel(scope))} in BA+, R/PA+, OBP, walk rate and plate appearances (${SIM_SEASON_MIN_PA}+ PA).`}
          Scores are out of 1000; higher is closer. BA+ and R/PA+ compare each season with its own league.</p>
        <div class="aces-table-wrap"><table class="aces-table is-compact pl-sim">
          <thead><tr><th>Player</th><th class="is-num">G</th><th class="is-num">PA</th><th class="is-num">BA</th><th class="is-num">OBP</th>
            <th class="is-num" title="Batting average against the league that season (100 = average)">BA+</th>
            <th class="is-num" title="Runs per PA against the league that season (100 = average)">R/PA+</th>
            <th class="is-num" title="Similarity score, out of 1000">Score</th></tr></thead>
          <tbody>${rowHtml(me, 0, true)}${list.map(x => rowHtml(x.row, x.score)).join('')}</tbody>
        </table></div>`
        : empty('No close matches', 'There are not enough comparable players yet.', 'users');
    }
    host.innerHTML = card('Similar players', body, { iconName: 'users', extra: controls });
    host.querySelector('[data-sim]').addEventListener('change', (e) => { scope = e.target.value; draw(); });
  };
  draw();
}

// ---------------------------------------------------------------------------
// Radial profile
// ---------------------------------------------------------------------------

const AXES = [
  { key: 'avg', label: 'AVG', title: 'Batting average', format: v => fmtAvg(v), rate: true },
  { key: 'obp', label: 'OBP', title: 'On-base percentage', format: v => fmtAvg(v), rate: true },
  { key: 'runs', label: 'Runs', title: 'Runs', format: v => String(Math.round(v)) },
  { key: 'bpi', label: 'AcesBPI', title: 'AcesBPI (career: average)', format: v => fmtRate(v, { digits: 1 }) },
  { key: 'games', label: 'Games', title: 'Games', format: v => String(Math.round(v)) }
];

/** Regular-season lines per player: for one season, or added up over a career. */
function leagueLines(players, seasonId) {
  const out = [];
  for (const p of players) {
    const line = { id: p.id, games: 0, atBats: 0, hits: 0, runs: 0, walks: 0, bpis: [], team: '' };
    for (const s of seasonsObjectToArray(p)) {
      if (isSubSeason(s, s.seasonId)) continue;
      if (seasonId && parseStatSeasonId(s.seasonId).id !== seasonId) continue;
      line.games += Number(s.games) || 0;
      line.atBats += Number(s.atBats) || 0;
      line.hits += Number(s.hits) || 0;
      line.runs += Number(s.runs) || 0;
      line.walks += Number(s.walks) || 0;
      if (typeof s.acesBPI === 'number') line.bpis.push(s.acesBPI);
      line.team = String(s.team || line.team).toLowerCase();
    }
    if (!line.games && !line.atBats) continue;
    line.pa = line.atBats + line.walks;
    line.avg = battingAverage(line.hits, line.atBats);
    line.obp = onBasePct(line.hits, line.walks, line.atBats);
    line.bpi = line.bpis.length ? line.bpis.reduce((a, b) => a + b, 0) / line.bpis.length : null;
    out.push(line);
  }
  return out;
}

function radialAxes(lines, me, seasonId) {
  // Rate maxima only count qualified hitters, so a 1-for-1 doesn't set the ring:
  // a season uses 2 PA per team game (the most games anyone on that team played),
  // a career 150 PA.
  const teamGames = {};
  for (const l of lines) teamGames[l.team] = Math.max(teamGames[l.team] || 0, l.games);
  const qualified = lines.filter(l => (seasonId ? l.pa >= QUALIFIERS.PA_PER_TEAM_GAME * (teamGames[l.team] || 0) : l.pa >= QUALIFIERS.CAREER_MIN_PA));
  const pool = qualified.length >= 3 ? qualified : lines;
  const sum = (k) => lines.reduce((t, l) => t + l[k], 0);
  const mean = (vals) => (vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null);
  const avg = {
    avg: battingAverage(sum('hits'), sum('atBats')),
    obp: onBasePct(sum('hits'), sum('walks'), sum('atBats')),
    runs: mean(lines.map(l => l.runs)),
    bpi: mean(lines.map(l => l.bpi).filter(v => v !== null)),
    games: mean(lines.map(l => l.games))
  };
  const max = (k, rate) => Math.max(...(rate ? pool : lines).map(l => l[k]).filter(v => typeof v === 'number' && Number.isFinite(v)), me[k] ?? 0, 0.001);
  return AXES.map(a => ({ ...a, value: me[a.key], avg: avg[a.key], max: max(a.key, a.rate) }));
}

async function renderRadial(host, ctx) {
  const seasons = sortSeasonIds(ctx.rows.filter(r => !r.sub).map(r => r.seasonId));
  if (!seasons.length) {
    host.innerHTML = card('Profile', empty('No regular seasons yet', 'The profile compares regular-season play.', 'target'), { iconName: 'target' });
    return;
  }
  let players;
  try { players = await ctx.allPlayers(); } catch (err) {
    console.warn('[player] league stats unavailable', err);
    host.innerHTML = card('Profile', empty('The profile could not load', 'League stats are unavailable right now.', 'alert-circle'), { iconName: 'target' });
    return;
  }
  const cache = new Map();
  const linesFor = (sid) => { if (!cache.has(sid)) cache.set(sid, leagueLines(players, sid)); return cache.get(sid); };
  let scope = 'career';

  const draw = () => {
    const sid = scope === 'career' ? null : scope;
    const lines = linesFor(sid || '');
    const me = leagueLines([ctx.player], sid)[0];
    const controls = `<div class="pl-radial-controls">
      <span class="aces-select-wrap is-inline"><select class="aces-select is-sm" data-radial aria-label="Season or career">
        <option value="career"${scope === 'career' ? ' selected' : ''}>Career</option>
        ${seasons.map(s => `<option value="${esc(s)}"${scope === s ? ' selected' : ''}>${esc(seasonLabel(s))}</option>`).join('')}
      </select></span></div>`;
    const body = me
      ? radialChart({
          axes: radialAxes(lines, me, sid),
          name: ctx.name,
          compareLabel: 'League average',
          caption: sid
            ? `${seasonLabel(sid)}, regular games. The outer ring is the league best that season (AVG and OBP among hitters with 2 PA per team game).`
            : `Career, regular seasons. The outer ring is the league best (AVG and OBP among hitters with ${QUALIFIERS.CAREER_MIN_PA}+ PA).`
        })
      : empty('No regular games this season', '', 'target');
    host.innerHTML = card('Profile', body, { iconName: 'target', extra: controls });
    host.querySelector('[data-radial]').addEventListener('change', (e) => { scope = e.target.value; draw(); });
  };
  draw();
}

// ---------------------------------------------------------------------------
// Career bests and hit streaks
// ---------------------------------------------------------------------------

function bestTile(iconName, label, value, context) {
  return `<div class="pl-best">${icon(iconName)}<span class="pl-best-label">${esc(label)}</span>
    <span class="pl-best-value">${esc(value)}</span><span class="pl-best-ctx">${esc(context)}</span></div>`;
}

async function renderBests(host, ctx) {
  const regular = ctx.rows.filter(r => !r.sub);
  const tiles = [];
  const top = (list, fn) => list.reduce((best, r) => (fn(r) > fn(best) ? r : best), list[0]);
  const rated = regular.filter(r => r.atBats >= QUALIFIERS.ALL_TIME_MIN_AB);
  if (rated.length) {
    const ba = top(rated, r => r.hits / r.atBats);
    if (ba.hits) tiles.push(bestTile('target', 'Best AVG', fmtAvg(ba.hits / ba.atBats), ba.seasonLabel));
    const obpOf = (r) => (r.hits + r.walks) / (r.atBats + r.walks);
    const obp = top(rated, obpOf);
    if (obpOf(obp)) tiles.push(bestTile('eye', 'Best OBP', fmtAvg(obpOf(obp)), obp.seasonLabel));
  }
  if (regular.length) {
    for (const [k, label, ic] of [['hits', 'Most hits', 'bat'], ['runs', 'Most runs', 'home-plate'], ['walks', 'Most walks', 'arrow-right'], ['games', 'Most games', 'calendar']]) {
      const r = top(regular, x => x[k]);
      if (r[k] > 0) tiles.push(bestTile(ic, label, String(r[k]), r.seasonLabel));
    }
    const withBPI = regular.filter(r => typeof r.acesBPI === 'number');
    if (withBPI.length) { const r = top(withBPI, x => x.acesBPI); tiles.push(bestTile('star', 'Best AcesBPI', fmtRate(r.acesBPI, { digits: 1 }), r.seasonLabel)); }
  }

  const paint = (extra = '') => {
    host.innerHTML = card('Career bests',
      tiles.length || extra ? `<p class="pl-note">Single-season records from regular-season play.${rated.length < regular.length ? ` AVG and OBP need ${QUALIFIERS.ALL_TIME_MIN_AB}+ at-bats.` : ''}</p>
        <div class="pl-bests">${tiles.join('')}${extra}</div>`
        : empty('No records yet', 'Career bests appear after a regular season.', 'medal'),
      { iconName: 'medal' });
  };
  paint();

  // Hit streaks (hitStreaks, keyed by legacy ID; currentStreak is on the cross-season docs).
  try {
    const snap = await getDocs(query(collection(db, 'hitStreaks'), where('playerLegacyId', '==', ctx.legacyId)));
    let max = null, active = 0;
    snap.forEach(d => {
      const v = d.data();
      if ((v.streakLength || 0) > (max?.streakLength || 0)) max = v;
      if (typeof v.currentStreak === 'number' && v.currentStreak > active) active = v.currentStreak;
    });
    if (!max?.streakLength) return;
    const span = max.seasonsSpanned?.length ? max.seasonsSpanned.map(seasonLabel).join(' to ')
      : max.seasonId && max.seasonId !== 'crossSeason' ? seasonLabel(max.seasonId) : 'All seasons';
    let extra = bestTile('flame', 'Longest hit streak', `${max.streakLength} games`, span);
    if (active >= 2) extra += bestTile('zap', 'Active hit streak', `${active} games`, 'Ongoing');
    paint(extra);
  } catch (err) {
    console.warn('[player] hit streaks unavailable', err);
  }
}

// ---------------------------------------------------------------------------
// Single-game highs (game-level stats, 2025 on)
// ---------------------------------------------------------------------------

async function renderHighs(host, ctx) {
  let games = [];
  try { games = (await ctx.battingGames()).filter(g => seasonSortKey(g.seasonId) >= seasonSortKey('2025-summer')); } catch (err) {
    console.warn('[player] game stats unavailable', err);
  }
  if (!games.length) { host.innerHTML = ''; return; }
  const stats = [
    ['hits', 'Hits', 'bat'], ['runs', 'Runs', 'home-plate'], ['walks', 'Walks', 'arrow-right'],
    ['doubles', 'Doubles', 'zap'], ['homeRuns', 'Home runs', 'flame']
  ];
  const tiles = [];
  for (const [k, label, ic] of stats) {
    const vals = games.map(g => Number(g[k]) || 0);
    const max = Math.max(...vals);
    if (max <= 0) continue;
    const hits = games.filter(g => (Number(g[k]) || 0) === max);
    const g = hits[0];   // games are newest first
    const when = `${shortDate(gameDate(g))} vs ${cap(g.opponent || 'Unknown')}${hits.length > 1 ? ` (${hits.length} times)` : ''}`;
    tiles.push(bestTile(ic, label, String(max), when));
  }
  host.innerHTML = tiles.length ? card('Single-game highs',
    `<p class="pl-note">From ${games.length} tracked game${games.length === 1 ? '' : 's'} (2025 on). The most recent is shown when tied.</p><div class="pl-bests">${tiles.join('')}</div>`,
    { iconName: 'zap' }) : '';
}

// ---------------------------------------------------------------------------

function chefCard() {
  const item = (ic, title, text) => `<li>${icon(ic)}<strong>${esc(title)}</strong><span>${esc(text)}</span></li>`;
  return `<section class="aces-card pl-chef">
    <div class="aces-card-head"><h2 class="aces-card-title">${icon('flame')}Master Chef</h2><span class="aces-badge is-accent">League legend</span></div>
    <p class="pl-note">The heart and soul of every game-day feast.</p>
    <ul class="pl-chef-list">
      ${item('calendar', 'Every game chef', 'Cooks for every single game, rain or shine')}
      ${item('users', 'Team dad', 'Father of Andrew Streaman, supporting the next generation')}
      ${item('trophy', 'Culinary MVP', 'Keeping the team well fed and energized')}
      ${item('handshake', 'Team spirit', 'Bringing everyone together through food')}
    </ul>
  </section>`;
}

