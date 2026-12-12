// js/data/arcade.js
// Backyard Aces Arcade saves: the tournament in progress and the trophy count.
//
//   arcadeRuns/{uid}
//     { runJson: string | null,   // the run, as JSON (js/features/arcade/tournament.js; the
//                                 // bracket has shapes Firestore won't store directly)
//       titles: number,           // tournaments won
//       history: [{ seasonId, team, finish, record, at }],   // last 10 finished runs
//       updatedAt }
//
// Signed out, it's kept in this browser instead (localStorage acesArcade.run.v1).

import { db, doc, getDoc, setDoc, serverTimestamp } from '../core/firebase.js';

const LOCAL = 'acesArcade.run.v1';
const blank = () => ({ run: null, titles: 0, history: [] });

function readLocal() {
  try { return { ...blank(), ...(JSON.parse(localStorage.getItem(LOCAL)) || {}) }; } catch { return blank(); }
}

/** The saved run and trophies: { run, titles, history }. */
export async function loadArcade(uid) {
  if (!uid) return readLocal();
  const snap = await getDoc(doc(db, 'arcadeRuns', uid));
  if (!snap.exists()) return blank();
  const d = snap.data();
  let run = null;
  try { run = d.runJson ? JSON.parse(d.runJson) : null; } catch { run = null; }
  return { run, titles: d.titles || 0, history: d.history || [] };
}

/** Save it all (overwrites). */
export async function saveArcade(uid, { run, titles = 0, history = [] }) {
  const plain = { run: run || null, titles, history: history.slice(0, 10) };
  if (!uid) {
    try { localStorage.setItem(LOCAL, JSON.stringify(plain)); } catch { /* private mode */ }
    return;
  }
  await setDoc(doc(db, 'arcadeRuns', uid), {
    runJson: plain.run ? JSON.stringify(plain.run) : null,
    titles: plain.titles,
    history: JSON.parse(JSON.stringify(plain.history)),
    updatedAt: serverTimestamp()
  });
}
