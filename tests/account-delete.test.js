// Pure check of everything Delete account (functions/account-plan.js) removes.
import { describe, test as it } from 'node:test';
import assert from 'node:assert/strict';
import { deletionPlan } from '../functions/account-plan.js';

describe('deletionPlan', () => {
  const p = deletionPlan('u1', 'Test@Shop.com');
  it('removes their data trees and shop', () => {
    assert.deepEqual(p.trees, ['logbook/u1', 'homeprojects/u1', 'cutlist/u1', 'repclock/u1', 'shops/u1', 'expenses/u1']);
  });
  it('removes their own docs, emails and a waiting shop invite', () => {
    for (const d of ['users/u1', 'private/u1', 'seen/u1', 'upgradeInterest/u1', 'shopEmails/u1', 'maintEmails/u1', 'expenseBackups/u1', 'expenseBackupStatus/u1', 'notifyEmails/u1', 'briefs/u1', 'bbsMembers/u1', 'shopInvites/test@shop.com']) assert.ok(p.docs.includes(d));
  });
  it('clears their uploads', () => {
    assert.ok(p.storage.includes('homeprojects/u1/'));
    assert.ok(p.storage.includes('expenses/u1/'));
    assert.ok(p.storage.includes('bbs/files/u1/'));
  });
  it('only offers their free plan by lower-case email', () => {
    assert.equal(p.access, 'access/test@shop.com');
    assert.equal(deletionPlan('u2').access, '');
    assert.equal(deletionPlan('u2').docs.some((d) => d.startsWith('shopInvites/')), false);
  });
});
