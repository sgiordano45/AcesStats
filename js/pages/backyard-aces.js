// js/pages/backyard-aces.js
// backyard-aces.html: the Backyard Aces Softball landing page. One card for
// each of the three games, shown or hidden by the same page switches as the
// rest of the site (siteConfig, nav-config.js).

import { initPage, pageReady } from '../core/app.js';
import { loadPageVisibility, isPageVisible } from '../../nav-config.js';
import { escapeHtml as esc } from '../ui/format.js';
import { icon } from '../ui/icons.js';

const $ = (id) => document.getElementById(id);

// page: the nav-config page ID that switches it on or off.
const GAMES = [
  { page: 'sim', href: 'sim.html', title: 'Draft and Manage', icon: 'softball', badge: 'Manager',
    text: 'Draft nine real Aces against a computer manager, set the lineup, and manage seven innings at Senior Field, weather and ground rules included.',
    facts: ['Seven managers to beat', 'Real teams and Season mode', 'Your record and pennants'] },
  { page: 'sim-career', href: 'sim-career.html', title: 'Career Mode', icon: 'medal', badge: 'Career', signIn: true,
    text: 'Play your own Aces career: swing for your at-bats, train between games, and chase titles season after season.',
    facts: ['Summer, fall and offseason', 'Leaderboard and Hall of Fame'] },
  { page: 'sim-arcade', href: 'sim-arcade.html', title: 'Arcade', icon: 'gamepad', badge: 'New',
    text: 'Pick up the controller: pitch it, swing it, field it and run the bases yourself in an 8-bit game with this season\'s teams.',
    facts: ['Senior Field and Field of Dreams', 'Keyboard, gamepad or phone'] }
];

function card(g, user) {
  const needsSignIn = g.signIn && !user;
  return `<li><a class="aces-card gm-card is-featured" href="${esc(g.href)}">
    <span class="gm-card-top"><span class="gm-icon">${icon(g.icon)}</span><span class="aces-badge is-outline">${esc(g.badge)}</span></span>
    <h3>${esc(g.title)}</h3>
    <p>${esc(g.text)}</p>
    <span class="gm-facts">${g.facts.map((f) => `<span>${esc(f)}</span>`).join('')}</span>
    <span class="gm-go">${needsSignIn ? 'Sign in to play' : 'Play'}${icon('arrow-right')}</span>
  </a></li>`;
}

async function main() {
  const ctx = await initPage({ title: 'Backyard Aces Softball' });
  await loadPageVisibility().catch(() => {});
  const games = GAMES.filter((g) => isPageVisible(g.page) !== false);
  $('byaGames').innerHTML = games.length
    ? games.map((g) => card(g, ctx?.user)).join('')
    : '<li class="aces-card"><p class="aces-empty">No Backyard Aces games are open right now.</p></li>';
  pageReady();
}

main().catch((err) => { console.error('[backyard-aces]', err); pageReady(); });
