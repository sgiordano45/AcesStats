// js/pages/sim-career.js
// sim-career.html: Backyard Aces Softball - Career Mode. One player (yourself by
// default, or anyone from this season) on a real team, through the real league:
// summer -> short offseason -> fall -> long offseason -> ...
// You play your own at-bats by tapping (js/domain/sim-career.js); the rest of
// each game is simmed with the regular engine (js/domain/sim-engine.js).
// Saved to your account: simCareers/{uid} (js/data/sim-career.js).
//
// Between games: one training session (a drill that earns points), points
// spent on ratings, and event cards (js/data/sim-career-events.js); some
// cards fire during games. After the regular season: playoffs
// (js/domain/sim-career-playoffs.js, the real bracket shapes from
// js/pages/playoffs-format.js). Then the offseason: the Aceys after summer,
// offseason event cards, and the draft after every season (players who don't
// come back, rookies, the FA draft, expansion, the occasional full redraft;
// js/domain/sim-career-draft.js). After the first draft the career keeps its
// own league rosters (career.league).

import { initPage, pageReady } from '../core/app.js';
import { loadSimPool } from '../data/sim.js';
import { loadCareer, saveCareer, saveBoard, loadBoard } from '../data/sim-career.js';
import { RATING_KEYS, RATING_ABBR, RATING_LABELS, positionTag, leagueSummary, reviveLeague, formatOf, bestOverall, BOSS } from '../domain/sim-ratings.js';
import { runOffseason, pickExpansionTeam, OFFSEASON } from '../domain/sim-career-draft.js';
import { CAREER_EVENTS } from '../data/sim-career-events.js';
import {
  makeTeam, newGame, planPA, commitPA, autoPA, paOdds, simToEnd,
  currentBatter, currentPitcher, battingOrder, randomConditions
} from '../domain/sim-engine.js';
import { bestNine, showUp, rotationPlan, fieldSlots } from '../domain/sim-teams.js';
import {
  CALENDAR, calendarStop, calendarOf, DOME_AFTER_SEASONS, COUNT, TIMING, swingWindowMs, rollPitch, judgeSwing, contactOdds,
  WALK_ODDS, STRIKEOUT_ODDS, nextCount, makeSchedule, addLine, gamePoints, newCareer, blankLine,
  DRILLS, drillTuning, drillPoints, vibesGain, VIBES_PER_STEP, ratingCost, payFor, trainable, isPitcher, NON_PITCHER_START, effectiveRatings, afterGame,
  vibesChange, UMP_CALLS, EVENT_ODDS, eligibleEvents, variantFor, pickEvent, pickText, eventText, fillText, applyEffects, markSeen,
  CHAIN_ODDS, advanceChain, resetEndedChains, aceysAward, ageRatings,
  BADGES, newBadges, INJURY_ODDS, INJURIES, injuryOf, hurtTemps, hofEntry, boardEntry, eyeScore
} from '../domain/sim-career.js';
import { MASCOTS, mountMascot } from '../features/sim/mascot.js';
import { generateDouble, generateBracket, ROUND_KEYS } from './playoffs-format.js';
import {
  leagueStandings, nextPlayoffGame, recordPlayoffGame, isEliminated, playoffRecord, seedOf
} from '../domain/sim-career-playoffs.js';
import { escapeHtml as esc, fmtAvg } from '../ui/format.js';
import { confirmModal } from '../ui/modal.js';
import { showToast } from '../ui/toast.js';

const $ = (id) => document.getElementById(id);

const TEAM_HEX = {
  green: '#2d7d32', gold: '#CFB53B', carolina: '#4b9cd3', teal: '#008080', black: '#1a1a1a', purple: '#7b1fa2',
  army: '#654321', silver: '#757575', orange: '#f57c00', blue: '#1976d2', red: '#d32f2f', white: '#343a40'
};
const colorOf = (key) => C.career?.league?.colors?.[String(key).toLowerCase()] || TEAM_HEX[String(key).toLowerCase()] || '#5b6770';
const capWords = (s) => String(s).replace(/\b\w/g, (ch) => ch.toUpperCase());
const swatch = (key) => `<span class="cr-swatch" style="background:${esc(colorOf(key))}"></span>`;

const C = {
  uid: null,
  pool: null,
  byId: new Map(),
  career: null,
  pitch: null,      // the pitch in flight
  saving: Promise.resolve()
};

const stop = () => calendarStop(C.career.stop, C.career.dome);
const calLen = () => calendarOf(C.career.dome).length;
const fmt = () => formatOf(stop().format || 'fall');
const poolTeamKeys = () => [...new Set(C.pool.players.map((p) => String(p.team).toLowerCase()).filter(Boolean))].sort();
const teamKeys = () => (C.career ? Object.keys(leagueRosters()).sort() : poolTeamKeys());

/**
 * Every team's players. Before the first draft: this season's real rosters; after: the
 * career's own (career.league). The career player is always on his career team.
 */
function leagueRosters() {
  const c = C.career;
  const out = {};
  if (c?.league?.rosters) {
    for (const [k, ids] of Object.entries(c.league.rosters)) out[k] = ids.map((id) => C.byId.get(id) || c.league.extra?.[id]).filter(Boolean);
  } else {
    for (const p of C.pool.players) {
      const k = String(p.team).toLowerCase();
      if (k) (out[k] ||= []).push(p);
    }
  }
  if (c) {
    for (const k of Object.keys(out)) out[k] = out[k].filter((p) => p.id !== c.playerId);
    const base = C.byId.get(c.playerId) || c.league?.extra?.[c.playerId];
    if (base) (out[c.team] ||= []).push(base);
  }
  return out;
}

/** Freeze the current rosters into career.league (ids, plus full players that aren't in the pool). */
function ensureLeague() {
  const c = C.career;
  if (c.league?.rosters) return c.league;
  const rosters = {};
  const extra = {};
  for (const [k, ps] of Object.entries(leagueRosters())) {
    rosters[k] = ps.map((p) => p.id);
    for (const p of ps) if (!C.byId.has(p.id)) extra[p.id] = plainPlayer(p);
  }
  c.league = { rosters, extra, colors: {} };
  return c.league;
}

// The Sofa Kings in Career Mode: hitters at 75% of the model (Backyard Aces Softball uses 85%).
const KINGS = 'sofa kings';
const KINGS_SHARE = 0.75;
const careerKings = () => (C.pool.bossAt ? C.pool.bossAt(KINGS_SHARE) : C.pool.boss || []).map((p) => plainPlayer({ ...p, team: BOSS.name }));

/** A player safe to save (no Sets). */
const plainPlayer = (p) => {
  const { edited, ...rest } = p;
  return JSON.parse(JSON.stringify(rest));
};

function show(which) {
  for (const id of ['crSetup', 'crHub', 'crGame']) $(id).hidden = id !== which;
  window.scrollTo({ top: 0 });
}

/** Update this account's leaderboard / Hall of Fame summary. */
function saveBoardNow() {
  const c = C.career;
  const hof = c ? (c.hof || []) : (C.hof || []);
  saveBoard(C.uid, { owner: C.ownerName, active: c?.playerId ? boardEntry(c) : null, hof }).catch((err) => console.warn('[career] board', err));
}

/** Check for new badges; toast each one. ctx: after-game details (see newBadges). */
function awardBadges(ctx = {}, { quiet = false } = {}) {
  const c = C.career;
  if (!c) return [];
  const got = newBadges(c, ctx);
  if (!got.length) return [];
  const at = new Date().toISOString();
  c.badges = [...(c.badges || []), ...got.map((b) => ({ id: b.id, at }))];
  if (quiet) showToast(`${got.length} badge${got.length === 1 ? '' : 's'} added for what you've already done this career.`, 'success');
  else got.forEach((b) => showToast(`Badge earned: ${b.name}`, 'success'));
  return got;
}

function save() {
  const c = C.career;
  C.saving = C.saving.then(() => saveCareer(C.uid, c)).catch((err) => {
    console.error(err);
    showToast('Couldn\'t save your career. Check your connection.', 'error');
  });
  return C.saving;
}

// ---------------------------------------------------------------------------
// Bits of markup
// ---------------------------------------------------------------------------

const band = (v) => (v < 35 ? 1 : v < 45 ? 2 : v < 55 ? 3 : v < 65 ? 4 : 5);
const ratingTiles = (r) => `<div class="cr-tiles">${RATING_KEYS.filter((k) => k !== 'pitch').map((k) => `
  <div class="cr-tile" data-band="${band(r[k])}"><b>${Math.round(r[k])}</b><span>${esc(RATING_ABBR[k])}</span></div>`).join('')}</div>`;

const avg = (l) => (l.ab ? fmtAvg(l.h / l.ab) : '.000');
const lineTiles = (l) => `<div class="cr-tiles is-four">
  <div class="cr-tile"><b>${avg(l)}</b><span>BA</span></div>
  <div class="cr-tile"><b>${l.h}-${l.ab}</b><span>H-AB</span></div>
  <div class="cr-tile"><b>${l.d + l.t + l.hr}</b><span>XBH</span></div>
  <div class="cr-tile"><b>${l.r}</b><span>R</span></div></div>`;

const TEMP_WORD = { timing: 'Timing' };
function statusChips(c) {
  const chips = [];
  if (c.mood) chips.push(`<span class="cr-chip ${c.mood > 0 ? 'is-up' : 'is-down'}">Mood ${c.mood > 0 ? '+' : ''}${c.mood}</span>`);
  if (c.vibes) chips.push(`<span class="cr-chip ${c.vibes > 0 ? 'is-up' : 'is-down'}" title="Your teammates hit a little ${c.vibes > 0 ? 'better' : 'worse'}">Team vibes ${c.vibes > 0 ? '+' : ''}${c.vibes}</span>`);
  for (const t of c.temps || []) {
    chips.push(`<span class="cr-chip ${t.amount > 0 ? 'is-up' : 'is-down'}">${t.injury ? `${esc(injuryOf(t.injury).name)}: ` : ''}${esc(TEMP_WORD[t.stat] || RATING_LABELS[t.stat] || t.stat)} ${t.amount > 0 ? '+' : ''}${t.amount} · ${t.games} game${t.games === 1 ? '' : 's'}</span>`);
  }
  if (c.captain) chips.push('<span class="cr-chip">Captain</span>');
  if (c.board) chips.push('<span class="cr-chip" title="Team vibes from cards count double">Board member</span>');
  if (c.lateNext) chips.push('<span class="cr-chip is-down">Late to the next game</span>');
  if (c.sitNext) chips.push(`<span class="cr-chip is-down">Sitting out the next game (${esc(injuryOf(c.injury).name.toLowerCase())})</span>`);
  return chips.length ? `<div class="cr-chips">${chips.join('')}</div>` : '';
}

function skillPool(c) {
  // One pool per skill (cage work and batting eye both feed Contact).
  const pools = [...new Set(Object.values(DRILLS).map((d) => d.stat))].filter((k) => RATING_ABBR[k] && c.skillPts?.[k]);
  if (!pools.length) return '';
  return `<p class="cr-pools">Drill points: ${pools.map((k) => `<span class="cr-chip">${esc(RATING_ABBR[k])} ${c.skillPts[k]}</span>`).join(' ')}</p>`;
}

function agingNote(aged) {
  if (!aged.length) return '<p class="cr-note">Another year older, but you\'re still right where you started. No ratings slipped.</p>';
  return `<p class="cr-note">Another year older: ${aged.map((x) => `${esc(RATING_ABBR[x.stat])} ${x.from} to ${x.to}`).join(', ')}.</p>`;
}

function badgeRow(c) {
  const have = new Map((c.badges || []).map((b) => [b.id, b]));
  return `<details class="cr-badges"><summary>Badges: ${have.size} of ${BADGES.length}</summary>
    <ul>${BADGES.map((b) => `<li class="${have.has(b.id) ? 'is-earned' : ''}"><strong>${esc(b.name)}</strong><span class="cr-muted">${esc(b.desc)}</span></li>`).join('')}</ul>
  </details>`;
}

function trainTiles(c) {
  const base = C.byId.get(c.playerId);
  const keys = trainable(base?.pos);
  return `<div class="cr-tiles${keys.length > 5 ? ' is-six' : ''}">${keys.map((k) => {
    const pay = payFor(c, k);
    const how = pay ? `${pay.cost} points${pay.fromSkill ? ` (${pay.fromSkill} from ${RATING_ABBR[k]} drill points)` : ''}` : '';
    return `<div class="cr-tile" data-band="${band(c.ratings[k])}"><b>${Math.round(c.ratings[k])}</b><span>${esc(RATING_ABBR[k])}</span>
      <button type="button" class="cr-raise" data-raise="${k}"${pay?.ok ? '' : ' disabled'} title="${esc(how)}" aria-label="Raise ${esc(RATING_LABELS[k])}${how ? ` for ${esc(how)}` : ''}">${pay ? `+1 · ${pay.cost}` : 'Max'}</button></div>`;
  }).join('')}</div>`;
}

function captainPicker(c) {
  const spots = Array.from({ length: 10 }, (_, i) => i + 1);
  return `<label class="cr-label" for="crBatSpot">Captain's call: your spot in the order</label>
    <span class="aces-select-wrap"><select class="aces-select" id="crBatSpot">
      <option value="0"${!c.batSpot ? ' selected' : ''}>Let the lineup decide</option>
      ${spots.map((n) => `<option value="${n}"${c.batSpot === n ? ' selected' : ''}>Bat ${n}${['st', 'nd', 'rd'][n - 1] || 'th'}</option>`).join('')}
    </select></span>`;
}

function trainingCard(c) {
  if (!c.trainReady) {
    return `<section class="aces-card cr-card"><h3 class="cr-h3">Training</h3>
      <p class="cr-muted">${c.skip > 0 ? 'Your next session got eaten up. ' : ''}You get one session between games. Play your next game to train again.</p></section>`;
  }
  return `<section class="aces-card cr-card"><h3 class="cr-h3">Training · 1 session ready</h3>
    <p class="cr-muted cr-small">Pick one. Each skill drill earns up to 3 points for that skill only; team bonding raises team vibes instead.</p>
    <div class="cr-drills">${Object.entries(DRILLS).map(([k, d]) => (k === c.lastDrill
      ? `<button type="button" class="aces-btn cr-drill" disabled><strong>${esc(d.label)}</strong><span>You did this one last time. Mix it up.</span></button>`
      : `<button type="button" class="aces-btn cr-drill" data-drill="${k}"><strong>${esc(d.label)}</strong><span>${esc(d.blurb)}</span></button>`)).join('')}</div>
  </section>`;
}

async function raise(k) {
  const c = C.career;
  const pay = payFor(c, k);
  if (!pay?.ok) return;
  if (pay.fromSkill) c.skillPts = { ...c.skillPts, [k]: (c.skillPts[k] || 0) - pay.fromSkill };
  c.points -= pay.fromGeneral;
  c.ratings[k] = Math.round(c.ratings[k]) + 1;
  awardBadges();
  await save();
  renderHub();
}

function todayLine(b) {
  if (!b) return '';
  const parts = [`${b.h} for ${b.ab}`];
  if (b.hr) parts.push(b.hr > 1 ? `${b.hr} HR` : 'HR');
  if (b.t) parts.push(b.t > 1 ? `${b.t} 3B` : '3B');
  if (b.d) parts.push(b.d > 1 ? `${b.d} 2B` : '2B');
  if (b.rbi) parts.push(`${b.rbi} RBI`);
  if (b.r) parts.push(`${b.r} R`);
  if (b.bb) parts.push(b.bb > 1 ? `${b.bb} BB` : 'BB');
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

function renderSetup(profile) {
  const byTeam = (a, b) => String(a.team).localeCompare(String(b.team)) || a.name.localeCompare(b.name);
  const players = [...C.pool.players].sort(byTeam);
  const prev = [...(C.prevPicks || [])].sort(byTeam);
  const prevLabel = C.prevSeason ? C.prevSeason.split('-').reverse().map((w) => capWords(w)).join(' ') : '';
  const linked = [...players, ...prev].find((p) => profile?.linkedPlayer && p.name === profile.linkedPlayer);
  let pick = linked || players[0];
  // His team, if it's in the league this season; else the first team.
  const teamFor = (p) => { const k = String(p.team).toLowerCase(); return teamKeys().includes(k) ? k : teamKeys()[0]; };
  let team = teamFor(pick);
  const groups = new Map();
  const add = (label, p) => { if (!groups.has(label)) groups.set(label, []); groups.get(label).push(p); };
  for (const p of players) add(capWords(String(p.team).toLowerCase()), p);
  for (const p of prev) add(`${prevLabel}: ${capWords(String(p.team).toLowerCase())}`, p);

  const draw = () => {
    $('crSetup').innerHTML = `
      <section class="aces-card cr-card">
        <h2 class="aces-card-title">Start your career</h2>
        <p class="cr-muted">${linked ? 'You start as yourself, or pick anyone from this season or last.' : 'Pick any player from this season or last to play as.'} Starting ratings come from his real stats${prev.length ? ` (${esc(prevLabel)} for guys who aren't on a team this season)` : ''}.</p>
        <label class="cr-label" for="crPlayer">Play as</label>
        <span class="aces-select-wrap"><select class="aces-select" id="crPlayer">
          ${[...groups].map(([t, ps]) => `<optgroup label="${esc(t)}">${ps.map((p) => `<option value="${esc(p.id)}"${p.id === pick.id ? ' selected' : ''}>${esc(p.name)}${linked && p.id === linked.id ? ' (you)' : ''}</option>`).join('')}</optgroup>`).join('')}
        </select></span>
        <div class="cr-who"><strong>${esc(pick.name)}</strong> <span class="cr-muted">${esc(positionTag(pick.pos))}</span></div>
        ${ratingTiles(pick.ratings)}
        <p class="cr-label">Join a team</p>
        <div class="cr-teams" role="radiogroup" aria-label="Team">
          ${teamKeys().map((k) => `<button type="button" class="cr-team${k === team ? ' is-on' : ''}" role="radio" aria-checked="${k === team}" data-team="${esc(k)}">${swatch(k)}${esc(capWords(k))}</button>`).join('')}
        </div>
        <p class="cr-muted">Your career starts with the Summer season (${CALENDAR[0].games} games), then Fall.</p>
        <button type="button" class="aces-btn is-primary cr-wide" id="crStart">Start career</button>
      </section>`;
    $('crPlayer').addEventListener('change', (e) => {
      pick = C.byId.get(e.target.value) || pick;
      team = teamFor(pick);
      draw();
    });
    $('crSetup').querySelectorAll('[data-team]').forEach((b) => b.addEventListener('click', () => { team = b.dataset.team; draw(); }));
    $('crStart').addEventListener('click', async () => {
      $('crStart').disabled = true;
      C.career = newCareer({ player: pick, team, teamName: capWords(team) });
      C.career.base = plainPlayer(pick);
      C.career.hof = C.hof || [];
      startSeason();
      await save();
      renderHub();
    });
  };
  draw();
  show('crSetup');
}

// ---------------------------------------------------------------------------
// Hub
// ---------------------------------------------------------------------------

function startSeason() {
  const c = C.career;
  c.schedule = makeSchedule(c.team, teamKeys(), stop().games);
  c.record = { w: 0, l: 0, t: 0 };
  c.season = blankLine();
  c.subsUsed = [];   // each player can sub once a season
  c.seenSeason = []; // once-per-season cards can come back
  resetEndedChains(c);
}

const nextIdx = () => C.career.schedule.findIndex((gm) => !gm.res);
const recText = (r) => `${r.w}-${r.l}${r.t ? `-${r.t}` : ''}`;

function renderHub() {
  const c = C.career;
  const st = stop();
  const i = st.kind === 'season' ? nextIdx() : -1;
  const done = st.kind === 'season' && i < 0;
  const gm = i >= 0 ? c.schedule[i] : null;
  const played = c.schedule.filter((x) => x.res);

  let main = '';
  let offEvent = null;
  if (st.kind === 'offseason') {
    offEvent = advanceOffseason();
    save();   // keep the offseason's rolls (who's on the board for this step) if the page is left
    main = offEvent ? '<section class="aces-card cr-card cr-event" id="crEvent"></section>' : offseasonCard(c);
  } else if (c.pregame) {
    main = crunchCard(c);
  } else if (done && !c.playoffs) {
    main = `<section class="aces-card cr-card">
      <p class="cr-kicker">Year ${c.year} · ${esc(st.label)}</p>
      <h2 class="aces-card-title">Regular season over: ${esc(c.teamName)} ${recText(c.record)}</h2>
      <p class="cr-muted">You hit ${avg(c.season)} with ${c.season.d + c.season.t + c.season.hr} extra-base hits. Time for the playoffs: ${fmt().key === 'summer' ? 'every round is a best-of-3 series' : 'double elimination, one game at a time'}.</p>
      <button type="button" class="aces-btn is-primary cr-wide" id="crStartPlayoffs">Start the playoffs</button>
    </section>`;
  } else if (done) {
    main = playoffsCard(c);
  } else {
    main = `<section class="aces-card cr-card cr-next">
      <p class="cr-kicker">${c.game ? 'Game in progress' : 'Next game'}</p>
      <div class="cr-row">
        <h2 class="aces-card-title">${swatch(c.team)}${esc(c.teamName)} ${gm.home ? 'vs' : 'at'} ${swatch(gm.opp)}${esc(capWords(gm.opp))}</h2>
        <button type="button" class="aces-btn is-primary" id="crPlay">${c.game ? 'Resume game' : 'Play game'}</button>
      </div>
    </section>`;
  }

  const pending = !offEvent && c.pending ? CAREER_EVENTS.find((e) => e.id === c.pending.id) : null;
  if (pending) main = '<section class="aces-card cr-card cr-event" id="crEvent"></section>';
  const inPlayoffs = done && c.playoffs && !c.playoffs.champion && !isEliminated(c.playoffs, c.team);
  const canTrain = st.kind === 'season' && (!done || inPlayoffs) && !pending;

  $('crHub').innerHTML = `
    <section class="aces-card cr-card">
      <div class="cr-row">
        <div>
          <h2 class="aces-card-title">${esc(c.playerName)} · ${swatch(c.team)}${esc(c.teamName)}</h2>
          <p class="cr-muted">Year ${c.year} · ${esc(st.label)}${st.kind === 'season' ? (c.playoffs ? ` · Playoffs · ${esc(c.teamName)} ${recText(c.record)}, seed #${seedOf(c.playoffs, c.team)}` : ` · Game ${Math.min(played.length + 1, c.schedule.length)} of ${c.schedule.length} · ${esc(c.teamName)} ${recText(c.record)}`) : ''}${c.titles ? ` · ${c.titles} title${c.titles === 1 ? '' : 's'}` : ''}</p>
        </div>
        <span class="cr-points" title="General points: spend on any rating">${c.points} pts</span>
      </div>
      ${st.kind === 'offseason' && c.off?.aged ? agingNote(c.off.aged) : ''}
      ${c.mascot ? `<div class="cr-mascot-row"><canvas class="cr-mascot" id="crMascotHub" width="80" height="80" aria-label="${esc(MASCOTS[c.mascot]?.name || '')}, the team mascot"></canvas><span><strong>${esc(MASCOTS[c.mascot]?.name || '')}</strong><br><span class="cr-muted cr-small">Team mascot. Dances when you get a hit.</span></span></div>` : ''}
      ${statusChips(c)}
      ${badgeRow(c)}
      ${trainTiles(c)}
      ${skillPool(c)}
      <p class="cr-muted cr-small">Game points (${c.points}) raise any rating. Drill points only raise their own skill and get used first. Each +1 costs more the higher the rating, up to 80.</p>
      ${c.captain ? captainPicker(c) : ''}
    </section>
    ${main}
    ${canTrain ? trainingCard(c) : ''}
    <section class="aces-card cr-card">
      <h3 class="cr-h3">This season</h3>
      ${lineTiles(c.season)}
      <h3 class="cr-h3">Career</h3>
      ${lineTiles(c.career)}
    </section>
    ${played.length ? `<section class="aces-card cr-card">
      <h3 class="cr-h3">Results</h3>
      <ol class="cr-results">${played.slice().reverse().map((x) => {
        const r = x.res.forfeitLoss ? 'L' : x.res.forfeit ? 'W' : x.res.us > x.res.them ? 'W' : x.res.us < x.res.them ? 'L' : 'T';
        const score = x.res.forfeitLoss ? 'Forfeit' : `${x.res.us}-${x.res.them}${x.res.forfeit ? ' (forfeit)' : ''}`;
        return `<li><span>${x.home ? 'vs' : 'at'} ${esc(capWords(x.opp))}</span><span class="${r === 'W' ? 'is-win' : r === 'L' ? 'is-loss' : ''}">${r} ${score}</span><span class="cr-muted">${esc(x.res.line || '')}${x.res.short && x.res.short < 9 ? ` · played with ${x.res.short}` : ''}</span></li>`;
      }).join('')}</ol>
    </section>` : ''}
    <section class="aces-card cr-card">
      <div class="cr-row"><h3 class="cr-h3">Around the league</h3>
        <button type="button" class="aces-btn" id="crBoard">Leaderboard and Hall of Fame</button></div>
      ${(c.hof || []).length ? `<p class="cr-muted cr-small">Your Hall of Fame: ${c.hof.map((h) => esc(h.playerName)).join(', ')}</p>` : ''}
    </section>
    <p class="cr-foot">
      <button type="button" class="aces-btn" id="crRetire">Retire ${esc(c.playerName)}</button>
      <button type="button" class="aces-btn is-ghost" id="crReset">Start over without saving</button>
    </p>`;

  $('crPlay')?.addEventListener('click', () => (c.game ? resumeGame() : c.playoffs ? startPlayoffGame() : startGame(i)));
  $('crStartPlayoffs')?.addEventListener('click', startPlayoffs);
  $('crHub').querySelectorAll('[data-crunch]').forEach((b) => b.addEventListener('click', () => crunchAction(b.dataset.crunch)));
  $('crSimPlayoffs')?.addEventListener('click', async () => { simPlayoffs({ all: true }); await save(); renderHub(); });
  if (c.mascot && $('crMascotHub')) mountMascot($('crMascotHub'), c.mascot, { always: true });
  if (pending) {
    const ev = variantFor(pending, c, {});
    const resume = c.pending.resume;   // a pre-game card: carry on starting that game afterwards
    eventCard($('crEvent'), ev, { ...(c.vars || {}), ...(c.pending.vars || {}) }, {
      kicker: resume ? 'Before the game' : '',
      onDone: () => { c.pending = null; save(); if (resume) preGame({ ...resume, checked: true }); else renderHub(); }
    });
  }
  $('crHub').querySelectorAll('[data-raise]').forEach((b) => b.addEventListener('click', () => raise(b.dataset.raise)));
  $('crHub').querySelectorAll('[data-drill]').forEach((b) => b.addEventListener('click', () => startDrill(b.dataset.drill)));
  $('crBatSpot')?.addEventListener('change', (e) => { c.batSpot = Number(e.target.value) || 0; save(); });
  $('crEndSeason')?.addEventListener('click', endSeason);
  $('crNextSeason')?.addEventListener('click', async () => {
    c.stop = (c.stop + 1) % calLen();
    if (c.stop === 0) c.year += 1;
    c.off = null;
    startSeason();
    await save();
    renderHub();
  });
  if (offEvent) {
    const ev = variantFor(CAREER_EVENTS.find((e) => e.id === offEvent.id), c, offEvent.ctx || {});
    eventCard($('crEvent'), ev, { ...(c.vars || {}), team: c.teamName, ...(offEvent.vars || {}) }, {
      ctx: offEvent.ctx || {},
      kicker: stop().label,
      onDone: () => { c.off.queue.shift(); save(); renderHub(); }
    });
  }
  $('crBoard').addEventListener('click', () => renderBoard());
  $('crRetire').addEventListener('click', async () => {
    if (!await confirmModal(`${c.playerName}'s career goes into your Hall of Fame (stats, titles, awards and badges), and you start a new player.`, { title: `Retire ${c.playerName}?`, confirmLabel: 'Retire him' })) return;
    if (c.game && !await confirmModal('You have a game in progress. It won\'t be finished or counted.', { title: 'Retire mid-game?', confirmLabel: 'Retire anyway' })) return;
    C.hof = [...(c.hof || []), hofEntry(c)];
    C.career = null;
    await saveCareer(C.uid, { playerId: null, hof: C.hof });
    saveBoardNow();
    showToast(`${c.playerName} is in your Hall of Fame.`, 'success');
    renderSetup(C.profile);
  });
  $('crReset').addEventListener('click', async () => {
    if (!await confirmModal('This deletes this career for good: ratings, stats and points. It won\'t go in your Hall of Fame (players you\'ve retired stay there).', { title: 'Start over without saving?', confirmLabel: 'Delete this career' })) return;
    C.hof = c.hof || [];
    C.career = null;
    await saveCareer(C.uid, { playerId: null, hof: C.hof });
    saveBoardNow();
    renderSetup(C.profile);
  });
  show('crHub');
}

async function endSeason() {
  const c = C.career;
  const pl = c.playoffs;
  c.seasons.push({
    year: c.year, label: stop().label, team: c.teamName, record: { ...c.record }, line: { ...c.season },
    playoffs: pl ? { seed: seedOf(pl, c.team), record: playoffRecord(pl, c.team), champion: pl.champion, won: pl.champion === c.team } : null
  });
  c.lastStandings = pl ? pl.standings.map((r) => r.team) : teamKeys();
  c.stop = (c.stop + 1) % calLen();
  c.schedule = [];
  c.playoffs = null;
  // Another year older: every rating slips a little (never below where he started).
  const aged = ageRatings(c);
  c.off = { steps: [...(stop().steps || [])], i: 0, prepared: false, queue: [], redraft: false, declared: false, stripTopPick: null, expansion: null, result: null, aged };
  c.flags = { ...(c.flags || {}), redraftAnnounced: false };
  await save();
  saveBoardNow();
  renderHub();
}

// ---------------------------------------------------------------------------
// Building a game
// ---------------------------------------------------------------------------

/** The career player as he plays now: his pool entry with the career's ratings and team. */
function me() {
  const c = C.career;
  const base = C.byId.get(c.playerId);
  return { ...base, ratings: effectiveRatings(c.ratings, c.temps).ratings, team: c.teamName };
}

function rosterOf(key) {
  const c = C.career;
  const all = (leagueRosters()[key] || []).filter((p) => p.id !== c.playerId);
  // Rookies and other new faces have no real games: they show up about as often as a regular.
  const most = Math.max(1, ...all.map((p) => p.line?.g || 0));
  let ps = all.map((p) => (p.line?.g ? p : { ...p, line: { ...(p.line || {}), g: Math.round(most * 0.75) } }));
  if (key !== c.team) {
    const spd = c.mods?.oppSpeed || 0;   // the under-28 rule: everyone else got slower
    if (spd) ps = ps.map((p) => ({ ...p, ratings: { ...p.ratings, speed: Math.max(20, Math.min(80, p.ratings.speed + spd)) } }));
    return ps;
  }
  // Team vibes lift (or sink) your teammates' hitting a little.
  const v = c.vibes || 0;
  const mates = v ? ps.map((p) => ({
    ...p,
    ratings: Object.fromEntries(Object.entries(p.ratings).map(([k, r]) => [k, VIBES_PER_STEP[k] ? Math.max(20, Math.min(80, r + v * VIBES_PER_STEP[k])) : r]))
  })) : ps;
  return [me(), ...mates];
}

function sideFor(key, { mine = false, late = false, ids: given = null, extra = [] } = {}) {
  const c = C.career;
  const roster = [...rosterOf(key), ...extra];
  // The Sofa Kings never miss a game.
  let ids = given ? [...given] : key === KINGS ? roster.map((p) => p.id) : showUp(roster);
  if (mine && !ids.includes(c.playerId)) ids = [c.playerId, ...ids];
  const ps = ids.map((id) => roster.find((p) => p.id === id)).filter(Boolean);
  // Late (500 unread): he's on the roster but not in the lineup or the field until the 2nd inning.
  const playing = late ? ps.filter((p) => p.id !== c.playerId) : ps;
  const { field } = bestNine(playing, { slots: fieldSlots(playing.length, fmt().key) });
  const bench = playing.length - Object.keys(field).length;
  let lineup = battingOrder(playing);
  if (mine && c.captain && c.batSpot && !late) {
    lineup = lineup.filter((id) => id !== c.playerId);
    lineup.splice(Math.min(c.batSpot - 1, lineup.length), 0, c.playerId);
  }
  return makeTeam({
    name: capWords(key), color: colorOf(key), cpu: !mine, players: ps,
    lineup, field, plan: bench > 0 ? rotationPlan(playing, field) : null
  });
}

function startGame(i) {
  const gm = C.career.schedule[i];
  preGame({ opp: gm.opp, home: gm.home, sched: i, playoff: null });
}

/** Your next playoff game. */
function startPlayoffGame() {
  const c = C.career;
  const nx = nextPlayoffGame(c.playoffs);
  if (!nx || (nx.t1 !== c.team && nx.t2 !== c.team)) { renderHub(); return; }
  preGame({
    opp: nx.t1 === c.team ? nx.t2 : nx.t1,
    home: nx.home === c.team,
    sched: -1,
    playoff: { id: nx.series.id, gi: nx.gameIdx, t1: nx.t1, round: nx.series.round, of: nx.series.games.length }
  });
}

function beginGame({ opp: oppKey, home: atHome, sched, playoff }, { ids = null, sub = null } = {}) {
  const c = C.career;
  const late = !!c.lateNext;
  const mine = sideFor(c.team, { mine: true, late, ids: ids ? [...ids, ...(sub ? [sub.id] : [])] : null, extra: sub ? [sub] : [] });
  const opp = sideFor(oppKey);
  // Revenge game against the super team: +5 power.
  if (c.rival && oppKey === c.rival && mine.roster[c.playerId]) mine.roster[c.playerId].ratings.power = Math.min(80, mine.roster[c.playerId].ratings.power + 5);
  const [away, home] = atHome ? [opp, mine] : [mine, opp];
  const league = fmt().key === 'summer' && C.pool.summerLeague ? C.pool.summerLeague : C.pool.league;
  const g = newGame({ away, home, league: leagueSummary(league), conditions: stop().indoor ? 'perfect' : randomConditions(), park: fmt().park });
  const noMascot = !!c.mascotAway;
  c.mascotAway = false;
  const pitched = !!c.pitchNext && !!mine.roster[c.playerId];
  if (pitched) forcePitcher(mine, c.playerId);
  c.pitchNext = false;
  c.pitchOut = null;
  g.career = {
    noMascot,
    pitched,           // you pitched this one (no-pitcher card)
    mine: atHome ? 1 : 0, sched, playoff, seen: 0,
    short: ids ? ids.length + (sub ? 1 : 0) : 0,   // how many showed, when it was 8 or fewer
    sub: sub ? sub.name : '',
    timing: effectiveRatings(c.ratings, c.temps).timing,   // swing-window steps from boosts
    late,              // joins the lineup in the 2nd inning
    ejected: false,
    evDone: false,     // one in-game card a game
    queue: null        // an in-game card waiting to be shown: { id, vars, ctx }
  };
  c.lateNext = false;
  c.game = g;
  c.ab = null;
  save();
  resumeGame();
}

// ---------------------------------------------------------------------------
// Playing
// ---------------------------------------------------------------------------

const G = () => C.career.game;
const myTurn = (g) => !g.over && !g.career.ejected && g.half === g.career.mine && currentBatter(g).id === C.career.playerId;
const myTeam = (g) => g.teams[g.career.mine];
const mySlot = (g) => Object.entries(myTeam(g).field || {}).find(([, id]) => id === C.career.playerId)?.[0] || '';

/** Maybe queue an in-game card at this trigger. Returns true when one is queued. */
function rollIngame(g, trigger, vars = {}, ctx = {}) {
  if (g.career.evDone || g.career.queue) return false;
  const list = eligibleEvents(CAREER_EVENTS, C.career, { phase: 'ingame', trigger, ...ctx });
  if (!list.length || Math.random() > (EVENT_ODDS.ingame[trigger] || 0)) return false;
  const ev = pickEvent(list);
  g.career.queue = { id: ev.id, vars: { team: C.career.teamName, ...vars, _t: pickText(ev, ctx) }, ctx };
  g.career.evDone = true;
  return true;
}

/** Sim until it's your turn to hit, an in-game card comes up, or the game ends. */
function simToMe(g) {
  let guard = 0;
  while (!g.over && !myTurn(g) && !g.career.queue && guard < 600) {
    guard += 1;
    if (g.career.late && g.inning >= 2) {
      myTeam(g).lineup.push(C.career.playerId);
      g.career.late = false;
      continue;
    }
    const batting = g.half === g.career.mine;
    const slot = batting ? '' : mySlot(g);
    const { play } = autoPA(g);
    if (batting && play.batter !== C.career.playerId) {
      rollIngame(g, 'afterTeammateAtBat', { teammate: myTeam(g).roster[play.batter]?.name || 'A teammate' }, { teammateId: play.batter, kind: play.kind });
    } else if (!batting && slot && play.fielder === slot) {
      rollIngame(g, 'ballHitToYou', {}, { slot });
    }
  }
}

function resumeGame() {
  const g = G();
  show('crGame');
  if (!g.career.queue) simToMe(g);
  if (g.career.queue) return showIngame(g);
  if (g.over) return finishGame();
  if (!C.career.ab && rollIngame(g, 'beforeAtBat')) return showIngame(g);
  C.career.ab = C.career.ab || { balls: COUNT.balls, strikes: COUNT.strikes, pitches: 0 };
  renderAtBat();
}

/** Show the queued in-game card, then carry on with the game. */
function showIngame(g) {
  const q = g.career.queue;
  const ev = variantFor(CAREER_EVENTS.find((e) => e.id === q.id), C.career, q.ctx || {});
  $('crGame').innerHTML = `<section class="aces-card cr-card">${scoreBar(g)}${recentPlays(g)}</section>
    <section class="aces-card cr-card cr-event" id="crEvent"></section>`;
  eventCard($('crEvent'), ev, q.vars, {
    game: g,
    ctx: q.ctx || {},
    onDone: () => { g.career.queue = null; save(); resumeGame(); }
  });
}

/** The teammate who's shown up the least. */
function leastSeenTeammate() {
  const mates = rosterOf(C.career.team).filter((p) => p.id !== C.career.playerId);
  if (!mates.length) return 'A teammate';
  return mates.reduce((a, b) => ((a.line?.g ?? 99) <= (b.line?.g ?? 99) ? a : b)).name;
}

/** A teammate's name (for storylines that start between games). */
function randomTeammate() {
  const mates = C.pool.players.filter((p) => String(p.team).toLowerCase() === C.career.team && p.id !== C.career.playerId);
  return mates.length ? mates[Math.floor(Math.random() * mates.length)].name : 'A teammate';
}

/** Take a player out of a lineup for the rest of the game (ejections). */
function removeFromLineup(g, ti, id) {
  const t = g.teams[ti];
  const i = t.lineup.indexOf(id);
  if (i < 0 || t.lineup.length <= 1) return;
  const at = t.next % t.lineup.length;
  t.lineup.splice(i, 1);
  t.next = (i < at ? at - 1 : at) % t.lineup.length;
}

const halfWord = (g) => `${g.half === 0 ? 'Top' : 'Bottom'} ${g.inning}`;
const basesText = (g) => {
  const on = ['1st', '2nd', '3rd'].filter((_, i) => g.bases[i]);
  return on.length ? `Runner${on.length > 1 ? 's' : ''} on ${on.join(', ')}` : 'Bases empty';
};

function scoreBar(g) {
  const [a, h] = g.teams;
  return `<div class="cr-score">
    <span>${swatch(a.name)}${esc(a.name)} <b>${g.score[0]}</b></span>
    <span>${swatch(h.name)}${esc(h.name)} <b>${g.score[1]}</b></span>
    <span class="cr-muted">${halfWord(g)} · ${g.outs} out${g.outs === 1 ? '' : 's'}</span>
  </div>`;
}

function recentPlays(g) {
  const from = g.career.seen || 0;
  const plays = g.log.slice(from);
  g.career.seen = g.log.length;
  if (!plays.length) return '';
  return `<ol class="cr-log">${plays.slice(-8).map((e) => `<li><span class="cr-muted">${e.half === 0 ? 'T' : 'B'}${e.inning}</span> ${esc(e.text)}</li>`).join('')}</ol>`;
}

// Pitch picture: release point to the plate, in SVG units.
const REL = { x: 36, y: 112 };
const PLATE = { x: 286, y: 128 };
const LAND = { plate: { x: 286, y: 128 }, short: { x: 256, y: 128 }, long: { x: 314, y: 128 }, wide: { x: 286, y: 146 }, flat: { x: 284, y: 128 }, illegal: { x: 288, y: 128 } };
// Arc height (the curve's control point): flat barely rises, illegal goes way up and out of view.
const ARC_Y = { flat: 62, illegal: -320 };
const UMP_IMG = 'assets/sim/umpire-sm.png';

function renderAtBat(message = '') {
  const g = G();
  const c = C.career;
  const pitcher = currentPitcher(g);
  const half = swingWindowMs(currentBatter(g).ratings.contact, { mood: c.mood, timing: g.career.timing || 0 });
  const span = TIMING.flightMs * (1 - TIMING.swingFrom) + TIMING.graceMs;
  const pct = (ms) => ((ms - TIMING.flightMs * TIMING.swingFrom) / span) * 100;
  const winL = pct(TIMING.flightMs - half);
  const winW = pct(TIMING.flightMs + half) - winL;
  const barW = winW * TIMING.barrel;
  const box = g.teams[g.career.mine].box[c.playerId];

  // The at-bat card sits right under the score so the pitch is always in the same
  // spot; what happened since your last at-bat goes below it.
  const plays = recentPlays(g);
  $('crGame').innerHTML = `
    <section class="aces-card cr-card cr-scorecard">
      ${scoreBar(g)}
    </section>
    <section class="aces-card cr-card cr-ab">
      ${c.mascot && !g.career.noMascot ? '<canvas class="cr-mascot is-dugout" id="crMascot" width="80" height="80" aria-hidden="true"></canvas>' : ''}
      <div class="cr-row">
        <div><strong>${esc(c.playerName)}</strong> <span class="cr-muted">vs ${esc(pitcher.name)}</span></div>
        <span class="cr-count" aria-live="polite">${c.ab.balls}-${c.ab.strikes}</span>
      </div>
      <p class="cr-muted cr-small">${basesText(g)} · Today: ${esc(todayLine(box) || '0 for 0')}</p>
      <div class="cr-pitch-wrap"><div class="cr-ump" id="crUmp" hidden aria-live="polite"><img src="${UMP_IMG}" alt="The ump"><span class="cr-ump-say" id="crUmpSay"></span></div><svg class="cr-pitch" id="crPitch" viewBox="0 0 330 160" role="img" aria-label="The pitch">
        <rect x="270" y="122" width="32" height="12" rx="2" class="cr-mat"/>
        <circle id="crShadow" cx="0" cy="0" r="6" class="cr-shadow" visibility="hidden"/>
        <circle id="crBall" cx="${REL.x}" cy="${REL.y}" r="6" class="cr-ball"/>
        <text x="286" y="154" text-anchor="middle" class="cr-svgtext">plate</text>
      </svg></div>
      <div class="cr-meter" aria-hidden="true">
        <div class="cr-win" style="left:${winL}%;width:${winW}%"></div>
        <div class="cr-barrel" style="left:${winL + (winW - barW) / 2}%;width:${barW}%"></div>
        <div class="cr-needle" id="crNeedle" style="left:0%"></div>
      </div>
      <div class="cr-row cr-small cr-muted"><span>Early</span><span>Barrel</span><span>Late</span></div>
      <p class="cr-msg" id="crMsg" aria-live="polite">${esc(message || 'Watch it in. Swing when it gets to the plate, or let a bad pitch go.')}</p>
      <button type="button" class="aces-btn is-primary cr-swing" id="crSwing">Pitch</button>
      <div class="cr-row cr-small">
        <button type="button" class="aces-btn is-ghost" id="crSimAB">Sim this at-bat</button>
        <button type="button" class="aces-btn is-ghost" id="crLeave">Save and leave</button>
      </div>
    </section>
    ${plays ? `<section class="aces-card cr-card"><h3 class="cr-h3">Since your last at-bat</h3>${plays}</section>` : ''}`;

  C.mascot = c.mascot && $('crMascot') ? mountMascot($('crMascot'), c.mascot) : null;
  $('crSwing').addEventListener('click', onSwingButton);
  // Tapping the picture only swings at a pitch already in the air; starting a pitch takes the
  // button, so a swipe to scroll can't throw one by accident.
  $('crPitch').addEventListener('pointerdown', (e) => { if (C.pitch?.live) { e.preventDefault(); swing(); } });
  $('crSimAB').addEventListener('click', () => { stopPitch(); finishPA(null); });
  $('crLeave').addEventListener('click', async () => { stopPitch(); C.career.ab = null; await save(); renderHub(); });
}

function onSwingButton() {
  if (C.pitch?.live) return swing();
  if (C.pitch?.wait) return;
  startPitch();
}

function startPitch() {
  const g = G();
  const pitcher = currentPitcher(g);
  const p = rollPitch(pitcher.ratings.pitch);
  const to = LAND[p.land];
  // fx/fy: where the shadow first looks like it's headed; it slides to the real spot and sharpens as the ball drops.
  const fx = (Math.random() - 0.5) * 44;
  const fy = (Math.random() - 0.5) * 18;
  C.pitch = { ...p, to, fx, fy, live: true, wait: false, t0: performance.now(), raf: 0 };
  $('crSwing').textContent = 'Swing';
  $('crMsg').textContent = '';
  $('crShadow').setAttribute('visibility', 'hidden');
  const frame = (now) => {
    const pc = C.pitch;
    if (!pc?.live) return;
    const ms = now - pc.t0;
    drawPitch(ms);
    if (ms > TIMING.flightMs + TIMING.graceMs) return take();
    pc.raf = requestAnimationFrame(frame);
  };
  C.pitch.raf = requestAnimationFrame(frame);
}

function stopPitch() {
  if (C.pitch?.raf) cancelAnimationFrame(C.pitch.raf);
  C.pitch = null;
}

function drawPitch(ms) {
  const pc = C.pitch;
  const t = ms / TIMING.flightMs;
  const ball = $('crBall');
  if (!ball) return;
  let x;
  let y;
  if (t <= 1) {
    const cx = (REL.x + pc.to.x) / 2;
    const cy = ARC_Y[pc.land] ?? -70;
    x = (1 - t) ** 2 * REL.x + 2 * (1 - t) * t * cx + t * t * pc.to.x;
    y = (1 - t) ** 2 * REL.y + 2 * (1 - t) * t * cy + t * t * pc.to.y;
  } else {
    x = pc.to.x + (t - 1) * 120;
    y = pc.to.y + (t - 1) * 30;
  }
  ball.setAttribute('cx', x.toFixed(1));
  ball.setAttribute('cy', y.toFixed(1));
  if (t > 0.45) {
    // Fuzzy at first, sharp by the time it's almost there: close pitches stay a judgment call.
    const u = Math.max(0, Math.min(1, (0.92 - t) / 0.47));   // 1 = fuzzy, 0 = sharp
    const sh = $('crShadow');
    sh.setAttribute('cx', (pc.to.x + pc.fx * u).toFixed(1));
    sh.setAttribute('cy', (pc.to.y + pc.fy * u).toFixed(1));
    sh.setAttribute('r', (6 + 16 * u).toFixed(1));
    sh.style.opacity = (0.3 - 0.22 * u).toFixed(2);
    sh.setAttribute('visibility', 'visible');
  }
  const span = TIMING.flightMs * (1 - TIMING.swingFrom) + TIMING.graceMs;
  const pct = Math.max(0, Math.min(100, ((ms - TIMING.flightMs * TIMING.swingFrom) / span) * 100));
  const needle = $('crNeedle');
  if (needle) needle.style.left = `${pct}%`;
}

/** The ump pops up and yells the call (flat or illegal pitches). */
function showUmp(land) {
  const el = $('crUmp');
  if (!el) return;
  const img = el.querySelector('img');
  img.onerror = () => { img.hidden = true; };   // no picture: the call still shows
  $('crUmpSay').textContent = UMP_CALLS[land] || 'BALL!';
  el.hidden = false;
  el.classList.remove('is-on');
  void el.offsetWidth;   // restart the pop animation
  el.classList.add('is-on');
  clearTimeout(showUmp.t);
  showUmp.t = setTimeout(() => { el.hidden = true; el.classList.remove('is-on'); }, 1700);
}

function landWord(land) {
  return { short: 'short of the mat', long: 'past the mat', wide: 'off the side of the mat', plate: 'on the mat', flat: 'flat, no arc at all', illegal: 'way over the height limit' }[land];
}

function swing() {
  const pc = C.pitch;
  const ms = performance.now() - pc.t0;
  pc.live = false;
  cancelAnimationFrame(pc.raf);
  if (ms < TIMING.flightMs * TIMING.swingFrom) return callPitch('strike', 'Way out in front. Swing and a miss.');
  const g0 = G();
  const half = swingWindowMs(currentBatter(g0).ratings.contact, { mood: C.career.mood, timing: g0.career.timing || 0 });
  const res = judgeSwing(ms - TIMING.flightMs, half);
  if (res.kind === 'whiff') return callPitch('strike', `Swing and a miss, ${res.when}.`);
  if (res.kind === 'foul') return callPitch('foul', `Fouled it off, a little ${res.when}.`);
  const g = G();
  const base = paOdds(g, currentBatter(g), currentPitcher(g));
  const odds = contactOdds(base, res.q, { onBall: !pc.strike });
  const how = res.barrel ? 'Barreled it!' : `Put it in play, a touch ${res.when}.`;
  finishPA(odds, how);
}

function take() {
  const pc = C.pitch;
  pc.live = false;
  if (pc.strike) callPitch('strike', 'Right on the mat. Called strike.');
  else {
    if (UMP_CALLS[pc.land]) showUmp(pc.land);
    callPitch('ball', `Ball, ${landWord(pc.land)}.`);
  }
}

function callPitch(call, text) {
  const c = C.career;
  const next = nextCount(c.ab, call);
  c.ab = { ...c.ab, balls: next.balls, strikes: next.strikes, pitches: (c.ab.pitches || 0) + 1 };
  if (next.done === 'BB') return finishPA(WALK_ODDS, `${text} That's ball four.`);
  if (next.done === 'K') return finishPA(STRIKEOUT_ODDS, call === 'foul' ? `${text} Foul with two strikes, you're out.` : text);
  $('crMsg').textContent = text;
  document.querySelector('.cr-count').textContent = `${next.balls}-${next.strikes}`;
  C.pitch = { wait: true };
  $('crSwing').textContent = 'Next pitch';
  setTimeout(() => {
    if (C.pitch?.wait) { C.pitch = null; }
  }, 500);
}

/** Resolve the plate appearance (odds null = let the engine roll it) and show what happened. */
function finishPA(odds, lead = '') {
  stopPitch();
  const g = G();
  const play = planPA(g, odds ? { odds } : {});
  commitPA(g, play);
  const entry = g.log[g.log.length - 1];
  g.career.seen = g.log.length;
  C.career.ab = null;
  if (play.kind === 'K' && !g.over) rollIngame(g, 'afterYourStrikeout', {}, { kind: 'K' });
  if (['1B', '2B', '3B', 'HR', 'E'].includes(play.kind)) C.mascot?.dance(play.kind === 'HR' ? 5000 : 3400);   // E: a misplay, scored a hit
  save();
  $('crMsg').innerHTML = `${lead ? `${esc(lead)} ` : ''}<strong>${esc(entry?.text || '')}</strong>`;
  const btn = $('crSwing');
  btn.textContent = g.over ? 'Final' : 'Continue';
  btn.replaceWith(btn.cloneNode(true));
  $('crSwing').addEventListener('click', () => resumeGame());
  $('crSimAB').hidden = true;
  document.querySelector('.cr-count').textContent = '';
  $('crPitch').replaceWith($('crPitch').cloneNode(true));
}

function finishGame() {
  const c = C.career;
  const g = G();
  const mi = g.career.mine;
  const us = g.score[mi];
  const them = g.score[1 - mi];
  const sat = !!g.career.sat;
  const satWith = sat ? injuryOf(c.injury).name.toLowerCase() : '';
  const box = (!sat && g.teams[mi].box[c.playerId]) || blankLine();
  const won = us > them;
  let pts = sat ? 0 : gamePoints(box, won);
  const po = g.career.playoff;
  let poNote = '';
  if (po) {
    // Playoff game: into the bracket (a tie is replayed), then the rest of the bracket sims up to your next game.
    const pl = c.playoffs;
    const r = recordPlayoffGame(pl, po.id, po.gi, po.t1 === c.team ? us : them, po.t1 === c.team ? them : us);
    if (r.tie) poNote = 'A tie after extras doesn\'t count in the playoffs. This game will be replayed.';
    else {
      simPlayoffs();
      if (pl.champion === c.team) {
        pts += 5;
        c.titles = (c.titles || 0) + 1;
        poNote = `${c.teamName} are the ${stop().label} champions! (+5 points)`;
      } else if (isEliminated(pl, c.team)) poNote = `${c.teamName} ${pl.type === 'double' ? 'take their second loss and are out' : 'are knocked out'} of the playoffs.`;
      else poNote = seriesNote(pl, po.id);
    }
  } else {
    const gm = c.schedule[g.career.sched];
    gm.res = { us, them, line: sat ? `Sat out (${satWith})` : todayLine(box), how: g.result?.how || '', short: g.career.short || 0 };
    if (us > them) c.record.w += 1; else if (us < them) c.record.l += 1; else c.record.t += 1;
  }
  if (g.career.short && g.career.short < 9 && won) {
    const up = vibesChange(c, 1);
    c.vibes = Math.min(2, (c.vibes || 0) + up);
    c.vibesClock = 0;
    poNote = [poNote, `Won with only ${g.career.short}${g.career.sub ? ` (and ${g.career.sub} subbing)` : ''}. Team vibes +${up}.`].filter(Boolean).join(' ');
  }
  if (!sat) {
    c.season = addLine(c.season, box);
    c.career = addLine(c.career, box);
  }
  c.points += pts;
  if (sat) { c.sitNext = false; c.injury = null; }
  afterGame(c);   // boosts tick down, mood drifts back, training session ready
  if (!c.sitNext && !c.temps.some((t) => t.injury)) c.injury = null;   // healed
  const earned = sat ? [] : awardBadges({
    box, won, short: g.career.short || 0, dome: !!stop().indoor,
    pitchedRuns: g.career.pitched ? g.teams[mi].pit.r : null
  });
  const playedN = c.schedule.filter((x) => x.res).length;
  const lateSeason = !po && c.schedule.length > 0 && playedN >= c.schedule.length * 0.75 && playedN < c.schedule.length;
  const between = eligibleEvents(CAREER_EVENTS, c, { phase: 'between', lateSeason });
  const story = between.filter((e) => e.chain);
  let ev = null;
  // A nagging injury comes first (not while already hurt or sitting).
  const hurt = !sat && !c.injury && !c.sitNext && Math.random() < INJURY_ODDS;
  if (hurt) {
    const inj = INJURIES[Math.floor(Math.random() * INJURIES.length)];
    c.injury = inj.key;
    c.pending = { id: 'nagging-injury', vars: { team: c.teamName, injury: inj.name, felt: inj.felt, injuryKey: inj.key } };
  } else if (story.length && Math.random() < CHAIN_ODDS) ev = pickEvent(story);
  else if (Math.random() < EVENT_ODDS.between) ev = pickEvent(between.filter((e) => !e.chain));
  if (ev) {
    const mate = ev.chain ? (c.vars?.[`${ev.chain}Mate`] || randomTeammate())
      : ev.teammatePick === 'leastGames' ? leastSeenTeammate() : randomTeammate();
    const others = teamKeys().filter((k) => k !== c.team);
    const other = others.length ? capWords(others[Math.floor(Math.random() * others.length)]) : 'Silver';
    c.pending = { id: ev.id, vars: { team: c.teamName, _t: pickText(ev), teammate: mate, other, ...(c.mascot ? { mascot: MASCOTS[c.mascot]?.name } : {}) } };
  }
  c.game = null;
  c.ab = null;
  save();
  saveBoardNow();

  const recap = recentPlays(g);
  $('crGame').innerHTML = `
    <section class="aces-card cr-card">
      <p class="cr-kicker">${po ? `Playoffs · ${esc(po.round)}${po.of > 1 ? `, game ${po.gi + 1}` : ''} · ` : ''}Final${g.result?.how ? ` · ${esc(g.result.how)}` : ''}</p>
      <h2 class="aces-card-title">${esc(g.teams[0].name)} ${g.score[0]}, ${esc(g.teams[1].name)} ${g.score[1]} · ${won ? 'Win' : us < them ? 'Loss' : 'Tie'}</h2>
      <p class="cr-muted">${sat ? `You sat this one out with the ${esc(satWith)}. It doesn't count in your stats.` : `Your line: ${esc(todayLine(box) || '0 for 0')}`}</p>
      ${earned.length ? `<p class="cr-note">Badge${earned.length > 1 ? 's' : ''} earned: ${earned.map((b) => esc(b.name)).join(', ')}</p>` : ''}
      <div class="cr-tiles is-two">
        <div class="cr-tile"><b>+${pts}</b><span>Points earned</span></div>
        <div class="cr-tile"><b>${po ? (({ w, l }) => `${w}-${l}`)(playoffRecord(c.playoffs, c.team)) : recText(c.record)}</b><span>${esc(c.teamName)}${po ? ' in the playoffs' : ''}</span></div>
      </div>
      ${poNote ? `<p class="cr-note">${esc(poNote)}</p>` : ''}
      ${g.career.pitched ? (({ outs, r, h, bb }) => `<p class="cr-note">On the mound: ${Math.floor(outs / 3)}${outs % 3 ? `.${outs % 3}` : ''} innings, ${r} run${r === 1 ? '' : 's'}, ${h} hit${h === 1 ? '' : 's'}, ${bb} walk${bb === 1 ? '' : 's'}.</p>`)(g.teams[mi].pit) : ''}
      ${g.career.ejected ? '<p class="cr-muted">You watched the rest from the parking lot.</p>' : ''}
      ${recap}
      ${c.pending ? '<p class="cr-note">Something happened after the game...</p>' : ''}
      <button type="button" class="aces-btn is-primary cr-wide" id="crBack">${c.pending ? 'See what happened' : 'Back to career'}</button>
    </section>`;
  $('crBack').addEventListener('click', renderHub);
  show('crGame');
}

// ---------------------------------------------------------------------------
// Attendance: the roster crunch
// ---------------------------------------------------------------------------
// Fall: 8 plays (the other team lends a courtesy catcher); with 7 it's a sub or
// a forfeit (or try to move it). Summer: 8 is the minimum (three outfielders
// and a borrowed catcher), no subs. Captains make the calls; anyone can blow up
// the group chat. Team vibes help guys show up; your mood helps get a game moved.

const CRUNCH = Object.freeze({
  bail: 0.25,          // chance someone bails at the last minute (0.07 less per step of good vibes)
  callIn: 0.6,         // a guy you call in when you're short says yes (0.1 more per step of vibes)
  begBase: 0.35,       // group chat: chance someone comes after all
  moveBase: 0.45,      // the other captain agrees to move it
  subAtField: 0.85,    // a sub who's already at the field says yes
  subAway: 0.45,       // one who'd have to drive over
  floor: 0.5,          // the least likely guy still shows half the time (part-timers, late adds)
  guilt: 0.15          // the game after a forfeit: everyone a bit likelier to show, and nobody bails
});

/** Who shows up tonight (you always do). Good vibes help; then maybe a last-minute bail or two.
 *  guilt: the game after a forfeit, nobody wants to be the reason it happens twice. */
function rollAttendance(guilt = false) {
  const c = C.career;
  const roster = rosterOf(c.team);
  const v = c.vibes || 0;
  const most = Math.max(1, ...roster.map((p) => p.line?.g || 0));
  const bump = guilt ? CRUNCH.guilt : 0;
  const chance = (p) => Math.min(0.97, Math.max(0.15, Math.min(0.95, Math.max(CRUNCH.floor, (p.line?.g || 0) / most)) + 0.04 * v + bump));
  const here = new Set(roster.filter((p) => p.id === c.playerId || Math.random() < chance(p)).map((p) => p.id));
  if (c.pitchNext && c.pitchOut) here.delete(c.pitchOut);   // stuck at work (no-pitcher card)
  const away = new Set(c.pitchNext && c.pitchOut ? [c.pitchOut] : []);
  const rest = roster.filter((p) => !here.has(p.id) && !away.has(p.id)).sort((a, b) => chance(b) - chance(a));
  // Short? Call guys in, likeliest first; not everyone picks up.
  const pCall = Math.min(0.9, Math.max(0.3, CRUNCH.callIn + 0.1 * v + bump));
  while (here.size < Math.min(8, roster.length) && rest.length) { const p = rest.shift(); if (Math.random() < pCall) here.add(p.id); }
  const pBail = Math.min(0.4, Math.max(0.05, CRUNCH.bail - 0.07 * v));
  let bails = !guilt && Math.random() < pBail ? (Math.random() < pBail / 2 ? 2 : 1) : 0;
  const others = [...here].filter((id) => id !== c.playerId);
  while (bails > 0 && others.length) { here.delete(others.splice(Math.floor(Math.random() * others.length), 1)[0]); bails -= 1; }
  return roster.filter((p) => here.has(p.id)).map((p) => p.id);
}

/** Injured: the game is played (simmed) without you, and doesn't go in your stats. */
function sitOutGame({ opp: oppKey, home: atHome, sched, playoff }) {
  const c = C.career;
  const roster = rosterOf(c.team);
  const ids = showUp(roster.filter((p) => p.id !== c.playerId));
  const mine = sideFor(c.team, { ids });
  const opp = sideFor(oppKey);
  const [away, home] = atHome ? [opp, mine] : [mine, opp];
  const league = fmt().key === 'summer' && C.pool.summerLeague ? C.pool.summerLeague : C.pool.league;
  const g = newGame({ away, home, league: leagueSummary(league), conditions: stop().indoor ? 'perfect' : randomConditions(), park: fmt().park });
  simToEnd(g);
  g.career = { mine: atHome ? 1 : 0, sched, playoff, seen: Math.max(0, g.log.length - 8), sat: true, short: 0, sub: '', pitched: false, ejected: false, noMascot: true };
  c.game = g;
  c.ab = null;
  finishGame();
}

/** Your team's regular pitcher (not you): the best natural pitcher on the roster. */
function regularPitcher() {
  const c = C.career;
  const ps = rosterOf(c.team).filter((p) => p.id !== c.playerId && isPitcher(p.pos));
  return ps.length ? ps.reduce((a, b) => ((b.ratings.pitch || 0) > (a.ratings.pitch || 0) ? b : a)) : null;
}

/** Put the career player on the mound for the whole game; whoever was pitching sits or takes his spot. */
function forcePitcher(team, id) {
  for (const f of [team.field, ...(team.plan || [])]) {
    if (!f) continue;
    const old = f.P;
    const mine = Object.keys(f).find((k) => f[k] === id);
    f.P = id;
    if (mine && mine !== 'P') {
      if (old && old !== id) f[mine] = old;
      else delete f[mine];
    }
  }
}

/** Check attendance before a game: 9+ just plays; 8 or fewer brings up the crunch. */
function preGame(spec) {
  const c = C.career;
  if (c.sitNext) { sitOutGame(spec); return; }
  // Captains: once in a while something goes wrong before first pitch (the no-pitcher card).
  if (!spec.checked && c.captain && Math.random() < 0.08) {
    const reg = regularPitcher();
    const list = reg ? eligibleEvents(CAREER_EVENTS, c, { phase: 'pregame' }) : [];
    if (list.length) {
      const ev = pickEvent(list);
      c.pending = { id: ev.id, vars: { team: c.teamName, pitcher: reg.name, pitcherId: reg.id }, resume: spec };
      save();
      renderHub();
      return;
    }
  }
  const guilt = !!c.guiltNext;
  c.guiltNext = false;
  const ids = rollAttendance(guilt);
  if (ids.length >= 9) {
    if (guilt) showToast('After last game\'s forfeit, everybody showed up. Nobody wanted to be the reason it happened twice.', 'info');
    beginGame(spec, { ids });
    return;
  }
  c.pregame = { spec, ids, begged: false, moveTried: false, subTried: [], sub: null, candidates: null,
    log: guilt ? ['Even after last game\'s forfeit. Unbelievable.'] : [] };
  save();
  renderHub();
}

const captainName = () => {
  const c = C.career;
  c.captains ??= {};
  if (!c.captains[c.team]) {
    const mates = rosterOf(c.team).filter((p) => p.id !== c.playerId);
    c.captains[c.team] = mates.length ? mates[Math.floor(Math.random() * mates.length)].name : 'Your captain';
  }
  return c.captains[c.team];
};

/** Three possible subs from other teams (each can sub once a season); some are already at the field. */
function subCandidates() {
  const c = C.career;
  const pg = c.pregame;
  if (pg.candidates) return pg.candidates;
  const used = new Set(c.subsUsed || []);
  const pool = Object.entries(leagueRosters()).filter(([k]) => k !== c.team)
    .flatMap(([k, ps]) => ps.map((p) => ({ id: p.id, name: p.name, team: k, ovr: p.ovr || 50 })))
    .filter((p) => !used.has(p.id));
  const out = [];
  while (out.length < 3 && pool.length) {
    const p = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
    out.push({ ...p, atField: Math.random() < 0.5 });
  }
  pg.candidates = out;
  return out;
}

function crunchCard(c) {
  const pg = c.pregame;
  const n = pg.ids.length + (pg.sub ? 1 : 0);
  const fall = fmt().key === 'fall';
  const cap = c.captain;
  const canPlay = n >= 8;
  let text;
  if (canPlay) {
    text = fall
      ? `You can play with ${n}: the other team lends a courtesy catcher who can't make plays.`
      : `You can play with ${n}: three outfielders and a borrowed catcher. Expect a slugfest.`;
  } else if (fall && n === 7) {
    text = 'Seven isn\'t enough. It\'s a sub or a forfeit, unless the other captain will move the game.';
  } else {
    text = `${n} isn't enough to play${fall ? '' : ', and there are no subs in summer'}. ${cap ? 'Move it, beg, or forfeit.' : `${captainName()} is scrambling.`}`;
  }
  const btn = (act, label, primary = false) => `<button type="button" class="aces-btn${primary ? ' is-primary' : ''}" data-crunch="${esc(act)}">${esc(label)}</button>`;
  const buttons = [];
  if (canPlay) buttons.push(btn('play', `Play with ${n}`, true));
  if (!pg.begged) buttons.push(btn('beg', 'Blow up the group chat'));
  if (!canPlay && cap) {
    if (fall && n === 7 && !pg.sub) {
      for (const s of subCandidates().filter((x) => !pg.subTried.includes(x.id))) {
        buttons.push(btn(`sub:${s.id}`, `Ask ${s.name} (${capWords(s.team)}, ${s.atField ? 'already at the field' : 'would have to drive over'}) to sub`));
      }
    }
    if (!pg.spec.playoff && !pg.moveTried) buttons.push(btn('move', 'Ask the other captain to move the game'));
    buttons.push(btn('forfeit', 'Forfeit'));
  }
  if (!canPlay && !cap) buttons.push(btn('captain', `Let ${captainName()} handle it`));
  return `<section class="aces-card cr-card cr-event">
    <p class="cr-kicker">${cap ? 'Captain\'s problem' : 'Roster crunch'}</p>
    <h2 class="aces-card-title">Only ${n} ${canPlay ? 'tonight' : 'showed up'}</h2>
    <p>${esc(text)}</p>
    ${pg.log.map((l) => `<p class="cr-note">${esc(l)}</p>`).join('')}
    <div class="cr-choices">${buttons.join('')}</div>
  </section>`;
}

async function crunchAction(act) {
  const c = C.career;
  const pg = c.pregame;
  if (!pg) return;
  const subPlayer = (id) => {
    for (const ps of Object.values(leagueRosters())) {
      const p = ps.find((x) => x.id === id);
      if (p) return { ...p, team: c.teamName, line: { ...(p.line || {}), g: 99 } };
    }
    return null;
  };
  if (act === 'play') {
    const sub = pg.sub ? subPlayer(pg.sub) : null;
    const spec = pg.spec;
    const ids = pg.ids;
    c.pregame = null;
    beginGame(spec, { ids, sub });
    return;
  }
  if (act === 'beg') {
    pg.begged = true;
    const p = Math.min(0.8, Math.max(0.1, CRUNCH.begBase + 0.12 * (c.vibes || 0)));
    const missing = rosterOf(c.team).filter((x) => !pg.ids.includes(x.id));
    if (missing.length && Math.random() < p) {
      const who = missing[Math.floor(Math.random() * missing.length)];
      pg.ids.push(who.id);
      pg.log.push(`${who.name}: "ugh fine, leaving now." That's one more.`);
    } else {
      c.mood = Math.max(-2, (c.mood || 0) - 1);
      pg.log.push('Three thumbs-up reactions and nobody coming. Mood -1.');
    }
  } else if (act.startsWith('sub:')) {
    const id = act.slice(4);
    const cand = subCandidates().find((x) => x.id === id);
    pg.subTried.push(id);
    if (cand && Math.random() < (cand.atField ? CRUNCH.subAtField : CRUNCH.subAway)) {
      pg.sub = id;
      c.subsUsed = [...(c.subsUsed || []), id];
      pg.log.push(`${cand.name} is in. That's his one sub for the season.`);
    } else if (cand) pg.log.push(`${cand.name} can't make it.`);
  } else if (act === 'move') {
    pg.moveTried = true;
    const p = Math.min(0.8, Math.max(0.15, CRUNCH.moveBase + 0.1 * (c.mood || 0)));
    if (Math.random() < p) { moveGame(); return; }
    pg.log.push('The other captain says no. They have their guys.');
  } else if (act === 'forfeit') {
    forfeitGame();
    return;
  } else if (act === 'captain') {
    // The captain's call: a sub if he can get one, else try to move it, else forfeit.
    const fall = fmt().key === 'fall';
    if (fall && pg.ids.length === 7) {
      const cand = subCandidates().sort((a, b) => Number(b.atField) - Number(a.atField))[0];
      if (cand && Math.random() < (cand.atField ? CRUNCH.subAtField : CRUNCH.subAway)) {
        pg.sub = cand.id;
        c.subsUsed = [...(c.subsUsed || []), cand.id];
        pg.log.push(`${captainName()} gets ${cand.name} to sub. Game on.`);
        await save();
        renderHub();
        return;
      }
    }
    if (!pg.spec.playoff && Math.random() < CRUNCH.moveBase) { pg.log.push(`${captainName()} gets the game moved.`); moveGame(); return; }
    forfeitGame(`${captainName()} calls it. Forfeit.`);
    return;
  }
  await save();
  renderHub();
}

/** The game moves to the end of the schedule. */
async function moveGame() {
  const c = C.career;
  const i = c.pregame.spec.sched;
  const [gm] = c.schedule.splice(i, 1);
  c.schedule.push(gm);
  c.pregame = null;
  showToast(`Game moved: ${gm.home ? 'vs' : 'at'} ${capWords(gm.opp)} is now the last game of the season.`, 'info');
  await save();
  renderHub();
}

/** Forfeit: a loss, and it stings the whole team. */
async function forfeitGame(lead = '') {
  const c = C.career;
  const { spec } = c.pregame;
  c.pregame = null;
  const down = vibesChange(c, 1);
  c.vibes = Math.max(-2, (c.vibes || 0) - down);
  c.vibesClock = 0;
  c.mood = Math.max(-2, (c.mood || 0) - 1);
  c.guiltNext = true;   // next game, guys feel bad and show up
  if (spec.playoff) {
    const pl = c.playoffs;
    const meFirst = spec.playoff.t1 === c.team;
    recordPlayoffGame(pl, spec.playoff.id, spec.playoff.gi, meFirst ? 0 : 7, meFirst ? 7 : 0);
    simPlayoffs();
  } else {
    const gm = c.schedule[spec.sched];
    gm.res = { us: 0, them: 7, line: 'Forfeit', forfeitLoss: true };
    c.record.l += 1;
  }
  afterGame(c);
  showToast(`${lead ? `${lead} ` : ''}Forfeit loss. Team vibes -${down}, mood -1.`, 'info');
  await save();
  renderHub();
}

// ---------------------------------------------------------------------------
// Playoffs
// ---------------------------------------------------------------------------

/** A team's strength for simming the other teams' seasons: average overall of its best nine. */
function teamStrength(key) {
  const ps = rosterOf(key).map((p) => p.ovr || 50).sort((a, b) => b - a).slice(0, 9);
  return ps.length ? ps.reduce((s, v) => s + v, 0) / ps.length : 45;
}

async function startPlayoffs() {
  const c = C.career;
  const keys = teamKeys();
  const strength = Object.fromEntries(keys.map((k) => [k, teamStrength(k)]));
  const standings = leagueStandings({ mine: c.team, myRecord: c.record, strength, games: c.schedule.length });
  const seeds = standings.map((r) => r.team);
  // Fall: the league's 11-team double elimination. Summer: best of 3 every round.
  const double = stop().key === 'fall' && seeds.length === 11;
  const data = double
    ? generateDouble()
    : generateBracket({ teams: seeds.length, bestOf: Object.fromEntries(ROUND_KEYS.map((k) => [k, fmt().key === 'summer' ? 3 : 1])) });
  c.playoffs = { type: double ? 'double' : 'series', data, seeds, standings, log: [], champion: null };
  simPlayoffs();
  await save();
  renderHub();
}

/** Score one game between two computer teams (replayed until someone wins). */
function simCpuGame(nx) {
  const league = fmt().key === 'summer' && C.pool.summerLeague ? C.pool.summerLeague : C.pool.league;
  for (let tries = 0; tries < 5; tries += 1) {
    const t1Home = nx.home === nx.t1;
    const a = sideFor(t1Home ? nx.t2 : nx.t1);
    const h = sideFor(t1Home ? nx.t1 : nx.t2);
    const g = newGame({ away: a, home: h, league: leagueSummary(league), conditions: randomConditions(), park: fmt().park });
    simToEnd(g);
    const s1 = t1Home ? g.score[1] : g.score[0];
    const s2 = t1Home ? g.score[0] : g.score[1];
    if (s1 !== s2) return [s1, s2];
  }
  return nx.home === nx.t1 ? [1, 0] : [0, 1];
}

/** Play out computer games until it's your team's turn (or, with all, to the end). */
function simPlayoffs({ all = false } = {}) {
  const c = C.career;
  const pl = c.playoffs;
  for (let guard = 0; guard < 120; guard += 1) {
    const nx = nextPlayoffGame(pl);
    if (!nx) break;
    if (!all && (nx.t1 === c.team || nx.t2 === c.team)) break;
    if (nx.t1 === c.team || nx.t2 === c.team) {
      // Only reached with all: your team plays too (simmed). Keep it out of your stats.
      const [s1, s2] = simCpuGame(nx);
      recordPlayoffGame(pl, nx.series.id, nx.gameIdx, s1, s2);
      continue;
    }
    const [s1, s2] = simCpuGame(nx);
    recordPlayoffGame(pl, nx.series.id, nx.gameIdx, s1, s2);
  }
}

function seriesNote(pl, id) {
  const e = [...pl.log].reverse().find((x) => x.id === id);
  const s = [pl.data.round1, pl.data.quarterfinals, pl.data.semifinals, pl.data.finals, pl.data.winners, pl.data.losers, pl.data.championship].flat().filter(Boolean).find((x) => x.id === id);
  if (!s || !e) return '';
  const c = C.career;
  const meFirst = e.t1 === c.team;
  const mine = meFirst ? s.seriesWins1 : s.seriesWins2;
  const theirs = meFirst ? s.seriesWins2 : s.seriesWins1;
  const opp = capWords(meFirst ? e.t2 : e.t1);
  if (s.games.length > 1) {
    if (s.winner) return `${c.teamName} win the series ${mine}-${theirs} and move on.`;
    return mine === theirs ? `Series tied ${mine}-${theirs} with ${opp}.` : `${mine > theirs ? `${c.teamName} lead` : `${opp} lead`} the series ${Math.max(mine, theirs)}-${Math.min(mine, theirs)}.`;
  }
  return s.winner && (s.winner === 1) === meFirst ? `${c.teamName} move on.` : `${c.teamName} drop to the losers' bracket. One more loss and you're out.`;
}

function playoffsCard(c) {
  const pl = c.playoffs;
  const nx = nextPlayoffGame(pl);
  const mineNext = nx && (nx.t1 === c.team || nx.t2 === c.team);
  const out = isEliminated(pl, c.team);
  const rec = playoffRecord(pl, c.team);
  const fmtLine = pl.type === 'double' ? 'Double elimination' : pl.data.format?.bestOf?.finals > 1 ? 'Best of 3, every round' : 'Single games';
  let top;
  if (pl.champion) {
    top = `<h2 class="aces-card-title">${pl.champion === c.team ? `${esc(c.teamName)} are the champions!` : `${esc(capWords(pl.champion))} win the title`}</h2>
      <p class="cr-muted">${esc(c.teamName)} went ${rec.w}-${rec.l} in the playoffs.</p>
      <button type="button" class="aces-btn is-primary cr-wide" id="crEndSeason">Head into the offseason</button>`;
  } else if (out) {
    top = `<h2 class="aces-card-title">${esc(c.teamName)} are out</h2>
      <p class="cr-muted">${rec.w}-${rec.l} in the playoffs. Watch the rest play out?</p>
      <button type="button" class="aces-btn is-primary cr-wide" id="crSimPlayoffs">Sim the rest of the playoffs</button>`;
  } else if (mineNext) {
    const opp = nx.t1 === c.team ? nx.t2 : nx.t1;
    const s = nx.series;
    const series = s.games.length > 1 ? ` · Game ${nx.gameIdx + 1} (series ${nx.t1 === c.team ? s.seriesWins1 : s.seriesWins2}-${nx.t1 === c.team ? s.seriesWins2 : s.seriesWins1})` : '';
    top = `<div class="cr-row">
        <h2 class="aces-card-title">${swatch(c.team)}${esc(c.teamName)} ${nx.home === c.team ? 'vs' : 'at'} ${swatch(opp)}${esc(capWords(opp))} <span class="cr-muted">(#${seedOf(pl, opp)})</span></h2>
        <button type="button" class="aces-btn is-primary" id="crPlay">${c.game ? 'Resume game' : 'Play game'}</button>
      </div>
      <p class="cr-muted">${esc(s.round)}${series} · Playoff record ${rec.w}-${rec.l}</p>`;
  } else {
    top = '<p class="cr-muted">Waiting on the rest of the bracket.</p>';
  }
  const recent = (pl.log || []).slice(-6).reverse();
  return `<section class="aces-card cr-card cr-next">
    <p class="cr-kicker">Playoffs · ${esc(fmtLine)} · Seed #${seedOf(pl, c.team)} of ${pl.seeds.length}</p>
    ${top}
    ${recent.length ? `<h3 class="cr-h3">Around the bracket</h3><ol class="cr-results">${recent.map((e) => {
      const w = e.s1 > e.s2 ? e.t1 : e.t2;
      return `<li><span>${esc(e.round)}${e.of > 1 ? `, g${e.game}` : ''}</span><span>${esc(capWords(w))} ${Math.max(e.s1, e.s2)}-${Math.min(e.s1, e.s2)}</span><span class="cr-muted">over ${esc(capWords(w === e.t1 ? e.t2 : e.t1))}</span></li>`;
    }).join('')}</ol>` : ''}
    <details class="cr-seeds"><summary>Final standings and seeds</summary>
      <ol>${pl.standings.map((r) => `<li class="${r.team === c.team ? 'is-me' : ''}">${swatch(r.team)}${esc(capWords(r.team))} <span class="cr-muted">${r.w}-${r.l}${r.t ? `-${r.t}` : ''}</span></li>`).join('')}</ol>
    </details>
  </section>`;
}

// ---------------------------------------------------------------------------
// Offseason
// ---------------------------------------------------------------------------

/** Line up the cards for one offseason step. */
function prepareStep(step) {
  const c = C.career;
  const o = c.off;
  const q = (id, extra = {}) => o.queue.push({ id, vars: { team: c.teamName, ...(extra.vars || {}) }, ctx: extra.ctx || {} });
  if (step === 'aceys') {
    q('aceys', { ctx: { rolled: Math.random() < 0.25 ? ['redraft'] : [] } });
  } else if (step === 'events') {
    const n = Math.random() < 0.3 ? 0 : Math.random() < 0.65 ? 1 : 2;
    let pool = eligibleEvents(CAREER_EVENTS, c, { phase: 'offseason', step: 'events' });
    for (let k = 0; k < n && pool.length; k += 1) {
      const ev = pickEvent(pool);
      pool = pool.filter((e) => e !== ev);
      if (ev.id === 'expansion') {
        const pick = pickExpansionTeam(teamKeys());
        if (!pick) continue;
        o.expansionName = pick.name;
        o.expansionColor = pick.color;
        q(ev.id, { vars: { expansion: pick.name } });
      } else q(ev.id);
    }
  } else if (step === 'preDraft') {
    if (o.redraft && Math.random() < 0.5) q('redraft-cancelled');
    const last = (c.lastStandings || []).slice(-1)[0];
    if (last && Math.random() < 0.35) {   // tanking talk: about one offseason in three
      const mineLast = last === c.team;
      q('tanking-accusation', { vars: { accused: capWords(last) }, ctx: { teamFinish: mineLast ? 'last' : 'notLast', accusedKey: last } });
    }
  } else if (step === 'faDecision') {
    if (!o.redraft) q('fa-decision');
  } else if (step === 'dome') {
    if (!c.dome && (c.seasons || []).length >= DOME_AFTER_SEASONS && !(c.seen || []).includes('aces-dome')) q('aces-dome');
  }
}

/** Walk the offseason forward. Returns the next card to show, or null (draft results / done). */
function advanceOffseason() {
  const c = C.career;
  const o = c.off;
  if (!o) return null;
  for (let guard = 0; guard < 20; guard += 1) {
    if (o.queue.length) return o.queue[0];
    const step = o.steps[o.i];
    if (!step) return null;
    if (!o.prepared) { prepareStep(step); o.prepared = true; continue; }
    if (step === 'draft') {
      if (!o.result) doDraft();
      if (!o.inlaws) {
        o.inlaws = true;
        const card = inLawsCard();
        if (card && Math.random() < 0.35) { o.queue.push(card); return card; }
      }
      return null;
    }
    o.i += 1;
    o.prepared = false;
  }
  return null;
}

/** The brother-in-law pick: an early pick whose in-law plays for a team picking later. */
function inLawsCard() {
  const o = C.career.off;
  const picks = o.result?.picks || [];
  const early = picks.find((x) => x.no <= 3 && !x.me);
  if (!early) return null;
  const firstPick = new Map();
  picks.forEach((x) => { if (!firstPick.has(x.team)) firstPick.set(x.team, x.no); });
  const laterTeams = [...firstPick].filter(([t, n]) => t !== early.team && n > early.no).map(([t]) => t);
  const later = laterTeams.length ? laterTeams[Math.floor(Math.random() * laterTeams.length)] : null;
  const inlaws = later ? (leagueRosters()[later] || []).filter((p) => p.name !== early.name && p.id !== C.career.playerId) : [];
  if (!inlaws.length) return null;
  const inlaw = inlaws[Math.floor(Math.random() * inlaws.length)];
  return { id: 'draft-in-laws', vars: { early: capWords(early.team), player: early.name, pick: String(early.no), later: capWords(later), inlaw: inlaw.name }, ctx: {} };
}

function doDraft() {
  const c = C.career;
  const o = c.off;
  const lg = ensureLeague();
  const rosters = leagueRosters();
  // The career player is drafted on his career ratings.
  const meNow = (p) => {
    if (p.id !== c.playerId) return p;
    const m = me();
    return { ...m, ovr: bestOverall(m.ratings, m.pos).ovr };
  };
  const teams = Object.fromEntries(Object.entries(rosters).map(([k, ps]) => [k, ps.map(meNow)]));
  const known = new Set(c.lastStandings || []);
  const standings = [...Object.keys(teams).filter((k) => !known.has(k)), ...(c.lastStandings || []).filter((k) => teams[k])];
  // Real players who left in earlier offseasons: { id: offseasons away }. Each might come back.
  lg.away ||= {};
  const away = Object.keys(lg.away).map((id) => C.byId.get(id)).filter(Boolean);
  const res = runOffseason({
    teams, standings, careerId: c.playerId, careerDeclared: !!o.declared, redraft: !!o.redraft,
    stripTopPick: o.stripTopPick, expansion: o.expansion ? (o.expansionName || true) : null, year: c.year * 2 + (stop().key === 'long' ? 1 : 0),
    away,
    locked: teams[KINGS] ? [KINGS] : []
  });
  // Who's away now: back ones leave the list; everyone else gets another offseason older, and
  // after OFFSEASON.comeback.maxAway he's gone for good. This year's departures (real players only) join it.
  const backIds = new Set(res.returned.map((p) => p.id));
  for (const id of Object.keys(lg.away)) {
    if (backIds.has(id) || !C.byId.has(id)) { delete lg.away[id]; continue; }
    lg.away[id] += 1;
    if (lg.away[id] >= OFFSEASON.comeback.maxAway) delete lg.away[id];
  }
  for (const { p } of res.retired) if (C.byId.has(p.id)) lg.away[p.id] = 0;
  // Save the new rosters (lowercase team keys) and any players who aren't in the pool.
  const rostersOut = {};
  for (const [k, ps] of Object.entries(res.teams)) {
    const key = k.toLowerCase();
    rostersOut[key] = ps.map((p) => p.id);
    for (const p of ps) if (!C.byId.has(p.id)) lg.extra[p.id] = plainPlayer({ ...p, team: capWords(key) });
  }
  lg.rosters = rostersOut;
  if (res.expansion) lg.colors[res.expansion.name.toLowerCase()] = o.expansionColor || res.expansion.color;
  const myNew = res.careerTeam ? res.careerTeam.toLowerCase() : c.team;
  const moved = myNew !== c.team;
  if (moved) { c.team = myNew; c.teamName = capWords(myNew); c.rival = c.rival === myNew ? '' : c.rival; }
  o.result = {
    redraft: !!res.redraft,
    expansion: res.expansion?.name || null,
    retired: res.retired.map(({ team, p }) => ({ name: p.name, team })),
    fa: res.faEntrants.map(({ team, p }) => ({ name: p.name, team, me: p.id === c.playerId })),
    back: res.returned.map((p) => p.name),
    picks: res.picks.map((x) => ({ no: x.no, round: x.round, team: x.team.toLowerCase(), name: x.player.name, rookie: !!x.player.rookie, back: !!x.player.returning, from: x.from ? String(x.from).toLowerCase() : null, me: x.player.id === c.playerId })),
    myPick: res.careerPick ? res.careerPick.no : null,
    moved,
    team: c.team
  };
  save();
}

function offseasonCard(c) {
  const o = c.off;
  const r = o?.result;
  const nextSeason = calendarStop(c.stop + 1, c.dome);
  if (!r) {
    return `<section class="aces-card cr-card"><p class="cr-kicker">${esc(stop().label)}</p>
      <h2 class="aces-card-title">The offseason</h2>
      <button type="button" class="aces-btn is-primary cr-wide" id="crNextSeason">Start the ${esc(nextSeason.label)} season</button></section>`;
  }
  const you = r.myPick
    ? `<p class="cr-note">${r.moved ? `You went #${r.myPick} to ${esc(capWords(r.team))}. New team, new dugout.` : `You went #${r.myPick}, right back to ${esc(capWords(r.team))}.`}</p>`
    : '';
  const picks = r.picks.slice(0, r.redraft ? 30 : 40);
  return `<section class="aces-card cr-card">
    <p class="cr-kicker">${esc(stop().label)}</p>
    <h2 class="aces-card-title">${r.redraft ? 'The full league redraft' : 'The FA draft'}</h2>
    ${you}
    ${r.expansion ? `<p>${swatch(r.expansion)}<strong>${esc(r.expansion)}</strong> join the league and build their roster first.</p>` : ''}
    ${r.retired.length ? `<p class="cr-muted cr-small"><strong>Not coming back (${r.retired.length}):</strong> ${r.retired.map((x) => esc(x.name)).join(', ')}</p>` : ''}
    ${r.back?.length ? `<p class="cr-muted cr-small"><strong>Back in the league (${r.back.length}):</strong> ${r.back.map((x) => esc(x)).join(', ')}</p>` : ''}
    ${!r.redraft && r.fa.length ? `<p class="cr-muted cr-small"><strong>In the FA pool:</strong> ${r.fa.map((x) => `${esc(x.name)}${x.me ? ' (you)' : ''} from ${esc(capWords(x.team))}`).join(', ')}, plus ${r.picks.filter((x) => x.rookie).length} new players</p>` : ''}
    <h3 class="cr-h3">Picks</h3>
    <ol class="cr-results cr-picks">${picks.map((x) => `<li class="${x.me ? 'is-me' : ''}"><span>#${x.no} ${swatch(x.team)}${esc(capWords(x.team))}</span><span>${esc(x.name)}${x.me ? ' (you)' : ''}</span><span class="cr-muted">${x.rookie ? 'New to the league' : x.back ? 'Back in the league' : x.from ? `from ${esc(capWords(x.from))}` : ''}</span></li>`).join('')}</ol>
    ${r.picks.length > picks.length ? `<p class="cr-muted cr-small">...and ${r.picks.length - picks.length} more picks.</p>` : ''}
    <button type="button" class="aces-btn is-primary cr-wide" id="crNextSeason">Start the ${esc(nextSeason.label)} season</button>
  </section>`;
}

// ---------------------------------------------------------------------------
// Leaderboard and Hall of Fame (simCareerBoard)
// ---------------------------------------------------------------------------

const BOARD_SORTS = {
  ba: { label: 'Batting average (50+ AB)', val: (e) => (e.line?.ab >= 50 ? e.line.h / e.line.ab : -1), show: (e) => (e.line?.ab ? fmtAvg(e.line.h / e.line.ab) : '.000') },
  h: { label: 'Hits', val: (e) => e.line?.h || 0, show: (e) => e.line?.h || 0 },
  hr: { label: 'Home runs', val: (e) => e.line?.hr || 0, show: (e) => e.line?.hr || 0 },
  titles: { label: 'Titles', val: (e) => e.titles || 0, show: (e) => e.titles || 0 },
  badges: { label: 'Badges', val: (e) => e.badges || 0, show: (e) => e.badges || 0 }
};

async function renderBoard(tab = 'active', sort = 'h') {
  show('crGame');
  $('crGame').innerHTML = '<section class="aces-card cr-card"><p class="cr-muted">Loading the leaderboard...</p></section>';
  let rows = [];
  try { rows = await loadBoard(); } catch (err) { console.error(err); }
  const draw = () => {
    const S = BOARD_SORTS[sort];
    const avgOf = (l) => (l?.ab ? fmtAvg(l.h / l.ab) : '.000');
    let body;
    if (tab === 'active') {
      const list = rows.filter((r) => r.active).map((r) => ({ ...r.active, owner: r.owner, uid: r.uid }))
        .sort((a, b) => S.val(b) - S.val(a)).filter((e) => S.val(e) >= 0);
      body = list.length ? `<div class="aces-table-wrap"><table class="aces-table is-compact cr-board">
        <thead><tr><th>#</th><th>Player</th><th class="is-num">Yrs</th><th class="is-num">BA</th><th class="is-num">H</th><th class="is-num">HR</th><th class="is-num">Titles</th><th class="is-num">Badges</th></tr></thead>
        <tbody>${list.map((e, i) => `<tr class="${e.uid === C.uid ? 'is-me' : ''}"><td>${i + 1}</td><td><strong>${esc(e.playerName)}</strong><br><span class="cr-muted cr-small">${swatch(String(e.team).toLowerCase())}${esc(e.team)} · ${esc(e.owner)}</span></td><td class="is-num">${e.year}</td><td class="is-num">${avgOf(e.line)}</td><td class="is-num">${e.line?.h || 0}</td><td class="is-num">${e.line?.hr || 0}</td><td class="is-num">${e.titles || 0}</td><td class="is-num">${e.badges || 0}</td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="cr-muted">Nobody qualifies yet.</p>';
    } else {
      const list = rows.flatMap((r) => (r.hof || []).map((h) => ({ ...h, owner: r.owner, uid: r.uid })))
        .sort((a, b) => (b.titles || 0) - (a.titles || 0) || (b.line?.h || 0) - (a.line?.h || 0));
      body = list.length ? `<ol class="cr-results cr-hof">${list.map((h) => `<li class="${h.uid === C.uid ? 'is-me' : ''}">
        <span><strong>${esc(h.playerName)}</strong> <span class="cr-muted">(${esc(h.owner)})</span></span>
        <span>${h.titles ? `${h.titles} title${h.titles === 1 ? '' : 's'}` : ''}</span>
        <span class="cr-muted">${h.seasons} season${h.seasons === 1 ? '' : 's'}, last with ${esc(h.team)} · ${avgOf(h.line)}, ${h.line?.h || 0} H, ${h.line?.hr || 0} HR${(h.awards || []).length ? ` · ${esc(h.awards.join(', '))}` : ''} · ${h.badges || 0} badges</span>
      </li>`).join('')}</ol>` : '<p class="cr-muted">No one has retired a player yet. When you retire yours, he goes here for good.</p>';
    }
    $('crGame').innerHTML = `<section class="aces-card cr-card">
      <div class="cr-row"><h2 class="aces-card-title">${tab === 'active' ? 'Leaderboard' : 'Hall of Fame'}</h2>
        <button type="button" class="aces-btn is-ghost" id="crBoardBack">Back to career</button></div>
      <div class="cr-tabs" role="tablist">
        <button type="button" class="aces-btn${tab === 'active' ? ' is-primary' : ''}" data-tab="active" role="tab" aria-selected="${tab === 'active'}">Active careers</button>
        <button type="button" class="aces-btn${tab === 'hof' ? ' is-primary' : ''}" data-tab="hof" role="tab" aria-selected="${tab === 'hof'}">Hall of Fame</button>
      </div>
      ${tab === 'active' ? `<label class="cr-label" for="crBoardSort">Rank by</label>
        <span class="aces-select-wrap"><select class="aces-select" id="crBoardSort">${Object.entries(BOARD_SORTS).map(([k, v]) => `<option value="${k}"${k === sort ? ' selected' : ''}>${esc(v.label)}</option>`).join('')}</select></span>` : ''}
      ${body}
    </section>`;
    $('crBoardBack').addEventListener('click', () => (C.career ? renderHub() : renderSetup(C.profile)));
    $('crGame').querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; draw(); }));
    $('crBoardSort')?.addEventListener('change', (e) => { sort = e.target.value; draw(); });
  };
  draw();
}

// ---------------------------------------------------------------------------
// Event cards
// ---------------------------------------------------------------------------

function effectsText(eff = {}, inGame = false, vars = {}) {
  const out = [];
  if (eff.points) out.push(`${eff.points > 0 ? '+' : ''}${eff.points} point${Math.abs(eff.points) === 1 ? '' : 's'}`);
  if (eff.mood) out.push(`Mood ${eff.mood > 0 ? '+' : ''}${eff.mood}`);
  if (eff.teamMood) {
    const n = vibesChange(C.career, eff.teamMood);
    out.push(`Team vibes ${n > 0 ? '+' : ''}${n}${C.career?.board ? ' (board member)' : ''}`);
  }
  for (const t of (inGame && eff.teammateTemp) || []) out.push(`${vars.teammate || 'Teammate'}: ${RATING_LABELS[t.stat] || t.stat} +${t.amount} this game`);
  for (const t of eff.temp || []) {
    const name = TEMP_WORD[t.stat] || RATING_LABELS[t.stat] || t.stat;
    const when = t.games === 0 ? (inGame ? 'the rest of this game' : 'next game') : `${t.games} game${t.games === 1 ? '' : 's'}`;
    out.push(`${name} ${t.amount > 0 ? '+' : ''}${t.amount} for ${when}`);
  }
  if (eff.skipTraining) out.push(`Lose ${eff.skipTraining} training session${eff.skipTraining === 1 ? '' : 's'}`);
  return out;
}

/**
 * Fill in any name a card's text needs but wasn't saved with it (a card made by an
 * older cached copy of this page, say), so the player never sees {other} or {teammate}.
 */
function cardDefaults(vars = {}) {
  const c = C.career;
  const out = { ...vars };
  out.team ??= c.teamName;
  if (out.other == null) {
    const others = teamKeys().filter((k) => k !== c.team);
    out.other = others.length ? capWords(others[Math.floor(Math.random() * others.length)]) : 'Silver';
  }
  out.teammate ??= randomTeammate();
  if (out.mascot == null && c.mascot) out.mascot = MASCOTS[c.mascot]?.name;
  return out;
}

/** Show an event card in el; after a choice, show what happened and a Continue button. */
function eventCard(el, ev, vars, { game = null, ctx = {}, kicker = '', onDone }) {
  if (!ev) { onDone(); return; }
  vars = cardDefaults(vars);
  const kick = kicker || (game ? 'During the game' : 'Between games');
  el.innerHTML = `<p class="cr-kicker">${esc(kick)}</p>
    <h2 class="aces-card-title">${esc(fillText(ev.title, vars))}</h2>
    <p>${esc(fillText(eventText(ev, vars._t), vars))}</p>
    <div class="cr-choices">${ev.choices.map((ch, i) => `<button type="button" class="aces-btn" data-choice="${i}">${esc(fillText(ch.label, vars))}</button>`).join('')}</div>`;
  el.querySelectorAll('[data-choice]').forEach((b) => b.addEventListener('click', () => {
    const picked = ev.choices[Number(b.dataset.choice)];
    // A choice with several outcomes: one at random.
    const out = picked.outcomes ? pickEvent(picked.outcomes) : null;
    const ch = out ? { ...picked, ...out } : picked;
    const c = C.career;
    const { special, nowTemps, teammateTemps } = applyEffects(c, ch.effects || {}, { inGame: !!game });
    markSeen(c, ev.id);
    if (ev.chain) {
      if (vars.teammate && !c.vars?.[`${ev.chain}Mate`]) c.vars = { ...(c.vars || {}), [`${ev.chain}Mate`]: vars.teammate };
      advanceChain(c, ev, ch.effects?.chain, CAREER_EVENTS);
    }
    vars = { ...vars, ...(c.vars || {}) };
    const notes = [runSpecial(ev.special, { game, ctx, vars }), runSpecial(special, { game, ctx, vars })].filter(Boolean);
    if (game) nowTemps.forEach((t) => applyNow(game, t));
    if (game && ctx.teammateId) teammateTemps.forEach((t) => applyNow(game, t, ctx.teammateId));
    awardBadges();
    const fx = effectsText(ch.effects, !!game, vars);
    el.innerHTML = `<p class="cr-kicker">${esc(kick)}</p>
      <h2 class="aces-card-title">${esc(fillText(ev.title, vars))}</h2>
      <p><strong>${esc(fillText(ch.label, vars))}.</strong> ${esc(fillText(ch.result, vars))}</p>
      ${notes.map((n) => `<p class="cr-note">${esc(n)}</p>`).join('')}
      ${fx.length ? `<div class="cr-chips">${fx.map((f) => `<span class="cr-chip">${esc(f)}</span>`).join('')}</div>` : ''}
      <button type="button" class="aces-btn is-primary cr-wide" data-continue>Continue</button>`;
    el.querySelector('[data-continue]').addEventListener('click', onDone);
    save();
  }));
}

/** A boost that lasts the rest of this game (for you, or for teammate `who`). */
function applyNow(g, t, who = C.career.playerId) {
  if (t.stat === 'timing' && who === C.career.playerId) { g.career.timing = (g.career.timing || 0) + t.amount; return; }
  const r = myTeam(g).roster[who]?.ratings;
  if (r && r[t.stat] != null) r[t.stat] = Math.max(20, Math.min(80, r[t.stat] + t.amount));
}

/** Carry out an event's special hook. Returns a line to show, or ''. */
function runSpecial(name, { game = null, ctx = {}, vars = {} } = {}) {
  const c = C.career;
  const o = c.off || {};
  const ejectMe = () => {
    game.career.ejected = true;
    removeFromLineup(game, game.career.mine, c.playerId);
    c.temps = [...(c.temps || []), { stat: 'timing', amount: -1, games: 3 }];
  };
  switch (name) {
    case 'captain':
      c.captain = true;
      return 'You can now set your own spot in the batting order on your career page.';
    case 'forfeitWin': {
      const last = [...c.schedule].reverse().find((x) => x.res && !x.res.forfeit && x.res.us < x.res.them);
      if (!last) return 'There was no loss to flip. The protest just made you feel better.';
      last.res.forfeit = true;
      c.record.l -= 1;
      c.record.w += 1;
      return `The ${last.res.us}-${last.res.them} loss ${last.home ? 'vs' : 'at'} ${capWords(last.opp)} is now a forfeit win.`;
    }
    case 'missFirstAtBat':
      c.lateNext = true;
      return 'You\'ll miss the 1st inning of your next game.';
    case 'umpFavor':
      c.temps = [...(c.temps || []), { stat: 'timing', amount: 1, games: 3 }];
      return 'The umps like you: a little extra timing for 3 games.';
    case 'umpGrudge':
      c.temps = [...(c.temps || []), { stat: 'timing', amount: -1, games: 3 }];
      return 'The umps remember you: a little less timing for 3 games.';
    case 'ejectTeammate':
      if (game && ctx.teammateId) removeFromLineup(game, game.career.mine, ctx.teammateId);
      return 'He\'s out of the lineup for the rest of the game.';
    case 'ejectBoth':
      if (game) { if (ctx.teammateId) removeFromLineup(game, game.career.mine, ctx.teammateId); ejectMe(); }
      return 'You\'re both done for the day. The rest of the game sims without you, and the umps will remember this for 3 games.';
    case 'youPitch':
      c.pitchNext = true;
      c.pitchOut = vars.pitcherId || null;
      return `${vars.pitcher || 'Your pitcher'} won't make it. You're pitching the whole game, with your Pitching rating of ${Math.round(c.ratings.pitch)}.`;
    case 'sitOut':
      c.sitNext = true;
      c.injury = vars.injuryKey || c.injury;
      return 'You\'ll sit out your next game. After that you\'re good to go.';
    case 'playHurt':
      c.injury = vars.injuryKey || c.injury;
      c.temps = [...(c.temps || []), ...hurtTemps(c.injury)];
      return `You'll be a little off for the next ${hurtTemps(c.injury)[0].games} games.`;
    case 'playHurtWorse':
      c.injury = vars.injuryKey || c.injury;
      c.temps = [...(c.temps || []), ...hurtTemps(c.injury)];
      c.sitNext = true;
      return `You'll sit out your next game, and you'll be a little off for ${hurtTemps(c.injury)[0].games} games.`;
    case 'mascotAway':
      c.mascotAway = true;
      return `${MASCOTS[c.mascot]?.name || 'The mascot'} misses the next game.`;
    case 'rainout': {
      const i = c.schedule.findIndex((x) => !x.res);
      if (i < 0 || i === c.schedule.length - 1) return '';
      const [gm] = c.schedule.splice(i, 1);
      c.schedule.push(gm);
      return `The ${gm.home ? 'home game vs' : 'game at'} ${capWords(gm.opp)} is now the last game of the season.`;
    }
    case 'acesDome':
      c.dome = true;
      return 'A 10-game winter season at the Aces Dome is on the calendar, right after this offseason.';
    case 'mascot':
      c.mascot = c.vars?.veggie || 'zucchini';
      return `${MASCOTS[c.mascot].name} is now the team mascot. Watch the dugout when you get a hit.`;
    case 'ejectSelf':
      if (game) ejectMe();
      return 'You\'re done for the day. The rest of the game sims without you, and the umps will remember this for 3 games.';
    // ---- Offseason
    case 'redraft':
      o.redraft = true;
      return 'Every player goes back in the pool this offseason. You could end up anywhere.';
    case 'cancelRedraft':
      o.redraft = false;
      return 'Rosters stay put. The regular FA draft still happens.';
    case 'aceys': {
      const last = c.seasons[c.seasons.length - 1];
      const award = aceysAward(last?.line || {}, CALENDAR[0].games);
      c.awards = [...(c.awards || []), { year: c.year, name: award.name, real: award.real }];
      if (award.points) c.points += award.points;
      return award.real ? `You won the ${award.name}! (+${award.points} points)` : `Your award: ${award.name}. It's a paper plate with your name on it.`;
    }
    case 'boardMember':
      c.board = true;
      return 'You\'re on the board now. Team vibes from cards hit you twice as hard, good and bad.';
    case 'addExpansionTeam':
      o.expansion = vars.expansion || o.expansionName || true;
      return `${vars.expansion || 'The new team'} will build its roster in this offseason's draft.`;
    case 'leagueSpeedDown':
      c.mods = { ...(c.mods || {}), oppSpeed: -5 };
      return 'Every other team\'s Speed is down 5 from now on.';
    case 'addSofaKings': {
      const lg = ensureLeague();
      const kings = careerKings();
      if (!kings.length || lg.rosters[KINGS]) return '';
      lg.rosters[KINGS] = kings.map((p) => p.id);
      kings.forEach((p) => { lg.extra[p.id] = p; });
      lg.colors[KINGS] = BOSS.color;
      c.kingsShare = KINGS_SHARE;
      return 'The Sofa Kings are on next season\'s schedule.';
    }
    case 'superTeam':
    case 'superTeamRevenge': {
      const lg = ensureLeague();
      const rosters = leagueRosters();
      const others = Object.keys(rosters).filter((k) => k !== c.team);
      const strength = (k) => (rosters[k] || []).map((p) => p.ovr || 50).sort((a, b) => b - a).slice(0, 9).reduce((s, v) => s + v, 0);
      const target = others.sort((a, b) => strength(b) - strength(a))[0];
      const best = (k) => (rosters[k] || []).filter((p) => p.id !== c.playerId).sort((a, b) => (b.ovr || 0) - (a.ovr || 0))[0];
      const movers = [best(c.team), ...others.filter((k) => k !== target).sort(() => Math.random() - 0.5).slice(0, 2).map(best)].filter(Boolean);
      for (const p of movers) {
        for (const k of Object.keys(lg.rosters)) lg.rosters[k] = lg.rosters[k].filter((id) => id !== p.id);
        lg.rosters[target].push(p.id);
        if (!C.byId.has(p.id)) lg.extra[p.id] = plainPlayer(p);
      }
      if (name === 'superTeamRevenge') c.rival = target;
      return `${movers.map((p) => p.name).join(', ')} all land on ${capWords(target)}.${name === 'superTeamRevenge' ? ` You get +5 Power whenever you play ${capWords(target)}.` : ''}`;
    }
    case 'tankingProbe':
      if (Math.random() < 0.5) {
        o.stripTopPick = ctx.accusedKey || null;
        return `The board rules against ${capWords(ctx.accusedKey || 'them')}: they drop to the last pick of the round.`;
      }
      return 'The board finds nothing. The pick stands.';
    case 'stripTopPick':
      o.stripTopPick = ctx.accusedKey || c.team;
      return `${capWords(ctx.accusedKey || c.team)} drop to the last pick of the round.`;
    case 'declareFA':
      o.declared = true;
      return 'Your name is in the FA draft pool.';
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Training drills
// ---------------------------------------------------------------------------

function drillLevel(k) {
  const c = C.career;
  return drillTuning(k, c.ratings[DRILLS[k].stat], c.vibes || 0);
}

function drillShell(k, body) {
  const d = DRILLS[k];
  $('crGame').innerHTML = `<section class="aces-card cr-card">
    <p class="cr-kicker">Training · ${esc(d.stat === 'team' ? 'Team vibes' : `${RATING_LABELS[d.stat]} drill`)} · ${esc(drillLevel(k).level)} level</p>
    <h2 class="aces-card-title">${esc(d.label)}</h2>
    <p class="cr-muted">${esc(d.blurb)}</p>
    ${body}
  </section>`;
  show('crGame');
}

async function finishDrill(k, score, detail) {
  const c = C.career;
  let tiles;
  if (k === 'vibes') {
    const gain = vibesGain(score);
    const before = c.vibes || 0;
    c.vibes = Math.max(-2, Math.min(2, before + gain));
    if (gain) c.vibesClock = 0;
    tiles = `<div class="cr-tile"><b>${gain ? `+${c.vibes - before}` : '0'}</b><span>Team vibes gained</span></div><div class="cr-tile"><b>${c.vibes > 0 ? '+' : ''}${c.vibes}</b><span>Team vibes now</span></div>`;
  } else {
    // Drill points only go to the drill's own skill.
    const stat = DRILLS[k].stat;
    const pts = drillPoints(score);
    c.skillPts = { ...(c.skillPts || {}), [stat]: (c.skillPts?.[stat] || 0) + pts };
    tiles = `<div class="cr-tile"><b>+${pts}</b><span>${esc(RATING_LABELS[stat])} points</span></div><div class="cr-tile"><b>${c.skillPts[stat]}</b><span>${esc(RATING_LABELS[stat])} points to spend</span></div>`;
  }
  c.trainReady = false;
  c.lastDrill = k;   // can't run the same drill twice in a row
  await save();
  drillShell(k, `<p class="cr-msg"><strong>${esc(detail)}</strong></p>
    <div class="cr-tiles is-two">${tiles}</div>
    <button type="button" class="aces-btn is-primary cr-wide" id="crBack">Back to career</button>`);
  $('crBack').addEventListener('click', renderHub);
}

function startDrill(k) {
  if (!C.career.trainReady || k === C.career.lastDrill) return;
  if (k === 'bases') return drillBases();
  if (k === 'vibes') return drillVibes();
  if (k === 'bullpen') return drillBullpen();
  if (k === 'eye') return drillEye();
  const reps = k === 'cage' ? 5 : 3;
  // Harder as the skill gets better: faster needle, smaller green.
  const tune = drillLevel(k);
  const ms = k === 'cage' ? tune.sweepMs : tune.periodMs;
  const WIN = k === 'cage' ? [50 - tune.windowPct / 2, 50 + tune.windowPct / 2] : [0, 0];
  let rep = 0;
  let total = 0;
  let t0 = 0;
  let raf = 0;
  let live = false;
  drillShell(k, `
    <div class="cr-meter is-drill" aria-hidden="true">
      ${k === 'cage' ? `<div class="cr-barrel" style="left:${WIN[0]}%;width:${WIN[1] - WIN[0]}%"></div>` : '<div class="cr-power"></div>'}
      <div class="cr-needle" id="crNeedle" style="left:0%"></div>
    </div>
    <p class="cr-msg" id="crMsg" aria-live="polite">Rep 1 of ${reps}</p>
    <button type="button" class="aces-btn is-primary cr-swing" id="crSwing">Go</button>`);
  const pos = (now) => {
    const e = now - t0;
    return k === 'cage' ? Math.min(100, (e / ms) * 100) : ((1 - Math.cos((2 * Math.PI * e) / ms)) / 2) * 100;
  };
  const frame = (now) => {
    if (!live) return;
    const p = pos(now);
    $('crNeedle').style.left = `${p}%`;
    if (k === 'cage' && p >= 100) return stopRep(100);
    raf = requestAnimationFrame(frame);
  };
  const stopRep = (p) => {
    live = false;
    cancelAnimationFrame(raf);
    rep += 1;
    let line;
    if (k === 'cage') {
      const hit = p >= WIN[0] && p <= WIN[1];
      total += hit ? 1 : 0;
      line = hit ? 'Squared it up.' : p < WIN[0] ? 'Early.' : 'Late.';
    } else {
      const grade = p >= 92 ? 1 : p >= 80 ? 0.7 : p >= 60 ? 0.4 : 0;
      total += grade;
      line = `${Math.round(p)}% power. ${grade === 1 ? 'Crushed it.' : grade >= 0.7 ? 'Solid.' : grade > 0 ? 'Meh.' : 'Topped it.'}`;
    }
    if (rep >= reps) {
      const score = total / reps;
      const detail = k === 'cage' ? `${total} of ${reps} squared up.` : `Average swing: ${Math.round(score * 100)}% of a perfect rep.`;
      setTimeout(() => finishDrill(k, score, detail), 700);
      $('crMsg').textContent = line;
      $('crSwing').disabled = true;
      return;
    }
    $('crMsg').textContent = `${line} Rep ${rep + 1} of ${reps}.`;
    $('crSwing').textContent = 'Go';
  };
  $('crSwing').addEventListener('click', () => {
    if (live) return stopRep(pos(performance.now()));
    t0 = performance.now();
    live = true;
    $('crSwing').textContent = k === 'cage' ? 'Swing' : 'Stop';
    raf = requestAnimationFrame(frame);
  });
}

// Team bonding: messages pop into the group chat one at a time. Tap the good
// vibes; let the drama scroll by.
// {name} = a teammate, {ghost} = the teammate who's missed the most games,
// {mascot} = your mascot, {opponent} = your next opponent. A line with `when` only
// shows when it applies (you have a mascot, you're the captain).
const CHAT_GOOD = [
  'Who\'s bringing the cooler Sunday?', 'Great game boys', 'Wings after?', 'That diving catch tho',
  'See everyone at Senior Field', 'Happy birthday {name}!', 'Rain check, same time next week', 'Pick-up game Saturday, who\'s in?',
  'Shoutout to the scorekeeper', 'Big win, first round\'s on me',
  'I\'m grabbing donuts', 'I think {name} drank all my Courvoisier', 'Check out this cool glove'
];
const CHAT_DRAMA = [
  'Actually the ump was right', 'Can we talk about the batting order', 'Reply-all: dues are late',
  'Who keeps leaving the bats out', 'Hot take incoming', 'Not to start anything but...',
  'Re: re: re: the rainout', 'Per my last message',
  'I think I\'m voting for the redraft', 'You should go into the FA draft',
  { text: 'Who forgot {mascot}?', when: 'mascot' },
  { text: 'Please RSVP for tomorrow', when: 'captain' },
  'I should bat higher', '{ghost} showed up in his pickup', 'I picked {opponent} in the Pick\'em'
];

/** Fill a group chat line's {names} from the career. */
function chatLine(line) {
  const c = C.career;
  const nextGame = c.schedule.find((x) => !x.res);
  const others = teamKeys().filter((k) => k !== c.team);
  const opponent = capWords(nextGame?.opp || others[Math.floor(Math.random() * others.length)] || 'Silver');
  return String(line.text || line)
    .replace(/\{name\}/g, () => randomTeammate())
    .replace(/\{ghost\}/g, () => leastSeenTeammate())
    .replace(/\{mascot\}/g, () => MASCOTS[c.mascot]?.name || 'the mascot')
    .replace(/\{opponent\}/g, opponent);
}
const chatOk = (line) => !line.when || (line.when === 'mascot' ? !!C.career.mascot : line.when === 'captain' ? !!C.career.captain : true);
function drillVibes() {
  const N = 8;
  const SHOW_MS = drillLevel('vibes').showMs;   // messages go by faster when the vibes are already high
  const good = CHAT_GOOD.filter(chatOk);
  const drama = CHAT_DRAMA.filter(chatOk);
  const pick = (list) => chatLine(list[Math.floor(Math.random() * list.length)]);
  const deck = Array.from({ length: N }, () => (Math.random() < 0.55 ? { good: true, text: pick(good) } : { good: false, text: pick(drama) }));
  let i = -1;
  let right = 0;
  let tapped = false;
  let timer = 0;
  drillShell('vibes', `
    <div class="cr-chat" id="crChat" aria-live="polite"><span class="cr-muted">The group chat is quiet...</span></div>
    <p class="cr-msg" id="crMsg">${N} messages. Tap the good ones. Let the drama go.</p>
    <button type="button" class="aces-btn is-primary cr-swing" id="crSwing">Open the chat</button>`);
  const next = () => {
    if (i >= 0) right += (deck[i].good === tapped) ? 1 : 0;
    i += 1;
    tapped = false;
    if (i >= N) {
      clearTimeout(timer);
      $('crSwing').disabled = true;
      $('crChat').innerHTML = '<span class="cr-muted">The chat goes quiet.</span>';
      setTimeout(() => finishDrill('vibes', right / N, `${right} of ${N} handled right.`), 600);
      return;
    }
    $('crChat').innerHTML = `<div class="cr-bubble">${esc(deck[i].text)}</div>`;
    $('crMsg').textContent = `Message ${i + 1} of ${N}`;
    timer = setTimeout(next, SHOW_MS);
  };
  $('crSwing').addEventListener('click', () => {
    if (i < 0) { $('crSwing').textContent = 'Good vibes!'; next(); return; }
    if (i >= N || tapped) return;
    tapped = true;
    const b = $('crChat').querySelector('.cr-bubble');
    if (b) b.classList.add(deck[i].good ? 'is-good' : 'is-bad');
  });
}

// Batting eye: watch the pitch, call Ball or Strike before it lands. Right and early scores best.
function drillEye() {
  const tune = drillLevel('eye');
  const N = 6;
  let rep = 0;
  let total = 0;
  drillShell('eye', `
    <div class="cr-pitch-wrap"><div class="cr-ump" id="crUmp" hidden aria-live="polite"><img src="${UMP_IMG}" alt="The ump"><span class="cr-ump-say" id="crUmpSay"></span></div><svg class="cr-pitch" id="crPitch" viewBox="0 0 330 160" role="img" aria-label="The pitch">
      <rect x="270" y="122" width="32" height="12" rx="2" class="cr-mat"/>
      <circle id="crShadow" cx="0" cy="0" r="6" class="cr-shadow" visibility="hidden"/>
      <circle id="crBall" cx="${REL.x}" cy="${REL.y}" r="6" class="cr-ball"/>
      <text x="286" y="154" text-anchor="middle" class="cr-svgtext">plate</text>
    </svg></div>
    <p class="cr-msg" id="crMsg" aria-live="polite">${N} pitches. Call it before it lands.</p>
    <div class="cr-eye">
      <button type="button" class="aces-btn cr-swing" id="crBallBtn" disabled>Ball</button>
      <button type="button" class="aces-btn cr-swing" id="crStrikeBtn" disabled>Strike</button>
    </div>
    <button type="button" class="aces-btn is-primary cr-swing" id="crSwing">Pitch</button>`);
  const callBtns = (on) => { $('crBallBtn').disabled = !on; $('crStrikeBtn').disabled = !on; };
  const call = (strike) => {
    const pc = C.pitch;
    if (!pc?.live) return;
    pc.live = false;
    cancelAnimationFrame(pc.raf);
    const ms = performance.now() - pc.t0;
    const right = strike === pc.strike;
    if (UMP_CALLS[pc.land]) showUmp(pc.land);
    const sc = eyeScore(right, ms, tune.flightMs);
    total += sc;
    const why = UMP_CALLS[pc.land] ? ` (${landWord(pc.land)})` : '';
    endPitch(right ? `${pc.strike ? 'Strike' : 'Ball'}${why}. ${sc >= 0.9 ? 'Great eye.' : sc >= 0.6 ? 'Good call.' : 'Right, but late.'}` : `Nope, that was a ${pc.strike ? 'strike' : 'ball'}${why}.`);
  };
  const endPitch = (line) => {
    callBtns(false);
    rep += 1;
    C.pitch = null;
    if (rep >= N) {
      $('crMsg').textContent = line;
      $('crSwing').disabled = true;
      setTimeout(() => finishDrill('eye', total / N, `${Math.round((total / N) * 100)}% of a perfect eye.`), 700);
      return;
    }
    $('crMsg').textContent = `${line} Pitch ${rep + 1} of ${N}.`;
    $('crSwing').disabled = false;
  };
  $('crBallBtn').addEventListener('click', () => call(false));
  $('crStrikeBtn').addEventListener('click', () => call(true));
  $('crSwing').addEventListener('click', () => {
    if (C.pitch) return;
    const p = rollPitch(20);   // about half strikes
    const fx = (Math.random() - 0.5) * 44;
    const fy = (Math.random() - 0.5) * 18;
    C.pitch = { ...p, to: LAND[p.land], fx, fy, live: true, t0: performance.now(), raf: 0 };
    $('crShadow').setAttribute('visibility', 'hidden');
    $('crSwing').disabled = true;
    $('crMsg').textContent = '';
    callBtns(true);
    const frame = (now) => {
      const pc = C.pitch;
      if (!pc?.live) return;
      const ms = now - pc.t0;
      drawPitch(ms * (TIMING.flightMs / tune.flightMs));   // same picture, at this level's speed
      if (ms >= tune.flightMs) { pc.live = false; if (UMP_CALLS[pc.land]) showUmp(pc.land); endPitch(`Too late. That was a ${pc.strike ? 'strike' : 'ball'}.`); return; }
      pc.raf = requestAnimationFrame(frame);
    };
    C.pitch.raf = requestAnimationFrame(frame);
  });
}

// Bullpen: an oscillating arc meter; stop it in the green (which moves every pitch) to drop it on the mat.
function drillBullpen() {
  const tune = drillLevel('bullpen');
  const REPS = 5;
  let rep = 0;
  let strikes = 0;
  let t0 = 0;
  let raf = 0;
  let live = false;
  let band = [0, 0];
  const newBand = () => {
    const left = 8 + Math.random() * (84 - tune.bandPct);
    band = [left, left + tune.bandPct];
  };
  newBand();
  drillShell('bullpen', `
    <div class="cr-meter is-drill" aria-hidden="true">
      <div class="cr-barrel" id="crBand" style="left:${band[0]}%;width:${tune.bandPct}%"></div>
      <div class="cr-needle" id="crNeedle" style="left:0%"></div>
    </div>
    <div class="cr-row cr-small cr-muted"><span>Flat</span><span>Moon ball</span></div>
    <p class="cr-msg" id="crMsg" aria-live="polite">Pitch 1 of ${REPS}</p>
    <button type="button" class="aces-btn is-primary cr-swing" id="crSwing">Wind up</button>`);
  const pos = (now) => ((1 - Math.cos((2 * Math.PI * (now - t0)) / tune.periodMs)) / 2) * 100;
  const frame = (now) => {
    if (!live) return;
    $('crNeedle').style.left = `${pos(now)}%`;
    raf = requestAnimationFrame(frame);
  };
  $('crSwing').addEventListener('click', () => {
    if (!live) {
      t0 = performance.now();
      live = true;
      $('crSwing').textContent = 'Release';
      raf = requestAnimationFrame(frame);
      return;
    }
    live = false;
    cancelAnimationFrame(raf);
    const p = pos(performance.now());
    rep += 1;
    const hit = p >= band[0] && p <= band[1];
    strikes += hit ? 1 : 0;
    const line = hit ? 'Right on the mat.' : p < band[0] ? 'Too flat. Ball.' : 'Way too high. Ball.';
    if (rep >= REPS) {
      $('crMsg').textContent = line;
      $('crSwing').disabled = true;
      setTimeout(() => finishDrill('bullpen', strikes / REPS, `${strikes} of ${REPS} on the mat.`), 700);
      return;
    }
    newBand();
    $('crBand').style.left = `${band[0]}%`;
    $('crMsg').textContent = `${line} Pitch ${rep + 1} of ${REPS}.`;
    $('crSwing').textContent = 'Wind up';
  });
}

function drillBases() {
  const SECS = 5;
  const GOAL = drillLevel('bases').goal;   // faster runners need more taps
  let taps = 0;
  let t0 = 0;
  let timer = 0;
  drillShell('bases', `
    <p class="cr-count" id="crTaps">0</p>
    <p class="cr-msg" id="crMsg" aria-live="polite">Tap Go, then tap as fast as you can.</p>
    <button type="button" class="aces-btn is-primary cr-swing" id="crSwing">Go</button>`);
  $('crSwing').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!t0) {
      t0 = performance.now();
      $('crSwing').textContent = 'Tap! Tap! Tap!';
      timer = setInterval(() => {
        const left = SECS - (performance.now() - t0) / 1000;
        if (left <= 0) {
          clearInterval(timer);
          $('crSwing').disabled = true;
          finishDrill('bases', Math.min(1, taps / GOAL), `${taps} taps in ${SECS} seconds.`);
          return;
        }
        $('crMsg').textContent = `${left.toFixed(1)} seconds left`;
      }, 100);
      return;
    }
    taps += 1;
    $('crTaps').textContent = String(taps);
  });
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

document.addEventListener('keydown', (e) => {
  if ($('crGame').hidden || e.target.closest('input, select, textarea, a, button, dialog')) return;
  if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); $('crSwing')?.click(); }
});

const { user, profile } = await initPage({ title: 'Career Mode' });
C.profile = profile;

if (!user) {
  $('crSetup').innerHTML = `<section class="aces-card cr-card">
    <h2 class="aces-card-title">Sign in to play Career Mode</h2>
    <p class="cr-muted">Your career is saved to your account so you can pick it up on any device.</p>
    <a class="aces-btn is-primary" href="signin.html">Sign in</a>
  </section>`;
  show('crSetup');
  pageReady();
} else {
  C.uid = user.uid;
  try {
    [C.pool, C.career] = await Promise.all([loadSimPool(), loadCareer(user.uid)]);
  } catch (err) {
    console.error(err);
  }
  C.ownerName = profile?.displayName || profile?.name || user.displayName || 'Member';
  if (C.career && !C.career.playerId) {   // retired, no new player yet
    C.hof = C.career.hof || [];
    C.career = null;
  }
  if (!C.pool?.players?.length) {
    $('crSetup').innerHTML = '<section class="aces-card cr-card"><p class="aces-empty">Career Mode needs this season\'s rosters. Check back once rosters are set.</p></section>';
    show('crSetup');
  } else {
    C.pool.league = C.pool.league?.est ? C.pool.league : reviveLeague(C.pool.league);
    C.byId = new Map(C.pool.players.map((p) => [p.id, p]));
    // Last season's players who aren't on this season's rosters can be picked too
    // (rated from last season's stats). They don't fill out the league's teams.
    C.prevPicks = [];
    C.prevSeason = C.pool.seasons?.[C.pool.seasons.indexOf(C.pool.seasonId) + 1] || null;
    if (C.prevSeason && C.pool.buildTeam) {
      for (const entry of (C.pool.teams || []).filter((t) => t.seasonId === C.prevSeason)) {
        let ps = [];
        try { ps = C.pool.buildTeam(entry) || []; } catch (err) { console.warn('[career] last season', err); }
        for (const p of ps) {
          if (!p?.id || C.byId.has(p.id)) continue;
          C.byId.set(p.id, p);
          C.prevPicks.push(p);
        }
      }
    }
    // Careers whose Sofa Kings joined at 85%: re-rate them to Career Mode's 75% (same players, same ids).
    if (C.career?.league?.rosters?.[KINGS] && C.career.kingsShare !== KINGS_SHARE) {
      const lg = C.career.league;
      const fresh = new Map(careerKings().map((p) => [p.id, p]));
      for (const id of lg.rosters[KINGS]) if (fresh.has(id) && lg.extra[id]) lg.extra[id] = fresh.get(id);
      C.career.kingsShare = KINGS_SHARE;
    }
    // A career keeps a copy of its own player, so it still loads after the rosters change.
    if (C.career?.playerId) {
      const c = C.career;
      if (C.byId.has(c.playerId)) { if (!c.base) c.base = plainPlayer(C.byId.get(c.playerId)); }
      else if (c.base) C.byId.set(c.playerId, c.base);
    }
    if (C.career) {
      const c = C.career;
      c.seen ??= []; c.temps ??= []; c.flags ??= {}; c.mood ??= 0; c.skip ??= 0; c.vibes ??= 0; c.vibesClock ??= 0;
      c.badges ??= []; c.injury ??= null; c.sitNext ??= false; c.hof ??= [];
      c.chains ??= {}; c.vars ??= {}; c.mascot ??= ''; c.skillPts ??= {}; c.playoffs ??= null; c.titles ??= 0;
      c.pregame ??= null; c.subsUsed ??= [];
      c.off ??= null; c.league ??= null; c.lastStandings ??= []; c.mods ??= {}; c.rival ??= ''; c.awards ??= [];
      // Careers that reached the offseason before it existed: start it properly.
      c.seenSeason ??= []; c.dome ??= false; c.mascotAway ??= false; c.pitchNext ??= false; c.pitchOut ??= null;
      if (!c.pitchSet) {
        const base = C.byId.get(c.playerId);
        if (base && !isPitcher(base.pos) && c.ratings.pitch === c.startRatings?.pitch && c.ratings.pitch > NON_PITCHER_START) {
          c.ratings.pitch = NON_PITCHER_START;
          c.startRatings.pitch = NON_PITCHER_START;
        }
        c.pitchSet = true;
      }
      if (calendarStop(c.stop, c.dome).kind === 'offseason' && !c.off) c.off = { steps: [...(calendarStop(c.stop, c.dome).steps || [])], i: 0, prepared: false, queue: [], redraft: false, declared: false, stripTopPick: null, expansion: null, result: null };
      c.trainReady ??= true; c.captain ??= false; c.batSpot ??= 0; c.lateNext ??= false; c.pending ??= null;
      if (c.game?.career) Object.assign(c.game.career, { timing: 0, late: false, ejected: false, evDone: false, queue: null, ...c.game.career });
    }
    if (C.career && !C.byId.has(C.career.playerId)) {
      showToast('Your career player isn\'t on this season\'s rosters, so a new career is needed.', 'info');
      C.career = null;
    }
    if (C.career) {
      // Catch up careers started before badges or the leaderboard existed: award what
      // they've already earned (one toast), and make sure they're on the leaderboard.
      if (awardBadges({}, { quiet: true }).length) save();
      saveBoardNow();
      renderHub();
    } else {
      if ((C.hof || []).length) saveBoardNow();
      renderSetup(profile);
    }
  }
  pageReady();
}
