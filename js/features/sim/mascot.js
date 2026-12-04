// js/features/sim/mascot.js
// The team mascots for Career Mode: Eggy (eggplant), Zuke (zucchini) and
// Charlie (carrot). Same pixel art and dance as Zuke, the home-run zucchini
// in js/features/sim/field.js (shuffle, shuffle, hop, spin, arms up), with
// each vegetable's own shape and colors.

export const MASCOTS = Object.freeze({
  eggplant: { name: 'Eggy', dark: '#2e1640', body: '#5b2a78', light: '#8b57ab', stem: '#4f7a2a' },
  zucchini: { name: 'Zuke', dark: '#1f4a1c', body: '#2f6b2a', light: '#5d9a45', stem: '#7a6a2e' },
  carrot: { name: 'Charlie', dark: '#8a3d0c', body: '#e8751a', light: '#f6a65a', stem: '#3f8f2f' }
});

// Half-width of the body for each row from the bottom (rows 3-20 -> 0-17).
const SHAPES = {
  zucchini: (b) => [1, 2, 3, 3][Math.min(3, Math.min(b, 17 - b))],
  eggplant: (b) => (b === 0 ? 2 : b === 1 ? 3 : b <= 8 ? 4 : b <= 11 ? 3 : b <= 15 ? 2 : 1),
  carrot: (b) => (b <= 3 ? 1 : b <= 8 ? 2 : b === 17 ? 2 : 3)
};
// Where the face goes (eye row): the eggplant's face sits on its big bottom half.
const FACE = { zucchini: 18, eggplant: 12, carrot: 17 };

const STEPS = ['L', 'R', 'L', 'R', 'hop', 'hop', 'side', 'back', 'side2', 'front', 'up', 'up'];

/**
 * Draw one frame.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} ms       time since he started dancing
 * @param {string} kind     'eggplant' | 'zucchini' | 'carrot'
 * @param {object} opts     cx, foot (ground line, px), S (art pixel size), dancing (false = standing, bobbing a little)
 */
export function drawMascot(ctx, ms, kind, { cx, foot: ground, S = 2, dancing = true } = {}) {
  const M = MASCOTS[kind] || MASCOTS.zucchini;
  const shape = SHAPES[kind] || SHAPES.zucchini;
  const beat = Math.floor(ms / 280);
  const step = dancing ? STEPS[beat % STEPS.length] : 'front';
  const inBeat = (ms % 280) / 280;
  const lean = step === 'L' ? -1 : step === 'R' ? 1 : 0;
  const hop = step === 'hop' ? Math.round(Math.sin(inBeat * Math.PI) * 5) : 0;
  const bob = dancing ? 0 : Math.round(Math.sin(ms / 500) * 1);
  const narrow = step === 'side' || step === 'side2';
  const x0 = cx + lean * 3;
  const foot = ground - hop - bob;
  const px = (x, y, color, w = 1, h = 1) => { ctx.fillStyle = color; ctx.fillRect(Math.round(x0 + x * S), Math.round(foot - y * S), w * S, h * S); };

  ctx.save();
  // Shadow on the ground.
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.fillRect(Math.round(cx - 6 * S), ground + 1, 12 * S, 2);

  // Legs and feet.
  const legL = step === 'R' ? 1 : 0;
  const legR = step === 'L' ? 1 : 0;
  px(-2, 3 + legL, M.dark, 1, 3); px(-3 - legL, 0 + legL, M.dark, 2, 1);
  px(1, 3 + legR, M.dark, 1, 3); px(1, 0 + legR, M.dark, 2 + legR, 1);

  // Body, leaning with the beat.
  for (let r = 3; r <= 20; r += 1) {
    let hw = shape(r - 3);
    if (narrow) hw = Math.max(1, Math.min(hw, 2));
    const sh = Math.round(lean * ((r - 3) / 17) * 2);
    px(-hw + sh - 0.5, r + 1, M.dark, hw * 2 + 1, 1);                                     // outline
    px(-hw + sh, r + 1, M.body, hw * 2, 1);
    if ((r + (step === 'back' ? 1 : 0)) % 3 === 0) px(-hw + sh + 1, r + 1, M.light, 1, 1);   // shine
    if ((r + 1) % 4 === 0 && hw > 1) px(hw + sh - 2, r + 1, M.light, 1, 1);
  }

  // The top: a stem, the eggplant's green cap, or the carrot's leaves.
  const top = Math.round(lean * 2);
  if (kind === 'eggplant') {
    px(top - 2, 22, M.stem, 4, 1); px(top - 1, 23, M.stem, 2, 1); px(top, 25, M.stem, 1, 2);
  } else if (kind === 'carrot') {
    px(top - 2, 25, M.stem, 1, 3); px(top, 26, M.stem, 1, 4); px(top + 2, 25, M.stem, 1, 3);
  } else {
    px(top - 0.5, 23, M.stem, 1, 2); px(top + 0.5, 24, M.stem, 1, 1);
  }

  // Face (not from behind).
  if (step !== 'back') {
    const fy = FACE[kind] || 18;
    const fx = top + (step === 'side' ? 1 : step === 'side2' ? -1 : 0);
    if (narrow) {
      px(fx - 0.5, fy, '#ffffff', 1, 2); px(fx - 0.5, fy - 1, '#111111', 1, 1);
    } else {
      px(fx - 2, fy, '#ffffff', 2, 2); px(fx + 1, fy, '#ffffff', 2, 2);
      px(fx - 1, fy - 1, '#111111', 1, 1); px(fx + 2, fy - 1, '#111111', 1, 1);
      px(fx - 1, fy - 4, '#111111', 3, 1); px(fx - 2, fy - 3, '#111111', 1, 1); px(fx + 2, fy - 3, '#111111', 1, 1);   // a big smile
    }
  }

  // Arms, by step (at the widest part of the body).
  const armY = kind === 'eggplant' ? 10 : 13;
  const reach = kind === 'eggplant' ? 1 : 0;
  const arm = (side, pose) => {
    const ax = side < 0 ? -4 - reach + lean : 3 + reach + lean;
    if (pose === 'up') { px(ax, armY + 6, M.dark, 1, 6); px(ax + side, armY + 8, M.dark, 1, 2); }
    else if (pose === 'out') { px(side < 0 ? ax - 3 : ax, armY, M.dark, 4, 1); }
    else { px(ax, armY, M.dark, 1, 5); }
  };
  if (!narrow) {
    const pose = (side) => {
      if (step === 'up' || step === 'hop') return step === 'hop' ? 'out' : 'up';
      if (step === 'L') return side < 0 ? 'up' : 'down';
      if (step === 'R') return side > 0 ? 'up' : 'down';
      return 'down';
    };
    arm(-1, pose(-1));
    arm(1, pose(1));
  } else {
    px(step === 'side' ? -1 : 0, armY, M.dark, 1, 5);
  }
  ctx.restore();
}

/**
 * Put a mascot on a canvas and keep him moving. He stands and bobs until
 * dance(ms) is called (or dances all the time with always: true).
 * @returns {{ dance(ms?: number): void, stop(): void }}
 */
export function mountMascot(canvas, kind, { always = false } = {}) {
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const W = canvas.width;
  const H = canvas.height;
  const t0 = performance.now();
  let danceUntil = 0;
  let danceFrom = 0;
  let raf = 0;
  const frame = (now) => {
    if (!canvas.isConnected) return;
    ctx.clearRect(0, 0, W, H);
    const dancing = always || now < danceUntil;
    drawMascot(ctx, dancing ? now - (always ? t0 : danceFrom) : now - t0, kind, { cx: Math.round(W / 2), foot: H - 6, S: 2, dancing });
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return {
    dance(ms = 3400) { danceFrom = performance.now(); danceUntil = danceFrom + ms; },
    stop() { cancelAnimationFrame(raf); }
  };
}
