// Sign-in links (functions/signin-check.js, signin-email.js). Pure logic, no emulator needed.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EMAIL, LIMITS, bump, returnUrl } from '../functions/signin-check.js';
import { renderSignInEmail } from '../functions/signin-email.js';

describe('sign-in links', () => {
  test('only send people back to our own pages, cleaned up', () => {
    assert.equal(returnUrl('https://garageterminal.com/shop?tab=jobs#x'), 'https://garageterminal.com/shop?tab=jobs');
    assert.equal(returnUrl('https://garageterminal.com/shop?apiKey=a&oobCode=b&mode=signIn&tab=jobs'), 'https://garageterminal.com/shop?tab=jobs');
    assert.equal(returnUrl('https://garage-terminal-15499--pr12-abc.web.app/join'), 'https://garage-terminal-15499--pr12-abc.web.app/join');
    assert.equal(returnUrl('https://evil.example.com/shop'), '');
    assert.equal(returnUrl('https://garageterminal.com.evil.com/'), '');
    assert.equal(returnUrl('http://garageterminal.com/shop'), '');
    assert.equal(returnUrl('not a url'), '');
  });
  test('addresses', () => {
    assert.ok(EMAIL.test('bob@bobsmower.com'));
    assert.ok(!EMAIL.test('bob'));
    assert.ok(!EMAIL.test('a b@c.com'));
  });
  test('at most 5 an hour per address', () => {
    let c; const t0 = Date.parse('2026-11-30T15:00:00Z');
    for (let i = 0; i < 5; i++) { const r = bump(c, t0 + i, LIMITS.email); assert.ok(r.ok); c = r.next; }
    assert.equal(bump(c, t0 + 10, LIMITS.email).ok, false);
    assert.ok(bump(c, t0 + LIMITS.email.windowMs, LIMITS.email).ok); // a new hour
  });
  test('the email', () => {
    const m = renderSignInEmail({ link: 'https://garageterminal.com/shop?oobCode=x&a=<b>', email: 'bob@bobsmower.com' });
    assert.equal(m.subject, 'Your Garage Terminal sign-in link');
    assert.match(m.html, /sign in as <b>bob@bobsmower\.com<\/b>/);
    assert.match(m.html, /oobCode=x&amp;a=&lt;b&gt;/);
    assert.match(m.text, /https:\/\/garageterminal\.com\/shop\?oobCode=x/);
  });
});
