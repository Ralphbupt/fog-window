// Your window, kept: what you drew, the fog and the oily traces are saved in this browser (IndexedDB,
// never uploaded) and come back on your next visit. The state maps are packed to 16 bits per channel
// (each channel scaled to its own range) and gzipped; a phone's pane is a few hundred KB.
import { kv } from './photo.js';

const KEY = 'pane';
// channels worth keeping: A = fog, droplet size, film water, residue; B = streak dir, streak, rim
// beads, humidity; C.x = fog on residue
const CH = [[0, 0], [0, 1], [0, 2], [0, 3], [1, 0], [1, 1], [1, 2], [1, 3], [2, 0]];

async function gz(buf, how) {
  if (typeof CompressionStream === 'undefined') return null;
  const S = how === 'c' ? new CompressionStream('gzip') : new DecompressionStream('gzip');
  return new Response(new Blob([buf]).stream().pipeThrough(S)).arrayBuffer();
}

export async function save(st, meta) {
  if (!sane(st.data[1], 3)) return false;
  const n = st.w * st.h, q = new Uint16Array(n * CH.length), lo = [], hi = [];
  CH.forEach(([m, c], k) => {
    const a = st.data[m];
    let mn = Infinity, mx = -Infinity;
    for (let i = c; i < a.length; i += 4) { const v = a[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    if (!(mx > mn)) mx = mn + 1e-6;
    lo.push(mn); hi.push(mx);
    const sc = 65535 / (mx - mn), o = k * n;
    for (let i = 0; i < n; i++) q[o + i] = Math.round((a[i * 4 + c] - mn) * sc);
  });
  const z = await gz(q.buffer, 'c');
  return kv.set(KEY, Object.assign({ v: 1, w: st.w, h: st.h, lo, hi, gz: !!z, buf: z || q.buffer, at: Date.now() }, meta));
}

export async function load() {
  const p = await kv.get(KEY);
  if (!p || p.v !== 1) return null;
  try {
    const q = new Uint16Array(p.gz ? await gz(p.buf, 'd') : p.buf);
    const n = p.w * p.h;
    if (q.length !== n * CH.length) return null;
    const data = [new Float32Array(n * 4), new Float32Array(n * 4), new Float32Array(n * 4)];
    CH.forEach(([m, c], k) => {
      const a = data[m], mn = p.lo[k], sc = (p.hi[k] - mn) / 65535, o = k * n;
      for (let i = 0; i < n; i++) a[i * 4 + c] = mn + q[o + i] * sc;
    });
    if (!sane(data[1], 3)) return null;
    return Object.assign({}, p, { data });
  } catch (_) { return null; }
}

// a real pane has humidity everywhere (0.42..1): a read-back that failed comes back as zeros or junk
function sane(a, c) {
  let sum = 0, n = 0;
  for (let i = c; i < a.length; i += 4 * 97) { const v = a[i]; if (!(v >= 0 && v < 4)) return false; sum += v; n++; }
  return n > 0 && sum / n > 0.25;
}

export const forget = () => kv.del(KEY);
