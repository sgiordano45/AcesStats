// js/pages/wrapped-share.js
// Sharing for aces-wrapped.html:
//   saveStoryImage(card, ctx)  the current card as a 1080x1920 phone-story PNG,
//                              drawn on a canvas from the card's `story` spec
//                              (no html2canvas), with Save / Share / Copy.
//   shareLink(ctx)             the page link, with native share where there is one.
//
// A card's story spec (all optional):
//   { kicker, big, bigLabel, title, rows: [[label, value]], grid: [[value, label]], note, spark: timeline }

import { openModal } from '../ui/modal.js';
import { showToast } from '../ui/toast.js';
import { runningAvg } from '../domain/wrapped.js';
import { siteUrl } from '../core/app.js';

const W = 1080;
const H = 1920;
const PAD = 90;
const FONT = 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
const DISPLAY = '"Bebas Neue", Inter, system-ui, sans-serif';

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function fit(g, text, max) {
  if (g.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

/** Wrap text to lines no wider than max; at most `limit` lines. */
function wrap(g, text, max, limit = 3) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (g.measureText(next).width > max && line) { lines.push(line); line = w; } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > limit) { lines.length = limit; lines[limit - 1] = fit(g, `${lines[limit - 1]}…`, max); }
  return lines;
}

/** Largest font size (<= start) at which text fits max width. */
function sizeToFit(g, text, family, weight, start, max) {
  let s = start;
  for (; s > 40; s -= 6) {
    g.font = `${weight} ${s}px ${family}`;
    if (g.measureText(text).width <= max) break;
  }
  return s;
}

export async function drawStory(card, { year, subject, theme, mode }) {
  try { await document.fonts?.ready; } catch { /* ignore */ }
  const st = card.story || {};
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  const accent = card.gold ? '#fff4c2' : card.silver ? '#f1f5f9' : theme?.accent || '#9ae6b4';

  // Background
  const bg = g.createLinearGradient(0, 0, W * 0.4, H);
  if (card.gold) { bg.addColorStop(0, '#b8860b'); bg.addColorStop(0.55, '#8a6508'); bg.addColorStop(1, '#2b1d02'); }
  else if (card.silver) { bg.addColorStop(0, '#8b95a3'); bg.addColorStop(0.55, '#4b5563'); bg.addColorStop(1, '#111827'); }
  else { bg.addColorStop(0, theme?.bg1 || '#1f3a12'); bg.addColorStop(1, theme?.bg2 || '#0b0f19'); }
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  // Soft glow
  const glow = g.createRadialGradient(W * 0.85, H * 0.12, 20, W * 0.85, H * 0.12, 700);
  glow.addColorStop(0, `${(theme?.color || '#2d5016')}88`);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);

  // Header
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.fillStyle = 'rgba(255,255,255,0.7)';
  g.font = `600 34px ${FONT}`;
  g.fillText(`ACES WRAPPED ${year}`, PAD, 150);
  g.textAlign = 'right';
  g.fillStyle = 'rgba(255,255,255,0.9)';
  g.font = `700 34px ${FONT}`;
  g.fillText(fit(g, subject?.name || '', W / 2 - PAD), W - PAD, 150);
  g.fillStyle = accent;
  g.fillRect(PAD, 180, 120, 8);

  // Body, centered vertically in the space between header and footer
  const blocks = [];
  const maxW = W - PAD * 2;
  if (st.kicker) blocks.push({ h: 70, draw: (y) => { g.font = `700 44px ${FONT}`; g.fillStyle = accent; g.textAlign = 'center'; g.fillText(fit(g, st.kicker.toUpperCase(), maxW), W / 2, y + 48); } });
  if (st.big) {
    const size = sizeToFit(g, st.big, DISPLAY, 400, st.big.length > 8 ? 220 : 340, maxW);
    blocks.push({ h: size * 0.95, draw: (y) => { g.font = `400 ${size}px ${DISPLAY}`; g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.fillText(st.big, W / 2, y + size * 0.82); } });
  }
  if (st.bigLabel) {
    g.font = `500 44px ${FONT}`;
    const lines = wrap(g, st.bigLabel, maxW, 2);
    blocks.push({ h: lines.length * 58 + 10, draw: (y) => { g.font = `500 44px ${FONT}`; g.fillStyle = 'rgba(255,255,255,0.85)'; g.textAlign = 'center'; lines.forEach((l, i) => g.fillText(l, W / 2, y + 46 + i * 58)); } });
  }
  if (st.title) {
    g.font = `800 64px ${FONT}`;
    const lines = wrap(g, st.title, maxW, 3);
    blocks.push({ h: lines.length * 78 + 20, draw: (y) => { g.font = `800 64px ${FONT}`; g.fillStyle = '#ffffff'; g.textAlign = 'center'; lines.forEach((l, i) => g.fillText(l, W / 2, y + 70 + i * 78)); } });
  }
  if (st.spark?.length > 5) {
    blocks.push({ h: 340, draw: (y) => drawSpark(g, st.spark, PAD, y + 20, maxW, 300, accent) });
  }
  if (st.rows?.length) {
    const rows = st.rows.slice(0, 7);
    blocks.push({ h: rows.length * 112 + 20, draw: (y) => rows.forEach(([l, v], i) => {
      const top = y + 20 + i * 112;
      g.fillStyle = 'rgba(255,255,255,0.10)';
      roundRect(g, PAD, top, maxW, 94, 24);
      g.fill();
      g.textAlign = 'left';
      g.fillStyle = 'rgba(255,255,255,0.8)';
      g.font = `500 38px ${FONT}`;
      g.fillText(fit(g, String(l), maxW * 0.48), PAD + 36, top + 60);
      g.textAlign = 'right';
      g.fillStyle = '#ffffff';
      g.font = `700 40px ${FONT}`;
      g.fillText(fit(g, String(v), maxW * 0.5), W - PAD - 36, top + 60);
    }) });
  }
  if (st.grid?.length) {
    const cells = st.grid.slice(0, 9);
    const cols = 3;
    const cw = (maxW - 2 * 24) / cols;
    const rowsN = Math.ceil(cells.length / cols);
    blocks.push({ h: rowsN * 200 + 20, draw: (y) => cells.forEach(([v, l], i) => {
      const cx = PAD + (i % cols) * (cw + 24);
      const cy = y + 20 + Math.floor(i / cols) * 200;
      g.fillStyle = 'rgba(255,255,255,0.10)';
      roundRect(g, cx, cy, cw, 176, 28);
      g.fill();
      g.textAlign = 'center';
      g.fillStyle = '#ffffff';
      const s = sizeToFit(g, String(v), DISPLAY, 400, 96, cw - 30);
      g.font = `400 ${s}px ${DISPLAY}`;
      g.fillText(String(v), cx + cw / 2, cy + 104);
      g.fillStyle = 'rgba(255,255,255,0.75)';
      g.font = `600 30px ${FONT}`;
      g.fillText(fit(g, String(l).toUpperCase(), cw - 24), cx + cw / 2, cy + 150);
    }) });
  }
  if (st.note) {
    g.font = `500 38px ${FONT}`;
    const lines = wrap(g, st.note, maxW, 2);
    blocks.push({ h: lines.length * 50 + 30, draw: (y) => { g.font = `600 38px ${FONT}`; g.fillStyle = accent; g.textAlign = 'center'; lines.forEach((l, i) => g.fillText(l, W / 2, y + 60 + i * 50)); } });
  }
  const total = blocks.reduce((s, b) => s + b.h + 24, 0);
  let y = Math.max(240, 240 + (H - 240 - 220 - total) / 2);
  blocks.forEach((b) => { b.draw(y); y += b.h + 24; });

  // Footer
  g.textAlign = 'center';
  g.fillStyle = 'rgba(255,255,255,0.55)';
  g.font = `600 32px ${FONT}`;
  g.fillText(mode === 'team' ? 'Team Wrapped' : 'Mountainside Aces', W / 2, H - 140);
  g.fillStyle = 'rgba(255,255,255,0.8)';
  g.font = `700 34px ${FONT}`;
  g.fillText('acessoftballreference.com', W / 2, H - 90);
  return canvas;
}

function drawSpark(g, tl, x0, y0, w, h, color) {
  const run = runningAvg(tl);
  const vals = run.slice(2);
  const lo = Math.max(0, Math.min(...vals) - 0.05);
  const hi = Math.min(1, Math.max(...vals) + 0.05);
  const x = (i) => x0 + (i * w) / Math.max(1, run.length - 1);
  const y = (v) => y0 + h - 60 - ((v - lo) / Math.max(0.01, hi - lo)) * (h - 80);
  const maxH = Math.max(1, ...tl.map((t) => t.h || 0));
  g.fillStyle = 'rgba(255,255,255,0.22)';
  tl.forEach((t, i) => { const bh = ((t.h || 0) / maxH) * 44; g.fillRect(x(i) - 7, y0 + h - bh, 14, bh); });
  g.strokeStyle = color;
  g.lineWidth = 9;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.beginPath();
  run.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v))));
  g.stroke();
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(x(run.length - 1), y(run[run.length - 1]), 14, 0, Math.PI * 2);
  g.fill();
}

const slug = (s) => String(s || 'wrapped').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export async function saveStoryImage(card, ctx) {
  let canvas;
  try { canvas = await drawStory(card, ctx); } catch (err) {
    console.error('[wrapped] image failed', err);
    showToast("Couldn't make the image.", 'error');
    return;
  }
  const fileName = `aces-wrapped-${ctx.year}-${slug(ctx.subject?.name)}-${slug(card.key)}.png`;
  const url = canvas.toDataURL('image/png');
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const file = blob ? new File([blob], fileName, { type: 'image/png' }) : null;
  const canShare = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
  await openModal({
    title: 'Share this card',
    html: `<img class="wr-share-img" src="${url}" alt="Wrapped card">
      <div class="wr-share-btns">
        ${canShare ? '<button type="button" class="aces-btn is-primary" data-share-file>Share</button>' : ''}
        <a class="aces-btn${canShare ? '' : ' is-primary'}" href="${url}" download="${fileName}">Save image</a>
        <button type="button" class="aces-btn" data-copy-img>Copy</button>
      </div>`,
    actions: [{ label: 'Done', value: true }],
    onOpen: (dialog) => {
      dialog.querySelector('[data-share-file]')?.addEventListener('click', async () => {
        try { await navigator.share({ files: [file], title: `Aces Wrapped ${ctx.year}` }); } catch { /* cancelled */ }
      });
      dialog.querySelector('[data-copy-img]')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          showToast('Image copied.', 'success');
        } catch {
          showToast("This browser can't copy images. Use Save image instead.", 'info');
        }
      });
    }
  });
}

export async function shareLink({ year, subject, mode, test }) {
  const q = new URLSearchParams(mode === 'team' ? { team: subject?.name || '', year } : { id: subject?.id || '', year });
  if (test) q.set('test', '1');
  const url = siteUrl(`aces-wrapped.html?${q}`);
  const text = mode === 'team' ? `${subject?.name} Team Wrapped ${year} ⚾` : `${subject?.name}'s Aces Wrapped ${year} ⚾\u{1F3C6}`;
  if (navigator.share) {
    try { await navigator.share({ title: `Aces Wrapped ${year}`, text, url }); return; } catch (err) { if (err?.name === 'AbortError') return; }
  }
  const enc = encodeURIComponent;
  await openModal({
    title: 'Share the link',
    html: `<div class="wr-share-link"><input class="aces-input" readonly value="${url.replace(/"/g, '&quot;')}" aria-label="Link">
        <button type="button" class="aces-btn is-primary" data-copy>Copy</button></div>
      <div class="wr-share-btns">
        <a class="aces-btn" href="sms:?&body=${enc(`${text}\n${url}`)}">Text</a>
        <a class="aces-btn" target="_blank" rel="noopener" href="https://wa.me/?text=${enc(`${text}\n${url}`)}">WhatsApp</a>
        <a class="aces-btn" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${enc(url)}">Facebook</a>
      </div>`,
    actions: [{ label: 'Done', value: true }],
    onOpen: (dialog) => {
      dialog.querySelector('[data-copy]')?.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(url); showToast('Link copied.', 'success'); } catch { dialog.querySelector('input').select(); }
      });
    }
  });
}
