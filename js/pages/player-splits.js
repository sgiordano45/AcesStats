// js/pages/player-splits.js
// player.html Splits tab (it replaced player-splits.html): regular season vs
// playoffs, home vs away, summer vs fall, by opponent, and a sortable game log,
// for the career or one season.
//
// Data:
//   aggregatedPlayerStats2025Splits/{nameId}  2025 seasons (seasons.{id}.splits / vsOpponent, careerSplits)
//   aggregatedPlayerStats seasons.{key}.splits / vsOpponent  2026 on
//   season totals (any year)                  summer vs fall for seasons without game-level splits
//   playerStats/{nameId}/games                game log (2025 on)
//   historicalGameStats where playerId == nameId  older game lines loaded from a
//                                             team's own records (admin/historical-import.html):
//                                             for those seasons they replace the splits above
//                                             and same-day game log rows; season totals stay
// 2025 game data is partial except 2025 Fall for Silver and White.
//
// "Team with and without him" (js/data/team-impact.js) reads his teammates'
// game docs for each season shown, once per season.

import { db, doc, getDoc, collection, getDocs, query, where } from '../core/firebase.js';
import { mountStatTable } from '../ui/table.js';
import { parseStatSeasonId, sortSeasonIds } from '../domain/season-ids.js';
import { getSeasonGames } from '../data/games.js';
import { loadTeamImpact, hasImpactData, linePct, lineDiffPerGame } from '../data/team-impact.js';
import { fmtAvg } from '../ui/format.js';
import {
  esc, icon, card, empty, emptyCard, seasonLabel, seasonSortKey, ZERO_BAT, addBat, batSplitTable,
  battingLogConfig, gameLogRows, teamName, cap, slug, baseSeasonId, gameDate
} from './player-shared.js';

const SPLITS_2025 = 'aggregatedPlayerStats2025Splits';
const HISTORICAL = 'historicalGameStats';
const COMPLETE_2025_FALL_TEAMS = ['silver', 'white'];
const KEYS = ['home', 'away', 'regular', 'playoff'];

const blank = () => ({ ...ZERO_BAT });
const blankSplits = () => Object.fromEntries(KEYS.map(k => [k, blank()]));

function addSplits(into, s) {
  if (!s) return into;
  KEYS.forEach(k => addBat(into[k], s[k]));
  return into;
}
function addOpp(into, v) {
  Object.entries(v || {}).forEach(([opp, s]) => addBat(into[cap(opp)] ||= blank(), s));
  return into;
}
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (g) => { const d = gameDate(g); return d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : ''; };

const hasGameSplits = (s) => !!s && (s.home.games > 0 || s.away.games > 0 || s.regular.games > 0 || s.playoff.games > 0);

/** Per base season: { splits | null, opp, totals, team, partial }. */
function buildSeasons(ctx, s25, imported = []) {
  const out = {};
  const get = (sid) => (out[sid] ||= { splits: null, opp: {}, totals: blank(), teams: new Set() });
  const from25 = new Set();
  Object.entries(s25?.seasons || {}).forEach(([key, s]) => {
    const sid = baseSeasonId(key);
    if (!s?.splits) return;
    from25.add(sid);
    const e = get(sid);
    e.splits = addSplits(e.splits || blankSplits(), s.splits);
    addOpp(e.opp, s.vsOpponent);
    addBat(addBat(e.totals, s.splits.regular), s.splits.playoff);
  });
  Object.entries(ctx.player?.seasons || {}).forEach(([key, s]) => {
    const sid = parseStatSeasonId(key).id;
    if (!sid) return;
    const e = get(sid);
    if (s?.team) e.teams.add(String(s.team).toLowerCase());
    if (from25.has(sid)) return;   // the 2025 splits doc covers it
    if (s?.splits) {
      e.splits = addSplits(e.splits || blankSplits(), s.splits);
      addOpp(e.opp, s.vsOpponent);
      addBat(addBat(e.totals, s.splits.regular), s.splits.playoff);
    } else {
      addBat(e.totals, s);
    }
  });
  // Imported seasons: splits from those game lines; summer/fall totals stay the stored ones.
  const bySeason = {};
  imported.forEach(g => (bySeason[baseSeasonId(g.seasonId)] ||= []).push(g));
  Object.entries(bySeason).forEach(([sid, list]) => {
    const e = get(sid);
    const splits = blankSplits(), opp = {}, sum = blank();
    list.forEach(g => {
      addBat(splits[g.isHome ? 'home' : 'away'], g);
      addBat(splits[g.isPlayoff ? 'playoff' : 'regular'], g);
      addBat(opp[cap(g.opponent)] ||= blank(), g);
      addBat(sum, g);
      if (g.team) e.teams.add(String(g.team).toLowerCase());
    });
    const stored = blank();
    Object.entries(ctx.player?.seasons || {}).forEach(([key, s]) => { if (parseStatSeasonId(key).id === sid) addBat(stored, s); });
    Object.assign(e, { splits, opp, imported: true, totals: stored.games ? stored : sum });
  });

  Object.entries(out).forEach(([sid, e]) => {
    e.partial = !e.imported && sid.startsWith('2025-') && !!e.splits && !(sid === '2025-fall' && [...e.teams].some(t => COMPLETE_2025_FALL_TEAMS.includes(t)));
    if (!e.totals.games && !e.totals.atBats && !hasGameSplits(e.splits)) delete out[sid];
  });
  return out;
}

export async function render(el, ctx) {
  let s25 = null, games = [], imported = [];
  const [a, b, c] = await Promise.allSettled([
    getDoc(doc(db, SPLITS_2025, ctx.nameId)),
    ctx.battingGames(),
    getDocs(query(collection(db, HISTORICAL), where('playerId', '==', ctx.nameId)))
  ]);
  if (a.status === 'fulfilled' && a.value.exists()) s25 = a.value.data();
  if (b.status === 'fulfilled') games = b.value.filter(g => seasonSortKey(g.seasonId) >= seasonSortKey('2025-summer'));
  if (c.status === 'fulfilled') imported = c.value.docs.map(d => ({ id: d.id, ...d.data() }));
  else console.warn('[player-splits] historical games unavailable', c.reason);
  // An imported line replaces a tracked game doc from the same season and day.
  if (imported.length) {
    const days = new Set(imported.map(g => `${baseSeasonId(g.seasonId)}|${g.gameDate}`));
    games = games.filter(g => !days.has(`${baseSeasonId(g.seasonId)}|${dayKey(g)}`)).concat(imported);
  }

  const seasons = buildSeasons(ctx, s25, imported);
  const ids = sortSeasonIds(Object.keys(seasons));
  if (!ids.length && !games.length) {
    el.innerHTML = emptyCard('No splits yet', 'Splits appear once this player has game stats.', 'columns');
    return;
  }

  let scope = 'career';
  el.innerHTML = `
    <div class="pl-scope">
      <label class="aces-field is-inline"><span class="aces-label">Show</span>
        <span class="aces-select-wrap is-inline"><select class="aces-select is-sm" data-split-scope>
          <option value="career">Career</option>
          ${ids.map(s => `<option value="${esc(s)}">${esc(seasonLabel(s))}${seasons[s].partial ? ' (partial)' : ''}</option>`).join('')}
        </select></span></label>
    </div>
    <div data-split-note></div>
    <div class="pl-splits" data-split-cards></div>
    <div data-split-opp></div>
    <div data-split-impact></div>
    ${card('Game log', '<div data-split-log></div>', { iconName: 'list' })}`;

  const log = mountStatTable(el.querySelector('[data-split-log]'), battingLogConfig('glog'), {
    useUrl: false, emptyMessage: 'No tracked games for this selection.',
    exportName: `aces-${slug(ctx.name)}-game-log`, exportTitle: `${ctx.name} game log`
  });

  const draw = () => {
    const list = scope === 'career' ? ids : [scope];
    const splits = blankSplits();
    const opp = {};
    let any = false;
    const summer = blank(), fall = blank();
    list.forEach(sid => {
      const e = seasons[sid];
      if (!e) return;
      if (e.splits) { any = true; addSplits(splits, e.splits); addOpp(opp, e.opp); }
      const name = parseStatSeasonId(sid).name;
      if (name === 'summer') addBat(summer, e.totals);
      if (name === 'fall') addBat(fall, e.totals);
    });
    // The 2025 doc's own career line, when it has one, matches the old page's career view.
    if (scope === 'career' && s25?.careerSplits?.splits) {
      const fromSeasons = blankSplits();
      ids.filter(s => s.startsWith('2025-')).forEach(s => addSplits(fromSeasons, seasons[s].splits));
      if (!hasGameSplits(fromSeasons)) addSplits(splits, s25.careerSplits.splits);
    }

    const partial = list.some(s => seasons[s]?.partial);
    el.querySelector('[data-split-note]').innerHTML = partial
      ? `<div class="aces-notice is-warning">${icon('alert')}<div><strong>Partial game data.</strong> Game-level splits for 2025 are incomplete${scope === 'career' ? ' and are included here' : ''}; full tracking starts with 2026 Summer.</div></div>`
      : '';

    const noGame = empty('No game-level data', 'Home/away and playoff splits start with 2025.', 'columns');
    const gameSplits = hasGameSplits(splits);
    const sf = summer.games || fall.games;
    el.querySelector('[data-split-cards]').innerHTML = [
      card('Regular season vs playoffs', gameSplits ? batSplitTable([
        { label: 'Regular season', iconName: 'calendar', s: splits.regular },
        { label: 'Playoffs', iconName: 'trophy', s: splits.playoff }
      ]) : noGame, { iconName: 'trophy' }),
      card('Home vs away', gameSplits ? batSplitTable([
        { label: 'Home', iconName: 'home', s: splits.home },
        { label: 'Away', iconName: 'map-pin', s: splits.away }
      ]) : noGame, { iconName: 'arrow-left-right' }),
      card('Summer vs fall', sf ? batSplitTable([
        { label: 'Summer', iconName: 'sun', s: summer },
        { label: 'Fall', iconName: 'leaf', s: fall }
      ]) : empty('No season totals', '', 'calendar'), { iconName: 'calendar' })
    ].join('');

    const oppRows = Object.entries(opp).filter(([, s]) => s.games > 0).sort((x, y) => y[1].games - x[1].games);
    el.querySelector('[data-split-opp]').innerHTML = oppRows.length && any
      ? card('By opponent', batSplitTable(oppRows.map(([team, s]) => ({ label: team, html: teamName(team), s })), { firstLabel: 'Opponent' }), { iconName: 'swords' })
      : '';

    const shown = scope === 'career' ? games : games.filter(g => baseSeasonId(g.seasonId) === scope);
    log.setRows(gameLogRows(shown));
    drawImpact(el.querySelector('[data-split-impact]'), ctx, list);
  };
  draw();
  el.querySelector('[data-split-scope]').addEventListener('change', (e) => { scope = e.target.value; draw(); });
}

// ---------------------------------------------------------------------------
// Team with and without him (game-level stats, 2025 on)
// ---------------------------------------------------------------------------

const seasonGames = new Map();
const gamesOf = (sid) => {
  if (!seasonGames.has(sid)) seasonGames.set(sid, getSeasonGames(sid).catch((err) => { seasonGames.delete(sid); throw err; }));
  return seasonGames.get(sid);
};
let impactToken = 0;

async function drawImpact(host, ctx, sids) {
  const token = ++impactToken;
  // His regular team each season (the one with the most PA).
  const teams = sids.filter(hasImpactData).map((sid) => {
    const r = ctx.rows.filter((x) => !x.sub && x.seasonId === sid).sort((a, b) => (b.atBats + b.walks) - (a.atBats + a.walks))[0];
    return r ? { sid, team: r.team } : null;
  }).filter(Boolean);
  if (!teams.length) { host.innerHTML = ''; return; }
  host.innerHTML = card('Team with and without him', '<span class="aces-skeleton is-row"></span><span class="aces-skeleton is-row"></span>', { iconName: 'scale' });

  const total = { with: { g: 0, w: 0, l: 0, t: 0, rf: 0, ra: 0 }, without: { g: 0, w: 0, l: 0, t: 0, rf: 0, ra: 0 } };
  let games = 0;
  try {
    const all = await ctx.allPlayers();
    for (const { sid, team } of teams) {
      const impact = await loadTeamImpact(all, sid, team, await gamesOf(sid));
      const me = impact.rows.find((r) => r.key === ctx.legacyId || r.key === ctx.nameId || r.id === ctx.id);
      if (!me) continue;
      games += impact.games.length;
      for (const side of ['with', 'without']) for (const k of Object.keys(total[side])) total[side][k] += me[side][k];
    }
  } catch (err) {
    console.warn('[player-splits] with/without unavailable', err);
    if (token === impactToken) host.innerHTML = '';
    return;
  }
  if (token !== impactToken) return;
  if (!total.with.g) { host.innerHTML = ''; return; }

  const rec = (l) => (l.g ? `${l.w}-${l.l}${l.t ? `-${l.t}` : ''}` : '-');
  const pct = (l) => (l.g ? fmtAvg(linePct(l)) : '-');
  const rd = (l) => { const v = lineDiffPerGame(l); return v === null ? '-' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`; };
  const a = linePct(total.with), b = linePct(total.without);
  const swing = a !== null && b !== null ? a - b : null;
  const one = teams.length === 1 ? teams[0] : null;
  const link = one ? `<a href="team.html?team=${encodeURIComponent(one.team)}&tab=impact&impact=${encodeURIComponent(one.sid)}">Every ${esc(one.team)} player</a>` : '';
  host.innerHTML = card('Team with and without him', `
    <div class="aces-table-wrap"><table class="aces-table is-compact pl-impact">
      <thead><tr><th></th><th class="is-num">G</th><th class="is-num">W-L</th><th class="is-num">Win %</th><th class="is-num" title="Run differential per game">RD/G</th></tr></thead>
      <tbody>
        <tr><td>With him</td><td class="is-num">${total.with.g}</td><td class="is-num">${rec(total.with)}</td><td class="is-num">${pct(total.with)}</td><td class="is-num">${rd(total.with)}</td></tr>
        <tr><td>Without him</td><td class="is-num">${total.without.g || '-'}</td><td class="is-num">${rec(total.without)}</td><td class="is-num">${pct(total.without)}</td><td class="is-num">${rd(total.without)}</td></tr>
      </tbody></table></div>
    <p class="pl-note">${swing === null ? 'His team has not played a game without him in this span.'
      : `His team's win % is <strong>${swing >= 0 ? '+' : ''}${Math.round(swing * 1000)} points</strong> ${swing >= 0 ? 'better' : 'worse'} with him.`}
      From ${games} game${games === 1 ? '' : 's'} with stats entered for his team${teams.length > 1 ? ` across ${teams.length} seasons` : ''}; forfeits left out.
      It shows who was there, not cause and effect. ${link}</p>`, { iconName: 'scale' });
}
