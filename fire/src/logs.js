// The logs: where they lie, how they catch, burn down to coals and collapse.
// To the simulation a log is a capsule; the mesh that is drawn follows the same pose.

// resting places on the grate (world metres): end a, end b, radius. Lower slots are filled first.
export const SLOTS = [
  { a: [-0.215, 0.172, 0.143], b: [0.200, 0.162, 0.145], r: 0.047 },
  { a: [-0.190, 0.287, 0.146], b: [0.225, 0.297, 0.148], r: 0.050 },
  { a: [-0.205, 0.243, 0.222], b: [0.170, 0.214, 0.232], r: 0.043 },
  { a: [-0.245, 0.150, 0.150], b: [0.075, 0.205, 0.300], r: 0.038 },
  { a: [0.255, 0.170, 0.160], b: [-0.030, 0.262, 0.312], r: 0.040 },
  // more wood (owner 11-30, "是不是可以多加一些木材"): a back log on the grate, and one across the top of the pile
  { a: [-0.225, 0.168, 0.300], b: [0.215, 0.160, 0.305], r: 0.044 },
  { a: [-0.150, 0.385, 0.200], b: [0.170, 0.378, 0.215], r: 0.040 },
];
// (a held log is one more: the shaders take MAXLOG = 8)
export const MAX_LOGS = SLOTS.length;

const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// Firewood burns differently by species.
//   ignite: how readily it catches   flame: how big the flames   life: how long it lasts
//   pop: how much it spits           ember: how well it holds a glow
//   bark: tint and saturation applied to the bark texture, face: colour of the split wood
export const WOODS = {
  pine: { name: '松木', note: '易燃，火大，噼啪多，烧得快', ignite: 1.7, flame: 1.15, life: 0.6, pop: 2.4, ember: 0.8, bark: [1.0, 1.0, 1.0, 1.0], face: [0.80, 0.62, 0.36] },
  oak: { name: '橡木', note: '难点着，火稳，烧得久，炭火旺', ignite: 0.55, flame: 0.85, life: 1.8, pop: 0.45, ember: 1.25, bark: [0.50, 0.48, 0.46, 0.35], face: [0.60, 0.45, 0.27] },
  birch: { name: '桦木', note: '树皮一点就着，火苗亮', ignite: 2.3, flame: 1.0, life: 1.0, pop: 1.0, ember: 1.0, bark: [2.3, 2.3, 2.25, 0.12], face: [0.86, 0.74, 0.52] },
};
export const WOOD_ORDER = ['pine', 'oak', 'birch'];
const SAVE_KEYS = ['slot', 'seed', 'wood', 'ignite', 'vol', 'char', 'glow', 'mass', 'flame'];

let nextId = 1;

export class Logs {
  constructor({ speed = 1, saved = null } = {}) {
    this.speed = speed;
    this.list = [];
    this.bed = [0.75, 0.9, 0.8];      // heat of the coals: left, centre, right
    this.blow = 0;
    this.blowX = 0;
    this.events = [];                 // { type: 'land' | 'collapse' | 'pop' | 'settle', pos, power }
    this.logA = new Float32Array(32);
    this.logB = new Float32Array(32);
    this.logC = new Float32Array(32);
    // a fire that has been going for a while
    this.nextWood = 0;
    if (saved && Array.isArray(saved.logs) && Array.isArray(saved.bed)) {
      // the fire kept burning while the page was closed: restore it, then live through the gap
      for (const s of saved.logs) if (WOODS[s.wood] && SLOTS[s.slot]) this.spawn(s.slot, s);
      this.bed = saved.bed.slice(0, 3).map((v) => clamp01(+v || 0));
      this.skip((Date.now() - saved.t) / 1000);
      return;
    }
    this.spawn(0, { wood: 'oak', ignite: 1, vol: 0.62, char: 0.75, glow: 0.7, mass: 0.8 });
    this.spawn(1, { wood: 'oak', ignite: 1, vol: 0.70, char: 0.65, glow: 0.6, mass: 0.85 });
    this.spawn(2, { wood: 'birch', ignite: 1, vol: 0.85, char: 0.40, glow: 0.35, mass: 0.95 });
  }

  // Live through a stretch of time nobody watched (page closed or in the background).
  skip(seconds) {
    let gap = Math.min(16 * 3600, Math.max(0, seconds));
    for (; gap > 0; gap -= 2) this.update(Math.min(2, gap));
    this.events.length = 0;
  }

  // true when nothing is burning or glowing any more
  cold() { return this.totalFlame() < 0.03 && Math.max(...this.bed) < 0.08 && !this.list.some((l) => l.glow > 0.15 && l.ignite > 0.5); }

  // A firelighter under the grate: gets a cold hearth going again.
  kindle() {
    this.bed = this.bed.map((b) => Math.max(b, 0.45));
    for (const l of this.list) if (!l.held) l.ignite = Math.max(l.ignite, 0.35);
  }

  save() {
    return {
      t: Date.now(), bed: this.bed,
      logs: this.list.filter((l) => !l.held).map((l) => Object.fromEntries(SAVE_KEYS.map((k) => [k, l[k]]))),
    };
  }

  // which species the next log from the basket is
  peekWood() { return WOOD_ORDER[this.nextWood % WOOD_ORDER.length]; }

  spawn(slot, s = {}) {
    const log = Object.assign({
      id: nextId++, slot, seed: Math.random(), wood: 'pine',
      ignite: 0, vol: 1, char: 0, glow: 0, mass: 1, flame: 0,
      move: 1, from: null, drop: 0,
    }, s);
    this.list.push(log);
    return log;
  }

  freeSlot() {
    for (let i = 0; i < SLOTS.length; i++) if (!this.list.some((l) => l.slot === i)) return i;
    return -1;
  }

  // A log in the hand: it follows the pointer until it is let go over the fire.
  hold(pos) {
    const slot = this.freeSlot();
    if (slot < 0) return null;
    const log = this.spawn(slot, { wood: this.peekWood() });
    this.nextWood++;
    log.held = pos;
    return log;
  }

  // Let go of a held log: it falls into the free place nearest to where it was dropped.
  release(log, at = log.held) {
    let best = -1, bd = 1e9;
    for (let i = 0; i < SLOTS.length; i++) {
      if (this.list.some((l) => l !== log && l.slot === i)) continue;
      // a higher place needs something under it
      if (i >= 2 && !this.list.some((l) => l !== log && l.slot < 2)) continue;
      const s = SLOTS[i], cx = (s.a[0] + s.b[0]) / 2, cz = (s.a[2] + s.b[2]) / 2;
      const d = Math.hypot(at[0] - cx, (at[2] - cz) * 0.6) + i * 0.02;
      if (d < bd) { bd = d; best = i; }
    }
    const p = this.pose(log);
    log.slot = best;
    log.from = { a: p.a, b: p.b };
    log.held = null;
    log.move = 0;
    log.drop = 1;
  }

  add() {
    const slot = this.freeSlot();
    if (slot < 0) return null;
    const s = SLOTS[slot];
    const log = this.spawn(slot);
    log.from = { a: [s.a[0], s.a[1] - 0.16, s.a[2] + 0.42], b: [s.b[0], s.b[1] - 0.20, s.b[2] + 0.50] };
    log.move = 0;
    log.drop = 1;
    return log;
  }

  pose(log) {
    const s = SLOTS[log.slot];
    const shrink = 0.5 + 0.5 * Math.sqrt(clamp01(log.mass));
    // a burnt log also sags a little onto whatever is under it
    const sag = (1 - shrink) * s.r * 0.9;
    if (log.held) {
      const h = log.held, half = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]) / 2;
      return { a: [h[0] - half, h[1], h[2] - 0.01], b: [h[0] + half, h[1] + 0.02, h[2] + 0.01], r: s.r, r0: s.r };
    }
    let a = [s.a[0], s.a[1], s.a[2] - sag], b = [s.b[0], s.b[1], s.b[2] - sag];
    if (log.move < 1 && log.from) {
      const t = log.move;
      const e = log.drop ? t * t : t * t * (3 - 2 * t);       // dropped logs accelerate, settling logs ease
      a = lerp3(log.from.a, a, e);
      b = lerp3(log.from.b, b, e);
    }
    return { a, b, r: s.r * shrink, r0: s.r };
  }

  totalFlame() { return this.list.reduce((s, l) => s + l.flame, 0); }

  update(dt) {
    const sp = this.speed;
    const fire = this.totalFlame();
    const bedMean = (this.bed[0] + this.bed[1] + this.bed[2]) / 3;
    // the heat a log feels from its surroundings decides how quickly it catches
    const ambient = clamp01(0.25 * fire + 0.5 * bedMean + 0.5 * this.blow);
    this.blow = Math.max(0, this.blow - dt * 1.4);

    for (const l of this.list) {
      if (l.held) continue;
      if (l.move < 1) {
        l.move = Math.min(1, l.move + dt / (l.drop ? 0.42 : 0.7));
        if (l.move >= 1) {
          const p = this.pose(l);
          this.events.push({ type: l.drop ? 'land' : 'settle', pos: lerp3(p.a, p.b, 0.5), a: p.a, b: p.b, power: l.drop ? 1 : 0.5 });
          l.drop = 0;
        }
        if (l.drop) continue;
      }
      const blow = this.blow, W = WOODS[l.wood];
      // catching fire: slow on a dying fire, quicker on a hot one, and it smokes meanwhile
      // (on a good fire pine flames up in ~12 s, oak takes most of a minute)
      if (l.ignite < 1) l.ignite = Math.min(1, l.ignite + dt * sp * W.ignite * (0.012 + 0.035 * ambient * ambient));
      const lit = l.ignite * l.ignite;
      // volatile fuel feeds the flames; char burns as glowing coal afterwards
      const rate = lit * (0.55 + 0.45 * clamp01(fire / 2) + 0.8 * blow);
      // a log flames for roughly twenty minutes and glows for a good while after (species vary)
      l.vol = Math.max(0, l.vol - dt * sp * rate / (1300 * W.life));
      l.char = Math.min(1, l.char + dt * sp * rate / 420);
      const target = W.flame * lit * Math.min(1, l.vol * 3.2) * (0.5 + 0.5 * clamp01((fire + bedMean) / 1.6)) * (1 + 0.08 * blow);
      l.flame += (target - l.flame) * Math.min(1, dt * 0.9);
      const glowT = clamp01(W.ember * l.char * (0.45 + 0.55 * (1 - l.vol)) * (0.5 + 0.5 * ambient) + 0.6 * blow * l.char);
      l.glow += (glowT - l.glow) * Math.min(1, dt * (glowT > l.glow ? 1.5 : 0.25));
      l.mass = Math.max(0, l.mass - dt * sp * (0.6 * lit * (1 - l.vol * 0.6) + 0.5 * l.glow) / (2400 * W.life));
      if (l.flame > 0.25 && Math.random() < dt * 0.22 * W.pop * l.flame * (0.3 + l.vol)) {
        const p = this.pose(l), t = Math.random();
        this.events.push({ type: 'pop', pos: lerp3(p.a, p.b, t), power: 0.3 + Math.random() * 0.7 });
      }
    }

    // a log that is nearly gone breaks up and falls into the coals
    for (const l of [...this.list]) {
      if (l.mass > 0.14 || l.move < 1 || l.held) continue;
      const p = this.pose(l);
      this.list.splice(this.list.indexOf(l), 1);
      this.events.push({ type: 'collapse', pos: lerp3(p.a, p.b, 0.5), a: p.a, b: p.b, power: 1 });
      for (let i = 0; i < 3; i++) this.bed[i] = Math.min(1.1, this.bed[i] + 0.22);
      // whatever was lying higher slides down into the gap
      for (const u of [...this.list].sort((x, y) => x.slot - y.slot)) {
        const free = this.freeSlot();
        if (free >= 0 && free < u.slot) {
          const q = this.pose(u);
          u.from = { a: q.a, b: q.b };
          u.slot = free;
          u.move = 0;
        }
      }
    }

    // the bed of coals is fed by what burns above it and slowly dies on its own
    for (let i = 0; i < 3; i++) {
      const x = (i - 1) * 0.17;
      let feed = 0;
      for (const l of this.list) {
        const p = this.pose(l);
        const cx = (p.a[0] + p.b[0]) / 2, half = Math.abs(p.b[0] - p.a[0]) / 2 + 0.06;
        feed += clamp01(1 - Math.abs(x - cx) / (half + 0.12)) * (0.5 * l.flame + 0.6 * l.glow);
      }
      const target = clamp01(0.55 * feed);
      const k = target > this.bed[i] ? 1 / 40 : 1 / 1500;
      this.bed[i] += (target - this.bed[i]) * Math.min(1, dt * sp * k);
    }
    this.pack();
  }

  pack() {
    this.n = Math.min(this.list.length, 8);
    for (let i = 0; i < this.n; i++) {
      const l = this.list[i], p = this.pose(l);
      this.logA.set([p.a[0], p.a[1], p.a[2], p.r], i * 4);
      this.logB.set([p.b[0], p.b[1], p.b[2], l.held || (l.move < 1 && l.drop) ? 0 : l.flame], i * 4);
      // wood that is catching but not yet burning cleanly smokes
      const smoulder = l.held || (l.move < 1 && l.drop) ? 0 : Math.min(1, 4 * l.ignite * (1 - l.ignite) + 0.6 * (1 - l.ignite) * Math.min(1, this.totalFlame()));
      this.logC.set([l.seed, l.glow, l.char, smoulder], i * 4);
    }
  }

  bedHeat() {
    const b = Math.min(1, this.blow);
    return this.bed.map((v, i) => Math.min(1.3, v * (1 + 0.3 * b * Math.max(0, 1 - Math.abs((i - 1) * 0.17 - this.blowX) / 0.3))));
  }
}
