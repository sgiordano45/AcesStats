// js/features/iq/engine.js
// Softball IQ: the play engine behind Base Running IQ (iq-baserunning.html)
// and Defense IQ (iq-defense.html). One ball in play, played out in feet and
// seconds: the hit, the fielder getting to it, throws, relays, tags, forces,
// tag-ups and runs. Pure state + step(), no DOM, so the page draws it
// (view.js) and the grader replays the same play with every other choice.
//
//   const g = createPlay(scenario, { userPolicy?, defChoice? });
//   while (!g.done) step(g, DT);
//
// Field coordinates match js/domain/sim-engine.js: home plate (0,0), y toward
// center field, x toward right field, h is height.
//
// League rules that matter here: slow pitch, so runners can't leave until
// the ball is hit (everyone starts on the bag). Fly balls caught with fewer
// than two outs need a tag-up. A run doesn't count when the third out of the
// play is a force or the batter before he reaches first.
//
// Everything is deterministic across browsers (the daily plays have to be the
// same for everyone): only + - * / and sqrt, our own sine, a fixed time step.

import { FIELDS } from '../../domain/sim-engine.js';

export const DT = 1 / 60;
export const BASE = 65;
const BD = BASE / Math.SQRT2;
/** Home, first, second, third, home again (4 is where runs score). */
export const BASES = Object.freeze([
  { x: 0, y: 0 }, { x: BD, y: BD }, { x: 0, y: 2 * BD }, { x: -BD, y: BD }, { x: 0, y: 0 }
]);
export const BASE_NAMES = ['home', 'first', 'second', 'third', 'home'];
export const BASE_SHORT = ['H', '1B', '2B', '3B', 'H'];

const TAG = 0.2;          // catch the throw and put the tag on
const STEP_ON = 0.05;     // catch the throw and touch the bag (a force or an appeal)
const REACT = 0.3;        // fielders and runners reading the ball off the bat
const RELAY = 0.5;        // catch a throw and get rid of it
const OF = new Set(['LF', 'LCF', 'CF', 'RCF', 'RF']);
export const isOF = (s) => OF.has(s);
// Catch (or field) it, set the feet, throw. Rec-league outfielders crow-hop.
export const releaseOf = (slot) => (isOF(slot) ? 0.9 : slot === 'C' ? 0.55 : 0.65);

// ---------------------------------------------------------------------------
// Deterministic math
// ---------------------------------------------------------------------------
const PI = 3.141592653589793;
const HALF_PI = PI / 2;
const TWO_PI = 2 * PI;
export function dsin(x) {
  let v = x - TWO_PI * Math.round(x / TWO_PI);
  if (v > HALF_PI) v = PI - v;
  else if (v < -HALF_PI) v = -PI - v;
  const v2 = v * v;
  let term = v;
  let sum = v;
  for (let n = 1; n <= 9; n += 1) {
    term *= -v2 / ((2 * n) * (2 * n + 1));
    sum += term;
  }
  return sum;
}
export const dcos = (x) => dsin(x + HALF_PI);
export const dist = (a, b) => { const dx = a.x - b.x; const dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** Angle a in degrees from straightaway center (left negative), r feet. */
export function polarD(a, r) {
  const rad = (a * PI) / 180;
  return { x: r * dsin(rad), y: r * dcos(rad) };
}
export const dirOf = (a) => { const rad = (a * PI) / 180; return { x: dsin(rad), y: dcos(rad) }; };

/** Seeded random numbers (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Where a runner is: pos 0..4 along the base paths. */
export function runnerXY(pos) {
  if (pos >= 4) return { ...BASES[4] };
  const p = Math.max(0, pos);
  const i = Math.floor(p);
  const t = p - i;
  const a = BASES[i];
  const b = BASES[i + 1];
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

// Feet along the ray from home in direction d to segment [p, q], or null.
function rayHit(d, [p, q]) {
  const ex = q.x - p.x;
  const ey = q.y - p.y;
  const den = d.x * ey - d.y * ex;
  if (Math.abs(den) < 1e-9) return null;
  const t = (p.x * ey - p.y * ex) / den;
  const s = (p.x * d.y - p.y * d.x) / den;
  return t > 0 && s >= 0 && s <= 1 ? t : null;
}
/** How far a ball can roll along direction d: the fence, or a ground-rule spot ({ feet, special }). */
export function deepAlong(pk, d) {
  let best = { feet: 330, special: null };
  const test = (seg, special) => { const t = rayHit(d, seg); if (t !== null && t < best.feet) best = { feet: t, special }; };
  (pk.fence || []).forEach((s) => test(s, null));
  if (pk.gap) test(pk.gap, 'gap');
  (pk.dead || []).forEach((s) => test(s, 'dead'));
  if (pk.corner) test(pk.corner, 'dead');
  return best;
}
/** A fielder's normal spot in this park. */
export function spotOf(pk, slot) {
  if (slot === 'C') return { x: 0, y: -7 };
  const s = pk.spots[slot];
  return polarD(s.a, s.r);
}

// ---------------------------------------------------------------------------
// Run expectancy: runs still to come in the inning, by outs and base state.
// Major-league values scaled up for slow pitch; only the order matters here.
// Index: bases bitmask (1 = first, 2 = second, 4 = third).
// ---------------------------------------------------------------------------
const RE = [
  [0.48, 0.86, 1.10, 1.44, 1.35, 1.78, 1.96, 2.29],
  [0.25, 0.51, 0.66, 0.88, 0.95, 1.13, 1.38, 1.54],
  [0.10, 0.22, 0.32, 0.43, 0.35, 0.48, 0.58, 0.75]
].map((row) => row.map((v) => v * 1.5));
export const runExpectancy = (outs, mask) => (outs >= 3 ? 0 : RE[outs][mask]);

// ---------------------------------------------------------------------------
// The hit
// ---------------------------------------------------------------------------
const GRAV = 32;

/**
 * Plan the ball off the bat from the scenario's hit spec:
 *   ground: { type: 'ground', angle, speed }        (speed ft/s off the bat)
 *   air:    { type: 'fly' | 'liner' | 'pop', angle, dist }
 * and work out who gets to it, where and when.
 */
function planHit(g) {
  const spec = g.sc.hit;
  const d = dirOf(spec.angle);
  const deep = deepAlong(g.pk, d);
  const fielders = Object.values(g.fielders).filter((f) => f.slot !== 'C');
  const need = (f, p, slack = 3) => REACT + Math.max(0, dist(f.home, p) - slack) / f.speed;
  const at = (s) => ({ x: d.x * s, y: d.y * s });

  // Earliest point along a rolling path that some fielder gets to.
  const roll = (s0, t0, v0, decel) => {
    const tStop = v0 / decel;
    const sAt = (u) => { const uu = Math.min(u, tStop); return Math.min(deep.feet - 4, s0 + v0 * uu - 0.5 * decel * uu * uu); };
    for (let u = 0; u <= tStop + 8; u += 0.02) {
      const p = at(sAt(u));
      let best = null;
      for (const f of fielders) {
        const n = need(f, p);
        if (n <= t0 + u && (!best || n < best.n)) best = { f, n };
      }
      if (best) return { slot: best.f.slot, tPick: t0 + u, pick: p, s0, t0, v0, decel, tStop, sMax: deep.feet - 4, reach: sAt(u) };
    }
    return null;
  };

  if (spec.type === 'ground') {
    const v0 = spec.speed;
    const decel = 16;
    const r = roll(0, 0, v0, decel);
    const reach = r ? r.reach : 0;
    return { type: 'ground', air: false, angle: spec.angle, dir: d, caught: false, hang: 0, land: at(0), ...r,
      special: reach >= deep.feet - 5 ? deep.special : null };
  }

  const distFt = spec.dist;
  const land = at(distFt);
  const hang = spec.type === 'pop' ? 3.4 + distFt / 200
    : spec.type === 'liner' ? 0.55 + distFt / 150
      : 1.9 + distFt / 105;
  const peak = spec.type === 'liner' ? Math.min(18, 2 + (GRAV * hang * hang) / 16) : (GRAV * hang * hang) / 8;
  // Can anyone catch it?
  let catcher = null;
  for (const f of fielders) {
    const n = need(f, land, 4);
    if (n <= hang && (!catcher || n < catcher.n)) catcher = { f, n };
  }
  if (catcher && !spec.drop) {
    return { type: spec.type, air: true, angle: spec.angle, dir: d, caught: true, land, hang, peak,
      slot: catcher.f.slot, tPick: hang, pick: land, special: distFt >= deep.feet ? 'over' : null };
  }
  // It falls in: it skips on from where it landed.
  const v0 = spec.type === 'liner' ? 42 : spec.type === 'pop' ? 10 : 26;
  const r = roll(distFt, hang, v0, 12);
  return { type: spec.type, air: true, angle: spec.angle, dir: d, caught: false, land, hang, peak, ...r,
    special: distFt >= deep.feet ? 'over' : (r && r.reach >= deep.feet - 5 ? deep.special : null) };
}

/** Where the ball is at time t (before anyone has it). */
export function hitBallAt(h, t) {
  if (h.air && t <= h.hang) {
    const u = clamp(t / h.hang, 0, 1);
    const end = h.caught ? 5 : 0;
    return { x: h.land.x * u, y: h.land.y * u, h: 3 + (end - 3) * u + 4 * h.peak * u * (1 - u) };
  }
  if (!h.v0) return { ...h.pick, h: 0 };
  const u = Math.min(Math.max(0, t - h.t0), h.tStop);
  const s = Math.min(h.sMax, h.s0 + h.v0 * u - 0.5 * h.decel * u * u);
  const hop = !h.air && t < 0.5 ? 3 * dsin((PI * t) / 0.5) : 0;
  return { x: h.dir.x * s, y: h.dir.y * s, h: hop };
}

// ---------------------------------------------------------------------------
// Setting up a play
// ---------------------------------------------------------------------------

/**
 * @param {object} sc  the scenario (scenarios.js): { park, outs, slots, fielders, spots?, runners, hit, user }
 *   runners: [{ start, speed, policy, user? }] with the batter as start 0
 *   user: 'run' (the person runs the runner with user: true) or 'def' (the person
 *   decides where the fielder who gets the ball throws it)
 * @param {object} [opts]
 *   userPolicy  run the user's runner by this policy (the grader, a replay)
 *   defChoice   the throw the defense makes on its first decision (the grader, a replay)
 */
export function createPlay(sc, opts = {}) {
  const pk = FIELDS[sc.park] || FIELDS.senior;
  const g = {
    sc, pk, t: 0, outs0: sc.outs, outs: sc.outs, outList: [], scored: [], events: [],
    done: false, end: '', fielders: {}, runners: [], ball: null, cover: {}, cutSlot: null,
    catchT: null, landT: null, firstThrow: null, lastActive: 0, decideAt: Infinity,
    userDecided: false, userChoice: null, userChoiceT: null, autoUser: false, def: sc.user === 'def',
    firstPick: null, userWait: null
  };
  for (const slot of sc.slots) {
    const home = sc.spots?.[slot] || spotOf(pk, slot);
    const r = sc.fielders?.[slot] || {};
    g.fielders[slot] = { slot, x: home.x, y: home.y, home: { ...home }, speed: r.speed || 19.5, arm: r.arm || 75, goal: null, frame: 0 };
  }
  sc.runners.forEach((s, i) => {
    g.runners.push({
      i, id: s.id || `run${i}`, start: s.start, pos: s.start, want: s.start, target: s.start,
      speed: s.speed || 22.5, speedLabel: s.speedLabel || 'avg', policy: s.policy || { type: 'hold' }, user: !!s.user, ai: !s.user,
      forced: false, mustRetouch: false, out: false, scored: false, fired: false,
      goTaps: [], lastGo: null, moved: 0, frame: 0
    });
  });
  // Forces: a runner is forced when every base behind him is taken.
  const taken = new Set(g.runners.map((r) => r.start));
  for (const r of g.runners) {
    let f = true;
    for (let b = 0; b < r.start; b += 1) if (!taken.has(b)) f = false;
    r.forced = f;
  }
  if (opts.userPolicy) {
    const u = g.runners.find((r) => r.user);
    if (u) { u.policy = opts.userPolicy; u.ai = true; u.noExtras = true; }
    g.autoUser = true;
  }
  if (opts.defChoice) { g.userChoice = opts.defChoice; g.userChoiceT = -1; }
  g.hit = planHit(g);
  assignFielders(g);
  g.ball = { state: 'hit' };
  return g;
}

/** Bases a fielder covers, the cutoff man, and where everyone heads at contact. */
function assignFielders(g) {
  const h = g.hit;
  const F = g.fielders;
  const slot = h.slot;
  const free = (s) => F[s] && s !== slot;
  const right = h.pick.x > 0;
  const cover = {};
  cover[1] = free('1B') ? '1B' : 'P';
  let cut = null;
  if (isOF(slot)) {
    cut = right ? '2B' : 'SS';
    cover[2] = right ? 'SS' : '2B';
  } else if (slot === 'SS') cover[2] = '2B';
  else if (slot === '2B') cover[2] = 'SS';
  else cover[2] = right ? 'SS' : '2B';
  cover[3] = free('3B') ? '3B' : (free('SS') && cover[2] !== 'SS' ? 'SS' : 'P');
  cover[4] = free('C') ? 'C' : 'P';
  g.cover = cover;
  g.cutSlot = cut && free(cut) ? cut : null;
  F[slot].goal = { ...h.pick };
  for (let b = 1; b <= 4; b += 1) {
    const s = cover[b];
    if (F[s] && s !== slot) F[s].goal = { ...BASES[b] };
  }
  if (g.cutSlot) F[g.cutSlot].goal = cutPoint(g);
}

/** The cutoff man lines up between the outfielder and the base the lead runner is heading for. */
function cutPoint(g) {
  const lead = Math.max(0, ...g.runners.filter((r) => r.start > 0).map((r) => r.start));
  const b = lead >= 2 ? 4 : lead === 1 ? 3 : 2;
  const base = BASES[b];
  const p = g.hit.pick;
  const D = dist(p, base);
  const f = clamp(90 / Math.max(1, D), 0.38, 0.62);
  return { x: base.x + (p.x - base.x) * f, y: base.y + (p.y - base.y) * f, toward: b };
}

// ---------------------------------------------------------------------------
// The person's controls
// ---------------------------------------------------------------------------

/** Base running: GO. Head for the next base (tap again while running to keep going). */
export function userGo(g) {
  const r = g.runners.find((x) => x.user);
  if (!r || r.out || r.scored || g.done || g.t <= 0) return false;
  r.goTaps.push(g.t);
  if (r.mustRetouch) return false;
  const onBag = Math.abs(r.pos - Math.round(r.pos)) < 1e-6;
  if (r.target > r.pos + 1e-6) r.want = Math.min(4, r.target + 1);
  else if (onBag) r.want = Math.min(4, Math.round(r.pos) + 1);
  else r.want = Math.min(4, Math.ceil(r.pos));
  if (r.lastGo === null) r.lastGo = g.t;
  return true;
}
/** Base running: BACK. Stop at (or get back to) the last base. */
export function userBack(g) {
  const r = g.runners.find((x) => x.user);
  if (!r || r.out || r.scored || g.done || g.t <= 0) return false;
  if (r.start === 0 && r.pos < 1) return false;           // the batter has to run
  if (r.target > r.pos + 1e-6) r.want = Math.max(Math.floor(r.pos + 1e-6), r.start === 0 ? 1 : 0);
  return true;
}
/** Defense: where the fielder who gets the ball throws it ('1'..'4', 'cut', 'hold'). */
export function userThrow(g, choice) {
  if (!g.def || g.userDecided || g.done || g.t <= 0) return false;
  g.userChoice = choice;
  g.userChoiceT = g.t;
  return true;
}

// ---------------------------------------------------------------------------
// Stepping
// ---------------------------------------------------------------------------

const active = (g) => g.runners.filter((r) => !r.out && !r.scored);

/** The furthest base a runner may aim for: not past the runner ahead of him. */
function capFor(g, r) {
  let cap = 4;
  for (const o of g.runners) {
    if (o === r || o.out || o.scored || o.start <= r.start) continue;
    const ahead = o.target >= o.pos ? Math.ceil(o.target - 1e-6) : Math.floor(o.pos + 1e-6);
    cap = Math.min(cap, ahead - 1);
  }
  return cap;
}

function fire(g, r, b) {
  r.want = clamp(b, r.start, 4);
  r.fired = true;
  if (r.lastGo === null && b > r.pos) r.lastGo = g.t;
}

/** How long until the ball could get to base b from where it is now (seconds from now). */
function ballEta(g, b) {
  const to = BASES[b];
  const B = g.ball;
  if (B.state === 'thrown') {
    if (B.base === b) return B.arrive - g.t;
    const recv = g.fielders[B.toSlot];
    return (B.arrive - g.t) + RELAY + dist(B.to, to) / armOf(recv, dist(B.to, to));
  }
  if (B.state === 'held') {
    const f = g.fielders[B.slot];
    const wait = Math.max(0, g.decideAt - g.t);
    return wait + dist(f, to) / armOf(f, dist(f, to));
  }
  // Still in play: whoever gets it, then the throw.
  const h = g.hit;
  return Math.max(0, h.tPick - g.t) + releaseOf(h.slot) + dist(h.pick, to) / armOf(g.fielders[h.slot], dist(h.pick, to));
}
// Long throws come in slower (arc, or a hop).
const armOf = (f, d) => f.arm * (d > 120 ? Math.max(0.75, 1 - 0.0012 * (d - 120)) : 1);

/** A smart runner's read: the most bases he can take before the throw beats him. */
function autoK(g, r, maxK, aggr) {
  for (let k = maxK; k >= 1; k -= 1) {
    const b = r.start + k;
    if (b > 4) continue;
    const arr = 0.15 + (b - r.pos) * BASE / r.speed;
    if (arr + aggr < ballEta(g, b) + TAG) return k;
  }
  return r.forced || r.start === 0 ? 1 : 0;
}

/** AI runners (and the grader's stand-in for the person) follow their policy. */
function applyPolicy(g, r) {
  const p = r.policy || { type: 'hold' };
  const t = g.t;
  const h = g.hit;
  if (r.start === 0 && t >= 0.1 && r.want < 1) r.want = 1;   // the batter always runs
  const k = p.k || 1;
  if (!r.fired) {
    const startT = r.start === 0 ? 0.1 : REACT;
    switch (p.type) {
      case 'contact':
        if (t >= startT) fire(g, r, r.start + k);
        break;
      case 'tag': {
        // Back on the bag until it's caught (then go) or it falls in (then go).
        if (!h.air) { if (t >= REACT + 0.15) fire(g, r, r.start + k); }
        else if (g.catchT !== null && t >= g.catchT + 0.15) fire(g, r, r.start + k);
        else if (g.landT !== null && t >= g.landT + 0.15) fire(g, r, r.start + k);
        break;
      }
      case 'throw':
        // Goes when they throw to a base other than the one he's headed for (not on a throw to the cutoff).
        if (g.firstThrow && g.firstThrow.base > 0 && g.firstThrow.base !== r.start + 1 && t >= g.firstThrow.t + 0.15) fire(g, r, r.start + k);
        break;
      case 'auto': {
        // Reads it: two outs or a ground ball, he goes on contact; a fly ball,
        // he waits to see it caught (tags) or fall.
        const aggr = p.aggr ?? 0.3;
        const maxK = p.k || 4 - r.start;
        const twoOuts = g.outs0 >= 2;
        if (!h.air || twoOuts || p.onContact) {
          if (t >= startT) fire(g, r, r.start + autoK(g, r, maxK, aggr));
        } else if (g.catchT !== null) {
          if (t >= g.catchT + 0.15 && r.start > 0) fire(g, r, r.start + autoK(g, r, Math.min(maxK, p.tagK ?? 1), aggr));
        } else if (g.landT !== null && t >= g.landT + 0.1) {
          fire(g, r, r.start + autoK(g, r, maxK, aggr));
        }
        break;
      }
      default:
        break;
    }
  }
  if (r.noExtras) return;
  // Extra bases: take the next one when the ball is somewhere it can't get him.
  if (p.adv && r.fired && !r.mustRetouch && g.ball.state !== 'hit') {
    const onBag = Math.abs(r.pos - Math.round(r.pos)) < 1e-6 && r.target === r.pos;
    const nb = Math.round(r.pos) + 1;
    if (onBag && nb <= 4 && nb <= capFor(g, r) && !(g.ball.state === 'thrown' && g.ball.base === nb)) {
      const arr = 0.15 + BASE / r.speed;
      if (arr + (p.aggr ?? 0.3) + 0.1 < ballEta(g, nb) + TAG) { r.want = nb; r.extra = (r.extra || 0) + 1; }
    }
  }
  // Bail out: the throw is going to beat him by a lot and he's closer to the last base.
  if (r.target > r.pos + 1e-6 && !(r.forced && r.target === r.start + 1)) {
    const b = r.target;
    const B = g.ball;
    let ballAt = null;
    if (B.state === 'thrown' && B.base === b) ballAt = B.arrive - t;
    else if (B.state === 'held' && dist(g.fielders[B.slot], BASES[b]) < 5) ballAt = 0;
    if (ballAt !== null) {
      const arr = (b - r.pos) * BASE / r.speed;
      const frac = r.pos - Math.floor(r.pos);
      if (arr > ballAt + TAG + 0.15 && frac < 0.55 && Math.floor(r.pos) >= r.start) r.want = Math.floor(r.pos);
    }
  }
}

function moveRunners(g, dt) {
  for (const r of g.runners) {
    if (r.out || r.scored) continue;
    if (r.ai) applyPolicy(g, r);
    else if (r.start === 0 && g.t >= 0.1 && r.want < 1) r.want = 1;   // the batter always runs
    if (r.mustRetouch) r.want = Math.min(r.want, r.start);
    let target = r.mustRetouch ? r.start : r.want;
    if (!r.mustRetouch) {
      const inAir = g.hit.air && g.catchT === null && g.landT === null;   // nobody has to run on a fly ball until it comes down
      const mustRun = r.ai && !r.user && r.forced && (!inAir || r.start === 0);   // the computer's runners never stand on a base they're forced off
      target = Math.min(target, Math.max(capFor(g, r), mustRun ? r.start + 1 : 0));
      if (mustRun) target = Math.max(target, r.start + 1);
      if (target < r.start && !r.mustRetouch) target = r.start;
    }
    // Nobody scores while a fly ball is still in the air: if it's caught he has to go back.
    if (g.hit.air && g.catchT === null && g.landT === null && target >= 4) target = 3.97;
    r.target = target;
    const prev = r.pos;
    const sp = r.speed / BASE;
    if (target > r.pos + 1e-9) r.pos = Math.min(target, r.pos + sp * dt);
    else if (target < r.pos - 1e-9) r.pos = Math.max(target, r.pos - sp * 0.9 * dt);
    if (r.pos !== prev) {
      r.moved += Math.abs(r.pos - prev);
      g.lastActive = g.t;
      r.frame += Math.abs(r.pos - prev) * 9;
    }
    // A runner reaching a base.
    for (let b = 0; b <= 4; b += 1) {
      const crossed = (prev < b && r.pos >= b) || (prev > b && r.pos <= b);
      if (!crossed) continue;
      if (r.mustRetouch && b === r.start) { r.mustRetouch = false; r.want = r.start; }
      if (r.pos > prev && r.want < b) r.want = b;   // made it to a base going forward: he stays there, not back
      if (r.forced && b >= r.start + 1) r.forced = false;
      arriveAt(g, r, b);
      if (r.out) break;
      if (b === 4) {
        r.scored = true;
        r.pos = 4;
        g.scored.push({ id: r.id, t: g.t, user: r.user });
        g.events.push({ t: g.t, type: 'score', runner: r.i, user: r.user });
      }
    }
  }
}

/** Runner r has just reached base b: safe, or tagged if the ball was there first. */
function arriveAt(g, r, b) {
  const B = g.ball;
  if (B.state === 'held') {
    const f = g.fielders[B.slot];
    const atBase = dist(f, BASES[b]) < 5;
    if (atBase && b > 0) {
      const ballFirst = B.since + (r.forced && b === r.start + 1 ? STEP_ON : TAG) <= g.t;
      if (ballFirst) {
        callOut(g, r, b, r.forced && b === r.start + 1 ? 'force' : 'tag', g.t - B.since - TAG);
        return;
      }
    }
  }
  if (B.state === 'thrown' && B.base === b && b > 0) {
    const need = r.forced && b === r.start + 1 ? STEP_ON : TAG;
    g.events.push({ t: g.t, type: 'safe', runner: r.i, user: r.user, base: b, margin: B.arrive + need - g.t });
  }
}

function callOut(g, r, b, how, margin = null) {
  if (r.out || r.scored) return;
  r.out = true;
  r.outHow = how;
  r.outBase = b;
  g.outs += 1;
  g.outList.push({ runner: r.i, user: r.user, base: b, how, t: g.t, batterBefore1: r.start === 0 && b <= 1 });
  g.events.push({ t: g.t, type: 'out', runner: r.i, user: r.user, base: b, how, margin });
  g.lastActive = g.t;
  // A runner put out ends the force on everyone ahead of him.
  for (const o of g.runners) if (o.start > r.start) o.forced = false;
  if (g.outs >= 3) finish(g, 'three');
}

function moveFielders(g, dt) {
  for (const f of Object.values(g.fielders)) {
    if (g.ball.state === 'held' && g.ball.slot === f.slot) continue;
    if (g.ball.state === 'thrown' && g.ball.toSlot === f.slot) {
      f.goal = { x: g.ball.to.x, y: g.ball.to.y };
    }
    if (!f.goal || g.t < REACT) continue;
    const d = dist(f, f.goal);
    if (d < 0.2) continue;
    const s = Math.min(d, f.speed * dt);
    f.x += ((f.goal.x - f.x) / d) * s;
    f.y += ((f.goal.y - f.y) / d) * s;
    f.frame += s / 2;
  }
}

function acquire(g, slot, pt, delay) {
  const f = g.fielders[slot];
  f.x = pt.x;
  f.y = pt.y;
  f.goal = null;
  g.ball = { state: 'held', slot, since: g.t };
  g.decideAt = g.t + delay;
  g.lastActive = g.t;
}

/** The throw arrives at the base (or the cutoff man). */
function receive(g) {
  const B = g.ball;
  acquire(g, B.toSlot, B.to, RELAY);
  const b = B.base;
  g.events.push({ t: g.t, type: 'catchThrow', slot: B.toSlot, base: b });
  if (!b) return;
  for (const r of active(g)) {
    if (r.mustRetouch && r.start === b && r.pos > b + 1e-6) {
      callOut(g, r, b, 'appeal', (r.pos - b) * BASE / (r.speed * 0.9) - STEP_ON);
    } else if (r.forced && r.start + 1 === b && r.pos < b - 1e-6) {
      callOut(g, r, b, 'force', (b - r.pos) * BASE / r.speed - STEP_ON);
    } else if (r.target === b && Math.abs(r.pos - b) > 1e-6) {
      const back = r.target < r.pos;
      const arr = Math.abs(b - r.pos) * BASE / (r.speed * (back ? 0.9 : 1));
      if (arr > TAG) callOut(g, r, b, 'tag', arr - TAG);
    }
    if (g.done) return;
  }
}

function throwTo(g, choice) {
  const B = g.ball;
  const from = g.fielders[B.slot];
  let toSlot;
  let to;
  let base = null;
  if (choice === 'cut') {
    if (!g.cutSlot || g.cutSlot === B.slot) return holdBall(g);
    toSlot = g.cutSlot;
    const c = g.fielders[toSlot];
    to = { x: c.goal ? c.goal.x : c.x, y: c.goal ? c.goal.y : c.y };
  } else {
    base = Number(choice);
    toSlot = g.cover[base];
    if (!g.fielders[toSlot] || toSlot === B.slot) {
      // He's the one covering: run it to the bag himself.
      const d = dist(from, BASES[base]);
      if (d < 25) {
        g.ball = { state: 'thrown', from: { x: from.x, y: from.y }, to: { ...BASES[base] }, toSlot: B.slot, base, t0: g.t, arrive: g.t + d / from.speed + 0.05, d, run: true };
        if (!g.firstThrow) g.firstThrow = { t: g.t, base, choice };
        g.events.push({ t: g.t, type: 'throw', base, choice, from: B.slot, to: B.slot, run: true });
        g.lastActive = g.t;
        return;
      }
      toSlot = nearestTo(g, BASES[base], B.slot);
    }
    to = { ...BASES[base] };
  }
  const d = dist(from, to);
  const v = armOf(from, d);
  g.ball = { state: 'thrown', from: { x: from.x, y: from.y }, to, toSlot, base, t0: g.t, arrive: g.t + d / v, d, cut: choice === 'cut' };
  if (!g.firstThrow) g.firstThrow = { t: g.t, base: base || 0, choice };
  g.events.push({ t: g.t, type: 'throw', base, choice, from: B.slot, to: toSlot });
  g.lastActive = g.t;
}

function nearestTo(g, p, not) {
  let best = null;
  for (const f of Object.values(g.fielders)) {
    if (f.slot === not || isOF(f.slot)) continue;
    const d = dist(f, p);
    if (!best || d < best.d) best = { slot: f.slot, d };
  }
  return best.slot;
}

function holdBall(g, wait = 0.25) {
  g.decideAt = g.t + wait;
  g.ball.holding = true;
}

/**
 * The defense's read (the computer, and every relay): the best play it can
 * make right now, or 'cut' / 'hold' when there's nobody to get.
 */
export function aiChoose(g, slot) {
  const F = g.fielders[slot];
  const outsLeft = 3 - g.outs;
  const cands = [];
  for (const r of active(g)) {
    let b;
    let need;
    let arr;
    if (r.mustRetouch) {
      b = r.start; need = STEP_ON; arr = (r.pos - r.start) * BASE / (r.speed * 0.9);
    } else if (r.forced && r.pos < r.start + 1 - 1e-6 && r.target < r.start + 1) {
      b = r.start + 1; need = STEP_ON; arr = 2.5 + (b - r.pos) * BASE / r.speed;   // standing on a base he's forced off
    } else if (r.target > r.pos + 1e-6) {
      b = Math.min(4, Math.ceil(r.target - 1e-6)); need = r.forced && b === r.start + 1 ? STEP_ON : TAG; arr = (b - r.pos) * BASE / r.speed;
    } else if (r.target < r.pos - 1e-6) {
      b = r.target; need = TAG; arr = (r.pos - b) * BASE / (r.speed * 0.9);
    } else continue;
    if (b <= 0) continue;
    const d = dist(F, BASES[b]);
    const self = g.cover[b] === slot || d < 6;
    const ball = self ? d / F.speed + 0.05 : 0.08 + d / armOf(F, d);
    cands.push({ b, margin: arr - (ball + need), r });
  }
  const good = cands.filter((c) => c.margin > 0.12);
  if (good.length) {
    if (outsLeft === 1) return String(good.sort((a, b) => b.margin - a.margin)[0].b);
    const lead = good.sort((a, b) => b.b - a.b)[0];
    if (lead.margin > 0.3) return String(lead.b);
    return String(good.sort((a, b) => b.margin - a.margin)[0].b);
  }
  if (isOF(slot) && g.cutSlot && g.cutSlot !== slot && dist(F, BASES[2]) > 120 && !g.ball.holding) return 'cut';
  return 'hold';
}

function decide(g) {
  const B = g.ball;
  const first = !g.userDecided && g.def && B.slot === g.hit.slot && !g.firstThrow;
  let choice;
  if (first) {
    if (g.userChoice === null) {
      // Waiting on the person. Give up after a while: he held it.
      if (g.userWait === null) g.userWait = g.t;
      if (g.t - g.userWait > 4) { g.userChoice = 'hold'; g.userChoiceT = g.t; g.timedOut = true; } else return;
    }
    const at = Math.max(g.decideAt, g.userChoiceT + 0.2);
    if (g.t < at) return;
    choice = g.userChoice;
    g.userDecided = true;
    g.userAt = g.t;
  } else {
    choice = aiChoose(g, B.slot);
  }
  if (choice === 'hold') {
    if (!B.holding) g.events.push({ t: g.t, type: 'hold', slot: B.slot });
    // The person chose to hold it: he keeps it a while before reacting to anyone.
    holdBall(g, first ? 1.5 : 0.25);
  } else throwTo(g, choice);
}

function finish(g, why) {
  if (g.done) return;
  g.done = true;
  g.end = why;
}

/** Advance the play by dt seconds. */
export function step(g, dt = DT) {
  if (g.done) return;
  g.t += dt;
  const h = g.hit;
  moveRunners(g, dt);
  if (g.done) return;
  moveFielders(g, dt);
  const B = g.ball;
  if (B.state === 'hit') {
    if (h.air && !h.caught && g.landT === null && g.t >= h.hang) {
      g.landT = h.hang;
      g.events.push({ t: g.t, type: 'land' });
    }
    if (g.t >= h.tPick) {
      // An outfielder catching it coming in throws quicker; going back, slower.
      let rel = releaseOf(h.slot);
      if (isOF(h.slot) && h.caught) {
        const f = g.fielders[h.slot];
        const toward = Math.sqrt(f.home.x * f.home.x + f.home.y * f.home.y) - Math.sqrt(h.pick.x * h.pick.x + h.pick.y * h.pick.y);
        rel += toward > 15 ? -0.2 : toward < -10 ? 0.35 : 0;
      }
      acquire(g, h.slot, h.pick, rel);
      g.firstPick = g.t;
      if (h.caught) {
        g.catchT = g.t;
        g.events.push({ t: g.t, type: 'catch', slot: h.slot });
        const batter = g.runners.find((r) => r.start === 0);
        for (const r of g.runners) r.forced = false;
        if (batter) callOut(g, batter, 0, 'fly');
        if (g.done) return;
        for (const r of active(g)) if (r.pos > r.start + 1e-6) { r.mustRetouch = true; r.want = r.start; }
      } else {
        g.events.push({ t: g.t, type: 'pick', slot: h.slot });
      }
    }
  } else if (B.state === 'thrown') {
    if (g.t >= B.arrive) receive(g);
  } else if (B.state === 'held') {
    if (g.t >= g.decideAt) decide(g);
  }
  if (g.done) return;
  // Over when the ball's in and nobody's moving (or it's gone on long enough).
  const moving = g.runners.some((r) => !r.out && !r.scored && (Math.abs(r.target - r.pos) > 1e-6 || r.mustRetouch));
  const waiting = g.def && !g.userDecided && g.ball.state === 'held';
  if (g.ball.state === 'held' && !moving && !waiting && g.t - g.lastActive > 1.3 && g.t > h.tPick + 0.8) finish(g, 'dead');
  if (g.t > 18) finish(g, 'time');
}

/** Run a play to the end with no one at the controls. */
export function simulate(sc, opts) {
  const g = createPlay(sc, opts);
  let n = 0;
  while (!g.done && n < 3000) { step(g, DT); n += 1; }
  return g;
}

// ---------------------------------------------------------------------------
// How it came out
// ---------------------------------------------------------------------------

/** Runs that count (none if the third out was a force or the batter before first). */
export function runsCounted(g) {
  const third = g.outs >= 3 ? g.outList[g.outList.length - 1] : null;
  if (third && (third.how === 'force' || third.batterBefore1)) return 0;
  if (third) return g.scored.filter((s) => s.t <= third.t).length;
  return g.scored.length;
}

export function basesMask(g) {
  if (g.outs >= 3) return 0;
  let m = 0;
  for (const r of active(g)) {
    const b = Math.floor(r.pos + 1e-6);
    if (b >= 1 && b <= 3) m |= 1 << (b - 1);
  }
  return m;
}

/** The defense's view of a play: lower is better for the offense. */
export function defenseValue(g) {
  return -(runsCounted(g) + runExpectancy(Math.min(3, g.outs), basesMask(g)));
}

/** The user's runner: bases gained (4 - start if he scored and it counted), or -1 if he was put out. */
export function runnerValue(g) {
  const r = g.runners.find((x) => x.user);
  if (!r) return 0;
  if (r.out) return -1;
  if (r.scored) {
    const counted = runsCounted(g) > 0 || g.outs < 3;
    return counted ? 4 - r.start : 3 - r.start;
  }
  return Math.floor(r.pos + 1e-6) - r.start;
}

/** The user's runner's out or safe call, for the result screen. */
export function userCall(g) {
  const r = g.runners.find((x) => x.user);
  if (!r) return null;
  const ev = g.events.filter((e) => e.user && (e.type === 'out' || e.type === 'safe' || e.type === 'score'));
  return { runner: r, last: ev[ev.length - 1] || null, events: ev };
}

// ---------------------------------------------------------------------------
// The grader
// ---------------------------------------------------------------------------

/** Every way the user's runner could have played it. */
export function runPolicies(sc) {
  const u = sc.runners.find((r) => r.user);
  const maxK = 4 - u.start;
  const out = [];
  if (u.start > 0) out.push({ type: 'hold' });
  for (const type of ['contact', 'tag', 'throw']) {
    for (let k = 1; k <= maxK; k += 1) {
      if (u.start === 0 && type !== 'contact' && k === 1) continue;
      out.push({ type, k });
    }
  }
  return out;
}

/**
 * Grade a base-running play out of 200.
 * Best: the most bases any read could have got him (with a human jump).
 * Out when a base was there to take: very few points; a late jump on the
 * right base: some. Safe but short: partial. The best result: 150, plus up to
 * 50 for the jump (how soon after the moment to go he went).
 */
export function gradeRun(sc, g) {
  const opts = runPolicies(sc).map((p) => {
    const sim = simulate(sc, { userPolicy: p });
    return { p, value: runnerValue(sim), sim };
  });
  const best = Math.max(...opts.map((o) => o.value));
  const bestOpts = opts.filter((o) => o.value === best);
  // Prefer the simplest way to the best result for the "best read" text.
  // (with two outs you run on contact; with fewer, you tag on anything in the air)
  const order = sc.outs >= 2 ? { hold: 0, contact: 1, tag: 2, throw: 3 } : { hold: 0, tag: 1, contact: 2, throw: 3 };
  bestOpts.sort((a, b) => (a.p.k || 0) - (b.p.k || 0) || order[a.p.type] - order[b.p.type]);
  const pick = bestOpts[0];
  const v = runnerValue(g);
  const u = g.runners.find((r) => r.user);
  let pts;
  let label;
  // The moment to go: contact, the catch, the ball landing, or the throw.
  const goMoment = (p) => (p.type === 'tag' ? (g.catchT ?? g.landT ?? REACT) : p.type === 'throw' ? (g.firstThrow?.t ?? REACT) : 0);
  let jump = 0;
  if (v >= best && best > 0) {
    // His jump: how soon he went after the moment to go, by whichever best read he matched.
    for (const o of bestOpts) {
      const m = goMoment(o.p);
      const tap = u.goTaps.find((t) => t >= m - 0.05);
      const late = tap === undefined ? 1.6 : Math.max(0, tap - m);
      jump = Math.max(jump, Math.round(50 * clamp((1.6 - late) / 1.2, 0, 1)));
    }
    pts = 150 + jump;
  } else if (v >= best) {
    pts = 200;   // the best was to stay put, and he did
  } else if (v >= 0) {
    pts = best > 0 ? Math.round(70 + 60 * (v / best)) : 0;
  } else {
    // Out. A late jump at a base he could have had gets a little.
    const tried = Math.min(4, Math.max(u.want, u.outBase || 0)) - u.start;
    pts = u.outHow === 'appeal' ? 10 : tried <= best ? 55 : 15;
  }
  pts = clamp(Math.round(pts), 0, 200);
  label = pts >= 190 ? 'Perfect read' : pts >= 150 ? 'Good read' : pts >= 100 ? 'Okay' : pts >= 50 ? 'Shaky' : 'Bad read';
  return { pts, label, best, value: v, bestPolicy: pick.p, bestSim: pick.sim, options: opts, jump };
}

/** The defense's choices on the first throw. */
export function defChoices(g) {
  const out = ['1', '2', '3', '4'];
  if (g.cutSlot) out.push('cut');
  out.push('hold');
  return out;
}

/**
 * Grade a defensive play out of 200: 170 by how its result compares with the
 * best and worst choice (in run expectancy), 30 for deciding before (or as)
 * the ball arrived.
 */
export function gradeDef(sc, g) {
  const opts = defChoices(g).map((c) => {
    const sim = simulate(sc, { defChoice: c });
    return { c, value: defenseValue(sim), sim };
  });
  const vals = opts.map((o) => o.value);
  const best = Math.max(...vals);
  const worst = Math.min(...vals);
  const v = defenseValue(g);
  const share = best - worst < 1e-6 ? 1 : clamp((v - worst) / (best - worst), 0, 1);
  const late = g.userChoiceT === null || g.firstPick === null ? 2 : Math.max(0, g.userChoiceT - g.firstPick);
  const quick = g.timedOut ? 0 : Math.round(30 * clamp((1.4 - late) / 1.2, 0, 1));
  const pts = clamp(Math.round(170 * share + quick), 0, 200);
  const sorted = [...opts].sort((a, b) => b.value - a.value);
  const label = pts >= 190 ? 'Perfect read' : pts >= 150 ? 'Good read' : pts >= 100 ? 'Okay' : pts >= 50 ? 'Shaky' : 'Bad read';
  return { pts, label, best, worst, value: v, quick, bestChoice: sorted[0].c, bestSim: sorted[0].sim, options: opts, share };
}
