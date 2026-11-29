// The world outside the window is a photograph (assets/photo, see LICENSE.txt). This module frames
// it for the screen ("cover" fit that keeps the houses and lamps and trims the foreground snow
// first), knows where the photo's street lamps are (baked by bake/photo.py) and drives the wind.
// Scene uv: 0..1 across the screen, y down.

const SODIUM = [1.0, 0.62, 0.32];

export class Scene {
  constructor() {
    this.wind = 0;
    this.par = [0, 0];
    this.map = [0, 0, 1, 1];          // photo uv = map.xy + scene uv * map.zw
    this.photoLamps = [];             // photo uv, from photo.json
    this.cones = [];
    this.coneData = new Float32Array(8 * 4);
    this.domDir = [0, 1];
    this.aspect = 0;
    this.photoAspect = 16 / 9;
    this.focus = null;               // a visitor's own photo: frame around this point (photo uv)
    // the weather: 'snow' | 'rain' | 'clear'. A change fades the old weather out, then the new in;
    // `wx` is what is falling now and `wxLevel` (0..1) how much of it
    this.weather = 'snow';
    this.wx = 'snow';
    this.wxLevel = 1;
    // changing the view: the outside dims out, the new photo goes in while it is dark, then it
    // comes back up (smoothstepped in the shader input)
    this.fadeK = 1;
    this.fadeTarget = 1;
  }

  get fade() { const k = this.fadeK; return k * k * (3 - 2 * k); }
  dim() { this.fadeTarget = 0; }
  undim() { this.fadeTarget = 1; }
  // resolves once the outside is dark (or at once if it is not dimming, or the page is not drawn)
  dark() {
    return new Promise((res) => {
      const t0 = performance.now();
      const check = () => {
        // not dimming at all (the first photo of the visit): nothing to wait for
        if (this.fadeTarget > 0 || this.fadeK <= 0.001 || document.hidden || performance.now() - t0 > 1200) res();
        else requestAnimationFrame(check);
      };
      check();
    });
  }

  setWeather(w) {
    this.weather = w;
    if (!this.wxSet) { this.wx = w; this.wxLevel = w === 'clear' ? 0 : 1; this.wxSet = true; }   // first view: no fade
  }
  // how much snow / rain there is right now (0..1)
  get snow() { return this.wx === 'snow' ? this.wxLevel : 0; }
  get rain() { return this.wx === 'rain' ? this.wxLevel : 0; }

  setPhotoMeta(meta) {
    // the street lamps: compact clipped highlights above the ground line
    this.photoLamps = (meta.lamps || []).filter((l) => l.y < (meta.custom ? 0.6 : 0.5)).slice(0, 8);
    this.photoAspect = meta.width && meta.height ? meta.width / meta.height : 16 / 9;
    this.focus = meta.focus || null;
    this.aspect = 0;
  }

  frame(aspect) {
    if (Math.abs(aspect - this.aspect) < 1e-4) return;
    this.aspect = aspect;
    let x0 = 0, y0 = 0, w = 1, h = 1;
    const PA = this.photoAspect, F = this.focus;
    if (aspect > PA) {                    // wider screen: crop height, trimming the foreground first
      h = PA / aspect;
      y0 = Math.min(Math.max((F ? F[1] : 0.4) - h * 0.5, 0), 1 - h);
    } else {                              // narrower screen: crop width around the houses
      w = aspect / PA;
      // portrait: keep the orange restaurant and the centre lamp in frame
      const cx = F ? F[0] : aspect < 1 ? 0.6 : 0.47;
      x0 = Math.min(Math.max(cx - w * 0.5, 0), 1 - w);
    }
    this.map = [x0, y0, w, h];
    this.cones = this.photoLamps.map((l) => ({ x: (l.x - x0) / w, y: (l.y - y0) / h, r: l.r / h, p: 1 }));
    this.coneData.fill(0);
    this.cones.forEach((c, i) => this.coneData.set([c.x, c.y, 1, c.r], i * 4));
    let dx = 0, dy = 0;
    for (const c of this.cones) { dx += (c.x - 0.5) * aspect; dy += c.y - 0.5; }
    const len = Math.hypot(dx, dy) || 1;
    this.domDir = [dx / len, -dy / len];   // GL screen coords (y up)
  }

  // Force a gust now (debug hook: __fog.gust()).
  gust() { this.nextGust = 0; }

  update(dt, t, aspect) {
    this.frame(aspect);
    this.fadeK = this.fadeTarget < this.fadeK ? Math.max(0, this.fadeK - dt / 0.35) : Math.min(1, this.fadeK + dt / 0.9);
    if (this.wx !== this.weather) {
      this.wxLevel -= dt / 1.5;
      if (this.wxLevel <= 0) { this.wxLevel = 0; this.wx = this.weather; }
    } else if (this.wx !== 'clear') this.wxLevel = Math.min(1, this.wxLevel + dt / 4);
    // gentle sway between gusts
    const sway = 0.06 * Math.sin(t * 0.09) + 0.025 * Math.sin(t * 0.31 + 1.0);   // a calm evening
    // gusts are rare, gentle events: every 45-120 s one builds over ~2 s, holds 2-4 s, dies over ~3 s
    if (this.nextGust === undefined) this.nextGust = 45 + Math.random() * 60;
    this.nextGust -= dt;
    if (this.nextGust <= 0 && !this.g) {
      this.g = { age: 0, hold: 2 + Math.random() * 2, dir: Math.random() < 0.7 ? 1 : -1, peak: 0.3 + 0.12 * Math.random() };
      this.nextGust = 45 + Math.random() * 75;
      this.gustStarted = true;
    }
    let G = 0;
    if (this.g) {
      const g = this.g;
      g.age += dt;
      const up = Math.min(1, g.age / 2.0);
      const dd = Math.max(0, Math.min(1, (g.age - 2 - g.hold) / 3.0));
      const down = 1 - dd * dd * (3 - 2 * dd);
      G = g.peak * up * up * (3 - 2 * up) * down * g.dir;
      if (dd >= 1) this.g = null;
    }
    this.gustAmount = G;                                   // signed, about -0.42 .. 0.42
    this.wake = Math.max((this.wake || 0) - dt * 0.12, Math.abs(G));   // swirl lingers after a gust
    this.wind = sway + G * 1.2;
    // snowfall intensity slowly ebbs and builds over a minute or two
    this.intensity = 0.62 + 0.38 * (0.5 + 0.5 * Math.sin(t * 0.06 + 0.8) * Math.sin(t * 0.023 + 2.0));
  }

  // Light from the street lamps' cones at scene point (x, y): bright under each lamp, dark between.
  coneLight(x, y, aspect, lampPar) {
    let r = 0, g = 0, b = 0;
    for (const c of this.cones) {
      const cx = c.x + this.par[0] * lampPar, cy = c.y + this.par[1] * lampPar;
      const dy = y - cy;
      const dx = (x - cx) * aspect;
      const s = c.r / 0.018;                                     // apparent size of the lamp
      let k = Math.exp(-(dx * dx + dy * dy) / (0.0012 * s * s)) * 1.5;
      if (dy > 0) {
        const hw = (0.012 + dy * 0.35) * s;
        k += Math.exp(-2.5 * (dx / hw) ** 2) * Math.exp(-dy / (0.3 * s)) * Math.min(1, dy / (0.02 * s));
      }
      r += SODIUM[0] * k; g += SODIUM[1] * k; b += SODIUM[2] * k;
    }
    return [r * 4.5, g * 4.5, b * 4.5];
  }

  // Roughly how much light falls on a point of the glass (for the landed crystals).
  glassLight(x, y, aspect) {
    const L = this.coneLight(x, y, aspect, 0.35);
    return [L[0] * 0.4 + 0.16, L[1] * 0.4 + 0.2, L[2] * 0.4 + 0.32];
  }
}
