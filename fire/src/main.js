// Fireplace: a baked hearth relit in real time by a simulated fire.
import {
  GLError, createContext, createProgram, setUniforms, createTarget, deleteTarget, InstanceBatch,
  enableFloatTargets, showError,
} from '../../src/gl.js';
import { FULLSCREEN_VS, DOWN_FS, UP_FS } from '../../src/shaders.js';
import * as S from './shaders.js';
import { FireSim, DOMAIN } from './sim.js';
import { Logs, WOODS } from './logs.js';
import { Sparks } from './sparks.js';
import { LogMeshes } from './mesh.js';
import { FireAudio } from './audio.js';
import { LANG, t, applyStatic, langSwitch } from '../../src/i18n.js';
import * as Hits from '../../src/hits.js';

applyStatic();
langSwitch();
Hits.start('fire');
document.title = LANG === 'en' ? 'Fireplace' : t('fire.title') + ' · Fireplace';

const Q = new URLSearchParams(location.search);
const MOBILE = Q.has('mobile') || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900);
const DEBUG = Q.has('debug');
const canvas = document.getElementById('c');
const hint = document.getElementById('hint');
const dbg = document.getElementById('debug');

const params = {
  exposure: 0.30, flameGain: 9, flameLight: 1.25, emberLight: 1.0, room: 1.2, fire: 1.0,
  bloom: 0.5, glare: 0.25, bloomThreshold: 1.6, grain: 0.03, haze: 0.0016,
};

let gl, P, sim, hearth, logs, sparks, mesh = null, audio = null;
let T = null, W = 0, H = 0, cssW = 0, cssH = 0, view = [0, 0, 1, 1];
const tex = {};
let camPos, camRot, tanHalf;
let frame = 0, time = 0, fade = 0, debugView = 0, switching = false;
const Z0 = Q.has('zoom') ? Math.min(1, Math.max(0, parseFloat(Q.get('zoom')) || 0)) : 0.62;
let zoom = Z0, zoomTarget = Z0;     // 0: close on the fire, 1: the whole room

async function image(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

function upload(img, { grey = false, mips = false } = {}) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  if (grey) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, img);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
  if (mips) gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

// ---------------------------------------------------------------- camera
function setupCamera() {
  const m = hearth.cam_to_world;
  camPos = hearth.cam_pos;
  camRot = new Float32Array([m[0][0], m[1][0], m[2][0], m[0][1], m[1][1], m[2][1], m[0][2], m[1][2], m[2][2]]);
  tanHalf = hearth.tan_half;
}

// world -> [clip x, clip y, view depth]
export function project(p) {
  const x = p[0] - camPos[0], y = p[1] - camPos[1], z = p[2] - camPos[2];
  const cx = camRot[0] * x + camRot[1] * y + camRot[2] * z;
  const cy = camRot[3] * x + camRot[4] * y + camRot[5] * z;
  const cz = camRot[6] * x + camRot[7] * y + camRot[8] * z;
  const mx = 0.5 + cx / -cz / (2 * tanHalf), my = 0.5 - cy / -cz / (2 * tanHalf);
  return [((mx - view[0]) / view[2]) * 2 - 1, 1 - ((my - view[1]) / view[3]) * 2, -cz];
}

// css pixel -> world point on the plane y = planeY
function unproject(px, py, planeY = 0.21) {
  const mx = view[0] + (px / cssW) * view[2], my = view[1] + (py / cssH) * view[3];
  const c = [(mx - 0.5) * 2 * tanHalf, (0.5 - my) * 2 * tanHalf, -1];
  const d = [0, 1, 2].map((i) => camRot[i] * c[0] + camRot[3 + i] * c[1] + camRot[6 + i] * c[2]);
  const t = (planeY - camPos[1]) / d[1];
  return [camPos[0] + d[0] * t, planeY, camPos[2] + d[2] * t];
}

// Which part of the wide master frame is on screen. Zoomed in it is the close-up frame around
// the firebox, zoomed out as much of the room as the screen shape allows.
function setView() {
  const asp = W / H, k = hearth.tan_half / hearth.tan_half_close, cc = hearth.close_center;
  let cw, ch;
  if (asp >= 1) { ch = Math.min(0.60, 1 / asp); cw = ch * asp; } else { cw = Math.min(0.62, asp); ch = Math.min(1, cw / asp); cw = ch * asp; }
  const close = { w: cw / k, h: ch / k, x: cc[0], y: cc[1] + (Math.min(1 - ch / 2, Math.max(ch / 2, 0.515)) - 0.5) / k };
  const ww = Math.min(1, asp), wh = ww / asp;
  const wide = { w: ww, h: wh, x: 0.5, y: Math.min(1 - wh / 2, Math.max(wh / 2, asp >= 1 ? 0.535 : 0.5)) };
  const w = Math.exp(Math.log(close.w) + (Math.log(wide.w) - Math.log(close.w)) * zoom);
  const t = wide.w > close.w ? (w - close.w) / (wide.w - close.w) : 0;
  const h = w / asp;
  view = [close.x + (wide.x - close.x) * t - w / 2, close.y + (wide.y - close.y) * t - h / 2, w, h];
  viewScale = close.w / w;
}
let viewScale = 1;

// ---------------------------------------------------------------- targets
function resize() {
  cssW = window.innerWidth; cssH = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  const maxPx = MOBILE ? 2.2e6 : 5.2e6;
  if (cssW * cssH * dpr * dpr > maxPx) dpr = Math.sqrt(maxPx / (cssW * cssH));
  W = Math.max(2, Math.round(cssW * dpr)); H = Math.max(2, Math.round(cssH * dpr));
  canvas.width = W; canvas.height = H;
  setView();

  if (T) for (const k in T) (Array.isArray(T[k]) ? T[k] : [T[k]]).forEach((t) => deleteTarget(gl, t));
  T = {};
  T.comp = createTarget(gl, W, H, { label: 'composite' });
  T.logs = createTarget(gl, W, H, { label: 'logs' });
  T.logs.depth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, T.logs.depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, W, H);
  gl.bindFramebuffer(gl.FRAMEBUFFER, T.logs.fbo);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, T.logs.depth);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  T.bl = [];
  for (let i = 0, w = W, h = H; i < 7; i++) { w = Math.max(1, Math.ceil(w / 2)); h = Math.max(1, Math.ceil(h / 2)); T.bl.push(createTarget(gl, w, h, { label: 'bloom ' + i })); }
  T.glare = createTarget(gl, T.bl[3].w, T.bl[3].h, { label: 'glare' });
}

const empty = () => gl.__empty || (gl.__empty = gl.createVertexArray());
function fullscreen(target, prog, uniforms) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
  gl.viewport(0, 0, target ? target.w : W, target ? target.h : H);
  setUniforms(gl, prog, uniforms);
  gl.bindVertexArray(empty());
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindVertexArray(null);
}

// ---------------------------------------------------------------- input
const pointers = new Map();
const push = new Float32Array(16), pushF = new Float32Array(16);
let spaceBlow = false, lastPointer = null;

function onDown(e) {
  try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic or already released pointer */ }
  pinch = 0;
  lastPointer = { x: e.clientX, y: e.clientY };
  if (!held && overBasket(e.clientX, e.clientY)) addLog(true);
  if (held) { held.armed = true; return; }
  const w = unproject(e.clientX, e.clientY);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, w, vx: 0, vz: 0, still: 0, t: performance.now() });
  hint.classList.add('gone');
  audio?.resume();
}
function onMove(e) {
  lastPointer = { x: e.clientX, y: e.clientY };
  const p = pointers.get(e.pointerId);
  if (!p) return;
  if (pointers.size === 2) {
    // two fingers: pinch to move between the fire and the room
    const [a, b] = [...pointers.values()];
    const o = a === p ? b : a;
    const d = Math.hypot(e.clientX - o.x, e.clientY - o.y);
    if (pinch > 0) zoomTarget = Math.min(1, Math.max(0, zoomTarget - Math.log(d / pinch) * 0.9));
    pinch = d;
    p.x = e.clientX; p.y = e.clientY; p.still = 0;
    return;
  }
  const w = unproject(e.clientX, e.clientY);
  const now = performance.now(), dt = Math.max(4, now - p.t) / 1000;
  p.vx = 0.6 * p.vx + 0.4 * (w[0] - p.w[0]) / dt;
  p.vz = 0.6 * p.vz + 0.4 * (w[2] - p.w[2]) / dt;
  if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 3) p.still = 0;
  p.x = e.clientX; p.y = e.clientY; p.w = w; p.t = now;
}
function onUp(e) {
  pointers.delete(e.pointerId); pinch = 0;
  if (held && held.armed) dropHeld();
}
let pinch = 0;

function gatherInput(dt) {
  push.fill(0); pushF.fill(0);
  let i = 0, blowing = 0, blowX = 0;
  const inBox = (w) => Math.abs(w[0]) < 0.42 && w[2] > 0.0 && w[2] < 0.75;
  for (const p of pointers.values()) {
    if (i >= 4 || pointers.size > 1) break;
    p.still += dt;
    p.vx *= Math.exp(-dt * 8); p.vz *= Math.exp(-dt * 8);
    const speed = Math.hypot(p.vx, p.vz);
    if (!inBox(p.w)) continue;
    if (p.still > 0.22) {
      // holding still: blowing on the fire from the front
      const k = Math.min(1, (p.still - 0.22) * 2.5);
      push.set([p.w[0], Math.max(0.06, p.w[2] - 0.02), 0.13, 0], i * 4);
      pushF.set([(Math.random() - 0.5) * 10 * k, 7 * k, 0, 0], i * 4);
      blowing = Math.max(blowing, k); blowX = p.w[0];
    } else {
      const c = Math.min(1, 4 / (speed + 1e-3));
      push.set([p.w[0], p.w[2], 0.075, 0.6], i * 4);
      pushF.set([p.vx * c * 28, p.vz * c * 28, 0, 0], i * 4);
      // the poker knocks sparks off whatever it drags through
      if (speed > 0.35 && Math.random() < dt * 30 * Math.min(1, speed)) {
        const heat = hotAt(p.w);
        if (heat > 0.15) sparks.emit([p.w[0], 0.2 + (Math.random() - 0.5) * 0.1, p.w[2]], 1 + (Math.random() * 3 * heat | 0), 0.7 + 0.5 * heat);
      }
    }
    i++;
  }
  if (spaceBlow && i < 4) {
    const w = lastPointer ? unproject(lastPointer.x, lastPointer.y) : [0, 0.21, 0.12];
    const x = inBox(w) ? w[0] : 0;
    push.set([x, 0.10, 0.16, 0], i * 4);
    pushF.set([(Math.random() - 0.5) * 10, 7, 0, 0], i * 4);
    blowing = 1; blowX = x;
  }
  if (blowing > 0) {
    logs.blow = Math.min(1, logs.blow + dt * 2.6 * blowing);
    logs.blowX = blowX;
    if (Math.random() < dt * 22 * logs.blow) sparks.emit([blowX + (Math.random() - 0.5) * 0.3, 0.2, 0.07 + Math.random() * 0.08], 1, 0.8);
  }
  return blowing;
}

// how hot the fire is near a world point (coals or a burning log): decides whether poking throws sparks
function hotAt(w) {
  let h = w[2] < 0.13 ? Math.max(...logs.bed) * 0.8 : 0;
  for (const l of logs.list) {
    const p = logs.pose(l);
    const t = Math.max(0, Math.min(1, (w[0] - p.a[0]) / (p.b[0] - p.a[0] || 1e-3)));
    const z = p.a[2] + (p.b[2] - p.a[2]) * t;
    if (Math.abs(w[2] - z) < p.r + 0.04) h = Math.max(h, l.glow + 0.5 * l.flame);
  }
  return Math.min(1, h);
}

// Adding a log: it comes to your hand (the pointer); click or lift your finger over the fire
// to drop it there. Escape puts it back.
let held = null;
const HOLD_Y = -0.03;     // just in front of the opening
const BASKET = [-0.98, -0.62, 0.12];      // the firewood basket in the room (see bake/fire/scene.py)
function holdPos() {
  if (!lastPointer) return [0, HOLD_Y, 0.5];
  // carried from the basket the log is out in the room; near the fire it is just in front of the opening
  let y = HOLD_Y, w;
  for (let k = 0; k < 3; k++) {
    w = unproject(lastPointer.x, lastPointer.y, y);
    const t = Math.min(1, Math.max(0, (Math.abs(w[0]) - 0.5) / 0.45));
    y = HOLD_Y + (BASKET[1] - HOLD_Y) * t * t * (3 - 2 * t);
  }
  return [Math.max(-1.6, Math.min(1.6, w[0])), y, Math.max(0.10, Math.min(1.0, w[2]))];
}
function overBasket(px, py) {
  const c = project(BASKET), e = project([BASKET[0] + 0.3, BASKET[1], BASKET[2]]);
  const sx = (c[0] * 0.5 + 0.5) * cssW, sy = (0.5 - c[1] * 0.5) * cssH, r = Math.abs(e[0] - c[0]) * 0.5 * cssW;
  return Math.hypot(px - sx, (py - sy) * 1.4) < r;
}
function addLog(fromBasket) {
  if (held || logs.freeSlot() < 0) return;
  held = logs.hold(fromBasket === true ? BASKET.slice() : holdPos());
  if (!held) return;
  updateButtons();
  hint.textContent = `${t('wood.' + held.wood)}${t('sep')}${t('wood.' + held.wood + 'N')} · ${t('fire.place')}`;
  hint.classList.remove('gone');
}
function dropHeld() {
  if (!held) return;
  // let go out in the room: it goes back to the basket
  const at = holdPos();
  if (Math.abs(at[0]) > 0.62) { cancelHeld(); return; }
  logs.release(held, at);
  held = null;
  hint.classList.add('gone');
  updateButtons();
}
function cancelHeld() {
  if (!held) return;
  logs.list.splice(logs.list.indexOf(held), 1);
  held = null;
  hint.classList.add('gone');
  updateButtons();
}
function updateButtons() {
  document.getElementById('add').disabled = !!held || logs.freeSlot() < 0;
  updateCold();
}
// a cold hearth offers a light, and says what to do
let wasCold = false;
function updateCold() {
  const cold = logs.cold(), btn = document.getElementById('light');
  btn.hidden = !(cold && logs.list.some((l) => !l.held));
  if (cold && !wasCold && !held) { hint.textContent = t('fire.out'); hint.classList.remove('gone'); }
  if (!cold && wasCold) hint.classList.add('gone');
  wasCold = cold;
}

// ---------------------------------------------------------------- events from the fire
function handleEvents() {
  for (const e of logs.events) {
    if (e.type === 'pop') {
      sparks.emit(e.pos, 2 + (Math.random() * 7 * e.power | 0), 0.8 + e.power);
      audio?.pop(e.power);
    } else if (e.type === 'land' || e.type === 'settle' || e.type === 'collapse') {
      const n = e.type === 'collapse' ? 46 : e.type === 'land' ? 34 : 14;
      for (let k = 0; k < n; k++) {
        const t = Math.random();
        sparks.emit([e.a[0] + (e.b[0] - e.a[0]) * t, e.a[1] + (e.b[1] - e.a[1]) * t, e.a[2] + (e.b[2] - e.a[2]) * t - 0.03], 1, 0.9 + 0.6 * e.power, 0.02);
      }
      audio?.thud(e.power);
      kick = Math.max(kick, e.power);
      updateButtons();
    }
  }
  logs.events.length = 0;
}
const SAVE_KEY = 'fireplace-state-v1';
const SIM_DT = 1 / 120;
let simAcc = 0, simTime = 0;
let kick = 0;      // a falling log pushes the flames aside for a moment

// ---------------------------------------------------------------- frame
const sparkBatch = { b: null };
let last = 0, fps = 60;

function tick(now) {
  requestAnimationFrame(tick);
  const real = Math.min(0.1, (now - last) / 1000 || 1 / 60);
  last = now;
  fps += (1 / real - fps) * 0.05;
  const dt = Math.max(1 / 120, Math.min(1 / 30, real));
  time += dt;
  frame++;

  if (Math.abs(zoomTarget - zoom) > 1e-4) { zoom += (zoomTarget - zoom) * (1 - Math.exp(-dt * 6)); setView(); }
  if (held) held.held = holdPos().map((v, i) => held.held[i] + (v - held.held[i]) * Math.min(1, dt * 14));
  gatherInput(dt);
  logs.update(dt);
  handleEvents();
  if (kick > 0.01) {
    // free slot 3 of the push list for the blast of a landing log
    push.set([0, 0.2, 0.3, 0], 12);
    pushF.set([(Math.random() - 0.5) * 30 * kick, -14 * kick, 0, 0], 12);
    kick *= Math.exp(-dt * 9);
  }
  const bed = logs.bedHeat();
  const bedMean = (bed[0] + bed[1] + bed[2]) / 3;
  // the fire is tuned for a fixed step: run as many as the frame needs (a 30 fps frame takes four)
  simAcc = Math.min(simAcc + real, SIM_DT * (MOBILE ? 3 : 4));
  for (; simAcc >= SIM_DT * 0.999; simAcc -= SIM_DT) {
    simTime += SIM_DT;
    sim.step(SIM_DT, { time: simTime, bed: bedMean, logA: logs.logA, logB: logs.logB, logC: logs.logC, logN: logs.n, push, pushF });
  }
  audio?.update(dt, logs, bedMean);

  const nL = sim.layers.length;
  const st = (i) => sim.state(Math.min(i, nL - 1));
  const simU = { uSt0: st(0), uSt1: st(1), uSt2: st(2), uSt3: st(3), uLayers: nL, uOrigin: [DOMAIN.x0, DOMAIN.z0], uSize: DOMAIN.size };
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);
  fullscreen(T.light, P.light, simU);

  // logs
  gl.bindFramebuffer(gl.FRAMEBUFFER, T.logs.fbo);
  gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 0);
  gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const camU = { uView: view, uCamPos: camPos, uCamRot: camRot, uTanHalf: tanHalf };
  const emberW = bed.map((b) => b * b * params.emberLight);
  if (mesh) mesh.draw(logs, Object.assign({ uLight: T.light.tex, uEmberW: emberW, uFlameLight: params.flameLight, uTime: time, uBlow: logs.blow, uRoom: params.room }, camU));
  gl.disable(gl.DEPTH_TEST);

  // a change of style dips to dark, swaps the hearth, and comes back up
  fade = switching ? Math.max(0, fade - dt / 0.3) : Math.min(1, fade + dt / (frame > 200 ? 0.9 : 1.8));
  const p4 = sim.planes.concat([0, 0, 0, 0]).slice(0, 4);
  fullscreen(T.comp, P.compose, Object.assign({
    uBase: tex.base, uRoom: tex.room, uShare: tex.share, uDepth: tex.depth, uCoal: tex.coal,
    uBaseW: tex.baseW, uRoomW: tex.roomW, uShareW: tex.shareW,
    uScaleCW: [hearth.c.base_scale, hearth.c.room_scale, hearth.w.base_scale, hearth.w.room_scale],
    uClose: [hearth.close_center[0], hearth.close_center[1], hearth.tan_half / hearth.tan_half_close],
    uTiles: [hearth.c.share_tile, hearth.w.share_tile],
    uLight: T.light.tex, uLogs: T.logs.tex, uPlaneY: p4, uStTexel: [1 / sim.n, 1 / sim.n],
    uRoomLevel: params.room, uFireLevel: params.fire,
    uDepthRange: hearth.depth_range, uCoalRect: hearth.coal_rect, uEmberW: emberW, uBedHeat: bed,
    uBlow: logs.blow, uTime: time, uFlameGain: params.flameGain, uFlameLight: params.flameLight, uHaze: params.haze,
    uSmokeLit: Math.min(1.5, 0.15 + logs.totalFlame() * 0.5),
    uDebug: debugView,
  }, simU, camU));

  // sparks
  sparks.update(dt, time, project, H / viewScale, Math.min(1, logs.totalFlame() / 2 + 0.2));
  if (sparks.count) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.comp.fbo);
    gl.viewport(0, 0, W, H);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    sparkBatch.b.upload(sparks.data, sparks.count);
    setUniforms(gl, P.spark, { uAspect: W / H });
    sparkBatch.b.draw(sparks.count);
    gl.disable(gl.BLEND);
  }

  // bloom
  fullscreen(T.bl[0], P.down, { uSrc: T.comp.tex, uTexel: [1 / W, 1 / H], uThreshold: params.bloomThreshold, uCompress: 0 });
  for (let i = 1; i < T.bl.length; i++) fullscreen(T.bl[i], P.down, { uSrc: T.bl[i - 1].tex, uTexel: [1 / T.bl[i - 1].w, 1 / T.bl[i - 1].h], uThreshold: -1, uCompress: 0 });
  // the widest levels alone make the soft glow that fills the room
  fullscreen(T.glare, P.up, { uSrc: T.bl[5].tex, uTexel: [1 / T.bl[5].w, 1 / T.bl[5].h], uGain: 1 });
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  for (let i = T.bl.length - 1; i > 0; i--) fullscreen(T.bl[i - 1], P.up, { uSrc: T.bl[i].tex, uTexel: [1 / T.bl[i].w, 1 / T.bl[i].h], uGain: 1 });
  gl.disable(gl.BLEND);

  fullscreen(null, P.final, {
    uC: T.comp.tex, uBloom: T.bl[0].tex, uGlare: T.glare.tex, uRes: [W, H],
    uBloomStr: params.bloom * 0.12, uGlareStr: params.glare, uExposure: params.exposure * fade * fade,
    uGrain: params.grain, uSeed: frame % 4096,
  });

  if (window.__fire.onFrame) window.__fire.onFrame(canvas, now);      // hook for capturing stills / loops
  if (DEBUG && frame % 20 === 0) {
    dbg.style.display = 'block';
    dbg.textContent = `${fps.toFixed(0)} fps  ${W}x${H}  sim ${sim.n} x${nL}  sparks ${sparks.count}\n` +
      logs.list.map((l) => `log${l.slot} ign ${l.ignite.toFixed(2)} vol ${l.vol.toFixed(2)} flame ${l.flame.toFixed(2)} glow ${l.glow.toFixed(2)} mass ${l.mass.toFixed(2)}`).join('\n') +
      `\nbed ${logs.bed.map((b) => b.toFixed(2)).join(' ')}  blow ${logs.blow.toFixed(2)}`;
  }
}

// ---------------------------------------------------------------- fireplace styles
// Each style is its own Blender bake (bake/fire/scene.py --style=...) around the same firebox, so
// the fire, logs and coals carry over unchanged when you switch.
const STYLES = ['classic', 'stone', 'marble', 'modern'].map((k) => [k, t('st.' + k)]);
const STYLE_KEY = 'fireplace-style';
let style = (() => {
  const want = Q.get('style') || (() => { try { return localStorage.getItem(STYLE_KEY); } catch (_) { return null; } })();
  return STYLES.some(([k]) => k === want) ? want : 'classic';
})();
async function fetchStyle(name) {
  const dir = `assets/styles/${name}/`;
  const big = !MOBILE && gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 4096;
  const sz = big ? 3072 : 2048;
  const [h, ...imgs] = await Promise.all([
    fetch(dir + 'hearth.json').then((r) => { if (!r.ok) throw new Error(`${dir}hearth.json: ${r.status}`); return r.json(); }),
    image(`${dir}c_base_${sz}.webp`), image(`${dir}c_room_2048.webp`), image(`${dir}c_share.jpg`),
    image(`${dir}w_base_${sz}.webp`), image(`${dir}w_room_${sz}.webp`), image(`${dir}w_share.jpg`),
    image(`${dir}depth_1024.png`), image(`${dir}coals.png`),
  ]);
  return { name, h, imgs };
}
function applyStyle({ h, imgs }) {
  const [base, room, share, baseW, roomW, shareW, depth, coal] = imgs;
  for (const k of ['base', 'room', 'share', 'baseW', 'roomW', 'shareW', 'depth', 'coal']) if (tex[k]) gl.deleteTexture(tex[k]);
  tex.base = upload(base, { mips: true }); tex.room = upload(room, { mips: true });
  tex.baseW = upload(baseW, { mips: true }); tex.roomW = upload(roomW, { mips: true }); tex.shareW = upload(shareW, { grey: true });
  tex.share = upload(share, { grey: true }); tex.depth = upload(depth, { grey: true }); tex.coal = upload(coal);
  for (const b of imgs) b.close?.();
  hearth = h;
}
function setupStyles() {
  const btn = document.getElementById('style'), menu = document.getElementById('styles');
  const label = () => { btn.textContent = innerWidth < 600 ? t('fire.style') : t('fire.style') + ' · ' + STYLES.find(([k]) => k === style)[1];   };   // phones: just the word
  menu.innerHTML = STYLES.map(([k, n]) => `<button type="button" data-style="${k}">${n}</button>`).join('');
  const mark = () => menu.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.style === style));
  label(); mark();
  btn.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) menu.hidden = true; });
  menu.addEventListener('click', async (e) => {
    const k = e.target.dataset && e.target.dataset.style;
    if (!k || k === style || switching) return;
    menu.hidden = true;
    switching = true;
    const prev = style;
    style = k; label(); mark();
    try {
      const [next] = await Promise.all([fetchStyle(k), new Promise((r) => setTimeout(r, 320))]);
      if (style === k) applyStyle(next);
      try { localStorage.setItem(STYLE_KEY, k); } catch (_) { /* private mode */ }
    } catch (err) {
      console.warn('style failed', err);
      style = prev; label(); mark();
    }
    switching = false;
  });
}

// ---------------------------------------------------------------- start
async function start() {
  gl = createContext(canvas);
  enableFloatTargets(gl);
  const prog = (n, vs, fs) => createProgram(gl, n, vs, fs);
  P = {
    curl: prog('curl', FULLSCREEN_VS, S.CURL_FS), step: prog('step', FULLSCREEN_VS, S.STEP_FS),
    div: prog('div', FULLSCREEN_VS, S.DIV_FS), jacobi: prog('jacobi', FULLSCREEN_VS, S.JACOBI_FS),
    copy: prog('copy', FULLSCREEN_VS, S.COPY_FS), grad: prog('grad', FULLSCREEN_VS, S.GRAD_FS),
    light: prog('light', FULLSCREEN_VS, S.LIGHT_FS), compose: prog('compose', FULLSCREEN_VS, S.COMPOSE_FS),
    spark: prog('spark', S.SPARK_VS, S.SPARK_FS), final: prog('final', FULLSCREEN_VS, S.FINAL_FS),
    down: prog('down', FULLSCREEN_VS, DOWN_FS), up: prog('up', FULLSCREEN_VS, UP_FS),
  };
  const [first, bark, barkN, barkD] = await Promise.all([
    fetchStyle(style),
    image('assets/bark_diff.jpg'), image('assets/bark_nor.jpg'), image('assets/bark_disp.jpg'),
  ]);
  applyStyle(first);
  setupCamera();
  mesh = new LogMeshes(gl, hearth, upload(bark, { mips: true }), upload(barkN, { mips: true }), barkD);
  setupStyles();

  // The fire keeps its state between visits and goes on burning while you are away.
  let saved = null;
  try { if (!Q.has('fresh')) saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch (_) { /* no storage */ }
  logs = new Logs({ speed: parseFloat(Q.get('speed')) || 1, saved });
  const persist = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(logs.save())); } catch (_) { /* private mode */ } };
  setInterval(persist, 5000);
  window.addEventListener('pagehide', persist);
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { persist(); hiddenAt = Date.now(); return; }
    if (hiddenAt) { logs.skip((Date.now() - hiddenAt) / 1000); updateButtons(); }
    hiddenAt = 0;
  });
  logs.pack();
  sparks = new Sparks();
  sparkBatch.b = new InstanceBatch(gl, 2);
  sim = new FireSim(gl, P, { n: MOBILE ? 160 : 256, planes: MOBILE ? [0.14, 0.21, 0.28] : [0.13, 0.18, 0.23, 0.28], hearth });
  resize();
  T.light = createTarget(gl, 3, 2, { label: 'light', filter: gl.NEAREST });
  window.addEventListener('resize', () => { const l = T.light; delete T.light; resize(); T.light = l; });

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') { spaceBlow = true; e.preventDefault(); hint.classList.add('gone'); audio?.resume(); }
    if (e.key === 'l' || e.key === 'L') addLog();
    if (e.key === 'Escape') cancelHeld();
    if ((e.key === 'k' || e.key === 'K') && logs.cold()) { logs.kindle(); updateButtons(); }
    if (e.key === 'm' || e.key === 'M') document.getElementById('sound').click();
    if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey) toggleFullscreen();
    if (DEBUG && e.key >= '0' && e.key <= '9') debugView = +e.key;
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomTarget = Math.min(1, Math.max(0, zoomTarget + e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)));
    hint.classList.add('gone');
  }, { passive: false });
  document.getElementById('view').addEventListener('click', () => { zoomTarget = zoomTarget > 0.3 ? 0 : 1; });
  setupFullscreen();
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceBlow = false; });
  document.getElementById('add').addEventListener('click', () => addLog());
  document.getElementById('light').addEventListener('click', () => { logs.kindle(); updateButtons(); });
  setInterval(updateCold, 2000);
  audio = new FireAudio();
  const soundBtn = document.getElementById('sound');
  soundBtn.addEventListener('click', () => soundBtn.classList.toggle('on', audio.toggle()));
  updateButtons();
  setTimeout(() => { if (!logs.cold()) hint.classList.add('gone'); }, 9000);

  // let the fire develop before the first frame is shown
  const env = { time: 0, bed: (logs.bed[0] + logs.bed[1] + logs.bed[2]) / 3, logA: logs.logA, logB: logs.logB, logC: logs.logC, logN: logs.n, push, pushF };
  for (let i = 0; i < 200; i++) { env.time = simTime += SIM_DT; sim.step(SIM_DT, env); }

  window.__fire = { params, sim, logs, sparks, gl, get mesh() { return mesh; }, get audio() { return audio; } };
  requestAnimationFrame(tick);
}

start().catch((e) => {
  console.error(e);
  showError(e instanceof GLError ? e.message : 'Failed to start', e.detail || e.stack || String(e));
});

// Fullscreen: the page becomes the fireplace. In fullscreen the buttons and cursor fade out after a
// few quiet seconds and come back on any movement. iPhone Safari has no element fullscreen; the
// button stays hidden there (adding the page to the home screen gives the same effect).
const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
function toggleFullscreen() {
  const d = document.documentElement;
  if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else {
    const req = d.requestFullscreen || d.webkitRequestFullscreen;
    if (req) Promise.resolve(req.call(d, { navigationUI: 'hide' })).catch(() => {});
  }
}
function setupFullscreen() {
  const btn = document.getElementById('full');
  const d = document.documentElement;
  if (!(d.requestFullscreen || d.webkitRequestFullscreen)) return;
  btn.hidden = false;
  btn.addEventListener('click', toggleFullscreen);
  let timer = 0;
  const wake = () => {
    document.body.classList.remove('idle');
    clearTimeout(timer);
    if (fsEl()) timer = setTimeout(() => document.body.classList.add('idle'), 2500);
  };
  const changed = () => {
    const on = !!fsEl();
    btn.textContent = on ? t('fullExit') : t('full');
    btn.classList.toggle('on', on);
    wake();
  };
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('webkitfullscreenchange', changed);
  for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, wake, { passive: true });
}
