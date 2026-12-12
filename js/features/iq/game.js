// js/features/iq/game.js
// Softball IQ: the page. Base Running IQ (mode 'run') and Defense IQ (mode
// 'def') share it. A daily set of five plays, the same for everyone and
// scored out of 200 each (1,000 a day), plus endless practice.
//
//   mountIq({ root, mode, user, store })
//
// The plays: scenarios.js. Playing them out: engine.js. Drawing: view.js.
// Saving and leaderboards: store.js (Firebase), or none (practice only).
// This browser keeps the day's progress (acesIq.{mode}.v1) so a set can't be
// replayed for a better score, and a half-played set picks up where it left off.

import {
  DT, createPlay, step, userGo, userBack, userThrow, gradeRun, gradeDef, runsCounted,
  BASES, BASE_NAMES, isOF, runnerXY
} from './engine.js';
import { dailySet, practicePlay, RUN_TEMPLATES, DEF_TEMPLATES } from './scenarios.js';
import { IqView } from './view.js';

const MODES = {
  run: {
    name: 'Base Running IQ', short: 'Base Running', store: 'acesIq.run.v1',
    intro: 'You\'re the runner marked YOU. The ball\'s hit: tap GO to run, BACK to stop or get back to the bag. Tap GO again while you\'re running to keep going.',
    url: 'iq-baserunning.html'
  },
  def: {
    name: 'Defense IQ', short: 'Defense', store: 'acesIq.def.v1',
    intro: 'You\'re whoever the ball is hit to. Pick your throw before the ball gets to you: first, second, third, home, the cutoff man, or hold it.',
    url: 'iq-defense.html'
  }
};

// The daily puzzles' shared day count (js/pages/games.js), and Softball IQ's #1.
const LAUNCH = [2026, 0, 6];
const IQ_FIRST = [2026, 11, 12];
const dayOf = (ymd) => {
  const start = new Date(...LAUNCH).setHours(0, 0, 0, 0);
  const d = new Date(...ymd).setHours(0, 0, 0, 0);
  return Math.max(1, Math.floor((d - start) / 86400000) + 1);
};
export function dayNumber() {
  const start = new Date(...LAUNCH).setHours(0, 0, 0, 0);
  const now = new Date().setHours(0, 0, 0, 0);
  return Math.max(1, Math.floor((now - start) / 86400000) + 1);
}
const iqNumber = (day) => day - dayOf(IQ_FIRST) + 1;

const PARK_NAMES = { senior: 'Senior Field (fall, 9 fielders)', dreams: 'Field of Dreams (summer, 10 fielders)' };
const OUTS = ['No outs', '1 out', '2 outs'];
const ORD = ['home', '1st', '2nd', '3rd', 'home'];
const SQ = { good: '\u{1F7E9}', ok: '\u{1F7E8}', bad: '\u{1F7E5}' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const square = (pts) => (pts >= 150 ? SQ.good : pts >= 90 ? SQ.ok : SQ.bad);
const tone = (pts) => (pts >= 150 ? 'is-good' : pts >= 90 ? 'is-ok' : 'is-bad');

function loadLocal(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
function saveLocal(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } }

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

function situation(sc, mode) {
  const on = sc.runners.filter((r) => r.start > 0);
  const you = sc.runners.find((r) => r.user);
  const bases = on.map((r) => r.start);
  const parts = [];
  if (mode === 'run') {
    parts.push(you.start === 0 ? `You're the batter (${you.speedLabel} runner): you run to first by yourself, tap GO to take another base` : `You're on ${ORD[you.start]} (${you.speedLabel} runner)`);
    const others = on.filter((r) => !r.user).map((r) => ORD[r.start]);
    if (others.length) parts.push(`Teammate on ${others.join(' and ')}`);
    else if (you.start > 1) parts.push('Nobody else on');
    const ofs = sc.slots.filter(isOF).map((s) => `${s} ${sc.fielders[s].armLabel}`);
    parts.push(`Outfield arms: ${ofs.join(', ')}`);
  } else {
    parts.push(bases.length ? `Runner${bases.length > 1 ? 's' : ''} on ${bases.sort().map((b) => {
      const r = on.find((x) => x.start === b);
      return `${ORD[b]}${r.speedLabel === 'fast' ? ' (fast)' : r.speedLabel === 'slow' ? ' (slow)' : ''}`;
    }).join(', ')}` : 'Bases empty');
    parts.push('You: whoever it\'s hit to');
  }
  if (sc.ofShift <= -25) parts.push('Outfield playing shallow');
  else if (sc.ofShift >= 5) parts.push('Outfield playing deep');
  return parts;
}

function policyText(p, sc, hit) {
  const you = sc.runners.find((r) => r.user);
  if (p.type === 'hold') return 'Stay on the bag';
  const b = Math.min(4, you.start + p.k);
  const take = b === 4 ? 'score' : `take ${BASE_NAMES[b]}`;
  if (p.type === 'contact') return you.start === 0 ? (b === 1 ? 'Run hard and hold at first' : `Run hard out of the box and ${take}`) : `Go on contact and ${take}`;
  if (p.type === 'tag') return hit.caught ? `Tag up, then ${take}` : hit.air ? `Freeze until it drops, then ${take}` : `Go and ${take}`;
  return `Wait, then ${take} when they throw to another base`;
}

const CHOICE = { 1: 'Throw to first', 2: 'Throw to second', 3: 'Throw to third', 4: 'Throw home', cut: 'Hit the cutoff man', hold: 'Hold the ball' };
const CHOICE_SHORT = { 1: '1st', 2: '2nd', 3: '3rd', 4: 'Home', cut: 'Cutoff', hold: 'Hold' };

/** What happened on a play: outs, runs, where everyone ended up. */
function outcomeText(g) {
  const bits = [];
  const how = { force: 'forced out at', tag: 'tagged out at', appeal: 'doubled off', fly: 'caught' };
  for (const o of g.outList) {
    const r = g.runners[o.runner];
    if (o.how === 'fly') continue;
    const who = r.start === 0 ? 'Batter' : `Runner from ${ORD[r.start]}`;
    bits.push(`${who} ${how[o.how]} ${BASE_NAMES[o.base]}`);
  }
  const runs = runsCounted(g);
  const crossed = g.scored.length;
  if (runs) bits.push(`${runs} run${runs > 1 ? 's' : ''} score${runs > 1 ? '' : 's'}`);
  else if (crossed) bits.push('the run doesn\'t count (third out)');
  if (g.outs >= 3) bits.push('inning over');
  else {
    const on = g.runners.filter((r) => !r.out && !r.scored).map((r) => Math.floor(r.pos + 1e-6)).filter((b) => b >= 1 && b <= 3).sort();
    bits.push(on.length ? `runners on ${on.map((b) => ORD[b]).join(' and ')}` : 'bases empty');
  }
  const s = bits.join(', ');
  return s.charAt(0).toUpperCase() + s.slice(1) + '.';
}

function runResultText(g) {
  const u = g.runners.find((r) => r.user);
  const m = (x) => (x !== null && x !== undefined && Number.isFinite(x) ? ` by ${Math.abs(x).toFixed(1)}s` : '');
  if (u.out) {
    const ev = g.events.find((e) => e.type === 'out' && e.user);
    if (u.outHow === 'appeal') return `Doubled off ${BASE_NAMES[u.outBase]}: you left before the catch and the throw beat you back.`;
    if (u.outHow === 'force') return `Forced out at ${BASE_NAMES[u.outBase]}${m(ev?.margin)}.`;
    if (u.outHow === 'fly') return 'Caught. You\'re out.';
    return `Out at ${BASE_NAMES[u.outBase]}${m(ev?.margin)}.`;
  }
  if (u.scored) {
    const safe = g.events.filter((e) => e.type === 'safe' && e.user && e.base === 4).pop();
    return runsCounted(g) || g.outs < 3 ? `You scored${safe ? m(safe.margin) : ''}!` : 'You crossed the plate, but the third out came first.';
  }
  const b = Math.floor(u.pos + 1e-6);
  const safe = g.events.filter((e) => e.type === 'safe' && e.user && e.base === b).pop();
  if (b === u.start) return g.outs >= 3 ? 'Inning over.' : `You stayed at ${BASE_NAMES[b]}.`;
  return `Safe at ${BASE_NAMES[b]}${safe ? m(safe.margin) : ''}.`;
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function mountIq({ root, mode, user = null, store = null }) {
  const M = MODES[mode];
  const S = {
    mode, M, user, store, day: dayNumber(), daily: false, plays: [], idx: 0, results: [],
    g: null, phase: 'home', raf: 0, last: 0, acc: 0, speed: 1, preStart: 0, seenEvents: 0,
    replay: false, grade: null, practice: { park: 'mix', key: '', speed: 1 }, practiceN: 0, practiceTotal: 0, boards: null
  };

  root.innerHTML = `
    <section class="iq-home" id="iqHome"></section>
    <section class="iq-game" id="iqGame" hidden>
      <div class="iq-top" id="iqTop"></div>
      <div class="iq-stage">
        <canvas class="iq-canvas" id="iqCanvas" aria-label="The field"></canvas>
        <div class="iq-card" id="iqCard" hidden></div>
      </div>
      <p class="iq-hint" id="iqHint" aria-live="polite"></p>
      <div class="iq-controls" id="iqControls"></div>
    </section>
    <section class="iq-final" id="iqFinal" hidden></section>`;
  const $ = (id) => root.querySelector(`#${id}`);
  S.view = new IqView($('iqCanvas'));

  // ---- Home ---------------------------------------------------------------

  function local() {
    const v = loadLocal(M.store);
    return v && v.day === S.day ? v : { day: S.day, results: [], done: false };
  }

  async function renderHome() {
    show('iqHome');
    const L = local();
    let remote = null;
    if (store && user) remote = await store.loadDay(S.day).catch(() => null);
    if (remote?.complete && !L.done) {
      L.results = remote.plays || [];
      L.done = true;
      L.total = remote.score;
      saveLocal(M.store, L);
    } else if (L.done && !remote && store && user) {
      // Finished here but the save didn't land (signed out, offline, rules not live yet): save it now.
      S.saving = saveRemote({ ...L, total: L.results.reduce((a, r) => a + r.pts, 0) });
      await S.saving;
    }
    const n = L.results.length;
    const total = L.results.reduce((a, r) => a + r.pts, 0);
    const templates = mode === 'def' ? DEF_TEMPLATES : RUN_TEMPLATES;
    $('iqHome').innerHTML = `
      <div class="aces-card iq-daily">
        <div class="iq-daily-head">
          <div>
            <span class="iq-kick">Daily #${iqNumber(S.day)}</span>
            <h2>Today's five plays</h2>
          </div>
          ${L.done ? `<div class="iq-big ${tone(total / 5)}">${total}<small>/1000</small></div>` : ''}
        </div>
        <p class="iq-intro">${esc(M.intro)}</p>
        <ul class="iq-rules">
          <li>Five plays, the same for everyone, 200 points each.</li>
          <li>The ${mode === 'run' ? 'right read plus a quick jump' : 'right throw, decided before the ball gets to you,'} scores best.</li>
          <li>Slow pitch rules: no leading off, no stealing. Fall plays at Senior Field, summer at Field of Dreams.</li>
        </ul>
        ${L.done ? `<p class="iq-squares" aria-label="Today's plays">${L.results.map((r) => `<span class="iq-sq ${tone(r.pts)}" title="${r.pts}">${r.pts}</span>`).join('')}</p>
            <div class="iq-row"><button class="aces-btn is-primary" type="button" data-act="results">See today's results</button>
            <button class="aces-btn" type="button" data-act="share">Share</button></div>`
          : `<div class="iq-row"><button class="aces-btn is-primary iq-go" type="button" data-act="daily">${n ? `Keep going: play ${n + 1} of 5` : 'Play today\'s five'}</button></div>`}
        ${!user ? '<p class="iq-note"><a href="signin.html">Sign in</a> to save your score and show up on the leaderboard.</p>' : ''}
      </div>

      <div class="aces-card iq-practice">
        <h2>Practice</h2>
        <p class="iq-note">As many plays as you want. Nothing saved.</p>
        <div class="iq-form">
          <label>Situation
            <select class="aces-select" id="iqPKey"><option value="">Any</option>${templates.map((t) => `<option value="${t.key}"${S.practice.key === t.key ? ' selected' : ''}>${esc(t.title)}</option>`).join('')}</select>
          </label>
          <label>Field
            <select class="aces-select" id="iqPPark">
              <option value="mix">Both</option>
              <option value="senior"${S.practice.park === 'senior' ? ' selected' : ''}>Fall: Senior Field</option>
              <option value="dreams"${S.practice.park === 'dreams' ? ' selected' : ''}>Summer: Field of Dreams</option>
            </select>
          </label>
          <label>Speed
            <select class="aces-select" id="iqPSpeed">
              <option value="1">Game speed</option>
              <option value="0.65"${S.practice.speed < 1 ? ' selected' : ''}>Slow motion</option>
            </select>
          </label>
        </div>
        <button class="aces-btn iq-go" type="button" data-act="practice">Practice</button>
      </div>

      <div class="aces-card iq-boards"><h2>Leaderboard</h2><p class="iq-note">Loading...</p></div>

      <details class="aces-card iq-how">
        <summary>How it's scored</summary>
        ${mode === 'run' ? `<p>Each play is replayed every other way you could have run it: staying put, going on contact, tagging up, going on the throw, and how many bases. The best of those is the right read.</p>
          <p>Match the best result: 150 points, plus up to 50 for your jump (how quickly you went once it was time to go). Safe but short of the best: 70 to 130. Thrown out going for a base you could have had with a better jump: 55. Thrown out being greedy: 15. Doubled off: 10.</p>`
        : `<p>Each play is replayed with every throw you could have made. Each result is valued by runs scored plus the runs the offense can still expect from the outs and runners left (run expectancy).</p>
          <p>Up to 170 points for how your throw compares with the best and worst choices, and up to 30 for deciding before the ball got to you.</p>`}
      </details>`;
    renderBoards();
  }

  async function renderBoards() {
    const box = root.querySelector('section:not([hidden]) .iq-boards');
    if (!box) return;
    if (!store) { box.innerHTML = '<h2>Leaderboard</h2><p class="iq-note">Leaderboards need the site\'s sign-in.</p>'; return; }
    try {
      const b = await store.boards(S.day);
      const row = (r, i, val) => `<li${user && r.uid === user.uid ? ' class="is-me"' : ''}><span class="iq-rank">${i + 1}</span><span class="iq-name">${esc(r.name)}</span><b>${val}</b></li>`;
      box.innerHTML = `<h2>Leaderboard</h2>
        <div class="iq-board-cols">
          <div><h3>Today</h3>${b.today.length ? `<ol>${b.today.map((r, i) => row(r, i, r.score)).join('')}</ol>` : '<p class="iq-note">Nobody yet today.</p>'}</div>
          <div><h3>Best day</h3>${b.best.length ? `<ol>${b.best.map((r, i) => row(r, i, r.score)).join('')}</ol>` : '<p class="iq-note">Nobody yet.</p>'}</div>
          <div><h3>Average <small>(3+ days)</small></h3>${b.avg.length ? `<ol>${b.avg.map((r, i) => row(r, i, r.score)).join('')}</ol>` : '<p class="iq-note">Nobody yet.</p>'}</div>
        </div>`;
    } catch (err) {
      console.warn('[iq] leaderboard', err);
      box.innerHTML = '<h2>Leaderboard</h2><p class="iq-note">Couldn\'t load the leaderboard.</p>';
    }
  }

  // ---- Flow ---------------------------------------------------------------

  function show(id) {
    for (const s of ['iqHome', 'iqGame', 'iqFinal']) $(s).hidden = s !== id;
    if (id !== 'iqGame') stopLoop();
  }

  function startDaily() {
    const L = local();
    if (L.done) { renderFinal(); return; }
    S.daily = true;
    S.speed = 1;
    S.plays = dailySet(mode, S.day);
    S.results = L.results.slice();
    S.idx = S.results.length;
    show('iqGame');
    loadPlay(S.plays[S.idx]);
  }

  function startPractice() {
    S.daily = false;
    S.practice.key = $('iqPKey').value;
    S.practice.park = $('iqPPark').value;
    S.practice.speed = Number($('iqPSpeed').value) || 1;
    S.speed = S.practice.speed;
    show('iqGame');
    nextPractice();
  }

  function nextPractice() {
    const play = practicePlay(mode, { park: S.practice.park, key: S.practice.key || null, seed: (Date.now() ^ (S.practiceN * 2654435761)) >>> 0 });
    S.practiceN += 1;
    S.plays = [play];
    S.idx = 0;
    loadPlay(play);
  }

  function loadPlay(play) {
    S.play = play;
    S.g = createPlay(play.sc);
    S.view.setPark(play.sc.park);
    S.view.clearCalls();
    S.phase = 'brief';
    S.replaying = false;
    S.seenEvents = 0;
    renderTop();
    renderControls();
    $('iqHint').textContent = '';
    const sit = situation(play.sc, mode);
    card(`
      <span class="iq-kick">${S.daily ? `Play ${S.idx + 1} of 5` : 'Practice'} \u00B7 ${esc(PARK_NAMES[play.sc.park])}</span>
      <h2>${esc(play.title)}</h2>
      <p class="iq-sit"><b>${OUTS[play.sc.outs]}</b></p>
      <ul class="iq-sit-list">${sit.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
      <button class="aces-btn is-primary iq-go" type="button" data-act="ready">Ready</button>
      <p class="iq-note">${mode === 'run' ? 'Keys: right arrow or space = GO, left arrow = BACK' : 'Keys: arrows (up 2nd, left 3rd, right 1st, down home), C cutoff, H hold'}</p>`);
    draw();
  }

  function ready() {
    card(null);
    S.phase = 'pitch';
    S.preStart = performance.now();
    $('iqHint').textContent = mode === 'run' ? 'Here\'s the pitch...' : 'Here\'s the pitch. Be ready.';
    startLoop();
  }

  // ---- The loop -----------------------------------------------------------

  function startLoop() {
    stopLoop();
    S.last = performance.now();
    S.acc = 0;
    const tick = (now) => {
      S.raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - S.last) / 1000);
      S.last = now;
      if (S.phase === 'pitch') {
        const pre = (now - S.preStart) / (1100 / S.speed);
        if (pre >= 1) {
          S.phase = S.replaying ? 'replay' : 'live';
          if (!S.replaying) { hintLive(); renderControls(); }
        }
        else { draw(pre, now); return; }
      }
      if (S.phase === 'live' || S.phase === 'replay') {
        S.acc += dt * S.speed;
        while (S.acc >= DT && !S.g.done) { step(S.g, DT); S.acc -= DT; }
        watchEvents(now);
        if (S.phase === 'live') { hintLive(); syncControls(); }
        draw(null, now);
        if (S.g.done) {
          S.phase = S.phase === 'replay' ? 'replayEnd' : 'ending';
          S.endAt = now;
        }
        return;
      }
      if (S.phase === 'ending' || S.phase === 'replayEnd') {
        draw(null, now);
        if (now - S.endAt > 900) {
          if (S.phase === 'ending') finishPlay();
          else { S.phase = 'result'; S.replaying = false; card(S.resultHtml); }
        }
        return;
      }
      draw(null, now);
      if (S.phase === 'brief' || S.phase === 'result') stopLoop();
    };
    S.raf = requestAnimationFrame(tick);
  }
  function stopLoop() { if (S.raf) cancelAnimationFrame(S.raf); S.raf = 0; }

  function draw(pre = null, now = performance.now()) {
    S.view.draw(S.g, { mode, pre: S.phase === 'brief' ? 0 : pre, now, replay: !!S.replaying });
  }

  function watchEvents(now) {
    const ev = S.g.events;
    for (; S.seenEvents < ev.length; S.seenEvents += 1) {
      const e = ev[S.seenEvents];
      if (e.type === 'out') {
        const r = S.g.runners[e.runner];
        const at = e.how === 'fly' ? S.g.hit.land : BASES[e.base] || runnerXY(r.pos);
        S.view.call(e.how === 'fly' ? 'CAUGHT' : 'OUT', at, '#ff7a6b', now);
      } else if (e.type === 'safe') S.view.call('SAFE', BASES[e.base], '#7be08f', now);
      else if (e.type === 'score') S.view.call('RUN', BASES[4], '#ffd84a', now);
      else if (e.type === 'land') S.view.call('IT DROPS', S.g.hit.land, '#ffffff', now);
    }
  }

  function hintLive() {
    const g = S.g;
    if (mode === 'run') {
      const u = g.runners.find((r) => r.user);
      let t = 'GO to run, BACK to stop or get back.';
      if (u.mustRetouch) t = 'It was caught! Get back and tag up.';
      else if (g.ball.state === 'hit' && g.hit.air && g.t < g.hit.hang) t = g.outs0 >= 2 ? 'Ball in the air. Two outs...' : 'Ball in the air...';
      else if (u.out) t = 'Out.';
      else if (u.scored) t = 'Run scores!';
      $('iqHint').textContent = t;
    } else {
      $('iqHint').textContent = g.userDecided ? `${CHOICE[g.userChoice]}.` : g.userChoice ? `${CHOICE[g.userChoice]} as soon as you have it.` : 'Where are you going with it?';
    }
  }

  // ---- Controls -----------------------------------------------------------

  function renderControls() {
    const box = $('iqControls');
    const live = S.phase === 'live';
    if (mode === 'run') {
      box.className = 'iq-controls is-run';
      box.innerHTML = `
        <button class="iq-btn is-back" type="button" data-act="back" ${live ? '' : 'disabled'}><span aria-hidden="true">\u25C0</span> BACK</button>
        <button class="iq-btn is-go" type="button" data-act="go" ${live ? '' : 'disabled'}>GO <span aria-hidden="true">\u25B6</span></button>`;
    } else {
      const cut = S.g && S.g.cutSlot;
      box.className = 'iq-controls is-def';
      const b = (c, cls) => `<button class="iq-btn is-base ${cls}" type="button" data-throw="${c}" ${live ? '' : 'disabled'}>${CHOICE_SHORT[c]}</button>`;
      box.innerHTML = `
        <div class="iq-diamond">${b('2', 'is-2')}${b('3', 'is-3')}${b('1', 'is-1')}${b('4', 'is-4')}</div>
        <div class="iq-extra">
          <button class="iq-btn is-cut" type="button" data-throw="cut" ${live && cut ? '' : 'disabled'}>Cutoff</button>
          <button class="iq-btn is-hold" type="button" data-throw="hold" ${live ? '' : 'disabled'}>Hold it</button>
        </div>`;
    }
  }

  function syncControls() {
    const g = S.g;
    if (mode === 'def') {
      root.querySelectorAll('[data-throw]').forEach((el) => {
        const c = el.dataset.throw;
        el.classList.toggle('is-picked', g.userChoice === c);
        el.disabled = !!g.userChoice || (c === 'cut' && !g.cutSlot) || g.done;
      });
    } else {
      const u = g.runners.find((r) => r.user);
      const over = g.done || u.out || u.scored;
      root.querySelectorAll('[data-act="go"],[data-act="back"]').forEach((el) => { el.disabled = over; });
    }
  }

  function press(act) {
    if (S.phase !== 'live') return;
    const g = S.g;
    if (act === 'go') { userGo(g); flash('go'); } else if (act === 'back') { userBack(g); flash('back'); }
  }
  function choose(c) {
    if (S.phase !== 'live' || !S.g || (c === 'cut' && !S.g.cutSlot)) return;
    if (userThrow(S.g, c)) syncControls();
  }
  function flash(act) {
    const el = root.querySelector(`[data-act="${act}"]`);
    if (!el) return;
    el.classList.remove('is-hit');
    void el.offsetWidth;
    el.classList.add('is-hit');
  }

  // ---- Results ------------------------------------------------------------

  function finishPlay() {
    const g = S.g;
    const grade = mode === 'run' ? gradeRun(S.play.sc, g) : gradeDef(S.play.sc, g);
    S.grade = grade;
    const res = { key: S.play.key, pts: grade.pts, label: grade.label };
    if (S.daily) {
      S.results.push(res);
      const L = local();
      L.results = S.results.slice();
      if (L.results.length >= 5) { L.done = true; L.total = L.results.reduce((a, r) => a + r.pts, 0); }
      saveLocal(M.store, L);
      if (L.done) S.saving = saveRemote(L);
    } else {
      S.practiceTotal += grade.pts;
    }
    let what;
    let best;
    if (mode === 'run') {
      what = runResultText(g);
      const same = grade.value >= grade.best;
      best = same ? 'That was the best you could do.' : `Best read: ${policyText(grade.bestPolicy, S.play.sc, g.hit)}. ${runResultText(grade.bestSim)}`;
      if (grade.jump && same && grade.best > 0) best += ` Jump: ${grade.jump}/50.`;
    } else {
      const c = g.userChoice;
      what = `${g.timedOut ? 'Too slow: you held it.' : CHOICE[c] + (c === 'hold' ? '.' : '.')} ${outcomeText(g)}`;
      const tops = grade.options.filter((o) => o.value >= grade.best - 1e-6).map((o) => o.c);
      best = tops.includes(c)
        ? `That was the best choice${tops.length > 1 ? ` (${tops.filter((x) => x !== c).map((x) => CHOICE[x].toLowerCase()).join(' or ')} worked as well)` : ''}. Decision speed: ${grade.quick}/30.`
        : `Best: ${CHOICE[grade.bestChoice].toLowerCase()}. ${outcomeText(grade.bestSim)}`;
    }
    const last = S.daily && S.results.length >= 5;
    S.resultHtml = `
      <div class="iq-score ${tone(grade.pts)}"><b>${grade.pts}</b><small>/200</small><span>${esc(grade.label)}</span></div>
      <p class="iq-what">${esc(what)}</p>
      <p class="iq-best">${esc(best)}</p>
      <p class="iq-lesson"><b>The read:</b> ${esc(S.play.lesson)}</p>
      <div class="iq-row">
        <button class="aces-btn" type="button" data-act="replay">Watch the best ${mode === 'run' ? 'read' : 'throw'}</button>
        <button class="aces-btn is-primary" type="button" data-act="next">${S.daily ? (last ? 'See your score' : 'Next play') : 'Next play'}</button>
        ${S.daily ? '' : '<button class="aces-btn is-ghost" type="button" data-act="home">Done</button>'}
      </div>`;
    S.phase = 'result';
    renderTop();
    renderControls();
    $('iqHint').textContent = '';
    card(S.resultHtml);
  }

  function replayBest() {
    const opts = mode === 'run' ? { userPolicy: S.grade.bestPolicy } : { defChoice: S.grade.bestChoice };
    S.g = createPlay(S.play.sc, opts);
    S.view.clearCalls();
    S.seenEvents = 0;
    S.replaying = true;
    card(null);
    S.phase = 'pitch';
    S.preStart = performance.now();
    startLoop();
  }

  function next() {
    if (!S.daily) { nextPractice(); return; }
    if (S.results.length >= 5) { renderFinal(); return; }
    S.idx = S.results.length;
    loadPlay(S.plays[S.idx]);
  }

  async function saveRemote(L) {
    if (!store || !user) return;
    try { await store.saveDay(S.day, { score: L.total, plays: L.results }); } catch (err) { console.warn('[iq] save', err); }
  }

  function shareText() {
    const L = local();
    const total = L.results.reduce((a, r) => a + r.pts, 0);
    return `Aces ${M.name} #${iqNumber(S.day)}\n${total}/1000\n${L.results.map((r) => square(r.pts)).join('')}\nacessoftballreference.com/${M.url}`;
  }
  async function share() {
    const text = shareText();
    try {
      if (navigator.share) { await navigator.share({ text }); return; }
      await navigator.clipboard.writeText(text);
      toast('Copied. Paste it in the group chat.');
    } catch { /* cancelled */ }
  }
  function toast(msg) {
    let el = root.querySelector('.iq-toast');
    if (!el) { el = document.createElement('div'); el.className = 'iq-toast'; root.appendChild(el); }
    el.textContent = msg;
    el.classList.add('is-on');
    setTimeout(() => el.classList.remove('is-on'), 2200);
  }

  function renderFinal() {
    show('iqFinal');
    const L = local();
    const total = L.results.reduce((a, r) => a + r.pts, 0);
    const titles = Object.fromEntries((mode === 'def' ? DEF_TEMPLATES : RUN_TEMPLATES).map((t) => [t.key, t.title]));
    const verdict = total >= 900 ? 'Softball genius.' : total >= 750 ? 'Sharp. Coaches would trust you.' : total >= 550 ? 'Solid. A couple of reads to clean up.' : 'Keep practicing: the reads will come.';
    $('iqFinal').innerHTML = `
      <div class="aces-card iq-final-card">
        <span class="iq-kick">${esc(M.name)} \u00B7 Daily #${iqNumber(S.day)}</span>
        <div class="iq-big ${tone(total / 5)}">${total}<small>/1000</small></div>
        <p class="iq-verdict">${esc(verdict)}</p>
        <ol class="iq-final-list">${L.results.map((r) => `<li><span class="iq-sq ${tone(r.pts)}">${r.pts}</span><span>${esc(titles[r.key] || r.key)}</span><em>${esc(r.label)}</em></li>`).join('')}</ol>
        <div class="iq-row">
          <button class="aces-btn is-primary" type="button" data-act="share">Share</button>
          <button class="aces-btn" type="button" data-act="practiceHome">Practice</button>
          <a class="aces-btn" href="${mode === 'run' ? MODES.def.url : MODES.run.url}">Try ${mode === 'run' ? MODES.def.name : MODES.run.name}</a>
        </div>
        <p class="iq-note">New plays at midnight.${user ? '' : ' <a href="signin.html">Sign in</a> to save your scores.'}</p>
      </div>
      <div class="aces-card iq-boards"><h2>Leaderboard</h2><p class="iq-note">Loading...</p></div>`;
    (S.saving || Promise.resolve()).then(renderBoards);
  }

  // ---- Top bar --------------------------------------------------------------

  function renderTop() {
    const sc = S.play.sc;
    const on = new Set(sc.runners.filter((r) => r.start > 0).map((r) => r.start));
    const total = S.daily ? S.results.reduce((a, r) => a + r.pts, 0) : S.practiceTotal;
    const count = S.daily ? `Play ${Math.min(5, S.idx + 1)}/5` : `Practice \u00B7 ${S.practiceN} play${S.practiceN === 1 ? '' : 's'}`;
    $('iqTop').innerHTML = `
      <span class="iq-count">${count}</span>
      <span class="iq-outs" aria-label="${OUTS[sc.outs]}">${[0, 1].map((i) => `<i class="${i < sc.outs ? 'is-on' : ''}"></i>`).join('')} <small>${sc.outs} out${sc.outs === 1 ? '' : 's'}</small></span>
      <svg class="iq-bases" viewBox="0 0 34 26" aria-label="Runners on base">
        <rect x="13" y="1" width="8" height="8" transform="rotate(45 17 5)" class="${on.has(2) ? 'is-on' : ''}"/>
        <rect x="23" y="11" width="8" height="8" transform="rotate(45 27 15)" class="${on.has(1) ? 'is-on' : ''}"/>
        <rect x="3" y="11" width="8" height="8" transform="rotate(45 7 15)" class="${on.has(3) ? 'is-on' : ''}"/>
      </svg>
      <span class="iq-total">${total}<small> pts</small></span>`;
  }

  function card(html) {
    const el = $('iqCard');
    if (!html) { el.hidden = true; el.innerHTML = ''; return; }
    el.innerHTML = html;
    el.hidden = false;
    const btn = el.querySelector('.is-primary');
    if (btn) btn.focus({ preventScroll: true });
  }

  // ---- Wiring ---------------------------------------------------------------

  root.addEventListener('pointerdown', (e) => {
    const t = e.target.closest('[data-act="go"],[data-act="back"],[data-throw]');
    if (!t || t.disabled) return;
    e.preventDefault();
    if (t.dataset.throw) choose(t.dataset.throw); else press(t.dataset.act);
  });
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'go' || act === 'back') return;   // handled on pointerdown (quicker)
    if (act === 'daily') startDaily();
    else if (act === 'practice') startPractice();
    else if (act === 'ready') ready();
    else if (act === 'next') next();
    else if (act === 'replay') replayBest();
    else if (act === 'results') renderFinal();
    else if (act === 'share') share();
    else if (act === 'home') { show('iqHome'); renderHome(); }
    else if (act === 'practiceHome') { show('iqHome'); renderHome().then(() => root.querySelector('.iq-practice')?.scrollIntoView({ behavior: 'smooth' })); }
  });
  // Keyboard buttons (Enter / Space on a focused GO or throw button).
  root.addEventListener('keydown', (e) => {
    const t = e.target.closest?.('[data-act="go"],[data-act="back"],[data-throw]');
    if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); if (t.dataset.throw) choose(t.dataset.throw); else press(t.dataset.act); }
  });
  document.addEventListener('keydown', (e) => {
    if ($('iqGame').hidden || e.target.closest?.('input,select,textarea')) return;
    if (S.phase === 'brief' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ready(); return; }
    if (S.phase !== 'live') return;
    const k = e.key.toLowerCase();
    if (mode === 'run') {
      if (k === 'arrowright' || k === ' ' || k === 'd') { e.preventDefault(); press('go'); }
      else if (k === 'arrowleft' || k === 'a') { e.preventDefault(); press('back'); }
    } else {
      const map = { arrowright: '1', arrowup: '2', arrowleft: '3', arrowdown: '4', 1: '1', 2: '2', 3: '3', 4: '4', c: 'cut', h: 'hold' };
      if (map[k]) { e.preventDefault(); choose(map[k]); }
    }
  });

  renderHome();
  return { S };
}
