// js/pages/playoffs-share.js
// The bracket as a PNG for playoffs.html, drawn on a canvas (no html2canvas):
// one column per round, a card per series with seeds, team-color dots and
// series wins, styled from the page's own tokens so it looks like the page.
// openShare() shows it with Save, Share (where the device allows) and Copy.

import { openModal } from '../ui/modal.js';
import { showToast } from '../ui/toast.js';
import { TEAM_COLORS } from '../ui/stat-columns.js';
import { ROUND_KEYS, ROUND_TITLES, DE_KEYS, DE_TITLES, isDouble, deColumns } from './playoffs-format.js';

const W_COL = 220;
const GAP = 26;
const CARD_HEAD = 22;
const ROW_H = 30;
const BOX_H = CARD_HEAD + ROW_H * 2 + 4;
const PAD = 32;
const HEAD = 100;
const FOOT = 44;
const SANS = 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const DISPLAY = '"Bebas Neue", "Oswald", "Arial Narrow", sans-serif';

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

/** The page's own design tokens, read at draw time so the image matches
 *  playoffs.html in light or dark mode. Fallbacks are the light values. */
function palette() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  return {
    page: v('--color-page', '#f3f4f1'),
    surface: v('--color-surface', '#ffffff'),
    border: v('--color-border-strong', '#cdd1c9'),
    divider: v('--color-border', '#e9ebe6'),
    text: v('--color-text', '#1c201b'),
    muted: v('--color-text-muted', '#5a6056'),
    faint: v('--color-text-faint', '#8d9389'),
    accent: v('--color-accent', '#ffd700'),
    accentInk: v('--color-accent-ink', '#7a5f00'),
    ring: v('--team-ring', 'rgba(0,0,0,0.18)'),
    team(name) {
      const k = String(name || '').toLowerCase();
      if (!TEAM_COLORS.has(k)) return '';
      return k === 'white' ? v('--team-white-fill', '#ffffff') : v(`--team-${k}`, '');
    }
  };
}

function spaced(g, on) {
  if ('letterSpacing' in g) g.letterSpacing = on ? '0.06em' : '0px';
}

function makeCanvas(width, height, p) {
  const scale = 2;
  const c = document.createElement('canvas');
  c.width = width * scale;
  c.height = height * scale;
  const g = c.getContext('2d');
  g.scale(scale, scale);
  g.fillStyle = p.page;
  g.fillRect(0, 0, width, height);
  g.textBaseline = 'middle';
  return { c, g };
}

function drawHead(g, p, width, title, subtitle) {
  g.textAlign = 'center';
  g.fillStyle = p.text;
  g.font = `400 40px ${DISPLAY}`;
  g.fillText(title, width / 2, 42);
  g.fillStyle = p.muted;
  g.font = `500 13px ${SANS}`;
  g.fillText(subtitle, width / 2, 74);
}

function drawFoot(g, p, width, height) {
  g.textAlign = 'center';
  g.fillStyle = p.faint;
  g.font = `500 11px ${SANS}`;
  g.fillText('Mountainside Aces', width / 2, height - FOOT / 2);
}

/** A series card like .po-series: surface fill, gold ring on the final, id and state up top. */
function drawCard(g, p, x, y, w, h, { final, id, state }) {
  roundRect(g, x, y, w, h, 8);
  g.fillStyle = p.surface;
  g.fill();
  g.lineWidth = final ? 2 : 1;
  g.strokeStyle = final ? p.accent : p.border;
  g.stroke();
  const cy = y + CARD_HEAD / 2 + 2;
  g.font = `600 10px ${SANS}`;
  g.fillStyle = p.faint;
  g.textAlign = 'left';
  spaced(g, true);
  g.fillText(String(id || '').toUpperCase(), x + 12, cy);
  spaced(g, false);
  if (state) {
    g.textAlign = 'right';
    g.font = `500 10px ${SANS}`;
    g.fillStyle = p.muted;
    g.fillText(fit(g, state, w - 70), x + w - 12, cy);
  }
}

/** One .po-team row: divider, seed, team-color dot, name, wins or score. */
function drawTeamRow(g, p, t, { won, lost, value, x, top, w }) {
  const cy = top + ROW_H / 2;
  g.strokeStyle = p.divider;
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(x + 1, top + 0.5);
  g.lineTo(x + w - 1, top + 0.5);
  g.stroke();

  g.textAlign = 'right';
  g.font = `700 10px ${SANS}`;
  g.fillStyle = p.faint;
  g.fillText(t.seed ? String(t.seed) : '', x + 26, cy);

  let nx = x + 34;
  if (t.real) {
    g.beginPath();
    g.arc(nx + 5, cy, 5, 0, Math.PI * 2);
    g.fillStyle = p.team(t.name) || p.faint;
    g.fill();
    g.strokeStyle = p.ring;
    g.lineWidth = 1;
    g.stroke();
    nx += 16;
  }

  g.textAlign = 'left';
  g.font = t.real ? `${won ? 700 : 500} 13px ${SANS}` : `italic 500 13px ${SANS}`;
  g.fillStyle = lost || !t.real ? p.muted : p.text;
  g.fillText(fit(g, t.name, x + w - 36 - nx), nx, cy);

  g.textAlign = 'right';
  g.font = `700 13px ${SANS}`;
  g.fillStyle = lost ? p.muted : p.text;
  g.fillText(value, x + w - 12, cy);
}

function drawRoundTitle(g, p, text, x, y, gold, size = 11) {
  g.textAlign = 'left';
  g.fillStyle = gold ? p.accentInk : p.muted;
  g.font = `600 ${size}px ${SANS}`;
  spaced(g, true);
  g.fillText(text.toUpperCase(), x, y);
  spaced(g, false);
}

/**
 * @param {object} data      bracket doc
 * @param {object} o
 * @param {(slot, series) => {seed, name, real}} o.team
 * @param {string} o.title    e.g. '2026 Fall Playoffs'
 * @param {string} o.subtitle e.g. 'Official bracket'
 * @param {(series) => string} [o.status] series state shown in each card's header
 */
export function drawBracket(data, { team, title, subtitle, status }) {
  if (isDouble(data)) return drawDouble(data, { team, title, subtitle });
  const p = palette();
  const rounds = ROUND_KEYS.filter((k) => (data[k] || []).length);
  const tallest = Math.max(...rounds.map((k) => data[k].length), 1);
  const bodyH = tallest * (BOX_H + 18);
  const width = PAD * 2 + rounds.length * W_COL + (rounds.length - 1) * GAP;
  const height = HEAD + 24 + bodyH + FOOT;
  const { c, g } = makeCanvas(width, height, p);
  drawHead(g, p, width, title, subtitle);

  rounds.forEach((k, ci) => {
    const x = PAD + ci * (W_COL + GAP);
    drawRoundTitle(g, p, ROUND_TITLES[k], x, HEAD + 8, k === 'finals');
    const list = data[k];
    const slot = bodyH / list.length;
    list.forEach((s, i) => {
      const y = HEAD + 24 + i * slot + (slot - BOX_H) / 2;
      drawCard(g, p, x, y, W_COL, BOX_H, { final: k === 'finals', id: s.id, state: status ? status(s) : '' });
      [[s.team1, s.seriesWins1, 1], [s.team2, s.seriesWins2, 2]].forEach(([slotRef, wins, side], r) => {
        const won = s.winner === side;
        drawTeamRow(g, p, team(slotRef, s), {
          won, lost: !!s.winner && !won, value: String(wins || 0),
          x, top: y + CARD_HEAD + r * ROW_H, w: W_COL
        });
      });
    });
  });

  drawFoot(g, p, width, height);
  return c;
}

/** Double elimination: winners' and losers' brackets stacked, championship on the right. */
function drawDouble(data, { team, title, subtitle }) {
  const p = palette();
  const BOX = BOX_H;
  const ROW = BOX + 18;
  const COL = 200;
  const CGAP = 22;
  const LABEL = 34;
  const w = deColumns(data, 'winners');
  const l = deColumns(data, 'losers');
  const c = deColumns(data, 'championship').flat();
  const tall = (cols) => Math.max(1, ...cols.map((x) => x.length)) * ROW;
  const wH = tall(w);
  const lH = tall(l);
  const bracketCols = Math.max(w.length, l.length);
  const width = PAD * 2 + (bracketCols + 1) * COL + bracketCols * CGAP + CGAP;
  const height = HEAD + LABEL + wH + 20 + LABEL + lH + FOOT;
  const { c: canvas, g } = makeCanvas(width, height, p);
  drawHead(g, p, width, title, subtitle);

  const box = (s, x, y, gold) => {
    const skip = s.ifNecessary && data.championship?.find((x2) => x2.id === 'g20')?.winner === 1;
    const gm = s.games?.[0] || {};
    const played = gm.team1Score !== null && gm.team1Score !== undefined && gm.team2Score !== null && gm.team2Score !== undefined;
    const state = skip ? 'Not needed' : played ? 'Final' : s.ifNecessary ? 'If necessary' : '';
    g.globalAlpha = skip ? 0.55 : 1;
    drawCard(g, p, x, y, COL, BOX, { final: gold, id: s.id, state });
    [[s.team1, gm.team1Score, 1], [s.team2, gm.team2Score, 2]].forEach(([slotRef, score, side], r) => {
      const won = s.winner === side;
      drawTeamRow(g, p, team(slotRef, s), {
        won, lost: !!s.winner && !won, value: played ? String(score) : '',
        x, top: y + CARD_HEAD + r * ROW_H, w: COL
      });
    });
    g.globalAlpha = 1;
  };

  const drawCols = (cols, top, h) => cols.forEach((col, ci) => {
    const x = PAD + ci * (COL + CGAP);
    const slot = h / col.length;
    col.forEach((s, i) => box(s, x, top + i * slot + (slot - BOX) / 2, false));
  });

  const wTop = HEAD + LABEL;
  drawRoundTitle(g, p, DE_TITLES.winners, PAD, HEAD + 12, false, 13);
  drawCols(w, wTop, wH);
  const lTop = wTop + wH + 20 + LABEL;
  drawRoundTitle(g, p, DE_TITLES.losers, PAD, lTop - LABEL + 12, false, 13);
  drawCols(l, lTop, lH);

  const cx = PAD + bracketCols * (COL + CGAP) + CGAP;
  const mid = (wTop + lTop + lH) / 2;
  drawRoundTitle(g, p, DE_TITLES.championship, cx, mid - BOX - 34, true, 13);
  c.forEach((s, i) => box(s, cx, mid - BOX - 8 + i * (BOX + 26), true));

  drawFoot(g, p, width, height);
  return canvas;
}

export async function openShare(canvas, fileName) {
  const url = canvas.toDataURL('image/png');
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const file = blob ? new File([blob], fileName, { type: 'image/png' }) : null;
  const canShare = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
  await openModal({
    title: 'Share the bracket',
    wide: true,
    html: `<img class="po-share-img" src="${url}" alt="Playoff bracket">
      <div class="po-share-btns">
        <a class="aces-btn is-primary" href="${url}" download="${fileName}">Save image</a>
        ${canShare ? '<button type="button" class="aces-btn" data-share-file>Share</button>' : ''}
        <button type="button" class="aces-btn" data-copy-img>Copy image</button>
      </div>`,
    actions: [{ label: 'Done', value: true }],
    onOpen: (dialog) => {
      dialog.querySelector('[data-share-file]')?.addEventListener('click', async () => {
        try { await navigator.share({ files: [file], title: 'Aces playoff bracket' }); } catch { /* cancelled */ }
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
