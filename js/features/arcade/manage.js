// js/features/arcade/manage.js
// Backyard Aces Arcade: the pause menu, NES style. Pinch hitters and runners,
// defensive changes, pitching changes and the lineup card, driven by the pad
// (up/down, A to pick, B to go back, Start to close) or by tapping.
//
//   const menu = new ManageMenu(el, { onClose, onQuit });
//   menu.open(game);              // pauses are the page's job
//   if (menu.isOpen) menu.input({ pressed });

import {
  canManage, benchOf, slotOf, substitute, switchPositions, changePitcher, fatigueOf,
  humanBats, batTeam, currentBatter, ipText
} from './engine.js';
import { escapeHtml as esc } from '../../ui/format.js';

const SLOT_ORDER = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'LCF', 'CF', 'RCF', 'RF'];

const num = (p) => (p.number ? `#${p.number} ` : '');
const short = (name) => {
  const parts = String(name || '').trim().split(/\s+/);
  return (parts.length > 1 ? `${parts[0][0]}. ${parts.slice(1).join(' ')}` : parts[0] || '').toUpperCase();
};
const avg = (p) => (p.line?.ab > 0 ? (p.line.h / p.line.ab).toFixed(3).replace(/^0/, '') : '');
function tiredWord(f) {
  if (f >= 1) return 'GASSED';
  if (f >= 0.3) return 'TIRED';
  return 'FRESH';
}

export class ManageMenu {
  constructor(el, { onClose = () => {}, onQuit = () => {} } = {}) {
    this.el = el;
    this.onClose = onClose;
    this.onQuit = onQuit;
    this.stack = [];
    this.g = null;
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b || b.disabled) return;
      const s = this.top;
      s.idx = Number(b.dataset.i);
      this.pick();
    });
  }

  get isOpen() { return this.stack.length > 0; }
  get top() { return this.stack[this.stack.length - 1]; }

  open(g) {
    this.g = g;
    this.stack = [this.root()];
    this.el.hidden = false;
    this.render();
  }

  close() {
    this.stack = [];
    this.el.hidden = true;
    this.onClose();
  }

  /** One frame of pad input. */
  input({ pressed }) {
    if (!this.isOpen) return;
    if (pressed.start) { this.close(); return; }
    if (pressed.b) { this.back(); return; }
    if (pressed.up) this.move(-1);
    if (pressed.down) this.move(1);
    if (pressed.a) this.pick();
  }

  move(d) {
    const s = this.top;
    const n = s.items.length;
    for (let k = 1; k <= n; k += 1) {
      const i = (s.idx + d * k + n * 2) % n;
      if (!s.items[i].disabled) { s.idx = i; break; }
    }
    this.render();
  }

  back() {
    this.stack.pop();
    if (!this.stack.length) { this.close(); return; }
    this.render();
  }

  push(screen) {
    screen.idx = screen.items.findIndex((it) => !it.disabled);
    if (screen.idx < 0) screen.idx = 0;
    this.stack.push(screen);
    this.render();
  }

  pick() {
    const s = this.top;
    const it = s.items[s.idx];
    if (!it || it.disabled) return;
    it.act();
  }

  /** Done: a change went in. Back to the game. */
  done() { this.close(); }

  render() {
    const s = this.top;
    if (!s) return;
    this.el.innerHTML = `<div class="ar-menu-box" role="dialog" aria-label="${esc(s.title)}">
      <h3 class="ar-menu-title">${esc(s.title)}</h3>
      ${s.info ? `<div class="ar-menu-info">${s.info}</div>` : ''}
      ${s.items.length ? `<ul class="ar-menu-list">${s.items.map((it, i) => `<li><button type="button" data-i="${i}" class="${i === s.idx ? 'is-on' : ''}"${it.disabled ? ' disabled' : ''}>
        <span>${esc(it.label)}</span>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button></li>`).join('')}</ul>` : ''}
      ${s.note ? `<p class="ar-menu-note">${esc(s.note)}</p>` : ''}
      <p class="ar-menu-keys">A pick · B back · Start close</p>
    </div>`;
    this.el.querySelector('.is-on')?.scrollIntoView({ block: 'nearest' });
  }

  // ---- Screens --------------------------------------------------------------

  root() {
    const g = this.g;
    const side = g.human;
    const can = canManage(g);
    const wait = can ? '' : 'Between pitches';
    const items = [{ label: 'RESUME', act: () => this.close() }];
    if (side !== null) {
      const batting = humanBats(g);
      const onBase = batting && g.bases.some(Boolean);
      items.push(
        { label: 'PINCH HIT', sub: !batting ? 'When you bat' : wait, disabled: !can || !batting || !benchOf(g, side).length, act: () => this.pinchHit() },
        { label: 'PINCH RUN', sub: !onBase ? 'With a runner on' : wait, disabled: !can || !onBase || !benchOf(g, side).length, act: () => this.pinchRun() },
        { label: 'DEFENSIVE CHANGE', sub: wait, disabled: !can, act: () => this.defense() },
        { label: 'PITCHING CHANGE', sub: wait, disabled: !can, act: () => this.pitching() }
      );
    }
    items.push({ label: 'LINEUP CARD', act: () => this.card(side ?? 0) });
    if (side === null) items.push({ label: 'OTHER TEAM\'S CARD', act: () => this.card(1) });
    items.push({ label: 'QUIT GAME', act: () => { this.stack = []; this.el.hidden = true; this.onQuit(); } });
    return { title: 'PAUSE', items, idx: 0, note: side !== null && !can ? 'Changes can be made between pitches.' : '' };
  }

  hitterItem(side, id, act) {
    const p = this.g.teams[side].roster[id];
    const r = p.ratings;
    return { label: `${num(p)}${short(p.name)}`, sub: `CON ${r.contact} POW ${r.power} SPD ${r.speed}${avg(p) ? ` ${avg(p)}` : ''}`, act };
  }

  pinchHit() {
    const g = this.g;
    const side = g.human;
    const up = currentBatter(g);
    this.push({
      title: `HIT FOR ${short(up.name)}`,
      items: benchOf(g, side).map((id) => this.hitterItem(side, id, () => { if (substitute(g, side, up.id, id)) this.done(); })),
      note: `${short(up.name)} comes out of the game.`
    });
  }

  pinchRun() {
    const g = this.g;
    const side = g.human;
    const t = batTeam(g);
    const runners = g.bases.map((id, i) => (id ? { id, base: ['1ST', '2ND', '3RD'][i] } : null)).filter(Boolean);
    this.push({
      title: 'RUN FOR WHO?',
      items: runners.map(({ id, base }) => ({
        label: `${base}: ${num(t.roster[id])}${short(t.roster[id].name)}`,
        sub: `SPD ${t.roster[id].ratings.speed}`,
        act: () => this.push({
          title: `RUN FOR ${short(t.roster[id].name)}`,
          items: benchOf(g, side).map((bid) => ({
            label: `${num(t.roster[bid])}${short(t.roster[bid].name)}`, sub: `SPD ${t.roster[bid].ratings.speed}`,
            act: () => { if (substitute(g, side, id, bid)) this.done(); }
          }))
        })
      }))
    });
  }

  defense() {
    const g = this.g;
    const side = g.human;
    const t = g.teams[side];
    const slots = SLOT_ORDER.filter((s) => t.field[s]);
    this.push({
      title: 'CHANGE WHO?',
      items: slots.map((slot) => {
        const id = t.field[slot];
        const p = t.roster[id];
        return {
          label: `${slot.padEnd(3)} ${num(p)}${short(p.name)}`, sub: `RNG ${p.ratings.range} ARM ${p.ratings.arm}`,
          act: () => this.defenseFor(slot, id)
        };
      })
    });
  }

  defenseFor(slot, id) {
    const g = this.g;
    const side = g.human;
    const t = g.teams[side];
    const who = short(t.roster[id].name);
    const items = [
      ...benchOf(g, side).map((bid) => {
        const p = t.roster[bid];
        return { label: `IN: ${num(p)}${short(p.name)}`, sub: `RNG ${p.ratings.range} ARM ${p.ratings.arm}${slot === 'P' ? ` PIT ${p.ratings.pitch}` : ''}`,
          act: () => { if (substitute(g, side, id, bid)) this.done(); } };
      }),
      ...SLOT_ORDER.filter((s) => t.field[s] && s !== slot).map((s) => {
        const oid = t.field[s];
        const p = t.roster[oid];
        return { label: `SWAP WITH ${s}: ${short(p.name)}`, sub: `RNG ${p.ratings.range} ARM ${p.ratings.arm}`,
          act: () => { if (switchPositions(g, side, id, oid)) this.done(); } };
      })
    ];
    this.push({ title: `${slot}: ${who}`, items, note: 'A bench player takes his spot in the order; he is done for the day.' });
  }

  pitching() {
    const g = this.g;
    const side = g.human;
    const t = g.teams[side];
    const cur = t.field.P;
    const line = t.pitLines[cur] || { pitches: 0 };
    const opts = [...benchOf(g, side), ...t.lineup.filter((id) => id !== cur)]
      .sort((a, b) => t.roster[b].ratings.pitch - t.roster[a].ratings.pitch);
    const f = fatigueOf(g, side, cur);
    this.push({
      title: 'PITCHING CHANGE',
      info: `<p>On the mound: <b>${esc(num(t.roster[cur]))}${esc(short(t.roster[cur].name))}</b> · PIT ${t.roster[cur].ratings.pitch} · ${line.pitches} pitches · <span class="ar-tired" data-tired="${tiredWord(f)}">${tiredWord(f)}</span></p>`,
      items: opts.map((id) => {
        const p = t.roster[id];
        const slot = slotOf(g, side, id);
        const used = t.pitLines[id]?.pitches || 0;
        return { label: `${num(p)}${short(p.name)}${slot ? ` (${slot})` : ''}`,
          sub: `PIT ${p.ratings.pitch}${used ? ` · ${used} P · ${tiredWord(fatigueOf(g, side, id))}` : ''}${slot ? ' · trade places' : ''}`,
          act: () => { if (changePitcher(g, side, id)) this.done(); } };
      }),
      note: 'A fielder trades places with the pitcher; a bench player takes the pitcher\'s spot in the order.'
    });
  }

  card(side) {
    const g = this.g;
    const t = g.teams[side];
    const rows = t.lineup.map((id, i) => {
      const p = t.roster[id];
      const s = t.box[id];
      return `<tr><td>${i + 1}</td><td>${esc(num(p))}${esc(short(p.name))}</td><td>${esc(slotOf(g, side, id) || 'DH')}</td><td>${s.h}-${s.ab}</td></tr>`;
    }).join('');
    const bench = benchOf(g, side).map((id) => `${esc(num(t.roster[id]))}${esc(short(t.roster[id].name))}`).join(', ') || 'Nobody';
    const pitchers = t.pitOrder.map((id) => {
      const L = t.pitLines[id];
      return `${esc(short(t.roster[id].name))} ${ipText(L.outs)} IP, ${L.pitches} P`;
    }).join(' · ');
    this.push({
      title: t.name.toUpperCase(),
      info: `<table class="ar-menu-card"><tbody>${rows}</tbody></table>
        <p><b>Bench:</b> ${bench}</p><p><b>Pitching:</b> ${pitchers}</p>`,
      items: [{ label: 'BACK', act: () => this.back() }]
    });
  }
}
