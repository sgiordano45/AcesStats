// js/features/arcade/render.js
// Backyard Aces Arcade: drawing. Two views, NES style, on one 446 x 478 canvas:
//   pitch  behind the plate (drawn at 223 x 239 and doubled for chunky pixels)
//   field  the overhead Senior Field from js/features/sim/field.js, with a
//          camera that follows the ball (close) or shows the whole park
// All the art is original pixel art in the teams' own colors.

import { SimField, W, H, VIEWS, sprite, skinOf } from '../sim/field.js';
import { FIELDS, spotXY } from '../../domain/sim-engine.js';
import { BASES, MAT, ARC, AIM, FENCE_HEIGHTS, runnerXY, humanBats, humanFields, currentBatter, currentPitcher, batTeam, fieldTeam } from './engine.js';

const UMP_IMG = 'assets/sim/umpire-sm.png';
const PW = 223;
const PH = 239;
const FONT = '"Press Start 2P", "Courier New", monospace';

// ---------------------------------------------------------------------------
// The pitch view's camera: behind and above home plate, looking out to center.
// ---------------------------------------------------------------------------
const CAM = { y: -26, h: 13, f: 283, cx: 111.5, hz: 63.5 };
function proj(x, y, h = 0) {
  const d = Math.max(1, y - CAM.y);
  return { x: CAM.cx + (x * CAM.f) / d, y: CAM.hz + ((CAM.h - h) * CAM.f) / d, s: CAM.f / d };
}
/** Screen row -> ground depth (y, ft) for the pitch view's ground. */
const rowDepth = (sy) => (CAM.h * CAM.f) / (sy - CAM.hz) + CAM.y;

// ---------------------------------------------------------------------------
// Pixel art. c cap, j jersey, n number (white), s skin, h hair, b belt,
// p pants, k shoes, m mask, g glove, w white
// ---------------------------------------------------------------------------
const ART = {
  batter: [
    '.....cccc.....', '....cccccc....', '....cccccccc..', '.....hhhss....', '.....hhhss....', '......ss......',
    '....jjjjjj....', '...jjjjjjjj...', '...jjjjjjjj...', '...jjjjjjjj...', '...jjjjjjjj...', '...jjjjjjjj...',
    '....jjjjjj....', '....bbbbbb....', '....pppppp....', '...ppppppp....', '...ppp..ppp...', '..ppp....pp...',
    '..pp.....ppp..', '..pp......pp..', '..pp......pp..', '.ppp......ppp.', '.pp........pp.', '.pp........pp.',
    '.kk........kk.', 'kkk........kkk'
  ],
  pitcher: [
    '...cccccc...', '..cccccccc..', '..kkkkkkkk..', '...ssssss...', '...sksskss..', '...ssssss...',
    '....ssss....', '..jjjjjjjj..', '.jjjjjjjjjj.', '.jjjnnnnjjj.', '.jjjjjjjjjj.', '..jjjjjjjj..',
    '..jjjjjjjj..', '..bbbbbbbb..', '..pppppppp..', '..ppp..ppp..', '..ppp..ppp..', '..pp....pp..',
    '..pp....pp..', '..pp....pp..', '..kk....kk..', '.kkk....kkk.'
  ],
  // A stand-in ump (light blue shirt, navy shorts) if the picture doesn't load.
  ump: [
    '...hhhhhh...', '..hhhhhhhh..', '..hssssssh..', '...ssssss...', '...skkkks...', '....ssss....',
    '.jjjjjjjjjj.', 'sjjjjjjjjjjj', 'sjjjjjjjjjjj', 'sjjjjjjjjjj.', '.jjjjjjjjjj.', '..jjjjjjjj..',
    '..kkkkkkkk..', '..mmmmmmmm..', '..mmmmmmmm..', '..mmm..mmm..', '..mmm..mmm..', '...ss..ss...',
    '...ss..ss...', '...ss..ss...', '..kkk..kkk..', '.kkkk..kkkk.'
  ],
  catcher: [
    '....mmmmmm....', '...mmmmmmmm...', '....ssssss....', '..jjjjjjjjjj..', '.jjjjjjjjjjjj.', '.jjjnnnnnnjjj.',
    '.jjjjjjjjjjjjg', '..jjjjjjjjjjgg', '..pppppppppp..', '.pppppppppppp.', '.kkpp....ppkk.', 'kkk........kkk'
  ]
};

function shade(hex, f) {
  const n = parseInt(String(hex).slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, Math.round(v * (1 - f))));
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map(ch).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
/** Light or dark text for a jersey color. */
function inkOn(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  const l = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return l > 150 ? '#1e1e1e' : '#f4f1e8';
}

const artCache = new Map();
function art(name, color, skin, flip = false) {
  const key = `${name}|${color}|${skin}|${flip}`;
  if (artCache.has(key)) return artCache.get(key);
  const rows = ART[name];
  const w = rows[0].length;
  const h = rows.length;
  const c = document.createElement('canvas');
  c.width = w + 2;
  c.height = h + 2;
  const x = c.getContext('2d');
  const pal = {
    c: shade(color, 0.35), j: color, n: inkOn(color), s: skin, h: '#3b2a1e', b: '#2a2a2a',
    p: '#ecebe4', k: '#1e1e1e', m: '#3a3d42', g: '#7a4a24', w: '#ffffff'
  };
  const on = (i, y) => !!pal[rows[y]?.[i]];
  x.fillStyle = 'rgba(20,18,14,0.7)';
  for (let y = -1; y <= h; y += 1) {
    for (let i = -1; i <= w; i += 1) {
      if (!on(i, y) && (on(i - 1, y) || on(i + 1, y) || on(i, y - 1) || on(i, y + 1))) x.fillRect((flip ? w - 1 - i : i) + 1, y + 1, 1, 1);
    }
  }
  rows.forEach((row, y) => [...row].forEach((ch, i) => {
    if (pal[ch]) { x.fillStyle = pal[ch]; x.fillRect((flip ? w - 1 - i : i) + 1, y + 1, 1, 1); }
  }));
  artCache.set(key, c);
  return c;
}

/**
 * A picture -> an NES-looking sprite: shrunk to w pixels wide, colors
 * stepped down, see-through edges made hard, and a dark outline.
 */
function pixelate(img, w, { outline = true } = {}) {
  const h = Math.round((img.naturalHeight * w) / img.naturalWidth);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d');
  x.imageSmoothingEnabled = true;
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, w, h);
  let data;
  try { data = x.getImageData(0, 0, w, h); } catch { return null; }
  const d = data.data;
  const step = (v) => Math.min(255, Math.floor(v / 32) * 32 + 16);
  for (let i = 0; i < d.length; i += 4) {
    d[i] = step(d[i]); d[i + 1] = step(d[i + 1]); d[i + 2] = step(d[i + 2]);
    d[i + 3] = d[i + 3] > 110 ? 255 : 0;
  }
  x.putImageData(data, 0, 0);
  const out = document.createElement('canvas');
  out.width = w + 2;
  out.height = h + 2;
  const o = out.getContext('2d');
  const solid = (i, j) => i >= 0 && j >= 0 && i < w && j < h && d[(j * w + i) * 4 + 3] > 0;
  o.fillStyle = 'rgba(20,18,14,0.75)';
  for (let j = -1; outline && j <= h; j += 1) {
    for (let i = -1; i <= w; i += 1) {
      if (!solid(i, j) && (solid(i - 1, j) || solid(i + 1, j) || solid(i, j - 1) || solid(i, j + 1))) o.fillRect(i + 1, j + 1, 1, 1);
    }
  }
  o.drawImage(c, 1, 1);
  return out;
}

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function seeded(seed) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

export class ArcadeView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ zoom?: 'close'|'whole' }} opts
   */
  constructor(canvas, { zoom = 'close' } = {}) {
    this.canvas = canvas;
    canvas.width = W;
    canvas.height = H;
    this.ctx = canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    this.zoomMode = zoom;
    // Senior Field from above, drawn once by the sim's field (an off-page canvas: it never animates).
    this.sf = new SimField(document.createElement('canvas'));
    this.fieldBgs = { senior: this.sf.base };
    this.world = document.createElement('canvas');
    this.world.width = W;
    this.world.height = H;
    this.wctx = this.world.getContext('2d');
    this.wctx.imageSmoothingEnabled = false;
    this.pv = document.createElement('canvas');
    this.pv.width = PW;
    this.pv.height = PH;
    this.pctx = this.pv.getContext('2d');
    this.pctx.imageSmoothingEnabled = false;
    this.pvBgs = {};
    // Chris the ump: the same picture Career Mode uses, boiled down to 8-bit.
    this.umpSprite = null;
    const img = new Image();
    img.onload = () => { this.umpSprite = pixelate(img, 30); };
    img.src = UMP_IMG;
    this.cam = { x: W / 2, y: H / 2, z: 1 };
    this.lastView = null;
    this.flash = 0;
    this.shake = 0;
  }

  setZoom(mode) { this.zoomMode = mode; }

  /** The two teams' logos (image URLs, '' for none), shown 8-bit on the matchup card. */
  setLogos(urls = []) {
    this.logos = [null, null];
    urls.forEach((url, i) => {
      if (!url) return;
      const img = new Image();
      img.onload = () => { this.logos[i] = pixelate(img, 36, { outline: false }); };
      img.src = url;
    });
  }

  /** The overhead field and the behind-the-plate scene for a park, drawn once each. */
  backgrounds(key) {
    if (!this.fieldBgs[key]) { this.sf.setPark(key); this.fieldBgs[key] = this.sf.base; }
    if (!this.pvBgs[key]) this.pvBgs[key] = drawPitchBackground(FIELDS[key] || FIELDS.senior);
    return { field: this.fieldBgs[key], pitch: this.pvBgs[key] };
  }

  /** Draw the game as it stands. dt: seconds since the last frame (for the camera). */
  draw(g, dt = 1 / 60) {
    usePark(g.park?.key);
    this.bg = this.backgrounds(PARK.key);
    const view = g.view === 'intro' ? 'intro' : g.view === 'field' && g.play ? 'field' : 'pitch';
    if (view !== this.lastView) {
      this.flash = 0.18;
      if (view === 'field') this.resetCamera(g);
      this.lastView = view;
    }
    const ctx = this.ctx;
    if (view === 'intro') this.drawIntro(g);
    else if (view === 'field') this.drawField(g, dt);
    else this.drawPitch(g);
    if (this.flash > 0) {
      ctx.fillStyle = `rgba(255,255,255,${(this.flash / 0.18) * 0.55})`;
      ctx.fillRect(0, 0, W, H);
      this.flash -= dt;
    }
    this.drawBanner(g);
    if (g.paused) this.drawPaused();
  }

  // ---- Pitch view ----------------------------------------------------------

  drawPitch(g) {
    const x = this.pctx;
    x.drawImage(this.bg.pitch, 0, 0);
    const pa = g.pa;
    const def = fieldTeam(g);
    const off = batTeam(g);
    const batter = currentBatter(g);
    const pitcher = currentPitcher(g);
    // Fielders out there (the infielders and outfielders in view).
    const people = [];
    for (const [slot, id] of Object.entries(def.field)) {
      if (slot === 'P' || slot === 'C') continue;
      const at = spotOf(slot);
      const p = proj(at.x, at.y);
      if (p.x < -10 || p.x > PW + 10) continue;
      people.push({ slot, id, p, d: at.y });
    }
    // Runners on base.
    g.bases.forEach((id, i) => {
      if (!id) return;
      const b = BASES[i + 1];
      const lead = [null, { x: 6, y: -4 }, { x: -5, y: -3 }, { x: 4, y: -6 }][i + 1];
      const p = proj(b.x + lead.x, b.y + lead.y);
      if (p.x < -10 || p.x > PW + 10) return;
      people.push({ runner: true, id, p, d: b.y });
    });
    people.sort((a, b) => b.d - a.d);
    for (const o of people) {
      const img = sprite(o.runner ? 'stand' : 'ready', o.runner ? off.color : def.color, skinOf(o.id));
      const scale = clamp(o.p.s * 0.95, 0.45, 1);
      const w = Math.round(10 * scale);
      const h = Math.round(14 * scale);
      x.drawImage(img, Math.round(o.p.x - w / 2), Math.round(o.p.y - h), w, h);
    }

    // The pitcher.
    const pp = proj(0, 50);
    const pimg = art('pitcher', def.color, skinOf(pitcher.id));
    const px = Math.round(pp.x - 7);
    const py = Math.round(pp.y - 23);
    x.drawImage(pimg, px, py);
    // Arms: set, swing back, release, follow through.
    const ph = pa?.phase;
    const t = pa?.t || 0;
    let arm = 'set';
    if (ph === 'windup') arm = t < 0.3 ? 'back' : 'through';
    else if (ph === 'flight' && t < 0.25) arm = 'follow';
    const skin = skinOf(pitcher.id);
    const hands = {
      set: [{ x: 5, y: 11 }, { x: 8, y: 11 }],
      back: [{ x: 0, y: 15 }, { x: 9, y: 11 }],
      through: [{ x: 3, y: 13 }, { x: 9, y: 11 }],
      follow: [{ x: 1, y: 5 }, { x: 9, y: 12 }]
    }[arm];
    const sh = [{ x: 2, y: 9 }, { x: 10, y: 9 }];
    hands.forEach((hd, i) => {
      x.strokeStyle = def.color;
      x.lineWidth = 2;
      x.beginPath();
      x.moveTo(px + sh[i].x, py + sh[i].y);
      x.lineTo(px + hd.x, py + hd.y);
      x.stroke();
      x.fillStyle = i === 1 ? '#7a4a24' : skin;
      x.fillRect(px + hd.x - 1, py + hd.y - 1, 2, 2);
    });
    if (arm === 'set' || arm === 'back') {
      x.fillStyle = '#fff';
      const bh = arm === 'set' ? hands[0] : hands[0];
      x.fillRect(px + bh.x - 1, py + bh.y - 2, 2, 2);
    }

    // The aim (when the person pitches): the landing spot and the arc it'll take.
    if (pa && humanFields(g) && (ph === 'ready' || ph === 'windup')) this.drawAim(x, pa);

    // The ball and its shadow.
    const ball = pa?.ball;
    const drawBall = () => {
      if (!ball || (ph !== 'flight' && ph !== 'after') || ball.y < -4) return;
      const sp = proj(ball.x, ball.y, 0);
      const bp = proj(ball.x, ball.y, ball.h);
      const r = clamp(0.32 * bp.s, 1, 5);
      x.fillStyle = 'rgba(0,0,0,0.33)';
      x.beginPath();
      x.ellipse(sp.x, sp.y, r * 1.1, r * 0.45, 0, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = '#2b2b2b';
      x.beginPath();
      x.arc(bp.x, bp.y, r + 0.7, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = '#fffdf2';
      x.beginPath();
      x.arc(bp.x, bp.y, r, 0, Math.PI * 2);
      x.fill();
      if (r >= 3) { x.fillStyle = '#d33'; x.fillRect(Math.round(bp.x - 1), Math.round(bp.y - r + 1), 1, 1); }
    };
    // Far ball behind the batter? Draw it before him only when it's past him (rare); otherwise after.
    // The batter.
    const bats = pa?.bats || 'R';
    const side = bats === 'L' ? 1 : -1;
    const bxFt = side * 2.45 + (pa?.box || 0);
    const bp = proj(bxFt, 0.3);
    const bimg = art('batter', off.color, skinOf(batter.id), bats === 'L');
    const bw = bimg.width * 2;
    const bh2 = bimg.height * 2;
    const bx = Math.round(bp.x - bw / 2);
    const by = Math.round(bp.y - bh2 + 2);
    drawBall();
    x.drawImage(bimg, bx, by, bw, bh2);
    // His number on his back (from the team's roster), in the shirt's contrast color.
    if (batter.number) drawNumber(x, batter.number, bx + bw / 2, by + 2 * 8, 2, inkOn(off.color));
    // Bat and hands: up behind his head, then around through the zone.
    const swing = pa?.swing;
    let k = 0;
    if (swing) k = clamp((t - swing.at) / 0.22, 0, 1);
    const toward = -side;   // he faces the plate
    const handX = bx + bw / 2 + toward * 6 + toward * 10 * Math.sin(k * Math.PI * 0.6);
    const handY = by + 18 + 8 * Math.sin(k * Math.PI * 0.5);
    let ang;
    if (k < 0.55) ang = lerp(-112, 0, k / 0.55);
    else ang = lerp(0, 55, (k - 0.55) / 0.45);
    const rad = (ang * Math.PI) / 180;
    const len = 26;
    const ex = handX + toward * Math.cos(rad) * len;
    const ey = handY + Math.sin(rad) * len;
    x.strokeStyle = '#2a1d10';
    x.lineWidth = 4;
    x.beginPath(); x.moveTo(handX, handY); x.lineTo(ex, ey); x.stroke();
    x.strokeStyle = '#d4a65f';
    x.lineWidth = 2;
    x.beginPath(); x.moveTo(handX, handY); x.lineTo(ex, ey); x.stroke();
    x.fillStyle = skinOf(batter.id);
    x.fillRect(Math.round(handX) - 2, Math.round(handY) - 2, 4, 4);

    // The catcher, crouched behind the mat (low in the frame so the mat shows).
    const cimg = art('catcher', def.color, skinOf(def.field.C));
    x.drawImage(cimg, Math.round(CAM.cx - cimg.width * 0.75), PH - Math.round(cimg.height * 1.5) + 2, Math.round(cimg.width * 1.5), Math.round(cimg.height * 1.5));

    // Flat or illegal: Chris the ump pops up and yells it, like in the other two games.
    if (pa?.ump && ph === 'after') this.drawUmp(x, pa.ump, pa.t);
    // The ump's call.
    else if (pa?.call && ph === 'after') {
      const strike = /STRIKE|FOUL/.test(pa.call);
      textBox(x, pa.call, PW / 2, 34, { size: 8, color: strike ? '#ffd84a' : '#9fe870' });
    }
    // Who's up (the DOM has the names; this is the NES touch).
    if (ph === 'ready' && pa.t < 1.4) textBox(x, nameTag(batter.name), PW / 2, 18, { size: 6, color: '#ffffff' });

    if (humanFields(g) && pa && ph !== 'inplay') this.drawArcMeter(x, pa);

    const ctx = this.ctx;
    ctx.drawImage(this.pv, 0, 0, PW, PH, 0, 0, W, H);
  }

  /** The matchup card: logos, names, the park, the starting pitchers. */
  drawIntro(g) {
    const x = this.pctx;
    x.fillStyle = '#0d1b3e';
    x.fillRect(0, 0, PW, PH);
    // A border, NES menu style.
    x.fillStyle = '#ffffff';
    x.fillRect(4, 4, PW - 8, 2); x.fillRect(4, PH - 6, PW - 8, 2); x.fillRect(4, 4, 2, PH - 8); x.fillRect(PW - 6, 4, 2, PH - 8);
    textBox(x, 'BACKYARD ACES', PW / 2, 20, { size: 9, color: '#ffd84a', bg: null });
    const sides = [{ t: g.teams[0], cx: 58, label: 'AWAY' }, { t: g.teams[1], cx: PW - 58, label: 'HOME' }];
    sides.forEach(({ t, cx, label }, i) => {
      const logo = this.logos?.[i];
      if (logo) x.drawImage(logo, Math.round(cx - logo.width), 40, logo.width * 2, logo.height * 2);
      else { x.fillStyle = t.color; x.fillRect(cx - 24, 44, 48, 48); }
      textBox(x, label, cx, 120, { size: 5, color: '#9fb3d9', bg: null });
      wrapText(x, t.name.toUpperCase(), cx, 132, 96, 7, t.color === '#1a1a1a' ? '#ffffff' : '#ffffff');
      const p = t.roster[t.field.P];
      textBox(x, 'PITCHER', cx, 160, { size: 5, color: '#9fb3d9', bg: null });
      wrapText(x, `${p.number ? `#${p.number} ` : ''}${nameTag(p.name)}`, cx, 172, 100, 6, '#ffffff');
    });
    textBox(x, 'VS', PW / 2, 70, { size: 12, color: '#ff7a6b', bg: null });
    textBox(x, (g.park?.name || 'Senior Field').toUpperCase(), PW / 2, 196, { size: 6, color: '#9fe870', bg: null });
    if (Math.floor(g.t * 2) % 2 === 0 && g.human !== null) textBox(x, 'PRESS A', PW / 2, 218, { size: 7, color: '#ffffff', bg: null });
    this.ctx.drawImage(this.pv, 0, 0, PW, PH, 0, 0, W, H);
  }

  drawAim(x, pa) {
    const land = proj(pa.aim.x, -0.9);
    x.strokeStyle = 'rgba(255,216,74,0.95)';
    x.lineWidth = 1;
    x.beginPath();
    x.ellipse(land.x, land.y, 5, 2, 0, 0, Math.PI * 2);
    x.stroke();
    x.fillStyle = 'rgba(255,216,74,0.95)';
    x.fillRect(Math.round(land.x), Math.round(land.y), 1, 1);
    // The arc, dotted.
    const top = Math.max(4.5, pa.aim.h);
    const vh = Math.sqrt(64 * (top - 4));
    const T = (vh + Math.sqrt(vh * vh + 256)) / 32;
    const legal = pa.aim.h >= ARC.min && pa.aim.h <= ARC.max;
    x.fillStyle = legal ? 'rgba(255,255,255,0.75)' : 'rgba(255,122,107,0.85)';
    for (let i = 1; i < 16; i += 1) {
      const tt = (T * i) / 16;
      const y = 47.5 + ((-0.9 - 47.5) / T) * tt;
      const h = 4 + vh * tt - 16 * tt * tt;
      const p = proj((pa.aim.x / T) * tt, y, h);
      x.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
    }
  }

  drawArcMeter(x, pa) {
    const X = PW - 12;
    const top = 40;
    const bottom = 140;
    const toY = (h) => bottom - ((h - AIM.hMin) / (AIM.hMax - AIM.hMin)) * (bottom - top);
    x.fillStyle = 'rgba(0,0,0,0.55)';
    x.fillRect(X - 3, top - 3, 10, bottom - top + 6);
    x.fillStyle = '#b42318';
    x.fillRect(X, top, 4, bottom - top);
    x.fillStyle = '#3c8d2f';
    x.fillRect(X, toY(ARC.max), 4, toY(ARC.min) - toY(ARC.max));
    x.fillStyle = '#ffd84a';
    x.fillRect(X - 3, Math.round(toY(pa.aim.h)) - 1, 10, 2);
    // Once it's thrown: where the top of the arc really was (white tick), which can miss the aim.
    const ball = pa.ball;
    if (ball && (pa.phase === 'flight' || pa.phase === 'after')) {
      const ty = Math.round(toY(clamp(ball.apex, AIM.hMin, AIM.hMax)));
      x.fillStyle = '#ffffff';
      x.fillRect(X - 5, ty - 1, 14, 2);
      x.fillRect(X - 7, ty - 2, 2, 4);
    }
    textBox(x, 'ARC', X + 2, top - 10, { size: 5, color: '#ffffff', pad: 1 });
  }

  /** Chris the ump: up from the bottom right, pointing, with the call in a bubble. */
  drawUmp(x, text, t) {
    const img = this.umpSprite || art('ump', '#a9c6e8', '#e2b48c');
    const pop = clamp(t / 0.16, 0, 1);
    const bounce = t < 0.16 ? 0 : Math.max(0, Math.sin((t - 0.16) * 18) * 3 * (1 - (t - 0.16) * 3));
    const w = img.width;
    const h = img.height;
    const left = PW - w - 4;
    const topY = Math.round(PH - h * pop + 6 - bounce);
    x.drawImage(img, left, topY);
    if (pop < 1) return;
    // The bubble, to his left, tail toward his head.
    x.save();
    x.font = `9px ${FONT}`;
    x.textBaseline = 'middle';
    const tw = Math.ceil(x.measureText(text).width);
    const bw = tw + 12;
    const bh = 18;
    const bx = left - bw - 2;
    const by = topY + 2;
    x.fillStyle = '#ffffff';
    x.fillRect(bx, by, bw, bh);
    x.fillStyle = '#b3261e';
    x.fillRect(bx, by, bw, 2); x.fillRect(bx, by + bh - 2, bw, 2); x.fillRect(bx, by, 2, bh); x.fillRect(bx + bw - 2, by, 2, bh);
    x.fillStyle = '#ffffff';
    x.fillRect(bx + bw - 2, by + 5, 6, 5);
    x.fillStyle = '#b3261e';
    x.fillRect(bx + bw + 2, by + 6, 2, 2);
    x.fillText(text, bx + 6, by + bh / 2 + 1);
    x.restore();
  }

  // ---- Field view ------------------------------------------------------------

  resetCamera(g) {
    const z = this.zoomMode === 'close' ? closeZoom() : 1;
    const home = toPx({ x: 0, y: 30 });
    this.cam = { x: home.x, y: home.y, z };
    this.clampCam();
  }

  clampCam() {
    const c = this.cam;
    const vw = W / c.z;
    const vh = H / c.z;
    c.x = clamp(c.x, vw / 2, W - vw / 2);
    c.y = clamp(c.y, vh / 2, H - vh / 2);
  }

  drawField(g, dt) {
    const play = g.play;
    const w = this.wctx;
    w.drawImage(this.bg.field, 0, 0);
    const def = fieldTeam(g);
    const off = batTeam(g);
    const b = play.ball;
    // People, far to near.
    const people = [];
    for (const f of play.fielders) {
      const frame = f.windup ? 'stand' : f.moving ? (f.frame % 0.26 < 0.13 ? 'run1' : 'run2') : b.holder === f ? 'stand' : 'ready';
      people.push({ at: f, frame, color: def.color, id: f.id, f });
    }
    for (const r of play.runners) {
      if (r.scored) continue;
      if (r.out && !r.outShown) r.outAt = r.outAt ?? play.t;
      if (r.out && play.t - r.outAt > 0.9) continue;
      const at = runnerXY(r);
      const frame = r.out ? 'arms' : r.moving ? (r.frame % 0.24 < 0.12 ? 'run1' : 'run2') : 'stand';
      people.push({ at, frame, color: off.color, id: r.id, r });
    }
    people.sort((a, c) => c.at.y - a.at.y);
    for (const o of people) {
      const q = toPx(o.at);
      w.fillStyle = 'rgba(0,0,0,0.35)';
      w.fillRect(q.x - 3, q.y, 7, 2);
      w.drawImage(sprite(o.frame, o.color, skinOf(o.id)), q.x - 5, q.y - 13);
      if (o.f && b.holder === o.f) { w.fillStyle = '#7a4a24'; w.fillRect(q.x + 3, q.y - 7, 2, 2); w.fillStyle = '#fff'; w.fillRect(q.x + 4, q.y - 8, 1, 1); }
      if (o.r?.out && play.t - o.r.outAt < 0.9) {
        w.font = `6px ${FONT}`;
        w.textAlign = 'center';
        w.fillStyle = '#000';
        w.fillText('OUT', q.x + 1, q.y - 16);
        w.fillStyle = '#ff7a6b';
        w.fillText('OUT', q.x, q.y - 17);
      }
    }
    // The person's fielder: a blinking arrow over his head.
    if (humanFields(g) && play.controlled && Math.floor(g.t * 6) % 2 === 0) {
      const q = toPx(play.controlled);
      w.fillStyle = '#ffd84a';
      w.beginPath();
      w.moveTo(q.x - 3, q.y - 20); w.lineTo(q.x + 4, q.y - 20); w.lineTo(q.x + 0.5, q.y - 16);
      w.closePath();
      w.fill();
    }
    // The ball.
    if (b.state !== 'dead' && b.state !== 'held') {
      const gq = toPx(b);
      w.fillStyle = 'rgba(0,0,0,0.4)';
      w.fillRect(gq.x - 1, gq.y, 3, 1);
      const yy = Math.round(gq.y - b.h * 0.8);
      const big = b.h > 40 ? 2 : b.h > 15 ? 1 : 0;
      w.fillStyle = 'rgba(30,25,20,0.6)';
      w.fillRect(gq.x - 2 - big, yy - 2 - big, 4 + big * 2, 4 + big * 2);
      w.fillStyle = '#ffffff';
      w.fillRect(gq.x - 1 - big, yy - 1 - big, 2 + big * 2, 2 + big * 2);
    }

    // Camera: follow the ball (or whoever has it), a little ahead of it.
    const c = this.cam;
    const z = this.zoomMode === 'close' ? closeZoom() : 1;
    c.z += (z - c.z) * Math.min(1, dt * 4);
    let target = toPx(b.state === 'held' ? b.holder : b);
    if (b.state === 'dead' || play.award) {
      const lead = play.runners.filter((r) => !r.out && !r.scored).map(runnerXY)[0];
      if (lead) target = toPx(lead);
    }
    if (b.state === 'air' || b.state === 'ground') { target.x += b.vx * 0.25; target.y -= b.vy * 0.25; }
    const k = Math.min(1, dt * 5);
    c.x += (target.x - c.x) * k;
    c.y += (target.y - c.y) * k;
    this.clampCam();
    const vw = W / c.z;
    const vh = H / c.z;
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.world, c.x - vw / 2, c.y - vh / 2, vw, vh, 0, 0, W, H);

    // Screen-space helpers: where throws go, and the little diamond.
    const toScreen = (p) => { const q = toPx(p); return { x: (q.x - (c.x - vw / 2)) * c.z, y: (q.y - (c.y - vh / 2)) * c.z }; };
    if (humanFields(g) && b.state === 'held' && b.holder === play.controlled) {
      const labels = [null, '→', '↑', '←', '↓'];
      for (let i = 1; i <= 4; i += 1) {
        const s = toScreen(BASES[i]);
        if (s.x < 8 || s.x > W - 8 || s.y < 8 || s.y > H - 8) continue;
        textBox(ctx, labels[i], s.x, s.y - 18, { size: 9, color: '#ffd84a', pad: 2 });
      }
    }
    if (c.z > 1.2) this.drawMiniDiamond(ctx, g);
  }

  drawMiniDiamond(ctx, g) {
    const play = g.play;
    const S = 0.42;
    const ox = W - 44;
    const oy = 92;
    const at = (p) => ({ x: ox + p.x * S, y: oy - p.y * S });
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(ox - 34, oy - 84, 68, 100);
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    [0, 1, 2, 3, 0].forEach((i, n) => { const p = at(BASES[i]); if (n) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
    ctx.stroke();
    for (let i = 1; i <= 3; i += 1) { const p = at(BASES[i]); ctx.fillStyle = '#fff'; ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3); }
    for (const f of play.fielders) { const p = at(f); if (p.y < oy - 84) continue; ctx.fillStyle = fieldTeam(g).color; ctx.fillRect(p.x - 1, p.y - 1, 2, 2); }
    for (const r of play.runners) {
      if (r.out || r.scored) continue;
      const p = at(runnerXY(r));
      ctx.fillStyle = batTeam(g).color;
      ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
      ctx.strokeStyle = '#fff';
      ctx.strokeRect(p.x - 2.5, p.y - 2.5, 5, 5);
    }
    const bp = at(play.ball);
    if (bp.y > oy - 86) { ctx.fillStyle = '#ffd84a'; ctx.fillRect(bp.x - 1, bp.y - 1, 3, 3); }
    // With the ball in the person's hands: which way throws to which base.
    const b = play.ball;
    if (humanFields(g) && b.state === 'held' && b.holder === play.controlled) {
      ctx.save();
      ctx.font = `8px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffd84a';
      const marks = [[1, '\u2192', 9, 0], [2, '\u2191', 0, -9], [3, '\u2190', -9, 0], [4, '\u2193', 0, 9]];
      for (const [i, ch, dx, dy] of marks) { const p = at(BASES[i]); ctx.fillText(ch, p.x + dx, p.y + dy); }
      ctx.restore();
    }
  }

  // ---- Overlays ----------------------------------------------------------------

  drawBanner(g) {
    const bn = g.banner;
    if (!bn) return;
    const ctx = this.ctx;
    const age = g.t - bn.at;
    const pop = Math.min(1, age / 0.12);
    const size = Math.round(lerp(10, bn.text.length > 14 ? 16 : 20, pop));
    textBox(ctx, bn.text, W / 2, 70, { size, color: bn.color, pad: 8, bg: 'rgba(10,12,20,0.78)' });
    if (bn.sub) textBox(ctx, bn.sub, W / 2, 104, { size: 9, color: '#ffffff', pad: 5, bg: 'rgba(10,12,20,0.7)' });
  }

  drawPaused() {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, 0, W, H);
    textBox(ctx, 'PAUSED', W / 2, H / 2 - 10, { size: 20, color: '#ffd84a', pad: 8 });
    textBox(ctx, 'START TO PLAY ON', W / 2, H / 2 + 24, { size: 8, color: '#ffffff', pad: 4 });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// The park being drawn (set at the top of each draw): its overhead framing and spots.
let PARK = FIELDS.senior;
let V = VIEWS.senior;
function usePark(key) {
  PARK = FIELDS[key] || FIELDS.senior;
  V = VIEWS[PARK.key] || VIEWS.senior;
}
function toPx(p) { return { x: Math.round(V.homeX + p.x * V.scale), y: Math.round(V.homeY - p.y * V.scale) }; }
/** Close camera: the same size on screen in either park (Field of Dreams is framed smaller). */
const closeZoom = () => 1.9 * (VIEWS.senior.scale / V.scale);

const spotOf = (slot) => spotXY(slot, PARK);

function nameTag(name) {
  const parts = String(name || '').trim().split(/\s+/);
  return (parts.length > 1 ? `${parts[0][0]}. ${parts.slice(1).join(' ')}` : parts[0] || '').toUpperCase();
}

/** Pixel-font text with a dark box behind it. */
function textBox(ctx, text, x, y, { size = 8, color = '#fff', pad = 3, bg = 'rgba(10,12,20,0.72)' } = {}) {
  ctx.save();
  ctx.font = `${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width;
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(Math.round(x - w / 2 - pad), Math.round(y - size / 2 - pad), Math.round(w + pad * 2), Math.round(size + pad * 2));
  }
  ctx.fillStyle = 'rgba(0,0,0,0.85)';
  ctx.fillText(text, Math.round(x) + 1, Math.round(y) + 1);
  ctx.fillStyle = color;
  ctx.fillText(text, Math.round(x), Math.round(y));
  ctx.restore();
}

/**
 * The park from behind the plate, drawn once. Senior Field: a fall sky, the
 * school and the trees past center, the fence and hedge across right, dry
 * grass, the all-dirt infield. Field of Dreams: a summer sky, thick trees
 * and the light poles past the fence, the tall fence from the left-field pole
 * to center and the lower one round to right, striped green grass. Then the
 * plate and the strike mat.
 */
function drawPitchBackground(pk = FIELDS.senior) {
  const c = document.createElement('canvas');
  c.width = PW;
  c.height = PH;
  const x = c.getContext('2d');
  x.imageSmoothingEnabled = false;
  const rand = seeded(19900714);
  const dreams = pk.key === 'dreams';

  // Sky.
  const sky = x.createLinearGradient(0, 0, 0, CAM.hz);
  sky.addColorStop(0, dreams ? '#5d9be0' : '#7fb2e0');
  sky.addColorStop(1, dreams ? '#c3dcf2' : '#cfe2ef');
  x.fillStyle = sky;
  x.fillRect(0, 0, PW, Math.ceil(CAM.hz));
  // A couple of pixel clouds.
  x.fillStyle = 'rgba(255,255,255,0.85)';
  [[30, 12, 22], [150, 8, 30], [190, 22, 16]].forEach(([cx, cy, w]) => {
    x.fillRect(cx, cy, w, 4); x.fillRect(cx + 4, cy - 3, w - 10, 3); x.fillRect(cx + 2, cy + 4, w - 4, 2);
  });
  if (dreams) drawDreamsSkyline(x, rand);
  else drawSeniorSkyline(x, rand);

  // The ground, row by row in perspective.
  const img = x.getImageData(0, 0, PW, PH);
  const data = img.data;
  const put = (i, hex, j = 0) => {
    const n = parseInt(hex.slice(1), 16);
    data[i] = clamp(((n >> 16) & 255) + j, 0, 255);
    data[i + 1] = clamp(((n >> 8) & 255) + j, 0, 255);
    data[i + 2] = clamp((n & 255) + j, 0, 255);
    data[i + 3] = 255;
  };
  const fenceAt = (a) => {
    if (dreams) return fenceHitAt(a, pk)?.r ?? null;
    // Senior Field: fence across right and center, the gap in right-center, open in left.
    if (a > 13 && a < 52) return 236 - (a - 13) * 1.1;
    if (a >= 9 && a <= 13) return null;            // the gap
    if (a > -7 && a < 9) return 245 + (9 - a) * 4;
    return null;
  };
  for (let sy = Math.ceil(CAM.hz) + 1; sy < PH; sy += 1) {
    const y = rowDepth(sy);
    const d = y - CAM.y;
    for (let sx = 0; sx < PW; sx += 1) {
      const xf = ((sx - CAM.cx) * d) / CAM.f;
      const r = Math.hypot(xf, y);
      const a = (Math.atan2(xf, y) * 180) / Math.PI;
      const i = (sy * PW + sx) * 4;
      const n = (rand() - 0.5) * 14;
      const fence = fenceAt(a);
      if (dreams) {
        // Past the fence (or past the poles in foul ground): the rough and the woods.
        if ((fence && r > fence) || (!fence && r > 200)) { put(i, '#4f7f35', n); continue; }
      } else {
        if (fence && r > fence + 4) { put(i, '#56702f', n); continue; }           // hedge beyond the fence
        if (fence && r > fence) { put(i, (sx + sy) % 2 ? '#3a3e3b' : '#55594f'); continue; }
        if (r > 330) { put(i, '#a38b68', n); continue; }
      }
      // Infield dirt: the skinned diamond, the home-plate circle.
      const infield = Math.hypot(xf, y - 46) < 66 && y > Math.abs(xf) - 14;
      const homeCircle = r < 13;
      const line = Math.abs(Math.abs(xf) - y) < Math.max(0.35, 0.9 * d / 120) && y > 0 && y < 230;
      if (line) { put(i, '#f6f3ea'); continue; }
      if (infield || homeCircle) { put(i, dreams ? '#d9a56c' : '#dcc39f', n); continue; }
      if (dreams) {
        // Summer: green, mowed in diagonal stripes.
        put(i, (Math.floor((xf + y) / 14) % 2) ? '#5f9b3f' : '#6cab48', n);
        continue;
      }
      // Outfield grass: olive in the mowed stripes, drier and paler deep.
      const deep = r > 250;
      put(i, deep ? '#b39b76' : (Math.floor(r / 16) % 2) ? '#9c9d63' : '#93955c', n);
    }
  }
  x.putImageData(img, 0, 0);
  if (dreams) drawDreamsFence(x, pk);

  // Second base, the rubber.
  const quad = (pts, fill) => {
    x.fillStyle = fill;
    x.beginPath();
    pts.forEach((p, i) => { const q = proj(p.x, p.y, p.h || 0); if (i) x.lineTo(q.x, q.y); else x.moveTo(q.x, q.y); });
    x.closePath();
    x.fill();
  };
  const B2 = BASES[2];
  quad([{ x: B2.x - 1.2, y: B2.y }, { x: B2.x, y: B2.y + 1.2 }, { x: B2.x + 1.2, y: B2.y }, { x: B2.x, y: B2.y - 1.2 }], '#ffffff');
  quad([{ x: -1, y: 49.8 }, { x: 1, y: 49.8 }, { x: 1, y: 50.3 }, { x: -1, y: 50.3 }], '#ffffff');
  // The strike mat (behind the plate), the plate, the batter's boxes.
  quad([{ x: MAT.x0, y: MAT.y0 }, { x: MAT.x1, y: MAT.y0 }, { x: MAT.x1, y: MAT.y1 }, { x: MAT.x0, y: MAT.y1 }], '#26282b');
  quad([{ x: MAT.x0 + 0.08, y: MAT.y0 + 0.08 }, { x: MAT.x1 - 0.08, y: MAT.y0 + 0.08 }, { x: MAT.x1 - 0.08, y: MAT.y1 - 0.08 }, { x: MAT.x0 + 0.08, y: MAT.y1 - 0.08 }], '#33363a');
  quad([{ x: -0.71, y: 0.71 }, { x: 0.71, y: 0.71 }, { x: 0.71, y: 0 }, { x: 0, y: -0.71 }, { x: -0.71, y: 0 }], '#ffffff');
  x.strokeStyle = 'rgba(246,243,234,0.9)';
  x.lineWidth = 1;
  for (const sgn of [-1, 1]) {
    const pts = [{ x: sgn * 1.3, y: -3.5 }, { x: sgn * 4.3, y: -3.5 }, { x: sgn * 4.3, y: 3.5 }, { x: sgn * 1.3, y: 3.5 }];
    x.beginPath();
    pts.forEach((p, i) => { const q = proj(p.x, p.y); if (i) x.lineTo(q.x, q.y); else x.moveTo(q.x, q.y); });
    x.closePath();
    x.stroke();
  }
  return c;
}

/** Senior Field past center: the school and fall trees. */
function drawSeniorSkyline(x, rand) {
  const sb = Math.ceil(CAM.hz);   // the school sits on the horizon
  x.fillStyle = '#9a5a44';
  x.fillRect(70, sb - 20, 96, 20);
  x.fillStyle = '#7d4635';
  x.fillRect(70, sb - 20, 96, 3);
  x.fillStyle = '#c8cbcc';
  x.fillRect(68, sb - 23, 100, 3);
  x.fillStyle = '#d9e6ee';
  for (let i = 0; i < 11; i += 1) x.fillRect(74 + i * 8, sb - 14, 4, 5);
  x.fillStyle = '#c9b48e';
  x.fillRect(108, sb - 9, 18, 9);
  // Fall trees along the horizon.
  const treeCols = ['#56783a', '#3c5a28', '#b9a84a', '#8f8434', '#c47b2c', '#a3542a', '#d4c463'];
  for (let i = 0; i < 60; i += 1) {
    const tx = Math.floor(rand() * (PW + 20)) - 10;
    if (tx > 66 && tx < 170 && rand() < 0.75) continue;
    const ty = Math.ceil(CAM.hz) - 26 + Math.floor(rand() * 22);
    const r = 5 + Math.floor(rand() * 7);
    x.fillStyle = treeCols[Math.floor(rand() * treeCols.length)];
    x.beginPath();
    x.arc(tx, ty, r, 0, Math.PI * 2);
    x.fill();
  }
  for (let i = 0; i < 400; i += 1) {
    x.fillStyle = treeCols[Math.floor(rand() * treeCols.length)];
    const tx = Math.floor(rand() * PW);
    const ty = Math.ceil(CAM.hz) - 30 + Math.floor(rand() * 30);
    if (tx > 68 && tx < 168 && ty < CAM.hz - 2) continue;
    x.fillRect(tx, ty, 2, 2);
  }
}

/** Field of Dreams past the fence: thick summer woods (thickest behind left and center) and the light poles. */
function drawDreamsSkyline(x, rand) {
  const hz = Math.ceil(CAM.hz);
  const cols = ['#3f6e2c', '#2c5420', '#5c8a3c', '#35602a', '#4a7a32'];
  for (let i = 0; i < 90; i += 1) {
    const tx = Math.floor(rand() * (PW + 20)) - 10;
    const tall = tx < PW * 0.6 ? 1 : 0.65;   // taller woods behind left and center
    const ty = hz - Math.floor((10 + rand() * 22) * tall);
    const r = 5 + Math.floor(rand() * 8);
    x.fillStyle = cols[Math.floor(rand() * cols.length)];
    x.beginPath();
    x.arc(tx, ty, r, 0, Math.PI * 2);
    x.fill();
  }
  x.fillStyle = cols[1];
  x.fillRect(0, hz - 8, PW, 9);
  for (let i = 0; i < 500; i += 1) {
    x.fillStyle = cols[Math.floor(rand() * cols.length)];
    x.fillRect(Math.floor(rand() * PW), hz - 36 + Math.floor(rand() * 36), 2, 2);
  }
  // The light poles (outside the fence): tall gray poles with a bank of lights.
  for (const px of [8, 62, 168, 214]) {
    const top = 6 + (px % 5);
    x.fillStyle = '#8b8f91';
    x.fillRect(px, top + 6, 2, hz - top - 6);
    x.fillStyle = '#3d4247';
    x.fillRect(px - 5, top, 12, 7);
    x.fillStyle = '#f2f0d8';
    for (let k = 0; k < 3; k += 1) { x.fillRect(px - 4 + k * 4, top + 1, 2, 2); x.fillRect(px - 4 + k * 4, top + 4, 2, 2); }
  }
}

/** Where a straight line from home at angle a (deg, + toward right) meets the fence: { r, i } or null. */
function fenceHitAt(a, pk) {
  const rad = (a * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = Math.cos(rad);
  let best = null;
  pk.fence.forEach(([p, q], i) => {
    const ex = q.x - p.x;
    const ey = q.y - p.y;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) return;
    const t = (p.x * ey - p.y * ex) / den;
    const u = (p.x * dy - p.y * dx) / den;
    if (t > 0 && u >= 0 && u <= 1 && (!best || t < best.r)) best = { r: t, i };
  });
  return best;
}

/**
 * Field of Dreams' fence, standing up: column by column, from where the fence
 * meets the ground, as tall as it is (the tall dark windscreen in left and
 * center, a lower chain-link fence in right; the hole in center left open).
 */
function drawDreamsFence(x, pk) {
  const heights = FENCE_HEIGHTS.dreams;
  for (let sx = 0; sx < PW; sx += 1) {
    for (let sy = PH - 1; sy > CAM.hz + 1; sy -= 1) {
      const y = rowDepth(sy);
      const d = y - CAM.y;
      const xf = ((sx - CAM.cx) * d) / CAM.f;
      const a = (Math.atan2(xf, y) * 180) / Math.PI;
      const hit = fenceHitAt(a, pk);
      if (!hit || Math.hypot(xf, y) < hit.r) continue;
      if (pk.gap && Math.abs(a - (Math.atan2(pk.gap[0].x, pk.gap[0].y) * 180) / Math.PI) < 0.35) break;   // the hole
      const h = heights[hit.i] ?? 8;
      const top = Math.round(sy - (h * CAM.f) / d);
      const tall = hit.i === 0;
      for (let yy = top; yy <= sy; yy += 1) {
        x.fillStyle = tall ? ((yy - top) % 4 === 0 ? '#3a5a3e' : '#2f4a33') : ((sx + yy) % 2 ? '#5d635e' : '#7a807a');
        x.fillRect(sx, yy, 1, 1);
      }
      x.fillStyle = tall ? '#1f3323' : '#4a4f4b';
      x.fillRect(sx, top, 1, 1);
      break;
    }
  }
}

// 3 x 5 digits for jersey numbers.
const DIGITS = {
  0: ['111', '101', '101', '101', '111'], 1: ['010', '110', '010', '010', '111'], 2: ['111', '001', '111', '100', '111'],
  3: ['111', '001', '111', '001', '111'], 4: ['101', '101', '111', '001', '001'], 5: ['111', '100', '111', '001', '111'],
  6: ['111', '100', '111', '101', '111'], 7: ['111', '001', '001', '010', '010'], 8: ['111', '101', '111', '101', '111'],
  9: ['111', '101', '111', '001', '111']
};
/** A jersey number (up to two digits) centered at cx, top at y, in pixels of size px. */
function drawNumber(x, num, cx, y, px, color) {
  const ds = String(num).replace(/\D/g, '').slice(0, 2);
  if (!ds) return;
  const w = (ds.length * 4 - 1) * px;
  let left = Math.round(cx - w / 2);
  x.fillStyle = color;
  for (const d of ds) {
    DIGITS[d].forEach((row, j) => [...row].forEach((on, i) => { if (on === '1') x.fillRect(left + i * px, y + j * px, px, px); }));
    left += 4 * px;
  }
}

/** Pixel-font text on one or two centered lines, wrapped to maxW. */
function wrapText(x, text, cx, y, maxW, size, color) {
  x.save();
  x.font = `${size}px ${FONT}`;
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (x.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  x.restore();
  lines.slice(0, 2).forEach((l, i) => textBox(x, l, cx, y + i * (size + 4), { size, color, bg: null }));
}
