// Pointer (mouse + multi-touch + pen), keyboard and the on-screen breath button.

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export class Input {
  // hooks: { segment(x0,y0,x1,y1,info), cap(x,y,R), interacted(), key(e) }
  constructor(canvas, button, hooks) {
    this.canvas = canvas;
    this.hooks = hooks;
    this.strokes = new Map();
    this.last = { x: innerWidth / 2, y: innerHeight / 2 };
    this.keyBreath = false;
    this.btnBreath = false;
    this.hold = 0;
    this.breathSeed = 0;
    this.touchSeen = false;

    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    canvas.addEventListener('lostpointercapture', (e) => this.up(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    const bOn = (e) => {
      e.preventDefault();
      try { button.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      this.btnBreath = true;
      button.classList.add('on');
      hooks.interacted();
      hooks.firstGesture?.();
    };
    const bOff = () => { this.btnBreath = false; button.classList.remove('on'); };
    button.addEventListener('pointerdown', bOn);
    button.addEventListener('pointerup', bOff);
    button.addEventListener('pointercancel', bOff);
    button.addEventListener('lostpointercapture', bOff);
    button.addEventListener('contextmenu', (e) => e.preventDefault());

    addEventListener('keydown', (e) => {
      if (e.code === 'Space') {
        e.preventDefault();
        if (!this.keyBreath) { this.keyBreath = true; hooks.interacted(); }
        return;
      }
      hooks.key(e);
    });
    addEventListener('keyup', (e) => { if (e.code === 'Space') this.keyBreath = false; });
    addEventListener('blur', () => { this.keyBreath = false; bOff(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.keyBreath = false; bOff(); } });
  }

  pos(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  pressureFactor(e) {
    if (e.pointerType === 'pen') return 0.55 + 0.9 * (e.pressure || 0.5);
    if (e.pointerType === 'touch') {
      // a fingertip is ~15 mm: use the reported contact size when there is one (css px diameter)
      if (e.width > 4 && e.height > 4) return Math.min(2.0, Math.max(1.0, Math.sqrt(e.width * e.height) / 2 / 26));
      return 1.55;
    }
    return 1;
  }

  down(e) {
    e.preventDefault();
    try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    if (e.pointerType === 'touch' && !this.touchSeen) { this.touchSeen = true; this.hooks.touch?.(); }
    const p = this.pos(e);
    this.last = p;
    const s = { x: p.x, y: p.y, x0: p.x, y0: p.y, t: e.timeStamp, t0: e.timeStamp, speed: -1, sp: 0,
      pf: this.pressureFactor(e), moved: false, touch: e.pointerType === 'touch', breathing: false,
      water: 0, pts: [{ x: p.x, y: p.y, R: 20 }] };
    // holding the breath button: a finger on the glass says where the breath goes (and moves it)
    if (this.btnBreath && s.touch) s.breathing = true;
    this.strokes.set(e.pointerId, s);
    this.hooks.interacted();
    this.hooks.firstGesture?.();
  }

  move(e) {
    const p0 = this.pos(e);
    this.last = p0;
    const s = this.strokes.get(e.pointerId);
    if (!s) return;
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    const evs = list.length ? list : [e];
    // breathing: the finger now steers the breath instead of drawing. But a finger that rested a
    // moment and then sets off quickly was starting a stroke, not breathing: give it back to drawing.
    if (s.breathing) {
      const quick = s.tb && e.timeStamp - s.tb < 320 && Math.hypot(p0.x - s.x0, p0.y - s.y0) > 10;
      if (!quick) { s.x0 = p0.x; s.y0 = p0.y; return; }
      s.breathing = false; s.tb = 0; s.noBreath = true;
    }
    for (const ce of evs) {
      const p = this.pos(ce);
      // a touch only starts drawing once the finger has clearly moved (a still press may be a
      // long-press breath; once that has started, moving carries the breath along)
      if (s.touch && !s.moved && Math.hypot(p.x - s.x0, p.y - s.y0) < 8) continue;
      const dx = p.x - s.x, dy = p.y - s.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.75) continue;
      const dtm = Math.max(1, ce.timeStamp - s.t);
      const inst = Math.min(8, dist / dtm); // css px per ms
      // first sample seeds the speed directly, so a fast stroke does not start wide and clean
      s.speed = s.speed < 0 ? inst : s.speed * 0.65 + inst * 0.35;
      const pf0 = s.pf, sp0 = s.moved ? s.sp : smoothstep(0.12, 2.6, s.speed);
      s.pf = s.pf * 0.8 + this.pressureFactor(ce) * 0.2;
      s.sp = smoothstep(0.12, 2.6, s.speed);
      this.hooks.segment(s, s.x, s.y, p.x, p.y, sp0, s.sp, pf0, s.pf);
      s.moved = true;
      s.x = p.x; s.y = p.y; s.t = ce.timeStamp;
    }
  }

  up(e) {
    const s = this.strokes.get(e.pointerId);
    if (!s) return;
    this.strokes.delete(e.pointerId);
    if (s.breathing) return;
    if (!s.moved) this.hooks.tap(s.x, s.y, s.pf);
    else this.hooks.end(s);
  }

  // Returns the breath splat for this frame, or null.
  breath(dt, cssW, cssH) {
    // long press (~0.5 s) without moving breathes at that spot
    let press = null;
    const now = performance.now();
    for (const s of this.strokes.values()) {
      if (!s.breathing && s.touch && !s.moved && !s.noBreath && now - s.t0 > 480) { s.breathing = true; s.tb = now; }
      if (s.breathing) press = s;
    }
    const on = this.keyBreath || this.btnBreath || !!press;
    if (!on) { this.hold = 0; return null; }
    if (this.hold === 0) this.breathSeed = Math.random() * 100;
    this.hold += dt;
    const base = Math.min(cssW, cssH) * 0.2 + 40;
    const R = base * (1 + 0.45 * Math.min(1, this.hold / 1.2));
    // where: the finger that is breathing, else the pointer (the button alone breathes where you
    // last touched the glass)
    const at = press ? { x: press.x0, y: press.y0 } : this.last;
    return { x: at.x, y: at.y, R, amount: dt * 2.6 * Math.min(1, 0.6 + this.hold * 3), seed: this.breathSeed };
  }
}
