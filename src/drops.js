// CPU water drops: pinned until heavy enough (contact-angle hysteresis), stick-slip sliding,
// fog collection, residual beads, coalescence. Units: CSS pixels, seconds, volume = r^3.

function hash(i, j) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}

// Low-resolution CPU copy of the fog / film maps (async GPU readback).
export class Field {
  constructor() {
    this.data = null; this.w = 0; this.h = 0; this.cssW = 1; this.cssH = 1; this.valid = false;
    this.cooldown = null;
  }
  set(src, w, h, cssW, cssH) {
    if (!this.data || this.data.length !== src.length) {
      this.data = new Uint8Array(src.length);
      this.cooldown = new Float32Array(w * h);
    }
    this.data.set(src);
    this.w = w; this.h = h; this.cssW = cssW; this.cssH = cssH; this.valid = true;
  }
  idx(x, y) {
    const tx = Math.min(this.w - 1, Math.max(0, Math.floor((x / this.cssW) * this.w)));
    const ty = Math.min(this.h - 1, Math.max(0, Math.floor((1 - y / this.cssH) * this.h)));
    return ty * this.w + tx;
  }
  fogAt(x, y, def = 0.8) { return this.valid ? this.data[this.idx(x, y) * 4] / 255 : def; }
  filmAt(x, y) { return this.valid ? (this.data[this.idx(x, y) * 4 + 1] / 255) * 2 : 0; }
}

const GROW = 0.022;      // condensation growth of pinned drops
const K_FOG = 0.07;      // volume gained per px of fog swept (per px of width)
const K_TRAIL = 0.16;     // volume left behind per px travelled (per px of radius)
const FILM_THR = 0.8;   // film thickness at which pooled water beads up into a drop
const FILM_VOL = 12;     // volume per unit film per readback block

export class Drops {
  constructor(field) {
    this.field = field;
    this.list = [];
    this.max = 3200;
    this.kick = 14;
    this.data = new Float32Array(this.max * 8);
    this.grid = new Map();
    this.feeds = [];
  }

  // Water draining out of a stroke gathers into a drop at its low point over a few seconds.
  addFeed(x, y, vol, dur) {
    const d = this.add(x, y, 1.5);
    if (!d) return;
    d.rc = 99;   // the pool stays pinned while it fills, then lets go with its full mass
    // a pool that grows big enough lets go while still being fed: runs start within a few seconds
    this.feeds.push({ d, x, y, left: vol, rate: vol / dur, rel: 6.8 + 1.6 * Math.random() });
  }

  runFeeds(dt) {
    for (const f of this.feeds) {
      let d = f.d;
      if (d.dead) {   // merged into a neighbour: keep feeding whatever now sits at the pool
        d = null;
        let best = 400;
        for (const q of this.list) {
          if (q.dead) continue;
          const dd = (q.x - f.x) ** 2 + (q.y - f.y) ** 2;
          if (dd < best && dd < (q.r * 1.5) ** 2) { best = dd; d = q; }
        }
        if (!d) { f.left = 0; continue; }
        f.d = d;
      }
      if (d.moving) { f.left = 0; continue; }
      const a = Math.min(f.left, f.rate * dt);
      d.m += a;
      d.r = Math.cbrt(d.m);
      f.left -= a;
      // released: rc set just under the current size so it reliably breaks loose and slides
      // until it has left enough water behind to pin again
      if (d.r >= f.rel || (f.left <= 0.5 && d.r >= 6.2)) { d.rc = d.r / 1.32; f.left = 0; }
      else if (f.left <= 0.5) d.rc = 6.6 + 1.4 * Math.random();
    }
    this.feeds = this.feeds.filter((f) => f.left > 0.5);
  }

  add(x, y, r, o = {}) {
    if (this.list.length >= this.max) {
      if (r < 2) return null;
      // recycle the smallest pinned bead
      let k = -1, best = 1e9;
      for (let i = 0; i < this.list.length; i += 7) {
        const d = this.list[i];
        if (!d.moving && d.r < best) { best = d.r; k = i; }
      }
      if (k < 0) return null;
      this.list.splice(k, 1);
    }
    const d = {
      x, y, vx: 0, vy: 0, r, m: r * r * r,
      rc: o.rc ?? 7.2 + 3.6 * Math.random(),
      moving: false, speed: 0,
      seed: Math.random(), grow: 0.25 + 1.5 * Math.random(),
      dist: 0, nextBead: 30 + Math.random() * 50, dead: false,
    };
    this.list.push(d);
    return d;
  }

  // Initial, already-lived-in glass (without ev: just the drops, no old trails running through the fog)
  seed(W, H, ev) {
    this.list.length = 0;
    const rnd = Math.random;
    // every visit is a different evening: how wet the glass is and where old trails ran
    const N = Math.round((W * H) / 2300 * (0.6 + 0.8 * rnd()));
    for (let i = 0; i < N; i++) {
      const y = Math.pow(rnd(), 0.75) * H;
      const r = 0.55 + 5.2 * Math.pow(rnd(), 2.6) + (y / H) * 1.8 * Math.pow(rnd(), 2);
      const d = this.add(rnd() * W, y, r);
      if (d) d.rc = Math.max(d.rc, r * 1.25);
    }
    for (let i = 0; i < W / 110; i++) {
      const d = this.add(rnd() * W, H * (0.68 + 0.3 * rnd()), 3 + 3.5 * rnd());
      if (d) d.rc = Math.max(d.rc, d.r * 1.15);
    }
    const trails = ev ? Math.floor(rnd() * 4.5) : 0;  // 0..4
    for (let i = 0; i < trails; i++) this.oldTrail(W, H, ev, W * ((i + 0.15 + 0.7 * rnd()) / trails));
  }

  oldTrail(W, H, ev, x0) {
    const rnd = Math.random;
    let x = x0, y = H * (0.05 + 0.25 * rnd());
    const yEnd = H * (0.72 + 0.22 * rnd());
    const r = 4.2 + 2.2 * rnd();
    const seed = rnd() * 100;
    let px = x, py = y;
    while (y < yEnd) {
      const lat = (vnoise(x * 0.018 + seed, y * 0.007) - 0.5) * 1.4;
      x += lat * 4;
      y += 4;
      const rr = r * (0.85 + 0.25 * vnoise(y * 0.05, seed));
      ev.segment(px, py, x, y, rr, 0.62, 0, 0.3, 0.22, 0, 0, 1);
      if (rnd() < 0.16) {
        const b = this.add(x + (rnd() - 0.5) * rr * 1.4, y - rnd() * 3, 0.5 + 1.3 * rnd() * rnd());
        if (b) b.rc = 99;
      }
      px = x; py = y;
    }
    const d = this.add(x, y + r * 0.5, r * 1.1);
    if (d) d.rc = Math.max(d.rc, d.r * 1.12);
  }

  // Finger passes over drops: they are smeared into the film.
  wipeStroke(x0, y0, x1, y1, R, ev) {
    const dx = x1 - x0, dy = y1 - y0;
    const L2 = dx * dx + dy * dy;
    for (const d of this.list) {
      if (d.dead) continue;
      let t = L2 > 0 ? ((d.x - x0) * dx + (d.y - y0) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = x0 + dx * t - d.x, ey = y0 + dy * t - d.y;
      const lim = R + d.r * 0.4;
      if (ex * ex + ey * ey < lim * lim) {
        d.dead = true;
        const film = Math.min(1.2, d.m * 0.0016 + 0.05);
        ev.segment(d.x, d.y, d.x + dx * 0.15, d.y + dy * 0.15, Math.max(3, d.r * 1.6), 0, film, 0, 0, 0, 0, 1);
      }
    }
  }

  // Pushed-aside water: a row of beads on both edges of the track, a few left inside.
  strokeBeads(x0, y0, x1, y1, R, fog, slow) {
    const dx = x1 - x0, dy = y1 - y0;
    const L = Math.hypot(dx, dy);
    if (L < 0.01) return;
    const nx = -dy / L, ny = dx / L;
    const rnd = Math.random;
    let n = L / 45 * fog;
    while (n > 0) {
      if (n < 1 && rnd() > n) break;
      n -= 1;
      const t = rnd();
      const side = rnd() < 0.5 ? -1 : 1;
      const off = R * (1.12 + 0.12 * rnd());
      const bx = x0 + dx * t + nx * side * off, by = y0 + dy * t + ny * side * off;
      if (this.field.fogAt(bx, by, 0.8) < 0.3) continue;   // nothing to push aside on clear glass
      const b = this.add(x0 + dx * t + nx * side * off, y0 + dy * t + ny * side * off, 0.55 + 1.7 * Math.pow(rnd(), 2.2));
      if (b) b.rc = 99;
    }
    n = L / 140 * slow;
    while (n > 0) {
      if (n < 1 && rnd() > n) break;
      n -= 1;
      const t = rnd(), s = (rnd() - 0.5) * 1.5 * R;
      const b = this.add(x0 + dx * t + nx * s, y0 + dy * t + ny * s, 0.45 + 0.7 * rnd());
      if (b) b.rc = 99;
    }
  }

  // Pooled film (low points of strokes) beads up into drops. Called after each readback.
  collectFilm(ev, now) {
    const f = this.field;
    if (!f.valid) return;
    const { w, h, data, cooldown } = f;
    const bw = f.cssW / w, bh = f.cssH / h;
    let budget = 4;
    for (let ty = 0; ty < h && budget > 0; ty++) {
      for (let tx = 0; tx < w && budget > 0; tx++) {
        const i = ty * w + tx;
        const film = (data[i * 4 + 1] / 255) * 2;
        if (film < FILM_THR || cooldown[i] > now) continue;
        cooldown[i] = now + 1.5;
        budget--;
        const x = (tx + 0.5) * bw + (Math.random() - 0.5) * bw * 0.6;
        const y = (1 - (ty + 0.5) / h) * f.cssH + (Math.random() - 0.5) * bh * 0.6;
        const amount = film - FILM_THR * 0.5;
        // pooled film only forms small pinned beads along the low edge; runs come from the
        // per-stroke water budget (addFeed), which keeps their number predictable
        const vol = Math.min(6, amount * FILM_VOL * (bw * bh) / 25);
        let best = null, bd = (bw * 1.4) ** 2;
        for (const d of this.list) {
          if (d.dead) continue;
          const ddx = d.x - x, ddy = d.y - y;
          const q = ddx * ddx + ddy * ddy;
          if (q < bd) { bd = q; best = d; }
        }
        if (best) {
          if (best.r < 3) { best.m += vol; best.r = Math.cbrt(best.m); }
        } else {
          const d = this.add(x, y, Math.cbrt(vol));
          if (d) d.rc = 99;
        }
        ev.segment(x, y, x, y, Math.max(bw, bh) * 1.1, 0, 0, 0, 0, 0, amount * 0.9, 1);
      }
    }
  }

  update(dt, ctx) {
    const { ev, gravity, cssW, cssH } = ctx;
    const field = this.field;
    const gl = Math.hypot(gravity.x, gravity.y) || 1;
    const gx = gravity.x / gl, gy = gravity.y / gl;
    const px = -gy, py = gx;
    const list = this.list;

    // now and then an already-large pinned drop lets go
    this.kick -= dt;
    if (this.kick <= 0) {
      this.kick = 12 + Math.random() * 22;
      let cand = null;
      for (let k = 0; k < 40; k++) {
        const d = list[(Math.random() * list.length) | 0];
        if (d && !d.dead && !d.moving && d.r > 3.2 && d.y < cssH * 0.85 && (!cand || d.r > cand.r)) cand = d;
      }
      if (cand) {
        cand.rc = Math.min(cand.rc, 12);
        const target = cand.rc * 1.12;
        cand.m = Math.max(cand.m, target ** 3);
        cand.r = Math.cbrt(cand.m);
      }
    }

    this.runFeeds(dt);
    const n0 = list.length;
    for (let i = 0; i < n0; i++) {
      const d = list[i];
      if (d.dead) continue;
      const fog = field.fogAt(d.x, d.y, 0.8);
      const stick = 0.8 + 0.45 * vnoise(d.x * 0.045, d.y * 0.045);
      if (!d.moving) {
        d.m += GROW * d.grow * d.r * d.r * dt * (0.25 + 0.75 * fog);
        d.r = Math.cbrt(d.m);
        if (d.r > d.rc * stick) { d.moving = true; d.speed = 6; }
        // depletion zone: a big drop drinks the micro-droplets around it
        if (d.r > 1.3) ev.segment(d.x, d.y, d.x, d.y, d.r * 1.03 + 0.2, dt * 1.5, 0, 0, 0, 0, 0, 1);
        continue;
      }
      const ex = d.r / (d.rc * stick) - 1;
      const target = ex > 0 ? (35 + 240 * Math.min(1, ex * 2.2)) * Math.min(1.6, d.r / d.rc) : 0;
      d.speed += (target - d.speed) * (target > d.speed ? 3.5 : 10) * dt;
      if (ex < 0 && d.speed < 4) {        // stick
        d.moving = false; d.speed = 0; d.vx = 0; d.vy = 0;
        continue;
      }
      const lat = (vnoise(d.x * 0.018 + d.seed * 50, d.y * 0.007) - 0.5) * 1.5
                + (vnoise(d.x * 0.08 + d.seed * 9, d.y * 0.05) - 0.5) * 0.5;
      let dx = gx + px * lat, dy = gy + py * lat;
      const dl = Math.hypot(dx, dy) || 1;
      dx /= dl; dy /= dl;
      const ox = d.x, oy = d.y;
      const step = d.speed * dt;
      d.x += dx * step; d.y += dy * step;
      d.vx = dx * d.speed; d.vy = dy * d.speed;
      d.m += K_FOG * fog * 2 * d.r * step;
      d.m -= K_TRAIL * d.r * step;
      d.dist += step;
      if (d.dist > d.nextBead) {
        d.dist = 0;
        d.nextBead = 30 + Math.random() * 60;
        const br = d.r * (0.1 + 0.17 * Math.random());
        if (br > 0.45 && d.m > br ** 3 * 3) {
          const b = this.add(d.x - dx * d.r * 1.1 + px * (Math.random() - 0.5) * d.r * 0.9,
                             d.y - dy * d.r * 1.1 + py * (Math.random() - 0.5) * d.r * 0.9, br);
          if (b) b.rc = 99;
          d.m -= br ** 3;
        }
      }
      if (d.m < 0.2) { d.dead = true; continue; }
      d.r = Math.cbrt(d.m);
      ev.segment(ox, oy, d.x, d.y, d.r * 0.9, 1.0, 0.02, 0.2, 0.05, 0, 0, 1);
      if (d.y > cssH + 40 || d.y < -60 || d.x < -60 || d.x > cssW + 60) d.dead = true;
    }

    this.merge();
    if (list.some((d) => d.dead)) this.list = list.filter((d) => !d.dead);
  }

  merge() {
    const list = this.list;
    let maxR = 4;
    for (const d of list) if (!d.dead && d.r > maxR) maxR = d.r;
    const cell = Math.max(14, maxR * 2.1);
    const grid = this.grid;
    grid.clear();
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      if (d.dead) continue;
      const key = (Math.floor(d.x / cell) + 4096) * 8192 + (Math.floor(d.y / cell) + 4096);
      let a = grid.get(key);
      if (!a) grid.set(key, (a = []));
      a.push(i);
    }
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.dead) continue;
      const cx = Math.floor(a.x / cell), cy = Math.floor(a.y / cell);
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const bucket = grid.get((cx + ox + 4096) * 8192 + (cy + oy + 4096));
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i) continue;
            const b = list[j];
            if (b.dead || a.dead) continue;
            const dx = b.x - a.x, dy = b.y - a.y;
            const lim = 0.92 * (a.r + b.r);
            if (dx * dx + dy * dy > lim * lim) continue;
            // coalesce b into a (keep the identity of the larger one)
            const big = a.m >= b.m ? a : b, small = big === a ? b : a;
            const M = a.m + b.m;
            big.x = (a.x * a.m + b.x * b.m) / M;
            big.y = (a.y * a.m + b.y * b.m) / M;
            big.speed = (a.speed * a.m + b.speed * b.m) / M;
            big.moving = a.moving || b.moving;
            big.vx = (a.vx * a.m + b.vx * b.m) / M;
            big.vy = (a.vy * a.m + b.vy * b.m) / M;
            if (big.rc > 50) big.rc = small.rc < 50 ? small.rc : 7.2 + 3.6 * Math.random();
            big.m = M;
            big.r = Math.cbrt(M);
            small.dead = true;
          }
        }
      }
    }
  }

  fill() {
    const n = Math.min(this.list.length, this.max);
    const o = this.data;
    for (let i = 0; i < n; i++) {
      const d = this.list[i];
      const k = i * 8;
      o[k] = d.x; o[k + 1] = d.y; o[k + 2] = d.r; o[k + 3] = d.seed;
      o[k + 4] = d.moving ? d.vx : 0; o[k + 5] = d.moving ? d.vy : 0; o[k + 6] = 0; o[k + 7] = 0;
    }
    return n;
  }
}
