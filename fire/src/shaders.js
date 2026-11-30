// GLSL ES 3.00 for the fireplace. Conventions:
//  * world: metres, Z up, the camera looks along +Y into the firebox (same axes as the Blender bake).
//  * "master uv": 0..1 across the baked square frame, y down. The screen shows a crop of it.
//  * the fire is simulated on a few vertical planes (constant world y) inside the firebox;
//    "sim uv" on a plane is (world.xz - uOrigin) / uSize.

export const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

export const NOISE = `
uint hashu(uint x) {
  x ^= x >> 16u; x *= 0x7feb352du;
  x ^= x >> 15u; x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}
float hash3(ivec3 p) {
  uint h = hashu(uint(p.x) * 0x8da6b343u + hashu(uint(p.y) * 0xd8163841u + hashu(uint(p.z) * 0xcb1ab31fu + 77u)));
  return float(h >> 8u) * (1.0 / 16777216.0);
}
float hash2(ivec2 p, uint s) { return hash3(ivec3(p, int(s))); }
float vnoise3(vec3 p) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * (3.0 - 2.0 * f);
  ivec3 c = ivec3(i);
  float a = mix(hash3(c), hash3(c + ivec3(1, 0, 0)), u.x);
  float b = mix(hash3(c + ivec3(0, 1, 0)), hash3(c + ivec3(1, 1, 0)), u.x);
  float d = mix(hash3(c + ivec3(0, 0, 1)), hash3(c + ivec3(1, 0, 1)), u.x);
  float e = mix(hash3(c + ivec3(0, 1, 1)), hash3(c + ivec3(1, 1, 1)), u.x);
  return mix(mix(a, b, u.y), mix(d, e, u.y), u.z);
}
float fbm3(vec3 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise3(p); p = p * 2.03 + 11.7; a *= 0.5; }
  return s / 0.9375;
}
`;

// The logs as the simulation sees them: capsules. Shared by the sim and by the log shading.
export const LOGS = `
#define MAXLOG 8
uniform vec4 uLogA[MAXLOG];   // end a (world), radius
uniform vec4 uLogB[MAXLOG];   // end b (world), flaming 0..1.5
uniform vec4 uLogC[MAXLOG];   // seed, glow (ember heat), char, smoulder
uniform int uLogN;
float sdLog(vec3 p, int i, out float h, out vec3 n) {
  vec3 a = uLogA[i].xyz, ba = uLogB[i].xyz - a, pa = p - a;
  h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  vec3 d = pa - ba * h;
  float l = length(d);
  n = d / max(l, 1e-5);
  return l - uLogA[i].w;
}
`;

// ---------------------------------------------------------------- simulation
// curl of the velocity field (for vorticity confinement)
export const CURL_FS = HEADER + `
in vec2 vUv;
uniform sampler2D uVel;
uniform vec2 uTexel;
out vec4 o;
void main() {
  float l = texture(uVel, vUv - vec2(uTexel.x, 0.0)).y;
  float r = texture(uVel, vUv + vec2(uTexel.x, 0.0)).y;
  float b = texture(uVel, vUv - vec2(0.0, uTexel.y)).x;
  float t = texture(uVel, vUv + vec2(0.0, uTexel.y)).x;
  o = vec4((r - l) - (t - b), 0.0, 0.0, 1.0);
}`;

// Advection, combustion, forces. Writes velocity (m/s) and state: R heat, G fuel, B streak, A smoke.
export const STEP_FS = HEADER + NOISE + LOGS + `
in vec2 vUv;
uniform sampler2D uVel;
uniform sampler2D uSt;
uniform sampler2D uCurl;
uniform vec2 uTexel;
uniform vec2 uOrigin;
uniform float uSize;
uniform float uPlaneY;
uniform float uWallX;      // half width of the firebox at this depth
uniform float uDt;
uniform float uTime;
uniform float uLayer;
uniform float uBed;        // ember bed heat 0..1
uniform float uBuoy;
uniform float uBurn;
uniform float uCool;
uniform float uVort;
uniform float uDraft;
uniform float uTurb;
uniform vec4 uPush[4];     // x, z, radius, heat
uniform vec4 uPushF[4];    // force x, z (m/s^2), _, _
layout(location = 0) out vec4 oVel;
layout(location = 1) out vec4 oSt;

void main() {
  vec2 x = uOrigin + vUv * uSize;
  vec3 P = vec3(x.x, uPlaneY, x.y);
  vec2 v0 = texture(uVel, vUv).xy;
  vec2 back = vUv - uDt * v0 / uSize;
  vec2 v = texture(uVel, back).xy;
  vec4 s = textureLod(uSt, back, 0.0);
  float T = s.r, Y = s.g, R = s.b, S = s.a;

  // combustion: fuel turns into heat, hot fuel faster
  // a diffusion flame: fuel burns where it has mixed with air, so the rich core stays dark
  // and the heat is released in a sheet around it
  float burn = min(Y, uBurn * uDt * Y * (1.3 - Y) * (0.4 + T));
  Y -= burn;
  T += burn * 1.7;
  S += burn * 0.9;
  T -= uDt * (uCool * T * T * T * T + 0.8 * T);
  S *= 1.0 - 0.55 * uDt;
  T = max(T, 0.0);

  // sources: a shell around each burning log, in patches that wander along it
  float solid = 0.0, src = 0.0;
  vec2 jet = vec2(0.0);
  for (int i = 0; i < MAXLOG; i++) {
    if (i >= uLogN) break;
    float h; vec3 n;
    float d = sdLog(P, i, h, n);
    float heat = uLogB[i].w, seed = uLogC[i].x;
    if (d < -0.002) solid = 1.0;
    float len = length(uLogB[i].xyz - uLogA[i].xyz);
    float shell = smoothstep(0.024, 0.003, d) * step(-0.006, d);
    float patchy = vnoise3(vec3(h * len * 11.0 + seed * 31.0, uTime * 0.28 + seed * 7.0, uLayer * 3.1 + atan(n.z, n.x) * 0.8));
    float gate = smoothstep(0.82 - 0.4 * heat, 0.94 - 0.4 * heat, patchy);
    float up = 0.22 + 0.78 * smoothstep(-0.55, 0.45, n.z);
    float a = shell * gate * up * min(heat, 1.0) * (1.0 + 0.5 * max(heat - 1.0, 0.0));
    src = max(src, a);
    jet += n.xz * a;
    // smouldering wood gives off smoke that is warm enough to rise but not to glow
    // in a few jets along the log, so it leaves as separate plumes
    float jetty = smoothstep(0.45, 0.85, vnoise3(vec3(h * len * 16.0 + seed * 13.0, uTime * 0.12 + seed, uLayer * 2.3)));
    float sm = uLogC[i].w * shell * up * jetty;
    S += uDt * 9.0 * sm;
    T = max(T, 0.17 * sm);
  }
  // small flames over the ember bed, under and between the logs
  {
    float lane = smoothstep(0.30, 0.20, abs(x.x)) * smoothstep(0.035, 0.06, x.y) * smoothstep(0.125, 0.085, x.y);
    float patchy = vnoise3(vec3(x.x * 14.0, uTime * 0.35, uLayer * 5.3 + 9.0));
    src = max(src, lane * smoothstep(0.80 - 0.42 * uBed, 0.92 - 0.42 * uBed, patchy) * uBed * 0.8);
  }
  if (src > 0.0) {
    float k = clamp(src * uDt * 40.0, 0.0, 1.0);
    Y = mix(Y, max(Y, src), k);
    T = mix(T, max(T, 0.35 * src), k);
    float streak = vnoise3(vec3(x * 150.0, uTime * 7.0 + uLayer * 13.0));
    R = mix(R, streak, k);
    v += uDt * (jet * 2.5 + vec2(0.0, 2.0) * src);
  }

  // forces
  v.y += uDt * uBuoy * T;
  // the draw of the chimney: air is pulled in at the front and up the middle
  float rise = smoothstep(0.10, 0.55, x.y);
  v += uDt * uDraft * vec2(-x.x * 2.2 * rise, 0.35 + 0.65 * rise);
  // vorticity confinement keeps the small eddies the advection would smear out
  {
    float cl = texture(uCurl, vUv - vec2(uTexel.x, 0.0)).r;
    float cr = texture(uCurl, vUv + vec2(uTexel.x, 0.0)).r;
    float cb = texture(uCurl, vUv - vec2(0.0, uTexel.y)).r;
    float ct = texture(uCurl, vUv + vec2(0.0, uTexel.y)).r;
    float cc = texture(uCurl, vUv).r;
    vec2 g = vec2(abs(cr) - abs(cl), abs(ct) - abs(cb));
    g /= length(g) + 1e-4;
    v += uDt * uVort * vec2(g.y, -g.x) * cc;
  }
  // room air is never still
  {
    vec3 q = vec3(x * 6.0, uTime * 0.5 + uLayer * 4.0);
    float e = 0.12;
    float n0 = vnoise3(q), nx = vnoise3(q + vec3(e, 0.0, 0.0)), ny = vnoise3(q + vec3(0.0, e, 0.0));
    v += uDt * uTurb * vec2(ny - n0, -(nx - n0)) / e;
  }
  for (int i = 0; i < 4; i++) {
    vec2 d = x - uPush[i].xy;
    float w = exp(-dot(d, d) / max(uPush[i].z * uPush[i].z, 1e-6));
    v += uDt * uPushF[i].xy * w;
    T += uDt * uPush[i].w * w * Y;
  }
  v *= 1.0 - 0.6 * uDt;
  v.x *= 1.0 - 0.5 * uDt;
  if (v.y < 0.0) v.y *= 1.0 - 4.0 * uDt;

  // walls, floor, logs
  float wall = max(step(uWallX, abs(x.x)), step(x.y, 0.03));
  if (solid > 0.0 || wall > 0.0) { v = vec2(0.0); Y = 0.0; T *= 0.92; }
  float top = smoothstep(0.90, 1.0, vUv.y);
  T *= 1.0 - top; Y *= 1.0 - top; S *= 1.0 - top;

  oVel = vec4(clamp(v, -6.0, 6.0), 0.0, 1.0);
  oSt = vec4(min(T, 3.0), clamp(Y, 0.0, 1.0), R, S);
}`;

export const DIV_FS = HEADER + `
in vec2 vUv;
uniform sampler2D uVel;
uniform sampler2D uSt;
uniform vec2 uTexel;
uniform float uH;        // cell size (m)
uniform float uExpand;
out vec4 o;
void main() {
  float l = texture(uVel, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uVel, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture(uVel, vUv - vec2(0.0, uTexel.y)).y;
  float t = texture(uVel, vUv + vec2(0.0, uTexel.y)).y;
  if (vUv.y - uTexel.y < 0.0) b = 0.0;
  if (vUv.x - uTexel.x < 0.0) l = 0.0;
  if (vUv.x + uTexel.x > 1.0) r = 0.0;
  vec4 s = texture(uSt, vUv);
  // burning gas expands
  o = vec4((r - l + t - b) / (2.0 * uH) - uExpand * s.g * (0.3 + s.r), 0.0, 0.0, 1.0);
}`;

// one Jacobi iteration. uInit = 1: start from the coarser solution (uCoarse) instead of uP.
export const JACOBI_FS = HEADER + `
in vec2 vUv;
uniform sampler2D uP;
uniform sampler2D uDiv;
uniform vec2 uTexel;
uniform float uH;
uniform float uKappa;   // 1 / (screening length)^2
out vec4 o;
float P(vec2 uv) { return uv.y > 1.0 ? 0.0 : texture(uP, uv).r; }
void main() {
  float l = P(vUv - vec2(uTexel.x, 0.0));
  float r = P(vUv + vec2(uTexel.x, 0.0));
  float b = P(vUv - vec2(0.0, uTexel.y));
  float t = P(vUv + vec2(0.0, uTexel.y));
  // Screened Poisson. The planes are slices of a 3D fire: air reaches every part of a slice from
  // the front, so pressure only has to balance the flow locally. Without the screening term a
  // 2D box grows one big recirculation cell that blows the flames sideways.
  o = vec4((l + r + b + t - uH * uH * texture(uDiv, vUv).r) / (4.0 + uKappa * uH * uH), 0.0, 0.0, 1.0);
}`;

export const COPY_FS = HEADER + `
in vec2 vUv;
uniform sampler2D uSrc;
out vec4 o;
void main() { o = texture(uSrc, vUv); }`;

export const GRAD_FS = HEADER + `
in vec2 vUv;
uniform sampler2D uVel;
uniform sampler2D uP;
uniform vec2 uTexel;
uniform float uH;
out vec4 o;
float P(vec2 uv) { return uv.y > 1.0 ? 0.0 : texture(uP, uv).r; }
void main() {
  float l = P(vUv - vec2(uTexel.x, 0.0));
  float r = P(vUv + vec2(uTexel.x, 0.0));
  float b = P(vUv - vec2(0.0, uTexel.y));
  float t = P(vUv + vec2(0.0, uTexel.y));
  vec2 v = texture(uVel, vUv).xy - vec2(r - l, t - b) / (2.0 * uH);
  o = vec4(v, 0.0, 1.0);
}`;

// How bright the fire is in each of the 3 x 2 regions the hearth was baked with lights for.
export const LIGHT_FS = HEADER + `
uniform sampler2D uSt0;
uniform sampler2D uSt1;
uniform sampler2D uSt2;
uniform sampler2D uSt3;
uniform int uLayers;
uniform vec2 uOrigin;
uniform float uSize;
out vec4 o;
float region(sampler2D st, vec2 c, vec2 half_) {
  float e = 0.0;
  for (int j = 0; j < 4; j++) for (int i = 0; i < 3; i++) {
    vec2 p = c + (vec2(float(i), float(j)) / vec2(2.0, 3.0) * 2.0 - 1.0) * half_;
    float T = textureLod(st, (p - uOrigin) / uSize, 3.0).r;
    e += T * T;
  }
  return e / 12.0;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 ctr = vec2((float(c.x) - 1.0) * 0.17, c.y == 0 ? 0.25 : 0.50);
  vec2 hf = vec2(0.085, c.y == 0 ? 0.11 : 0.14);
  float e = region(uSt0, ctr, hf) + region(uSt1, ctr, hf);
  if (uLayers > 2) e += region(uSt2, ctr, hf);
  if (uLayers > 3) e += region(uSt3, ctr, hf);
  o = vec4(e / float(uLayers), 0.0, 0.0, 1.0);
}`;

// ---------------------------------------------------------------- composite
const CAMERA = `
uniform vec4 uView;        // master uv = uView.xy + screen(0..1, y down) * uView.zw
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform float uTanHalf;
vec3 rayDir(vec2 m) {
  return uCamRot * vec3((m.x - 0.5) * 2.0 * uTanHalf, (0.5 - m.y) * 2.0 * uTanHalf, -1.0);
}
`;

const FLAME = `
// what a parcel of burning gas looks like: rgb radiance and how much it hides what is behind
vec4 flame(vec4 s, float fil, float wisp) {
  float T = s.r, Y = s.g;
  float body = smoothstep(0.22, 1.3, T);
  // thin flame is stringy: filaments show most where the sheet is faint
  float streak = (0.4 + 1.2 * s.b) * mix(0.55 + 0.9 * fil, 1.0, body * 0.75);
  float I = body * body * (0.35 + 0.65 * body) * streak;
  vec3 hue = mix(vec3(1.0, 0.13, 0.008), vec3(1.0, 0.34, 0.055), smoothstep(0.25, 1.0, T));
  vec3 c = hue * I * uFlameGain;
  // the fuel-rich base burns blue before the soot lights up
  c += vec3(0.05, 0.12, 0.42) * smoothstep(0.55, 1.0, Y) * smoothstep(0.7, 0.2, T) * uFlameGain * 0.05;
  // smoke: what is left once the gas has cooled; it dims what is behind and catches a little firelight
  // the grid only knows where smoke is; how it looks is thin ribbons
  float smoke = clamp(s.a * 0.16 * wisp, 0.0, 0.12) * smoothstep(0.55, 0.12, T);
  c += (vec3(0.34, 0.24, 0.16) * uSmokeLit + 0.025) * smoke;
  return vec4(c, clamp(body * 0.22 + smoke, 0.0, 0.65));
}
vec4 bicubic(sampler2D tex, vec2 uv, vec2 texel) {
  vec2 p = uv / texel - 0.5;
  vec2 f = fract(p);
  p -= f;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (p - 0.5 + w1 / g0) * texel;
  vec2 h1 = (p + 1.5 + w3 / g1) * texel;
  return (textureLod(tex, vec2(h0.x, h0.y), 0.0) * g0.x + textureLod(tex, vec2(h1.x, h0.y), 0.0) * g1.x) * g0.y
       + (textureLod(tex, vec2(h0.x, h1.y), 0.0) * g0.x + textureLod(tex, vec2(h1.x, h1.y), 0.0) * g1.x) * g1.y;
}
`;

export const COMPOSE_FS = HEADER + NOISE + CAMERA + `
in vec2 vUv;
// two nested frames: the close-up of the fire (C) sits inside the wide view of the room (W)
uniform sampler2D uBase;    // close: lit by all fire lights
uniform sampler2D uRoom;    // close: lit by the room alone
uniform sampler2D uShare;   // close: 3x3 tiles, each light's share of the fire light
uniform sampler2D uBaseW;
uniform sampler2D uRoomW;
uniform sampler2D uShareW;
uniform vec4 uScaleCW;      // base, room scale of close; base, room scale of wide
uniform vec3 uClose;        // centre of the close frame in master uv, magnification
uniform vec2 uTiles;        // share tile size: close, wide
uniform sampler2D uDepth;
uniform sampler2D uCoal;
uniform sampler2D uLight;   // 3 x 2 flame brightness
uniform sampler2D uLogs;    // rgb radiance, a view depth (0: none)
uniform sampler2D uSt0;
uniform sampler2D uSt1;
uniform sampler2D uSt2;
uniform sampler2D uSt3;
uniform int uLayers;
uniform vec4 uPlaneY;
uniform vec2 uOrigin;
uniform float uSize;
uniform vec2 uStTexel;
uniform float uRoomLevel;
uniform float uFireLevel;
uniform vec2 uDepthRange;
uniform vec4 uCoalRect;
uniform vec3 uEmberW;       // ember light, left / centre / right
uniform vec3 uBedHeat;      // how hot the coals are, left / centre / right
uniform float uBlow;
uniform float uTime;
uniform float uFlameGain;
uniform float uFlameLight;
uniform float uSmokeLit;
uniform float uHaze;
uniform int uDebug;
out vec4 o;
` + FLAME + `
float share(sampler2D tex, float tile, int i, vec2 m) {
  vec2 t = clamp(m, vec2(0.6 / tile), vec2(1.0 - 0.6 / tile));
  return texture(tex, (vec2(float(i % 3), float(i / 3)) + t) / 3.0).r;
}
// the baked scene under the current fire: fire-lit part and room-lit part
vec3 relit(sampler2D base, sampler2D room, sampler2D shareT, float tile, vec2 sc, vec2 uv, float w[9]) {
  float lit = 0.0, ember = 0.0;
  for (int i = 0; i < 9; i++) {
    float sh = share(shareT, tile, i, uv);
    lit += w[i] * sh;
    if (i < 3) ember += w[i] * sh;
  }
  // light from the coals alone is redder than light from the flames
  vec3 tint = mix(vec3(1.0), vec3(1.12, 0.74, 0.42), clamp(ember / max(lit, 1e-5), 0.0, 1.0));
  return pow(texture(base, uv).rgb, vec3(2.2)) / sc.x * lit * tint * uFireLevel
       + pow(texture(room, uv).rgb, vec3(2.2)) / sc.y * uRoomLevel;
}
vec2 planeUv(vec3 dir, float y, out float t) {
  t = (y - uCamPos.y) / dir.y;
  vec3 p = uCamPos + t * dir;
  return (p.xz - uOrigin) / uSize;
}
vec4 layer(sampler2D st, vec3 dir, float y, float D, inout vec3 col) {
  float t;
  vec2 uv = planeUv(dir, y, t);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) return vec4(0.0);
  // the grid is coarser than a real flame's wisps: wobble the lookup and add rising filaments
  vec3 q = vec3(uv.x * 75.0, uv.y * 30.0 - uTime * 42.0, y * 40.0);
  vec2 wv = uv + (vec2(vnoise3(q), vnoise3(q + 19.0)) - 0.5) * 0.007;
  vec4 s = mix(bicubic(st, wv, uStTexel), textureLod(st, wv, 0.0), 0.4);
  // two sizes of strand, each bent by slower noise so they do not read as ruled lines
  float bend = vnoise3(q * 0.3) * 9.0 + s.b * 7.0;
  float f1 = vnoise3(vec3(uv.x * 115.0 + bend, uv.y * 24.0 - uTime * 40.0, y * 50.0));
  float f2 = vnoise3(vec3(uv.x * 250.0 - bend * 1.7, uv.y * 55.0 - uTime * 75.0, y * 31.0));
  float fil = 0.62 * (1.0 - abs(2.0 * f1 - 1.0)) + 0.38 * (1.0 - abs(2.0 * f2 - 1.0));
  // smoke ribbons: ridges of a warped noise, stretched upward and drifting slower than the flame;
  // the warp grows with height so a ribbon leaves the wood straight and curls as it climbs
  vec3 sq = vec3(uv.x * 16.0, uv.y * 5.0 - uTime * 0.55, y * 7.0 + uTime * 0.07);
  vec2 wq = vec2(vnoise3(sq), vnoise3(sq + 17.0)) - 0.5;
  float climb = smoothstep(0.1, 0.7, uv.y);
  float wn = vnoise3(vec3(uv.x * 34.0 + wq.x * (3.0 + 16.0 * climb), uv.y * 4.0 - uTime * 0.8 + wq.y * 2.0, y * 11.0));
  // the shape is the simulation's smoke; the noise only breathes in it. Ridges or thresholds of the noise, drawn on
  // every slice, stacked into rings and eyes (owner 11-30, "烟的效果")
  float wisp = 0.45 + 0.55 * wn * (0.6 + 0.4 * vnoise3(sq * 1.3 + 5.0));
  // over the wood the smoke is still thin; it shows as it climbs, so the logs are not veiled
  s.a *= smoothstep(0.08, 0.4, uv.y);
  vec4 f = flame(s, fil, wisp);
  float vis = smoothstep(-0.012, 0.012, D - t);
  col = col * (1.0 - f.a * vis) + f.rgb * vis;
  return f * vis;
}
void main() {
  vec2 m0 = uView.xy + vec2(vUv.x, 1.0 - vUv.y) * uView.zw;
  vec3 dir0 = rayDir(m0);

  // heat shimmer: hot gas in front bends the view of what is behind it
  vec2 m = m0;
  {
    float t;
    vec2 uv = planeUv(dir0, uPlaneY.y, t);
    float e = 2.5 * uStTexel.x;
    float a = textureLod(uSt1, uv + vec2(e, 0.0), 1.0).r - textureLod(uSt1, uv - vec2(e, 0.0), 1.0).r;
    float b = textureLod(uSt1, uv + vec2(0.0, e), 1.0).r - textureLod(uSt1, uv - vec2(0.0, e), 1.0).r;
    float in_ = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
    m += clamp(vec2(a, -b), -1.0, 1.0) * uHaze * in_;
  }
  vec3 dir = rayDir(m);

  // the hearth, relit
  float w[9];
  w[0] = uEmberW.x; w[1] = uEmberW.y; w[2] = uEmberW.z;
  for (int i = 0; i < 6; i++) w[3 + i] = texelFetch(uLight, ivec2(i % 3, i / 3), 0).r * uFlameLight;
  vec2 mc = 0.5 + (m - uClose.xy) * uClose.z;
  float inC = smoothstep(0.0, 0.025, min(min(mc.x, 1.0 - mc.x), min(mc.y, 1.0 - mc.y)));
  vec3 col = vec3(0.0);
  if (inC < 1.0) col = relit(uBaseW, uRoomW, uShareW, uTiles.y, uScaleCW.zw, m, w);
  if (inC > 0.0) col = mix(col, relit(uBase, uRoom, uShare, uTiles.x, uScaleCW.xy, mc, w), inC);

  // glowing coals under the grate
  vec2 cu = (mc - uCoalRect.xy) / (uCoalRect.zw - uCoalRect.xy);
  if (inC > 0.5 && cu.x > 0.0 && cu.x < 1.0 && cu.y > 0.0 && cu.y < 1.0) {
    vec3 k = texture(uCoal, cu).rgb;        // crack pattern, per-lump random, shelter
    float heat = cu.x < 0.5 ? mix(uBedHeat.x, uBedHeat.y, cu.x * 2.0) : mix(uBedHeat.y, uBedHeat.z, cu.x * 2.0 - 1.0);
    float breathe = vnoise3(vec3(cu * 5.0, uTime * 0.4)) * 0.6 + vnoise3(vec3(k.g * 40.0, uTime * 0.9, 3.0)) * 0.4;
    float h = heat * (0.55 + 0.9 * breathe) * (0.45 + 0.8 * k.b) + uBlow * 0.2 * step(0.004, k.g);
    float g = smoothstep(0.45, 1.1, h + 0.35 * k.r - 0.25 + 0.3 * k.g) * step(0.004, k.g);
    vec3 glow = mix(vec3(1.0, 0.10, 0.005), vec3(1.0, 0.42, 0.07), smoothstep(0.3, 1.0, g * h)) * g * g * (0.8 + 4.0 * h * h);
    col = mix(col, col * 0.4, g) + glow;
  }

  float D = inC > 0.5 ? mix(uDepthRange.x, uDepthRange.y, texture(uDepth, mc).r) : 100.0;
  vec4 lg = texture(uLogs, vUv);
  if (lg.a > 0.0 && lg.a < D + 0.003) { col = lg.rgb; D = lg.a; }

  // the fire, back to front
  vec4 acc = vec4(0.0);
  if (uLayers > 3) acc += layer(uSt3, dir0, uPlaneY.w, D, col);
  if (uLayers > 2) acc += layer(uSt2, dir0, uPlaneY.z, D, col);
  acc += layer(uSt1, dir0, uPlaneY.y, D, col);
  acc += layer(uSt0, dir0, uPlaneY.x, D, col);

  if (uDebug == 1) col = vec3(texture(uDepth, mc).r);
  if (uDebug == 3) { float t; vec4 s = texture(uSt1, planeUv(dir0, uPlaneY.y, t)); col = vec3(s.a); }
  if (uDebug == 2) { float t; vec4 s = texture(uSt1, planeUv(dir0, uPlaneY.y, t)); col = vec3(s.r, s.g, s.b * 0.3); }
  o = vec4(col, 1.0);
}`;

// ---------------------------------------------------------------- sparks
// instance: aA = x0, y0, x1, y1 (clip space), aB = half width (clip y), brightness, heat, _
export const SPARK_VS = HEADER + `
layout(location = 0) in vec4 aA;
layout(location = 1) in vec4 aB;
uniform float uAspect;
out vec2 vQ;
out vec2 vB;
const vec2 QUAD[6] = vec2[6](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(1.0, 1.0),
                             vec2(-1.0, -1.0), vec2(1.0, 1.0), vec2(-1.0, 1.0));
void main() {
  vec2 q = QUAD[gl_VertexID];
  vec2 a = aA.xy * vec2(uAspect, 1.0), b = aA.zw * vec2(uAspect, 1.0);
  vec2 d = b - a;
  float l = length(d);
  vec2 t = l > 1e-5 ? d / l : vec2(1.0, 0.0);
  vec2 n = vec2(-t.y, t.x);
  vec2 p = mix(a, b, q.x * 0.5 + 0.5) + t * q.x * aB.x + n * q.y * aB.x;
  vQ = vec2(q.x * (l * 0.5 + aB.x) / aB.x, q.y);
  vB = vec2(aB.y, l * 0.5 / aB.x);
  gl_Position = vec4(p / vec2(uAspect, 1.0), 0.0, 1.0);
}`;

export const SPARK_FS = HEADER + `
in vec2 vQ;
in vec2 vB;
out vec4 o;
void main() {
  float dx = max(abs(vQ.x) - vB.y, 0.0);
  float d2 = dx * dx + vQ.y * vQ.y;
  float a = exp(-d2 * 3.5) * step(d2, 1.0);
  // a streak spreads the same light over more pixels
  float k = vB.x / (1.0 + vB.y * 0.6);
  o = vec4(vec3(1.0, 0.42, 0.09) * a * k, 1.0);
}`;

// ---------------------------------------------------------------- output
export const FINAL_FS = HEADER + NOISE + `
in vec2 vUv;
uniform sampler2D uC;
uniform sampler2D uBloom;
uniform sampler2D uGlare;
uniform vec2 uRes;
uniform float uBloomStr;
uniform float uGlareStr;
uniform float uExposure;
uniform float uGrain;
uniform float uSeed;
out vec4 o;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec2 cc = vUv - 0.5;
  float asp = uRes.x / uRes.y;
  vec2 ca = cc * dot(cc, cc) * 0.003;
  vec3 c;
  c.r = texture(uC, vUv - ca).r;
  c.g = texture(uC, vUv).g;
  c.b = texture(uC, vUv + ca).b;
  c += texture(uBloom, vUv).rgb * uBloomStr * vec3(1.05, 0.96, 0.88);
  c += texture(uGlare, vUv).rgb * uGlareStr;
  float rr = length(cc * vec2(asp, 1.0)) / (0.5 * sqrt(asp * asp + 1.0));
  c *= (1.0 - 0.42 * smoothstep(0.3, 1.1, rr)) * uExposure;
  // a camera clips channel by channel: orange flame goes yellow, then white. Keep some of that,
  // but hold on to the colour of the dimmer flame edges.
  float L = max(c.r, max(c.g, c.b));
  float Lt = (L * (2.51 * L + 0.03)) / (L * (2.43 * L + 0.59) + 0.14);
  vec3 hp = c * (Lt / max(L, 1e-5));
  c = clamp(mix(hp, aces(c), 0.72), 0.0, 1.0);
  c = pow(c, vec3(1.0 / 2.2));
  ivec2 px = ivec2(gl_FragCoord.xy);
  float g = hash2(px, uint(uSeed)) + hash2(px + 911, uint(uSeed) + 7u) - 1.0;
  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  c += g * uGrain * (0.35 + 2.6 * lum * (1.0 - lum));
  o = vec4(c, 1.0);
}`;
