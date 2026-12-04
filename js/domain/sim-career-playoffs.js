// js/domain/sim-career-playoffs.js
// Career Mode playoffs. Pure functions on the same bracket shape the real
// playoff page uses (js/pages/playoffs-format.js builds it):
//   Fall    11-team double elimination, one game per series (g1..g21; g21 only
//           if the losers' bracket team wins g20). Home: better seed, except in
//           the losers' bracket, where the team that dropped from the later
//           winners' round is home (seed breaks a tie).
//   Summer  a straight bracket, every round best of 3, byes for the top seeds.
// A playoff run: { type: 'double'|'series', data, seeds: [teamKey by seed], log, champion }

export const BRACKET_KEYS = ['round1', 'quarterfinals', 'semifinals', 'finals', 'winners', 'losers', 'championship'];
export const seriesList = (data) => BRACKET_KEYS.flatMap((k) => data?.[k] || []);
const needWins = (s) => Math.floor((s.games || []).length / 2) + 1;
const played = (g) => g.team1Score !== null && g.team1Score !== undefined && g.team2Score !== null && g.team2Score !== undefined;

// ---------------------------------------------------------------------------
// Standings (the other teams' seasons are simmed from team strength)
// ---------------------------------------------------------------------------

/**
 * Final standings: your team's real record, every other team's record simmed
 * game by game from team strength (a stronger team wins more often).
 * @param {object} o
 * @param {string} o.mine        your team key
 * @param {{w,l,t}} o.myRecord
 * @param {Object<string, number>} o.strength  team key -> strength (average overall of its best nine)
 * @param {number} o.games       games per team
 * @returns {{ team, w, l, t }[]} best first
 */
export function leagueStandings({ mine, myRecord, strength, games, random = Math.random }) {
  const teams = Object.keys(strength);
  const rows = teams.map((t) => (t === mine ? { team: t, ...myRecord } : { team: t, w: 0, l: 0, t: 0 }));
  for (const row of rows) {
    if (row.team === mine) continue;
    const opps = teams.filter((x) => x !== row.team);
    for (let i = 0; i < games; i += 1) {
      const opp = opps[Math.floor(random() * opps.length)];
      const p = 1 / (1 + Math.exp(-(strength[row.team] - strength[opp]) / 4));
      if (random() < p) row.w += 1; else row.l += 1;
    }
  }
  const pct = (r) => (r.w + r.l + r.t ? (r.w + r.t / 2) / (r.w + r.l + r.t) : 0);
  return rows.sort((a, b) => pct(b) - pct(a) || b.w - a.w || strength[b.team] - strength[a.team]);
}

// ---------------------------------------------------------------------------
// The bracket
// ---------------------------------------------------------------------------

/** The team in a slot ({ seed } | { from } | { loser }), or null while undecided. */
export function teamFor(data, slot, seeds) {
  if (!slot) return null;
  if (slot.seed) return seeds[slot.seed - 1] || null;
  const src = seriesList(data).find((x) => x.id === (slot.from || slot.loser));
  if (!src?.winner) return null;
  const won = src.winner === 1 ? src.team1 : src.team2;
  const lost = src.winner === 1 ? src.team2 : src.team1;
  return teamFor(data, slot.from ? won : lost, seeds);
}

export const sidesOf = (pl, s) => [teamFor(pl.data, s.team1, pl.seeds), teamFor(pl.data, s.team2, pl.seeds)];
export const seedOf = (pl, team) => pl.seeds.indexOf(team) + 1;

/** Double elimination: the winners' round (column) a team dropped from, 0 if it hasn't. */
function dropRound(pl, team) {
  let col = 0;
  for (const s of pl.data.winners || []) {
    if (!s.winner) continue;
    const [t1, t2] = sidesOf(pl, s);
    const loser = s.winner === 1 ? t2 : t1;
    if (loser === team) col = Math.max(col, s.col || 0);
  }
  return col;
}

/** Which team is home for game gi of series s. */
export function homeOf(pl, s, gi, t1, t2) {
  const h = s.games[gi]?.homeTeam;
  if (h === 1) return t1;
  if (h === 2) return t2;
  if (s.bracket === 'losers') {
    const d1 = dropRound(pl, t1);
    const d2 = dropRound(pl, t2);
    if (d1 !== d2) return d1 > d2 ? t1 : t2;
  }
  return seedOf(pl, t1) <= seedOf(pl, t2) ? t1 : t2;
}

/** The next game to play, in order (feeder games always come first). null when it's over. */
export function nextPlayoffGame(pl) {
  if (pl.champion) return null;
  let list = seriesList(pl.data).filter((s) => !s.winner && !s.skipped);
  if (pl.type === 'double') list = list.sort((a, b) => a.num - b.num);
  for (const s of list) {
    const [t1, t2] = sidesOf(pl, s);
    if (!t1 || !t2) continue;
    const gi = s.games.findIndex((g) => !played(g));
    if (gi < 0) continue;
    return { series: s, gameIdx: gi, t1, t2, home: homeOf(pl, s, gi, t1, t2) };
  }
  return null;
}

/** Recount a series' wins and winner from its scores. */
function recountSeries(s) {
  let w1 = 0;
  let w2 = 0;
  for (const g of s.games) {
    if (!played(g)) continue;
    if (g.team1Score > g.team2Score) w1 += 1;
    else if (g.team2Score > g.team1Score) w2 += 1;
  }
  s.seriesWins1 = w1;
  s.seriesWins2 = w2;
  const need = needWins(s);
  s.winner = w1 >= need ? 1 : w2 >= need ? 2 : null;
  // A series decided early: the games it doesn't need are off.
  if (s.winner) s.games.forEach((g) => { if (!played(g)) g.skipped = true; });
}

/** The champion, once there is one. */
export function championOf(pl) {
  if (pl.type === 'double') {
    const g20 = seriesList(pl.data).find((s) => s.id === 'g20');
    const g21 = seriesList(pl.data).find((s) => s.id === 'g21');
    if (g21?.winner) return teamFor(pl.data, g21.winner === 1 ? g21.team1 : g21.team2, pl.seeds);
    if (g20?.winner === 1) return teamFor(pl.data, g20.team1, pl.seeds);
    return null;
  }
  const f = (pl.data.finals || [])[0];
  return f?.winner ? teamFor(pl.data, f.winner === 1 ? f.team1 : f.team2, pl.seeds) : null;
}

/**
 * Record a game. A tie isn't recorded (the game is replayed).
 * @returns {{ tie: boolean, seriesWinner: string|null, champion: string|null }}
 */
export function recordPlayoffGame(pl, seriesId, gi, score1, score2) {
  const s = seriesList(pl.data).find((x) => x.id === seriesId);
  const [t1, t2] = sidesOf(pl, s);
  if (score1 === score2) return { tie: true, seriesWinner: null, champion: null };
  s.games[gi].team1Score = score1;
  s.games[gi].team2Score = score2;
  recountSeries(s);
  pl.log = [...(pl.log || []), { id: s.id, round: s.round, game: gi + 1, of: s.games.length, t1, t2, s1: score1, s2: score2 }];
  // The winners' bracket team takes g20: no g21.
  if (pl.type === 'double' && s.id === 'g20' && s.winner === 1) {
    const g21 = seriesList(pl.data).find((x) => x.id === 'g21');
    if (g21) g21.skipped = true;
  }
  pl.champion = championOf(pl);
  return { tie: false, seriesWinner: s.winner ? (s.winner === 1 ? t1 : t2) : null, champion: pl.champion };
}

/** Is this team out? Double elimination: two losses. Series: lost a series. */
export function isEliminated(pl, team) {
  if (pl.champion) return pl.champion !== team;
  let losses = 0;
  for (const s of seriesList(pl.data)) {
    if (!s.winner) continue;
    const [t1, t2] = sidesOf(pl, s);
    if ((s.winner === 1 ? t2 : t1) === team) losses += 1;
  }
  return pl.type === 'double' ? losses >= 2 : losses >= 1;
}

/** A team's playoff record so far. */
export function playoffRecord(pl, team) {
  let w = 0;
  let l = 0;
  for (const e of pl.log || []) {
    if (e.t1 !== team && e.t2 !== team) continue;
    const mine = e.t1 === team ? e.s1 : e.s2;
    const theirs = e.t1 === team ? e.s2 : e.s1;
    if (mine > theirs) w += 1; else l += 1;
  }
  return { w, l };
}
