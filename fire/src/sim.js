// The fire: a 2D combustion fluid solved on a few vertical planes inside the firebox.
// Each plane has velocity (m/s) and a state texture (heat, fuel, streak, smoke).
import { setUniforms, createTexture, createTarget, deleteTarget } from '../../src/gl.js';

export const DOMAIN = { x0: -0.46, z0: 0.02, size: 0.92 };
const JACOBI = [6, 6, 8, 16];       // iterations per level, fine to coarse

function fbo(gl, textures) {
  const f = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  const bufs = textures.map((t, i) => {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
    return gl.COLOR_ATTACHMENT0 + i;
  });
  gl.drawBuffers(bufs);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return f;
}

export class FireSim {
  constructor(gl, programs, { n = 256, planes, hearth }) {
    this.gl = gl;
    this.p = programs;
    this.n = n;
    this.planes = planes;
    this.hearth = hearth;
    this.h = DOMAIN.size / n;
    this.empty = gl.createVertexArray();
    this.layers = planes.map(() => {
      const vel = createTexture(gl, n, n), velTmp = createTexture(gl, n, n);
      const st = [createTexture(gl, n, n, { mips: true }), createTexture(gl, n, n, { mips: true })];
      return {
        vel, velTmp, st, cur: 0,
        velFbo: fbo(gl, [vel]),
        stepFbo: [fbo(gl, [velTmp, st[0]]), fbo(gl, [velTmp, st[1]])],
      };
    });
    this.curl = createTarget(gl, n, n, { label: 'curl' });
    this.div = [];
    this.pr = [];
    for (let l = 0, s = n; l < JACOBI.length; l++, s >>= 1) {
      this.div.push(createTarget(gl, s, s, { label: 'div ' + l }));
      this.pr.push([createTarget(gl, s, s, { label: 'p ' + l }), createTarget(gl, s, s, { label: 'p ' + l })]);
    }
    this.params = { buoy: 11, burn: 14, cool: 3, vort: 7, draft: 0.8, turb: 0.25, expand: 3, kappa: 50 };
  }

  state(i) { const L = this.layers[i]; return L.st[L.cur]; }

  draw(target, w, prog, uniforms) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, w, w);
    setUniforms(gl, prog, uniforms);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // env: { time, bed, logA, logB, logC, logN, push, pushF }
  step(dt, env) {
    const gl = this.gl, p = this.p, n = this.n, P = this.params;
    const texel = [1 / n, 1 / n];
    const o = this.hearth.opening;
    gl.disable(gl.BLEND);
    this.layers.forEach((L, i) => {
      const y = this.planes[i];
      this.draw(this.curl.fbo, n, p.curl, { uVel: L.vel, uTexel: texel });
      const next = 1 - L.cur;
      this.draw(L.stepFbo[next], n, p.step, {
        uVel: L.vel, uSt: L.st[L.cur], uCurl: this.curl.tex, uTexel: texel,
        uOrigin: [DOMAIN.x0, DOMAIN.z0], uSize: DOMAIN.size, uPlaneY: y,
        uWallX: o.w / 2 - (o.w - o.back_w) / 2 * (y / o.depth) - 0.012,
        uDt: dt, uTime: env.time, uLayer: i, uBed: env.bed,
        uBuoy: P.buoy, uBurn: P.burn, uCool: P.cool, uVort: P.vort, uDraft: P.draft, uTurb: P.turb,
        uLogA: env.logA, uLogB: env.logB, uLogC: env.logC, uLogN: env.logN,
        uPush: env.push, uPushF: env.pushF,
      });
      L.cur = next;
      // make the velocity divergence-free: coarse-to-fine Jacobi
      this.draw(this.div[0].fbo, n, p.div, { uVel: L.velTmp, uSt: L.st[L.cur], uTexel: texel, uH: this.h, uExpand: P.expand });
      for (let l = 1; l < this.div.length; l++) this.draw(this.div[l].fbo, this.div[l].w, p.copy, { uSrc: this.div[l - 1].tex });
      for (let l = this.div.length - 1; l >= 0; l--) {
        const pr = this.pr[l], s = pr[0].w, h = this.h * (n / s);
        if (l === this.div.length - 1) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, pr[0].fbo);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        } else {
          this.draw(pr[0].fbo, s, p.copy, { uSrc: this.pr[l + 1][0].tex });
        }
        for (let k = 0; k < JACOBI[l]; k++) {
          this.draw(pr[1].fbo, s, p.jacobi, { uP: pr[0].tex, uDiv: this.div[l].tex, uTexel: [1 / s, 1 / s], uH: h, uKappa: P.kappa });
          pr.reverse();
        }
      }
      this.draw(L.velFbo, n, p.grad, { uVel: L.velTmp, uP: this.pr[0][0].tex, uTexel: texel, uH: this.h });
      gl.bindTexture(gl.TEXTURE_2D, L.st[L.cur]);
      gl.generateMipmap(gl.TEXTURE_2D);
    });
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}
