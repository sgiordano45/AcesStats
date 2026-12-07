// js/admin/districts.js
// admin/districts.html: neighborhood districts (league staff).
//
//   1. Import the master roster (Mountainside Aces Combined Roster 2026.xlsx,
//      All Players sheet). Re-importing keeps placements, locks and ratings.
//   2. Find locations: each resident's address -> lat/lng with the free US
//      Census geocoder (JSONP, house level), OpenStreetMap Nominatim as a
//      fallback. Anything outside town or not found can be placed by hand.
//   3. Draw districts (districts-algo.js): one per team, equal headcount,
//      compact, and in talent mode an even spread of talent too. Households
//      move together; locked players keep their team on a redraw.
//   4. Non-residents are placed by hand from the Team dropdown.
//
// Talent rating = 2026 Summer and Fall bWAR from aggregatedPlayerStats, each
// season scaled so 1.00 is that season's average player, then averaged.
// Players with no 2026 stats get the "no stats" value; any rating can be
// overridden.
//
// Saved to districtPlans/current (league staff only; addresses live only here).

import { initPage, pageReady } from '../core/app.js';
import { db, collection, getDocs, doc, getDoc, setDoc, serverTimestamp } from '../core/firebase.js';
import { escapeHtml as esc, formatTeamName } from '../ui/format.js';
import { teamDot } from '../ui/game-shared.js';
import { showToast } from '../ui/toast.js';
import { confirmModal, promptModal, openModal } from '../ui/modal.js';
import { mountAdminShell } from './shell.js';
import { drawDistricts, project, hull, matchLabels } from './districts-algo.js';

const PLAN = ['districtPlans', 'current'];
// The Fall 2026 teams: one district each.
const TEAMS = ['army', 'black', 'blue', 'carolina', 'gold', 'green', 'orange', 'purple', 'red', 'silver', 'teal'];
const SEASONS = ['2026-summer', '2026-fall'];
const TOWN = { lat: 40.6833, lng: -74.3575 };
const BOX = { s: 40.645, n: 40.712, w: -74.402, e: -74.318 };   // loose box around Mountainside
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const LEAFLET_URL = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
const OUTLINE_KEY = 'aces-mountainside-outline-v1';

const $ = (id) => document.getElementById(id);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const f2 = (v) => num(v).toFixed(2);
const f1 = (v) => num(v).toFixed(1);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const teamName = (k) => (k ? formatTeamName(k) : 'Unassigned');

const S = {
  people: {},          // id -> { name, res: 'Resident'|'Non-Resident', addr, fallTeam, summer, review, ro }
  geo: {},             // id -> { lat, lng, q: 'exact'|'street'|'manual'|'none'|'outside', addr }
  team: {},            // id -> team key
  locked: {},          // id -> true
  skip: {},            // id -> reason; skipped players are left out of everything
  settings: { mode: 'talent', balance: 60, tol: 1, unknown: 0.75, seed: 1 },
  importedAt: null,
  stats: {},           // id -> { rating, statName, seasons } (not saved)
  filter: 'all',
  q: '',
  highlight: '',
  pinFor: '',
  who: '',
  uid: ''
};

const M = { map: null, layers: null, outline: null };

function note(msg, kind = '') {
  $('dstNote').innerHTML = msg ? `<p class="aces-notice${kind ? ` is-${kind}` : ''}">${msg}</p>` : '';
}
function setSave(msg) { $('dstSave').textContent = msg; }

function loadScript(url, ready) {
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Could not load ${url}`));
    document.head.appendChild(s);
  });
}

function cssColor(k) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--team-${k}`).trim();
  return v || '#888888';
}

// ---------------------------------------------------------------------------
// Names and addresses
// ---------------------------------------------------------------------------

const NICK = {
  matt: 'matthew', dan: 'daniel', danny: 'daniel', chris: 'christopher', mike: 'michael', tom: 'thomas', joe: 'joseph',
  joey: 'joseph', jeff: 'jeffrey', rob: 'robert', bob: 'robert', bill: 'william', will: 'william', steve: 'stephen',
  steven: 'stephen', nick: 'nicholas', tim: 'timothy', jim: 'james', ken: 'kenneth', alex: 'alexander', greg: 'gregory',
  andy: 'andrew', tony: 'anthony', ed: 'edward', eddie: 'edward', sam: 'samuel', vince: 'vincent', dave: 'david',
  ben: 'benjamin', pat: 'patrick', phil: 'philip', ray: 'raymond', ron: 'ronald', rick: 'richard', jon: 'jonathan'
};
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);

function nameParts(n) {
  const t = String(n || '').toLowerCase().replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(w => w && !SUFFIX.has(w));
  if (!t.length) return null;
  const first = t[0], last = t[t.length - 1];
  return { first: NICK[first] || first, last, full: t.join(' ') };
}

function slug(n) {
  return String(n || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'player';
}

/** Address in a form that compares equal across spellings ('Rd.' vs 'Road'). */
function normAddr(a) {
  let s = ` ${String(a || '').toLowerCase().replace(/[.,#]/g, ' ')} `;
  [[' road ', ' rd '], [' drive ', ' dr '], [' lane ', ' ln '], [' court ', ' ct '], [' avenue ', ' ave '], [' trail ', ' trl '],
    [' street ', ' st '], [' place ', ' pl '], [' circle ', ' cir '], [' terrace ', ' ter '], [' way ', ' way '],
    ['woodvalley', 'wood valley'], ['stonybrook', 'stony brook'], ['meeting house', 'meetinghouse'], ['saddlebrook', 'saddle brook']]
    .forEach(([x, y]) => { s = s.split(x).join(y); });
  return s.replace(/\s+/g, ' ').trim();
}

// DPW workers live in town but are placed by hand like non-residents (people[id].dpw)
const isRes = (id) => S.people[id]?.res === 'Resident' && !S.people[id]?.dpw;
const isDpw = (id) => S.people[id]?.res === 'Resident' && !!S.people[id]?.dpw;
/** Review notes still open: the imported flags minus the ones cleared here. */
const reviewOf = (id) => {
  const p = S.people[id];
  const done = new Set(p?.cleared || []);
  return String(p?.review || '').split(' | ').map(x => x.trim()).filter(x => x && !done.has(x));
};
const active = (id) => !S.skip[id];
const located = (id) => ['exact', 'street', 'manual'].includes(S.geo[id]?.q);

// ---------------------------------------------------------------------------
// Ratings from 2026 bWAR
// ---------------------------------------------------------------------------

function seasonBwar(data, seasonId) {
  const seasons = data.seasons || {};
  const keys = Object.keys(seasons).filter(k => (k === seasonId || k.startsWith(`${seasonId}-`)) && !k.endsWith('-sub'));
  if (!keys.length) return null;
  let bwar = 0, games = 0;
  keys.forEach(k => { bwar += num(seasons[k]?.bwar ?? seasons[k]?.bwarSimp); games += num(seasons[k]?.games); });
  return games > 0 || bwar ? bwar : null;
}

async function loadRatings() {
  const snap = await getDocs(collection(db, 'aggregatedPlayerStats'));
  const rows = [];
  const league = Object.fromEntries(SEASONS.map(s => [s, { total: 0, n: 0 }]));
  snap.forEach(d => {
    const data = d.data();
    if (data.migrated === true) return;
    const by = {};
    SEASONS.forEach(s => { const b = seasonBwar(data, s); if (b !== null) { by[s] = b; league[s].total += b; league[s].n++; } });
    if (Object.keys(by).length) rows.push({ name: data.name || data.displayName || d.id, by });
  });
  const avg = Object.fromEntries(SEASONS.map(s => [s, league[s].n ? league[s].total / league[s].n : 0]));
  const index = new Map();
  rows.forEach(r => {
    const vals = SEASONS.filter(s => r.by[s] !== undefined && avg[s] > 0).map(s => r.by[s] / avg[s]);
    if (!vals.length) return;
    r.rating = vals.reduce((a, b) => a + b, 0) / vals.length;
    r.parts = nameParts(r.name);
    if (!r.parts) return;
    const key = `${r.parts.first} ${r.parts.last}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(r);
  });
  const byLast = new Map();
  rows.forEach(r => { if (r.parts && r.rating !== undefined) { if (!byLast.has(r.parts.last)) byLast.set(r.parts.last, []); byLast.get(r.parts.last).push(r); } });

  S.stats = {};
  Object.entries(S.people).forEach(([id, p]) => {
    const parts = nameParts(p.name);
    if (!parts) return;
    let hit = (index.get(`${parts.first} ${parts.last}`) || [])[0];
    if (!hit) {
      // Same last name and first initial, only if that picks out one player
      const c = (byLast.get(parts.last) || []).filter(r => r.parts.first[0] === parts.first[0]);
      if (c.length === 1) hit = c[0];
    }
    if (hit) S.stats[id] = { rating: hit.rating, statName: hit.name, seasons: Object.keys(hit.by) };
  });
  if (!avg['2026-summer'] && !avg['2026-fall']) note('No 2026 bWAR found in the aggregated stats, so every player gets the "no stats" rating. Run the bWAR calculator on Aggregate stats, then reload.', 'warning');
}

function rating(id) {
  const p = S.people[id];
  if (p?.ro !== undefined && p.ro !== null && p.ro !== '') return { v: num(p.ro), src: 'override' };
  const s = S.stats[id];
  if (s) return { v: s.rating, src: 'stats' };
  return { v: num(S.settings.unknown), src: 'none' };
}

// ---------------------------------------------------------------------------
// Load and save
// ---------------------------------------------------------------------------

async function loadPlan() {
  const snap = await getDoc(doc(db, ...PLAN));
  if (!snap.exists()) return;
  const d = snap.data();
  S.people = d.people || {};
  S.geo = d.geo || {};
  S.team = d.team || {};
  S.locked = d.locked || {};
  S.skip = d.skip || {};
  S.settings = { ...S.settings, ...(d.settings || {}) };
  S.importedAt = d.importedAt || null;
  const when = d.updatedAt?.toDate ? d.updatedAt.toDate() : null;
  setSave(when ? `Saved ${when.toLocaleString()}${d.updatedBy ? ` by ${d.updatedBy}` : ''}` : 'Saved');
}

let saveTimer = null;
function queueSave() {
  setSave('Unsaved changes...');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 1000);
}

async function save() {
  clearTimeout(saveTimer);
  try {
    const payload = JSON.parse(JSON.stringify({
      people: S.people, geo: S.geo, team: S.team, locked: S.locked, skip: S.skip, settings: S.settings, importedAt: S.importedAt
    }));
    await setDoc(doc(db, ...PLAN), { ...payload, updatedAt: serverTimestamp(), updatedBy: S.who });
    setSave(`Saved ${new Date().toLocaleTimeString()}`);
  } catch (err) {
    console.error('[districts] save', err);
    setSave('Not saved');
    showToast(`Could not save: ${err.message}`, 'error');
  }
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

function pick(row, names) {
  const keys = Object.keys(row);
  for (const n of names) {
    const k = keys.find(x => x.trim().toLowerCase() === n);
    if (k !== undefined && String(row[k]).trim() !== '') return String(row[k]).trim();
  }
  return '';
}

async function importFile(file) {
  try {
    await loadScript(XLSX_URL, () => !!window.XLSX);
    const wb = window.XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
    const sheetName = wb.SheetNames.find(n => n.toLowerCase() === 'all players') || wb.SheetNames.find(n => n.toLowerCase() !== 'summary') || wb.SheetNames[0];
    const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });
    const incoming = rows.map(r => ({
      name: pick(r, ['name', 'player', 'player name']),
      res: /non/i.test(pick(r, ['residency', 'resident'])) ? 'Non-Resident' : (pick(r, ['residency', 'resident']) ? 'Resident' : ''),
      addr: pick(r, ['street address', 'address']),
      fallTeam: pick(r, ['fall 2026 team', 'fall team', 'team']),
      summer: pick(r, ['summer 2026 status', 'summer status', 'summer']),
      review: pick(r, ['needs review', 'flags'])
    })).filter(r => r.name);
    if (!incoming.length) { showToast(`No players found on the "${sheetName}" sheet. It needs a Name column.`, 'error'); return; }
    const noRes = incoming.filter(r => !r.res).length;

    // Match to people already in the plan by normalized name, so ids (and
    // every placement keyed by them) survive a re-import.
    const byName = new Map(Object.entries(S.people).map(([id, p]) => [nameParts(p.name)?.full || p.name, id]));
    const next = {}, used = new Set();
    let kept = 0, added = 0, moved = 0;
    incoming.forEach(r => {
      const key = nameParts(r.name)?.full || r.name;
      let id = byName.get(key);
      if (id && !used.has(id)) kept++;
      else {
        id = slug(r.name);
        let n = 2;
        while (used.has(id) || (S.people[id] && byName.get(key) !== id)) id = `${slug(r.name)}_${n++}`;
        added++;
      }
      used.add(id);
      const old = S.people[id];
      const res = r.res || old?.res || 'Resident';
      const keepAddr = old?.addrManual && old.addr;
      next[id] = {
        name: r.name, res, addr: keepAddr ? old.addr : r.addr, fallTeam: r.fallTeam, summer: r.summer, review: r.review,
        ...(old?.ro !== undefined ? { ro: old.ro } : {}),
        ...(keepAddr ? { addrManual: true } : {}),
        ...(old?.dpw ? { dpw: true } : {}),
        ...(old?.cleared?.length ? { cleared: old.cleared } : {})
      };
      if (S.geo[id] && S.geo[id].q !== 'manual' && normAddr(S.geo[id].addr) !== normAddr(next[id].addr)) { delete S.geo[id]; moved++; }
    });
    // Players added on this page stay unless the file now has them (then the file's row wins)
    Object.entries(S.people).forEach(([id, p]) => { if (p.manual && !next[id] && !used.has(id)) next[id] = p; });
    const gone = Object.keys(S.people).filter(id => !next[id]);
    if (gone.length && !(await confirmModal(`${plural(gone.length, 'player')} in the saved plan ${gone.length === 1 ? 'is' : 'are'} not in this file and will be removed: ${gone.slice(0, 12).map(id => S.people[id].name).join(', ')}${gone.length > 12 ? ', ...' : ''}`, { title: 'Import roster', confirmLabel: 'Import' }))) return;
    gone.forEach(id => { delete S.geo[id]; delete S.team[id]; delete S.locked[id]; delete S.skip[id]; });
    S.people = next;
    S.importedAt = new Date().toISOString();
    try { await loadRatings(); } catch (err) { console.warn('[districts] ratings', err); }
    await save();
    renderAll();
    showToast(`Imported ${plural(incoming.length, 'player')}: ${added} new, ${kept} already here${moved ? `, ${moved} with a new address` : ''}`, 'success');
    if (noRes) note(`${plural(noRes, 'row')} had no Residency value and ${noRes === 1 ? 'was' : 'were'} treated as residents.`, 'warning');
    const need = Object.keys(S.people).filter(id => isRes(id) && active(id) && S.people[id].addr && !S.geo[id]).length;
    if (need && (await confirmModal(`Look up map locations for ${plural(need, 'resident')} now? It takes about a second each.`, { confirmLabel: 'Find locations' }))) geocodeAll();
  } catch (err) {
    console.error('[districts] import', err);
    showToast(`Could not read the file: ${err.message || err}`, 'error');
  }
}

// ---------------------------------------------------------------------------
// Geocoding
// ---------------------------------------------------------------------------

let jsonpN = 0;
function jsonp(url, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const cb = `__acesGeo${Date.now()}_${jsonpN++}`;
    const s = document.createElement('script');
    const done = () => { delete window[cb]; s.remove(); clearTimeout(t); };
    const t = setTimeout(() => { done(); reject(new Error('timed out')); }, timeout);
    window[cb] = (data) => { done(); resolve(data); };
    s.onerror = () => { done(); reject(new Error('lookup failed')); };
    s.src = `${url}&callback=${cb}`;
    document.head.appendChild(s);
  });
}

const inTown = (lat, lng) => lat >= BOX.s && lat <= BOX.n && lng >= BOX.w && lng <= BOX.e;

async function geocodeOne(addr) {
  const one = `${addr}, Mountainside, NJ 07092`;
  try {
    const r = await jsonp(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(one)}&benchmark=Public_AR_Current&format=jsonp`);
    const m = r?.result?.addressMatches?.[0];
    if (m) return { lat: m.coordinates.y, lng: m.coordinates.x, q: 'exact', src: 'census', matched: m.matchedAddress };
  } catch (err) { console.warn('[districts] census', addr, err.message); }
  try {
    await sleep(1100);   // Nominatim asks for at most one request a second
    const u = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ street: addr, city: 'Mountainside', state: 'NJ', postalcode: '07092', countrycodes: 'us', format: 'jsonv2', limit: '1' })}`;
    const res = await fetch(u, { headers: { Accept: 'application/json' } });
    const j = res.ok ? await res.json() : [];
    // A street rather than a house: put it on the map but mark it so staff can place it exactly
    if (j[0]) return { lat: Number(j[0].lat), lng: Number(j[0].lon), q: ['road', 'residential'].includes(j[0].addresstype) || j[0].category === 'highway' ? 'street' : 'exact', src: 'osm', matched: j[0].display_name };
  } catch (err) { console.warn('[districts] osm', addr, err.message); }
  return null;
}

async function geocodeIds(ids) {
  if (!ids.length) { showToast('Every resident with an address already has a location.', 'info'); return; }
  const bar = $('dstProgress');
  bar.hidden = false;
  $('dstGeocode').disabled = true;
  let found = 0, missed = 0;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const p = S.people[id];
    $('dstProgressText').textContent = `Finding ${i + 1} of ${ids.length}: ${p.addr}`;
    $('dstProgressBar').style.width = `${Math.round((i / ids.length) * 100)}%`;
    const g = await geocodeOne(p.addr);
    if (g && inTown(g.lat, g.lng)) { S.geo[id] = { ...g, addr: p.addr }; found++; }
    else if (g) { S.geo[id] = { ...g, q: 'outside', addr: p.addr }; missed++; }
    else { S.geo[id] = { q: 'none', addr: p.addr }; missed++; }
    // Same address -> same spot for the rest of the household
    Object.keys(S.people).forEach(o => { if (o !== id && isRes(o) && !S.geo[o] && normAddr(S.people[o].addr) === normAddr(p.addr)) S.geo[o] = { ...S.geo[id] }; });
    if (i % 15 === 14) { renderAll(); save(); }
    await sleep(120);
  }
  bar.hidden = true;
  $('dstGeocode').disabled = false;
  await save();
  renderAll();
  showToast(`Found ${found}${missed ? `; ${missed} need a look (filter: Needs location)` : ''}`, missed ? 'warning' : 'success');
}

function geocodeAll() {
  const ids = Object.keys(S.people).filter(id => isRes(id) && active(id) && S.people[id].addr && (!S.geo[id] || (S.geo[id].q !== 'manual' && normAddr(S.geo[id].addr) !== normAddr(S.people[id].addr))));
  // one lookup per address
  const seen = new Set();
  return geocodeIds(ids.filter(id => { const a = normAddr(S.people[id].addr); if (seen.has(a)) return false; seen.add(a); return true; }));
}

// ---------------------------------------------------------------------------
// Households and drawing
// ---------------------------------------------------------------------------

/** Residents with a location, grouped by address (or by spot, for pins placed by hand). */
function households() {
  const map = new Map();
  Object.keys(S.people).forEach(id => {
    if (!isRes(id) || !located(id) || !active(id)) return;
    const g = S.geo[id];
    const key = g.q === 'manual' ? `pin:${g.lat.toFixed(5)},${g.lng.toFixed(5)}` : (normAddr(S.people[id].addr) || `${g.lat.toFixed(5)},${g.lng.toFixed(5)}`);
    if (!map.has(key)) map.set(key, { key, ids: [], lat: g.lat, lng: g.lng });
    map.get(key).ids.push(id);
  });
  return [...map.values()];
}

/** Everyone at the same address as id (the household moves as one). */
function householdOf(id) {
  if (!isRes(id)) return [id];
  const a = normAddr(S.people[id].addr);
  if (!a) return [id];
  return Object.keys(S.people).filter(o => isRes(o) && (o === id || active(o)) && normAddr(S.people[o].addr) === a);
}

function draw({ reroll = false } = {}) {
  const hh = households();
  if (hh.length < TEAMS.length) { showToast(`Only ${hh.length} households have a location. Find locations first.`, 'warning'); return; }
  if (reroll) S.settings.seed = Math.floor(Math.random() * 1e9);
  const units = hh.map(h => {
    const pt = project(h.lat, h.lng, TOWN.lat, TOWN.lng);
    const lockedId = h.ids.find(id => S.locked[id] && TEAMS.includes(S.team[id]));
    return {
      ...pt,
      n: h.ids.length,
      t: h.ids.reduce((s, id) => s + rating(id).v, 0),
      lock: lockedId ? TEAMS.indexOf(S.team[lockedId]) : -1,
      ids: h.ids
    };
  });
  const res = drawDistricts({
    units, k: TEAMS.length, mode: S.settings.mode, balance: S.settings.balance / 100,
    tol: num(S.settings.tol), seed: S.settings.seed
  });
  const hadAny = units.some(u => u.ids.some(id => TEAMS.includes(S.team[id])));
  const old = units.map(u => { const t = u.ids.map(id => S.team[id]).find(k => TEAMS.includes(k)); return t ? TEAMS.indexOf(t) : -1; });
  const lockedClusters = new Set(units.filter(u => u.lock >= 0).map(u => u.lock));
  let perm = matchLabels(res.assign, old, units, TEAMS.length, lockedClusters);
  if (!hadAny) {
    // First draw: team colors go to districts at random
    const shuffled = randomPerm(TEAMS.length);
    perm = perm.map(c => shuffled[c]);
  }
  units.forEach((u, i) => { u.ids.forEach(id => { S.team[id] = TEAMS[perm[res.assign[i]]]; }); });
  renderAll();
  fitMap();
  queueSave();
  showToast(`Drew ${TEAMS.length} districts from ${plural(hh.length, 'household')}`, 'success');
}

function randomPerm(n) {
  const p = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  return p;
}

async function shuffleColors() {
  if (!(await confirmModal('Give every district a different random team color? Players stay with their neighbors (and non-residents stay with the district they were placed in); only the team names change.', { confirmLabel: 'Shuffle' }))) return;
  const p = randomPerm(TEAMS.length);
  const map = Object.fromEntries(TEAMS.map((k, i) => [k, TEAMS[p[i]]]));
  Object.keys(S.team).forEach(id => { if (map[S.team[id]]) S.team[id] = map[S.team[id]]; });
  renderAll();
  queueSave();
}

async function unlockAll() {
  const n = Object.keys(S.locked).length;
  if (!n) { showToast('Nobody is locked.', 'info'); return; }
  if (!(await confirmModal(`Unlock ${plural(n, 'player')}? They can then move on the next redraw.`, { confirmLabel: 'Unlock' }))) return;
  S.locked = {};
  renderAll();
  queueSave();
}

function setTeam(id, team, { household = true } = {}) {
  const ids = household ? householdOf(id) : [id];
  ids.forEach(o => {
    if (team) S.team[o] = team; else delete S.team[o];
    if (isRes(o)) { if (team) S.locked[o] = true; else delete S.locked[o]; }
  });
  renderAll();
  queueSave();
}

function setLock(id, on) {
  householdOf(id).forEach(o => { if (on) S.locked[o] = true; else delete S.locked[o]; });
  renderAll();
  queueSave();
}

async function addPlayer() {
  const form = document.createElement('form');
  form.className = 'dst-add-form';
  form.innerHTML = `
    <label class="aces-label" for="dstNewName">Name</label>
    <input class="aces-input" id="dstNewName" type="text" autocomplete="off" required>
    <label class="aces-label" for="dstNewLives">Lives</label>
    <span class="aces-select-wrap"><select class="aces-select" id="dstNewLives">
      <option value="res">Mountainside resident</option>
      <option value="non">Out of town</option>
      <option value="dpw">Resident, DPW (placed by hand)</option>
    </select></span>
    <label class="aces-label" for="dstNewAddr">Street address <span class="sse-dim">(residents; Mountainside is added for you)</span></label>
    <input class="aces-input" id="dstNewAddr" type="text" placeholder="123 Main St" autocomplete="off">
    <label class="aces-label" for="dstNewTeam">Team <span class="sse-dim">(optional; residents are locked to it)</span></label>
    <span class="aces-select-wrap"><select class="aces-select" id="dstNewTeam">
      <option value="">Unassigned</option>
      ${TEAMS.map(k => `<option value="${k}">${esc(teamName(k))}</option>`).join('')}
    </select></span>
    <p class="dst-add-err" id="dstNewErr" role="alert"></p>`;
  form.addEventListener('submit', (e) => e.preventDefault());
  const val = (sel) => form.querySelector(sel).value.trim();
  const ok = await openModal({
    title: 'Add a player',
    body: form,
    actions: [{ label: 'Cancel', value: false }, { label: 'Add player', value: true, variant: 'primary' }],
    beforeClose: (v) => {
      if (!v) return true;
      const name = val('#dstNewName');
      const err = form.querySelector('#dstNewErr');
      if (!name) { err.textContent = 'Enter a name.'; return false; }
      const key = nameParts(name)?.full;
      const dupe = Object.values(S.people).find(p => nameParts(p.name)?.full === key);
      if (dupe) { err.textContent = `${dupe.name} is already on the list${S.skip[Object.keys(S.people).find(i => S.people[i] === dupe)] ? ' (skipped; restore him from the Skipped filter)' : ''}.`; return false; }
      return true;
    }
  });
  if (!ok) return;
  const name = val('#dstNewName'), lives = val('#dstNewLives'), addr = val('#dstNewAddr'), team = val('#dstNewTeam');
  let id = slug(name), n = 2;
  while (S.people[id]) id = `${slug(name)}_${n++}`;
  S.people[id] = {
    name, res: lives === 'non' ? 'Non-Resident' : 'Resident', addr, fallTeam: '', summer: 'Added by hand', review: '', manual: true,
    ...(addr ? { addrManual: true } : {}),
    ...(lives === 'dpw' ? { dpw: true } : {})
  };
  if (team) { S.team[id] = team; if (isRes(id)) S.locked[id] = true; }
  try { await loadRatings(); } catch (err) { console.warn('[districts] ratings', err); }
  renderAll();
  queueSave();
  showToast(`Added ${name}`, 'success');
  if (isRes(id) && addr) geocodeIds([id]);
}

async function removePlayer(id) {
  const p = S.people[id];
  if (!(await confirmModal(`Remove ${p.name}? He was added by hand, so this deletes him from the plan.`, { danger: true, confirmLabel: 'Remove' }))) return;
  delete S.people[id]; delete S.geo[id]; delete S.team[id]; delete S.locked[id]; delete S.skip[id];
  renderAll();
  queueSave();
}

function markReviewed(id) {
  const p = S.people[id];
  p.cleared = [...new Set([...(p.cleared || []), ...reviewOf(id)])];
  renderAll();
  queueSave();
  showToast(`${p.name} marked reviewed`, 'success');
}

async function toggleDpw(id) {
  const p = S.people[id];
  if (p.dpw) {
    delete p.dpw;
    delete S.team[id];
    renderAll();
    queueSave();
    showToast(`${p.name} is a regular resident again. Redraw or pick his team.`, 'success');
    return;
  }
  if (!(await confirmModal(`Mark ${p.name} as DPW? He'll be treated like an out-of-town player: off the map and out of the district drawing, and you place him on a team by hand. His current team is cleared.`, { title: 'DPW', confirmLabel: 'Mark as DPW' }))) return;
  p.dpw = true;
  delete S.team[id];
  delete S.locked[id];
  renderAll();
  queueSave();
  showToast(`${p.name} marked DPW. Place him from the Team dropdown.`, 'success');
}

async function skipPlayer(id) {
  const p = S.people[id];
  const why = await promptModal(`Leave ${p.name} out of the districts? He comes off the map, the team counts and any team he was on. Reason (optional):`, { title: 'Skip player', placeholder: 'Moved out of town, not eligible, not playing...', okLabel: 'Skip' });
  if (why === null || why === undefined) return;
  S.skip[id] = why.trim() || 'Skipped';
  delete S.team[id];
  delete S.locked[id];
  renderAll();
  queueSave();
  showToast(`${p.name} skipped. Find him under the Skipped filter to restore.`, 'success');
}

function unskipPlayer(id) {
  delete S.skip[id];
  renderAll();
  queueSave();
  showToast(`${S.people[id].name} is back in. Assign a team or redraw.`, 'success');
}

async function editRating(id) {
  const r = rating(id);
  const s = S.stats[id];
  const v = await promptModal(`${S.people[id].name}: ${s ? `${f2(s.rating)} from 2026 bWAR (${s.statName})` : 'no 2026 stats'}. Enter a rating (1.00 = average), or leave blank to use ${s ? 'the stats' : 'the no-stats value'}.`, { title: 'Talent rating', defaultValue: r.src === 'override' ? String(r.v) : '', placeholder: f2(r.v), inputType: 'number' });
  if (v === null || v === undefined) return;
  if (String(v).trim() === '') delete S.people[id].ro; else S.people[id].ro = num(v);
  renderAll();
  queueSave();
}

async function editAddress(id) {
  const p = S.people[id];
  const v = await promptModal(`Street address for ${p.name} (Mountainside is added for you).`, { title: 'Address', defaultValue: p.addr || '', placeholder: '123 Main St' });
  if (v === null || v === undefined || v.trim() === p.addr) return;
  p.addr = v.trim();
  p.addrManual = !!p.addr;   // kept over the spreadsheet on re-import
  if (p.addr) {
    const missing = reviewOf(id).filter(x => /no street address|no address/i.test(x));
    if (missing.length) p.cleared = [...new Set([...(p.cleared || []), ...missing])];
  }
  delete S.geo[id];
  queueSave();
  renderAll();
  if (p.addr) geocodeIds([id]);
}

// ---------------------------------------------------------------------------
// Map
// ---------------------------------------------------------------------------

async function initMap() {
  await loadScript(LEAFLET_URL, () => !!window.L);
  const L = window.L;
  M.map = L.map('dstMap', { scrollWheelZoom: false, zoomSnap: 0.25 }).setView([TOWN.lat, TOWN.lng], 14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(M.map);
  M.layers = L.layerGroup().addTo(M.map);
  M.map.on('click', (e) => {
    if (!S.pinFor) return;
    const id = S.pinFor;
    S.pinFor = '';
    const g = { lat: e.latlng.lat, lng: e.latlng.lng, q: 'manual', addr: S.people[id].addr || '' };
    householdOf(id).forEach(o => { S.geo[o] = { ...g }; });
    $('dstPinNote').hidden = true;
    $('dstMap').classList.remove('is-pinning');
    renderAll();
    queueSave();
    showToast(`Placed ${S.people[id].name}`, 'success');
  });
  loadOutline();
}

async function loadOutline() {
  let gj = null;
  try { gj = JSON.parse(localStorage.getItem(OUTLINE_KEY) || 'null'); } catch { gj = null; }
  if (!gj) {
    try {
      const u = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q: 'Mountainside, Union County, New Jersey', polygon_geojson: '1', polygon_threshold: '0.0002', format: 'jsonv2', limit: '1' })}`;
      const r = await fetch(u, { headers: { Accept: 'application/json' } });
      const j = r.ok ? await r.json() : [];
      gj = j[0]?.geojson || null;
      if (gj) { try { localStorage.setItem(OUTLINE_KEY, JSON.stringify(gj)); } catch { /* storage full or blocked */ } }
    } catch (err) { console.warn('[districts] outline', err); }
  }
  if (gj && M.map) {
    M.outline = window.L.geoJSON(gj, { interactive: false, style: { color: '#1f2937', weight: 2, dashArray: '6 6', fill: false } }).addTo(M.map);
    if (!households().length) M.map.fitBounds(M.outline.getBounds(), { padding: [10, 10] });
  }
}

function fitMap() {
  if (!M.map) return;
  const pts = households().map(h => [h.lat, h.lng]);
  if (pts.length) M.map.fitBounds(pts, { padding: [24, 24] });
  else if (M.outline) M.map.fitBounds(M.outline.getBounds());
}

function popupHtml(h) {
  return `<div class="dst-pop">${h.ids.map(id => {
    const p = S.people[id];
    const r = rating(id);
    return `<div class="dst-pop-row">
      <strong>${esc(p.name)}</strong> <span class="sse-dim">${f2(r.v)}${r.src === 'none' ? ' est.' : ''}</span>
      <div class="dst-pop-ctl">${teamSelect(id, 'pop')}
      <label class="agg-check"><input type="checkbox" data-lock="${esc(id)}"${S.locked[id] ? ' checked' : ''}> <span>Lock</span></label></div>
    </div>`;
  }).join('')}<div class="sse-dim dst-pop-addr">${esc(S.people[h.ids[0]].addr || 'Placed by hand')}</div></div>`;
}

function renderMap() {
  if (!M.map) return;
  const L = window.L;
  M.layers.clearLayers();
  const hh = households();
  const byTeam = new Map();
  hh.forEach(h => {
    const t = S.team[h.ids[0]] || '';
    if (!byTeam.has(t)) byTeam.set(t, []);
    byTeam.get(t).push(h);
  });
  const dim = (t) => (S.highlight && t !== S.highlight);
  if ($('dstShowHulls').checked) {
    byTeam.forEach((list, t) => {
      if (!t || list.length < 3) return;
      const pts = hull(list.map(h => [h.lng, h.lat])).map(([lng, lat]) => [lat, lng]);
      L.polygon(pts, { color: cssColor(t), weight: dim(t) ? 1 : 2, opacity: dim(t) ? 0.25 : 0.8, fillColor: cssColor(t), fillOpacity: dim(t) ? 0.04 : 0.16, interactive: false }).addTo(M.layers);
    });
  }
  hh.forEach(h => {
    const t = S.team[h.ids[0]] || '';
    const lockedAny = h.ids.some(id => S.locked[id]);
    const m = L.circleMarker([h.lat, h.lng], {
      radius: 5 + 2 * (h.ids.length - 1),
      color: lockedAny ? '#111827' : '#ffffff',
      weight: lockedAny ? 2.5 : 1.5,
      fillColor: t ? cssColor(t) : '#ffffff',
      fillOpacity: dim(t) ? 0.2 : 0.95,
      opacity: dim(t) ? 0.3 : 1
    });
    m.bindTooltip(`${h.ids.map(id => esc(S.people[id].name)).join(', ')}<br><span class="sse-dim">${esc(teamName(t))}${lockedAny ? ' &middot; locked' : ''}</span>`, { direction: 'top' });
    m.bindPopup(() => popupHtml(h), { minWidth: 220 });
    m.addTo(M.layers);
  });
  if ($('dstShowLabels').checked) {
    byTeam.forEach((list, t) => {
      if (!t || dim(t)) return;
      const n = list.reduce((s, h) => s + h.ids.length, 0);
      const lat = list.reduce((s, h) => s + h.lat * h.ids.length, 0) / n;
      const lng = list.reduce((s, h) => s + h.lng * h.ids.length, 0) / n;
      L.marker([lat, lng], {
        interactive: false,
        icon: L.divIcon({ className: 'dst-label', html: `<span style="--c:${cssColor(t)}">${esc(teamName(t))} ${n}</span>`, iconSize: null })
      }).addTo(M.layers);
    });
  }
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

function teamSelect(id, where) {
  return `<span class="aces-select-wrap dst-team-sel"><select class="aces-select" data-team="${esc(id)}" data-where="${where}" aria-label="Team for ${esc(S.people[id].name)}">
    <option value="">Unassigned</option>
    ${TEAMS.map(k => `<option value="${k}"${S.team[id] === k ? ' selected' : ''}>${esc(teamName(k))}</option>`).join('')}
  </select></span>`;
}

function counts() {
  const all = Object.keys(S.people);
  const ids = all.filter(active);
  const res = ids.filter(isRes), non = ids.filter(id => !isRes(id));
  return {
    total: ids.length,
    res: res.length,
    located: res.filter(located).length,
    needLoc: res.filter(id => !located(id)).length,
    non: non.length,
    nonOpen: non.filter(id => !TEAMS.includes(S.team[id])).length,
    resOpen: res.filter(id => !TEAMS.includes(S.team[id])).length,
    review: ids.filter(id => reviewOf(id).length).length,
    dpw: ids.filter(isDpw).length,
    locked: ids.filter(id => S.locked[id]).length,
    skipped: all.length - ids.length
  };
}

function renderTiles() {
  const c = counts();
  const has = Object.keys(S.people).length > 0;
  $('dstTiles').hidden = !has;
  $('dstGeocode').hidden = !has;
  $('dstExport').hidden = !has;
  $('dstDrop').classList.toggle('is-compact', has);
  ['dstDrawCard', 'dstBoard', 'dstPlayersCard', 'dstRostersCard'].forEach(x => { $(x).hidden = !has; });
  if (!has) return;
  const tile = (v, l, warn) => `<div class="aces-stat${warn ? ' dst-warn' : ''}"><span class="aces-stat-value">${v}</span><span class="aces-stat-label">${esc(l)}</span></div>`;
  $('dstTiles').innerHTML = tile(c.total, 'Players') + tile(c.res, 'Residents') + tile(c.located, 'On the map')
    + tile(c.needLoc, 'Need a location', c.needLoc) + tile(c.non, 'Non-residents') + tile(c.nonOpen, 'Non-res to place', c.nonOpen)
    + (c.skipped ? tile(c.skipped, 'Skipped') : '');
  const when = S.importedAt ? new Date(S.importedAt).toLocaleDateString() : '';
  $('dstImportMeta').innerHTML = `${when ? `Roster imported ${esc(when)}. ` : ''}Drop the combined roster again to update it; placements, locks and ratings are kept.`;
}

function renderControls() {
  const st = S.settings;
  document.querySelectorAll('#dstMode [data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === st.mode)));
  $('dstBalanceWrap').hidden = st.mode !== 'talent';
  $('dstBalance').value = st.balance;
  $('dstBalanceVal').textContent = st.balance;
  $('dstTol').value = String(st.tol);
  $('dstUnknown').value = st.unknown;
  $('dstModeHelp').textContent = st.mode === 'talent'
    ? 'Same number of players per district, and about the same total talent.'
    : 'Same number of players per district, as compact as possible. Talent is shown but not used.';
}

function teamTotals() {
  const t = Object.fromEntries(TEAMS.map(k => [k, { res: 0, non: 0, talent: 0 }]));
  Object.keys(S.people).forEach(id => {
    const k = S.team[id];
    if (!t[k] || !active(id)) return;
    t[k][isRes(id) ? 'res' : 'non']++;
    t[k].talent += rating(id).v;
  });
  return t;
}

function renderSummary() {
  const t = teamTotals();
  const rows = TEAMS.map(k => ({ k, ...t[k], total: t[k].res + t[k].non }));
  const talents = rows.map(r => r.talent);
  const hi = Math.max(...talents), lo = Math.min(...talents);
  $('dstSumRows').innerHTML = rows.map(r => `<tr class="dst-sum-row${S.highlight === r.k ? ' is-on' : ''}" data-hl="${r.k}" tabindex="0">
    <td>${teamDot(r.k)}${esc(teamName(r.k))}</td>
    <td class="is-num">${r.res}</td><td class="is-num">${r.non}</td><td class="is-num"><strong>${r.total}</strong></td>
    <td class="is-num${r.talent === hi && hi !== lo ? ' is-top' : ''}${r.talent === lo && hi !== lo ? ' is-bottom' : ''}">${f1(r.talent)}</td>
    <td class="is-num">${r.total ? f2(r.talent / r.total) : '-'}</td>
  </tr>`).join('');
  const c = counts();
  const sum = (f) => rows.reduce((s, r) => s + r[f], 0);
  $('dstSumFoot').innerHTML = `<tr><td>Placed</td><td class="is-num">${sum('res')}</td><td class="is-num">${sum('non')}</td><td class="is-num">${sum('total')}</td><td class="is-num">${f1(sum('talent'))}</td><td></td></tr>
    ${c.resOpen || c.nonOpen ? `<tr class="dst-open"><td>Unassigned</td><td class="is-num">${c.resOpen}</td><td class="is-num">${c.nonOpen}</td><td class="is-num">${c.resOpen + c.nonOpen}</td><td></td><td></td></tr>` : ''}`;
  $('dstScore').textContent = sum('total') ? `Team talent ranges ${f1(lo)} to ${f1(hi)} (gap ${f1(hi - lo)})` : '';
}

const LOC_LABEL = { exact: ['Found', 'is-win'], street: ['Street only', 'is-alert'], manual: ['Placed by hand', 'is-outline'], outside: ['Outside town', 'is-loss'], none: ['Not found', 'is-loss'] };

function filtered() {
  const q = S.q.trim().toLowerCase();
  return Object.keys(S.people).filter(id => {
    const p = S.people[id];
    if (q && !`${p.name} ${p.addr} ${p.fallTeam}`.toLowerCase().includes(q)) return false;
    if (S.filter === 'skipped') return !active(id);
    if (!active(id)) return false;
    switch (S.filter) {
      case 'res': return isRes(id);
      case 'non': return !isRes(id);
      case 'loc': return isRes(id) && !located(id);
      case 'open': return !TEAMS.includes(S.team[id]);
      case 'review': return reviewOf(id).length > 0;
      case 'dpw': return isDpw(id);
      case 'locked': return !!S.locked[id];
      default: return true;
    }
  }).sort((a, b) => {
    const pa = nameParts(S.people[a].name), pb = nameParts(S.people[b].name);
    return (pa?.last || '').localeCompare(pb?.last || '') || S.people[a].name.localeCompare(S.people[b].name);
  });
}

function renderFilters() {
  const c = counts();
  const f = [['all', 'All', c.total], ['res', 'Residents', c.res], ['non', 'Non-residents + DPW', c.non], ['loc', 'Needs location', c.needLoc],
    ['open', 'Unassigned', c.resOpen + c.nonOpen], ['review', 'Needs review', c.review], ['dpw', 'DPW', c.dpw], ['locked', 'Locked', c.locked], ['skipped', 'Skipped', c.skipped]];
  $('dstFilters').innerHTML = f.map(([id, l, n]) => `<button class="aces-segment" type="button" data-filter="${id}" aria-pressed="${S.filter === id}">${esc(l)} ${n}</button>`).join('');
}

function lives(id) {
  if (isDpw(id)) return `<span class="aces-badge is-brand" title="Lives in town, placed by hand like a non-resident">DPW</span> <button class="dst-link" type="button" data-dpw="${esc(id)}">Undo</button>`;
  if (isRes(id)) return `Resident <button class="dst-link" type="button" data-dpw="${esc(id)}" title="Treat as out of town with a team placed by hand">DPW</button>`;
  return '<span class="aces-badge is-outline">Non-res</span>';
}

function renderRows() {
  const ids = filtered();
  if (!ids.length) { $('dstRows').innerHTML = '<tr><td colspan="9" class="aces-empty">Nobody matches.</td></tr>'; return; }
  $('dstRows').innerHTML = ids.map(id => {
    const p = S.people[id];
    const res = isRes(id);
    const g = S.geo[id];
    const r = rating(id);
    const [locText, locCls] = res ? (g ? LOC_LABEL[g.q] || ['-', ''] : p.addr ? ['Not looked up', 'is-outline'] : ['No address', 'is-loss']) : ['-', ''];
    const loc = res ? `<span class="aces-badge ${locCls}"${g?.matched ? ` title="${esc(g.matched)}"` : ''}>${esc(locText)}</span>
        <span class="dst-row-acts">${p.addr && (!g || g.q === 'none' || g.q === 'outside') ? `<button class="dst-link" type="button" data-find="${esc(id)}">Find</button>` : ''}<button class="dst-link" type="button" data-pin="${esc(id)}">Place on map</button></span>` : '<span class="sse-dim">-</span>';
    if (!active(id)) {
      return `<tr class="dst-skipped">
        <td><strong>${esc(p.name)}</strong>${p.summer ? `<div class="sse-dim dst-small">Summer: ${esc(p.summer)}</div>` : ''}</td>
        <td>${lives(id)}</td>
        <td>${p.addr ? esc(p.addr) : '<span class="sse-dim">-</span>'}</td>
        <td colspan="5"><span class="aces-badge is-outline">Skipped</span> ${esc(S.skip[id])}</td>
        <td><button class="dst-link" type="button" data-unskip="${esc(id)}">Restore</button></td>
      </tr>`;
    }
    const rtitle = r.src === 'stats' ? `2026 bWAR (${S.stats[id].statName}, ${S.stats[id].seasons.join(' + ')})` : r.src === 'override' ? 'Set by hand' : 'No 2026 stats: the no-stats value';
    const rv = reviewOf(id).join(' | ');
    return `<tr class="${rv ? 'dst-review' : ''}${S.pinFor === id ? ' is-pinning' : ''}">
      <td><strong>${esc(p.name)}</strong>${rv ? ` <span class="aces-badge is-alert" title="${esc(rv)}">Review</span>` : ''}${p.manual ? ' <span class="aces-badge is-outline">Added here</span>' : p.summer ? `<div class="sse-dim dst-small">Summer: ${esc(p.summer)}</div>` : ''}${rv ? `<div class="dst-small dst-review-text">${esc(rv)} <button class="dst-link" type="button" data-reviewed="${esc(id)}">Mark reviewed</button></div>` : ''}</td>
      <td>${lives(id)}</td>
      <td>${p.addr ? esc(p.addr) : '<span class="sse-dim">-</span>'}${res || isDpw(id) ? ` <button class="dst-link" type="button" data-addr="${esc(id)}">Edit</button>` : ''}</td>
      <td>${loc}</td>
      <td class="is-num"><button class="dst-rating${r.src === 'override' ? ' is-override' : r.src === 'none' ? ' is-est' : ''}" type="button" data-rating="${esc(id)}" title="${esc(rtitle)}">${f2(r.v)}</button></td>
      <td>${p.fallTeam ? `${teamDot(p.fallTeam)}${esc(p.fallTeam)}` : '<span class="sse-dim">-</span>'}</td>
      <td>${teamSelect(id, 'row')}</td>
      <td>${res ? `<input type="checkbox" class="dst-lock" data-lock="${esc(id)}"${S.locked[id] ? ' checked' : ''} aria-label="Lock ${esc(p.name)}">` : '<span class="sse-dim" title="Non-residents and DPW are always placed by hand">-</span>'}</td>
      <td><button class="dst-link" type="button" data-skip="${esc(id)}" title="Leave out of the districts (moved away, not eligible)">Skip</button>${p.manual ? ` <button class="dst-link" type="button" data-remove="${esc(id)}" title="Delete this hand-added player">Remove</button>` : ''}</td>
    </tr>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// Rosters view (and print / copy)
// ---------------------------------------------------------------------------

const lastKey = (id) => (nameParts(S.people[id].name)?.last || '') + ' ' + S.people[id].name.toLowerCase();

function rosterLists() {
  const lists = Object.fromEntries([...TEAMS, ''].map(k => [k, []]));
  Object.keys(S.people).filter(active).forEach(id => {
    const k = TEAMS.includes(S.team[id]) ? S.team[id] : '';
    lists[k].push(id);
  });
  // Residents first, then DPW and out-of-town players; by last name within each
  const rank = (id) => (isRes(id) ? 0 : isDpw(id) ? 1 : 2);
  Object.values(lists).forEach(l => l.sort((a, b) => rank(a) - rank(b) || lastKey(a).localeCompare(lastKey(b))));
  return lists;
}

function tagOf(id) {
  if (isDpw(id)) return '<span class="dst-tag">DPW</span>';
  if (!isRes(id)) return '<span class="dst-tag">Out of town</span>';
  return '';
}

function renderRosters() {
  const lists = rosterLists();
  const card = (k, ids) => {
    const res = ids.filter(isRes).length;
    const talent = ids.reduce((s, id) => s + rating(id).v, 0);
    return `<article class="dst-roster${k ? '' : ' is-open'}"${k ? ` style="--c: var(--team-${k})"` : ''}>
      <header class="dst-roster-head">
        <h3>${k ? `${teamDot(k)}${esc(teamName(k))}` : 'Unassigned'}</h3>
        <span>${ids.length}</span>
      </header>
      ${k ? `<p class="dst-roster-meta">${res} resident${res === 1 ? '' : 's'} &middot; ${ids.length - res} other &middot; talent ${f1(talent)}</p>` : ''}
      <ol class="dst-roster-list">${ids.length ? ids.map(id => `<li>
        <span class="dst-roster-name">${esc(S.people[id].name)}${tagOf(id)}</span>
        <span class="dst-roster-r" title="Talent rating">${f2(rating(id).v)}</span>
      </li>`).join('') : '<li class="sse-dim">Nobody yet</li>'}</ol>
    </article>`;
  };
  const open = lists[''];
  $('dstRosterGrid').innerHTML = TEAMS.map(k => card(k, lists[k])).join('') + (open.length ? card('', open) : '');
  $('dstRosterMeta').textContent = open.length
    ? `${plural(open.length, 'player')} still unassigned.`
    : 'Everyone is on a team.';
}

function rostersText() {
  const lists = rosterLists();
  const block = (title, ids) => `${title} (${ids.length})\n${ids.map(id => `  ${S.people[id].name}${isDpw(id) ? ' (DPW)' : !isRes(id) ? ' (out of town)' : ''}`).join('\n') || '  -'}`;
  const parts = TEAMS.map(k => block(teamName(k).toUpperCase(), lists[k]));
  if (lists[''].length) parts.push(block('UNASSIGNED', lists['']));
  return parts.join('\n\n');
}

function copyRosters() {
  navigator.clipboard.writeText(rostersText())
    .then(() => showToast('Rosters copied', 'success'), () => showToast('Could not copy', 'error'));
}

function printRosters() {
  document.body.classList.add('dst-printing');
  const done = () => { document.body.classList.remove('dst-printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();   // dst-printing only matters inside @media print, so a missed afterprint is harmless
}

function renderAll() {
  const wasHidden = $('dstBoard').hidden;
  renderTiles();
  if (!Object.keys(S.people).length) return;
  // Leaflet measures its box when created; tell it once the board is shown
  if (wasHidden && M.map) setTimeout(() => { M.map.invalidateSize(); fitMap(); }, 0);
  renderControls();
  renderSummary();
  renderFilters();
  renderRows();
  renderRosters();
  renderMap();
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function exportCsv() {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Name', 'Residency', 'Address', 'Team', 'Locked', 'Rating', 'Rating source', 'Fall 2026 Team', 'Location', 'Skipped'].map(q).join(',')];
  Object.keys(S.people).sort((a, b) => (S.team[a] || 'zz').localeCompare(S.team[b] || 'zz') || S.people[a].name.localeCompare(S.people[b].name)).forEach(id => {
    const p = S.people[id], r = rating(id);
    lines.push([p.name, isDpw(id) ? 'Resident (DPW)' : p.res, p.addr, teamName(S.team[id]), S.locked[id] ? 'Yes' : '', f2(r.v), r.src, p.fallTeam, isRes(id) ? (S.geo[id]?.q || '') : '', S.skip[id] || ''].map(q).join(','));
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
  a.download = 'districts.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function bind() {
  const drop = $('dstDrop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('is-over'); if (e.dataTransfer.files[0]) importFile(e.dataTransfer.files[0]); });
  $('dstFile').addEventListener('change', (e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; });
  $('dstGeocode').addEventListener('click', geocodeAll);
  $('dstExport').addEventListener('click', exportCsv);

  $('dstMode').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b || b.dataset.mode === S.settings.mode) return;
    S.settings.mode = b.dataset.mode; renderControls(); queueSave();
  });
  $('dstBalance').addEventListener('input', (e) => { S.settings.balance = Number(e.target.value); $('dstBalanceVal').textContent = e.target.value; queueSave(); });
  $('dstTol').addEventListener('change', (e) => { S.settings.tol = Number(e.target.value); queueSave(); });
  $('dstUnknown').addEventListener('change', (e) => { S.settings.unknown = num(e.target.value); renderAll(); queueSave(); });
  $('dstDraw').addEventListener('click', () => draw());
  $('dstReroll').addEventListener('click', () => draw({ reroll: true }));
  $('dstShuffle').addEventListener('click', shuffleColors);
  $('dstUnlock').addEventListener('click', unlockAll);
  $('dstShowHulls').addEventListener('change', renderMap);
  $('dstShowLabels').addEventListener('change', renderMap);

  $('dstSumRows').addEventListener('click', (e) => {
    const r = e.target.closest('[data-hl]');
    if (!r) return;
    S.highlight = S.highlight === r.dataset.hl ? '' : r.dataset.hl;
    renderSummary(); renderMap();
  });
  $('dstSumRows').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.closest('[data-hl]')?.click(); } });

  $('dstFilters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    S.filter = b.dataset.filter; renderFilters(); renderRows();
  });
  $('dstSearch').addEventListener('input', (e) => { S.q = e.target.value; renderRows(); });
  $('dstAddPlayer').addEventListener('click', addPlayer);
  $('dstCopyRosters').addEventListener('click', copyRosters);
  $('dstPrintRosters').addEventListener('click', printRosters);

  // Team dropdowns and lock boxes, in the table and in map popups
  document.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-team]');
    if (sel) {
      setTeam(sel.dataset.team, sel.value);
      if (sel.dataset.where === 'pop') M.map?.closePopup();
      return;
    }
    const lock = e.target.closest('[data-lock]');
    if (lock) { setLock(lock.dataset.lock, lock.checked); if (lock.closest('.dst-pop')) M.map?.closePopup(); }
  });
  $('dstRows').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.remove) removePlayer(b.dataset.remove);
    else if (b.dataset.dpw) toggleDpw(b.dataset.dpw);
    else if (b.dataset.reviewed) markReviewed(b.dataset.reviewed);
    else if (b.dataset.skip) skipPlayer(b.dataset.skip);
    else if (b.dataset.unskip) unskipPlayer(b.dataset.unskip);
    else if (b.dataset.rating) editRating(b.dataset.rating);
    else if (b.dataset.addr) editAddress(b.dataset.addr);
    else if (b.dataset.find) geocodeIds([b.dataset.find]);
    else if (b.dataset.pin) {
      S.pinFor = b.dataset.pin;
      $('dstPinNote').hidden = false;
      $('dstPinNote').textContent = `Click the map where ${S.people[S.pinFor].name} lives.`;
      $('dstMap').classList.add('is-pinning');
      $('dstMap').scrollIntoView({ behavior: 'smooth', block: 'center' });
      renderRows();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.pinFor) { S.pinFor = ''; $('dstPinNote').hidden = true; $('dstMap').classList.remove('is-pinning'); renderRows(); }
  });
}

async function main() {
  const ctx = await initPage({ title: 'Districts', role: 'league-staff', deniedMessage: 'Districts are for league staff.' });
  mountAdminShell(ctx.profile, 'admin/districts.html');
  const p = ctx.profile || {};
  S.who = p.name || p.displayName || p.email || '';
  S.uid = ctx.user?.uid || '';
  bind();
  try {
    await loadPlan();
  } catch (err) {
    console.error('[districts] load', err);
    note(`Couldn't load the saved plan: ${esc(err.message)}. If this is a permissions error, deploy the districtPlans rule in firestore.rules.`, 'error');
  }
  try { await loadRatings(); } catch (err) { console.warn('[districts] ratings', err); note(`Couldn't load 2026 stats for ratings: ${esc(err.message)}`, 'warning'); }
  try { await initMap(); } catch (err) { console.error('[districts] map', err); note('The map could not load. Check the connection and reload.', 'error'); }
  renderAll();
  fitMap();
  pageReady();
}

main().catch((err) => { console.error('[districts]', err); });
