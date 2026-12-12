// js/data/arcade.js
// Backyard Aces Arcade saves: the season and the tournament in progress, and the trophy count.
//
//   arcadeRuns/{uid}
//     { runJson: string | null,   // the run, as JSON (js/features/arcade/tournament.js; the
//                                 // bracket has shapes Firestore won't store directly)
//       seasonJson: string | null, // the season, as JSON (js/features/arcade/season.js)
//       titles: number,           // tournaments won
//       history: [{ seasonId, team, finish, record, at }],   // last 10 finished runs
//       updatedAt }
//
// Signed out, it's kept in this browser instead (localStorage acesArcade.run.v1).

import { db, doc, getDoc, setDoc, serverTimestamp } from '../core/firebase.js';

const LOCAL = 'acesArcade.run.v1';
const blank = () => ({ run: null, season: null, titles: 0, history: [] });

function readLocal() {
  try { return { ...blank(), ...(JSON.parse(localStorage.getItem(LOCAL)) || {}) }; } catch { return blank(); }
}

/** The saved run, season and trophies: { run, season, titles, history }. */
export async function loadArcade(uid) {
  if (!uid) return readLocal();
  const snap = await getDoc(doc(db, 'arcadeRuns', uid));
  if (!snap.exists()) return blank();
  const d = snap.data();
  const parse = (json) => { try { return json ? JSON.parse(json) : null; } catch { return null; } };
  return { run: parse(d.runJson), season: parse(d.seasonJson), titles: d.titles || 0, history: d.history || [] };
}

/** Save it all (overwrites). */
export async function saveArcade(uid, { run, season, titles = 0, history = [] }) {
  const plain = { run: run || null, season: season || null, titles, history: history.slice(0, 10) };
  if (!uid) {
    try { localStorage.setItem(LOCAL, JSON.stringify(plain)); } catch { /* private mode */ }
    return;
  }
  await setDoc(doc(db, 'arcadeRuns', uid), {
    runJson: plain.run ? JSON.stringify(plain.run) : null,
    seasonJson: plain.season ? JSON.stringify(plain.season) : null,
    titles: plain.titles,
    history: JSON.parse(JSON.stringify(plain.history)),
    updatedAt: serverTimestamp()
  });
}
