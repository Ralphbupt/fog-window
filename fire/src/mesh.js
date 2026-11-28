// The logs you see: split firewood generated on the fly (bark relief from a scanned bark
// height map), shaded in real time: firelight from the same light positions the hearth was
// baked with, charring that spreads over the wood, and embers glowing in the cracks.
import { createProgram, setUniforms } from '../../src/gl.js';
import { HEADER, NOISE, LOGS } from './shaders.js';
import { SLOTS, WOODS } from './logs.js';

const NX = 64, NP = 96, STRIDE = 11;

function rng(seed) {
  let s = (seed * 2147483647) | 0 || 1;
  return () => ((s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d), s = Math.imul(s ^ (s >>> 12), 0x297a2d39), (s ^= s >>> 15) >>> 0) / 4294967296);
}
function noise1(rand, n) {              // smooth periodic-ish 1D noise table
  const t = Array.from({ length: n + 1 }, () => rand());
  return (x) => { const i = Math.floor(x), f = x - i, a = t[((i % n) + n) % n], b = t[(((i + 1) % n) + n) % n]; return a + (b - a) * f * f * (3 - 2 * f); };
}

// One log, in metres, in its own frame: x along the log (0..len), y/z the cross-section.
// Vertex: pos 3, normal 3, uv 2, kind 1 (0 bark, 1 split face, 2 end), pith-relative 2
function buildLog(len, radius, seed, disp) {
  const rand = rng(seed);
  // cross-section: a wedge of a trunk. arc = how much of the bark circle it keeps
  const kind = rand();
  const arc = kind < 0.55 ? Math.PI * 2 : kind < 0.85 ? Math.PI * (0.95 + 0.2 * rand()) : Math.PI * (0.55 + 0.25 * rand());
  const round = arc >= Math.PI * 2 - 1e-3;
  const nArc = round ? NP : Math.round(NP * 0.62), nFace = round ? 0 : (NP - nArc) / 2 | 0;
  const wob = noise1(rand, 7), bend = noise1(rand, 3), fibre = noise1(rand, 40), tw = noise1(rand, 5), lump = noise1(rand, 6);
  const cut = [(rand() - 0.5) * 0.5, (rand() - 0.5) * 0.5, (rand() - 0.5) * 0.5, (rand() - 0.5) * 0.5];   // slanted saw cuts
  // profile points before centring: [y, z, kind, s (perimeter coordinate, m)]
  const prof = [];
  for (let i = 0; i < nArc; i++) {
    const t = i / (round ? nArc : nArc - 1), a = -arc / 2 + arc * t + Math.PI / 2;
    prof.push([Math.cos(a), Math.sin(a), 0, t * arc]);
  }
  if (!round) {
    const p0 = prof[nArc - 1], p1 = prof[0];
    for (let i = 1; i <= nFace; i++) prof.push([p0[0] * (1 - i / nFace), p0[1] * (1 - i / nFace), 1, i / nFace]);
    for (let i = 1; i < nFace; i++) prof.push([p1[0] * (i / nFace), p1[1] * (i / nFace), 1, 1 + i / nFace]);
  }
  const M = prof.length;
  let cy = 0, cz = 0;
  for (const p of prof) { cy += p[0]; cz += p[1]; }
  cy /= M; cz /= M;
  let rmax = 0;
  for (const p of prof) rmax = Math.max(rmax, Math.hypot(p[0] - cy, p[1] - cz));
  const R = radius / rmax * 1.08;         // trunk radius so that the wedge fills the capsule
  const dw = disp.w, dh = disp.h;
  const height = (u, v) => {              // bark relief, bilinear, wrapping
    u = (u % 1 + 1) % 1 * dw; v = (v % 1 + 1) % 1 * dh;
    const i = u | 0, j = v | 0, f = u - i, g = v - j, i1 = (i + 1) % dw, j1 = (j + 1) % dh;
    return (disp.d[j * dw + i] * (1 - f) + disp.d[j * dw + i1] * f) * (1 - g) + (disp.d[j1 * dw + i] * (1 - f) + disp.d[j1 * dw + i1] * f) * g;
  };
  const TEXM = 0.30;                      // metres covered by one repeat of the bark texture
  const u0 = rand(), v0 = rand();
  const rings = NX + 1, nv = rings * M + 2 * (M + 1);
  const V = new Float32Array(nv * STRIDE);
  const P = (ix, ip) => (ix * M + ip) * STRIDE;
  for (let ix = 0; ix < rings; ix++) {
    const tx = ix / NX, x = tx * len;
    const by = (bend(tx * 2) - 0.5) * 0.024, bz = (bend(tx * 2 + 1.5) - 0.5) * 0.024;
    const taper = (1 + (tx - 0.5) * 0.12) * (0.93 + 0.14 * lump(tx * 4));
    const twist = (tw(tx * 2) - 0.5) * 0.25;
    for (let ip = 0; ip < M; ip++) {
      const p = prof[ip];
      let y = p[0], z = p[1], k = p[2], dr = 0;
      const ang = Math.atan2(z, y);
      if (k === 0) {
        const u = u0 + x / TEXM, v = v0 + (p[3] * R) / TEXM;
        dr = (height(u, v) - 0.5) * 0.011 + (wob(ang * 1.1 + tx * 2) - 0.5) * 0.008;
        const rr = 1 + dr / R;
        y *= rr; z *= rr;
      } else {
        // a split face is never flat: long splinters and steps along the grain
        const across = p[3] > 1 ? p[3] - 1 : p[3];
        const edge = Math.sin(Math.min(1, across) * Math.PI);
        const n = (fibre(across * 9 + (p[3] > 1 ? 20 : 0)) - 0.5) * 0.10 + (bend(tx * 3 + across * 4) - 0.5) * 0.10;
        const nyv = -Math.sin(ang), nzv = Math.cos(ang);
        y += nyv * n * edge * (p[3] > 1 ? -1 : 1); z += nzv * n * edge * (p[3] > 1 ? -1 : 1);
      }
      const c = Math.cos(twist), s = Math.sin(twist);
      const yy = ((y - cy) * c - (z - cz) * s) * R * taper + by, zz = ((y - cy) * s + (z - cz) * c) * R * taper + bz;
      const o = P(ix, ip);
      // the ends are sawn at a slight angle
      const e0 = Math.max(0, 1 - tx * 6), e1 = Math.max(0, 1 - (1 - tx) * 6);
      V[o] = x + e0 * (yy * cut[0] + zz * cut[1]) + e1 * (yy * cut[2] + zz * cut[3]); V[o + 1] = yy; V[o + 2] = zz;
      V[o + 6] = k === 0 ? u0 + x / TEXM : x / 0.25;
      V[o + 7] = k === 0 ? v0 + (p[3] * R) / TEXM : p[3];
      V[o + 8] = k;
      V[o + 9] = y * R; V[o + 10] = z * R;
    }
  }
  // normals of the side from the displaced grid
  const sub = (a, b) => [V[a] - V[b], V[a + 1] - V[b + 1], V[a + 2] - V[b + 2]];
  for (let ix = 0; ix < rings; ix++) for (let ip = 0; ip < M; ip++) {
    const dx = sub(P(Math.min(ix + 1, NX), ip), P(Math.max(ix - 1, 0), ip));
    const dp = sub(P(ix, (ip + 1) % M), P(ix, (ip + M - 1) % M));
    const n = [dx[1] * dp[2] - dx[2] * dp[1], dx[2] * dp[0] - dx[0] * dp[2], dx[0] * dp[1] - dx[1] * dp[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1, o = P(ix, ip);
    V[o + 3] = n[0] / l; V[o + 4] = n[1] / l; V[o + 5] = n[2] / l;
  }
  // end caps: a fan around the centre, slightly uneven like a saw cut
  const idx = [];
  for (let ix = 0; ix < NX; ix++) for (let ip = 0; ip < M; ip++) {
    const a = ix * M + ip, b = ix * M + (ip + 1) % M, c = a + M, d = b + M;
    idx.push(a, c, b, b, c, d);
  }
  for (let e = 0; e < 2; e++) {
    const base = rings * M + e * (M + 1), ix = e ? NX : 0, nx = e ? 1 : -1;
    let sy = 0, sz = 0;
    for (let ip = 0; ip < M; ip++) { sy += V[P(ix, ip) + 1]; sz += V[P(ix, ip) + 2]; }
    const co = base * STRIDE;
    const c0 = e ? cut[2] : cut[0], c1 = e ? cut[3] : cut[1], nl = Math.hypot(1, c0, c1);
    V.set([(e ? len : 0) + sy / M * c0 + sz / M * c1, sy / M, sz / M, nx / nl, -nx * c0 / nl, -nx * c1 / nl, 0, 0, 2, -cy * R, -cz * R], co);
    for (let ip = 0; ip < M; ip++) {
      const s = P(ix, ip), o = (base + 1 + ip) * STRIDE;
      V.set([V[s], V[s + 1], V[s + 2], nx / nl, -nx * c0 / nl, -nx * c1 / nl, 0, 0, 2, V[s + 9], V[s + 10]], o);
      const a = base + 1 + ip, b = base + 1 + (ip + 1) % M;
      if (e) idx.push(base, a, b); else idx.push(base, b, a);
    }
  }
  return { verts: V, idx: new Uint16Array(idx), len, radius };
}

const VS = HEADER + NOISE + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNor;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec3 aExtra;    // kind, pith-relative y z
uniform vec3 uA;
uniform mat3 uFrame;       // columns: along, side, up (unit)
uniform vec3 uScale;       // along, cross
uniform vec4 uView;
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform float uTanHalf;
uniform float uErode;
out vec3 vP;
out vec3 vN;
out vec2 vUv;
out vec3 vExtra;
out vec3 vLocal;
out float vDepth;
void main() {
  // burnt wood loses its edges: eat into the surface unevenly
  vec3 l = aPos - aNor * uErode * (0.2 + 1.6 * vnoise3(aPos * 34.0) * vnoise3(aPos * 90.0 + 3.0) + 2.2 * smoothstep(0.35, 0.8, vnoise3(aPos * 13.0 + 7.0)));
  l *= vec3(uScale.x, uScale.y, uScale.y);
  vec3 w = uA + uFrame * l;
  vP = w;
  vN = uFrame * (aNor / vec3(uScale.x, uScale.y, uScale.y));
  vUv = aUv; vExtra = aExtra; vLocal = aPos;
  vec3 c = transpose(uCamRot) * (w - uCamPos);
  float d = -c.z;
  vec2 m = vec2(0.5 + c.x / d / (2.0 * uTanHalf), 0.5 - c.y / d / (2.0 * uTanHalf));
  vec2 s = (m - uView.xy) / uView.zw;
  vDepth = d;
  gl_Position = vec4((s.x * 2.0 - 1.0) * d, (1.0 - s.y * 2.0) * d, ((d - 2.0) / 3.0 * 2.0 - 1.0) * d, d);
}`;

const FS = HEADER + NOISE + LOGS + `
in vec3 vP;
in vec3 vN;
in vec2 vUv;
in vec3 vExtra;
in vec3 vLocal;
in float vDepth;
uniform sampler2D uBark;
uniform sampler2D uBarkN;
uniform sampler2D uLight;
uniform vec3 uLightPos[9];
uniform vec3 uEmberW;
uniform float uFlameLight;
uniform float uTime;
uniform float uBlow;
uniform float uRoom;
uniform int uSelf;
uniform vec4 uBurn;      // char, glow, flame, seed
uniform float uRadius;
uniform vec4 uWood;      // tint rgb, saturation: the species of the wood
uniform vec3 uFace;      // colour of its split wood
out vec4 o;

// distance from segment p->q to the axis of log i, against its radius: soft shadow
float shade(vec3 p, vec3 q, int i) {
  vec3 a = uLogA[i].xyz, u = q - p, v = uLogB[i].xyz - a, w = p - a;
  float A = dot(u, u), B = dot(u, v), C = dot(v, v), D = dot(u, w), E = dot(v, w);
  float den = A * C - B * B;
  float s = den > 1e-8 ? clamp((B * E - C * D) / den, 0.0, 1.0) : 0.0;
  float t = clamp((B * s + E) / C, 0.0, 1.0);
  s = clamp((B * t - D) / A, 0.0, 1.0);
  float d = length(w + u * s - v * t);
  float r = uLogA[i].w;
  return smoothstep(r * 0.55, r * 1.25, d);
}
vec2 voronoi(vec2 x) {       // distance to the nearest cell edge, cell random
  ivec2 n = ivec2(floor(x));
  vec2 f = fract(x), mg, mr;
  float md = 8.0, id = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec2 g = ivec2(i, j);
    vec2 o2 = vec2(hash2(n + g, 1u), hash2(n + g, 2u));
    vec2 r = vec2(g) + o2 - f;
    float d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = vec2(g); id = hash2(n + g, 3u); }
  }
  md = 8.0;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
    ivec2 g = ivec2(mg) + ivec2(i, j);
    vec2 o2 = vec2(hash2(n + g, 1u), hash2(n + g, 2u));
    vec2 r = vec2(g) + o2 - f;
    if (dot(mr - r, mr - r) > 1e-5) md = min(md, dot(0.5 * (mr + r), normalize(r - mr)));
  }
  return vec2(md, id);
}
void main() {
  vec3 N = normalize(vN);
  float kind = vExtra.x;
  float seed = uBurn.w;
  vec3 albedo;
  float spec = 0.0;
  if (kind < 0.5) {
    albedo = pow(texture(uBark, vUv).rgb, vec3(2.2)) * 0.8;
    albedo = mix(vec3(dot(albedo, vec3(0.3, 0.6, 0.1))), albedo, uWood.a) * uWood.rgb;
    // tangent frame from derivatives, for the bark normal map
    vec3 dp1 = dFdx(vP), dp2 = dFdy(vP);
    vec2 du1 = dFdx(vUv), du2 = dFdy(vUv);
    vec3 dp2p = cross(dp2, N), dp1p = cross(N, dp1);
    vec3 Tn = dp2p * du1.x + dp1p * du2.x, Bn = dp2p * du1.y + dp1p * du2.y;
    float inv = inversesqrt(max(dot(Tn, Tn), dot(Bn, Bn)) + 1e-12);
    vec3 nm = texture(uBarkN, vUv).xyz * 2.0 - 1.0;
    N = normalize(mat3(Tn * inv, Bn * inv, N) * vec3(nm.xy * 1.3, nm.z));
  } else if (kind < 1.5) {
    // split wood: long fibres, a few darker streaks
    float f1 = fbm3(vec3(vLocal.x * 5.0, vUv.y * 60.0, seed * 9.0));
    float f2 = vnoise3(vec3(vLocal.x * 18.0, vUv.y * 420.0, seed * 5.0));
    albedo = mix(uFace * 0.66, uFace, f1) * (0.82 + 0.3 * f2);
    albedo *= 1.0 - 0.35 * smoothstep(0.62, 0.8, vnoise3(vec3(vLocal.x * 3.0, vUv.y * 25.0, seed * 3.0 + 4.0)));
    float bump = vnoise3(vec3(vLocal.x * 18.0, vUv.y * 420.0 + 0.6, seed * 5.0)) - f2;
    N = normalize(N + cross(N, normalize(dFdx(vP) + 1e-6)) * bump * 0.9);
  } else {
    // end grain: growth rings around the pith, a few drying cracks, the bark as a dark rim
    vec2 q = vExtra.yz;
    float d = length(q) / uRadius, a = atan(q.y, q.x);
    float wig = fbm3(vec3(q * 60.0, seed * 7.0)) * 0.12;
    float ring = 0.5 + 0.5 * sin((d + wig) * 70.0);
    albedo = mix(uFace * 0.58, uFace * 0.92, smoothstep(0.1, 0.9, d)) * (0.78 + 0.26 * ring);
    float crack = smoothstep(0.93, 0.985, vnoise3(vec3(a * 5.0, seed * 30.0, 1.0))) * smoothstep(0.15, 0.6, d);
    albedo *= 1.0 - 0.75 * crack;
    albedo *= 0.75 + 0.25 * vnoise3(vec3(q * 900.0, 2.0));
  }

  // charring spreads from the underside and wherever the wood happened to catch first
  float C = uBurn.x;
  float n1 = fbm3(vP * 22.0 + seed * 40.0);
  float front = C * 1.55 - n1 * 0.75 - 0.20 * N.z - (kind > 1.5 ? 0.12 : 0.0);
  float ch = smoothstep(0.0, 0.16, front);
  float perim = kind < 0.5 ? vUv.y * 0.30 : (kind < 1.5 ? vUv.y * 0.05 : vExtra.y) + vLocal.z;
  // Char cracks into blocks along the grain: long cracks running with the fibres, shorter
  // ones across, staggered row by row. vo.x: distance to the nearest crack, vo.y: block random.
  vec2 cu = vec2(vLocal.x / 0.017, perim / 0.0095) + seed * 50.0;
  cu.y += (vnoise3(vec3(vLocal.x * 28.0, perim * 40.0, seed)) - 0.5) * 1.6 + (vnoise3(vP * 95.0 + 3.0) - 0.5) * 0.7;
  float row = floor(cu.y);
  cu.x += hash2(ivec2(int(row), 7), 5u) * 9.0 + (vnoise3(vec3(vP * 70.0)) - 0.5) * 0.9 + fract(cu.y) * (hash2(ivec2(int(row), 3), 6u) - 0.5) * 0.8;
  ivec2 cell = ivec2(int(floor(cu.x)), int(row));
  vec2 fc = fract(cu);
  float across = min(fc.x, 1.0 - fc.x) * 1.8;
  // some blocks are twice as long: skip a cross crack now and then
  if (hash2(ivec2(int(floor(cu.x + 0.5)), int(row)), 9u) < 0.35) across = 1.0;
  // deep cracks run across the grain; the ones along it are fine hairlines, so it reads as
  // alligator char rather than brickwork
  vec2 vo = vec2(min(min(fc.y, 1.0 - fc.y) * 2.6, across), hash2(cell, 3u));
  float cw = 0.04 + 0.12 * vnoise3(vP * 30.0 + 5.0);
  // not every joint has opened up
  float crackLine = smoothstep(cw, 0.0, vo.x) * smoothstep(0.30, 0.55, vnoise3(vP * 26.0 + 11.0));
  // char: black and matt, breaking into small blocks along the grain; old char greys with ash
  float ashy = smoothstep(0.8, 1.5, front) * smoothstep(0.45, 0.8, vnoise3(vP * 45.0 + vo.y * 9.0));
  vec3 charCol = mix(vec3(0.020, 0.018, 0.016) * (0.85 + 0.3 * vo.y), vec3(0.075, 0.07, 0.066), ashy * 0.6);
  charCol *= (1.0 - 0.6 * crackLine) * (0.7 + 0.6 * vnoise3(vP * 120.0));
  float scorch = smoothstep(-0.25, 0.0, front);
  albedo = mix(albedo * (1.0 - 0.75 * scorch), charCol, ch);

  // firelight: the same nine lights the hearth was baked with
  vec3 E = vec3(0.0);
  for (int i = 0; i < 9; i++) {
    float w = i < 3 ? uEmberW[i] : texelFetch(uLight, ivec2(i % 3, i / 3 - 1), 0).r * uFlameLight;
    if (w < 1e-4) continue;
    vec3 L = uLightPos[i] - vP;
    float d2 = dot(L, L);
    vec3 l = L * inversesqrt(d2);
    float ndl = max((dot(N, l) + 0.12) / 1.12, 0.0);
    float sh = 1.0;
    for (int j = 0; j < MAXLOG; j++) { if (j >= uLogN) break; if (j != uSelf) sh *= shade(vP + N * 0.004, uLightPos[i], j); }
    vec3 lc = i < 3 ? vec3(1.0, 0.36, 0.10) : vec3(1.0, 0.56, 0.22);
    E += lc * (w * 0.242 * ndl * sh / (d2 + 0.03));
  }
  // what the fire lights in front of it (hearth slab, floor, the room) shines back on the faces
  // turned towards the room, so they are not just silhouettes
  {
    float total = uEmberW.x + uEmberW.y + uEmberW.z;
    for (int i = 0; i < 6; i++) total += texelFetch(uLight, ivec2(i % 3, i / 3), 0).r * uFlameLight;
    vec3 Lf = normalize(vec3(-vP.x * 0.5, -0.9, -0.35));
    E += vec3(1.0, 0.50, 0.20) * total * 0.085 * (0.25 + 0.75 * max(dot(N, Lf), 0.0));
  }
  vec3 col = albedo * (E + vec3(0.62, 0.74, 1.0) * 0.05 * uRoom * (0.55 + 0.45 * max(-N.y, 0.0) + 0.25 * N.z));

  // embers: where the char is hot it glows, first in the cracks, then whole blocks
  float G = uBurn.y;
  float slow = smoothstep(0.28, 0.72, fbm3(vP * 11.0 + seed * 9.0 + vec3(0.0, uTime * 0.06, uTime * 0.03)));
  float flick = vnoise3(vec3(vo.y * 37.0, uTime * 0.9, seed));
  float heat = ch * (G * (0.15 + 1.5 * slow) + 0.30 * G * max(-N.z, 0.0) + uBlow * 0.35 * C * (0.5 + slow));
  float inCrack = crackLine * smoothstep(0.42, 0.70, heat) * (0.5 + 0.7 * flick);
  float face = smoothstep(0.95, 1.45, heat + 0.2 * flick) * (0.55 + 0.45 * vo.y);
  // the wood beside a hot crack glows too, dimmer
  float halo = smoothstep(0.4, 0.0, vo.x) * smoothstep(0.55, 0.9, heat) * 0.2;
  float g = clamp(max(max(inCrack, halo), face) + 0.5 * inCrack * face, 0.0, 1.3);
  vec3 glow = mix(vec3(1.0, 0.07, 0.003), vec3(1.0, 0.27, 0.03), smoothstep(0.3, 1.2, g * heat)) * g * (0.5 + 2.6 * heat * heat);
  col = col * (1.0 - 0.5 * g) + glow;
  o = vec4(col, vDepth);
}`;

export class LogMeshes {
  constructor(gl, hearth, bark, barkN, dispImg) {
    this.gl = gl;
    this.prog = createProgram(gl, 'logs', VS, FS);
    this.bark = bark; this.barkN = barkN;
    for (const t of [bark, barkN]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    }
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(dispImg, 0, 0, 256, 256);
    const px = cx.getImageData(0, 0, 256, 256).data;
    this.disp = { w: 256, h: 256, d: Float32Array.from({ length: 65536 }, (_, i) => px[i * 4] / 255) };
    this.lightPos = new Float32Array(hearth.lights.flatMap((l) => l.pos));
    this.byLog = new Map();
  }

  get(log) {
    let m = this.byLog.get(log.id);
    if (m) return m;
    const gl = this.gl, s = SLOTS[log.slot];
    const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]);
    const g = buildLog(len, s.r, log.seed, this.disp);
    m = { vao: gl.createVertexArray(), vbo: gl.createBuffer(), ibo: gl.createBuffer(), n: g.idx.length, len, radius: s.r, roll: log.seed * 6.283 };
    gl.bindVertexArray(m.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, g.verts, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.idx, gl.STATIC_DRAW);
    [[0, 3, 0], [1, 3, 3], [2, 2, 6], [3, 3, 8]].forEach(([loc, n, off]) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, STRIDE * 4, off * 4);
    });
    gl.bindVertexArray(null);
    this.byLog.set(log.id, m);
    return m;
  }

  draw(logs, uniforms) {
    const gl = this.gl;
    for (const [id, m] of this.byLog) {
      if (!logs.list.some((l) => l.id === id)) {
        gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); gl.deleteBuffer(m.ibo);
        this.byLog.delete(id);
      }
    }
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.CULL_FACE);
    setUniforms(gl, this.prog, Object.assign({
      uBark: this.bark, uBarkN: this.barkN, uLightPos: this.lightPos,
      uLogA: logs.logA, uLogB: logs.logB, uLogC: logs.logC, uLogN: logs.n,
    }, uniforms));
    logs.list.slice(0, 8).forEach((l, i) => {
      const m = this.get(l), p = logs.pose(l);
      const X = [p.b[0] - p.a[0], p.b[1] - p.a[1], p.b[2] - p.a[2]];
      const L = Math.hypot(X[0], X[1], X[2]);
      X[0] /= L; X[1] /= L; X[2] /= L;
      // side = up x along, then roll both around the log
      let Sd = [X[1], -X[0], 0];
      const sl = Math.hypot(Sd[0], Sd[1]) || 1;
      Sd = [Sd[0] / sl, Sd[1] / sl, 0];
      const Up = [X[1] * Sd[2] - X[2] * Sd[1], X[2] * Sd[0] - X[0] * Sd[2], X[0] * Sd[1] - X[1] * Sd[0]];
      const c = Math.cos(m.roll), s = Math.sin(m.roll);
      const U = Sd.map((v, k) => v * c + Up[k] * s), Vv = Sd.map((v, k) => -v * s + Up[k] * c);
      setUniforms(gl, this.prog, {
        uA: p.a, uFrame: new Float32Array([...X, ...U, ...Vv]), uScale: [L / m.len, p.r / m.radius, 0],
        uWood: WOODS[l.wood].bark, uFace: WOODS[l.wood].face, uBurn: [l.char, l.glow, l.flame, l.seed], uRadius: m.radius, uSelf: i, uErode: 0.011 * l.char * l.char,
      });
      gl.bindVertexArray(m.vao);
      gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0);
    });
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
  }
}
