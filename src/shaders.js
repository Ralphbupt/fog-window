// All GLSL ES 3.00 sources. Conventions:
//  * "css" coordinates: CSS pixels, origin top-left, y down (CPU side, pointer, drops).
//  * "scene uv": 0..1 across the screen, y down; may extend beyond 0..1 (off-screen lights).
//  * GL textures rendered from clip space keep screen orientation, so a texture sampled with
//    gl_FragCoord / size lines up with the screen (v = 0 at the bottom).

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

const COMMON = `
uint hashu(uint x) {
  x ^= x >> 16u; x *= 0x7feb352du;
  x ^= x >> 15u; x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}
uint hash2u(ivec2 p, uint s) {
  return hashu(uint(p.x) * 0x8da6b343u + hashu(uint(p.y) * 0xd8163841u + s));
}
float hash1(ivec2 p, uint s) { return float(hash2u(p, s) >> 8u) * (1.0 / 16777216.0); }
vec4 hash4(ivec2 p, uint s) {
  uint a = hash2u(p, s);
  uint b = hashu(a ^ 0x9e3779b9u);
  return vec4(float(a & 0xffffu), float(a >> 16u), float(b & 0xffffu), float(b >> 16u)) * (1.0 / 65535.0);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(i);
  float a = hash1(c, 11u);
  float b = hash1(c + ivec2(1, 0), 11u);
  float d = hash1(c + ivec2(0, 1), 11u);
  float e = hash1(c + ivec2(1, 1), 11u);
  return mix(mix(a, b, u.x), mix(d, e, u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * vnoise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3;
    a *= 0.5;
  }
  return s / 0.96875;
}
`;

const QUAD = `
const vec2 QUAD[6] = vec2[6](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(1.0, 1.0),
                             vec2(-1.0, -1.0), vec2(1.0, 1.0), vec2(-1.0, 1.0));
`;

// ---------------------------------------------------------------- fullscreen
export const FULLSCREEN_VS = HEADER + `
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// ---------------------------------------------------------------- background scene
export const BG_FS = HEADER + COMMON + `
in vec2 vUv;
uniform vec4 uExtent;
uniform vec2 uPar;      // parallax offset (scene uv) for a layer at depth factor 1
uniform vec4 uCones[8]; // the photo's street lamps: x, y (scene uv), on, apparent radius
uniform float uAspect;
uniform float uTime;
uniform sampler2D uPhoto;   // the photograph (sRGB)
uniform sampler2D uAux;     // R light boost, G depth (0 near .. 1 far), B sky
uniform vec4 uMap;          // photo uv = uMap.xy + scene uv * uMap.zw
uniform float uHave;        // 0 until the photo has loaded
uniform float uExposure;
uniform float uBoost;
uniform float uGust;      // signed gust strength
uniform float uAmbient;   // scale of the unlit photo (lights are boosted on top)
uniform float uFade;      // 0..1: the outside dims out and back in when the view changes
out vec4 o;
// The world outside is a real photograph. Its LDR values are mapped back through the inverse of
// our tone curve (so it looks like itself after tonemapping), then lamps and lit windows are
// lifted into HDR with the baked boost mask so they bloom through fog and shine in the drops.
float invTone(float y) {
  y = clamp(y, 0.0, 0.985);
  float A = 2.43 * y - 2.51, B = 0.59 * y - 0.03, C = 0.14 * y;
  return (-B - sqrt(max(B * B - 4.0 * A * C, 0.0))) / (2.0 * A);
}
vec3 toLin(vec3 c) { return pow(c, vec3(2.2)); }
void main() {
  vec2 s = vec2(mix(uExtent.x, uExtent.z, vUv.x), mix(uExtent.y, uExtent.w, 1.0 - vUv.y));
  vec2 pu0 = uMap.xy + s * uMap.zw;
  vec4 aux0 = texture(uAux, pu0);          // textures are uploaded unflipped: v = 0 is the top row
  // parallax by depth: near things shift more; the depth map is smooth, so it stretches, never tears
  vec2 pu = pu0 - uPar * uMap.zw * (1.0 - aux0.g) * 1.2;
  vec2 tuv = vec2(pu.x, pu.y);
  vec3 c = texture(uPhoto, tuv).rgb;
  vec4 aux = texture(uAux, tuv);
  vec3 lin = toLin(c);
  vec3 hdr = vec3(invTone(lin.r), invTone(lin.g), invTone(lin.b)) / uExposure;
  // light is the star: the unlit scene a touch dimmer, lamps and lit windows lifted into HDR.
  // A few windows change slowly (one switches off and on, one has a TV flicker); the lamps breathe.
  float lb = aux.r * aux.r;
  vec2 cell = floor(tuv * vec2(160.0, 90.0));
  float hw = hash1(ivec2(cell), 61u);
  float life = 1.0;
  if (hw > 0.993) life = smoothstep(-0.2, 0.2, sin(uTime * 0.05 + hw * 400.0));
  vec3 tv = vec3(1.0);
  if (hw > 0.9875 && hw < 0.989) tv = mix(vec3(0.55, 0.7, 1.3), vec3(1.0), 0.5 + 0.5 * sin(uTime * 7.0 + 3.0 * sin(uTime * 2.3)));
  float breathe = 1.0 + 0.04 * sin(uTime * 0.31) * sin(uTime * 0.17 + 1.0);
  hdr = hdr * mix(uAmbient, 1.0, clamp(lb * 1.5, 0.0, 1.0)) * (1.0 + uBoost * lb * breathe) * mix(1.0, life, step(0.2, aux.r)) * mix(vec3(1.0), tv, step(0.2, aux.r));
  hdr = mix(vec3(0.02, 0.05, 0.14), hdr, uHave);
  // light cones with snow in the air under the photo's lamps (the falling flakes are lit on the CPU)
  // snow in the beam: streaks fall, and lean hard into the wind during a gust
  vec2 cs = vec2(s.x * uAspect + s.y * uGust * 0.8, s.y);
  float coneTex = 0.6 + 0.8 * vnoise(cs * vec2(60.0, 14.0) + vec2(0.0, -uTime * (1.2 + 0.8 * abs(uGust))));
  for (int i = 0; i < 8; i++) {
    vec4 L = uCones[i];
    if (L.z <= 0.0) continue;
    float sc = L.w / 0.018;
    vec2 lp = L.xy + uPar * 0.6;
    float dy = s.y - lp.y;
    float dx = (s.x - lp.x) * uAspect;
    float hw = (0.012 + max(dy, 0.0) * 0.35) * sc;
    float g = exp(-2.5 * (dx / hw) * (dx / hw)) * exp(-max(dy, 0.0) / (0.3 * sc)) * smoothstep(0.0, 0.03 * sc, dy);
    hdr += vec3(1.0, 0.66, 0.36) * g * 0.06 * coneTex * uHave;
  }
  o = vec4(hdr * uFade, 1.0);
}`;









// ---------------------------------------------------------------- snow on the outside of the pane
// Landed crystals (in focus on the glass plane). Premultiplied colour + alpha into the crystal layer.
export const CRY_VS = HEADER + QUAD + `
layout(location = 0) in vec4 aC0;  // x, y (css), R (css), rotation
layout(location = 1) in vec4 aC1;  // seed, arrival a (1 = landed), melt m, fade
layout(location = 2) in vec4 aC2;  // light colour
uniform vec2 uCss;
out vec2 vL;
flat out vec4 vC0;
flat out vec4 vC1;
flat out vec4 vLight;
void main() {
  bool rain = aC2.a < -2.5;            // a raindrop: aC0.w is how far it is drawn out (running)
  float ext = rain ? aC0.z * (1.2 + aC0.w) + 3.0 : aC0.z * (1.3 + 1.7 * (1.0 - aC1.y)) + 4.0;
  vec2 q = QUAD[gl_VertexID % 6] * ext;
  float ang = rain ? 0.0 : aC0.w;
  float cr = cos(ang), sr = sin(ang);
  vL = vec2(cr * q.x + sr * q.y, -sr * q.x + cr * q.y);
  vC0 = aC0; vC1 = aC1; vLight = aC2;
  vec2 w = aC0.xy + q;
  gl_Position = vec4(w.x / uCss.x * 2.0 - 1.0, 1.0 - w.y / uCss.y * 2.0, 0.0, 1.0);
}`;

export const CRY_FS = HEADER + COMMON + `
in vec2 vL;
flat in vec4 vC0;
flat in vec4 vC1;
flat in vec4 vLight;      // rgb light at this spot of the glass, a = atlas tile (-1: soft speck only)
uniform float uPx;
uniform vec2 uPar;
uniform float uTime;
uniform vec2 uRes;
uniform float uAspect;
uniform vec4 uExtS;
uniform sampler2D uScene;   // the view behind the glass (out of focus)
uniform sampler2D uSceneS;  // the sharper, wide view a water drop sees
uniform sampler2D uAtlas;   // baked crystals: R coverage, G crystal mass, B attachment time
out vec4 o;
float h1(float s) { return fract(sin(s * 12.9898 + 4.1) * 43758.5453); }
vec2 toS(vec2 s) { vec2 t = (s - uExtS.xy) / (uExtS.zw - uExtS.xy); return vec2(t.x, 1.0 - t.y); }
// sky/room environment reflected by tilted ice: blue sky above, dark below, a warm lamp
vec3 env(vec3 r, vec3 Lc) {
  vec3 c = mix(vec3(0.015, 0.02, 0.035), vec3(0.42, 0.52, 0.78), smoothstep(-0.25, 0.55, r.y));
  return c + Lc * 0.6 * pow(max(dot(r, normalize(vec3(-0.3, 0.6, 0.75))), 0.0), 12.0);
}

void main() {
  float R = vC0.z, rot = vC0.w, seed = vC1.x, a = vC1.y, m = vC1.z, fade = vC1.w;
  float tile = vLight.a;
  vec3 Lc = vLight.rgb;
  vec2 p = vL;                       // css px, crystal frame
  float r = length(p);
  vec2 suv = gl_FragCoord.xy / uRes;
  vec2 asp = vec2(1.0 / uAspect, 1.0);
  vec3 V = vec3(0.0, 0.0, -1.0);
  float cr = cos(rot), sr = sin(rot);

  vec3 col = vec3(0.0);
  float alpha = 0.0;
  float dropK = smoothstep(0.55, 0.95, m);

  if (tile < -1.5) {
    // ---- a clump of rime / aggregated bits: an irregular granular fleck, a few lobes, no symmetry
    float d = 1e3;
    for (int i = 0; i < 5; i++) {
      float fi = float(i);
      float a = seed * (1.7 + fi) + fi * 1.9;
      vec2 lc = vec2(cos(a), sin(a)) * R * (fi == 0.0 ? 0.0 : 0.25 + 0.4 * h1(seed + fi));
      float lr = R * (0.35 + 0.3 * h1(seed * 3.0 + fi));
      d = min(d, length(p - lc) - lr);
    }
    d += R * 0.08 * (h1(floor(p.x * 1.3) * 7.0 + floor(p.y * 1.3) * 13.0 + seed) - 0.5);   // granular edge
    float keep = 1.0 - smoothstep(0.0, 0.9, m);
    float cov = clamp(0.5 - (d + m * R * 0.6) * uPx, 0.0, 1.0) * keep * (1.0 - dropK);
    float gr = 0.8 + 0.3 * h1(floor(p.x * 2.0) * 3.1 + floor(p.y * 2.0) * 5.7 + seed);
    float tw = pow(0.5 + 0.5 * sin(seed * 7.3 + dot(uPar, vec2(2600.0, 1900.0)) + uTime * (0.6 + 0.5 * h1(seed))), 24.0);
    vec3 behind = texture(uScene, suv).rgb;
    vec3 c = behind * 0.15 + (vec3(0.30, 0.34, 0.42) + Lc * 0.06) * gr + vec3(0.9) * tw * 0.25 * step(0.97, h1(floor(p.x) + floor(p.y) * 17.0 + seed));
    col = c * cov;
    alpha = cov;
  }
  if (tile >= 0.0) {
    // ---- a landed crystal at true scale (8-35 css px): what matters is the six-fold silhouette
    // (baked offline with the Gravner-Griffeath model), brightness and a glint
    vec2 l = p / R * 0.94;                                   // crystal tip sits at 0.94 of the tile
    vec2 org = vec2(mod(tile, 4.0), floor(tile / 4.0)) * 0.25;
    vec2 uvT = org + (clamp(l, -1.0, 1.0) * 0.5 + 0.5) * 0.25;
    float bias = m * 1.5;                                    // melting softens the outline
    vec4 T = texture(uAtlas, uvT, bias);                     // mipmapped: no shimmer when small
    // antialiased silhouette: a crisp threshold where the tile is resolved, plain coverage where
    // it is minified
    float fw = fwidth(T.r);
    float sharp = clamp((T.r - 0.5) / max(fw, 1e-3) + 0.5, 0.0, 1.0);
    float cov = mix(sharp, T.r, smoothstep(0.25, 0.8, fw));
    // melt: last-attached growth (tips, outer branches) goes first, eroding inward
    float keep = clamp((1.04 - m * 1.3 - T.b) / max(fwidth(T.b), 0.02) + 0.5, 0.0, 1.0);
    float ice = cov * keep * (1.0 - dropK);
    // a light glassy body that catches the sky and lamp light, heavier ridges a little brighter,
    // and one glint that twinkles as the viewpoint shifts
    vec3 behind = texture(uScene, suv).rgb;
    vec3 skyC = vec3(0.32, 0.36, 0.45);                      // matte white lit by the blue-hour sky
    float body = 0.7 + 0.3 * T.g;
    float tw = pow(0.5 + 0.5 * sin(seed * 7.3 + dot(uPar, vec2(2600.0, 1900.0)) + uTime * (0.6 + 0.5 * h1(seed))), 16.0);
    float coreK = exp(-dot(l, l) * 9.0);
    float rimD = smoothstep(0.85, 0.5, T.r);                // a slightly darker, cooler edge (body)
    vec3 iceCol = behind * 0.15 + (skyC + Lc * 0.08) * body * (1.0 - 0.25 * rimD) + vec3(1.0, 0.98, 0.95) * tw * coreK * 0.6;
    col = iceCol * ice;
    alpha = ice;
  }

  // ---- water: a film spreads as melting starts, then the crystal hands over to a drop
  float filmK = smoothstep(0.05, 0.4, m) * (1.0 - smoothstep(0.85, 1.0, m));
  float Rb = clamp(R * 0.2, 1.0, 2.5) * (0.7 + 0.3 * dropK);   // a 2-5 px bead
  if (tile < -2.5) {
    // a raindrop: a bead of R px; a running one has a round head and a tail drawn out above it
    Rb = R;
    float st = rot;
    r = length(vec2(p.x * (1.0 + 0.12 * (st - 1.0)), p.y < 0.0 ? p.y / (1.0 + 1.6 * (st - 1.0)) : p.y));
  }
  float rfm = R * 0.8 * smoothstep(0.0, 0.5, m);
  float hFilm = filmK * 0.35 * (1.0 - smoothstep(rfm * 0.55, rfm, r));
  float dome = Rb * 0.55 * sqrt(max(0.0, 1.0 - (r / Rb) * (r / Rb)));
  float hW = max(hFilm, dropK * dome);
  float covW = max(clamp(0.5 - (r - Rb) * uPx, 0.0, 1.0) * dropK, filmK * (1.0 - smoothstep(rfm * 0.55, rfm, r)) * 0.7);
  vec2 gW = vec2(dFdx(hW), dFdy(hW)) * uPx;
  vec3 nW = normalize(vec3(-gW * 1.2, 1.0));
  vec2 sUV = vec2(suv.x, 1.0 - suv.y);
  vec3 refrW = texture(uSceneS, toS(sUV - vec2(nW.x, -nW.y) * 0.2 * asp)).rgb;
  float edgeW = 1.0 - smoothstep(0.0, 0.35, dropK * dome / max(Rb * 0.55, 1e-3));
  float FW = 0.02 + 0.98 * pow(1.0 - nW.z, 5.0);
  float specW = pow(max(dot(reflect(V, nW), normalize(vec3(-0.35, 0.5, 0.8))), 0.0), 400.0);
  vec3 behindFilm = texture(uScene, suv - nW.xy * 0.012 * asp).rgb;
  vec3 waterCol = mix(behindFilm, refrW * (1.0 - FW) * (1.0 - 0.8 * edgeW * dropK), dropK)
                + vec3(1.0, 0.95, 0.9) * specW * 3.0 + env(reflect(V, nW), Lc) * FW * 1.6 + vec3(0.06, 0.08, 0.12) * dropK * (1.0 - edgeW);
  col = col + waterCol * covW * (1.0 - alpha);
  alpha = alpha + covW * (1.0 - alpha);

  // ---- still falling: a soft out-of-focus disc that shrinks and sharpens into the crystal
  float defocus = 1.0 - a;
  float dk = smoothstep(0.0, 0.65, defocus);
  float rrD = R * (0.5 + 0.8 * defocus) + 2.0;
  float disc = (1.0 - smoothstep(rrD * 0.55, rrD, r)) * (0.25 + 0.15 * smoothstep(rrD * 0.6, rrD * 0.95, r));
  col = mix(col, (Lc + vec3(0.1, 0.12, 0.18)) * disc * 0.5, dk);
  alpha = mix(alpha, disc * 0.1, dk);
  o = vec4(col, alpha) * fade;
}`;

// A line of settled snow on the outside sill along the bottom of the pane.
export const SILL_FS = HEADER + COMMON + `
in vec2 vUv;
uniform float uPx;
uniform sampler2D uIllum;
uniform vec2 uPar;
uniform float uTime;
uniform float uCssW;
uniform float uGrow;
uniform float uShort;
uniform float uSill;     // fades with the weather (no snow: no drifts)
uniform vec4 uDips[4];
out vec4 o;
void main() {
  vec2 css = gl_FragCoord.xy / uPx;              // y measured up from the bottom edge
  if (css.y > 190.0) { o = vec4(0.0); return; }   // drifts never reach higher: skip the rest cheaply
  float x = css.x;
  float g = uGrow;
  // curved drifts, higher in the corners, a thin line along the bottom
  float ks = uShort;                              // drifts scale with the shorter side of the window
  float corner = exp(-x / ((70.0 + 40.0 * g) * ks)) + exp(-(uCssW - x) / ((70.0 + 40.0 * g) * ks));
  float h = ((5.0 + 9.0 * g) + (30.0 + 90.0 * g) * corner * corner * (0.8 + 0.3 * fbm(vec2(x * 0.02, 4.0)))) * ks
          + (2.0 + 4.0 * g) * fbm(vec2(x * 0.012, 1.0));
  for (int i = 0; i < 4; i++) {                  // little slides
    vec4 d = uDips[i];
    h -= d.z * exp(-pow((x - d.x) / d.y, 2.0));
  }
  h = max(h, 1.5);
  float edgeN = h + 1.6 * (vnoise(css * 0.5) - 0.5) + 0.8 * (vnoise(css * 1.7) - 0.5);   // grainy top edge
  float aa = 0.8 / uPx;
  float cov = 1.0 - smoothstep(edgeN - aa, edgeN + aa, css.y);
  if (cov <= 0.0) { o = vec4(0.0); return; }
  float depth = clamp(css.y / max(h, 1.0), 0.0, 1.0);
  vec3 lamp = textureLod(uIllum, vec2(vUv.x, 0.2 + 0.2 * depth), 0.0).rgb;
  // snow in shade is blue but bright; it brightens towards the lit top surface
  float lampL = dot(lamp, vec3(0.3, 0.6, 0.1));
  vec3 col = vec3(0.22, 0.30, 0.44) * (0.55 + 0.6 * depth) + lampL * vec3(0.5, 0.38, 0.22) * smoothstep(0.2, 1.0, depth);
  col *= 0.82 + 0.3 * vnoise(css * 0.4) + 0.22 * (hash1(ivec2(css * 1.6), 9u) - 0.5);   // fine grain
  float hs = hash1(ivec2(floor(css * 0.8)), 5u);
  float tw = pow(0.5 + 0.5 * sin(hs * 80.0 + dot(uPar, vec2(2500.0, 1800.0)) + uTime * 0.5), 18.0);
  col += (lampL * vec3(1.6, 1.3, 0.9) + vec3(0.5, 0.6, 0.8)) * step(0.975, hs) * tw * 2.0;
  col += vec3(0.16, 0.19, 0.28) * exp(-pow((edgeN - css.y) / 2.0, 2.0));
  o = vec4(col * cov, cov) * uSill;
}`;


// Falling snow drawn as matte flecks (premultiplied, blocks light behind it): short shutter streak
// along the velocity, irregular soft edge, a slightly darker rim (body), no glow.
export const AIR_VS = HEADER + QUAD + `
layout(location = 0) in vec4 aA;   // x, y (css), r (css), alpha
layout(location = 1) in vec4 aB;   // rgb, fog blur (css)
layout(location = 2) in vec4 aC;   // vx, vy (css/s), seed, clear blur (css)
uniform vec2 uCss;
uniform float uFogLook;
uniform float uRain;   // rain: a long thin streak (slower shutter, no cap), no tuft
out vec2 vQ;
flat out vec4 vA;
flat out vec4 vB;
flat out vec3 vS;     // streak (in radii), blur (in radii), seed
void main() {
  float blur = mix(aC.w, aB.w, uFogLook);
  float r = aA.z;
  float rb = r + blur;
  vec2 v = aC.xy;
  float sp = length(v);
  vec2 dir = sp > 1e-3 ? v / sp : vec2(0.0, 1.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float streak = (uRain > 0.5 ? sp / 45.0 : min(sp / 90.0, r * 2.5)) * (1.0 - 0.7 * uFogLook);   // shutter ~1/90 s, capped: a short streak
  vec2 q = QUAD[gl_VertexID % 6];
  vec2 c = q * vec2(rb * 1.3 + streak * 0.5, rb * 1.3);
  vec2 w = aA.xy + dir * c.x + nrm * c.y;
  vQ = c;
  vA = aA;
  vB = aB;
  vS = vec3(streak, blur, aC.z);
  gl_Position = vec4(w.x / uCss.x * 2.0 - 1.0, 1.0 - w.y / uCss.y * 2.0, 0.0, 1.0);
}`;

export const AIR_FS = HEADER + `
in vec2 vQ;
flat in vec4 vA;
flat in vec4 vB;
flat in vec3 vS;
uniform float uPx;
uniform float uTumble;
uniform float uRain;
out vec4 o;
void main() {
  float r = vA.z, blur = vS.y, streak = vS.x, seed = vS.z;
  if (uRain > 0.5) {
    // a drop smeared by the shutter: a thin capsule, faint at its ends
    float ax = max(abs(vQ.x) - streak * 0.5, 0.0);
    float d = length(vec2(ax, vQ.y));
    float soft = blur + 0.8 / uPx;
    float cov = 1.0 - smoothstep(r - soft, r + soft, d);
    float along = 1.0 - smoothstep(0.2, 0.5, abs(vQ.x) / max(streak + 2.0 * r, 1e-3));
    float a = clamp(cov * vA.w * along * min(1.0, r / (r + blur) * 1.4), 0.0, 1.0);
    o = vec4(vB.rgb * a, a);
    return;
  }
  // a capsule along the motion, irregular edge
  float ax = max(abs(vQ.x) - streak * 0.5, 0.0);
  vec2 q = vec2(ax, vQ.y);
  // a little tuft: three lobes around the centre, tumbling slowly, each flake different
  float ang = atan(vQ.y, vQ.x) + seed + vS.x * 0.0;
  float rr = r * (1.0 + 0.22 * sin(3.0 * ang) + 0.14 * sin(5.0 * ang + seed * 1.7) + 0.08 * sin(7.0 * ang + seed * 3.1));
  float d = length(q);
  for (int i = 0; i < 3; i++) {
    float a = seed * (1.3 + float(i)) + float(i) * 2.1;
    vec2 lc = vec2(cos(a + uTumble * (0.4 + 0.2 * float(i))), sin(a + uTumble * (0.4 + 0.2 * float(i)))) * r * (0.3 + 0.2 * fract(seed * float(i + 3)));
    float dl = length(q - lc) / (0.7 + 0.15 * fract(seed * 7.0 * float(i + 1)));
    d = min(d, dl);
  }
  float soft = blur + 0.8 / uPx;
  float cov = 1.0 - smoothstep(rr - soft, rr + soft, d);
  // energy spreads out when blurred: a blurred fleck is larger and fainter, never brighter
  float spread = (r * r) / ((r + blur) * (r + blur)) * r / (r + streak * 0.6);
  float a = clamp(cov * vA.w * min(1.0, sqrt(spread) * 1.3), 0.0, 1.0);
  float body = mix(0.78, 1.0, 1.0 - smoothstep(0.2, 1.0, d / max(rr, 1e-3)));
  o = vec4(vB.rgb * body * a, a);
}`;

// ---------------------------------------------------------------- blur / bloom chain
export const DOWN_FS = HEADER + `
in vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uTexel;       // source texel size
uniform float uThreshold;  // < 0 disables prefilter
uniform float uCompress;   // > 0: soft-compress highlights (the fog's view of the lights)
out vec4 o;
vec3 pre(vec3 c) {
  if (uCompress > 0.0) { float l = max(c.r, max(c.g, c.b)); c *= 1.0 / (1.0 + l / uCompress); }
  if (uThreshold < 0.0) return c;
  float l = max(c.r, max(c.g, c.b));
  float knee = uThreshold * 0.6;
  float k = clamp(l - uThreshold + knee, 0.0, 2.0 * knee);
  k = k * k / (4.0 * knee + 1e-4);
  return c * (max(k, l - uThreshold) / max(l, 1e-4));
}
void main() {
  vec2 t = uTexel;
  vec3 c = pre(texture(uSrc, vUv).rgb) * 4.0;
  c += pre(texture(uSrc, vUv + vec2(-t.x, -t.y)).rgb);
  c += pre(texture(uSrc, vUv + vec2( t.x, -t.y)).rgb);
  c += pre(texture(uSrc, vUv + vec2(-t.x,  t.y)).rgb);
  c += pre(texture(uSrc, vUv + vec2( t.x,  t.y)).rgb);
  o = vec4(c * 0.125, 1.0);
}`;

export const UP_FS = HEADER + `
in vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uTexel;  // source texel size
uniform float uGain;
out vec4 o;
void main() {
  vec2 h = uTexel * 0.75;
  vec3 c = texture(uSrc, vUv + vec2(-2.0 * h.x, 0.0)).rgb;
  c += texture(uSrc, vUv + vec2(-h.x, h.y)).rgb * 2.0;
  c += texture(uSrc, vUv + vec2(0.0, 2.0 * h.y)).rgb;
  c += texture(uSrc, vUv + vec2(h.x, h.y)).rgb * 2.0;
  c += texture(uSrc, vUv + vec2(2.0 * h.x, 0.0)).rgb;
  c += texture(uSrc, vUv + vec2(h.x, -h.y)).rgb * 2.0;
  c += texture(uSrc, vUv + vec2(0.0, -2.0 * h.y)).rgb;
  c += texture(uSrc, vUv + vec2(-h.x, -h.y)).rgb * 2.0;
  o = vec4(c / 12.0 * uGain, 1.0);
}`;

// ---------------------------------------------------------------- events (strokes, trails, breath)
// Segment instance: aSeg = x0,y0,x1,y1 (css); aP = radius, wipe, film, rim; aQ = residue, streak, absorb, cap
export const SEG_VS = HEADER + QUAD + `
layout(location = 0) in vec4 aSeg;
layout(location = 1) in vec4 aP;
layout(location = 2) in vec4 aQ;
layout(location = 3) in vec4 aE;   // end-of-segment radius, wipe, film (interpolated along the segment)
uniform vec2 uCss;
out vec2 vL;
out vec2 vW;
flat out float vLen;
flat out vec4 vP;
flat out vec4 vQ;
flat out vec4 vE;
void main() {
  vec2 p0 = aSeg.xy;
  vec2 dv = aSeg.zw - p0;
  float len = length(dv);
  vec2 dir = len > 1e-3 ? dv / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float m = max(aP.x, aE.x) * 1.6 + 2.0;
  vec2 c = QUAD[gl_VertexID % 6] * 0.5 + 0.5;
  float along = mix(-m, len + m, c.x);
  float side = mix(-m, m, c.y);
  vec2 w = p0 + dir * along + nrm * side;
  vL = vec2(along, side);
  vW = w;
  vLen = len;
  vP = aP;
  vQ = aQ;
  vE = aE;
  gl_Position = vec4(w.x / uCss.x * 2.0 - 1.0, 1.0 - w.y / uCss.y * 2.0, 0.0, 1.0);
}`;

const SEG_PROFILE = `
in vec2 vL;
in vec2 vW;
flat in float vLen;
flat in vec4 vP;
flat in vec4 vQ;
flat in vec4 vE;
out vec4 o;
float gWipe, gFilm;
void profile(out float core, out float rim) {
  float t = clamp(vL.x, 0.0, vLen);
  bool outside = vL.x < 0.0 || vL.x > vLen;
  float d = length(vec2(vL.x - t, vL.y));
  float u = vLen > 1e-3 ? t / vLen : 0.0;   // parameters vary continuously along the stroke
  float n = vnoise(vW * 0.075) * 0.65 + vnoise(vW * 0.21 + 7.0) * 0.35;
  float R = mix(vP.x, vE.x, u) * (1.0 + 0.08 * (n - 0.5));
  float w = mix(vP.y, vE.y, u);
  // finger strokes (w >= 0.5) with a partial wipe get smooth variation along their length;
  // small rate-like wipes (drop halos) and residue-only stamps are left exact
  gWipe = w >= 0.5 ? clamp(1.0 - (1.0 - w) * (0.65 + 0.7 * vnoise(vW * 0.035 + 3.0)), 0.0, 1.0) : w;
  gFilm = mix(vP.z, vE.z, u);
  core = 1.0 - smoothstep(R, R * 1.12, d);   // fully clear out to R, short soft edge beyond (no seams between rows)
  rim = exp(-pow((d - R * 1.18) / (R * 0.12 + 0.7), 2.0)) * (1.0 - core);
  if (vQ.w < 0.5 && outside) { core = 0.0; rim = 0.0; }  // body-only segment (stroke interior)
}
`;

// Target 0 is drawn with MAX blending: wipe, film, breath, rim
export const SEG_FS0 = HEADER + COMMON + SEG_PROFILE + `
void main() {
  float core, rim;
  profile(core, rim);
  o = vec4(core * gWipe, core * gFilm, 0.0, rim * vP.w);
}`;

// Target 1 is drawn additively: streak coord * weight, weight, film absorb, residue
export const SEG_FS1 = HEADER + COMMON + SEG_PROFILE + `
void main() {
  float core, rim;
  profile(core, rim);
  o = vec4(core * vL.y * vQ.y, core * vQ.y, core * vQ.z, core * vQ.x);
}`;

export const BREATH_VS = HEADER + QUAD + `
layout(location = 0) in vec4 aB;  // x, y, radius, amount
layout(location = 1) in vec4 aS;  // seed
uniform vec2 uCss;
out vec2 vL;
out vec2 vW;
flat out vec4 vB;
flat out float vSeed;
void main() {
  vec2 q = QUAD[gl_VertexID % 6] * 1.4;
  vec2 w = aB.xy + q * aB.z;
  vL = q;
  vW = w;
  vB = aB;
  vSeed = aS.x;
  gl_Position = vec4(w.x / uCss.x * 2.0 - 1.0, 1.0 - w.y / uCss.y * 2.0, 0.0, 1.0);
}`;

export const BREATH_FS = HEADER + COMMON + `
in vec2 vL;
in vec2 vW;
flat in vec4 vB;
flat in float vSeed;
out vec4 o;
void main() {
  float d = length(vL);
  float n = vnoise(vW * 0.010 + vSeed) * 0.55 + vnoise(vW * 0.033 + vSeed * 1.37) * 0.3 + vnoise(vW * 0.09 + vSeed) * 0.15;
  float dd = d * (0.68 + 0.7 * n);
  float b = smoothstep(1.0, 0.1, dd);
  o = vec4(0.0, 0.0, b * vB.w, 0.0);
}`;

// ---------------------------------------------------------------- state simulation
// State A: fog density f, micro-droplet size/age s, film water w, residue r
// State B: streak coordinate, streak strength, rim beads, humidity (equilibrium fog)
export const SIM_FS = HEADER + `
uniform sampler2D uA;
uniform sampler2D uB;
uniform sampler2D uE0;
uniform sampler2D uE1;
uniform sampler2D uC;
uniform vec2 uTexel;
uniform float uDt;
uniform float uDtSlow;  // accumulated time for slow processes, nonzero every 8th frame
uniform vec2 uGrav;     // gravity direction in texture space (y up)
uniform float uFlow;
uniform float uCond;
uniform float uGrow;
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
layout(location = 2) out vec4 oC;
float q(float w) { return clamp(uFlow * w * w * uDt, 0.0, 0.45) * w; }
float mob(float w) { return smoothstep(0.004, 0.03, w); }
void main() {
  vec2 uv = gl_FragCoord.xy * uTexel;
  vec4 A = texture(uA, uv);
  vec4 B = texture(uB, uv);
  vec4 E0 = texture(uE0, uv);
  vec4 E1 = texture(uE1, uv);
  float f = A.x, s = A.y, w = A.z, r = A.w;
  float h = B.w;

  // thin-film drainage: conservative upwind flux along gravity, only into already-wet cells
  vec2 sg = sign(uGrav);
  vec2 ag = abs(uGrav);
  vec2 ox = vec2(sg.x * uTexel.x, 0.0);
  vec2 oy = vec2(0.0, sg.y * uTexel.y);
  float wDx = texture(uA, uv + ox).z, wUx = texture(uA, uv - ox).z;
  float wDy = texture(uA, uv + oy).z, wUy = texture(uA, uv - oy).z;
  float outF = q(w) * (ag.x * mob(wDx) + ag.y * mob(wDy));
  float inF = (q(wUx) * ag.x + q(wUy) * ag.y) * mob(w);
  w += inF - outF;

  // events
  float wipe = clamp(E0.x, 0.0, 1.0);
  f *= 1.0 - wipe;
  s = mix(s, 0.0, wipe);
  // the finger pushes water away as well as leaving some: rubbing does not pile film up
  w = max(max(w * (1.0 - 0.6 * wipe), E0.y) - E1.z, 0.0);
  r = clamp(r + E1.w, 0.0, 1.0);

  float sk = smoothstep(0.05, 0.6, E1.y);
  if (E1.y > 0.02) B.x = mix(B.x, E1.x / E1.y, sk);
  // streak strength: every wipe polishes existing streaks away; sloppy (fast) passes lay new ones
  // (E1.y carries core * sloppiness for finger strokes)
  B.y = clamp(B.y * (1.0 - 0.85 * wipe) + E1.y, 0.0, 1.0);
  B.y = max(B.y - uDtSlow * 0.004, 0.0);

  // pushed-aside water only piles up where there is fog to push; rings that land inside a track are dropped
  B.z = clamp((B.z + E0.w * smoothstep(0.08, 0.4, A.x)) * (1.0 - wipe), 0.0, 1.5);
  B.z = max(B.z - uDtSlow * 0.0025, 0.0);

  // condensation towards the local equilibrium; breath adds fresh fog on top
  float dry = 1.0 - smoothstep(0.0, 0.06, w);
  vec2 o6 = uTexel * 6.0;
  float nb = 0.25 * (texture(uA, uv + vec2(o6.x, 0.0)).x + texture(uA, uv - vec2(o6.x, 0.0)).x
                   + texture(uA, uv + vec2(0.0, o6.y)).x + texture(uA, uv - vec2(0.0, o6.y)).x);
  float creep = 0.06 + 0.94 * smoothstep(0.05, 0.6, max(nb, f));   // clean patches fog from their edges
  float dfc = max(h + 0.02 - f, 0.0) * uCond * uDtSlow * dry * creep;
  float dfb = E0.z * max(1.7 - f, 0.0) * (1.0 - smoothstep(0.15, 0.5, w));
  float add = dfc + dfb;
  float tsz = mix(0.02, 0.95, r);     // finger oil: new fog nucleates as coarse, sparse beads
  float fn = f + add;
  s = (s * f + tsz * add) / max(fn, 1e-4);
  // C.x: how much of the present fog nucleated on residue (-> sparse beads, reads clearer)
  float sp = texture(uC, uv).x;
  sp = (sp * f + r * add) / max(fn, 1e-4);
  f = min(fn, 1.6);
  if (f > h) f = max(h, f - uDtSlow * 0.05);  // breath excess evaporates; thin edges go first

  s = min(s + uDtSlow * uGrow * f * (1.15 - s), 1.2);  // coarsening with age
  w = clamp(w - uDtSlow * (0.005 + 0.02 * w), 0.0, 3.0);

  oA = vec4(f, s, w, r);
  oB = B;
  oC = vec4(sp, 0.0, 0.0, 0.0);
}`;

export const INIT_FS = HEADER + COMMON + `
in vec2 vUv;
uniform float uSeed;
uniform float uAspect;
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
layout(location = 2) out vec4 oC;
void main() {
  vec2 p = vec2(vUv.x * uAspect, vUv.y);
  float n1 = fbm(p * 1.8 + uSeed);
  float n2 = fbm(p * 5.0 + uSeed * 1.7 + 4.0);
  float h = 0.55 + 0.42 * n1 + 0.16 * (1.0 - vUv.y) - 0.12 * smoothstep(0.6, 1.0, vUv.y) * (1.0 - n2);
  h = clamp(h, 0.42, 1.0);
  float f = h * (0.88 + 0.12 * n2);
  float s = clamp(0.25 + 0.6 * fbm(p * 3.0 + uSeed * 2.3 + 9.0) - 0.1, 0.0, 1.0);
  oA = vec4(f, s, 0.0, 0.0);
  oB = vec4(0.0, 0.0, 0.0, h);
  oC = vec4(0.0);
}`;

export const REFOG_FS = HEADER + COMMON + `
in vec2 vUv;
uniform sampler2D uA;
uniform sampler2D uB;
uniform float uClearResidue;
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
layout(location = 2) out vec4 oC;
void main() {
  vec4 A = texture(uA, vUv);
  vec4 B = texture(uB, vUv);
  float r = A.w * (1.0 - uClearResidue);
  float h = B.w;
  float f = min(h * 1.1 + 0.06, 1.25);
  float s = mix(0.03, 0.95, r);
  oA = vec4(f, s, 0.0, r);
  oB = vec4(0.0, 0.0, 0.0, h);
  oC = vec4(r, 0.0, 0.0, 0.0);
}`;

export const COPY2_FS = HEADER + `
in vec2 vUv;
uniform sampler2D uA;
uniform sampler2D uB;
uniform sampler2D uC;
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
layout(location = 2) out vec4 oC;
void main() { oA = texture(uA, vUv); oB = texture(uB, vUv); oC = texture(uC, vUv); }`;

// 4x4 reduction of state A for CPU readback (RGBA8): mean fog, max film / 2, mean residue
export const REDUCE_FS = HEADER + `
uniform sampler2D uA;
uniform vec2 uSrcTexel;
out vec4 o;
void main() {
  vec2 org = floor(gl_FragCoord.xy) * 4.0;
  float fog = 0.0, film = 0.0, res = 0.0;
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 2; i++) {
      vec4 a = texture(uA, (org + vec2(1.0 + 2.0 * float(i), 1.0 + 2.0 * float(j))) * uSrcTexel);
      fog += a.x;
      film = max(film, a.z);
      res += a.w;
    }
  }
  o = vec4(clamp(fog * 0.25, 0.0, 1.0), clamp(film * 0.5, 0.0, 1.0), clamp(res * 0.25, 0.0, 1.0), 1.0);
}`;

// ---------------------------------------------------------------- drop height field
// Each drop adds a field that equals 0.5 at its contact line; sum - 0.5 is a merged height.
export const DROP_VS = HEADER + QUAD + `
layout(location = 0) in vec4 aD;  // x, y, r (css), seed
layout(location = 1) in vec4 aV;  // vx, vy (css/s)
uniform vec2 uCss;
uniform float uPx;
out vec2 vQ;
flat out float vE;
flat out float vSeed;
flat out float vR;
void main() {
  vec2 v = aV.xy;
  float sp = length(v);
  vec2 dir = sp > 0.5 ? v / sp : vec2(0.0, 1.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float e = clamp(sp / 110.0, 0.0, 1.0) * 0.85;
  vec2 c = QUAD[gl_VertexID % 6] * 0.5 + 0.5;
  float ext = 1.2;
  float a = mix(-ext * (1.0 + 1.7 * e), ext * 1.05, c.x);
  float b = mix(-ext * 1.2, ext * 1.2, c.y);
  vec2 w = aD.xy + (dir * a + nrm * b) * aD.z;
  vQ = vec2(a, b);
  vE = e;
  vSeed = aD.w;
  vR = aD.z * uPx;
  gl_Position = vec4(w.x / uCss.x * 2.0 - 1.0, 1.0 - w.y / uCss.y * 2.0, 0.0, 1.0);
}`;

export const DROP_FS = HEADER + `
in vec2 vQ;
flat in float vE;
flat in float vSeed;
flat in float vR;
layout(location = 0) out vec4 o;
void main() {
  float a = vQ.x, b = vQ.y;
  if (a < 0.0) {            // tail: stretched and narrowed -> teardrop while sliding
    a /= 1.0 + 1.6 * vE;
    b *= 1.0 + 0.6 * vE * clamp(-a, 0.0, 1.0);
  } else {
    a *= 1.0 + 0.1 * vE;
  }
  float ang = atan(vQ.y, vQ.x);
  float wob = 1.0 + (0.045 * sin(3.0 * ang + vSeed * 6.283) + 0.03 * sin(5.0 * ang + vSeed * 19.0)
                   + 0.025 * sin(2.0 * ang + vSeed * 3.1)) * (1.0 - vE);  // pinned contact lines are irregular
  float d2 = (a * a + b * b) / (wob * wob);
  float fld = max(1.3225 - d2, 0.0) * 1.5504;  // = 0.5 at d = 1, 0 at d = 1.15
  o = vec4(fld, fld * vR, 0.0, 0.0);
}`;

// ---------------------------------------------------------------- composite
export const COMPOSITE_FS = HEADER + COMMON + `
uniform sampler2D uA;
uniform sampler2D uB;
uniform sampler2D uC;
uniform sampler2D uH;
uniform sampler2D uBokehL;
uniform sampler2D uBokehS;
uniform sampler2D uHazeM;
uniform sampler2D uHazeL;
uniform sampler2D uHazeW;
uniform sampler2D uCry;
uniform sampler2D uNearF;
uniform vec2 uRes;
uniform float uPx;
uniform float uAspect;
uniform vec2 uSimTexel;
uniform float uSimCss;
uniform vec4 uExtS;
uniform vec3 uLamp;
uniform vec3 uLampCol;
uniform vec2 uDomDir;
uniform float uDropSpan;
uniform float uFilmRefr;
uniform float uFilmH;
uniform float uRidge;
uniform float uRidgeH;
uniform float uVeil;
uniform float uRoomAmb;
uniform float uLift;
uniform float uFogT;
uniform float uMilk;
uniform float uGlow;
uniform float uGlowKnee;
uniform float uDropClear;
uniform float uKH;
uniform float uMicroScale;
uniform int uMicroLayers;
uniform vec3 uFire;       // light of the fireplace behind the viewer (rgb, flickering; 0 when it is out)
uniform vec3 uFireDir;    // direction toward it, as a reflected ray sees it
uniform vec2 uFirePos;    // where its mirror image sits on the pane (uv)
out vec4 o;

vec3 interior(vec3 r) {
  vec3 c = mix(vec3(0.004, 0.0035, 0.003), vec3(0.030, 0.022, 0.015), smoothstep(-0.7, 0.9, r.y));
  c += vec3(1.0, 0.75, 0.5) * 0.06 * pow(max(dot(r, uLamp), 0.0), 6.0);
  // the fireplace: a bright opening in a room it also lights up
  float fd = max(dot(r, uFireDir), 0.0);
  c += uFire * (0.012 * fd * fd + 0.35 * pow(fd, 60.0));
  return c;
}
// the fireplace reflected in clear glass: the bright mouth of the firebox, a dimmer mantel-and-room
// glow around it. Soft: it is metres away and the eye is focused on the pane.
vec3 fireMirror(vec2 uv, vec2 wob) {
  vec2 d = (uv + wob - uFirePos) * vec2(uAspect, 1.0);
  vec2 q = abs(d - vec2(0.0, 0.02)) - vec2(0.085, 0.055);
  float box = 1.0 - smoothstep(-0.02, 0.035, length(max(q, 0.0)) + min(max(q.x, q.y), 0.0));
  float halo = exp(-dot(d, d) / 0.05);
  return uFire * (box * 0.45 + halo * 0.07);
}
// colour of light scattered by the fog: cool blue or warm amber, never lavender, salmon or teal
vec3 fogGrade(vec3 c) {
  float mag = clamp(min(c.r, c.b) - c.g, 0.0, 1e3);
  c -= vec3(0.75, 0.05, 0.25) * mag;
  float blu = clamp(c.b - max(c.r, c.g), 0.0, 1e3);
  c.r = max(c.r - 0.22 * blu, 0.0);
  c.g += 0.04 * blu;
  float wk = clamp((c.r - c.b) / max(c.r, 1e-4) * 2.0, 0.0, 1.0);
  c.b = mix(c.b, min(c.b, c.g * 0.6), wk);
  c.g = mix(c.g, max(c.g, c.r * 0.62), wk * 0.6);     // salmon -> amber
  return c;
}
vec2 toS(vec2 s) {
  vec2 t = (s - uExtS.xy) / (uExtS.zw - uExtS.xy);
  return vec2(t.x, 1.0 - t.y);
}
float dropH(vec4 t) { return (t.x - 0.5) / 1.5504 * (t.y / max(t.x, 1e-3)) * uKH; }

// One octave of breath-figure beads: a rotated jittered grid, one candidate bead per cell.
void octave(vec2 p, float cell, float ang, uint k, float prob, float rsc, float aa,
            inout float bestH, inout vec2 bestN, inout float cov, inout float rnd) {
  float ca = cos(ang), sa = sin(ang);
  mat2 R = mat2(ca, sa, -sa, ca);
  vec2 q = (R * p) / cell + vec2(float(k) * 37.13, float(k) * 11.71);
  vec2 iq = floor(q);
  vec2 fq = q - iq;
  ivec2 ic = ivec2(iq);
  float aaC = aa / cell;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      ivec2 c = ic + ivec2(i, j);
      vec4 hh = hash4(c, k * 7919u + 13u);
      float pres = clamp((prob - hh.w) * 5.0, 0.0, 1.0);
      if (pres <= 0.0) continue;
      vec2 ctr = vec2(float(i), float(j)) + 0.5 + (hh.xy - 0.5) * 0.92;
      float rad = rsc * (0.3 + 0.7 * hh.z * hh.z) * (0.35 + 0.65 * pres);
      vec2 d = fq - ctr;
      float dist = length(d);
      float inside = rad - dist;
      if (inside > -aaC) {
        cov = max(cov, clamp(inside / aaC + 0.5, 0.0, 1.0));
        float t = dist / rad;
        float hgt = rad * cell * sqrt(max(1.0 - t * t, 0.0));
        if (hgt >= bestH) { bestH = hgt; bestN = (d * R) / rad; rnd = hh.z; }
      }
    }
  }
}

struct Micro { float cov; vec2 n; float dens; float rnd; };

Micro micro(vec2 p, float f, float s, float rim, float res) {
  Micro m;
  m.cov = 0.0; m.n = vec2(0.0); m.rnd = 0.0; m.dens = 0.0;
  float aa = 0.85 / uPx;
  float fogP = smoothstep(0.03, 0.8, f);
  float rimP = clamp(rim, 0.0, 1.0) * smoothstep(0.0, 0.25, f + rim * 0.3);
  if (fogP <= 0.0 && rimP <= 0.01) return m;
  float se = clamp(s + rimP * 0.55 + res * 0.25, 0.0, 1.2);
  float sparse = mix(1.0, 0.5, res);
  float wet = clamp(f - 1.0, 0.0, 0.6);
  float w0 = clamp(1.05 - se * 0.85, 0.25, 1.0);
  float w1 = clamp(1.0 - abs(se - 0.33) * 2.4, 0.0, 1.0);
  float w2 = clamp(1.0 - abs(se - 0.68) * 2.4, 0.0, 1.0);
  float w3 = clamp((se - 0.72) * 2.8, 0.0, 1.0);
  float base = fogP * sparse;
  float p0 = base * w0 * 0.95;
  float p1 = base * w1 * 0.9 + rimP * 0.25;
  float p2 = base * w2 * 0.85 + rimP * 0.45;
  float p3 = base * w3 * 0.8;
  float sc = uMicroScale;
  float bestH = 0.0;
  if (p0 > 0.0) octave(p, 2.1 * sc, 0.0, 0u, p0, 0.40 + 0.10 * w0 + 0.08 * wet, aa, bestH, m.n, m.cov, m.rnd);
  if (p1 > 0.0) octave(p, 3.7 * sc, 1.1, 1u, p1, 0.40 + 0.12 * w1 + 0.08 * wet, aa, bestH, m.n, m.cov, m.rnd);
  if (p2 > 0.0) octave(p, 6.3 * sc, 2.3, 2u, p2, 0.40 + 0.12 * w2, aa, bestH, m.n, m.cov, m.rnd);
  if (p3 > 0.0 && uMicroLayers > 3) octave(p, 10.8 * sc, 0.6, 3u, p3, 0.42 + 0.10 * w3, aa, bestH, m.n, m.cov, m.rnd);
  m.dens = clamp(base * 0.85 + rimP * 0.25, 0.0, 1.0) * (1.0 + 0.9 * wet);
  return m;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = frag / uRes;
  vec2 css = frag / uPx;
  vec4 A = texture(uA, uv);
  vec4 B = texture(uB, uv);
  vec2 asp = vec2(1.0 / uAspect, 1.0);
  vec3 V = vec3(0.0, 0.0, -1.0);

  // ---- big drops: merged height field -> normals
  ivec2 ip = ivec2(frag);
  ivec2 mx = ivec2(uRes) - 1;
  vec4 h0 = texelFetch(uH, ip, 0);
  float hR = dropH(texelFetch(uH, min(ip + ivec2(1, 0), mx), 0));
  float hL = dropH(texelFetch(uH, max(ip - ivec2(1, 0), ivec2(0)), 0));
  float hU = dropH(texelFetch(uH, min(ip + ivec2(0, 1), mx), 0));
  float hD = dropH(texelFetch(uH, max(ip - ivec2(0, 1), ivec2(0)), 0));
  vec2 grad = vec2(hR - hL, hU - hD) * 0.5;
  float sum = h0.x;
  float dropMask = clamp((sum - 0.5) / max(fwidth(sum), 1e-3) + 0.5, 0.0, 1.0);
  float hn = clamp((sum - 0.5) / 1.5504, 0.0, 1.0);

  // ---- thin water film + finger-ridge streaks
  // gradient from diagonal taps 1.5 texels out: smooth, so refraction does not stair-step
  vec2 st = uSimTexel * 1.5;
  float w1 = texture(uA, uv + vec2(st.x, st.y)).z;
  float w2 = texture(uA, uv + vec2(-st.x, st.y)).z;
  float w3 = texture(uA, uv + vec2(st.x, -st.y)).z;
  float w4 = texture(uA, uv + vec2(-st.x, -st.y)).z;
  vec2 gw = vec2((w1 + w3) - (w2 + w4), (w1 + w2) - (w3 + w4)) / (6.0 * uSimCss);
  gw /= max(1.0, length(gw) * 5.0);
  float filmP = smoothstep(0.0, 0.06, A.z);
  float sc = B.x;
  vec2 gsc = vec2(dFdx(sc), dFdy(sc)) * uPx;
  gsc /= max(1.0, length(gsc));
  float ph = sc * (6.2831853 / uRidge) + 1.7 * vnoise(css * 0.045);
  // Wet-glass effects (ridge streaks, film wobble/refraction, reflection) only live in the fringe
  // of a track, where some fog remains; the middle of every track is plain clear glass.
  float fringe = smoothstep(0.02, 0.25, A.x) * (1.0 - smoothstep(0.55, 0.85, A.x));
  float ridgeAmp = B.y * fringe * smoothstep(0.12, 0.6, vnoise(css * 0.09 + 5.0))
                 * (0.25 + 0.75 * smoothstep(0.3, 0.8, vnoise(vec2(sc * 0.55, dot(css, vec2(0.013, 0.017))))));
  float ridge = sin(ph);
  vec2 gRidge = cos(ph) * (6.2831853 / uRidge) * gsc * ridgeAmp * uRidgeH;
  float edgeK = smoothstep(0.02, 0.15, length(gw) * uFilmH) * fringe;
  vec2 wob = (vec2(vnoise(css * 0.05), vnoise(css * 0.05 + 31.0)) - 0.5) * 0.10 * edgeK * filmP;
  vec2 gF = gw * uFilmH * edgeK + gRidge + wob;
  vec3 nF = normalize(vec3(-gF, 1.0));

  // ---- micro-droplets (breath figures)
  float ridgeFog = ridgeAmp * pow(max(ridge, 0.0), 4.0) * 0.2 * (1.0 - smoothstep(0.3, 0.9, A.x));
  Micro m = micro(css, A.x + ridgeFog, A.y * (1.0 - ridgeFog), B.z, texture(uC, uv).x);

  vec3 bg = texture(uBokehL, uv - nF.xy * uFilmRefr * asp).rgb;   // the view through clear glass
  vec3 hzL = fogGrade(texture(uHazeL, uv).rgb);                              // wide blur
  vec3 hzW = fogGrade(texture(uHazeW, uv).rgb);                              // very wide blur

  // Fog is a diffuser that also scatters part of the light back outside: the view behind it is a
  // soft glow that transmits less in total (uFogT) and is somewhat desaturated. Clear glass shows
  // the full-brightness, full-colour scene, so wiped areas read as brighter and more vivid.
  float k = smoothstep(0.0, 0.7, m.dens);
  // forward scattering in layers: a tight core, a broad glow and a very wide halo around each light
  vec3 hzM = fogGrade(texture(uHazeM, uv).rgb);
  vec3 diffused = hzM * 0.36 + hzL * 0.46 + hzW * 0.18;   // a smaller, weaker wide halo
  float dlum = dot(diffused, vec3(0.2126, 0.7152, 0.0722));
  // what is behind dense fog is desaturated toward pastel; colour returns as the fog thins
  vec3 fogView = mix(vec3(dlum), diffused, 0.85 - 0.55 * smoothstep(0.2, 0.9, m.dens)) * uFogT;

  // snow on the outside of the pane: razor sharp through clear glass, a soft pale smudge through fog
  vec4 cry = textureLod(uCry, uv, 0.0);          // level 0: on-glass snow + falling flakes (sharp)
  vec3 clearView = bg * (1.0 - cry.a) + cry.rgb;
  vec3 seen = mix(clearView, fogView, 0.99 * k);
  vec3 gAvg = 0.2 * (texture(uHazeW, vec2(0.25, 0.3)).rgb + texture(uHazeW, vec2(0.75, 0.3)).rgb
                   + texture(uHazeW, vec2(0.5)).rgb + texture(uHazeW, vec2(0.25, 0.7)).rgb + texture(uHazeW, vec2(0.75, 0.7)).rgb);
  // milky veil: light scattered by the fog (local glow + the scene average) plus the room
  // the veil takes its colour from what is behind; warm room light from below and behind the viewer
  vec3 roomLight = vec3(1.0, 0.68, 0.36) * uRoomAmb * (0.25 + 0.9 * smoothstep(0.6, 0.0, uv.y));
  // firelight from behind: the droplets scatter it back, warmest on the side nearer the fireplace
  vec2 fd = (uv - uFirePos) * vec2(uAspect, 1.0);
  vec3 fireFog = uFire * (0.035 + 0.09 * exp(-dot(fd, fd) / 0.7));
  vec3 veil = (hzW * uVeil + gAvg * uLift + roomLight + fireFog) * m.dens;

  // beads: fine texture on top, roughly energy-neutral around the fogged view
  vec2 bnxy = m.n / max(1.0, length(m.n));
  float bl = length(bnxy);
  vec3 bn = vec3(bnxy * 0.9, sqrt(max(1.0 - 0.81 * bl * bl, 0.0)));
  vec3 br = reflect(V, bn);
  vec3 beadIn = mix(fogGrade(texture(uHazeM, uv - bnxy * 0.04 * asp).rgb) * uFogT, fogView, 0.55);
  beadIn = mix(beadIn, vec3(dot(beadIn, vec3(0.2126, 0.7152, 0.0722))), 0.35 * uDropClear);   // clear water, not amber grit
  float tir = smoothstep(0.55, 0.97, bl);
  float bspec = pow(max(dot(br, uLamp), 0.0), 180.0);
  float bfire = pow(max(dot(br, uFireDir), 0.0), 120.0);
  vec3 beadCol = beadIn * (1.3 - 0.75 * tir) + interior(br) * (0.4 + 1.2 * tir)
               + uLampCol * mix(vec3(1.0), vec3(0.75, 0.95, 1.25), uDropClear) * bspec * (0.25 + 0.75 * m.rnd) * 0.25
               + uFire * bfire * (0.25 + 0.75 * m.rnd) * 0.5;
  vec3 fogCol = mix(seen, beadCol, m.cov * max(k, 0.5)) + veil;
  // the fog's own milky body: droplets scatter the soft room light and sky light back toward the
  // viewer. Neutral-cool white, scaled by density; fresh fog (small droplets, or breath) is whitest.
  float fresh = 1.0 - smoothstep(0.15, 0.85, A.y);
  // the film is never perfectly even: gentle, very low-frequency thicker / thinner areas
  float thick = 0.84 + 0.32 * (vnoise(css * 0.0035 + 3.7) * 0.65 + vnoise(css * 0.009 + 11.0) * 0.35);
  float milkK = uMilk * k * thick * (0.55 + 0.45 * fresh) * (0.85 + 0.15 * clamp(A.x, 0.0, 1.6));
  vec3 milkCol = vec3(0.30, 0.335, 0.39);
  fogCol = fogCol * (1.0 - 0.35 * milkK) + milkCol * milkK;
  // lamps behind a misted pane: each light spreads into a large, soft, warm halo whose colour
  // survives the milkiness (only the excess over the scene average glows; the rest stays white),
  // and the milk itself is lit a little warmer and brighter near them
  vec3 excess = max(hzL * 0.55 + hzW * 0.45 - gAvg * 1.15, 0.0);
  float exL = dot(excess, vec3(0.2126, 0.7152, 0.0722));
  vec3 glowC = excess / (1.0 + exL / max(uGlowKnee, 1e-3));          // soft-capped: never a hot spot
  vec3 glowW = mix(vec3(dot(glowC, vec3(0.2126, 0.7152, 0.0722))), glowC, 0.8) * vec3(1.0, 0.86, 0.66);
  fogCol += glowW * uGlow * k * thick;

  // snow outside, seen through the fog: blur grows with distance behind the diffuser. On-glass
  // snow (crystals, drifts) is only ~4 mm away: lightly blurred (its mip levels hold only that).
  // Near-window flakes come pre-blurred by distance in uNearF. Far flakes dissolve completely.
  float kk = 0.99 * k;
  vec4 og = textureLod(uCry, uv, 2.4);    // a few css px of blur: a soft fleck with only a hint of shape
  fogCol = fogCol * (1.0 - kk * og.a * 0.85) + kk * og.rgb * 0.85;
  vec4 nf = texture(uNearF, uv);
  fogCol = fogCol * (1.0 - kk * nf.a) + kk * nf.rgb;

  // fringe only: a little scatter along ridge streaks; glass reflection scales with fog
  vec3 rf = reflect(V, nF);
  fogCol = mix(fogCol, fogView, 0.25 * ridgeAmp * max(ridge, 0.0) * (1.0 - k));
  fogCol += interior(rf) * (0.004 + 0.035 * k);
  fogCol += fireMirror(uv, nF.xy * 0.02) * (1.0 - k);
  fogCol += texture(uHazeM, uv).rgb * edgeK * filmP * 0.6;   // a wet stroke edge catches the glow behind it

  // ---- drop shading: a tiny wide-angle lens -> sharper, inverted, minified scene
  vec3 n = normalize(vec3(-grad, 1.0));
  vec2 sUV = vec2(uv.x, 1.0 - uv.y);
  vec2 nn = vec2(n.x, -n.y);
  float wide = 1.0 + 0.9 * (1.0 - n.z);
  vec2 off = nn * uDropSpan * wide * asp;
  // gradients for the mip lookup are taken here, outside the branch, so the drop shading below can
  // be skipped for the (vast majority of) pixels that have no drop on them
  vec2 sCoord = toS(sUV - off);
  vec2 gx = dFdx(sCoord), gy = dFdy(sCoord);
  vec3 col = fogCol;
  if (h0.x > 0.0) {
  // one tap: no chromatic split (it painted saturated orange / blue fringes on every rim)
  vec3 refr = textureGrad(uBokehS, sCoord, gx, gy).rgb;
  // drops sitting in fog pipe in the milky glow around them
  float dR = h0.y / max(h0.x, 1e-3) * 1.8 / uRes.y;
  vec2 dRo = vec2(dR / uAspect, dR) * 1.0;
  float fogAround = 0.25 * (texture(uA, uv + vec2(dRo.x, 0.0)).x + texture(uA, uv - vec2(dRo.x, 0.0)).x
                          + texture(uA, uv + vec2(0.0, dRo.y)).x + texture(uA, uv - vec2(0.0, dRo.y)).x);
  float fa = smoothstep(0.1, 0.7, fogAround);
  const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
  // what the misted glass right around the drop looks like (under the drop itself the fog has been
  // drunk, so fogCol here would be the sharp, warm photo)
  float mkR = uMilk * thick * 0.8 * fa;
  vec3 fogRef = mix(clearView, fogView * (1.0 - 0.35 * mkR) + vec3(0.30, 0.335, 0.39) * mkR + glowW * uGlow * thick * fa + fireFog * 0.8, fa);
  float fogRefL = dot(fogRef, LW);
  // A drop is a tiny wide-angle lens: it averages a big patch of the dark, warm square into its
  // disc. Seen raw that reads as an orange-brown speck (dirt). Real water shows a clean, nearly
  // neutral, crisper image at about the brightness of the misted glass around it.
  float rl = dot(refr, LW);
  refr = mix(refr, vec3(rl) * vec3(0.95, 0.99, 1.04), clamp(0.85 * uDropClear + 0.15, 0.0, 1.0));
  refr *= mix(1.0, clamp((fogRefL * 0.92 + 0.004) / max(rl, 1e-4), 0.5, 2.5), 0.8 * fa);
  float F = 0.02 + 0.98 * pow(1.0 - n.z, 5.0);
  F = min(F, 0.35);
  float edge = 1.0 - smoothstep(0.0, 0.08, hn);   // thin line at the contact edge only
  vec3 dr = reflect(V, n);
  float dl = max(dot(dr, uLamp), 0.0);
  float dSpec = pow(dl, 900.0) * 0.6;
  float dFire = pow(max(dot(dr, uFireDir), 0.0), 400.0);
  vec2 en = n.xy / max(length(n.xy), 1e-4);
  float cres = smoothstep(0.3, 0.06, hn) * smoothstep(0.0, 0.05, hn) * pow(max(dot(en, -uDomDir), 0.0), 3.0);
  // water catches the lights: a pinpoint on the side of the drop facing the brightest glow
  vec2 hs = vec2(0.012 / uAspect, 0.012);
  float lr = dot(texture(uHazeM, uv + vec2(hs.x, 0.0)).rgb - texture(uHazeM, uv - vec2(hs.x, 0.0)).rgb, vec3(0.3, 0.6, 0.1));
  float lu = dot(texture(uHazeM, uv + vec2(0.0, hs.y)).rgb - texture(uHazeM, uv - vec2(0.0, hs.y)).rgb, vec3(0.3, 0.6, 0.1));
  vec2 ldir = vec2(lr, lu);
  float lstr = length(ldir);
  ldir /= max(lstr, 1e-5);
  float glintD = pow(max(dot(en, ldir), 0.0), 12.0) * smoothstep(0.35, 0.08, hn) * smoothstep(0.0, 0.04, hn);
  float glowL = dot(hzM, LW);
  // a small, crisp, white highlight: the bright misted pane / window reflected in the cap
  float wSpec = pow(max(dot(dr, normalize(vec3(-0.30, 0.40, 0.87))), 0.0), 120.0);
  float rpx = h0.y / max(h0.x, 1e-3) / uPx;       // drop radius, css px
  float big = smoothstep(3.0, 9.0, rpx);
  float rimD = 1.0 - smoothstep(0.0, 0.16, hn);
  vec3 refl = vec3(dot(interior(dr), LW)) * vec3(0.9, 0.96, 1.05);
  // full lens (medium / large drops): crisp image, thin neutral darker rim
  vec3 lensCol = refr * (1.0 - F) * (1.0 - 0.45 * edge) * (1.0 - 0.18 * rimD)
               + refl * F * 0.7
               + vec3(0.95, 0.97, 1.0) * (dSpec * 4.0 + wSpec * 2.2 * uDropClear) + uFire * dFire * 1.5
               + vec3(dot(hzW, LW)) * cres * 0.8
               + vec3(glowL) * glintD * min(lstr * 40.0, 1.0) * 2.0;
  // tiny drops: almost the misted glass itself, a faint edge and the highlight
  vec3 tinyCol = fogRef * (1.0 - 0.10 * edge) + vec3(0.30, 0.335, 0.39) * uMilk * rimD * smoothstep(0.0, 0.05, hn) * 0.35
               + uFire * dFire * 0.8
               + vec3(0.95, 0.97, 1.0) * wSpec * 1.6 * uDropClear;
  vec3 dropCol = mix(tinyCol, lensCol, big);
  // no saturated rims, ever: the outer band is pulled to neutral
  float dL = dot(dropCol, LW);
  dropCol = mix(dropCol, vec3(dL), 0.7 * rimD);

  // the drop's dry depletion ring just outside its edge: clear glass there would show a sliver of
  // the sharp photo (orange / black / blue outlines). Draw it as a thin, neutral, slightly darker line.
  float ringK = (1.0 - k) * smoothstep(0.0, 0.08, h0.x) * fa;
  vec3 ringCol = vec3(fogRefL * 0.86) * vec3(0.97, 0.99, 1.02);
  col = mix(mix(fogCol, ringCol, ringK), dropCol, dropMask);
  }
  o = vec4(col, 1.0);
}`;

// ---------------------------------------------------------------- final
export const FINAL_FS = HEADER + COMMON + `
in vec2 vUv;
uniform sampler2D uC;
uniform sampler2D uBloom;
uniform vec2 uRes;
uniform float uBloomStr;
uniform float uExposure;
uniform float uGrain;
uniform float uSeed;
out vec4 o;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec2 uv = vUv;
  vec2 cc = uv - 0.5;
  float asp = uRes.x / uRes.y;
  vec2 ca = cc * dot(cc, cc) * 0.0025;
  vec3 c;
  c.r = texture(uC, uv - ca).r;
  c.g = texture(uC, uv).g;
  c.b = texture(uC, uv + ca).b;
  // bloom with a film-like halation: the glow around bright highlights is slightly warmer/redder
  vec3 bl = texture(uBloom, uv).rgb;
  c += bl * uBloomStr * vec3(1.04, 0.97, 0.9);
  float rr = length(cc * vec2(asp, 1.0)) / (0.5 * sqrt(asp * asp + 1.0));
  c *= (1.0 - 0.5 * smoothstep(0.25, 1.05, rr)) * uExposure;
  // hue-preserving: tonemap the max channel so saturated lights stay coloured, then a little ACES
  float L = max(c.r, max(c.g, c.b));
  float Lt = (L * (2.51 * L + 0.03)) / (L * (2.43 * L + 0.59) + 0.14);
  vec3 hp = c * (Lt / max(L, 1e-5));
  c = clamp(mix(hp, aces(c), 0.3), 0.0, 1.0);
  c = pow(c, vec3(1.0 / 2.2));
  float g = hash1(ivec2(gl_FragCoord.xy), uint(uSeed)) + hash1(ivec2(gl_FragCoord.xy) + 911, uint(uSeed) + 7u) - 1.0;
  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  c += g * uGrain * (0.25 + 3.0 * lum * (1.0 - lum));
  o = vec4(c, 1.0);
}`;

export const DEBUG_FS = HEADER + `
in vec2 vUv;
uniform int uMode;
uniform sampler2D uA;
uniform sampler2D uB;
uniform sampler2D uC;
uniform sampler2D uH;
uniform sampler2D uL;
uniform sampler2D uS;
uniform sampler2D uHz;
out vec4 o;
void main() {
  vec2 uv = vUv;
  vec3 c = vec3(0.0);
  bool hdr = false;
  if (uMode == 1) c = vec3(texture(uA, uv).x * 0.8);
  else if (uMode == 2) c = vec3(texture(uA, uv).y);
  else if (uMode == 3) c = vec3(0.4, 0.7, 1.0) * texture(uA, uv).z * 1.5;
  else if (uMode == 4) c = vec3(texture(uA, uv).w, texture(uC, uv).x, 0.0);
  else if (uMode == 5) { vec2 h = texture(uH, uv).xy; c = vec3(clamp(h.x - 0.5, 0.0, 2.0) * 0.5, h.y / (h.x + 1e-3) / 40.0, 0.0); }
  else if (uMode == 6) { vec4 b = texture(uB, uv); c = vec3(fract(b.x / 6.0) * b.y, b.y * 0.5, b.z); }
  else if (uMode == 7) { c = texture(uL, uv).rgb; hdr = true; }
  else if (uMode == 8) { c = texture(uS, uv).rgb; hdr = true; }
  else { c = texture(uHz, uv).rgb; hdr = true; }
  if (hdr) c = pow(c / (1.0 + c), vec3(1.0 / 2.2));
  o = vec4(c, 1.0);
}`;
