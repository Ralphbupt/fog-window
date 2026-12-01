import { createContext, showError, GLError } from './gl.js';
import { Renderer, EventQueue, VIEW_NAMES } from './renderer.js';
import { Scene } from './scene.js';
import { Drops, Field } from './drops.js';
import { Input } from './input.js';
import { Crystals, AirSnow } from './snow.js';
import { Logs } from '../fire/src/logs.js';
import * as MyPhoto from './photo.js';
import * as Pane from './pane.js';
import * as Account from './account.js';
import * as Hits from './hits.js';
import { LANG, t, applyStatic, langSwitch } from './i18n.js';

applyStatic();
langSwitch();
Hits.start('fog');
document.title = LANG === 'en' ? 'Fog Window' : t('win.title') + ' · Fog Window';

const DEBUG = new URLSearchParams(location.search).has('debug');
const MOBILE = new URLSearchParams(location.search).has('mobile') ||   // ?mobile forces the phone configuration
  matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const canvas = document.getElementById('c');
const hint = document.getElementById('hint');
const btn = document.getElementById('breath');
const dbg = document.getElementById('debug');

// Gravity in screen space (CSS px, y down). Kept as a variable so device tilt can drive it later.
const world = {
  gravity: { x: 0, y: 1 },
  // viewer offset in [-1, 1]^2 (pointer now; device tilt later) and the eased parallax it drives
  view: { x: 0, y: 0 },
  par: [0, 0],
};
const PARALLAX = 0.015;   // scene-uv shift of the nearest layer at full viewer offset

const ev = new EventQueue();
ev.debug = DEBUG;
const scene = new Scene();
const field = new Field();
const drops = new Drops(field);
const crystals = new Crystals();
const air = new AirSnow(MOBILE);

let gl = null;
let renderer = null;
let raf = 0;
let last = 0;
let time = 0;
let view = 0;
let size = null;
let seeded = false;
let interacted = false;
// your window as you left it last time (?new starts a fresh one): the one kept in this browser, or,
// signed in, the cloud's when that is newer (left on another device)
let photoP = null;
const paneP = new URLSearchParams(location.search).has('new') ? Promise.resolve(null) : (async () => {
  const local = await Pane.raw().catch(() => null);
  let rec = local;
  if (Account.signedIn()) {
    const cloud = await Account.pullPane(local ? local.at : 0).catch((e) => { console.warn('cloud window', e); return null; });
    if (cloud) { rec = cloud; Pane.keep(cloud); cloudView(cloud); }
    else if (local && Account.cloudAt !== undefined && local.at > Account.cloudAt) Account.pushPane(local, true);
  }
  return rec ? Pane.unpack(rec) : null;
})().catch(() => null);
let pane;
paneP.then((p) => { pane = p; });
const bootT = performance.now();
const PANE_WAIT = Account.signedIn() ? 6000 : 2500;   // the cloud's window may take a moment to arrive
let paneDirty = false, paneBusy = false;
const PANE_VIEW_KEY = 'fog-pane-view';
const stat = { fps: 60, ms: 0, acc: 0, frames: 0, t0: performance.now() };

// The fireplace (fire/) is in the same room, behind you. It keeps its state in this origin's
// storage, so the fire you left burning there is still burning here: same logs, same evening,
// and its light reaches the pane. When it has gone cold the window is just a window again.
const FIRE_KEY = 'fireplace-state-v1';
const NO_FIRE = new URLSearchParams(location.search).has('nofire');
let hearth = null;
const fireCol = [0, 0, 0];
let hearthRaw;
function loadHearth() {
  if (NO_FIRE) return;
  let raw = null, saved = null;
  try { raw = localStorage.getItem(FIRE_KEY); } catch (_) { /* no storage */ }
  // nothing changed at the fireplace: keep the fire we have (rebuilding it makes the room light jump,
  // e.g. after the save sheet or a tab switch)
  if (hearth && raw === hearthRaw) return;
  hearthRaw = raw;
  try { saved = JSON.parse(raw || 'null'); } catch (_) { /* bad data */ }
  try { hearth = new Logs({ saved }); } catch (_) { hearth = null; }
}
function fireLight(dt, t) {
  if (!hearth) return fireCol.fill(0);
  hearth.update(dt);
  hearth.events.length = 0;
  const flame = Math.min(3, hearth.totalFlame());
  const bed = (hearth.bed[0] + hearth.bed[1] + hearth.bed[2]) / 3;
  const glowL = hearth.list.reduce((a, l) => a + l.glow * l.mass, 0);
  const fl = flame / 3, em = Math.min(1, 0.6 * bed + 0.15 * glowL);
  // flames flicker; embers only breathe
  const flick = 1 + fl * (0.16 * Math.sin(t * 7.1 + 2.0 * Math.sin(t * 1.7)) + 0.11 * Math.sin(t * 12.9 + 1.4 * Math.sin(t * 3.1))
                        + 0.07 * Math.sin(t * 23.3 + Math.sin(t * 5.3)))
                   + 0.04 * Math.sin(t * 0.9 + Math.sin(t * 0.37));
  const I = (1.1 * fl + 0.28 * em) * flick;
  // flame light is yellow-orange, coal light deep red-orange
  const w = fl / Math.max(fl + 0.25 * em, 1e-4);
  fireCol[0] = I;
  fireCol[1] = I * (0.30 + 0.24 * w);
  fireCol[2] = I * (0.07 + 0.10 * w);
  return fireCol;
}

function report(e) {
  cancelAnimationFrame(raf);
  raf = 0;
  if (e instanceof GLError) showError(e.message, e.detail);
  else showError('Runtime error: ' + (e && e.message ? e.message : String(e)), e && e.stack ? e.stack : '');
  console.error(e);
}

// Phones get a cheaper configuration; a dynamic resolution scale steps down if frames are slow.
let renderScale = 1;
const perf = { t0: 0, frames: 0, checks: 0 };
function adaptResolution(now) {
  if (!perf.t0) { perf.t0 = now; perf.frames = 0; return; }
  perf.frames++;
  const el = now - perf.t0;
  if (el < 1500) return;
  const fps = perf.frames / (el / 1000);
  perf.t0 = now; perf.frames = 0;
  if (perf.checks++ > 8) return;                  // settle after the first ~12 s
  if (fps < 55 && renderScale > 0.62) {
    renderScale = Math.max(0.62, renderScale * 0.85);
    if (DEBUG) console.log(`[perf] ${fps.toFixed(0)} fps -> render scale ${renderScale.toFixed(2)}`);
  }
}

function measure() {
  const cssW = Math.max(1, window.innerWidth), cssH = Math.max(1, window.innerHeight);
  // 3x phone screens (iPhone Pro / Max) render at up to ~2.5x; the frame-rate check lowers it if needed
  const hi = MOBILE && (window.devicePixelRatio || 1) >= 2.9;
  const dpr = Math.min(window.devicePixelRatio || 1, hi ? 3 : 2);
  const cap = (hi ? 2.4e6 : MOBILE ? 1.45e6 : 1.9e6) * renderScale * renderScale;
  let W = cssW * dpr, H = cssH * dpr;
  if (W * H > cap) { const k = Math.sqrt(cap / (W * H)); W *= k; H *= k; }
  return { cssW, cssH, W: Math.round(W), H: Math.round(H) };
}

function applySize(force) {
  const s = measure();
  if (!force && size && s.W === size.W && s.H === size.H && s.cssW === size.cssW && s.cssH === size.cssH) return;
  size = s;
  canvas.width = s.W;
  canvas.height = s.H;
  renderer.resize(s.cssW, s.cssH, s.W, s.H);
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ---- tilt: the phone's orientation sets gravity for the water (drops, weeping film).
// Smoothed; a phone held roughly upright gives straight-down gravity. Snow is left world-down.
const tilt = { on: false, gx: 0, gy: 1, asked: false };
function onOrientation(e) {
  if (e.beta == null || e.gamma == null) return;
  tilt.on = true;
  const b = e.beta * Math.PI / 180, g = e.gamma * Math.PI / 180;
  // gravity in the device's screen plane (portrait: x right, y down)
  let dx = Math.sin(g) * Math.cos(b), dy = Math.sin(b);
  const a = ((screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0) * Math.PI / 180;
  const sx = dx * Math.cos(a) + dy * Math.sin(a);
  const sy = -dx * Math.sin(a) + dy * Math.cos(a);
  const len = Math.hypot(sx, sy);
  if (len < 0.25) return;                        // lying flat: keep the last direction
  tilt.tx = sx / len; tilt.ty = sy / len;
}
function updateTilt() {
  if (!tilt.on || tilt.tx === undefined) return;
  let ang = Math.atan2(tilt.tx, tilt.ty);         // 0 = straight down
  if (Math.abs(ang) < 0.2) ang = 0;               // dead zone: held normally = straight down
  else ang -= Math.sign(ang) * 0.2;
  const tx = Math.sin(ang), ty = Math.cos(ang);
  tilt.gx += (tx - tilt.gx) * 0.08;
  tilt.gy += (ty - tilt.gy) * 0.08;
  const l = Math.hypot(tilt.gx, tilt.gy) || 1;
  world.gravity.x = tilt.gx / l;
  world.gravity.y = tilt.gy / l;
}
function enableTilt() {
  if (tilt.asked || typeof DeviceOrientationEvent === 'undefined') return;
  tilt.asked = true;
  const start = () => addEventListener('deviceorientation', onOrientation);
  if (typeof DeviceOrientationEvent.requestPermission === 'function') {
    // iOS: must be asked from a user gesture; silently keep fixed gravity if refused
    DeviceOrientationEvent.requestPermission().then((r) => { if (r === 'granted') start(); }).catch(() => {});
  } else start();
}
if (DEBUG) window.__tilt = (beta, gamma) => onOrientation({ beta, gamma });

// ---- strokes
const WATER_K = 0.1;

// Local low points along a stroke (y down), lowest first.
function weep(s) {
  if (DEBUG) window.__lastStroke = s;
  const P = s.pts;
  if (!P.length || s.water < 40) return;
  const lows = [];
  for (let i = 0; i < P.length; i++) {
    const p = P[i];
    const reach = p.R * 2.5;
    let low = true;
    for (let j = 0; j < P.length && low; j++) {
      if (j === i) continue;
      const q = P[j];
      if (Math.abs(q.x - p.x) < reach && q.y > p.y + 0.5) low = false;
    }
    if (low && !lows.some((l) => Math.abs(l.x - p.x) < Math.max(l.R, p.R) * 3)) lows.push(p);
  }
  lows.sort((a, b) => b.y - a.y);
  const use = lows.slice(0, 3);
  const share = use.length === 1 ? [1] : use.length === 2 ? [0.7, 0.3] : [0.6, 0.25, 0.15];
  use.forEach((p, i) => {
    const vol = s.water * share[i];
    if (vol > 25) drops.addFeed(p.x + (Math.random() - 0.5) * p.R * 0.3, p.y + p.R * 0.8, vol, 2 + Math.random() * 3);
  });
}
// fingertip track ~16 mm: wide, narrowing only a little with speed
function strokeRadius(sp, pf) { return 26 * (1.0 - 0.18 * sp) * pf; }

const hooks = {
  // Parameters are given at both ends and interpolated in the shader, so speed changes
  // never produce steps; MAX blending makes the overlapping capsule ends safe.
  segment(s, x0, y0, x1, y1, sp0, sp1, pf0, pf1) {
    const R0 = strokeRadius(sp0, pf0), R1 = strokeRadius(sp1, pf1);
    // sample the fog just ahead of the finger: under it, the previous segments already wiped it
    const L0 = Math.hypot(x1 - x0, y1 - y0) || 1;
    let fog = field.fogAt(x1 + (x1 - x0) / L0 * R1 * 1.3, y1 + (y1 - y0) / L0 * R1 * 1.3, 0.8);
    // a long segment (sparse pointer events) also wipes fog along its own length, which the
    // (frame-delayed) field still shows: average it in, so the budget does not depend on event count
    if (L0 > 2 * R1) {
      const n = Math.min(8, Math.ceil(L0 / R1));
      let a = fog;
      for (let i = 1; i < n; i++) a += field.fogAt(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, 0.8);
      fog = a / n;
    }
    const wipe = (sp) => 1.0;                                // every stroke clears its core completely
    const film = (sp) => (0.13 - 0.05 * sp) * fog + 0.02;    // the wiped fog becomes a thin film
    const sloppy = 0.6 * smoothstep(0.3, 1.0, (sp0 + sp1) / 2);   // faint streaks in the fringe of fast strokes
    ev.segment(x0, y0, x1, y1, R0, wipe(sp0), film(sp0), 0.95 * fog, 0.85, sloppy, 0, 1, R1, wipe(sp1), film(sp1));
    drops.wipeStroke(x0, y0, x1, y1, Math.max(R0, R1) * 1.15, ev);   // whole cleared width, incl. the soft edge
    drops.strokeBeads(x0, y0, x1, y1, R1, fog, 1 - sp1);
    // water budget: wiped fog volume; fast strokes push less of it into the track
    const len = Math.hypot(x1 - x0, y1 - y0);
    // (a flick still leaves less water, but sparse fast events must not starve a long stroke)
    s.water += fog * len * (R0 + R1) * (1 - 0.6 * (sp0 + sp1) / 2) * WATER_K;
    // stroke polyline for the low-point search, densified so a single long segment has the same
    // shape as many short ones
    const lp = s.pts[s.pts.length - 1];
    const gap = Math.hypot(x1 - lp.x, y1 - lp.y);
    if (gap > 6) {
      const k = Math.min(200, Math.ceil(gap / 8));
      for (let i = 1; i <= k; i++) s.pts.push({ x: lp.x + (x1 - lp.x) * i / k, y: lp.y + (y1 - lp.y) * i / k, R: R1 });
    }
  },
  // Stroke finished: the film drains to the stroke's low points and beads up there.
  end(s) { weep(s); },
  // A press without movement leaves a round fingertip print. Moving strokes need no
  // separate caps: every segment is a capsule, and MAX blending keeps overlaps clean.
  tap(x, y, pf) {
    const R = strokeRadius(0.0, pf) * 0.85;
    const fog = field.fogAt(x, y, 0.8);
    ev.segment(x, y, x, y, R, 1.0, 0.2 * fog + 0.02, 0.95 * fog, 0.85, 0, 0, 1);
    drops.wipeStroke(x, y, x, y, R * 0.9, ev);
  },
  firstGesture() { enableTilt(); },
  interacted() {
    paneDirty = true;
    if (interacted) return;
    interacted = true;
    hint.classList.add('gone');
  },
  touch() {
    btn.classList.add('show');
    hint.textContent = t('win.hintTouch');
  },
  key(e) {
    const k = e.key.toLowerCase();
    if (k === 'r') refogAll();
    else if (k === 'c') { renderer?.refog(true); hooks.interacted(); }
    else if (k === 'f' && !e.metaKey && !e.ctrlKey) toggleFullscreen();
    else if (DEBUG && /^[0-9]$/.test(k)) view = +k;
  },
};

// ---- residue doodles left by someone earlier: invisible until the glass re-fogs
// Someone was here before you: a doodle or two, invisible until the glass re-fogs over the oily
// trace. Which ones, where, how big and how tilted changes every visit (sometimes there are none).
// Shapes are polylines in a unit box (y down), or generators that return one.
const DOODLES = [
  () => Array.from({ length: 65 }, (_, i) => { const t = (i / 64) * Math.PI * 2;      // heart
    return [16 * Math.sin(t) ** 3 / 17, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17]; }),
  () => Array.from({ length: 41 }, (_, i) => [i / 40 * 2 - 1, Math.sin(i * 0.35) * 0.18]),          // wavy line
  () => Array.from({ length: 11 }, (_, i) => { const a = -Math.PI / 2 + i * Math.PI * 4 / 5;       // star
    return [Math.cos(a), Math.sin(a)]; }),
  () => [...Array.from({ length: 49 }, (_, i) => { const a = i / 48 * Math.PI * 2; return [Math.cos(a), Math.sin(a)]; }),  // smiley
    null, [-0.35, -0.3], [-0.33, -0.2], null, [0.35, -0.3], [0.33, -0.2], null,
    ...Array.from({ length: 13 }, (_, i) => { const a = 0.5 + i / 12 * (Math.PI - 1); return [Math.cos(a) * 0.55, Math.sin(a) * 0.55]; })],
  () => [[-0.8, 0.9], [-0.8, -0.1], [0, -0.85], [0.8, -0.1], [0.8, 0.9], [-0.8, 0.9], null, [-0.2, 0.9], [-0.2, 0.35], [0.2, 0.35], [0.2, 0.9]],   // house
  () => [...Array.from({ length: 33 }, (_, i) => { const a = i / 32 * Math.PI * 2; return [Math.cos(a) * 0.45, Math.sin(a) * 0.45]; }),   // sun
    ...[0, 1, 2, 3, 4, 5, 6, 7].flatMap((k) => { const a = k * Math.PI / 4; return [null, [Math.cos(a) * 0.65, Math.sin(a) * 0.65], [Math.cos(a), Math.sin(a)]]; })],
  () => [[-1, -0.3], [-1, 0.6], null, [-1, 0.15], [-0.55, 0.15], null, [-0.55, -0.3], [-0.55, 0.6], null, [-0.15, -0.3], [-0.15, 0.6], null, [-0.15, -0.6], [-0.14, -0.52]],   // "hi"
  () => [[-1, 0], [0.8, 0], null, [0.35, -0.4], [0.85, 0], [0.35, 0.4]],                            // arrow
  () => [[-1, -0.33], [1, -0.33], null, [-1, 0.33], [1, 0.33], null, [-0.33, -1], [-0.33, 1], null, [0.33, -1], [0.33, 1]],   // noughts and crosses
  () => [...Array.from({ length: 49 }, (_, i) => { const a = i / 48 * Math.PI * 2; return [Math.cos(a) * 0.3, Math.sin(a) * 0.3 - 0.55]; }), null,   // stick figure
    [0, -0.25], [0, 0.45], null, [-0.5, 0], [0.5, 0], null, [-0.4, 1], [0, 0.45], [0.4, 1]],
];
function seedResidue(W, H) {
  const rnd = Math.random, S = Math.min(W, H);
  const n = rnd() < 0.2 ? 0 : rnd() < 0.65 ? 1 : 2;
  const order = DOODLES.map((_, i) => i).sort(() => rnd() - 0.5);
  for (let k = 0; k < n; k++) {
    const pts = DOODLES[order[k]]();
    const sc = S * (0.06 + 0.07 * rnd());
    // keep clear of the very middle, where the first wipe usually goes
    const side = rnd() < 0.5 ? -1 : 1;
    const cx = W * (0.5 + side * (0.18 + 0.25 * rnd())), cy = H * (0.2 + 0.5 * rnd());
    const rot = (rnd() - 0.5) * 0.5, c = Math.cos(rot), s = Math.sin(rot);
    const R = 9 + 4 * rnd();
    let prev = null;
    for (const p of pts) {
      if (!p) { prev = null; continue; }
      const x = cx + (p[0] * c - p[1] * s) * sc, y = cy + (p[0] * s + p[1] * c) * sc;
      if (prev) ev.segment(prev[0], prev[1], x, y, R, 0, 0, 0, 0.85, 0, 0, 1);
      prev = [x, y];
    }
  }
}

function loop(t) {
  raf = requestAnimationFrame(loop);
  if (document.hidden) { last = 0; return; }      // paused while the tab is hidden
  const t0 = performance.now();
  adaptResolution(t0);
  updateTilt();
  try {
    let dt = last ? (t - last) / 1000 : 1 / 60;
    last = t;
    dt = Math.min(Math.max(dt, 0), 1 / 30);   // clamp: no explosions after a background tab
    time += dt;
    applySize(false);
    if (!seeded) {
      if (pane === undefined && performance.now() - bootT < PANE_WAIT) return;   // still reading your window
      let back = false;
      // your window from last time, unless the screen's shape has changed a lot (rotated, say)
      if (pane && Math.abs(Math.log((pane.cssW / pane.cssH) / (size.cssW / size.cssH))) < 0.2) {
        try {
          renderer.writeState(pane.w, pane.h, pane.data);
          // the drops sitting on it (each keeps the clear spot it made in the fog)
          const D = pane.drops || [], sx = size.cssW / pane.cssW, sy = size.cssH / pane.cssH;
          drops.list.length = 0;
          for (let i = 0; i + 5 < D.length; i += 6) {
            const d = drops.add(D[i] * sx, D[i + 1] * sy, D[i + 2]);
            if (d) { d.rc = D[i + 3]; d.seed = D[i + 4]; d.grow = D[i + 5]; }
          }
          back = true;
        } catch (e) { console.warn('pane not restored', e); }
      }
      if (pane) pane.data = null;
      if (!back) {
        drops.seed(size.cssW, size.cssH, ev);
        seedResidue(size.cssW, size.cssH);
      }
      seeded = true;
    }
    const b = input.breath(dt, size.cssW, size.cssH);
    if (b) {
      ev.breath(b.x, b.y, b.R, b.amount, b.seed);
      // warm breath melts landed crystals, and the edge of the drifts if it reaches the bottom
      crystals.meltNear(b.x, b.y, b.R * 0.8);
      if (b.y + b.R * 0.8 > size.cssH - 90 && Math.random() < dt * 0.8) crystals.meltDrift(b.x, b.R);
    }
    // a running drop melts any crystal it passes
    for (const d of drops.list) if (d.moving) crystals.meltNear(d.x, d.y, d.r);
    world.view.x = (input.last.x / size.cssW) * 2 - 1;
    world.view.y = (input.last.y / size.cssH) * 2 - 1;
    const ke = 1 - Math.exp(-dt * 2.2);   // eased, so the world drifts rather than jumps
    world.par[0] += (-world.view.x * PARALLAX / (size.W / size.H) - world.par[0]) * ke;
    world.par[1] += (-world.view.y * PARALLAX * 0.6 - world.par[1]) * ke;
    scene.par = world.par;
    scene.update(dt, time, size.W / size.H);
    crystals.update(dt, size.cssW, size.cssH, scene, size.W / size.H);
    air.update(dt, time, size.cssW, size.cssH, scene, world.par);
    drops.update(dt, { ev, gravity: world.gravity, cssW: size.cssW, cssH: size.cssH });
    const n = drops.fill();
    renderer.render({
      dt, time, ev, view,
      scene, par: world.par, crystals, air,
      drops: { data: drops.data, count: n },
      gravity: world.gravity, domDir: scene.domDir,
      fire: fireLight(dt, time),
    });
    if (snapWanted) { snapWanted = false; snap(); }   // read the frame just drawn, before it is gone
    ev.reset();
  } catch (e) {
    report(e);
    return;
  }
  if (DEBUG) {
    const ms = performance.now() - t0;
    stat.frames++;
    stat.acc += ms;
    const now = performance.now();
    if (now - stat.t0 > 500) {
      stat.fps = (stat.frames * 1000) / (now - stat.t0);
      stat.ms = stat.acc / stat.frames;
      stat.frames = 0; stat.acc = 0; stat.t0 = now;
      const T = renderer.T;
      dbg.textContent =
        `${stat.fps.toFixed(1)} fps   cpu ${stat.ms.toFixed(2)} ms/frame\n` +
        `canvas ${size.W}x${size.H}  css ${size.cssW}x${size.cssH}  px/css ${(size.W / size.cssW).toFixed(2)}\n` +
        `sim ${T.stateR.w}x${T.stateR.h}  drops ${drops.list.length}  moving ${drops.list.filter((d) => d.moving).length}\n` +
        `float: ${renderer.floatExt}  readback ${field.valid ? 'ok' : '—'}\n` +
        `view [${view}] ${VIEW_NAMES[view]}   keys 0-9`;
    }
  }
}

function onReadback(data, w, h) {
  field.set(data, w, h, size.cssW, size.cssH);
  drops.collectFilm(ev, time);
}

// The photograph outside: a small preview first so nothing waits, then the full image and the
// baked aux map (light boost, depth, sky) and lamp positions. Kept for context restores.
const photoImgs = {};
async function loadImage(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}
let photoGen = 0;      // a newer choice of photo wins over one still loading
async function loadPhoto() {
  const gen = ++photoGen;
  const t0 = performance.now();
  const log = (m) => DEBUG && console.log(`[photo] ${m} at ${(performance.now() - t0).toFixed(0)} ms`);
  try {
    const metaP = fetch('assets/photo/photo.json').then((r) => r.json());
    const auxP = loadImage('assets/photo/aux_960.png');
    const prev = await loadImage('assets/photo/outside_640.jpg');
    const meta = await metaP, aux = await auxP;
    await scene.dark();
    if (gen !== photoGen) return;
    photoImgs.photo = prev;
    photoImgs.aux = aux;
    scene.setPhotoMeta(meta);
    renderer?.uploadPhoto(prev, 'photo');
    renderer?.uploadPhoto(aux, 'aux');
    scene.undim();
    log('preview + aux');
    // big screens get the 2560 px photo; phones and small windows the 1600 px one
    const full = await loadImage(`assets/photo/outside_${photoLong()}.webp`);
    if (gen !== photoGen) return;
    photoImgs.photo = full;
    renderer?.uploadPhoto(full, 'photo');
    log('full photo');
  } catch (e) {
    console.warn('photo not loaded', e);
    scene.undim();
  }
}

// which size of photo is sharp enough: what matters is how many photo pixels end up across the
// screen. A phone held upright shows only a narrow slice of a landscape photo, so it needs the big one.
function photoLong() {
  const w = measure().W, a = innerWidth / innerHeight, PA = 1.5;
  const need = a < PA ? w * PA / a : w;        // photo width that maps 1:1 onto the canvas
  return need > 2900 ? 3840 : need > 1700 ? 2560 : 1600;
}

// ---- the view outside: the snowy square (baked), a few other photos (assets/views/), or your own.
// Your own photo stays in this browser (src/photo.js); the others are analysed the same way on load.
const photoBtn = document.getElementById('photo');
const viewMenu = document.getElementById('views');
const photoFile = document.getElementById('photo-file');
const credit = document.getElementById('credit');
const VIEW_KEY = 'fog-view-picked';   // only a view you picked yourself is kept
const SQUARE = { id: 'square', name: t('v.square'), credit: credit.textContent, url: credit.href };
let views = [SQUARE];
let viewId = 'square';
function say(text, ms = 4000) {
  hint.textContent = text;
  hint.classList.remove('gone');
  clearTimeout(say.t);
  say.t = setTimeout(() => hint.classList.add('gone'), ms);
}
function setCredit(v) {
  if (!v) { credit.style.display = 'none'; return; }
  credit.style.display = '';
  credit.textContent = v.credit;
  credit.href = v.url;
}
function remember(id, picked) {
  viewId = id;
  if (interacted) paneDirty = true;
  setWeather(id, weatherFor(id));
  if (picked) try { localStorage.setItem(VIEW_KEY, id); } catch (_) { /* private mode */ }
  renderViewMenu();
}
async function showPhoto(blob, gen) {
  const photo = await MyPhoto.decode(blob, photoLong());
  const { aux, meta } = MyPhoto.analyse(photo);
  await scene.dark();
  if (gen !== photoGen) return null;
  photoImgs.photo = photo;
  photoImgs.aux = aux;
  scene.setPhotoMeta(meta);
  renderer?.uploadPhoto(photo, 'photo');
  renderer?.uploadPhoto(aux, 'aux');
  scene.undim();
  if (DEBUG) console.log('[photo]', photo.width, photo.height, meta.lamps.length, 'lamps');
  return photo;
}
// the outside dims while the next photo loads (not on the very first one)
function dimForChange() { if (photoImgs.photo) scene.dim(); }
async function useOwnPhoto(blob, keep) {
  const gen = ++photoGen;
  dimForChange();
  photoBtn.disabled = true;
  try {
    const photo = await showPhoto(blob, gen);
    if (!photo) return;
    setCredit(null);
    remember('own', true);
    if (keep) {
      // keep a resized copy, not the original file
      const small = await new Promise((r) => photo.toBlob(r, 'image/jpeg', 0.9));
      if (small) MyPhoto.saved.set(small);
      say(t(Account.signedIn() ? 'win.ownSetCloud' : 'win.ownSet'));
    }
  } catch (e) {
    console.warn('own photo failed', e);
    scene.undim();
    if (keep) say(t('win.ownBad'));
    else useView('square');      // the kept photo is unreadable: back to the square
  } finally {
    photoBtn.disabled = false;
  }
}
async function useView(id, picked) {
  const v = views.find((x) => x.id === id) || SQUARE;
  dimForChange();
  if (v.id === 'square') {
    setCredit(SQUARE);
    remember('square', picked);
    return loadPhoto();
  }
  const gen = ++photoGen;
  photoBtn.disabled = true;
  try {
    // the 1600 px photo first (quick to arrive, and the analysis only needs that much), then, on
    // screens that need it, the sharp one replaces just the picture
    const big = photoLong();
    const get = async (n) => { const r = await fetch(`assets/views/${v.id}_${n}.webp`); if (!r.ok) throw new Error(v.id + ' ' + r.status); return r.blob(); };
    if (!(await showPhoto(await get(1600), gen))) return;
    setCredit(v);
    remember(v.id, picked);
    const blob = big > 1600 && gen === photoGen ? await get(big).catch(() => null) : null;
    if (blob && gen === photoGen) {
      const full = await MyPhoto.decode(blob, big);
      if (gen !== photoGen) return;
      photoImgs.photo = full;
      renderer?.uploadPhoto(full, 'photo');
    }
  } catch (e) {
    console.warn('view failed', e);
    scene.undim();
    if (gen === photoGen) useView('square');
  } finally {
    photoBtn.disabled = false;
  }
}
// ---- the weather outside goes with the view (snow, rain, or a dry evening); you can change it,
// and the choice is kept per view
const WEATHER_KEY = 'fog-weather';
const WEATHERS = [['snow', t('wx.snow')], ['rain', t('wx.rain')], ['clear', t('wx.clear')]];
function weatherFor(id) {
  const ok = (w) => WEATHERS.some((x) => x[0] === w);
  const q = new URLSearchParams(location.search).get('weather');     // ?weather=snow|rain|clear
  if (ok(q)) return q;
  try {
    const w = JSON.parse(localStorage.getItem(WEATHER_KEY) || '{}')[id];
    if (ok(w)) return w;
  } catch (_) { /* no storage */ }
  return (views.find((v) => v.id === id) || {}).weather || 'snow';
}
function setWeather(id, w, keep) {
  scene.setWeather(w);
  if (!keep) return;
  if (interacted) paneDirty = true;
  try {
    const m = JSON.parse(localStorage.getItem(WEATHER_KEY) || '{}');
    m[id] = w;
    localStorage.setItem(WEATHER_KEY, JSON.stringify(m));
  } catch (_) { /* private mode */ }
}

let ownThumb = null;
async function renderViewMenu() {
  const own = await MyPhoto.saved.get();
  if (ownThumb) URL.revokeObjectURL(ownThumb);
  ownThumb = own ? URL.createObjectURL(own) : null;
  const tile = (id, name, src) => `<button type="button" data-view="${id}" class="${id === viewId ? 'on' : ''}" title="${name}">`
    + `<img src="${src}" alt="" loading="lazy" decoding="async"><span>${name}</span></button>`;
  const w = scene.weather;
  viewMenu.innerHTML = '<div class="grid">'
    + views.map((v) => tile(v.id, v.name, `assets/views/${v.id}_thumb.webp`)).join('')
    + (own ? tile('own', t('win.own'), ownThumb) : '')
    + '<button type="button" data-view="pick" class="pick">' + t('win.pick') + '</button></div>'
    + '<div class="wx"><b>' + t('win.outside') + '</b>' + WEATHERS.map(([k, n]) => `<button type="button" data-weather="${k}" class="${k === w ? 'on' : ''}">${n}</button>`).join('') + '</div>';
}
photoBtn.addEventListener('click', (e) => { e.stopPropagation(); viewMenu.hidden = !viewMenu.hidden; if (!viewMenu.hidden) renderViewMenu(); });
document.addEventListener('pointerdown', (e) => { if (!viewMenu.hidden && !viewMenu.contains(e.target) && e.target !== photoBtn) viewMenu.hidden = true; });
viewMenu.addEventListener('click', async (e) => {
  const wb = e.target.closest && e.target.closest('[data-weather]');
  if (wb) {
    setWeather(viewId, wb.dataset.weather, true);
    for (const b of viewMenu.querySelectorAll('[data-weather]')) b.classList.toggle('on', b === wb);
    return;
  }
  const el = e.target.closest && e.target.closest('[data-view]');
  const id = el && el.dataset.view;
  if (!id) return;
  viewMenu.hidden = true;
  if (id === 'pick') photoFile.click();
  else if (id === 'own') { const blob = await MyPhoto.saved.get(); if (blob) useOwnPhoto(blob, false); }
  else if (id !== viewId) useView(id, true);
});
photoFile.addEventListener('change', () => {
  const f = photoFile.files && photoFile.files[0];
  if (f) useOwnPhoto(f, true);
  photoFile.value = '';
});
{
  const zone = document.getElementById('drop');
  let depth = 0;
  const isFile = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => { if (!isFile(e)) return; e.preventDefault(); depth++; zone.classList.add('on'); });
  window.addEventListener('dragover', (e) => { if (isFile(e)) e.preventDefault(); });
  window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; zone.classList.remove('on'); } });
  window.addEventListener('drop', (e) => {
    if (!isFile(e)) return;
    e.preventDefault();
    depth = 0;
    zone.classList.remove('on');
    const f = Array.from(e.dataTransfer.files).find((x) => /^image\//.test(x.type));
    if (f) useOwnPhoto(f, true);
  });
}
// the view you picked on an earlier visit (?view=<id> picks one), else a different one each visit
async function startPhoto() {
  try {
    const list = await (await fetch('assets/views/views.json')).json();
    views = [SQUARE, ...list.map((v) => Object.assign(v, { name: t('v.' + v.id) }))];
  } catch (_) { /* only the square */ }
  const Qs = new URLSearchParams(location.search);
  let want = Qs.has('square') ? 'square' : Qs.get('view');
  if (!want && !Qs.has('new')) {
    // the view (and weather) your kept window had (kept apart from the pane itself, so the photo
    // can start downloading before the pane is unpacked)
    let p = null;
    try { p = JSON.parse(localStorage.getItem(PANE_VIEW_KEY) || 'null'); } catch (_) { /* no storage */ }
    if (p && p.view && (p.view === 'square' || p.view === 'own' || views.some((v) => v.id === p.view))) {
      want = p.view;
      if (p.weather) setWeather(want, p.weather, true);
    }
  }
  if (!want) try { want = localStorage.getItem(VIEW_KEY); } catch (_) { /* no storage */ }
  if (!want && (await MyPhoto.saved.get())) want = 'own';     // chosen before views were kept this way
  if (!want) want = views[Math.floor(Math.random() * views.length)].id;
  scene.setWeather(weatherFor(want));       // before the photo arrives, so nothing falls that shouldn't
  if (want === 'own') {
    const blob = await MyPhoto.saved.get();
    if (blob) return useOwnPhoto(blob, false);
    want = 'square';
  }
  return useView(want);
}
// the window came from the cloud (kept on another device): its view and weather, once the first
// photo is up
async function cloudView(rec) {
  try {
    await photoP;
    if (!rec.view) return;
    try { localStorage.setItem(PANE_VIEW_KEY, JSON.stringify({ view: rec.view, weather: rec.weather })); } catch (_) { /* private mode */ }
    if (rec.view === 'own') {
      const blob = await Account.pullPhoto();
      if (!blob) return;
      await MyPhoto.saved.set(blob);
      await useOwnPhoto(blob, false);
    } else if (rec.view !== viewId && (rec.view === 'square' || views.some((v) => v.id === rec.view))) await useView(rec.view);
    if (rec.weather) setWeather(viewId, rec.weather, true);
    renderViewMenu();
  } catch (e) { console.warn('cloud view', e); }
}

// Snow crystals are baked offline (bake/, Gravner-Griffeath model) into one atlas image.
let crystalAtlas = null;
async function loadCrystals() {
  const t0 = performance.now();
  try {
    const [manifest, blob] = await Promise.all([
      fetch('assets/crystals/manifest.json').then((r) => r.json()),
      fetch('assets/crystals/atlas.png').then((r) => { if (!r.ok) throw new Error('atlas.png ' + r.status); return r.blob(); }),
    ]);
    crystalAtlas = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    renderer?.uploadCrystalAtlas(crystalAtlas);
    for (let i = 0; i < manifest.count; i++) crystals.tileReady(i);
    if (DEBUG) console.log(`[crystal] atlas loaded: ${manifest.count} crystals, ${blob.size} bytes, ${(performance.now() - t0).toFixed(0)} ms`);
  } catch (e) {
    console.warn('snow crystal atlas not loaded', e);
  }
}

function startGL() {
  renderer = new Renderer(gl, { mobile: MOBILE });
  renderer.onReadback = onReadback;
  if (crystalAtlas) renderer.uploadCrystalAtlas(crystalAtlas);
  if (photoImgs.photo) renderer.uploadPhoto(photoImgs.photo, 'photo');
  if (photoImgs.aux) renderer.uploadPhoto(photoImgs.aux, 'aux');
  if (DEBUG) window.__fog = { get hearth() { return hearth; }, renderer, drops, field, world, gl, scene, crystals, air, gust: () => scene.gust() };
  applySize(true);
  last = 0;
  raf = requestAnimationFrame(loop);
}

let input;
try {
  if (DEBUG) dbg.style.display = 'block';
  if (matchMedia('(pointer: coarse)').matches) hooks.touch();
  gl = createContext(canvas);
  input = new Input(canvas, btn, hooks);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    cancelAnimationFrame(raf);
    raf = 0;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      field.valid = false;
      startGL();
    } catch (e) { report(e); }
  });
  document.addEventListener('visibilitychange', () => { last = 0; if (!document.hidden) loadHearth(); });
  // back from the fireplace page (bfcache), or it changed in another tab
  window.addEventListener('pageshow', (e) => { if (e.persisted) loadHearth(); });
  window.addEventListener('storage', (e) => { if (e.key === FIRE_KEY) loadHearth(); });
  // start the downloads first: compiling the shaders takes a moment, the photo can arrive meanwhile
  photoP = startPhoto();
  loadCrystals();
  loadHearth();
  startGL();
} catch (e) {
  report(e);
}

// Fullscreen: the page becomes the window. In fullscreen the buttons fade out after a few quiet
// seconds and come back on any movement (the cursor stays: you draw with it). iPhone Safari has no
// element fullscreen, so the button stays hidden there (adding to the home screen does the same).
const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
function toggleFullscreen() {
  const d = document.documentElement;
  if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else {
    const req = d.requestFullscreen || d.webkitRequestFullscreen;
    if (req) Promise.resolve(req.call(d, { navigationUI: 'hide' })).catch(() => {});
  }
}
{
  const fb = document.getElementById('full');
  const d = document.documentElement;
  if (d.requestFullscreen || d.webkitRequestFullscreen) {
    fb.hidden = false;
    fb.addEventListener('click', toggleFullscreen);
    let timer = 0;
    const wake = () => {
      document.body.classList.remove('idle');
      clearTimeout(timer);
      if (fsEl() && viewMenu.hidden) timer = setTimeout(() => { if (viewMenu.hidden) document.body.classList.add('idle'); }, 2500);
    };
    const changed = () => {
      const on = !!fsEl();
      fb.textContent = on ? t('fullExit') : t('full');
      wake();
    };
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('webkitfullscreenchange', changed);
    for (const ev of ['pointermove', 'pointerdown', 'keydown']) window.addEventListener(ev, wake, { passive: true });
  }
}

// ---- keep your window: saved every so often while you use it, and when you leave the page
async function keepPane() {
  if (!paneDirty || paneBusy || !renderer || !seeded || gl.isContextLost()) return;
  if (!document.hidden && input && input.strokes.size) return;    // not mid-stroke: try again next time
  paneDirty = false;
  paneBusy = true;
  try {
    const st = renderer.readState();
    const D = [];
    for (const d of drops.list) if (!d.dead) D.push(d.x, d.y, d.r, d.rc, d.seed, d.grow);
    const rec = st && await Pane.save(st, { cssW: size.cssW, cssH: size.cssH, view: viewId, weather: scene.weather, drops: new Float32Array(D) });
    if (rec) {
      try { localStorage.setItem(PANE_VIEW_KEY, JSON.stringify({ view: viewId, weather: scene.weather })); } catch (_) { /* private mode */ }
      Account.pushPane(rec, document.hidden);
    }
  } catch (e) {
    console.warn('pane not kept', e);
  } finally {
    paneBusy = false;
  }
}
setInterval(keepPane, 12000);
document.addEventListener('visibilitychange', () => { if (document.hidden) keepPane(); });
addEventListener('pagehide', keepPane);
if (DEBUG) window.__keepPane = () => { paneDirty = true; return keepPane(); };

// ---- 登录: signed in, your window goes with your Google account. Just signed in: a newer window kept
// in the cloud (from another device) replaces this one (the page reloads into it); otherwise this one
// goes up.
Account.setup(async (what, cloudAt) => {
  if (what === 'deleted') { say(t('acct.deleted'), 5000); return; }
  const local = await Pane.raw().catch(() => null);
  if (cloudAt && (!local || cloudAt > local.at)) {
    say(t('acct.back'), 5000);
    paneBusy = true;            // leaving: this pane must not be kept over the newer one
    setTimeout(() => location.reload(), 900);
    return;
  }
  say(t('acct.hello'), 5000);
  if (local) Account.pushPane(local, true);
  else if (interacted) { paneDirty = true; keepPane(); }
});

// ---- 复原 (and R): a clean pane again - even fog everywhere, no oily traces of what was drawn, the
// runs and big drops gone (only a fresh scatter of small ones)
function refogAll() {
  if (!renderer || !seeded) return;
  renderer.refog(true);
  drops.seed(size.cssW, size.cssH, null);
  hooks.interacted();
}
document.getElementById('reset').addEventListener('click', refogAll);

// ---- 分享: a picture of your window as it is now (your drawing, the fog, the view) with the photo's
// credit and the address on it, shown in a small panel: share (where the system can), save, copy
// the picture, or copy a link that opens the same view and weather.
let snapWanted = false;
const shareBtn = document.getElementById('share');
const box = document.getElementById('sharebox');
const boxImg = box.querySelector('img');
const flash = document.getElementById('flash');
// drop the class once it has played, or Safari can replay the flash when the page comes back
flash.addEventListener('animationend', () => flash.classList.remove('on'));
let shot = null;            // { blob, url, name }
shareBtn.addEventListener('click', () => { snapWanted = true; });

function shareLink() {
  const u = new URL('https://fog.liko.page/');
  if (viewId !== 'own') u.searchParams.set('view', viewId);
  u.searchParams.set('weather', scene.weather);
  return u.toString();
}
function snap() {
  const W = canvas.width, H = canvas.height;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.drawImage(canvas, 0, 0);
  // a soft band at the bottom so the words read on any view
  const k = W / size.cssW;
  const g = x.createLinearGradient(0, H - 46 * k, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,.45)');
  x.fillStyle = g;
  x.fillRect(0, H - 46 * k, W, 46 * k);
  x.textBaseline = 'bottom';
  x.font = `${Math.round(11 * k)}px -apple-system, "Helvetica Neue", sans-serif`;
  x.fillStyle = 'rgba(255, 238, 222, .6)';
  if (credit.style.display !== 'none') x.fillText(credit.textContent, 12 * k, H - 10 * k);
  x.textAlign = 'right';
  x.font = `${Math.round(13 * k)}px -apple-system, "PingFang SC", "Hiragino Sans", "Helvetica Neue", sans-serif`;
  x.fillStyle = 'rgba(255, 238, 222, .85)';
  x.fillText(`${t('win.title')} · fog.liko.page`, W - 12 * k, H - 10 * k);
  // and where the maker's games are, for whoever the picture reaches
  x.font = `${Math.round(10.5 * k)}px -apple-system, "PingFang SC", "Hiragino Sans", "Helvetica Neue", sans-serif`;
  x.fillStyle = 'rgba(255, 238, 222, .55)';
  x.fillText(`${t('win.moreGames')} · matsuri.games`, W - 12 * k, H - 28 * k);
  flash.classList.remove('on'); void flash.offsetWidth; flash.classList.add('on');
  c.toBlob((blob) => {
    if (!blob) return;
    if (shot) URL.revokeObjectURL(shot.url);
    const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
    shot = { blob, url: URL.createObjectURL(blob),
      name: `fog-window-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.jpg` };
    boxImg.src = shot.url;
    openBox();
  }, 'image/jpeg', 0.92);
}
function openBox() {
  const file = new File([shot.blob], shot.name, { type: 'image/jpeg' });
  box.querySelector('[data-act=share]').hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
  box.querySelector('[data-act=copy]').hidden = !(window.ClipboardItem && navigator.clipboard && navigator.clipboard.write);
  box.querySelector('.note').textContent = viewId === 'own' ? t('sh.ownNote') : '';
  box.hidden = false;
}
function closeBox() { box.hidden = true; }
function done(msg, el) {
  const b = el.closest('button');
  const was = b.textContent;
  b.textContent = msg;
  b.classList.add('ok');
  setTimeout(() => { b.textContent = was; b.classList.remove('ok'); }, 1600);
}
box.addEventListener('click', async (e) => {
  if (e.target === box) return closeBox();
  const b = e.target.closest('[data-act]');
  if (!b || !shot) return;
  const act = b.dataset.act;
  try {
    if (act === 'close') closeBox();
    else if (act === 'share') {
      const file = new File([shot.blob], shot.name, { type: 'image/jpeg' });
      await navigator.share({ files: [file], text: t('sh.text') + ' ' + shareLink() });
    } else if (act === 'save') {
      const a = document.createElement('a');
      a.href = shot.url;
      a.download = shot.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      done(t('sh.savedOk'), b);
    } else if (act === 'copy') {
      // the clipboard takes PNG
      const png = await new Promise((r) => { const i = new Image(); i.onload = () => {
        const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
        c.getContext('2d').drawImage(i, 0, 0); c.toBlob(r, 'image/png'); }; i.src = shot.url; });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      done(t('sh.copiedOk'), b);
    } else if (act === 'link') {
      await navigator.clipboard.writeText(shareLink());
      done(t('sh.linkOk'), b);
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;      // closed the share sheet
    console.warn('share', err);
    if (act === 'link') prompt('', shareLink());
  }
});
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) closeBox(); });
