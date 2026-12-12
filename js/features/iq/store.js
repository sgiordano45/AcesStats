// js/features/iq/store.js
// Softball IQ: saving the daily score and the leaderboards.
//
// Firestore, one collection per game (the same shape as the daily puzzles):
//   acesIqRunGames/{uid}   Base Running IQ   acesIqDefGames/{uid}   Defense IQ
//     { displayName, gamesPlayed, totalScore, avgScore, bestScore, lastPuzzle,
//       lastScore, currentStreak, maxStreak, perfectGames, lastPlayedAt }
//   .../{uid}/dailyGames/{day}   { day, score, plays: [{ key, pts, label }], complete: true }
// day is the daily puzzles' shared day number (js/pages/games.js).

import { db, doc, getDoc, setDoc, getDocs, collection, serverTimestamp } from '../../core/firebase.js';

export const COLLECTIONS = { run: 'acesIqRunGames', def: 'acesIqDefGames' };

export function makeStore(mode, user) {
  const col = COLLECTIONS[mode];
  return {
    async loadDay(day) {
      if (!user) return null;
      const snap = await getDoc(doc(db, col, user.uid, 'dailyGames', String(day)));
      return snap.exists() ? snap.data() : null;
    },

    async saveDay(day, { score, plays }) {
      if (!user) return;
      const ref = doc(db, col, user.uid, 'dailyGames', String(day));
      const had = await getDoc(ref);
      if (had.exists() && had.data().complete) return;   // one score a day
      await setDoc(ref, { day, score, plays, complete: true, gameOver: true, completedAt: serverTimestamp() });
      const sref = doc(db, col, user.uid);
      const snap = await getDoc(sref);
      const s = snap.exists() ? snap.data() : {};
      const gamesPlayed = (s.gamesPlayed || 0) + 1;
      const totalScore = (s.totalScore || 0) + score;
      const currentStreak = s.lastPuzzle === day - 1 ? (s.currentStreak || 0) + 1 : 1;
      await setDoc(sref, {
        displayName: user.displayName || 'Anonymous',
        gamesPlayed,
        totalScore,
        avgScore: Math.round(totalScore / gamesPlayed),
        bestScore: Math.max(s.bestScore || 0, score),
        lastPuzzle: day,
        lastScore: score,
        currentStreak,
        maxStreak: Math.max(s.maxStreak || 0, currentStreak),
        perfectGames: (s.perfectGames || 0) + (score >= 1000 ? 1 : 0),
        lastPlayedAt: serverTimestamp()
      }, { merge: true });
    },

    async boards(day) {
      const snap = await getDocs(collection(db, col));
      const rows = snap.docs.map((d) => ({ uid: d.id, ...d.data() })).filter((v) => v.displayName && v.gamesPlayed > 0);
      const top = (list, n) => list.slice(0, n);
      return {
        today: top(rows.filter((r) => r.lastPuzzle === day).map((r) => ({ uid: r.uid, name: r.displayName, score: r.lastScore }))
          .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)), 10),
        best: top(rows.map((r) => ({ uid: r.uid, name: r.displayName, score: r.bestScore || 0 }))
          .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)), 5),
        avg: top(rows.filter((r) => r.gamesPlayed >= 3).map((r) => ({ uid: r.uid, name: r.displayName, score: r.avgScore || 0 }))
          .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)), 5)
      };
    }
  };
}
