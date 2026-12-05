// js/pages/wrapped.js
// aces-wrapped.html: Aces Wrapped, a year in story cards (Summer + Fall).
//
// Reads the snapshot the admin builder saves (admin/wrapped.html):
//   wrapped/{year}               league leaders, champions, teams, player index
//   wrapped/{year}_p_{statId}    a player's year
//   wrapped/{year}_t_{teamKey}   a team's year
// so a visit costs two or three reads.
//
// URL: ?id=<stats ID, auth UID or aggregatedPlayerStats ID>  a player's Wrapped
//      ?team=Teal                                            a team's Wrapped
//      ?year=2026                                            which year (default: the newest built)
//      ?test=1                                               read wrapped_test
// With none of these: the signed-in player's own Wrapped, else a chooser.
// Every card can be saved as a phone-story image (js/pages/wrapped-share.js).

import { initPage, pageReady, showPageState, redirectToSignIn } from '../core/app.js';
import { getDisplaySeasonId } from '../core/config.js';
import { db, doc, getDoc } from '../core/firebase.js';
import { findPlayerStatsForUser } from '../data/player-stats.js';
import { statIdOf, toStatId, isAuthUid } from '../domain/player-id.js';
import { dateFromKey } from '../domain/dates.js';
import { runningAvg, PERSONAS } from '../domain/wrapped.js';
import { escapeHtml as esc, fmtAvg, ordinal, formatIP } from '../ui/format.js';
import { getBadgeIconHtml } from '../../badge-calculator.js';
import { saveStoryImage, shareLink } from './wrapped-share.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const COL = params.get('test') === '1' ? 'wrapped_test' : 'wrapped';
const lc = (s) => String(s || '').trim().toLowerCase();
const teamDocId = (year, name) => `${year}_t_${lc(name).replace(/[^a-z0-9]+/g, '_')}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const avg = (v) => fmtAvg(v);
const SEASON = { summer: 'Summer', fall: 'Fall' };

const S = { year: 0, league: null, cards: [], index: 0, subject: null, mode: 'player', theme: null };

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function day(key) {
  const d = dateFromKey(key);
  return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
}

function span(a, b) {
  if (!a) return '';
  return a === b || !b ? day(a) : `${day(a)} – ${day(b)}`;
}

/** '3-for-4, 2 R, BB, HR' */
function gameLine(g) {
  const parts = [g.ab ? `${g.h}-for-${g.ab}` : `${g.h} H`];
  if (g.r) parts.push(g.r > 1 ? `${g.r} R` : 'R');
  if (g.bb) parts.push(g.bb > 1 ? `${g.bb} BB` : 'BB');
  if (g.d) parts.push(g.d > 1 ? `${g.d} 2B` : '2B');
  if (g.t) parts.push(g.t > 1 ? `${g.t} 3B` : '3B');
  if (g.hr) parts.push(g.hr > 1 ? `${g.hr} HR` : 'HR');
  if (g.rbi) parts.push(`${g.rbi} RBI`);
  return parts.join(', ');
}

/** 'Top 12%' from a 0-1 percentile, '' when missing. */
function topPct(p) {
  if (p === null || p === undefined) return '';
  return `Top ${Math.max(1, Math.round((1 - p) * 100))}%`;
}

function rankText(r, { top = 10 } = {}) {
  if (!r || r.rank > top) return '';
  return r.rank === 1 ? '1st in the league' : `${ordinal(r.rank)} in the league`;
}

function medal(rank) {
  return rank === 1 ? '\u{1F947}' : rank === 2 ? '\u{1F948}' : rank === 3 ? '\u{1F949}' : `#${rank}`;
}

function record(r) {
  if (!r) return '';
  return `${r.w}-${r.l}${r.t ? `-${r.t}` : ''}`;
}

/** Special-badge art: specialBadges store iconPath without the .png. */
function specialArt(iconPath, size = 44) {
  if (!iconPath) return '\u2728';
  const src = /\.(png|jpe?g|webp|svg)$/i.test(iconPath) ? iconPath : `${iconPath}.png`;
  return `<img src="${esc(src)}" alt="" width="${size}" height="${size}" onerror="this.replaceWith('\u2728')">`;
}

function tile(value, label, sub = '') {
  return `<div class="wr-tile"><span class="wr-tile-v">${value}</span><span class="wr-tile-l">${esc(label)}</span>${sub ? `<span class="wr-tile-s">${sub}</span>` : ''}</div>`;
}

// ---------------------------------------------------------------------------
// Team colors
// ---------------------------------------------------------------------------

function hexToRgb(hex) {
  const h = String(hex || '').trim().replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  return Number.isFinite(n) && full.length === 6 ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [45, 80, 22];
}
const toHex = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };

/** Colors for a team: its fill, a readable accent on the dark card, and the card background stops. */
export function teamTheme(team) {
  const key = lc(team);
  const css = key ? getComputedStyle(document.documentElement).getPropertyValue(`--team-${key}`).trim() : '';
  const base = hexToRgb(css || (key === 'teal' ? '#008080' : '#2d5016'));
  const dark = [11, 15, 25];
  // Accent text sits on the dark team background, so lighten the team color until it reads clearly.
  let accent = base;
  if (key === 'white' || key === 'black' || key === 'silver') accent = [229, 231, 235];
  else for (let t = 0; lum(accent) < 0.32 && t < 0.8; t += 0.05) accent = mix(base, [255, 255, 255], t);
  return {
    key,
    color: toHex(base),
    accent: toHex(accent),
    bg1: toHex(mix(base, dark, key === 'white' ? 0.8 : 0.45)),
    bg2: toHex(mix(base, dark, 0.85))
  };
}

function applyTheme(theme) {
  const stage = $('main');
  stage.style.setProperty('--wr-accent', theme.accent);
  stage.style.setProperty('--wr-bg1', theme.bg1);
  stage.style.setProperty('--wr-bg2', theme.bg2);
  stage.style.setProperty('--wr-team', theme.color);
  S.theme = theme;
}

// ---------------------------------------------------------------------------
// Sparkline
// ---------------------------------------------------------------------------

function sparkline(tl, hot) {
  if (!tl || tl.length < 6) return '';
  const W = 320; const H = 130; const P = 8;
  const run = runningAvg(tl);
  const lo = Math.max(0, Math.min(...run.slice(2)) - 0.05);
  const hi = Math.min(1, Math.max(...run.slice(2)) + 0.05);
  const x = (i) => P + (i * (W - 2 * P)) / Math.max(1, tl.length - 1);
  const y = (v) => H - 28 - ((v - lo) / Math.max(0.01, hi - lo)) * (H - 44);
  const pts = run.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const maxH = Math.max(1, ...tl.map((g) => g.h));
  const bars = tl.map((g, i) => `<rect x="${(x(i) - 3).toFixed(1)}" y="${(H - 4 - (g.h / maxH) * 18).toFixed(1)}" width="6" height="${((g.h / maxH) * 18).toFixed(1)}" rx="1" class="wr-spark-bar"/>`).join('');
  const split = tl.findIndex((g, i) => i > 0 && g.s !== tl[i - 1].s);
  const divider = split > 0 ? `<line x1="${((x(split - 1) + x(split)) / 2).toFixed(1)}" x2="${((x(split - 1) + x(split)) / 2).toFixed(1)}" y1="6" y2="${H - 2}" class="wr-spark-div"/>
    <text x="${((x(split - 1) + x(split)) / 2 - 4).toFixed(1)}" y="14" text-anchor="end" class="wr-spark-t">Summer</text>
    <text x="${((x(split - 1) + x(split)) / 2 + 4).toFixed(1)}" y="14" class="wr-spark-t">Fall</text>` : '';
  let band = '';
  if (hot) {
    const a = tl.findIndex((g) => g.k === hot.from);
    const b = tl.findIndex((g, i) => i >= a && g.k === hot.to);
    if (a >= 0 && b >= a) band = `<rect x="${(x(a) - 5).toFixed(1)}" y="4" width="${(x(b) - x(a) + 10).toFixed(1)}" height="${H - 8}" rx="6" class="wr-spark-hot"/>`;
  }
  const last = run[run.length - 1];
  return `<svg class="wr-spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Batting average game by game, ending at ${avg(last)}">
    ${band}${divider}${bars}
    <polyline points="${pts}" class="wr-spark-line"/>
    <circle cx="${x(run.length - 1).toFixed(1)}" cy="${y(last).toFixed(1)}" r="4.5" class="wr-spark-dot"/>
  </svg>`;
}

// ---------------------------------------------------------------------------
// Player cards
// ---------------------------------------------------------------------------

function playerCards(p, league) {
  const cards = [];
  const first = String(p.name || '').split(' ')[0] || p.name;
  const ss = p.seasons || {};
  const both = ss.summer && ss.fall && ss.summer.pa > 0 && ss.fall.pa > 0;
  const t = p.totals || {};
  const add = (key, html, story) => cards.push({ key, html, story });
  const chips = (p.teams || []).map((tm) => `<span class="wr-chip" style="--chip:${teamTheme(tm).color}">${esc(tm)}</span>`).join('');

  // 1. Intro
  add('intro', `
    <p class="wr-kicker">Mountainside Aces</p>
    <h1 class="wr-mega">Wrapped<br><span class="wr-accent">${S.year}</span></h1>
    <p class="wr-lead">${esc(p.name)}</p>
    <div class="wr-chips">${chips}</div>
    <p class="wr-note">${[ss.summer && 'Summer', ss.fall && 'Fall'].filter(Boolean).join(' + ')} ${S.year}. Tap to start.</p>`,
  { kicker: 'Mountainside Aces', big: `Wrapped ${S.year}`, title: p.name, note: (p.teams || []).join(' / ') });

  // 2. Showed up
  if (t.g) {
    const parts = ['summer', 'fall'].filter((s) => ss[s] && ss[s].g).map((s) => `${SEASON[s]}: ${ss[s].g} with ${esc(ss[s].team)}${ss[s].teamGames ? ` (of ${ss[s].teamGames})` : ''}`);
    const att = p.attendance;
    const msg = att >= 1 ? 'Every. Single. Game.' : att >= 0.9 ? 'Barely missed a week.' : att >= 0.75 ? "That's commitment." : 'Every game counts.';
    add('games', `
      <p class="wr-kicker">You showed up</p>
      <div class="wr-big">${t.g}</div>
      <p class="wr-label">games played</p>
      ${parts.length ? `<ul class="wr-list">${parts.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}
      ${att !== null && att !== undefined ? `<p class="wr-lead">${Math.round(att * 100)}% of your team's games. ${msg}</p>` : ''}
      ${rankText(p.ranks?.games) ? `<p class="wr-note">${rankText(p.ranks.games)} in games played</p>` : ''}`,
    { kicker: 'You showed up', big: String(t.g), bigLabel: 'games played', rows: ['summer', 'fall'].filter((s) => ss[s]?.g).map((s) => [SEASON[s], `${ss[s].g} with ${ss[s].team}`]), note: att ? `${Math.round(att * 100)}% of your team's games` : '' });
  }

  // 3. Batting average
  if (t.ab) {
    const pctv = p.pct?.avg;
    const lgAvg = league.totals?.avg || 0;
    add('avg', `
      <p class="wr-kicker">Your batting average</p>
      <div class="wr-big">${avg(t.avg)}</div>
      <p class="wr-label">${t.h} hits in ${t.ab} at-bats</p>
      ${pctv !== undefined ? `<div class="wr-meter" aria-hidden="true"><span style="width:${Math.round(pctv * 100)}%"></span></div>
        <p class="wr-lead"><strong class="wr-accent">${topPct(pctv)}</strong> of the league</p>` : ''}
      <div class="wr-tiles">${tile(avg(t.obp), 'OBP')}${tile(avg(lgAvg), 'League AVG')}${tile(t.h - Math.round(lgAvg * t.ab) >= 0 ? `+${t.h - Math.round(lgAvg * t.ab)}` : String(t.h - Math.round(lgAvg * t.ab)), 'Hits vs average')}</div>
      ${rankText(p.ranks?.avg) ? `<p class="wr-note">${rankText(p.ranks.avg)} among qualified hitters</p>` : ''}`,
    { kicker: 'Your batting average', big: avg(t.avg), bigLabel: `${t.h} hits in ${t.ab} at-bats`, rows: [['OBP', avg(t.obp)], ['League AVG', avg(lgAvg)]], note: pctv !== undefined ? `${topPct(pctv)} of the league` : '' });
  }

  // 4. Summer vs Fall
  if (both) {
    const a = ss.summer; const b = ss.fall;
    const diff = b.avg - a.avg;
    const verdict = Math.abs(diff) < 0.015 ? 'Same hitter all year. Consistency.' : diff > 0 ? `You hit ${avg(Math.abs(diff))} higher in the Fall.` : `You hit ${avg(Math.abs(diff))} higher in the Summer.`;
    const col = (s, x) => `<div class="wr-vs-col"><h3>${SEASON[s]}</h3><span class="wr-chip" style="--chip:${teamTheme(x.team).color}">${esc(x.team)}</span>
      <dl><dt>AVG</dt><dd>${avg(x.avg)}</dd><dt>OBP</dt><dd>${avg(x.obp)}</dd><dt>H</dt><dd>${x.h}</dd><dt>R</dt><dd>${x.r}</dd><dt>G</dt><dd>${x.g}</dd>${x.bpi !== null && x.bpi !== undefined ? `<dt>acesBPI</dt><dd>${Number(x.bpi).toFixed(1)}</dd>` : ''}</dl></div>`;
    add('vs', `
      <p class="wr-kicker">Summer vs Fall</p>
      <div class="wr-vs">${col('summer', a)}<div class="wr-vs-mid">vs</div>${col('fall', b)}</div>
      <p class="wr-lead">${verdict}</p>`,
    { kicker: 'Summer vs Fall', title: verdict, rows: [['AVG', `${avg(a.avg)}  |  ${avg(b.avg)}`], ['Hits', `${a.h}  |  ${b.h}`], ['Runs', `${a.r}  |  ${b.r}`], ['Games', `${a.g}  |  ${b.g}`]], note: 'Summer  |  Fall' });
  }

  // 5. The season in one line
  const tl = p.timeline || [];
  if (tl.length >= 6) {
    const hot = p.stretch?.hot;
    const cold = p.stretch?.cold;
    add('timeline', `
      <p class="wr-kicker">Your year, game by game</p>
      ${sparkline(tl, hot)}
      <p class="wr-note">Running batting average, with hits per game below.</p>
      ${hot ? `<p class="wr-lead"><span class="wr-tag">\u{1F525} Hottest</span> ${hot.h}-for-${hot.ab} (${avg(hot.avg)}) over ${hot.games} games, ${esc(span(hot.from, hot.to))}</p>` : ''}
      ${cold ? `<p class="wr-lead is-dim"><span class="wr-tag is-cold">\u{1F9CA} Coldest</span> ${cold.h}-for-${cold.ab} over ${cold.games} games. It happens to everybody.</p>` : ''}`,
    { kicker: 'Your year, game by game', title: hot ? `Hottest stretch: ${hot.h}-for-${hot.ab}` : '', big: hot ? avg(hot.avg) : '', bigLabel: hot ? `over ${hot.games} games, ${span(hot.from, hot.to)}` : '', spark: tl });
  }

  // 6. Best game
  if (p.best) {
    const g = p.best;
    const where = `${g.home ? 'vs' : 'at'} ${esc(g.opp || 'opponent')}`;
    add('best', `
      <p class="wr-kicker">Your best game</p>
      <p class="wr-date">${esc(day(g.dateKey))}${g.playoff ? ' <span class="wr-tag">Playoffs</span>' : ''}</p>
      <h2 class="wr-title">${where}</h2>
      <div class="wr-big is-md">${g.ab ? `${g.h}-for-${g.ab}` : `${g.h} H`}</div>
      <p class="wr-label">${esc(gameLine(g))}</p>
      ${rankText(p.ranks?.bestGame) ? `<p class="wr-lead"><strong class="wr-accent">${rankText(p.ranks.bestGame)}</strong> for a single game</p>` : ''}`,
    { kicker: 'Your best game', title: `${day(g.dateKey)} ${g.home ? 'vs' : 'at'} ${g.opp || ''}`, big: g.ab ? `${g.h}-for-${g.ab}` : `${g.h} H`, bigLabel: gameLine(g) });
  }

  // 7. Streaks
  const st = p.streaks || {};
  if (st.hit?.len >= 2 || st.multiHit > 0) {
    const rows = [];
    if (st.onBase?.len >= 2) rows.push(['On-base streak', `${st.onBase.len} games`]);
    if (st.multiHit) rows.push(['Multi-hit games', String(st.multiHit)]);
    if (st.threeHit) rows.push(['3+ hit games', String(st.threeHit)]);
    if (st.slump?.games >= 2) rows.push(['Slump busted', `0-for-${st.slump.ab}`]);
    add('streaks', `
      <p class="wr-kicker">Streaks</p>
      <div class="wr-big">${st.hit?.len || 0}</div>
      <p class="wr-label">game hitting streak${st.hit?.from ? `, ${esc(span(st.hit.from, st.hit.to))}` : ''}</p>
      ${rankText(p.ranks?.hitStreak) ? `<p class="wr-lead"><strong class="wr-accent">${rankText(p.ranks.hitStreak)}</strong></p>` : ''}
      <div class="wr-tiles">
        ${st.onBase?.len >= 2 ? tile(st.onBase.len, 'On-base streak', rankText(p.ranks?.onBaseStreak) ? ordinal(p.ranks.onBaseStreak.rank) : '') : ''}
        ${st.multiHit ? tile(st.multiHit, 'Multi-hit games', rankText(p.ranks?.multiHit) ? ordinal(p.ranks.multiHit.rank) : '') : ''}
        ${st.threeHit ? tile(st.threeHit, '3+ hit games') : ''}
      </div>
      ${st.slump?.games >= 2 ? `<p class="wr-note">You also busted out of an 0-for-${st.slump.ab} on ${esc(day(st.slump.endedOn))}. Never in doubt.</p>` : ''}`,
    { kicker: 'Streaks', big: String(st.hit?.len || 0), bigLabel: 'game hitting streak', rows, note: rankText(p.ranks?.hitStreak) });
  }

  // 8. Opponents
  const op = p.opponents;
  if (op?.best) {
    add('opponents', `
      <p class="wr-kicker">Favorite opponent</p>
      <h2 class="wr-title"><span class="wr-chip is-lg" style="--chip:${teamTheme(op.best.opp).color}">${esc(op.best.opp)}</span></h2>
      <div class="wr-big is-md">${avg(op.best.avg)}</div>
      <p class="wr-label">${op.best.h}-for-${op.best.ab} in ${plural(op.best.g, 'game')}${op.best.r ? `, ${op.best.r} R` : ''}</p>
      ${op.worst ? `<div class="wr-divider"></div>
        <p class="wr-kicker">Kryptonite</p>
        <p class="wr-lead"><span class="wr-chip" style="--chip:${teamTheme(op.worst.opp).color}">${esc(op.worst.opp)}</span> held you to ${op.worst.h}-for-${op.worst.ab} (${avg(op.worst.avg)}).</p>` : ''}
      <p class="wr-note">You faced ${plural(op.faced, 'different team')} this year.</p>`,
    { kicker: 'Favorite opponent', title: op.best.opp, big: avg(op.best.avg), bigLabel: `${op.best.h}-for-${op.best.ab} in ${plural(op.best.g, 'game')}`, rows: op.worst ? [['Kryptonite', `${op.worst.opp}, ${op.worst.h}-for-${op.worst.ab}`]] : [] });
  }

  // 9. Splits
  const sp = p.splits || {};
  if (sp.home?.pa && sp.away?.pa) {
    const hasPO = sp.playoff?.pa > 0;
    const row = (label, x) => `<tr><th scope="row">${label}</th><td>${x.g}</td><td>${avg(x.avg)}</td><td>${avg(x.obp)}</td><td>${x.r}</td></tr>`;
    const homeBetter = sp.home.avg >= sp.away.avg;
    add('splits', `
      <p class="wr-kicker">Splits</p>
      <h2 class="wr-title">${homeBetter ? 'Home cooking.' : 'Road warrior.'}</h2>
      <table class="wr-table"><thead><tr><th></th><th>G</th><th>AVG</th><th>OBP</th><th>R</th></tr></thead><tbody>
        ${row('Home', sp.home)}${row('Away', sp.away)}${hasPO ? row('Regular', sp.regular) + row('Playoffs', sp.playoff) : ''}
      </tbody></table>
      ${hasPO ? `<p class="wr-lead">${sp.playoff.avg > sp.regular.avg ? 'You turned it up in the playoffs.' : `${plural(sp.playoff.g, 'playoff game')}, ${sp.playoff.h} hits.`}</p>` : ''}`,
    { kicker: 'Splits', title: homeBetter ? 'Home cooking.' : 'Road warrior.', rows: [['Home', `${avg(sp.home.avg)} in ${sp.home.g} G`], ['Away', `${avg(sp.away.avg)} in ${sp.away.g} G`], ...(hasPO ? [['Playoffs', `${avg(sp.playoff.avg)} in ${sp.playoff.g} G`]] : [])] });
  }

  // 10. Power
  const pw = p.power;
  if (pw && (pw.fall || pw.year) && (pw.year?.ab || 0) > 0) {
    const main = pw.fall || pw.year;
    const scope = pw.fall ? `Fall ${S.year}` : `${pw.seasons.map((s) => SEASON[s]).join(' + ')} ${S.year}`;
    const full = pw.seasons.length > 1 && pw.year.g > (pw.fall?.g || 0);
    add('power', `
      <p class="wr-kicker">Power</p>
      <div class="wr-big">${main.xbh}</div>
      <p class="wr-label">extra-base hits, ${esc(scope)}</p>
      <div class="wr-tiles">${tile(main.d, '2B')}${tile(main.t, '3B')}${tile(main.hr, 'HR')}${tile(avg(main.slg), 'SLG')}${tile(avg(main.ops), 'OPS')}${main.rbi ? tile(main.rbi, 'RBI') : ''}</div>
      ${main.h ? `<p class="wr-lead">${Math.round(main.xbhShare * 100)}% of your hits went for extra bases.</p>` : ''}
      ${pw.fall && rankText(p.ranks?.xbh) ? `<p class="wr-note"><strong class="wr-accent">${rankText(p.ranks.xbh)}</strong> in Fall XBH${rankText(p.ranks?.hr) ? `, ${ordinal(p.ranks.hr.rank)} in HR` : ''}</p>` : ''}
      ${full ? `<p class="wr-note">Full ${S.year} (your team tracked hit types all year): ${pw.year.xbh} XBH, ${pw.year.hr} HR, ${avg(pw.year.slg)} SLG.</p>` : ''}
      <p class="wr-fine">Extra-base hits are tracked for every team from Fall ${S.year} on.</p>`,
    { kicker: 'Power', big: String(main.xbh), bigLabel: `extra-base hits, ${scope}`, rows: [['2B / 3B / HR', `${main.d} / ${main.t} / ${main.hr}`], ['SLG', avg(main.slg)], ['OPS', avg(main.ops)]], note: pw.fall ? rankText(p.ranks?.xbh) : '' });
  }

  // 11. Pitching
  const pi = p.pitching;
  if (pi && pi.ip > 0) {
    add('pitching', `
      <p class="wr-kicker">On the mound</p>
      <div class="wr-big">${formatIP(pi.ip)}</div>
      <p class="wr-label">innings pitched over ${plural(pi.g, 'outing')}</p>
      <div class="wr-tiles">${pi.era !== null ? tile(pi.era.toFixed(2), 'ERA', rankText(p.ranks?.era) ? ordinal(p.ranks.era.rank) : '') : ''}${tile(pi.ra, 'Runs allowed')}${tile(pi.scoreless, 'Scoreless outings')}${pi.complete ? tile(pi.complete, 'Complete games') : ''}</div>
      ${pi.best ? `<p class="wr-lead">Best outing: ${formatIP(pi.best.ip)} IP, ${plural(pi.best.ra, 'run')} ${pi.best.opp ? `vs ${esc(pi.best.opp)}` : ''} on ${esc(day(pi.best.dateKey))}.</p>` : ''}
      ${rankText(p.ranks?.ip) ? `<p class="wr-note">${rankText(p.ranks.ip)} in innings</p>` : ''}`,
    { kicker: 'On the mound', big: formatIP(pi.ip), bigLabel: 'innings pitched', rows: [['ERA', pi.era !== null ? pi.era.toFixed(2) : '-'], ['Scoreless outings', String(pi.scoreless)], ...(pi.best ? [['Best outing', `${formatIP(pi.best.ip)} IP, ${pi.best.ra} R`]] : [])] });
  }

  // 12a. Legendary moments (special badges, one card each)
  (p.badges?.list || []).filter((b) => b.special).slice(0, 3).forEach((b, i) => {
    const when = b.gameDate ? day(String(b.gameDate).slice(0, 10)) : '';
    add(`special-${i}`, `
      <p class="wr-kicker">Legendary moment</p>
      <div class="wr-special-art">${specialArt(b.iconPath, 120)}</div>
      <h2 class="wr-mega is-md">${esc(b.name)}</h2>
      ${b.desc ? `<p class="wr-lead">${esc(b.desc)}</p>` : ''}
      ${b.gameLabel || when ? `<p class="wr-note">${esc([b.gameLabel, when].filter(Boolean).join(' \u00b7 '))}</p>` : ''}
      <p class="wr-fine">A one-of-a-kind badge, awarded by the league for a moment nobody will forget.</p>`,
    { kicker: 'Legendary moment', big: '\u2728', title: b.name, bigLabel: b.desc, note: [b.gameLabel, when].filter(Boolean).join(' \u00b7 ') });
    cards[cards.length - 1].gold = true;
  });

  // 12. Badges
  const bd = p.badges;
  if (bd?.total) {
    const rare = bd.list.filter((b) => !b.special).slice(0, 3);
    const specials = bd.list.filter((b) => b.special);
    const badgeRow = (b) => `<li class="wr-badge">
      <span class="wr-badge-ic">${b.id && b.id !== 'special' ? getBadgeIconHtml(b.id, b.tier, 44) : specialArt(b.iconPath)}</span>
      <span class="wr-badge-tx"><strong>${esc(b.name)}</strong>${b.tier ? ` <span class="wr-tier is-${esc(b.tier)}">${esc(b.tier)}</span>` : ''}<small>${esc(b.desc || '')}</small></span>
      ${b.special ? '<span class="wr-badge-pct">Legendary</span>' : `<span class="wr-badge-pct">${b.pct < 0.01 ? '<1' : Math.round(b.pct * 100)}%<small>of players</small></span>`}
    </li>`;
    add('badges', `
      <p class="wr-kicker">Your badge haul</p>
      <div class="wr-big">${bd.total}</div>
      <p class="wr-label">badges earned${rankText(p.ranks?.badges) ? `, ${rankText(p.ranks.badges)}` : ''}</p>
      <div class="wr-tiers">${bd.gold ? `<span class="wr-tier is-gold">${bd.gold} gold</span>` : ''}${bd.silver ? `<span class="wr-tier is-silver">${bd.silver} silver</span>` : ''}${bd.bronze ? `<span class="wr-tier is-bronze">${bd.bronze} bronze</span>` : ''}${bd.hidden ? `<span class="wr-tier is-hidden">${bd.hidden} hidden</span>` : ''}</div>
      ${rare.length ? `<p class="wr-kicker is-sm">Your rarest</p><ul class="wr-badges">${rare.map(badgeRow).join('')}</ul>` : ''}
      ${specials.length ? `<p class="wr-note">\u2728 Plus ${plural(specials.length, 'legendary moment')}.</p>` : ''}
      ${bd.first ? `<p class="wr-note">First of the year: ${esc(bd.first.name)}${bd.first.earnedAt ? ` on ${esc(new Date(bd.first.earnedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))}` : ''}.</p>` : ''}`,
    { kicker: 'Your badge haul', big: String(bd.total), bigLabel: 'badges earned', rows: rare.map((b) => [b.name + (b.tier ? ` (${b.tier})` : ''), `${b.pct < 0.01 ? '<1' : Math.round(b.pct * 100)}% of players`]) });
  }

  // 13. League leaders
  const LEAD = [
    ['hits', 'Hits', (v) => v], ['runs', 'Runs', (v) => v], ['walks', 'Walks', (v) => v],
    ['avg', 'Batting average', avg], ['obp', 'On-base %', avg], ['hitStreak', 'Hit streak', (v) => `${v} G`],
    ['xbh', `Extra-base hits (Fall)`, (v) => v], ['hr', 'Home runs (Fall)', (v) => v],
    ['bpi', 'acesBPI', (v) => Number(v).toFixed(1)], ['bwar', 'bWAR', (v) => Number(v).toFixed(2)],
    ['ip', 'Innings pitched', formatIP], ['era', 'ERA', (v) => Number(v).toFixed(2)]
  ];
  const tops = LEAD.map(([k, label, f]) => ({ k, label, f, r: p.ranks?.[k] })).filter((x) => x.r && x.r.rank <= 10).sort((a, b) => a.r.rank - b.r.rank);
  if (tops.length) {
    add('leaders', `
      <p class="wr-kicker">League leader${tops.length > 1 ? 's' : ''}</p>
      <h2 class="wr-title">Top 10 in ${plural(tops.length, 'category', 'categories')}</h2>
      <ul class="wr-ranks">${tops.slice(0, 7).map((x) => `<li><span class="wr-rank">${medal(x.r.rank)}</span><span>${esc(x.label)}</span><strong>${esc(String(x.f(x.r.value)))}</strong></li>`).join('')}</ul>
      <p class="wr-lead">${tops.some((x) => x.r.rank === 1) ? 'Nobody did it better. \u{1F451}' : tops.length > 2 ? 'Outstanding across the board.' : 'Elite company.'}</p>`,
    { kicker: 'League leaders', title: `Top 10 in ${plural(tops.length, 'category', 'categories')}`, rows: tops.slice(0, 6).map((x) => [x.label, `${x.r.rank === 1 ? '1st' : ordinal(x.r.rank)}  ·  ${x.f(x.r.value)}`]) });
  }

  // 14. Titles and awards
  if (p.titles?.length || p.awards?.length) {
    const champ = p.titles?.length;
    add('titles', `
      <p class="wr-kicker">${champ ? `Champion${p.titles.length > 1 ? ' x2' : ''}` : 'Hardware'}</p>
      ${champ ? `<div class="wr-trophy">${'\u{1F3C6}'.repeat(p.titles.length)}</div>
        ${p.titles.map((x) => `<h2 class="wr-title">${esc(SEASON[x.sid.split('-')[1]] || x.sid)} ${S.year} with ${esc(x.team)}</h2>${x.opp ? `<p class="wr-label">Beat ${esc(x.opp)}${x.score ? ` ${esc(x.score)}` : ''} in the final</p>` : ''}
          ${x.mvp ? '<p class="wr-lead"><span class="wr-tag">\u2B50 Playoff MVP</span></p>' : ''}
          ${x.playoff ? `<div class="wr-tiles">${tile(x.playoff.g, 'Playoff games')}${tile(`${x.playoff.h}-${x.playoff.ab}`, 'H-AB')}${tile(avg(x.playoff.avg), 'AVG')}${tile(x.playoff.r, 'Runs')}</div>` : ''}`).join('')}` : ''}
      ${p.awards?.length ? `<ul class="wr-list is-awards">${p.awards.map((a) => `<li>\u{1F3C5} ${esc(a.cat)} <small>${esc(SEASON[a.sid.split('-')[1]] || '')}</small></li>`).join('')}</ul>` : ''}
      <p class="wr-lead">${champ ? 'Forever on the champions page.' : 'Recognized by the league.'}</p>`,
    { kicker: champ ? 'Champion' : 'Hardware', big: champ ? '\u{1F3C6}' : '\u{1F3C5}', title: champ ? p.titles.map((x) => `${SEASON[x.sid.split('-')[1]]} ${S.year} with ${x.team}`).join(' + ') : '', bigLabel: champ && p.titles[0].opp ? `Beat ${p.titles[0].opp}${p.titles[0].score ? ` ${p.titles[0].score}` : ''} in the final` : '', rows: [...(p.titles || []).filter((x) => x.mvp).map(() => ['Playoff MVP', '\u2B50']), ...(p.titles || []).filter((x) => x.playoff).map((x) => ['Playoffs', `${x.playoff.h}-for-${x.playoff.ab}, ${x.playoff.r} R`]), ...(p.awards || []).map((a) => [a.cat, SEASON[a.sid.split('-')[1]] || ''])] });
    cards[cards.length - 1].gold = !!champ;
  }

  // 14b. Runner-up
  (p.runnerUps || []).forEach((x, i) => {
    const season = SEASON[x.sid.split('-')[1]] || '';
    add(`runnerup-${i}`, `
      <p class="wr-kicker">${season} ${S.year} runner-up</p>
      <div class="wr-trophy">\u{1F948}</div>
      <h2 class="wr-title">${esc(x.team)} made the final</h2>
      ${x.champion ? `<p class="wr-label">Fell to ${esc(x.champion)}${x.score ? ` ${esc(x.score)}` : ''} in the championship</p>` : ''}
      ${x.playoff ? `<div class="wr-tiles">${tile(x.playoff.g, 'Playoff games')}${tile(`${x.playoff.h}-${x.playoff.ab}`, 'H-AB')}${tile(avg(x.playoff.avg), 'AVG')}${tile(x.playoff.r, 'Runs')}</div>` : ''}
      <p class="wr-lead">Second-best team in the league. One game from a banner.</p>`,
    { kicker: `${season} ${S.year} runner-up`, big: '\u{1F948}', title: `${x.team} made the final`, bigLabel: x.champion ? `Fell to ${x.champion}${x.score ? ` ${x.score}` : ''}` : '', rows: x.playoff ? [['Playoffs', `${x.playoff.h}-for-${x.playoff.ab}, ${x.playoff.r} R`]] : [] });
    cards[cards.length - 1].silver = true;
  });

  // 15. Team
  const teamRows = ['summer', 'fall'].filter((s) => ss[s]?.record && ss[s].team);
  if (teamRows.length) {
    add('team', `
      <p class="wr-kicker">Your team${teamRows.length > 1 && p.teamChanged ? 's' : ''}</p>
      <div class="wr-teams">${teamRows.map((s) => {
        const x = ss[s];
        const po = x.record.pw + x.record.pl ? `, ${x.record.pw}-${x.record.pl} in the playoffs` : '';
        return `<a class="wr-team" href="?${esc(new URLSearchParams({ team: x.team, year: S.year, ...(COL === 'wrapped_test' ? { test: '1' } : {}) }).toString())}" style="--chip:${teamTheme(x.team).color}">
          <span class="wr-team-s">${SEASON[s]}</span><strong>${esc(x.team)}</strong><span class="wr-team-r">${record(x.record)}${po}</span>
          ${x.champion ? '<span class="wr-tag">\u{1F3C6} Champions</span>' : x.runnerUp ? '<span class="wr-tag">\u{1F948} Runner-up</span>' : ''}
        </a>`;
      }).join('')}</div>
      ${p.teamChanged ? `<p class="wr-lead">From ${esc(ss.summer.team)} to ${esc(ss.fall.team)}. New colors, same game.</p>` : ''}
      <p class="wr-note">Tap a team to see its Wrapped.</p>`,
    { kicker: 'Your team', rows: teamRows.map((s) => [`${SEASON[s]}: ${ss[s].team}`, record(ss[s].record) + (ss[s].champion ? '  \u{1F3C6}' : '')]) });
  }

  // 16. Year over year
  if (p.prior?.g && t.g) {
    const pr = p.prior;
    const d = (a, b, f = (v) => v) => { const x = a - b; return `<span class="${x > 0 ? 'is-up' : x < 0 ? 'is-down' : ''}">${x > 0 ? '+' : ''}${f(x)}</span>`; };
    const rows = [
      ['Games', pr.g, t.g, d(t.g, pr.g)], ['Hits', pr.h, t.h, d(t.h, pr.h)], ['Runs', pr.r, t.r, d(t.r, pr.r)]
    ];
    if (pr.avg !== null && pr.ab > 0 && t.ab > 0) rows.push(['AVG', avg(pr.avg), avg(t.avg), d(t.avg, pr.avg, (v) => fmtAvg(Math.abs(v)).replace(/^/, v < 0 ? '-' : ''))]);
    const up = t.ab && pr.ab ? t.avg > pr.avg : t.h > pr.h;
    add('yoy', `
      <p class="wr-kicker">${pr.year} → ${S.year}</p>
      <h2 class="wr-title">${up ? 'Leveled up.' : 'Reloading for next year.'}</h2>
      <table class="wr-table is-yoy"><thead><tr><th></th><th>${pr.year}</th><th>${S.year}</th><th></th></tr></thead><tbody>
        ${rows.map(([l, a, b, x]) => `<tr><th scope="row">${l}</th><td>${a}</td><td><strong>${b}</strong></td><td>${x}</td></tr>`).join('')}
      </tbody></table>`,
    { kicker: `${pr.year} → ${S.year}`, title: up ? 'Leveled up.' : 'Reloading for next year.', rows: rows.map(([l, a, b]) => [l, `${a} → ${b}`]) });
  }

  // 17. Milestones
  if (p.milestones?.length) {
    const LABEL = { hits: 'career hits', runs: 'career runs', walks: 'career walks', games: 'career games' };
    const ICON = { hits: '\u{1F3AF}', runs: '\u{1F3C3}', walks: '\u{1F441}\u{FE0F}', games: '\u{1F5D3}\u{FE0F}' };
    add('milestones', `
      <p class="wr-kicker">Milestones unlocked</p>
      <ul class="wr-milestones">${p.milestones.map((m) => `<li><span>${ICON[m.stat] || '⭐'}</span><strong>${m.mark}</strong> ${LABEL[m.stat] || m.stat}<small>now ${m.career}</small></li>`).join('')}</ul>
      <p class="wr-lead">Reached in ${S.year}. Next stop: the record book.</p>`,
    { kicker: 'Milestones unlocked', rows: p.milestones.map((m) => [`${m.mark} ${LABEL[m.stat] || m.stat}`, `now ${m.career}`]) });
  }

  // 18. Persona
  if (p.persona) {
    const ps = p.persona;
    add('persona', `
      <p class="wr-kicker">Your ${S.year} player type</p>
      <div class="wr-emoji">${ps.emoji || ''}</div>
      <h2 class="wr-mega is-md">${esc(ps.name)}</h2>
      <p class="wr-lead">${esc(ps.tagline || '')}</p>
      <p class="wr-note">${esc(ps.why || '')}</p>
      ${ps.runnersUp?.length ? `<p class="wr-fine">Also a bit of: ${ps.runnersUp.map((k) => esc(PERSONAS[k]?.name || k)).join(', ')}</p>` : ''}`,
    { kicker: `Your ${S.year} player type`, big: ps.emoji || '', title: ps.name, bigLabel: ps.tagline, note: ps.why });
  }

  // 19. Summary
  const sumTiles = [
    [t.g, 'Games'], [avg(t.avg), 'AVG'], [t.h, 'Hits'], [t.r, 'Runs'], [t.bb, 'Walks'],
    [st.hit?.len || 0, 'Hit streak'],
    ...(pw?.fall ? [[pw.fall.xbh, 'XBH (Fall)']] : []),
    ...(bd?.total ? [[bd.total, 'Badges']] : []),
    ...(pi?.ip > 0 ? [[formatIP(pi.ip), 'IP']] : [])
  ].slice(0, 9);
  add('summary', `
    <p class="wr-kicker">${esc(first)}'s ${S.year}</p>
    <h2 class="wr-title">${esc(p.persona?.name || 'Wrapped')}</h2>
    <div class="wr-grid">${sumTiles.map(([v, l]) => tile(esc(String(v)), l)).join('')}</div>
    ${p.titles?.length || p.runnerUps?.length ? `<p class="wr-lead">${[...(p.titles || []).map((x) => `\u{1F3C6} ${SEASON[x.sid.split('-')[1]]} champion`), ...(p.runnerUps || []).map((x) => `\u{1F948} ${SEASON[x.sid.split('-')[1]]} runner-up`)].join(' \u00b7 ')}</p>` : ''}
    <p class="wr-note">acessoftballreference.com</p>`,
  { kicker: `${first}'s ${S.year}`, title: p.persona?.name || '', grid: sumTiles.map(([v, l]) => [String(v), l]) });

  return cards;
}

// ---------------------------------------------------------------------------
// Team cards
// ---------------------------------------------------------------------------

function teamCards(tm, league) {
  const cards = [];
  const add = (key, html, story) => cards.push({ key, html, story });
  const ss = tm.seasons || {};
  const order = ['summer', 'fall'].filter((s) => ss[s]);
  const T = tm.totals || {};
  const link = (x) => (x ? `<a href="?${esc(new URLSearchParams({ id: x.id, year: S.year, ...(COL === 'wrapped_test' ? { test: '1' } : {}) }).toString())}">${esc(x.name)}</a>` : '');

  add('intro', `
    <p class="wr-kicker">Team Wrapped</p>
    <h1 class="wr-mega">${esc(tm.name)}<br><span class="wr-accent">${S.year}</span></h1>
    <p class="wr-note">${order.map((s) => SEASON[s]).join(' + ')} ${S.year}. Tap to start.</p>`,
  { kicker: 'Team Wrapped', big: tm.name, title: String(S.year) });

  // Record
  const rd = T.rs - T.ra;
  add('record', `
    <p class="wr-kicker">The record</p>
    <div class="wr-big">${T.w}-${T.l}${T.t ? `-${T.t}` : ''}</div>
    <p class="wr-label">across ${order.map((s) => SEASON[s]).join(' and ')}, playoffs included</p>
    <div class="wr-tiles">${order.map((s) => tile(record(ss[s]), SEASON[s], ss[s].pw + ss[s].pl ? `${ss[s].pw}-${ss[s].pl} playoffs` : '')).join('')}${tile(`${rd > 0 ? '+' : ''}${rd}`, 'Run differential', tm.ranks?.runDiff ? ordinal(tm.ranks.runDiff.rank) : '')}</div>
    <p class="wr-note">${T.rs} runs scored, ${T.ra} allowed.</p>`,
  { kicker: 'The record', big: `${T.w}-${T.l}${T.t ? `-${T.t}` : ''}`, bigLabel: 'playoffs included', rows: [...order.map((s) => [SEASON[s], record(ss[s])]), ['Run differential', `${rd > 0 ? '+' : ''}${rd}`]] });

  // Summer -> Fall
  if (ss.summer && ss.fall) {
    const a = ss.summer; const b = ss.fall;
    const rk = (x, k) => (x.lgRank?.[k] ? ` <small>${ordinal(x.lgRank[k].rank)}</small>` : '');
    const ch = (from, to, f = (v) => v, lowerBetter = false) => {
      if (from === null || from === undefined || to === null || to === undefined) return '';
      const d = to - from;
      const good = lowerBetter ? d < 0 : d > 0;
      return d === 0 ? '<span>=</span>' : `<span class="${good ? 'is-up' : 'is-down'}">${d > 0 ? '+' : '-'}${f(Math.abs(d))}</span>`;
    };
    const po = (x) => (x.champion ? 'Champions' : x.final ? 'Finalist' : x.pw + x.pl ? `${x.pw}-${x.pl}` : '-');
    const rows = [
      ['Record', record(a), record(b), ''],
      ['Win %', `${avg(a.winPct)}${rk(a, 'winPct')}`, `${avg(b.winPct)}${rk(b, 'winPct')}`, ch(a.winPct, b.winPct, avg)],
      ['Runs / game', `${(a.rsPg ?? 0).toFixed(1)}${rk(a, 'rsPg')}`, `${(b.rsPg ?? 0).toFixed(1)}${rk(b, 'rsPg')}`, ch(a.rsPg, b.rsPg, (v) => v.toFixed(1))],
      ['Allowed / game', `${(a.raPg ?? 0).toFixed(1)}${rk(a, 'raPg')}`, `${(b.raPg ?? 0).toFixed(1)}${rk(b, 'raPg')}`, ch(a.raPg, b.raPg, (v) => v.toFixed(1), true)],
      ...(a.bat?.ab && b.bat?.ab ? [
        ['Team AVG', `${avg(a.bat.avg)}${rk(a, 'avg')}`, `${avg(b.bat.avg)}${rk(b, 'avg')}`, ch(a.bat.avg, b.bat.avg, avg)],
        ['Team OBP', avg(a.bat.obp), avg(b.bat.obp), ch(a.bat.obp, b.bat.obp, avg)]
      ] : []),
      ['Badges', a.badges || 0, b.badges || 0, ''],
      ['Playoffs', po(a), po(b), '']
    ];
    const better = (b.winPct ?? 0) - (a.winPct ?? 0);
    const head = b.champion && !a.champion ? 'Saved the best for last.' : a.champion && !b.champion ? 'Summer was the peak.'
      : better > 0.05 ? 'Better in the Fall.' : better < -0.05 ? 'Summer was the peak.' : 'Same team, both seasons.';
    add('compare', `
      <p class="wr-kicker">Summer \u2192 Fall</p>
      <h2 class="wr-title">${head}</h2>
      <table class="wr-table is-cmp"><thead><tr><th></th><th>Summer</th><th>Fall</th><th></th></tr></thead><tbody>
        ${rows.map(([l, x, y, d]) => `<tr><th scope="row">${l}</th><td>${x}</td><td><strong>${y}</strong></td><td>${d}</td></tr>`).join('')}
      </tbody></table>
      <p class="wr-fine">Small numbers are league ranks that season.</p>`,
    { kicker: 'Summer \u2192 Fall', title: head, rows: [['Record', `${record(a)} \u2192 ${record(b)}`], ['Runs / game', `${(a.rsPg ?? 0).toFixed(1)} \u2192 ${(b.rsPg ?? 0).toFixed(1)}`], ['Allowed / game', `${(a.raPg ?? 0).toFixed(1)} \u2192 ${(b.raPg ?? 0).toFixed(1)}`], ...(a.bat?.ab && b.bat?.ab ? [['Team AVG', `${avg(a.bat.avg)} \u2192 ${avg(b.bat.avg)}`]] : []), ['Playoffs', `${po(a)} \u2192 ${po(b)}`]] });

    const cmp = tm.compare;
    if (cmp && (cmp.returning || cmp.newcomers)) {
      const names = (list, n = 8) => list.slice(0, n).map(link).join(', ') + (list.length > n ? ` and ${list.length - n} more` : '');
      add('turnover', `
        <p class="wr-kicker">The roster, Summer \u2192 Fall</p>
        <div class="wr-tiles">${tile(cmp.returning, 'Came back')}${tile(cmp.newcomers, 'New faces')}${tile(cmp.departed, 'Summer only')}</div>
        ${cmp.improver ? `<p class="wr-kicker is-sm">Most improved</p>
          <h2 class="wr-title">${link(cmp.improver)}</h2>
          <p class="wr-label">${avg(cmp.improver.from)} in the Summer \u2192 <strong class="wr-accent">${avg(cmp.improver.to)}</strong> in the Fall</p>` : ''}
        ${cmp.newNames?.length ? `<p class="wr-note">New for the Fall: ${names(cmp.newNames)}</p>` : ''}`,
      { kicker: 'The roster, Summer \u2192 Fall', rows: [['Came back', String(cmp.returning)], ['New faces', String(cmp.newcomers)], ...(cmp.improver ? [['Most improved', `${cmp.improver.name}, ${avg(cmp.improver.from)} \u2192 ${avg(cmp.improver.to)}`]] : [])] });
    }
  }

  // Titles / finals
  const finals = order.filter((s) => ss[s].champion || ss[s].final);
  if (finals.length) {
    const champ = finals.some((s) => ss[s].champion);
    add('title', `
      <p class="wr-kicker">${champ ? 'Champions' : 'Runner-up'}</p>
      <div class="wr-trophy">${champ ? '\u{1F3C6}'.repeat(finals.filter((s) => ss[s].champion).length) : '\u{1F948}'}</div>
      ${finals.map((s) => { const f = ss[s].final; return `<h2 class="wr-title">${SEASON[s]} ${S.year}${ss[s].champion ? ' champions' : ' finalist'}</h2>${f ? `<p class="wr-label">${f.won ? 'Beat' : 'Fell to'} ${esc(f.opp)} ${f.us}-${f.them} in the final</p>` : ''}${ss[s].mvp ? `<p class="wr-note">\u2B50 Playoff MVP: ${esc(ss[s].mvp)}</p>` : ''}`; }).join('')}
      <p class="wr-lead">${champ ? 'Banner season.' : 'One game from glory.'}</p>`,
    { kicker: champ ? 'Champions' : 'Runner-up', big: champ ? '\u{1F3C6}' : '\u{1F948}', rows: finals.map((s) => [SEASON[s], ss[s].champion ? 'Champions' : 'Finalist']) });
    cards[cards.length - 1].gold = champ;
    cards[cards.length - 1].silver = !champ;

    // The playoff run, game by game (champions and runners-up)
    finals.filter((s) => ss[s].playoffRun?.length).forEach((s) => {
      const run = ss[s].playoffRun;
      const w = run.filter((g) => g.won).length;
      add(`run-${s}`, `
        <p class="wr-kicker">The ${SEASON[s]} ${ss[s].champion ? 'title' : 'playoff'} run</p>
        <h2 class="wr-title">${w}-${run.length - w} in the playoffs</h2>
        <ul class="wr-ranks is-plain">${run.map((g) => `<li><span>${esc(g.round || day(g.dateKey))}</span><span>${g.won ? 'W' : 'L'} vs ${esc(g.opp)}</span><strong>${g.us}-${g.them}</strong></li>`).join('')}</ul>
        <p class="wr-note">${!ss[s].champion ? 'All the way to the last game of the year.' : run.some((g) => !g.won) ? 'Lost one and kept going. That\'s a champion.' : 'Never lost a playoff game.'}</p>`,
      { kicker: `The ${SEASON[s]} ${ss[s].champion ? 'title' : 'playoff'} run`, title: `${w}-${run.length - w} in the playoffs`, rows: run.map((g) => [`${g.won ? 'W' : 'L'} vs ${g.opp}`, `${g.us}-${g.them}`]) });
      cards[cards.length - 1].gold = !!ss[s].champion;
      cards[cards.length - 1].silver = !ss[s].champion;
    });
  }

  // Moments
  const moments = [];
  order.forEach((s) => {
    const x = ss[s];
    if (x.longestWin >= 2) moments.push([`${SEASON[s]} win streak`, `${x.longestWin} straight`]);
    if (x.biggestWin) moments.push([`${SEASON[s]} biggest win`, `${x.biggestWin.us}-${x.biggestWin.them} vs ${x.biggestWin.opp}, ${day(x.biggestWin.dateKey)}`]);
    if (x.mostRuns) moments.push([`${SEASON[s]} most runs`, `${x.mostRuns.us} vs ${x.mostRuns.opp}${x.mostRuns.won ? '' : ' (and still lost)'}`]);
  });
  if (moments.length) {
    add('moments', `
      <p class="wr-kicker">Big moments</p>
      <ul class="wr-ranks is-plain">${moments.map(([l, v]) => `<li><span>${esc(l)}</span><strong>${esc(v)}</strong></li>`).join('')}</ul>`,
    { kicker: 'Big moments', rows: moments });
  }

  // Leaders per season
  const LBL = [['hits', 'Hits', (v) => v], ['runs', 'Runs', (v) => v], ['avg', 'AVG', avg], ['bwar', 'bWAR', (v) => Number(v).toFixed(2)], ['xbh', 'XBH', (v) => v], ['hr', 'HR', (v) => v], ['streak', 'Hit streak', (v) => `${v} G`], ['ip', 'Innings', formatIP], ['era', 'ERA', (v) => Number(v).toFixed(2)]];
  order.forEach((s) => {
    const L = ss[s].leaders || {};
    const rows = LBL.filter(([k]) => L[k]).map(([k, label, f]) => [label, L[k], f(L[k].value)]);
    if (!rows.length) return;
    add(`leaders-${s}`, `
      <p class="wr-kicker">${SEASON[s]} team leaders</p>
      <ul class="wr-ranks is-plain">${rows.map(([l, x, v]) => `<li><span>${esc(l)}</span><span class="wr-who">${link(x)}</span><strong>${esc(String(v))}</strong></li>`).join('')}</ul>
      <p class="wr-note">${plural(ss[s].players, 'player')}${ss[s].subs ? ` and ${plural(ss[s].subs, 'sub')}` : ''} suited up.</p>`,
    { kicker: `${SEASON[s]} team leaders`, rows: rows.map(([l, x, v]) => [l, `${x.name}  ·  ${v}`]) });
  });

  // Legendary moments (special badges)
  const tSpecials = order.flatMap((s) => (ss[s].specials || []).map((x) => ({ ...x, season: s })));
  if (tSpecials.length) {
    add('specials', `
      <p class="wr-kicker">Legendary moment${tSpecials.length > 1 ? 's' : ''}</p>
      <ul class="wr-badges">${tSpecials.map((x) => `<li class="wr-badge">
        <span class="wr-badge-ic">${specialArt(x.iconPath)}</span>
        <span class="wr-badge-tx"><strong>${esc(x.name)}</strong> \u00b7 ${link({ id: x.id, name: x.player || x.name })}<small>${esc(x.desc || '')}${x.gameLabel ? ` (${esc(x.gameLabel)})` : ''}</small></span>
        <span class="wr-badge-pct">${SEASON[x.season]}</span>
      </li>`).join('')}</ul>
      <p class="wr-note">One-of-a-kind badges, awarded by the league.</p>`,
    { kicker: 'Legendary moments', rows: tSpecials.map((x) => [x.player || '', x.name]) });
    cards[cards.length - 1].gold = true;
  }

  // Badges
  if (T.badges) {
    const iron = order.flatMap((s) => ss[s].ironMen || []);
    const ironNames = [...new Map(iron.map((x) => [x.id, x])).values()];
    const leader = order.map((s) => ss[s].leaders?.badges).filter(Boolean).sort((a, b) => b.value - a.value)[0];
    add('badges', `
      <p class="wr-kicker">Team badge haul</p>
      <div class="wr-big">${T.badges}</div>
      <p class="wr-label">badges${T.gold ? `, ${T.gold} gold` : ''}</p>
      ${leader ? `<p class="wr-lead">Collector-in-chief: ${link(leader)} with ${leader.value}.</p>` : ''}
      ${ironNames.length ? `<p class="wr-note">⛓\u{FE0F} Iron Man: ${ironNames.map(link).join(', ')}</p>` : ''}`,
    { kicker: 'Team badge haul', big: String(T.badges), bigLabel: `badges${T.gold ? `, ${T.gold} gold` : ''}`, rows: ironNames.length ? [['Iron Man', ironNames.map((x) => x.name).join(', ')]] : [] });
  }

  // Roster
  const last = order[order.length - 1];
  const roster = ss[last]?.roster || [];
  if (roster.length) {
    add('roster', `
      <p class="wr-kicker">The ${SEASON[last]} ${S.year} squad</p>
      <ul class="wr-roster">${roster.map((x) => `<li>${link(x)}<span>${x.g} G · ${avg(x.avg)}${x.xbh ? ` · ${x.xbh} XBH` : ''}</span></li>`).join('')}</ul>
      <p class="wr-note">Tap a name for his Wrapped.</p>`,
    { kicker: `The ${SEASON[last]} ${S.year} squad`, rows: roster.slice(0, 12).map((x) => [x.name, `${x.g} G  ·  ${avg(x.avg)}`]) });
  }

  add('summary', `
    <p class="wr-kicker">${esc(tm.name)} ${S.year}</p>
    <h2 class="wr-title">${T.titles ? `${'\u{1F3C6}'.repeat(T.titles)} Champions` : 'That\'s a wrap.'}</h2>
    <div class="wr-grid">${tile(`${T.w}-${T.l}`, 'Record')}${tile(`${rd > 0 ? '+' : ''}${rd}`, 'Run diff')}${tile(T.rs, 'Runs')}${tile(T.badges || 0, 'Badges')}${order.map((s) => tile(record(ss[s]), SEASON[s])).join('')}</div>
    <p class="wr-note">acessoftballreference.com</p>`,
  { kicker: `${tm.name} ${S.year}`, title: T.titles ? 'Champions' : "That's a wrap.", grid: [[`${T.w}-${T.l}`, 'Record'], [`${rd > 0 ? '+' : ''}${rd}`, 'Run diff'], [String(T.rs), 'Runs'], [String(T.badges || 0), 'Badges']] });

  return cards;
}

// ---------------------------------------------------------------------------
// Stage: render, navigate
// ---------------------------------------------------------------------------

function render(cards) {
  S.cards = cards;
  const stage = $('wrCards');
  stage.innerHTML = cards.map((c, i) => `<section class="wr-card${c.gold ? ' is-gold' : c.silver ? ' is-silver' : ''}" data-i="${i}" data-key="${esc(c.key)}" aria-roledescription="slide" aria-label="${i + 1} of ${cards.length}" hidden><div class="wr-anim">${c.html}</div></section>`).join('');
  $('wrBars').innerHTML = cards.map((_, i) => `<button type="button" class="wr-seg" data-go="${i}" aria-label="Card ${i + 1}"><span></span></button>`).join('');
  stage.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.stopPropagation()));
  show(0);
}

function show(i) {
  const n = S.cards.length;
  if (!n) return;
  S.index = Math.max(0, Math.min(n - 1, i));
  document.querySelectorAll('.wr-card').forEach((el, k) => {
    const on = k === S.index;
    el.hidden = !on;
    el.classList.toggle('is-active', on);
  });
  document.querySelectorAll('.wr-seg').forEach((el, k) => el.classList.toggle('is-done', k <= S.index));
  $('wrPrev').disabled = S.index === 0;
  $('wrNext').disabled = S.index === n - 1;
  $('wrCount').textContent = `${S.index + 1} / ${n}`;
}

function wireStage() {
  const stage = $('wrStage');
  $('wrBrowse').href = `?${new URLSearchParams({ browse: '1', year: S.year, ...(COL === 'wrapped_test' ? { test: '1' } : {}) })}`;
  $('wrPrev').addEventListener('click', () => show(S.index - 1));
  $('wrNext').addEventListener('click', () => show(S.index + 1));
  $('wrBars').addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) show(Number(b.dataset.go)); });
  $('wrCards').addEventListener('click', (e) => {
    if (e.target.closest('a, button')) return;
    const r = $('wrCards').getBoundingClientRect();
    show(e.clientX - r.left < r.width * 0.33 ? S.index - 1 : S.index + 1);
  });
  let x0 = null; let y0 = null;
  stage.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0;
    const dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { show(S.index + (dx < 0 ? 1 : -1)); e.preventDefault(); }
    x0 = null;
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, dialog')) return;
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); show(S.index + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(S.index - 1); }
  });
  $('wrSave').addEventListener('click', () => {
    const c = S.cards[S.index];
    if (c) saveStoryImage(c, { year: S.year, subject: S.subject, theme: S.theme, mode: S.mode });
  });
  $('wrShare').addEventListener('click', () => shareLink({ year: S.year, subject: S.subject, mode: S.mode, test: COL === 'wrapped_test' }));
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function readDoc(id) {
  try { const s = await getDoc(doc(db, COL, id)); return s.exists() ? s.data() : null; } catch (err) { console.warn('[wrapped] read failed', id, err); return null; }
}

async function resolveYear(config) {
  const q = parseInt(params.get('year'), 10);
  if (q >= 2019 && q <= 2100) return { year: q, league: await readDoc(String(q)) };
  const id = await getDisplaySeasonId().catch(() => null);
  const y = parseInt(String(id || config?.currentSeasonId || ''), 10) || new Date().getFullYear();
  for (const yr of [y, y - 1]) {
    const league = await readDoc(String(yr));
    if (league) return { year: yr, league };
  }
  return { year: y, league: null };
}

/** Stats ID for a ?id= value or the signed-in player, or ''. */
async function resolvePlayerId(ctx) {
  const raw = params.get('id');
  if (raw) {
    if (!isAuthUid(raw)) return toStatId(raw);
    try {
      const s = await getDoc(doc(db, 'aggregatedPlayerStats', raw));
      if (s.exists()) return statIdOf({ id: s.id, ...s.data() });
    } catch { /* fall through */ }
    return '';
  }
  if (!ctx.user) return '';
  const rec = await findPlayerStatsForUser(ctx.profile, ctx.user.uid).catch(() => null);
  return rec ? statIdOf(rec) : (ctx.profile?.linkedPlayer ? toStatId(ctx.profile.linkedPlayer) : '');
}

function showChooser(league, { signedIn, reason = '' }) {
  applyTheme(teamTheme(''));
  $('wrStageWrap').hidden = true;
  const box = $('wrChooser');
  box.hidden = false;
  const test = COL === 'wrapped_test' ? { test: '1' } : {};
  const teams = league.teams || [];
  box.innerHTML = `
    <div class="wr-choose">
      <p class="wr-kicker">Mountainside Aces</p>
      <h1 class="wr-mega is-md">Wrapped <span class="wr-accent">${S.year}</span></h1>
      ${reason ? `<p class="wr-lead">${esc(reason)}</p>` : ''}
      ${signedIn ? '' : '<p><button type="button" class="aces-btn is-primary" id="wrSignIn">Sign in to see yours</button></p>'}
      <label class="wr-find"><span>Find a player</span>
        <input class="aces-input" id="wrFind" list="wrPlayers" placeholder="Start typing a name" autocomplete="off">
        <datalist id="wrPlayers">${(league.index || []).map((x) => `<option value="${esc(x.name)}">${esc(x.team || '')}</option>`).join('')}</datalist>
      </label>
      <p class="wr-kicker is-sm">Team Wrapped</p>
      <div class="wr-team-grid">${teams.map((t) => `<a class="wr-team" style="--chip:${teamTheme(t.name).color}" href="?${esc(new URLSearchParams({ team: t.name, year: S.year, ...test }).toString())}"><strong>${esc(t.name)}</strong><span class="wr-team-r">${t.w}-${t.l}</span></a>`).join('')}</div>
    </div>`;
  $('wrSignIn')?.addEventListener('click', redirectToSignIn);
  $('wrFind').addEventListener('change', (e) => {
    const name = lc(e.target.value);
    const hit = (league.index || []).find((x) => lc(x.name) === name);
    if (hit) location.search = `?${new URLSearchParams({ id: hit.id, year: S.year, ...test })}`;
  });
}

async function main() {
  const ctx = await initPage({ title: 'Aces Wrapped' });
  const { year, league } = await resolveYear(ctx.config);
  S.year = year;
  S.league = league;
  if (!league) {
    pageReady();
    showPageState({
      title: `Wrapped ${year} isn't out yet`,
      message: 'Aces Wrapped drops once the final stats are in. Check back soon.',
      actions: [{ label: 'Back to home', href: 'index.html', primary: true }],
      container: '#main'
    });
    return;
  }
  wireStage();

  const teamParam = params.get('team');
  if (teamParam) {
    const tm = await readDoc(teamDocId(year, teamParam));
    if (!tm) { showChooser(league, { signedIn: !!ctx.user, reason: `No ${year} Wrapped for ${teamParam}.` }); pageReady(); return; }
    S.mode = 'team';
    S.subject = { name: tm.name, key: tm.key };
    applyTheme(teamTheme(tm.name));
    document.title = `${tm.name} Wrapped ${year} - Mountainside Aces`;
    render(teamCards(tm, league));
    pageReady();
    return;
  }

  const id = await resolvePlayerId(ctx);
  const p = id ? await readDoc(`${year}_p_${id}`) : null;
  if (!p || params.get('browse') === '1') {
    const reason = params.get('id') ? 'No Wrapped found for that player this year.'
      : ctx.user && !id ? 'Link your account to your player record to see your own Wrapped.'
        : ctx.user && !p ? `No ${year} stats on record for you. Check out a team instead.` : '';
    showChooser(league, { signedIn: !!ctx.user, reason: params.get('browse') === '1' ? '' : reason });
    pageReady();
    return;
  }
  S.mode = 'player';
  S.subject = { id: p.id, name: p.name };
  applyTheme(teamTheme(p.team));
  document.title = `${p.name} Wrapped ${year} - Mountainside Aces`;
  render(playerCards(p, league));
  pageReady();
}

main().catch((err) => {
  console.error('[wrapped] failed', err);
  pageReady();
  showPageState({ title: 'Unable to load Aces Wrapped', message: err.message || String(err), actions: [{ label: 'Back to home', href: 'index.html', primary: true }], container: '#main' });
});
