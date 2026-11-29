// Your own view: a photo picked by the visitor becomes the world outside the window.
// Everything happens in this browser; the image is never sent anywhere. It is analysed the way
// bake/photo.py analyses the default photo (light boost, coarse depth, sky, street lamps), only
// with generic rules, and kept in IndexedDB so it is still there next time.

const AUX_LONG = 960;

// Decode, respect the camera's orientation, and scale to a texture-friendly size.
export async function decode(blob, maxLong) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const s = Math.min(1, maxLong / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return c;
}

// separable box blur, applied three times (close to a gaussian of the given radius). Both passes
// walk the image row by row (the vertical one keeps a running sum per column), with no function
// calls in the inner loops: ~10x faster than the straightforward version.
function blur(a, W, H, r) {
  r = Math.max(1, Math.round(r / 1.7));
  const inv = 1 / (2 * r + 1), W1 = W - 1, H1 = H - 1;
  // works on a copy: the input is still needed afterwards
  let src = new Float32Array(a), dst = new Float32Array(a.length);
  const col = new Float32Array(W);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < H; y++) {
      const o = y * W;
      let acc = 0;
      for (let x = -r; x <= r; x++) acc += src[o + (x < 0 ? 0 : x > W1 ? W1 : x)];
      for (let x = 0; x < W; x++) {
        dst[o + x] = acc * inv;
        const xa = x + r + 1, xs = x - r;
        acc += src[o + (xa > W1 ? W1 : xa)] - src[o + (xs < 0 ? 0 : xs)];
      }
    }
    let t = src; src = dst; dst = t;
    col.fill(0);
    for (let y = -r; y <= r; y++) {
      const o = (y < 0 ? 0 : y > H1 ? H1 : y) * W;
      for (let x = 0; x < W; x++) col[x] += src[o + x];
    }
    for (let y = 0; y < H; y++) {
      const o = y * W, ya = y + r + 1, ys = y - r;
      const oa = (ya > H1 ? H1 : ya) * W, os = (ys < 0 ? 0 : ys) * W;
      for (let x = 0; x < W; x++) {
        dst[o + x] = col[x] * inv;
        col[x] += src[oa + x] - src[os + x];
      }
    }
    t = src; src = dst; dst = t;
  }
  return src;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

// The aux map (R light boost, G depth 0 near .. 1 far, B sky) and the lamps, from the photo.
export function analyse(photo) {
  const s = AUX_LONG / Math.max(photo.width, photo.height);
  const W = Math.round(photo.width * s), H = Math.round(photo.height * s), N = W * H;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x2 = c.getContext('2d', { willReadFrequently: true });
  x2.drawImage(photo, 0, 0, W, H);
  const px = x2.getImageData(0, 0, W, H).data;
  const R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N), MX = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    R[i] = px[i * 4] / 255; G[i] = px[i * 4 + 1] / 255; B[i] = px[i * 4 + 2] / 255;
    MX[i] = Math.max(R[i], G[i], B[i]);
  }

  // sky: smooth, blue or pale, connected to the top edge, in the upper part of the picture
  const cand = new Uint8Array(N);
  for (let y = 1; y < H - 1; y++) {
    if (y > H * 0.7) break;
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const mn = Math.min(R[i], G[i], B[i]);
      const sat = (MX[i] - mn) / Math.max(MX[i], 1e-3);
      const grad = Math.abs(MX[i + 1] - MX[i - 1]) + Math.abs(MX[i + W] - MX[i - W]);
      const blue = B[i] > R[i] + 0.06 && B[i] >= G[i] - 0.02;
      const pale = MX[i] > 0.55 && sat < 0.2;
      cand[i] = (blue || pale) && grad < 0.06 ? 1 : 0;
    }
  }
  for (let x = 1; x < W - 1; x++) cand[x] = cand[W + x];
  const skyM = new Float32Array(N);
  // flood fill from the top edge (each pixel enters the stack at most once)
  const stack = new Int32Array(N);
  let sp = 0;
  for (let x = 0; x < W; x++) if (cand[x]) { skyM[x] = 1; stack[sp++] = x; }
  while (sp) {
    const i = stack[--sp], x = i % W;
    if (x > 0 && !skyM[i - 1] && cand[i - 1]) { skyM[i - 1] = 1; stack[sp++] = i - 1; }
    if (x < W - 1 && !skyM[i + 1] && cand[i + 1]) { skyM[i + 1] = 1; stack[sp++] = i + 1; }
    if (i >= W && !skyM[i - W] && cand[i - W]) { skyM[i - W] = 1; stack[sp++] = i - W; }
    if (i + W < N && !skyM[i + W] && cand[i + W]) { skyM[i + W] = 1; stack[sp++] = i + W; }
  }
  const sky = blur(skyM, W, H, 2);

  // depth: the bottom of a picture is usually near, the top far, the sky farthest; very smooth,
  // so the parallax stretches and never tears
  let depth = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    const d = 0.12 + 0.6 * clamp01((1 - y / H - 0.05) / 0.6);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      depth[i] = d * (1 - sky[i]) + sky[i];
    }
  }
  depth = blur(depth, W, H, 14);

  // light: lamps, lit windows, signs. Bright and warm, or clipped, and small; big bright areas
  // (daylight snow, a white wall, an overcast sky) are surfaces, not lights
  const clip = new Float32Array(N), warmB = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    clip[i] = clamp01((MX[i] - 0.93) / 0.06);
    warmB[i] = clamp01((MX[i] - 0.8) / 0.17) * clamp01((R[i] - B[i] - 0.25) / 0.3);
  }
  const clipArea = blur(clip, W, H, 18), warmArea = blur(warmB, W, H, 18);
  let boost = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const smallC = 1 - clamp01((clipArea[i] - 0.3) / 0.35);
    const smallW = 1 - clamp01((warmArea[i] - 0.45) / 0.35);
    boost[i] = Math.max(warmB[i] * smallW, clip[i] * smallC) * (1 - sky[i]);
  }
  const bb = blur(boost, W, H, 1.5);
  for (let i = 0; i < N; i++) boost[i] = Math.max(boost[i], bb[i] * 0.9);

  // street lamps: compact clipped warm-white highlights
  const core = new Uint8Array(N);
  for (let i = 0; i < N; i++) core[i] = MX[i] > 0.97 && R[i] > 0.9 && sky[i] < 0.5 && clipArea[i] < 0.3 ? 1 : 0;
  const lamps = [];
  const seen = new Uint8Array(N);
  for (let i0 = 0; i0 < N; i0++) {
    if (!core[i0] || seen[i0]) continue;
    let n = 0, sx = 0, sy = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
    const st = [i0];
    seen[i0] = 1;
    while (st.length) {
      const i = st.pop(), x = i % W, y = (i / W) | 0;
      n++; sx += x; sy += y;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (core[j] && !seen[j]) { seen[j] = 1; st.push(j); }
      }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (n < 3 || w > 40 || h > 30) continue;           // big bright patches are windows, not lamps
    lamps.push({ x: sx / n / W, y: sy / n / H, r: Math.max(w, h) / 2 / H, area: n });
  }
  lamps.sort((a, b) => b.area - a.area);
  // each lamp gets a cone of lit snow under it, so be strict: big enough to be a lamp head, not a
  // lit window pane far away; one per cluster (a row of fairy lights is not a row of lamps); few
  const aspect = W / H, kept = [];
  for (const l of lamps) {
    if (l.r < 0.009) continue;
    if (kept.some((k) => Math.hypot((k.x - l.x) * aspect, k.y - l.y) < 0.08)) continue;
    kept.push(l);
    if (kept.length >= 4) break;
  }
  lamps.length = 0;
  lamps.push(...kept);

  // what to keep in frame when the screen crops the photo: where its lights are, pulled towards
  // the middle (a single bright corner should not decide the framing)
  let fw = 0, fx = 0, fy = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const b = boost[y * W + x];
    fw += b; fx += b * x; fy += b * y;
  }
  const focus = fw > N * 0.002 ? [0.5 + 0.6 * (fx / fw / W - 0.5), 0.5 + 0.6 * (fy / fw / H - 0.5)] : [0.5, 0.5];

  const aux = x2.createImageData(W, H);
  const d = aux.data;
  for (let i = 0; i < N; i++) {
    d[i * 4] = boost[i] * 255 + 0.5;
    d[i * 4 + 1] = depth[i] * 255 + 0.5;
    d[i * 4 + 2] = sky[i] * 255 + 0.5;
    d[i * 4 + 3] = 255;
  }
  x2.putImageData(aux, 0, 0);
  return {
    aux: c,
    meta: { custom: true, width: photo.width, height: photo.height, lamps: lamps.slice(0, 12), focus },
  };
}

// ---- keep the chosen photo for next time (IndexedDB; silently nothing if unavailable)
const DB = 'fog-window', STORE = 'photo';
function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode);
    const q = fn(t.objectStore(STORE));
    t.oncomplete = () => { res(q && q.result); d.close(); };
    t.onerror = () => { rej(t.error); d.close(); };
  });
}
export const saved = {
  async get() { try { return await tx('readonly', (s) => s.get('custom')); } catch (_) { return null; } },
  async set(blob) { try { await tx('readwrite', (s) => s.put(blob, 'custom')); } catch (_) { /* private mode */ } },
  async clear() { try { await tx('readwrite', (s) => s.delete('custom')); } catch (_) { /* nothing kept */ } },
};

// the same store also keeps your window as you left it (src/pane.js)
export const kv = {
  async get(k) { try { return await tx('readonly', (s) => s.get(k)); } catch (_) { return null; } },
  async set(k, v) { try { await tx('readwrite', (s) => s.put(v, k)); return true; } catch (_) { return false; } },
  async del(k) { try { await tx('readwrite', (s) => s.delete(k)); } catch (_) { /* nothing kept */ } },
};
