'use strict';
// Poulet Pressé sur le site : la route est dessinée dans un canvas. La page ne décide de rien : elle envoie « avancer » ou
// « encaisser », puis montre ce que le serveur répond. Les voitures qui passent ne sont que du décor.
window.casinoPoulet = (ctx) => {
  const { h, fmt, signed, calm } = window.casinoKit;
  const { levels } = ctx.rules.poulet;
  const times = (m) => `×${m < 100 ? m.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : fmt(Math.floor(m))}`;
  const TITLES = { cash: 'Encaissé', cross: 'Route traversée', cap: 'Plafond atteint', hit: 'Écrasé', refund: 'Mise rendue' };

  const big = h('b', { class: 'cs-big' });
  const small = h('span', { class: 'cs-small' });
  const hud = h('div', { class: 'cs-hud' }, big, small);
  const canvas = h('canvas', { class: 'cs-road-view', role: 'img', 'aria-label': 'La route' });
  const box = h('div', { class: 'cs-road' }, canvas);
  ctx.stage.replaceChildren(hud, box);
  const paint = canvas.getContext('2d');
  const say = (text, sub, kind = '') => { big.textContent = text; small.textContent = sub; hud.dataset.kind = kind; };

  // ---------- scène ----------
  let W = 0; let H = 0; let lane = 100; let dpr = 1;
  let shown = null; // la partie affichée
  let pos = -1; // voie du poulet ; -1 : trottoir de départ
  let hop = null; // { from, to, at, ms }
  let dead = false;
  let cam = 0; let shake = 0; let flash = 0; let clock = 0; let last = 0; let raf = 0; let nextCar = 0;
  let cars = []; // { lane, y, v, kind, color, stop, truck }
  let bits = []; // plumes, pièces, confettis
  let skid = null; // voie des traces de freinage après l'accident
  const fallen = new Map(); // voie -> instant où sa barrière est tombée
  const level = () => levels[shown?.level || ctx.form.elements.namedItem('risque').value];
  const laneX = (i) => lane * (i + 1.5); // centre de la voie i ; -1 : le trottoir
  const chickenY = () => H * 0.64;
  const barrierY = () => chickenY() - Math.max(62, lane * 0.66);
  const rnd = (a, b) => a + Math.random() * (b - a);

  // ---------- dessins préparés ----------
  const sprites = new Map();
  function sprite(key, w, ht, draw) {
    let s = sprites.get(key);
    if (!s) {
      s = document.createElement('canvas');
      s.width = Math.ceil(w * dpr); s.height = Math.ceil(ht * dpr);
      const g = s.getContext('2d'); g.scale(dpr, dpr);
      draw(g, w, ht);
      sprites.set(key, s);
    }
    return s;
  }
  const rr = (g, x, y, w, ht, r, fill) => { g.beginPath(); g.roundRect(x, y, w, ht, r); g.fillStyle = fill; g.fill(); };
  const across = (g, x0, x1, stops) => { const l = g.createLinearGradient(x0, 0, x1, 0); stops.forEach((c, i) => l.addColorStop(i / (stops.length - 1), c)); return l; };
  const PAINTS = [['#7c0f1c', '#e8364c', '#ff8b93'], ['#0d3b7a', '#2f7fe0', '#8cc4ff'], ['#8a5a00', '#f4b41a', '#ffe488'], ['#22252e', '#4a4f5e', '#9ba2b4'], ['#0f5a44', '#1fa878', '#83e8c2'], ['#b9bfcc', '#eef1f7', '#ffffff']];
  const carW = () => Math.min(62, lane * 0.6);

  // Une voiture vue de dessus, l'avant vers le bas ; marge de 8 px pour l'ombre.
  function carSprite(color, truck) {
    const w = carW(); const len = w * (truck ? 3.1 : 1.95);
    return { w: w + 16, ht: len + 16, len, img: sprite(`${truck ? 'T' : 'C'}${color}`, w + 16, len + 16, (g) => {
      const [dark, mid, light] = PAINTS[color];
      g.translate(8, 8);
      g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 8; g.shadowOffsetX = 4; g.shadowOffsetY = 6;
      rr(g, 0, 0, w, len, w * 0.26, '#0b0c12');
      g.shadowColor = 'transparent';
      for (const y of truck ? [len * 0.08, len * 0.3, len * 0.78] : [len * 0.14, len * 0.68]) {
        rr(g, -3, y, 7, len * (truck ? 0.1 : 0.18), 3, '#101117'); rr(g, w - 4, y, 7, len * (truck ? 0.1 : 0.18), 3, '#101117');
      }
      if (truck) {
        rr(g, 1, 0, w - 2, len * 0.66, 5, across(g, 0, w, ['#8d94a6', '#f2f4fa', '#ffffff', '#c3c9d8', '#7b8295']));
        g.fillStyle = 'rgba(40,46,70,.18)';
        for (let y = len * 0.07; y < len * 0.62; y += len * 0.085) g.fillRect(4, y, w - 8, 2);
        rr(g, w * 0.4, len * 0.66, w * 0.2, len * 0.05, 1, '#2a2d38');
        rr(g, 2, len * 0.71, w - 4, len * 0.29, w * 0.18, across(g, 0, w, [dark, mid, light, mid, dark]));
        rr(g, w * 0.12, len * 0.84, w * 0.76, len * 0.085, 4, across(g, 0, w, ['#10304a', '#8fd4ff', '#1d5379']));
        rr(g, w * 0.16, len * 0.74, w * 0.68, len * 0.07, 3, 'rgba(0,0,0,.22)');
      } else {
        rr(g, 2, 2, w - 4, len - 4, w * 0.24, across(g, 0, w, [dark, mid, light, mid, dark]));
        rr(g, w * 0.13, len * 0.2, w * 0.74, len * 0.13, 6, across(g, 0, w, ['#0a1d30', '#4f7ea6', '#0e2940'])); // lunette arrière
        rr(g, w * 0.14, len * 0.34, w * 0.72, len * 0.26, 7, across(g, 0, w, [mid, light, mid])); // toit
        rr(g, w * 0.11, len * 0.61, w * 0.78, len * 0.16, 8, across(g, 0, w, ['#17425f', '#a9e0ff', '#2a6a92']));
        g.fillStyle = 'rgba(255,255,255,.5)'; g.beginPath(); g.moveTo(w * 0.22, len * 0.63); g.lineTo(w * 0.34, len * 0.63); g.lineTo(w * 0.2, len * 0.74); g.lineTo(w * 0.16, len * 0.74); g.fill();
        rr(g, w * 0.3, len * 0.81, w * 0.4, 2, 1, 'rgba(0,0,0,.28)');
        rr(g, -2, len * 0.6, 6, 8, 3, dark); rr(g, w - 4, len * 0.6, 6, 8, 3, dark); // rétroviseurs
      }
      for (const x of [w * 0.1, w * 0.66]) { rr(g, x, len - 7, w * 0.24, 5, 2, '#fff6c2'); rr(g, x, 2, w * 0.24, 4, 2, '#ff3b4e'); }
    }) };
  }

  const grain = sprite.bind(null, 'asphalt', 180, 180, (g) => {
    g.fillStyle = '#2b2f3d'; g.fillRect(0, 0, 180, 180);
    for (let i = 0; i < 2600; i++) {
      g.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${rnd(0.01, 0.06)})` : `rgba(0,0,0,${rnd(0.04, 0.22)})`;
      g.fillRect(Math.random() * 180, Math.random() * 180, rnd(1, 2.2), rnd(1, 2.2));
    }
  });

  function ground() {
    const { mults } = level(); const n = mults.length;
    const end = lane * (n + 1);
    paint.fillStyle = paint.createPattern(grain(), 'repeat');
    paint.save(); paint.scale(1 / dpr, 1 / dpr); paint.fillRect(0, 0, (end + W) * dpr, H * dpr); paint.restore();
    // trottoir de départ et sa bordure
    paint.fillStyle = '#8b8494'; paint.fillRect(-W, 0, lane + W, H);
    paint.strokeStyle = 'rgba(30,24,40,.35)'; paint.lineWidth = 2;
    for (let y = 0; y < H; y += 34) {
      paint.beginPath(); paint.moveTo(0, y); paint.lineTo(lane - 12, y); paint.stroke();
      for (let x = (y / 34) % 2 ? 24 : 0; x < lane - 12; x += 48) { paint.beginPath(); paint.moveTo(x, y); paint.lineTo(x, y + 34); paint.stroke(); }
    }
    paint.fillStyle = '#d9d5df'; paint.fillRect(lane - 12, 0, 12, H);
    paint.fillStyle = 'rgba(0,0,0,.35)'; paint.fillRect(lane, 0, 6, H);
    // pointillés
    paint.fillStyle = 'rgba(232,236,246,.75)';
    for (let i = 1; i < n; i++) for (let y = -10; y < H; y += 46) paint.fillRect(lane * (i + 1) - 2, y, 4, 24);
    // arrivée : bordure, herbe, fleurs et drapeau à damier
    paint.fillStyle = '#d9d5df'; paint.fillRect(end, 0, 12, H);
    paint.fillStyle = '#2f7d45'; paint.fillRect(end + 12, 0, W + lane, H);
    for (let k = 0; k < 160; k++) {
      const x = end + 16 + ((k * 67) % (lane * 2.4)); const y = (k * 131) % (H || 1);
      paint.fillStyle = k % 9 === 0 ? '#ffe066' : k % 11 === 0 ? '#ff9ac4' : '#3f9a57';
      paint.beginPath(); paint.arc(x, y, k % 9 === 0 || k % 11 === 0 ? 3 : 2, 0, 7); paint.fill();
    }
    for (let y = 0; y < H; y += 16) for (let c = 0; c < 2; c++) { paint.fillStyle = (y / 16 + c) % 2 ? '#11131b' : '#f4f5fa'; paint.fillRect(end + 14 + c * 12, y, 12, 16); }
  }

  // La plaque d'égout d'une voie, avec ce qu'elle paie.
  function manhole(i, now) {
    const { mults } = level();
    const x = laneX(i); const y = chickenY(); const r = Math.min(38, lane * 0.37);
    const passed = shown && i < shown.steps;
    const next = shown && shown.state !== 'done' && i === shown.steps;
    const trap = shown?.state === 'done' && shown.hit === i && shown.result.outcome !== 'hit';
    if (next) {
      paint.strokeStyle = `rgba(255,205,66,${0.45 + 0.35 * Math.sin(now / 220)})`; paint.lineWidth = 4;
      paint.beginPath(); paint.arc(x, y, r + 7 + Math.sin(now / 220) * 2, 0, 7); paint.stroke();
    }
    const fill = paint.createRadialGradient(x - r * 0.35, y - r * 0.4, 2, x, y, r);
    const tones = passed ? ['#ffe59a', '#e7a51f', '#8a5a0a'] : trap ? ['#ff9a9a', '#d1343f', '#6d121b'] : ['#8c93a8', '#4b5164', '#282c3a'];
    tones.forEach((c, k) => fill.addColorStop(k / 2, c));
    paint.fillStyle = 'rgba(0,0,0,.4)'; paint.beginPath(); paint.arc(x + 2, y + 3, r, 0, 7); paint.fill();
    paint.fillStyle = fill; paint.beginPath(); paint.arc(x, y, r, 0, 7); paint.fill();
    paint.strokeStyle = 'rgba(0,0,0,.35)'; paint.lineWidth = 2;
    paint.beginPath(); paint.arc(x, y, r * 0.78, 0, 7); paint.stroke();
    paint.fillStyle = 'rgba(255,255,255,.35)';
    for (let k = 0; k < 8; k++) { paint.beginPath(); paint.arc(x + Math.cos((k * Math.PI) / 4) * r * 0.89, y + Math.sin((k * Math.PI) / 4) * r * 0.89, 1.7, 0, 7); paint.fill(); }
    if (passed && i === pos) return; // le poulet est dessus
    paint.font = `800 ${Math.max(11, Math.min(17, r * 0.44))}px "Plus Jakarta Sans", sans-serif`;
    paint.textAlign = 'center'; paint.textBaseline = 'middle';
    paint.lineWidth = 3; paint.strokeStyle = 'rgba(12,14,22,.75)';
    const text = trap ? '💥' : times(mults[i]);
    paint.strokeText(text, x, y); paint.fillStyle = passed ? '#fff6d6' : '#fff'; paint.fillText(text, x, y);
  }

  function barrier(i, now) {
    const at = fallen.get(i) ?? 0;
    const t = Math.min(1, (now - at) / 260);
    const drop = 1 - (1 - t) ** 3;
    const x = laneX(i); const w = lane * 0.82; const y = barrierY() - (1 - drop) * 90;
    paint.save();
    paint.globalAlpha = 0.3 + 0.7 * drop;
    paint.fillStyle = 'rgba(0,0,0,.35)'; paint.fillRect(x - w / 2 + 4, barrierY() + 18, w, 7);
    for (const dx of [-w * 0.34, w * 0.28]) { rr(paint, x + dx, y - 2, 6, 24, 2, '#30333f'); rr(paint, x + dx - 6, y + 18, 18, 6, 3, '#1c1e27'); }
    paint.save(); paint.beginPath(); paint.roundRect(x - w / 2, y - 8, w, 17, 4); paint.clip();
    paint.fillStyle = '#f7f7fb'; paint.fillRect(x - w / 2, y - 8, w, 17);
    paint.fillStyle = '#e8364c';
    for (let k = -w / 2 - 17; k < w / 2; k += 24) { paint.beginPath(); paint.moveTo(x + k, y + 9); paint.lineTo(x + k + 12, y + 9); paint.lineTo(x + k + 29, y - 8); paint.lineTo(x + k + 17, y - 8); paint.fill(); }
    paint.restore();
    const blink = Math.floor(now / 420 + i) % 2;
    for (const [k, dx] of [-w * 0.33, w * 0.33].entries()) {
      const lit = blink === k;
      if (lit) { paint.fillStyle = 'rgba(255,190,40,.28)'; paint.beginPath(); paint.arc(x + dx, y - 12, 11, 0, 7); paint.fill(); }
      paint.fillStyle = lit ? '#ffd23f' : '#8a6a18'; paint.beginPath(); paint.arc(x + dx, y - 12, 4.5, 0, 7); paint.fill();
    }
    paint.restore();
  }

  // Le poulet, de profil, tourné vers la droite. jump : hauteur du saut (0 à 1).
  function hen(x, y, s, jump, now) {
    const idle = jump ? 0 : Math.sin(now / 260) * 1.2;
    paint.fillStyle = `rgba(0,0,0,${0.38 - jump * 0.2})`;
    paint.beginPath(); paint.ellipse(x, y + 26 * s, (23 - jump * 7) * s, (7 - jump * 2) * s, 0, 0, 7); paint.fill();
    paint.save();
    paint.translate(x, y - jump * 34 * s + idle);
    paint.scale(s * (1 - jump * 0.06), s * (1 + jump * 0.08));
    paint.lineCap = 'round'; paint.lineJoin = 'round';
    const blob = (cx, cy, rx, ry, c0, c1, rot = 0) => {
      const g = paint.createRadialGradient(cx - rx * 0.4, cy - ry * 0.5, 2, cx, cy, rx * 1.3);
      g.addColorStop(0, c0); g.addColorStop(1, c1);
      paint.fillStyle = g; paint.strokeStyle = 'rgba(30,22,40,.85)'; paint.lineWidth = 1.8;
      paint.beginPath(); paint.ellipse(cx, cy, rx, ry, rot, 0, 7); paint.fill(); paint.stroke();
    };
    // pattes
    paint.strokeStyle = '#f59a1b'; paint.lineWidth = 3.4;
    for (const dx of [-6, 5]) {
      const tuck = jump * 7;
      paint.beginPath(); paint.moveTo(dx, 14); paint.lineTo(dx - tuck * 0.4, 25 - tuck); paint.lineTo(dx + 6 - tuck * 0.4, 26 - tuck); paint.stroke();
    }
    // queue
    for (const [a, len] of [[-0.75, 17], [-0.35, 19], [0.05, 15]]) blob(-17 - Math.cos(a) * 7, -3 + Math.sin(a) * 12, len / 2, 4.6, '#ffffff', '#bfc4da', a);
    blob(-2, 3, 21, 16, '#ffffff', '#c9cde0'); // corps
    blob(13, -13, 11.5, 12, '#ffffff', '#d3d7e8'); // tête
    paint.fillStyle = '#fbfbfe'; paint.beginPath(); paint.ellipse(9, -3, 8, 9, -0.3, 0, 7); paint.fill(); // cou
    // crête et barbillon
    paint.fillStyle = '#e8364c'; paint.strokeStyle = 'rgba(90,10,22,.9)'; paint.lineWidth = 1.4;
    paint.beginPath(); paint.moveTo(6, -23); paint.quadraticCurveTo(8, -33, 12, -27); paint.quadraticCurveTo(15, -35, 18, -26); paint.quadraticCurveTo(23, -30, 21, -21); paint.quadraticCurveTo(13, -27, 6, -23); paint.fill(); paint.stroke();
    paint.beginPath(); paint.ellipse(21, -5, 3, 5, 0.2, 0, 7); paint.fill(); paint.stroke();
    // bec
    paint.fillStyle = '#ffb02e'; paint.strokeStyle = 'rgba(110,60,0,.9)';
    paint.beginPath(); paint.moveTo(22, -16); paint.lineTo(33, -11); paint.lineTo(22, -8); paint.closePath(); paint.fill(); paint.stroke();
    // œil
    paint.fillStyle = '#17121f'; paint.beginPath(); paint.arc(16, -15, 2.6, 0, 7); paint.fill();
    paint.fillStyle = '#fff'; paint.beginPath(); paint.arc(16.9, -15.9, 0.9, 0, 7); paint.fill();
    // aile, qui bat pendant le saut
    paint.save(); paint.translate(3, -1); paint.rotate(jump ? Math.sin(now / 35) * 0.55 - 0.3 : 0.12);
    blob(-8, 4, 12, 7.5, '#f6f7fc', '#b4b9d2');
    paint.restore();
    paint.restore();
  }

  function squashed(x, y, s) {
    paint.save(); paint.translate(x, y); paint.scale(s, s);
    paint.fillStyle = '#f4f5fb'; paint.strokeStyle = 'rgba(30,22,40,.8)'; paint.lineWidth = 1.6;
    paint.beginPath(); paint.ellipse(0, 6, 30, 15, 0.15, 0, 7); paint.fill(); paint.stroke();
    paint.fillStyle = '#e8364c'; paint.beginPath(); paint.moveTo(-20, -4); paint.lineTo(-17, -15); paint.lineTo(-11, -7); paint.lineTo(-6, -14); paint.lineTo(-3, -4); paint.fill();
    paint.fillStyle = '#ffb02e'; paint.beginPath(); paint.moveTo(22, 8); paint.lineTo(36, 14); paint.lineTo(22, 16); paint.fill();
    paint.strokeStyle = '#17121f'; paint.lineWidth = 2.6; paint.lineCap = 'round';
    for (const ex of [-12, 4]) { paint.beginPath(); paint.moveTo(ex - 3, 1); paint.lineTo(ex + 3, 7); paint.moveTo(ex + 3, 1); paint.lineTo(ex - 3, 7); paint.stroke(); }
    paint.strokeStyle = '#f59a1b'; paint.lineWidth = 3;
    paint.beginPath(); paint.moveTo(10, -5); paint.lineTo(13, -20); paint.lineTo(8, -25); paint.moveTo(13, -20); paint.lineTo(18, -25); paint.stroke();
    paint.restore();
  }

  function burst(x, y, kind, count) {
    if (calm.matches) return;
    const colors = kind === 'coin' ? ['#ffd23f', '#ffb000', '#fff0a8'] : kind === 'feather' ? ['#ffffff', '#e7e9f5', '#c9cde0'] : ['#ff5fa8', '#ffd23f', '#5ee0a0', '#64a8ff'];
    for (let i = 0; i < count; i++) {
      const a = rnd(0, Math.PI * 2); const v = rnd(60, kind === 'feather' ? 320 : 260);
      bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (kind === 'feather' ? 80 : 220), g: kind === 'feather' ? 140 : 620, life: rnd(0.8, kind === 'feather' ? 2.2 : 1.3), color: colors[i % colors.length], size: rnd(4, 9), rot: rnd(0, 7), spin: rnd(-9, 9), kind });
    }
  }

  // ---------- décor roulant ----------
  function traffic(dt, now) {
    const n = level().mults.length;
    if (!calm.matches && now >= nextCar) {
      nextCar = now + rnd(130, 300);
      const first = shown ? shown.steps : 0; // jamais sur les voies déjà fermées
      const lo = Math.max(first, Math.floor(cam / lane) - 2); const hi = Math.min(n - 1, Math.ceil((cam + W) / lane));
      if (hi >= lo) {
        const i = lo + Math.floor(Math.random() * (hi - lo + 1));
        const busy = hop?.to === i || (Boolean(shown) && i === pos) || cars.some((c) => c.lane === i);
        if (!busy) { const truck = Math.random() < 0.18; cars.push({ lane: i, y: -carW() * (truck ? 3.2 : 2.1), v: rnd(360, truck ? 460 : 720), color: Math.floor(rnd(0, PAINTS.length)), truck, stop: null }); }
      }
    }
    for (const c of cars) {
      if (c.stop === null) c.y += c.v * dt;
      else c.y += (c.stop - c.y) * Math.min(1, dt * 14); // freinage derrière la barrière
    }
    cars = cars.filter((c) => c.y < H + 40);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - (last || now)) / 1000);
    last = now; clock = now;
    if (!W || !H) return;
    const { mults } = level(); const n = mults.length;

    let x = laneX(pos); let jump = 0;
    if (hop) {
      const t = Math.min(1, (now - hop.at) / hop.ms);
      x = laneX(hop.from) + (laneX(hop.to) - laneX(hop.from)) * t;
      jump = Math.sin(Math.PI * t);
      if (t >= 1) { pos = hop.to; const { done } = hop; hop = null; done(); }
    }
    const worldEnd = lane * (n + 3);
    const target = Math.max(0, Math.min(x - Math.max(lane * 0.5, Math.min(lane * 1.5, W * 0.32)), worldEnd - W));
    cam += (target - cam) * (calm.matches ? 1 : Math.min(1, dt * 7));
    traffic(dt, now);

    paint.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint.clearRect(0, 0, W, H);
    paint.save();
    if (shake > 0) { shake = Math.max(0, shake - dt); paint.translate(rnd(-1, 1) * shake * 26, rnd(-1, 1) * shake * 20); }
    paint.translate(-cam, 0);
    ground();
    if (skid !== null) {
      paint.fillStyle = 'rgba(8,9,14,.55)';
      for (const dx of [-carW() * 0.34, carW() * 0.34]) paint.fillRect(laneX(skid) + dx - 4, 0, 8, chickenY() + 40);
    }
    const from = Math.max(0, Math.floor(cam / lane) - 2); const to = Math.min(n, Math.ceil((cam + W) / lane) + 1);
    for (let i = from; i < to; i++) manhole(i, now);

    if (!dead) hen(x, chickenY(), Math.min(1.25, lane / 88), jump, now);
    else squashed(x, chickenY(), Math.min(1.25, lane / 88));

    for (const c of cars) {
      const s = carSprite(c.color, c.truck); const cx = laneX(c.lane);
      if (c.stop === null) { // faisceau des phares
        const beam = paint.createLinearGradient(0, c.y + s.len, 0, c.y + s.len + 90);
        beam.addColorStop(0, 'rgba(255,240,180,.3)'); beam.addColorStop(1, 'rgba(255,240,180,0)');
        paint.fillStyle = beam; paint.beginPath(); paint.moveTo(cx - carW() * 0.4, c.y + s.len); paint.lineTo(cx + carW() * 0.4, c.y + s.len); paint.lineTo(cx + carW() * 0.75, c.y + s.len + 90); paint.lineTo(cx - carW() * 0.75, c.y + s.len + 90); paint.fill();
      }
      paint.drawImage(s.img, cx - s.w / 2, c.y - 8, s.w, s.ht);
    }
    for (let i = from; i < to; i++) if (fallen.has(i)) barrier(i, now);

    for (const b of bits) {
      b.life -= dt; b.vy += b.g * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.rot += b.spin * dt;
      if (b.kind === 'feather') { b.vx *= 0.96; b.vy *= 0.96; }
      paint.save(); paint.translate(b.x, b.y); paint.rotate(b.rot); paint.globalAlpha = Math.max(0, Math.min(1, b.life * 1.6));
      paint.fillStyle = b.color;
      if (b.kind === 'feather') { paint.beginPath(); paint.ellipse(0, 0, b.size * 1.4, b.size * 0.45, 0, 0, 7); paint.fill(); }
      else if (b.kind === 'coin') { paint.beginPath(); paint.ellipse(0, 0, b.size, b.size * Math.abs(Math.cos(b.rot)) + 1, 0, 0, 7); paint.fill(); }
      else paint.fillRect(-b.size / 2, -b.size / 4, b.size, b.size / 2);
      paint.restore();
    }
    bits = bits.filter((b) => b.life > 0);
    paint.restore();

    // ambiance : nuit sur les bords, éclair rouge à l'accident, numéro de voie
    const shade = paint.createRadialGradient(W / 2, H * 0.6, H * 0.3, W / 2, H * 0.6, Math.max(W, H) * 0.75);
    shade.addColorStop(0, 'rgba(8,10,26,0)'); shade.addColorStop(1, 'rgba(8,10,26,.6)');
    paint.fillStyle = shade; paint.fillRect(0, 0, W, H);
    if (flash > 0) { flash = Math.max(0, flash - dt); paint.fillStyle = `rgba(255,50,70,${flash * 0.7})`; paint.fillRect(0, 0, W, H); }
    const label = `Voie ${Math.max(0, Math.min(n, (shown?.steps ?? 0)))} / ${n}`;
    paint.font = '700 12px "Plus Jakarta Sans", sans-serif';
    const tw = paint.measureText(label).width;
    rr(paint, 10, 10, tw + 20, 26, 13, 'rgba(8,10,22,.7)');
    paint.fillStyle = '#e9ecf8'; paint.textAlign = 'left'; paint.textBaseline = 'middle'; paint.fillText(label, 20, 23.5);
    rr(paint, 10, H - 14, W - 20, 5, 3, 'rgba(255,255,255,.14)');
    rr(paint, 10, H - 14, Math.max(5, (W - 20) * ((shown?.steps ?? 0) / n)), 5, 3, '#ffcd42');
  }

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = box.clientWidth; H = box.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    lane = Math.round(Math.max(78, Math.min(124, W / 4.4)));
    sprites.clear(); cars = [];
    if (shown) place(shown);
    cam = Math.max(0, laneX(pos) - lane * 1.5);
  }
  const watch = new ResizeObserver(resize);
  watch.observe(box);

  // Met la scène dans l'état d'une partie, sans animation.
  function place(g) {
    hop = null;
    dead = g?.state === 'done' && g.result.outcome === 'hit';
    skid = dead ? g.steps : null;
    pos = !g ? -1 : dead ? g.steps : g.state === 'done' && g.result.outcome === 'cross' ? g.steps : g.steps - 1;
    for (const i of [...fallen.keys()]) if (!g || i >= g.steps) fallen.delete(i);
    if (g) for (let i = 0; i < g.steps; i++) if (!fallen.has(i)) fallen.set(i, 0);
    if (!g) { bits = []; cars = []; }
    cars = cars.filter((c) => !g || g.state === 'done' || c.lane >= g.steps || c.stop !== null);
  }

  const jumpTo = (to, ms) => new Promise((done) => { hop = { from: pos, to, at: clock, ms, done }; });
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

  // Une voie de plus : la barrière tombe, la voiture qui arrivait freine, le poulet saute.
  async function advance(g) {
    const i = g.steps - 1;
    fallen.set(i, clock);
    window.sfx.play('land');
    for (const c of cars.filter((k) => k.lane === i)) {
      const len = carW() * (c.truck ? 3.1 : 1.95);
      if (c.y + len < barrierY() - 16) { c.stop = barrierY() - 18 - len; window.sfx.play('brake'); }
      else c.v = 1600;
    }
    window.sfx.play('cluck', { at: 0.08 });
    await jumpTo(i, 230);
    shown = g;
    if (g.result?.outcome === 'cross') { await jumpTo(g.steps, 300); window.sfx.play('cluck'); burst(laneX(g.steps), chickenY() - 20, 'conf', 90); }
    else burst(laneX(i), chickenY(), 'coin', 7);
  }
  // Écrasé : le poulet saute, le camion arrive en klaxonnant.
  async function crush(g) {
    const i = g.steps;
    cars = cars.filter((c) => c.lane !== i);
    const len = carW() * 3.1; const speed = 1500; const reach = 0.25;
    cars.push({ lane: i, y: chickenY() - len - speed * reach, v: speed, color: 0, truck: true, stop: null });
    window.sfx.play('horn');
    await jumpTo(i, reach * 1000);
    dead = true; shown = g; skid = i;
    shake = calm.matches ? 0 : 0.55; flash = 0.45;
    burst(laneX(i), chickenY(), 'feather', 46);
    window.sfx.play('crush');
    await wait(700);
  }

  // Le serveur a répondu : on montre ce qui s'est passé avant que le solde bouge.
  async function drop(g) {
    if (!g || !shown || shown.id !== g.id || calm.matches) return;
    if (g.state === 'done' && g.result.outcome === 'hit') await crush(g);
    else if (g.steps > shown.steps) await advance(g);
    else if (g.state === 'done' && g.result.outcome === 'cash') burst(laneX(pos), chickenY() - 20, 'coin', 40);
  }

  function draw(g) {
    const same = g && shown && g.id === shown.id;
    if (!same || g.steps !== shown.steps || g.state !== shown.state) {
      if (!same) { bits = []; fallen.clear(); }
      shown = g;
      place(g);
      if (!same) cam = Math.max(0, laneX(pos) - lane * 1.5);
    }
    shown = g;
    const { mults, chance } = level();
    if (!g) say(times(mults[0]), `dès la première voie, jusqu’à ${times(mults[mults.length - 1])} au bout · ${chance} % de passer chaque voie`);
    else if (g.state === 'done') {
      const r = g.result;
      const trap = r.outcome !== 'hit' && g.hit < mults.length ? ` Le camion t’attendait à la voie ${g.hit + 1}.` : '';
      say(g.bet ? signed(r.net) : TITLES[r.outcome], `${g.bet && !r.phrase.startsWith(TITLES[r.outcome]) ? `${TITLES[r.outcome]}. ` : ''}${r.phrase}${trap}${r.due ? ` La banque n’avait que ${fmt(r.payout)} sur ${fmt(r.due)}.` : ''}`, r.outcome === 'hit' ? 'lose' : r.net > 0 || !g.bet ? 'win' : 'even');
    } else say(times(g.mult), g.steps ? `Prochaine voie : ${times(g.next)}` : `Fais-le traverser. Première voie : ${times(mults[0])}`);
  }

  const playing = () => { const g = ctx.game(); return g && g.state === 'playing' ? g : null; };
  const go = () => { const g = playing(); if (g && !hop) ctx.act({ action: 'avancer', id: g.id, de: g.steps }); };
  canvas.addEventListener('click', go);
  const key = (e) => {
    if ((e.code !== 'Space' && e.code !== 'ArrowRight') || e.repeat || !playing() || e.target.closest?.('input, button, a, textarea, select')) return;
    e.preventDefault();
    go();
  };
  document.addEventListener('keydown', key);
  const pick = () => { if (!ctx.game() || ctx.game().state === 'done') { fallen.clear(); shown = null; draw(null); cam = 0; } };
  for (const radio of ctx.form.querySelectorAll('[name=risque]')) radio.addEventListener('change', pick);
  resize();
  raf = requestAnimationFrame(frame);

  return {
    draw, drop,
    moves(g) {
      if (!g || g.state !== 'playing') return null;
      return [
        { text: `Avancer · ${times(g.next)}`, kind: 'pink', run: go },
        { text: g.steps ? (g.bet ? `Encaisser ${fmt(g.cash)}` : 'Encaisser') : 'Encaisser', kind: 'green', off: !g.steps, run: () => ctx.act({ action: 'encaisser', id: g.id }) },
      ];
    },
    close() { cancelAnimationFrame(raf); watch.disconnect(); document.removeEventListener('keydown', key); },
  };
};
