'use strict';
// Sons du casino (demandés par le créateur le 26 déc. 2026) : fabriqués par le navigateur, sans aucun fichier audio. Rien avant le
// premier geste du joueur (règle des navigateurs), rien dans un onglet caché ; le bouton sous la table coupe tout, retenu d'une visite
// à l'autre. window.sfx : play(nom, { at: délai en s, n: hauteur, vol }), engine(multiplicateur ou null), result(net, mise, …).
(() => {
  let ctx = null;
  let out = null;
  let hiss = null; // une seconde de bruit blanc, réutilisée
  let motor = null;
  let muted = false;
  try { muted = localStorage.getItem('casino:son') === '0'; } catch { /* navigation privée */ }
  const last = new Map(); // nom -> heure prévue, pour ne pas empiler deux fois le même son

  function unlock() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    if (!ctx) {
      ctx = new Audio();
      const limiter = ctx.createDynamicsCompressor(); // plusieurs sons ensemble ne saturent pas
      out = ctx.createGain();
      out.gain.value = 0.55;
      out.connect(limiter).connect(ctx.destination);
      hiss = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = hiss.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  }
  for (const type of ['pointerdown', 'touchend', 'keydown']) document.addEventListener(type, unlock, { capture: true, passive: true });

  // Une note : attaque brève puis extinction. to : la hauteur glisse jusque-là.
  function tone(t, f, dur, { type = 'sine', vol = 0.2, to = 0 } = {}) {
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  // Un souffle filtré : cartes, chocs, explosions.
  function noise(t, dur, f, { type = 'bandpass', q = 1, vol = 0.2, to = 0 } = {}) {
    const src = ctx.createBufferSource(); const filter = ctx.createBiquadFilter(); const g = ctx.createGain();
    src.buffer = hiss;
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(f, t);
    if (to) filter.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(g).connect(out);
    src.start(t, Math.random() * 0.4);
    src.stop(t + dur + 0.02);
  }
  const step = (f, n) => f * 2 ** (Math.min(n, 24) / 12); // n demi-tons plus haut
  const notes = (t, list, gap, dur, o) => list.forEach((f, i) => tone(t + i * gap, f, dur, o));

  const SOUNDS = {
    // interface
    tap: (t, _n, v) => tone(t, 620, 0.05, { type: 'triangle', vol: 0.09 * v }),
    error: (t, _n, v) => { for (const d of [0, 0.13]) { tone(t + d, 160, 0.11, { type: 'sawtooth', vol: 0.18 * v, to: 118 }); tone(t + d, 168, 0.11, { type: 'square', vol: 0.07 * v, to: 124 }); } tone(t, 95, 0.24, { vol: 0.26 * v, to: 48 }); }, // demande refusée
    turn: (t, _n, v) => notes(t, [660, 990], 0.11, 0.22, { vol: 0.16 * v }),
    alert: (t, _n, v) => notes(t, [880, 660, 880], 0.12, 0.16, { type: 'triangle', vol: 0.16 * v }),
    join: (t, _n, v) => notes(t, [440, 660], 0.07, 0.14, { vol: 0.13 * v }),
    tick: (t, _n, v) => tone(t, 1100, 0.04, { type: 'square', vol: 0.05 * v }),
    // argent
    chip: (t, _n, v) => { noise(t, 0.035, 3200, { q: 6, vol: 0.5 * v }); tone(t, 2100, 0.05, { vol: 0.07 * v }); noise(t + 0.045, 0.03, 4200, { q: 7, vol: 0.3 * v }); },
    coins: (t, _n, v) => [0, 0.06, 0.11, 0.17].forEach((d, i) => { tone(t + d, step(1320, i * 3), 0.18, { vol: 0.11 * v }); tone(t + d, step(2640, i * 3), 0.1, { vol: 0.04 * v }); }),
    cash: (t, _n, v) => { SOUNDS.coins(t, 0, v); notes(t + 0.2, [784, 1047, 1319], 0.07, 0.3, { type: 'triangle', vol: 0.14 * v }); },
    win: (t, _n, v) => notes(t, [523, 659, 784, 1047], 0.085, 0.32, { type: 'triangle', vol: 0.17 * v }),
    jackpot: (t, _n, v) => { notes(t, [523, 659, 784, 1047, 784, 1047, 1319, 1568], 0.09, 0.3, { type: 'triangle', vol: 0.17 * v }); SOUNDS.coins(t + 0.75, 0, v); SOUNDS.coins(t + 0.98, 0, v); },
    lose: (t, _n, v) => notes(t, [330, 277, 208], 0.13, 0.28, { type: 'triangle', vol: 0.15 * v }),
    push: (t, _n, v) => notes(t, [440, 440], 0.12, 0.14, { vol: 0.13 * v }),
    // machines à sous
    whoosh: (t, _n, v) => noise(t, 0.45, 260, { q: 1.4, vol: 0.34 * v, to: 2600 }),
    reel: (t, n, v) => { tone(t, step(150, n), 0.13, { vol: 0.34 * v, to: 62 }); noise(t, 0.035, 1700, { q: 2.5, vol: 0.3 * v }); },
    riser: (t, _n, v) => { tone(t, 220, 1.05, { type: 'sawtooth', vol: 0.07 * v, to: 880 }); noise(t, 1.05, 500, { q: 3, vol: 0.12 * v, to: 3800 }); for (let i = 0; i < 9; i++) tone(t + i * 0.11, step(330, i * 2), 0.08, { type: 'triangle', vol: 0.08 * v }); },
    count: (t, n, v) => tone(t, step(880, n % 25), 0.05, { type: 'triangle', vol: 0.08 * v }),
    blow: (t, _n, v) => { noise(t, 1.4, 500, { q: 0.7, vol: 0.75 * v, to: 1800 }); noise(t + 0.1, 1.2, 1900, { q: 2.5, vol: 0.3 * v, to: 600 }); tone(t, 90, 0.9, { vol: 0.3 * v, to: 45 }); },
    big: (t, n, v) => { const up = 2 ** (n / 12); notes(t, [523, 659, 784, 1047, 1319, 1047, 1319, 1568, 2093].map((f) => f * up), 0.095, 0.34, { type: 'triangle', vol: 0.18 * v }); tone(t, 131, 0.9, { type: 'sawtooth', vol: 0.12 * v }); noise(t, 0.5, 6000, { type: 'highpass', vol: 0.16 * v }); SOUNDS.coins(t + 0.9, 0, v); SOUNDS.coins(t + 1.2, 0, v); },
    // cartes
    card: (t, _n, v) => noise(t, 0.085, 1900, { q: 0.8, vol: 0.42 * v, to: 4200 }),
    flip: (t, _n, v) => { noise(t, 0.07, 2600, { q: 1.2, vol: 0.3 * v }); noise(t + 0.08, 0.05, 1400, { q: 2, vol: 0.35 * v }); },
    shuffle: (t, _n, v) => { for (let i = 0; i < 9; i++) noise(t + i * 0.035, 0.04, 2400 + (i % 3) * 500, { q: 2, vol: 0.26 * v }); },
    fold: (t, _n, v) => noise(t, 0.18, 1500, { q: 0.7, vol: 0.24 * v, to: 400 }),
    knock: (t, _n, v) => { for (const d of [0, 0.11]) { tone(t + d, 150, 0.07, { vol: 0.32 * v, to: 90 }); noise(t + d, 0.03, 700, { q: 2, vol: 0.2 * v }); } },
    // mines, pont, cascade
    gem: (t, n, v) => { tone(t, step(740, n), 0.22, { vol: 0.17 * v }); tone(t + 0.04, step(1480, n), 0.18, { vol: 0.07 * v }); },
    glass: (t, n, v) => { tone(t, step(1180, n * 2), 0.16, { vol: 0.14 * v }); tone(t, step(1770, n * 2), 0.09, { vol: 0.05 * v }); noise(t, 0.02, 6000, { q: 3, vol: 0.14 * v }); },
    boom: (t, _n, v) => { noise(t, 0.7, 1200, { type: 'lowpass', vol: 0.75 * v, to: 60 }); tone(t, 130, 0.55, { vol: 0.5 * v, to: 34 }); },
    shatter: (t, _n, v) => { noise(t, 0.35, 5200, { type: 'highpass', vol: 0.4 * v }); for (let i = 0; i < 7; i++) tone(t + 0.02 + i * 0.033, 2000 + ((i * 731) % 2400), 0.09, { type: 'triangle', vol: 0.07 * v }); },
    pin: (t, n, v) => { tone(t, step(660, n), 0.07, { type: 'triangle', vol: 0.13 * v }); noise(t, 0.015, 3500, { q: 4, vol: 0.12 * v }); },
    land: (t, _n, v) => { tone(t, 260, 0.12, { vol: 0.3 * v, to: 120 }); noise(t, 0.05, 900, { q: 1.5, vol: 0.25 * v }); },
    // Poulet Pressé
    cluck: (t, _n, v) => { tone(t, 560, 0.06, { type: 'square', vol: 0.07 * v, to: 880 }); tone(t + 0.07, 720, 0.09, { type: 'square', vol: 0.08 * v, to: 420 }); },
    brake: (t, _n, v) => { noise(t, 0.28, 3200, { q: 9, vol: 0.16 * v, to: 2200 }); },
    horn: (t, _n, v) => { for (const f of [311, 392]) tone(t, f, 0.55, { type: 'sawtooth', vol: 0.11 * v, to: f * 0.97 }); },
    crush: (t, _n, v) => { noise(t, 0.4, 900, { type: 'lowpass', vol: 0.8 * v, to: 90 }); tone(t, 120, 0.3, { vol: 0.5 * v, to: 40 }); notes(t + 0.05, [1175, 880, 620], 0.06, 0.12, { type: 'square', vol: 0.07 * v }); },
    // crash, roulette
    launch: (t, _n, v) => noise(t, 0.7, 300, { type: 'lowpass', vol: 0.4 * v, to: 2400 }),
    pop: (t, _n, v) => tone(t, 500, 0.09, { vol: 0.16 * v, to: 1100 }),
    ball: (t, _n, v) => { noise(t, 0.018, 2800, { q: 5, vol: 0.34 * v }); tone(t, 1500, 0.02, { type: 'triangle', vol: 0.05 * v }); },
    bell: (t, _n, v) => { tone(t, 1245, 0.6, { vol: 0.14 * v }); tone(t, 1867, 0.4, { vol: 0.05 * v }); },
    // casse
    key: (t, n, v) => tone(t, step(600, n), 0.07, { type: 'square', vol: 0.07 * v }),
    drill: (t, _n, v) => { for (let i = 0; i < 8; i++) { tone(t + i * 0.04, 120 + (i % 2) * 40, 0.05, { type: 'sawtooth', vol: 0.12 * v }); noise(t + i * 0.04, 0.035, 2600, { q: 3, vol: 0.14 * v }); } },
    unlock: (t, _n, v) => { noise(t, 0.04, 1800, { q: 4, vol: 0.45 * v }); noise(t + 0.12, 0.06, 900, { q: 3, vol: 0.5 * v }); notes(t + 0.2, [587, 880], 0.08, 0.25, { type: 'triangle', vol: 0.14 * v }); },
    alarm: (t, _n, v) => { for (let i = 0; i < 4; i++) tone(t + i * 0.16, i % 2 ? 660 : 880, 0.15, { type: 'square', vol: 0.09 * v }); },
    // chaos
    freeze: (t, _n, v) => { noise(t, 0.3, 7000, { type: 'highpass', vol: 0.18 * v }); notes(t, [1760, 1568, 1319], 0.05, 0.25, { vol: 0.09 * v }); },
    swap: (t, _n, v) => { tone(t, 300, 0.18, { vol: 0.16 * v, to: 900 }); tone(t + 0.16, 900, 0.18, { vol: 0.16 * v, to: 300 }); },
    slap: (t, _n, v) => { noise(t, 0.12, 1100, { q: 0.8, vol: 0.7 * v }); tone(t, 190, 0.1, { vol: 0.25 * v, to: 80 }); },
    magic: (t, _n, v) => notes(t, [784, 988, 1175, 1568, 1976], 0.045, 0.2, { vol: 0.1 * v }),
    cry: (t, _n, v) => notes(t, [988, 1319, 1976], 0.06, 0.2, { type: 'square', vol: 0.08 * v }),
    // échecs, puissance 4, pierre-feuille-ciseaux
    move: (t, _n, v) => { noise(t, 0.04, 800, { q: 2.5, vol: 0.55 * v }); tone(t, 210, 0.07, { vol: 0.22 * v, to: 130 }); },
    capture: (t, _n, v) => { SOUNDS.move(t, 0, v); SOUNDS.move(t + 0.07, 0, v * 1.2); },
    check: (t, _n, v) => { SOUNDS.move(t, 0, v); notes(t + 0.08, [988, 740], 0.08, 0.2, { type: 'triangle', vol: 0.14 * v }); },
    disc: (t, _n, v) => { tone(t, 420, 0.09, { type: 'triangle', vol: 0.26 * v, to: 250 }); noise(t, 0.03, 1500, { q: 3, vol: 0.3 * v }); tone(t + 0.1, 330, 0.05, { type: 'triangle', vol: 0.1 * v }); },
    thump: (t, _n, v) => tone(t, 170, 0.11, { vol: 0.3 * v, to: 80 }),
  };

  function play(name, { at = 0, n = 0, vol = 1 } = {}) {
    if (muted || !ctx || ctx.state !== 'running' || document.hidden || !SOUNDS[name]) return;
    const t = ctx.currentTime + Math.max(0, at);
    if (Math.abs(t - (last.get(name) ?? -1)) < 0.025) return;
    last.set(name, t);
    SOUNDS[name](t + 0.005, n, vol);
  }
  // Le moteur de la fusée : un grondement qui monte avec le multiplicateur. null : coupé.
  function engine(mult) {
    if (mult === null || muted || !ctx || ctx.state !== 'running' || document.hidden) {
      if (motor) { motor.g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.03); motor.o.stop(ctx.currentTime + 0.2); motor = null; }
      return;
    }
    if (!motor) {
      const o = ctx.createOscillator(); const f = ctx.createBiquadFilter(); const g = ctx.createGain();
      o.type = 'sawtooth';
      f.type = 'lowpass';
      g.gain.value = 0.0001;
      g.gain.setTargetAtTime(0.07, ctx.currentTime, 0.2);
      o.connect(f).connect(g).connect(out);
      o.start();
      motor = { o, f, g };
    }
    const pitch = 62 * Math.min(100, mult) ** 0.45;
    motor.o.frequency.setTargetAtTime(pitch, ctx.currentTime, 0.05);
    motor.f.frequency.setTargetAtTime(pitch * 5, ctx.currentTime, 0.05);
  }
  // Fin d'une partie : net du joueur, sa mise, et pour une partie à 0 si elle est perdue.
  function result(net, bet, { at = 0, lost = net < 0, jackpot = false } = {}) {
    play(jackpot || (bet > 0 && net >= bet * 9) ? 'jackpot' : net > 0 || (!bet && !lost) ? 'win' : lost ? 'lose' : 'push', { at });
  }

  function mark() {
    document.documentElement.classList.toggle('muted', muted);
    for (const b of document.querySelectorAll('[data-sound]')) b.setAttribute('aria-pressed', String(!muted));
  }
  // Un clic sur le bouton du son, ou un petit bruit pour les réglages de mise.
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-sound]')) {
      muted = !muted;
      try { localStorage.setItem('casino:son', muted ? '0' : '1'); } catch { /* navigation privée */ }
      mark();
      if (muted) engine(null); else { unlock(); play('coins'); }
      return;
    }
    if (e.target.closest?.('.casino :is(.cs-chip, .cs-mini, .cs-seg label, .du-picker button)')) play('tap');
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) engine(null); });
  document.addEventListener('DOMContentLoaded', mark);
  window.sfx = { play, engine, result, mark };
})();
