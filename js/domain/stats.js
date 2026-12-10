// js/domain/stats.js
// Stat formulas, in one place. Pure functions: numbers in, numbers out.
// Display formatting (.346, 3.50) stays in js/ui/format.js (fmtAvg, fmtRate).
//
//   import { battingLine, acesBPIForSeason, bwarForSeason, era } from './js/domain/stats.js';
//
// The formulas match what the stats pipeline (aggregate-stats.html) writes to
// aggregatedPlayerStats, so a page that recomputes a number shows the same
// value the stored one has:
//   AVG  = H / AB
//   OBP  = (H + BB) / (AB + BB)            (no HBP or sacrifice flies are tracked)
//   PA   = AB + BB
//   SLG  = TB / AB, TB = 1B + 2x2B + 3x3B + 4xHR
//   OPS  = OBP + SLG
//   R/PA = R / PA
//   ERA  = runs allowed x 7 / IP             (7-inning games; all runs count)
//   acesBPI, bWAR and the + stats (BA+, R/PA+, OPS+): see their sections below.
//
// Rate stats come back unrounded. Round only for display.

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** Number from a stored value: '12' -> 12, null/''/NaN -> 0. */
export function num(value) {
  const n = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Counting stats from a stat record, whatever its field names.
 * Reads the aggregatedPlayerStats names first, then older aliases.
 */
export function battingCounts(record = {}) {
  const r = record || {};
  return {
    games: num(r.games ?? r.G),
    atBats: num(r.atBats ?? r.AB ?? r.ab),
    hits: num(r.hits ?? r.H ?? r.h),
    runs: num(r.runs ?? r.R ?? r.r),
    walks: num(r.walks ?? r.BB ?? r.bb),
    doubles: num(r.doubles ?? r['2B']),
    triples: num(r.triples ?? r['3B']),
    homeRuns: num(r.homeRuns ?? r.HR ?? r.hr),
    rbi: num(r.rbi ?? r.RBI),
    strikeouts: num(r.strikeouts ?? r.SO ?? r.K)
  };
}

export function pitchingCounts(record = {}) {
  const r = record || {};
  return {
    games: num(r.games ?? r.G),
    inningsPitched: num(r.inningsPitched ?? r.IP),
    runsAllowed: num(r.runsAllowed ?? r.runs_allowed ?? r['runs allowed']),
    earnedRuns: num(r.earnedRuns),
    strikeouts: num(r.strikeouts),
    walks: num(r.walks),
    hits: num(r.hits),
    wins: num(r.wins),
    losses: num(r.losses),
    saves: num(r.saves)
  };
}

// ---------------------------------------------------------------------------
// Batting
// ---------------------------------------------------------------------------

const ratio = (top, bottom) => (bottom > 0 ? top / bottom : 0);

export const plateAppearances = (atBats, walks) => num(atBats) + num(walks);
export const battingAverage = (hits, atBats) => ratio(num(hits), num(atBats));
export const onBasePct = (hits, walks, atBats) => ratio(num(hits) + num(walks), num(atBats) + num(walks));
export const runsPerPA = (runs, atBats, walks) => ratio(num(runs), num(atBats) + num(walks));

/** Total bases. Hits not split into types count as singles. */
export function totalBases({ hits = 0, doubles = 0, triples = 0, homeRuns = 0 } = {}) {
  const singles = Math.max(0, num(hits) - num(doubles) - num(triples) - num(homeRuns));
  return singles + 2 * num(doubles) + 3 * num(triples) + 4 * num(homeRuns);
}

export const sluggingPct = (counts) => ratio(totalBases(counts), num(counts?.atBats));

/**
 * Every batting rate for a stat record:
 *   { ...counts, pa, avg, obp, slg, ops, runsPerPA, hasHitTypes }
 * hasHitTypes is false when the record has no 2B/3B (most seasons before
 * 2026), in which case SLG treats every non-HR hit as a single.
 */
export function battingLine(record) {
  const c = battingCounts(record);
  const pa = c.atBats + c.walks;
  const obp = onBasePct(c.hits, c.walks, c.atBats);
  const slg = sluggingPct(c);
  return {
    ...c,
    pa,
    avg: battingAverage(c.hits, c.atBats),
    obp,
    slg,
    ops: obp + slg,
    runsPerPA: runsPerPA(c.runs, c.atBats, c.walks),
    hasHitTypes: c.doubles > 0 || c.triples > 0
  };
}

// ---------------------------------------------------------------------------
// Pitching
// ---------------------------------------------------------------------------

export const GAME_INNINGS = 7;

/** ERA on 7 innings, from runs allowed (the league doesn't track earned runs). null with no innings. */
export function era(runsAllowed, inningsPitched, { gameInnings = GAME_INNINGS } = {}) {
  const ip = num(inningsPitched);
  return ip > 0 ? (num(runsAllowed) * gameInnings) / ip : null;
}

/** Runs allowed per inning x 7, from a stat record. null with no innings. */
export function pitchingLine(record) {
  const c = pitchingCounts(record);
  return { ...c, era: era(c.runsAllowed, c.inningsPitched) };
}

// ---------------------------------------------------------------------------
// Qualifiers
// ---------------------------------------------------------------------------

export const QUALIFIERS = Object.freeze({
  PA_PER_TEAM_GAME: 2,   // season AVG/OBP leaders: PA >= 2 x team games played
  IP_PER_TEAM_GAME: 2,   // season ERA leaders: IP >= 2 x team games played
  BWAR_MIN_PA: 20,       // bWAR is 0 below this
  CAREER_MIN_PA: 150,    // career AVG/OBP leaders
  CAREER_MIN_IP: 30,     // combined-season ERA (the old pitching page's 30 IP)
  ALL_TIME_MIN_AB: 10    // batting page all-time rate leaders
});

export function minPAForTeamGames(teamGames) {
  return num(teamGames) * QUALIFIERS.PA_PER_TEAM_GAME;
}

export function isQualifiedBatter(record, teamGames) {
  const c = battingCounts(record);
  return c.atBats + c.walks >= minPAForTeamGames(teamGames);
}

export function isQualifiedPitcher(record, teamGames) {
  return pitchingCounts(record).inningsPitched >= num(teamGames) * QUALIFIERS.IP_PER_TEAM_GAME;
}

/** Text for a leaderboard footnote: 'Min 2.0 PA per team game'. */
export function qualifierLabel(kind = 'batting') {
  return kind === 'pitching'
    ? `Min ${QUALIFIERS.IP_PER_TEAM_GAME.toFixed(1)} IP per team game`
    : `Min ${QUALIFIERS.PA_PER_TEAM_GAME.toFixed(1)} PA per team game`;
}

// ---------------------------------------------------------------------------
// acesBPI
// ---------------------------------------------------------------------------
// A season score centered on 50: 50 + 10 x the weighted z-score of
//   50% AVG, 10% OBP, 30% R/PA, 10% games played,
// each z-score against that season's non-sub players with at least one AB
// (population standard deviation). Subs get no acesBPI.

export const ACES_BPI_WEIGHTS = Object.freeze({
  battingAverage: 0.5,
  onBasePercentage: 0.1,
  runsPerPA: 0.3,
  games: 0.1
});

const BPI_FIELDS = Object.keys(ACES_BPI_WEIGHTS);

function bpiInputs(record) {
  const c = battingCounts(record);
  return {
    battingAverage: battingAverage(c.hits, c.atBats),
    onBasePercentage: onBasePct(c.hits, c.walks, c.atBats),
    runsPerPA: runsPerPA(c.runs, c.atBats, c.walks),
    games: c.games,
    atBats: c.atBats
  };
}

const isSubRecord = (record) => String(record?.sub || '').toLowerCase() === 'yes' || record?.isSub === true;

function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

function stdDev(values, m) {
  if (values.length < 2) return 1;
  return Math.sqrt(values.reduce((s, x) => s + (x - m) ** 2, 0) / values.length) || 1;
}

/**
 * League means and standard deviations for one season.
 * @param {object[]} records  season stat records (counts) for every player
 */
export function acesBPIBaseline(records) {
  const pool = records.filter((r) => !isSubRecord(r)).map(bpiInputs).filter((p) => p.atBats > 0);
  const baseline = { players: pool.length };
  for (const field of BPI_FIELDS) {
    const values = pool.map((p) => p[field]);
    const m = mean(values);
    baseline[field] = { mean: m, stdDev: stdDev(values, m) };
  }
  return baseline;
}

/** One player's acesBPI against a season baseline. Subs get null. */
export function acesBPI(record, baseline) {
  if (isSubRecord(record)) return null;
  const p = bpiInputs(record);
  let z = 0;
  for (const field of BPI_FIELDS) {
    const { mean: m, stdDev: sd } = baseline[field];
    z += (sd === 0 ? 0 : (p[field] - m) / sd) * ACES_BPI_WEIGHTS[field];
  }
  return 50 + 10 * z;
}

/** acesBPI for every record of a season, in the same order. */
export function acesBPIForSeason(records) {
  const baseline = acesBPIBaseline(records);
  return records.map((r) => acesBPI(r, baseline));
}

// ---------------------------------------------------------------------------
// bWAR
// ---------------------------------------------------------------------------
// wOBA weights: BB 0.30, 1B 0.46, 2B 0.75, 3B 1.02, HR 1.40.
//   Full: a record with complete hit types uses its real 2B and 3B.
//   Imputed: a record without them, in a season where some teams have them,
//     splits its non-HR hits into 1B/2B/3B at the typed teams' rates.
//   Simplified (seasons with no hit types at all): every non-HR hit is 0.70.
// HR is real in every season.
// Replacement = 50% of the season's PA-weighted league wOBA.
// bWAR = (wOBA - replacement) x PA / RPW, RPW = 0.5 x league runs per game.
// Below 20 PA, or negative, bWAR is 0.

export const BWAR_WEIGHTS = Object.freeze({
  wBB: 0.3,
  w1B: 0.46,
  w2B: 0.75,
  w3B: 1.02,
  wHR: 1.4,
  wFlat: 0.7,      // simplified: 1B, 2B and 3B alike
  replPct: 50,
  minPA: QUALIFIERS.BWAR_MIN_PA,
  rpwMul: 0.5,
  defaultRunsPerGame: 14,
  default2BRate: 0.22,   // share of non-HR hits, when no team has hit types
  default3BRate: 0.05
});

/** Total runs per completed game (both teams), from game docs. */
export function leagueRunsPerGame(games) {
  let runs = 0;
  let count = 0;
  for (const g of games || []) {
    if (!g?.winner || String(g.winner).trim() === '') continue;
    runs += num(g.homeScore ?? g['home score']) + num(g.awayScore ?? g['away score']);
    count++;
  }
  return count > 0 ? runs / count : null;
}

/** Simplified wOBA: non-HR hits at the flat weight. */
export function wOBA(record, weights = BWAR_WEIGHTS) {
  const c = battingCounts(record);
  const pa = c.atBats + c.walks;
  if (pa <= 0) return 0;
  const nonHR = Math.max(0, c.hits - c.homeRuns);
  return (weights.wBB * c.walks + weights.wFlat * nonHR + weights.wHR * c.homeRuns) / pa;
}

/** 2B and 3B as shares of non-HR hits across the typed records. */
export function hitTypeRates(records, weights = BWAR_WEIGHTS) {
  let nonHR = 0, dbl = 0, tri = 0;
  for (const r of records) {
    const c = battingCounts(r);
    nonHR += Math.max(0, c.hits - c.homeRuns);
    dbl += c.doubles;
    tri += c.triples;
  }
  return nonHR > 0
    ? { double: dbl / nonHR, triple: tri / nonHR }
    : { double: weights.default2BRate, triple: weights.default3BRate };
}

/** 1B/2B/3B/HR for a record: real when `typed`, else non-HR hits split at `rates`. */
export function hitMix(record, typed, rates) {
  const c = battingCounts(record);
  const nonHR = Math.max(0, c.hits - c.homeRuns);
  let dbl, tri;
  if (typed) {
    dbl = Math.min(c.doubles, nonHR);
    tri = Math.min(c.triples, nonHR - dbl);
  } else {
    dbl = Math.round(nonHR * rates.double);
    tri = Math.round(nonHR * rates.triple);
    if (dbl + tri > nonHR) {
      const scale = nonHR / (dbl + tri);
      dbl = Math.round(dbl * scale);
      tri = Math.min(Math.round(tri * scale), nonHR - dbl);
    }
  }
  return { single: nonHR - dbl - tri, double: dbl, triple: tri, homeRun: c.homeRuns };
}

/** Full wOBA from a hit mix (hitMix). */
export function wOBAFull(record, mix, weights = BWAR_WEIGHTS) {
  const c = battingCounts(record);
  const pa = c.atBats + c.walks;
  if (pa <= 0) return 0;
  return (weights.wBB * c.walks + weights.w1B * mix.single + weights.w2B * mix.double
    + weights.w3B * mix.triple + weights.wHR * mix.homeRun) / pa;
}

/**
 * bWAR for every record of a season, in the same order.
 * @param {object[]} records  season stat records
 * @param {object}   [opts]
 * @param {number}   [opts.runsPerGame]  league runs per game (leagueRunsPerGame); default 14
 * @param {(record: object) => boolean} [opts.typed]  true when a record has
 *        complete hit types. Given: full bWAR (imputed for the records it
 *        rejects). Left out: simplified bWAR.
 * @returns {{ values: number[], methods: string[], wobas: number[], leagueWOBA: number,
 *   replacementWOBA: number, runsPerWin: number, rates: ?{double: number, triple: number} }}
 */
export function bwarForSeason(records, { runsPerGame = null, weights = BWAR_WEIGHTS, typed = null } = {}) {
  const full = typeof typed === 'function';
  const isTyped = full ? records.map((r) => !!typed(r)) : records.map(() => false);
  const rates = full ? hitTypeRates(records.filter((r, i) => isTyped[i]), weights) : null;
  const rows = records.map((r, i) => {
    const c = battingCounts(r);
    const pa = c.atBats + c.walks;
    if (!full) return { pa, woba: wOBA(r, weights), method: 'simplified' };
    return { pa, woba: wOBAFull(r, hitMix(r, isTyped[i], rates), weights), method: isTyped[i] ? 'full' : 'imputed' };
  });
  const counted = rows.filter((r) => r.pa > 0);
  const totalPA = counted.reduce((s, r) => s + r.pa, 0);
  const leagueWOBA = totalPA > 0 ? counted.reduce((s, r) => s + r.woba * r.pa, 0) / totalPA : 0;
  const replacementWOBA = leagueWOBA * (weights.replPct / 100);
  const runsPerWin = (runsPerGame ?? weights.defaultRunsPerGame) * weights.rpwMul;
  const values = rows.map((r) => {
    if (r.pa <= 0 || r.pa < weights.minPA) return 0;
    const raw = runsPerWin > 0 ? ((r.woba - replacementWOBA) * r.pa) / runsPerWin : 0;
    return Math.max(0, raw);
  });
  return { values, methods: rows.map((r) => r.method), wobas: rows.map((r) => r.woba), leagueWOBA, replacementWOBA, runsPerWin, rates };
}

// ---------------------------------------------------------------------------
// League-adjusted (+) stats: 100 = league average that season
// ---------------------------------------------------------------------------
// A player's rate against the league's that season, x 100, so 120 is 20%
// better than average however much offense that season had. A career weighs
// each season by its playing time: career BA+ is his hits over the hits a
// league-average hitter would have had in the same at-bats, season by season.
//   BA+    = 100 x H / xH,   xH  = sum(AB x lgBA)            every season
//   R/PA+  = 100 x R / xR,   xR  = sum(PA x lgR/PA)          every season
//   OPS+   = 100 x (OB / xOB + TB / xTB - 1)                 full hit types only
//            OB = H + BB, xOB = sum(PA x lgOBP), xTB = sum(AB x lgSLG)
//            floored at 0 (the formula can go negative for a very weak line)
// League rates count every batter that season, subs included. lgSLG only
// counts rows with full hit types (season-ids.js hasCompleteHitTypes).

/**
 * League rates per base season.
 * records: [{ seasonId, atBats, hits, runs, walks, doubles, triples, homeRuns, hasHitTypes }]
 * Returns Map(seasonId -> { ba, rpa, obp, slg | null }).
 */
export function leagueBaselines(records = []) {
  const tot = new Map();
  for (const r of records) {
    if (!r?.seasonId) continue;
    const c = battingCounts(r);
    const t = tot.get(r.seasonId) || { ab: 0, h: 0, r: 0, bb: 0, tAB: 0, tb: 0 };
    t.ab += c.atBats; t.h += c.hits; t.r += c.runs; t.bb += c.walks;
    if (r.hasHitTypes) { t.tAB += c.atBats; t.tb += totalBases(c); }
    tot.set(r.seasonId, t);
  }
  const out = new Map();
  for (const [sid, t] of tot) {
    out.set(sid, {
      ba: ratio(t.h, t.ab),
      rpa: ratio(t.r, t.ab + t.bb),
      obp: ratio(t.h + t.bb, t.ab + t.bb),
      slg: t.tAB > 0 ? ratio(t.tb, t.tAB) : null
    });
  }
  return out;
}

/** What a league-average hitter would have done in this record's playing time. */
export function expectedLine(record, base) {
  if (!base) return { xH: 0, xR: 0, xOB: 0, xTB: 0 };
  const c = battingCounts(record);
  const pa = c.atBats + c.walks;
  return {
    xH: c.atBats * base.ba,
    xR: pa * base.rpa,
    xOB: pa * base.obp,
    xTB: record?.hasHitTypes && base.slg !== null ? c.atBats * base.slg : 0
  };
}

/**
 * BA+, R/PA+ and OPS+ from a record carrying xH, xR, xOB, xTB (expectedLine,
 * summed over seasons for a career). null where there is nothing to compare.
 */
export function plusStats(record = {}) {
  const c = battingCounts(record);
  const xH = num(record.xH), xR = num(record.xR), xOB = num(record.xOB), xTB = num(record.xTB);
  return {
    baPlus: xH > 0 ? (100 * c.hits) / xH : null,
    rpaPlus: xR > 0 ? (100 * c.runs) / xR : null,
    opsPlus: record.hasHitTypes && xOB > 0 && xTB > 0
      ? Math.max(0, 100 * ((c.hits + c.walks) / xOB + totalBases(c) / xTB - 1))
      : null
  };
}

// ---------------------------------------------------------------------------
// Rounding
// ---------------------------------------------------------------------------

/** Round half away from zero to `digits` places (0.0005 -> 0.001). */
export function roundTo(value, digits = 3) {
  const n = num(value);
  const f = 10 ** digits;
  return Math.sign(n) * Math.round(Math.abs(n) * f + Number.EPSILON) / f;
}

// ---------------------------------------------------------------------------
// Career totals from a player's seasons map
// ---------------------------------------------------------------------------
// Used by the stats pipeline (aggregate-stats) and by account linking
// (player-links), so both build career the same way.

export function recalculateCareer(seasonsObject) {
  const career = {
    games: 0, atBats: 0, hits: 0, runs: 0, walks: 0,
    doubles: 0, triples: 0, homeRuns: 0, rbi: 0,
    strikeouts: 0, stolenBases: 0,
    acesBPITotal: 0, acesBPICount: 0,
    vsOpponent: {},  // Career vs opponent totals
    splits: {        // Career splits aggregated from seasons with game-level data
      home: { games: 0, atBats: 0, hits: 0, runs: 0, walks: 0, doubles: 0, triples: 0, homeRuns: 0, rbi: 0 },
      away: { games: 0, atBats: 0, hits: 0, runs: 0, walks: 0, doubles: 0, triples: 0, homeRuns: 0, rbi: 0 },
      regular: { games: 0, atBats: 0, hits: 0, runs: 0, walks: 0, doubles: 0, triples: 0, homeRuns: 0, rbi: 0 },
      playoff: { games: 0, atBats: 0, hits: 0, runs: 0, walks: 0, doubles: 0, triples: 0, homeRuns: 0, rbi: 0 }
    }
  };

  Object.entries(seasonsObject).forEach(([seasonId, season]) => {
    career.games += season.games || 0;
    career.atBats += season.atBats || 0;
    career.hits += season.hits || 0;
    career.runs += season.runs || 0;
    career.walks += season.walks || 0;
    career.doubles += season.doubles || 0;
    career.triples += season.triples || 0;
    career.homeRuns += season.homeRuns || 0;
    career.rbi += season.rbi || 0;
    career.strikeouts += season.strikeouts || 0;
    career.stolenBases += season.stolenBases || 0;
    
    const sub = (season.sub || '').toLowerCase();
    if (season.acesBPI && season.acesBPI > 0 && sub !== 'yes') {
      career.acesBPITotal += season.acesBPI;
      career.acesBPICount++;
    }
    
    // Aggregate vsOpponent data from seasons that have it (game-based seasons)
    if (season.vsOpponent) {
      Object.entries(season.vsOpponent).forEach(([opponent, oppStats]) => {
        if (!career.vsOpponent[opponent]) {
          career.vsOpponent[opponent] = {
            games: 0, atBats: 0, hits: 0, runs: 0, walks: 0,
            doubles: 0, triples: 0, homeRuns: 0, rbi: 0
          };
        }
        const careerOpp = career.vsOpponent[opponent];
        careerOpp.games += oppStats.games || 0;
        careerOpp.atBats += oppStats.atBats || 0;
        careerOpp.hits += oppStats.hits || 0;
        careerOpp.runs += oppStats.runs || 0;
        careerOpp.walks += oppStats.walks || 0;
        careerOpp.doubles += oppStats.doubles || 0;
        careerOpp.triples += oppStats.triples || 0;
        careerOpp.homeRuns += oppStats.homeRuns || 0;
        careerOpp.rbi += oppStats.rbi || 0;
      });
    }
    
    // Aggregate splits data from seasons that have it (game-based seasons)
    if (season.splits) {
      ['home', 'away', 'regular', 'playoff'].forEach(splitKey => {
        const seasonSplit = season.splits[splitKey];
        const careerSplit = career.splits[splitKey];
        if (seasonSplit) {
          careerSplit.games += seasonSplit.games || 0;
          careerSplit.atBats += seasonSplit.atBats || 0;
          careerSplit.hits += seasonSplit.hits || 0;
          careerSplit.runs += seasonSplit.runs || 0;
          careerSplit.walks += seasonSplit.walks || 0;
          careerSplit.doubles += seasonSplit.doubles || 0;
          careerSplit.triples += seasonSplit.triples || 0;
          careerSplit.homeRuns += seasonSplit.homeRuns || 0;
          careerSplit.rbi += seasonSplit.rbi || 0;
        }
      });
    }
  });

  career.battingAverage = career.atBats > 0 ? career.hits / career.atBats : 0;
  career.onBasePercentage = (career.atBats + career.walks) > 0
    ? (career.hits + career.walks) / (career.atBats + career.walks) : 0;
  career.acesBPI = career.acesBPICount > 0 ? career.acesBPITotal / career.acesBPICount : 0;
  
  // Calculate per-opponent career averages
  Object.values(career.vsOpponent).forEach(opp => {
    opp.battingAverage = opp.atBats > 0 ? opp.hits / opp.atBats : 0;
    opp.onBasePercentage = (opp.atBats + opp.walks) > 0
      ? (opp.hits + opp.walks) / (opp.atBats + opp.walks) : 0;
  });
  
  // Calculate career splits averages
  Object.values(career.splits).forEach(split => {
    split.battingAverage = split.atBats > 0 ? split.hits / split.atBats : 0;
    split.onBasePercentage = (split.atBats + split.walks) > 0
      ? (split.hits + split.walks) / (split.atBats + split.walks) : 0;
  });

  delete career.acesBPITotal;
  delete career.acesBPICount;

  return career;
}

export function recalculatePitchingCareer(pitchingSeasonsObject) {
  const career = {
    games: 0, inningsPitched: 0, runsAllowed: 0, earnedRuns: 0,
    strikeouts: 0, walks: 0, hits: 0, wins: 0, losses: 0, saves: 0
  };

  Object.values(pitchingSeasonsObject).forEach(season => {
    career.games += season.games || 0;
    career.inningsPitched += season.inningsPitched || 0;
    career.runsAllowed += season.runsAllowed || 0;
    career.earnedRuns += season.earnedRuns || 0;
    career.strikeouts += season.strikeouts || 0;
    career.walks += season.walks || 0;
    career.hits += season.hits || 0;
    career.wins += season.wins || 0;
    career.losses += season.losses || 0;
    career.saves += season.saves || 0;
  });

  career.earnedRunAverage = career.inningsPitched > 0
    ? (career.runsAllowed * 7) / career.inningsPitched : 0;

  return career;
}
