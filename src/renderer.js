// GPU side: state maps, event splatting, scene/bokeh, drop height field, composite, bloom, tonemap.
import {
  GLError, createProgram, setUniforms, createTarget, deleteTarget, InstanceBatch, enableFloatTargets, createTexture,
} from './gl.js';
import * as S from './shaders.js';

function half(u) {
  const e = (u >> 10) & 31, m = u & 1023, sg = u & 32768 ? -1 : 1;
  if (e === 0) return sg * m * 5.960464477539063e-8;
  if (e === 31) return 0;
  return sg * (1 + m / 1024) * Math.pow(2, e - 15);
}

const SEG_FLOATS = 16;

// CPU-side queue of this frame's splats (strokes, drop trails, halos, breath).
export class EventQueue {
  constructor() {
    this.seg = new Float32Array(SEG_FLOATS * 2048);
    this.nSeg = 0;
    this.br = new Float32Array(8 * 8);
    this.nBr = 0;
  }
  reset() { this.nSeg = 0; this.nBr = 0; }
  // r1/wipe1/film1: values at the segment end (default: same as start) so strokes have no steps.
  segment(x0, y0, x1, y1, r, wipe, film, rim, residue, streak, absorb, cap, r1 = r, wipe1 = wipe, film1 = film) {
    if (this.debug && wipe > 0.2 && Math.max(r, r1) > 45) {
      console.warn('[wipe] unusually large wipe', { x0, y0, x1, y1, r, r1, wipe }, new Error().stack);
    }
    if ((this.nSeg + 1) * SEG_FLOATS > this.seg.length) {
      const g = new Float32Array(this.seg.length * 2);
      g.set(this.seg);
      this.seg = g;
    }
    const s = this.seg, o = this.nSeg * SEG_FLOATS;
    s[o] = x0; s[o + 1] = y0; s[o + 2] = x1; s[o + 3] = y1;
    s[o + 4] = r; s[o + 5] = wipe; s[o + 6] = film; s[o + 7] = rim;
    s[o + 8] = residue; s[o + 9] = streak; s[o + 10] = absorb; s[o + 11] = cap;
    s[o + 12] = r1; s[o + 13] = wipe1; s[o + 14] = film1; s[o + 15] = 0;
    this.nSeg++;
  }
  breath(x, y, R, amount, seed) {
    if (this.nBr >= 8) return;
    const o = this.nBr * 8;
    this.br.set([x, y, R, amount, seed, 0, 0, 0], o);
    this.nBr++;
  }
}

export const VIEW_NAMES = ['final', 'fog density', 'droplet size/age', 'film water', 'residue r / sparse-nucleation (green)',
  'drop height field', 'streak/strength/rim', 'outside (through glass)', 'outside wide (seen by drops)', 'haze (wide)'];

export class Renderer {
  constructor(gl, opts = {}) {
    this.gl = gl;
    this.mobile = !!opts.mobile;
    this.floatExt = enableFloatTargets(gl) + (gl.__float32State ? ' / state fp32' : ' / state fp16');
    const P = (name, vs, fs) => createProgram(gl, name, vs, fs);
    this.p = {
      bg: P('background', S.FULLSCREEN_VS, S.BG_FS),
      air: P('air-snow', S.AIR_VS, S.AIR_FS),
      cry: P('snow-crystal', S.CRY_VS, S.CRY_FS),
      sill: P('snow-sill', S.FULLSCREEN_VS, S.SILL_FS),
      down: P('downsample', S.FULLSCREEN_VS, S.DOWN_FS),
      up: P('upsample', S.FULLSCREEN_VS, S.UP_FS),
      seg0: P('segment(max)', S.SEG_VS, S.SEG_FS0),
      seg1: P('segment(add)', S.SEG_VS, S.SEG_FS1),
      breath: P('breath', S.BREATH_VS, S.BREATH_FS),
      sim: P('simulation', S.FULLSCREEN_VS, S.SIM_FS),
      init: P('init', S.FULLSCREEN_VS, S.INIT_FS),
      refog: P('refog', S.FULLSCREEN_VS, S.REFOG_FS),
      copy2: P('copy-state', S.FULLSCREEN_VS, S.COPY2_FS),
      reduce: P('reduce', S.FULLSCREEN_VS, S.REDUCE_FS),
      drop: P('drop-height', S.DROP_VS, S.DROP_FS),
      comp: P('composite', S.FULLSCREEN_VS, S.COMPOSITE_FS),
      final: P('final', S.FULLSCREEN_VS, S.FINAL_FS),
      debug: P('debug-view', S.FULLSCREEN_VS, S.DEBUG_FS),
    };
    this.empty = gl.createVertexArray();
    this.airBatch = new InstanceBatch(gl, 3);
    this.nearBatch = new InstanceBatch(gl, 3);
    this.cryBatch = new InstanceBatch(gl, 3);
    // baked snow crystals: 4x4 slots of 256^2 (R coverage, G crystal mass, B attachment time)
    this.atlas = createTexture(gl, 1024, 1024, { internal: gl.RGBA8, mips: true });
    // the photograph outside and its baked aux map (boost, depth, sky)
    this.photo = gl.createTexture();
    this.aux = gl.createTexture();
    for (const tx of [this.photo, this.aux]) {
      gl.bindTexture(gl.TEXTURE_2D, tx);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([4, 12, 40, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    this.havePhoto = false;
    this.segBatch = new InstanceBatch(gl, 4);
    this.breathBatch = new InstanceBatch(gl, 2);
    this.dropBatch = new InstanceBatch(gl, 2);
    this.pbo = gl.createBuffer();
    this.rbFence = null;
    this.rbData = null;
    this.frame = 0;
    this.T = null;
    this.onReadback = null;
    this.params = {
      exposure: 0.62, bloom: 0.25, photoBoost: 1.0, ambient: 0.85, fogLightKnee: 2.5, milk: 0.42, glow: 0.7, glowKnee: 0.18, dropClear: 0.8, bloomThreshold: 2.0, grain: 0.035,
      dropSpan: 0.2, filmRefr: 0.035, filmH: 1.6, ridge: 2.6, ridgeH: 0.04,
      veil: 0.06, roomAmb: 0.004, fire: 1.0, lift: 0.0, fogT: 1.0, kH: 0.55, microScale: 1.15,
      flow: 45, cond: 1 / 180, grow: 1 / 140,
    };
  }

  // Slow processes (condensation, droplet coarsening, film evaporation) change the state by less
  // than half-float precision per frame; they are applied every 8th frame with the accumulated time.
  slowStep(dt) {
    this.slowAcc = (this.slowAcc || 0) + dt;
    if (this.frame % 8 !== 0) return 0;
    const v = this.slowAcc;
    this.slowAcc = 0;
    return v;
  }

  uploadPhoto(img, which) {
    const gl = this.gl;
    const tx = which === 'aux' ? this.aux : this.photo;
    gl.bindTexture(gl.TEXTURE_2D, tx);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (which !== 'aux') this.havePhoto = true;
  }

  uploadCrystalAtlas(img) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  resize(cssW, cssH, W, H) {
    const gl = this.gl;
    this.cssW = cssW; this.cssH = cssH; this.W = W; this.H = H;
    this.px = W / cssW;
    this.aspect = W / H;
    const simK = this.mobile ? 0.5 : 0.7;         // phones: smaller state maps
    let sw = Math.round(cssW * simK), sh = Math.round(cssH * simK);
    const sMax = this.mobile ? 300000 : 900000;
    if (sw * sh > sMax) { const k = Math.sqrt(sMax / (sw * sh)); sw = Math.round(sw * k); sh = Math.round(sh * k); }
    const T = (w, h, label, o = {}, c = 1) => createTarget(gl, w, h, Object.assign({ label }, o), c);
    const old = this.T;
    const t = {};
    const sf = { internal: gl.__float32State ? gl.RGBA32F : gl.RGBA16F };
    t.stateR = T(sw, sh, 'state A/B/C (read)', sf, 3);
    t.stateW = T(sw, sh, 'state A/B/C (write)', sf, 3);
    t.ev0 = T(sw, sh, 'events max');
    t.ev1 = T(sw, sh, 'events add');
    t.rb = T(Math.ceil(sw / 4), Math.ceil(sh / 4), 'readback', { internal: gl.RGBA8, filter: gl.NEAREST });
    t.height = T(W, H, 'drop height', { internal: gl.RG16F, filter: gl.NEAREST });
    t.comp = T(W, H, 'composite');
    t.cry = T(W, H, 'snow on the pane', { mips: true, internal: gl.RGBA8 });
    t.nearF = T(Math.ceil(W / 2), Math.ceil(H / 2), 'near snow through fog');
    const lw = Math.ceil(W / 2), lh = Math.ceil(H / 2);
    t.scenL = T(W, H, 'outside view (full res)');
    t.scenHalf = T(lw, lh, 'outside view half');
    const M = 0.32;
    this.extS = [-M, -M, 1 + M, 1 + M];
    const sW = Math.min(2048, Math.round(lw * (1 + 2 * M) * 0.6));
    const sH = Math.min(2048, Math.round(lh * (1 + 2 * M) * 0.6));
    t.scenS = T(sW, sH, 'bokeh small', { mips: true });
    t.hd = [];
    let w = lw, h = lh;
    for (let i = 0; i < 5; i++) { w = Math.max(1, Math.ceil(w / 2)); h = Math.max(1, Math.ceil(h / 2)); t.hd.push(T(w, h, 'haze down ' + i)); }
    t.hu = [null, T(t.hd[1].w, t.hd[1].h, 'haze up 1'), T(t.hd[2].w, t.hd[2].h, 'haze up 2'), T(t.hd[3].w, t.hd[3].h, 'haze up 3')];
    t.hm = T(t.hd[0].w, t.hd[0].h, 'haze medium');
    t.hl1 = T(t.hd[2].w, t.hd[2].h, 'haze large a');
    t.hl = T(t.hd[1].w, t.hd[1].h, 'haze large');
    t.bl = [];
    w = W; h = H;
    for (let i = 0; i < 6; i++) { w = Math.max(1, Math.ceil(w / 2)); h = Math.max(1, Math.ceil(h / 2)); t.bl.push(T(w, h, 'bloom ' + i)); }
    this.T = t;
    this.sim = { w: sw, h: sh };

    if (old) {
      if (this.stateReady) {
        this.fullscreen(t.stateR, this.p.copy2, {
          uA: old.stateR.textures[0], uB: old.stateR.textures[1], uC: old.stateR.textures[2],
        });
      }
      this.freeTargets(old);
    } else {
      this.stateReady = false;
    }
    if (this.rbFence) { gl.deleteSync(this.rbFence); this.rbFence = null; }
    this.rbData = new Uint8Array(t.rb.w * t.rb.h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, this.rbData.byteLength, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  freeTargets(t) {
    const gl = this.gl;
    for (const k in t) {
      const v = t[k];
      if (Array.isArray(v)) v.forEach((x) => deleteTarget(gl, x));
      else deleteTarget(gl, v);
    }
  }

  initState(seed = Math.random() * 100) {
    this.fullscreen(this.T.stateR, this.p.init, { uSeed: seed, uAspect: this.aspect });
    this.stateReady = true;
  }

  // The pane's state (fog, film, residue, streaks...) as three RGBA float arrays, bottom row first.
  readState() {
    if (!this.stateReady) return null;
    const gl = this.gl, t = this.T.stateR, n = t.w * t.h;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.fbo);
    const data = [];
    let ok = true;
    while (gl.getError() !== gl.NO_ERROR) { /* clear old errors */ }
    for (let i = 0; i < 3 && ok; i++) {
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + i);
      const a = new Float32Array(n * 4);
      gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, a);
      if (gl.getError() !== gl.NO_ERROR) {
        // some phones only read half floats back
        const h = new Uint16Array(n * 4);
        gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.HALF_FLOAT, h);
        if (gl.getError() !== gl.NO_ERROR) ok = false;
        else for (let k = 0; k < h.length; k++) a[k] = half(h[k]);
      }
      data.push(a);
    }
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    return ok ? { w: t.w, h: t.h, data } : null;
  }

  // Put a saved state back (any size: it is resampled onto the current maps).
  writeState(w, h, data) {
    const gl = this.gl;
    const tmp = createTarget(gl, w, h, { label: 'restore', internal: gl.RGBA16F }, 3);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    for (let i = 0; i < 3; i++) {
      gl.bindTexture(gl.TEXTURE_2D, tmp.textures[i]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, data[i]);
    }
    this.fullscreen(this.T.stateR, this.p.copy2, { uA: tmp.textures[0], uB: tmp.textures[1], uC: tmp.textures[2] });
    deleteTarget(gl, tmp);
    this.stateReady = true;
  }

  refog(clearResidue) {
    const t = this.T;
    this.fullscreen(t.stateW, this.p.refog, {
      uA: t.stateR.textures[0], uB: t.stateR.textures[1], uC: t.stateR.textures[2], uClearResidue: clearResidue ? 1 : 0,
    });
    [t.stateR, t.stateW] = [t.stateW, t.stateR];
  }

  bind(target) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    gl.viewport(0, 0, target ? target.w : this.W, target ? target.h : this.H);
  }

  fullscreen(target, prog, uniforms) {
    const gl = this.gl;
    this.bind(target);
    setUniforms(gl, prog, uniforms);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  down(src, dst, threshold = -1, compress = 0) {
    this.fullscreen(dst, this.p.down, { uSrc: src.tex, uTexel: [1 / src.w, 1 / src.h], uThreshold: threshold, uCompress: compress });
  }

  up(src, dst, gain = 1) {
    this.fullscreen(dst, this.p.up, { uSrc: src.tex, uTexel: [1 / src.w, 1 / src.h], uGain: gain });
  }

  // Async readback of the reduced fog/film map through a PBO + fence.
  readback() {
    const gl = this.gl, t = this.T;
    if (this.rbFence) {
      const st = gl.getSyncParameter(this.rbFence, gl.SYNC_STATUS);
      if (st !== gl.SIGNALED) return;
      gl.deleteSync(this.rbFence);
      this.rbFence = null;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.rbData);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      if (this.onReadback) this.onReadback(this.rbData, t.rb.w, t.rb.h);
    }
    if (this.frame % 3 !== 0) return;
    gl.disable(gl.BLEND);
    this.fullscreen(t.rb, this.p.reduce, { uA: t.stateR.textures[0], uSrcTexel: [1 / t.stateR.w, 1 / t.stateR.h] });
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.rb.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.readPixels(0, 0, t.rb.w, t.rb.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    this.rbFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  }

  render(f) {
    const gl = this.gl, t = this.T, p = this.params;
    this.frame++;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    if (!this.stateReady) this.initState();

    // 1. the world outside (a photograph), twice: the clear view and the wide view the drops see
    const sc = f.scene;
    for (const [tgt, ext] of [[t.scenL, [0, 0, 1, 1]], [t.scenS, this.extS]]) {
      this.fullscreen(tgt, this.p.bg, {
        uExtent: ext, uPar: f.par, uCones: sc.coneData, uAspect: this.aspect, uTime: f.time,
        uPhoto: this.photo, uAux: this.aux, uMap: sc.map, uHave: this.havePhoto ? 1 : 0,
        uExposure: this.params.exposure, uBoost: this.params.photoBoost, uGust: sc.gustAmount || 0, uAmbient: this.params.ambient, uFade: sc.fade ?? 1,
      });
    }
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, t.scenS.tex);
    gl.generateMipmap(gl.TEXTURE_2D);

    // 2. scattering haze chain (what the fog veil glows with)
    // the fog sees the lights through a soft highlight compression: warm points with a modest glow
    this.down(t.scenL, t.scenHalf, -1, this.params.fogLightKnee);
    this.down(t.scenHalf, t.hd[0]);
    for (let i = 1; i < 5; i++) this.down(t.hd[i - 1], t.hd[i]);
    this.up(t.hd[4], t.hu[3]);
    this.up(t.hu[3], t.hu[2]);
    this.up(t.hu[2], t.hu[1]);
    this.up(t.hd[1], t.hm);
    this.up(t.hd[3], t.hl1);
    this.up(t.hl1, t.hl);

    // 3. events: strokes, drop trails, halos, breath
    const css = [this.cssW, this.cssH];
    const ev = f.ev;
    this.bind(t.ev0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    if (ev.nSeg) {
      this.segBatch.upload(ev.seg, ev.nSeg);
      setUniforms(gl, this.p.seg0, { uCss: css });
      this.segBatch.draw(ev.nSeg);
    }
    if (ev.nBr) {
      this.breathBatch.upload(ev.br, ev.nBr);
      setUniforms(gl, this.p.breath, { uCss: css });
      this.breathBatch.draw(ev.nBr);
    }
    this.bind(t.ev1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    if (ev.nSeg) {
      setUniforms(gl, this.p.seg1, { uCss: css });
      this.segBatch.draw(ev.nSeg);
    }
    gl.disable(gl.BLEND);

    // 4. state simulation
    const gx = f.gravity.x, gy = f.gravity.y;
    const gl2 = Math.hypot(gx, gy) || 1;
    this.fullscreen(t.stateW, this.p.sim, {
      uA: t.stateR.textures[0], uB: t.stateR.textures[1], uC: t.stateR.textures[2], uE0: t.ev0.tex, uE1: t.ev1.tex,
      uTexel: [1 / t.stateW.w, 1 / t.stateW.h], uDt: f.dt, uDtSlow: this.slowStep(f.dt), uGrav: [gx / gl2, -gy / gl2],
      uFlow: p.flow, uCond: p.cond, uGrow: p.grow,
    });
    [t.stateR, t.stateW] = [t.stateW, t.stateR];

    // 5. readback for the CPU drops
    this.readback();

    // 6. drop height field
    this.bind(t.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (f.drops.count) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.dropBatch.upload(f.drops.data, f.drops.count);
      setUniforms(gl, this.p.drop, { uCss: css, uPx: this.px });
      this.dropBatch.draw(f.drops.count);
      gl.disable(gl.BLEND);
    }

    // 6b. snow on the outside of the pane (sill + landed crystals), mipmapped for the fogged look
    this.bind(t.cry);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (f.crystals.sill > 0.001) this.fullscreen(t.cry, this.p.sill, { uPx: this.px, uSill: f.crystals.sill, uIllum: t.hl.tex, uPar: f.par, uTime: f.time,
      uCssW: this.cssW, uGrow: f.crystals.grow, uDips: f.crystals.dipData,
      uShort: Math.min(1, Math.max(0.45, Math.min(this.cssW, this.cssH) / 760)) });
    if (f.crystals.count) {
      this.cryBatch.upload(f.crystals.data, f.crystals.count);
      setUniforms(gl, this.p.cry, { uCss: css, uPx: this.px, uPar: f.par, uTime: f.time, uRes: [this.W, this.H],
        uAspect: this.aspect, uExtS: this.extS, uScene: t.scenL.tex, uSceneS: t.scenS.tex, uAtlas: this.atlas });
      this.cryBatch.draw(f.crystals.count);
    }
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, t.cry.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    // falling snow: into level 0 only (the clear view); the mip levels above keep just the on-glass
    // snow for the lightly blurred view through fog. Near-window flakes also go, blurred by their
    // distance from the diffuser, into their own half-res layer for the fogged view.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (f.air.count) {
      this.bind(t.cry);
      this.airBatch.upload(f.air.data, f.air.count);
      setUniforms(gl, this.p.air, { uCss: css, uFogLook: 0, uPx: this.px, uTumble: f.time, uRain: f.air.rain ? 1 : 0 });
      this.airBatch.draw(f.air.count);
    }
    this.bind(t.nearF);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (f.air.nearCount) {
      this.nearBatch.upload(f.air.nearData, f.air.nearCount);
      setUniforms(gl, this.p.air, { uCss: css, uFogLook: 1, uPx: this.px * 0.5, uTumble: f.time, uRain: f.air.rain ? 1 : 0 });
      this.nearBatch.draw(f.air.nearCount);
    }
    gl.disable(gl.BLEND);

    // 7. composite
    const lamp = norm3([0.25, -0.45, 0.86]);   // the warm room light, from below and behind the viewer
    this.fullscreen(t.comp, this.p.comp, {
      uA: t.stateR.textures[0], uB: t.stateR.textures[1], uC: t.stateR.textures[2], uH: t.height.tex,
      uBokehL: t.scenL.tex, uBokehS: t.scenS.tex, uHazeM: t.hm.tex, uHazeL: t.hl.tex, uCry: t.cry.tex, uNearF: t.nearF.tex, uHazeW: t.hu[1].tex,
      uRes: [this.W, this.H], uPx: this.px, uAspect: this.aspect,
      uSimTexel: [1 / t.stateR.w, 1 / t.stateR.h], uSimCss: this.cssW / t.stateR.w,
      uExtS: this.extS, uLamp: lamp, uLampCol: [7.0, 4.6, 2.6], uDomDir: f.domDir,
      uDropSpan: p.dropSpan, uFilmRefr: p.filmRefr, uFilmH: p.filmH, uRidge: p.ridge, uRidgeH: p.ridgeH,
      uVeil: p.veil, uRoomAmb: p.roomAmb, uLift: p.lift, uFogT: p.fogT, uMilk: p.milk, uGlow: p.glow, uGlowKnee: p.glowKnee, uDropClear: p.dropClear, uMicroLayers: this.mobile ? 3 : 4, uKH: p.kH, uMicroScale: p.microScale,
      uFire: (f.fire || [0, 0, 0]).map((v) => v * p.fire), uFireDir: FIRE_DIR, uFirePos: [0.2, 0.17],
    });

    // 8. bloom
    this.down(t.comp, t.bl[0], this.params.bloomThreshold);
    for (let i = 1; i < t.bl.length; i++) this.down(t.bl[i - 1], t.bl[i]);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = t.bl.length - 1; i > 0; i--) this.up(t.bl[i], t.bl[i - 1]);
    gl.disable(gl.BLEND);

    // 9. output
    if (f.view > 0) {
      this.fullscreen(null, this.p.debug, {
        uMode: f.view, uA: t.stateR.textures[0], uB: t.stateR.textures[1], uC: t.stateR.textures[2], uH: t.height.tex,
        uL: t.scenL.tex, uS: t.scenS.tex, uHz: t.hu[1].tex,
      });
    } else {
      this.fullscreen(null, this.p.final, {
        uC: t.comp.tex, uBloom: t.bl[0].tex, uRes: [this.W, this.H],
        uBloomStr: p.bloom * 0.12, uExposure: p.exposure, uGrain: p.grain, uSeed: this.frame % 4096,
      });
    }
  }
}

// the fireplace is behind the viewer, low and to the left: its reflection sits low on the left of the pane
const FIRE_DIR = norm3([-0.45, -0.42, 0.79]);

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}
