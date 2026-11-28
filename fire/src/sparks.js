// Sparks: small burning bits thrown up by pops, falling logs and the poker. CPU particles in
// world space, drawn as short motion-blurred streaks.
const MAX = 700;

export class Sparks {
  constructor() {
    this.p = new Float32Array(MAX * 8);   // x y z vx vy vz life maxLife
    this.s = new Float32Array(MAX * 2);   // size, heavy
    this.n = 0;
    this.data = new Float32Array(MAX * 8);
    this.count = 0;
  }

  emit(pos, count, power = 1, spread = 0.03) {
    for (let k = 0; k < count && this.n < MAX; k++) {
      const o = this.n * 8;
      const a = Math.random() * Math.PI * 2, up = 0.3 + Math.random() * 1.3;
      const sp = (0.15 + Math.random() * Math.random() * 1.6) * power;
      this.p[o] = pos[0] + (Math.random() - 0.5) * spread * 2;
      this.p[o + 1] = pos[1] + (Math.random() - 0.5) * spread;
      this.p[o + 2] = pos[2] + (Math.random() - 0.5) * spread;
      this.p[o + 3] = Math.cos(a) * sp * 0.55;
      this.p[o + 4] = Math.sin(a) * sp * 0.25 - 0.1 * sp;
      this.p[o + 5] = up * sp;
      const life = 0.35 + Math.random() * Math.random() * 2.6;
      this.p[o + 6] = life; this.p[o + 7] = life;
      this.s[this.n * 2] = 0.6 + Math.random() * Math.random() * 1.6;
      this.s[this.n * 2 + 1] = Math.random() < 0.25 ? 1 : 0;
      this.n++;
    }
  }

  // project(world) -> [clipX, clipY, viewDepth]
  update(dt, time, project, pxH, fire) {
    let w = 0;
    this.count = 0;
    for (let i = 0; i < this.n; i++) {
      const o = i * 8, p = this.p;
      p[o + 6] -= dt;
      if (p[o + 6] <= 0 || p[o + 2] < 0.005) continue;
      const heavy = this.s[i * 2 + 1];
      // carried by the hot air rising over the fire, jostled by its eddies
      const x = p[o], z = p[o + 2];
      const core = Math.exp(-(x * x) / 0.05) * fire;
      const ax = -x * 1.6 * core + Math.sin(time * 9 + i * 1.7 + z * 20) * 1.6;
      const az = (heavy ? -4.5 : 0.4) + 3.2 * core + Math.cos(time * 7 + i * 2.3) * 1.0;
      const drag = heavy ? 0.6 : 2.2;
      p[o + 3] += dt * (ax - drag * p[o + 3]);
      p[o + 4] += dt * (0.25 * core - drag * p[o + 4]);
      p[o + 5] += dt * (az - drag * (p[o + 5] - 0.9 * core));
      p[o] += dt * p[o + 3]; p[o + 1] += dt * p[o + 4]; p[o + 2] += dt * p[o + 5];
      // sparks stay in the firebox: they bounce off the brick, and the draught takes them up the
      // flue (behind the lintel) instead of out into the room
      const wallX = 0.385 - 0.25 * Math.max(0, p[o + 1]);
      if (Math.abs(p[o]) > wallX) { p[o] = Math.sign(p[o]) * wallX; p[o + 3] *= -0.4; }
      if (p[o + 1] > 0.42) { p[o + 1] = 0.42; p[o + 4] *= -0.4; }
      if (p[o + 1] < 0.05) p[o + 4] += dt * 30 * (0.05 - p[o + 1]) + dt * 2;
      if (p[o + 1] < 0.0) { p[o + 1] = 0.0; p[o + 4] = Math.abs(p[o + 4]) * 0.3; }
      if (p[o + 2] > 0.63) { p[o + 6] = 0; continue; }
      if (w !== i) {
        p.copyWithin(w * 8, o, o + 8);
        this.s.copyWithin(w * 2, i * 2, i * 2 + 2);
      }
      const q = w * 8;
      w++;
      const a = project([p[q], p[q + 1], p[q + 2]]);
      const sh = 0.02;      // shutter time
      const b = project([p[q] - p[q + 3] * sh, p[q + 1] - p[q + 4] * sh, p[q + 2] - p[q + 5] * sh]);
      const f = p[q + 6] / p[q + 7];
      const size = this.s[(w - 1) * 2];
      const d = this.count * 8;
      this.data[d] = a[0]; this.data[d + 1] = a[1]; this.data[d + 2] = b[0]; this.data[d + 3] = b[1];
      this.data[d + 4] = (1.5 * size + 0.6) / pxH;
      this.data[d + 5] = 90 * Math.min(1, f * 2.5) * f * size;
      this.data[d + 6] = f; this.data[d + 7] = 0;
      this.count++;
    }
    this.n = w;
  }
}
