// functions/fa-draft.js
// Emails the board when a player asks to enter the FA draft (fa-draft.html).
//
//   onFaDraftRequest   faDraftRequests/{id} onCreate
//
// Recipients: every users doc with userRole or role 'league-staff' / 'admin',
// or isAdmin / isLeagueStaff true, that has an email (the board are the
// league staff). One email with all of them on To, reply-to set to the player
// so a reply goes straight to him. The outcome is written back to the request
// as notified { at, count, error }, which League staff > FA requests shows.
//
// Deploy: firebase deploy --only functions:onFaDraftRequest

const functions = require('firebase-functions');
const admin = require('firebase-admin');

const db = () => admin.firestore();
const SITE = 'https://acessoftballreference.com';
const FROM = 'Mountainside Aces <noreply@acessoftballreference.com>';
const ROLES = ['league-staff', 'admin'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));

function seasonText(id) {
  const m = /^(\d{4})-(\w+)$/.exec(String(id || ''));
  return m ? `${cap(m[2])} ${m[1]}` : '';
}

async function boardEmails() {
  const users = db().collection('users');
  const snaps = await Promise.all([
    users.where('userRole', 'in', ROLES).get(),
    users.where('role', 'in', ROLES).get(),
    users.where('isAdmin', '==', true).get(),
    users.where('isLeagueStaff', '==', true).get()
  ]);
  const out = new Set();
  snaps.forEach((s) => s.forEach((d) => {
    const e = String(d.data().email || '').trim().toLowerCase();
    if (isEmail(e)) out.add(e);
  }));
  return [...out];
}

function compose(r, when) {
  const name = r.playerName || 'A player';
  const team = cap(r.team);
  const season = seasonText(r.rosterSeasonId);
  const link = `${SITE}/admin/league-staff.html?tab=fa`;
  const subject = `FA draft request: ${name}${team ? ` (${team})` : ''}`;
  const rows = [
    ['Player', name],
    ['Team', team ? `${team}${season ? ` (${season} roster)` : ''}` : ''],
    ['Email', r.email || ''],
    ['Sent', when]
  ].filter(([, v]) => v);
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;color:#1f2937">
  <h2 style="margin:0 0 4px;color:#2d5016">FA draft request</h2>
  <p style="margin:0 0 16px;color:#4b5563">${esc(name)} has asked the board to enter him in the FA draft.</p>
  <table style="border-collapse:collapse;margin-bottom:16px">${rows.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#6b7280">${esc(k)}</td><td style="padding:4px 0;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>
  <p style="margin:0 0 4px;color:#6b7280">Reason</p>
  <p style="margin:0 0 20px;padding:12px;background:#f3f4f6;border-radius:8px;white-space:pre-wrap">${r.reason ? esc(r.reason) : '<em>None given</em>'}</p>
  <p style="margin:0 0 20px"><a href="${link}" style="display:inline-block;padding:10px 16px;background:#2d5016;color:#fff;border-radius:6px;text-decoration:none;font-weight:600">Review in League staff</a></p>
  <p style="margin:0;color:#9ca3af;font-size:12px">Reply to this email to reach ${esc(name)} directly. His captain has not been told.</p>
</div>`;
  const text = [
    `${name} has asked the board to enter him in the FA draft.`, '',
    ...rows.map(([k, v]) => `${k}: ${v}`), '',
    `Reason: ${r.reason || '(none given)'}`, '',
    `Review: ${link}`,
    `Reply to this email to reach ${name} directly. His captain has not been told.`
  ].join('\n');
  return { subject, html, text };
}

exports.onFaDraftRequest = functions
  .runWith({ secrets: ['RESEND_API_KEY'] })
  .firestore.document('faDraftRequests/{requestId}')
  .onCreate(async (snap) => {
    const r = snap.data() || {};
    const mark = (notified) => snap.ref.update({ notified: { at: admin.firestore.FieldValue.serverTimestamp(), ...notified } })
      .catch((e) => console.error('[fa-draft] mark', e));

    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) { await mark({ count: 0, error: 'RESEND_API_KEY not set' }); return null; }

    try {
      const to = await boardEmails();
      if (!to.length) { await mark({ count: 0, error: 'No league staff or admin emails found' }); return null; }
      const sent = r.submittedAt?.toDate ? r.submittedAt.toDate() : snap.createTime.toDate();
      const when = sent.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
      const { subject, html, text } = compose(r, when);
      const body = { from: FROM, to, subject, html, text };
      if (isEmail(r.email)) body.reply_to = r.email;
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
      await mark({ count: to.length, error: null });
      console.log(`[fa-draft] ${snap.id}: emailed ${to.length}`);
    } catch (err) {
      console.error('[fa-draft]', snap.id, err);
      await mark({ count: 0, error: String(err.message || err).slice(0, 300) });
    }
    return null;
  });
