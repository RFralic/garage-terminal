// account-plan.js: every place one account's data lives, for Delete account (account-delete.js).
// No Firebase imports, so tests/account-delete.test.js can check it without the functions deps.

/** Every Firestore path and Storage prefix that belongs to one account. */
export function deletionPlan(uid, email = '') {
  const e = String(email || '').toLowerCase();
  return {
    trees: [`logbook/${uid}`, `homeprojects/${uid}`, `cutlist/${uid}`, `repclock/${uid}`, `shops/${uid}`, `expenses/${uid}`],
    docs: [
      `users/${uid}`, `private/${uid}`,
      `briefs/${uid}`, `briefStatus/${uid}`, `seen/${uid}`, `upgradeInterest/${uid}`,
      `shopEmails/${uid}`, `shopEmailStatus/${uid}`, `shopEmailCodes/${uid}`,
      `maintEmails/${uid}`, `maintEmailStatus/${uid}`, `notifyEmails/${uid}`,
      `expenseBackups/${uid}`, `expenseBackupStatus/${uid}`,
      `bbsMembers/${uid}`, `bbsRequests/${uid}`, `bbsDenied/${uid}`, `bbsRemoved/${uid}`, `bbsKnocks/${uid}`,
      `bbsKeys/${uid}`, `bbsKeyBackups/${uid}`, `bbsReads/${uid}`, `bbsTyping/${uid}`,
      ...(e ? [`shopInvites/${e}`] : []),
    ],
    storage: [`homeprojects/${uid}/`, `expenses/${uid}/`, `bbs/files/${uid}/`, `bbs/posts/${uid}/`, `bbs/chat/${uid}/`, `bbs/dm/${uid}/`],
    access: e ? `access/${e}` : '',
  };
}
