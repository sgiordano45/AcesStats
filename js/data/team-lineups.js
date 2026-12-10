// js/data/team-lineups.js
// Lineup analysis for team.html (Lineups tab):
//
//   Batting-order splits  what each spot in the order produced, from the saved
//                         batting orders (lineups/{gameId}/batting/{team},
//                         roster-management.html) and the game-level stats
//                         (js/data/team-impact.js games[].lines). Signed-in only:
//                         lineups are not public.
//   Suggested order       a batting order for whoever is playing, from on-base
//                         and slugging (or batting average before 2026 Fall):
//                         the best three hitters in spots 1, 2 and 4 (the
//                         highest on-base of them leading off), the next two
//                         in 3 and 5, then everyone else best first. That is
//                         the order "The Book" (Tango, Lichtman, Dolphin) found
//                         scores the most runs; in a league where everyone
//                         bats, the gains are small, a few runs a season.
//
//   const orders = await loadBattingOrders(impact.games, 'Teal');   // Map(gameId -> [playerId])
//   const spots = spotSplits(impact.games, orders, idToKey);
//   const order = suggestOrder([{ key, name, obp, slg, ba, pa }]);

import { db, doc, getDoc } from '../core/firebase.js';
import { battingLine } from '../domain/stats.js';

export async function loadBattingOrders(games, team) {
  const out = new Map();
  await Promise.all(games.map(async (g) => {
    try {
      const snap = await getDoc(doc(db, 'lineups', g.id, 'batting', team));
      const order = snap.exists() ? (snap.data().order || []).filter(Boolean) : [];
      if (order.length) out.set(g.id, order);
    } catch (err) {
      if (err?.code !== 'permission-denied') console.warn(`[lineups] ${g.id}`, err);
    }
  }));
  return out;
}

const blank = () => ({ games: 0, atBats: 0, hits: 0, runs: 0, walks: 0, doubles: 0, triples: 0, homeRuns: 0, rbi: 0, who: new Map() });

/**
 * Production by spot in the order: [{ spot, games, atBats, hits, runs, walks, ..., who: Map(key -> games) }].
 * idToKey maps a lineup player ID (Auth UID or roster ID) to the stat ID used by games[].lines.
 * Only games with both a saved order and stats count; a listed player with no line that game is skipped.
 */
export function spotSplits(games, orders, idToKey) {
  const spots = [];
  let used = 0;
  for (const g of games) {
    const order = orders.get(g.id);
    if (!order) continue;
    let any = false;
    order.forEach((pid, i) => {
      const key = idToKey(pid);
      const line = key && g.lines.get(key);
      if (!line) return;
      any = true;
      const s = (spots[i] ||= blank());
      s.games++;
      for (const k of ['atBats', 'hits', 'runs', 'walks', 'doubles', 'triples', 'homeRuns', 'rbi']) s[k] += line[k];
      s.who.set(key, (s.who.get(key) || 0) + 1);
    });
    if (any) used++;
  }
  return { used, spots: spots.map((s, i) => (s ? { spot: i + 1, ...s, ...battingLine(s) } : null)).filter(Boolean) };
}

/**
 * players: [{ key, name, obp, slg | null, ba, pa }]. Returns them in batting
 * order, each with { spot, why }.
 */
export function suggestOrder(players) {
  const value = (p) => 0.6 * p.obp + 0.4 * (p.slg ?? p.ba);
  const ranked = [...players].sort((a, b) => value(b) - value(a) || b.pa - a.pa);
  if (ranked.length < 5) return ranked.map((p, i) => ({ ...p, spot: i + 1, why: 'Best hitters first' }));
  const top3 = ranked.slice(0, 3);
  const leadoff = [...top3].sort((a, b) => b.obp - a.obp)[0];
  const [second, fourth] = top3.filter((p) => p !== leadoff);
  const [third, fifth] = ranked.slice(3, 5);
  const rest = ranked.slice(5);
  const order = [
    { ...leadoff, why: 'Highest on-base of the top three: most trips to the plate' },
    { ...second, why: 'One of the three best hitters; bats often with men on' },
    { ...third, why: 'Fourth- or fifth-best hitter' },
    { ...fourth, why: 'One of the three best hitters; the most men on base' },
    { ...fifth, why: 'Fourth- or fifth-best hitter' },
    ...rest.map((p) => ({ ...p, why: 'Best of the rest first' }))
  ];
  return order.map((p, i) => ({ ...p, spot: i + 1 }));
}
