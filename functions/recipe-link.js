// recipe-link.js: the callables behind the Pantry's "Import recipe": recipeLink (Link)
// and recipeOcr (Photo).
// The reading itself is in recipe-page.js (no Firebase there, so it's tested directly).

import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { applicationDefault } from 'firebase-admin/app';
import { recipeOcrHandler, callVision } from './recipe-ocr.js';
import { RecipeError, fetchPage, findRecipe, ldBlocks, recipeFromJsonLd } from './recipe-page.js';

/** onCall: { url } → the recipe, or an error the page can show. */
export async function recipeLinkCall(request, fetchImpl = fetch) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const url = request.data && request.data.url;
  let page;
  try {
    page = await fetchPage(url, fetchImpl);
  } catch (err) {
    if (err instanceof RecipeError) throw new HttpsError(err.code, err.message);
    throw err;
  }
  const r = findRecipe(ldBlocks(page.html));
  if (!r) throw new HttpsError('not-found', 'No recipe card found on that page. Try pasting the recipe text instead.');
  const out = recipeFromJsonLd(r, page.url);
  if (!out.ingredients.length) throw new HttpsError('not-found', 'That page’s recipe has no ingredient list. Try pasting the text instead.');
  logger.info('Recipe link read', { host: new URL(page.url).hostname, ingredients: out.ingredients.length });
  return out;
}

// ---------- Import recipe → Photo (recipe-ocr.js) -------------------------------------


const nyDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

function ocrStore() {
  const db = getFirestore();
  return {
    async role(pid, uid) {
      const s = await db.doc(`pantries/${pid}`).get();
      return s.exists ? (s.get('members') || {})[uid] : undefined;
    },
    // recipeOcrUse/{uid}: { day, count }. Only this function touches it (rules deny everyone).
    bump(uid, day, limit) {
      const ref = db.doc(`recipeOcrUse/${uid}`);
      return db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        const count = s.exists && s.get('day') === day ? Number(s.get('count')) || 0 : 0;
        if (count >= limit) return false;
        tx.set(ref, { day, count: count + 1, at: FieldValue.serverTimestamp() });
        return true;
      });
    },
  };
}

/** onCall: { pantryId, photos: [base64 JPEG] } → { text }. */
export async function recipeOcrCall(request) {
  const cred = applicationDefault();
  try {
    const out = await recipeOcrHandler(request, {
      store: ocrStore(),
      vision: (photos) => callVision(photos, { getToken: async () => (await cred.getAccessToken()).access_token }),
      today: nyDay(),
    });
    logger.info('Recipe photo read', { photos: request.data.photos.length, chars: out.text.length });
    return out;
  } catch (err) {
    if (err instanceof RecipeError) throw new HttpsError(err.code, err.message);
    throw err;
  }
}
