// js/domain/sim-career-draft.js
// Backyard Aces Softball - Career Mode offseason: retirements, rookies,
// the FA draft (1-2 veterans change teams each year, plus the career
// player if he declares), expansion teams, and the full redraft when the
// board calls one. Only teams with open roster spots pick, worst record first.
//
// Pure functions, no Firebase. Teams are plain objects:
//   teams: { [teamName]: player[] }   player shape from buildPool() in sim-ratings.js
//   standings: team names, best -> worst

import { simPosition, bestOverall, SCALE, DEFAULTS } from './sim-ratings.js';

export const OFFSEASON = Object.freeze({
  departures: { min: 3, max: 4 },  // players league-wide who don't come back (leans toward lower-rated guys);
                                   // returning players and rookies fill their spots, so roster sizes hold
  comeback: { chance: 0.2, maxAway: 3 }, // a real player who left: 20% each offseason he's back in the
                                   // FA draft, for up to 3 offseasons; after that he's gone for good
  faEntrants: { min: 1, max: 2 },  // CPU veterans who enter the FA draft
  expansion: {
    faEntrants: { min: 3, max: 5 } // in an expansion year, more veterans jump into the FA draft
  },
  pickNoise: 4,                   // randomness in CPU picks (ovr points)
  needBonus: 6                    // bump for a P or C when a team has none
});

// Expansion team: one of these, at random, skipping any already in the league.
export const EXPANSION_TEAMS = Object.freeze([
  { name: 'Aces Maroon', color: '#800000' },
  { name: 'Aces Pink', color: '#e91e8c' },
  { name: 'Aces Yellow', color: '#fbc02d' }
]);

/** A random expansion team not already in the league, or null if all are taken. */
export function pickExpansionTeam(existing = [], random = Math.random) {
  const used = new Set(existing.map((t) => String(t).toLowerCase()));
  const open = EXPANSION_TEAMS.filter((t) => !used.has(t.name.toLowerCase()));
  return open.length ? open[Math.floor(random() * open.length)] : null;
}

// Order of the offseason (event steps from js/data/sim-career-events.js, then the draft).
export const OFFSEASON_STEPS = Object.freeze(['aceys', 'events', 'preDraft', 'faDecision', 'draft']);

const ROOKIE_FIRST = ['Mike', 'Chris', 'Dan', 'Joe', 'Matt', 'Nick', 'Tom', 'Kevin', 'Brian', 'Steve', 'Rob', 'Pat', 'Greg', 'Jeff', 'Tony', 'Ray'];
const ROOKIE_LAST = ['Rizzo', 'Kowalski', 'Doyle', 'Marino', 'Sullivan', 'Brennan', 'Costa', 'Healy', 'Falco', 'Murphy', 'Lombardi', 'Quinn', 'Russo', 'Kelleher', 'DeLuca', 'Walsh'];
const ROOKIE_POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', '2B/SS', '3B/1B', 'LF/RF', '-'];

const clamp = (v) => Math.min(SCALE.MAX, Math.max(SCALE.MIN, Math.round(v)));
const pickOne = (arr, random) => arr[Math.floor(random() * arr.length)];

function gauss(random) {
  const u = Math.max(random(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** Weighted pick of one index; weights >= 0. */
function weightedIndex(weights, random) {
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return Math.floor(random() * weights.length);
  let r = random() * total;
  for (let i = 0; i < weights.length; i++) { r -= weights[i]; if (r <= 0) return i; }
  return weights.length - 1;
}

const allPlayers = (teams) => Object.entries(teams).flatMap(([team, ps]) => ps.map((p) => ({ team, p })));

function cloneTeams(teams) {
  const out = {};
  for (const [t, ps] of Object.entries(teams)) out[t] = [...ps];
  return out;
}

function removeFrom(teams, team, id) {
  teams[team] = teams[team].filter((p) => p.id !== id);
}

// ---------------------------------------------------------------------------
// Draft order
// ---------------------------------------------------------------------------

/**
 * Worst team picks first. A team stripped of the #1 pick (tanking) drops to the end.
 * @param {string[]} standings  best -> worst
 */
export function draftOrder(standings, { stripTopPick = null } = {}) {
  const order = [...standings].reverse();
  if (stripTopPick && order.includes(stripTopPick)) {
    return [...order.filter((t) => t !== stripTopPick), stripTopPick];
  }
  return order;
}

/** Board investigation from the tanking event: 50% the last-place team loses the top pick. */
export const tankingVerdict = (random = Math.random) => random() < 0.5;

// ---------------------------------------------------------------------------
// Who leaves
// ---------------------------------------------------------------------------

/** Players who don't come back, league-wide, leaning toward lower-rated players. Never the career player. */
export function chooseRetirees(teams, n, { random = Math.random, keep = [] } = {}) {
  const pool = allPlayers(teams).filter(({ p }) => !keep.includes(p.id));
  const out = [];
  for (let i = 0; i < n && pool.length; i++) {
    const idx = weightedIndex(pool.map(({ p }) => (SCALE.MAX + 5 - p.ovr) ** 2), random);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

const between = ({ min, max }, random) => min + Math.floor(random() * (max - min + 1));

/** 1-2 CPU veterans entering the FA draft, never two from the same team. */
export function chooseFaEntrants(teams, { random = Math.random, keep = [], min = OFFSEASON.faEntrants.min, max = OFFSEASON.faEntrants.max } = {}) {
  const count = min + Math.floor(random() * (max - min + 1));
  const pool = allPlayers(teams).filter(({ p }) => !keep.includes(p.id));
  const out = [];
  while (out.length < count && pool.length) {
    const pick = pool.splice(Math.floor(random() * pool.length), 1)[0];
    if (!out.some((x) => x.team === pick.team)) out.push(pick);
  }
  return out;
}

/** Real players who left, back in the FA draft (each one rolls OFFSEASON.comeback.chance), at most `room` of them. */
export function chooseReturners(away = [], room = Infinity, { random = Math.random } = {}) {
  const back = away.filter(() => random() < OFFSEASON.comeback.chance);
  for (let i = back.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [back[i], back[j]] = [back[j], back[i]]; }
  return back.slice(0, Math.max(0, room));
}

// ---------------------------------------------------------------------------
// Rookies
// ---------------------------------------------------------------------------

/** Brand-new (fictional) players, a bit below league average with some upside. */
export function makeRookies(n, { random = Math.random, year = 1, taken = new Set() } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    let name = '';
    for (let tries = 0; tries < 50; tries++) {
      name = `${pickOne(ROOKIE_FIRST, random)} ${pickOne(ROOKIE_LAST, random)}`;
      if (!taken.has(name)) break;
    }
    taken.add(name);
    const position = pickOne(ROOKIE_POSITIONS, random);
    const pos = simPosition(position);
    const pitcher = pos.slots.includes('P') && !pos.wild;
    const ratings = {
      contact: clamp(DEFAULTS.noStats + gauss(random) * 7),
      power: clamp(DEFAULTS.noStats + gauss(random) * 7),
      speed: clamp(DEFAULTS.noStats + 2 + gauss(random) * 7),
      range: clamp(DEFAULTS.defense + gauss(random) * 6),
      arm: clamp(DEFAULTS.defense + gauss(random) * 6),
      pitch: pitcher ? clamp(DEFAULTS.pitcherNoStats + gauss(random) * 6) : DEFAULTS.nonPitcher
    };
    const { ovr, slot } = bestOverall(ratings, pos);
    out.push({
      id: `rookie-y${year}-${i + 1}`, name, team: '', position, pos,
      line: null, computed: { ...ratings }, ratings, edited: new Set(), ovr, bestSlot: slot,
      rookie: true
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The draft
// ---------------------------------------------------------------------------

const hasNatural = (roster, slot) => roster.some((p) => !p.pos.wild && p.pos.slots.includes(slot));

/** CPU pick value: overall, plus a need bump for P/C, plus noise. */
function pickScore(p, roster, random) {
  let s = p.ovr + gauss(random) * OFFSEASON.pickNoise;
  for (const slot of ['P', 'C']) {
    if (!hasNatural(roster, slot) && !p.pos.wild && p.pos.slots.includes(slot)) s += OFFSEASON.needBonus;
  }
  return s;
}

/**
 * Teams below their target size pick in order, round after round, until the
 * pool is empty or everyone is full.
 * @returns {{ teams, picks: { no, round, team, player, from }[] }}
 */
export function runDraft({ teams, pool, order, targets, snake = false, random = Math.random }) {
  const rosters = cloneTeams(teams);
  const left = [...pool];
  const picks = [];
  let round = 0;
  while (left.length) {
    round++;
    const seq = snake && round % 2 === 0 ? [...order].reverse() : order;
    let picked = false;
    for (const team of seq) {
      if (!left.length) break;
      if ((rosters[team]?.length || 0) >= (targets[team] ?? Infinity)) continue;
      const scores = left.map((x) => pickScore(x.player, rosters[team] || [], random));
      const best = scores.indexOf(Math.max(...scores));
      const { player, from } = left.splice(best, 1)[0];
      const signed = { ...player, team };
      (rosters[team] ||= []).push(signed);
      picks.push({ no: picks.length + 1, round, team, player: signed, from });
      picked = true;
    }
    if (!picked) break;   // everyone full; leftovers go unsigned
  }
  return { teams: rosters, picks, unsigned: left.map((x) => x.player) };
}

/**
 * The whole offseason roster shuffle.
 * @param {object} args
 * @param {object} args.teams          { [team]: player[] }
 * @param {string[]} args.standings    best -> worst
 * @param {string} args.careerId       the career player's id
 * @param {boolean} [args.careerDeclared]  he chose "Enter the FA draft"
 * @param {boolean} [args.redraft]     board called a full redraft (and it wasn't cancelled)
 * @param {string}  [args.stripTopPick] team that lost the #1 pick for tanking
 * @param {boolean|string} [args.expansion]  true = a random team from EXPANSION_TEAMS joins
 *                                     (or pass a name); it picks first each round
 * @param {number}  [args.year]        career season number, for rookie ids
 * @param {object[]} [args.away]       real players who left in earlier offseasons (could come back)
 * @param {string[]} [args.locked]     teams that sit the offseason out (the Sofa Kings): nobody
 *                                     leaves, enters the FA draft or gets redrafted, and they don't pick
 * @returns {{ teams, picks, retired, faEntrants, returned, rookies, careerTeam, careerPick, redraft }}
 */
export function runOffseason({ teams, standings, careerId, careerDeclared = false, redraft = false, stripTopPick = null, expansion = null, year = 1, away = [], locked = [], random = Math.random }) {
  const order = draftOrder(standings, { stripTopPick }).filter((t) => !locked.includes(t));
  const targets = Object.fromEntries(Object.entries(teams).map(([t, ps]) => [t, ps.length]));
  const keep = [careerId, ...locked.flatMap((t) => (teams[t] || []).map((p) => p.id))];
  const taken = new Set(allPlayers(teams).map(({ p }) => p.name));
  const working = cloneTeams(teams);

  // An expansion team starts empty, sized like a typical roster, and picks first each round.
  let expansionSize = 0;
  let expansionTeam = null;
  if (expansion === true) {
    expansionTeam = pickExpansionTeam(Object.keys(teams), random);
    expansion = expansionTeam?.name || null;
  } else if (expansion) {
    expansionTeam = EXPANSION_TEAMS.find((t) => t.name === expansion) || { name: expansion, color: '#555555' };
  }
  if (expansion && !working[expansion]) {
    const sizes = Object.values(teams).map((ps) => ps.length).sort((a, b) => a - b);
    expansionSize = sizes[Math.floor(sizes.length / 2)] || 0;
    working[expansion] = [];
    targets[expansion] = expansionSize;
    order.unshift(expansion);
  }

  // Players who don't come back are replaced by rookies; the expansion roster is
  // filled by its extra FA veterans plus more rookies, so every open spot gets filled.
  const retired = chooseRetirees(working, between(OFFSEASON.departures, random), { random, keep });
  retired.forEach(({ team, p }) => removeFrom(working, team, p.id));

  let pool;
  let faEntrants = [];
  if (redraft) {
    // Everyone back in the pool; snake draft so it stays fair.
    pool = allPlayers(working).filter(({ team }) => !locked.includes(team)).map(({ team, p }) => ({ player: p, from: team }));
    for (const t of Object.keys(working)) if (!locked.includes(t)) working[t] = [];
  } else {
    const range = expansionSize ? OFFSEASON.expansion.faEntrants : OFFSEASON.faEntrants;
    faEntrants = chooseFaEntrants(working, { random, keep, ...range });
    if (careerDeclared) {
      const me = allPlayers(working).find(({ p }) => p.id === careerId);
      if (me) faEntrants.push(me);
    }
    faEntrants.forEach(({ team, p }) => removeFrom(working, team, p.id));
    pool = faEntrants.map(({ team, p }) => ({ player: p, from: team }));
  }
  const openSpots = Object.entries(targets).reduce((n, [t, size]) => n + Math.max(0, size - working[t].length), 0);
  // Guys who left a season or two ago, back before any rookies (never more than the open spots).
  const onRosters = new Set(allPlayers(working).map(({ p }) => p.id));
  const returned = chooseReturners(away.filter((p) => p && !onRosters.has(p.id) && !pool.some((x) => x.player.id === p.id)), openSpots - pool.length, { random });
  returned.forEach((p) => { pool.push({ player: { ...p, returning: true }, from: null }); taken.add(p.name); });
  const rookies = makeRookies(Math.max(0, openSpots - pool.length), { random, year, taken });
  rookies.forEach((r) => pool.push({ player: r, from: null }));

  const result = runDraft({ teams: working, pool, order, targets, snake: redraft, random });
  const careerPick = result.picks.find((x) => x.player.id === careerId) || null;
  const careerTeam = Object.entries(result.teams).find(([, ps]) => ps.some((p) => p.id === careerId))?.[0] || null;

  return {
    teams: result.teams,
    picks: result.picks,
    unsigned: result.unsigned,
    retired,
    faEntrants,
    returned,
    rookies,
    careerTeam,
    careerPick,
    redraft,
    expansion: expansionSize ? expansionTeam : null   // { name, color }
  };
}
