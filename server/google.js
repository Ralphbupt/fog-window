// "Sign in with Google": the browser hands us the ID token Google issued; we check its signature against
// Google's published keys and that it was issued for our client id. Nothing else from Google is called.
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

let keys = null; // { byKid: Map<kid, KeyObject>, until: ms }

async function googleKeys(now, fetchImpl) {
  if (keys && now < keys.until) return keys.byKid;
  const r = await fetchImpl(CERTS_URL);
  if (!r.ok) throw new Error(`google certs ${r.status}`);
  const { keys: jwks } = await r.json();
  const byKid = new Map();
  for (const k of jwks) byKid.set(k.kid, createPublicKey({ key: k, format: 'jwk' }));
  // Google rotates keys about daily; honour its cache header, else keep them an hour.
  const m = /max-age=(\d+)/.exec(r.headers.get('cache-control') || '');
  keys = { byKid, until: now + (m ? Number(m[1]) * 1000 : 3600e3) };
  return byKid;
}

const b64 = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// Resolves to { sub, email, emailVerified, name, givenName, picture } or throws with a short reason.
export async function verifyGoogleIdToken(token, clientId, { now = Date.now(), fetchImpl = fetch } = {}) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('malformed');
  const header = JSON.parse(b64(parts[0]).toString());
  const payload = JSON.parse(b64(parts[1]).toString());
  if (header.alg !== 'RS256') throw new Error('alg');
  let byKid = await googleKeys(now, fetchImpl);
  if (!byKid.has(header.kid)) { keys = null; byKid = await googleKeys(now, fetchImpl); } // a key we haven't seen: refresh once
  const key = byKid.get(header.kid);
  if (!key) throw new Error('unknown key');
  if (!cryptoVerify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), key, b64(parts[2]))) throw new Error('signature');
  if (!ISSUERS.has(payload.iss)) throw new Error('issuer');
  if (payload.aud !== clientId) throw new Error('audience');
  if (!(payload.exp * 1000 > now - 60_000)) throw new Error('expired');
  if (!payload.sub) throw new Error('no subject');
  return { sub: String(payload.sub), email: payload.email || null, emailVerified: Boolean(payload.email_verified), name: payload.name || null, givenName: payload.given_name || null, picture: payload.picture || null };
}
