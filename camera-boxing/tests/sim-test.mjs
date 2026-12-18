// Run: node tests/sim-test.mjs   (simulated poses and fights, no camera needed)
import { GestureReader } from '../gesture.js';
import { Fight, ATTACKS, makeRng } from '../engine.js';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- synthetic pose (raw camera coords, not mirrored). Person's LEFT side shows on the image RIGHT.
function pose({ dx = 0, lw = {}, rw = {}, handsUp = false }) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.9, z: 0, visibility: 0.1 }));
  const wl = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0 }));
  const set = (i, x, y, v = 0.99) => { lm[i] = { x: x + dx, y, z: 0, visibility: v }; };
  set(0, 0.5, 0.30); set(11, 0.58, 0.45); set(12, 0.42, 0.45);
  set(13, 0.62, 0.60); set(14, 0.38, 0.60);
  const gy = handsUp ? 0.30 : 0.50;
  set(15, 0.55 + (lw.x || 0), gy + (lw.y || 0)); set(16, 0.45 + (rw.x || 0), gy + (rw.y || 0));
  // world (metres): shoulders z 0; guard wrists a bit forward and bent
  wl[11] = { x: 0.18, y: -0.45, z: 0 }; wl[12] = { x: -0.18, y: -0.45, z: 0 };
  wl[13] = { x: 0.25, y: -0.2, z: -0.05 }; wl[14] = { x: -0.25, y: -0.2, z: -0.05 };
  const wz = (o) => -0.12 - (o.fwd || 0);
  const wristW = (sx, o) => o.fwd > 0.3 ? { x: sx * 0.4, y: -0.45, z: wz(o) } : { x: sx * 0.6, y: -0.35, z: wz(o) };
  wl[15] = wristW(0.18 / 0.18 * 0.18, lw); wl[16] = wristW(-0.18, rw);
  return { lm, wl };
}
function run(frames, opts) {
  const g = new GestureReader(opts); const out = [];
  frames.forEach((f, i) => { const p = pose(f); out.push(g.update(p.lm, p.wl, i / 30, 4 / 3)); });
  return out;
}
const still = Array.from({ length: 90 }, () => ({}));
let o = run(still);
ok(o.every((x) => !x.punchL && !x.punchR && x.dodge === 0 && !x.block), 'standing still: no actions');

// left punch toward camera: wrist forward 0.45 m in ~4 frames, then back
const punchSeq = (hand) => {
  const f = [...still.slice(0, 30)];
  const fwds = [0.1, 0.25, 0.4, 0.45, 0.45, 0.3, 0.15, 0, 0, 0];
  for (const v of fwds) f.push(hand === 'L' ? { lw: { fwd: v } } : { rw: { fwd: v } });
  return f.concat(still.slice(0, 30));
};
o = run(punchSeq('L'));
ok(o.filter((x) => x.punchL).length === 1 && o.every((x) => !x.punchR), 'left forward punch = exactly 1 left punch');
o = run(punchSeq('R'));
ok(o.filter((x) => x.punchR).length === 1 && o.every((x) => !x.punchL), 'right forward punch = exactly 1 right punch');

// two quick left punches
o = run([...punchSeq('L'), ...punchSeq('L').slice(30)]);
ok(o.filter((x) => x.punchL).length === 2, 'two left punches counted separately');

// 2D-only hook (no depth data): left wrist swings about one shoulder width toward the centre
const flat = [...still.slice(0, 30)];
for (const v of [0.05, 0.12, 0.18, 0.18, 0.1, 0.04, 0]) flat.push({ lw: { x: -v, y: -v * 0.5 } });
o = run(flat.concat(still.slice(0, 20)));
ok(o.filter((x) => x.punchL).length === 1, 'fast 2D punch with no depth signal still counts');

// lean to the player's left: raw image x increases -> screen left -> dodge -1
const lean = (sign) => {
  const f = [...still.slice(0, 60)];
  for (let i = 1; i <= 6; i++) f.push({ dx: sign * 0.015 * i });
  for (let i = 0; i < 12; i++) f.push({ dx: sign * 0.09 });
  for (let i = 5; i >= 0; i--) f.push({ dx: sign * 0.015 * i });
  return f.concat(still.slice(0, 30));
};
o = run(lean(+1));
ok(o.some((x) => x.dodge === -1) && o.every((x) => x.dodge !== 1), 'lean to own left = dodge left');
ok(o.at(-1).dodge === 0, 'dodge ends after standing straight again');
ok(o.every((x) => !x.punchL && !x.punchR), 'leaning does not fire punches');
o = run(lean(-1));
ok(o.some((x) => x.dodge === 1), 'lean to own right = dodge right');

// raise both hands: block, and no punch from raising
const up = [...still.slice(0, 30)];
for (let i = 1; i <= 5; i++) up.push({ lw: { y: -0.04 * i }, rw: { y: -0.04 * i } });
for (let i = 0; i < 30; i++) up.push({ handsUp: true });
o = run(up);
ok(o.at(-1).block === true, 'both hands up by face = block');
ok(o.every((x) => !x.punchL && !x.punchR), 'raising hands slowly does not punch');

// person leaves frame
{ const g = new GestureReader(); const r = g.update(null, null, 0); ok(!r.present && !r.punchL, 'no person = no actions'); }

// ---- engine
function sim(policy, seed) {
  const f = new Fight(makeRng(seed)); f.start();
  let t = 0, punchClock = 0;
  while (f.phase !== 'over' && t < 400) {
    const E = f.enemy; const inp = { punchL: false, punchR: false, dodge: 0, block: false };
    policy(f, inp, t, () => { punchClock += 1 / 60; if (punchClock > 0.35) { punchClock = 0; return true; } return false; });
    f.update(1 / 60, inp); t += 1 / 60;
  }
  return f;
}
const smart = (f, inp, t, tick) => {
  const E = f.enemy;
  if (E.state === 'windup' || E.state === 'strike') { const A = ATTACKS[E.attack]; if (A.safe.length === 2 && E.attack === 'straight') inp.block = true; else inp.dodge = A.safe[0]; }
  else if (tick()) { inp.punchL = t % 0.7 < 0.35; inp.punchR = !inp.punchL; }
};
const idle = () => {};
const button = (f, inp, t, tick) => { if (tick()) inp.punchL = true; };
let wins = 0; for (let s = 1; s <= 20; s++) if (sim(smart, s).result === 'win') wins++;
ok(wins === 20, `perfect player wins every fight (${wins}/20)`);
const lazy = sim(idle, 3); ok(lazy.result === 'lose', `doing nothing loses (${lazy.how})`);
let bw = 0, how = {}; for (let s = 1; s <= 20; s++) { const r = sim(button, s); if (r.result === 'win') bw++; how[r.how] = (how[r.how] || 0) + 1; }
console.log(`  button-masher with no defence: ${bw}/20 wins`, how);
ok(bw < 20, 'punching without defending does not always win');
// rounds progress
{ const f = new Fight(makeRng(5)); f.start(); const seen = new Set(); let t = 0;
  while (f.phase !== 'over' && t < 300) { f.update(1 / 60, { dodge: 0, block: true }); seen.add(f.round); t += 1 / 60; }
  ok(seen.has(3) || f.how === 'KO', `rounds advance (saw ${[...seen]}, ended ${f.result} by ${f.how})`); }
// dodging the wrong way gets hit
{ const f = new Fight(makeRng(9)); f.start(); let hit = false, t = 0;
  while (!hit && t < 60) { const E = f.enemy; const inp = { dodge: 0, block: false };
    if (E.state === 'strike' && E.attack === 'hookL') inp.dodge = -1;
    for (const e of f.update(1 / 60, inp)) if (e.type === 'playerHit' && e.wrongDodge) hit = true; t += 1 / 60; }
  ok(hit, 'leaning into a hook gets you hit'); }

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
