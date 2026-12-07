// js/admin/districts-algo.js
// The math behind admin/districts.html: split households into K districts of
// (nearly) equal headcount that stay compact on the map, optionally trading
// some compactness for an even spread of talent. No DOM, no Firebase, so it
// can be tested on its own.
//
//   drawDistricts({ units, k, mode, balance, tol, seed }) -> { assign, sizes, talent, centers, ... }
//
// units: [{ x, y, n, t, lock }]  one per household
//   x, y  position in km (see project())
//   n     people in the household
//   t     their summed talent rating
//   lock  district index the household must stay in, or -1
//
// Step 1 (compact + equal size): capacity-limited k-means, best of several
//   random starts. Each round hands every (household, district) pair out in
//   order of distance, skipping districts that are full.
// Step 2 (local search): move or swap households between nearby districts
//   while sizes stay within tol of even, scoring
//     J = (1 - a) * spread / spread0 + a * imbalance / imbalance0
//   spread     = sum of n * distance^2 to the district's center
//   imbalance  = sum over districts of (talent - average talent)^2
//   a          = balance (0..1) in talent mode, 0 in headcount mode
//   spread0 is step 1's spread; imbalance0 is what a random split would give.

/** Small seeded random generator so a layout can be redrawn exactly. */
export function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** lat/lng -> km on a flat plane around (lat0, lng0). Fine across one town. */
export function project(lat, lng, lat0, lng0) {
  return { x: (lng - lng0) * Math.cos(lat0 * Math.PI / 180) * 111.32, y: (lat - lat0) * 110.57 };
}

const d2 = (u, c) => (u.x - c.x) ** 2 + (u.y - c.y) ** 2;

function centersOf(units, assign, k, prev) {
  const sx = new Array(k).fill(0), sy = new Array(k).fill(0), sn = new Array(k).fill(0);
  units.forEach((u, i) => { const c = assign[i]; if (c >= 0) { sx[c] += u.x * u.n; sy[c] += u.y * u.n; sn[c] += u.n; } });
  return sx.map((_, c) => (sn[c] ? { x: sx[c] / sn[c], y: sy[c] / sn[c] } : prev[c]));
}

function spreadOf(units, assign, centers) {
  let s = 0;
  units.forEach((u, i) => { s += u.n * d2(u, centers[assign[i]]); });
  return s;
}

function sums(units, assign, k) {
  const size = new Array(k).fill(0), tal = new Array(k).fill(0);
  units.forEach((u, i) => { size[assign[i]] += u.n; tal[assign[i]] += u.t; });
  return { size, tal };
}

/** k-means++ start; districts with locked households start at their center. */
function seedCenters(units, k, rand) {
  const centers = new Array(k).fill(null);
  for (let c = 0; c < k; c++) {
    const locked = units.filter(u => u.lock === c);
    if (locked.length) {
      const n = locked.reduce((s, u) => s + u.n, 0);
      centers[c] = { x: locked.reduce((s, u) => s + u.x * u.n, 0) / n, y: locked.reduce((s, u) => s + u.y * u.n, 0) / n };
    }
  }
  for (let c = 0; c < k; c++) {
    if (centers[c]) continue;
    const have = centers.filter(Boolean);
    const w = units.map(u => (have.length ? Math.min(...have.map(h => d2(u, h))) : 1) * u.n);
    const total = w.reduce((s, v) => s + v, 0);
    let r = rand() * total, pick = units.length - 1;
    for (let i = 0; i < units.length; i++) { r -= w[i]; if (r <= 0) { pick = i; break; } }
    centers[c] = { x: units[pick].x + (rand() - 0.5) * 1e-6, y: units[pick].y + (rand() - 0.5) * 1e-6 };
  }
  return centers;
}

/** One capacity-limited assignment pass. */
function capAssign(units, centers, k, cap) {
  const assign = new Array(units.length).fill(-1);
  const size = new Array(k).fill(0);
  units.forEach((u, i) => { if (u.lock >= 0) { assign[i] = u.lock; size[u.lock] += u.n; } });
  const pairs = [];
  units.forEach((u, i) => { if (u.lock < 0) for (let c = 0; c < k; c++) pairs.push([d2(u, centers[c]), i, c]); });
  pairs.sort((a, b) => a[0] - b[0]);
  for (const [, i, c] of pairs) {
    if (assign[i] >= 0 || size[c] + units[i].n > cap) continue;
    assign[i] = c; size[c] += units[i].n;
  }
  // Anything left (a big household when every district is nearly full) goes
  // to the nearest district with the most room.
  units.forEach((u, i) => {
    if (assign[i] >= 0) return;
    let best = 0, bestScore = Infinity;
    for (let c = 0; c < k; c++) { const s = (size[c] - cap) * 1e6 + d2(u, centers[c]); if (s < bestScore) { bestScore = s; best = c; } }
    assign[i] = best; size[best] += u.n;
  });
  return assign;
}

/** Move the cheapest households until every district is within [lo, hi] (when locks allow). */
function repairSizes(units, assign, centers, k, lo, hi) {
  const size = new Array(k).fill(0);
  units.forEach((u, i) => { size[assign[i]] += u.n; });
  for (let guard = 0; guard < 1000; guard++) {
    let c = -1, short = true;
    for (let j = 0; j < k; j++) { if (size[j] < lo && (c < 0 || size[j] < size[c])) { c = j; short = true; } }
    if (c < 0) for (let j = 0; j < k; j++) { if (size[j] > hi && (c < 0 || size[j] > size[c])) { c = j; short = false; } }
    if (c < 0) break;
    let best = -1, bestCost = Infinity, to = -1;
    units.forEach((u, i) => {
      if (u.lock >= 0) return;
      if (short) {
        const from = assign[i];
        if (from === c || size[from] - u.n < lo || size[c] + u.n > hi + 1) return;
        const cost = d2(u, centers[c]) - d2(u, centers[from]);
        if (cost < bestCost) { bestCost = cost; best = i; to = c; }
      } else if (assign[i] === c) {
        for (let j = 0; j < k; j++) {
          if (j === c || size[j] + u.n > hi) continue;
          const cost = d2(u, centers[j]) - d2(u, centers[c]);
          if (cost < bestCost) { bestCost = cost; best = i; to = j; }
        }
      }
    });
    if (best < 0) break;   // locks or big households make it impossible; leave it
    size[assign[best]] -= units[best].n; size[to] += units[best].n; assign[best] = to;
  }
  return assign;
}

function compactSplit(units, k, rand, restarts) {
  const N = units.reduce((s, u) => s + u.n, 0);
  const cap = Math.ceil(N / k);
  let best = null;
  for (let r = 0; r < restarts; r++) {
    let centers = seedCenters(units, k, rand);
    let assign = null;
    for (let it = 0; it < 40; it++) {
      const next = capAssign(units, centers, k, cap);
      centers = centersOf(units, next, k, centers);
      if (assign && next.every((c, i) => c === assign[i])) break;
      assign = next;
    }
    const spread = spreadOf(units, assign, centers);
    if (!best || spread < best.spread) best = { assign, centers, spread };
  }
  return best;
}

/**
 * @param {object} o
 * @param {Array}  o.units    households (see top of file)
 * @param {number} o.k        number of districts
 * @param {'talent'|'headcount'} o.mode
 * @param {number} o.balance  0..1, weight on talent in talent mode
 * @param {number} o.tol      allowed people above/below an even split
 * @param {number} o.seed
 */
export function drawDistricts({ units, k, mode = 'talent', balance = 0.5, tol = 1, seed = 1, restarts = 24 }) {
  if (!units.length) return { assign: [], sizes: new Array(k).fill(0), talent: new Array(k).fill(0), centers: [] };
  const rand = rng(seed);
  const start = compactSplit(units, k, rand, restarts);
  let { assign, centers } = start;

  const N = units.reduce((s, u) => s + u.n, 0);
  const T = units.reduce((s, u) => s + u.t, 0);
  const tBar = T / k;
  const lo = Math.max(0, Math.floor(N / k) - tol), hi = Math.ceil(N / k) + tol;
  assign = repairSizes(units, assign, centers, k, lo, hi);
  centers = centersOf(units, assign, k, centers);
  start.spread = spreadOf(units, assign, centers);
  const a = mode === 'talent' ? Math.min(1, Math.max(0, balance)) : 0;

  // Scale for the talent term: the imbalance a random split would give,
  // about N * variance of one person's rating.
  const meanR = T / N;
  const imb0 = Math.max(1e-9, units.reduce((s, u) => s + u.n * ((u.t / u.n) - meanR) ** 2, 0) * (k - 1) / k + 1e-6);
  const spread0 = Math.max(1e-9, start.spread);
  const wC = (1 - a) / spread0, wV = a / imb0;

  let { size, tal } = sums(units, assign, k);
  const members = () => { const m = Array.from({ length: k }, () => []); assign.forEach((c, i) => m[c].push(i)); return m; };
  const near = (u) => centers.map((c, j) => [d2(u, c), j]).sort((p, q) => p[0] - q[0]).slice(0, 4).map(p => p[1]);
  const dV = (ca, cb, ta, tb) => (tal[ca] - ta + tb - tBar) ** 2 + (tal[cb] + ta - tb - tBar) ** 2 - (tal[ca] - tBar) ** 2 - (tal[cb] - tBar) ** 2;

  // Sizes may start outside [lo, hi] only if locks force it; moves never make that worse.
  const okSize = (c, delta) => { const s = size[c] + delta; return (s >= lo && s <= hi) || (delta > 0 ? s <= size[c] : s >= size[c]); };

  for (let pass = 0; pass < 60; pass++) {
    let improved = false;
    const nearOf = units.map(near);
    let mem = members();
    // Single moves
    units.forEach((u, i) => {
      if (u.lock >= 0) return;
      const ca = assign[i];
      for (const cb of nearOf[i]) {
        if (cb === ca || !okSize(ca, -u.n) || !okSize(cb, u.n)) continue;
        const dJ = wC * u.n * (d2(u, centers[cb]) - d2(u, centers[ca])) + wV * dV(ca, cb, u.t, 0);
        if (dJ < -1e-12) {
          assign[i] = cb; size[ca] -= u.n; size[cb] += u.n; tal[ca] -= u.t; tal[cb] += u.t;
          improved = true; break;
        }
      }
    });
    mem = members();
    // Swaps between neighboring districts
    units.forEach((u, i) => {
      if (u.lock >= 0) return;
      for (const cb of nearOf[i]) {
        const ca = assign[i];
        if (cb === ca) continue;
        let bestJ = -1e-12, bestV = -1;
        for (const v of mem[cb]) {
          const w = units[v];
          if (w.lock >= 0 || assign[v] !== cb || !nearOf[v].includes(ca)) continue;
          const dn = w.n - u.n;
          if (!okSize(ca, dn) || !okSize(cb, -dn)) continue;
          const dJ = wC * (u.n * (d2(u, centers[cb]) - d2(u, centers[ca])) + w.n * (d2(w, centers[ca]) - d2(w, centers[cb])))
            + wV * dV(ca, cb, u.t, w.t);
          if (dJ < bestJ) { bestJ = dJ; bestV = v; }
        }
        if (bestV >= 0) {
          const w = units[bestV];
          assign[i] = cb; assign[bestV] = ca;
          size[ca] += w.n - u.n; size[cb] += u.n - w.n;
          tal[ca] += w.t - u.t; tal[cb] += u.t - w.t;
          mem[ca] = mem[ca].filter(x => x !== i).concat(bestV);
          mem[cb] = mem[cb].filter(x => x !== bestV).concat(i);
          improved = true;
          break;
        }
      }
    });
    centers = centersOf(units, assign, k, centers);
    ({ size, tal } = sums(units, assign, k));
    if (!improved) break;
  }

  const spread = spreadOf(units, assign, centers);
  const imbalance = tal.reduce((s, x) => s + (x - tBar) ** 2, 0);
  return {
    assign, centers, sizes: size, talent: tal,
    spread, imbalance,
    // 0..100 style scores for the page: how compact vs step 1, how even vs random
    compactScore: Math.round(100 * spread0 / Math.max(spread, 1e-9)),
    evenScore: Math.round(100 * Math.max(0, 1 - Math.sqrt(imbalance / imb0)))
  };
}

/** Convex hull (monotone chain) of [x, y] points; used to shade each district. */
export function hull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Relabel new districts so they keep the color they had before where they
 * mostly overlap (greedy on shared people). Locked districts keep their index.
 * Returns perm with perm[newIndex] = finalIndex.
 */
export function matchLabels(newAssign, oldAssign, units, k, lockedClusters = new Set()) {
  const overlap = Array.from({ length: k }, () => new Array(k).fill(0));
  newAssign.forEach((c, i) => { const o = oldAssign[i]; if (o >= 0) overlap[c][o] += units[i].n; });
  const perm = new Array(k).fill(-1), used = new Set();
  lockedClusters.forEach(c => { perm[c] = c; used.add(c); });
  const cand = [];
  for (let c = 0; c < k; c++) if (perm[c] < 0) for (let o = 0; o < k; o++) if (!used.has(o)) cand.push([overlap[c][o], c, o]);
  cand.sort((x, y) => y[0] - x[0]);
  for (const [, c, o] of cand) { if (perm[c] >= 0 || used.has(o)) continue; perm[c] = o; used.add(o); }
  for (let c = 0; c < k; c++) if (perm[c] < 0) { for (let o = 0; o < k; o++) if (!used.has(o)) { perm[c] = o; used.add(o); break; } }
  return perm;
}
