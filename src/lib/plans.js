// plans.js: Garage Terminal's plans and memberships, in one place.
//
// Public plans (landing page, marketing): Home Garage (free), Home Garage Plus, Pro Shop,
// Pro + Employees. Two memberships the sysop gives in /mod → Access and never advertises:
//   founding  Founding shop: the same access as Pro + Employees
//   tester    Tester: the same access as Home Garage Plus
// access/{email}.plan holds one of the keys below. When the paywall is built, it should use
// accessOf(plan) to know what a membership unlocks.

export const PLANS = {
  homePlus: { name: 'Home Garage Plus', access: 'homePlus' },
  pro: { name: 'Pro Shop', access: 'pro' },
  proEmployees: { name: 'Pro + Employees', access: 'proEmployees' },
  founding: { name: 'Founding shop', access: 'proEmployees', special: true },
  tester: { name: 'Tester', access: 'homePlus', special: true },
};
export const ACCESS_NAMES = { home: 'Home Garage', homePlus: 'Home Garage Plus', pro: 'Pro Shop', proEmployees: 'Pro + Employees' };
/** What a plan key unlocks ('homePlus' | 'pro' | 'proEmployees'), or '' for an unknown key. */
export const accessOf = (plan) => (PLANS[plan] ? PLANS[plan].access : '');
/** True when a grant (access/{email} data) is in force on day key `today` (YYYY-MM-DD). */
export const grantActive = (g, today) => !!g && !!PLANS[g.plan] && (!g.until || g.until >= today);
