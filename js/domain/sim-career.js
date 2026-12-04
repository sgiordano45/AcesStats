// js/domain/sim-career.js
// Backyard Aces Softball - Career Mode rules. Pure functions, no DOM, no
// Firestore: the calendar, schedules, the tap-timing at-bat (count, swing
// window, contact quality -> odds for planPA), points and stat totals.
//
// A career is one player (the person's linked player by default, or anyone
// from the current season) on a real team, playing the real league:
//   summer -> short offseason (Aceys) -> fall -> long offseason (FA draft) -> summer ...

import { SCALE } from './sim-ratings.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

export const CALENDAR = Object.freeze([
  { key: 'summer', kind: 'season', format: 'summer', games: 20, label: 'Summer' },
  { key: 'short', kind: 'offseason', label: 'Short offseason', steps: ['aceys', 'events', 'preDraft'] },
  { key: 'fall', kind: 'season', format: 'fall', games: 12, label: 'Fall' },
  { key: 'long', kind: 'offseason', label: 'Long offseason', steps: ['events', 'preDraft', 'faDecision', 'draft'] }
]);

export const calendarStop = (i) => CALENDAR[((i % CALENDAR.length) + CALENDAR.length) % CALENDAR.length];

// ---------------------------------------------------------------------------
// The tap-timing at-bat
// ---------------------------------------------------------------------------

export const COUNT = Object.freeze({ balls: 1, strikes: 1, walk: 4, out: 3, foulOutOnTwo: true });

export const TIMING = Object.freeze({
  flightMs: 1700,        // release to the plate
  graceMs: 280,          // the ball keeps going past the plate this long (late swings)
  swingFrom: 0.45,       // swings before this share of the flight don't count (too early to commit)
  windowMs: [55, 125],   // half-width of the hit window, Contact 20 -> 80
  moodMs: 12,            // each mood step (-2..+2) widens or narrows it
  barrel: 0.35,          // the middle share of the window that's a barrel
  foulBelow: 0.2         // contact quality under this is a foul ball
});

/** Half-width of the hit window, in ms. timing: career-mode bonus steps (events, umps). */
export function swingWindowMs(contact, { mood = 0, timing = 0 } = {}) {
  const [lo, hi] = TIMING.windowMs;
  const t = clamp(((Number(contact) || 50) - SCALE.MIN) / (SCALE.MAX - SCALE.MIN), 0, 1);
  return clamp(lo + (hi - lo) * t + TIMING.moodMs * (mood + timing), 35, 170);
}

/** Chance a pitch is a strike (lands on the mat), from the pitcher's rating. */
export const strikeChance = (pitch) => clamp(0.64 + 0.05 * (((Number(pitch) || 50) - 50) / 10), 0.5, 0.8);

/** Where this pitch lands. Balls miss short, long or wide, so you can see them coming. */
export function rollPitch(pitch, random = Math.random) {
  if (random() < strikeChance(pitch)) return { strike: true, land: 'plate', x: (random() - 0.5) * 0.6 };
  const r = random();
  return { strike: false, land: r < 0.4 ? 'short' : r < 0.75 ? 'long' : 'wide', x: (random() < 0.5 ? -1 : 1) * (0.8 + random() * 0.5) };
}

/**
 * A swing. dt: ms from the ball reaching the plate (negative = early).
 * @returns {{ kind: 'whiff'|'foul'|'contact', q: number, barrel: boolean, when: 'early'|'late'|'on time' }}
 */
export function judgeSwing(dt, halfMs) {
  const when = Math.abs(dt) <= halfMs * TIMING.barrel ? 'on time' : dt < 0 ? 'early' : 'late';
  if (Math.abs(dt) > halfMs) return { kind: 'whiff', q: 0, barrel: false, when };
  const q = 1 - Math.abs(dt) / halfMs;
  if (q < TIMING.foulBelow) return { kind: 'foul', q, barrel: false, when };
  return { kind: 'contact', q, barrel: q >= 1 - TIMING.barrel, when };
}

/**
 * Odds for planPA({ odds }) once the ball is in play: no walk, no strikeout,
 * and a hit / extra-base-hit chance from the player's own odds scaled by how
 * well he squared it up. Chasing a ball off the mat hurts.
 * base: paOdds(g, batter, pitcher)
 */
export function contactOdds(base, q, { onBall = false } = {}) {
  const qq = onBall ? q * 0.6 : q;
  const ba = clamp(base.ba * (0.45 + 1.0 * qq), 0.05, 0.95);
  const xbh = clamp(base.xbh * (0.15 + 1.9 * qq * qq), 0.002, 0.8 * ba);
  return { bb: 0, k: 0, ba, xbh };
}

/** Odds that force a walk or a strikeout through planPA. */
export const WALK_ODDS = Object.freeze({ bb: 1, k: 0 });
export const STRIKEOUT_ODDS = Object.freeze({ bb: 0, k: 1 });

/**
 * One pitch's effect on the count. call: 'ball' | 'strike' | 'foul'.
 * @returns {{ balls, strikes, done: 'BB'|'K'|null }}
 */
export function nextCount({ balls, strikes }, call) {
  if (call === 'ball') {
    const b = balls + 1;
    return { balls: b, strikes, done: b >= COUNT.walk ? 'BB' : null };
  }
  if (call === 'foul' && strikes < COUNT.out - 1) return { balls, strikes: strikes + 1, done: null };
  if (call === 'foul' && !COUNT.foulOutOnTwo) return { balls, strikes, done: null };
  const s = strikes + 1;
  return { balls, strikes: s, done: s >= COUNT.out ? 'K' : null };
}

// ---------------------------------------------------------------------------
// Schedule, stats and points
// ---------------------------------------------------------------------------

/**
 * Every other team in turn (shuffled), home and away alternating, until n games.
 * @param {string} team   team key (lowercase)
 * @param {string[]} teams all team keys
 */
export function makeSchedule(team, teams, n, random = Math.random) {
  const opps = teams.filter((t) => t !== team);
  const out = [];
  let round = 0;
  while (out.length < n && opps.length) {
    const order = [...opps];
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const opp of order) {
      if (out.length >= n) break;
      out.push({ opp, home: (out.length + round) % 2 === 0, res: null });
    }
    round += 1;
  }
  return out;
}

export const blankLine = () => ({ g: 0, ab: 0, h: 0, d: 0, t: 0, hr: 0, r: 0, rbi: 0, bb: 0, so: 0 });

/** Add one game's box line to a running total (returns a new object). */
export function addLine(total, box) {
  const out = { ...blankLine(), ...(total || {}) };
  out.g += 1;
  for (const k of ['ab', 'h', 'd', 't', 'hr', 'r', 'rbi', 'bb', 'so']) out[k] += box?.[k] || 0;
  return out;
}

/** Training points for a game: 1 for playing, 1 for a win, 1 a hit, 1 more an extra-base hit. */
export function gamePoints(box, won) {
  const xbh = (box?.d || 0) + (box?.t || 0) + (box?.hr || 0);
  return 1 + (won ? 1 : 0) + (box?.h || 0) + xbh;
}

/** A brand-new career. player: a pool player; team: team key (lowercase). */
export function newCareer({ player, team, teamName, random = Math.random }) {
  return {
    v: 1,
    playerId: player.id,
    playerName: player.name,
    position: player.position || '-',
    ratings: { ...player.ratings },
    startRatings: { ...player.ratings },
    team,
    teamName: teamName || team,
    year: 1,
    stop: 0,                 // index into CALENDAR
    schedule: [],            // filled when a season starts
    record: { w: 0, l: 0, t: 0 },
    season: blankLine(),
    career: blankLine(),
    seasons: [],             // finished seasons: { year, label, team, record, line }
    points: 0,
    mood: 0,
    temps: [],
    flags: {},
    game: null,              // a game in progress (engine state)
    ab: null,                // the at-bat in progress: { balls, strikes }
    seed: Math.floor(random() * 1e9),
    createdAt: null,
    updatedAt: null
  };
}
