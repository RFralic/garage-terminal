// recipe-link.js: the callable behind the Pantry's "Import recipe → Link".
// The reading itself is in recipe-page.js (no Firebase there, so it's tested directly).

import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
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
