// js/data/game-records.js
// Single-game records for leaders.html?view=records.
//
//   const lines = await loadPlayerGameLines(players);  // every player's game docs, 2025 on
//   const teamGames = (await loadElo()).games;         // every scored game, all seasons
//   playerRecords(lines) / teamRecords(teamGames) -> [{ title, icon, note, entries: [{ value, ... }] }]
//
// Player lines come from playerStats/{statId}/games (game-level stats start in
// 2025), one read per player who played from then on. Team records use every
// scored game in every season (forfeits left out).

import { db, collection, getDocs } from '../core/firebase.js';
import { seasonsObjectToArray } from './player-stats.js';
import { statIdOf } from '../domain/player-id.js';
import { parseStatSeasonId, seasonSortKey, hasCompleteHitTypes } from '../domain/season-ids.js';
import { toDateKey } from '../domain/dates.js';
import { formatPlayerName } from '../ui/format.js';
import { HIDDEN_TEAMS } from '../domain/elo.js';

export const GAME_RECORDS_FROM = '2025-summer';

let linesPromise = null;

export function loadPlayerGameLines(players) {
  linesPromise ??= (async () => {
    const from = seasonSortKey(GAME_RECORDS_FROM);
    const people = new Map();
    for (const p of players || []) {
      if (p.migrated) continue;
      if (!seasonsObjectToArray(p).some((s) => seasonSortKey(parseStatSeasonId(s.seasonId).id) >= from)) continue;
      const key = statIdOf(p);
      if (key && !people.has(key)) people.set(key, { key, id: p.id, name: formatPlayerName(p.name || p.displayName || p.id) });
    }
    const lists = await Promise.all([...people.values()].map(async (p) => {
      try {
        const snap = await getDocs(collection(db, 'playerStats', p.key, 'games'));
        return snap.docs.map((d) => {
          const v = d.data();
          const seasonId = parseStatSeasonId(v.seasonId).id;
          const team = String(v.teamId || '');
          const n = (k) => Number(v[k]) || 0;
          return {
            id: p.id, name: p.name, seasonId, team, opponent: String(v.opponent || ''),
            dateKey: toDateKey(v.gameDate) || v.gameDateFormatted || '',
            isHome: typeof v.isHome === 'boolean' ? v.isHome : null, isSub: !!v.isSub, isPlayoff: !!v.isPlayoff,
            atBats: n('atBats'), hits: n('hits'), runs: n('runs'), walks: n('walks'), rbi: n('rbi'),
            doubles: n('doubles'), triples: n('triples'), homeRuns: n('homeRuns'),
            hasHitTypes: !!seasonId && hasCompleteHitTypes(seasonId, team)
          };
        }).filter((l) => l.seasonId && seasonSortKey(l.seasonId) >= from);
      } catch (err) {
        console.warn(`[records] game stats for ${p.key} unavailable`, err);
        return [];
      }
    }));
    return lists.flat();
  })().catch((err) => { linesPromise = null; throw err; });
  return linesPromise;
}

/** Top entries by value, ties sharing a rank; keeps every entry tied with the last one shown. */
export function topEntries(list, value, { limit = 10, ascending = false } = {}) {
  const sorted = list.map((x) => ({ ...x, value: value(x) }))
    .filter((x) => typeof x.value === 'number' && Number.isFinite(x.value) && (ascending || x.value > 0))
    .sort((a, b) => (ascending ? a.value - b.value : b.value - a.value) || String(b.dateKey).localeCompare(String(a.dateKey)));
  let rank = 0;
  sorted.forEach((x, i) => { if (i === 0 || x.value !== sorted[i - 1].value) rank = i + 1; x.rank = rank; });
  const cut = sorted.length > limit ? sorted[limit - 1].value : null;
  const shown = cut === null ? sorted : sorted.filter((x, i) => i < limit || x.value === cut);
  // A long tie at the cut is summed up, not listed.
  if (shown.length > limit + 3) {
    const extra = shown.length - limit;
    return { entries: shown.slice(0, limit), moreTied: extra };
  }
  return { entries: shown, moreTied: 0 };
}

const tb = (l) => l.hits + l.doubles + 2 * l.triples + 3 * l.homeRuns;

export function playerRecords(lines) {
  const typed = lines.filter((l) => l.hasHitTypes);
  return [
    { title: 'Hits', icon: 'target', ...topEntries(lines, (l) => l.hits) },
    { title: 'Runs', icon: 'activity', ...topEntries(lines, (l) => l.runs) },
    { title: 'Walks', icon: 'user-check', ...topEntries(lines, (l) => l.walks) },
    { title: 'Home runs', icon: 'flame', ...topEntries(typed, (l) => l.homeRuns), note: 'games with full hit types' },
    { title: 'Doubles', icon: 'hash', ...topEntries(typed, (l) => l.doubles), note: 'games with full hit types' },
    { title: 'RBI', icon: 'handshake', ...topEntries(typed, (l) => l.rbi), note: 'games with full hit types' },
    { title: 'Total bases', icon: 'zap', ...topEntries(typed, tb), note: 'games with full hit types' },
    { title: 'Perfect at the plate', icon: 'star', ...topEntries(lines.filter((l) => l.atBats > 0 && l.hits === l.atBats), (l) => l.hits), note: 'most hits without an out' }
  ];
}

export function teamRecords(games) {
  const sides = games.flatMap((g) => [
    { ...g, team: g.home, teamKey: g.homeKey, opp: g.away, oppKey: g.awayKey, rf: g.homeScore, ra: g.awayScore, won: g.result === 'home' },
    { ...g, team: g.away, teamKey: g.awayKey, opp: g.home, oppKey: g.homeKey, rf: g.awayScore, ra: g.homeScore, won: g.result === 'away' }
  ]).filter((s) => !HIDDEN_TEAMS.has(s.teamKey));   // games against a guest team count; the guest team isn't listed
  const wins = sides.filter((s) => s.won);
  return [
    { title: 'Most runs by a team', icon: 'activity', ...topEntries(sides, (s) => s.rf) },
    { title: 'Biggest wins', icon: 'trending-up', ...topEntries(wins, (s) => s.rf - s.ra), note: 'run margin' },
    { title: 'Most combined runs', icon: 'flame', ...topEntries(games.filter((g) => !HIDDEN_TEAMS.has(g.homeKey) && !HIDDEN_TEAMS.has(g.awayKey)).map((g) => ({ ...g, team: g.home, teamKey: g.homeKey, opp: g.away, oppKey: g.awayKey, rf: g.homeScore, ra: g.awayScore, both: true })), (g) => g.homeScore + g.awayScore) },
    { title: 'Most runs in a loss', icon: 'trending-down', ...topEntries(sides.filter((s) => !s.won && s.result !== 'tie'), (s) => s.rf) },
    { title: 'Fewest runs scored in a win', icon: 'shield', ...topEntries(wins, (s) => s.rf, { ascending: true }) }
  ];
}
