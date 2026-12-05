// js/domain/wrapped.js
// Aces Wrapped: everything worked out from a player's game-by-game lines for
// one year (Summer + Fall). Pure: no Firebase, no DOM. The admin builder
// (js/admin/wrapped.js) runs these over every player once and saves the
// results; the page (js/pages/wrapped.js) only reads what was saved.
//
//   const bat = docs.map(batLine);            // playerStats/{id}/games docs for the year
//   const pit = docs.map(pitLine);            // pitchingStats/{id}/games docs for the year
//   const a = analyzePlayer({ bat, pit });    // totals, streaks, best game, splits, power...
//
// Extra-base hits only count from games whose team-season tracked them
// (hasCompleteHitTypes): every team from 2026 Fall, plus Black, Blue and Teal
// in 2026 Summer. Power numbers say which seasons they cover.

import { inningsValue, hasCompleteHitTypes, parseStatSeasonId } from './season-ids.js';
import { toDateKey } from './dates.js';

const num = (v) => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : 0; };
const ratio = (a, b) => (b > 0 ? a / b : 0);
const r3 = (v) => Math.round(v * 1000) / 1000;
const r2 = (v) => Math.round(v * 100) / 100;

export const WRAP_MIN = Object.freeze({
  OPP_AB: 6,          // favorite opponent / kryptonite: AB against that team
  STRETCH_GAMES: 5,   // hottest / coldest stretch length
  STRETCH_MIN_AB: 10, // AB inside a stretch for it to count
  PCT_PA: 20,         // percentiles and personas: PA for the year
  POWER_AB: 15,       // XBH rates and power ranks: AB in tracked games
  PIT_IP: 15,         // ERA ranks and pitcher personas
  PLAYOFF_AB: 6       // playoff split
});

/** '2026-summer' -> 'summer'. */
export const seasonName = (sid) => parseStatSeasonId(sid).name;

// ---------------------------------------------------------------------------
// Game lines
// ---------------------------------------------------------------------------

function dateKeyOf(raw) {
  return toDateKey(raw.gameDateFormatted) || toDateKey(raw.gameDate) || '';
}

function isPlayoffDoc(raw) {
  return raw.isPlayoff === true || /playoff/i.test(String(raw.gameType || ''));
}

/** playerStats/{id}/games doc -> compact batting line. */
export function batLine(raw, docId = '') {
  const sid = parseStatSeasonId(raw.seasonId).id;
  const team = String(raw.teamId || raw.team || '').trim();
  return {
    id: docId || raw.gameDocId || raw.gameId || '',
    sid,
    season: seasonName(sid),
    dateKey: dateKeyOf(raw),
    opp: String(raw.opponent || '').trim(),
    home: raw.isHome === true,
    playoff: isPlayoffDoc(raw),
    team,
    ab: num(raw.atBats), h: num(raw.hits), r: num(raw.runs), bb: num(raw.walks),
    d: num(raw.doubles), t: num(raw.triples), hr: num(raw.homeRuns), rbi: num(raw.rbi),
    typed: hasCompleteHitTypes(sid, team)
  };
}

/** pitchingStats/{id}/games doc -> compact pitching line. */
export function pitLine(raw, docId = '') {
  const sid = parseStatSeasonId(raw.seasonId).id;
  return {
    id: docId || raw.gameDocId || raw.gameId || '',
    sid,
    season: seasonName(sid),
    dateKey: dateKeyOf(raw),
    opp: String(raw.opponent || '').trim(),
    playoff: isPlayoffDoc(raw),
    team: String(raw.teamId || raw.team || '').trim(),
    ip: inningsValue(raw.inningsPitched),
    ra: num(raw.runsAllowed)
  };
}

/** Oldest first; doubleheaders keep their doc order. */
export function byDate(a, b) {
  return a.dateKey === b.dateKey ? String(a.id).localeCompare(String(b.id)) : a.dateKey < b.dateKey ? -1 : 1;
}

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

/** Totals and rates for a list of batting lines. */
export function sumLine(games) {
  const t = { g: games.length, ab: 0, h: 0, r: 0, bb: 0 };
  for (const x of games) { t.ab += x.ab; t.h += x.h; t.r += x.r; t.bb += x.bb; }
  t.pa = t.ab + t.bb;
  t.avg = r3(ratio(t.h, t.ab));
  t.obp = r3(ratio(t.h + t.bb, t.pa));
  t.rpa = r3(ratio(t.r, t.pa));
  return t;
}

/** Extra-base numbers from the lines that tracked them only. */
export function sumPower(games) {
  const typed = games.filter((x) => x.typed);
  const p = { g: typed.length, ab: 0, h: 0, bb: 0, d: 0, t: 0, hr: 0, rbi: 0 };
  for (const x of typed) { p.ab += x.ab; p.h += x.h; p.bb += x.bb; p.d += x.d; p.t += x.t; p.hr += x.hr; p.rbi += x.rbi; }
  p.xbh = p.d + p.t + p.hr;
  p.tb = p.h + p.d + 2 * p.t + 3 * p.hr;
  p.slg = r3(ratio(p.tb, p.ab));
  p.ops = r3(ratio(p.h + p.bb, p.ab + p.bb) + ratio(p.tb, p.ab));
  p.xbhShare = r3(ratio(p.xbh, p.h));
  p.xbhPerAB = r3(ratio(p.xbh, p.ab));
  return p;
}

// ---------------------------------------------------------------------------
// Streaks, best game, stretches
// ---------------------------------------------------------------------------

/**
 * Longest hit streak (games with an AB; a walk-only game neither extends nor
 * breaks it), longest on-base streak (games with a PA), multi-hit games, and
 * the longest hitless run that a hit then ended.
 */
export function streaks(games) {
  const out = {
    hit: { len: 0, from: '', to: '' },
    onBase: { len: 0, from: '', to: '' },
    multiHit: 0,
    threeHit: 0,
    slump: { games: 0, ab: 0, endedOn: '' }
  };
  let hit = { len: 0, from: '' };
  let ob = { len: 0, from: '' };
  let dry = { games: 0, ab: 0 };
  for (const x of games) {
    if (x.h >= 2) out.multiHit++;
    if (x.h >= 3) out.threeHit++;
    if (x.ab > 0) {
      if (x.h > 0) {
        hit = { len: hit.len + 1, from: hit.len ? hit.from : x.dateKey };
        if (hit.len > out.hit.len) out.hit = { len: hit.len, from: hit.from, to: x.dateKey };
        if (dry.games >= 2 && dry.ab > out.slump.ab) out.slump = { games: dry.games, ab: dry.ab, endedOn: x.dateKey };
        dry = { games: 0, ab: 0 };
      } else {
        hit = { len: 0, from: '' };
        dry = { games: dry.games + 1, ab: dry.ab + x.ab };
      }
    }
    if (x.ab + x.bb > 0) {
      if (x.h + x.bb > 0) {
        ob = { len: ob.len + 1, from: ob.len ? ob.from : x.dateKey };
        if (ob.len > out.onBase.len) out.onBase = { len: ob.len, from: ob.from, to: x.dateKey };
      } else {
        ob = { len: 0, from: '' };
      }
    }
  }
  return out;
}

/** A single game's value: hits most, then runs, walks and (tracked) extra bases. */
export function gameScore(x) {
  return x.h * 3 + x.r * 2 + x.bb + (x.typed ? x.d + 2 * x.t + 3 * x.hr : x.hr * 3) + x.rbi * 0.5;
}

/** The best game of the year, or null. */
export function bestGame(games) {
  let best = null;
  for (const x of games) {
    if (x.h + x.r + x.bb === 0) continue;
    if (!best || gameScore(x) > gameScore(best)) best = x;
  }
  if (!best) return null;
  return { ...lineOut(best), score: gameScore(best) };
}

function lineOut(x) {
  const o = { dateKey: x.dateKey, sid: x.sid, opp: x.opp, home: x.home, playoff: x.playoff, ab: x.ab, h: x.h, r: x.r, bb: x.bb };
  if (x.typed) Object.assign(o, { d: x.d, t: x.t, hr: x.hr, rbi: x.rbi, typed: true });
  else if (x.hr) o.hr = x.hr;
  return o;
}

/** Hottest and coldest N-game stretch by AVG (at least STRETCH_MIN_AB in it). */
export function stretches(games, n = WRAP_MIN.STRETCH_GAMES) {
  const played = games.filter((x) => x.ab > 0);
  if (played.length < n + 3) return { hot: null, cold: null };
  let hot = null;
  let cold = null;
  for (let i = 0; i + n <= played.length; i++) {
    const w = played.slice(i, i + n);
    const ab = w.reduce((s, x) => s + x.ab, 0);
    if (ab < WRAP_MIN.STRETCH_MIN_AB) continue;
    const h = w.reduce((s, x) => s + x.h, 0);
    const s = { avg: r3(h / ab), h, ab, from: w[0].dateKey, to: w[n - 1].dateKey, games: n };
    if (!hot || s.avg > hot.avg) hot = s;
    if (!cold || s.avg < cold.avg) cold = s;
  }
  if (hot && cold && hot.avg === cold.avg) cold = null;
  return { hot, cold };
}

/** Per game for the sparkline: { k: dateKey, s: season initial, h, ab, r, bb }. */
export function timeline(games) {
  return games.map((x) => ({ k: x.dateKey, s: x.season ? x.season[0] : '', h: x.h, ab: x.ab, r: x.r, bb: x.bb }));
}

/** Running AVG after each game (for the sparkline), from a saved timeline. */
export function runningAvg(tl) {
  let h = 0;
  let ab = 0;
  return tl.map((x) => { h += x.h || 0; ab += x.ab || 0; return ab ? h / ab : 0; });
}

// ---------------------------------------------------------------------------
// Splits
// ---------------------------------------------------------------------------

/** Favorite opponent and kryptonite (AVG, at least OPP_AB against them). */
export function opponents(games) {
  const by = new Map();
  for (const x of games) {
    if (!x.opp) continue;
    const k = x.opp.toLowerCase();
    const o = by.get(k) || { opp: x.opp, g: 0, ab: 0, h: 0, r: 0, bb: 0 };
    o.g++; o.ab += x.ab; o.h += x.h; o.r += x.r; o.bb += x.bb;
    by.set(k, o);
  }
  const list = [...by.values()].filter((o) => o.ab >= WRAP_MIN.OPP_AB).map((o) => ({ ...o, avg: r3(o.h / o.ab) }));
  if (!list.length) return { best: null, worst: null, faced: by.size };
  const best = [...list].sort((a, b) => b.avg - a.avg || b.h - a.h)[0];
  const worst = list.length > 1 ? [...list].sort((a, b) => a.avg - b.avg || a.h - b.h)[0] : null;
  return { best, worst: worst && worst.opp !== best.opp ? worst : null, faced: by.size };
}

/** Home/away, Summer/Fall and regular/playoff lines. */
export function splits(games) {
  const pick = (f) => sumLine(games.filter(f));
  const out = {
    home: pick((x) => x.home),
    away: pick((x) => !x.home),
    summer: pick((x) => x.season === 'summer'),
    fall: pick((x) => x.season === 'fall'),
    regular: pick((x) => !x.playoff),
    playoff: pick((x) => x.playoff)
  };
  out.summer.team = games.find((x) => x.season === 'summer')?.team || '';
  out.fall.team = games.find((x) => x.season === 'fall')?.team || '';
  return out;
}

/** Power for the year (tracked games only) and for Fall alone (every team tracked). */
export function power(games) {
  const year = sumPower(games);
  if (!year.g) return null;
  const fall = sumPower(games.filter((x) => x.season === 'fall'));
  const seasons = [...new Set(games.filter((x) => x.typed).map((x) => x.season))];
  const full = games.length > 0 && games.every((x) => x.typed);
  return { year, fall: fall.g ? fall : null, seasons, full };
}

// ---------------------------------------------------------------------------
// Pitching
// ---------------------------------------------------------------------------

export function pitching(lines) {
  const outings = lines.filter((x) => x.ip > 0 || x.ra > 0);
  if (!outings.length) return null;
  const t = { g: outings.length, ip: 0, ra: 0, scoreless: 0, complete: 0 };
  let best = null;
  for (const x of outings) {
    t.ip += x.ip;
    t.ra += x.ra;
    if (x.ra === 0 && x.ip >= 1) t.scoreless++;
    if (x.ip >= 7) t.complete++;
    const score = x.ip * 3 - x.ra * 2;
    if (!best || score > best.score) best = { dateKey: x.dateKey, sid: x.sid, opp: x.opp, ip: r2(x.ip), ra: x.ra, playoff: x.playoff, score };
  }
  t.ip = r2(t.ip);
  t.era = t.ip > 0 ? r2((t.ra * 7) / t.ip) : null;
  t.best = best;
  t.summerIp = r2(outings.filter((x) => x.season === 'summer').reduce((s, x) => s + x.ip, 0));
  t.fallIp = r2(outings.filter((x) => x.season === 'fall').reduce((s, x) => s + x.ip, 0));
  return t;
}

// ---------------------------------------------------------------------------
// One player
// ---------------------------------------------------------------------------

/**
 * Everything game-level for one player's year.
 * @param {{ bat: object[], pit: object[] }} lines  batLine / pitLine results
 */
export function analyzePlayer({ bat = [], pit = [] }) {
  const games = [...bat].sort(byDate);
  const totals = sumLine(games);
  return {
    totals,
    splits: splits(games),
    streaks: streaks(games),
    best: bestGame(games),
    stretch: stretches(games),
    opponents: opponents(games),
    power: power(games),
    pitching: pitching([...pit].sort(byDate)),
    timeline: timeline(games),
    teams: [...new Set(games.map((x) => x.team).filter(Boolean))]
  };
}

// ---------------------------------------------------------------------------
// Ranks across the league
// ---------------------------------------------------------------------------

/**
 * Competition ranks (ties share a rank: 1, 2, 2, 4) for every eligible row.
 * @returns {Map<string, {rank:number, of:number, value:number}>}
 */
export function rankBy(rows, valueOf, { desc = true, eligible = () => true } = {}) {
  const list = rows
    .filter((r) => eligible(r))
    .map((r) => ({ id: r.id, value: valueOf(r) }))
    .filter((r) => Number.isFinite(r.value));
  list.sort((a, b) => (desc ? b.value - a.value : a.value - b.value));
  const out = new Map();
  list.forEach((r, i) => {
    const prev = i > 0 ? list[i - 1] : null;
    const rank = prev && prev.value === r.value ? out.get(prev.id).rank : i + 1;
    out.set(r.id, { rank, of: list.length, value: r.value });
  });
  return out;
}

/** Share of the field a value beats (0-1), from a rank. */
export function pctFromRank(r) {
  if (!r || r.of <= 1) return null;
  return (r.of - r.rank) / (r.of - 1);
}

// ---------------------------------------------------------------------------
// Milestones
// ---------------------------------------------------------------------------

export const WRAP_MILESTONES = Object.freeze({
  hits: [50, 100, 150, 200, 250, 300, 400, 500],
  runs: [50, 100, 150, 200, 250, 300],
  walks: [25, 50, 75, 100, 150],
  games: [50, 100, 150, 200, 250, 300]
});

/** Career marks reached this year: career total now >= mark > total before it. */
export function milestonesCrossed(careerNow = {}, year = {}) {
  const out = [];
  for (const [stat, marks] of Object.entries(WRAP_MILESTONES)) {
    const now = num(careerNow[stat]);
    const before = now - num(year[stat]);
    if (!num(year[stat])) continue;
    const hit = marks.filter((m) => before < m && now >= m);
    if (hit.length) out.push({ stat, mark: hit[hit.length - 1], career: now });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Persona
// ---------------------------------------------------------------------------

export const PERSONAS = Object.freeze({
  slugger: { name: 'The Slugger', emoji: '\u{1F4A3}', tagline: 'When you got one, the outfield backed up.' },
  contact: { name: 'The Contact Artist', emoji: '\u{1F3AF}', tagline: 'Put it in play, find the hole, repeat.' },
  tableSetter: { name: 'The Table Setter', emoji: '\u{1F37D}\u{FE0F}', tagline: 'On base, around the bases, on the scoreboard.' },
  walken: { name: 'The Walken', emoji: '\u{1F441}\u{FE0F}', tagline: 'Pitchers had to earn every out.' },
  runMachine: { name: 'The Run Machine', emoji: '\u{1F3C3}', tagline: 'If you got on, you came around.' },
  ironMan: { name: 'The Iron Man', emoji: '\u{26D3}\u{FE0F}', tagline: 'First one there, every single week.' },
  workhorse: { name: 'The Workhorse', emoji: '\u{1F4AA}', tagline: 'Took the ball and ate the innings.' },
  twoWay: { name: 'The Two-Way Threat', emoji: '\u{26A1}', tagline: 'Pitched it, hit it, did it all.' },
  bigGame: { name: 'The Big-Game Player', emoji: '\u{1F3C6}', tagline: 'Saved the best for October.' },
  streaker: { name: 'The Streak Master', emoji: '\u{1F525}', tagline: 'Once you got going, nobody could stop it.' },
  glue: { name: 'The Glue Guy', emoji: '\u{1F9E9}', tagline: 'Every team needs one. Yours had you.' }
});

const topPct = (p) => `Top ${Math.max(1, Math.round((1 - p) * 100))}%`;

/**
 * Pick one persona from a player's league percentiles (0-1, null when not
 * eligible). Highest qualifying score wins; nobody gets anything negative.
 * @param {object} pct   { avg, obp, bbRate, rpa, xbhRate, hitStreak, ip }
 * @param {object} facts { attendance, games, ip, playoffAb, playoffAvg, regularAvg }
 */
export function pickPersona(pct = {}, facts = {}) {
  const c = [];
  const add = (key, score, why) => { if (score !== null && score !== undefined) c.push({ key, score, why }); };
  const p = (k) => (Number.isFinite(pct[k]) ? pct[k] : null);

  if (p('xbhRate') !== null && p('xbhRate') >= 0.85) add('slugger', p('xbhRate') + 0.02, `${topPct(p('xbhRate'))} in extra-base hits per AB`);
  if (p('avg') !== null && p('avg') >= 0.85) add('contact', p('avg'), `${topPct(p('avg'))} in batting average`);
  if (p('obp') !== null && p('rpa') !== null && p('obp') >= 0.8 && p('rpa') >= 0.7) add('tableSetter', (p('obp') + p('rpa')) / 2 + 0.01, 'High OBP and a habit of scoring');
  if (p('bbRate') !== null && p('bbRate') >= 0.85) add('walken', p('bbRate') - 0.01, `${topPct(p('bbRate'))} in walk rate`);
  if (p('rpa') !== null && p('rpa') >= 0.85) add('runMachine', p('rpa') - 0.005, `${topPct(p('rpa'))} in runs per plate appearance`);
  if (num(facts.attendance) >= 0.95 && num(facts.games) >= 15) add('ironMan', 0.9, `Played ${Math.round(num(facts.attendance) * 100)}% of your team's games`);
  if (p('ip') !== null && p('ip') >= 0.85) add('workhorse', p('ip'), `${topPct(p('ip'))} in innings pitched`);
  if (num(facts.ip) >= WRAP_MIN.PIT_IP && p('avg') !== null && p('avg') >= 0.6) add('twoWay', 0.93, `${Math.round(num(facts.ip))} innings on the mound and a top-${Math.max(1, Math.round((1 - p('avg')) * 100))}% bat`);
  if (num(facts.playoffAb) >= WRAP_MIN.PLAYOFF_AB && num(facts.playoffAvg) >= num(facts.regularAvg) + 0.1 && num(facts.playoffAvg) >= 0.4) add('bigGame', 0.92, 'Hit better in the playoffs than the regular season');
  if (p('hitStreak') !== null && p('hitStreak') >= 0.9) add('streaker', p('hitStreak') - 0.02, `${topPct(p('hitStreak'))} in longest hit streak`);

  c.sort((a, b) => b.score - a.score);
  const win = c[0] || { key: 'glue', why: 'Showed up, did the work, kept the dugout loose' };
  return { key: win.key, ...PERSONAS[win.key], why: win.why, runnersUp: c.slice(1, 3).map((x) => x.key) };
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

/**
 * A team's season from normalized games (standings.js normalizeGames).
 * @returns {{ w, l, t, rs, ra, pw, pl, longestWin, biggestWin, mostRuns, games }}
 */
export function teamSeason(normGames, teamName) {
  const key = String(teamName || '').toLowerCase();
  const out = { w: 0, l: 0, t: 0, rs: 0, ra: 0, pw: 0, pl: 0, games: 0, longestWin: 0, biggestWin: null, mostRuns: null };
  const mine = normGames
    .filter((g) => g.result && !g.forfeit && (g.home.toLowerCase() === key || g.away.toLowerCase() === key))
    .sort((a, b) => (a.dateKey < b.dateKey ? -1 : a.dateKey > b.dateKey ? 1 : 0));
  let run = 0;
  for (const g of mine) {
    const side = g.home.toLowerCase() === key ? 'home' : 'away';
    const us = side === 'home' ? g.homeScore : g.awayScore;
    const them = side === 'home' ? g.awayScore : g.homeScore;
    const opp = side === 'home' ? g.away : g.home;
    const playoff = g.type === 'playoff';
    out.games++;
    if (g.hasScores) { out.rs += us; out.ra += them; }
    if (g.result === 'tie') { run = 0; out.t++; continue; }
    const won = g.result === side;
    if (playoff) { if (won) out.pw++; else out.pl++; } else if (won) out.w++; else out.l++;
    if (won) {
      run++;
      out.longestWin = Math.max(out.longestWin, run);
      if (g.hasScores && (!out.biggestWin || us - them > out.biggestWin.margin)) out.biggestWin = { dateKey: g.dateKey, opp, us, them, margin: us - them, playoff };
    } else {
      run = 0;
    }
    if (g.hasScores && (!out.mostRuns || us > out.mostRuns.us)) out.mostRuns = { dateKey: g.dateKey, opp, us, them, won };
  }
  // Forfeits still count in the record (league rule), just not in runs or streaks.
  normGames.filter((g) => g.forfeit && g.result && g.result !== 'tie' && (g.home.toLowerCase() === key || g.away.toLowerCase() === key)).forEach((g) => {
    const won = g.result === (g.home.toLowerCase() === key ? 'home' : 'away');
    if (g.type === 'playoff') { if (won) out.pw++; else out.pl++; } else if (won) out.w++; else out.l++;
  });
  return out;
}

/** Games a team actually played (no forfeits), regular season and playoffs. */
export function teamGamesPlayed(normGames, teamName) {
  const key = String(teamName || '').toLowerCase();
  return normGames.filter((g) => g.result && !g.forfeit && (g.home.toLowerCase() === key || g.away.toLowerCase() === key)).length;
}

/** The deciding championship game of a season from normalized games, or null. */
export function championshipGame(normGames, champion = '') {
  // Newest first; on the same day the later game wins (an "if necessary" game follows the first final).
  const late = (g) => (/necessary/i.test(g.round || '') ? 1 : 0);
  const finals = normGames
    .filter((g) => g.type === 'playoff' && g.result && /champ|final/i.test(g.round || '') && !/semi|quarter/i.test(g.round || ''))
    .sort((a, b) => (a.dateKey !== b.dateKey ? (a.dateKey < b.dateKey ? 1 : -1)
      : late(b) - late(a) || String(b.time || '').localeCompare(String(a.time || ''))));
  const c = String(champion || '').toLowerCase();
  return finals.find((g) => !c || g.winner.toLowerCase() === c) || finals[0] || null;
}
