// The sound of the fire: a real recording of a wood fire, looped, its level following the
// flames. On top of it, synthesised: louder pops (the same events throw sparks), the knock of a
// log landing, the rush of air when you blow.
// Recording: "Campfire sound ambience" by Glaneur de sons, CC BY 3.0 (Freesound / Wikimedia Commons).
const LOOP_URL = 'assets/fire_loop.m4a', LOOP_MARGIN = 0.4;

export class FireAudio {
  constructor() {
    this.ctx = null;
    this.on = false;
    this.acc = 0;
    this.fire = null;
  }

  init() {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return false;
    const ctx = this.ctx = new C();
    const n = ctx.sampleRate * 3;
    const white = ctx.createBuffer(1, n, ctx.sampleRate), brown = ctx.createBuffer(1, n, ctx.sampleRate);
    const w = white.getChannelData(0), b = brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < n; i++) {
      w[i] = Math.random() * 2 - 1;
      last = (last + 0.02 * w[i]) / 1.02;
      b[i] = last * 3.5;
    }
    this.white = white;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);
    const loop = (buf, filterType, freq, q) => {
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = filterType; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(this.master);
      src.start();
      return { f, g };
    };
    this.hiss = loop(white, 'highpass', 6000, 0.5);
    this.wind = loop(white, 'bandpass', 900, 0.7);
    // one shared impulse: a crack is this click ringing through a resonance, not a burst of hiss
    const imp = this.impulse = ctx.createBuffer(1, 256, ctx.sampleRate), d = imp.getChannelData(0);
    for (let i = 0; i < 256; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / 14);
    this.burst = 0;
    // the recording, loaded when sound is first switched on
    fetch(LOOP_URL).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b)).then((buf) => {
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      src.loopStart = LOOP_MARGIN; src.loopEnd = buf.duration - LOOP_MARGIN;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass'; f.frequency.value = 9000; f.Q.value = 0.3;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(this.master);
      src.start(0, LOOP_MARGIN + Math.random() * (buf.duration - 2 * LOOP_MARGIN - 1));
      this.fire = { f, g };
    }).catch((e) => console.warn('fire recording failed to load', e));
    return true;
  }

  toggle() {
    if (!this.ctx && !this.init()) return false;
    this.on = !this.on;
    this.ctx.resume();
    this.master.gain.setTargetAtTime(this.on ? 0.9 : 0, this.ctx.currentTime, 0.25);
    return this.on;
  }

  resume() { if (this.on && this.ctx.state !== 'running') this.ctx.resume(); }

  // A crack of splitting wood: a sharp click with a short woody ring and a brighter snap on top.
  click(when, freq, q, dur, gain) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.impulse;
    src.playbackRate.value = 0.6 + Math.random() * 0.9;
    const body = ctx.createBiquadFilter();
    body.type = 'bandpass'; body.frequency.value = freq; body.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gain * 2.2;
    const dry = ctx.createGain();
    dry.gain.value = gain * 0.5;
    src.connect(body).connect(g).connect(this.master);
    src.connect(dry).connect(this.master);
    src.start(when);
  }

  pop(power) {
    if (!this.on) return;
    const t = this.ctx.currentTime;
    this.click(t, 500 + Math.random() * 900, 4, 0, 0.55 * power + 0.2);
    // a pop is rarely alone: a few smaller snaps right after
    for (let i = 0, n = 1 + (Math.random() * 4 * power | 0); i < n; i++) {
      this.click(t + 0.03 + Math.random() * 0.3, 900 + Math.random() * 2200, 5, 0, 0.08 + 0.2 * Math.random() * power);
    }
  }

  thud(power) {
    if (!this.on) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(95, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.16);
    g.gain.setValueAtTime(0.5 * power, t);
    g.gain.exponentialRampToValueAtTime(1e-4, t + 0.22);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.25);
    this.click(t, 260, 3, 0, 0.6 * power);
    for (let i = 0; i < 8 * power; i++) this.click(t + 0.05 + Math.random() * 0.6, 900 + Math.random() * 2500, 5, 0, 0.05 + 0.15 * Math.random());
  }

  update(dt, logs, bed) {
    if (!this.on) return;
    const t = this.ctx.currentTime;
    const flame = Math.min(1.6, logs.totalFlame() / 2.2);
    const damp = logs.list.reduce((s, l) => s + (1 - l.ignite), 0);
    this.acc += dt;
    if (this.acc > 0.12) {
      this.acc = 0;
      const gust = 0.75 + 0.5 * Math.random();
      // the recording follows the fire: full when it blazes, a faint tick of coals when it has died down
      if (this.fire) {
        const level = Math.min(1.25, 0.06 + 0.25 * bed + 0.75 * flame) * (1 + 0.25 * logs.blow);
        this.fire.g.gain.setTargetAtTime(4.5 * level, t, 0.5);
        this.fire.f.frequency.setTargetAtTime(2500 + 9000 * Math.min(1, flame), t, 0.6);
      }
      this.hiss.g.gain.setTargetAtTime(0.012 * Math.min(1, damp) * (0.4 + flame), t, 0.4);
      this.wind.g.gain.setTargetAtTime(0.06 * logs.blow, t, 0.08);
      this.wind.f.frequency.setTargetAtTime(600 + 700 * logs.blow, t, 0.1);
    }
    // the fine crackle of burning wood and settling coals
  }
}
