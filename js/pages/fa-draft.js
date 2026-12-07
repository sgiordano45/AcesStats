// js/pages/fa-draft.js
// fa-draft.html: a player on a current roster asks the Board of Directors to
// put him in the FA draft. Signed in only. His spot is looked up in
// rosters/{seasonId}-{team} for the display season, then the season before
// it (in the offseason the next season's roster docs may already exist).
//
// Data: faDraftRequests {
//   uid, email, playerId, playerName, team, rosterSeasonId, reason,
//   status ('new' | 'reviewing' | 'accepted' | 'declined'),
//   submittedAt, playerNote (from the board; he sees it), updatedAt, updatedBy,
//   notified { at, count, error }  (written by functions/fa-draft.js)
// }
// The board works them on admin/league-staff.html?tab=fa and is emailed each
// new one. Rules: the player reads only his own; his captain can't see it.

import { initPage, pageReady, showPageError } from '../core/app.js';
import { getDisplaySeasonId, getPreviousSeasonId } from '../core/config.js';
import { db, collection, doc, addDoc, getDoc, getDocs, query, where, serverTimestamp } from '../core/firebase.js';
import { getAllTeams } from '../data/teams.js';
import { seasonLabel } from '../domain/season-ids.js';
import { escapeHtml as esc, formatTeamName, teamKey } from '../ui/format.js';
import { icon } from '../ui/icons.js';
import { showToast } from '../ui/toast.js';
import { teamDot } from '../ui/game-shared.js';

const $ = (id) => document.getElementById(id);
const REASON_MAX = 1000;
const OPEN = ['new', 'reviewing'];
const STATUS = {
  new: ['Received', 'is-outline'],
  reviewing: ['Under review', 'is-accent'],
  accepted: ['In the FA draft', 'is-win'],
  declined: ['Not approved', 'is-loss']
};

const STATUS_COPY = {
  new: ["Your request is with the board. You'll see an update here once they've looked at it.", 'clock'],
  reviewing: ['The board is reviewing your request and may reach out to you.', 'clock'],
  accepted: ["You're in the FA draft pool. The board will let you know how the draft goes.", 'check-circle']
};

const S = { ctx: null, user: null, profile: null, spot: null, mine: [] };

const toId = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const ms = (ts) => ts?.toMillis?.() || 0;

function fmtDate(ts) {
  const d = ts?.toDate ? ts.toDate() : null;
  return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Just now';
}

// ---------------------------------------------------------------------------
// Roster lookup
// ---------------------------------------------------------------------------

/** Every ID this account could be listed under on a roster. */
function myIds() {
  const p = S.profile || {};
  const linked = String(p.linkedPlayer || '').trim();
  return new Set([
    S.user.uid, p.playerId, p.mergedFromProfile,
    linked && !/\s/.test(linked) ? linked : '',
    linked ? toId(linked) : ''
  ].filter(Boolean));
}

/** { seasonId, team, playerId, playerName } for this account, or null. */
async function findSpot() {
  const display = await getDisplaySeasonId();
  const prev = await getPreviousSeasonId(display);
  const seasons = [display, prev].filter(Boolean);
  const teams = (await getAllTeams().catch(() => [])).map((t) => t.id || t.name).filter(Boolean);
  const ids = myIds();
  const linkedName = norm(S.profile?.linkedPlayer);

  for (const seasonId of seasons) {
    const docs = await Promise.all(teams.map((t) =>
      getDoc(doc(db, 'rosters', `${seasonId}-${teamKey(t)}`))
        .then((s) => (s.exists() ? { team: t, players: s.data().players || [] } : null))
        .catch(() => null)));
    for (const r of docs.filter(Boolean)) {
      const hit = r.players.find((p) => p && (ids.has(p.authId) || ids.has(p.id)))
        || (linkedName ? r.players.find((p) => p && norm(p.name) === linkedName) : null);
      if (hit) return { seasonId, team: r.team, playerId: hit.id || hit.authId || S.user.uid, playerName: hit.name || '' };
    }
  }
  return null;
}

async function loadMine() {
  try {
    const snap = await getDocs(query(collection(db, 'faDraftRequests'), where('uid', '==', S.user.uid)));
    S.mine = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => ms(b.submittedAt) - ms(a.submittedAt));
  } catch (err) {
    console.warn('[fa-draft] your requests', err);
    S.mine = [];
  }
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

function whoHtml() {
  const { playerName, team, seasonId } = S.spot;
  return `<div class="fa-who">
    <span class="fa-avatar" aria-hidden="true">${esc((playerName || '?').charAt(0).toUpperCase())}</span>
    <span><strong>${esc(playerName)}</strong><small>${teamDot(team)}${esc(formatTeamName(team))} &middot; ${esc(seasonLabel(seasonId))}</small></span>
  </div>`;
}

function historyHtml(list) {
  if (!list.length) return '';
  return `<p class="fa-history-title">Earlier requests</p><ul class="fa-history">${list.map((r) => {
    const [label, cls] = STATUS[r.status] || STATUS.new;
    return `<li><span>${esc(fmtDate(r.submittedAt))} &middot; ${esc(formatTeamName(r.team))}</span><span class="aces-badge ${cls}">${esc(label)}</span></li>`;
  }).join('')}</ul>`;
}

function renderStatus(r) {
  const [label, cls] = STATUS[r.status] || STATUS.new;
  const copy = STATUS_COPY[r.status] || STATUS_COPY.new;
  const older = S.mine.filter((x) => x.id !== r.id);
  $('faMain').innerHTML = `${whoHtml()}
    <div class="fa-status is-${esc(r.status || 'new')}">
      <span class="fa-status-icon">${icon(copy[1])}</span>
      <span class="aces-badge ${cls}">${esc(label)}</span>
      <h2>Request sent ${esc(fmtDate(r.submittedAt))}</h2>
      <p>${esc(copy[0])}</p>
      ${r.reason ? `<p class="fa-reason"><strong>Your reason:</strong> ${esc(r.reason)}</p>` : ''}
      ${r.playerNote ? `<div class="fa-note"><strong>From the board</strong>${esc(r.playerNote)}</div>` : ''}
    </div>
    ${historyHtml(older)}`;
}

function renderForm() {
  const last = S.mine[0];
  const lastNote = last && last.status === 'declined'
    ? `<div class="aces-notice is-warning">${icon('info')}<span>Your request from ${esc(fmtDate(last.submittedAt))} wasn't approved.${last.playerNote ? ` The board said: "${esc(last.playerNote)}"` : ''} You can send a new one.</span></div>`
    : '';
  $('faMain').innerHTML = `${whoHtml()}
    ${lastNote}
    <form class="fa-form" id="faForm" novalidate>
      <label class="aces-field"><span class="aces-label">Why do you want to enter the FA draft? <span class="aces-hint">(optional, only the board sees it)</span></span>
        <textarea class="aces-input" name="reason" rows="5" maxlength="${REASON_MAX}" placeholder="Anything the board should know."></textarea>
        <span class="aces-hint fa-count" data-count>0/${REASON_MAX}</span></label>
      <label class="fa-confirm"><input type="checkbox" name="confirm">
        <span>I'd like to leave ${esc(formatTeamName(S.spot.team))} and be entered in the next FA draft if the board approves.</span></label>
      <p class="fa-error" hidden></p>
      <div class="fa-actions"><button type="submit" class="aces-btn is-primary">${icon('mail')}Send to the board</button></div>
    </form>
    ${historyHtml(S.mine)}`;
  wireForm();
}

function renderNotRostered() {
  $('faMain').innerHTML = `<div class="aces-notice is-warning">${icon('alert-circle')}<span>
    We couldn't find you on a current team roster, so you can't send a request from here.
    If your account isn't linked to your player yet, <a href="link-player.html">link it</a>.
    Otherwise, reach out to a <a href="board.html">board member</a> directly.</span></div>`;
}

function renderViewAs() {
  $('faMain').innerHTML = `<div class="aces-notice">${icon('eye')}<span>You're viewing the site as someone else. Requests can only be sent from your own account.</span></div>`;
}

function render() {
  if (!S.spot) return renderNotRostered();
  const open = S.mine.find((r) => OPEN.includes(r.status) || r.status === 'accepted');
  return open ? renderStatus(open) : renderForm();
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

async function submit(form) {
  const reason = String(new FormData(form).get('reason') || '').trim();
  const err = form.querySelector('.fa-error');
  const ok = form.querySelector('[name="confirm"]').checked;
  err.textContent = ok ? '' : 'Check the box to confirm.';
  err.hidden = ok;
  if (!ok) return;

  const btn = form.querySelector('[type="submit"]');
  btn.disabled = true;
  try {
    const p = S.profile || {};
    const data = {
      uid: S.user.uid,
      email: S.user.email || p.email || null,
      playerId: S.spot.playerId,
      playerName: S.spot.playerName || p.preferredDisplayName || p.displayName || '',
      team: S.spot.team,
      rosterSeasonId: S.spot.seasonId,
      reason: reason.slice(0, REASON_MAX),
      status: 'new',
      playerNote: '',
      submittedAt: serverTimestamp()
    };
    const ref = await addDoc(collection(db, 'faDraftRequests'), data);
    S.mine.unshift({ id: ref.id, ...data, submittedAt: null });
    render();
    showToast('Sent to the board.', 'success');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    console.error('[fa-draft] save', e);
    showToast("That didn't send. Try again.", 'error');
    btn.disabled = false;
  }
}

function wireForm() {
  const form = $('faForm');
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(form); });
  form.addEventListener('input', (e) => {
    if (e.target.name !== 'reason') return;
    const out = form.querySelector('[data-count]');
    const n = e.target.value.length;
    out.textContent = `${n}/${REASON_MAX}`;
    out.classList.toggle('is-near', n > REASON_MAX * 0.9);
  });
}

async function main() {
  const ctx = await initPage({ title: 'Enter the FA Draft', requiresAuth: true });
  S.ctx = ctx;
  S.user = ctx.user;
  S.profile = ctx.realProfile || ctx.profile;
  if (ctx.impersonating) { renderViewAs(); pageReady(); return; }
  [S.spot] = await Promise.all([findSpot().catch((e) => { console.warn('[fa-draft] roster', e); return null; }), loadMine()]);
  render();
  pageReady();
}

main().catch((err) => showPageError(err));
