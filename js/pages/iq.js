// js/pages/iq.js
// iq-baserunning.html and iq-defense.html: Softball IQ, the situation
// simulators (Base Running IQ and Defense IQ). The page's <body data-iq-mode>
// says which. Everything else: js/features/iq/ (game.js runs the page).

import { initPage, pageReady } from '../core/app.js';
import { mountIq } from '../features/iq/game.js';
import { makeStore } from '../features/iq/store.js';

const mode = document.body.dataset.iqMode === 'def' ? 'def' : 'run';

async function main() {
  const ctx = await initPage({ title: mode === 'def' ? 'Defense IQ' : 'Base Running IQ' });
  const user = ctx?.user || null;
  mountIq({ root: document.getElementById('iqApp'), mode, user, store: makeStore(mode, user) });
  pageReady();
}

main().catch((err) => { console.error('[iq]', err); pageReady(); });
