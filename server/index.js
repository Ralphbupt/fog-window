// fog-api: keeps your window for you when you sign in with Google, so it is the same window on every
// device. Plain Node (no packages). It stores, per account, the last pane you left (the packed state
// maps from src/pane.js, as one binary file) and, if the view is your own photo, that photo. It keeps
// nothing else: no name, no e-mail, no log of who drew what. An account is a hash of Google's
// subject id; the browser holds a signed token.
//
// env: GOOGLE_CLIENT_ID, FOG_SECRET (random, signs tokens), FOG_DATA (directory), PORT (8790),
//      FOG_ORIGINS (comma list, default https://fog.liko.page), FOG_DEV=1 (local tests: "dev:<id>"
//      is accepted as a Google credential; never set it on the server)
import http from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyGoogleIdToken } from './google.js';

const PORT = Number(process.env.PORT) || 8790;
const DATA = process.env.FOG_DATA || new URL('./data/', import.meta.url).pathname;
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const SECRET = process.env.FOG_SECRET || '';
const DEV = process.env.FOG_DEV === '1';
const ORIGINS = new Set((process.env.FOG_ORIGINS || 'https://fog.liko.page').split(',').map((s) => s.trim()).filter(Boolean));
const LIMIT = { json: 16 << 10, pane: 16 << 20, photo: 8 << 20 };
const TOKEN_DAYS = 365;

if (!SECRET || SECRET.length < 32) throw new Error('FOG_SECRET (32+ chars) is required');
if (!CLIENT_ID && !DEV) throw new Error('GOOGLE_CLIENT_ID is required');

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// ---- tokens: base64url(json).hmac
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const mac = (s) => createHmac('sha256', SECRET).update(s).digest();
function issue(key) {
  const body = b64u(JSON.stringify({ k: key, exp: Date.now() + TOKEN_DAYS * 864e5 }));
  return body + '.' + b64u(mac(body));
}
function account(req) {
  const m = /^Bearer ([\w-]+)\.([\w-]+)$/.exec(req.headers.authorization || '');
  if (!m) throw new HttpError(401, 'sign in');
  const want = mac(m[1]), got = Buffer.from(m[2], 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new HttpError(401, 'bad token');
  const p = JSON.parse(Buffer.from(m[1], 'base64url').toString());
  if (!(p.exp > Date.now()) || !/^[0-9a-f]{32}$/.test(p.k)) throw new HttpError(401, 'expired');
  return p.k;
}
const keyOf = (sub) => createHash('sha256').update('google:' + sub).digest('hex').slice(0, 32);
const dir = (key) => join(DATA, 'u', key);

// ---- files (written to a temporary name, then renamed: a crash never leaves half a pane)
async function put(key, name, buf) {
  await mkdir(dir(key), { recursive: true });
  const f = join(dir(key), name), tmp = f + '.tmp';
  await writeFile(tmp, buf);
  await rename(tmp, f);
}
async function get(key, name) {
  try { return await readFile(join(dir(key), name)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function paneAt(key) {
  const m = await get(key, 'pane.json');
  return m ? JSON.parse(m).at : 0;
}

function body(req, max) {
  return new Promise((res, rej) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > max) { rej(new HttpError(413, 'too big')); req.resume(); return; }
    const parts = [];
    let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { rej(new HttpError(413, 'too big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => res(Buffer.concat(parts)));
    req.on('error', rej);
  });
}

const routes = {
  'GET /health': async () => ({ ok: true }),

  // the browser sends the ID token from Google's button; back comes our token and what the page shows
  'POST /google': async (req) => {
    const { credential } = JSON.parse((await body(req, LIMIT.json)).toString() || '{}');
    let g;
    if (DEV && /^dev:\w+$/.test(credential || '')) g = { sub: credential.slice(4), name: 'Dev ' + credential.slice(4), picture: null };
    else {
      try { g = await verifyGoogleIdToken(String(credential || ''), CLIENT_ID); } catch (e) { throw new HttpError(401, 'google: ' + e.message); }
    }
    const key = keyOf(g.sub);
    return { token: issue(key), name: g.name || '', picture: g.picture || '', paneAt: await paneAt(key) };
  },

  'GET /me': async (req) => {
    const key = account(req);
    const ph = await stat(join(dir(key), 'photo.jpg')).catch(() => null);
    return { paneAt: await paneAt(key), photo: ph ? ph.size : 0 };
  },

  // your window: 204 (with the time of the one kept here) when there is none newer than ?since=
  'GET /pane': async (req, url, res) => {
    const key = account(req);
    const at = await paneAt(key);
    const since = Number(url.searchParams.get('since')) || 0;
    res.setHeader('X-Pane-At', String(at));
    if (!at || at <= since) return null;
    const buf = await get(key, 'pane.bin');
    if (!buf) return null;
    return { type: 'application/octet-stream', buf };
  },
  'PUT /pane': async (req) => {
    const key = account(req);
    const at = Number(req.headers['x-pane-at']);
    if (!(at > 0)) throw new HttpError(400, 'X-Pane-At');
    const buf = await body(req, LIMIT.pane);
    if (buf.length < 8) throw new HttpError(400, 'empty');
    await put(key, 'pane.bin', buf);
    await put(key, 'pane.json', JSON.stringify({ at, size: buf.length }));
    return { at };
  },

  // your own photo (only kept here while it is the view of your window)
  'GET /photo': async (req) => {
    const buf = await get(account(req), 'photo.jpg');
    return buf ? { type: 'image/jpeg', buf } : null;
  },
  'PUT /photo': async (req) => {
    const key = account(req);
    const buf = await body(req, LIMIT.photo);
    if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new HttpError(400, 'jpeg only');
    await put(key, 'photo.jpg', buf);
    return { size: buf.length };
  },
  'DELETE /photo': async (req) => { await rm(join(dir(account(req)), 'photo.jpg'), { force: true }); return { ok: true }; },

  // everything kept for this account, gone
  'DELETE /account': async (req) => { await rm(dir(account(req)), { recursive: true, force: true }); return { ok: true }; },
};

function cors(req, res) {
  const o = req.headers.origin;
  if (o && ORIGINS.has(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Pane-At');
    res.setHeader('Access-Control-Expose-Headers', 'X-Pane-At');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  cors(req, res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  const fn = routes[`${req.method} ${url.pathname}`];
  try {
    if (!fn) throw new HttpError(404, 'not found');
    const out = await fn(req, url, res);
    if (out === null) { res.writeHead(204); res.end(); }
    else if (out.buf) { res.writeHead(200, { 'Content-Type': out.type, 'Content-Length': out.buf.length }); res.end(out.buf); }
    else { const s = JSON.stringify(out); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(s); }
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(req.method, url.pathname, e);
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: status === 500 ? 'server error' : e.message }));
  }
});
server.requestTimeout = 120e3;
server.listen(PORT, '127.0.0.1', () => console.log(`fog-api on 127.0.0.1:${PORT}, data in ${DATA}`));
