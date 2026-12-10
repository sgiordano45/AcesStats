// js/domain/elo.js
// Team Elo ratings across every season, for power-rankings.html and the
// Power column on the standings. Pure: games in, ratings out.
//
//   const elo = runElo([{ seasonId: '2025-fall', games }, ...]);   // any order
//   elo.games       every rated game, oldest first:
//                   { seasonId, id, dateKey, home, away, homeScore, awayScore,
//                     type, homeBefore, awayBefore, homeAfter, awayAfter, homeChance }
//   elo.starts      Map(seasonId -> Map(team key -> rating at the season's start))
//   elo.current     Map(team key -> latest rating)
//   elo.names       Map(team key -> display name)
//
// How it works (FiveThirtyEight-style):
//   Every team starts at 1500. After each game the winner takes points from
//   the loser: K x margin multiplier x (result - expected result). Beating a
//   stronger team, or winning big, moves the ratings more. The home team gets
//   a small edge in the expected result. A tie scores 0.5 each.
//   Between seasons, each rating is pulled 40% of the way back to 1500, since
//   rosters change through the drafts. A team new to the league starts at 1500.
//   Regular-season and playoff games count; forfeits and unscored games don't.
//   Games against a guest team (HIDDEN_TEAMS: the old Kings, as teams.html and
//   the standings leave out) count, but the guest team itself is never listed:
//   seasonWeeks and seasonPeaks rank and return Aces teams only.

import { normalizeGames, isDecided } from './standings.js';
import { seasonSortKey } from './season-ids.js';
import { timeSortValue } from './dates.js';

export const ELO = Object.freeze({
  START: 1500,
  K: 20,
  HOME: 25,          // rating points added to the home team's side of the expectation
  CARRY: 0.6,        // share of a team's distance from 1500 kept into the next season
  MOV: true          // margin-of-victory multiplier
});

export const HIDDEN_TEAMS = new Set(['kings', 'sofa kings', 'sofa_kings']);   // the guest team's name varies by season
const shown = (map) => new Map([...map].filter(([t]) => !HIDDEN_TEAMS.has(t)));

const key = (team) => String(team || '').toLowerCase().trim();

/** Chance the home team wins (ties count half). */
export function homeChance(homeRating, awayRating, home = ELO.HOME) {
  return 1 / (1 + 10 ** ((awayRating - (homeRating + home)) / 400));
}

/** FiveThirtyEight's margin multiplier: bigger wins count more, less so for favorites. */
export function marginMultiplier(margin, winnerEdge) {
  return Math.log(Math.abs(margin) + 1) * (2.2 / (winnerEdge * 0.001 + 2.2));
}

const rateable = (g) => isDecided(g) && g.hasScores && !g.forfeit && g.result
  && g.home && g.away && g.home !== 'TBD' && g.away !== 'TBD';

export function runElo(seasons = [], opts = {}) {
  const o = { ...ELO, ...opts };
  const ordered = [...seasons].sort((a, b) => seasonSortKey(a.seasonId) - seasonSortKey(b.seasonId));
  const rating = new Map();
  const names = new Map();
  const starts = new Map();
  const games = [];

  for (const { seasonId, games: raw } of ordered) {
    // Pull every known team partway back to 1500.
    for (const [t, r] of rating) rating.set(t, o.START + o.CARRY * (r - o.START));
    const list = normalizeGames(raw).filter(rateable)
      .sort((a, b) => (a.dateKey || '').localeCompare(b.dateKey || '') || timeSortValue(a.time) - timeSortValue(b.time));
    const start = new Map();
    for (const g of list) for (const t of [g.home, g.away]) {
      const k = key(t);
      if (!rating.has(k)) rating.set(k, o.START);
      if (!start.has(k)) start.set(k, rating.get(k));
      names.set(k, t);
    }
    starts.set(seasonId, start);

    for (const g of list) {
      const h = key(g.home), a = key(g.away);
      const rh = rating.get(h), ra = rating.get(a);
      const exp = homeChance(rh, ra, o.HOME);
      const score = g.result === 'home' ? 1 : g.result === 'away' ? 0 : 0.5;
      let mult = 1;
      if (o.MOV && score !== 0.5) {
        const margin = g.homeScore - g.awayScore;
        const edge = score === 1 ? (rh + o.HOME) - ra : ra - (rh + o.HOME);
        mult = marginMultiplier(margin, edge);
      }
      const delta = o.K * mult * (score - exp);
      rating.set(h, rh + delta);
      rating.set(a, ra - delta);
      games.push({
        seasonId, id: g.id, dateKey: g.dateKey, home: g.home, away: g.away, homeKey: h, awayKey: a,
        homeScore: g.homeScore, awayScore: g.awayScore, result: g.result, type: g.type,
        homeBefore: rh, awayBefore: ra, homeAfter: rh + delta, awayAfter: ra - delta, homeChance: exp
      });
    }
  }
  return { games, starts, current: new Map(rating), names };
}

/** Monday of the week a 'YYYY-MM-DD' falls in, as 'YYYY-MM-DD'. */
export function weekOf(dateKey) {
  const [y, m, d] = String(dateKey || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/**
 * One season week by week: [{ week (Monday), label, endKey, ratings: Map(team -> rating),
 * ranks: Map(team -> rank), change: Map(team -> rating change that week), games: [...] }].
 * Ratings after the week's games; teams in the season only.
 */
export function seasonWeeks(elo, seasonId) {
  const start = elo.starts.get(seasonId);
  if (!start) return [];
  const games = elo.games.filter((g) => g.seasonId === seasonId);
  const now = new Map(start);
  const weeks = [];
  let cur = null;
  for (const g of games) {
    const w = weekOf(g.dateKey);
    if (!cur || cur.week !== w) {
      if (cur) weeks.push(close(cur));
      cur = { week: w, before: new Map(now), games: [] };
    }
    now.set(g.homeKey, g.homeAfter);
    now.set(g.awayKey, g.awayAfter);
    cur.games.push(g);
    cur.after = new Map(now);
    cur.endKey = g.dateKey;
  }
  if (cur) weeks.push(close(cur));
  weeks.forEach((w, i) => { w.label = `Week ${i + 1}`; });
  return weeks;

  function close(w) {
    const after = shown(w.after);
    const ranks = new Map([...after].sort((a, b) => b[1] - a[1]).map(([t], i) => [t, i + 1]));
    const change = new Map([...after].map(([t, r]) => [t, r - (w.before.get(t) ?? r)]));
    return { week: w.week, endKey: w.endKey, ratings: after, ranks, change, games: w.games };
  }
}

/** Highest rating each team reached after a game in each season: [{ seasonId, team, start, peak, end, games }]. */
export function seasonPeaks(elo) {
  const out = new Map();
  for (const [sid, start] of elo.starts) for (const [t, r] of start) out.set(`${sid}|${t}`, { seasonId: sid, team: t, start: r, peak: -Infinity, end: r, games: 0 });
  for (const g of elo.games) {
    for (const [t, r] of [[g.homeKey, g.homeAfter], [g.awayKey, g.awayAfter]]) {
      const e = out.get(`${g.seasonId}|${t}`);
      if (!e) continue;
      e.peak = Math.max(e.peak, r);
      e.end = r;
      e.games++;
    }
  }
  return [...out.values()].filter((e) => e.games > 0 && !HIDDEN_TEAMS.has(e.team));
}
