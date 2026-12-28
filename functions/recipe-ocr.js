// recipe-ocr.js: reads the text off a photo of a recipe card or cookbook page, for the
// Pantry's "Import recipe → Photo". Google Cloud Vision's document text recognition
// does the reading (it handles handwriting too). The page then shows the text to fix
// up and splits it into ingredients and steps, the same as pasted text.
//
// No Firebase in this file (recipe-link.js wraps it as the recipeOcr callable), so
// tests/pantry.recipes.test.js runs it with a fake Vision and a fake store.
//
// Who can use it: signed in, and owner or member of the pantry named in the request
// (Vision costs money past its free 1,000 a month, so it's not open to everyone).
// At most DAILY_LIMIT photos per person per day. Photos are not stored anywhere.

import { RecipeError } from './recipe-page.js';

export const MAX_PHOTOS = 3;
export const MAX_BYTES = 4 * 1024 * 1024; // per photo, after the phone shrinks it
export const DAILY_LIMIT = 30;

/** Base64 → bytes, or throws. JPEG, PNG and WebP only. */
export function checkPhoto(b64) {
  if (typeof b64 !== 'string' || !b64 || b64.length > Math.ceil(MAX_BYTES / 3) * 4 + 4) {
    throw new RecipeError('invalid-argument', 'That photo is too big. Try again; the app shrinks photos before sending.');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new RecipeError('invalid-argument', 'That photo didn’t come through. Try again.');
  const buf = Buffer.from(b64, 'base64');
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const png = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const webp = buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  if (!jpeg && !png && !webp) throw new RecipeError('invalid-argument', 'Only photos (JPEG, PNG or WebP) can be read.');
  return buf;
}

/** Vision's answer → plain text with line breaks, photos separated by a blank line. */
export function textFromVision(json) {
  const out = [];
  for (const r of (json && json.responses) || []) {
    if (r.error && r.error.message) throw new RecipeError('unavailable', 'Couldn’t read that photo. Try a clearer, closer one.');
    const t = (r.fullTextAnnotation && r.fullTextAnnotation.text) || (r.textAnnotations && r.textAnnotations[0] && r.textAnnotations[0].description) || '';
    if (t.trim()) out.push(t.replace(/\r/g, '').trim());
  }
  return out.join('\n\n').slice(0, 20000);
}

/** The request body for Vision's images:annotate. */
export function visionRequest(photos) {
  return {
    requests: photos.map((content) => ({
      image: { content },
      features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
      imageContext: { languageHints: ['en'] },
    })),
  };
}

/** Calls Vision. `getToken` gives a Google access token; `fetchImpl` is fetch. */
export async function callVision(photos, { getToken, fetchImpl = fetch }) {
  const token = await getToken();
  const res = await fetchImpl('https://vision.googleapis.com/v1/images:annotate', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(visionRequest(photos)),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String((json.error && json.error.message) || '');
    if (res.status === 403 && /has not been used|is disabled|SERVICE_DISABLED|billing/i.test(msg + JSON.stringify(json.error || {}))) {
      throw new RecipeError('failed-precondition', 'Text recognition isn’t turned on for Garage Terminal yet. Ask the sysop to enable the Cloud Vision API.');
    }
    throw new RecipeError('unavailable', 'The text reader isn’t answering. Try again in a minute, or type the recipe in.');
  }
  return textFromVision(json);
}

/**
 * The handler. request: { auth, data: { pantryId, photos: [base64] } }.
 * store: { role(pantryId, uid) → 'owner'|'member'|'viewer'|undefined,
 *          bump(uid, day, limit) → true if under the limit (and counts this one) }
 * vision(photos) → text.  Returns { text }.
 */
export async function recipeOcrHandler(request, { store, vision, today }) {
  const uid = request.auth && request.auth.uid;
  if (!uid) throw new RecipeError('unauthenticated', 'Sign in first.');
  const data = request.data || {};
  const pid = String(data.pantryId || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) throw new RecipeError('invalid-argument', 'Which pantry is this for?');
  const role = await store.role(pid, uid);
  if (!['owner', 'member'].includes(role)) throw new RecipeError('permission-denied', 'Only the pantry’s owner and members can import recipes.');
  const photos = Array.isArray(data.photos) ? data.photos : [];
  if (!photos.length) throw new RecipeError('invalid-argument', 'Add a photo first.');
  if (photos.length > MAX_PHOTOS) throw new RecipeError('invalid-argument', `Up to ${MAX_PHOTOS} photos at a time.`);
  photos.forEach(checkPhoto);
  for (let i = 0; i < photos.length; i++) {
    if (!(await store.bump(uid, today, DAILY_LIMIT))) {
      throw new RecipeError('resource-exhausted', `That’s ${DAILY_LIMIT} photos today. Try again tomorrow, or type the recipe in.`);
    }
  }
  const text = await vision(photos);
  if (!text.trim()) throw new RecipeError('not-found', 'No writing found in that photo. Try a closer one with good light.');
  return { text };
}
