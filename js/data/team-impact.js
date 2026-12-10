// js/data/team-impact.js
// Who played in which game for one team-season, from the per-player game docs
// (playerStats/{statId}/games), and the team's record with and without each
// player. Used by team.html (Impact tab) and player.html (Splits tab).
//
//   const impact = await loadTeamImpact(players, '2026-fall', 'Teal', seasonGames);
//   impact.rows: [{ key, id, name, with: line, without: line }]
//   impact.games: games counted, each with present (Set of stat IDs) and
//                 lines (Map stat ID -> that player's batting line that game);
//   line: { g, w, l, t, rf, ra }
//
// Only games with stats entered for the team count (at least one of its
// rostered players has a game doc for it): a game nobody entered stats for
// says nothing about who played. Forfeits are left out. Game-level stats
// start in 2025 (IMPACT_FROM).

import { db, collection, getDocs, query, where } from '../core/firebase.js';
import { seasonsObjectToArray } from './player-stats.js';
import { statIdOf } from '../domain/player-id.js';
import { parseStatSeasonId, seasonSortKey } from '../domain/season-ids.js';
import { normalizeGames, isDecided } from '../domain/standings.js';
import { toDateKey } from '../domain/dates.js';
import { formatPlayerName } from '../ui/format.js';

export const IMPACT_FROM = '2025-summer';

const lower = (s) => String(s || '').toLowerCase().trim();
const cache = new Map();

export const hasImpactData = (sid) => seasonSortKey(sid) >= seasonSortKey(IMPACT_FROM);

/** Rostered (non-sub) players of a team in a season: [{ key (stat ID), id, name }]. */
export function teamSeasonPlayers(players, sid, team) {
  const t = lower(team);
  const out = new Map();
  for (const p of players || []) {
    if (p.migrated) continue;
    const on = seasonsObjectToArray(p).some((s) => {
      const parsed = parseStatSeasonId(s.seasonId);
      return parsed.id === sid && !parsed.isSub && !/^yes$/i.test(String(s.sub || '')) && lower(s.team) === t;
    });
    const key = statIdOf(p);
    if (on && key && !out.has(key)) out.set(key, { key, id: p.id, name: formatPlayerName(p.name || p.displayName || p.id) });
  }
  return [...out.values()];
}

const blankLine = () => ({ g: 0, w: 0, l: 0, t: 0, rf: 0, ra: 0 });

function addGame(line, g) {
  line.g++;
  if (g.result === 'tie') line.t++;
  else if (g.won) line.w++;
  else line.l++;
  line.rf += g.rf;
  line.ra += g.ra;
}

/** Win % with ties as half a win; null with no games. */
export const linePct = (l) => (l.g ? (l.w + l.t / 2) / l.g : null);
export const lineDiffPerGame = (l) => (l.g ? (l.rf - l.ra) / l.g : null);

/**
 * @param {object[]} players  aggregatedPlayerStats docs (the whole league is fine)
 * @param {string} sid        base season, '2026-fall'
 * @param {string} team       team name
 * @param {object[]} rawGames the season's game docs (raw or normalized)
 */
export async function loadTeamImpact(players, sid, team, rawGames) {
  const t = lower(team);
  const ck = `${sid}|${t}`;
  if (cache.has(ck)) return cache.get(ck);

  const roster = teamSeasonPlayers(players, sid, team);
  // The team's decided, scored games, keyed by doc ID and by date + opponent + side.
  const games = normalizeGames(rawGames)
    .filter((g) => (lower(g.home) === t || lower(g.away) === t) && isDecided(g) && !g.forfeit && g.hasScores)
    .map((g) => {
      const isHome = lower(g.home) === t;
      return {
        id: g.id, dateKey: g.dateKey, type: g.type, result: g.result, isHome,
        opponent: isHome ? g.away : g.home,
        won: g.result === (isHome ? 'home' : 'away'),
        rf: isHome ? g.homeScore : g.awayScore,
        ra: isHome ? g.awayScore : g.homeScore,
        present: new Set(),
        lines: new Map()
      };
    });
  const byId = new Map(games.map((g) => [g.id, g]));
  const byDate = new Map();
  for (const g of games) {
    const k = `${g.dateKey}|${lower(g.opponent)}`;
    byDate.set(k, byDate.has(k) ? null : g);                      // null: a doubleheader, needs the side
    byDate.set(`${k}|${g.isHome}`, byDate.has(`${k}|${g.isHome}`) ? null : g);
  }
  const match = (d) => {
    for (const id of [d.gameId, d.gameDocId, d.id]) {
      if (!id) continue;
      const s = String(id);
      const hit = byId.get(s) || byId.get(s.replace(`${sid}_`, ''));
      if (hit) return hit;
    }
    const day = toDateKey(d.gameDate) || d.gameDateFormatted;
    if (!day) return null;
    const k = `${day}|${lower(d.opponent)}`;
    return (typeof d.isHome === 'boolean' ? byDate.get(`${k}|${d.isHome}`) : null) || byDate.get(k) || null;
  };

  await Promise.all(roster.map(async (p) => {
    try {
      const snap = await getDocs(query(collection(db, 'playerStats', p.key, 'games'), where('seasonId', '==', sid)));
      snap.docs.forEach((doc) => {
        const d = { id: doc.id, ...doc.data() };
        if (d.isSub || (d.teamId && lower(d.teamId) !== t)) return;
        const g = match(d);
        if (!g) return;
        g.present.add(p.key);
        const n = (k) => Number(d[k]) || 0;
        g.lines.set(p.key, { atBats: n('atBats'), hits: n('hits'), runs: n('runs'), walks: n('walks'),
          doubles: n('doubles'), triples: n('triples'), homeRuns: n('homeRuns'), rbi: n('rbi') });
      });
    } catch (err) {
      console.warn(`[impact] game stats for ${p.key} unavailable`, err);
    }
  }));

  const counted = games.filter((g) => g.present.size > 0);
  const rows = roster.map((p) => {
    const line = { with: blankLine(), without: blankLine() };
    counted.forEach((g) => addGame(g.present.has(p.key) ? line.with : line.without, g));
    return { ...p, ...line };
  }).filter((r) => r.with.g > 0);

  const out = { sid, team, games: counted, rows, skipped: games.length - counted.length };
  cache.set(ck, out);
  return out;
}
