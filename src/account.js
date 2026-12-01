// Sign in with Google (optional): your window then lives on fog-api (server/) as well as in this
// browser, so the phone and the computer show the same pane. Signed out, the pane never leaves the browser.
// Google's script is only loaded when you open the sign-in menu.
import { LANG, t } from './i18n.js';
import * as Pane from './pane.js';
import { saved as savedPhoto } from './photo.js';

const CLIENT_ID = '255954520566-29hsc7mr48n735620v3kjjgjtv91iq9m.apps.googleusercontent.com';
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const API = LOCAL ? `http://${location.hostname}:8790` : 'https://fog-api.liko.page';
const KEY = 'fog-account';           // { token, name, picture }
const PHOTO_KEY = 'fog-cloud-photo'; // size of the own photo the cloud has (so it goes up once)

let me = null;
try { me = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) { /* no storage */ }
export const signedIn = () => !!(me && me.token);

async function call(method, path, body, headers = {}) {
  const r = await fetch(API + path, { method, body, headers: Object.assign({ Authorization: 'Bearer ' + me.token }, headers) });
  if (r.status === 401) { forget(); throw new Error('signed out'); }
  if (!r.ok) throw new Error(`${method} ${path} ${r.status}`);
  return r;
}
function forget() {
  me = null;
  try { localStorage.removeItem(KEY); localStorage.removeItem(PHOTO_KEY); } catch (_) { /* no storage */ }
  render();
}

// ---- the window in the cloud
// cloudAt: when the cloud's window was kept (undefined until known)
export let cloudAt;
// the cloud's window if it is newer than the one kept here (localAt), else null
export async function pullPane(localAt) {
  if (!signedIn()) return null;
  const r = await call('GET', `/pane?since=${localAt || 0}`);
  cloudAt = Number(r.headers.get('X-Pane-At')) || 0;
  if (r.status === 204) return null;
  return Pane.decode(await r.arrayBuffer());
}
export async function pullPhoto() {
  const r = await call('GET', '/photo');
  if (r.status === 204) return null;
  const blob = await r.blob();
  try { localStorage.setItem(PHOTO_KEY, String(blob.size)); } catch (_) { /* no storage */ }
  return blob;
}

// Sent at most every 30 s while you draw, and at once when the page goes away.
let pending = null, lastPush = 0, pushing = false;
export function pushPane(rec, now) {
  if (!signedIn()) return;
  pending = rec;
  if (now || Date.now() - lastPush > 30000) flush();
}
export async function flush() {
  if (!pending || pushing || !signedIn()) return;
  const rec = pending;
  pending = null;
  pushing = true;
  lastPush = Date.now();
  try {
    if (rec.view === 'own') {
      const blob = await savedPhoto.get();
      let had = null;
      try { had = localStorage.getItem(PHOTO_KEY); } catch (_) { /* no storage */ }
      if (blob && String(blob.size) !== had) {
        await call('PUT', '/photo', blob, { 'Content-Type': 'image/jpeg' });
        try { localStorage.setItem(PHOTO_KEY, String(blob.size)); } catch (_) { /* no storage */ }
      }
    }
    await call('PUT', '/pane', Pane.encode(rec), { 'Content-Type': 'application/octet-stream', 'X-Pane-At': String(rec.at) });
    cloudAt = rec.at;
  } catch (e) {
    console.warn('window not sent', e);
    if (!pending && signedIn()) pending = rec;     // try again next time
  } finally {
    pushing = false;
  }
}
setInterval(flush, 30000);
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

// ---- the button and its menu
let btn, menu, onIn = null, gsi = null, sure = 0;
export function setup(signedInHook) {
  onIn = signedInHook;
  const links = document.getElementById('links');
  btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'acct';
  links.appendChild(btn);                    // the bar's far right
  menu = document.createElement('div');
  menu.className = 'menu';
  menu.id = 'acctmenu';
  menu.hidden = true;
  document.body.appendChild(menu);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    for (const m of document.querySelectorAll('.menu')) if (m !== menu) m.hidden = true;
    menu.hidden = !menu.hidden;
    if (!menu.hidden) { sure = 0; render(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) menu.hidden = true; });
  menu.addEventListener('click', async (e) => {
    const act = e.target.closest && e.target.closest('[data-act]') && e.target.closest('[data-act]').dataset.act;
    if (act === 'out') { forget(); menu.hidden = true; }
    else if (act === 'del') {
      if (!sure) { sure = 1; render(); return; }
      try { await call('DELETE', '/account'); forget(); menu.hidden = true; onIn && onIn('deleted'); }
      catch (err) { console.warn(err); }
    }
  });
  render();
  // the button only shows when fog-api answers (signed out); signed in, it stays so you can sign out
  if (!signedIn()) {
    btn.hidden = true;
    fetch(API + '/health').then((r) => { if (r.ok) btn.hidden = false; }).catch(() => {});
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function render() {
  if (!btn) return;
  if (signedIn()) {
    btn.innerHTML = me.picture ? `<img src="${esc(me.picture)}" alt="" referrerpolicy="no-referrer">` : esc((me.name || '?').slice(0, 1));
    btn.title = me.name || '';
    btn.classList.add('me');
    menu.innerHTML = `<p class="who">${esc(me.name || '')}</p><p class="say">${t('acct.on')}</p>`
      + `<button type="button" data-act="out">${t('acct.out')}</button>`
      + `<button type="button" data-act="del" class="del">${t(sure ? 'acct.delSure' : 'acct.del')}</button>`;
  } else {
    btn.textContent = t('acct.in');
    btn.title = t('acct.inT');
    btn.classList.remove('me');
    menu.innerHTML = `<p class="say">${t('acct.why')}</p><div class="gbtn"></div>`;
    if (!menu.hidden) googleButton(menu.querySelector('.gbtn'));
  }
}

function loadGsi() {
  if (!gsi) {
    gsi = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => {
        window.google.accounts.id.initialize({ client_id: CLIENT_ID, callback: signIn, ux_mode: 'popup', use_fedcm_for_button: true });
        res(window.google.accounts.id);
      };
      s.onerror = () => { gsi = null; rej(new Error('gsi')); };
      document.head.appendChild(s);
    });
  }
  return gsi;
}
async function googleButton(el) {
  try {
    const id = await loadGsi();
    id.renderButton(el, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', locale: LANG === 'zh' ? 'zh_CN' : LANG });
  } catch (_) {
    el.textContent = t('acct.noGoogle');
  }
}
async function signIn(resp) {
  try {
    const r = await fetch(API + '/google', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: resp.credential }) });
    if (!r.ok) throw new Error('sign-in ' + r.status);
    const j = await r.json();
    me = { token: j.token, name: j.name, picture: j.picture };
    cloudAt = j.paneAt || 0;
    try { localStorage.setItem(KEY, JSON.stringify(me)); } catch (_) { /* no storage */ }
    menu.hidden = true;
    render();
    onIn && onIn('in', cloudAt);
  } catch (e) {
    console.warn(e);
    menu.querySelector('.say').textContent = t('acct.failed');
  }
}
// tests: sign in without Google against a local fog-api started with FOG_DEV=1
if (LOCAL) window.__devSignIn = (id = 'tester') => signIn({ credential: 'dev:' + id });
