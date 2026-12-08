// js/data/sim-career.js
// Backyard Aces Softball - Career Mode saves. One career per account.
//
//   simCareers/{uid}
//     { ...career (see newCareer in js/domain/sim-career.js),
//       (between careers, after a retire: just { playerId: null, hof: [...] })
//       gameJson: string | null   // the game in progress, as JSON (engine state has
//                                 // shapes Firestore won't store directly)
//       createdAt, updatedAt }

//
//   simCareerBoard/{uid}   the public summary for the leaderboard and Hall of Fame
//     { owner, active: boardEntry() | null, hof: [hofEntry()], updatedAt }

import { db, doc, getDoc, setDoc, deleteDoc, collection, getDocs, serverTimestamp } from '../core/firebase.js';

const ref = (uid) => doc(db, 'simCareers', uid);

/** The saved career, or null. */
export async function loadCareer(uid) {
  if (!uid) return null;
  const snap = await getDoc(ref(uid));
  if (!snap.exists()) return null;
  const { gameJson, createdAt, updatedAt, ...career } = snap.data();
  let game = null;
  try { game = gameJson ? JSON.parse(gameJson) : null; } catch { game = null; }
  return { ...career, game, createdAt: createdAt?.toDate ? createdAt.toDate() : null };
}

/** Save the whole career (overwrites). */
export async function saveCareer(uid, career) {
  const { game, createdAt, updatedAt, ...rest } = career;
  const plain = JSON.parse(JSON.stringify(rest));   // drops undefined, Sets, functions
  await setDoc(ref(uid), {
    ...plain,
    gameJson: game ? JSON.stringify(game) : null,
    createdAt: createdAt || serverTimestamp(),
    updatedAt: serverTimestamp()
  });
}

/** Write this account's leaderboard summary. */
export async function saveBoard(uid, { owner, active, hof }) {
  if (!uid) return;
  const plain = JSON.parse(JSON.stringify({ owner: owner || 'Member', active: active || null, hof: hof || [] }));
  await setDoc(doc(db, 'simCareerBoard', uid), { ...plain, updatedAt: serverTimestamp() });
}

/** Everyone's leaderboard summaries. */
export async function loadBoard() {
  const snap = await getDocs(collection(db, 'simCareerBoard'));
  return snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
}

/** Start over. */
export async function deleteCareer(uid) {
  await deleteDoc(ref(uid));
}
