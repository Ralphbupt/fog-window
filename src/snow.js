// Snow on the outside of the pane, where the camera is focused.
//  * crystals: shapes baked offline (bake/, Gravner-Griffeath model) into assets/crystals/atlas.png;
//    at true scale (8-35 css px), 8-15 at a time, land sharp, sit 3-10 s, melt to a tiny bead.
//  * specks: airborne flakes brushing the glass, only ever soft out-of-focus dots.
//  * drifts: snow gathering in the lower corners and along the bottom edge.
// Units: CSS px, seconds.

const rnd = Math.random;
// atlas tiles that are plates or broad sectored crystals (see bake/export.py): rib plate, sectored
// plate, rimmed plate, broad branches, stellar plate, sectored plate (beta 2.7)
const PLATE_TILES = [1, 3, 5, 6, 8, 10];

export class Crystals {
  constructor() {
    this.list = [];
    this.ready = [];               // atlas tiles whose crystal has finished growing
    this.next = 0.3;
    this.sill = 1;                 // how much snow lies on the sill (follows the weather)
    this.nextSpeck = 0.5;
    this.max = 40;
    this.beads = [];               // rain on the outside of the pane (see rain())
    this.maxBeads = 300;
    this.data = new Float32Array((this.max + this.maxBeads) * 12);
    this.count = 0;
    this.lifeScale = 1;            // debug hook
    this.grow = 0.9;
    this.dips = [];
    this.dipData = new Float32Array(16);
    this.nextSlide = 25;
    this.opened = false;
  }

  // Breath or a running drop melts what it touches: jump straight to the melt.
  meltNear(x, y, R) {
    for (const c of this.list) {
      if (Math.hypot(c.x - x, c.y + c.slide - y) > R + c.R) continue;
      const tStart = c.tA + c.sit * this.lifeScale;
      if (c.age < tStart) c.age = tStart;
    }
  }
  // Warm breath near the bottom also eats into the drifts.
  meltDrift(x, R) {
    this.dips.push({ x, w: R * 0.6, depth: 0, age: 0, soft: true });
    if (this.dips.length > 4) this.dips.shift();
  }

  tileReady(tile) { if (!this.ready.includes(tile)) this.ready.push(tile); }

  make(o) {
    const c = Object.assign({
      x: 0, y: 0, R: 6, rot: rnd() * Math.PI, seed: rnd() * 1000, tile: -1,
      tA: 0.9, sit: 6, tM: 1.4, tB: 1.6, age: 0, slide: 0, slideMax: rnd() < 0.5 ? 2 + rnd() * 5 : 0,
      drift: (rnd() - 0.5) * 30, maxA: 1,
    }, o);
    this.list.push(c);
    return c;
  }

  spawnCrystal(W, H, age = 0) {
    if (!this.ready.length) return;
    // most snow that lands on a window is clumps and broken bits (tile -2, drawn procedurally);
    // about a third are whole crystals, and only the broad plate / sectored kinds from the bake
    const plates = this.ready.filter((t) => PLATE_TILES.includes(t));
    let tile = -2;
    if (plates.length && rnd() < 0.33) {
      const used = new Set(this.list.map((c) => c.tile));
      const free = plates.filter((t) => !used.has(t));
      const pool = free.length ? free : plates;
      tile = pool[(rnd() * pool.length) | 0];
    }
    // true scale: the scene is ~3.5 css px per mm, real crystals are 1-5 mm (rarely up to ~10)
    const R = rnd() < 0.85 ? 4 + rnd() * 6 : 10 + rnd() * 7;   // radius: mostly 8-20 px across, a few to 34
    this.make({
      x: 20 + rnd() * (W - 40), y: 20 + rnd() * (H * 0.82 - 20),
      R, tile, sit: 6 + rnd() * 11, age,
    });
  }

  update(dt, W, H, scene, aspect) {
    const crystals = this.list.filter((c) => c.tile !== -1).length;
    // only snow lands on the pane; in rain or a dry evening what is there melts away by itself
    const snowing = scene.wx === 'snow' && scene.weather === 'snow';
    this.sill = scene.snow;
    if (!this.opened && this.ready.length >= 2 && scene.wxSet) {
      // the opening frame already has a sprinkling on the glass, at different points of their life
      if (snowing) for (let i = 0; i < 18; i++) this.spawnCrystal(W, H, 0.9 + rnd() * 10);
      this.opened = true;
    }
    this.next -= dt;
    if (this.next <= 0 && this.opened && snowing) {
      if (crystals < 24) this.spawnCrystal(W, H);
      this.next = (crystals < 15 ? 0.3 : 0.7) + rnd() * 0.6;
    }
    // a gust throws flakes against the pane and blows spindrift off the drifts
    const G = scene.gustAmount || 0;
    if (scene.gustStarted) {
      scene.gustStarted = false;
      this.gustThrows = 1 + (rnd() < 0.4 ? 1 : 0);      // at most one or two land during a gust
    }
    if (snowing && Math.abs(G) > 0.25 && this.gustThrows > 0 && rnd() < dt * 0.8) {
      this.gustThrows--;
      this.spawnCrystal(W, H);
    }
    this.nextSpeck -= dt;
    if (this.nextSpeck <= 0 && snowing) {
      this.nextSpeck = 0.4 + rnd() * 0.8;
      this.make({ x: rnd() * W, y: rnd() * H * 0.85, R: 3 + rnd() * 5, tile: -1, tA: 0.5, sit: 0.4 + rnd() * 0.8,
        tM: 0.6, tB: 0.5, maxA: 0.35, slideMax: 0, drift: (rnd() - 0.5) * 20 });
    }

    const d = this.data;
    let n = 0;
    const ls = this.lifeScale;
    for (const c of this.list) {
      c.age += dt;
      const sit = c.sit * ls, tM = c.tM * Math.max(ls, 0.3);
      const total = c.tA + sit + tM + c.tB;
      if (c.age > total) { c.dead = true; continue; }
      let a = Math.min(1, c.age / c.tA);
      a = a * a * (3 - 2 * a) * c.maxA;
      const m = Math.min(1, Math.max(0, (c.age - c.tA - sit) / tM));
      const tb = Math.max(0, c.age - c.tA - sit - tM);
      const fade = 1 - Math.min(1, tb / c.tB);
      if (m > 0.7 && c.slide < c.slideMax) c.slide += dt * 12;
      const x = c.x + (1 - a) * c.drift + (scene.wind || 0) * (1 - a) * 25;
      const y = c.y - (1 - a) * 40 + c.slide;
      if (n >= this.max) continue;
      const L = scene.glassLight(x / W, y / H, aspect);
      const o = n * 12;
      d[o] = x; d[o + 1] = y; d[o + 2] = c.R; d[o + 3] = c.rot;
      d[o + 4] = c.seed; d[o + 5] = a; d[o + 6] = m; d[o + 7] = fade;
      d[o + 8] = L[0]; d[o + 9] = L[1]; d[o + 10] = L[2]; d[o + 11] = c.tile;
      n++;
    }
    this.list = this.list.filter((c) => !c.dead);
    n = this.rain(dt, W, H, scene, aspect, n);
    this.count = n;

    // drifts: visible from the start, filling up over a few minutes; now and then a little slides off
    this.grow = Math.min(1, this.grow + dt / 300);
    this.nextSlide -= dt;
    if (this.nextSlide <= 0) {
      this.nextSlide = 20 + rnd() * 30;
      const corner = rnd() < 0.5 ? 0 : 1;
      this.dips.push({ x: corner ? W - 30 - rnd() * 140 : 30 + rnd() * 140, w: 25 + rnd() * 30, depth: 0 });
      if (this.dips.length > 4) this.dips.shift();
    }
    this.dips.forEach((p, i) => {
      p.depth = Math.min(1, p.depth + dt * 3);
      p.age = (p.age || 0) + dt;
      const refill = Math.max(0, 1 - p.age / 60);
      this.dipData.set([p.x, p.w, p.depth * refill * 14, 0], i * 4);
    });
    for (let i = this.dips.length; i < 4; i++) this.dipData.set([0, 1, 0, 0], i * 4);
  }
}

// Rain on the outside of the pane. Drops hit and stay as beads; where they land on one another they
// merge, and once a bead is heavy enough it runs down in fits and starts, sweeping up the beads in
// its path and leaving a broken line of tiny ones behind. When the rain stops they dry up slowly.
// Drawn by the crystal shader (tile -3): x, y, R, stretch | seed, 1, 1, alpha | light, -3.
const RUN_R = 4.2;
Crystals.prototype.rain = function rain(dt, W, H, scene, aspect, n) {
  const B = this.beads, rainK = scene.rain || 0;
  const vol = (r) => r * r * r, fromVol = (v) => Math.cbrt(v);
  const add = (x, y, r) => {
    // landing on a bead joins it
    for (const b of B) {
      if (b.dead || Math.hypot(b.x - x, b.y - y) > b.r + r) continue;
      const v = vol(b.r) + vol(r);
      b.x = (b.x * vol(b.r) + x * vol(r)) / v;
      if (!b.run) b.y = (b.y * vol(b.r) + y * vol(r)) / v;
      b.r = fromVol(v);
      return b;
    }
    if (B.length >= this.maxBeads) {
      // full: the smallest old still bead gives way
      let k = -1;
      for (let i = 0; i < B.length; i++) if (!B[i].run && (k < 0 || B[i].r < B[k].r)) k = i;
      if (k >= 0) B.splice(k, 1);
    }
    const b = { x, y, r, seed: rnd() * 100, a: 0, run: false, vy: 0, stall: 0, trail: 0, stretch: 1 };
    B.push(b);
    return b;
  };
  // arriving at a rainy window: it has been raining a while already
  if (rainK > 0.5 && !this.rainSeeded) {
    this.rainSeeded = true;
    for (let i = 0; i < 160; i++) add(rnd() * W, rnd() * H, rnd() < 0.15 ? 2 + rnd() * 1.8 : 0.6 + rnd() * 1.4).a = 1;
  }
  if (!rainK && !B.length) this.rainSeeded = false;
  // hits: mostly fine drops, a few big ones
  if (rainK > 0) {
    let k = dt * 26 * rainK;
    while (k > 0) {
      if (rnd() < k) {
        const big = rnd() < 0.12;
        add(rnd() * W, rnd() * H, big ? 2.2 + rnd() * 1.6 : 0.7 + rnd() * 1.3);
      }
      k -= 1;
    }
  }
  for (const b of B) {
    if (b.dead) continue;
    b.a = Math.min(1, b.a + dt / 0.08);
    if (!rainK && !b.run) {                       // no rain: dry up over half a minute or so
      b.r -= dt * (0.04 + 0.03 * (b.seed % 1));
      if (b.r < 0.45) { b.dead = true; continue; }
    }
    // fine spray keeps landing on the bigger beads: they swell until they are heavy enough to run
    if (rainK && !b.run && b.r > 2.4) b.r += dt * rainK * (0.03 + 0.06 * (b.seed % 1));
    if (!b.run && b.r > RUN_R) { b.run = true; b.vy = 0; b.stall = 0.2; }
    if (b.run) {
      // fits and starts: a run, a pause where it snags, a run; bigger drops go faster
      b.stall -= dt;
      if (b.stall <= 0) {
        b.vy += (60 + 30 * (b.r - RUN_R)) * dt * 6;
        b.vy = Math.min(b.vy, 40 + 35 * (b.r - 3));
        if (rnd() < dt * 1.2) { b.stall = 0.2 + rnd() * 0.9; b.vy = 0; }
      }
      const dy = b.vy * dt;
      b.y += dy;
      b.x += Math.sin(b.y * 0.05 + b.seed) * dy * 0.12;
      b.stretch = 1 + Math.min(1.2, b.vy / 90);
      // leaves a broken line of tiny beads, and gets lighter for it
      b.trail += dy;
      if (b.trail > 7 + rnd() * 8) {
        b.trail = 0;
        if (rnd() < 0.6 && B.length < this.maxBeads) {
          const r = 0.6 + rnd() * 0.6;
          B.push({ x: b.x + (rnd() - 0.5), y: b.y - b.r * 1.6, r, seed: rnd() * 100, a: 1, run: false, vy: 0, stall: 0, trail: 0, stretch: 1 });
          b.r = fromVol(Math.max(vol(RUN_R * 0.8), vol(b.r) - vol(r)));
        }
      }
      // sweeps up what is in its path
      for (const o of B) {
        if (o === b || o.dead || o.run) continue;
        if (Math.abs(o.x - b.x) < b.r + o.r && o.y > b.y - b.r && o.y - b.y < b.r + o.r) {
          b.r = fromVol(vol(b.r) + vol(o.r));
          o.dead = true;
        }
      }
      if (b.r < RUN_R * 0.85 && b.stall > 0) { b.run = false; b.stretch = 1; }   // too light: it stops
      if (b.y > H + 20) b.dead = true;
    }
  }
  this.beads = B.filter((b) => !b.dead);
  const d = this.data;
  for (const b of this.beads) {
    if (n >= this.max + this.maxBeads) break;
    const L = scene.glassLight(b.x / W, b.y / H, aspect);
    const o = n * 12;
    d[o] = b.x; d[o + 1] = b.y; d[o + 2] = b.r; d[o + 3] = b.stretch;
    d[o + 4] = b.seed; d[o + 5] = 1; d[o + 6] = 1; d[o + 7] = b.a;
    d[o + 8] = L[0]; d[o + 9] = L[1]; d[o + 10] = L[2]; d[o + 11] = -3;
    n++;
  }
  return n;
};

// Falling snow in the air, in CSS px, drawn as matte white flecks (they reflect light, they are not
// lights): far flakes over the street and a near-window band (0-40 cm outside the pane) that stays
// visible through the fog because it is close to the diffuser. z: 0 = at the pane .. 1 = far street.
// Instance layout (12 floats): x, y, r, alpha | r, g, b, fogBlur | vx, vy, seed, clearBlur
export class AirSnow {
  constructor(mobile = false) {
    this.far = [];
    this.near = [];
    const nf = mobile ? 600 : 1400, nn = mobile ? 200 : 380;   // phones: fewer flakes
    for (let i = 0; i < nf; i++) this.far.push(this.flake(0.1 + 0.9 * Math.pow(rnd(), 0.8), true));
    for (let i = 0; i < nn; i++) this.near.push(this.flake(rnd() * 0.08, true));
    this.data = new Float32Array((this.far.length + this.near.length) * 12);
    this.nearData = new Float32Array(this.near.length * 12);
    this.count = 0;
    this.nearCount = 0;
  }

  flake(z, anywhere) {
    return {
      u: rnd(), v: anywhere ? rnd() * 1.1 - 0.05 : -0.05, z,
      sz: 0.6 + 0.8 * rnd() * rnd(), ph: rnd() * 6.28, f: 0.6 + 0.8 * rnd(),
      t1: 1.5 + rnd() * 4, t2: 0.6 + rnd() * 2, seed: rnd() * 100,
    };
  }

  update(dt, t, W, H, scene, par) {
    const gust = scene.wind || 0;
    const G = scene.gustAmount || 0;
    const wake = scene.wake || 0;
    const inten = scene.intensity ?? 1;
    const aspect = W / H;
    const snowK = scene.snow ?? 1, rainK = scene.rain ?? 0;
    this.rain = rainK > 0;
    if (!snowK && !rainK) { this.count = 0; this.nearCount = 0; return; }
    let n = 0, nn = 0;
    const d = this.data, dn = this.nearData;
    const write = (arr, k, x, y, r, a, col, fogBlur, vx, vy, seed, clearBlur) => {
      const o = k * 12;
      arr[o] = x; arr[o + 1] = y; arr[o + 2] = r; arr[o + 3] = a;
      arr[o + 4] = col[0]; arr[o + 5] = col[1]; arr[o + 6] = col[2]; arr[o + 7] = fogBlur;
      arr[o + 8] = vx; arr[o + 9] = vy; arr[o + 10] = seed; arr[o + 11] = clearBlur;
    };
    // rain: the same particles as fast thin streaks, lit where they cross a lamp's light
    const rainStep = (f, isNear) => {
      const zn = isNear ? f.z / 0.08 : f.z;
      const vy = (isNear ? 1500 - 500 * zn : 620 - 420 * zn) * (0.85 + 0.3 * f.f);
      const vx = (gust * (isNear ? 60 : 20) + G * (isNear ? 300 : 90)) + Math.sin(f.ph) * 8;
      f.v += (vy * dt) / H;
      f.u += (vx * dt) / W;
      if (f.v > 1.05) { f.v = -0.05 - rnd() * 0.1; f.u = rnd(); }
      if (f.u > 1.05) f.u -= 1.1;
      if (f.u < -0.05) f.u += 1.1;
      const pk = isNear ? 1.6 : 1 - 0.85 * zn;
      const x = (f.u + par[0] * pk) * W, y = (f.v + par[1] * pk) * H;
      const r = isNear ? 0.7 + 0.5 * f.sz : 0.4 + 0.3 * f.sz * (1 - zn);
      const L = scene.coneLight(x / W, y / H, aspect, 0.35);
      const k = isNear ? 1 : 0.9 - 0.3 * zn;
      // water is clear: it shows up by the lamplight it catches, and only faintly against the sky
      const col = [(0.17 + L[0] * 0.6) * k, (0.19 + L[1] * 0.6) * k, (0.23 + L[2] * 0.6) * k];
      const vis = Math.min(1, Math.max(0, (inten - (f.seed % 1)) * 6 + 0.5));
      const a = (isNear ? 0.6 : 0.55 - 0.25 * zn) * vis * rainK;
      const clearBlur = isNear ? 0.6 + 1.0 * zn : 0.2;
      const fogBlur = 0.8 + 7 * zn;
      write(d, n++, x, y, r, a, col, fogBlur, vx, vy, f.seed, clearBlur);
      if (isNear) write(dn, nn++, x, y, r, a, col, fogBlur, vx, vy, f.seed, clearBlur);
    };
    const step = (f, isNear) => {
      if (rainK) return rainStep(f, isNear);
      const zn = isNear ? f.z / 0.08 : f.z;                       // 0..1 within its band
      // apparent speed: near flakes cross the view much faster than far ones
      // natural fall: bigger flakes fall a little slower; gusts tilt hard and speed up (near most)
      const reach = isNear ? 1 : 0.35 * (1 - 0.6 * zn);
      const vy = (isNear ? 70 - 35 * zn : 34 - 26 * zn) * f.f * (1.15 - 0.3 * f.sz) * (1 + 0.25 * Math.abs(G) * reach);
      const swirl = (isNear ? 8 : 3) * (0.3 + 1.5 * wake) * Math.sin(f.v * 9 + t * 0.6 + f.ph) * Math.cos(f.u * 7 - t * 0.4);
      const vx = (Math.sin(t * (0.25 + f.f * 0.2) + f.ph) * (isNear ? 6 : 2.5) + swirl) * f.f
               + (gust * (isNear ? 10 : 3) + G * (isNear ? 60 : 20)) * reach;   // near: ~20-30 deg at peak
      f.v += (vy * dt) / H;
      f.u += (vx * dt) / W;
      if (f.v > 1.05) { f.v = -0.05; f.u = rnd(); }
      if (f.u > 1.05) f.u -= 1.1;
      if (f.u < -0.05) f.u += 1.1;
      const pk = isNear ? 1.6 : 1 - 0.85 * zn;                   // parallax: near layer moves most
      const x = (f.u + par[0] * pk) * W, y = (f.v + par[1] * pk) * H;
      const tumble = 0.55 + 0.45 * Math.abs(Math.sin(t * f.t1 + f.ph) * Math.sin(t * f.t2 + f.ph * 1.7));
      const r = isNear ? (1.5 + 3.0 * f.sz) * (1 - 0.35 * zn) : (0.45 + 0.9 * f.sz) * (1 - 0.55 * zn);   // far ones: specks at house scale
      // matte white-grey lit by the blue-hour sky; a modest tint inside lamp cones; near-window
      // flakes get a slight warm lift from the room light spilling out
      const L = scene.coneLight(x / W, y / H, aspect, 0.35);
      const lift = isNear ? 0.08 + 0.1 * (1 - zn) : 0;   // room light spilling out: a slight warm lift
      const k = isNear ? 1.0 : 0.92 - 0.25 * zn;                    // aerial perspective for far ones
      // matte white: a little brighter than the luminous sky behind it, far ones fade into the haze
      const col = [
        ((isNear ? 0.36 : 0.2) + L[0] * 0.15 + lift) * k * tumble,
        ((isNear ? 0.42 : 0.25) + L[1] * 0.15 + lift * 0.75) * k * tumble,
        ((isNear ? 0.52 : 0.33) + L[2] * 0.15 + lift * 0.45) * k * tumble,
      ];
      // intensity ebbs and builds: a share of the flakes thins out
      const vis = Math.min(1, Math.max(0, (inten - (f.seed % 1)) * 6 + 0.5));
      const a = (isNear ? 0.78 : 0.6 - 0.3 * zn) * (0.7 + 0.3 * tumble) * vis * snowK;
      const clearBlur = isNear ? 0.7 + 1.2 * zn : 0.35;           // near ones a touch soft (focus is on the glass)
      const fogBlur = 0.8 + 7 * zn;
      write(d, n++, x, y, r, a, col, fogBlur, vx, vy, f.seed, clearBlur);
      if (isNear) write(dn, nn++, x, y, r, a, col, fogBlur, vx, vy, f.seed, clearBlur);
    };
    // spindrift: during a gust some near flakes are lifted off the drifts in the lower corners
    if (snowK && Math.abs(G) > 0.32 && rnd() < dt * 4) {
      const k = Math.floor(rnd() * this.near.length);
      const f = this.near[k];
      const left = G > 0;
      f.u = left ? rnd() * 0.12 : 0.88 + rnd() * 0.12;
      f.v = 0.9 + rnd() * 0.08;
      f.z = rnd() * 0.02;
    }
    for (const f of this.far) step(f, false);
    for (const f of this.near) step(f, true);
    this.count = n;
    this.nearCount = nn;
  }
}
