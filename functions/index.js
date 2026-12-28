// Cloud Functions for Garage Terminal.
//
//   onPostCreated / onPostDeleted: keep the forum counters up to date (below)
//   moderate: every sysop moderation action, always logged (see moderate.js)
//   bbs, bbsKnock, bbsRequestEmail, bbsWelcomeEmail: the BBS (see bbs.js)
//   bbsPostCreated, bbsPostDeleted, bbsThreadDeleted, bbsFileDeleted, bbsChatDeleted, bbsDmDeleted: BBS clean-up (bbs-content.js)
//   bbsChatCleanup: every night, Shop Talk messages older than 7 days are deleted (bbs.js)
//   modStats: /mod → Stats, usage totals for the sysop (stats.js)
//   modAccounts: /mod → Accounts, every account's details for the sysop (stats.js)
//   modDeleteAccount: /mod → Accounts → Delete account, removes an account completely (account-delete.js)
//   alexa, alexaToken, alexaLinkCode: the Garage Terminal Alexa skill and its account linking (alexa.js)
//   expenseReceipts: Expense Tracker receipts as a .zip, or one receipt, for the signed-in member (receipts-zip.js)
//
// These run on Google's servers (not in the browser) with full access, so they
// can update numbers that members are never allowed to touch directly:
//   - thread.replyCount and thread.lastReplyAt
//   - user.postCount
//
// They react to posts being created or deleted under threads/{threadId}/posts.
// The opening post of a thread has the id "op" and isn't counted as a reply.
//
// Note: Google may (rarely) run a trigger twice for the same event, so a count
// can drift by one. That's acceptable for a forum; the sysop can't see a
// difference that matters, and nothing security-related depends on the counts.

import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { onDocumentCreated, onDocumentDeleted } from 'firebase-functions/v2/firestore';
import { defineSecret } from 'firebase-functions/params';
import { onCall, onRequest } from 'firebase-functions/v2/https';
import { setGlobalOptions, logger } from 'firebase-functions/v2';
import { moderateHandler } from './moderate.js';
import { deleteAccountHandler } from './account-delete.js';
import { bbsHandler, knockHandler, requestEmail, welcomeEmail, cleanupChat } from './bbs.js';
import { postCreated, postDeleted, threadDeleted, fileDeleted, chatDeleted, dmDeleted } from './bbs-content.js';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { accountsHandler, statsHandler } from './stats.js';
import { signInLinkHandler } from './signin.js';
import { alexaHttp, alexaLinkCodeCall, alexaTokenHttp } from './alexa.js';
import { receiptsHttp } from './receipts-zip.js';
import { recipeLinkCall, recipeOcrCall } from './recipe-link.js';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';

initializeApp();
const db = getFirestore();

// Same region as the Firestore database; keep instances tiny and capped.
setGlobalOptions({ region: 'us-east1', memory: '256MiB', maxInstances: 5 });

const POST_PATH = 'threads/{threadId}/posts/{postId}';

/** Update a doc, ignoring "not found" (e.g. the thread or user was deleted). */
async function updateIfExists(ref, data) {
  try {
    await ref.update(data);
  } catch (err) {
    if (err.code === 5 /* NOT_FOUND */) return;
    throw err;
  }
}

export const onPostCreated = onDocumentCreated(POST_PATH, async (event) => {
  const post = event.data?.data();
  if (!post) return;
  const { threadId, postId } = event.params;

  await updateIfExists(db.doc(`users/${post.authorUid}`), { postCount: FieldValue.increment(1) });

  if (postId !== 'op') {
    await updateIfExists(db.doc(`threads/${threadId}`), {
      replyCount: FieldValue.increment(1),
      lastReplyAt: post.createdAt ?? FieldValue.serverTimestamp(),
    });
  }
  logger.info('post created', { threadId, postId });
});

export const onPostDeleted = onDocumentDeleted(POST_PATH, async (event) => {
  const post = event.data?.data();
  if (!post) return;
  const { threadId, postId } = event.params;

  await updateIfExists(db.doc(`users/${post.authorUid}`), { postCount: FieldValue.increment(-1) });

  if (postId !== 'op') {
    // lastReplyAt is left alone: it means "last activity", which still happened.
    await updateIfExists(db.doc(`threads/${threadId}`), { replyCount: FieldValue.increment(-1) });
  }
  logger.info('post deleted', { threadId, postId });
});

// ---------- moderation ---------------------------------------------------------
// Called from the page by the sysop. Checks the caller is sysop itself, so it's
// safe for it to be reachable from the internet (that's how pages call it).
export const moderate = onCall({ maxInstances: 3 }, moderateHandler);

// ---------- the BBS ------------------------------------------------------------------
// Secrets live in Google Cloud Secret Manager (see README.md, "BBS"), never in the repo:
//   RESEND_API_KEY  sends the BBS emails (same Resend account as the Morning Brief)
//   BBS_PASSCODE    the 6-digit passcode, used only when the sysop switches it on
const RESEND_API_KEY = defineSecret('RESEND_API_KEY');
const BBS_PASSCODE = defineSecret('BBS_PASSCODE');

export const bbs = onCall({ maxInstances: 3 }, bbsHandler);
export const bbsKnock = onCall({ maxInstances: 3, secrets: [BBS_PASSCODE] }, (request) => knockHandler(request, BBS_PASSCODE.value()));
export const bbsRequestEmail = onDocumentCreated({ document: 'bbsRequests/{uid}', secrets: [RESEND_API_KEY] },
  (event) => requestEmail(event, RESEND_API_KEY.value()));
export const bbsWelcomeEmail = onDocumentCreated({ document: 'bbsMembers/{uid}', secrets: [RESEND_API_KEY] },
  (event) => welcomeEmail(event, RESEND_API_KEY.value()));

export const bbsPostCreated = onDocumentCreated('bbsThreads/{threadId}/posts/{postId}', postCreated);
export const bbsPostDeleted = onDocumentDeleted('bbsThreads/{threadId}/posts/{postId}', postDeleted);
export const bbsThreadDeleted = onDocumentDeleted('bbsThreads/{threadId}', threadDeleted);
export const bbsFileDeleted = onDocumentDeleted('bbsFiles/{fileId}', fileDeleted);
export const bbsChatDeleted = onDocumentDeleted('bbsChat/{msgId}', chatDeleted);
export const bbsDmDeleted = onDocumentDeleted('bbsDms/{convId}/messages/{msgId}', dmDeleted);
// Every day at 3:30 a.m. Eastern. (Needs the Cloud Scheduler API, which the deploy turns on.)
// If a night's run fails, Cloud Scheduler tries once more.
export const bbsChatCleanup = onSchedule({ schedule: 'every day 03:30', timeZone: 'America/New_York', retryCount: 1 }, () => cleanupChat());

// ---------- /mod → Stats ------------------------------------------------------------
// Usage totals for the sysop (accounts, active, installed, home vs shop, landing views).
// Checks the caller is the sysop itself.
export const modStats = onCall({ maxInstances: 2, memory: '512MiB', timeoutSeconds: 60 }, statsHandler);

// ---------- /mod → Accounts -----------------------------------------------------------
// Every account's details (never their data) for the sysop. Checks the caller is the sysop.
export const modAccounts = onCall({ maxInstances: 2, memory: '512MiB', timeoutSeconds: 60 }, accountsHandler);

// ---------- /mod → Accounts → Delete account ---------------------------------------------
// Removes an account and everything stored for it, so that email signs in as a brand-new user.
// Sysop only; refuses sysop accounts; the sysop must type the person's email to confirm.
export const modDeleteAccount = onCall({ maxInstances: 1, memory: '512MiB', timeoutSeconds: 300 }, deleteAccountHandler);

// ---------- sign-in links ---------------------------------------------------------------
// Emails a Garage Terminal sign-in link from noreply@garageterminal.com (signin.js); the site's
// sign-in window calls it. Anyone may call it (they're signing in), so it limits how often.
export const signInLink = onCall({ maxInstances: 5, secrets: [RESEND_API_KEY] },
  (request) => signInLinkHandler(request, RESEND_API_KEY.value()));

// The Garage Terminal Alexa skill (alexa.js). The two web addresses are public on
// purpose: Amazon calls them. `alexa` only answers requests signed by Amazon for
// our skill; `alexaToken` only answers with the client secret set on /alexa-setup.
export const alexa = onRequest({ invoker: 'public', maxInstances: 3, timeoutSeconds: 10 }, alexaHttp);
export const alexaToken = onRequest({ invoker: 'public', maxInstances: 2, timeoutSeconds: 10 }, alexaTokenHttp);
export const alexaLinkCode = onCall({ maxInstances: 2 }, alexaLinkCodeCall);

// Pantry → Recipes → Import from a link: reads the page's schema.org recipe card
// (recipe-link.js). Signed-in only, public sites only, 10 s and 3 MB at most.
export const recipeLink = onCall({ maxInstances: 3, timeoutSeconds: 20 }, (request) => recipeLinkCall(request));

// Pantry → Recipes → Import from a photo: Cloud Vision reads the card (recipe-ocr.js).
// Needs the Cloud Vision API turned on for the project (free for 1,000 photos a month).
// Owner/members of the pantry only, 30 photos per person per day.
export const recipeOcr = onCall({ maxInstances: 2, memory: '512MiB', timeoutSeconds: 60 }, recipeOcrCall);

// Expense Tracker → Export → Download receipts (.zip), and the receipt viewer's Download. Public at
// the network level so the browser can reach it; it checks the member's ID token itself and only
// reads expenses/{their uid}/receipts/. Streams the zip, so up to 9 minutes for a big year.
export const expenseReceipts = onRequest({ invoker: 'public', maxInstances: 3, memory: '512MiB', timeoutSeconds: 540 },
  receiptsHttp({ auth: getAuth, bucket: () => getStorage().bucket(), logger }));
