// The Expense Tracker installs as its own app (public/expenses.webmanifest). This shows the one-time
// "it's its own app now" pop-up and registers /apps/sw.js (scope /apps/) so phones offer Install.
import { installNote, installStepsHtml } from '../lib/install-note.js';

// Settings → Install on your phone
const inst = document.getElementById('instBody');
if (inst) inst.innerHTML = installStepsHtml('Expense Tracker', 'garageterminal.com/apps/expenses');

installNote({ key: 'expenses', app: 'Expense Tracker', url: 'garageterminal.com/apps/expenses', icon: '/img/expenses-192.png' });
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/apps/sw.js', { scope: '/apps/' }).catch(() => {}));
