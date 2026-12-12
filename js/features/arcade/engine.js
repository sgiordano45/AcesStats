// js/features/arcade/engine.js
// Backyard Aces Arcade: the real-time game. Pure state + step(), no DOM, so
// the page draws it (render.js), input.js feeds it, and a node script can
// play a thousand computer-vs-computer games to tune it.
//
//   const g = createGame({ away, home, human: 0 | 1 | null, innings, difficulty, assist });
//   step(g, 1 / 60, { held: { up, down, left, right, a, b }, pressed: { ... } });
//
// Units: feet, seconds. Field coordinates match js/domain/sim-engine.js:
// home plate (0,0), y toward center field, x toward right field; h is height.
//
// Two views, NES style:
//   'pitch'  behind the plate. The pitcher sets the landing spot and arc (A to
//            pitch, left/right to nudge it in flight); the batter moves in the
//            box and times the swing (A), up/down for a fly ball or a chopper.
//            The count starts 1-1, a foul with two strikes is out (league rules).
//   'field'  overhead, once the ball is in play. The defense runs the fielder
//            nearest the ball and throws by direction (right 1B, up 2B, left 3B,
//            down home; A alone throws ahead of the lead runner). The offense
//            sends runners with B and holds them with A (a direction picks one).
// Two parks, by the format (createGame's park): fall teams play nine a side at
// Senior Field, summer teams ten a side (four outfielders) at Field of Dreams.
// Senior Field: over the fence is a home run, through the gap in the
// right-center fence is an automatic triple, past the next diamond's dugout
// down the left-field line is a ground-rule double.
// Field of Dreams: over any fence is a home run, through the hole in center is
// a ground-rule triple, through the open right-field corner or into the tree
// branch in right-center is a ground-rule double.

import { FIELDS, CONDITIONS, MERCY, spotXY } from '../../domain/sim-engine.js';
import { swingWindowMs, COUNT, nextCount } from '../../domain/sim-career.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const GRAV = 32;
export const BASE = 65;
const BD = BASE / Math.SQRT2;
/** Home, first, second, third, and home again (index 4, where runs score). */
export const BASES = Object.freeze([
  { x: 0, y: 0 }, { x: BD, y: BD }, { x: 0, y: 2 * BD }, { x: -BD, y: BD }, { x: 0, y: 0 }
]);
export const RUBBER = 50;
const RELEASE = { y: 47.5, h: 4 };
/** The strike mat, behind the plate. A pitch that lands on it with a legal arc is a strike. */
export const MAT = Object.freeze({ x0: -0.9, x1: 0.9, y0: -2.6, y1: 0.35 });
/** Legal arc: the top of the pitch must be between these heights. */
export const ARC = Object.freeze({ min: 6, max: 12 });
export const AIM = Object.freeze({ x: 1.6, hMin: 5, hMax: 14 });
const CONTACT_Y = 0;          // the ball is hit over the middle of the plate
const SWING_T = 0.14;         // button to bat in the zone
// Fence heights by park, one per fence segment (js/domain/sim-engine.js FIELDS).
// Senior: the fence plus the hedge behind it. Dreams: the tall double-height
// fence from the left-field pole to center, then a lower one round to right.
export const FENCE_HEIGHTS = Object.freeze({ senior: [12, 12], dreams: [10, 6, 6] });
const fenceH = (pk, i) => (FENCE_HEIGHTS[pk.key] || FENCE_HEIGHTS.senior)[i] ?? 12;
// Ground-rule words by park and spot.
const RULES = {
  senior: { gtr: ['AUTOMATIC TRIPLE', 'Through the gap', 'rolls one through the gap: an automatic triple'],
    dead: ['GROUND-RULE DOUBLE', 'Past the dugout', 'hits a ground-rule double past the dugout'] },
  dreams: { gtr: ['GROUND-RULE TRIPLE', 'Through the hole in center', 'squeezes one through the hole in center: a ground-rule triple'],
    dead: ['GROUND-RULE DOUBLE', 'Into the tree branch', 'rolls one into the tree branch in right-center: a ground-rule double'],
    corner: ['GROUND-RULE DOUBLE', 'Through the corner', 'rolls one through the open right-field corner: a ground-rule double'] }
};
const ruleText = (pk, where) => (RULES[pk.key] || RULES.senior)[where] || RULES.senior.dead;
const REACH = 7;            // a fielder catches anything this high or lower
const DRAG = 0.0027;          // quadratic air drag, 1/ft
const ROLL = 14;              // ft/s^2 rolling friction on dry grass
const BOX = 0.6;              // how far the batter can move in the box
const NUDGE = Object.freeze({ window: 0.6, accel: 1.4, cap: [0.25, 0.55] });   // in-flight bend: share of the flight, ft/s^2, top ft/s (pitch 20 -> 80)
const WINDUP = 0.42;          // catch-and-throw: from deciding to the ball leaving his hand
export const INNINGS_CHOICES = Object.freeze([3, 5, 7]);
export const DIFFICULTY = Object.freeze({
  rookie: { label: 'Rookie', cpuTiming: 1.35, cpuRead: 0.18, react: 0.68, humanWindow: 1.45, margin: 0.7, cpuFieldSpeed: 0.9 },
  pro: { label: 'Pro', cpuTiming: 1.0, cpuRead: 0.1, react: 0.55, humanWindow: 1.3, margin: 0.45, cpuFieldSpeed: 1 },
  allstar: { label: 'All-Star', cpuTiming: 0.8, cpuRead: 0.06, react: 0.46, humanWindow: 1.0, margin: 0.3, cpuFieldSpeed: 1.05 }
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (r) => clamp(((Number(r) || 50) - 20) / 60, 0, 1);   // 20-80 -> 0-1
const isFair = (p) => p.y >= Math.abs(p.x) - 0.25;

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rng) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Ratings -> physical abilities.
export const runSpeed = (p) => 17.5 + 8 * unit(p.ratings.speed);
export const fieldSpeed = (p) => 14 + 3.5 * unit(p.ratings.range) + 2 * unit(p.ratings.speed);
export const throwSpeed = (p) => 66 + 32 * unit(p.ratings.arm);
export const catchRadius = (p) => 2.8 + 1.3 * unit(p.ratings.range);

// ---------------------------------------------------------------------------
// Setting up
// ---------------------------------------------------------------------------

/**
 * A team for the arcade.
 * @param {{ name, color, players: object[], lineup: string[], field: Object<string,string> }} t
 *   players: rated pool players (js/domain/sim-ratings.js), lineup: ids in batting order,
 *   field: { P: id, C: id, ... }
 */
function makeSide(t) {
  const roster = {};
  for (const p of t.players) {
    roster[p.id] = { id: p.id, name: p.name, bats: p.bats || '', number: p.number != null && p.number !== '' ? String(p.number) : '', ratings: { ...p.ratings }, line: p.line || null };
  }
  const box = Object.fromEntries(t.players.map((p) => [p.id, { ab: 0, h: 0, d: 0, t: 0, hr: 0, r: 0, rbi: 0, bb: 0, so: 0 }]));
  const side = {
    name: t.name, short: t.short || t.name, color: t.color, logo: t.logo || '', roster, lineup: [...t.lineup], field: { ...t.field },
    box, pit: newPitLine(), pitLines: {}, pitOrder: [], runs: [], hits: 0, next: 0,
    appeared: [...t.lineup],   // everyone who has been in the lineup, in order (subs added as they come in)
    removed: []                // taken out: done for the day
  };
  usePitcher(side, side.field.P);
  return side;
}

const newPitLine = () => ({ outs: 0, r: 0, h: 0, bb: 0, so: 0, pitches: 0 });
function usePitcher(side, id) {
  if (!id) return;
  if (!side.pitLines[id]) side.pitLines[id] = newPitLine();
  if (!side.pitOrder.includes(id)) side.pitOrder.push(id);
}
/** Charge the pitcher on the mound (and the team line): k is outs, r, h, bb, so or pitches. */
function pitAdd(g, k, n = 1) {
  const t = fieldTeam(g);
  t.pit[k] += n;
  usePitcher(t, t.field.P);
  t.pitLines[t.field.P][k] += n;
}

/**
 * New game.
 * @param {object} o
 * @param {object} o.away, o.home   see makeSide
 * @param {0|1|null} o.human        the side the person plays (0 away, 1 home), null to watch
 * @param {number} [o.innings=7]
 * @param {'rookie'|'pro'|'allstar'} [o.difficulty='pro']
 * @param {boolean} [o.assist=true] fielders run to the ball and runners take sure extra bases on their own
 * @param {string} [o.conditions='perfect']
 * @param {number} [o.seed]
 * @param {boolean} [o.noTies=false] play extra innings until someone wins (tournament games)
 */
export function createGame({ away, home, human = 0, innings = 7, difficulty = 'pro', assist = true, conditions = 'perfect', park = 'senior', seed, noTies = false } = {}) {
  const g = {
    v: 1,
    rng: mulberry(seed ?? Math.floor(Math.random() * 2 ** 31)),
    park: FIELDS[park] || FIELDS.senior,
    cond: CONDITIONS[conditions] || CONDITIONS.perfect,
    conditions: CONDITIONS[conditions] ? conditions : 'perfect',
    innings: INNINGS_CHOICES.includes(innings) ? innings : 7,
    diff: DIFFICULTY[difficulty] || DIFFICULTY.pro,
    difficulty: DIFFICULTY[difficulty] ? difficulty : 'pro',
    human: human === 0 || human === 1 ? human : null,
    assist: !!assist,
    teams: [makeSide(away), makeSide(home)],
    inning: 1,
    half: 0,
    outs: 0,
    score: [0, 0],
    line: [[0], []],
    bases: [null, null, null],
    count: { balls: COUNT.balls, strikes: COUNT.strikes },
    view: 'pitch',
    t: 0,
    pa: null,
    play: null,
    banner: null,
    events: [],
    log: [],
    over: false,
    winner: null,
    paused: false
  };
  // Exhibitions can end in a tie after three extra innings; playoff games play on until someone wins.
  g.maxInnings = noTies ? 99 : g.innings + 3;
  startPA(g);
  // The matchup card first (A to play ball).
  g.view = 'intro';
  g.introT = 0;
  return g;
}

export const battingSide = (g) => g.half;
export const fieldingSide = (g) => 1 - g.half;
export const batTeam = (g) => g.teams[g.half];
export const fieldTeam = (g) => g.teams[1 - g.half];
export const currentBatter = (g) => { const t = batTeam(g); return t.roster[t.lineup[t.next % t.lineup.length]]; };
export const currentPitcher = (g) => { const t = fieldTeam(g); return t.roster[t.field.P]; };
export const humanBats = (g) => g.human !== null && g.human === g.half;
export const humanFields = (g) => g.human !== null && g.human === 1 - g.half;

function emit(g, type, data = {}) { g.events.push({ type, t: g.t, ...data }); }
function banner(g, text, { sub = '', color = '#ffd84a', ms = 1400 } = {}) { g.banner = { text, sub, color, until: g.t + ms / 1000, at: g.t }; }
function say(g, text) { g.log.unshift({ inning: g.inning, half: g.half, text }); if (g.log.length > 80) g.log.pop(); }

// ---------------------------------------------------------------------------
// The plate appearance (pitch view)
// ---------------------------------------------------------------------------

function batsFor(batter) {
  if (batter.bats === 'L') return 'L';
  if (batter.bats === 'S') return 'R';
  return 'R';
}

function startPA(g) {
  cpuManage(g);
  const b = currentBatter(g);
  g.view = 'pitch';
  g.play = null;
  g.count = { balls: COUNT.balls, strikes: COUNT.strikes };
  g.pa = {
    batter: b.id,
    pitcher: currentPitcher(g).id,
    bats: batsFor(b),
    phase: 'ready',     // ready -> windup -> flight -> after
    t: 0,
    aim: { x: 0, h: 9 },
    box: 0,             // batter's spot in the box (ft, + toward first base)
    cpuWait: 0.9 + g.rng() * 0.8,
    ball: null,
    swing: null,        // { at, dt, aim, result }
    call: null,
    cpuPlan: null
  };
}

/** Where a pitch thrown at (x, apex) lands and how it flies. */
function throwPitch(g, { x, h, y = -0.9, nudge = 0 }) {
  const top = Math.max(RELEASE.h + 0.5, h);
  const vh = Math.sqrt(2 * GRAV * (top - RELEASE.h));
  const T = (vh + Math.sqrt(vh * vh + 2 * GRAV * RELEASE.h)) / GRAV;
  const landY = y;
  const vy = (landY - RELEASE.y) / T;
  const vx = x / T;
  return { x: 0, y: RELEASE.y, h: RELEASE.h, vx, vy, vh, nv: nudge, off: 0, t: 0, T, apex: top, landX: x, landY, landed: false, tc: (CONTACT_Y - RELEASE.y) / vy };
}

/** Did this pitch (with no swing) land as a strike? */
function judgePitch(ball) {
  const onMat = ball.landX >= MAT.x0 && ball.landX <= MAT.x1 && ball.landY >= MAT.y0 && ball.landY <= MAT.y1;
  if (!onMat) {
    const why = ball.landY > MAT.y1 ? 'short' : ball.landY < MAT.y0 ? 'long' : 'wide';
    return { strike: false, why };
  }
  if (ball.apex < ARC.min) return { strike: false, why: 'flat' };
  if (ball.apex > ARC.max) return { strike: false, why: 'illegal' };
  return { strike: true, why: '' };
}

/** Pitcher's aim error, from his rating; the person throws a little truer than the computer. */
function pitchError(g, pitcher, human) {
  // The person aims; the pitcher's rating decides how close it comes. Height
  // misses are the big one: aim at the top of the legal band and a shaky
  // pitcher will float a few over 12 ft. A tired arm misses by more.
  const u = unit(pitcher.ratings.pitch);
  const tired = 1 + FATIGUE.miss * fatigueOf(g, 1 - g.half, pitcher.id);
  const k = (human ? 0.9 : 1) * tired;
  return {
    x: gauss(g.rng) * (0.3 + 0.55 * (1 - u)) * k,
    y: gauss(g.rng) * (0.75 + 1.3 * (1 - u)) * k,
    h: gauss(g.rng) * (0.7 + 1.4 * (1 - u)) * (human ? 1.15 : 1) * tired,
    wild: g.rng() < 0.03 * (1 - u) * tired
  };
}

function releasePitch(g) {
  const pa = g.pa;
  const pitcher = currentPitcher(g);
  const human = humanFields(g);
  let target = pa.aim;
  if (!human) {
    target = { x: clamp(gauss(g.rng) * 0.35, -1.2, 1.2), h: 7.6 + g.rng() * 3.2 };
  }
  const e = pitchError(g, pitcher, human);
  let x = target.x + e.x;
  let h = target.h + e.h;
  if (e.wild) { x += (g.rng() < 0.5 ? -1 : 1) * (1 + g.rng()); h += gauss(g.rng) * 2; }
  pa.ball = throwPitch(g, { x, h: clamp(h, 3.5, 17), y: clamp(-0.9 + e.y, -6, 4) });
  // The landing spot as thrown; a nudge in flight moves it (worked out again on landing).
  pa.phase = 'flight';
  pa.t = 0;
  pitAdd(g, 'pitches');
  emit(g, 'pitch');
  if (!humanBats(g)) planCpuSwing(g);
}

/** The computer batter decides at release whether and when to swing. */
function planCpuSwing(g) {
  const pa = g.pa;
  const b = currentBatter(g);
  const ball = pa.ball;
  const u = unit(b.ratings.contact);
  const truth = judgePitch(ball).strike;
  const misread = g.rng() < g.diff.cpuRead * (1.3 - 0.6 * u);
  const looksStrike = misread ? !truth : truth;
  const twoStrikes = g.count.strikes >= COUNT.out - 1;
  const p = looksStrike ? (twoStrikes ? 0.97 : 0.9) : (twoStrikes ? 0.3 : 0.12);
  if (g.rng() >= p) { pa.cpuPlan = null; return; }
  const half = swingWindowMs(b.ratings.contact) / 1000;
  const sigma = half * (0.5 - 0.2 * u) * g.diff.cpuTiming;
  const err = gauss(g.rng) * sigma;
  const pw = unit(b.ratings.power);
  const sp = unit(b.ratings.speed);
  const r = g.rng();
  const aim = r < 0.12 + 0.35 * pw ? 1 : r > 1 - 0.1 - 0.25 * sp * (1 - pw) ? -1 : 0;
  // The computer also shades the box toward where the pitch is headed.
  pa.box = clamp(ball.landX * (0.35 + 0.4 * u), -BOX, BOX);
  pa.cpuPlan = { at: ball.tc - SWING_T + err, aim };
}

function swing(g, aim) {
  const pa = g.pa;
  if (pa.swing || pa.phase !== 'flight') return;
  const b = currentBatter(g);
  const ball = pa.ball;
  const human = humanBats(g);
  const half = swingWindowMs(b.ratings.contact) / 1000 * (human ? g.diff.humanWindow : 1);
  const dt = pa.t + SWING_T - ball.tc;            // + late, - early
  pa.swing = { at: pa.t, dt, aim, half, resolved: false };
  emit(g, 'swing');
}

/** The bat reaches the zone: whiff, foul or a ball in play. */
function resolveSwing(g) {
  const pa = g.pa;
  const s = pa.swing;
  s.resolved = true;
  const ball = pa.ball;
  const b = currentBatter(g);
  // Where the ball is over the plate vs. where the barrel is.
  const tc = ball.tc;
  const bx = ball.landX * (tc / ball.T) + ball.off + ball.nv * Math.max(0, tc - pa.t);
  const bh = RELEASE.h + ball.vh * tc - 0.5 * GRAV * tc * tc;
  const off = Math.abs(bx - pa.box);
  let q = 1 - Math.abs(s.dt) / s.half;
  if (off > 0.8) q -= (off - 0.8) * 1.15;
  if (bh > 4.5 || bh < 0.2) q -= 0.25;
  if (ball.landY > 0.3) q = 0;   // it bounced in front of the plate
  if (q <= 0 || off > 1.55) { s.result = 'whiff'; return; }
  if (q < 0.2) { s.result = 'foul'; s.q = q; return; }
  s.result = 'contact';
  s.q = q;
  // Direction: early pulls, late goes the other way; inside pitches get pulled too.
  const pull = pa.bats === 'L' ? 1 : -1;
  const inside = (bx - pa.box) * -pull;          // + = in on his hands
  const timing = -s.dt / s.half;                 // + = early
  let angle = pull * (5 + timing * 46 + inside * 12) + gauss(g.rng) * 14;
  angle = clamp(angle, -80, 80);
  const pw = unit(b.ratings.power);
  const qq = clamp(q + (q > 0.78 ? 0.08 : 0), 0, 1);
  let launch = 13 + s.aim * 14 + gauss(g.rng) * 9 + gauss(g.rng) * (1 - q) * 22;
  launch = clamp(launch, -35, 78);
  // Late swings (the other way) come off the bat softer.
  const late = clamp(s.dt / s.half, 0, 1);
  const speed = (76 + 50 * qq) * (0.86 + 0.26 * pw) * (1 - 0.25 * late) * (0.94 + g.rng() * 0.12);
  startPlay(g, { angle, launch, speed, q });
}

function pitchView(g, dt, inp) {
  const pa = g.pa;
  pa.t += dt;
  const hb = humanBats(g);
  const hp = humanFields(g);
  if (pa.phase === 'ready') {
    if (hb) {
      const dx = (inp.held.right ? 1 : 0) - (inp.held.left ? 1 : 0);
      pa.box = clamp(pa.box + dx * 1.6 * dt, -BOX, BOX);
    }
    if (hp) {
      const dx = (inp.held.right ? 1 : 0) - (inp.held.left ? 1 : 0);
      const dh = (inp.held.up ? 1 : 0) - (inp.held.down ? 1 : 0);
      pa.aim.x = clamp(pa.aim.x + dx * 1.5 * dt, -AIM.x, AIM.x);
      pa.aim.h = clamp(pa.aim.h + dh * 3.5 * dt, AIM.hMin, AIM.hMax);
      if (inp.pressed.a && pa.t > 0.25) { pa.phase = 'windup'; pa.t = 0; }
    } else if (pa.t >= pa.cpuWait) {
      pa.phase = 'windup';
      pa.t = 0;
    }
    return;
  }
  if (pa.phase === 'windup') {
    if (pa.t >= 0.5) releasePitch(g);
    return;
  }
  if (pa.phase === 'flight') {
    const ball = pa.ball;
    ball.t = pa.t;
    // The pitcher can lean on it a little early in its flight (more with a better
    // pitching rating), then it's on its way: at most about half a foot.
    if (hp && !ball.landed && pa.t < NUDGE.window * ball.T) {
      const dx = (inp.held.right ? 1 : 0) - (inp.held.left ? 1 : 0);
      const cap = NUDGE.cap[0] + (NUDGE.cap[1] - NUDGE.cap[0]) * unit(currentPitcher(g).ratings.pitch);
      if (dx) ball.nv = clamp(ball.nv + dx * NUDGE.accel * dt, -cap, cap);
    }
    if (!ball.landed) ball.off += ball.nv * dt;
    // Position: straight-line horizontal (plus any nudge), gravity vertical.
    const t = Math.min(pa.t, ball.T + 0.35);
    ball.x = (ball.landX / ball.T) * t + ball.off;
    ball.y = RELEASE.y + ball.vy * t;
    ball.h = Math.max(0, RELEASE.h + ball.vh * t - 0.5 * GRAV * t * t);
    if (hb && inp.pressed.a) swing(g, inp.held.up ? 1 : inp.held.down ? -1 : 0);
    if (!hb && pa.cpuPlan && pa.t >= pa.cpuPlan.at) { swing(g, pa.cpuPlan.aim); pa.cpuPlan = null; }
    if (pa.swing && !pa.swing.resolved && pa.t >= pa.swing.at + SWING_T) {
      resolveSwing(g);
      if (pa.swing.result === 'contact') return;
    }
    if (!ball.landed && pa.t >= ball.T) {
      // A swing already started is judged by its timing, even if the bat gets there after the bounce.
      if (pa.swing && !pa.swing.resolved) {
        resolveSwing(g);
        if (pa.swing.result === 'contact') return;
      }
      ball.landed = true;
      ball.landX += ball.off;
      ball.off = 0;
      finishPitch(g);
    }
    return;
  }
  if (pa.phase === 'after') {
    if (pa.t >= pa.wait) {
      if (pa.next === 'pa') nextBatter(g);
      else if (pa.next === 'half') endHalf(g);
      else { pa.phase = 'ready'; pa.t = 0; pa.ball = null; pa.swing = null; pa.call = null; pa.ump = null; pa.cpuWait = 0.8 + g.rng() * 0.7; }
    }
  }
}

/** The pitch is done (landed, or swung through): call it. */
function finishPitch(g) {
  const pa = g.pa;
  const s = pa.swing;
  let call;
  let text;
  if (s && (s.result === 'whiff' || s.result === 'foul')) {
    call = s.result === 'foul' ? 'foul' : 'strike';
    text = s.result === 'foul' ? 'FOUL' : 'STRIKE';
  } else if (s && !s.resolved) {
    call = 'strike';
    text = 'STRIKE';
  } else {
    const j = judgePitch(pa.ball);
    call = j.strike ? 'strike' : 'ball';
    text = j.strike ? 'STRIKE' : j.why === 'flat' ? 'FLAT!' : j.why === 'illegal' ? 'ILLEGAL!' : 'BALL';
  }
  const c = nextCount(g.count, call);
  g.count = { balls: c.balls, strikes: c.strikes };
  pa.call = text;
  pa.ump = text === 'FLAT!' || text === 'ILLEGAL!' ? text : null;   // Chris pops up for these
  emit(g, 'call', { call, ump: pa.ump });
  pa.phase = 'after';
  pa.t = 0;
  pa.wait = pa.ump ? 1.6 : 0.9;
  pa.next = 'pitch';
  const batter = currentBatter(g);
  const box = batTeam(g).box[batter.id];
  if (c.done === 'BB') {
    banner(g, 'BALL FOUR', { color: '#9fe870' });
    say(g, `${batter.name} walks.`);
    box.bb += 1;
    pitAdd(g, 'bb');
    walk(g);
    pa.wait = Math.max(pa.wait, 1.2);
    pa.next = 'pa';
  } else if (c.done === 'K') {
    const foulOut = call === 'foul';
    banner(g, foulOut ? 'FOUL OUT' : 'STRIKE THREE', { color: '#ff7a6b' });
    say(g, foulOut ? `${batter.name} fouls off strike three: out.` : `${batter.name} strikes out.`);
    box.ab += 1;
    box.so += 1;
    pitAdd(g, 'so');
    pitAdd(g, 'outs');
    g.outs += 1;
    emit(g, 'out');
    pa.wait = 1.2;
    pa.next = g.outs >= 3 ? 'half' : 'pa';
  }
}

/** Ball four: the batter takes first and forced runners move up. */
function walk(g) {
  const b = currentBatter(g);
  const bases = g.bases;
  const scored = [];
  if (bases[0]) {
    if (bases[1]) {
      if (bases[2]) scored.push(bases[2]);
      bases[2] = bases[1];
    }
    bases[1] = bases[0];
  }
  bases[0] = b.id;
  for (const id of scored) scoreRun(g, id, b.id);
  checkWalkOff(g);
}

function scoreRun(g, runnerId, batterId) {
  const t = batTeam(g);
  g.score[g.half] += 1;
  g.line[g.half][g.inning - 1] = (g.line[g.half][g.inning - 1] || 0) + 1;
  if (t.box[runnerId]) t.box[runnerId].r += 1;
  if (batterId && t.box[batterId]) t.box[batterId].rbi += 1;
  pitAdd(g, 'r');
  emit(g, 'run');
}

function unscoreRun(g, runnerId, batterId) {
  const t = batTeam(g);
  g.score[g.half] -= 1;
  g.line[g.half][g.inning - 1] -= 1;
  if (t.box[runnerId]) t.box[runnerId].r -= 1;
  if (batterId && t.box[batterId]) t.box[batterId].rbi -= 1;
  pitAdd(g, 'r', -1);
}

function nextBatter(g) {
  batTeam(g).next += 1;
  if (checkEnd(g)) return;
  startPA(g);
}

function endHalf(g) {
  if (checkEnd(g, true)) return;
  g.outs = 0;
  g.bases = [null, null, null];
  batTeam(g).next += 1;
  if (g.half === 0) {
    g.half = 1;
    g.line[1][g.inning - 1] = g.line[1][g.inning - 1] || 0;
  } else {
    g.half = 0;
    g.inning += 1;
    g.line[0][g.inning - 1] = 0;
  }
  banner(g, `${g.half ? 'BOTTOM' : 'TOP'} ${g.inning}`, { color: '#ffffff', sub: `${batTeam(g).short} batting`, ms: 1600 });
  emit(g, 'half');
  startPA(g);
}

/** Walk-off: the home team takes the lead in the last inning or later. */
function checkWalkOff(g) {
  if (g.half === 1 && g.inning >= g.innings && g.score[1] > g.score[0]) g.walkOff = true;
}

/**
 * Is the game over? halfDone: called at the end of a half inning.
 * (Mid-inning: only a walk-off ends it.)
 */
function checkEnd(g, halfDone = false) {
  const [a, h] = g.score;
  let over = false;
  if (g.walkOff) over = true;
  else if (halfDone) {
    if (g.half === 0 && g.inning >= g.innings && h > a) over = true;
    else if (g.half === 1 && g.inning >= g.innings && h !== a) over = true;
    else if (g.half === 1 && g.inning >= g.maxInnings) over = true;
    // Mercy rule (seven-inning games): 15 after four, 12 after five. After the
    // top half, only a home team that far ahead ends it (the visitors can't).
    if (!over && g.innings === 7) {
      const lead = Math.abs(a - h);
      for (const m of MERCY) {
        if (g.half === 1 && g.inning >= m.after && lead >= m.lead) over = true;
        if (g.half === 0 && h > a && g.inning > m.after && lead >= m.lead) over = true;
      }
    }
  }
  if (!over) return false;
  g.over = true;
  g.view = 'final';
  g.winner = h > a ? 1 : a > h ? 0 : null;
  banner(g, g.winner === null ? 'TIE GAME' : 'FINAL', { color: '#ffd84a', ms: 4000 });
  emit(g, 'final');
  return true;
}

// ---------------------------------------------------------------------------
// The ball in play (field view)
// ---------------------------------------------------------------------------

function startPlay(g, hit) {
  const pa = g.pa;
  const defense = fieldTeam(g);
  const rad = (hit.angle * Math.PI) / 180;
  const lr = (hit.launch * Math.PI) / 180;
  const hz = hit.speed * Math.cos(lr);
  const ball = {
    x: 0, y: 0.6, h: 2.2,
    vx: hz * Math.sin(rad), vy: hz * Math.cos(rad), vh: hit.speed * Math.sin(lr),
    state: 'air', bounced: false, fromBat: true, fair: 'pending', holder: null, thrower: null, throwAt: 0,
    throwTo: null, lastTouch: null
  };
  const fielders = Object.entries(defense.field).map(([slot, id]) => {
    const p = defense.roster[id];
    const at = spotXY(slot, g.park);
    const cpu = !humanFields(g);
    const speedMult = cpu ? g.diff.cpuFieldSpeed : 1;
    return {
      slot, id, name: p.name, x: at.x, y: at.y, home: { ...at },
      sp: fieldSpeed(p) * speedMult, arm: throwSpeed(p), cr: catchRadius(p), armU: unit(p.ratings.arm), rangeU: unit(p.ratings.range),
      target: null, react: g.diff.react * (0.85 + g.rng() * 0.3), stun: 0, moving: false, auto: null, cover: null, frame: 0
    };
  });
  // Runners: the batter and whoever is on base, with who is forced.
  const b = currentBatter(g);
  const occ = g.bases.map(Boolean);
  const runners = [{ id: b.id, name: b.name, A: 0, p: 0, goal: 1, start: 0, forced: true, forceBase: 1, isBatter: true }];
  g.bases.forEach((id, i) => {
    if (!id) return;
    const base = i + 1;
    let forced = false;
    if (base === 1) forced = true;
    else if (base === 2) forced = occ[0];
    else if (base === 3) forced = occ[0] && occ[1];
    runners.push({ id, name: batTeam(g).roster[id]?.name || '', A: base, p: 0, goal: base, start: base, forced, forceBase: forced ? base + 1 : 0, isBatter: false });
  });
  for (const r of runners) {
    const p = batTeam(g).roster[r.id];
    Object.assign(r, { sp: runSpeed(p), out: false, scored: false, mustRetag: false, retagBase: 0, cmd: false, halfway: false, trot: false, frame: 0 });
  }
  g.view = 'field';
  g.play = {
    t: 0, ball, fielders, runners, hit,
    outs: [], runs: [], scoredBefore: g.score[g.half],
    controlled: null, path: null, pathAt: -1, chaser: null, eta: null,
    calm: 0, award: null, ended: false, endAt: 0, result: null, foul: false,
    deadAt: null, firstOutsAt: g.outs, startBases: [...g.bases]
  };
  pa.phase = 'inplay';
  emit(g, 'hit', { q: hit.q });
  onContactRunners(g);
  predict(g);
}

const liveRunners = (play) => play.runners.filter((r) => !r.out && !r.scored);
function runnerXY(r) {
  if (r.scored) return { x: 0, y: 0 };
  const a = BASES[r.A];
  const b = BASES[Math.min(4, r.A + 1)];
  const t = r.p / BASE;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
export { runnerXY };
const onBase = (r) => r.p <= 0.01;
/** Distance a runner still has to run to reach base k (going forward). */
function runToBase(r, k) {
  if (k <= r.A) return r.p + (r.A - k) * BASE;
  return (k - r.A) * BASE - r.p;
}

// ---- Ball physics ----------------------------------------------------------

function segHit(p0, p1, s) {
  const rx = p1.x - p0.x;
  const ry = p1.y - p0.y;
  const sx = s[1].x - s[0].x;
  const sy = s[1].y - s[0].y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null;
  const qx = s[0].x - p0.x;
  const qy = s[0].y - p0.y;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, s } : null;
}

function dragOf(g) {
  const c = g.cond;
  return DRAG * (c.wind === 'out' ? 0.86 : c.wind === 'in' ? 1.18 : c.tint === 'hot' ? 0.93 : c.tint === 'cold' ? 1.07 : 1);
}

/**
 * Move a ball one step. Returns an event when it leaves play:
 * { type: 'hr'|'gtr'|'grd' } or a fence bounce { type: 'wall' }.
 */
function ballStep(b, dt, g) {
  const pk = g.park;
  const p0 = { x: b.x, y: b.y };
  let ev = null;
  if (b.state === 'air' || b.state === 'thrown') {
    const k = b.state === 'thrown' ? 0 : dragOf(g);
    const v = Math.hypot(b.vx, b.vy, b.vh);
    b.vx -= k * v * b.vx * dt;
    b.vy -= k * v * b.vy * dt;
    b.vh -= (GRAV + k * v * b.vh) * dt;
    if (g.cond.wind === 'out' && b.state === 'air') { b.vx += 1.2 * dt; b.vy += 1.6 * dt; }
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.h += b.vh * dt;
    if (b.h <= 0) {
      b.h = 0;
      const wet = g.cond.wet ? 0.75 : 1;
      if (b.vh < -7) {
        b.vh = -b.vh * 0.3 * wet;
        b.vx *= 0.8 * wet;
        b.vy *= 0.8 * wet;
      } else {
        b.vh = 0;
        b.state = 'ground';
      }
      if (!b.bounced) { b.bounced = true; ev = { type: 'land' }; }
    }
  } else if (b.state === 'ground') {
    const sp = Math.hypot(b.vx, b.vy);
    // The all-dirt infield is quick; the outfield grass grabs the ball.
    const grass = Math.hypot(b.x, b.y - 30) > 95 ? 1.75 : 1;
    const dec = ROLL * grass * (g.cond.wet ? 1.4 : 1) * dt;
    if (sp <= dec) { b.vx = 0; b.vy = 0; } else { b.vx *= (sp - dec) / sp; b.vy *= (sp - dec) / sp; }
    b.x += b.vx * dt;
    b.y += b.vy * dt;
  }
  const p1 = { x: b.x, y: b.y };
  if (b.state === 'held' || (p0.x === p1.x && p0.y === p1.y)) return ev;
  if (b.fromBat !== false) {
    // The gap and the dead-ball lines first (they sit in the fence line).
    if (pk.gap && segHit(p0, p1, pk.gap)) return { type: b.h > fenceH(pk, 0) ? 'hr' : 'gtr', where: 'gtr' };
    // Senior's dead line runs past the dugout (anything past it); Dreams' branch only stops a ball on the ground.
    for (const s of pk.dead || []) if (segHit(p0, p1, s) && (pk.key !== 'dreams' || b.h < 3)) return { type: 'grd', where: 'dead' };
    if (pk.corner && segHit(p0, p1, pk.corner)) return { type: b.h > fenceH(pk, pk.fence.length - 1) ? 'hr' : 'grd', where: 'corner' };
  }
  for (const [i, s] of pk.fence.entries()) {
    const hit = segHit(p0, p1, s);
    if (!hit) continue;
    if (b.h > fenceH(pk, i) && b.fromBat !== false && b.state === 'air') return { type: 'hr' };
    // Off the fence: back to the crossing point, bounce back softly.
    b.x = p0.x + (p1.x - p0.x) * hit.t;
    b.y = p0.y + (p1.y - p0.y) * hit.t;
    const ex = s[1].x - s[0].x;
    const ey = s[1].y - s[0].y;
    const len = Math.hypot(ex, ey);
    let nx = -ey / len;
    let ny = ex / len;
    if (nx * b.x + ny * b.y > 0) { nx = -nx; ny = -ny; }   // normal pointing back toward home
    const vn = b.vx * nx + b.vy * ny;
    b.vx = (b.vx - 2 * vn * nx) * 0.35;
    b.vy = (b.vy - 2 * vn * ny) * 0.35;
    b.x += nx * 0.5;
    b.y += ny * 0.5;
    if (b.state === 'air') b.bounced = true;
    ev = { type: 'wall' };
    break;
  }
  if (Math.hypot(b.x, b.y) > 420 || b.y < -45) { b.vx = 0; b.vy = 0; b.vh = 0; b.h = 0; b.state = 'ground'; }
  return ev;
}

/** The ball's path from now, assuming nobody touches it: [{ t, x, y, h }]. */
function predict(g) {
  const play = g.play;
  const b = play.ball;
  if (b.state === 'held') { play.path = null; play.chaser = null; return; }
  const sim = { ...b };
  const path = [];
  const dt = 1 / 30;
  for (let i = 0; i < 30 * 12; i += 1) {
    const ev = ballStep(sim, dt, g);
    path.push({ t: (i + 1) * dt, x: sim.x, y: sim.y, h: sim.h });
    if (ev && ev.type !== 'wall' && ev.type !== 'land') break;
    if (sim.state === 'ground' && sim.vx === 0 && sim.vy === 0) break;
  }
  play.path = path;
  play.pathAt = play.t;
  // A throw goes to whoever covers the base; nobody chases it unless it gets by.
  if (b.state === 'thrown') { play.chaser = null; play.eta = null; return; }
  // Who gets there first.
  let best = null;
  for (const f of play.fielders) {
    if (f === play.thrower && play.t - b.throwAt < 0.35) continue;
    const it = intercept(f, path, Math.max(f.react, f.stun));
    if (!best || it.t < best.t) best = { f, ...it };
  }
  play.chaser = best?.f || null;
  play.eta = best;
}

function intercept(f, path, react = 0.25) {
  for (const pt of path) {
    if (pt.h > REACH) continue;
    const need = Math.max(0, dist(f, pt) - f.cr * 0.8) / f.sp + react;
    if (need <= pt.t) return { t: pt.t, x: pt.x, y: pt.y };
  }
  const last = path[path.length - 1] || { t: 0, x: f.x, y: f.y };
  return { t: Math.max(last.t, dist(f, last) / f.sp + react), x: last.x, y: last.y };
}

// ---- Runners ---------------------------------------------------------------

function onContactRunners(g) {
  const play = g.play;
  const fly = play.hit.launch > 22;
  for (const r of play.runners) {
    if (r.isBatter) { r.goal = 1; continue; }
    if (g.outs === 2) { r.goal = r.A + 1; continue; }
    if (fly) {
      r.halfway = r.forced;
      r.goal = r.forced ? r.A + 1 : r.A;
      continue;
    }
    if (r.forced) { r.goal = r.A + 1; continue; }
    // Not forced on a grounder: go from second on the right side; hold at third.
    if (r.A === 2 && play.ball.vx > 0) r.goal = 3;
    else r.goal = r.A;
  }
}

function moveRunners(g, dt) {
  const play = g.play;
  const ballUp = play.ball.state === 'air' && !play.ball.bounced && play.ball.fromBat;
  // Runners ahead cap the ones behind: two can't end up on one base.
  const live = liveRunners(play).sort((a, b) => (b.A + b.p / BASE) - (a.A + a.p / BASE));
  for (let i = 0; i < live.length; i += 1) {
    const r = live[i];
    const ahead = live[i - 1];
    let goal = r.goal;
    if (ahead && ahead.goal < 4 && goal >= ahead.goal && !r.trot) goal = Math.max(r.A, ahead.goal - 1);
    if (r.forced && goal < r.forceBase) goal = r.forceBase;
    r.eff = goal;
    const sp = r.sp * (r.trot ? 0.75 : 1) * dt;
    r.moving = false;
    if (goal > r.A) {
      let lim = BASE;
      if (r.halfway && ballUp && !r.mustRetag) lim = Math.min(BASE, 24);
      if (r.p < lim) {
        r.p = Math.min(lim, r.p + sp);
        r.moving = true;
        r.frame += dt;
      }
      if (r.p >= BASE) {
        r.A += 1;
        r.p = 0;
        touchBase(g, r, r.A);
        if (r.A >= 4) { r.scored = true; runScores(g, r); continue; }
        if (goal > r.A && r.p === 0) { r.p = 0; }
      }
    } else if (r.p > 0) {
      r.p = Math.max(0, r.p - sp);
      r.moving = true;
      r.frame += dt;
      if (r.p === 0) touchBase(g, r, r.A);
    } else if (goal < r.A) {
      // Going back past a base (a retag behind him).
      r.A -= 1;
      r.p = BASE - sp;
      r.moving = true;
    }
  }
}

function touchBase(g, r, k) {
  if (r.mustRetag && k === r.retagBase) r.mustRetag = false;
  if (r.forced && k >= r.forceBase) r.forced = false;
}

function runScores(g, r) {
  const play = g.play;
  play.runs.push(r.id);
  const batter = play.runners.find((x) => x.isBatter);
  scoreRun(g, r.id, batter?.id);
  checkWalkOff(g);
}

/** How long until the defense can have the ball at base k. */
function defenseTime(g, k) {
  const play = g.play;
  const b = play.ball;
  const at = BASES[k];
  if (b.state === 'held') {
    const f = b.holder;
    const d = dist(f, at);
    const wind = f.windup ? Math.max(0, f.windup.at - play.t) : WINDUP + Math.max(0, (f.thinkAt || 0) - play.t);
    return d < 4 ? 0.05 : Math.min(wind + d / f.arm, d / f.sp);
  }
  if (b.state === 'thrown') {
    const land = b.throwTo;
    const tArrive = dist(b, land) / Math.max(30, Math.hypot(b.vx, b.vy));
    const cover = coverFor(play, k);
    return tArrive + (dist(land, at) < 4 ? 0 : 0.3 + dist(land, at) / (cover?.arm || 85));
  }
  const eta = play.eta;
  if (!eta) return 6;
  const remain = Math.max(0, eta.t - (play.t - play.pathAt));
  const f = eta.f;
  return remain + 0.12 + g.diff.react * 0.5 + WINDUP + dist(eta, at) / (f?.arm || 85);
}

/** The computer's (and the assisted person's) baserunning. */
function thinkRunners(g, side) {
  const play = g.play;
  const ballUp = play.ball.state === 'air' && !play.ball.bounced && play.ball.fromBat;
  const human = side === 'human';
  const margin = human ? 0.45 : g.diff.margin;
  for (const r of liveRunners(play)) {
    if (r.trot) continue;
    if (r.mustRetag) { r.goal = r.retagBase; continue; }
    if (human && r.cmd) continue;
    if (ballUp) continue;
    if (r.forced && r.goal < r.forceBase) r.goal = r.forceBase;
    // Heading somewhere: keep going unless the throw will clearly beat him.
    if (r.goal > r.A && !r.forced) {
      const k = r.goal;
      const tRun = runToBase(r, k) / r.sp;
      const tDef = defenseTime(g, k);
      if (tDef + 0.35 < tRun && r.p < BASE * 0.55 && !(r.isBatter && r.A === 0)) r.goal = r.A;
    }
    // At (or nearly at) his goal: take the next base if it's safe.
    const there = r.goal === r.A + 1 ? r.p > BASE - 10 : r.goal === r.A && r.p === 0;
    if (there && r.goal < 4) {
      const k = r.goal + 1;
      const tRun = runToBase(r, k) / r.sp + 0.25;   // rounding the bag costs a step
      const tDef = defenseTime(g, k);
      if (tRun + margin + (k === 3 ? 0.7 : k === 4 ? 0.35 : 0) < tDef) r.goal = k;
    }
  }
}

/** The offense's buttons: B sends, A holds; a direction picks the runner by the base he's headed to. */
function humanRunners(g, inp) {
  const play = g.play;
  const dirBase = inp.held.up ? 2 : inp.held.left ? 3 : inp.held.down ? 4 : inp.held.right ? 1 : 0;
  const pick = (r) => !dirBase || r.A + 1 === dirBase;
  if (inp.pressed.b) {
    for (const r of liveRunners(play)) {
      if (r.trot || r.mustRetag || !pick(r)) continue;
      // Standing (or heading back): go to the next base. Already going: keep going one more.
      r.goal = r.goal > r.A ? Math.min(4, r.goal + 1) : r.A + 1;
      r.cmd = true;
      r.halfway = false;
    }
    emit(g, 'send');
  }
  if (inp.pressed.a) {
    for (const r of liveRunners(play)) {
      if (r.trot || (r.isBatter && r.A === 0) || !pick(r)) continue;
      if (r.forced) continue;
      r.goal = r.A;
      r.cmd = true;
    }
    emit(g, 'hold');
  }
}

// ---- Fielders ----------------------------------------------------------------

function coverFor(play, k) {
  return play.fielders.find((f) => f.cover === k) || null;
}

/** Who covers which base, given who is chasing the ball. */
function assignCovers(g) {
  const play = g.play;
  const by = Object.fromEntries(play.fielders.map((f) => [f.slot, f]));
  const busy = new Set();
  const holder = play.ball.state === 'held' ? play.ball.holder : null;
  if (play.chaser && play.ball.state !== 'held') busy.add(play.chaser);
  if (holder) busy.add(holder);
  for (const f of play.fielders) f.cover = null;
  const right = (play.eta ? play.eta.x : play.ball.x) > 0;
  const want = {
    1: ['1B', 'P', '2B'],
    2: right ? ['SS', '2B', 'P'] : ['2B', 'SS', 'P'],
    3: ['3B', 'SS', 'P', 'LF'],
    4: ['C', 'P']
  };
  for (const k of [1, 4, 2, 3]) {
    for (const slot of want[k]) {
      const f = by[slot];
      if (!f || busy.has(f)) continue;
      // The holder standing on the base counts as covering it.
      f.cover = k;
      busy.add(f);
      break;
    }
  }
  if (holder) {
    for (const k of [1, 2, 3, 4]) if (dist(holder, BASES[k]) < 3) { const c = coverFor(play, k); if (c) c.cover = null; holder.cover = k; }
  }
}

function moveToward(f, pt, dt, speedMult = 1) {
  const d = dist(f, pt);
  if (d < 0.4) { f.moving = false; return true; }
  const s = Math.min(d, f.sp * speedMult * dt);
  f.x += ((pt.x - f.x) / d) * s;
  f.y += ((pt.y - f.y) / d) * s;
  f.moving = true;
  f.frame += dt;
  return false;
}

function moveFielders(g, dt, inp) {
  const play = g.play;
  const b = play.ball;
  const human = humanFields(g);
  for (const f of play.fielders) {
    f.moving = false;
    // A bobble stuns anyone; the first-step reaction only slows the computer's fielders
    // (the person's own fielder moves the moment the pad does).
    if (f.stun > 0) { f.stun -= dt; continue; }
    if (f.react > 0) { f.react -= dt; if (!(human && f === play.controlled)) continue; }
    if (f.windup) continue;
    if (play.award) continue;
    if (human && f === play.controlled) {
      const dx = (inp.held.right ? 1 : 0) - (inp.held.left ? 1 : 0);
      const dy = (inp.held.up ? 1 : 0) - (inp.held.down ? 1 : 0);
      if (dx || dy) {
        if (b.holder === f && inp.held.b) {
          // B + direction with the ball: run to that base.
          const k = inp.held.up ? 2 : inp.held.left ? 3 : inp.held.down ? 4 : 1;
          f.auto = k;
        } else {
          f.auto = null;
          const len = Math.hypot(dx, dy);
          f.x += (dx / len) * f.sp * dt;
          f.y += (dy / len) * f.sp * dt;
          f.moving = true;
          f.frame += dt;
          f.manual = true;
          continue;
        }
      }
      if (f.auto) { moveToward(f, BASES[f.auto], dt); if (dist(f, BASES[f.auto]) < 0.5) f.auto = null; continue; }
      // Hands off the pad: with assist, he runs to the ball (or the base he covers); without, he stands.
      if (b.holder === f) continue;
      // Without assist, a ball left lying around for a while gets picked up anyway.
      const assistNow = g.assist || (b.state !== 'held' && play.t > 7);
      if (!assistNow || f.react > 0) continue;
    }
    if (b.holder === f) {
      if (f.auto) { moveToward(f, BASES[f.auto], dt); if (dist(f, BASES[f.auto]) < 0.5) f.auto = null; }
      continue;
    }
    if (f === play.chaser && b.state !== 'held' && b.state !== 'dead') {
      const tgt = play.eta && play.ball.state !== 'thrown' ? play.eta : b;
      moveToward(f, tgt, dt);
      continue;
    }
    if (f.cover) {
      moveToward(f, coverSpot(f.cover), dt);
      continue;
    }
    // Everyone else: back up the play a little, or drift home.
    const home = f.home;
    if (['LF', 'CF', 'RF', 'LCF', 'RCF'].includes(f.slot) && play.eta && b.state !== 'held') {
      const tgt = { x: home.x + (play.eta.x - home.x) * 0.55, y: home.y + (play.eta.y - home.y) * 0.55 };
      moveToward(f, tgt, dt, 0.8);
    } else {
      moveToward(f, home, dt, 0.5);
    }
  }
}

/** Where a fielder covering base k stands (just in front of the bag). */
function coverSpot(k) {
  const b = BASES[k];
  return { x: b.x * 0.985, y: b.y * 0.985 + (k === 4 ? 0.5 : 0) };
}

/** A fielder gets to the ball. */
function tryCatches(g) {
  const play = g.play;
  const b = play.ball;
  if (b.state === 'held' || b.state === 'dead' || play.award) return;
  for (const f of play.fielders) {
    if (f.stun > 0) continue;
    if (f === b.thrower && play.t - b.throwAt < 0.4) continue;
    // Hard-hit balls are harder to glove.
    const speed = Math.hypot(b.vx, b.vy, b.vh);
    const hard = b.state === 'thrown' ? 0 : clamp((speed - 60) / 70, 0, 1);
    const r = b.state === 'thrown' ? f.cr + 2.6 : (b.state === 'ground' ? f.cr * 0.85 : f.cr) * (1 - 0.45 * hard);
    if (b.h > (b.state === 'ground' ? 3 : b.state === 'thrown' ? REACH + 1.5 : REACH)) continue;
    if (dist(f, b) > r) continue;
    // A fair/foul call on a ball still in the infield goes by where it's touched.
    if (b.fromBat && b.fair === 'pending' && b.bounced) {
      if (!isFair(b)) { b.fair = 'foul'; foulBall(g); return; }
      b.fair = 'fair';
    }
    // Errors: a bobble now and then (more on a wet field, less with range).
    // Rec-league hands: grounders get booted, flies dropped (more on the run), throws short-hopped.
    // The league scores a misplay as a hit, which is a big part of a .500 league average.
    const d = dist(f, b);
    const onTheRun = b.state === 'air' ? clamp((d - 0.55 * r) / (0.45 * r), 0, 1) : 0;
    const base = b.state === 'thrown' ? 0.03 : b.state === 'ground' ? 0.08 + 0.07 * hard : 0.04 + 0.16 * onTheRun;
    const mine = humanFields(g) ? 0.6 : 1;
    const pErr = base * mine * g.cond.err * (1.35 - 0.7 * f.rangeU);
    if (g.rng() < pErr) {
      const a = g.rng() * Math.PI * 2;
      b.vx = Math.cos(a) * 10;
      b.vy = Math.sin(a) * 10;
      b.vh = 0;
      b.h = 0;
      b.state = 'ground';
      b.fromBat = b.fromBat && b.fair === 'pending';
      f.stun = 0.55;
      emit(g, 'bobble');
      predict(g);
      return;
    }
    const caughtFly = b.state === 'air' && !b.bounced && b.fromBat;
    b.state = 'held';
    b.holder = f;
    b.vx = 0; b.vy = 0; b.vh = 0;
    b.lastTouch = f;
    f.thinkAt = play.t + 0.12 + g.diff.react * 0.5;
    f.windup = null;
    play.path = null;
    emit(g, 'catch');
    if (caughtFly) flyOut(g, f);
    if (humanFields(g)) play.controlled = f;
    return;
  }
}

function flyOut(g, f) {
  const play = g.play;
  const batter = play.runners.find((r) => r.isBatter);
  recordOut(g, batter, 'fly');
  play.flyCaught = f.slot;
  // Runners who left must go back and tag.
  for (const r of liveRunners(play)) {
    r.forced = false;
    r.halfway = false;
    r.cmd = false;
    if (r.A === r.start && r.p === 0) continue;
    r.mustRetag = true;
    r.retagBase = r.start;
    r.goal = r.start;
  }
}

function recordOut(g, r, how) {
  const play = g.play;
  if (r.out || r.scored) return;
  r.out = true;
  r.how = how;
  g.outs += 1;
  play.outs.push({ id: r.id, how, base: r.isBatter && r.A === 0 ? 1 : r.forceBase || r.A + 1, batter: r.isBatter });
  pitAdd(g, 'outs');
  emit(g, 'out', { how });
  // A force out removes the force on the runners ahead of him.
  if (how === 'force') for (const x of play.runners) if (x.start > r.start) x.forced = false;
  // Third out: runs that crossed on a force (or the batter before first, or an appeal) don't count.
  if (g.outs >= 3 && (how === 'force' || how === 'appeal' || (r.isBatter && r.A === 0))) {
    const batter = play.runners.find((x) => x.isBatter);
    for (const id of play.runs) unscoreRun(g, id, batter?.id);
    play.runs = [];
    g.walkOff = false;
  }
}

/** Force outs, appeals and tags by whoever has the ball. */
function checkOuts(g) {
  const play = g.play;
  const b = play.ball;
  if (b.state !== 'held' || play.award) return;
  const f = b.holder;
  for (const k of [1, 2, 3, 4]) {
    if (dist(f, BASES[k]) > 2.6) continue;
    for (const r of liveRunners(play)) {
      if (r.forced && r.forceBase === k && r.A < k) recordOut(g, r, 'force');
      else if (r.mustRetag && r.retagBase === k && !(r.A === k && onBase(r))) recordOut(g, r, 'appeal');
    }
  }
  for (const r of liveRunners(play)) {
    if (onBase(r) || r.trot) continue;
    if (r.p > BASE - 0.6) continue;
    const at = runnerXY(r);
    if (dist(f, at) < 2.7) recordOut(g, r, 'tag');
  }
}

// ---- Throws ----------------------------------------------------------------

function throwBall(g, f, k) {
  const play = g.play;
  const b = play.ball;
  const at = coverSpot(k);
  const d = dist(f, at);
  if (d < 3) return false;
  const v = f.arm;
  const sigma = (0.4 + 1.5 * (1 - f.armU)) * (d / 100) * (g.cond.err > 1 ? 1.3 : 1);
  const wild = g.rng() < 0.025 * g.cond.err * (1.3 - 0.6 * f.armU);
  const tx = at.x + gauss(g.rng) * sigma * (wild ? 6 : 1);
  const ty = at.y + gauss(g.rng) * sigma * (wild ? 6 : 1);
  const dd = Math.hypot(tx - f.x, ty - f.y);
  const T = dd / v;
  Object.assign(b, {
    state: 'thrown', holder: null, thrower: f, throwAt: play.t, throwTo: { x: tx, y: ty, k },
    x: f.x, y: f.y, h: 5, vx: (tx - f.x) / T, vy: (ty - f.y) / T, vh: (4 - 5 + 0.5 * GRAV * T * T) / T,
    fromBat: false, bounced: false
  });
  if (b.fair === 'pending') b.fair = 'fair';
  emit(g, 'throw', { k });
  predict(g);
  return true;
}

/** Wind up and throw to base k (the ball leaves WINDUP seconds later). */
function startThrow(g, f, k) {
  if (f.windup || dist(f, coverSpot(k)) < 3) return false;
  f.windup = { k, at: g.play.t + WINDUP };
  f.auto = null;
  emit(g, 'windup', { k });
  return true;
}

/** The lead runner's next base (where a smart throw goes), or null. */
function leadBase(play) {
  const going = liveRunners(play).filter((r) => r.goal > r.A || r.p > 0 || r.mustRetag);
  if (!going.length) return null;
  const lead = going.sort((a, b) => (b.A + b.p / BASE) - (a.A + a.p / BASE))[0];
  return lead.mustRetag ? lead.retagBase : Math.max(lead.goal, lead.A + (lead.p > 0 ? 1 : 0));
}

/** B with no ball: switch to the next fielder, ranked by how soon each can get to the ball. */
function switchFielder(g) {
  const play = g.play;
  const b = play.ball;
  const path = play.path && play.path.length ? play.path : [{ t: 0, x: b.x, y: b.y, h: 0 }];
  const ranked = play.fielders
    .map((f) => ({ f, t: b.state === 'thrown' ? dist(f, b.throwTo || b) : intercept(f, path, 0).t }))
    .sort((p, q) => p.t - q.t)
    .map((o) => o.f);
  const i = ranked.indexOf(play.controlled);
  play.controlled = ranked[(i + 1) % ranked.length];
  play.picked = true;    // keep him until someone has the ball
  emit(g, 'switch');
}

/** The person's throw: right 1B, up 2B, left 3B, down home; nothing = ahead of the lead runner. */
function humanThrow(g, inp) {
  const play = g.play;
  const f = play.ball.holder;
  let k = inp.held.up ? 2 : inp.held.left ? 3 : inp.held.down ? 4 : inp.held.right ? 1 : null;
  if (!k) k = leadBase(play) || (dist(f, BASES[2]) > 60 ? 2 : null);
  if (!k) return;
  startThrow(g, f, Math.min(4, k));
}

/** The computer with the ball: throw (or run) for the best out, else ahead of the runners. */
function cpuHolder(g) {
  const play = g.play;
  const f = play.ball.holder;
  if (play.t < (f.thinkAt || 0)) return;
  if (f.auto || f.windup) return;
  let best = null;
  for (const r of liveRunners(play)) {
    if (r.trot) continue;
    let k = null;
    if (r.mustRetag) k = r.retagBase;
    else if (r.forced) k = r.forceBase;
    else if (!onBase(r) || r.goal > r.A) k = Math.max(r.goal, r.A + 1);
    if (!k || (k === r.A && onBase(r))) continue;
    const tRun = r.mustRetag ? (r.A === k ? r.p : runToBase(r, k)) / r.sp : runToBase(r, k) / r.sp;
    const dB = dist(f, BASES[k]);
    // A throw is only as quick as the man covering gets to the bag.
    const cover = coverFor(play, k);
    const coverEta = cover && cover !== f ? dist(cover, BASES[k]) / cover.sp : Infinity;
    const tThrow = dB < 3 ? 0 : Math.max(WINDUP + 0.05 + dB / f.arm, coverEta);
    const tWalk = dB / f.sp;
    const tag = !r.forced && !r.mustRetag;
    const t = Math.min(tThrow, tWalk) + (tag ? 0.25 : 0);
    const gain = tRun - t;
    if (gain > 0.1 && (!best || k > best.k || (k === best.k && gain > best.gain))) best = { k, gain, walk: tWalk < tThrow && dB < 35 };
  }
  // A runner hung up between bases nearby: chase him down.
  for (const r of liveRunners(play)) {
    if (onBase(r) || r.trot || r.moving) continue;
    if (dist(f, runnerXY(r)) < 30) { f.chase = r; return; }
  }
  if (best) {
    if (best.walk || dist(f, BASES[best.k]) < 3) { f.auto = best.k; f.thinkAt = play.t + 0.25; return; }
    startThrow(g, f, best.k);
    return;
  }
  const k = leadBase(play);
  if (k && dist(f, BASES[k]) > 3) { startThrow(g, f, k); return; }
  // Nobody running: get it back to the infield.
  if (Math.hypot(f.x, f.y - 50) > 110) { startThrow(g, f, 2); return; }
  f.thinkAt = play.t + 0.3;
}

// ---- One frame of the live ball ------------------------------------------

function fieldView(g, dt, inp) {
  const play = g.play;
  play.t += dt;
  const b = play.ball;
  if (play.ended) {
    if (play.t >= play.endAt) endPlay(g);
    return;
  }
  // Inputs.
  if (humanFields(g) && !play.award) {
    if (b.state === 'held' && b.holder === play.controlled && inp.pressed.a) humanThrow(g, inp);
    // B without the ball: take over the next fielder (nearest the ball first, then on down).
    else if (inp.pressed.b && b.holder !== play.controlled) switchFielder(g);
  }
  if (humanBats(g) && !play.award) humanRunners(g, inp);
  // Who the person controls: the ball carrier, the throw's target, or whoever's nearest the ball.
  if (humanFields(g)) {
    if (b.state === 'held') { play.controlled = b.holder; play.picked = false; }
    else if (b.state !== 'thrown' && !play.picked && play.chaser && play.controlled !== play.chaser) {
      const cur = play.controlled;
      const curEta = cur ? intercept(cur, play.path || [], 0).t : Infinity;
      const best = play.eta?.t ?? Infinity;
      if (!cur || curEta > best + 0.45) play.controlled = play.chaser;
    }
  }
  // The computer's side of things.
  if (b.state === 'held' && b.holder.windup && play.t >= b.holder.windup.at) {
    const f = b.holder;
    const k = f.windup.k;
    f.windup = null;
    throwBall(g, f, k);
  }
  if (!humanFields(g) && b.state === 'held' && !play.award) cpuHolder(g);
  if (!humanBats(g)) thinkRunners(g, 'cpu');
  else if (g.assist) thinkRunners(g, 'human');
  else {
    for (const r of liveRunners(play)) if (r.mustRetag) r.goal = r.retagBase;
  }
  if (play.t - play.pathAt > 0.25 && b.state !== 'held') predict(g);
  assignCovers(g);
  moveFielders(g, dt, inp);
  // The computer chasing a hung-up runner.
  for (const f of play.fielders) {
    if (f.chase && b.holder === f && !humanFields(g)) {
      if (f.chase.out || onBase(f.chase)) f.chase = null;
      else moveToward(f, runnerXY(f.chase), dt);
    }
  }
  moveRunners(g, dt);
  if (b.state === 'held') { b.x = b.holder.x; b.y = b.holder.y; b.h = 4; }
  // Ball.
  if (b.state !== 'held' && b.state !== 'dead') {
    const ev = ballStep(b, dt, g);
    if (ev?.type === 'hr' || ev?.type === 'gtr' || ev?.type === 'grd') { award(g, ev.type, ev.where); return; }
    if (ev?.type === 'wall') { emit(g, 'wall'); predict(g); }
    if (ev?.type === 'land' && b.fromBat) {
      emit(g, 'land');
      if (b.fair === 'pending' && Math.hypot(b.x, b.y) > BASE + 1) b.fair = isFair(b) ? 'fair' : 'foul';
      if (b.fair === 'foul') { foulBall(g); return; }
      predict(g);
    }
    if (b.fromBat && b.fair === 'pending' && b.bounced) {
      const far = Math.hypot(b.x, b.y) > BASE + 1;
      const stopped = b.state === 'ground' && b.vx === 0 && b.vy === 0;
      if (far || stopped) {
        b.fair = isFair(b) ? 'fair' : 'foul';
        if (b.fair === 'foul') { foulBall(g); return; }
      }
    }
    // A thrown ball nobody caught: it's loose.
    if (b.state === 'ground' && !b.fromBat && b.thrower) b.thrower = null;
  }
  tryCatches(g);
  if (play.foul) return;
  checkOuts(g);
  checkPlayOver(g, dt);
}

function foulBall(g) {
  const play = g.play;
  play.foul = true;
  play.ball.state = 'dead';
  emit(g, 'foul');
  play.ended = true;
  play.endAt = play.t + 0.9;
  banner(g, 'FOUL BALL', { color: '#ffffff', ms: 900 });
}

/** Out of play: a home run, the gap triple, or a ground-rule double. Everyone trots. */
function award(g, type, where = '') {
  const play = g.play;
  play.award = type;
  play.awardRule = type === 'hr' ? null : ruleText(g.park, type === 'gtr' ? 'gtr' : where || 'dead');
  play.ball.state = 'dead';
  const n = type === 'hr' ? 4 : type === 'gtr' ? 3 : 2;
  for (const r of liveRunners(play)) {
    r.trot = true;
    r.mustRetag = false;
    r.halfway = false;
    r.goal = Math.min(4, r.isBatter ? n : r.start + n);
    if (r.goal < r.A) r.goal = r.A;
  }
  const rule = play.awardRule;
  banner(g, rule ? rule[0] : 'HOME RUN!', { color: type === 'hr' ? '#ffd84a' : '#9fe870', ms: 2200, sub: rule ? rule[1] : 'Over the fence' });
  emit(g, type === 'hr' ? 'homer' : 'award');
}

function checkPlayOver(g, dt) {
  const play = g.play;
  const b = play.ball;
  if (g.outs >= 3) return finishPlay(g, 0.8);
  if (play.award) {
    if (liveRunners(play).every((r) => onBase(r) && r.A >= r.goal)) finishPlay(g, 0.6);
    return;
  }
  if (play.t > 45) return finishPlay(g, 0.2);
  if (b.state !== 'held') { play.calm = 0; return; }
  const moving = liveRunners(play).some((r) => !onBase(r) || (r.eff ?? r.goal) !== r.A || r.mustRetag);
  if (moving) { play.calm = 0; return; }
  play.calm += dt;
  const near = Math.hypot(b.holder.x, b.holder.y - 40) < 95;
  if (play.calm > (near ? 0.35 : 1.4)) finishPlay(g, 0.5);
}

function finishPlay(g, wait) {
  const play = g.play;
  if (play.ended) return;
  play.ended = true;
  play.endAt = play.t + wait;
  classify(g);
}

/** What happened, for the banner, the log and the box score. */
function classify(g) {
  const play = g.play;
  const batterR = play.runners.find((r) => r.isBatter);
  const batter = batTeam(g).roster[batterR.id];
  const box = batTeam(g).box[batter.id];
  const outs = play.outs.length;
  const batterOut = batterR.out;
  const forceOther = play.outs.some((o) => !o.batter && o.how === 'force');
  const reached = batterR.scored ? 4 : batterR.A;
  let text;
  let color = '#ffffff';
  let kind = 'out';
  if (play.award) {
    kind = play.award === 'hr' ? 'hr' : play.award === 'gtr' ? 't' : 'd';
  } else if (!batterOut && reached >= 1 && !forceOther) {
    kind = reached >= 4 ? 'hr' : reached === 3 ? 't' : reached === 2 ? 'd' : 's';
  } else if (!batterOut && reached >= 1) {
    kind = 'fc';
  }
  box.ab += 1;
  if (['s', 'd', 't', 'hr'].includes(kind)) {
    box.h += 1;
    batTeam(g).hits += 1;
    pitAdd(g, 'h');
    if (kind === 'd') box.d += 1;
    if (kind === 't') box.t += 1;
    if (kind === 'hr') box.hr += 1;
  }
  const name = batter.name;
  const slot = play.flyCaught;
  if (kind === 'hr') {
    text = play.award === 'hr' ? 'HOME RUN!' : 'INSIDE-THE-PARK HR!';
    color = '#ffd84a';
  } else if (kind === 't') { text = play.awardRule ? play.awardRule[0] : 'TRIPLE!'; color = '#9fe870'; }
  else if (kind === 'd') { text = play.awardRule ? play.awardRule[0] : 'DOUBLE!'; color = '#9fe870'; }
  else if (kind === 's') { text = 'SINGLE'; color = '#9fe870'; }
  else if (outs >= 3) { text = 'TRIPLE PLAY!'; color = '#ff7a6b'; }
  else if (outs === 2) { text = 'DOUBLE PLAY'; color = '#ff7a6b'; }
  else if (kind === 'fc') { text = "FIELDER'S CHOICE"; color = '#ff7a6b'; }
  else if (!batterOut) { text = 'SAFE'; color = '#9fe870'; }
  else { text = slot ? 'FLY OUT' : batterR.how === 'tag' ? 'TAGGED OUT' : 'OUT'; color = '#ff7a6b'; }
  const runs = play.runs.length;
  const words = {
    hr: play.award === 'hr' ? 'homers over the fence' : 'circles the bases: an inside-the-park home run',
    t: play.awardRule ? play.awardRule[2] : 'triples',
    d: play.awardRule ? play.awardRule[2] : 'doubles',
    s: 'singles',
    fc: 'reaches on a fielder\'s choice',
    out: slot ? `flies out to ${slot}` : batterR.how === 'tag' ? 'is tagged out' : batterR.how === 'force' ? 'is thrown out' : 'is out'
  }[kind];
  say(g, `${name} ${words}${runs ? `; ${runs} run${runs > 1 ? 's' : ''} score${runs > 1 ? '' : 's'}` : ''}.`);
  banner(g, text, { color, sub: runs ? `${runs} RUN${runs > 1 ? 'S' : ''} SCORE${runs > 1 ? '' : 'S'}` : '', ms: 1500 });
  play.result = kind;
}

/** Back to the pitch view: put everyone on the bases. */
function endPlay(g) {
  const play = g.play;
  if (play.foul) {
    // Caught foul pops are outs already; otherwise it's a strike (or the third one).
    g.view = 'pitch';
    const pa = g.pa;
    const c = nextCount(g.count, 'foul');
    g.count = { balls: c.balls, strikes: c.strikes };
    pa.phase = 'after';
    pa.t = 0;
    pa.wait = 0.35;
    pa.call = 'FOUL';
    pa.next = 'pitch';
    if (c.done === 'K') {
      const batter = currentBatter(g);
      const box = batTeam(g).box[batter.id];
      box.ab += 1;
      box.so += 1;
      pitAdd(g, 'so');
      pitAdd(g, 'outs');
      g.outs += 1;
      banner(g, 'FOUL OUT', { color: '#ff7a6b' });
      say(g, `${batter.name} fouls off strike three: out.`);
      pa.next = g.outs >= 3 ? 'half' : 'pa';
      pa.wait = 1;
    }
    g.play = null;
    return;
  }
  const bases = [null, null, null];
  for (const r of liveRunners(play)) {
    const k = r.A;
    if (k >= 1 && k <= 3) {
      if (bases[k - 1]) {
        // Two on one base (it shouldn't happen): the trailing runner goes back one.
        if (k > 1 && !bases[k - 2]) bases[k - 2] = r.id;
      } else bases[k - 1] = r.id;
    }
  }
  g.bases = bases;
  g.play = null;
  g.view = 'pitch';
  if (g.walkOff && checkEnd(g)) return;
  if (g.outs >= 3) { endHalf(g); return; }
  nextBatter(g);
}

// ---------------------------------------------------------------------------
// Managing: substitutions, pitching changes, fatigue
// ---------------------------------------------------------------------------
// The league's way: a sub takes the man's spot in the order and in the field,
// and the man taken out is done for the day. Changes happen between pitches
// (not with the ball in play). Pinch-hitting for the man at the plate keeps
// the count; subbing for a runner on base is a pinch runner.

/** Fatigue curve: a pitcher is fresh for 45 pitches (rating 20) to 85 (rating 80), then tires over 40 more. */
export const FATIGUE = Object.freeze({ fresh: [45, 85], over: 40, max: 1.5, miss: 0.7, cpuPull: 0.6 });

/** How tired a pitcher is: 0 fresh, 1 gassed (up to 1.5). */
export function fatigueOf(g, side, id) {
  const t = g.teams[side];
  const p = t.roster[id];
  if (!p) return 0;
  const n = t.pitLines[id]?.pitches || 0;
  const fresh = FATIGUE.fresh[0] + (FATIGUE.fresh[1] - FATIGUE.fresh[0]) * unit(p.ratings.pitch);
  return clamp((n - fresh) / FATIGUE.over, 0, FATIGUE.max);
}

/** Can the lineup change right now? Between pitches only. */
export const canManage = (g) => !g.over && g.view === 'pitch' && !!g.pa && g.pa.phase === 'ready';

/** Players on the bench (not in the lineup, not taken out). */
export function benchOf(g, side) {
  const t = g.teams[side];
  return Object.keys(t.roster).filter((id) => !t.lineup.includes(id) && !t.removed.includes(id));
}

/** Where a player is playing ('P', 'SS', ...), or ''. */
export function slotOf(g, side, id) {
  const t = g.teams[side];
  return Object.keys(t.field).find((s) => t.field[s] === id) || '';
}

function doSubIn(g, side, outId, inId, why = '') {
  const t = g.teams[side];
  const i = t.lineup.indexOf(outId);
  if (i < 0 || !benchOf(g, side).includes(inId)) return false;
  t.lineup[i] = inId;
  const slot = slotOf(g, side, outId);
  if (slot) t.field[slot] = inId;
  t.removed.push(outId);
  if (!t.appeared.includes(inId)) t.appeared.push(inId);
  if (slot === 'P') usePitcher(t, inId);
  const name = t.roster[inId].name;
  const out = t.roster[outId].name;
  // At the plate or on base right now?
  if (side === g.half) {
    const b = g.bases.indexOf(outId);
    if (b >= 0) {
      g.bases[b] = inId;
      say(g, `${name} pinch-runs for ${out}.`);
      banner(g, 'PINCH RUNNER', { color: '#ffffff', sub: name.toUpperCase(), ms: 1400 });
      return true;
    }
    if (g.pa && g.pa.batter === outId) {
      g.pa.batter = inId;
      g.pa.bats = batsFor(t.roster[inId]);
      say(g, `${name} pinch-hits for ${out}.`);
      banner(g, 'PINCH HITTER', { color: '#ffffff', sub: name.toUpperCase(), ms: 1400 });
      return true;
    }
  }
  if (slot === 'P' && side !== g.half && g.pa) g.pa.pitcher = inId;
  say(g, `${why || 'Substitution'}: ${name} replaces ${out}${slot ? ` at ${slot}` : ''}.`);
  banner(g, why ? why.toUpperCase() : 'SUBSTITUTION', { color: '#ffffff', sub: name.toUpperCase(), ms: 1400 });
  return true;
}

function doSwap(g, side, aId, bId, why = '') {
  const t = g.teams[side];
  const a = slotOf(g, side, aId);
  const b = slotOf(g, side, bId);
  if (!a || !b || a === b) return false;
  t.field[a] = bId;
  t.field[b] = aId;
  if (a === 'P' || b === 'P') {
    usePitcher(t, t.field.P);
    if (side !== g.half && g.pa) g.pa.pitcher = t.field.P;
  }
  say(g, `${why || 'Switch'}: ${t.roster[bId].name} to ${a}, ${t.roster[aId].name} to ${b}.`);
  banner(g, why ? why.toUpperCase() : 'SWITCH', { color: '#ffffff', sub: `${t.roster[bId].name.toUpperCase()} TO ${a}`, ms: 1400 });
  return true;
}

/** A bench player replaces outId (batting spot and field spot). */
export function substitute(g, side, outId, inId) {
  if (!canManage(g)) return false;
  return doSubIn(g, side, outId, inId);
}

/** Two players in the field trade positions. */
export function switchPositions(g, side, aId, bId) {
  if (!canManage(g)) return false;
  return doSwap(g, side, aId, bId);
}

/** New pitcher: from the bench (he takes the pitcher's spot), or a fielder (they trade places). */
export function changePitcher(g, side, inId) {
  if (!canManage(g)) return false;
  const t = g.teams[side];
  const cur = t.field.P;
  if (inId === cur) return false;
  emit(g, 'manage');
  return slotOf(g, side, inId) ? doSwap(g, side, cur, inId, 'Pitching change') : doSubIn(g, side, cur, inId, 'Pitching change');
}

/** The computer's manager: gets a tired pitcher out if there's a decent arm left. */
function cpuManage(g) {
  const side = 1 - g.half;
  if (g.human === side || g.over) return;
  const t = g.teams[side];
  const cur = t.field.P;
  if (fatigueOf(g, side, cur) < FATIGUE.cpuPull) return;
  const curPitch = t.roster[cur].ratings.pitch;
  const options = [...benchOf(g, side), ...t.lineup.filter((id) => id !== cur)]
    .filter((id) => fatigueOf(g, side, id) === 0 && !(t.pitLines[id]?.pitches > 0))
    .sort((a, b) => t.roster[b].ratings.pitch - t.roster[a].ratings.pitch);
  const best = options[0];
  if (!best || t.roster[best].ratings.pitch < curPitch - 12) return;
  if (slotOf(g, side, best)) doSwap(g, side, cur, best, 'Pitching change');
  else doSubIn(g, side, cur, best, 'Pitching change');
}

// ---------------------------------------------------------------------------
// The step
// ---------------------------------------------------------------------------

const NO_INPUT = Object.freeze({ held: {}, pressed: {} });

/** Advance the game by dt seconds. */
export function step(g, dt, input = NO_INPUT) {
  if (g.over || g.paused) return;
  const inp = { held: input.held || {}, pressed: input.pressed || {} };
  g.t += dt;
  if (g.banner && g.t > g.banner.until) g.banner = null;
  if (g.view === 'intro') {
    g.introT += dt;
    if (inp.pressed.a || inp.pressed.start || g.introT > (g.human === null ? 3 : 12)) {
      g.view = 'pitch';
      banner(g, 'PLAY BALL!', { color: '#ffd84a', ms: 1200 });
      emit(g, 'half');
    }
    return;
  }
  if (g.view === 'pitch') pitchView(g, dt, inp);
  else if (g.view === 'field') fieldView(g, dt, inp);
}

/** Drain the events since the last call (sounds, shakes). */
export function takeEvents(g) {
  const e = g.events;
  g.events = [];
  return e;
}

/** Innings pitched as "4.2". */
export const ipText = (outs) => `${Math.floor(outs / 3)}.${outs % 3}`;
