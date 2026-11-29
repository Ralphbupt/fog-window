// Your window, kept: what you drew, the fog and the oily traces are saved in this browser (IndexedDB,
// never uploaded) and come back on your next visit. The state maps are packed to 16 bits per channel
// (each channel scaled to its own range) and gzipped, in a worker; a phone's pane is about 1-2 MB.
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

// one channel of a state map into 16 bits, scaled to its own range (tight loops: this runs while
// the page is live)
function pack(a, c, q, o, n, lo, hi) {
  let mn = Infinity, mx = -Infinity;
  for (let i = 0, j = c; i < n; i++, j += 4) { const v = a[j]; if (v < mn) mn = v; if (v > mx) mx = v; }
  if (!(mx > mn)) mx = mn + 1e-6;
  lo.push(mn); hi.push(mx);
  const sc = 65535 / (mx - mn);
  for (let i = 0, j = c; i < n; i++, j += 4) q[o + i] = (a[j] - mn) * sc + 0.5;
}

function packAll(data, n) {
  const q = new Uint16Array(n * CH.length), lo = [], hi = [];
  for (let k = 0; k < CH.length; k++) pack(data[CH[k][0]], CH[k][1], q, k * n, n, lo, hi);
  return { q, lo, hi };
}

// Packing and gzip run in a worker: compressing a few MB takes tens of ms, which would show as a
// hitch in the snow. (Same code inline if a worker cannot be made.)
let worker;
function packer() {
  if (worker !== undefined) return worker;
  try {
    const src = `const CH = ${JSON.stringify(CH)};\n${pack}\n${packAll}\n${gz}\n`
      + 'onmessage = async (e) => { const { q, lo, hi } = packAll(e.data.data, e.data.n);'
      + ' const z = await gz(q.buffer, "c"); const buf = z || q.buffer;'
      + ' postMessage({ buf, gz: !!z, lo, hi }, [buf]); };';
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  } catch (_) { worker = null; }
  return worker;
}
function packOff(data, n) {
  const w = packer();
  if (!w) {
    const { q, lo, hi } = packAll(data, n);
    return gz(q.buffer, 'c').then((z) => ({ buf: z || q.buffer, gz: !!z, lo, hi }));
  }
  return new Promise((res, rej) => {
    w.onmessage = (e) => res(e.data);
    w.onerror = (e) => { worker = null; rej(e); };
    w.postMessage({ data, n }, data.map((a) => a.buffer));
  });
}

// saves to this browser; resolves to the kept record (what src/account.js sends to the cloud), or null
export async function save(st, meta) {
  if (!sane(st.data[1], 3)) return null;
  const p = await packOff(st.data, st.w * st.h);
  const rec = Object.assign({ v: 1, w: st.w, h: st.h, lo: p.lo, hi: p.hi, gz: p.gz, buf: p.buf, at: Date.now() }, meta);
  return (await kv.set(KEY, rec)) ? rec : null;
}

// the kept record as it is stored (packed), and unpacked into state maps ready for the GPU
export async function raw() {
  const p = await kv.get(KEY);
  return p && p.v === 1 ? p : null;
}
export const keep = (rec) => kv.set(KEY, rec);
export async function unpack(p) {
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
export async function load() {
  const p = await raw();
  return p ? unpack(p) : null;
}

// one record as bytes for the cloud: 4 bytes of length, the fields as JSON, then the packed maps
export function encode(rec) {
  const meta = Object.assign({}, rec, { buf: undefined, drops: Array.from(rec.drops || []) });
  const j = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + j.length + rec.buf.byteLength);
  new DataView(out.buffer).setUint32(0, j.length, true);
  out.set(j, 4);
  out.set(new Uint8Array(rec.buf), 4 + j.length);
  return out;
}
export function decode(ab) {
  const n = new DataView(ab).getUint32(0, true);
  const rec = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 4, n)));
  rec.buf = ab.slice(4 + n);
  rec.drops = new Float32Array(rec.drops || []);
  return rec.v === 1 && rec.w > 0 && rec.h > 0 ? rec : null;
}

// a real pane has humidity everywhere (0.42..1): a read-back that failed comes back as zeros or junk
function sane(a, c) {
  let sum = 0, n = 0;
  for (let i = c; i < a.length; i += 4 * 97) { const v = a[i]; if (!(v >= 0 && v < 4)) return false; sum += v; n++; }
  return n > 0 && sum / n > 0.25;
}

export const forget = () => kv.del(KEY);
