// js/data/sim.js
// Aces Sim data: the draft pool for a season (season rosters + that season's
// stats + the admin's saved ratings) and saving those ratings.
//
//   simRatings/{seasonId}
//     { seasonId, players: { [statId]: { range?, arm?, pitch?, contact?, power?, speed? } },
//       updatedAt, updatedBy }
//   Admin-set range/arm/pitch always; contact/power/speed only when the
//   admin overrode the computed value. Everything else is worked out from
//   the stats each time (js/domain/sim-ratings.js), so new games played
//   update the ratings on their own.

import { db, collection, getDocs, doc, getDoc, setDoc, serverTimestamp } from '../core/firebase.js';
import { getDisplaySeasonId, isSeasonId, seasonSortKey } from '../core/config.js';
import { buildPool, buildSofaKings, seasonLine, BOSS } from '../domain/sim-ratings.js';
import { statIdOf } from '../domain/player-id.js';
import { teamCatalog, buildSeasonTeam, seasonLeague } from '../domain/sim-teams.js';
import { getSeasonGames } from './games.js';

const seasonOfRosterDoc = (id) => {
  const parts = String(id).split('-');
  return parts.length >= 3 ? `${parts[0]}-${parts[1]}` : '';
};

/** Every roster doc, grouped by season: Map(seasonId -> [{ id, data }]). */
async function rostersBySeason() {
  const snap = await getDocs(collection(db, 'rosters'));
  const out = new Map();
  snap.docs.forEach((d) => {
    const sid = seasonOfRosterDoc(d.id);
    if (!isSeasonId(sid)) return;
    if (!out.has(sid)) out.set(sid, []);
    out.get(sid).push({ id: d.id, data: d.data() });
  });
  return out;
}

/**
 * Seasons that have rosters, newest first, and the one to use by default:
 * the display season if it has rosters, else the newest season that does.
 */
export async function simSeasons(rosters = null) {
  const by = rosters || await rostersBySeason();
  const ids = [...by.keys()].sort((a, b) => seasonSortKey(b) - seasonSortKey(a));
  let preferred = null;
  try { preferred = await getDisplaySeasonId(); } catch { /* none */ }
  const current = preferred && by.has(preferred) ? preferred : ids[0] || null;
  return { ids, current };
}

/**
 * The draft pool for a season.
 * @param {string} [seasonId]  defaults to simSeasons().current
 * @returns {Promise<{ seasonId, seasons: string[], players, league, savedAt }>}
 */
export async function loadSimPool(seasonId) {
  const rosters = await rostersBySeason();
  const { ids, current } = await simSeasons(rosters);
  const sid = seasonId && rosters.has(seasonId) ? seasonId : current;
  if (!sid) return { seasonId: null, seasons: ids, players: [], league: null, savedAt: null };

  const roster = [];
  for (const r of rosters.get(sid)) {
    const teamName = r.data.teamName || r.id.slice(sid.length + 1);
    for (const p of r.data.players || []) {
      if (!p?.name) continue;
      roster.push({ id: p.id || p.playerId || '', name: p.name, team: teamName, position: p.position || '-', bats: p.bats || '', number: p.number ?? '' });
    }
  }

  const [statSnap, savedSnap] = await Promise.all([
    getDocs(collection(db, 'aggregatedPlayerStats')),
    getDoc(doc(db, 'simRatings', sid)).catch(() => null)
  ]);
  const statDocs = statSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const saved = savedSnap?.exists() ? savedSnap.data() : {};
  const { players, league } = buildPool({ roster, statDocs, seasonId: sid, saved: saved.players || {} });
  const bats = new Map(roster.map((r) => [r.id, r.bats]));
  const numbers = new Map(roster.map((r) => [r.id, r.number]));   // jersey numbers (the arcade puts them on backs)
  players.forEach((p) => { p.bats = normBats(bats.get(p.id)); p.number = numbers.get(p.id) ?? ''; });

  // The Sofa Kings, from the model player's line (rostered this season or not).
  let model = players.find((p) => p.id === BOSS.model);
  if (!model) {
    const doc = statDocs.find((d) => d.migrated !== true && statIdOf(d) === BOSS.model);
    model = doc ? { line: seasonLine(doc, sid), ratings: saved.players?.[BOSS.model] || {} } : null;
  }
  const boss = buildSofaKings(players, league, model);
  const bossAt = (share) => buildSofaKings(players, league, model, { share });   // Career Mode: 75%

  // Full teams: every season's teams, built on demand.
  const rosterEntries = {};
  for (const [season, docs] of rosters) {
    rosterEntries[season] = [];
    for (const r of docs) {
      const teamName = r.data.teamName || r.id.slice(season.length + 1);
      for (const p of r.data.players || []) {
        if (p?.name) rosterEntries[season].push({ id: p.id || p.playerId || '', name: p.name, team: teamName, position: p.position || '-', bats: normBats(p.bats), number: p.number ?? '' });
      }
    }
  }
  const teams = teamCatalog(statDocs, rosterEntries);
  const buildTeam = (entry) => buildSeasonTeam({ entry, statDocs, rosterEntries, current: players, currentSeason: sid });

  const savedAt = saved.updatedAt?.toDate ? saved.updatedAt.toDate() : null;
  // Summer-format games play to the latest summer's league numbers (fewer
  // hits, fewer extra-base hits, more of them doubles), not the fall's.
  const summerId = ids.filter((id) => /summer/i.test(id)).sort((a, b) => seasonSortKey(b) - seasonSortKey(a))[0];
  const summerLeague = summerId ? seasonLeague(statDocs, summerId) : null;
  return { seasonId: sid, seasons: ids, players, league, summerLeague, boss, bossAt, teams, buildTeam, savedAt, savedBy: saved.updatedBy || '' };
}

const normBats = (v) => {
  const s = String(v || '').trim().toUpperCase();
  return s.startsWith('L') ? 'L' : s.startsWith('R') ? 'R' : s.startsWith('S') ? 'S' : '';
};

/** Replace the saved ratings for a season. players: { [id]: { ... } } */
export async function saveSimRatings(seasonId, players, who = '') {
  await setDoc(doc(db, 'simRatings', seasonId), {
    seasonId,
    players,
    updatedAt: serverTimestamp(),
    updatedBy: who
  });
}

/**
 * A season's regular-season schedule, oldest first, for Season mode.
 * @returns {Promise<{ id, at, time, home, away, homeScore, awayScore, done, forfeit }[]>}
 *   home/away are lowercase team names; at is ms since epoch.
 */
export async function loadSimSchedule(seasonId) {
  const games = await getSeasonGames(seasonId);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return games
    .filter((g) => /^regular$/i.test(String(g.gameType || g.game_type || 'regular')))
    .map((g) => {
      const at = g.date?.seconds ? g.date.seconds * 1000 : Date.parse(g.date) || 0;
      const homeScore = num(g.homeScore);
      const awayScore = num(g.awayScore);
      return {
        id: g.id,
        at,
        time: g.time || '',
        home: String(g.homeTeam || g.homeTeamName || '').toLowerCase(),
        away: String(g.awayTeam || g.awayTeamName || '').toLowerCase(),
        homeScore,
        awayScore,
        done: g.status === 'completed' && homeScore !== null && awayScore !== null,
        forfeit: !!g.forfeit
      };
    })
    .filter((g) => g.home && g.away)
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}
