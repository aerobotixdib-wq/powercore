// Turns MediaPipe Pose landmarks into boxing controls.
// Pure logic: no DOM, so it can be tested with simulated poses.
//
// Landmark indices (MediaPipe Pose): 0 nose, 11/12 shoulders, 13/14 elbows, 15/16 wrists.
// "L" and "R" mean the glove on the LEFT / RIGHT of the (mirrored) screen, which is the
// player's own left / right hand, like looking in a mirror.

const NOSE = 0, LS = 11, RS = 12, LE = 13, RE = 14, LW = 15, RW = 16;
const USED = [NOSE, LS, RS, LE, RE, LW, RW];

export const DEFAULTS = {
  sensitivity: 1,        // >1 = easier punches
  punchRise: 0.17,        // metres the wrist comes toward the camera within ~0.35 s
  punchMove: 0.8,        // or: shoulder-widths the wrist moves across the picture within ~0.35 s
  punchCooldown: 0.2,    // s between punches of one hand
  leanIn: 0.42,          // lean (shoulder-widths) to start a dodge
  leanOut: 0.24,         // lean to end it
  minVis: 0.45,          // shoulders / nose
  minVisHand: 0.3,       // wrists: lower, because hands blur in dim light
  holdLost: 0.18,        // s to keep a wrist's last position when it briefly drops out
};

// One Euro filter: smooths jitter when still, follows quickly when moving fast.
export class OneEuro {
  constructor(minCutoff = 1.5, beta = 4, dCutoff = 1.2) { this.mc = minCutoff; this.beta = beta; this.dc = dCutoff; this.x = null; this.dx = 0; this.t = null; }
  static a(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  filter(x, t) {
    if (this.x === null || this.t === null || t <= this.t) { this.x = x; this.t = t; this.dx = 0; return x; }
    const dt = Math.min(0.2, t - this.t); this.t = t;
    const dx = (x - this.x) / dt;
    this.dx += OneEuro.a(this.dc, dt) * (dx - this.dx);
    const cutoff = this.mc + this.beta * Math.abs(this.dx);
    this.x += OneEuro.a(cutoff, dt) * (x - this.x);
    return this.x;
  }
  reset() { this.x = null; this.t = null; this.dx = 0; }
}

function vis(p) { return p ? (p.visibility === undefined ? 1 : p.visibility) : 0; }
const median = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class GestureReader {
  constructor(opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.reset();
  }

  reset() {
    this.t = null;
    this.baseX = null;
    this.dodge = 0;
    this.block = false;
    this.present = false;
    this.lostFor = 0;
    this.prevMid = null;
    this.blockEnd = -9;
    this.f = {};
    this.held = {};
    this.arms = { L: this.newArm(), R: this.newArm() };
    this.learning = false;
    this.samples = { rise: [], move: [], lean: [], sw: [] };
    this.calibrated = false;
    this.fps = 0; this.fpsT = 0; this.fpsN = 0;
  }
  newArm() { return { hist: [], zbuf: [], zs: null, last: -9, armed: true, punchAt: -9, score: 0, peakScore: 0, peak: null, peakRise: 0, peakMove: 0 }; }

  smooth(key, v, t, mc, beta) {
    const f = this.f[key] || (this.f[key] = new OneEuro(mc, beta));
    return f.filter(v, t);
  }

  // ---------- calibration ----------
  // startLearning() before the tracking test, finishLearning() after it.
  // While learning, punches count at a lower bar and the strength of each is recorded,
  // so the thresholds fit this player's own speed, camera and light.
  startLearning() { this.learning = true; this.samples = { rise: [], move: [], lean: [], sw: [] }; }
  finishLearning() {
    this.learning = false;
    const S = this.samples, o = this.o, d = DEFAULTS;
    // Each test punch's strongest signal sets that signal's bar at a bit over half of it.
    // Floors keep the bars above camera jitter.
    const ri = median(S.rise), mv = median(S.move);
    if (S.rise.length >= 3 && ri > 0.1) o.punchRise = clamp(ri * 0.55, 0.12, d.punchRise * 1.4);
    if (S.move.length >= 3 && mv > 0.5) o.punchMove = clamp(mv * 0.55, 0.6, d.punchMove * 1.4);
    const maxL = Math.max(0, ...S.lean.filter((v) => v < 0).map((v) => -v));
    const maxR = Math.max(0, ...S.lean.filter((v) => v > 0));
    const lean = Math.min(maxL || 9, maxR || 9);
    if (lean < 9 && lean > 0.3) { o.leanIn = clamp(lean * 0.6, 0.26, 0.6); o.leanOut = o.leanIn * 0.58; }
    this.calibrated = true;
    return { punchRise: o.punchRise, punchMove: o.punchMove, leanIn: o.leanIn, punches: S.rise.length };
  }

  // Where the player stands in the frame, as a short code the game turns into a hint.
  framing(lm) {
    if (!lm || vis(lm[LS]) < this.o.minVis || vis(lm[RS]) < this.o.minVis) return 'noPerson';
    const swFrac = Math.abs(lm[LS].x - lm[RS].x); // shoulder width as a share of frame width
    const cx = (lm[LS].x + lm[RS].x) / 2;
    if (swFrac > 0.5) return 'tooClose';
    if (swFrac < 0.13) return 'tooFar';
    if (cx < 0.25) return 'offRight';   // raw x small = right side of the mirrored screen
    if (cx > 0.75) return 'offLeft';
    if (lm[LS].y < 0.12 || vis(lm[NOSE]) < this.o.minVis) return 'headOut';
    if (vis(lm[LW]) < this.o.minVisHand || vis(lm[RW]) < this.o.minVisHand) return 'handsOut';
    return 'ok';
  }

  // lm: 33 normalized landmarks {x,y,z,visibility} (x,y in 0..1 of the video frame, NOT mirrored)
  // wlm: 33 world landmarks in metres (optional). t: seconds. aspect: video width / height
  update(lm, wlm, t, aspect = 4 / 3) {
    const out = { punchL: false, punchR: false, dodge: this.dodge, block: false, present: false, lean: 0,
      frame: this.framing(lm), scoreL: 0, scoreR: 0 };
    const dt = this.t === null ? 0 : Math.min(0.2, Math.max(0, t - this.t));
    this.t = t;
    this.fpsN++; if (t - this.fpsT >= 1) { this.fps = this.fpsN / (t - this.fpsT); this.fpsN = 0; this.fpsT = t; }

    if (out.frame === 'noPerson') {
      this.lostFor += dt;
      if (this.lostFor > 0.4) { // a short dropout keeps state, a longer one resets it
        this.present = false; this.dodge = 0; this.prevMid = null; this.block = false;
        for (const k of ['L', 'R']) { const a = this.arms[k]; a.hist.length = 0; a.zbuf.length = 0; a.zs = null; }
        for (const f of Object.values(this.f)) f.reset();
      }
      out.dodge = this.present ? this.dodge : 0;
      out.present = this.present;
      out.block = this.present && this.block;
      return out;
    }
    this.lostFor = 0;

    // ---- smoothed screen-space points (mirrored x, aspect-corrected so x and y compare)
    const S = {};
    for (const i of USED) {
      const p = lm[i], v = vis(p), isHand = i === LW || i === RW;
      if (isHand && v < this.o.minVisHand) {
        const h = this.held[i];
        S[i] = h && t - h.t < this.o.holdLost ? { x: h.x, y: h.y, held: true } : null;
        continue;
      }
      const x = this.smooth(i + 'x', (1 - p.x) * aspect, t, isHand ? 1.6 : 1.0, isHand ? 4 : 1.5);
      const y = this.smooth(i + 'y', p.y, t, isHand ? 1.6 : 1.0, isHand ? 4 : 1.5);
      S[i] = { x, y };
      if (isHand) this.held[i] = { x, y, t };
    }
    const ls = S[LS], rs = S[RS];
    const sw = Math.max(0.05, Math.hypot(ls.x - rs.x, ls.y - rs.y));
    const mid = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
    const nose = S[NOSE] && vis(lm[NOSE]) > this.o.minVis ? S[NOSE] : { x: mid.x, y: mid.y - sw * 0.6 };
    this.present = true; out.present = true;
    if (this.learning) this.samples.sw.push(sw);

    // ---- lean / dodge: body against a slowly learned resting spot, plus head over shoulders
    const bodyX = mid.x * 0.6 + nose.x * 0.4;
    if (this.baseX === null) this.baseX = bodyX;
    let lean = (bodyX - this.baseX) / sw + ((nose.x - mid.x) / sw) * 0.5;
    if (Math.abs(lean) < 0.25 && dt > 0) this.baseX += (bodyX - this.baseX) * (1 - Math.exp(-dt / 1.5));
    lean = clamp(lean, -2, 2);
    out.lean = lean;
    if (this.learning) this.samples.lean.push(lean);
    if (this.dodge === 0) {
      if (lean <= -this.o.leanIn) this.dodge = -1;
      else if (lean >= this.o.leanIn) this.dodge = 1;
    } else if (Math.abs(lean) < this.o.leanOut || Math.sign(lean) !== this.dodge) this.dodge = 0;
    out.dodge = this.dodge;

    // ---- punches
    // A punch is measured as how far the wrist travelled over the last ~0.35 s, not its speed
    // in one frame: single-frame speeds jump with camera jitter, distances over a window do not.
    // Two signals: the wrist coming toward the camera (world depth, metres) and the wrist moving
    // across the picture (in shoulder widths). Either one, or both a bit, counts.
    const arm = (key, si, wi) => {
      const a = this.arms[key], w = S[wi];
      if (!w) { a.hist.length = 0; a.score = 0; return false; }
      const rx = (w.x - mid.x) / sw, ry = (w.y - mid.y) / sw;
      let fz = null;
      if (wlm && !w.held && wlm[LS] && wlm[RS] && wlm[wi]) {
        // depth of the wrist in front of the shoulder line (both shoulders averaged: less noise)
        a.zbuf.push((wlm[LS].z + wlm[RS].z) / 2 - wlm[wi].z); if (a.zbuf.length > 3) a.zbuf.shift();
        const m = median(a.zbuf);                        // median of 3 drops single-frame spikes
        a.zs = a.zs === null ? m : a.zs + 0.6 * (m - a.zs);
        fz = a.zs;                                       // >0 = wrist in front of the shoulders
      }
      const cur = { t, rx, ry, fz };
      a.hist.push(cur);
      while (a.hist.length > 1 && t - a.hist[0].t > 0.5) a.hist.shift();
      // depth rise: now against the average of where the wrist was 0.22-0.5 s ago
      let zSum = 0, zN = 0, move = 0, far = null;
      for (const h of a.hist) {
        if (h.fz !== null && t - h.t >= 0.22) { zSum += h.fz; zN++; }
        const d = Math.hypot(rx - h.rx, ry - h.ry);
        if (d > move) { move = d; far = h; }
      }
      if (far && Math.abs(ry - far.ry) > 1.5 * Math.abs(rx - far.rx)) move *= 0.4; // mostly up or down = raising or dropping the guard, not a punch
      const rise = fz !== null && zN ? fz - zSum / zN : 0;
      const sens = this.o.sensitivity * (this.learning ? 1.5 : 1);
      const r1 = (rise * sens) / this.o.punchRise, r2 = (move * sens) / this.o.punchMove;
      const score = Math.max(r1, r2, 0.65 * (r1 + r2));
      a.score = score;
      const handUp = ry < 1.6; // not hanging down by the hip

      if (!a.armed) {
        if (score > a.peakScore) { a.peakScore = score; a.peak = cur; a.peakRise = rise; a.peakMove = move; }
        const p = a.peak;
        const backZ = p.fz !== null && fz !== null ? (p.fz - fz) / Math.max(a.peakRise, 0.05) : 0;
        const back2 = Math.hypot(rx - p.rx, ry - p.ry) / Math.max(a.peakMove, 0.3);
        if ((Math.max(backZ, back2) >= 0.45 && t - a.last > this.o.punchCooldown) || t - a.last > 0.8) {
          if (this.learning) { this.samples.rise.push(a.peakRise); this.samples.move.push(a.peakMove); }
          a.armed = true; a.hist = [cur]; // the next punch is measured from here
        }
        return false;
      }
      a.over = score >= 1 ? (a.over || 0) + 1 : 0;   // one noisy frame is not enough, two are
      const afterBlock = t - this.blockEnd < 0.35;    // hands coming down from a block are not punches
      if (handUp && !afterBlock && (a.over >= 2 || score >= 1.35) && t - a.last > this.o.punchCooldown) {
        a.armed = false; a.last = t; a.punchAt = t; a.over = 0;
        a.peakScore = score; a.peak = cur; a.peakRise = rise; a.peakMove = move;
        return true;
      }
      return false;
    };
    out.punchL = arm('L', LS, LW);
    out.punchR = arm('R', RS, RW);
    out.scoreL = this.arms.L.score; out.scoreR = this.arms.R.score;

    // ---- block: both hands up by the face, with a little hysteresis so it does not flicker
    const lw = S[LW], rw = S[RW];
    if (lw && rw) {
      const near = Math.abs(lw.x - nose.x) < sw * 1.2 && Math.abs(rw.x - nose.x) < sw * 1.2;
      const up = lw.y < mid.y - sw * 0.02 && rw.y < mid.y - sw * 0.02;
      const stillUp = this.block && lw.y < mid.y + sw * 0.15 && rw.y < mid.y + sw * 0.15;
      const recentPunch = t - this.arms.L.punchAt < 0.2 || t - this.arms.R.punchAt < 0.2;
      const was = this.block;
      this.block = near && (up || stillUp) && !recentPunch;
      if (was && !this.block) this.blockEnd = t;
    } else { if (this.block) this.blockEnd = t; this.block = false; }
    out.block = this.block;
    return out;
  }
}
