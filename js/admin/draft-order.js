// js/admin/draft-order.js
// admin/draft-order.html: FA draft order simulator (league staff).
//
// Lists every player from the two seasons below under one team: his Fall team,
// or his Summer team if he didn't play Fall. Staff mark who isn't returning.
// A player's value = each season's bWAR as a share of that season's league
// bWAR (so the ~23-game summer doesn't swamp the ~12-game fall), weighted by
// the season slider. Team "bWAR lost" = value of its non-returning players,
// as a % of the team's total or as a raw total.
//
// Draft score = (1 - blend) x record need + blend x loss need, each min-max
// scaled 0..1 across the teams that pick (record need: 1 = worst win %).
// Blend 0 = plain reverse standings. Ties go to the normal (reverse
// standings) order.
//
// Marks and settings save to draftOrderSims/{SIM_DOC} for all league staff.

import { initPage, pageReady } from '../core/app.js';
import { db, collection, getDocs, doc, getDoc, setDoc, serverTimestamp } from '../core/firebase.js';
import { getSeasonGames } from '../data/games.js';
import { computeStandings, winPct } from '../domain/standings.js';
import { escapeHtml as esc, formatTeamName, teamKey, fmtAvg } from '../ui/format.js';
import { teamDot } from '../ui/game-shared.js';
import { mountAdminShell } from './shell.js';

const SUMMER = '2026-summer';
const FALL = '2026-fall';
const SIM_DOC = '2027-summer';            // the draft this scenario is for
const SEASON_LABEL = { summer: 'Summer 2026', fall: 'Fall 2026' };

const $ = (id) => document.getElementById(id);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const f1 = (v) => num(v).toFixed(1);
const f2 = (v) => num(v).toFixed(2);
const pctTxt = (v) => `${Math.round(num(v) * 100)}%`;

const S = {
  players: [],                       // { id, name, team, summer, fall, value }
  teams: [],                         // team keys
  names: {},                         // team key -> display name
  standings: { summer: {}, fall: {} },
  leagueBwar: { summer: 0, fall: 0 },
  out: new Set(),                    // player ids not returning
  excluded: new Set(),               // team keys with no pick
  record: 'fall',
  metric: 'pct',
  blend: 50,                         // % weight on bWAR lost
  fallWeight: 50,                    // % weight on Fall bWAR
  teamFilter: 'all',
  q: '',
  who: '',
  saveBlocked: false
};

function note(msg, kind = '') {
  $('doNote').innerHTML = msg ? `<p class="aces-notice${kind ? ` is-${kind}` : ''}">${msg}</p>` : '';
}
function setSave(msg) { $('doSave').textContent = msg; }

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

/** One season's line for a stats doc: summed bWAR, team = the key with most games. */
function seasonEntry(data, seasonId) {
  const seasons = data.seasons || {};
  const keys = Object.keys(seasons).filter((k) =>
    (k === seasonId || k.startsWith(`${seasonId}-`)) && !k.endsWith('-sub'));
  if (!keys.length) return null;
  let bwar = 0, games = 0, best = keys[0], bestG = -1;
  for (const k of keys) {
    const s = seasons[k] || {};
    bwar += num(s.bwar ?? s.bwarSimp);
    const g = num(s.games);
    games += g;
    if (g > bestG) { bestG = g; best = k; }
  }
  const fromKey = best.length > seasonId.length ? best.slice(seasonId.length + 1) : '';
  const team = teamKey(fromKey || seasons[best]?.team || data.currentTeam || '');
  return team ? { team, bwar, games } : null;
}

function standingsMap(games) {
  const map = {};
  computeStandings(games, { extras: false }).forEach((r) => {
    map[teamKey(r.team)] = { name: r.team, wins: r.wins || 0, losses: r.losses || 0, ties: r.ties || 0, rank: r.rank };
  });
  return map;
}

async function load() {
  const [statsSnap, summerGames, fallGames] = await Promise.all([
    getDocs(collection(db, 'aggregatedPlayerStats')),
    getSeasonGames(SUMMER).catch(() => []),
    getSeasonGames(FALL).catch(() => [])
  ]);

  S.standings.summer = standingsMap(summerGames);
  S.standings.fall = standingsMap(fallGames);

  const players = [];
  statsSnap.forEach((d) => {
    const data = d.data();
    if (data.migrated === true) return;
    const summer = seasonEntry(data, SUMMER);
    const fall = seasonEntry(data, FALL);
    if (!summer && !fall) return;
    players.push({
      id: d.id,
      name: data.name || data.displayName || d.id,
      team: (fall || summer).team,
      summer, fall, value: 0
    });
  });
  S.players = players;
  S.leagueBwar.summer = players.reduce((s, p) => s + (p.summer?.bwar || 0), 0);
  S.leagueBwar.fall = players.reduce((s, p) => s + (p.fall?.bwar || 0), 0);

  const keys = new Set([...Object.keys(S.standings.summer), ...Object.keys(S.standings.fall), ...players.map((p) => p.team)]);
  S.teams = [...keys].filter(Boolean);
  S.teams.forEach((k) => {
    S.names[k] = S.standings.fall[k]?.name || S.standings.summer[k]?.name || formatTeamName(k);
  });
  S.teams.sort((a, b) => S.names[a].localeCompare(S.names[b]));

  const warn = [];
  if (!S.leagueBwar.summer) warn.push(`No bWAR stored for ${SEASON_LABEL.summer}.`);
  if (!S.leagueBwar.fall) warn.push(`No bWAR stored for ${SEASON_LABEL.fall}.`);
  if (warn.length) note(`${warn.join(' ')} Run the bWAR calculator on Aggregate stats, then reload.`, 'warning');
}

async function loadSaved() {
  try {
    const snap = await getDoc(doc(db, 'draftOrderSims', SIM_DOC));
    if (!snap.exists()) { setSave('Not saved yet'); return; }
    const d = snap.data();
    S.out = new Set(d.notReturning || []);
    S.excluded = new Set(d.excludedTeams || []);
    if (['summer', 'fall', 'combined'].includes(d.recordSource)) S.record = d.recordSource;
    if (['pct', 'total'].includes(d.lossMetric)) S.metric = d.lossMetric;
    if (Number.isFinite(d.blend)) S.blend = d.blend;
    if (Number.isFinite(d.fallWeight)) S.fallWeight = d.fallWeight;
    const when = d.updatedAt?.toDate ? d.updatedAt.toDate().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    setSave(`Last saved${d.updatedBy ? ` by ${d.updatedBy}` : ''}${when ? `, ${when}` : ''}`);
  } catch (err) {
    console.error('[draft-order] load saved', err);
    blockSave(err);
  }
}

function blockSave(err) {
  S.saveBlocked = true;
  setSave('Not saving');
  const perm = String(err?.code || err?.message || '').includes('permission');
  note(perm
    ? 'Saving is off: Firestore has no rule for <code>draftOrderSims</code> yet. Everything still works on this page, but changes won\'t be kept.'
    : `Couldn't reach the saved scenario (${esc(err?.message || 'unknown error')}). Changes on this page won't be kept.`, 'warning');
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

let saveTimer = null;
function queueSave() {
  if (S.saveBlocked) return;
  setSave('Unsaved changes');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 800);
}

async function save() {
  setSave('Saving...');
  try {
    await setDoc(doc(db, 'draftOrderSims', SIM_DOC), {
      notReturning: [...S.out],
      excludedTeams: [...S.excluded],
      recordSource: S.record,
      lossMetric: S.metric,
      blend: S.blend,
      fallWeight: S.fallWeight,
      seasons: [SUMMER, FALL],
      updatedAt: serverTimestamp(),
      updatedBy: S.who
    });
    setSave(`Saved ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
  } catch (err) {
    console.error('[draft-order] save', err);
    blockSave(err);
  }
}

// ---------------------------------------------------------------------------
// Math
// ---------------------------------------------------------------------------

function recordFor(k) {
  const s = S.standings.summer[k], f = S.standings.fall[k];
  if (S.record === 'summer') return s || null;
  if (S.record === 'fall') return f || null;
  if (!s && !f) return null;
  return {
    wins: (s?.wins || 0) + (f?.wins || 0),
    losses: (s?.losses || 0) + (f?.losses || 0),
    ties: (s?.ties || 0) + (f?.ties || 0)
  };
}

/** Normal rule: reverse standings (worst first). Combined: win %, then Fall rank, then Summer rank. */
function normalCmp(x, y) {
  if (S.record !== 'combined') return (y.rec?.rank ?? 0) - (x.rec?.rank ?? 0);
  const px = x.pct ?? 0.5, py = y.pct ?? 0.5;
  if (Math.abs(px - py) > 1e-9) return px - py;
  const fr = (S.standings.fall[y.key]?.rank ?? 0) - (S.standings.fall[x.key]?.rank ?? 0);
  if (fr) return fr;
  return (S.standings.summer[y.key]?.rank ?? 0) - (S.standings.summer[x.key]?.rank ?? 0);
}

function valueOf(p) {
  const wf = S.fallWeight / 100, ws = 1 - wf;
  const vs = p.summer && S.leagueBwar.summer > 0 ? p.summer.bwar / S.leagueBwar.summer : 0;
  const vf = p.fall && S.leagueBwar.fall > 0 ? p.fall.bwar / S.leagueBwar.fall : 0;
  return 100 * (ws * vs + wf * vf);
}

function scaler(vals) {
  if (!vals.length) return () => 0;
  const lo = Math.min(...vals), hi = Math.max(...vals);
  return (v) => (hi > lo ? (v - lo) / (hi - lo) : 0);
}

function compute() {
  const team = {};
  S.teams.forEach((k) => { team[k] = { key: k, total: 0, lost: 0, outCount: 0, players: 0 }; });
  S.players.forEach((p) => {
    p.value = valueOf(p);
    const t = team[p.team];
    if (!t) return;
    t.total += p.value;
    t.players++;
    if (S.out.has(p.id)) { t.lost += p.value; t.outCount++; }
  });

  const rows = S.teams.map((k) => {
    const rec = recordFor(k);
    const t = team[k];
    return { ...t, name: S.names[k], rec, pct: rec ? winPct(rec) : null, lostPct: t.total > 0 ? t.lost / t.total : 0, in: !S.excluded.has(k) };
  });

  [...rows].sort(normalCmp).forEach((r, i) => { r.normalIdx = i; });
  const inRows = rows.filter((r) => r.in);
  const recRaw = (r) => (r.pct == null ? 0.5 : 1 - r.pct);
  const lossRaw = (r) => (S.metric === 'pct' ? r.lostPct : r.lost);
  const sr = scaler(inRows.map(recRaw)), sl = scaler(inRows.map(lossRaw));
  const a = S.blend / 100;
  rows.forEach((r) => {
    r.recNeed = sr(recRaw(r));
    r.lossNeed = sl(lossRaw(r));
    r.score = (1 - a) * r.recNeed + a * r.lossNeed;
  });

  [...inRows].sort((x, y) => x.normalIdx - y.normalIdx).forEach((r, i) => { r.normalPick = i + 1; });
  const ordered = [...inRows].sort((x, y) => (Math.abs(y.score - x.score) > 1e-9 ? y.score - x.score : x.normalIdx - y.normalIdx));
  ordered.forEach((r, i) => { r.pick = i + 1; });
  const outRows = rows.filter((r) => !r.in).sort((x, y) => x.normalIdx - y.normalIdx);
  return { ordered, outRows, team };
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

function recordCell(r) {
  if (!r.rec) return '<span class="do-muted">-</span>';
  const { wins, losses, ties } = r.rec;
  return `${wins}-${losses}${ties ? `-${ties}` : ''} <small class="do-muted">${fmtAvg(r.pct)}</small>`;
}

function lostCell(r) {
  if (!r.outCount) return '<span class="do-muted">none</span>';
  const w = Math.round(Math.min(1, r.lostPct) * 48);
  return `<span class="do-bar" style="width:${w}px"></span>${f1(r.lost)} of ${f1(r.total)} <small class="do-muted">(${pctTxt(r.lostPct)}, ${r.outCount} pl.)</small>`;
}

function moveCell(r) {
  const d = r.normalPick - r.pick;
  if (!d) return '<span class="do-muted">-</span>';
  return d > 0 ? `<span class="do-up">&#9650;${d}</span>` : `<span class="do-down">&#9660;${-d}</span>`;
}

function renderOrder(c) {
  const row = (r) => `<tr class="${r.in ? '' : 'do-out'}">
      <td><input type="checkbox" class="do-check" data-team-in="${esc(r.key)}" ${r.in ? 'checked' : ''} aria-label="${esc(r.name)} picks"></td>
      <td class="do-num"><strong>${r.in ? r.pick : ''}</strong></td>
      <td>${teamDot(r.key)} ${esc(r.name)}</td>
      <td>${recordCell(r)}</td>
      <td class="do-num">${r.in ? r.normalPick : ''}</td>
      <td>${r.in ? moveCell(r) : '<small class="do-muted">No pick</small>'}</td>
      <td>${lostCell(r)}</td>
      <td class="do-num">${r.in ? Math.round(r.recNeed * 100) : ''}</td>
      <td class="do-num">${r.in ? Math.round(r.lossNeed * 100) : ''}</td>
      <td class="do-num"><strong>${r.in ? Math.round(r.score * 100) : ''}</strong></td>
    </tr>`;
  $('doOrder').innerHTML = `<div class="aces-table-wrap"><table class="aces-table do-table">
    <thead><tr><th>Picks</th><th class="do-num">#</th><th>Team</th><th>Record</th><th class="do-num">Normal</th><th>Move</th>
      <th>bWAR lost <small class="do-muted">(value pts)</small></th><th class="do-num">Record need</th><th class="do-num">Loss need</th><th class="do-num">Score</th></tr></thead>
    <tbody>${c.ordered.map(row).join('')}${c.outRows.map(row).join('')}</tbody></table></div>`;
}

function renderChips() {
  const outCount = S.players.filter((p) => S.out.has(p.id)).length;
  const chip = (id, label, n) => `<button type="button" class="aces-chip" data-filter="${esc(id)}" aria-pressed="${S.teamFilter === id}">${label}${n != null ? ` <small>${n}</small>` : ''}</button>`;
  const teamOut = (k) => S.players.filter((p) => p.team === k && S.out.has(p.id)).length;
  $('doTeams').innerHTML = chip('all', 'All') + chip('out', 'Not returning', outCount)
    + S.teams.map((k) => chip(k, `${teamDot(k)} ${esc(S.names[k])}`, teamOut(k) || null)).join('');
}

function seasonCell(entry, owner) {
  if (!entry) return '<span class="do-muted">-</span>';
  const other = entry.team !== owner ? ` <small class="do-muted">${esc(S.names[entry.team] || formatTeamName(entry.team))}</small>` : '';
  return `${f2(entry.bwar)}${other} <small class="do-muted">${entry.games}G</small>`;
}

function renderPlayers(c) {
  const q = S.q.trim().toLowerCase();
  const show = (p) => {
    if (S.teamFilter === 'out' && !S.out.has(p.id)) return false;
    if (S.teamFilter !== 'all' && S.teamFilter !== 'out' && p.team !== S.teamFilter) return false;
    return !q || p.name.toLowerCase().includes(q);
  };
  const body = S.teams.map((k) => {
    const list = S.players.filter((p) => p.team === k && show(p)).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
    if (!list.length) return '';
    const t = c.team[k];
    const head = `<tr class="do-teamrow"><td colspan="5">${teamDot(k)} ${esc(S.names[k])}
      <small>&middot; ${t.players} players &middot; value ${f1(t.total)} &middot; lost ${f1(t.lost)} (${pctTxt(t.total ? t.lost / t.total : 0)})${t.outCount ? `, ${t.outCount} not returning` : ''}</small></td></tr>`;
    return head + list.map((p) => {
      const gone = S.out.has(p.id);
      return `<tr class="${gone ? 'do-gone' : ''}">
        <td><input type="checkbox" class="do-check" data-out="${esc(p.id)}" ${gone ? 'checked' : ''} aria-label="${esc(p.name)} not returning"></td>
        <td>${esc(p.name)}</td>
        <td>${seasonCell(p.summer, p.team)}</td>
        <td>${seasonCell(p.fall, p.team)}</td>
        <td class="do-num">${f2(p.value)}</td>
      </tr>`;
    }).join('');
  }).join('');
  $('doPlayers').innerHTML = body
    ? `<div class="aces-table-wrap"><table class="aces-table do-table">
        <thead><tr><th>Not back</th><th>Player</th><th>${SEASON_LABEL.summer} bWAR</th><th>${SEASON_LABEL.fall} bWAR</th><th class="do-num" title="Share of league bWAR, weighted by season">Value <small class="do-muted">(% lg)</small></th></tr></thead>
        <tbody>${body}</tbody></table></div>`
    : '<p class="do-empty">No players match.</p>';
}

function syncControls() {
  document.querySelectorAll('#doRecord [data-record]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.record === S.record)));
  document.querySelectorAll('#doMetric [data-metric]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.metric === S.metric)));
  $('doBlend').value = S.blend;
  $('doSeason').value = S.fallWeight;
  $('doBlendVal').textContent = `${100 - S.blend}% record, ${S.blend}% bWAR lost`;
  $('doSeasonVal').textContent = `${100 - S.fallWeight}% Summer, ${S.fallWeight}% Fall`;
}

function renderAll() {
  syncControls();
  const c = compute();
  renderOrder(c);
  renderChips();
  renderPlayers(c);
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

function bind() {
  $('doRecord').addEventListener('click', (e) => {
    const b = e.target.closest('[data-record]');
    if (!b || b.dataset.record === S.record) return;
    S.record = b.dataset.record; renderAll(); queueSave();
  });
  $('doMetric').addEventListener('click', (e) => {
    const b = e.target.closest('[data-metric]');
    if (!b || b.dataset.metric === S.metric) return;
    S.metric = b.dataset.metric; renderAll(); queueSave();
  });
  $('doBlend').addEventListener('input', (e) => { S.blend = Number(e.target.value); renderAll(); queueSave(); });
  $('doSeason').addEventListener('input', (e) => { S.fallWeight = Number(e.target.value); renderAll(); queueSave(); });
  $('doOrder').addEventListener('change', (e) => {
    const k = e.target.dataset?.teamIn;
    if (!k) return;
    if (e.target.checked) S.excluded.delete(k); else S.excluded.add(k);
    renderAll(); queueSave();
  });
  $('doPlayers').addEventListener('change', (e) => {
    const id = e.target.dataset?.out;
    if (!id) return;
    if (e.target.checked) S.out.add(id); else S.out.delete(id);
    renderAll(); queueSave();
  });
  $('doTeams').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    S.teamFilter = b.dataset.filter; renderAll();
  });
  $('doSearch').addEventListener('input', (e) => { S.q = e.target.value; renderPlayers(compute()); });
}

async function main() {
  const ctx = await initPage({ title: 'FA draft order', role: 'league-staff', deniedMessage: 'The draft order simulator is for league staff.' });
  mountAdminShell(ctx.profile, 'admin/draft-order.html');
  const p = ctx.profile || {};
  S.who = p.name || p.displayName || p.email || '';
  try {
    await load();
    await loadSaved();
  } catch (err) {
    console.error('[draft-order] load', err);
    note(`Couldn't load stats: ${esc(err.message)}`, 'error');
  }
  bind();
  renderAll();
  pageReady();
}

main().catch((err) => { console.error('[draft-order]', err); });
