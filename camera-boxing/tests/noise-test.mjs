// Run: node tests/noise-test.mjs
// Noisy, realistic simulated camera data: jitter, body sway, boxer bounce, dim-light dropouts,
// slow phones (15 fps) and slower punchers. Reports detection rate, false punches and delay.
import { GestureReader } from '../gesture.js';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

function rng(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
function gauss(r) { return Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(2 * Math.PI * r()); }

// Script: list of [start, kind, side, duration]
function makeScript(slow) {
  const ev = []; let t = 4; // 4 s idle first
  for (let i = 0; i < 8; i++) { ev.push([t, 'punch', i % 2 ? 'R' : 'L', slow ? 0.32 : 0.18]); t += slow ? 1.0 : 0.75; }
  t += 2; // idle with bounce
  for (const side of [-1, 1, -1, 1]) { ev.push([t, 'lean', side, 0.9]); t += 1.8; }
  for (let i = 0; i < 3; i++) { ev.push([t, 'block', 0, 1.0]); t += 2; }
  t += 1;
  for (let i = 0; i < 6; i++) { ev.push([t, 'punch', i % 2 ? 'L' : 'R', slow ? 0.32 : 0.18]); t += slow ? 0.9 : 0.6; }
  return { ev, end: t + 3 };
}

function frameAt(t, script, r, o) {
  // base pose in raw camera coords (person's left on image right)
  let dx = Math.sin(t * 1.9) * 0.008 + Math.sin(t * 0.37) * 0.01; // sway
  const bounce = o.bounce ? Math.sin(t * 2 * Math.PI * 1.8) * 0.02 : 0;
  let lw = { x: 0.55, y: 0.5 + bounce, z: -0.12 }, rwr = { x: 0.45, y: 0.5 - bounce, z: -0.12 };
  let active = null;
  for (const e of script.ev) if (t >= e[0] && t < e[0] + e[3] + (e[1] === 'punch' ? e[3] * 1.2 : 0)) active = e;
  if (active) {
    const [st, kind, side, dur] = active, p = t - st;
    if (kind === 'punch') {
      const k = p < dur ? p / dur : Math.max(0, 1 - (p - dur) / (dur * 1.2)); // out then back
      const w = side === 'L' ? lw : rwr, toward = side === 'L' ? -1 : 1;
      w.x += toward * 0.03 * k; w.y -= 0.06 * k; w.z -= (o.short ? 0.25 : 0.4) * k;
    } else if (kind === 'lean') {
      const k = Math.min(1, p / 0.2) * (p > 0.7 ? Math.max(0, 1 - (p - 0.7) / 0.2) : 1);
      dx += -side * (o.smallLean ? 0.06 : 0.09) * k; // side -1 = lean to screen-left = raw x up
    } else if (kind === 'block') {
      const k = Math.min(1, p / 0.25) * (p > 0.8 ? Math.max(0, 1 - (p - 0.8) / 0.2) : 1);
      lw.y -= 0.2 * k; rwr.y -= 0.2 * k; lw.x -= 0.02 * k; rwr.x += 0.02 * k;
    }
  }
  const n = o.noise, nz = o.noiseZ;
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.95, z: 0, visibility: 0.05 }));
  const put = (i, x, y, v) => { lm[i] = { x: x + dx + gauss(r) * n, y: y + gauss(r) * n, z: 0, visibility: v }; };
  const hv = () => (o.dim && r() < 0.12 ? 0.1 + r() * 0.15 : 0.6 + r() * 0.35); // dim light: wrists drop out sometimes
  put(0, 0.5, 0.3, 0.95); put(11, 0.58, 0.45, 0.95); put(12, 0.42, 0.45, 0.95);
  put(13, 0.62, 0.6, 0.85); put(14, 0.38, 0.6, 0.85);
  put(15, lw.x, lw.y, hv()); put(16, rwr.x, rwr.y, hv());
  const w = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0 }));
  const wz = () => gauss(r) * nz;
  w[11] = { x: 0.18, y: -0.45, z: wz() }; w[12] = { x: -0.18, y: -0.45, z: wz() };
  w[13] = { x: 0.25, y: -0.2, z: -0.05 + wz() }; w[14] = { x: -0.25, y: -0.2, z: -0.05 + wz() };
  const ext = (z, sx) => ({ x: sx * (z < -0.35 ? 0.5 : 0.62), y: z < -0.35 ? -0.42 : -0.35, z: z + wz() });
  w[15] = ext(lw.z, 1); w[16] = ext(rwr.z, -1);
  return { lm, w };
}

function run(o, reader) {
  const r = rng(o.seed || 11), script = makeScript(o.slow), g = reader || new GestureReader(o.opts);
  const fps = o.fps, res = { punches: [], dodges: [], blocks: [] };
  let prevD = 0, prevB = false;
  for (let i = 0; i * (1 / fps) < script.end; i++) {
    const t = i / fps, f = frameAt(t, script, r, o);
    const out = g.update(f.lm, f.w, t + (o.jitterT ? (r() - 0.5) * 0.01 : 0), 4 / 3);
    if (out.punchL) res.punches.push([t, 'L']); if (out.punchR) res.punches.push([t, 'R']);
    if (out.dodge && out.dodge !== prevD) res.dodges.push([t, out.dodge]); prevD = out.dodge;
    if (out.block && !prevB) res.blocks.push(t); prevB = out.block;
  }
  // score against the script
  const P = script.ev.filter((e) => e[1] === 'punch');
  let hit = 0, delays = [], used = new Set();
  for (const e of P) {
    const m = res.punches.findIndex((p, j) => !used.has(j) && p[1] === e[2] && p[0] >= e[0] - 0.02 && p[0] <= e[0] + e[3] * 2 + 0.1);
    if (m >= 0) { used.add(m); hit++; delays.push(res.punches[m][0] - (e[0] + e[3])); }
  }
  const falseP = res.punches.length - used.size;
  const leans = script.ev.filter((e) => e[1] === 'lean');
  const leanHit = leans.filter((e) => res.dodges.some(([t, d]) => d === e[2] && t >= e[0] && t <= e[0] + e[3])).length;
  const wrongLean = res.dodges.filter(([t, d]) => !leans.some((e) => d === e[2] && t >= e[0] && t <= e[0] + e[3] + 0.3)).length;
  const blocks = script.ev.filter((e) => e[1] === 'block');
  const blockHit = blocks.filter((e) => res.blocks.some((t) => t >= e[0] && t <= e[0] + e[3])).length;
  const md = delays.length ? delays.sort((a, b) => a - b)[Math.floor(delays.length / 2)] : NaN;
  return { hit, total: P.length, falseP, leanHit, leans: leans.length, wrongLean, blockHit, blocks: blocks.length, delayMs: Math.round(md * 1000), g };
}
const show = (name, s) => console.log(`  ${name}: punches ${s.hit}/${s.total}, false ${s.falseP}, delay ${s.delayMs} ms after full reach, dodges ${s.leanHit}/${s.leans} (wrong ${s.wrongLean}), blocks ${s.blockHit}/${s.blocks}`);

const cases = [
  ['good light 30 fps', { fps: 30, noise: 0.004, noiseZ: 0.02 }],
  ['indoor 24 fps + boxer bounce', { fps: 24, noise: 0.007, noiseZ: 0.04, bounce: true, jitterT: true }],
  ['dim light 20 fps, hands drop out', { fps: 20, noise: 0.012, noiseZ: 0.07, dim: true, bounce: true, jitterT: true }],
  ['slow phone 15 fps', { fps: 15, noise: 0.007, noiseZ: 0.04, jitterT: true }],
];
for (const [name, o] of cases) {
  const s = run(o);
  show(name, s);
  ok(s.hit >= s.total - 1, `${name}: catches nearly every punch`);
  ok(s.falseP <= 1, `${name}: at most 1 false punch`);
  ok(s.leanHit === s.leans && s.wrongLean === 0, `${name}: every dodge, none wrong`);
  ok(s.blockHit === s.blocks, `${name}: every block`);
  ok(s.delayMs <= 1000 / o.fps + 40, `${name}: punch noticed by the time the arm is out, +1 frame (${s.delayMs} ms after full reach)`);
}

// Slower, shorter punches and smaller leans: defaults vs after the tracking test
const weak = { fps: 24, noise: 0.007, noiseZ: 0.04, slow: true, short: true, smallLean: true, jitterT: true };
const before = run(weak); show('slow puncher, default settings', before);
const g = new GestureReader(); g.startLearning();
run({ ...weak, seed: 5 }, g); // the tracking test: same person, other take
const cal = g.finishLearning();
console.log('  calibrated:', JSON.stringify(cal, (k, v) => typeof v === 'number' ? +v.toFixed(2) : v));
const after = run({ ...weak, seed: 7 }, (() => { const h = new GestureReader(); Object.assign(h.o, g.o); return h; })());
show('slow puncher, after tracking test', after);
ok(after.hit >= before.hit && after.hit >= after.total - 2, 'tracking test helps a slow puncher');
ok(after.falseP <= 1, 'calibration does not add false punches');
ok(after.leanHit >= before.leanHit, 'calibration keeps or improves small leans');

// Standing still with jitter for 60 s: no actions
{
  const r = rng(3), g2 = new GestureReader(); let fp = 0, fd = 0;
  const still = { ev: [], end: 60 };
  for (let i = 0; i < 60 * 24; i++) { const f = frameAt(i / 24, still, r, { noise: 0.012, noiseZ: 0.07, dim: true, bounce: true }); const o = g2.update(f.lm, f.w, i / 24); fp += o.punchL + o.punchR; fd += o.dodge !== 0 ? 1 : 0; }
  ok(fp === 0 && fd === 0, `60 s bouncing in dim light: ${fp} false punches, ${fd} false dodge frames`);
}
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
