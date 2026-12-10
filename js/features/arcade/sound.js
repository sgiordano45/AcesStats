// js/features/arcade/sound.js
// Backyard Aces Arcade: little square-wave blips, NES style, made on the fly
// with Web Audio (no sound files). Off until the first tap or key (browsers
// won't play sound before that); the mute choice is kept in this browser.

const PREF = 'acesArcade.sound';

const TUNES = {
  pitch: [[330, 0.05, 'triangle']],
  swing: [['noise', 0.06, 0.15]],
  hit: [['noise', 0.05, 0.5], [880, 0.05], [1320, 0.06]],
  catch: [[520, 0.035], [780, 0.05]],
  throw: [['noise', 0.04, 0.12]],
  out: [[392, 0.08], [262, 0.12]],
  strike: [[660, 0.06], [660, 0.06, 'square', 0.04]],
  ball: [[294, 0.09, 'triangle']],
  foul: [[440, 0.07, 'triangle']],
  run: [[523, 0.07], [659, 0.07], [784, 0.12]],
  homer: [[523, 0.08], [659, 0.08], [784, 0.08], [1047, 0.2], [784, 0.08], [1047, 0.3]],
  wall: [['noise', 0.08, 0.35], [110, 0.08, 'triangle']],
  bobble: [[220, 0.06], [196, 0.08]],
  final: [[392, 0.12], [523, 0.12], [659, 0.12], [784, 0.3]]
};

export class Sfx {
  constructor() {
    let saved = null;
    try { saved = localStorage.getItem(PREF); } catch { /* private mode */ }
    this.on = saved !== 'off';
    this.ctx = null;
  }

  unlock() {
    if (this.ctx || !this.on) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { this.ctx = new AC(); } catch { this.ctx = null; }
  }

  toggle() {
    this.on = !this.on;
    try { localStorage.setItem(PREF, this.on ? 'on' : 'off'); } catch { /* private mode */ }
    if (this.on) this.unlock();
    return this.on;
  }

  play(name) {
    if (!this.on || !this.ctx) return;
    const tune = TUNES[name];
    if (!tune) return;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    let t = ctx.currentTime + 0.005;
    for (const [freq, dur, typeOrVol, gap = 0] of tune) {
      if (freq === 'noise') this.noise(t, dur, typeOrVol);
      else this.tone(t, freq, dur, typeof typeOrVol === 'string' ? typeOrVol : 'square');
      t += dur + gap;
    }
  }

  tone(t, freq, dur, type) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.06, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  noise(t, dur, vol = 0.3) {
    const ctx = this.ctx;
    const n = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i += 1) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const s = ctx.createBufferSource();
    const g = ctx.createGain();
    s.buffer = buf;
    g.gain.setValueAtTime(vol * 0.25, t);
    s.connect(g).connect(ctx.destination);
    s.start(t);
  }
}

/** Which sound goes with an engine event. */
export function soundFor(e) {
  switch (e.type) {
    case 'pitch': return 'pitch';
    case 'swing': return 'swing';
    case 'hit': return 'hit';
    case 'catch': return 'catch';
    case 'throw': return 'throw';
    case 'out': return 'out';
    case 'call': return e.call === 'ball' ? 'ball' : e.call === 'foul' ? 'foul' : 'strike';
    case 'run': return 'run';
    case 'homer': return 'homer';
    case 'wall': return 'wall';
    case 'bobble': return 'bobble';
    case 'final': return 'final';
    default: return null;
  }
}
