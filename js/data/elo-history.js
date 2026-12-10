// js/data/elo-history.js
// Every season's games, run through js/domain/elo.js once per page.
//
//   const elo = await loadElo();                       // power-rankings.html
//   const ranks = await powerRanks('2026-fall');       // standings: Map(team key -> { rank, rating, change })
//
// powerRanks keeps its answer in localStorage for a few hours (one small
// entry per season), so the standings page doesn't re-read every season's
// games on each visit. Storage is a convenience only: any failure reads fresh.

import { getSeasons } from '../core/config.js';
import { getSeasonGames } from './games.js';
import { runElo, seasonWeeks } from '../domain/elo.js';

const STORE_KEY = 'aces.powerRanks.v4';   // v4: guest teams (Kings, Sofa Kings) rated but not listed
const STORE_HOURS = 6;

let eloPromise = null;

export function loadElo() {
  eloPromise ??= (async () => {
    const seasons = await getSeasons();
    const all = await Promise.all(seasons.map((s) => getSeasonGames(s.id)
      .then((games) => ({ seasonId: s.id, games }))
      .catch((err) => { console.warn(`[elo] games for ${s.id} unavailable`, err); return { seasonId: s.id, games: [] }; })));
    return runElo(all);
  })().catch((err) => { eloPromise = null; throw err; });
  return eloPromise;
}

function readStore(seasonId) {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    const e = all[seasonId];
    if (!e || Date.now() - e.at > STORE_HOURS * 3600 * 1000) return null;
    return new Map(Object.entries(e.ranks));
  } catch { return null; }
}

function writeStore(seasonId, ranks) {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    all[seasonId] = { at: Date.now(), ranks: Object.fromEntries(ranks) };
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch { /* storage unavailable */ }
}

/** The latest power ranking for a season: Map(team key -> { rank, rating, change, move }). */
export async function powerRanks(seasonId, { fresh = false } = {}) {
  if (!fresh) {
    const stored = readStore(seasonId);
    if (stored) return stored;
  }
  const weeks = seasonWeeks(await loadElo(), seasonId);
  const last = weeks[weeks.length - 1];
  const prev = weeks[weeks.length - 2];
  const out = new Map();
  if (last) {
    for (const [t, rating] of last.ratings) {
      const rank = last.ranks.get(t);
      out.set(t, { rank, rating: Math.round(rating), change: Math.round(last.change.get(t) || 0), move: prev?.ranks.has(t) ? prev.ranks.get(t) - rank : 0 });
    }
  }
  writeStore(seasonId, out);
  return out;
}
