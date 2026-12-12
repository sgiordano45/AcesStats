// js/features/arcade/season.js
// Backyard Aces Arcade: Season mode. Your team through its season's real
// schedule: you play (or sim) your games in the arcade, the computer sims
// everyone else's as the calendar moves, and the standings use the league's
// own tiebreakers (js/domain/standings.js). At the end, the final standings
// seed a Tournament run (js/features/arcade/tournament.js).
//
// A season (plain JSON, saved on the account; see js/data/arcade.js):
//   { v, seasonId, format: 'fall'|'summer', team: key, source: 'schedule'|'generated',
//     games: [{ id, date 'YYYY-MM-DD', time, home: key, away: key, hs, as, played: 'arcade'|'sim'|null }],
//     real: { w, l, t } | null,     // the team's real record that season, to compare
//     settings, startedAt, done, closed }

import { computeStandings } from '../../domain/standings.js';

const keyName = (key) => String(key).split('|').slice(1).join('|');
const nameOf = (key) => keyName(key).replace(/\b\w/g, (c) => c.toUpperCase());
const isPlayed = (g) => g.hs !== null && g.hs !== undefined && g.as !== null && g.as !== undefined;
const byDate = (a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || '');

/**
 * A new season.
 * @param {object} o
 * @param {{ id, date, time, home, away }[]} o.schedule  every regular-season game (team keys)
 */
export function newSeason({ seasonId, format, team, schedule, source, real = null, settings }) {
  const games = schedule.map((g) => ({ id: g.id, date: g.date || '', time: g.time || '', home: g.home, away: g.away, hs: null, as: null, played: null }))
    .sort(byDate);
  return { v: 1, seasonId, format, team, source, games, real, settings: { ...settings }, startedAt: Date.now(), done: false, closed: false };
}

/**
 * A schedule when the season has none on file: a round robin, every team
 * once (11 teams: 10 games each, one team off each week), Sundays from a date.
 */
export function roundRobin(keys, { start = '2026-09-13' } = {}) {
  const list = keys.length % 2 ? [...keys, null] : [...keys];
  const n = list.length;
  const out = [];
  const day = new Date(`${start}T12:00:00`);
  for (let r = 0; r < n - 1; r += 1) {
    const date = new Date(day.getTime() + r * 7 * 86400000).toISOString().slice(0, 10);
    for (let i = 0; i < n / 2; i += 1) {
      const a = list[i];
      const b = list[n - 1 - i];
      if (a && b) out.push({ id: `rr${r}-${i}`, date, time: '', home: r % 2 ? a : b, away: r % 2 ? b : a });
    }
    list.splice(1, 0, list.pop());   // rotate everyone but the first
  }
  return out;
}

/** Index of your next game, or -1. */
export function nextMineIdx(season) {
  return season.games.findIndex((g) => !isPlayed(g) && (g.home === season.team || g.away === season.team));
}

/**
 * Sim the computer's games: everything before game idx (by order), or with
 * all, every game left that isn't yours (yours too if mine is set).
 * simGame(home, away) -> [homeScore, awayScore]
 */
export function simOthers(season, simGame, { through = -1, all = false, mine = false } = {}) {
  let n = 0;
  season.games.forEach((g, i) => {
    if (isPlayed(g)) return;
    const isMine = g.home === season.team || g.away === season.team;
    if (isMine && !mine) return;
    if (!all && i >= through) return;
    const [hs, as] = simGame(g.home, g.away);
    g.hs = hs;
    g.as = as;
    g.played = 'sim';
    n += 1;
  });
  if (nextMineIdx(season) < 0 && season.games.every(isPlayed)) season.done = true;
  return n;
}

/** Record one of your games. */
export function recordGame(season, idx, hs, as, how = 'arcade') {
  const g = season.games[idx];
  g.hs = hs;
  g.as = as;
  g.played = how;
}

/** Move the calendar up to your next game (or to the end when you have none left). */
export function advance(season, simGame) {
  const idx = nextMineIdx(season);
  if (idx < 0) simOthers(season, simGame, { all: true });
  else simOthers(season, simGame, { through: idx });
}

/** Your record so far: { w, l, t }. */
export function myRecord(season) {
  const r = { w: 0, l: 0, t: 0 };
  for (const g of season.games) {
    if (!isPlayed(g) || (g.home !== season.team && g.away !== season.team)) continue;
    const us = g.home === season.team ? g.hs : g.as;
    const them = g.home === season.team ? g.as : g.hs;
    if (us > them) r.w += 1; else if (us < them) r.l += 1; else r.t += 1;
  }
  return r;
}

/**
 * Standings as they stand, the league's way (win pct; two tied: head to head;
 * more: runs against, then run differential).
 * @returns {{ team: key, w, l, t, pct, gb, rf, ra, rank }[]}
 */
export function standings(season) {
  const keyOf = new Map();
  const raw = season.games.map((g) => {
    const home = nameOf(g.home);
    const away = nameOf(g.away);
    keyOf.set(home, g.home);
    keyOf.set(away, g.away);
    const played = isPlayed(g);
    return {
      id: g.id, homeTeamName: home, awayTeamName: away, date: g.date,
      homeScore: played ? g.hs : null, awayScore: played ? g.as : null,
      winner: !played ? '' : g.hs > g.as ? home : g.as > g.hs ? away : 'Tie'
    };
  });
  return computeStandings(raw, { asOf: '9999-12-31', extras: false, includeScheduled: true }).map((r) => ({
    team: keyOf.get(r.team), w: r.wins, l: r.losses, t: r.ties, pct: r.winPct, gb: r.gamesBack, rf: r.runsFor, ra: r.runsAgainst, rank: r.rank
  }));
}

export { isPlayed };
