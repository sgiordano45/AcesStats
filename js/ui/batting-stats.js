// js/ui/batting-stats.js
// Batting rows and the batting stat-table config, shared by batting.html,
// team.html (and player.html in Phase 3). Rows are one per player-season.
//
//   import { buildBattingRows, battingTableConfig } from './js/ui/batting-stats.js';
//   const rows = buildBattingRows(players);                    // every team
//   const rows = buildBattingRows(players, { team: 'Green' }); // one team
//   const rows = buildBattingRows([player], { league: players }); // + stats need the league
//   const rows = buildBattingRows([player], { league: false });   // no + stats yet (applyLeagueAdjusted later)
//   await applyTeamGames(rows, { fallbackToPlayerGames: true }); // for Qualified
//   mountStatTable(el, battingTableConfig(), { ... });
//   mountStatTable(el, battingTableConfig({ id: 'bat', omit: ['team'] }), { ... });

import { seasonsObjectToArray } from '../data/player-stats.js';
import { capitalize, formatPlayerName, fmtAvg, fmtRate } from './format.js';
import { battingLine, QUALIFIERS, isQualifiedBatter, qualifierLabel, leagueBaselines, expectedLine, plusStats } from '../domain/stats.js';
import { parseStatSeasonId, seasonLabel, seasonSortKey, hasCompleteHitTypes } from '../domain/season-ids.js';
import { sumFields } from './table-model.js';
import { playerColumn, teamColumn, seasonColumn, combinedTeam, combinedSeason } from './stat-columns.js';

export const BATTING_COUNT_FIELDS = ['games', 'atBats', 'hits', 'runs', 'walks', 'doubles', 'triples', 'homeRuns', 'rbi'];
// League-average expectations (js/domain/stats.js expectedLine), summed like counts.
export const ADJUSTED_FIELDS = ['xH', 'xR', 'xOB', 'xTB'];

const numOrNull = (v) => (v === null || v === undefined || v === '' || v === 'N/A' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * One row per player-season, newest season first, then team, then name.
 * Rows carry xH/xR/xOB/xTB for the + stats, from the league rates of the
 * players given (every team, before the team filter), or of `league` when
 * the list is not the whole league (a player page). league: false skips
 * them (call applyLeagueAdjusted once the league is loaded).
 */
export function buildBattingRows(players, { team = null, league = null } = {}) {
  const only = team ? String(team).toLowerCase() : null;
  const rows = playerSeasonRows(players);
  if (league !== false) applyLeagueAdjusted(rows, league ? playerSeasonRows(league) : rows);
  const out = only ? rows.filter(r => r.teamKey === only) : rows;
  out.sort((a, b) => b.seasonKey - a.seasonKey || a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
  return out;
}

/** Sets xH, xR, xOB and xTB on each row from the league rates of leagueRows. */
export function applyLeagueAdjusted(rows, leagueRows = rows) {
  const base = leagueBaselines(leagueRows);
  for (const r of rows) Object.assign(r, expectedLine(r, base.get(r.seasonId)));
  return rows;
}

function playerSeasonRows(players) {
  const rows = [];
  for (const player of players || []) {
    if (!player.seasons || typeof player.seasons !== 'object') continue;
    for (const s of seasonsObjectToArray(player)) {
      const sid = parseStatSeasonId(s.seasonId);
      if (!sid.id) continue;
      const teamName = capitalize(String(s.team || player.currentTeam || '').toLowerCase());
      const sub = sid.isSub || /^yes$/i.test(String(s.sub || ''));
      const row = {
        id: player.userId || player.id || '',
        ids: [player.userId, player.id, player.playerId].filter(Boolean),
        name: formatPlayerName(player.name || player.displayName || player.userId),
        team: teamName,
        teamKey: teamName.toLowerCase(),
        seasonId: sid.id,
        seasonLabel: seasonLabel(sid.id),
        seasonKey: seasonSortKey(sid.id),
        seasonCount: 1,
        sub,
        hasHitTypes: 'doubles' in s && hasCompleteHitTypes(sid.id, teamName),
        acesBPI: sub ? null : numOrNull(s.acesBPI),   // subs get no acesBPI
        bwar: numOrNull(s.bwar ?? s.bwarSimp),   // full bWAR where written, else simplified
        teamGames: 0
      };
      for (const f of BATTING_COUNT_FIELDS) row[f] = Number(s[f]) || 0;
      rows.push(row);
    }
  }
  return rows;
}

const line = (r) => battingLine(r);
const avg = (v) => (v === null || v === undefined ? '-' : fmtAvg(v));
const allHitTypes = (rows) => rows.length > 0 && rows.every(r => r.hasHitTypes);
const anyHitTypes = (rows) => rows.some(r => r.hasHitTypes);
const hasAdjusted = (rows) => rows.some(r => r.xH > 0);
const plus = (v) => (v === null || v === undefined ? '-' : String(Math.round(v)));
// + stats on sub-only rows show a dash: one sub game is too few to read. Sub
// games still count in the league rates and in combined (career) rows.
const notSub = (fn) => (r) => (r.sub ? null : fn(r));
// Team-seasons without complete hit types (season-ids.js) show a dash, not a misleading 0 or SLG.
const ht = (fn) => (r) => (r.hasHitTypes ? fn(r) : null);

/**
 * @param {object} [o]
 * @param {string} [o.id='']     URL prefix (two tables on one page need different ones)
 * @param {string} [o.hitTypes='all'] 'some' shows 2B/3B/HR/RBI/SLG/OPS when any row has them
 * @param {string} [o.sort]     default sort for every preset, e.g. '-season' (player pages)
 * @param {string[]} [o.lead=[]] column keys to put first (the first one is the sticky column)
 * @param {string[]} [o.omit=[]] column keys to leave out of every preset (e.g. 'team')
 */
export function battingTableConfig({ id = '', omit = [], lead = [], sort = null, hitTypes = 'all' } = {}) {
  // hitTypes 'all': 2B/3B/HR/RBI/SLG/OPS show only when every row has them (league tables);
  // 'some': when any row does, with a dash on older seasons (player pages).
  const showHit = hitTypes === 'some' ? anyHitTypes : allHitTypes;
  const drop = new Set(omit);
  // lead: keys moved to the front of every preset (player pages: ['season', 'team']).
  const arrange = (keys) => [...lead.filter(k => keys.includes(k)), ...keys.filter(k => !lead.includes(k))].filter(k => !drop.has(k));
  const presets = [
    { key: 'standard', label: 'Standard', sort: '-H', card: ['G', 'H', 'BA', 'OBP'],
      columns: ['name', 'team', 'season', 'G', 'AB', 'H', 'R', 'BB', 'BA', 'OBP', 'BPI', 'bWAR', 'sub'] },
    { key: 'advanced', label: 'Advanced', sort: '-OBP', card: ['BA', 'OBP', 'RPA', 'BPI'],
      columns: ['name', 'team', 'season', 'PA', 'BA', 'OBP', 'SLG', 'OPS', 'RPA', 'BAp', 'RPAp', 'OPSp', 'BPI', 'bWAR'] },
    { key: 'counting', label: 'Counting', sort: '-H', card: ['G', 'H', 'R', 'BB'],
      columns: ['name', 'team', 'season', 'G', 'PA', 'AB', 'H', '2B', '3B', 'HR', 'R', 'RBI', 'BB'] }
  ].map(p => ({ ...p, sort: sort || p.sort, columns: arrange(p.columns) }));

  return {
    id,
    cardSub: drop.has('team') || lead[0] === 'team' ? 'season' : 'team',
    columns: [
      playerColumn(),
      teamColumn(),
      seasonColumn(),
      { key: 'G', label: 'G', title: 'Games', type: 'count', value: r => r.games, perGame: false },
      { key: 'PA', label: 'PA', title: 'Plate appearances (AB + BB)', type: 'count', value: r => r.atBats + r.walks },
      { key: 'AB', label: 'AB', type: 'count', value: r => r.atBats },
      { key: 'H', label: 'H', title: 'Hits', type: 'count', value: r => r.hits },
      { key: '2B', label: '2B', title: 'Doubles', type: 'count', value: ht(r => r.doubles), when: showHit },
      { key: '3B', label: '3B', title: 'Triples', type: 'count', value: ht(r => r.triples), when: showHit },
      { key: 'HR', label: 'HR', title: 'Home runs', type: 'count', value: ht(r => r.homeRuns), when: showHit },
      { key: 'R', label: 'R', title: 'Runs', type: 'count', value: r => r.runs },
      { key: 'RBI', label: 'RBI', type: 'count', value: ht(r => r.rbi), when: showHit },
      { key: 'BB', label: 'BB', title: 'Walks', type: 'count', value: r => r.walks },
      { key: 'BA', label: 'BA', type: 'rate', value: r => (r.atBats ? line(r).avg : null), format: avg },
      { key: 'OBP', label: 'OBP', type: 'rate', value: r => (r.atBats + r.walks ? line(r).obp : null), format: avg },
      { key: 'SLG', label: 'SLG', title: 'Slugging (2026 Fall on)', type: 'rate', value: ht(r => (r.atBats ? line(r).slg : null)), format: avg, when: showHit },
      { key: 'OPS', label: 'OPS', title: 'OBP + SLG (2026 Fall on)', type: 'rate', value: ht(r => (r.atBats ? line(r).ops : null)), format: avg, when: showHit },
      { key: 'RPA', label: 'R/PA', title: 'Runs per plate appearance', type: 'rate', value: r => (r.atBats + r.walks ? line(r).runsPerPA : null), format: avg },
      { key: 'BAp', label: 'BA+', title: 'Batting average against the league that season (100 = league average)', type: 'rate',
        value: notSub(r => plusStats(r).baPlus), format: plus, when: hasAdjusted },
      { key: 'RPAp', label: 'R/PA+', title: 'Runs per PA against the league that season (100 = league average)', type: 'rate',
        value: notSub(r => plusStats(r).rpaPlus), format: plus, when: hasAdjusted },
      { key: 'OPSp', label: 'OPS+', title: 'OPS against the league that season (100 = league average; 2026 Fall on)', type: 'rate',
        value: notSub(ht(r => plusStats(r).opsPlus)), format: plus, when: (rows) => showHit(rows) && hasAdjusted(rows) },
      { key: 'BPI', label: 'AcesBPI', type: 'rate', qualifiedOnly: false, value: r => r.acesBPI, format: v => fmtRate(v) },
      { key: 'bWAR', label: 'bWAR', type: 'rate', qualifiedOnly: false, value: r => r.bwar, format: v => fmtRate(v) },
      { key: 'sub', label: 'Sub', type: 'text', shade: false, value: r => (r.sub ? 'Yes' : ''), format: v => v || '' }
    ],
    presets,
    games: r => r.games,
    qualifier: (state) => state.combine
      ? { label: `min ${QUALIFIERS.CAREER_MIN_PA} PA combined`, test: r => r.atBats + r.walks >= QUALIFIERS.CAREER_MIN_PA }
      : { label: qualifierLabel('batting').replace(/^Min/, 'min'), test: r => r.teamGames > 0 && isQualifiedBatter(r, r.teamGames) },
    combine: {
      label: 'Combine seasons',
      key: r => r.id || r.name,
      merge: (group) => {
        const bwars = group.map(r => r.bwar).filter(v => v !== null);
        return {
          ...group[0],
          ...sumFields(group, BATTING_COUNT_FIELDS),
          ...sumFields(group, ADJUSTED_FIELDS),
          ...combinedTeam(group),        // from regular (non-sub) rows
          ...combinedSeason(group),
          sub: group.every(r => r.sub),
          hasHitTypes: group.every(r => r.hasHitTypes),
          acesBPI: null,                 // a one-season score; it doesn't add up
          bwar: bwars.length ? bwars.reduce((a, b) => a + b, 0) : null,
          teamGames: sumFields(group, ['teamGames']).teamGames
        };
      }
    }
  };
}
