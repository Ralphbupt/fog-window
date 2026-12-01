// Anonymous counts, so we can tell whether people draw: one small record per visit (which page, how
// long it was open, how many strokes and taps, how long the finger or mouse was drawing, which buttons
// were pressed), sent to fog-api when the page is hidden. Nothing drawn, no position, no account, no
// cookie; the server keeps no IP (only a hash that changes every day, to count visitors).
// Open the page once with ?nohits and this browser is never counted (?hits counts it again).
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const URL_ = LOCAL ? `http://${location.hostname}:8790/hit` : 'https://fog-api.liko.page/hit';
const OFF = 'fog-nohits';

function off() {
  try {
    const q = new URLSearchParams(location.search);
    if (q.has('nohits')) localStorage.setItem(OFF, '1');
    if (q.has('hits')) localStorage.removeItem(OFF);
    return localStorage.getItem(OFF) === '1';
  } catch (_) { return false; }
}

export function start(page) {
  if (off() || !navigator.sendBeacon || location.protocol === 'file:') return;
  let ref = '';
  try { const h = new URL(document.referrer).hostname; if (h !== location.hostname) ref = h; } catch (_) { /* none */ }
  const r = {
    v: Math.random().toString(36).slice(2, 12), p: page, lang: (navigator.language || '').slice(0, 8), ref,
    touch: matchMedia('(pointer: coarse)').matches ? 1 : 0, w: innerWidth, h: innerHeight,
    t: 0, strokes: 0, taps: 0, drawMs: 0, keys: 0, b: {},
  };
  let shown = document.hidden ? 0 : performance.now();
  let sent = '';

  // a press on the canvas that moves is a stroke (its time counts as drawing); one that does not, a tap
  const downs = new Map();
  addEventListener('pointerdown', (e) => {
    if (e.target && e.target.tagName === 'CANVAS') downs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp, moved: false });
  }, true);
  addEventListener('pointermove', (e) => {
    const d = downs.get(e.pointerId);
    if (d && !d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
  }, true);
  const up = (e) => {
    const d = downs.get(e.pointerId);
    if (!d) return;
    downs.delete(e.pointerId);
    if (d.moved) { r.strokes++; r.drawMs += Math.min(60e3, e.timeStamp - d.t); } else r.taps++;
  };
  addEventListener('pointerup', up, true);
  addEventListener('pointercancel', up, true);
  addEventListener('keydown', (e) => { if (!e.repeat) r.keys++; }, true);
  // buttons and menu items, by their id or data-*
  addEventListener('click', (e) => {
    const el = e.target && e.target.closest && e.target.closest('button, a, [data-act], [data-view], [data-weather]');
    if (!el) return;
    const ds = el.dataset || {};
    const name = (el.id || (ds.act && 'act:' + ds.act) || (ds.view && 'view') || (ds.weather && 'weather:' + ds.weather)
      || (el.tagName === 'A' && 'a:' + (el.hostname || '')) || '').slice(0, 32);
    if (name && Object.keys(r.b).length < 40) r.b[name] = (r.b[name] || 0) + 1;
  }, true);

  const send = () => {
    if (shown) { r.t += performance.now() - shown; shown = 0; }
    const s = JSON.stringify(Object.assign({}, r, { t: Math.round(r.t / 1000), drawMs: Math.round(r.drawMs) }));
    if (s === sent) return;
    try { if (navigator.sendBeacon(URL_, s)) sent = s; } catch (_) { /* ignore */ }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) send(); else shown = performance.now(); });
  addEventListener('pagehide', send);
}
