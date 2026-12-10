// js/domain/similarity.js
// "Most similar players", in the spirit of Baseball-Reference's similarity
// scores. Pure: rows in, ranked matches out.
//
//   import { similarPlayers, CAREER_FEATURES, SEASON_FEATURES } from './js/domain/similarity.js';
//   const list = similarPlayers(me, pool, CAREER_FEATURES, { limit: 8 });
//   -> [{ row, score }] best first; score is out of 1000.
//
// Each feature's gap is measured in standard deviations of that feature across
// the pool, so a stat with a wide spread (career hits) doesn't swamp a tight
// one (BA+). score = 1000 - 100 x the weighted sum of the gaps, so a player
// one standard deviation away on everything scores 900. A feature either row
// has no value for is left out and the other weights are scaled up.
//
// Careers compare volume (games, PA, hits, runs) and quality (BA+, R/PA+,
// OBP); BA+ and R/PA+ are against each season's league, so a .400 hitter in a
// high-offense season isn't matched to a .400 hitter in a low one. Seasons
// compare quality, walk rate and playing time.

import { battingLine, plusStats } from './stats.js';

const pa = (r) => (Number(r.atBats) || 0) + (Number(r.walks) || 0);

export const CAREER_FEATURES = Object.freeze([
  { key: 'games', weight: 0.15, value: (r) => r.games },
  { key: 'pa', weight: 0.15, value: pa },
  { key: 'hits', weight: 0.1, value: (r) => r.hits },
  { key: 'runs', weight: 0.1, value: (r) => r.runs },
  { key: 'baPlus', weight: 0.2, value: (r) => plusStats(r).baPlus },
  { key: 'rpaPlus', weight: 0.15, value: (r) => plusStats(r).rpaPlus },
  { key: 'obp', weight: 0.15, value: (r) => (pa(r) ? battingLine(r).obp : null) }
]);

export const SEASON_FEATURES = Object.freeze([
  { key: 'baPlus', weight: 0.3, value: (r) => plusStats(r).baPlus },
  { key: 'rpaPlus', weight: 0.25, value: (r) => plusStats(r).rpaPlus },
  { key: 'obp', weight: 0.2, value: (r) => (pa(r) ? battingLine(r).obp : null) },
  { key: 'bbRate', weight: 0.1, value: (r) => (pa(r) ? r.walks / pa(r) : null) },
  { key: 'pa', weight: 0.15, value: pa }
]);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function spread(values) {
  if (values.length < 2) return 0;
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((t, v) => t + (v - m) ** 2, 0) / values.length);
}

/**
 * @param {object} target   the row to match
 * @param {object[]} pool   candidate rows (the target, by identity or `same`, is skipped)
 * @param {object[]} features CAREER_FEATURES or SEASON_FEATURES
 * @param {object} [o]
 * @param {number} [o.limit=8]
 * @param {(a, b) => boolean} [o.same] true when a pool row is the target player
 */
export function similarPlayers(target, pool, features, { limit = 8, same = null } = {}) {
  const sds = features.map((f) => spread(pool.map(f.value).filter(isNum)));
  const mine = features.map((f) => f.value(target));
  const out = [];
  for (const row of pool) {
    if (row === target || (same && same(row, target))) continue;
    let gap = 0, weight = 0;
    features.forEach((f, i) => {
      const a = mine[i], b = f.value(row);
      if (!isNum(a) || !isNum(b) || !(sds[i] > 0)) return;
      gap += f.weight * Math.abs(a - b) / sds[i];
      weight += f.weight;
    });
    if (weight < 0.5) continue;   // too little to compare
    out.push({ row, score: Math.max(0, Math.round(1000 - (100 * gap) / weight)) });
  }
  out.sort((a, b) => b.score - a.score || String(a.row.name).localeCompare(String(b.row.name)));
  return out.slice(0, limit);
}
