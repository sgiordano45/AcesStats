// js/features/arcade/frontend.js
// Backyard Aces Arcade: the in-game front end, NES style, over a demo game
// the computer plays behind it. Title -> mode -> season -> teams (a logo grid
// with team ratings bars) -> home or away -> pitchers -> options -> play ball.
// Driven by the pad (arrows, A to pick, B to go back, Start) or by tapping.
//
//   const fe = new FrontEnd(el, api);
//   fe.open();                 // the title screen
//   if (fe.isOpen) fe.input({ pressed });
//
// api (from the page):
//   seasons()                      -> [{ id, label }] seasons with teams, newest first
//   teams(seasonId)                -> [team key]
//   card(key)                      -> { name, logo (data URL or ''), color, bars: [{ label, value }], stars: [text], summer }
//   pitchers(key)                  -> [{ id, label, sub }]   (best first)
//   resume()                       -> [{ label, sub, act }]  continue a season / tournament
//   options() / saveOptions(o)     -> { innings, difficulty, weather, zoom, assist }
//   start(kind, setup)             kind 'exhibition' | 'watch' | 'season' | 'tournament'
//   help()                         -> html for How to play
//   toggleSound(), soundOn()

import { escapeHtml as esc } from '../../ui/format.js';

export const OPTION_SETS = Object.freeze({
  innings: { label: 'INNINGS', values: [3, 5, 7], names: { 3: '3', 5: '5', 7: '7 (MERCY RULE)' } },
  difficulty: { label: 'COMPUTER', values: ['rookie', 'pro', 'allstar'], names: { rookie: 'ROOKIE', pro: 'PRO', allstar: 'ALL-STAR' } },
  weather: { label: 'WEATHER', values: ['perfect', 'random'], names: { perfect: 'SUNNY', random: 'ANY DAY' } },
  zoom: { label: 'CAMERA', values: ['close', 'whole'], names: { close: 'FOLLOW BALL', whole: 'WHOLE FIELD' } },
  assist: { label: 'ASSIST', values: [true, false], names: { true: 'ON', false: 'OFF' } }
});
const COLS = 3;

export class FrontEnd {
  constructor(el, api) {
    this.el = el;
    this.api = api;
    this.stack = [];
    this.flow = null;   // the choices so far: { kind, season, you, opp, side, pitch, oppPitch }
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b || b.disabled) return;
      this.top.idx = Number(b.dataset.i);
      this.pick();
    });
    el.addEventListener('click', (e) => {
      const arrow = e.target.closest('[data-step]');
      if (!arrow) return;
      e.stopPropagation();
      this.top.idx = Number(arrow.dataset.row);
      this.adjust(Number(arrow.dataset.step));
    }, true);
  }

  get isOpen() { return this.stack.length > 0; }
  get top() { return this.stack[this.stack.length - 1]; }

  open() {
    this.stack = [];
    this.el.hidden = false;
    this.push(this.title());
  }

  close() {
    this.stack = [];
    this.el.hidden = true;
  }

  input({ pressed }) {
    if (!this.isOpen) return;
    const s = this.top;
    if (pressed.b) { this.back(); return; }
    if (s.type === 'text') {
      const box = this.el.querySelector('.ar-fe-box');
      if (box && (pressed.up || pressed.down)) box.scrollBy({ top: pressed.up ? -80 : 80, behavior: 'smooth' });
      if (pressed.a || pressed.start) this.back();
      return;
    }
    if (s.type === 'grid') {
      if (pressed.left) this.move(-1);
      if (pressed.right) this.move(1);
      if (pressed.up) this.move(-COLS);
      if (pressed.down) this.move(COLS);
    } else {
      if (pressed.up) this.move(-1);
      if (pressed.down) this.move(1);
      if (s.type === 'options' && (pressed.left || pressed.right)) this.adjust(pressed.left ? -1 : 1);
    }
    if (pressed.a || pressed.start) this.pick();
  }

  move(d) {
    const s = this.top;
    const n = s.items.length;
    if (!n) return;
    if (s.type === 'grid') {
      const i = s.idx + d;
      if (i >= 0 && i < n) s.idx = i;
    } else {
      for (let k = 1; k <= n; k += 1) {
        const i = (s.idx + d * k + n * 4) % n;
        if (!s.items[i].disabled) { s.idx = i; break; }
      }
    }
    this.render();
  }

  adjust(d) {
    const s = this.top;
    const it = s.items[s.idx];
    if (!it?.key) return;
    const set = OPTION_SETS[it.key];
    const o = this.api.options();
    const i = set.values.indexOf(o[it.key]);
    o[it.key] = set.values[(i + d + set.values.length) % set.values.length];
    this.api.saveOptions(o);
    this.refresh();
  }

  back() {
    if (this.stack.length <= 1) return;
    this.stack.pop();
    this.render();
  }

  push(screen) {
    if (screen.idx === undefined) screen.idx = Math.max(0, screen.items.findIndex((it) => !it.disabled));
    this.stack.push(screen);
    this.render();
    // Draw the team grid again once the logos are in.
    if (screen.type === 'grid') setTimeout(() => { if (this.top === screen) this.render(); }, 700);
  }

  /** Rebuild the screen on top (after an option changed) and keep the cursor. */
  refresh() {
    const s = this.top;
    if (!s.build) { this.render(); return; }
    const idx = s.idx;
    const fresh = s.build();
    fresh.build = s.build;
    fresh.idx = idx;
    this.stack[this.stack.length - 1] = fresh;
    this.render();
  }

  pick() {
    const s = this.top;
    const it = s.items[s.idx];
    if (!it || it.disabled) return;
    if (s.type === 'options' && it.key) { this.adjust(1); return; }
    it.act();
  }

  render() {
    const s = this.top;
    if (!s) return;
    let body = '';
    if (s.type === 'grid') body = this.gridHtml(s);
    else if (s.type === 'text') body = `<div class="ar-fe-text">${s.html}</div>`;
    else body = this.listHtml(s);
    this.el.innerHTML = `<div class="ar-fe-box${s.type === 'title' ? ' is-title' : ''}" role="dialog" aria-label="${esc(s.title || 'Menu')}">
      ${s.type === 'title' ? s.head : `<h3 class="ar-fe-h">${esc(s.title)}</h3>`}
      ${s.sub ? `<p class="ar-fe-sub">${s.sub}</p>` : ''}
      ${body}
      <p class="ar-fe-keys">${s.type === 'grid' ? 'ARROWS MOVE' : s.type === 'options' ? '\u2190 \u2192 CHANGE' : s.type === 'text' ? '\u2191 \u2193 SCROLL' : '\u2191 \u2193 MOVE'} \u00B7 A PICK${this.stack.length > 1 ? ' \u00B7 B BACK' : ''}</p>
    </div>`;
    this.el.querySelector('.is-on')?.scrollIntoView({ block: 'nearest' });
  }

  listHtml(s) {
    return `<ul class="ar-fe-list">${s.items.map((it, i) => {
      const val = it.key ? `<span class="ar-fe-val"><b data-step="-1" data-row="${i}" aria-label="Previous">\u25C0</b>${esc(it.value)}<b data-step="1" data-row="${i}" aria-label="Next">\u25B6</b></span>` : '';
      return `<li><button type="button" data-i="${i}" class="${i === s.idx ? 'is-on' : ''}${it.go ? ' is-go' : ''}"${it.disabled ? ' disabled' : ''}>
        ${it.logo !== undefined ? logoHtml(it) : ''}<span class="ar-fe-label">${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span>${val}</button></li>`;
    }).join('')}</ul>`;
  }

  gridHtml(s) {
    const cur = s.items[s.idx];
    const card = cur ? this.api.card(cur.key) : null;
    // The 8-bit logos load on first use: ask for them on every draw.
    return `<div class="ar-fe-grid">${s.items.map((it, i) => `<button type="button" data-i="${i}" class="ar-fe-cell${i === s.idx ? ' is-on' : ''}${it.taken ? ' is-taken' : ''}">
        ${logoHtml({ ...it, logo: this.api.card(it.key).logo })}<span>${esc(it.short)}</span></button>`).join('')}</div>
      ${card ? `<div class="ar-fe-card">
        <p class="ar-fe-card-name">${logoHtml({ logo: card.logo, color: card.color })} ${esc(card.name.toUpperCase())}${card.summer ? ' <small>10 A SIDE</small>' : ''}</p>
        <div class="ar-fe-bars">${card.bars.map((b) => `<span>${esc(b.label)}</span><i><b style="width:${Math.round(Math.max(4, Math.min(100, ((b.value - 20) / 60) * 100)))}%"></b></i><em>${b.value}</em>`).join('')}</div>
        ${card.stars.length ? `<p class="ar-fe-stars">${card.stars.map(esc).join(' \u00B7 ')}</p>` : ''}
      </div>` : ''}`;
  }

  // ---- Screens -------------------------------------------------------------

  title() {
    const items = [
      ...this.api.resume().map((r) => ({ ...r, go: true })),
      { label: 'EXHIBITION', sub: 'One game, any two teams', act: () => this.begin('exhibition') },
      { label: 'SEASON', sub: 'The real schedule, standings, then the playoffs', act: () => this.begin('season') },
      { label: 'TOURNAMENT', sub: 'Straight to the playoffs', act: () => this.begin('tournament') },
      { label: 'WATCH THE COMPUTER', sub: 'Pick two teams and let it play', act: () => this.begin('watch') },
      { label: 'OPTIONS', act: () => this.push(this.optionsScreen()) },
      { label: 'HOW TO PLAY', act: () => this.push({ type: 'text', title: 'HOW TO PLAY', html: this.api.help(), items: [] }) }
    ];
    return {
      type: 'title', title: 'Backyard Aces Arcade', items,
      head: `<div class="ar-fe-logo"><span>BACKYARD ACES</span><b>ARCADE</b></div>`
    };
  }

  begin(kind) {
    this.flow = { kind };
    const seasons = this.api.seasons();
    if (seasons.length === 1) { this.flow.season = seasons[0].id; this.pickTeam('you'); return; }
    this.push({
      type: 'list', title: 'WHICH SEASON?',
      items: seasons.map((s) => ({
        label: s.label.toUpperCase(), sub: s.summer ? 'Ten a side, four outfielders, at Field of Dreams' : 'Nine a side at Senior Field',
        act: () => { this.flow.season = s.id; this.pickTeam('you'); }
      }))
    });
  }

  pickTeam(who) {
    const f = this.flow;
    const keys = this.api.teams(f.season);
    const watch = f.kind === 'watch';
    const title = who === 'you' ? (watch ? 'AWAY TEAM' : 'YOUR TEAM') : (watch ? 'HOME TEAM' : 'OPPONENT');
    const start = Math.max(0, keys.indexOf(who === 'you' ? f.you : f.opp));
    this.push({
      type: 'grid', title, idx: start,
      sub: who === 'opp' && f.you ? `${esc(this.api.card(f.you).name.toUpperCase())} VS ...` : '',
      items: keys.map((key) => {
        const c = this.api.card(key);
        return {
          key, logo: c.logo, color: c.color, short: c.name.toUpperCase(), taken: who === 'opp' && key === f.you,
          act: () => {
            f[who] = key;
            if (who === 'you' && (f.kind === 'exhibition' || f.kind === 'watch')) this.pickTeam('opp');
            else if (f.kind === 'exhibition') this.pickSide();
            else if (f.kind === 'watch') { f.side = 0; this.confirm(); }
            else this.confirm();   // season and tournament: the pitcher is picked before each game
          }
        };
      })
    });
  }

  pickSide() {
    const f = this.flow;
    const you = this.api.card(f.you).name.toUpperCase();
    const opp = this.api.card(f.opp).name.toUpperCase();
    this.push({
      type: 'list', title: 'HOME OR AWAY?',
      items: [
        { label: `${you} AT ${opp}`, sub: 'Away: you bat first', act: () => { f.side = 0; this.pickPitcher('you'); } },
        { label: `${opp} AT ${you}`, sub: 'Home: you bat last', act: () => { f.side = 1; this.pickPitcher('you'); } }
      ]
    });
  }

  pickPitcher(who) {
    const f = this.flow;
    const key = who === 'you' ? f.you : f.opp;
    this.push({
      type: 'list', title: `${this.api.card(key).name.toUpperCase()} PITCHER`,
      items: this.api.pitchers(key).map((p) => ({
        label: p.label, sub: p.sub,
        act: () => {
          f[who === 'you' ? 'pitch' : 'oppPitch'] = p.id;
          if (who === 'you' && f.kind === 'exhibition') this.pickPitcher('opp');
          else this.confirm();
        }
      }))
    });
  }

  optionRows() {
    const o = this.api.options();
    return Object.entries(OPTION_SETS).map(([key, set]) => ({ key, label: set.label, value: set.names[o[key]] ?? String(o[key]) }));
  }

  optionsScreen() {
    const build = () => ({
      type: 'options', title: 'OPTIONS',
      items: [
        ...this.optionRows(),
        { label: `SOUND: ${this.api.soundOn() ? 'ON' : 'OFF'}`, sub: 'A to switch', act: () => { this.api.toggleSound(); this.refresh(); } },
        { label: 'DONE', go: true, act: () => this.back() }
      ]
    });
    const s = build();
    s.build = build;
    return s;
  }

  confirm() {
    const f = this.flow;
    const words = {
      exhibition: 'PLAY BALL!', watch: 'PLAY BALL!', season: 'START THE SEASON', tournament: 'START THE TOURNAMENT'
    };
    const build = () => {
      const you = this.api.card(f.you).name.toUpperCase();
      const vs = f.opp ? this.api.card(f.opp).name.toUpperCase() : '';
      const sub = f.kind === 'exhibition' || f.kind === 'watch'
        ? `${esc(f.side === 1 ? `${vs} AT ${you}` : `${you} AT ${vs}`)}`
        : `${esc(you)} \u00B7 ${f.kind === 'season' ? 'THE REAL SCHEDULE' : 'THE PLAYOFFS'}`;
      return {
        type: 'options', title: 'READY?', sub,
        items: [
          { label: words[f.kind], go: true, act: () => { this.close(); this.api.start(f.kind, { ...f }); } },
          ...this.optionRows()
        ]
      };
    };
    const s = build();
    s.build = build;
    this.push(s);
  }
}

function logoHtml(it) {
  return it.logo
    ? `<img class="ar-fe-logo-img" src="${esc(it.logo)}" alt="">`
    : `<span class="ar-fe-sw" style="background:${esc(it.color || '#5b6770')}"></span>`;
}
