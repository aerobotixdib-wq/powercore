// Camera Boxing: drawing, sound, camera and controls.
import { GestureReader } from './gesture.js';
import { Fight, ATTACKS, ROUNDS } from './engine.js';

{
const MP_VER = '0.10.14';
const MP_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

const W = 720, H = 1280;
const $ = (id) => document.getElementById(id);
const stage = $('stage'), cv = $('game'), ctx = cv.getContext('2d');
const video = $('cam');

// ---------------------------------------------------------------- layout
let scale = 1;
function resize() {
  const vw = window.innerWidth, vh = window.innerHeight;
  const k = Math.min(vw / W, vh / H);
  const sw = Math.round(W * k), sh = Math.round(H * k);
  Object.assign(stage.style, { width: sw + 'px', height: sh + 'px', left: ((vw - sw) / 2) + 'px', top: ((vh - sh) / 2) + 'px' });
  stage.style.setProperty('--u', (sw / 100) + 'px');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(sw * dpr); cv.height = Math.round(sh * dpr);
  scale = cv.width / W;
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- sound
const Sound = {
  ac: null,
  unlock() {
    try {
      if (!this.ac) this.ac = new (window.AudioContext || window.webkitAudioContext)();
      if (this.ac.state === 'suspended') this.ac.resume();
    } catch (e) { this.ac = null; }
  },
  noise(dur, freq, q, gain, type = 'lowpass', sweepTo) {
    const ac = this.ac; if (!ac) return;
    const t = ac.currentTime;
    const buf = ac.createBuffer(1, Math.max(1, Math.floor(ac.sampleRate * dur)), ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    const g = ac.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(ac.destination); src.start(t);
  },
  tone(freq, dur, gain, type = 'sine', toFreq, delay = 0) {
    const ac = this.ac; if (!ac) return;
    const t = ac.currentTime + delay;
    const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (toFreq) o.frequency.exponentialRampToValueAtTime(toFreq, t + dur);
    const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + 0.05);
  },
  whoosh() { this.noise(0.18, 600, 1.2, 0.25, 'bandpass', 2400); },
  hit(big) { this.tone(big ? 90 : 120, 0.18, 0.9, 'sine', 45); this.noise(0.12, 1800, 0.8, big ? 0.7 : 0.5); if (big) this.tone(660, 0.12, 0.15, 'square', 330); },
  clank() { this.tone(880, 0.12, 0.25, 'square', 600); this.tone(1320, 0.1, 0.12, 'triangle'); this.noise(0.06, 3000, 1, 0.25, 'highpass'); },
  ouch() { this.tone(70, 0.3, 1, 'sine', 35); this.noise(0.25, 900, 0.7, 0.6); },
  beep(hi) { this.tone(hi ? 1200 : 900, 0.09, 0.18, 'square'); this.tone(hi ? 1500 : 700, 0.09, 0.15, 'square', null, 0.1); },
  bell() { [1, 2.76, 5.4].forEach((m, i) => this.tone(620 * m, 1.6 - i * 0.4, 0.35 / (i + 1), 'sine')); this.tone(620, 1.4, 0.3, 'sine', null, 0.35); },
  cheer() { this.noise(1.6, 1100, 0.5, 0.35, 'bandpass', 700); this.noise(1.2, 2200, 0.6, 0.15, 'bandpass'); },
  dodge() { this.noise(0.22, 2400, 1.5, 0.22, 'bandpass', 500); this.tone(500, 0.12, 0.1, 'triangle', 900); },
};

// ---------------------------------------------------------------- state
let mode = 'menu';          // menu | camera | touch
let fight = new Fight();
let hintsOn = true;
let reader = new GestureReader();
let landmarker = null, lastVideoTime = -1, pose = null, worldPose = null, camOk = false;
const camIn = { punchL: false, punchR: false, dodge: 0, block: false, present: false, lean: 0, frame: 'noPerson', lostFor: 0 };
// tracking test (camera mode, before the fight)
const TEST_STEPS = [
  { id: 'frame', title: 'Stand so your head, shoulders and both hands show', sub: 'About 1.5 to 2 metres from the phone', need: 1 },
  { id: 'L', title: 'Punch 3 times with your LEFT hand', sub: 'Jab toward the phone, then pull back', need: 3 },
  { id: 'R', title: 'Punch 3 times with your RIGHT hand', sub: 'Jab toward the phone, then pull back', need: 3 },
  { id: 'leanL', title: 'Lean to your LEFT', sub: 'Move your head and shoulders, keep your feet', need: 1 },
  { id: 'leanR', title: 'Lean to your RIGHT', sub: 'Then come back to the middle', need: 1 },
  { id: 'block', title: 'Raise both hands by your face', sub: 'Hold them there for a moment', need: 1 },
];
const test = { step: 0, hold: 0, counts: { L: 0, R: 0, leanL: 0, leanR: 0, block: 0 }, got: [], flash: {}, done: false, cal: null, prevDodge: 0, prevBlock: false };
const FRAME_HINT = { noPerson: 'Stand in front of the camera', tooClose: 'Step back a little', tooFar: 'Come a little closer',
  offRight: 'Move a little to your left', offLeft: 'Move a little to your right', headOut: 'Keep your head in the picture', handsOut: 'Keep both hands in the picture' };
const keyIn = { punchL: false, punchR: false, dodgeL: false, dodgeR: false, block: false };
let readyHold = 0;          // camera mode: time both hands held up to start
let actionTag = { text: '', t: 0 };

// effects
const fx = { parts: [], pops: [], shake: 0, red: 0, white: 0, worldX: 0, gloveLean: 0, hpYou: 100, hpBot: 150,
  slam: { L: 0, R: 0 }, botFlinch: 0, botHitSide: 0, glovesHit: 0, bigText: null, flashes: [] };

// crowd, made once
const crowd = [];
{
  let s = 7;
  const r = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  for (let row = 0; row < 6; row++) {
    for (let i = 0; i < 16; i++) {
      crowd.push({ x: i * 50 + r() * 30 - 20 + (row % 2) * 25, y: 300 + row * 48 + r() * 10, r: 18 + row * 2 + r() * 4,
        c: ['#22305c', '#1a2650', '#2a2160', '#162042'][Math.floor(r() * 4)], ph: r() * 6.28 });
    }
  }
}

// ---------------------------------------------------------------- helpers
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
function text(str, x, y, size, color, opts = {}) {
  ctx.save();
  ctx.font = `${opts.weight || 400} ${size}px ${opts.font || 'Bungee, Figtree, sans-serif'}`;
  ctx.textAlign = opts.align || 'center'; ctx.textBaseline = 'middle';
  if (opts.stroke) { ctx.lineWidth = opts.stroke; ctx.strokeStyle = opts.strokeColor || '#000'; ctx.lineJoin = 'round'; ctx.strokeText(str, x, y); }
  ctx.fillStyle = color; ctx.fillText(str, x, y);
  ctx.restore();
}
function burst(x, y, color, n = 14, speed = 520) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = speed * (0.35 + Math.random() * 0.65);
    fx.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.5 + Math.random() * 0.3, max: 0.8, size: 6 + Math.random() * 10, color });
  }
}
function pop(str, x, y, color, size = 72, life = 0.8) { fx.pops.push({ str, x, y, color, size, life, max: life }); }
const HIT_WORDS = ['POW!', 'BAM!', 'WHAM!', 'BOOM!', 'SMASH!'];

// ---------------------------------------------------------------- events -> effects
function handleEvents(evs) {
  for (const e of evs) {
    switch (e.type) {
      case 'roundIntro': fx.bigText = { lines: [`ROUND ${e.round}`], t: 0 }; Sound.beep(); break;
      case 'fight': fx.bigText = { lines: ['FIGHT!'], t: 0, color: '#ffd23f' }; Sound.cheer(); break;
      case 'bell': Sound.bell(); break;
      case 'punch': Sound.whoosh(); fx.slam[e.hand] = 0; break;
      case 'enemyHit': {
        const x = 360 + fx.worldX + e.x * 70, y = 430 + (Math.random() * 60 - 30);
        Sound.hit(e.counter);
        burst(x, y, e.counter ? '#ffd23f' : '#ffffff', e.counter ? 22 : 12);
        burst(x, y, '#ff8a1f', 6, 300);
        pop(e.counter ? 'COUNTER!' : HIT_WORDS[Math.floor(Math.random() * HIT_WORDS.length)], x, y - 90, e.counter ? '#ffd23f' : '#fff', e.counter ? 80 : 70);
        fx.shake = Math.max(fx.shake, e.counter ? 18 : 10); fx.white = 0.35;
        fx.botFlinch = 1; fx.botHitSide = e.x;
        if (e.combo >= 3) pop(`${e.combo} HIT COMBO`, 360, 230, '#2fe6ff', 48, 1);
        tag(e.hand === 'L' ? 'LEFT PUNCH' : 'RIGHT PUNCH');
        break;
      }
      case 'enemyBlocked': Sound.clank(); pop('BLOCKED', 360 + fx.worldX + e.x * 60, 360, '#9fb3d9', 54, 0.6); burst(360 + fx.worldX + e.x * 50, 440, '#9fb3d9', 8, 300); tag(e.hand === 'L' ? 'LEFT PUNCH' : 'RIGHT PUNCH'); break;
      case 'interrupt': pop('INTERRUPTED!', 360, 290, '#2fe6ff', 56, 1); break;
      case 'enemyWindup': Sound.beep(e.attack === 'super'); break;
      case 'enemyStrike': Sound.whoosh(); break;
      case 'dodged': Sound.dodge(); pop('DODGE!', 360, 760, '#2fe6ff', 76); pop('He is dizzy. Hit him!', 360, 840, '#fff', 30, 1.2); tag(e.dir < 0 ? 'LEAN LEFT' : 'LEAN RIGHT'); break;
      case 'playerBlocked': Sound.clank(); pop(e.dmg ? `BLOCKED -${e.dmg}` : 'BLOCKED!', 360, 820, '#9fb3d9', 60); fx.glovesHit = 1; fx.shake = Math.max(fx.shake, 6); tag('BLOCK'); break;
      case 'playerHit': {
        Sound.ouch(); fx.red = 0.7; fx.shake = 26; fx.glovesHit = 1;
        pop(`-${e.dmg}`, 360, 760, '#ff4b4b', 90);
        if (e.wrongDodge) pop('Wrong way!', 360, 850, '#fff', 34, 1);
        burst(360 + e.side * 160, 700, '#ff4b4b', 18, 600);
        break;
      }
      case 'roundEnd': fx.bigText = { lines: [`END OF ROUND ${e.round}`, 'Take a breath'], t: 0 }; Sound.cheer(); break;
      case 'over': {
        Sound.cheer();
        if (e.result === 'win') { fx.bigText = { lines: [e.how === 'KO' ? 'K.O.!' : 'YOU WIN!', e.how === 'KO' ? 'YOU WIN' : 'ON POINTS'], t: 0, color: '#ffd23f', stay: true }; for (let i = 0; i < 6; i++) burst(120 + i * 100, 300 + (i % 2) * 120, ['#ffd23f', '#2fe6ff', '#ff3b3b'][i % 3], 24, 700); }
        else fx.bigText = { lines: ['ROBO RAJA', e.how === 'KO' ? 'KNOCKS YOU OUT' : 'WINS ON POINTS'], t: 0, color: '#ff8a1f', stay: true };
        setTimeout(() => { if (fight.phase === 'over') { $('end').classList.remove('hidden'); $('touch').classList.add('hidden'); } }, 1600);
        break;
      }
    }
  }
}
function tag(t) { actionTag = { text: t, t: 0.8 }; }

// ---------------------------------------------------------------- drawing: arena
function drawArena(time) {
  const sx = fx.worldX * 0.35;
  // backdrop
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#060b1d'); g.addColorStop(0.45, '#0b1430'); g.addColorStop(1, '#0a1026');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // spotlight
  const sp = ctx.createRadialGradient(360 + sx, 120, 20, 360 + sx, 520, 560);
  sp.addColorStop(0, 'rgba(255,240,200,.30)'); sp.addColorStop(1, 'rgba(255,240,200,0)');
  ctx.fillStyle = sp; ctx.fillRect(0, 0, W, H);
  // crowd
  ctx.save(); ctx.translate(sx * 0.6, 0);
  for (const c of crowd) {
    const bob = Math.sin(time * 3 + c.ph) * (fight.phase === 'over' ? 8 : 2);
    ctx.fillStyle = c.c;
    ctx.beginPath(); ctx.arc(c.x, c.y + bob, c.r, 0, 7); ctx.fill();
    ctx.fillRect(c.x - c.r * 1.2, c.y + c.r * 0.7 + bob, c.r * 2.4, 60);
  }
  // camera flashes
  if (Math.random() < 0.08) fx.flashes.push({ x: Math.random() * W, y: 280 + Math.random() * 240, life: 0.12 });
  for (const f of fx.flashes) {
    const r = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, 26);
    r.addColorStop(0, `rgba(255,255,255,${f.life * 7})`); r.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = r; ctx.fillRect(f.x - 26, f.y - 26, 52, 52);
  }
  ctx.restore();
  // ring floor
  const fx0 = fx.worldX * 0.8;
  ctx.fillStyle = '#1d4fa8';
  ctx.beginPath(); ctx.moveTo(-200 + fx0, 1280); ctx.lineTo(80 + fx0, 760); ctx.lineTo(640 + fx0, 760); ctx.lineTo(920 + fx0, 1280); ctx.fill();
  ctx.fillStyle = '#163f88';
  ctx.beginPath(); ctx.moveTo(80 + fx0, 760); ctx.lineTo(640 + fx0, 760); ctx.lineTo(660 + fx0, 790); ctx.lineTo(60 + fx0, 790); ctx.fill();
  ctx.save(); ctx.globalAlpha = 0.12; text('AEROBOTIX', 360 + fx0, 1010, 64, '#fff'); ctx.restore();
  // ring posts and ropes (behind the robot)
  for (const px of [70, 650]) { ctx.fillStyle = '#c9ced8'; rr(px - 12 + fx0, 520, 24, 260, 8); ctx.fill(); ctx.fillStyle = '#ff3b3b'; rr(px - 16 + fx0, 510, 32, 40, 8); ctx.fill(); }
  const ropes = ['#ff3b3b', '#f4f6ff', '#ffd23f'];
  ropes.forEach((c, i) => { ctx.strokeStyle = c; ctx.lineWidth = 8; ctx.beginPath(); ctx.moveTo(70 + fx0, 560 + i * 60); ctx.quadraticCurveTo(360 + fx0, 572 + i * 60, 650 + fx0, 560 + i * 60); ctx.stroke(); });
}

// ---------------------------------------------------------------- drawing: Robo Raja
function gloveTargets(time) {
  const E = fight.enemy, A = E.attack;
  const p = E.dur > 0 ? Math.min(1, E.t / E.dur) : 1;
  const idle = { L: { x: -110, y: 610, s: 1, glow: 0 }, R: { x: 110, y: 610, s: 1, glow: 0 } };
  const guard = { L: { x: -52, y: 470, s: 1.05, glow: 0 }, R: { x: 52, y: 470, s: 1.05, glow: 0 } };
  const bob = Math.sin(time * 5) * 8;
  idle.L.y += bob; idle.R.y -= bob;
  switch (E.state) {
    case 'guard': return guard;
    case 'windup': {
      const shake = Math.sin(time * 60) * 4 * p;
      if (A === 'hookL') return { ...idle, L: { x: lerp(-110, -230, ease(p)) + shake, y: lerp(610, 520, ease(p)), s: 0.92, glow: p } };
      if (A === 'hookR') return { ...idle, R: { x: lerp(110, 230, ease(p)) + shake, y: lerp(610, 520, ease(p)), s: 0.92, glow: p } };
      if (A === 'straight') return { L: guard.L, R: { x: lerp(110, 70, ease(p)) + shake, y: lerp(610, 560, ease(p)), s: lerp(1, 0.8, p), glow: p } };
      return { L: { x: lerp(-110, -40, ease(p)) + shake, y: lerp(610, 250, ease(p)), s: 1.1, glow: p }, R: { x: lerp(110, 40, ease(p)) + shake, y: lerp(610, 250, ease(p)), s: 1.1, glow: p } };
    }
    case 'strike': {
      const k = ease(p);
      if (A === 'hookL') return { ...idle, L: { x: lerp(-230, -20, k), y: lerp(520, 700, k), s: lerp(0.92, 3.2, k), glow: 1 } };
      if (A === 'hookR') return { ...idle, R: { x: lerp(230, 20, k), y: lerp(520, 700, k), s: lerp(0.92, 3.2, k), glow: 1 } };
      if (A === 'straight') return { L: guard.L, R: { x: lerp(70, 0, k), y: lerp(560, 680, k), s: lerp(0.8, 3.4, k), glow: 1 } };
      return { L: { x: lerp(-40, -60, k), y: lerp(250, 700, k), s: lerp(1.1, 3.2, k), glow: 1 }, R: { x: lerp(40, 60, k), y: lerp(250, 700, k), s: lerp(1.1, 3.2, k), glow: 1 } };
    }
    case 'recover': return { L: { x: -130, y: 680, s: 0.95, glow: 0 }, R: { x: 130, y: 680, s: 0.95, glow: 0 } };
    case 'dizzy': return { L: { x: -140, y: 720 + bob, s: 0.9, glow: 0 }, R: { x: 140, y: 720 - bob, s: 0.9, glow: 0 } };
    case 'ko': return { L: { x: -190, y: 640, s: 0.9, glow: 0 }, R: { x: 190, y: 640, s: 0.9, glow: 0 } };
    default: return idle;
  }
}
const botGloves = { L: { x: -110, y: 610, s: 1, glow: 0 }, R: { x: 110, y: 610, s: 1, glow: 0 } };

function drawRobot(time, dt) {
  const E = fight.enemy;
  const tg = gloveTargets(time);
  const fast = E.state === 'strike' ? 1 : 1 - Math.exp(-dt * 16);
  for (const k of ['L', 'R']) for (const f of ['x', 'y', 's', 'glow']) botGloves[k][f] = lerp(botGloves[k][f], tg[k][f], fast);

  const ko = E.state === 'ko';
  const koP = ko ? Math.min(1, E.t / 0.9) : 0;
  const flinch = fx.botFlinch;
  let cx = 360 + fx.worldX + flinch * fx.botHitSide * 18 + Math.sin(time * 2.2) * 6;
  let tilt = flinch * fx.botHitSide * 0.12 + (E.state === 'dizzy' ? Math.sin(time * 6) * 0.12 : 0) - koP * 0.5;
  const by = Math.sin(time * 4.4) * 6 + koP * 160;
  const angry = E.state === 'windup' || E.state === 'strike';

  ctx.save();
  ctx.translate(cx, 640 + by); ctx.rotate(tilt); ctx.translate(0, -640);
  ctx.globalAlpha = ko ? 1 - koP * 0.15 : 1;
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(0, 980, 170, 26, 0, 0, 7); ctx.fill();
  // legs + shorts
  ctx.fillStyle = '#56657a'; rr(-90, 840, 60, 140, 18); ctx.fill(); rr(30, 840, 60, 140, 18); ctx.fill();
  ctx.fillStyle = '#d6232a'; rr(-120, 790, 240, 90, 24); ctx.fill();
  ctx.fillStyle = '#ffd23f'; rr(-124, 780, 248, 26, 10); ctx.fill();
  // torso
  const tgr = ctx.createLinearGradient(-130, 0, 130, 0);
  tgr.addColorStop(0, '#5d6b7e'); tgr.addColorStop(0.45, '#b9c4d3'); tgr.addColorStop(1, '#4b586a');
  ctx.fillStyle = tgr; rr(-135, 540, 270, 260, 60); ctx.fill();
  ctx.strokeStyle = '#2d3646'; ctx.lineWidth = 5; ctx.stroke();
  // chest core
  const core = angry ? '#ff3b3b' : E.state === 'dizzy' ? '#ffd23f' : '#2fe6ff';
  ctx.save(); ctx.shadowColor = core; ctx.shadowBlur = 30 + Math.sin(time * 8) * 10;
  ctx.fillStyle = core; ctx.beginPath(); ctx.arc(0, 650, 34, 0, 7); ctx.fill(); ctx.restore();
  ctx.strokeStyle = '#2d3646'; ctx.lineWidth = 8; ctx.beginPath(); ctx.arc(0, 650, 44, 0, 7); ctx.stroke();
  // shoulders
  ctx.fillStyle = '#7d8aa0';
  ctx.beginPath(); ctx.arc(-140, 575, 42, 0, 7); ctx.fill(); ctx.beginPath(); ctx.arc(140, 575, 42, 0, 7); ctx.fill();
  // neck + head
  ctx.fillStyle = '#3a4556'; rr(-34, 500, 68, 50, 10); ctx.fill();
  const hg = ctx.createLinearGradient(0, 330, 0, 520);
  hg.addColorStop(0, '#c9d2df'); hg.addColorStop(1, '#6d7b90');
  ctx.fillStyle = hg; rr(-95, 340, 190, 175, 46); ctx.fill(); ctx.strokeStyle = '#2d3646'; ctx.lineWidth = 5; ctx.stroke();
  // crown fins
  ctx.fillStyle = '#ffd23f';
  for (const [x, h] of [[-50, 46], [0, 64], [50, 46]]) { ctx.beginPath(); ctx.moveTo(x - 22, 348); ctx.lineTo(x, 348 - h); ctx.lineTo(x + 22, 348); ctx.fill(); ctx.beginPath(); ctx.arc(x, 348 - h, 7, 0, 7); ctx.fill(); }
  // antenna bulb
  ctx.strokeStyle = '#3a4556'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(70, 350); ctx.lineTo(95, 300); ctx.stroke();
  ctx.fillStyle = Math.sin(time * 6) > 0 || angry ? '#ff3b3b' : '#5a1a1a'; ctx.beginPath(); ctx.arc(95, 296, 9, 0, 7); ctx.fill();
  // visor
  ctx.fillStyle = '#0d1424'; rr(-76, 385, 152, 62, 26); ctx.fill();
  const eyeC = angry ? '#ff3b3b' : '#2fe6ff';
  ctx.save(); ctx.shadowColor = eyeC; ctx.shadowBlur = 18; ctx.strokeStyle = eyeC; ctx.fillStyle = eyeC; ctx.lineWidth = 8; ctx.lineCap = 'round';
  if (ko) { for (const ex of [-36, 36]) { ctx.beginPath(); ctx.moveTo(ex - 13, 403); ctx.lineTo(ex + 13, 429); ctx.moveTo(ex + 13, 403); ctx.lineTo(ex - 13, 429); ctx.stroke(); } }
  else if (E.state === 'dizzy') { ctx.lineWidth = 5; for (const ex of [-36, 36]) { ctx.beginPath(); for (let a = 0; a < 12; a += 0.3) { const r = a * 1.4; ctx.lineTo(ex + Math.cos(a + time * 10) * r, 416 + Math.sin(a + time * 10) * r); } ctx.stroke(); } }
  else if (angry) { ctx.beginPath(); ctx.moveTo(-58, 400); ctx.lineTo(-16, 418); ctx.moveTo(58, 400); ctx.lineTo(16, 418); ctx.stroke(); ctx.beginPath(); ctx.arc(-36, 424, 8, 0, 7); ctx.arc(36, 424, 8, 0, 7); ctx.fill(); }
  else if (E.hurtT > 0) { ctx.beginPath(); ctx.moveTo(-52, 410); ctx.lineTo(-22, 422); ctx.lineTo(-52, 432); ctx.moveTo(52, 410); ctx.lineTo(22, 422); ctx.lineTo(52, 432); ctx.stroke(); }
  else { const blink = (time % 3.2) < 0.12; for (const ex of [-36, 36]) { if (blink) { ctx.beginPath(); ctx.moveTo(ex - 12, 416); ctx.lineTo(ex + 12, 416); ctx.stroke(); } else { ctx.beginPath(); ctx.arc(ex, 416, 11, 0, 7); ctx.fill(); } } }
  ctx.restore();
  // royal moustache grille
  ctx.fillStyle = '#ffd23f'; ctx.strokeStyle = '#a77d00'; ctx.lineWidth = 3;
  for (const s of [-1, 1]) {
    ctx.beginPath(); ctx.moveTo(0, 465);
    ctx.bezierCurveTo(s * 30, 450, s * 62, 452, s * 70, 476);
    ctx.bezierCurveTo(s * 76, 490, s * 58, 494, s * 54, 482);
    ctx.bezierCurveTo(s * 44, 476, s * 26, 482, 0, 480);
    ctx.fill(); ctx.stroke();
  }
  // arms and gloves (draw the bigger glove last so it comes "toward" us)
  const order = botGloves.L.s > botGloves.R.s ? ['R', 'L'] : ['L', 'R'];
  for (const k of order) {
    const gl = botGloves[k], sx = k === 'L' ? -140 : 140;
    ctx.strokeStyle = '#7d8aa0'; ctx.lineWidth = 34; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(sx, 585); ctx.quadraticCurveTo(sx * 1.15, (585 + gl.y) / 2 + 40, gl.x, gl.y); ctx.stroke();
    drawGlove(gl.x, gl.y, 62 * gl.s, '#d6232a', '#ffffff', gl.glow, k === 'L' ? -1 : 1);
  }
  // dizzy stars
  if (E.state === 'dizzy') for (let i = 0; i < 4; i++) { const a = time * 4 + i * 1.57; star(Math.cos(a) * 110, 330 + Math.sin(a) * 22, 13, '#ffd23f'); }
  // KO smoke
  if (ko) for (let i = 0; i < 3; i++) { const a = (time * 0.8 + i / 3) % 1; ctx.fillStyle = `rgba(200,210,230,${0.4 * (1 - a)})`; ctx.beginPath(); ctx.arc(-30 + i * 30 + Math.sin(time * 2 + i) * 10, 330 - a * 140, 18 + a * 30, 0, 7); ctx.fill(); }
  ctx.restore();

  // white hit flash on the robot
  if (fx.white > 0.02) { ctx.save(); ctx.globalAlpha = fx.white * 0.5; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.ellipse(cx, 560, 190, 280, 0, 0, 7); ctx.fill(); ctx.restore(); }

  // wind-up warning
  if (E.state === 'windup' && fight.phase === 'fight') {
    const A = ATTACKS[E.attack], p = Math.min(1, E.t / E.dur);
    const ax = 360 + fx.worldX + A.side * 170;
    const pulse = 1 + Math.sin(time * 20) * 0.08;
    text('!', ax, 250, 110 * pulse, E.attack === 'super' ? '#ff8a1f' : '#ffd23f', { stroke: 10 });
    // countdown ring
    ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 8; ctx.beginPath(); ctx.arc(ax, 250, 70, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - p)); ctx.stroke(); ctx.restore();
    if (hintsOn) text(A.hint, 360, 880, 64, '#fff', { stroke: 12, strokeColor: '#0b1430' });
  }
}
function star(x, y, r, c) { ctx.fillStyle = c; ctx.beginPath(); for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5 - Math.PI / 2, rad = i % 2 ? r * 0.45 : r; ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad); } ctx.fill(); }

function drawGlove(x, y, r, main, cuff, glow = 0, dir = 1) {
  ctx.save();
  if (glow > 0.05) { ctx.shadowColor = glow > 0.95 ? '#ffd23f' : '#ff8a1f'; ctx.shadowBlur = 50 * glow; }
  // cuff
  ctx.fillStyle = cuff; rr(x - r * 0.62, y + r * 0.55, r * 1.24, r * 0.6, r * 0.18); ctx.fill();
  // fist
  const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.1, x, y, r * 1.1);
  g.addColorStop(0, '#ffffff55'); g.addColorStop(0.15, main); g.addColorStop(1, shade(main));
  ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.95, 0, 0, 7); ctx.fill();
  ctx.shadowBlur = 0;
  // thumb
  ctx.fillStyle = main; ctx.beginPath(); ctx.ellipse(x + dir * r * 0.72, y + r * 0.2, r * 0.32, r * 0.45, dir * 0.4, 0, 7); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = Math.max(2, r * 0.05);
  ctx.beginPath(); ctx.ellipse(x + dir * r * 0.72, y + r * 0.2, r * 0.32, r * 0.45, dir * 0.4, 0, 7); ctx.stroke();
  ctx.restore();
}
const shadeCache = {};
function shade(hex) {
  if (shadeCache[hex]) return shadeCache[hex];
  const n = parseInt(hex.slice(1), 16), f = (v) => Math.round(v * 0.55);
  return (shadeCache[hex] = `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`);
}

// ---------------------------------------------------------------- drawing: player gloves
const pg = { L: { x: 175, y: 1150, s: 1 }, R: { x: 545, y: 1150, s: 1 } };
function drawPlayerGloves(inp, dt) {
  const P = fight.player;
  const lean = fx.gloveLean;
  for (const k of ['L', 'R']) {
    const d = k === 'L' ? -1 : 1;
    let tx = 360 + d * 185 + lean * 70, ty = 1150, ts = 1;
    if (inp.block) { tx = 360 + d * 70 + lean * 40; ty = 930; ts = 1.18; }
    const pt = P.punchT[k];
    if (pt > 0) { const p = 1 - pt / 0.22; const o = p < 0.45 ? ease(p / 0.45) : 1 - ease((p - 0.45) / 0.55) * 0.9; tx = lerp(tx, 360 + d * 40 + fx.worldX * 0.5, o); ty = lerp(ty, 560, o); ts = lerp(ts, 0.5, o); }
    const f = pt > 0 ? 1 : 1 - Math.exp(-dt * 14);
    pg[k].x = lerp(pg[k].x, tx, f); pg[k].y = lerp(pg[k].y, ty, f); pg[k].s = lerp(pg[k].s, ts, f);
  }
  const shakeG = fx.glovesHit * 14;
  for (const k of ['L', 'R']) {
    const gl = pg[k];
    ctx.save(); ctx.globalAlpha = inp.block ? 0.9 : 1;
    drawGlove(gl.x + (Math.random() - 0.5) * shakeG, gl.y, 105 * gl.s, '#2f7bff', '#f4f6ff', 0, k === 'L' ? 1 : -1);
    text('A', gl.x, gl.y - 8 * gl.s, 46 * gl.s, 'rgba(255,255,255,.85)');
    ctx.restore();
  }
}

// ---------------------------------------------------------------- drawing: HUD
function bar(x, y, w, h, val, lag, color, flip) {
  ctx.fillStyle = 'rgba(0,0,0,.55)'; rr(x - 4, y - 4, w + 8, h + 8, 12); ctx.fill();
  const fw = (v) => Math.max(0, w * v / 100);
  ctx.fillStyle = '#fff'; rr(flip ? x + w - fw(lag) : x, y, fw(lag), h, 8); ctx.fill();
  ctx.fillStyle = val < 30 ? '#ff3b3b' : color; rr(flip ? x + w - fw(val) : x, y, fw(val), h, 8); ctx.fill();
}
function drawHUD(time) {
  const P = fight.player, E = fight.enemy;
  fx.hpYou = lerp(fx.hpYou, P.hp, 0.04); fx.hpBot = lerp(fx.hpBot, E.hp, 0.04);
  text('YOU', 30, 40, 30, '#fff', { align: 'left' });
  text('ROBO RAJA', 690, 40, 30, '#fff', { align: 'right' });
  bar(30, 64, 270, 32, P.hp, Math.max(P.hp, fx.hpYou), '#2f7bff', false);
  bar(420, 64, 270, 32, E.hp / E.max * 100, Math.max(E.hp, fx.hpBot) / E.max * 100, '#ff8a1f', true);
  ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.arc(360, 76, 50, 0, 7); ctx.fill();
  ctx.fillStyle = '#0b1430'; ctx.beginPath(); ctx.arc(360, 76, 42, 0, 7); ctx.fill();
  const tm = Math.ceil(fight.time);
  text(String(tm), 360, 70, 38, tm <= 10 && fight.phase === 'fight' ? '#ff3b3b' : '#fff');
  text(`ROUND ${fight.round}/${ROUNDS}`, 360, 145, 18, '#ffd23f', { font: 'Figtree, sans-serif', weight: 800 });
  if (P.combo >= 2 && P.comboT > 0) text(`COMBO x${P.combo}`, 30, 128, 26, '#2fe6ff', { align: 'left', stroke: 6, strokeColor: '#0b1430' });
}

// ---------------------------------------------------------------- drawing: camera preview
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24]];
function drawSkeleton(map, k) {
  ctx.lineCap = 'round';
  for (const [a, b] of BONES) {
    const pa = pose[a], pb = pose[b];
    if ((pa.visibility ?? 1) < 0.5 || (pb.visibility ?? 1) < 0.5) continue;
    const A = map(pa), B = map(pb);
    ctx.strokeStyle = (a === 13 || b === 15 || a === 11 && b === 13) ? '#2f7bff' : (a === 14 || b === 16 || a === 12 && b === 14) ? '#ff8a1f' : '#2fe6ff';
    ctx.lineWidth = 6 * k; ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
  }
  for (const i of [0, 15, 16]) { const p = pose[i]; if ((p.visibility ?? 1) < 0.5) continue; const q = map(p); ctx.fillStyle = i === 0 ? '#ffd23f' : '#fff'; ctx.beginPath(); ctx.arc(q.x, q.y, (i === 0 ? 8 : 11) * k, 0, 7); ctx.fill(); }
}
function drawCamInset() {
  if (mode !== 'camera') return;
  const bx = 486, by = 150, bw = 210, bh = 280;
  ctx.save();
  rr(bx, by, bw, bh, 22); ctx.fillStyle = '#000'; ctx.fill(); ctx.clip();
  let vw = video.videoWidth, vh = video.videoHeight, map = null;
  if (camOk && vw && vh) {
    const k = Math.max(bw / vw, bh / vh), dw = vw * k, dh = vh * k, ox = bx + (bw - dw) / 2, oy = by + (bh - dh) / 2;
    ctx.save(); ctx.translate(ox + dw, oy); ctx.scale(-1, 1); ctx.drawImage(video, 0, 0, dw, dh); ctx.restore();
    map = (p) => ({ x: ox + (1 - p.x) * dw, y: oy + p.y * dh });
  }
  if (map && pose) drawSkeleton(map, 1);
  if (!pose) text(landmarker ? 'Step into view' : 'Loading…', bx + bw / 2, by + bh / 2, 22, '#fff', { font: 'Figtree, sans-serif', weight: 800 });
  ctx.restore();
  ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 5; rr(bx, by, bw, bh, 22); ctx.stroke();
  // live action readout
  const st = [];
  if (camIn.block) st.push('BLOCK'); else if (camIn.dodge) st.push(camIn.dodge < 0 ? '◀ LEAN' : 'LEAN ▶');
  const lbl = actionTag.t > 0 ? actionTag.text : st[0] || (pose ? 'TRACKING' : '');
  if (lbl) { ctx.fillStyle = 'rgba(11,20,48,.9)'; rr(bx, by + bh + 10, bw, 44, 14); ctx.fill(); text(lbl, bx + bw / 2, by + bh + 32, 22, actionTag.t > 0 ? '#ffd23f' : '#2fe6ff'); }
  // lean meter
  const m = Math.max(-1, Math.min(1, camIn.lean / 0.8));
  ctx.fillStyle = 'rgba(255,255,255,.2)'; rr(bx, by + bh + 64, bw, 10, 5); ctx.fill();
  ctx.fillStyle = camIn.dodge ? '#ffd23f' : '#fff'; ctx.beginPath(); ctx.arc(bx + bw / 2 + m * bw / 2, by + bh + 69, 10, 0, 7); ctx.fill();
}

// ---------------------------------------------------------------- drawing: overlays
function drawOverlays(dt) {
  // particles
  for (const p of fx.parts) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 900 * dt; p.vx *= 0.97; }
  fx.parts = fx.parts.filter((p) => p.life > 0);
  for (const p of fx.parts) { ctx.globalAlpha = Math.max(0, p.life / p.max); ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (p.life / p.max + 0.3), 0, 7); ctx.fill(); }
  ctx.globalAlpha = 1;
  for (const p of fx.pops) { p.life -= dt; p.y -= 60 * dt; }
  fx.pops = fx.pops.filter((p) => p.life > 0);
  for (const p of fx.pops) {
    const age = p.max - p.life, sc = age < 0.12 ? lerp(1.6, 1, age / 0.12) : 1;
    ctx.globalAlpha = Math.min(1, p.life / 0.25);
    text(p.str, p.x, p.y, p.size * sc, p.color, { stroke: Math.max(6, p.size / 8), strokeColor: '#0b1430' });
  }
  ctx.globalAlpha = 1;
  // red hurt vignette
  if (fx.red > 0.02) {
    const g = ctx.createRadialGradient(360, 640, 250, 360, 640, 820);
    g.addColorStop(0, 'rgba(255,0,0,0)'); g.addColorStop(1, `rgba(255,20,20,${fx.red})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  // big centre text
  const b = fx.bigText;
  if (b) {
    b.t += dt;
    const life = b.stay ? 99 : 1.9;
    if (b.t > life) fx.bigText = null;
    else {
      const sc = b.t < 0.2 ? lerp(2, 1, b.t / 0.2) : 1, a = b.stay ? 1 : Math.min(1, (life - b.t) / 0.3);
      ctx.globalAlpha = a;
      b.lines.forEach((l, i) => text(l, 360, (b.stay ? 560 : 600) + i * 96, (i ? 54 : 104) * sc, i ? '#fff' : (b.color || '#fff'), { stroke: 14, strokeColor: '#0b1430' }));
      ctx.globalAlpha = 1;
    }
  }
}

function drawStats() {
  const P = fight.player;
  const acc = P.thrown ? Math.round(P.landed / P.thrown * 100) : 0;
  const rows = [['Punches landed', `${P.landed}/${P.thrown} (${acc}%)`], ['Best combo', `x${P.maxCombo}`], ['Dodges', P.dodges], ['Blocks', P.blocks]];
  ctx.fillStyle = 'rgba(6,11,29,.82)'; rr(110, 760, 500, 230, 26); ctx.fill();
  rows.forEach(([k, v], i) => { text(k, 140, 800 + i * 50, 26, '#cfd6ee', { align: 'left', font: 'Figtree, sans-serif', weight: 700 }); text(String(v), 580, 800 + i * 50, 28, '#ffd23f', { align: 'right', font: 'Figtree, sans-serif', weight: 800 }); });
}

function drawReadyPrompt(time) {
  const lines = !landmarker ? ['Getting the camera ready…'] : !camIn.present ? ['Step back until your head,', 'shoulders and hands', 'are in the camera box'] : camIn.frame !== 'ok' && camIn.frame !== 'handsOut' ? [FRAME_HINT[camIn.frame], 'then raise both hands', 'by your face to start'] : ['Raise both hands', 'by your face to start'];
  ctx.fillStyle = 'rgba(6,11,29,.78)'; rr(60, 520, 600, 90 + lines.length * 58, 30); ctx.fill();
  lines.forEach((l, i) => text(l, 360, 575 + i * 58, 40, i === 0 ? '#ffd23f' : '#fff', { font: 'Figtree, sans-serif', weight: 800 }));
  if (camIn.present && landmarker) {
    ctx.fillStyle = 'rgba(255,255,255,.2)'; rr(160, 575 + lines.length * 58, 400, 16, 8); ctx.fill();
    ctx.fillStyle = '#ffd23f'; rr(160, 575 + lines.length * 58, 400 * Math.min(1, readyHold / 0.7), 16, 8); ctx.fill();
  }
  text('or tap the screen', 360, 760 + lines.length * 20, 24, '#9fb3d9', { font: 'Figtree, sans-serif', weight: 700 });
}

function drawCenterNote(lines) {
  ctx.fillStyle = 'rgba(6,11,29,.82)'; rr(80, 540, 560, 70 + lines.length * 56, 30); ctx.fill();
  lines.forEach((l, i) => text(l, 360, 590 + i * 56, i ? 32 : 46, i ? '#fff' : '#ffd23f', i ? { font: 'Figtree, sans-serif', weight: 800 } : {}));
}
function drawFrameHint() {
  ctx.fillStyle = 'rgba(214,40,57,.85)'; rr(30, 186, 440, 50, 16); ctx.fill();
  text(FRAME_HINT[camIn.frame], 250, 211, 24, '#fff', { font: 'Figtree, sans-serif', weight: 800 });
}

// ---------------------------------------------------------------- camera + pose
async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('nocam');
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }, audio: false });
  video.srcObject = stream;
  await video.play().catch(() => {});
  camOk = true;
}
async function loadPose() {
  const vision = await import(`${MP_URL}/vision_bundle.mjs`);
  const files = await vision.FilesetResolver.forVisionTasks(`${MP_URL}/wasm`);
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
  try { landmarker = await vision.PoseLandmarker.createFromOptions(files, opts('GPU')); }
  catch (e) { landmarker = await vision.PoseLandmarker.createFromOptions(files, opts('CPU')); }
}
function detect(now) {
  if (!landmarker || !camOk || video.readyState < 2) return;
  if (video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  let r;
  try { r = landmarker.detectForVideo(video, now); } catch (e) { return; }
  pose = r.landmarks?.[0] || null; worldPose = r.worldLandmarks?.[0] || null;
  const asp = (video.videoWidth || 4) / (video.videoHeight || 3);
  const o = reader.update(pose, worldPose, now / 1000, asp);
  // latch punches until the game reads them
  camIn.punchL ||= o.punchL; camIn.punchR ||= o.punchR;
  camIn.dodge = o.dodge; camIn.block = o.block; camIn.present = o.present; camIn.lean = o.lean; camIn.frame = o.frame;
}

// ---------------------------------------------------------------- input
function readInput() {
  const kDodge = (keyIn.dodgeR ? 1 : 0) - (keyIn.dodgeL ? 1 : 0);
  const inp = {
    punchL: camIn.punchL || keyIn.punchL, punchR: camIn.punchR || keyIn.punchR,
    dodge: kDodge || camIn.dodge, block: keyIn.block || camIn.block,
  };
  camIn.punchL = camIn.punchR = keyIn.punchL = keyIn.punchR = false;
  return inp;
}
const KEYS = { KeyA: 'punchL', KeyF: 'punchL', KeyD: 'punchR', KeyJ: 'punchR', ArrowLeft: 'dodgeL', ArrowRight: 'dodgeR', Space: 'block', KeyS: 'block', ArrowDown: 'block' };
addEventListener('keydown', (e) => {
  const k = KEYS[e.code]; if (!k) return;
  if (mode === 'menu') return;
  e.preventDefault();
  if (e.repeat && k.startsWith('punch')) return;
  keyIn[k] = true;
  if (fight.phase === 'ready' && mode !== 'test') beginFight();
});
addEventListener('keyup', (e) => { const k = KEYS[e.code]; if (k && !k.startsWith('punch')) keyIn[k] = false; });
function holdBtn(id, key) {
  const b = $(id);
  const on = (e) => { e.preventDefault(); keyIn[key] = true; b.classList.add('on'); };
  const off = () => { keyIn[key] = false; b.classList.remove('on'); };
  b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointerleave', off); b.addEventListener('pointercancel', off);
}
function tapBtn(id, key) {
  const b = $(id);
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); keyIn[key] = true; b.classList.add('on'); setTimeout(() => b.classList.remove('on'), 120); });
}
tapBtn('tPL', 'punchL'); tapBtn('tPR', 'punchR');
holdBtn('tDL', 'dodgeL'); holdBtn('tDR', 'dodgeR'); holdBtn('tB', 'block');
cv.addEventListener('pointerdown', () => { if (mode !== 'menu' && mode !== 'test' && fight.phase === 'ready') beginFight(); });


// ---------------------------------------------------------------- tracking test
function startTest() {
  mode = 'test'; fight = new Fight(); fx.bigText = null;
  Object.assign(test, { step: 0, hold: 0, counts: { L: 0, R: 0, leanL: 0, leanR: 0, block: 0 }, got: [], flash: {}, done: false, cal: null, prevDodge: 0, prevBlock: false });
  reader.startLearning();
  $('testBar').classList.remove('hidden'); $('btnSkip').classList.remove('hidden');
}
function nextStep(passed) {
  test.got[test.step] = passed; test.hold = 0; test.step++;
  if (test.step >= TEST_STEPS.length) { test.done = true; test.cal = reader.finishLearning(); $('btnSkip').classList.add('hidden'); Sound.bell(); }
  else Sound.beep(true);
}
function updateTest(dt, inp) {
  const c = test.counts, f = test.flash;
  for (const k in f) f[k] -= dt;
  const mark = (k) => { c[k]++; f[k] = 0.6; };
  if (inp.punchL) { mark('L'); Sound.whoosh(); }
  if (inp.punchR) { mark('R'); Sound.whoosh(); }
  if (inp.dodge && inp.dodge !== test.prevDodge) { mark(inp.dodge < 0 ? 'leanL' : 'leanR'); Sound.dodge(); }
  test.prevDodge = inp.dodge;
  if (inp.block && !test.prevBlock) { mark('block'); Sound.clank(); }
  test.prevBlock = inp.block;
  if (test.done) return;
  const st = TEST_STEPS[test.step];
  if (st.id === 'frame') { test.hold = camIn.frame === 'ok' ? test.hold + dt : 0; if (test.hold > 1) nextStep(true); return; }
  if (st.id === 'block') { test.hold = inp.block ? test.hold + dt : 0; if (test.hold > 0.6) nextStep(true); return; }
  // counts from the moment the step started
  if (test.hold === 0) test.base = { ...c };
  test.hold += dt;
  if (c[st.id] - test.base[st.id] >= st.need) nextStep(true);
}
function drawTestScreen() {
  ctx.fillStyle = 'rgba(6,11,29,.9)'; ctx.fillRect(0, 0, 720, 1280);
  text('TRACKING TEST', 360, 70, 44, '#ffd23f');
  text('Check that the game sees your moves', 360, 118, 24, '#9fb3d9', { font: 'Figtree, sans-serif', weight: 700 });
  // big mirrored camera view with skeleton
  const bx = 40, by = 150, bw = 640, bh = 480;
  ctx.save(); rr(bx, by, bw, bh, 26); ctx.fillStyle = '#000'; ctx.fill(); ctx.clip();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (camOk && vw && vh) {
    const k = Math.max(bw / vw, bh / vh), dw = vw * k, dh = vh * k, ox = bx + (bw - dw) / 2, oy = by + (bh - dh) / 2;
    ctx.save(); ctx.translate(ox + dw, oy); ctx.scale(-1, 1); ctx.drawImage(video, 0, 0, dw, dh); ctx.restore();
    if (pose) drawSkeleton((p) => ({ x: ox + (1 - p.x) * dw, y: oy + p.y * dh }), 1.4);
  }
  // framing hint on the camera view
  const hint = !landmarker ? 'Loading body tracking…' : camIn.frame !== 'ok' ? FRAME_HINT[camIn.frame] : '';
  if (hint) { ctx.fillStyle = 'rgba(214,40,57,.88)'; rr(bx + 40, by + bh - 80, bw - 80, 56, 18); ctx.fill(); text(hint, 360, by + bh - 52, 28, '#fff', { font: 'Figtree, sans-serif', weight: 800 }); }
  ctx.restore();
  ctx.strokeStyle = camIn.frame === 'ok' ? '#3ddc84' : '#ffd23f'; ctx.lineWidth = 6; rr(bx, by, bw, bh, 26); ctx.stroke();
  const fps = reader.fps || 0;
  ctx.fillStyle = 'rgba(0,0,0,.6)'; rr(bx + 14, by + 14, 190, 40, 12); ctx.fill();
  text(landmarker ? `Tracking ${Math.round(fps)} fps` : 'Tracking …', bx + 109, by + 35, 20, fps >= 20 ? '#3ddc84' : fps >= 12 ? '#ffd23f' : '#ff5a6e', { font: 'Figtree, sans-serif', weight: 800 });

  // live detection lights
  const L = [['L', 'L PUNCH'], ['R', 'R PUNCH'], ['leanL', '◀ LEAN'], ['leanR', 'LEAN ▶'], ['block', 'BLOCK']];
  L.forEach(([k, lbl], i) => {
    const x = 40 + i * 130, y = 655, on = (test.flash[k] || 0) > 0 || (k === 'block' && camIn.block) || (k === 'leanL' && camIn.dodge < 0) || (k === 'leanR' && camIn.dodge > 0);
    ctx.fillStyle = on ? '#ffd23f' : 'rgba(255,255,255,.1)'; rr(x, y, 120, 92, 18); ctx.fill();
    text(lbl, x + 60, y + 32, 19, on ? '#111' : '#fff', { font: 'Figtree, sans-serif', weight: 900 });
    text(String(test.counts[k]), x + 60, y + 66, 34, on ? '#111' : '#2fe6ff');
  });

  // steps
  const y0 = 790;
  if (!test.done) {
    const st = TEST_STEPS[test.step];
    text(`Step ${test.step + 1} of ${TEST_STEPS.length}`, 360, y0, 24, '#9fb3d9', { font: 'Figtree, sans-serif', weight: 800 });
    wrapText(st.title, 360, y0 + 56, 36, '#fff', 620);
    text(st.sub, 360, y0 + 160, 24, '#9fb3d9', { font: 'Figtree, sans-serif', weight: 700 });
    let prog = 0;
    if (st.id === 'frame') prog = Math.min(1, test.hold / 1);
    else if (st.id === 'block') prog = Math.min(1, test.hold / 0.6);
    else if (test.base) prog = (test.counts[st.id] - test.base[st.id]) / st.need;
    ctx.fillStyle = 'rgba(255,255,255,.15)'; rr(160, y0 + 200, 400, 16, 8); ctx.fill();
    ctx.fillStyle = '#3ddc84'; rr(160, y0 + 200, 400 * Math.min(1, prog), 16, 8); ctx.fill();
    TEST_STEPS.forEach((_, i) => { ctx.fillStyle = i < test.step ? (test.got[i] ? '#3ddc84' : '#ff5a6e') : i === test.step ? '#ffd23f' : 'rgba(255,255,255,.2)'; ctx.beginPath(); ctx.arc(360 + (i - 2.5) * 36, y0 + 252, 10, 0, 7); ctx.fill(); });
  } else {
    const ok = test.got.filter(Boolean).length;
    text(ok === TEST_STEPS.length ? 'All moves detected' : `${ok} of ${TEST_STEPS.length} moves detected`, 360, y0, 40, ok === TEST_STEPS.length ? '#3ddc84' : '#ffd23f');
    const names = { frame: 'In the picture', L: 'Left punch', R: 'Right punch', leanL: 'Lean left', leanR: 'Lean right', block: 'Block' };
    TEST_STEPS.forEach((st, i) => {
      const x = 200 + (i % 2) * 320, y = y0 + 60 + Math.floor(i / 2) * 42, good = test.got[i];
      ctx.fillStyle = good ? '#3ddc84' : '#ff5a6e'; ctx.beginPath(); ctx.arc(x - 120, y, 9, 0, 7); ctx.fill();
      text(names[st.id] + (good ? '' : ' (skipped)'), x, y, 26, good ? '#fff' : '#ff8a9a', { font: 'Figtree, sans-serif', weight: 800 });
    });
    const fps = reader.fps || 0;
    const tip = fps && fps < 12 ? 'Tracking is slow on this phone, so punches may land late.' : ok < TEST_STEPS.length ? 'Try more light on your face, or step back a little, then test again.' : test.cal && test.cal.punches >= 3 ? 'Settings are now tuned to your moves.' : 'All moves seen. Using the standard settings.';
    text(tip, 360, y0 + 210, 23, '#9fb3d9', { font: 'Figtree, sans-serif', weight: 700 });
  }
}
function wrapText(str, x, y, size, color, maxW) {
  ctx.font = `800 ${size}px Figtree, sans-serif`;
  const words = str.split(' '), lines = []; let cur = '';
  for (const w of words) { const t = cur ? cur + ' ' + w : w; if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t; }
  lines.push(cur);
  lines.forEach((l, i) => text(l, x, y + i * size * 1.2, size, color, { font: 'Figtree, sans-serif', weight: 800 }));
}
function finishTestAndFight() {
  if (!test.done) { test.cal = reader.finishLearning(); }
  $('testBar').classList.add('hidden');
  mode = 'camera'; fight = new Fight(); readyHold = 0;
}
$('btnSkip').onclick = () => { if (!test.done) nextStep(false); };
$('btnRetest').onclick = () => { readSettings(); startTest(); };
$('btnFight').onclick = () => { Sound.unlock(); finishTestAndFight(); };

// ---------------------------------------------------------------- screens
function showMsg(t, then) {
  $('msgText').textContent = t; $('msg').classList.remove('hidden');
  $('msgBtn').onclick = () => { $('msg').classList.add('hidden'); then && then(); };
}
function toMenu() {
  mode = 'menu'; fight = new Fight();
  $('menu').classList.remove('hidden'); $('end').classList.add('hidden'); $('touch').classList.add('hidden'); $('testBar').classList.add('hidden');
  fx.bigText = null;
}
function beginFight() {
  Sound.unlock();
  readyHold = 0;
  fight.start();
  $('end').classList.add('hidden');
}
function readSettings() {
  hintsOn = $('hints').value === '1';
  reader = new GestureReader({ sensitivity: parseFloat($('sens').value) || 1 });
}
$('btnTouch').onclick = () => {
  Sound.unlock(); readSettings();
  mode = 'touch'; $('menu').classList.add('hidden'); $('touch').classList.remove('hidden');
  fight = new Fight(); beginFight();
};
$('btnCam').onclick = async () => {
  Sound.unlock(); readSettings();
  $('menu').classList.add('hidden');
  startTest();
  try { await startCamera(); }
  catch (e) {
    showMsg(window.top !== window ? 'The camera is blocked inside this preview. It works when the game is opened from its own web link, like your powercore GitHub page. You can play with buttons for now.' : 'The camera is not available. Allow camera access for this page and try again, or play with buttons.', () => { $('testBar').classList.add('hidden'); $('btnTouch').onclick(); });
    return;
  }
  if (!landmarker) {
    try { await loadPose(); }
    catch (e) { showMsg('Body tracking could not load. Check the internet connection and try again, or play with buttons.', () => { $('testBar').classList.add('hidden'); $('btnTouch').onclick(); }); return; }
  }
};
$('btnAgain').onclick = () => { fight = new Fight(); fx.bigText = null; if (mode === 'touch') { $('touch').classList.remove('hidden'); beginFight(); } else { readyHold = 0; $('end').classList.add('hidden'); } };
$('btnMenu').onclick = toMenu;

// ---------------------------------------------------------------- main loop
let last = performance.now(), time = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
  if (mode === 'camera' || mode === 'test') detect(now);
  if (mode === 'camera' || mode === 'test') camIn.lostFor = camIn.present ? 0 : camIn.lostFor + dt;

  const inp = readInput();
  // camera: hold both hands up to start
  if (mode === 'camera' && fight.phase === 'ready') {
    readyHold = camIn.block && camIn.present ? readyHold + dt : 0;
    if (readyHold > 0.7) beginFight();
  }
  if (mode === 'test') updateTest(dt, inp);
  // camera: pause the fight while the player is out of the picture
  const paused = mode === 'camera' && fight.phase === 'fight' && camIn.lostFor > 0.8;
  if (mode !== 'menu' && mode !== 'test' && !paused) handleEvents(fight.update(dt, inp));

  // smooth view motion
  const dodge = fight.phase === 'fight' ? inp.dodge : 0;
  fx.worldX = lerp(fx.worldX, -dodge * 95, 1 - Math.exp(-dt * 14));
  fx.gloveLean = lerp(fx.gloveLean, dodge, 1 - Math.exp(-dt * 14));
  fx.shake *= Math.exp(-dt * 10); fx.red *= Math.exp(-dt * 3.5); fx.white *= Math.exp(-dt * 12);
  fx.botFlinch *= Math.exp(-dt * 9); fx.glovesHit *= Math.exp(-dt * 8);
  for (const f of fx.flashes) f.life -= dt; fx.flashes = fx.flashes.filter((f) => f.life > 0);
  if (actionTag.t > 0) actionTag.t -= dt;

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.save();
  if (fx.shake > 0.5) ctx.translate((Math.random() - 0.5) * fx.shake, (Math.random() - 0.5) * fx.shake);
  drawArena(time);
  drawRobot(time, dt);
  if (mode !== 'menu' && mode !== 'test') drawPlayerGloves(inp, dt);
  ctx.restore();
  if (mode === 'test') drawTestScreen();
  else if (mode !== 'menu') {
    drawHUD(time);
    drawOverlays(dt);
    drawCamInset();
    if (fight.phase === 'ready' && mode === 'camera') drawReadyPrompt(time);
    if (fight.phase === 'over' && fight.phaseT > 1.2) drawStats();
    if (fight.phase === 'break') drawStats();
    if (paused) drawCenterNote(['Paused', FRAME_HINT[camIn.frame] || 'Step back into the picture']);
    else if (mode === 'camera' && fight.phase === 'fight' && camIn.present && camIn.frame !== 'ok' && camIn.frame !== 'handsOut') drawFrameHint();
  }
  text('Made at Aerobotix', 360, 1262, 18, 'rgba(255,255,255,.45)', { font: 'Figtree, sans-serif', weight: 700 });
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// for tests
window.__boxing = { get fight() { return fight; }, keyIn, camIn, test, get mode() { return mode; }, startTest, finishTestAndFight, get reader() { return reader; } };
}
