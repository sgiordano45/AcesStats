// js/features/iq/view.js
// Softball IQ: drawing a play. The park, the players and the ball come from
// Backyard Aces Softball's pixel-art field (js/features/sim/field.js), drawn
// off-page and doubled; on top go the calls this game needs: who you are,
// where you're headed, the throw, SAFE / OUT, and the fly ball's landing spot.

import { SimField, W, H, VIEWS } from '../sim/field.js';
import { BASES, BASE_SHORT, runnerXY, hitBallAt, isOF } from './engine.js';

const K = 2;                 // drawn at twice the field's pixels, so the labels are crisp
// The camera: the part of the park's drawing that's shown (in the field's pixels),
// zoomed in from the whole park to the diamond and the outfield.
const CROP = {
  senior: { sx: 58, sy: 80, sw: 366, sh: 392 },
  dreams: { sx: 62, sy: 104, sw: 343, sh: 368 }
};
const FONT = '700 20px Inter, system-ui, sans-serif';
const DEF_COLOR = '#1f5fa8';
const BAT_COLOR = '#c0392b';
const YOU = '#ffd84a';

export class IqView {
  constructor(canvas) {
    this.canvas = canvas;
    canvas.width = W * K;
    canvas.height = H * K;
    this.ctx = canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    this.sf = new SimField(document.createElement('canvas'));
    this.park = 'senior';
    this.calls = [];          // { text, at: {x,y}, color, t0 }
  }

  setPark(key) {
    if (key !== this.park) { this.sf.setPark(key); this.park = key; }
  }

  px(p) {
    const v = VIEWS[this.park] || VIEWS.senior;
    const c = CROP[this.park] || CROP.senior;
    return { x: (v.homeX + p.x * v.scale - c.sx) * (W * K / c.sw), y: (v.homeY - p.y * v.scale - c.sy) * (H * K / c.sh) };
  }

  /** Flash a call (SAFE, OUT, a run) at a spot on the field. */
  call(text, at, color, now) { this.calls.push({ text, at, color, t0: now }); }
  clearCalls() { this.calls = []; }

  /**
   * Draw the play.
   * @param {object} g    the engine's play
   * @param {object} o    { mode: 'run'|'def', pre: 0..1 (the pitch, before contact) | null, now (ms), replay }
   */
  draw(g, o = {}) {
    const sf = this.sf;
    const pre = o.pre ?? null;
    const before = pre !== null;
    sf.fieldColor = DEF_COLOR;
    sf.batColor = BAT_COLOR;
    const holder = g.ball.state === 'held' ? g.ball.slot : null;

    // Fielders.
    const fielders = {};
    for (const f of Object.values(g.fielders)) {
      const moving = !before && f.goal && Math.hypot(f.goal.x - f.x, f.goal.y - f.y) > 0.5 && g.t > 0.3;
      fielders[f.slot] = { slot: f.slot, x: f.x, y: f.y, frame: moving ? (Math.floor(f.frame) % 2 ? 'run1' : 'run2') : 'ready', ball: f.slot === holder };
    }
    sf.fielders = fielders;
    sf.fielderIds = Object.fromEntries(Object.keys(g.fielders).map((s) => [s, s]));

    // Runners (the batter stands in the box until he hits it).
    sf.runners = g.runners.filter((r) => !r.out && !r.scored && !(before && r.start === 0)).map((r) => {
      const p = runnerXY(r.pos);
      const moving = Math.abs(r.target - r.pos) > 1e-6;
      const off = moving ? { x: 0, y: 0 } : standOff(r.pos);
      return { id: r.id, x: p.x + off.x, y: p.y + off.y, frame: moving ? (Math.floor(r.frame) % 2 ? 'run1' : 'run2') : 'stand' };
    });
    sf.batter = before ? { id: 'bat', x: -9, y: 1, bats: 'R', swing: pre > 0.86 ? Math.min(1, (pre - 0.86) / 0.14) : 0 } : null;

    // The ball.
    sf.ball = null;
    if (before) {
      const u = Math.min(1, pre);
      sf.ball = { x: 0, y: 47.5 * (1 - u), h: 4 + (1 - 4) * u + 4 * 9 * u * (1 - u) };
    } else if (g.ball.state === 'hit') {
      sf.ball = hitBallAt(g.hit, g.t);
    } else if (g.ball.state === 'thrown') {
      const B = g.ball;
      const u = Math.min(1, (g.t - B.t0) / Math.max(0.01, B.arrive - B.t0));
      sf.ball = { x: B.from.x + (B.to.x - B.from.x) * u, y: B.from.y + (B.to.y - B.from.y) * u, h: B.run ? 4 : 5 + Math.min(14, B.d * 0.05) * 4 * u * (1 - u) };
    }
    sf.marks = [];
    sf.banner = null;
    sf.say = null;
    sf.draw();

    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    const c = CROP[this.park] || CROP.senior;
    ctx.drawImage(sf.canvas, c.sx, c.sy, c.sw, c.sh, 0, 0, W * K, H * K);
    this.overlay(g, o);
  }

  overlay(g, o) {
    const ctx = this.ctx;
    const now = o.now || performance.now();
    const before = o.pre !== null && o.pre !== undefined;
    ctx.save();
    ctx.font = FONT;
    ctx.textAlign = 'center';

    // A fly ball's landing spot, once it's up (what a good fielder or runner reads).
    if (!before && g.ball.state === 'hit' && g.hit.air && g.t < g.hit.hang) {
      const p = this.px(g.hit.land);
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, 12, 7, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (o.mode === 'run') {
      const u = g.runners.find((r) => r.user);
      if (u && !u.scored) {
        // Where he's headed.
        if (!u.out && Math.abs(u.target - u.pos) > 1e-6) {
          const b = Math.min(4, Math.ceil(u.target - 1e-6));
          const bp = this.px(BASES[u.target > u.pos ? b : Math.round(u.target)]);
          const pulse = 0.5 + 0.5 * Math.sin(now / 120);
          ctx.strokeStyle = `rgba(255,216,74,${0.55 + 0.45 * pulse})`;
          ctx.lineWidth = 3;
          diamond(ctx, bp.x, bp.y - 4, 13 + 3 * pulse);
        }
        this.tag(u, YOU, u.mustRetouch ? 'BACK!' : 'YOU');
      }
    } else {
      // Defense: you are the fielder who gets the ball.
      if (!before && g.hit.slot) {
        const f = g.fielders[g.hit.slot];
        const p = this.px(f);
        ctx.strokeStyle = YOU;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y - 10, 16, 20, 0, 0, Math.PI * 2);
        ctx.stroke();
        label(ctx, 'YOU', p.x, p.y - 40, YOU);
      }
      // Runners: who's fast.
      for (const r of g.runners) {
        if (r.out || r.scored) continue;
        if (before && r.start === 0) continue;
        if (r.speedLabel === 'fast' && before) {
          const p = this.px(runnerXY(r.pos));
          label(ctx, 'FAST', p.x, p.y - 34, '#ffb3a8', 16);
        }
      }
    }

    // The throw: a line to where it's going.
    if (g.ball.state === 'thrown' && !g.ball.run) {
      const a = this.px(g.ball.from);
      const b = this.px(g.ball.to);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y - 12);
      ctx.lineTo(b.x, b.y - 12);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Calls.
    this.calls = this.calls.filter((c) => now - c.t0 < 1600);
    for (const c of this.calls) {
      const p = this.px(c.at);
      const age = (now - c.t0) / 1600;
      ctx.globalAlpha = age < 0.75 ? 1 : 1 - (age - 0.75) / 0.25;
      label(ctx, c.text, p.x, p.y - 44 - age * 10, c.color, 24);
      ctx.globalAlpha = 1;
    }

    if (o.replay) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(12, 12, 230, 40);
      ctx.fillStyle = '#ffd84a';
      ctx.textAlign = 'left';
      ctx.font = '700 20px Inter, system-ui, sans-serif';
      ctx.fillText(o.mode === 'def' ? '\u25B6 BEST THROW' : '\u25B6 BEST READ', 24, 40);
    }
    ctx.restore();
  }

  tag(r, color, text) {
    const ctx = this.ctx;
    const p0 = runnerXY(r.pos);
    const off = Math.abs(r.target - r.pos) > 1e-6 ? { x: 0, y: 0 } : standOff(r.pos);
    const p = this.px({ x: p0.x + off.x, y: p0.y + off.y });
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y - 10, 15, 19, 0, 0, Math.PI * 2);
    ctx.stroke();
    label(ctx, text, p.x, p.y - 38, text === 'YOU' ? color : '#ff8a7a');
  }
}

// Standing a step off the bag, so the bag shows (field.js does the same).
function standOff(pos) {
  const b = Math.round(pos);
  return [{ x: -9, y: 1 }, { x: 4, y: -3 }, { x: 3, y: 4 }, { x: -4, y: -3 }, { x: 0, y: 0 }][b] || { x: 0, y: 0 };
}

function diamond(ctx, x, y, r) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.stroke();
}

function label(ctx, text, x, y, color, size = 20) {
  ctx.font = `800 ${size}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  const w = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(10,12,16,0.72)';
  roundRect(ctx, x - w / 2 - 7, y - size + 1, w + 14, size + 8, 6);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text, x, y + 2);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export { BASE_SHORT, isOF };
