// js/features/arcade/input.js
// Backyard Aces Arcade: the controller. Keyboard (arrows or WASD, Z / Space for
// A, X for B, Enter or P for Start), a gamepad if one is plugged in, and the
// on-screen pad and buttons on phones.
//
//   const pad = new Pad({ dpad, a, b, start });   // the on-screen controls (optional)
//   const { held, pressed } = pad.read();          // once a frame

const KEYS = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  KeyZ: 'a', Space: 'a', KeyJ: 'a', KeyX: 'b', KeyK: 'b', Enter: 'start', KeyP: 'start'
};
const NAMES = ['up', 'down', 'left', 'right', 'a', 'b', 'start'];

export class Pad {
  constructor({ dpad = null, a = null, b = null, start = null, target = window } = {}) {
    this.keys = new Set();          // held from the keyboard
    this.touch = new Set();         // held from the screen
    this.pressed = new Set();       // went down since the last read
    this.enabled = true;
    this.onKey = (e) => {
      const k = KEYS[e.code];
      if (!k || !this.enabled) return;
      if (e.target?.closest?.('input, select, textarea, [contenteditable]')) return;
      e.preventDefault();
      if (e.type === 'keydown') {
        if (!this.keys.has(k)) this.pressed.add(k);
        this.keys.add(k);
      } else {
        this.keys.delete(k);
      }
    };
    target.addEventListener('keydown', this.onKey);
    target.addEventListener('keyup', this.onKey);
    window.addEventListener('blur', () => { this.keys.clear(); this.touch.clear(); });
    if (dpad) this.bindDpad(dpad);
    for (const [el, k] of [[a, 'a'], [b, 'b'], [start, 'start']]) if (el) this.bindButton(el, k);
    this.padPrev = {};
  }

  bindButton(el, k) {
    const down = (e) => {
      e.preventDefault();
      el.setPointerCapture?.(e.pointerId);
      if (!this.touch.has(k)) this.pressed.add(k);
      this.touch.add(k);
      el.classList.add('is-down');
    };
    const up = (e) => {
      e.preventDefault();
      this.touch.delete(k);
      el.classList.remove('is-down');
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** The d-pad: one element; the direction comes from where the finger is (8-way). */
  bindDpad(el) {
    let id = null;
    const dirs = ['up', 'down', 'left', 'right'];
    const set = (e) => {
      const r = el.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const dead = r.width * 0.14;
      const now = new Set();
      if (Math.hypot(dx, dy) > dead) {
        const a = Math.atan2(dy, dx);           // 0 = right, down is +
        const deg = (a * 180) / Math.PI;
        if (deg > -67.5 && deg < 67.5) now.add('right');
        if (deg > 112.5 || deg < -112.5) now.add('left');
        if (deg > 22.5 && deg < 157.5) now.add('down');
        if (deg < -22.5 && deg > -157.5) now.add('up');
      }
      for (const d of dirs) {
        if (now.has(d) && !this.touch.has(d)) this.pressed.add(d);
        if (now.has(d)) this.touch.add(d); else this.touch.delete(d);
      }
      el.dataset.dir = [...now].join(' ');
    };
    const clear = () => { for (const d of dirs) this.touch.delete(d); el.dataset.dir = ''; id = null; };
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); id = e.pointerId; el.setPointerCapture?.(e.pointerId); set(e); });
    el.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e); });
    el.addEventListener('pointerup', (e) => { if (e.pointerId === id) clear(); });
    el.addEventListener('pointercancel', clear);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** A connected gamepad, mapped like an NES pad (d-pad or left stick, A/B, Start). */
  pollGamepad() {
    const held = new Set();
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = [...(pads || [])].find(Boolean);
    if (!gp) return held;
    const btn = (i) => !!gp.buttons[i]?.pressed;
    const ax = gp.axes[0] || 0;
    const ay = gp.axes[1] || 0;
    if (btn(12) || ay < -0.5) held.add('up');
    if (btn(13) || ay > 0.5) held.add('down');
    if (btn(14) || ax < -0.5) held.add('left');
    if (btn(15) || ax > 0.5) held.add('right');
    if (btn(0)) held.add('a');
    if (btn(1) || btn(2)) held.add('b');
    if (btn(9)) held.add('start');
    for (const k of held) if (!this.padPrev[k]) this.pressed.add(k);
    this.padPrev = Object.fromEntries([...held].map((k) => [k, true]));
    return held;
  }

  /** This frame's state; clears the presses. */
  read() {
    const gp = this.pollGamepad();
    const held = {};
    const pressed = {};
    for (const k of NAMES) {
      held[k] = this.keys.has(k) || this.touch.has(k) || gp.has(k);
      pressed[k] = this.pressed.has(k);
    }
    this.pressed.clear();
    return { held, pressed };
  }

  clear() { this.keys.clear(); this.touch.clear(); this.pressed.clear(); }
}
