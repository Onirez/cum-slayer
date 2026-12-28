'use strict';
// Effets des machines à sous : des particules dessinées sur une toile posée par-dessus la machine, et de quoi animer. slots.js
// décide quand ; ici, seulement comment. Rien pour qui demande moins d'animations.
(() => {
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const TAU = Math.PI * 2;
  const MAX = 420; // particules à l'écran : un téléphone doit suivre
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (list) => list[Math.floor(Math.random() * list.length)];

  // Une promesse sur une animation image par image ; un onglet caché ne la bloque pas.
  function tween(ms, fn) {
    if (calm.matches || ms <= 0) { fn(1); return Promise.resolve(); }
    return new Promise((done) => {
      const start = performance.now();
      let over = false;
      const end = () => { if (over) return; over = true; fn(1); done(); };
      const frame = (now) => {
        if (over) return;
        const t = Math.min(1, (now - start) / ms);
        if (t >= 1) return end();
        fn(t);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      setTimeout(end, ms + 250);
    });
  }
  // element.animate, qui rend une promesse et ne reste jamais en suspens.
  function anim(el, frames, options) {
    if (calm.matches || !el.animate) return Promise.resolve();
    const a = el.animate(frames, options);
    const most = (options.duration || 0) + (options.delay || 0) + 300;
    return Promise.race([a.finished, new Promise((r) => { setTimeout(r, most); })]).catch(() => {});
  }
  const shake = (el, force = 8, ms = 420) => anim(el, Array.from({ length: 11 }, (_, i) => ({ translate: i === 0 || i === 10 ? '0 0' : `${rnd(-force, force) * (1 - i / 11)}px ${rnd(-force, force) * (1 - i / 11)}px` })), { duration: ms });

  const DRAW = {
    spark(g, p) { g.fillStyle = p.color; g.beginPath(); g.moveTo(0, -p.size); g.quadraticCurveTo(0, 0, p.size, 0); g.quadraticCurveTo(0, 0, 0, p.size); g.quadraticCurveTo(0, 0, -p.size, 0); g.quadraticCurveTo(0, 0, 0, -p.size); g.fill(); },
    dot(g, p) { g.fillStyle = p.color; g.beginPath(); g.arc(0, 0, p.size, 0, TAU); g.fill(); },
    // Une pièce qui tourne sur elle-même : sa largeur suit son angle.
    coin(g, p) {
      g.scale(Math.max(0.12, Math.abs(Math.cos(p.spin))), 1);
      g.fillStyle = '#b7791f'; g.beginPath(); g.arc(0, 0, p.size, 0, TAU); g.fill();
      g.fillStyle = '#ffd75e'; g.beginPath(); g.arc(0, 0, p.size * 0.78, 0, TAU); g.fill();
      g.fillStyle = '#b7791f'; g.fillRect(-p.size * 0.14, -p.size * 0.45, p.size * 0.28, p.size * 0.9);
    },
    shard(g, p) { g.fillStyle = p.color; g.beginPath(); g.moveTo(0, -p.size); g.lineTo(p.size * 0.6, 0); g.lineTo(0, p.size * 0.7); g.lineTo(-p.size * 0.7, -p.size * 0.1); g.fill(); g.fillStyle = '#fff8'; g.beginPath(); g.moveTo(0, -p.size); g.lineTo(p.size * 0.2, -p.size * 0.1); g.lineTo(-p.size * 0.3, -p.size * 0.2); g.fill(); },
    confetti(g, p) { g.scale(1, Math.cos(p.spin)); g.fillStyle = p.color; g.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size); },
    straw(g, p) { g.fillStyle = p.color; g.fillRect(-p.size, -1.2, p.size * 2, 2.4); },
    snow(g, p) { g.fillStyle = '#fff'; g.beginPath(); g.arc(0, 0, p.size, 0, TAU); g.fill(); },
    ring(g, p) { g.strokeStyle = p.color; g.lineWidth = p.width; g.beginPath(); g.arc(0, 0, p.size, 0, TAU); g.stroke(); },
    wind(g, p) { const fade = g.createLinearGradient(-p.size, 0, p.size, 0); fade.addColorStop(0, '#fff0'); fade.addColorStop(1, '#fffc'); g.strokeStyle = fade; g.lineWidth = p.width; g.lineCap = 'round'; g.beginPath(); g.moveTo(-p.size, 0); g.quadraticCurveTo(0, p.bend, p.size, 0); g.stroke(); },
  };
  // L'air de chaque machine, au repos comme pendant le tour.
  const AIR = {
    cochons: () => ({ kind: 'straw', color: pick(['#ffd75e99', '#e6a94f88', '#8dc26f88']), size: rnd(3, 7), x: rnd(-0.1, 1), y: -0.05, vx: rnd(10, 34), vy: rnd(16, 40), turn: rnd(-2, 2), sway: rnd(8, 22) }),
    minuit: () => ({ kind: 'snow', size: rnd(1, 3.2), x: rnd(0, 1), y: -0.05, vx: rnd(-8, 8), vy: rnd(18, 52), turn: 0, sway: rnd(6, 20), alpha: rnd(0.45, 0.95) }),
    tresor: () => ({ kind: 'spark', color: pick(['#ffd75e', '#fff4c2', '#c9a6ff']), size: rnd(2, 6), x: rnd(0, 1), y: rnd(0, 1), vx: 0, vy: rnd(-9, -3), turn: 0, sway: 0, life: rnd(1, 2.2), twinkle: true }),
  };
  const AIR_EVERY = { cochons: 0.35, minuit: 0.09, tresor: 0.16 };

  // La toile d'une machine. host : son cadre (position relative).
  function stage(host) {
    const canvas = document.createElement('canvas');
    canvas.className = 'sl-fx';
    canvas.setAttribute('aria-hidden', 'true');
    host.append(canvas);
    const g = canvas.getContext('2d');
    let list = [];
    let air = null;
    let due = 0;
    let running = false;
    let last = 0;
    let w = 0;
    let h = 0;
    let rain = 0; // pièces par seconde
    let owed = 0;

    function size() {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const [nw, nh] = [canvas.clientWidth, canvas.clientHeight];
      if (nw === w && nh === h) return;
      [w, h] = [nw, nh];
      canvas.width = w * ratio; canvas.height = h * ratio;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    function add(p) {
      if (list.length >= MAX) return;
      list.push({ age: 0, life: 1, vx: 0, vy: 0, gravity: 0, drag: 0, turn: 0, angle: 0, spin: rnd(0, TAU), flip: 0, grow: 0, alpha: 1, ...p });
    }
    function frame(now) {
      if (!canvas.isConnected) { running = false; return; }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      size();
      if (air && !document.hidden) {
        due += dt;
        while (due > AIR_EVERY[air]) { due -= AIR_EVERY[air]; const p = AIR[air](); add({ life: 9, ...p, x: p.x * w, y: p.y * h }); }
      }
      if (rain) { owed += rain * dt; while (owed >= 1) { owed -= 1; add({ kind: 'coin', x: rnd(0, w), y: -14, vx: rnd(-30, 30), vy: rnd(60, 220), gravity: 520, size: rnd(6, 13), flip: rnd(5, 13), life: 2.4 }); } }
      g.clearRect(0, 0, w, h);
      list = list.filter((p) => {
        p.age += dt;
        if (p.age >= p.life || p.y > h + 40) return false;
        p.vy += p.gravity * dt;
        if (p.drag) { p.vx *= 1 - p.drag * dt; p.vy *= 1 - p.drag * dt; }
        p.x += (p.vx + (p.sway ? Math.sin(p.age * 2 + p.spin) * p.sway : 0)) * dt;
        p.y += p.vy * dt;
        p.angle += p.turn * dt;
        p.spin += p.flip * dt;
        p.size += p.grow * dt;
        const k = p.age / p.life;
        g.save();
        g.globalAlpha = p.alpha * (p.twinkle ? Math.sin(k * Math.PI) : Math.min(1, (1 - k) * 2.5));
        g.translate(p.x, p.y);
        g.rotate(p.angle);
        DRAW[p.kind](g, p);
        g.restore();
        return true;
      });
      if (list.length || air || rain) requestAnimationFrame(frame); else running = false;
    }
    function wake() {
      if (running || calm.matches) return;
      running = true;
      last = performance.now();
      requestAnimationFrame(frame);
    }
    // Le centre d'un élément, dans le repère de la toile.
    function at(el) {
      const [a, b] = [el.getBoundingClientRect(), canvas.getBoundingClientRect()];
      return [a.x + a.width / 2 - b.x, a.y + a.height / 2 - b.y];
    }

    return {
      at,
      size: () => { size(); return [w, h]; },
      air(theme) { air = calm.matches ? null : theme; wake(); },
      burst(x, y, { kind = 'spark', colors = ['#ffd75e', '#fff'], n = 14, speed = 210, size: s = 6, gravity = 240, life = 0.8, up = 0 } = {}) {
        if (calm.matches) return;
        for (let i = 0; i < n; i++) {
          const a = rnd(0, TAU);
          const v = rnd(speed * 0.35, speed);
          add({ kind, color: pick(colors), x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - up, gravity, drag: 1.4, size: rnd(s * 0.6, s * 1.3), turn: rnd(-9, 9), flip: rnd(6, 14), life: rnd(life * 0.7, life * 1.3) });
        }
        wake();
      },
      ring(x, y, color = '#ffd75e', grow = 260, width = 5) { if (!calm.matches) { add({ kind: 'ring', x, y, size: 8, grow, color, width, life: 0.45 }); wake(); } },
      // Une rafale de vent qui traverse de gauche à droite.
      wind(n = 30) {
        if (calm.matches) return;
        size();
        for (let i = 0; i < n; i++) add({ kind: 'wind', x: rnd(-w * 0.9, 0), y: rnd(0, h), vx: rnd(w * 1.4, w * 2.4), size: rnd(24, 70), bend: rnd(-14, 14), width: rnd(1.5, 4), life: rnd(0.7, 1.3) });
        wake();
      },
      // Des étincelles qui filent d'un point à un autre.
      comet(from, to, color = '#c9a6ff', ms = 520) {
        const [mx, my] = [(from[0] + to[0]) / 2 + rnd(-60, 60), Math.min(from[1], to[1]) - rnd(30, 90)];
        return tween(ms, (t) => {
          const u = 1 - t;
          const [x, y] = [u * u * from[0] + 2 * u * t * mx + t * t * to[0], u * u * from[1] + 2 * u * t * my + t * t * to[1]];
          add({ kind: 'dot', color, x, y, size: 7 * (1 - t / 3), life: 0.3 });
          add({ kind: 'spark', color: '#fff', x: x + rnd(-6, 6), y: y + rnd(-6, 6), size: rnd(2, 6), life: 0.35 });
          wake();
        });
      },
      rain(perSecond) { rain = calm.matches ? 0 : perSecond; owed = 0; wake(); },
      stop() { air = null; rain = 0; list = []; },
    };
  }

  window.slotFx = { stage, tween, anim, shake, rnd, calm };
})();
