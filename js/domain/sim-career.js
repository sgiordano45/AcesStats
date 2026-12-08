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
  { key: 'short', kind: 'offseason', label: 'Short offseason', steps: ['aceys', 'events', 'preDraft', 'faDecision', 'draft'] },
  { key: 'fall', kind: 'season', format: 'fall', games: 12, label: 'Fall' },
  { key: 'long', kind: 'offseason', label: 'Long offseason', steps: ['dome', 'events', 'preDraft', 'faDecision', 'draft'] }
]);

// Once the Aces Dome opens (after four seasons): a 10-game winter season indoors.
//   summer -> short offseason -> fall -> offseason -> winter -> long offseason -> summer ...
// The after-fall offseason keeps index 3, so a career switches calendars right where it is.
export const CALENDAR_DOME = Object.freeze([
  CALENDAR[0],
  CALENDAR[1],
  CALENDAR[2],
  { key: 'postfall', kind: 'offseason', label: 'Offseason', steps: ['events', 'preDraft', 'faDecision', 'draft'] },
  { key: 'winter', kind: 'season', format: 'fall', games: 10, label: 'Winter (Aces Dome)', indoor: true },
  { key: 'long', kind: 'offseason', label: 'Long offseason', steps: ['events', 'preDraft', 'faDecision', 'draft'] }
]);
export const DOME_AFTER_SEASONS = 4;

export const calendarOf = (dome) => (dome ? CALENDAR_DOME : CALENDAR);
export const calendarStop = (i, dome = false) => {
  const cal = calendarOf(dome);
  return cal[((i % cal.length) + cal.length) % cal.length];
};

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

/**
 * Where this pitch lands. Balls miss short, long or wide, so you can see them coming,
 * or they land on the mat but are called by the ump: flat (no arc) or illegal (way
 * over the height limit). For those you have to read the arc, not the landing spot.
 */
export function rollPitch(pitch, random = Math.random) {
  if (random() < strikeChance(pitch)) return { strike: true, land: 'plate', x: (random() - 0.5) * 0.6 };
  const r = random();
  const land = r < 0.3 ? 'short' : r < 0.55 ? 'long' : r < 0.72 ? 'wide' : r < 0.86 ? 'flat' : 'illegal';
  return { strike: false, land, x: (random() < 0.5 ? -1 : 1) * (0.8 + random() * 0.5) };
}

/** The ump's call for balls that land on the mat. */
export const UMP_CALLS = Object.freeze({ flat: 'FLAT!', illegal: 'ILLEGAL!' });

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

/** Training points for a game: 1 for playing, +1 a win, +1 a multi-hit game, +1 an extra-base hit, +1 a homer. */
export function gamePoints(box, won) {
  const xbh = (box?.d || 0) + (box?.t || 0) + (box?.hr || 0);
  return 1 + (won ? 1 : 0) + ((box?.h || 0) >= 2 ? 1 : 0) + (xbh ? 1 : 0) + (box?.hr ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Training: one session between games, points to raise ratings
// ---------------------------------------------------------------------------

export const DRILLS = Object.freeze({
  cage: { label: 'Cage work', blurb: 'Five pitches. Stop the needle in the green for each one.', stat: 'contact' },
  eye: { label: 'Batting eye', blurb: 'Six pitches. Call Ball or Strike before it lands. Right and early scores best.', stat: 'contact' },
  tee: { label: 'Tee work', blurb: 'Three swings. Stop the power meter as close to full as you can.', stat: 'power' },
  bases: { label: 'Baserunning', blurb: 'Tap as fast as you can for five seconds.', stat: 'speed' },
  bullpen: { label: 'Bullpen', blurb: 'Five pitches. Stop the arc meter in the green to drop each one on the mat. The green moves every pitch.', stat: 'pitch' },
  vibes: { label: 'Team bonding', blurb: 'Keep the group chat positive: tap the good vibes, let the drama scroll by. Raises team vibes instead of earning points.', stat: 'team' }
});

/** Team vibes from a bonding score (0-1). */
export const vibesGain = (score) => (score >= 0.9 ? 2 : score >= 0.6 ? 1 : 0);

/** What team vibes do for your teammates (not you): rating points per step. */
export const VIBES_PER_STEP = Object.freeze({ contact: 2, power: 2 });
export const VIBES_DRIFT_GAMES = 3;   // vibes ease one step back toward even every 3 games

// Drills get harder as the skill they train gets better (team bonding: as
// team vibes get higher). t runs -1 (rating 20) .. 0 (50) .. +1 (80).
const lerp3 = (lo, mid, hi, t) => (t < 0 ? mid + (mid - lo) * t : mid + (hi - mid) * t);
export const LEVELS = Object.freeze([[45, 'Rookie'], [55, 'Regular'], [65, 'Veteran'], [75, 'All-Star'], [Infinity, 'Legend']]);

/** Settings for a drill at this rating (or, for team bonding, these team vibes). */
export function drillTuning(k, rating, vibes = 0) {
  const t = k === 'vibes' ? clamp(vibes / 2, -1, 1) : clamp(((Number(rating) || 50) - 50) / 30, -1, 1);
  const r = k === 'vibes' ? 50 + vibes * 10 : Number(rating) || 50;
  const level = LEVELS.find(([max]) => r < max)[1];
  if (k === 'cage') return { level, sweepMs: Math.round(lerp3(1300, 1100, 820, t)), windowPct: lerp3(22, 16, 8, t) };
  if (k === 'tee') return { level, periodMs: Math.round(lerp3(1100, 900, 620, t)) };
  if (k === 'bases') return { level, goal: Math.round(lerp3(28, 36, 46, t)) };
  if (k === 'eye') return { level, flightMs: Math.round(lerp3(1950, 1700, 1300, t)) };
  if (k === 'bullpen') return { level, periodMs: Math.round(lerp3(1200, 1000, 700, t)), bandPct: lerp3(26, 18, 10, t) };
  return { level, showMs: Math.round(lerp3(1550, 1300, 900, t)) };
}

/**
 * Batting eye: one call's score. Wrong = 0; right = 0.4, plus up to 0.6 for calling it
 * early (share of the flight left when you called it).
 */
export function eyeScore(correct, calledAtMs, flightMs) {
  if (!correct) return 0;
  const early = clamp(1 - calledAtMs / flightMs, 0, 1);
  return 0.4 + 0.6 * Math.min(1, early / 0.5);   // calling with half the flight left is full marks
}

/** Points from a drill score (0-1). */
export const drillPoints = (score) => (score >= 0.9 ? 3 : score >= 0.6 ? 2 : score >= 0.3 ? 1 : 0);

/**
 * How a +1 gets paid: that skill's drill points first, then general points.
 * @returns {{ cost, fromSkill, fromGeneral, ok } | null}  null at the max
 */
export function payFor(c, k) {
  const cost = ratingCost(c.ratings[k]);
  if (cost === null) return null;
  const fromSkill = Math.min(c.skillPts?.[k] || 0, cost);
  const fromGeneral = cost - fromSkill;
  return { cost, fromSkill, fromGeneral, ok: (c.points || 0) >= fromGeneral };
}

/** Cost to raise a rating by one from r. Climbs as the rating does; 80 is the max. */
export function ratingCost(r) {
  const v = Math.round(Number(r) || 50);
  if (v >= SCALE.MAX) return null;
  return v < 45 ? 2 : v < 55 ? 3 : v < 65 ? 5 : v < 75 ? 8 : 12;
}

/** Ratings the career player can train: all six (anyone can work on pitching). */
export const trainable = () => ['contact', 'power', 'speed', 'range', 'arm', 'pitch'];

/** A natural pitcher (P on his roster position, not a Utility/Flex). */
export const isPitcher = (pos) => !!(pos?.slots?.includes('P') && !pos.wild);
export const NON_PITCHER_START = 30;   // where Pitching starts in a career for everyone else

// ---------------------------------------------------------------------------
// Mood and temporary boosts
// ---------------------------------------------------------------------------

export const clampMood = (m) => clamp(Math.round(m), -2, 2);

// Board members feel the clubhouse more: team vibes changes from cards count double.
export const BOARD_VIBES_MULT = 2;
export const vibesChange = (c, n) => n * (c?.board ? BOARD_VIBES_MULT : 1);

/** Ratings with this game's boosts applied (timing boosts are returned apart). */
export function effectiveRatings(ratings, temps = []) {
  const out = { ...ratings };
  let timing = 0;
  for (const t of temps) {
    if (t.stat === 'timing') timing += t.amount;
    else if (out[t.stat] != null) out[t.stat] = clamp(out[t.stat] + t.amount, SCALE.MIN, SCALE.MAX);
  }
  return { ratings: out, timing };
}

/** After a game: boosts tick down, mood drifts one step back toward even, team vibes more slowly. */
export function afterGame(c) {
  c.temps = (c.temps || []).map((t) => ({ ...t, games: t.games - 1 })).filter((t) => t.games > 0);
  c.mood = c.mood > 0 ? c.mood - 1 : c.mood < 0 ? c.mood + 1 : 0;
  c.vibesClock = (c.vibesClock || 0) + 1;
  if (c.vibes && c.vibesClock >= VIBES_DRIFT_GAMES) {
    c.vibes += c.vibes > 0 ? -1 : 1;
    c.vibesClock = 0;
  }
  if (c.skip > 0) { c.skip -= 1; c.trainReady = false; } else c.trainReady = true;
}

// ---------------------------------------------------------------------------
// Event cards (js/data/sim-career-events.js)
// ---------------------------------------------------------------------------

// Chance of a card. In-game: at each trigger point, one in-game card a game at most
// (teammate at-bats come up ~25 times a game, so that one is small).
export const EVENT_ODDS = Object.freeze({
  between: 0.35,
  ingame: Object.freeze({ beforeAtBat: 0.05, afterTeammateAtBat: 0.008, ballHitToYou: 0.03, afterYourStrikeout: 0.3 })
});

function matches(c, when = {}, ctx = {}) {
  const team = String(c.team).toLowerCase();
  if (when.onTeam && team !== when.onTeam.toLowerCase()) return false;
  if (when.notOnTeam && team === when.notOnTeam.toLowerCase()) return false;
  if (when.requiresFlag && !c.flags?.[when.requiresFlag]) return false;
  if (when.position === 'OF' && !/F$/.test(ctx.slot || '')) return false;
  if (when.rolled && !(ctx.rolled || []).includes(when.rolled)) return false;
  if (when.teamFinish && when.teamFinish !== ctx.teamFinish) return false;
  if (when.needsMascot && !c.mascot) return false;
  if (when.lateSeason && !ctx.lateSeason) return false;
  if (when.captainOnly && !c.captain) return false;
  return true;
}

/** The variant to show (or the event itself when it has none), or null. */
export function variantFor(ev, c, ctx = {}) {
  if (!ev.variants) return ev;
  const v = ev.variants.find((x) => !x.when || matches(c, x.when, ctx));
  return v ? { ...ev, ...v, variants: undefined } : null;
}

/** For events with several texts: the indexes that fit this play (ctx.kind). */
export function textOptions(ev, ctx = {}) {
  return (ev.texts || []).map((t, i) => (!t.kinds || t.kinds.includes(ctx.kind) ? i : -1)).filter((i) => i >= 0);
}

/** Pick one of an event's texts that fits; -1 when the event has none. */
export function pickText(ev, ctx = {}, random = Math.random) {
  const opts = textOptions(ev, ctx);
  return opts.length ? opts[Math.floor(random() * opts.length)] : -1;
}

/** The text to show: the picked one of several, or the event's own. */
export const eventText = (ev, idx) => (ev.texts ? ev.texts[idx]?.text || ev.texts[0].text : ev.text);

// Storylines (events with chain + chainStep): a step comes up only after the one
// before it went the right way, and at least CHAIN_GAP games later.
export const CHAIN_GAP = 2;
export const CHAIN_ODDS = 0.5;   // after a game, chance the next storyline step comes up (when it can)

function chainOk(ev, c) {
  if (!ev.chain) return true;
  const st = c.chains?.[ev.chain] || { at: 0 };
  if (st.ended || st.done) return false;
  if (ev.chainStep !== (st.at || 0) + 1) return false;
  return st.at ? (c.career?.g || 0) - (st.game || 0) >= CHAIN_GAP : true;
}

/** Move a storyline on ('next') or end it ('end') after a choice. events: all event cards (to spot the last step). */
export function advanceChain(c, ev, how, events = []) {
  if (!ev?.chain || !how) return;
  const st = { ...(c.chains?.[ev.chain] || { at: 0 }) };
  if (how === 'end') st.ended = true;
  else {
    st.at = ev.chainStep;
    st.game = c.career?.g || 0;
    if (!events.some((e) => e.chain === ev.chain && e.chainStep === ev.chainStep + 1)) st.done = true;
  }
  c.chains = { ...(c.chains || {}), [ev.chain]: st };
}

/** A new season: storylines that went the wrong way can start over. */
export function resetEndedChains(c) {
  const out = {};
  for (const [k, st] of Object.entries(c.chains || {})) if (!st.ended || st.done) out[k] = st;
  c.chains = out;
}

/** Events that could fire right now. */
export function eligibleEvents(events, c, { phase, trigger = null, step = null, ...ctx } = {}) {
  return events.filter((ev) => ev.phase === phase
    && chainOk(ev, c)
    && (!trigger || ev.trigger === trigger)
    && (!step || ev.step === step)
    && !(ev.oncePerCareer && (c.seen || []).includes(ev.id))
    && !(ev.oncePerSeason && (c.seenSeason || []).includes(ev.id))
    && matches(c, ev, ctx)
    && (!ev.texts || textOptions(ev, ctx).length > 0)
    && variantFor(ev, c, ctx));
}

/** One event by weight, or null. */
export function pickEvent(list, random = Math.random) {
  const total = list.reduce((s, e) => s + (e.weight ?? 1), 0);
  if (!total) return null;
  let r = random() * total;
  for (const e of list) { r -= e.weight ?? 1; if (r <= 0) return e; }
  return list[list.length - 1];
}

/** Fill {team}, {teammate}, {accused}, {expansion}. */
export const fillText = (text, vars = {}) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));

/**
 * Apply a choice's effects to the career. Pure on the career object; returns
 * the special hook (if any) for the page to carry out.
 * ctx.inGame: temps with games: 0 apply to the game in progress (returned as nowTemps).
 */
export function applyEffects(c, eff = {}, { inGame = false } = {}) {
  const nowTemps = [];
  if (eff.points) c.points = Math.max(0, (c.points || 0) + eff.points);
  if (eff.mood) c.mood = clampMood((c.mood || 0) + eff.mood);
  if (eff.teamMood) { c.vibes = clampMood((c.vibes || 0) + vibesChange(c, eff.teamMood)); c.vibesClock = 0; }
  for (const t of eff.temp || []) {
    if (t.games === 0) { if (inGame) nowTemps.push(t); }
    else c.temps = [...(c.temps || []), { ...t }];
  }
  if (eff.skipTraining) {
    c.skip = (c.skip || 0) + eff.skipTraining;
    if (c.trainReady) { c.trainReady = false; c.skip -= 1; }
  }
  if (eff.setFlag) c.flags = { ...(c.flags || {}), [eff.setFlag]: true };
  if (eff.setVar) c.vars = { ...(c.vars || {}), ...eff.setVar };
  return { special: eff.special || null, nowTemps, teammateTemps: inGame ? (eff.teammateTemp || []) : [] };
}

/** Mark an event as seen (for oncePerCareer). */
export function markSeen(c, id) {
  c.seen = [...new Set([...(c.seen || []), id])];
  c.seenSeason = [...new Set([...(c.seenSeason || []), id])];
}

// ---------------------------------------------------------------------------
// The Aceys (after the summer season)
// ---------------------------------------------------------------------------

export const FUN_AWARDS = Object.freeze([
  'Most Likely to Bring the Cooler', 'Best Dugout Snacks', 'Most Creative Excuse for Being Late',
  'Loudest Dugout Chatter', 'Best Socks'
]);

/**
 * Your Aceys award from your summer line, or a joke award.
 * @returns {{ name, points, real: boolean }}
 */
export function aceysAward(line = {}, games = 20, random = Math.random) {
  const ab = line.ab || 0;
  const ba = ab ? line.h / ab : 0;
  const xbh = (line.d || 0) + (line.t || 0) + (line.hr || 0);
  if (ab >= 30 && ba >= 0.65 && (line.r || 0) >= games * 0.7) return { name: 'Aces MVP', points: 5, real: true };
  if (ab >= 30 && ba >= 0.6) return { name: 'Batting Title', points: 4, real: true };
  if (xbh >= Math.max(6, games * 0.4)) return { name: 'Slugger of the Year', points: 4, real: true };
  if ((line.rbi || 0) >= games) return { name: 'RBI King', points: 3, real: true };
  return { name: FUN_AWARDS[Math.floor(random() * FUN_AWARDS.length)], points: 0, real: false };
}

// ---------------------------------------------------------------------------
// Badges (Career Mode only; not on real player pages)
// ---------------------------------------------------------------------------

export const BADGES = Object.freeze([
  { id: 'first-hit', name: 'First Knock', desc: 'Your first career hit' },
  { id: 'first-hr', name: 'Moonshot', desc: 'Your first career home run' },
  { id: 'four-hit', name: 'Locked In', desc: 'Four hits in a game' },
  { id: 'cycle', name: 'Hit for the Cycle', desc: 'A single, double, triple and homer in one game' },
  { id: 'hits-100', name: 'Century Club', desc: '100 career hits' },
  { id: 'hr-25', name: 'Long Ball', desc: '25 career home runs' },
  { id: 'season-600', name: '.600 Season', desc: 'Hit .600 or better in a season (40+ at-bats)' },
  { id: 'iron', name: 'Iron Man', desc: 'Play 100 career games' },
  { id: 'champion', name: 'Champion', desc: 'Win a title' },
  { id: 'aceys', name: 'Acey Winner', desc: 'Win a real award at the Aceys' },
  { id: 'captain', name: 'Wear the C', desc: 'Get named captain' },
  { id: 'short-win', name: 'Short-Handed', desc: 'Win a game with 8 or fewer' },
  { id: 'mound', name: 'Emergency Arm', desc: 'Pitch a whole game and allow 3 runs or fewer' },
  { id: 'mascot', name: 'Mascot Whisperer', desc: 'Bring a mascot to the dugout' },
  { id: 'dome', name: 'Dome Opener', desc: 'Play a game in the Aces Dome' },
  { id: 'rated-80', name: 'Legend', desc: 'Max out any rating at 80' }
]);

/**
 * Badges earned now that weren't before. ctx (after a game): { box, won, short, pitchedRuns, dome }.
 * Everything else is read off the career.
 */
export function newBadges(c, ctx = {}) {
  const have = new Set((c.badges || []).map((b) => b.id));
  const car = c.career || {};
  const season = c.season || {};
  const box = ctx.box || null;
  const singles = box ? box.h - box.d - box.t - box.hr : 0;
  const checks = {
    'first-hit': car.h >= 1,
    'first-hr': car.hr >= 1,
    'four-hit': !!box && box.h >= 4,
    cycle: !!box && singles >= 1 && box.d >= 1 && box.t >= 1 && box.hr >= 1,
    'hits-100': car.h >= 100,
    'hr-25': car.hr >= 25,
    'season-600': season.ab >= 40 && season.h / season.ab >= 0.6,
    iron: car.g >= 100,
    champion: (c.titles || 0) >= 1,
    aceys: (c.awards || []).some((a) => a.real),
    captain: !!c.captain,
    'short-win': !!ctx.won && ctx.short > 0 && ctx.short < 9,
    mound: ctx.pitchedRuns != null && ctx.pitchedRuns <= 3,
    mascot: !!c.mascot,
    dome: !!ctx.dome || (c.seasons || []).some((x) => /dome/i.test(x.label || '')),
    'rated-80': Object.values(c.ratings || {}).some((v) => v >= 80)
  };
  return BADGES.filter((b) => checks[b.id] && !have.has(b.id));
}

// ---------------------------------------------------------------------------
// Nagging injuries (soft tissue): miss a game, or play through with a dip
// ---------------------------------------------------------------------------

export const INJURY_ODDS = 0.06;   // chance after a game
export const INJURIES = Object.freeze([
  { key: 'hamstring', name: 'Tight hamstring', felt: 'legging out a grounder', stats: { speed: -6 } },
  { key: 'groin', name: 'Pulled groin', felt: 'going for a ball in the hole', stats: { speed: -4, range: -4 } },
  { key: 'calf', name: 'Calf strain', felt: 'rounding first', stats: { speed: -5 } },
  { key: 'oblique', name: 'Sore oblique', felt: 'on a big swing', stats: { power: -6 } },
  { key: 'quad', name: 'Tight quad', felt: 'running out a double', stats: { speed: -3, power: -3 } },
  { key: 'back', name: 'Back spasms', felt: 'bending down for a grounder', stats: { contact: -4, power: -3 } }
]);
export const injuryOf = (key) => INJURIES.find((i) => i.key === key) || INJURIES[0];
export const HURT_GAMES = 3;   // playing through it: the dip lasts this many games

/** Playing through: a temp dip for HURT_GAMES games. */
export const hurtTemps = (key) => Object.entries(injuryOf(key).stats).map(([stat, amount]) => ({ stat, amount, games: HURT_GAMES, injury: key }));

// ---------------------------------------------------------------------------
// Aging: after every full season, ratings slip a little (Speed most). Never below
// where the player started (his real stats on day one): only trained gains fade.
// ---------------------------------------------------------------------------

export const AGING = Object.freeze({ contact: 1, power: 1, speed: 2, range: 1, arm: 1, pitch: 1 });

/** Age the career one season. Returns the changes: [{ stat, from, to }]. */
export function ageRatings(c) {
  const out = [];
  for (const [stat, drop] of Object.entries(AGING)) {
    const from = Math.round(c.ratings?.[stat] ?? 0);
    const floor = Math.round(c.startRatings?.[stat] ?? SCALE.MIN);
    const to = Math.max(Math.min(from, floor), from - drop);
    if (to !== from) { c.ratings[stat] = to; out.push({ stat, from, to }); }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Hall of Fame and the leaderboard
// ---------------------------------------------------------------------------

/** A retired career, for the Hall of Fame. */
export function hofEntry(c) {
  return {
    playerName: c.playerName,
    team: c.teamName,
    years: c.year,
    seasons: (c.seasons || []).length,
    line: { ...c.career },
    titles: c.titles || 0,
    awards: (c.awards || []).filter((a) => a.real).map((a) => a.name),
    badges: (c.badges || []).length,
    ratings: { ...c.ratings },
    retiredAt: new Date().toISOString()
  };
}

/** The public summary of an active career (leaderboard). */
export function boardEntry(c) {
  return {
    playerName: c.playerName,
    team: c.teamName,
    year: c.year,
    seasons: (c.seasons || []).length,
    line: { ...c.career },
    titles: c.titles || 0,
    awards: (c.awards || []).filter((a) => a.real).length,
    badges: (c.badges || []).length,
    ratings: { ...c.ratings }
  };
}

/** A brand-new career. player: a pool player; team: team key (lowercase). */
export function newCareer({ player, team, teamName, random = Math.random }) {
  return {
    v: 1,
    playerId: player.id,
    playerName: player.name,
    position: player.position || '-',
    ratings: { ...player.ratings, pitch: isPitcher(player.pos) ? player.ratings.pitch : NON_PITCHER_START },
    startRatings: { ...player.ratings, pitch: isPitcher(player.pos) ? player.ratings.pitch : NON_PITCHER_START },
    pitchSet: true,          // Pitching set up for Career Mode (non-pitchers start at 30)
    pitchNext: false,        // you pitch your team's next game (no-pitcher card)
    team,
    teamName: teamName || team,
    year: 1,
    stop: 0,                 // index into CALENDAR
    schedule: [],            // filled when a season starts
    record: { w: 0, l: 0, t: 0 },
    season: blankLine(),
    career: blankLine(),
    seasons: [],             // finished seasons: { year, label, team, record, line, playoffs }
    playoffs: null,          // the playoff run in progress (js/domain/sim-career-playoffs.js)
    titles: 0,               // championships won
    off: null,               // the offseason in progress: { steps, i, queue, redraft, declared, ... }
    league: null,            // once there's been a draft: { rosters: { team: [ids] }, extra: { id: player }, colors }
    lastStandings: [],       // last season's final standings, team keys best first (draft order)
    mods: {},                // league changes: { oppSpeed }
    rival: '',               // the super team (revenge games)
    awards: [],              // Aceys won: { year, name }
    badges: [],              // { id, at }
    injury: null,            // a nagging injury being played through: key
    sitNext: false,          // sitting out the next game (injury)
    hof: [],                 // this account's retired careers (Hall of Fame)
    points: 0,               // general points (games, events): spend on any rating
    skillPts: {},            // drill points, only for their own rating: { contact, power, speed }
    mood: 0,
    vibes: 0,                // team vibes (-2..+2): teammates hit a little better or worse
    vibesClock: 0,
    temps: [],
    flags: {},
    seen: [],                // event ids already shown (oncePerCareer)
    seenSeason: [],          // ...this season (oncePerSeason)
    dome: false,             // the Aces Dome is open: winter season on the calendar
    mascotAway: false,       // the mascot misses the next game
    chains: {},              // storylines: { [chain]: { at, game, ended?, done? } }
    vars: {},                // words remembered for event text ({veggie}, {mascot}, ...)
    mascot: '',              // the team mascot ('eggplant' | 'zucchini' | 'carrot') once he arrives
    trainReady: true,        // one training session between games
    lastDrill: '',           // the drill done last time (can't repeat it right away)
    skip: 0,                 // training sessions lost to events
    captain: false,          // named captain: picks his own batting spot
    batSpot: 0,              // 0 = the computer decides
    lateNext: false,         // misses his first at-bat next game (500 unread)
    game: null,              // a game in progress (engine state)
    ab: null,                // the at-bat in progress: { balls, strikes }
    seed: Math.floor(random() * 1e9),
    createdAt: null,
    updatedAt: null
  };
}
