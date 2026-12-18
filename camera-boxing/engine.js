// Fight rules for Camera Boxing. Pure logic: no DOM, no drawing.
// Input each tick: { punchL, punchR, dodge (-1 left / 0 / 1 right), block }
// Output: events the renderer turns into effects and sounds.

export const ROUND_TIME = 60;
export const ROUNDS = 3;
export const ENEMY_HP = 150;

// Opponent attacks. `side` is where the glove comes from on screen.
// safe: which dodge directions avoid it. blockTakes: share of damage taken while blocking.
export const ATTACKS = {
  hookL:    { name: 'Left hook',    side: -1, dmg: 12, safe: [1],      blockTakes: 0.25, hint: 'DODGE →' },
  hookR:    { name: 'Right hook',   side: 1,  dmg: 12, safe: [-1],     blockTakes: 0.25, hint: '← DODGE' },
  straight: { name: 'Straight',     side: 0,  dmg: 10, safe: [-1, 1], blockTakes: 0,    hint: 'BLOCK!' },
  super:    { name: 'Rocket punch', side: 0,  dmg: 22, safe: [-1, 1], blockTakes: 0.5,  hint: 'LEAN AWAY!' },
};

const LEVEL = [
  // per round: windup time, gap between attacks, guard chance, super chance
  // parry: chance he blocks a punch thrown while he is just standing ready
  { windup: 1.05, gap: [1.3, 2.4], guard: 0.2, superP: 0, parry: 0.35 },
  { windup: 0.85, gap: [1.0, 2.0], guard: 0.3, superP: 0.18, parry: 0.5 },
  { windup: 0.68, gap: [0.8, 1.6], guard: 0.38, superP: 0.25, parry: 0.6 },
];

export function makeRng(seed = Date.now() % 2147483647) {
  let s = seed % 2147483647; if (s <= 0) s += 2147483646;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export class Fight {
  constructor(rng = Math.random) {
    this.rng = rng;
    this.reset();
  }

  reset() {
    this.phase = 'ready';    // ready | intro | fight | break | over
    this.round = 1;
    this.time = ROUND_TIME;
    this.phaseT = 0;
    this.result = null;      // 'win' | 'lose'
    this.how = '';
    this.player = { hp: 100, stun: 0, cd: 0, combo: 0, comboT: 0, maxCombo: 0,
      thrown: 0, landed: 0, dodges: 0, blocks: 0, hitsTaken: 0, lastHand: 0, punchT: { L: 0, R: 0 } };
    this.enemy = { hp: ENEMY_HP, max: ENEMY_HP, state: 'idle', t: 0, dur: 1.5, attack: null, hurtT: 0, guardT: 0 };
    this.events = [];
  }

  start() { // from the ready screen
    this.reset();
    this.phase = 'intro'; this.phaseT = 0;
    this.emit('roundIntro', { round: 1 });
  }

  emit(type, data = {}) { this.events.push({ type, ...data }); }
  lvl() { return LEVEL[Math.min(LEVEL.length - 1, this.round - 1)]; }
  rand(a, b) { return a + (b - a) * this.rng(); }

  enemySet(state, dur) { const e = this.enemy; e.state = state; e.t = 0; e.dur = dur; }

  update(dt, inp) {
    this.events = [];
    const P = this.player, E = this.enemy;
    this.phaseT += dt;
    for (const k of ['L', 'R']) P.punchT[k] = Math.max(0, P.punchT[k] - dt);

    if (this.phase === 'intro') {
      if (this.phaseT >= 2.2) { this.phase = 'fight'; this.phaseT = 0; this.enemySet('idle', 1.2); this.emit('bell'); this.emit('fight'); }
      return this.events;
    }
    if (this.phase === 'break') {
      if (this.phaseT >= 3) {
        this.round++; this.time = ROUND_TIME; this.phase = 'intro'; this.phaseT = 0;
        this.emit('roundIntro', { round: this.round });
      }
      return this.events;
    }
    if (this.phase !== 'fight') return this.events;

    // ---- clock ----
    this.time -= dt;
    if (this.time <= 0) { this.time = 0; return this.endRound(); }

    // ---- player ----
    P.stun = Math.max(0, P.stun - dt);
    P.cd = Math.max(0, P.cd - dt);
    P.comboT -= dt;
    if (P.comboT <= 0 && P.combo) P.combo = 0;
    for (const hand of ['L', 'R']) {
      const pressed = hand === 'L' ? inp.punchL : inp.punchR;
      if (!pressed || P.stun > 0 || P.cd > 0 || inp.block) continue;
      P.cd = 0.14; P.thrown++; P.punchT[hand] = 0.22;
      this.emit('punch', { hand });
      this.resolvePunch(hand, inp);
    }

    // ---- enemy ----
    E.t += dt;
    E.hurtT = Math.max(0, E.hurtT - dt);
    const L = this.lvl();
    switch (E.state) {
      case 'idle':
        if (E.t >= E.dur) {
          if (this.rng() < L.guard) { this.enemySet('guard', this.rand(0.8, 1.5)); this.emit('enemyGuard'); }
          else this.startAttack();
        }
        break;
      case 'guard':
        if (E.t >= E.dur) this.startAttack();
        break;
      case 'windup':
        if (E.t >= E.dur) { this.enemySet('strike', 0.16); this.emit('enemyStrike', { attack: E.attack }); }
        break;
      case 'strike':
        if (E.t >= E.dur) this.resolveAttack(inp);
        break;
      case 'recover':
      case 'taunt':
      case 'dizzy':
      case 'hurt':
        if (E.t >= E.dur) this.enemySet('idle', this.rand(...L.gap));
        break;
    }
    return this.events;
  }

  startAttack() {
    const L = this.lvl(), E = this.enemy;
    E.idleHits = 0;
    let key;
    if (this.rng() < L.superP) key = 'super';
    else { const r = this.rng(); key = r < 0.36 ? 'hookL' : r < 0.72 ? 'hookR' : 'straight'; }
    E.attack = key;
    const w = key === 'super' ? L.windup + 0.45 : L.windup;
    this.enemySet('windup', w);
    this.emit('enemyWindup', { attack: key, time: w });
  }

  resolvePunch(hand, inp) {
    const P = this.player, E = this.enemy;
    const x = hand === 'L' ? -1 : 1;
    if (E.state === 'guard' || E.state === 'taunt' || (E.state === 'idle' && this.rng() < this.lvl().parry)) {
      // Opponent blocks: small chip damage
      if (E.state === 'idle') { this.enemySet('guard', 0.6); this.emit('enemyGuard'); }
      this.damageEnemy(1);
      P.combo = 0;
      this.emit('enemyBlocked', { hand, x });
      return;
    }
    const counter = E.state === 'dizzy' || E.state === 'recover';
    let dmg = 3 + Math.floor(this.rng() * 2); // 3-4
    if (counter) dmg *= 2;                     // dodge or block first, then hit back: 6-8
    if (P.comboT > 0) P.combo++; else P.combo = 1;
    P.comboT = 1.3;
    if (P.combo >= 3) dmg += Math.min(3, P.combo - 2);
    if (E.state === 'windup') dmg = 1; // he is braced for his own swing: defend first, then hit back
    P.maxCombo = Math.max(P.maxCombo, P.combo);
    P.landed++;
    // A long combo during his wind-up knocks the attack out of him
    if (E.state === 'windup' && P.combo >= 5 && E.attack !== 'super') {
      this.enemySet('hurt', 0.35);
      this.emit('interrupt');
    }
    // Hit while just standing ready: he flinches, and soon covers up
    if (E.state === 'idle') {
      E.idleHits = (E.idleHits || 0) + 1;
      if (E.idleHits >= 3) { E.idleHits = 0; this.enemySet('guard', this.rand(0.7, 1.1)); this.emit('enemyGuard'); }
    }
    E.hurtT = 0.25;
    this.emit('enemyHit', { hand, x, dmg, counter, combo: P.combo });
    this.damageEnemy(dmg);
  }

  resolveAttack(inp) {
    const P = this.player, E = this.enemy, A = ATTACKS[E.attack];
    if (inp.dodge && A.safe.includes(inp.dodge)) {
      P.dodges++;
      this.emit('dodged', { attack: E.attack, dir: inp.dodge });
      this.enemySet('dizzy', E.attack === 'super' ? 1.8 : 1.1);
      this.emit('enemyDizzy');
      return;
    }
    if (inp.block) {
      const dmg = Math.round(A.dmg * A.blockTakes);
      P.blocks++;
      this.emit('playerBlocked', { attack: E.attack, dmg });
      if (dmg) this.damagePlayer(dmg, true);
      this.enemySet('recover', 0.5);
      return;
    }
    P.hitsTaken++; P.combo = 0;
    P.stun = 0.35;
    this.emit('playerHit', { attack: E.attack, dmg: A.dmg, side: A.side, wrongDodge: !!inp.dodge });
    this.damagePlayer(A.dmg, false);
    if (this.phase === 'fight') this.enemySet('taunt', 0.6); // he just landed one: no opening
  }

  damageEnemy(d) {
    const E = this.enemy;
    E.hp = Math.max(0, E.hp - d);
    if (E.hp <= 0) this.finish('win', 'KO');
  }

  damagePlayer(d) {
    const P = this.player;
    P.hp = Math.max(0, P.hp - d);
    if (P.hp <= 0) this.finish('lose', 'KO');
  }

  endRound() {
    if (this.round >= ROUNDS) {
      const P = this.player, E = this.enemy;
      this.finish(P.hp / 100 >= E.hp / ENEMY_HP ? 'win' : 'lose', 'Decision');
      return this.events;
    }
    this.phase = 'break'; this.phaseT = 0;
    // Short rest: both recover a little
    this.player.hp = Math.min(100, this.player.hp + 12);
    this.enemy.hp = Math.min(ENEMY_HP, this.enemy.hp + 10);
    this.player.combo = 0;
    this.enemySet('idle', 1);
    this.emit('bell');
    this.emit('roundEnd', { round: this.round });
    return this.events;
  }

  finish(result, how) {
    if (this.phase === 'over') return;
    this.phase = 'over'; this.phaseT = 0;
    this.result = result; this.how = how;
    if (result === 'win') this.enemySet('ko', 99); else this.enemySet('idle', 99);
    this.emit('bell');
    this.emit('over', { result, how });
  }
}
