// Sums up the visit counts fog-api keeps (hits/<day>.jsonl): per day, how many visits and visitors,
// how many of them drew, for how long, and which buttons were used.
//   node hits.mjs [days=7] [data dir=$FOG_DATA or /home/work/fog-data]
// From the laptop: ./server/hits.sh [days]
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const DAYS = Number(process.argv[2]) || 7;
const DIR = join(process.argv[3] || process.env.FOG_DATA || '/home/work/fog-data', 'hits');

const files = (await readdir(DIR).catch(() => [])).filter((f) => f.endsWith('.jsonl')).sort().slice(-DAYS);
if (!files.length) { console.log('no visits recorded yet'); process.exit(0); }

const med = (a) => { if (!a.length) return 0; a = [...a].sort((x, y) => x - y); return a[a.length >> 1]; };
const fmt = (s) => (s >= 60 ? `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, '0')}s` : `${Math.round(s)}s`);
const all = [];
console.log('day         page  visits  people  drew  people-drew  med-open  med-draw  strokes  touch');
for (const f of files) {
  // a visit sends a record each time it is hidden; the last one holds its totals
  const last = new Map();
  for (const line of (await readFile(join(DIR, f), 'utf8')).split('\n')) {
    if (!line) continue;
    try { const r = JSON.parse(line); last.set(r.p + r.v, r); } catch (_) { /* skip */ }
  }
  const day = f.slice(0, 10);
  for (const p of ['fog', 'fire']) {
    const vs = [...last.values()].filter((r) => r.p === p);
    if (!vs.length) continue;
    all.push(...vs.map((r) => Object.assign({ day }, r)));
    const drew = vs.filter((r) => r.strokes > 0);
    console.log([
      day, p.padEnd(4), String(vs.length).padStart(6), String(new Set(vs.map((r) => r.who)).size).padStart(7),
      String(drew.length).padStart(5), String(new Set(drew.map((r) => r.who)).size).padStart(12),
      fmt(med(vs.map((r) => r.t))).padStart(9), fmt(med(drew.map((r) => r.drawMs / 1000))).padStart(9),
      String(vs.reduce((s, r) => s + r.strokes, 0)).padStart(8), String(vs.filter((r) => r.touch).length).padStart(6),
    ].join('  '));
  }
}

const tally = (key) => {
  const c = new Map();
  for (const r of all) for (const [k, n] of key(r)) c.set(k, (c.get(k) || 0) + n);
  return [...c].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, n]) => `${k} ${n}`).join(', ') || '-';
};
console.log('\nbuttons (visits that pressed):', tally((r) => Object.keys(r.b || {}).map((k) => [`${r.p}:${k}`, 1])));
console.log('from:', tally((r) => [[r.ref || '(direct)', 1]]));
console.log('countries:', tally((r) => [[r.cc || '?', 1]]));
console.log('languages:', tally((r) => [[r.lang || '?', 1]]));
