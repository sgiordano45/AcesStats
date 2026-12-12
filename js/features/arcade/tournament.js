// js/features/arcade/tournament.js
// Backyard Aces Arcade: Tournament mode. A run through the playoffs with one
// team: you play your games in the arcade, the computer sims everyone else's.
// The bracket is the real playoff page's shape (js/pages/playoffs-format.js)
// and the run is driven by Career Mode's playoff helpers
// (js/domain/sim-career-playoffs.js), so the formats match the league:
//   Fall    the 11-team double elimination, one game a series, the losers'
//           bracket home rule; another team count plays single games.
//   Summer  a straight bracket, every round best of 3, byes for the top seeds.
//
// A run (plain JSON, saved on the account; see js/data/arcade.js):
//   { v, seasonId, format: 'fall'|'summer', team: key, type: 'double'|'series',
//     data, seeds: [key by seed], standings: [{ team, w, l, t }], seedSource,
//     log, champion, settings: { innings, difficulty, assist, zoom, weather },
//     mine: [{ id, round, game, of, opp, home, us, them, won, played: 'arcade'|'sim' }],
//     startedAt, finishedAt }

import { generateDouble, generateBracket, ROUND_KEYS, DE_TEAMS } from '../../pages/playoffs-format.js';
import {
  nextPlayoffGame, recordPlayoffGame, isEliminated, playoffRecord, seedOf, sidesOf, seriesList
} from '../../domain/sim-career-playoffs.js';

export { nextPlayoffGame, isEliminated, playoffRecord, seedOf, sidesOf, seriesList };

/**
 * A new run.
 * @param {object} o
 * @param {string} o.seasonId
 * @param {'fall'|'summer'} o.format
 * @param {string} o.team          your team key
 * @param {{ team, w, l, t }[]} o.standings  every team, best first (that order is the seeding)
 * @param {string} o.seedSource    'standings' (the real season) or 'ratings'
 * @param {object} o.settings
 */
export function newRun({ seasonId, format, team, standings, seedSource, settings }) {
  const seeds = standings.map((r) => r.team);
  const double = format === 'fall' && seeds.length === DE_TEAMS;
  const data = double
    ? generateDouble()
    : generateBracket({ teams: seeds.length, bestOf: Object.fromEntries(ROUND_KEYS.map((k) => [k, format === 'summer' ? 3 : 1])) });
  return {
    v: 1, seasonId, format, team, type: double ? 'double' : 'series', data, seeds, standings, seedSource,
    log: [], champion: null, settings: { ...settings }, mine: [], startedAt: Date.now(), finishedAt: null
  };
}

/** Your next game, or null (out, done, or waiting on nobody). */
export function myNextGame(run) {
  const nx = nextPlayoffGame(run);
  if (!nx || (nx.t1 !== run.team && nx.t2 !== run.team)) return null;
  return nx;
}

/**
 * Play the computer's games until it's your turn (or to the end with all).
 * simGame(nx) -> [score1, score2] for nx.t1 and nx.t2 (no ties).
 * @returns {number} games simmed
 */
export function simOthers(run, simGame, { all = false } = {}) {
  let n = 0;
  for (let guard = 0; guard < 200; guard += 1) {
    const nx = nextPlayoffGame(run);
    if (!nx) break;
    const mine = nx.t1 === run.team || nx.t2 === run.team;
    if (mine && !all) break;
    const [s1, s2] = simGame(nx);
    const res = recordPlayoffGame(run, nx.series.id, nx.gameIdx, s1, s2);
    if (res.tie) continue;
    if (mine) noteMine(run, nx, s1, s2, 'sim');
    n += 1;
  }
  if (run.champion && !run.finishedAt) run.finishedAt = Date.now();
  return n;
}

/** Record one of your games (played in the arcade or simmed). */
export function recordMine(run, nx, s1, s2, how = 'arcade') {
  const res = recordPlayoffGame(run, nx.series.id, nx.gameIdx, s1, s2);
  if (res.tie) return res;
  noteMine(run, nx, s1, s2, how);
  if (run.champion && !run.finishedAt) run.finishedAt = Date.now();
  return res;
}

function noteMine(run, nx, s1, s2, how) {
  const meFirst = nx.t1 === run.team;
  const us = meFirst ? s1 : s2;
  const them = meFirst ? s2 : s1;
  run.mine.push({
    id: nx.series.id, round: nx.series.round, game: nx.gameIdx + 1, of: nx.series.games.length,
    opp: meFirst ? nx.t2 : nx.t1, home: nx.home === run.team, us, them, won: us > them, played: how
  });
}

/** Where your run stands, in words: { line, out, champ }. */
export function status(run) {
  const rec = playoffRecord(run, run.team);
  const out = isEliminated(run, run.team);
  const champ = run.champion === run.team;
  let line;
  if (champ) line = 'Champions!';
  else if (run.champion) line = 'Eliminated. The tournament is over.';
  else if (out) line = 'Eliminated.';
  else if (run.type === 'double') line = rec.l ? "One loss: alive in the losers' bracket." : 'Unbeaten in the winners\' bracket.';
  else line = rec.w || rec.l ? 'Still alive.' : 'Ready to start.';
  return { ...rec, line, out, champ };
}

/** The round you went out in (or won). */
export function finishLine(run) {
  const last = run.mine[run.mine.length - 1];
  if (run.champion === run.team) return 'Won the championship';
  if (!last) return '';
  return `Out in ${last.round}`;
}
