// js/pages/sim-arcade.js
// sim-arcade.html: Backyard Aces Arcade. Pick two of this season's teams and
// play a real-time, NES-style game at Senior Field: pitch it, swing it,
// field it and run the bases yourself (or watch the computer play itself).
//
// The game: js/features/arcade/engine.js (rules and physics, no DOM).
// Drawing: js/features/arcade/render.js. Controls: js/features/arcade/input.js.
// Teams and ratings: the same pool as Backyard Aces Softball (js/data/sim.js).
// Three modes: an exhibition (one game; the record is kept in this browser,
// acesArcade.v1), a season (your team through the real schedule, standings
// and then the playoffs: js/features/arcade/season.js) and a tournament (a
// playoff run with the real formats and seeds from the real standings:
// js/features/arcade/tournament.js). Seasons and tournaments are saved on the
// account in arcadeRuns/{uid} (js/data/arcade.js).

import { initPage, pageReady } from '../core/app.js';
import { loadSimPool } from '../data/sim.js';
import { getSeasonGames } from '../data/games.js';
import { loadArcade, saveArcade } from '../data/arcade.js';
import { SLOTS, reviveLeague, formatOf, formatForSeason, leagueSummary } from '../domain/sim-ratings.js';
import { battingOrder, CONDITIONS, randomConditions, makeTeam, newGame, simToEnd } from '../domain/sim-engine.js';
import { seedOrder, normalizeGames, computeStandings } from '../domain/standings.js';
import { bestNine, fieldSlots } from '../domain/sim-teams.js';
import { seasonLabel } from '../domain/season-ids.js';
import { escapeHtml as esc, fmtAvg } from '../ui/format.js';
import {
  createGame, step, takeEvents, INNINGS_CHOICES, DIFFICULTY,
  currentBatter, currentPitcher, humanBats, humanFields, batTeam, fieldTeam, ipText, fatigueOf
} from '../features/arcade/engine.js';
import { ManageMenu } from '../features/arcade/manage.js';
import { ArcadeView } from '../features/arcade/render.js';
import { Pad } from '../features/arcade/input.js';
import { Sfx, soundFor } from '../features/arcade/sound.js';
import {
  newRun, myNextGame, simOthers, recordMine, status as runStatus, finishLine, seedOf, sidesOf, seriesList
} from '../features/arcade/tournament.js';
import {
  newSeason, roundRobin, nextMineIdx, advance, simOthers as simSeasonOthers, recordGame as recordSeasonResult,
  myRecord, standings as seasonStandings
} from '../features/arcade/season.js';
import { confirmModal } from '../ui/modal.js';
import { showToast } from '../ui/toast.js';

const $ = (id) => document.getElementById(id);
const STORE = 'acesArcade.v1';

const TEAM_HEX = {
  green: '#2d7d32', gold: '#CFB53B', carolina: '#4b9cd3', teal: '#008080', black: '#1a1a1a', purple: '#7b1fa2',
  army: '#654321', silver: '#757575', orange: '#f57c00', blue: '#1976d2', red: '#d32f2f', white: '#e9e6dc'
};
const SPARE = ['#2d7d32', '#d32f2f', '#1976d2', '#f57c00', '#7b1fa2', '#008080'];
const capWords = (s) => String(s).replace(/\b\w/g, (c) => c.toUpperCase());
const colorOf = (team) => TEAM_HEX[String(team).toLowerCase()] || '#5b6770';

const S = {
  pool: null,
  teams: [],          // this season's catalog entries
  profile: null,
  game: null,
  view: null,
  pad: null,
  sfx: new Sfx(),
  raf: 0,
  last: 0,
  acc: 0,
  setup: null,        // the choices, for a rematch
  uid: '',
  arcade: { run: null, titles: 0, history: [] },   // the saved tournament and trophies
  tour: null,         // the tournament game being played: { seriesId, gameIdx, t1, t2, home }
  seasonIdx: null,    // the season game being played (index into the season's games)
  hud: '',
  pending: {}         // button presses not yet given to the game
};

// ---------------------------------------------------------------------------
// Record (this browser)
// ---------------------------------------------------------------------------

function readRecord() {
  try { return JSON.parse(localStorage.getItem(STORE)) || { w: 0, l: 0, t: 0, games: [] }; } catch { return { w: 0, l: 0, t: 0, games: [] }; }
}
function saveResult(g) {
  if (g.human === null) return;
  const r = readRecord();
  const mine = g.score[g.human];
  const theirs = g.score[1 - g.human];
  if (mine > theirs) r.w += 1; else if (mine < theirs) r.l += 1; else r.t += 1;
  r.games = [{ at: Date.now(), you: g.teams[g.human].name, opp: g.teams[1 - g.human].name, score: `${mine}-${theirs}`, diff: g.difficulty }, ...(r.games || [])].slice(0, 10);
  try { localStorage.setItem(STORE, JSON.stringify(r)); } catch { /* private mode */ }
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

function show(which) {
  for (const id of ['arSetup', 'arHub', 'arSeasonHub', 'arGame', 'arFinal']) $(id).hidden = id !== which;
}

/** Teams grouped by season (newest first). */
function teamOptions(selected) {
  const seasons = [...new Set(S.teams.map((t) => t.seasonId))];
  return seasons.map((sid) => `<optgroup label="${esc(seasonLabel(sid))}">${S.teams.filter((t) => t.seasonId === sid)
    .map((t) => `<option value="${esc(t.key)}"${t.key === selected ? ' selected' : ''}>${esc(capWords(t.team))}</option>`).join('')}</optgroup>`).join('');
}

/**
 * A team's pitcher choices: anyone on the roster, the ones who pitched that
 * season first (best pitching rating first), with their rating and ERA.
 */
function pitcherOptions(entry, selected = '') {
  if (!entry) return '';
  const ps = S.pool.buildTeam(entry);
  const era = (l) => (l?.ip > 0 ? `, ${((l.ra * 7) / l.ip).toFixed(2)} ERA in ${Math.round(l.ip)} IP` : '');
  const sorted = [...ps].sort((a, b) => (b.line?.ip > 0) - (a.line?.ip > 0) || b.ratings.pitch - a.ratings.pitch || a.name.localeCompare(b.name));
  return `<option value="">Best available</option>${sorted.map((p) => `<option value="${esc(p.id)}"${p.id === selected ? ' selected' : ''}>${esc(p.name)} (PIT ${p.ratings.pitch}${era(p.line)})</option>`).join('')}`;
}

function renderSetup() {
  show('arSetup');
  const prev = S.setup || {};
  const linked = S.profile?.linkedPlayer ? S.pool.players.find((p) => p.name === S.profile.linkedPlayer) : null;
  const cur = S.teams.filter((t) => t.seasonId === S.pool.seasonId);
  const mineKey = prev.you || cur.find((t) => linked && t.team === String(linked.team).toLowerCase())?.key || (cur[0] || S.teams[0])?.key;
  const mineSeason = S.teams.find((t) => t.key === mineKey)?.seasonId;
  const oppKey = prev.opp || S.teams.find((t) => t.key !== mineKey && t.seasonId === mineSeason)?.key;
  const rec = readRecord();
  const run = S.arcade.run;
  const going = run && !run.closed;
  const sea = S.arcade.season;
  const seaGoing = sea && !sea.closed;
  const seaRec = seaGoing ? myRecord(sea) : null;
  $('arSetup').innerHTML = `
    ${seaGoing ? `<div class="aces-card ar-card ar-resume">
      <h2 class="aces-card-title">Season in progress</h2>
      <p>${esc(seasonLabel(sea.seasonId))} ${esc(teamName(sea.team))} · ${seaRec.w}-${seaRec.l}${seaRec.t ? `-${seaRec.t}` : ''}${sea.done ? ' · regular season over' : ''}</p>
      <div class="ar-actions"><button class="aces-btn is-primary" type="button" id="arResumeSeason">Back to the season</button></div>
    </div>` : ''}
    ${going ? `<div class="aces-card ar-card ar-resume">
      <h2 class="aces-card-title">Tournament in progress</h2>
      <p>${esc(teamName(run.team))}, seed #${seedOf(run, run.team)} · ${esc(runStatus(run).line)}</p>
      <div class="ar-actions"><button class="aces-btn is-primary" type="button" id="arResume">Back to the tournament</button></div>
    </div>` : ''}
    <div class="aces-card ar-card">
      <h2 class="aces-card-title">Pick the matchup</h2>
      <div class="ar-form">
        <div class="aces-field"><label class="aces-label" for="arKind">Mode</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arKind">
            <option value="exhibition"${prev.kind !== 'tournament' ? ' selected' : ''}>Exhibition: one game</option>
            <option value="season"${prev.kind === 'season' ? ' selected' : ''}>Season: the real schedule</option>
            <option value="tournament"${prev.kind === 'tournament' ? ' selected' : ''}>Tournament: the playoffs</option></select></span></div>
        <div class="aces-field"><label class="aces-label" for="arYou">Your team</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arYou">${teamOptions(mineKey)}</select></span></div>
        <div class="aces-field" data-ex><label class="aces-label" for="arOpp">Opponent</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arOpp">${teamOptions(oppKey)}</select></span></div>
        <div class="aces-field" data-ex><label class="aces-label" for="arPitch">Your pitcher</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arPitch"></select></span></div>
        <div class="aces-field" data-ex><label class="aces-label" for="arOppPitch">Their pitcher</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arOppPitch"></select></span></div>
        <div class="aces-field" data-ex><label class="aces-label" for="arSide">You are</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arSide">
            <option value="0"${prev.side === 0 ? ' selected' : ''}>Away (bat first)</option>
            <option value="1"${prev.side === 1 ? ' selected' : ''}>Home (bat last)</option></select></span></div>
        <div class="aces-field"><label class="aces-label" for="arInnings">Innings</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arInnings">
            ${INNINGS_CHOICES.map((n) => `<option value="${n}"${(prev.innings || 3) === n ? ' selected' : ''}>${n}${n === 7 ? ' (mercy rule on)' : ''}</option>`).join('')}</select></span></div>
        <div class="aces-field"><label class="aces-label" for="arDiff">Computer</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arDiff">
            ${Object.entries(DIFFICULTY).map(([k, d]) => `<option value="${k}"${(prev.difficulty || 'pro') === k ? ' selected' : ''}>${d.label}</option>`).join('')}</select></span></div>
        <div class="aces-field"><label class="aces-label" for="arWeather">Conditions</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arWeather">
            <option value="perfect"${prev.weather !== 'random' ? ' selected' : ''}>Sunny and calm</option>
            <option value="random"${prev.weather === 'random' ? ' selected' : ''}>Whatever the day brings</option></select></span></div>
        <div class="aces-field"><label class="aces-label" for="arZoom">Camera</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arZoom">
            <option value="close"${prev.zoom !== 'whole' ? ' selected' : ''}>Close, follows the ball</option>
            <option value="whole"${prev.zoom === 'whole' ? ' selected' : ''}>Whole field</option></select></span></div>
        <div class="aces-field" data-ex><label class="aces-label" for="arMode">Players</label>
          <span class="aces-select-wrap"><select class="aces-select" id="arMode">
            <option value="play"${prev.mode !== 'watch' ? ' selected' : ''}>You vs the computer</option>
            <option value="watch"${prev.mode === 'watch' ? ' selected' : ''}>Watch the computer play itself</option></select></span></div>
      </div>
      <label class="ar-check"><input type="checkbox" id="arAssist"${prev.assist === false ? '' : ' checked'}>
        Assist: your fielders run to the ball and your runners take the sure extra base on their own. You can always take over.</label>
      <p class="ar-note" id="arNote"></p>
      <p class="ar-note" id="arTourNote" hidden></p>
      <button class="aces-btn is-primary ar-go" type="button" id="arGo">Play ball</button>
      ${rec.w + rec.l + rec.t ? `<p class="ar-note">Your arcade record on this device: <strong>${rec.w}-${rec.l}${rec.t ? `-${rec.t}` : ''}</strong></p>` : ''}
    </div>
    ${controlsCard()}`;
  const note = () => {
    const you = S.teams.find((t) => t.key === $('arYou').value);
    const same = $('arYou').value === $('arOpp').value;
    const summer = you && formatForSeason(you.seasonId) === 'summer';
    $('arNote').textContent = [
      summer ? 'Summer rules: ten a side with four outfielders, at Field of Dreams. (Your team\'s season picks the field.)' : 'Fall rules: nine a side at Senior Field. (Your team\'s season picks the field.)',
      same ? 'Same team on both sides: the visitors wear road grays.' : ''
    ].filter(Boolean).join(' ');
  };
  // The pitcher lists follow the team picked; a team change goes back to its best arm.
  const pitchers = (sel, key, keep) => { $(sel).innerHTML = pitcherOptions(S.teams.find((t) => t.key === key), keep); };
  pitchers('arPitch', mineKey, prev.you === mineKey ? prev.pitch : '');
  pitchers('arOppPitch', oppKey, prev.opp === oppKey ? prev.oppPitch : '');
  // Tournament: your team, innings, difficulty and the rest; the bracket sets opponents and home.
  const kind = () => {
    const mode = $('arKind').value;
    const tour = mode === 'tournament';
    const season = mode === 'season';
    $('arSetup').querySelectorAll('[data-ex]').forEach((el) => { el.hidden = tour || season; });
    $('arTourNote').hidden = !tour && !season;
    const you = S.teams.find((t) => t.key === $('arYou').value);
    if (season && you) {
      $('arTourNote').textContent = `${seasonLabel(you.seasonId)}: ${capWords(you.team)}'s real schedule, game by game. Play your games (or sim them); the computer sims everyone else's as the weeks go by, and the standings use the league's tiebreakers. Then the playoffs, seeded by how it finished. Saved ${S.uid ? 'on your account' : 'in this browser (sign in to keep it on your account)'}.`;
    }
    if (tour && you) {
      const n = S.teams.filter((t) => t.seasonId === you.seasonId).length;
      const summer = formatForSeason(you.seasonId) === 'summer';
      $('arTourNote').textContent = `${seasonLabel(you.seasonId)} playoffs, ${n} teams: ${summer ? 'every round best of 3' : n === 11 ? 'the league\'s double elimination' : 'single elimination'}, seeded by the real standings. You play your games; the computer sims the rest. Saved ${S.uid ? 'on your account' : 'in this browser (sign in to keep it on your account)'}.`;
    }
    $('arGo').textContent = tour ? (going ? 'Start a new tournament' : 'Start the tournament')
      : season ? (seaGoing ? 'Start a new season' : 'Start the season') : 'Play ball';
  };
  $('arYou').addEventListener('change', () => { note(); kind(); pitchers('arPitch', $('arYou').value, ''); });
  $('arOpp').addEventListener('change', () => { note(); pitchers('arOppPitch', $('arOpp').value, ''); });
  $('arKind').addEventListener('change', kind);
  $('arResume')?.addEventListener('click', () => renderHub());
  $('arResumeSeason')?.addEventListener('click', () => renderSeasonHub());
  note();
  kind();
  $('arGo').addEventListener('click', async () => {
    S.sfx.unlock();
    S.setup = {
      kind: $('arKind').value,
      you: $('arYou').value,
      opp: $('arOpp').value,
      pitch: $('arPitch').value,
      oppPitch: $('arOppPitch').value,
      side: Number($('arSide').value),
      innings: Number($('arInnings').value),
      difficulty: $('arDiff').value,
      weather: $('arWeather').value,
      zoom: $('arZoom').value,
      mode: $('arMode').value,
      assist: $('arAssist').checked
    };
    if (S.setup.kind === 'tournament') await startTournament();
    else if (S.setup.kind === 'season') await startSeason();
    else startGame();
  });
}

const HELP = 'acesArcade.help';
function helpOpen() { try { return localStorage.getItem(HELP) !== 'closed'; } catch { return true; } }

function controlsCard({ open = false } = {}) {
  return `<details class="aces-card ar-card ar-help"${open ? ' open' : ''}>
    <summary><strong>How to play</strong></summary>
    <table class="ar-keys">
      <thead><tr><th></th><th>Keyboard</th><th>Phone</th></tr></thead>
      <tbody>
        <tr><td>Move</td><td>Arrow keys or WASD</td><td>The pad</td></tr>
        <tr><td>A</td><td>Z or Space</td><td>A</td></tr>
        <tr><td>B</td><td>X</td><td>B</td></tr>
        <tr><td>Pause</td><td>Enter or P</td><td>Pause</td></tr>
      </tbody>
    </table>
    <h3 class="ar-h3">Batting</h3>
    <p>Left and right move you in the box before the pitch. Press <b>A</b> to swing as the ball comes down over the plate: early pulls it, late goes the other way. Hold <b>up</b> as you swing to lift it, <b>down</b> to chop it. Watch the shadow: it shows where the ball will land. Let it go if it's short, long or wide, or the arc is flat (under 6 ft) or too high (over 12 ft). The count starts 1-1, and a foul with two strikes is out.</p>
    <h3 class="ar-h3">Running</h3>
    <p>Your batter runs to first by himself, and forced runners go. <b>B</b> sends every runner one more base; <b>A</b> sends them back. Hold a direction to pick one runner: <b>up</b> the runner going to second, <b>left</b> to third, <b>down</b> home. After a catch, runners go back to tag up on their own.</p>
    <h3 class="ar-h3">Pitching</h3>
    <p>Left and right aim where it lands, up and down set the arc (the meter shows the legal 6 to 12 ft). <b>A</b> pitches. Your pitcher's rating decides how close it comes to what you aimed: the white mark on the meter shows where the arc really topped out, so aiming at the edge of the legal band is a risk. Hold left or right early in its flight to bend it a little. Flat or too high, and Chris the ump lets you know.</p>
    <h3 class="ar-h3">Fielding</h3>
    <p>You run the fielder with the arrow over his head, the one nearest the ball. <b>B</b> switches to the next fielder (nearest the ball first). Catch it by getting to it. Then throw: <b>A</b> plus a direction, like the bases on the diamond: <b>right</b> first, <b>up</b> second, <b>left</b> third, <b>down</b> home. <b>A</b> alone throws ahead of the lead runner. Step on a bag for a force, touch a runner for a tag. <b>B</b> plus a direction runs him to that bag.</p>
    <h3 class="ar-h3">Season</h3>
    <p>Pick Season as the mode and take your team through its real schedule. Play your games or sim them; the computer sims the other games as the calendar moves, and the standings use the league's tiebreakers (two tied: head to head; three or more: runs against, then run differential). When it's over, the final standings seed the playoffs.</p>
    <h3 class="ar-h3">Tournament</h3>
    <p>Pick Tournament as the mode and take your team through its season's playoffs, seeded by the real standings: the fall's double elimination or the summer's best-of-3 rounds. You play your games (or sim one); the computer sims everyone else's. Playoff games go extra innings until someone wins. Quit a game and it's still your next one. The run is saved on your account, so you can pick it up later on any device.</p>
    <h3 class="ar-h3">Senior Field (fall teams, nine a side)</h3>
    <p>Over the right-field fence is a home run. Through the gap in the right-center fence is an automatic triple. Past the next diamond's dugout down the left-field line is a ground-rule double.</p>
    <h3 class="ar-h3">Field of Dreams (summer teams, ten a side)</h3>
    <p>Four outfielders. Over any fence is a home run. Through the hole in the center-field fence is a ground-rule triple. Through the open right-field corner, or rolling into the tree branch in right-center, is a ground-rule double.</p>
    <p>Your team's season picks the field. Seven-inning games use the mercy rule: 15 after four, 12 after five.</p>
  </details>`;
}

// ---------------------------------------------------------------------------
// The game
// ---------------------------------------------------------------------------

/**
 * A team's best nine (ten in the summer format) and batting order.
 * withSeason: name it with its season (when the two teams come from different seasons).
 */
function sideFor(entry, format, { road = false, avoid = null, withSeason = false, pitcher = '' } = {}) {
  const players = S.pool.buildTeam(entry).map((p) => ({ ...p }));
  const slots = fieldSlots(players.length, format);
  const pick = pitcher ? players.find((p) => p.id === pitcher) : null;
  let nine;
  let field;
  if (pick) {
    // The chosen pitcher pitches; the best of the rest fill the other spots.
    ({ nine, field } = bestNine(players.filter((p) => p !== pick), { slots: slots.filter((sl) => sl !== 'P') }));
    field.P = pick.id;
    nine = [...nine, pick.id];
  } else {
    ({ nine, field } = bestNine(players, { slots }));
  }
  const nineP = nine.map((id) => players.find((p) => p.id === id));
  let color = colorOf(entry.team);
  if (road) color = '#9aa0a6';
  if (avoid && color === avoid) color = SPARE.find((c) => c !== avoid);
  const name = withSeason ? `${seasonLabel(entry.seasonId)} ${capWords(entry.team)}` : capWords(entry.team);
  return { name, short: name.toUpperCase(), color, logo: `logos/${entry.team}.png`, players, lineup: battingOrder(nineP), field };
}

// The team logos, boiled down to 8-bit for the scoreboard: url -> data URL (or '' if missing).
const LOGO8 = new Map();
function logo8(url) {
  if (!url) return '';
  if (LOGO8.has(url)) return LOGO8.get(url);
  LOGO8.set(url, '');
  const img = new Image();
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = Math.max(1, Math.round((img.naturalHeight * 16) / img.naturalWidth));
      const x = c.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(img, 0, 0, c.width, c.height);
      LOGO8.set(url, c.toDataURL());
      S.hud = '';
    } catch { /* leave the color swatch */ }
  };
  img.src = url;
  return '';
}

function startGame() {
  const st = S.setup;
  const you = S.teams.find((t) => t.key === st.you);
  const opp = S.teams.find((t) => t.key === st.opp);
  if (!you || !opp) return;
  // Your team's season decides the game: summer teams play ten at Field of Dreams.
  const format = formatForSeason(you.seasonId);
  const withSeason = you.seasonId !== opp.seasonId;
  const mine = sideFor(you, format, { withSeason, pitcher: st.pitch });
  const theirs = sideFor(opp, format, { avoid: mine.color, withSeason, pitcher: st.oppPitch });
  if (you.key === opp.key) {
    // Same team twice: the visitors wear grays.
    (st.side === 0 ? mine : theirs).color = '#9aa0a6';
  }
  const away = st.side === 0 ? mine : theirs;
  const home = st.side === 0 ? theirs : mine;
  if (away.color === home.color) away.color = '#9aa0a6';
  S.tour = null;
  S.seasonIdx = null;
  launch({
    away, home, human: st.mode === 'watch' ? null : st.side, innings: st.innings, difficulty: st.difficulty,
    assist: st.assist, weather: st.weather, zoom: st.zoom, park: formatOf(format).park
  });
}

/** Start a game on the screen (an exhibition or a tournament game). */
function launch({ away, home, human, innings, difficulty, assist, weather, zoom, park, noTies = false }) {
  const conditions = weather === 'random' ? randomConditions() : 'perfect';
  S.game = createGame({ away, home, human, innings, difficulty, assist, conditions, park, noTies });
  S.hud = '';
  S.pending = {};
  show('arGame');
  if (!S.view) S.view = new ArcadeView($('arCanvas'), { zoom });
  else S.view.setZoom(zoom);
  S.view.setLogos([away.logo, home.logo]);
  S.view.lastView = null;
  $('arCond').textContent = CONDITIONS[conditions]?.label || '';
  $('arCond').hidden = conditions === 'perfect';
  updateSoundBtn();
  $('arHelpGame').innerHTML = controlsCard({ open: helpOpen() });
  $('arHelpGame').querySelector('details').addEventListener('toggle', (e) => {
    try { localStorage.setItem(HELP, e.target.open ? 'open' : 'closed'); } catch { /* private mode */ }
  });
  S.pad.clear();
  S.pad.enabled = true;
  document.body.classList.add('ar-playing');
  $('arGame').scrollIntoView({ block: 'start', behavior: 'smooth' });
  S.last = performance.now();
  S.acc = 0;
  cancelAnimationFrame(S.raf);
  S.raf = requestAnimationFrame(loop);
}

const DT = 1 / 60;
function loop(now) {
  S.raf = requestAnimationFrame(loop);
  const g = S.game;
  if (!g) return;
  const frame = Math.min(0.1, (now - S.last) / 1000);
  S.last = now;
  const inp = S.pad.read();
  if (S.menu.isOpen) S.menu.input(inp);
  else if (inp.pressed.start) togglePause();
  if (inp.pressed.a || inp.pressed.b) S.sfx.unlock();
  // A press waits for the next game step (on a fast screen a frame can go by without one).
  for (const [k, v] of Object.entries(inp.pressed)) if (v) S.pending[k] = true;
  if (!g.paused && !S.menu.isOpen) {
    S.acc += frame;
    while (S.acc >= DT) {
      step(g, DT, { held: inp.held, pressed: S.pending });
      S.pending = {};
      S.acc -= DT;
    }
    for (const e of takeEvents(g)) {
      const s = soundFor(e);
      if (s) S.sfx.play(s);
      if (e.type === 'final') setTimeout(() => finish(), 1600);
    }
  }
  S.view.draw(g, frame);
  renderHud(g);
}

/** Pause: open the menu (subs, pitching changes, the lineup card). Again: close it. */
function togglePause() {
  const g = S.game;
  if (!g || g.over) return;
  if (S.menu.isOpen) { S.menu.close(); return; }
  g.paused = true;
  S.menu.open(g);
  $('arPause').textContent = 'Resume';
  $('arPause').setAttribute('aria-pressed', 'true');
}

function menuClosed() {
  const g = S.game;
  if (g) g.paused = false;
  S.pending = {};
  S.acc = 0;
  S.hud = '';
  $('arPause').textContent = 'Pause / manage';
  $('arPause').setAttribute('aria-pressed', 'false');
}

function basesSvg(bases) {
  const on = (i) => (bases[i] ? 'is-on' : '');
  return `<svg class="ar-bases" viewBox="0 0 40 30" aria-hidden="true">
    <rect class="${on(1)}" x="15" y="2" width="10" height="10" transform="rotate(45 20 7)"/>
    <rect class="${on(2)}" x="3" y="13" width="10" height="10" transform="rotate(45 8 18)"/>
    <rect class="${on(0)}" x="27" y="13" width="10" height="10" transform="rotate(45 32 18)"/></svg>`;
}

function avgOf(p) {
  const l = p?.line;
  return l && l.ab > 0 ? fmtAvg(l.h / l.ab) : '';
}

function hint(g) {
  if (g.view === 'intro') return g.human === null ? 'Watching the computer play itself.' : 'Press A to play ball. Pause (Start) any time between pitches for subs and pitching changes.';
  if (g.human === null) return 'Watching the computer play itself.';
  if (g.view === 'field' && g.play) {
    if (humanFields(g)) {
      const b = g.play.ball;
      if (b.state === 'held' && b.holder === g.play.controlled) return 'Throw: A + → first, ↑ second, ← third, ↓ home. A alone: ahead of the lead runner. Or carry it: run to the bag.';
      return 'Run your fielder (arrow over his head) to the ball. B: switch to the next fielder.';
    }
    return 'B: run one more base. A: go back. Hold ↑ ← ↓ to pick the runner going to 2nd, 3rd or home.';
  }
  if (humanBats(g)) return 'Left/right: move in the box. A: swing (hold ↑ to lift it, ↓ to chop it). Watch the shadow.';
  return 'Left/right: where it lands. Up/down: the arc (6 to 12 ft is legal). A: pitch. Left/right early in flight: bend it a little.';
}

function renderHud(g) {
  const b = currentBatter(g);
  const p = currentPitcher(g);
  const [aw, hm] = g.teams;
  const arrow = g.half ? '▼' : '▲';
  const outs = [0, 1, 2].map((i) => `<i class="${i < g.outs ? 'is-on' : ''}"></i>`).join('');
  const ft = fieldTeam(g);
  const pitches = ft.pitLines[p.id]?.pitches || 0;
  const tired = fatigueOf(g, 1 - g.half, p.id);
  const key = JSON.stringify([g.score, g.inning, g.half, g.outs, g.count, g.bases, b.id, p.id, pitches, g.view, g.play?.ball?.state, g.play?.controlled?.slot, g.over]);
  if (key === S.hud) return;
  S.hud = key;
  const mark = (t) => {
    const src = logo8(t.logo);
    return src ? `<img class="ar-logo" src="${src}" alt="">` : `<span class="ar-sw" style="background:${esc(t.color)}"></span>`;
  };
  const team = (t, i) => `<div class="ar-team${g.half === i && !g.over ? ' is-up' : ''}">
    ${mark(t)}<span class="ar-tn">${esc(t.name)}</span><b>${g.score[i]}</b></div>`;
  $('arBoard').innerHTML = `
    <div class="ar-teams">${team(aw, 0)}${team(hm, 1)}</div>
    <div class="ar-state">
      <span class="ar-inn">${g.over ? 'FINAL' : `${arrow} ${g.inning}`}</span>
      <span class="ar-outs" aria-label="${g.outs} out">${outs}</span>
      <span class="ar-count">${g.count.balls}-${g.count.strikes}</span>
      ${basesSvg(g.bases)}
    </div>`;
  const bt = batTeam(g).box[b.id];
  const today = bt && (bt.ab || bt.bb) ? ` · ${bt.h}-for-${bt.ab}` : '';
  const no = (x) => (x.number ? `#${esc(x.number)} ` : '');
  const tiredTag = tired >= 1 ? ' <span class="ar-tired" data-tired="GASSED">GASSED</span>' : tired >= 0.3 ? ' <span class="ar-tired" data-tired="TIRED">TIRED</span>' : '';
  $('arMatch').innerHTML = `<span><span class="ar-k">AB</span> ${no(b)}${esc(b.name)} <span class="ar-dim">${avgOf(b)}${today}</span></span>
    <span><span class="ar-k">P</span> ${no(p)}${esc(p.name)} <span class="ar-dim">${pitches} P</span>${tiredTag}</span>`;
  $('arHint').textContent = hint(g);
}

// ---------------------------------------------------------------------------
// Tournament
// ---------------------------------------------------------------------------

const entryOf = (key) => S.teams.find((t) => t.key === key);
const teamName = (key) => capWords(entryOf(key)?.team || String(key).split('|')[1] || key);
const teamTag = (run, key) => `#${seedOf(run, key)} ${teamName(key)}`;

async function persist() {
  try {
    await saveArcade(S.uid, S.arcade);
  } catch (err) {
    console.error('[arcade] save failed', err);
    showToast('Couldn\'t save the tournament. It will try again after the next game.', 'error');
  }
}

/** Seeds: the season's real standings (teams with no games go last, strongest first); else by ratings. */
async function tournamentStandings(seasonId) {
  const keys = S.teams.filter((t) => t.seasonId === seasonId).map((t) => t.key);
  const strength = Object.fromEntries(keys.map((k) => {
    const ovr = S.pool.buildTeam(entryOf(k)).map((p) => p.ovr || 50).sort((a, b) => b - a).slice(0, 9);
    return [k, ovr.length ? ovr.reduce((a, b) => a + b, 0) / ovr.length : 45];
  }));
  let rows = [];
  let source = 'ratings';
  try {
    const games = await getSeasonGames(seasonId);
    const order = seedOrder(games, { asOf: '9999-12-31' });   // regular-season games only, every one played
    const byName = new Map(keys.map((k) => [entryOf(k).team, k]));
    rows = order.map((name) => byName.get(String(name).toLowerCase())).filter(Boolean).map((team) => ({ team }));
    if (rows.length >= 2) source = 'standings';
  } catch (err) {
    console.warn('[arcade] standings not loaded; seeding by ratings', err);
  }
  const have = new Set(rows.map((r) => r.team));
  rows.push(...keys.filter((k) => !have.has(k)).sort((a, b) => strength[b] - strength[a]).map((team) => ({ team })));
  return { rows, source };
}

async function startTournament() {
  const st = S.setup;
  const you = entryOf(st.you);
  if (!you) return;
  const old = S.arcade.run;
  if (old && !old.closed && !(await confirmModal('Start over? The tournament in progress will be dropped.', { confirmLabel: 'Start a new one' }))) return;
  $('arGo').disabled = true;
  const { rows, source } = await tournamentStandings(you.seasonId);
  const run = newRun({
    seasonId: you.seasonId, format: formatForSeason(you.seasonId), team: you.key, standings: rows, seedSource: source,
    settings: { innings: st.innings, difficulty: st.difficulty, assist: st.assist, zoom: st.zoom, weather: st.weather }
  });
  S.arcade.run = run;
  simOthers(run, simCpuGame);
  await persist();
  renderHub();
}

/** A computer team for the box-score sim (js/domain/sim-engine.js): its best nine (ten in summer). */
function simSide(key, format) {
  const entry = entryOf(key);
  const players = S.pool.buildTeam(entry);
  const { nine, field } = bestNine(players, { slots: fieldSlots(players.length, format) });
  const nineP = nine.map((id) => players.find((p) => p.id === id));
  return makeTeam({ name: teamName(key), color: colorOf(entry.team), cpu: true, players: nineP, lineup: battingOrder(nineP), field });
}

/** Sim one game (box score, js/domain/sim-engine.js): [home score, away score]. noTies: replay a tie. */
function simScore(homeKey, awayKey, format, { noTies = false } = {}) {
  const league = format === 'summer' && S.pool.summerLeague ? S.pool.summerLeague : S.pool.league;
  let last = [0, 0];
  for (let tries = 0; tries < 6; tries += 1) {
    const g = newGame({
      away: simSide(awayKey, format), home: simSide(homeKey, format),
      league: leagueSummary(league), conditions: randomConditions(), park: formatOf(format).park
    });
    simToEnd(g);
    last = [g.score[1], g.score[0]];
    if (!noTies || last[0] !== last[1]) return last;
  }
  return [last[0] + 1, last[1]];
}

/** Sim one bracket game (replayed until someone wins): [score for nx.t1, score for nx.t2]. */
function simCpuGame(nx) {
  const [hs, as] = simScore(nx.home, nx.home === nx.t1 ? nx.t2 : nx.t1, S.arcade.run.format, { noTies: true });
  return nx.home === nx.t1 ? [hs, as] : [as, hs];
}

/** The run just ended (champion crowned): into the history once, a trophy if it's yours. */
function closeIfDone(run) {
  if (!run.champion || run.closed) return;
  run.closed = true;
  const st = runStatus(run);
  if (run.champion === run.team) S.arcade.titles = (S.arcade.titles || 0) + 1;
  S.arcade.history = [{ seasonId: run.seasonId, team: run.team, finish: finishLine(run), record: `${st.w}-${st.l}`, champion: run.champion, at: Date.now() }, ...(S.arcade.history || [])].slice(0, 10);
}

/** Your arcade game is over: record it, sim the computer's games up to your next one, save. */
function recordTournamentGame(g) {
  const run = S.arcade.run;
  const nx = S.tour;
  if (!run || !nx) return '';
  const t1Home = nx.home === nx.t1;
  const s1 = t1Home ? g.score[1] : g.score[0];
  const s2 = t1Home ? g.score[0] : g.score[1];
  const res = recordMine(run, nx, s1, s2, 'arcade');
  if (res.tie) return 'A tie doesn\'t count in the playoffs: this game will be replayed.';
  simOthers(run, simCpuGame);
  closeIfDone(run);
  persist();
  const st = runStatus(run);
  if (st.champ) return 'TOURNAMENT CHAMPIONS!';
  if (st.out) return `${res.seriesWinner && res.seriesWinner !== run.team ? `${teamName(res.seriesWinner)} wins the series. ` : ''}You're eliminated.`;
  if (res.seriesWinner === run.team && run.type === 'series') return 'Series won: on to the next round.';
  return st.line;
}

function playTournamentGame() {
  const run = S.arcade.run;
  const nx = myNextGame(run);
  if (!nx) return;
  const mineHome = nx.home === run.team;
  const oppKey = nx.t1 === run.team ? nx.t2 : nx.t1;
  const pitch = $('arHubPitch')?.value || '';
  const mine = sideFor(entryOf(run.team), run.format, { pitcher: pitch });
  const theirs = sideFor(entryOf(oppKey), run.format, { avoid: mine.color });
  const away = mineHome ? theirs : mine;
  const home = mineHome ? mine : theirs;
  if (away.color === home.color) away.color = '#9aa0a6';
  S.tour = { seriesId: nx.series.id, gameIdx: nx.gameIdx, t1: nx.t1, t2: nx.t2, home: nx.home, series: nx.series };
  S.seasonIdx = null;
  const set = run.settings;
  launch({
    away, home, human: mineHome ? 1 : 0, innings: set.innings, difficulty: set.difficulty, assist: set.assist,
    weather: set.weather, zoom: set.zoom, park: formatOf(run.format).park, noTies: true
  });
}

async function simMyGame() {
  const run = S.arcade.run;
  const nx = myNextGame(run);
  if (!nx) return;
  const [s1, s2] = simCpuGame(nx);
  recordMine(run, nx, s1, s2, 'sim');
  simOthers(run, simCpuGame);
  closeIfDone(run);
  await persist();
  renderHub();
}

async function simTheRest() {
  const run = S.arcade.run;
  simOthers(run, simCpuGame, { all: true });
  closeIfDone(run);
  await persist();
  renderHub();
}

async function abandon() {
  if (!(await confirmModal('Drop this tournament? It can\'t be picked up again.', { confirmLabel: 'Drop it' }))) return;
  S.arcade.run = null;
  await persist();
  renderSetup();
}

/** A bracket slot's name: the team, or where it comes from. */
function slotName(run, s, i) {
  const team = sidesOf(run, s)[i];
  if (team) return teamTag(run, team);
  const slot = i === 0 ? s.team1 : s.team2;
  if (slot?.seed) return `#${slot.seed}`;
  if (slot?.from) return `Winner ${slot.from.toUpperCase()}`;
  if (slot?.loser) return `Loser ${slot.loser.toUpperCase()}`;
  return 'TBD';
}

function seriesRow(run, s) {
  const [t1, t2] = sidesOf(run, s);
  const mine = t1 === run.team || t2 === run.team;
  const played = s.games.filter((g) => g.team1Score != null && g.team2Score != null);
  const score = s.games.length > 1
    ? (played.length ? `${s.seriesWins1}-${s.seriesWins2}` : '')
    : (played[0] ? `${played[0].team1Score}-${played[0].team2Score}` : '');
  const w = s.winner;
  return `<li class="ar-br${mine ? ' is-mine' : ''}${s.skipped ? ' is-skipped' : ''}">
    <span class="ar-br-id">${esc(String(s.id).toUpperCase())}</span>
    <span class="${w === 1 ? 'is-w' : ''}">${esc(slotName(run, s, 0))}</span>
    <span class="ar-br-score">${s.skipped ? 'not needed' : esc(score) || 'vs'}</span>
    <span class="${w === 2 ? 'is-w' : ''}">${esc(slotName(run, s, 1))}</span>
  </li>`;
}

function bracketHtml(run) {
  const groups = new Map();
  for (const s of seriesList(run.data)) {
    const key = s.round || 'Round';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  return [...groups.entries()].map(([round, list]) => `<h4 class="ar-br-h">${esc(round)}</h4>
    <ul class="ar-br-list">${list.map((s) => seriesRow(run, s)).join('')}</ul>`).join('');
}

function renderHub({ retry = true } = {}) {
  const run = S.arcade.run;
  if (!run) { renderSetup(); return; }
  show('arHub');
  const st = runStatus(run);
  const nx = myNextGame(run);
  const logo = (key) => {
    const src = logo8(`logos/${entryOf(key)?.team}.png`);
    return src ? `<img class="ar-logo is-lg" src="${src}" alt="">` : `<span class="ar-sw" style="background:${esc(colorOf(entryOf(key)?.team))}"></span>`;
  };
  let next = '';
  if (nx) {
    const opp = nx.t1 === run.team ? nx.t2 : nx.t1;
    const s = nx.series;
    const ofN = s.games.length > 1 ? ` · GAME ${nx.gameIdx + 1} OF ${s.games.length} (${run.team === nx.t1 ? s.seriesWins1 : s.seriesWins2}-${run.team === nx.t1 ? s.seriesWins2 : s.seriesWins1})` : '';
    next = `<div class="ar-tour-next">
      <p class="ar-tour-k">NEXT UP · ${esc(String(s.round).toUpperCase())}${esc(ofN)}</p>
      <p class="ar-tour-vs">${logo(run.team)}<span>${esc(teamTag(run, run.team))}</span><b>${nx.home === run.team ? 'VS' : 'AT'}</b><span>${esc(teamTag(run, opp))}</span>${logo(opp)}</p>
      <p class="ar-tour-k">${nx.home === run.team ? 'You\'re home (bat last).' : 'You\'re away (bat first).'}</p>
      <div class="aces-field"><label class="aces-label" for="arHubPitch">Your pitcher</label>
        <span class="aces-select-wrap"><select class="aces-select" id="arHubPitch">${pitcherOptions(entryOf(run.team))}</select></span></div>
      <div class="ar-actions">
        <button class="aces-btn is-primary" type="button" id="arHubPlay">Play ball</button>
        <button class="aces-btn" type="button" id="arHubSim">Sim this game</button>
      </div>
    </div>`;
  } else if (!run.champion) {
    next = `<div class="ar-actions"><button class="aces-btn is-primary" type="button" id="arHubRest">Sim the rest of the tournament</button></div>`;
  }
  const champ = run.champion ? `<p class="ar-tour-champ">${logo(run.champion)} ${esc(teamName(run.champion).toUpperCase())} ${run.champion === run.team ? 'ARE YOUR CHAMPIONS!' : 'WIN IT ALL'}</p>` : '';
  const games = run.mine.map((m) => `<li class="${m.won ? 'is-w' : 'is-l'}"><b>${m.won ? 'W' : 'L'}</b> ${m.us}-${m.them} ${m.home ? 'vs' : 'at'} ${esc(teamTag(run, m.opp))} <span class="ar-dim">${esc(m.round)}${m.of > 1 ? `, game ${m.game}` : ''}${m.played === 'sim' ? ', simmed' : ''}</span></li>`).join('');
  const seeds = run.standings.map((r, i) => `<li${r.team === run.team ? ' class="is-mine"' : ''}>${i + 1}. ${esc(teamName(r.team))}</li>`).join('');
  $('arHub').innerHTML = `
    <div class="ar-tour">
      <p class="ar-tour-k">${esc(seasonLabel(run.seasonId).toUpperCase())} TOURNAMENT · ${run.type === 'double' ? 'DOUBLE ELIMINATION' : run.format === 'summer' ? 'BEST OF 3' : 'SINGLE ELIMINATION'}</p>
      <h2 class="ar-tour-title">${logo(run.team)} ${esc(teamName(run.team).toUpperCase())} <span>SEED #${seedOf(run, run.team)}</span></h2>
      <p class="ar-tour-status">${esc(st.line)} · ${st.w}-${st.l}</p>
      ${champ}
      ${next}
      ${games ? `<h3 class="ar-tour-h">YOUR GAMES</h3><ol class="ar-tour-games">${games}</ol>` : ''}
      <h3 class="ar-tour-h">BRACKET</h3>
      <div class="ar-tour-bracket">${bracketHtml(run)}</div>
      <details class="ar-tour-seeds"><summary>Seeds (${run.seedSource === 'standings' ? 'from the real standings' : run.seedSource === 'season' ? 'from your season' : 'by team ratings'})</summary><ol>${seeds}</ol></details>
      <div class="ar-actions">
        <button class="aces-btn" type="button" id="arHubSetup">Main menu</button>
        ${run.closed ? '<button class="aces-btn" type="button" id="arHubNew">New tournament</button>' : '<button class="aces-btn" type="button" id="arHubDrop">Drop this tournament</button>'}
      </div>
      ${S.arcade.titles ? `<p class="ar-tour-k">TOURNAMENT TITLES: ${S.arcade.titles}</p>` : ''}
    </div>`;
  $('arHubPlay')?.addEventListener('click', () => { S.sfx.unlock(); playTournamentGame(); });
  $('arHubSim')?.addEventListener('click', simMyGame);
  $('arHubRest')?.addEventListener('click', simTheRest);
  $('arHubSetup').addEventListener('click', () => renderSetup());
  $('arHubDrop')?.addEventListener('click', abandon);
  $('arHubNew')?.addEventListener('click', () => { S.setup = { ...(S.setup || {}), kind: 'tournament' }; renderSetup(); });
  // The 8-bit logos load on first use: draw once more when they're in (keeping the pitcher choice).
  if (retry) {
    setTimeout(() => {
      if ($('arHub').hidden || !$('arHub').querySelector('.ar-sw')) return;
      const pick = $('arHubPitch')?.value;
      renderHub({ retry: false });
      if (pick && $('arHubPitch')) $('arHubPitch').value = pick;
    }, 500);
  }
}

// ---------------------------------------------------------------------------
// Season
// ---------------------------------------------------------------------------

const seasonSim = (format) => (home, away) => simScore(home, away, format);
const dayText = (key) => {
  if (!key) return '';
  const d = new Date(`${key}T12:00:00`);
  return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};

/**
 * The season's real regular-season schedule as team keys (games with a team
 * not on this season's rosters are left out), and your team's real record.
 * No schedule on file: a round robin.
 */
async function seasonSchedule(seasonId, teamKey) {
  const keys = S.teams.filter((t) => t.seasonId === seasonId).map((t) => t.key);
  const byName = new Map(keys.map((k) => [entryOf(k).team, k]));
  try {
    const raw = await getSeasonGames(seasonId);
    const games = normalizeGames(raw).filter((g) => g.type === 'regular')
      .map((g) => ({ id: g.id, date: g.dateKey, time: g.time, home: byName.get(String(g.home).toLowerCase()), away: byName.get(String(g.away).toLowerCase()) }))
      .filter((g) => g.home && g.away && g.home !== g.away);
    if (games.some((g) => g.home === teamKey || g.away === teamKey)) {
      const realRow = computeStandings(raw, { asOf: '9999-12-31', extras: false }).find((r) => r.team.toLowerCase() === entryOf(teamKey).team);
      const real = realRow && realRow.games ? { w: realRow.wins, l: realRow.losses, t: realRow.ties } : null;
      return { schedule: games, source: 'schedule', real };
    }
  } catch (err) {
    console.warn('[arcade] schedule not loaded; making one', err);
  }
  const year = String(seasonId).slice(0, 4);
  return { schedule: roundRobin(keys, { start: formatForSeason(seasonId) === 'summer' ? `${year}-06-02` : `${year}-09-13` }), source: 'generated', real: null };
}

async function startSeason() {
  const st = S.setup;
  const you = entryOf(st.you);
  if (!you) return;
  const old = S.arcade.season;
  if (old && !old.closed && !(await confirmModal('Start over? The season in progress will be dropped.', { confirmLabel: 'Start a new one' }))) return;
  $('arGo').disabled = true;
  const { schedule, source, real } = await seasonSchedule(you.seasonId, you.key);
  const sea = newSeason({
    seasonId: you.seasonId, format: formatForSeason(you.seasonId), team: you.key, schedule, source, real,
    settings: { innings: st.innings, difficulty: st.difficulty, assist: st.assist, zoom: st.zoom, weather: st.weather }
  });
  advance(sea, seasonSim(sea.format));
  S.arcade.season = sea;
  await persist();
  renderSeasonHub();
}

/** Your arcade game is over: record it, move the calendar to your next game, save. */
function recordSeasonGame(g) {
  const sea = S.arcade.season;
  const idx = S.seasonIdx;
  if (!sea || idx === null) return '';
  const game = sea.games[idx];
  const mineHome = game.home === sea.team;
  recordSeasonResult(sea, idx, g.score[1], g.score[0], 'arcade');
  advance(sea, seasonSim(sea.format));
  persist();
  const r = myRecord(sea);
  const row = seasonStandings(sea).find((x) => x.team === sea.team);
  const us = mineHome ? g.score[1] : g.score[0];
  const them = mineHome ? g.score[0] : g.score[1];
  return `${us > them ? 'A win' : us < them ? 'A loss' : 'A tie'}. ${capWords(entryOf(sea.team).team)} ${r.w}-${r.l}${r.t ? `-${r.t}` : ''}, ${ordinalOf(row?.rank || 0)} place.${sea.done ? ' The regular season is over.' : ''}`;
}

const ordinalOf = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10 < 4 ? n % 10 : 0]}`;

function playSeasonGame() {
  const sea = S.arcade.season;
  const idx = nextMineIdx(sea);
  if (idx < 0) return;
  const game = sea.games[idx];
  const mineHome = game.home === sea.team;
  const oppKey = mineHome ? game.away : game.home;
  const mine = sideFor(entryOf(sea.team), sea.format, { pitcher: $('arSeaPitch')?.value || '' });
  const theirs = sideFor(entryOf(oppKey), sea.format, { avoid: mine.color });
  const away = mineHome ? theirs : mine;
  const home = mineHome ? mine : theirs;
  if (away.color === home.color) away.color = '#9aa0a6';
  S.tour = null;
  S.seasonIdx = idx;
  const set = sea.settings;
  launch({
    away, home, human: mineHome ? 1 : 0, innings: set.innings, difficulty: set.difficulty, assist: set.assist,
    weather: set.weather, zoom: set.zoom, park: formatOf(sea.format).park
  });
}

async function simSeasonGames({ all = false } = {}) {
  const sea = S.arcade.season;
  const sim = seasonSim(sea.format);
  do {
    const idx = nextMineIdx(sea);
    if (idx < 0) break;
    const g = sea.games[idx];
    const [hs, as] = sim(g.home, g.away);
    recordSeasonResult(sea, idx, hs, as, 'sim');
    advance(sea, sim);
  } while (all);
  if (nextMineIdx(sea) < 0) simSeasonOthers(sea, sim, { all: true });
  await persist();
  renderSeasonHub();
}

/** The regular season is over: the final standings seed a tournament. */
async function seasonToPlayoffs() {
  const sea = S.arcade.season;
  const old = S.arcade.run;
  if (old && !old.closed && !(await confirmModal('This replaces the tournament in progress with these playoffs.', { confirmLabel: 'Start the playoffs' }))) return;
  const rows = seasonStandings(sea).map((r) => ({ team: r.team, w: r.w, l: r.l, t: r.t }));
  const run = newRun({
    seasonId: sea.seasonId, format: sea.format, team: sea.team, standings: rows, seedSource: 'season', settings: sea.settings
  });
  S.arcade.run = run;
  simOthers(run, simCpuGame);
  sea.closed = true;
  await persist();
  renderHub();
}

async function dropSeason() {
  if (!(await confirmModal('Drop this season? It can\'t be picked up again.', { confirmLabel: 'Drop it' }))) return;
  S.arcade.season = null;
  await persist();
  renderSetup();
}

function renderSeasonHub({ retry = true } = {}) {
  const sea = S.arcade.season;
  if (!sea) { renderSetup(); return; }
  show('arSeasonHub');
  const logo = (key) => {
    const src = logo8(`logos/${entryOf(key)?.team}.png`);
    return src ? `<img class="ar-logo is-lg" src="${src}" alt="">` : `<span class="ar-sw" style="background:${esc(colorOf(entryOf(key)?.team))}"></span>`;
  };
  const rec = myRecord(sea);
  const table = seasonStandings(sea);
  const me = table.find((r) => r.team === sea.team);
  const mineGames = sea.games.map((g, i) => ({ g, i })).filter(({ g }) => g.home === sea.team || g.away === sea.team);
  const idx = nextMineIdx(sea);
  const playedN = mineGames.filter(({ g }) => g.played).length;
  let next = '';
  if (idx >= 0) {
    const g = sea.games[idx];
    const home = g.home === sea.team;
    const opp = home ? g.away : g.home;
    const oppRow = table.find((r) => r.team === opp);
    next = `<div class="ar-tour-next">
      <p class="ar-tour-k">GAME ${playedN + 1} OF ${mineGames.length}${g.date ? ` · ${esc(dayText(g.date).toUpperCase())}` : ''}</p>
      <p class="ar-tour-vs">${logo(sea.team)}<span>${esc(teamName(sea.team))} ${rec.w}-${rec.l}${rec.t ? `-${rec.t}` : ''}</span><b>${home ? 'VS' : 'AT'}</b><span>${esc(teamName(opp))} ${oppRow ? `${oppRow.w}-${oppRow.l}${oppRow.t ? `-${oppRow.t}` : ''}` : ''}</span>${logo(opp)}</p>
      <p class="ar-tour-k">${home ? 'You\'re home (bat last).' : 'You\'re away (bat first).'}</p>
      <div class="aces-field"><label class="aces-label" for="arSeaPitch">Your pitcher</label>
        <span class="aces-select-wrap"><select class="aces-select" id="arSeaPitch">${pitcherOptions(entryOf(sea.team))}</select></span></div>
      <div class="ar-actions">
        <button class="aces-btn is-primary" type="button" id="arSeaPlay">Play ball</button>
        <button class="aces-btn" type="button" id="arSeaSim">Sim this game</button>
        <button class="aces-btn" type="button" id="arSeaSimAll">Sim the rest of the season</button>
      </div>
    </div>`;
  } else {
    next = `<div class="ar-tour-champ">REGULAR SEASON OVER: ${esc(ordinalOf(me?.rank || 0).toUpperCase())} PLACE, ${rec.w}-${rec.l}${rec.t ? `-${rec.t}` : ''}</div>
      ${sea.closed ? '' : '<div class="ar-actions"><button class="aces-btn is-primary" type="button" id="arSeaPlayoffs">Start the playoffs</button></div>'}`;
  }
  const rows = table.map((r) => `<tr${r.team === sea.team ? ' class="is-mine"' : ''}>
    <td>${r.rank}</td><td>${esc(teamName(r.team))}</td><td>${r.w}</td><td>${r.l}</td><td>${r.t}</td>
    <td>${r.w + r.l + r.t ? r.pct.toFixed(3).replace(/^0/, '') : '.000'}</td><td>${r.gb === 0 || r.gb === '0' ? '-' : esc(String(r.gb))}</td><td>${r.rf}</td><td>${r.ra}</td></tr>`).join('');
  const sched = mineGames.map(({ g, i }) => {
    const home = g.home === sea.team;
    const opp = home ? g.away : g.home;
    let res = '';
    if (g.played) {
      const us = home ? g.hs : g.as;
      const them = home ? g.as : g.hs;
      res = `<b class="${us > them ? 'is-w' : us < them ? 'is-l' : ''}">${us > them ? 'W' : us < them ? 'L' : 'T'} ${us}-${them}</b>${g.played === 'sim' ? ' <span class="ar-dim">sim</span>' : ''}`;
    }
    return `<li${i === idx ? ' class="is-next"' : ''}><span class="ar-dim">${esc(dayText(g.date))}</span> ${home ? 'vs' : 'at'} ${esc(teamName(opp))} ${res}</li>`;
  }).join('');
  const realLine = sea.real ? ` · REAL ${esc(seasonLabel(sea.seasonId).toUpperCase())}: ${sea.real.w}-${sea.real.l}${sea.real.t ? `-${sea.real.t}` : ''}` : '';
  $('arSeasonHub').innerHTML = `
    <div class="ar-tour">
      <p class="ar-tour-k">${esc(seasonLabel(sea.seasonId).toUpperCase())} SEASON · ${sea.source === 'schedule' ? 'THE REAL SCHEDULE' : 'A ROUND ROBIN'}</p>
      <h2 class="ar-tour-title">${logo(sea.team)} ${esc(teamName(sea.team).toUpperCase())} <span>${rec.w}-${rec.l}${rec.t ? `-${rec.t}` : ''} · ${esc(ordinalOf(me?.rank || 0).toUpperCase())}</span></h2>
      <p class="ar-tour-status">${me && me.gb ? `${esc(String(me.gb))} games back` : 'In first place'}${realLine}</p>
      ${next}
      <h3 class="ar-tour-h">STANDINGS</h3>
      <div class="ar-sea-table-wrap"><table class="ar-sea-table">
        <thead><tr><th></th><th>TEAM</th><th>W</th><th>L</th><th>T</th><th>PCT</th><th>GB</th><th>RF</th><th>RA</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <h3 class="ar-tour-h">YOUR SCHEDULE</h3>
      <ol class="ar-tour-games ar-sea-sched">${sched}</ol>
      <div class="ar-actions">
        <button class="aces-btn" type="button" id="arSeaSetup">Main menu</button>
        ${sea.closed ? '' : '<button class="aces-btn" type="button" id="arSeaDrop">Drop this season</button>'}
      </div>
    </div>`;
  $('arSeaPlay')?.addEventListener('click', () => { S.sfx.unlock(); playSeasonGame(); });
  $('arSeaSim')?.addEventListener('click', () => simSeasonGames());
  $('arSeaSimAll')?.addEventListener('click', async () => {
    if (await confirmModal('Sim the rest of your games?', { confirmLabel: 'Sim them' })) simSeasonGames({ all: true });
  });
  $('arSeaPlayoffs')?.addEventListener('click', seasonToPlayoffs);
  $('arSeaSetup').addEventListener('click', () => renderSetup());
  $('arSeaDrop')?.addEventListener('click', dropSeason);
  $('arSeasonHub').querySelector('.is-next')?.scrollIntoView({ block: 'nearest' });
  if (retry) {
    setTimeout(() => {
      if ($('arSeasonHub').hidden || !$('arSeasonHub').querySelector('.ar-sw')) return;
      const pick = $('arSeaPitch')?.value;
      renderSeasonHub({ retry: false });
      if (pick && $('arSeaPitch')) $('arSeaPitch').value = pick;
    }, 500);
  }
}

// ---------------------------------------------------------------------------
// Final
// ---------------------------------------------------------------------------

function finish() {
  const g = S.game;
  if (!g || $('arGame').hidden) return;
  cancelAnimationFrame(S.raf);
  S.pad.enabled = false;
  document.body.classList.remove('ar-playing');
  const tourDone = S.tour ? recordTournamentGame(g) : S.seasonIdx !== null ? recordSeasonGame(g) : null;
  if (!S.tour && S.seasonIdx === null) saveResult(g);
  show('arFinal');
  const n = Math.max(g.innings, g.line[0].length, g.line[1].length);
  const cells = (i) => Array.from({ length: n }, (_, k) => `<td>${g.line[i][k] ?? (k < g.line[i].length ? 0 : 'x')}</td>`).join('');
  const lineRow = (t, i) => `<tr><th scope="row"><span class="ar-sw" style="background:${esc(t.color)}"></span>${esc(t.name)}</th>${cells(i)}<td><b>${g.score[i]}</b></td><td>${t.hits}</td></tr>`;
  const box = (t) => {
    // Everyone who got in the game, subs included (taken out: dimmed).
    const rows = t.appeared.map((id) => {
      const p = t.roster[id];
      const s = t.box[id];
      const out = t.removed.includes(id);
      return `<tr${out ? ' class="ar-subbed"' : ''}><th scope="row">${p.number ? `<span class="ar-dim">#${esc(p.number)}</span> ` : ''}${esc(p.name)}</th><td>${s.ab}</td><td>${s.r}</td><td>${s.h}</td><td>${s.rbi}</td><td>${s.hr}</td><td>${s.bb}</td><td>${s.so}</td></tr>`;
    }).join('');
    const pitching = t.pitOrder.map((id) => {
      const L = t.pitLines[id];
      return `${esc(t.roster[id].name)}, ${ipText(L.outs)} IP, ${L.r} R, ${L.h} H, ${L.bb} BB, ${L.so} SO, ${L.pitches} pitches`;
    }).join('; ');
    return `<div class="aces-table-wrap"><table class="aces-table ar-box"><caption>${esc(t.name)}</caption>
      <thead><tr><th scope="col">Batter</th><th>AB</th><th>R</th><th>H</th><th>RBI</th><th>HR</th><th>BB</th><th>SO</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p class="ar-note">Pitching: ${pitching}</p>`;
  };
  let head = 'Final';
  if (g.human !== null) {
    const mine = g.score[g.human];
    const theirs = g.score[1 - g.human];
    head = mine > theirs ? 'You win!' : mine < theirs ? 'You lose' : 'Tie game';
  }
  const rec = readRecord();
  $('arFinal').innerHTML = `
    <div class="aces-card ar-card">
      <h2 class="aces-card-title">${esc(head)}</h2>
      <div class="aces-table-wrap"><table class="aces-table ar-line">
        <thead><tr><th scope="col"></th>${Array.from({ length: n }, (_, k) => `<th>${k + 1}</th>`).join('')}<th>R</th><th>H</th></tr></thead>
        <tbody>${lineRow(g.teams[0], 0)}${lineRow(g.teams[1], 1)}</tbody></table></div>
      ${tourDone ? `<p class="ar-tour-line">${esc(tourDone)}</p>` : ''}
      <div class="ar-actions">
        ${S.tour ? '<button class="aces-btn is-primary" type="button" id="arToHub">Back to the tournament</button>'
    : S.seasonIdx !== null ? '<button class="aces-btn is-primary" type="button" id="arToSeason">Back to the season</button>' : `
        <button class="aces-btn is-primary" type="button" id="arAgain">Rematch</button>
        <button class="aces-btn" type="button" id="arNew">New matchup</button>`}
      </div>
      ${g.human !== null && !S.tour && S.seasonIdx === null ? `<p class="ar-note">Your arcade record on this device: <strong>${rec.w}-${rec.l}${rec.t ? `-${rec.t}` : ''}</strong></p>` : ''}
    </div>
    <div class="aces-card ar-card">${box(g.teams[0])}${box(g.teams[1])}</div>
    <div class="aces-card ar-card"><h2 class="aces-card-title">Play-by-play</h2><ol class="ar-log">${g.log.map((l) => `<li><span class="ar-dim">${l.half ? 'B' : 'T'}${l.inning}</span> ${esc(l.text)}</li>`).join('')}</ol></div>`;
  $('arAgain')?.addEventListener('click', () => startGame());
  $('arNew')?.addEventListener('click', () => { S.game = null; renderSetup(); });
  $('arToHub')?.addEventListener('click', () => { S.game = null; S.tour = null; renderHub(); });
  $('arToSeason')?.addEventListener('click', () => { S.game = null; S.seasonIdx = null; renderSeasonHub(); });
}

function quit() {
  cancelAnimationFrame(S.raf);
  S.game = null;
  S.pad.enabled = false;
  document.body.classList.remove('ar-playing');
  // Quitting a tournament game doesn't count it: it's still your next game.
  if (S.tour) { S.tour = null; renderHub(); return; }
  if (S.seasonIdx !== null) { S.seasonIdx = null; renderSeasonHub(); return; }
  renderSetup();
}

function updateSoundBtn() {
  $('arSound').textContent = S.sfx.on ? 'Sound on' : 'Sound off';
  $('arSound').setAttribute('aria-pressed', String(S.sfx.on));
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

const { user, profile, impersonating } = await initPage({ title: 'Backyard Aces Arcade' });
S.profile = profile;
// During View As, keep the admin's tournament off the viewed person's account (browser only).
S.uid = user && !impersonating ? user.uid : '';
S.pad = new Pad({ dpad: $('arDpad'), a: $('arA'), b: $('arB'), start: $('arStart') });
S.pad.enabled = false;
S.menu = new ManageMenu($('arMenu'), { onClose: menuClosed, onQuit: quit });
$('arPause').addEventListener('click', togglePause);
$('arQuit').addEventListener('click', quit);
$('arSound').addEventListener('click', () => { S.sfx.toggle(); updateSoundBtn(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && S.game && !S.game.paused && !S.game.over) togglePause(); });
// The pixel font, before the first frame draws text with it.
document.fonts?.load?.('10px "Press Start 2P"').catch(() => {});

try {
  S.pool = await loadSimPool();
} catch (err) {
  console.error('[arcade]', err);
}
if (S.pool?.league && !S.pool.league.est) S.pool.league = reviveLeague(S.pool.league);
try {
  S.arcade = await loadArcade(S.uid);
} catch (err) {
  console.error('[arcade] saved tournament not loaded', err);
}
// Every season with rosters (this season's first, then summer, and so on), teams A to Z.
const rostered = S.pool?.seasons || [];
S.teams = (S.pool?.teams || []).filter((t) => rostered.includes(t.seasonId) && t.ids.length >= SLOTS.length)
  .sort((a, b) => (a.seasonId === S.pool.seasonId ? -1 : 0) - (b.seasonId === S.pool.seasonId ? -1 : 0)
    || rostered.indexOf(a.seasonId) - rostered.indexOf(b.seasonId) || a.team.localeCompare(b.team));
if (S.teams.length < 1) {
  $('arSetup').innerHTML = '<div class="aces-card"><p class="aces-empty">The arcade needs this season\'s rosters. Check back once they\'re set.</p></div>';
  show('arSetup');
} else {
  const seasons = [...new Set(S.teams.map((t) => t.seasonId))].map(seasonLabel);
  $('arSeason').textContent = `${seasons.join(' and ')} rosters, rated from their real stats`;
  renderSetup();
}
pageReady();
