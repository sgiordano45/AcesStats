// js/features/iq/scenarios.js
// Softball IQ: the situations. Each template builds a play (outs, runners,
// fielders, the ball off the bat) from a seeded random generator, and keeps
// it only if the decision matters (some choices come out better than others).
// The daily set is five of them from the day's seed, the same for everyone.
//
//   dailySet('run' | 'def', day)   -> five plays
//   practicePlay('run' | 'def', { park, seed })  -> one play
//
// Each play: { key, title, lesson, sc } where sc is what engine.js plays.

import {
  rng, createPlay, simulate, runPolicies, runnerValue, defChoices, defenseValue, isOF, polarD
} from './engine.js';
import { FIELDS } from '../../domain/sim-engine.js';

const FALL = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'];
const SUMMER = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'LCF', 'RCF', 'RF'];
export const SPEEDS = { slow: 20, avg: 22.5, fast: 25 };
const OF_ARMS = { weak: 60, avg: 68, strong: 79 };
const IF_ARMS = { weak: 58, avg: 65, strong: 74 };

const pick = (R, arr) => arr[Math.floor(R() * arr.length)];
const between = (R, lo, hi) => lo + (hi - lo) * R();
const coin = (R, p = 0.5) => R() < p;

// Spots by park (degrees from center): where to aim balls.
const AIM = {
  senior: { LF: -26, CF: 2, RF: 25, gapL: -13, gapR: 13, '1B': 38, '2B': 14, SS: -14, '3B': -38, P: 0 },
  dreams: { LF: -28, LCF: -10, RCF: 11, RF: 29, gapL: -19, gapR: 20, '1B': 38, '2B': 14, SS: -14, '3B': -38, P: 0 }
};
const OFS = { senior: ['LF', 'CF', 'RF'], dreams: ['LF', 'LCF', 'RCF', 'RF'] };

/** The defense: ratings, and where they're playing (the outfield shifted in or back by ofShift feet). */
function defense(R, park, ofShift = 0) {
  const slots = park === 'dreams' ? SUMMER : FALL;
  const fielders = {};
  const spots = {};
  const pk = FIELDS[park];
  for (const s of slots) {
    if (s === 'C') continue;
    const sp = pk.spots[s];
    spots[s] = isOF(s) ? polarD(sp.a + between(R, -3, 3), sp.r + ofShift + between(R, -6, 6))
      : s === 'P' ? polarD(0, 50) : polarD(sp.a + between(R, -2, 2), sp.r + between(R, -4, 4));
  }
  for (const s of slots) {
    const armLabel = pick(R, ['weak', 'avg', 'avg', 'strong']);
    fielders[s] = {
      speed: isOF(s) ? between(R, 19, 22) : between(R, 18, 21),
      arm: (isOF(s) ? OF_ARMS : IF_ARMS)[armLabel] + between(R, -2, 2),
      armLabel
    };
  }
  return { slots, fielders, spots, ofShift };
}
function runner(R, start, policy, extra = {}) {
  const speedLabel = pick(R, ['slow', 'avg', 'avg', 'fast']);
  return { start, speed: SPEEDS[speedLabel] + between(R, -0.6, 0.6), speedLabel, policy, ...extra };
}
const batter = (R, policy = { type: 'auto', k: 2, aggr: 0.35, adv: true }) => runner(R, 0, policy, { id: 'bat' });
const aiRunner = (R, start, aggr = 0.3) => runner(R, start, { type: 'auto', aggr, adv: true });

// Ball off the bat.
const ground = (angle, speed) => ({ type: 'ground', angle, speed });
const air = (type, angle, dist) => ({ type, angle, dist });

// ---------------------------------------------------------------------------
// Base running: you're the runner marked YOU.
// ---------------------------------------------------------------------------
export const RUN_TEMPLATES = [
  {
    key: 'tag3', shallow: true, title: 'Fly ball, you on third',
    lesson: 'Fewer than two outs and a fly ball: get back on the bag and leave the instant the ball touches the glove, not before. Shallow fly or a strong arm, stay put. Deep fly, you score.',
    make(R, park) {
      const of = pick(R, OFS[park]);
      const runners = [batter(R), runner(R, 3, null, { user: true })];
      if (coin(R)) runners.push(aiRunner(R, 1));
      return { outs: pick(R, [0, 1]), runners, hit: air('fly', AIM[park][of] + between(R, -8, 8), between(R, 105, 215)) };
    },
    ok: (h) => h.caught && isOF(h.slot)
  },
  {
    key: 'twoOut', title: 'Two outs, ball in the air',
    lesson: 'With two outs, run on contact on everything. If it\'s caught the inning is over anyway; if it drops, you\'re already halfway there.',
    make(R, park) {
      const start = pick(R, [1, 2, 2]);
      const runners = [batter(R), runner(R, start, null, { user: true })];
      const gap = pick(R, ['gapL', 'gapR']);
      return { outs: 2, runners, hit: air(pick(R, ['fly', 'liner']), AIM[park][gap] + between(R, -5, 5), between(R, 120, 235)) };
    },
    ok: (h) => !h.caught
  },
  {
    key: 'liner', title: 'Line drive',
    lesson: 'Line drive: freeze. It gets caught or gets through in a blink, and if it\'s caught with you off the bag you\'re doubled off. Once it\'s through, go.',
    make(R, park) {
      const start = pick(R, [1, 2]);
      const runners = [batter(R), runner(R, start, null, { user: true })];
      const caught = coin(R, 0.55);
      const where = caught ? pick(R, ['SS', '2B', '3B', '1B']) : pick(R, ['gapL', 'gapR', ...OFS[park]]);
      const dist = caught ? between(R, 72, 105) : between(R, 125, 175);
      return { outs: pick(R, [0, 1]), runners, hit: air('liner', AIM[park][where] + between(R, -4, 4), dist) };
    },
    ok: (h) => (h.caught ? !isOF(h.slot) : true)
  },
  {
    key: 'grounder2', title: 'Ground ball, you on second',
    lesson: 'Runner on second, first base open, ground ball: hit in front of you (to short or third), hold. Hit behind you (to second or first), take third.',
    make(R, park) {
      const runners = [batter(R), runner(R, 2, null, { user: true })];
      const where = pick(R, ['SS', '3B', '2B', '1B']);
      return { outs: pick(R, [0, 1]), runners, hit: ground(AIM[park][where] + between(R, -5, 5), between(R, 55, 85)) };
    },
    ok: (h) => !isOF(h.slot) && h.slot !== 'C'
  },
  {
    key: 'forced', title: 'Ground ball, you\'re forced',
    lesson: 'You\'re forced: run hard on contact. The batter is coming to your base, so you can\'t stay, and the only way to beat the throw is a good jump.',
    make(R, park) {
      const runners = [batter(R), runner(R, 1, null, { user: true })];
      const where = pick(R, ['3B', 'P', '1B', 'SS', '2B']);
      return { outs: pick(R, [0, 1]), runners, hit: ground(AIM[park][where] + between(R, -6, 6), between(R, 32, 70)) };
    },
    ok: (h) => !isOF(h.slot) && h.slot !== 'C'
  },
  {
    key: 'first3', title: 'Single, you on first',
    lesson: 'Single to the outfield from first: a ball to right or right-center is behind you and you can often take third. A ball to left is in front of you with a short throw to third: stop at second.',
    make(R, park) {
      const runners = [batter(R, { type: 'auto', k: 1, aggr: 0.4 }), runner(R, 1, null, { user: true })];
      const right = OFS[park].filter((o) => AIM[park][o] > 0);
      const where = pick(R, [...OFS[park], ...right, 'gapR', 'gapL']);
      const hit = coin(R) ? ground(AIM[park][where] + between(R, -6, 6), between(R, 65, 90))
        : air('liner', AIM[park][where] + between(R, -6, 6), between(R, 125, 170));
      return { outs: pick(R, [0, 1, 2]), runners, hit };
    },
    ok: (h) => isOF(h.slot) && !h.caught
  },
  {
    key: 'score2', title: 'Single, you on second',
    lesson: 'Single with you on second: read the outfielder. Charging a ground ball with a strong arm, stop at third. A ball he has to chase, keep going home.',
    make(R, park) {
      const runners = [batter(R, { type: 'auto', k: 1, aggr: 0.4 }), runner(R, 2, null, { user: true })];
      const where = pick(R, [...OFS[park], 'gapL', 'gapR']);
      const hit = coin(R, 0.6) ? ground(AIM[park][where] + between(R, -6, 6), between(R, 70, 95))
        : air('liner', AIM[park][where] + between(R, -6, 6), between(R, 120, 175));
      return { outs: pick(R, [0, 1]), runners, hit };
    },
    ok: (h) => isOF(h.slot) && !h.caught
  },
  {
    key: 'batter', title: 'You hit it: one or two?',
    lesson: 'Run hard out of the box and read it as you round first: if the outfielder has to run it down or go to the line, take second. If he\'s right on it, hold at first.',
    make(R, park) {
      const runners = [runner(R, 0, null, { user: true, id: 'bat' })];
      const where = pick(R, ['gapL', 'gapR', ...OFS[park]]);
      const hit = coin(R, 0.65) ? air(pick(R, ['liner', 'fly']), AIM[park][where] + between(R, -7, 7), between(R, 150, 250))
        : ground(AIM[park][where] + between(R, -7, 7), between(R, 88, 105));
      return { outs: pick(R, [0, 1, 2]), runners, hit };
    },
    ok: (h) => isOF(h.slot) && !h.caught
  },
  {
    key: 'popup', title: 'Pop-up',
    lesson: 'Infield pop-up with fewer than two outs: stay on the bag. It\'s an easy catch, and nothing good happens off the base.',
    make(R, park) {
      const start = pick(R, [1, 2]);
      const runners = [batter(R), runner(R, start, null, { user: true })];
      const where = pick(R, ['SS', '2B', '3B', '1B', 'P']);
      return { outs: pick(R, [0, 1]), runners, hit: air('pop', AIM[park][where] + between(R, -5, 5), between(R, 55, 110)) };
    },
    ok: (h) => h.caught && !isOF(h.slot)
  },
  {
    key: 'tag2', shallow: true, title: 'Fly ball, you on second',
    lesson: 'Fly ball with you on second: deep to right or center, tag and take third. To left the throw to third is short, so tag only if it\'s deep.',
    make(R, park) {
      const runners = [batter(R), runner(R, 2, null, { user: true })];
      const of = pick(R, OFS[park]);
      return { outs: pick(R, [0, 1]), runners, hit: air('fly', AIM[park][of] + between(R, -8, 8), between(R, 150, 255)) };
    },
    ok: (h) => h.caught && isOF(h.slot)
  }
];

// ---------------------------------------------------------------------------
// Defense: you're whoever the ball is hit to. Pick the throw.
// ---------------------------------------------------------------------------
export const DEF_TEMPLATES = [
  {
    key: 'single2', title: 'Single, runner on second',
    lesson: 'Runner trying to score from second on a single: throw home only if you can get him. If you can\'t, hit the cutoff man so the batter stays at first.',
    make(R, park) {
      const outs = pick(R, [0, 1, 2]);
      const runners = [batter(R, { type: 'auto', k: 1, aggr: 0.3, adv: true }), aiRunner(R, 2, between(R, -0.4, 0.1))];
      runners[1].policy.k = 2;
      const where = pick(R, [...OFS[park], 'gapL', 'gapR']);
      const hit = coin(R, 0.6) ? ground(AIM[park][where] + between(R, -6, 6), between(R, 70, 95))
        : air('liner', AIM[park][where] + between(R, -6, 6), between(R, 120, 170));
      return { outs, runners, hit };
    },
    ok: (h) => isOF(h.slot) && !h.caught
  },
  {
    key: 'dp', title: 'Ground ball, runner on first',
    lesson: 'Ground ball with a runner on first: the lead runner is forced at second. Get him if there\'s time and turn two if you can; on a slow roller take the sure out at first.',
    make(R, park) {
      const runners = [batter(R, { type: 'contact', k: 1 }), runner(R, 1, { type: 'contact', k: 1 })];
      const where = pick(R, ['SS', '2B', '3B', '1B', 'P']);
      return { outs: pick(R, [0, 1]), runners, hit: ground(AIM[park][where] + between(R, -6, 6), between(R, 30, 90)) };
    },
    ok: (h) => !isOF(h.slot) && h.slot !== 'C'
  },
  {
    key: 'third', title: 'Ground ball, runner on third',
    lesson: 'Runner on third breaking on a ground ball: with fewer than two outs, throw home if you\'ll beat him. With two outs, take the sure out at first: the run doesn\'t count.',
    make(R, park) {
      const outs = pick(R, [0, 1, 1, 2]);
      const runners = [batter(R, { type: 'contact', k: 1 }), runner(R, 3, { type: 'contact', k: 1 })];
      if (coin(R, 0.35)) runners.push(aiRunner(R, 1));
      const where = pick(R, ['SS', '2B', '3B', '1B', 'P']);
      return { outs, runners, hit: ground(AIM[park][where] + between(R, -6, 6), between(R, 40, 85)) };
    },
    ok: (h) => !isOF(h.slot) && h.slot !== 'C'
  },
  {
    key: 'tag3d', shallow: true, title: 'Fly ball, runner tagging',
    lesson: 'Runner tagging from third: throw home only if you\'ll get him. If you won\'t, hit the cutoff to keep the other runners from moving up.',
    make(R, park) {
      const runners = [batter(R), runner(R, 3, { type: 'tag', k: 1 })];
      if (coin(R, 0.6)) runners.push(runner(R, pick(R, [1, 2]), { type: 'auto', aggr: 0.1, adv: true, tagK: 1 }));
      const of = pick(R, OFS[park]);
      return { outs: pick(R, [0, 1]), runners, hit: air('fly', AIM[park][of] + between(R, -8, 8), between(R, 160, 250)) };
    },
    ok: (h) => h.caught && isOF(h.slot)
  },
  {
    key: 'loaded', title: 'Bases loaded, ground ball',
    lesson: 'Bases loaded ground ball: every runner is forced, so home is just a step on the plate. A force at home cuts down the run; turning two at second can end the inning.',
    make(R, park) {
      const runners = [batter(R, { type: 'contact', k: 1 }), runner(R, 1, { type: 'contact', k: 1 }),
        runner(R, 2, { type: 'contact', k: 1 }), runner(R, 3, { type: 'contact', k: 1 })];
      const where = pick(R, ['SS', '2B', '3B', '1B', 'P']);
      return { outs: pick(R, [0, 1]), runners, hit: ground(AIM[park][where] + between(R, -6, 6), between(R, 40, 90)) };
    },
    ok: (h) => !isOF(h.slot) && h.slot !== 'C'
  },
  {
    key: 'first3d', title: 'Single, runner on first',
    lesson: 'Runner going first to third on a single: throw to third only if you\'ll get him. A late throw lets the batter take second; otherwise hit the cutoff.',
    make(R, park) {
      const runners = [batter(R, { type: 'auto', k: 1, aggr: 0.2, adv: true }), runner(R, 1, { type: 'auto', k: 2, aggr: between(R, -0.4, 0.1), adv: true })];
      const where = pick(R, [...OFS[park], 'gapR']);
      const hit = coin(R, 0.6) ? ground(AIM[park][where] + between(R, -6, 6), between(R, 70, 95))
        : air('liner', AIM[park][where] + between(R, -6, 6), between(R, 120, 165));
      return { outs: pick(R, [0, 1]), runners, hit };
    },
    ok: (h) => isOF(h.slot) && !h.caught
  },
  {
    key: 'doubleoff', title: 'Caught, and he took off',
    lesson: 'Caught on the fly and the runner already left: throw behind him to his bag before he gets back. That\'s a double play.',
    make(R, park) {
      const start = pick(R, [1, 2]);
      const runners = [batter(R), runner(R, start, { type: 'contact', k: 1 })];
      const caughtBy = pick(R, ['SS', '2B', '3B', '1B', ...OFS[park]]);
      const type = isOF(caughtBy) ? 'liner' : pick(R, ['liner', 'pop']);
      const dist = isOF(caughtBy) ? between(R, 150, 190) : between(R, 70, 105);
      return { outs: pick(R, [0, 1]), runners, hit: air(type, AIM[park][caughtBy] + between(R, -4, 4), dist) };
    },
    ok: (h) => h.caught
  },
  {
    key: 'twoOutD', title: 'Two outs, ground ball',
    lesson: 'Two outs: get the easiest out and get off the field. Nothing else matters, and a run that scores on the third out at first doesn\'t count.',
    make(R, park) {
      const runners = [batter(R, { type: 'contact', k: 1 })];
      const start = pick(R, [2, 3]);
      runners.push(runner(R, start, { type: 'contact', k: 4 - start }));
      const where = pick(R, ['SS', '2B', '3B', 'P']);
      return { outs: 2, runners, hit: ground(AIM[park][where] + between(R, -6, 6), between(R, 40, 85)) };
    },
    ok: (h) => !isOF(h.slot) && h.slot !== 'C'
  }
];

// ---------------------------------------------------------------------------
// Building and checking a play
// ---------------------------------------------------------------------------

function build(mode, tmpl, R, park) {
  const shift = tmpl.shallow ? between(R, -50, -5) : between(R, -15, 8);
  const d = defense(R, park, shift);
  const m = tmpl.make(R, park);
  return { user: mode, park, outs: m.outs, slots: d.slots, fielders: d.fielders, spots: d.spots, ofShift: Math.round(shift), runners: m.runners, hit: m.hit };
}

/** Is this play worth asking? Some choices have to come out better than others. */
function worthIt(mode, sc, R) {
  const g = createPlay(sc);
  if (g.hit.special) return false;
  if (!g.hit.slot) return false;
  if (mode === 'run') {
    const vals = runPolicies(sc).map((p) => runnerValue(simulate(sc, { userPolicy: p })));
    const best = Math.max(...vals);
    return best >= 0 && vals.some((v) => v < best);
  }
  if (g.hit.slot === 'C') return false;
  const opts = defChoices(g).map((c) => ({ c, v: defenseValue(simulate(sc, { defChoice: c })) }));
  const vals = opts.map((o) => o.v);
  const best = Math.max(...vals);
  if (best - Math.min(...vals) < 0.3) return false;
  const top = opts.filter((o) => o.v >= best - 1e-6).map((o) => o.c);
  // "Hold it" as the best answer now and then, not often.
  if (top.length === 1 && top[0] === 'hold' && R() > 0.25) return false;
  return true;
}

function generate(mode, tmpl, R, park) {
  for (let i = 0; i < 80; i += 1) {
    const sc = build(mode, tmpl, R, park);
    const g = createPlay(sc);
    if (!g.hit.slot || !tmpl.ok(g.hit)) continue;
    if (!worthIt(mode, sc, R)) continue;
    return { key: tmpl.key, title: tmpl.title, lesson: tmpl.lesson, sc };
  }
  return null;
}

const templatesFor = (mode) => (mode === 'def' ? DEF_TEMPLATES : RUN_TEMPLATES);

/** The day's five plays (same for everyone): five different situations, fall and summer fields mixed. */
export function dailySet(mode, day) {
  const R = rng(day * 7919 + (mode === 'def' ? 104729 : 15485863));
  const pool = [...templatesFor(mode)];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(R() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const out = [];
  for (const tmpl of pool) {
    if (out.length >= 5) break;
    const park = R() < 0.6 ? 'senior' : 'dreams';
    const play = generate(mode, tmpl, rng(Math.floor(R() * 4294967296)), park);
    if (play) out.push(play);
  }
  return out;
}

/** One practice play: park 'senior' | 'dreams' | 'mix'; key: a template to drill, or any. */
export function practicePlay(mode, { park = 'mix', seed = Date.now(), key = null } = {}) {
  const R = rng(seed);
  const list = templatesFor(mode).filter((t) => !key || t.key === key);
  for (let i = 0; i < 6; i += 1) {
    const tmpl = pick(R, list);
    const pk = park === 'mix' ? (R() < 0.6 ? 'senior' : 'dreams') : park;
    const play = generate(mode, tmpl, R, pk);
    if (play) return play;
  }
  return null;
}
