// js/admin/ls-fa.js
// The FA requests tab of admin/league-staff.html: players asking the board to
// enter the FA draft (sent from fa-draft.html). Each new one also emails
// league staff and admins (functions/fa-draft.js).
//
// faDraftRequests { uid, email, playerId, playerName, team, rosterSeasonId,
// reason, status ('new' | 'reviewing' | 'accepted' | 'declined'), playerNote
// (the player sees it on fa-draft.html), submittedAt, updatedAt, updatedBy,
// notified { at, count, error } }.

import { db, collection, doc, getDocs, updateDoc, deleteDoc, serverTimestamp } from '../core/firebase.js';
import { escapeHtml as esc, formatTeamName } from '../ui/format.js';
import { showToast } from '../ui/toast.js';
import { confirmModal } from '../ui/modal.js';
import { teamDot } from '../ui/game-shared.js';
import { seasonLabel } from '../domain/season-ids.js';

const $ = (id) => document.getElementById(id);
const STATUS = {
  new: ['New', 'is-alert'],
  reviewing: ['Reviewing', 'is-accent'],
  accepted: ['Approved', 'is-win'],
  declined: ['Not approved', 'is-loss']
};
const FILTERS = {
  open: (r) => r.status === 'new' || r.status === 'reviewing',
  accepted: (r) => r.status === 'accepted',
  declined: (r) => r.status === 'declined',
  all: () => true
};

let ctx = null;
let rows = [];
let filter = 'open';
let sel = null;

const ms = (ts) => ts?.toMillis?.() || 0;
function fmt(ts, time = false) {
  const d = ts?.toDate ? ts.toDate() : null;
  if (!d) return '';
  return d.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', ...(time ? { hour: 'numeric', minute: '2-digit' } : {}) });
}

async function load() {
  $('lfList').innerHTML = '<p class="sse-dim">Loading...</p>';
  try {
    const snap = await getDocs(collection(db, 'faDraftRequests'));
    rows = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => ms(b.submittedAt) - ms(a.submittedAt));
    renderCounts();
    renderList();
    if (sel) openEditor(rows.find(r => r.id === sel.id) || null);
  } catch (err) {
    console.error('[fa] load', err);
    $('lfList').innerHTML = `<p class="aces-empty">Could not load requests: ${esc(err.message || err)}</p>`;
  }
}

function renderCounts() {
  document.querySelectorAll('[data-fa-filter]').forEach(b => {
    const k = b.dataset.faFilter;
    const n = rows.filter(FILTERS[k]).length;
    b.setAttribute('aria-pressed', String(k === filter));
    b.querySelector('b').textContent = n;
  });
}

function renderList() {
  const list = rows.filter(FILTERS[filter]);
  if (!list.length) {
    $('lfList').innerHTML = `<p class="aces-empty">${filter === 'open' ? 'No open requests.' : 'Nothing here.'}</p>`;
    return;
  }
  $('lfList').innerHTML = `<ul class="lb-list">${list.map(r => {
    const [label, cls] = STATUS[r.status] || STATUS.new;
    return `<li><button type="button" class="lb-item lf-item${sel?.id === r.id ? ' is-on' : ''}" data-fa="${esc(r.id)}">
      <span class="lf-who"><strong>${esc(r.playerName || '(no name)')}</strong>
        <small>${teamDot(r.team)}${esc(formatTeamName(r.team))} &middot; ${esc(fmt(r.submittedAt) || 'Just now')}</small></span>
      <span class="aces-badge ${cls}">${esc(label)}</span>
    </button></li>`;
  }).join('')}</ul>`;
}

function openEditor(r) {
  sel = r;
  const box = $('lfEditor');
  if (!r) { box.hidden = true; renderList(); return; }
  box.hidden = false;
  const n = r.notified;
  const mail = n?.error ? `<span class="aces-badge is-loss">Email failed</span> <span class="sse-dim">${esc(n.error)}</span>`
    : n?.at ? `<span class="sse-dim">Board emailed ${esc(fmt(n.at, true))} (${esc(n.count)} ${n.count === 1 ? 'address' : 'addresses'})</span>`
    : '<span class="sse-dim">Email not sent yet</span>';
  $('lfDetail').innerHTML = `
    <h2 class="aces-card-title">${esc(r.playerName || '(no name)')}</h2>
    <p class="lf-meta">${teamDot(r.team)}${esc(formatTeamName(r.team))}${r.rosterSeasonId ? ` &middot; ${esc(seasonLabel(r.rosterSeasonId))} roster` : ''}</p>
    <p class="lf-meta">Sent ${esc(fmt(r.submittedAt, true) || 'just now')}${r.email ? ` &middot; <a href="mailto:${esc(r.email)}?subject=${encodeURIComponent('Your FA draft request')}">${esc(r.email)}</a>` : ''}</p>
    <p class="lf-meta">${mail}</p>
    <div class="lf-reason"><span class="aces-label">Reason</span><p>${r.reason ? esc(r.reason) : '<span class="sse-dim">None given</span>'}</p></div>
    ${r.updatedBy ? `<p class="sse-dim">Last updated by ${esc(r.updatedBy)}${r.updatedAt ? `, ${esc(fmt(r.updatedAt, true))}` : ''}</p>` : ''}`;
  $('lfStatus').value = r.status || 'new';
  $('lfNote').value = r.playerNote || '';
  renderList();
}

async function save() {
  if (!sel) return;
  const btn = $('lfSave');
  btn.disabled = true;
  try {
    const upd = { status: $('lfStatus').value, playerNote: $('lfNote').value.trim(), updatedAt: serverTimestamp(), updatedBy: ctx.who || '' };
    await updateDoc(doc(db, 'faDraftRequests', sel.id), upd);
    showToast('Saved', 'success');
    await load();
  } catch (err) {
    showToast(`Could not save: ${err.message || err}`, 'error');
  } finally { btn.disabled = false; }
}

async function remove() {
  if (!sel) return;
  if (!await confirmModal(`Delete ${sel.playerName || 'this'}'s request? He won't see it on his page anymore.`, { danger: true, confirmLabel: 'Delete' })) return;
  try {
    await deleteDoc(doc(db, 'faDraftRequests', sel.id));
    sel = null;
    $('lfEditor').hidden = true;
    showToast('Deleted', 'success');
    await load();
  } catch (err) { showToast(`Could not delete: ${err.message || err}`, 'error'); }
}

async function copyApproved() {
  const names = rows.filter(FILTERS.accepted).map(r => `${r.playerName} (${formatTeamName(r.team)})`);
  if (!names.length) { showToast('No approved requests yet.', 'warning'); return; }
  try {
    await navigator.clipboard.writeText(names.join('\n'));
    showToast(`Copied ${names.length} ${names.length === 1 ? 'name' : 'names'}`, 'success');
  } catch { showToast('Could not copy.', 'error'); }
}

export async function mount(c) {
  ctx = c;
  document.querySelector('[data-panel="fa"]').addEventListener('click', (e) => {
    const item = e.target.closest('[data-fa]');
    if (item) return openEditor(rows.find(r => r.id === item.dataset.fa));
    const f = e.target.closest('[data-fa-filter]');
    if (f) { filter = f.dataset.faFilter; renderCounts(); renderList(); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'fa-close') openEditor(null);
    if (act === 'fa-save') save();
    if (act === 'fa-delete') remove();
    if (act === 'fa-refresh') load();
    if (act === 'fa-copy') copyApproved();
  });
  await load();
}
