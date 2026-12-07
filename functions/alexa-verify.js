// alexa-verify.js: proves a request to the `alexa` function really came from
// Amazon's Alexa service, for our skill, just now. Amazon requires this for any
// skill hosted on its own web address, and it's what keeps anyone else from
// calling the endpoint. The checks are Amazon's own list:
//   developer.amazon.com/docs/alexa/custom-skills/host-a-custom-skill-as-a-web-service.html
//
//   1. SignatureCertChainUrl is https://s3.amazonaws.com/echo.api/… (port 443 if any)
//   2. that certificate chain: valid dates, the first one is for echo-api.amazon.com,
//      each one signed by the next, ending at a root this server already trusts
//   3. Signature-256: the request body, signed (SHA-256 with RSA) by that certificate
//   4. the request's timestamp is within 150 seconds of now
//   5. (in alexa-skill.js) the skill id in the request is ours
//
// No Firebase here, so the tests can run it with their own certificates.

import { X509Certificate, createVerify } from 'node:crypto';
import { rootCertificates } from 'node:tls';

export const MAX_AGE_MS = 150 * 1000;

/** Amazon's rule for where the certificate chain may live. Returns the cleaned URL or ''. */
export function certChainUrlOk(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return ''; }
  if (u.protocol.toLowerCase() !== 'https:') return '';
  if (u.hostname.toLowerCase() !== 's3.amazonaws.com') return '';
  if (u.port && u.port !== '443') return '';
  // URL() has already resolved "/../" in the path, which is what Amazon asks for.
  if (!u.pathname.startsWith('/echo.api/')) return '';
  return u.href;
}

/** Splits a PEM bundle into certificates, first (the leaf) first. */
export function parseChain(pem) {
  const blocks = String(pem || '').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
  return blocks.map((b) => new X509Certificate(b));
}

const trustedRoots = () => rootCertificates.map((pem) => new X509Certificate(pem));

/**
 * The chain is good: dates valid now, the leaf names echo-api.amazon.com, each
 * certificate signed by the next, and the last one signed by (or is) a trusted root.
 */
export function chainOk(certs, nowMs, roots = trustedRoots(), host = 'echo-api.amazon.com') {
  if (!certs.length) return false;
  const now = new Date(nowMs);
  for (const c of certs) {
    if (new Date(c.validFrom) > now || new Date(c.validTo) < now) return false;
  }
  const san = String(certs[0].subjectAltName || '').split(/,\s*/);
  if (!san.includes(`DNS:${host}`)) return false;
  for (let i = 0; i < certs.length - 1; i++) {
    if (!certs[i].checkIssued(certs[i + 1]) || !certs[i].verify(certs[i + 1].publicKey)) return false;
  }
  const last = certs[certs.length - 1];
  return roots.some((r) => r.fingerprint256 === last.fingerprint256
    || (last.checkIssued(r) && last.verify(r.publicKey) && new Date(r.validTo) >= now));
}

/** The body was signed with the leaf certificate's key. */
export function signatureOk(rawBody, signatureB64, leaf) {
  if (!signatureB64 || !leaf) return false;
  try {
    const v = createVerify('RSA-SHA256');
    v.update(rawBody);
    return v.verify(leaf.publicKey, Buffer.from(String(signatureB64), 'base64'));
  } catch {
    return false;
  }
}

/** The request's own timestamp is recent. */
export function timestampOk(body, nowMs) {
  const t = Date.parse(body && body.request && body.request.timestamp);
  return Number.isFinite(t) && Math.abs(nowMs - t) <= MAX_AGE_MS;
}

const chainCache = new Map(); // url -> { certs, at }

/**
 * Checks headers + raw body. `fetchText(url)` downloads the chain (cached for an
 * hour). Returns { ok: true, body } or { ok: false, why }.
 */
export async function verifyAlexaRequest({ headers, rawBody, nowMs = Date.now(), fetchText, roots }) {
  const h = (k) => headers[k] ?? headers[k.toLowerCase()];
  const url = certChainUrlOk(h('SignatureCertChainUrl'));
  if (!url) return { ok: false, why: 'cert url' };
  let entry = chainCache.get(url);
  if (!entry || nowMs - entry.at > 3600 * 1000) {
    let pem;
    try { pem = await fetchText(url); } catch { return { ok: false, why: 'cert fetch' }; }
    try { entry = { certs: parseChain(pem), at: nowMs }; } catch { return { ok: false, why: 'cert parse' }; }
    chainCache.set(url, entry);
  }
  if (!chainOk(entry.certs, nowMs, roots)) return { ok: false, why: 'cert chain' };
  if (!signatureOk(rawBody, h('Signature-256'), entry.certs[0])) return { ok: false, why: 'signature' };
  let body;
  try { body = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)); } catch { return { ok: false, why: 'body' }; }
  if (!timestampOk(body, nowMs)) return { ok: false, why: 'timestamp' };
  return { ok: true, body };
}

/** For tests: forget downloaded chains. */
export function _clearChainCache() { chainCache.clear(); }
