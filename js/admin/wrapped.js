// js/admin/wrapped.js
// admin/wrapped.html: build Aces Wrapped for one year (Summer + Fall).
//
// Reads every player's game docs once, works out streaks, best games,
// splits, power, pitching, badges, ranks and personas (js/domain/wrapped.js),
// and saves a snapshot the Wrapped page reads in two or three docs:
//   wrapped/{year}                league: leaders, superlatives, champions, teams
//   wrapped/{year}_p_{statId}     one per player
//   wrapped/{year}_t_{teamKey}    one per team
// Test mode writes to wrapped_test (open the page with &test=1 to see it).
//
// Run it after the production aggregation and the badge calculator, and
// again after any stat fix: each build replaces the last one.

import { initPage, pageReady, siteUrl } from '../core/app.js';
import { db, collection, doc, getDoc, getDocs, query, where, documentId, writeBatch, deleteDoc, serverTimestamp } from '../core/firebase.js';
import { getAllSeasons } from '../data/seasons.js';
import { getSeasonGames } from '../data/games.js';
import { getSeasonAwards } from '../data/awards.js';
import { normalizeGames } from '../domain/standings.js';
import { timeSortValue } from '../domain/dates.js';
import { battingCounts, pitchingCounts, QUALIFIERS } from '../domain/stats.js';
import { parseStatSeasonId, seasonLabel, seasonSortKey, inningsValue } from '../domain/season-ids.js';
import { statIdOf, toStatId } from '../domain/player-id.js';
import {
  batLine, pitLine, byDate, analyzePlayer, sumLine, sumPower, streaks, rankBy, pctFromRank,
  milestonesCrossed, pickPersona, teamSeason, teamGamesPlayed, championshipGame, seasonName, WRAP_MIN
} from '../domain/wrapped.js';
import { BADGE_DEFINITIONS } from '../../badge-calculator.js';
import { escapeHtml as esc } from '../ui/format.js';
import { showToast } from '../ui/toast.js';
import { confirmModal } from '../ui/modal.js';
import { mountAdminShell } from './shell.js';

const $ = (id) => document.getElementById(id);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lc = (s) => String(s || '').trim().toLowerCase();
const cap = (s) => String(s || '').trim().replace(/_/g, ' ').replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
const r3 = (v) => Math.round(v * 1000) / 1000;
const r2 = (v) => Math.round(v * 100) / 100;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };

let seasons = [];
let running = false;

const colName = () => ($('wrTest').checked ? 'wrapped_test' : 'wrapped');

function log(message, type = 'info') {
  const out = $('output');
  const line = document.createElement('div');
  line.className = `agg-line is-${type}`;
  const t = document.createElement('span');
  t.className = 'agg-time';
  t.textContent = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  line.append(t, document.createTextNode(message));
  out.appendChild(line);
  out.scrollTop = out.scrollHeight;
}

function progress(pct, text) {
  $('wrProgress').hidden = false;
  $('wrBar').style.width = `${pct}%`;
  $('wrStep').textContent = text;
}

/** Run fn over items, `limit` at a time. */
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  });
  await Promise.all(workers);
  return out;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/** aggregatedPlayerStats -> one entry per stats ID with this year's and last year's seasons. */
async function loadPeople(year, sids) {
  const snap = await getDocs(collection(db, 'aggregatedPlayerStats'));
  const people = new Map();
  snap.forEach((d) => {
    const data = d.data();
    if (data.migrated === true) return;
    const id = statIdOf({ id: d.id, ...data });
    if (!id) return;
    const bat = {};
    const prior = { g: 0, h: 0, r: 0, ab: 0, bb: 0, seasons: 0 };
    for (const [key, rec] of Object.entries(data.seasons || {})) {
      const p = parseStatSeasonId(key);
      if (sids.includes(p.id)) {
        const c = battingCounts(rec);
        const s = bat[p.id] || { g: 0, ab: 0, h: 0, r: 0, bb: 0, team: '', bpi: null, bwar: 0, sub: true };
        s.g += c.games; s.ab += c.atBats; s.h += c.hits; s.r += c.runs; s.bb += c.walks;
        s.bwar += Number(rec.bwar) || 0;
        if (!p.isSub) { s.sub = false; s.team = rec.team || s.team; if (Number.isFinite(Number(rec.acesBPI)) && rec.acesBPI !== null) s.bpi = Number(rec.acesBPI); }
        else if (!s.team) s.team = rec.team || '';
        bat[p.id] = s;
      } else if (p.year === String(year - 1)) {
        const c = battingCounts(rec);
        prior.g += c.games; prior.h += c.hits; prior.r += c.runs; prior.ab += c.atBats; prior.bb += c.walks; prior.seasons++;
      }
    }
    const pit = {};
    for (const [key, rec] of Object.entries(data.pitchingSeasons || {})) {
      const p = parseStatSeasonId(key);
      if (!sids.includes(p.id)) continue;
      const c = pitchingCounts(rec);
      const s = pit[p.id] || { ip: 0, ra: 0 };
      s.ip += inningsValue(c.inningsPitched); s.ra += c.runsAllowed;
      pit[p.id] = s;
    }
    if (!Object.keys(bat).length && !Object.keys(pit).length) {
      if (!people.has(id)) people.set(id, null);   // known, but not this year
      return;
    }
    const prev = people.get(id);
    if (prev) return;   // first doc with this year's data wins (duplicates are merged profiles)
    people.set(id, {
      id, docId: d.id,
      name: data.name || data.displayName || data.playerName || cap(id),
      bat, pit, prior,
      career: {
        hits: Number(data.career?.hits) || 0, runs: Number(data.career?.runs) || 0,
        walks: Number(data.career?.walks) || 0, games: Number(data.career?.games) || 0
      }
    });
  });
  return [...people.values()].filter(Boolean);
}

async function loadGames(statId, sids) {
  const keep = (data) => sids.includes(parseStatSeasonId(data.seasonId).id);
  const [b, p] = await Promise.all([
    getDocs(collection(db, 'playerStats', statId, 'games')).catch(() => ({ docs: [] })),
    getDocs(collection(db, 'pitchingStats', statId, 'games')).catch(() => ({ docs: [] }))
  ]);
  return {
    bat: b.docs.filter((d) => keep(d.data())).map((d) => batLine(d.data(), d.id)),
    pit: p.docs.filter((d) => keep(d.data())).map((d) => pitLine(d.data(), d.id))
  };
}

async function loadBadges(sid) {
  try {
    const snap = await getDocs(query(collection(db, 'playerBadges'), where(documentId(), '>=', `${sid}_`), where(documentId(), '<', `${sid}_`)));
    const out = new Map();
    snap.forEach((d) => out.set(d.id.slice(sid.length + 1), d.data()));
    return out;
  } catch (err) {
    log(`Badges for ${seasonLabel(sid)} unavailable: ${err.message}`, 'warning');
    return new Map();
  }
}

async function loadSpecialBadges(sids) {
  try {
    const snap = await getDocs(query(collection(db, 'specialBadges'), where('seasonId', 'in', sids)));
    return snap.docs.map((d) => d.data());
  } catch { return []; }
}

async function loadChampions() {
  const out = {};
  const [c, r] = await Promise.all([
    getDocs(collection(db, 'champions')).catch(() => ({ docs: [] })),
    getDocs(collection(db, 'runnerUps')).catch(() => ({ docs: [] }))
  ]);
  c.docs.forEach((d) => { const v = d.data(); const sid = parseStatSeasonId(v.seasonId || d.id).id || d.id; out[sid] = { champion: v.team || '', runnerUp: v.runnerUp || '', mvp: v.mvp || '' }; });
  r.docs.forEach((d) => { const v = d.data(); const sid = parseStatSeasonId(v.seasonId || d.id).id || d.id; if (out[sid] && !out[sid].runnerUp) out[sid].runnerUp = v.runnerUp || ''; });
  return out;
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

/** The team a player played for in a season: his non-sub record's team, else the team he played most for. */
function primaryTeam(person, sid, lines) {
  const t = person.bat[sid]?.sub === false ? person.bat[sid].team : '';
  if (t) return cap(t);
  const count = new Map();
  lines.filter((x) => x.sid === sid && x.team).forEach((x) => count.set(lc(x.team), (count.get(lc(x.team)) || 0) + 1));
  const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return top ? cap(top[0]) : cap(person.bat[sid]?.team || '');
}

function badgeView(b, sid) {
  const def = BADGE_DEFINITIONS[b.badgeId] || {};
  return {
    id: b.badgeId, tier: b.tier || null, name: b.name || def.name || b.badgeId,
    icon: b.icon || def.icon || '', iconPath: def.iconPath || '', desc: b.description || def.description || '',
    hidden: !!(b.hidden || def.hidden), cat: b.category || def.category || '', sid,
    earnedAt: b.earnedAt || null
  };
}

function leaderList(rows, rankMap, valueOf, people, n = 10) {
  return [...rankMap.entries()]
    .sort((a, b) => a[1].rank - b[1].rank)
    .slice(0, n)
    .map(([id, r]) => { const row = rows.find((x) => x.id === id); return { id, name: row.name, team: row.team, value: valueOf(row), rank: r.rank }; });
}

async function build(year, col) {
  const sids = seasons.filter((s) => parseStatSeasonId(s.id).year === String(year)).map((s) => s.id).sort((a, b) => seasonSortKey(a) - seasonSortKey(b));
  if (!sids.length) throw new Error(`No seasons found for ${year}`);
  log(`${year}: ${sids.map(seasonLabel).join(' + ')} -> ${col}`, 'header');

  // --- People and their game lines
  progress(5, 'Loading player totals...');
  const people = await loadPeople(year, sids);
  log(`${plural(people.length, 'player')} with ${year} stats.`);

  progress(10, 'Loading game-by-game stats...');
  let done = 0;
  const lines = await pool(people, 8, async (p) => {
    const g = await loadGames(p.id, sids);
    done++;
    if (done % 10 === 0) progress(10 + Math.round((done / people.length) * 45), `Game stats: ${done}/${people.length} players`);
    return g;
  });
  const withGames = lines.filter((l) => l.bat.length || l.pit.length).length;
  log(`Game-level stats for ${plural(withGames, 'player')} (${lines.reduce((s, l) => s + l.bat.length, 0)} batting lines, ${lines.reduce((s, l) => s + l.pit.length, 0)} pitching lines).`);

  // --- Seasons, games, titles, awards, badges
  progress(58, 'Loading schedules, titles, awards and badges...');
  const [gamesBySid, champions, awardsBySid, badgesBySid, specials] = await Promise.all([
    Promise.all(sids.map((sid) => getSeasonGames(sid).then(normalizeGames).catch(() => []))),
    loadChampions(),
    Promise.all(sids.map((sid) => getSeasonAwards(sid).catch(() => []))),
    Promise.all(sids.map(loadBadges)),
    loadSpecialBadges(sids)
  ]);
  const norm = Object.fromEntries(sids.map((sid, i) => [sid, gamesBySid[i]]));
  // No champions doc yet (Season results not saved on the admin home): take the title game's winner.
  sids.forEach((sid) => {
    if (champions[sid]?.champion) return;
    const g = championshipGame(norm[sid]);
    if (!g?.winner) return;
    champions[sid] = { champion: g.winner, runnerUp: lc(g.winner) === lc(g.home) ? g.away : g.home, mvp: '' };
    log(`${seasonLabel(sid)}: no champions doc, so ${g.winner} (won the title game) is the champion.`, 'warning');
  });
  const badges = Object.fromEntries(sids.map((sid, i) => [sid, badgesBySid[i]]));
  const awards = sids.flatMap((sid, i) => awardsBySid[i].map((a) => ({
    sid, cat: a.category || a.Award || a.award || 'Award', name: a.playerName || a.Player || '', team: a.teamName || a.team || a.Team || ''
  })));
  sids.forEach((sid) => log(`${seasonLabel(sid)}: ${plural(norm[sid].length, 'game')}, champion ${champions[sid]?.champion || 'not set'}, ${plural(badges[sid].size, 'player')} with badges.`));

  // Teams in play this year
  const teamNames = new Map();
  sids.forEach((sid) => norm[sid].forEach((g) => [g.home, g.away].forEach((t) => { if (t && !/^tbd$/i.test(t)) teamNames.set(lc(t), cap(t)); })));
  const teamGames = {};   // sid -> teamKey -> games played
  sids.forEach((sid) => { teamGames[sid] = {}; teamNames.forEach((name, k) => { teamGames[sid][k] = teamGamesPlayed(norm[sid], name); }); });
  const yearTeamGames = [...teamNames.keys()].map((k) => sids.reduce((s, sid) => s + (teamGames[sid][k] || 0), 0)).filter((x) => x > 0);
  const minPA = Math.round(QUALIFIERS.PA_PER_TEAM_GAME * median(yearTeamGames));
  log(`Year rate stats qualify at ${minPA} PA (${QUALIFIERS.PA_PER_TEAM_GAME} x the median team's ${median(yearTeamGames)} games).`);

  // --- Per player
  progress(65, 'Working out each player...');
  const rows = people.map((person, i) => {
    const { bat, pit } = lines[i];
    const a = analyzePlayer({ bat, pit });
    const bySeason = {};
    let played = 0;
    let possible = 0;
    for (const sid of sids) {
      const season = seasonName(sid);
      const rec = person.bat[sid];
      const sLines = bat.filter((x) => x.sid === sid);
      if (!rec && !sLines.length && !person.pit[sid]) continue;
      const team = primaryTeam(person, sid, bat);
      const tk = lc(team);
      const forTeam = sLines.filter((x) => lc(x.team) === tk);
      const tg = teamGames[sid]?.[tk] || 0;
      const line = sumLine(sLines);
      const champ = champions[sid]?.champion && lc(champions[sid].champion) === tk;
      bySeason[season] = {
        sid, team, sub: rec ? rec.sub : false,
        ...line,
        teamGames: tg,
        attendance: tg ? r3(Math.min(1, forTeam.length / tg)) : null,
        bpi: rec?.bpi ?? null,
        bwar: rec ? r2(rec.bwar) : null,
        record: tk ? (({ w, l, t, pw, pl }) => ({ w, l, t, pw, pl }))(teamSeason(norm[sid], team)) : null,
        champion: !!champ,
        runnerUp: !!(champions[sid]?.runnerUp && lc(champions[sid].runnerUp) === tk)
      };
      if (tg && rec?.sub !== true) { played += forTeam.length; possible += tg; }
    }
    const bpiParts = Object.values(bySeason).filter((s) => s.bpi !== null && s.pa > 0);
    const bpiPa = bpiParts.reduce((s, x) => s + x.pa, 0);
    const bpi = bpiPa ? r2(bpiParts.reduce((s, x) => s + x.bpi * x.pa, 0) / bpiPa) : null;
    const bwar = r2(Object.values(bySeason).reduce((s, x) => s + (x.bwar || 0), 0));
    const teams = [...new Set(Object.values(bySeason).map((s) => s.team).filter(Boolean))];
    const lastTeam = bySeason.fall?.team || bySeason.summer?.team || teams[0] || '';
    const fallPow = a.power?.fall;
    const pa = a.totals.pa;
    return {
      id: person.id, name: person.name, person, a, bySeason, teams, team: lastTeam,
      attendance: possible ? r3(Math.min(1, played / possible)) : null,
      g: a.totals.g, h: a.totals.h, r: a.totals.r, bb: a.totals.bb, ab: a.totals.ab, pa,
      avg: a.totals.avg, obp: a.totals.obp, rpa: a.totals.rpa, bbRate: pa ? r3(a.totals.bb / pa) : 0,
      hitStreak: a.streaks.hit.len, onBaseStreak: a.streaks.onBase.len, multiHit: a.streaks.multiHit,
      bestScore: a.best?.score ?? null,
      fallAb: fallPow?.ab || 0, fallXbh: fallPow ? fallPow.xbh : null, fallHr: fallPow ? fallPow.hr : null,
      fallSlg: fallPow?.slg ?? null, xbhRate: fallPow?.xbhPerAB ?? null,
      bpi, bwar,
      ip: a.pitching?.ip || 0, era: a.pitching?.era ?? null, scoreless: a.pitching?.scoreless || 0
    };
  });
  const batters = rows.filter((r) => r.pa > 0);

  // --- Badges (rarity across the year)
  const badgeHolders = new Map();   // badgeId -> Set(statId)
  const tierHolders = new Map();    // badgeId|tier -> Set
  const badgeLists = new Map();
  for (const row of rows) {
    const list = [];
    for (const sid of sids) {
      const docData = badges[sid].get(row.id);
      Object.entries(docData?.earned || {}).forEach(([badgeId, b]) => list.push(badgeView({ badgeId, ...b }, sid)));
    }
    specials.filter((s) => toStatId(s.playerId) === row.id).forEach((s) => list.push({
      id: 'special', tier: null, name: s.name || 'Special badge', icon: '✨', iconPath: s.iconPath || '', desc: s.description || '',
      hidden: false, cat: 'special', sid: parseStatSeasonId(s.seasonId).id, special: true, gameLabel: s.gameLabel || '',
      gameDate: s.gameDate || null, team: s.teamId || ''
    }));
    list.forEach((b) => {
      if (b.special) return;
      (badgeHolders.get(b.id) || badgeHolders.set(b.id, new Set()).get(b.id)).add(row.id);
      const tk = `${b.id}|${b.tier || ''}`;
      (tierHolders.get(tk) || tierHolders.set(tk, new Set()).get(tk)).add(row.id);
    });
    badgeLists.set(row.id, list);
  }
  const field = rows.length;
  const badgeCounts = Object.fromEntries([...tierHolders.entries()].map(([k, s]) => [k, s.size]));
  rows.forEach((row) => {
    const list = badgeLists.get(row.id).map((b) => ({
      ...b,
      pct: b.special ? 0 : r3((tierHolders.get(`${b.id}|${b.tier || ''}`)?.size || 0) / field)
    }));
    list.sort((x, y) => x.pct - y.pct || (y.tier === 'gold') - (x.tier === 'gold'));
    const count = (t) => list.filter((b) => b.tier === t).length;
    row.badges = {
      list, total: list.length, gold: count('gold'), silver: count('silver'), bronze: count('bronze'),
      hidden: list.filter((b) => b.hidden).length, special: list.filter((b) => b.special).length,
      first: [...list].filter((b) => b.earnedAt).sort((x, y) => String(x.earnedAt).localeCompare(String(y.earnedAt)))[0] || null
    };
    row.badgeCount = list.length;
    row.goldCount = row.badges.gold;
  });

  // --- Ranks
  progress(75, 'Ranking the league...');
  const qual = (r) => r.pa >= minPA;
  const pctOk = (r) => r.pa >= WRAP_MIN.PCT_PA;
  const powOk = (r) => r.fallAb >= WRAP_MIN.POWER_AB;
  const pitOk = (r) => r.ip >= WRAP_MIN.PIT_IP;
  const R = {
    games: rankBy(batters, (r) => r.g),
    hits: rankBy(batters, (r) => r.h),
    runs: rankBy(batters, (r) => r.r),
    walks: rankBy(batters, (r) => r.bb),
    avg: rankBy(batters, (r) => r.avg, { eligible: qual }),
    obp: rankBy(batters, (r) => r.obp, { eligible: qual }),
    hitStreak: rankBy(batters, (r) => r.hitStreak, { eligible: (r) => r.hitStreak > 0 }),
    onBaseStreak: rankBy(batters, (r) => r.onBaseStreak, { eligible: (r) => r.onBaseStreak > 0 }),
    multiHit: rankBy(batters, (r) => r.multiHit, { eligible: (r) => r.multiHit > 0 }),
    bestGame: rankBy(batters, (r) => r.bestScore, { eligible: (r) => r.bestScore !== null }),
    xbh: rankBy(batters, (r) => r.fallXbh, { eligible: (r) => r.fallXbh !== null && r.fallAb > 0 }),
    hr: rankBy(batters, (r) => r.fallHr, { eligible: (r) => r.fallHr > 0 }),
    slg: rankBy(batters, (r) => r.fallSlg, { eligible: powOk }),
    bpi: rankBy(batters, (r) => r.bpi, { eligible: (r) => r.bpi !== null && qual(r) }),
    bwar: rankBy(batters, (r) => r.bwar, { eligible: (r) => r.pa >= QUALIFIERS.BWAR_MIN_PA }),
    badges: rankBy(rows, (r) => r.badgeCount, { eligible: (r) => r.badgeCount > 0 }),
    ip: rankBy(rows, (r) => r.ip, { eligible: (r) => r.ip > 0 }),
    era: rankBy(rows, (r) => r.era, { desc: false, eligible: (r) => pitOk(r) && r.era !== null }),
    scoreless: rankBy(rows, (r) => r.scoreless, { eligible: (r) => r.scoreless > 0 })
  };
  const P = {   // percentiles for personas and the batting card
    avg: rankBy(batters, (r) => r.avg, { eligible: pctOk }),
    obp: rankBy(batters, (r) => r.obp, { eligible: pctOk }),
    bbRate: rankBy(batters, (r) => r.bbRate, { eligible: pctOk }),
    rpa: rankBy(batters, (r) => r.rpa, { eligible: pctOk }),
    xbhRate: rankBy(batters, (r) => r.xbhRate, { eligible: powOk }),
    hitStreak: rankBy(batters, (r) => r.hitStreak, { eligible: pctOk }),
    ip: rankBy(rows, (r) => r.ip, { eligible: (r) => r.ip >= 5 })
  };

  const lg = sumLine(rows.flatMap((_, i) => lines[i].bat));
  const lgPow = sumPower(rows.flatMap((_, i) => lines[i].bat).filter((x) => x.season === 'fall'));

  // --- Player docs
  const playerDocs = rows.map((row) => {
    const ranks = {};
    Object.entries(R).forEach(([k, m]) => { const v = m.get(row.id); if (v) ranks[k] = v; });
    const pct = {};
    Object.entries(P).forEach(([k, m]) => { const v = pctFromRank(m.get(row.id)); if (v !== null) pct[k] = r3(v); });
    const sp = row.a.splits;
    const persona = pickPersona(pct, {
      attendance: row.attendance, games: row.g, ip: row.ip,
      playoffAb: sp.playoff.ab, playoffAvg: sp.playoff.avg, regularAvg: sp.regular.avg
    });
    const yearAgg = Object.values(row.person.bat).reduce((t, s) => ({ games: t.games + s.g, hits: t.hits + s.h, runs: t.runs + s.r, walks: t.walks + s.bb }), { games: 0, hits: 0, runs: 0, walks: 0 });
    const titles = Object.values(row.bySeason).filter((s) => s.champion).map((s) => {
      const g = championshipGame(norm[s.sid], s.team);
      const won = g && lc(g.winner) === lc(s.team);
      const us = g ? (lc(g.home) === lc(s.team) ? g.homeScore : g.awayScore) : null;
      const them = g ? (lc(g.home) === lc(s.team) ? g.awayScore : g.homeScore) : null;
      const sp = sumLine(lines[rows.indexOf(row)].bat.filter((x) => x.sid === s.sid && x.playoff));
      return {
        sid: s.sid, team: s.team, opp: g ? (lc(g.home) === lc(s.team) ? g.away : g.home) : '', score: won && g.hasScores ? `${us}-${them}` : '',
        mvp: !!champions[s.sid]?.mvp && (lc(champions[s.sid].mvp) === lc(row.name) || toStatId(champions[s.sid].mvp) === row.id),
        playoff: sp.g ? { g: sp.g, ab: sp.ab, h: sp.h, r: sp.r, bb: sp.bb, avg: sp.avg } : null
      };
    });
    const runnerUps = Object.values(row.bySeason).filter((s) => s.runnerUp && !s.champion).map((s) => {
      const g = championshipGame(norm[s.sid], champions[s.sid]?.champion);
      const inIt = g && (lc(g.home) === lc(s.team) || lc(g.away) === lc(s.team));
      const us = inIt ? (lc(g.home) === lc(s.team) ? g.homeScore : g.awayScore) : null;
      const them = inIt ? (lc(g.home) === lc(s.team) ? g.awayScore : g.homeScore) : null;
      const sp = sumLine(lines[rows.indexOf(row)].bat.filter((x) => x.sid === s.sid && x.playoff));
      return {
        sid: s.sid, team: s.team, champion: champions[s.sid]?.champion || '', score: inIt && g.hasScores ? `${us}-${them}` : '',
        playoff: sp.g ? { g: sp.g, ab: sp.ab, h: sp.h, r: sp.r, bb: sp.bb, avg: sp.avg } : null
      };
    });
    const myAwards = awards.filter((x) => x.name && (toStatId(x.name) === row.id || lc(x.name) === lc(row.name))).map(({ sid, cat }) => ({ sid, cat }));
    const prior = row.person.prior.seasons ? {
      year: year - 1, g: row.person.prior.g, h: row.person.prior.h, r: row.person.prior.r,
      ab: row.person.prior.ab, bb: row.person.prior.bb,
      avg: row.person.prior.ab ? r3(row.person.prior.h / row.person.prior.ab) : null
    } : null;
    return {
      v: 1, year, id: row.id, docId: row.person.docId, name: row.name, team: row.team, teams: row.teams,
      seasons: row.bySeason,
      totals: { ...row.a.totals, bpi: row.bpi, bwar: row.bwar },
      attendance: row.attendance,
      splits: { home: sp.home, away: sp.away, regular: sp.regular, playoff: sp.playoff },
      streaks: row.a.streaks, best: row.a.best, stretch: row.a.stretch, opponents: row.a.opponents,
      power: row.a.power, pitching: row.a.pitching, timeline: row.a.timeline,
      ranks, pct, persona,
      badges: row.badges,
      awards: myAwards, titles, runnerUps,
      milestones: milestonesCrossed(row.person.career, yearAgg),
      prior,
      teamChanged: !!(row.bySeason.summer?.team && row.bySeason.fall?.team && lc(row.bySeason.summer.team) !== lc(row.bySeason.fall.team))
    };
  });

  // --- Team docs
  progress(82, 'Building team Wrapped...');
  const teamDocs = [...teamNames.entries()].map(([key, name]) => {
    const tSeasons = {};
    for (const sid of sids) {
      const season = seasonName(sid);
      const rec = teamSeason(norm[sid], name);
      if (!rec.games && !rec.w && !rec.l) continue;
      const tg = teamGames[sid][key] || 0;
      const members = rows.map((row, i) => {
        const sl = lines[i].bat.filter((x) => x.sid === sid && lc(x.team) === key).sort(byDate);
        const pl = lines[i].pit.filter((x) => x.sid === sid && lc(x.team) === key);
        if (!sl.length && !pl.length) return null;
        const line = sumLine(sl);
        const pow = sumPower(sl);
        const ip = pl.reduce((s, x) => s + x.ip, 0);
        const ra = pl.reduce((s, x) => s + x.ra, 0);
        const b = badges[sid].get(row.id);
        return {
          id: row.id, name: row.name, sub: row.bySeason[season]?.team && lc(row.bySeason[season].team) !== key,
          g: line.g, ab: line.ab, h: line.h, r: line.r, bb: line.bb, avg: line.avg, obp: line.obp, pa: line.pa,
          xbh: pow.g ? pow.xbh : null, hr: pow.g ? pow.hr : null, streak: streaks(sl).hit.len,
          bwar: row.person.bat[sid]?.team && lc(row.person.bat[sid].team) === key ? r2(row.person.bat[sid].bwar) : null,
          ip: r2(ip), ra, era: ip > 0 ? r2((ra * 7) / ip) : null,
          badges: Object.keys(b?.earned || {}).length,
          gold: Object.values(b?.earned || {}).filter((x) => x.tier === 'gold').length,
          ironMan: !!b?.earned?.ironMan
        };
      }).filter(Boolean);
      const regulars = members.filter((m) => !m.sub);
      const top = (val, ok = () => true, asc = false) => {
        const list = regulars.filter((m) => ok(m) && Number.isFinite(val(m)));
        list.sort((a, b) => (asc ? val(a) - val(b) : val(b) - val(a)) || a.name.localeCompare(b.name));
        return list[0] ? { id: list[0].id, name: list[0].name, value: val(list[0]) } : null;
      };
      const anyPow = regulars.some((m) => m.xbh !== null);
      const teamLine = sumLine(rows.flatMap((_, i) => lines[i].bat.filter((x) => x.sid === sid && lc(x.team) === key)));
      const memberIds = new Set(members.map((m) => m.id));
      const cg = championshipGame(norm[sid], champions[sid]?.champion);
      const inFinal = cg && (lc(cg.home) === key || lc(cg.away) === key);
      tSeasons[season] = {
        sid, ...rec, teamGames: tg,
        champion: !!(champions[sid]?.champion && lc(champions[sid].champion) === key),
        runnerUp: !!(champions[sid]?.runnerUp && lc(champions[sid].runnerUp) === key) || !!(inFinal && lc(cg.winner) !== key),
        mvp: lc(champions[sid]?.champion) === key ? champions[sid]?.mvp || '' : '',
        playoffRun: norm[sid].filter((g) => g.type === 'playoff' && g.result && (lc(g.home) === key || lc(g.away) === key))
          .sort((a, b) => (a.dateKey !== b.dateKey ? (a.dateKey < b.dateKey ? -1 : 1) : timeSortValue(a.time) - timeSortValue(b.time)))
          .map((g) => { const home = lc(g.home) === key; return { dateKey: g.dateKey, round: g.round || '', opp: home ? g.away : g.home, us: home ? g.homeScore : g.awayScore, them: home ? g.awayScore : g.homeScore, won: g.result === (home ? 'home' : 'away') }; }),
        final: inFinal ? { opp: lc(cg.home) === key ? cg.away : cg.home, us: lc(cg.home) === key ? cg.homeScore : cg.awayScore, them: lc(cg.home) === key ? cg.awayScore : cg.homeScore, won: lc(cg.winner) === key } : null,
        players: regulars.length, subs: members.length - regulars.length,
        leaders: {
          hits: top((m) => m.h), runs: top((m) => m.r), walks: top((m) => m.bb),
          avg: top((m) => m.avg, (m) => m.pa >= Math.max(10, tg * 1.5)),
          bwar: top((m) => m.bwar, (m) => m.bwar !== null),
          xbh: anyPow ? top((m) => m.xbh, (m) => m.xbh !== null) : null,
          hr: anyPow ? top((m) => m.hr, (m) => m.hr !== null && m.hr > 0) : null,
          streak: top((m) => m.streak),
          ip: top((m) => m.ip, (m) => m.ip > 0),
          era: top((m) => m.era, (m) => m.ip >= Math.max(7, tg), true),
          badges: top((m) => m.badges, (m) => m.badges > 0)
        },
        ironMen: regulars.filter((m) => m.ironMan).map((m) => ({ id: m.id, name: m.name })),
        badges: regulars.reduce((s, m) => s + m.badges, 0),
        gold: regulars.reduce((s, m) => s + m.gold, 0),
        hits: members.reduce((s, m) => s + m.h, 0),
        xbh: anyPow ? members.reduce((s, m) => s + (m.xbh || 0), 0) : null,
        hr: anyPow ? members.reduce((s, m) => s + (m.hr || 0), 0) : null,
        roster: regulars.sort((a, b) => b.g - a.g || a.name.localeCompare(b.name)).map((m) => ({ id: m.id, name: m.name, g: m.g, h: m.h, r: m.r, bb: m.bb, ab: m.ab, pa: m.pa, avg: m.avg, xbh: m.xbh, ip: m.ip })),
        bat: { ab: teamLine.ab, h: teamLine.h, r: teamLine.r, bb: teamLine.bb, avg: teamLine.avg, obp: teamLine.obp },
        winPct: rec.w + rec.l ? r3(rec.w / (rec.w + rec.l)) : null,
        rsPg: rec.games ? r2(rec.rs / rec.games) : null,
        raPg: rec.games ? r2(rec.ra / rec.games) : null,
        specials: specials.filter((x) => parseStatSeasonId(x.seasonId).id === sid && memberIds.has(toStatId(x.playerId))).map((x) => ({
          id: toStatId(x.playerId), player: x.playerName || '', name: x.name || 'Special badge', desc: x.description || '',
          iconPath: x.iconPath || '', gameLabel: x.gameLabel || '', gameDate: x.gameDate || null
        }))
      };
    }
    if (!Object.keys(tSeasons).length) return null;
    const all = Object.values(tSeasons);
    // Summer -> Fall: who came back, who was new, who improved most
    let compare = null;
    if (tSeasons.summer && tSeasons.fall) {
      const su = new Map(tSeasons.summer.roster.map((m) => [m.id, m]));
      const fa = tSeasons.fall.roster;
      const back = fa.filter((m) => su.has(m.id));
      const jumps = back
        .filter((m) => m.ab >= 10 && su.get(m.id).ab >= 10)
        .map((m) => ({ id: m.id, name: m.name, from: su.get(m.id).avg, to: m.avg, delta: r3(m.avg - su.get(m.id).avg) }))
        .sort((a, b) => b.delta - a.delta);
      compare = {
        returning: back.length,
        newcomers: fa.length - back.length,
        departed: tSeasons.summer.roster.length - back.length,
        returningNames: back.map((m) => ({ id: m.id, name: m.name })),
        newNames: fa.filter((m) => !su.has(m.id)).map((m) => ({ id: m.id, name: m.name })),
        improver: jumps[0] && jumps[0].delta > 0 ? jumps[0] : null
      };
    }
    return {
      v: 1, year, key, name,
      seasons: tSeasons,
      compare,
      totals: {
        w: all.reduce((s, x) => s + x.w + x.pw, 0), l: all.reduce((s, x) => s + x.l + x.pl, 0), t: all.reduce((s, x) => s + x.t, 0),
        rs: all.reduce((s, x) => s + x.rs, 0), ra: all.reduce((s, x) => s + x.ra, 0),
        titles: all.filter((x) => x.champion).length, badges: all.reduce((s, x) => s + x.badges, 0), gold: all.reduce((s, x) => s + x.gold, 0)
      }
    };
  }).filter(Boolean);

  // Team ranks across the league (run differential, wins)
  const tRank = rankBy(teamDocs.map((t) => ({ id: t.key, v: t.totals.rs - t.totals.ra })), (t) => t.v);
  const wRank = rankBy(teamDocs.map((t) => ({ id: t.key, v: t.totals.w })), (t) => t.v);
  teamDocs.forEach((t) => { t.ranks = { runDiff: tRank.get(t.key) || null, wins: wRank.get(t.key) || null }; });
  // Where each team stood among the league in each season (for the Summer -> Fall card)
  for (const sid of sids) {
    const season = seasonName(sid);
    const inSeason = teamDocs.filter((t) => t.seasons[season]).map((t) => ({ id: t.key, ...t.seasons[season] }));
    const ranks = {
      winPct: rankBy(inSeason, (x) => x.winPct, { eligible: (x) => x.winPct !== null }),
      rsPg: rankBy(inSeason, (x) => x.rsPg, { eligible: (x) => x.rsPg !== null }),
      raPg: rankBy(inSeason, (x) => x.raPg, { desc: false, eligible: (x) => x.raPg !== null }),
      avg: rankBy(inSeason, (x) => x.bat.avg, { eligible: (x) => x.bat.ab > 0 })
    };
    teamDocs.forEach((t) => {
      if (!t.seasons[season]) return;
      t.seasons[season].lgRank = Object.fromEntries(Object.entries(ranks).map(([k, m]) => [k, m.get(t.key) || null]));
    });
  }

  // --- League doc
  const leaders = {
    hits: leaderList(rows, R.hits, (r) => r.h),
    runs: leaderList(rows, R.runs, (r) => r.r),
    walks: leaderList(rows, R.walks, (r) => r.bb),
    avg: leaderList(rows, R.avg, (r) => r.avg),
    obp: leaderList(rows, R.obp, (r) => r.obp),
    hitStreak: leaderList(rows, R.hitStreak, (r) => r.hitStreak),
    xbh: leaderList(rows, R.xbh, (r) => r.fallXbh),
    hr: leaderList(rows, R.hr, (r) => r.fallHr),
    bpi: leaderList(rows, R.bpi, (r) => r.bpi),
    bwar: leaderList(rows, R.bwar, (r) => r.bwar),
    ip: leaderList(rows, R.ip, (r) => r.ip),
    era: leaderList(rows, R.era, (r) => r.era),
    badges: leaderList(rows, R.badges, (r) => r.badgeCount)
  };
  const bestOverall = playerDocs.filter((p) => p.best).sort((a, b) => b.best.score - a.best.score)[0];
  const personaCounts = {};
  playerDocs.forEach((p) => { personaCounts[p.persona.key] = (personaCounts[p.persona.key] || 0) + 1; });
  const league = {
    v: 1, year, sids, minPA,
    players: playerDocs.length,
    totals: { g: sids.reduce((s, sid) => s + norm[sid].filter((g) => g.result).length, 0), h: lg.h, r: lg.r, bb: lg.bb, ab: lg.ab, avg: lg.avg, obp: lg.obp, fallXbh: lgPow.xbh, fallHr: lgPow.hr, fallSlg: lgPow.slg },
    leaders,
    superlatives: {
      bestGame: bestOverall ? { id: bestOverall.id, name: bestOverall.name, team: bestOverall.team, ...bestOverall.best } : null
    },
    champions: Object.fromEntries(sids.map((sid) => [sid, champions[sid] || null])),
    teams: teamDocs.map((t) => ({ key: t.key, name: t.name, w: t.totals.w, l: t.totals.l })).sort((a, b) => a.name.localeCompare(b.name)),
    badgeCounts, personaCounts,
    index: playerDocs.map((p) => ({ id: p.id, name: p.name, team: p.team })).sort((a, b) => a.name.localeCompare(b.name))
  };

  // --- Save
  progress(88, 'Saving...');
  const writes = [
    [`${year}`, league],
    ...playerDocs.map((p) => [`${year}_p_${p.id}`, p]),
    ...teamDocs.map((t) => [`${year}_t_${t.key.replace(/[^a-z0-9]+/g, '_')}`, t])
  ];
  const stamp = serverTimestamp();
  for (let i = 0; i < writes.length; i += 400) {
    const batch = writeBatch(db);
    writes.slice(i, i + 400).forEach(([id, data]) => batch.set(doc(db, col, id), { ...clean(data), builtAt: stamp }));
    await batch.commit();
  }
  log(`Saved ${plural(writes.length, 'doc')} to ${col}: league, ${plural(playerDocs.length, 'player')}, ${plural(teamDocs.length, 'team')}.`, 'success');

  // Leftovers from an earlier build (a player merged away, a renamed team)
  progress(95, 'Removing leftovers from earlier builds...');
  const keep = new Set(writes.map(([id]) => id));
  const old = await getDocs(query(collection(db, col), where(documentId(), '>=', `${year}_`), where(documentId(), '<', `${year}_`))).catch(() => ({ docs: [] }));
  const stale = old.docs.filter((d) => !keep.has(d.id));
  await Promise.all(stale.map((d) => deleteDoc(doc(db, col, d.id))));
  if (stale.length) log(`Removed ${plural(stale.length, 'leftover doc')}.`);

  return { league, playerDocs, teamDocs };
}

/** Firestore rejects undefined; NaN and Infinity become null. */
function clean(v) {
  if (v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object' && !(v instanceof Date) && v.constructor === Object) {
    const o = {};
    Object.entries(v).forEach(([k, x]) => { if (x !== undefined) o[k] = clean(x); });
    return o;
  }
  return v;
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function showResults({ league, playerDocs, teamDocs }, col) {
  $('wrResults').hidden = false;
  $('wrSaved').textContent = `Saved to ${col}.`;
  const tiles = [
    ['Players', league.players], ['Teams', teamDocs.length], ['Games', league.totals.g],
    ['League AVG', league.totals.avg.toFixed(3).replace(/^0/, '')], ['Fall XBH', league.totals.fallXbh], ['Min PA', league.minPA]
  ];
  $('wrTotals').innerHTML = tiles.map(([l, v]) => `<div class="aces-stat"><span class="aces-stat-value">${esc(String(v ?? 0))}</span><span class="aces-stat-label">${esc(l)}</span></div>`).join('');
  const test = col === 'wrapped_test' ? '&test=1' : '';
  const personas = Object.entries(league.personaCounts).sort((a, b) => b[1] - a[1]);
  const sample = playerDocs.slice().sort((a, b) => b.totals.g - a.totals.g).slice(0, 8);
  $('wrPersonas').innerHTML = `<div class="aces-table-wrap"><table class="aces-table">
    <thead><tr><th scope="col">Player type</th><th scope="col" class="is-num">Players</th></tr></thead>
    <tbody>${personas.map(([k, n]) => `<tr><th scope="row">${esc(playerDocs.find((p) => p.persona.key === k)?.persona.name || k)}</th><td class="is-num">${n}</td></tr>`).join('')}</tbody></table></div>`;
  $('wrLinks').innerHTML = `<ul class="wr-links">
    ${sample.map((p) => `<li><a href="${esc(siteUrl(`aces-wrapped.html?year=${league.year}&id=${encodeURIComponent(p.id)}${test}`))}" target="_blank" rel="noopener">${esc(p.name)}</a> <span class="sse-dim">${esc(p.persona.name)}</span></li>`).join('')}
    ${teamDocs.map((t) => `<li><a href="${esc(siteUrl(`aces-wrapped.html?year=${league.year}&team=${encodeURIComponent(t.name)}${test}`))}" target="_blank" rel="noopener">Team: ${esc(t.name)}</a></li>`).join('')}
  </ul>`;
}

async function showLastBuild() {
  const year = $('wrYear').value;
  const el = $('wrLast');
  el.textContent = '';
  if (!year) return;
  const read = async (c) => { try { const s = await getDoc(doc(db, c, String(year))); return s.exists() ? s.data() : null; } catch { return null; } };
  const [prod, test] = await Promise.all([read('wrapped'), read('wrapped_test')]);
  const when = (d) => (d?.builtAt?.toDate ? d.builtAt.toDate().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never');
  el.innerHTML = `Last build for ${esc(year)}: <strong>${esc(when(prod))}</strong>${prod ? ` (${plural(prod.players || 0, 'player')})` : ''}. Test: ${esc(when(test))}.`;
}

function onTestChange() {
  const on = $('wrTest').checked;
  document.body.classList.toggle('agg-test', on);
  $('wrRun').textContent = on ? 'Build test Wrapped' : 'Build Wrapped';
}

async function run() {
  if (running) return;
  const year = Number($('wrYear').value);
  if (!year) { showToast('Pick a year', 'error'); return; }
  const col = colName();
  if (col === 'wrapped' && !(await confirmModal(`Build Aces Wrapped ${year} and save it for everyone? Players see it on the Wrapped page right away. Run it after the production aggregation and badges.`, { confirmLabel: 'Build and save' }))) return;
  running = true;
  $('wrRun').disabled = true;
  $('wrResults').hidden = true;
  try {
    const result = await build(year, col);
    progress(100, 'Done');
    showResults(result, col);
    showToast(`Wrapped ${year} saved`, 'success');
    showLastBuild();
  } catch (err) {
    console.error('[wrapped] build failed', err);
    log(`Error: ${err.message}`, 'error');
    progress(0, 'Stopped with an error. See the log.');
    showToast('Wrapped build failed', 'error');
  } finally {
    running = false;
    $('wrRun').disabled = false;
  }
}

async function main() {
  const ctx = await initPage({ title: 'Aces Wrapped builder', role: 'league-staff', deniedMessage: 'The Wrapped builder is for admins and league staff.' });
  if (!ctx?.user) return;
  mountAdminShell(ctx.profile, 'admin/wrapped.html');

  seasons = await getAllSeasons();
  const years = [...new Set(seasons.map((s) => Number(parseStatSeasonId(s.id).year)).filter((y) => y >= 2026))].sort((a, b) => b - a);
  $('wrYear').innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join('');
  const q = Number(new URLSearchParams(location.search).get('year'));
  if (years.includes(q)) $('wrYear').value = String(q);

  $('wrYear').addEventListener('change', showLastBuild);
  $('wrTest').addEventListener('change', onTestChange);
  $('wrRun').addEventListener('click', run);
  $('wrClear').addEventListener('click', () => { $('output').textContent = ''; });
  window.addEventListener('beforeunload', (e) => { if (running) { e.preventDefault(); e.returnValue = ''; } });

  onTestChange();
  showLastBuild();
  pageReady();
}

main().catch((err) => {
  console.error('[wrapped] start failed', err);
  pageReady();
  showToast(`Could not start: ${err.message || err}`, 'error');
});
