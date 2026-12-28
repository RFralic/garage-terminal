// updates.js: Pantry's "What's new" notes. The newest goes first. Pantry shows the newest one as a
// pop-up the first time someone opens Pantry after it's added (once per phone), and Household →
// What's new lists them all. To announce an update, add an entry at the top with a new id.
// Optional: intro (a line above the points) and action { label, tab } (a button that opens that tab).

export const UPDATES = [
  {
    id: '2026-12-28-recipes',
    date: '2026-12-28',
    title: 'New: Recipes tab',
    intro: 'Pantry can now tell you what you can make with what you have.',
    points: [
      'Tap Recipes at the bottom. Import a recipe from a link, a photo of a recipe card (handwriting works), or by pasting it in.',
      'Each ingredient is matched to something in the pantry. Fix a match once and it\'s remembered.',
      'Recipes you have everything for are listed first, then ones missing a thing or two.',
      'Add what\'s missing to the shopping list in one tap.',
      'We cooked it takes the eggs, cans and tubs it used out of the pantry, with Undo.',
    ],
    action: { label: 'Open Recipes', tab: 'recipes' },
  },
  {
    id: '2026-12-22-stores',
    date: '2026-12-22',
    title: 'Shopping list by store',
    points: [
      'Items have a new "Where to buy" line (Aldi, Costco…).',
      'Once an item says where it\'s bought, the shopping list splits up by store.',
      'Filter the list to one store, or All. Things you add by hand can have a store too.',
      'Copy list copies just the store you\'re looking at, with a heading per store.',
    ],
  },
  {
    id: '2026-12-18-app',
    date: '2026-12-18',
    title: 'Pantry is its own app',
    points: [
      'Install Pantry on your home screen (Household → Install Pantry on your phone).',
      'A cleaner look: the website menu is gone and the title is bigger.',
      'Sign out, password and help are under Household → Account.',
    ],
  },
  {
    id: '2026-12-17-labels',
    date: '2026-12-17',
    title: 'Directions labels',
    points: ['On the Directions label you can turn the batch number and made date on or off.'],
  },
];

const SEEN = 'gt-pantry-update-seen';

/** The newest update if this phone hasn't seen it yet, else null. Doesn't mark it seen. */
export function unseenUpdate(storage = globalThis.localStorage) {
  const top = UPDATES[0];
  try { return top && storage.getItem(SEEN) !== top.id ? top : null; } catch { return null; }
}

export function markUpdatesSeen(storage = globalThis.localStorage) {
  try { storage.setItem(SEEN, UPDATES[0].id); } catch { /* private mode */ }
}

/** "Dec 22, 2026" */
export const updateDate = (iso) => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${d}, ${y}`;
};
