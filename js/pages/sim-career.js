// js/pages/sim-career.js
// sim-career.html: Backyard Aces Softball - Career Mode. One player (yourself by
// default, or anyone from this season) on a real team, through the real league:
// summer -> short offseason -> fall -> long offseason -> ...
// You play your own at-bats by tapping (js/domain/sim-career.js); the rest of
// each game is simmed with the regular engine (js/domain/sim-engine.js).
// Saved to your account: simCareers/{uid} (js/data/sim-career.js).
//
// Not built yet: training, event cards, the offseason (Aceys, FA draft),
// playoffs. The offseason is a pass-through for now.

import { initPage, pageReady } from '../core/app.js';
import { loadSimPool } from '../data/sim.js';
import { loadCareer, saveCareer, deleteCareer } from '../data/sim-career.js';
import { RATING_KEYS, RATING_ABBR, positionTag, leagueSummary, reviveLeague, formatOf } from '../domain/sim-ratings.js';
import {
  makeTeam, newGame, planPA, commitPA, autoPA, paOdds,
  currentBatter, currentPitcher, battingOrder, randomConditions
} from '../domain/sim-engine.js';
import { bestNine, showUp, rotationPlan, fieldSlots } from '../domain/sim-teams.js';
import {
  CALENDAR, calendarStop, COUNT, TIMING, swingWindowMs, rollPitch, judgeSwing, contactOdds,
  WALK_ODDS, STRIKEOUT_ODDS, nextCount, makeSchedule, addLine, gamePoints, newCareer, blankLine
} from '../domain/sim-career.js';
import { escapeHtml as esc, fmtAvg } from '../ui/format.js';
import { confirmModal } from '../ui/modal.js';
import { showToast } from '../ui/toast.js';

const $ = (id) => document.getElementById(id);

const TEAM_HEX = {
  green: '#2d7d32', gold: '#CFB53B', carolina: '#4b9cd3', teal: '#008080', black: '#1a1a1a', purple: '#7b1fa2',
  army: '#654321', silver: '#757575', orange: '#f57c00', blue: '#1976d2', red: '#d32f2f', white: '#343a40'
};
const colorOf = (key) => TEAM_HEX[String(key).toLowerCase()] || '#5b6770';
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

const stop = () => calendarStop(C.career.stop);
const fmt = () => formatOf(stop().format || 'fall');
const teamKeys = () => [...new Set(C.pool.players.map((p) => String(p.team).toLowerCase()).filter(Boolean))].sort();

function show(which) {
  for (const id of ['crSetup', 'crHub', 'crGame']) $(id).hidden = id !== which;
  window.scrollTo({ top: 0 });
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
  const players = [...C.pool.players].sort((a, b) => String(a.team).localeCompare(String(b.team)) || a.name.localeCompare(b.name));
  const linked = players.find((p) => profile?.linkedPlayer && p.name === profile.linkedPlayer);
  let pick = linked || players[0];
  let team = String(pick.team).toLowerCase();
  const groups = new Map();
  for (const p of players) {
    const t = capWords(String(p.team).toLowerCase());
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(p);
  }

  const draw = () => {
    $('crSetup').innerHTML = `
      <section class="aces-card cr-card">
        <h2 class="aces-card-title">Start your career</h2>
        <p class="cr-muted">${linked ? 'You start as yourself, or pick anyone from this season.' : 'Pick any player from this season to play as.'} Starting ratings come from his real stats.</p>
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
      team = String(pick.team).toLowerCase();
      draw();
    });
    $('crSetup').querySelectorAll('[data-team]').forEach((b) => b.addEventListener('click', () => { team = b.dataset.team; draw(); }));
    $('crStart').addEventListener('click', async () => {
      $('crStart').disabled = true;
      C.career = newCareer({ player: pick, team, teamName: capWords(team) });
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
  if (st.kind === 'offseason') {
    const nextSeason = calendarStop(c.stop + 1);
    main = `<section class="aces-card cr-card">
      <p class="cr-kicker">${esc(st.label)}</p>
      <h2 class="aces-card-title">The offseason</h2>
      <p class="cr-muted">${st.key === 'short' ? 'The Aceys and offseason events' : 'Offseason events and the FA draft'} are coming soon. For now, head straight into the next season.</p>
      <button type="button" class="aces-btn is-primary cr-wide" id="crNextSeason">Start the ${esc(nextSeason.label)} season</button>
    </section>`;
  } else if (done) {
    main = `<section class="aces-card cr-card">
      <p class="cr-kicker">Year ${c.year} · ${esc(st.label)}</p>
      <h2 class="aces-card-title">Season over: ${esc(c.teamName)} ${recText(c.record)}</h2>
      <p class="cr-muted">You hit ${avg(c.season)} with ${c.season.d + c.season.t + c.season.hr} extra-base hits. Playoffs are coming soon.</p>
      <button type="button" class="aces-btn is-primary cr-wide" id="crEndSeason">Head into the offseason</button>
    </section>`;
  } else {
    main = `<section class="aces-card cr-card cr-next">
      <p class="cr-kicker">${c.game ? 'Game in progress' : 'Next game'}</p>
      <div class="cr-row">
        <h2 class="aces-card-title">${swatch(c.team)}${esc(c.teamName)} ${gm.home ? 'vs' : 'at'} ${swatch(gm.opp)}${esc(capWords(gm.opp))}</h2>
        <button type="button" class="aces-btn is-primary" id="crPlay">${c.game ? 'Resume game' : 'Play game'}</button>
      </div>
    </section>`;
  }

  $('crHub').innerHTML = `
    <section class="aces-card cr-card">
      <div class="cr-row">
        <div>
          <h2 class="aces-card-title">${esc(c.playerName)} · ${swatch(c.team)}${esc(c.teamName)}</h2>
          <p class="cr-muted">Year ${c.year} · ${esc(st.label)}${st.kind === 'season' ? ` · Game ${Math.min(played.length + 1, c.schedule.length)} of ${c.schedule.length} · ${esc(c.teamName)} ${recText(c.record)}` : ''}</p>
        </div>
        <span class="cr-points" title="Training points">${c.points} pts</span>
      </div>
      ${ratingTiles(c.ratings)}
      <p class="cr-muted cr-small">Training (spend your points to raise ratings) is coming next.</p>
    </section>
    ${main}
    <section class="aces-card cr-card">
      <h3 class="cr-h3">This season</h3>
      ${lineTiles(c.season)}
      <h3 class="cr-h3">Career</h3>
      ${lineTiles(c.career)}
    </section>
    ${played.length ? `<section class="aces-card cr-card">
      <h3 class="cr-h3">Results</h3>
      <ol class="cr-results">${played.slice().reverse().map((x) => `<li><span>${x.home ? 'vs' : 'at'} ${esc(capWords(x.opp))}</span><span class="${x.res.us > x.res.them ? 'is-win' : x.res.us < x.res.them ? 'is-loss' : ''}">${x.res.us > x.res.them ? 'W' : x.res.us < x.res.them ? 'L' : 'T'} ${x.res.us}-${x.res.them}</span><span class="cr-muted">${esc(x.res.line || '')}</span></li>`).join('')}</ol>
    </section>` : ''}
    <p class="cr-foot"><button type="button" class="aces-btn is-ghost" id="crReset">Start a new career</button></p>`;

  $('crPlay')?.addEventListener('click', () => (c.game ? resumeGame() : startGame(i)));
  $('crEndSeason')?.addEventListener('click', endSeason);
  $('crNextSeason')?.addEventListener('click', async () => {
    c.stop = (c.stop + 1) % CALENDAR.length;
    if (c.stop === 0) c.year += 1;
    startSeason();
    await save();
    renderHub();
  });
  $('crReset').addEventListener('click', async () => {
    if (!await confirmModal('This deletes your whole career: ratings, stats and points.', { title: 'Start a new career?', confirmLabel: 'Delete career' })) return;
    await deleteCareer(C.uid);
    C.career = null;
    renderSetup(C.profile);
  });
  show('crHub');
}

async function endSeason() {
  const c = C.career;
  c.seasons.push({ year: c.year, label: stop().label, team: c.teamName, record: { ...c.record }, line: { ...c.season } });
  c.stop = (c.stop + 1) % CALENDAR.length;
  c.schedule = [];
  await save();
  renderHub();
}

// ---------------------------------------------------------------------------
// Building a game
// ---------------------------------------------------------------------------

/** The career player as he plays now: his pool entry with the career's ratings and team. */
function me() {
  const c = C.career;
  const base = C.byId.get(c.playerId);
  return { ...base, ratings: { ...c.ratings }, team: c.teamName };
}

function rosterOf(key) {
  const c = C.career;
  const ps = C.pool.players.filter((p) => String(p.team).toLowerCase() === key && p.id !== c.playerId);
  return key === c.team ? [me(), ...ps] : ps;
}

function sideFor(key, { mine = false } = {}) {
  const roster = rosterOf(key);
  let ids = showUp(roster);
  if (mine && !ids.includes(C.career.playerId)) ids = [C.career.playerId, ...ids];
  const ps = ids.map((id) => roster.find((p) => p.id === id)).filter(Boolean);
  const { field } = bestNine(ps, { slots: fieldSlots(ps.length, fmt().key) });
  const bench = ps.length - Object.keys(field).length;
  return makeTeam({
    name: capWords(key), color: colorOf(key), cpu: !mine, players: ps,
    lineup: battingOrder(ps), field, plan: bench > 0 ? rotationPlan(ps, field) : null
  });
}

function startGame(i) {
  const c = C.career;
  const gm = c.schedule[i];
  const mine = sideFor(c.team, { mine: true });
  const opp = sideFor(gm.opp);
  const [away, home] = gm.home ? [opp, mine] : [mine, opp];
  const league = fmt().key === 'summer' && C.pool.summerLeague ? C.pool.summerLeague : C.pool.league;
  const g = newGame({ away, home, league: leagueSummary(league), conditions: randomConditions(), park: fmt().park });
  g.career = { mine: gm.home ? 1 : 0, sched: i, seen: 0 };
  c.game = g;
  c.ab = null;
  save();
  resumeGame();
}

// ---------------------------------------------------------------------------
// Playing
// ---------------------------------------------------------------------------

const G = () => C.career.game;
const myTurn = (g) => !g.over && g.half === g.career.mine && currentBatter(g).id === C.career.playerId;

/** Sim until it's your turn to hit (or the game ends). */
function simToMe(g) {
  let guard = 0;
  while (!g.over && !myTurn(g) && guard < 600) { autoPA(g); guard += 1; }
}

function resumeGame() {
  const g = G();
  simToMe(g);
  show('crGame');
  if (g.over) return finishGame();
  C.career.ab = C.career.ab || { balls: COUNT.balls, strikes: COUNT.strikes, pitches: 0 };
  renderAtBat();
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
const LAND = { plate: { x: 286, y: 128 }, short: { x: 256, y: 128 }, long: { x: 314, y: 128 }, wide: { x: 286, y: 146 } };

function renderAtBat(message = '') {
  const g = G();
  const c = C.career;
  const pitcher = currentPitcher(g);
  const half = swingWindowMs(c.ratings.contact, { mood: c.mood });
  const span = TIMING.flightMs * (1 - TIMING.swingFrom) + TIMING.graceMs;
  const pct = (ms) => ((ms - TIMING.flightMs * TIMING.swingFrom) / span) * 100;
  const winL = pct(TIMING.flightMs - half);
  const winW = pct(TIMING.flightMs + half) - winL;
  const barW = winW * TIMING.barrel;
  const box = g.teams[g.career.mine].box[c.playerId];

  $('crGame').innerHTML = `
    <section class="aces-card cr-card">
      ${scoreBar(g)}
      ${recentPlays(g)}
    </section>
    <section class="aces-card cr-card cr-ab">
      <div class="cr-row">
        <div><strong>${esc(c.playerName)}</strong> <span class="cr-muted">vs ${esc(pitcher.name)}</span></div>
        <span class="cr-count" aria-live="polite">${c.ab.balls}-${c.ab.strikes}</span>
      </div>
      <p class="cr-muted cr-small">${basesText(g)} · Today: ${esc(todayLine(box) || '0 for 0')}</p>
      <svg class="cr-pitch" id="crPitch" viewBox="0 0 330 160" role="img" aria-label="The pitch">
        <rect x="270" y="122" width="32" height="12" rx="2" class="cr-mat"/>
        <circle id="crShadow" cx="0" cy="0" r="6" class="cr-shadow" visibility="hidden"/>
        <circle id="crBall" cx="${REL.x}" cy="${REL.y}" r="6" class="cr-ball"/>
        <text x="286" y="154" text-anchor="middle" class="cr-svgtext">plate</text>
      </svg>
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
    </section>`;

  $('crSwing').addEventListener('click', onSwingButton);
  $('crPitch').addEventListener('pointerdown', (e) => { e.preventDefault(); onSwingButton(); });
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
  C.pitch = { ...p, to, live: true, wait: false, t0: performance.now(), raf: 0 };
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
    const cy = -70;
    x = (1 - t) ** 2 * REL.x + 2 * (1 - t) * t * cx + t * t * pc.to.x;
    y = (1 - t) ** 2 * REL.y + 2 * (1 - t) * t * cy + t * t * pc.to.y;
  } else {
    x = pc.to.x + (t - 1) * 120;
    y = pc.to.y + (t - 1) * 30;
  }
  ball.setAttribute('cx', x.toFixed(1));
  ball.setAttribute('cy', y.toFixed(1));
  if (t > 0.55) {
    const sh = $('crShadow');
    sh.setAttribute('cx', pc.to.x);
    sh.setAttribute('cy', pc.to.y);
    sh.setAttribute('visibility', 'visible');
  }
  const span = TIMING.flightMs * (1 - TIMING.swingFrom) + TIMING.graceMs;
  const pct = Math.max(0, Math.min(100, ((ms - TIMING.flightMs * TIMING.swingFrom) / span) * 100));
  const needle = $('crNeedle');
  if (needle) needle.style.left = `${pct}%`;
}

function landWord(land) {
  return { short: 'short of the mat', long: 'past the mat', wide: 'off the side of the mat', plate: 'on the mat' }[land];
}

function swing() {
  const pc = C.pitch;
  const ms = performance.now() - pc.t0;
  pc.live = false;
  cancelAnimationFrame(pc.raf);
  if (ms < TIMING.flightMs * TIMING.swingFrom) return callPitch('strike', 'Way out in front. Swing and a miss.');
  const half = swingWindowMs(C.career.ratings.contact, { mood: C.career.mood });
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
  else callPitch('ball', `Ball, ${landWord(pc.land)}.`);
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
  const box = g.teams[mi].box[c.playerId] || blankLine();
  const won = us > them;
  const pts = gamePoints(box, won);
  const gm = c.schedule[g.career.sched];
  gm.res = { us, them, line: todayLine(box), how: g.result?.how || '' };
  if (us > them) c.record.w += 1; else if (us < them) c.record.l += 1; else c.record.t += 1;
  c.season = addLine(c.season, box);
  c.career = addLine(c.career, box);
  c.points += pts;
  c.game = null;
  c.ab = null;
  save();

  const recap = recentPlays(g);
  $('crGame').innerHTML = `
    <section class="aces-card cr-card">
      <p class="cr-kicker">Final${g.result?.how ? ` · ${esc(g.result.how)}` : ''}</p>
      <h2 class="aces-card-title">${esc(g.teams[0].name)} ${g.score[0]}, ${esc(g.teams[1].name)} ${g.score[1]} · ${won ? 'Win' : us < them ? 'Loss' : 'Tie'}</h2>
      <p class="cr-muted">Your line: ${esc(todayLine(box) || '0 for 0')}</p>
      <div class="cr-tiles is-two">
        <div class="cr-tile"><b>+${pts}</b><span>Points earned</span></div>
        <div class="cr-tile"><b>${recText(c.record)}</b><span>${esc(c.teamName)}</span></div>
      </div>
      ${recap}
      <button type="button" class="aces-btn is-primary cr-wide" id="crBack">Back to career</button>
    </section>`;
  $('crBack').addEventListener('click', renderHub);
  show('crGame');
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
  if (!C.pool?.players?.length) {
    $('crSetup').innerHTML = '<section class="aces-card cr-card"><p class="aces-empty">Career Mode needs this season\'s rosters. Check back once rosters are set.</p></section>';
    show('crSetup');
  } else {
    C.pool.league = C.pool.league?.est ? C.pool.league : reviveLeague(C.pool.league);
    C.byId = new Map(C.pool.players.map((p) => [p.id, p]));
    if (C.career && !C.byId.has(C.career.playerId)) {
      showToast('Your career player isn\'t on this season\'s rosters, so a new career is needed.', 'info');
      C.career = null;
    }
    if (C.career) renderHub(); else renderSetup(profile);
  }
  pageReady();
}
