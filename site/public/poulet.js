'use strict';
// Poulet Pressé sur le site : la route est dessinée dans un canvas, avec ses sons (sounds.js). La page ne décide de rien : elle
// envoie « avancer » ou « encaisser », puis montre ce que le serveur répond. Les voitures qui passent ne sont que du décor.
window.casinoPoulet = (ctx) => {
  const { h, fmt, signed, calm } = window.casinoKit;
  const { levels } = ctx.rules.poulet;
  const times = (m) => `×${m < 100 ? m.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : fmt(Math.floor(m))}`;
  const TITLES = { cash: 'Encaissé', cross: 'Route traversée', cap: 'Plafond atteint', hit: 'Écrasé', refund: 'Mise rendue' };
  const sfx = (name, o) => window.sfx.play(name, o);

  const big = h('b', { class: 'cs-big' });
  const small = h('span', { class: 'cs-small' });
  const hud = h('div', { class: 'cs-hud' }, big, small);
  const canvas = h('canvas', { class: 'cs-road-view', role: 'img', 'aria-label': 'La route' });
  const box = h('div', { class: 'cs-road' }, canvas);
  ctx.stage.replaceChildren(hud, box);
  const paint = canvas.getContext('2d');
  const say = (text, sub, kind = '') => {
    if (big.textContent !== text) { big.classList.remove('cs-pop'); void big.offsetWidth; big.classList.add('cs-pop'); }
    big.textContent = text; small.textContent = sub; hud.dataset.kind = kind;
  };

  // ---------- état de la scène ----------
  let W = 0; let H = 0; let lane = 100; let dpr = 1;
  let shown = null; // la partie affichée
  let pos = -1; // voie du poulet ; -1 : trottoir de départ
  let hop = null; // { from, to, at, wind, ms, done }
  let dead = null; // { at, cracks, lens } : écrasé
  let stare = null; // figé dans les phares, juste avant le choc
  let landed = -1e9; let cool = null; // lunettes, après un encaissement
  let cam = 0; let zoom = 0; let shake = 0; let flash = null; let freeze = 0; let slow = 0; let banner = null;
  let clock = 0; let last = 0; let raf = 0;
  let nextCar = 0; let nextFlame = 0; let nextSteam = 0; let nextBeat = 0; let nextBok = 0; let lastPass = 0;
  let cars = []; // { lane, y, v, kind, color, stop, passed }
  let bits = []; // plumes, pièces, confettis, poussière, étincelles, fumée
  let marks = []; // textes qui montent, ondes de choc, tampons
  let skid = null;
  const fallen = new Map(); // voie -> instant où sa barrière est tombée
  const flipped = new Map(); // voie -> instant où sa plaque s'est retournée
  const level = () => levels[shown?.level || ctx.form.elements.namedItem('risque').value];
  const laneX = (i) => lane * (i + 1.5); // centre de la voie i ; -1 : le trottoir
  const chickenY = () => H * 0.66;
  const barrierY = () => chickenY() - Math.max(66, lane * 0.7);
  const size = () => Math.min(1.35, lane / 82);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const out = (t) => 1 - (1 - t) ** 3;
  const bounce = (t) => { const n = 7.5625; const d = 2.75; if (t < 1 / d) return n * t * t; if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75; if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375; return n * (t -= 2.625 / d) * t + 0.984375; };
  const pop = (t) => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2; // dépasse un peu, puis revient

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
  const disc = (g, x, y, r, fill) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = fill; g.fill(); };
  const across = (g, x0, x1, stops) => { const l = g.createLinearGradient(x0, 0, x1, 0); stops.forEach((c, i) => l.addColorStop(i / (stops.length - 1), c)); return l; };
  // Halo de lumière, ajouté par-dessus : lampadaires, phares, gyrophares, feu.
  function glow(x, y, r, color, alpha = 1) {
    const img = sprite(`glow${color}`, 128, 128, (g) => {
      const l = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      l.addColorStop(0, `rgba(${color},1)`); l.addColorStop(0.4, `rgba(${color},.45)`); l.addColorStop(1, `rgba(${color},0)`);
      g.fillStyle = l; g.fillRect(0, 0, 128, 128);
    });
    paint.save(); paint.globalCompositeOperation = 'lighter'; paint.globalAlpha = alpha;
    paint.drawImage(img, x - r, y - r, r * 2, r * 2);
    paint.restore();
  }

  const PAINTS = [['#7c0f1c', '#e8364c', '#ff8b93'], ['#0d3b7a', '#2f7fe0', '#8cc4ff'], ['#5b1b8c', '#9d4ae0', '#d6a8ff'], ['#22252e', '#4a4f5e', '#9ba2b4'], ['#0f5a44', '#1fa878', '#83e8c2'], ['#b9bfcc', '#eef1f7', '#ffffff'], ['#8a5a00', '#f4b41a', '#ffe488']];
  const carW = () => Math.min(64, lane * 0.6);
  const lengthOf = (kind) => carW() * (kind === 'truck' ? 3.1 : kind === 'moto' ? 1.3 : 1.95);

  // Un véhicule vu de dessus, l'avant vers le bas ; marge de 8 px pour l'ombre.
  function carSprite(kind, color) {
    const w = carW(); const len = lengthOf(kind);
    return { w: w + 16, ht: len + 16, len, img: sprite(`${kind}${color}`, w + 16, len + 16, (g) => {
      const [dark, mid, light] = PAINTS[kind === 'taxi' ? 6 : kind === 'police' ? 5 : color];
      g.translate(8, 8);
      if (kind === 'moto') {
        rr(g, w * 0.42, 0, w * 0.16, len * 0.3, 4, '#101117'); rr(g, w * 0.42, len * 0.7, w * 0.16, len * 0.3, 4, '#101117');
        rr(g, w * 0.36, len * 0.2, w * 0.28, len * 0.6, 8, across(g, w * 0.36, w * 0.64, [dark, light, dark]));
        rr(g, w * 0.2, len * 0.68, w * 0.6, 5, 2, '#2a2d38');
        g.beginPath(); g.ellipse(w * 0.5, len * 0.43, w * 0.3, len * 0.16, 0, 0, 7); g.fillStyle = '#1b1e28'; g.fill();
        disc(g, w * 0.5, len * 0.55, w * 0.18, across(g, w * 0.32, w * 0.68, [dark, light, mid]));
        disc(g, w * 0.5, len * 0.93, 4, '#fff6c2');
        return;
      }
      const truck = kind === 'truck';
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
        if (kind === 'taxi') { for (let k = 0; k < 6; k++) rr(g, w * 0.2 + k * w * 0.1, len * (k % 2 ? 0.55 : 0.52), w * 0.1, len * 0.03, 0, '#15161c'); rr(g, w * 0.34, len * 0.4, w * 0.32, len * 0.09, 3, '#fffbe6'); }
        if (kind === 'police') { rr(g, 2, len * 0.38, w * 0.14, len * 0.2, 2, '#1b2440'); rr(g, w * 0.84 - 2, len * 0.38, w * 0.14, len * 0.2, 2, '#1b2440'); }
      }
      for (const x of [w * 0.1, w * 0.66]) { rr(g, x, len - 7, w * 0.24, 5, 2, '#fff6c2'); rr(g, x, 2, w * 0.24, 4, 2, '#ff3b4e'); }
    }) };
  }

  function drawCar(c, now) {
    const s = carSprite(c.kind, c.color); const cx = laneX(c.lane); const w = carW();
    const moving = c.stop === null;
    if (moving) { // faisceau des phares et traînée des feux
      const beam = paint.createLinearGradient(0, c.y + s.len, 0, c.y + s.len + 110);
      beam.addColorStop(0, 'rgba(255,240,180,.32)'); beam.addColorStop(1, 'rgba(255,240,180,0)');
      paint.fillStyle = beam; paint.beginPath(); paint.moveTo(cx - w * 0.38, c.y + s.len - 4); paint.lineTo(cx + w * 0.38, c.y + s.len - 4); paint.lineTo(cx + w * 0.8, c.y + s.len + 110); paint.lineTo(cx - w * 0.8, c.y + s.len + 110); paint.fill();
      const trail = paint.createLinearGradient(0, c.y - c.v * 0.12, 0, c.y);
      trail.addColorStop(0, 'rgba(255,50,70,0)'); trail.addColorStop(1, 'rgba(255,50,70,.45)');
      paint.fillStyle = trail;
      for (const dx of [-w * 0.27, w * 0.2]) paint.fillRect(cx + dx, c.y - c.v * 0.12, 5, c.v * 0.12);
    } else for (const dx of [-w * 0.25, w * 0.25]) glow(cx + dx, c.y + 2, 20, '255,50,70', 0.8); // feux stop
    paint.drawImage(s.img, cx - s.w / 2, c.y - 8, s.w, s.ht);
    if (c.kind === 'police') {
      const red = Math.floor(now / 130) % 2;
      glow(cx - w * 0.2, c.y + s.len * 0.45, 42, red ? '255,40,60' : '60,90,255', 0.9);
      rr(paint, cx - w * 0.28, c.y + s.len * 0.43, w * 0.26, 7, 3, red ? '#ff3b4e' : '#7b1c2a');
      rr(paint, cx + w * 0.02, c.y + s.len * 0.43, w * 0.26, 7, 3, red ? '#1d2c7b' : '#4a7bff');
    }
  }

  const grain = () => sprite('asphalt', 180, 180, (g) => {
    g.fillStyle = '#2a2e3d'; g.fillRect(0, 0, 180, 180);
    for (let i = 0; i < 2600; i++) {
      g.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${rnd(0.01, 0.06)})` : `rgba(0,0,0,${rnd(0.04, 0.22)})`;
      g.fillRect(Math.random() * 180, Math.random() * 180, rnd(1, 2.2), rnd(1, 2.2));
    }
    for (let i = 0; i < 3; i++) { g.strokeStyle = 'rgba(0,0,0,.28)'; g.lineWidth = 1; g.beginPath(); let x = rnd(20, 160); let y = rnd(20, 160); g.moveTo(x, y); for (let k = 0; k < 4; k++) { x += rnd(-14, 14); y += rnd(4, 14); g.lineTo(x, y); } g.stroke(); }
  });

  function ground(now) {
    const { mults } = level(); const n = mults.length;
    const end = lane * (n + 1);
    paint.fillStyle = paint.createPattern(grain(), 'repeat');
    paint.save(); paint.scale(1 / dpr, 1 / dpr); paint.fillRect(0, 0, (end + W) * dpr, H * dpr); paint.restore();
    // trottoir de départ et sa bordure
    paint.fillStyle = '#857d91'; paint.fillRect(-W, -20, lane + W, H + 40);
    paint.strokeStyle = 'rgba(30,24,40,.35)'; paint.lineWidth = 2;
    for (let y = 0; y < H; y += 34) {
      paint.beginPath(); paint.moveTo(0, y); paint.lineTo(lane - 12, y); paint.stroke();
      for (let x = (y / 34) % 2 ? 24 : 0; x < lane - 12; x += 48) { paint.beginPath(); paint.moveTo(x, y); paint.lineTo(x, y + 34); paint.stroke(); }
    }
    paint.fillStyle = '#d9d5df'; paint.fillRect(lane - 12, -20, 12, H + 40);
    paint.fillStyle = 'rgba(0,0,0,.35)'; paint.fillRect(lane, -20, 6, H + 40);
    // enseigne au néon du trottoir, qui grésille
    if (cam < lane) {
      const on = Math.sin(now / 90) > -0.96 && Math.sin(now / 1700) > -0.9;
      const x = lane * 0.44; const y = H * 0.24;
      rr(paint, x - 36, y - 20, 72, 40, 9, '#1c1230');
      paint.strokeStyle = on ? '#ff5fa8' : '#5a2a48'; paint.lineWidth = 2.5; paint.beginPath(); paint.roundRect(x - 32, y - 16, 64, 32, 7); paint.stroke();
      paint.font = '800 11px "Plus Jakarta Sans", sans-serif'; paint.textAlign = 'center'; paint.textBaseline = 'middle';
      paint.fillStyle = on ? '#ffe45c' : '#6a5c2c'; paint.fillText('NUGGETS', x, y - 5); paint.fillText('➜', x, y + 8);
      if (on) glow(x, y, 54, '255,95,168', 0.35);
    }
    // pointillés
    paint.fillStyle = 'rgba(232,236,246,.72)';
    for (let i = 1; i < n; i++) for (let y = -10; y < H; y += 46) paint.fillRect(lane * (i + 1) - 2, y, 4, 24);
    // arrivée : bordure, damier, herbe, fleurs, panneau
    paint.fillStyle = '#d9d5df'; paint.fillRect(end, -20, 12, H + 40);
    paint.fillStyle = '#276b3c'; paint.fillRect(end + 12, -20, W + lane * 2, H + 40);
    for (let k = 0; k < 190; k++) {
      const x = end + 40 + ((k * 67) % (lane * 2.6)); const y = (k * 131) % (H || 1);
      disc(paint, x, y, k % 9 === 0 || k % 11 === 0 ? 3 : 2, k % 9 === 0 ? '#ffe066' : k % 11 === 0 ? '#ff9ac4' : '#3a8c4e');
    }
    for (let y = 0; y < H; y += 16) for (let c = 0; c < 2; c++) { paint.fillStyle = (y / 16 + c) % 2 ? '#11131b' : '#f4f5fa'; paint.fillRect(end + 14 + c * 12, y, 12, 16); }
    const px = end + lane * 0.85; const py = H * 0.28;
    rr(paint, px - 4, py, 8, 46, 2, '#6b4520'); rr(paint, px - 46, py - 18, 92, 32, 7, '#f4b41a');
    paint.font = '800 13px "Plus Jakarta Sans", sans-serif'; paint.textAlign = 'center'; paint.textBaseline = 'middle';
    paint.fillStyle = '#3a2203'; paint.fillText('ARRIVÉE', px, py - 2);
    for (let k = 0; k < 9; k++) { // lucioles
      const x = end + 30 + ((k * 53) % (lane * 2)) + Math.sin(now / 900 + k) * 14; const y = ((k * 97) % (H || 1)) + Math.cos(now / 700 + k * 2) * 12;
      glow(x, y, 9, '255,240,150', 0.5 + 0.5 * Math.sin(now / 300 + k));
    }
  }

  // Lampadaires au-dessus de la route, une voie sur trois : une flaque de lumière chaude.
  function lamps(from, to) {
    for (let i = Math.floor(from / 3) * 3 - 1; i < to + 1; i += 3) {
      const x = lane * (i + 1);
      glow(x, H * 0.12, lane * 1.5, '255,196,110', 0.2);
      rr(paint, x - 3, -20, 6, 40, 3, '#171a26'); rr(paint, x - 9, 16, 18, 9, 4, '#232838');
      glow(x, 24, 16, '255,236,180', 0.95);
    }
  }

  // La plaque d'égout d'une voie, avec ce qu'elle paie ; passée, elle se retourne en pièce d'or.
  function manhole(i, now) {
    const { mults } = level();
    const x = laneX(i); const y = chickenY(); let r = Math.min(40, lane * 0.38);
    const flip = flipped.get(i); const t = flip === undefined ? 1 : clamp((now - flip) / 420, 0, 1);
    const passed = shown && i < shown.steps && (flip === undefined || t > 0.5);
    const next = shown && shown.state !== 'done' && i === shown.steps && !hop;
    const trap = shown?.state === 'done' && shown.hit === i && shown.result.outcome !== 'hit';
    if (next) {
      glow(x, y, r * 2, '255,205,66', 0.22 + 0.12 * Math.sin(now / 220));
      paint.save(); paint.translate(x, y); paint.rotate(now / 900);
      paint.strokeStyle = '#ffcd42'; paint.lineWidth = 3.5; paint.setLineDash([10, 9]);
      paint.beginPath(); paint.arc(0, 0, r + 8 + Math.sin(now / 220) * 2, 0, 7); paint.stroke();
      paint.restore();
      for (let k = 0; k < 3; k++) { // chevrons vers la plaque
        paint.fillStyle = `rgba(255,205,66,${0.2 + 0.7 * Math.max(0, Math.sin(now / 160 - k))})`;
        const cx = x - r - 26 + k * 7;
        paint.beginPath(); paint.moveTo(cx, y - 7); paint.lineTo(cx + 6, y); paint.lineTo(cx, y + 7); paint.lineTo(cx + 3, y); paint.fill();
      }
    }
    if (trap) glow(x, y, r * 2.2, '255,60,80', 0.35 + 0.2 * Math.sin(now / 150));
    paint.save(); paint.translate(x, y); paint.scale(Math.max(0.06, Math.abs(Math.cos(t * Math.PI))), 1);
    r *= 1 + Math.sin(t * Math.PI) * 0.18;
    const fill = paint.createRadialGradient(-r * 0.35, -r * 0.4, 2, 0, 0, r);
    const tones = passed ? ['#fff0b0', '#eda61f', '#8a5a0a'] : trap ? ['#ff9a9a', '#d1343f', '#6d121b'] : ['#8c93a8', '#4b5164', '#262a38'];
    tones.forEach((c, k) => fill.addColorStop(k / 2, c));
    disc(paint, 2, 3, r, 'rgba(0,0,0,.4)');
    disc(paint, 0, 0, r, fill);
    paint.strokeStyle = 'rgba(0,0,0,.35)'; paint.lineWidth = 2; paint.beginPath(); paint.arc(0, 0, r * 0.78, 0, 7); paint.stroke();
    for (let k = 0; k < 8; k++) disc(paint, Math.cos((k * Math.PI) / 4) * r * 0.89, Math.sin((k * Math.PI) / 4) * r * 0.89, 1.7, 'rgba(255,255,255,.4)');
    if (passed) { // reflet qui balaie la pièce
      const s = ((now / 1400 + i * 0.23) % 1.6) - 0.3;
      paint.save(); paint.beginPath(); paint.arc(0, 0, r, 0, 7); paint.clip();
      paint.fillStyle = 'rgba(255,255,255,.35)'; paint.rotate(-0.6); paint.fillRect(-r + s * r * 2.4, -r * 1.4, r * 0.3, r * 2.8);
      paint.restore();
    }
    if (!(passed && i === pos)) {
      paint.font = `800 ${clamp(r * 0.45, 11, 18)}px "Plus Jakarta Sans", sans-serif`;
      paint.textAlign = 'center'; paint.textBaseline = 'middle';
      paint.lineWidth = 3; paint.strokeStyle = 'rgba(12,14,22,.75)';
      const text = trap ? '💥' : times(mults[i]);
      paint.strokeText(text, 0, 0); paint.fillStyle = passed ? '#fff6d6' : '#fff'; paint.fillText(text, 0, 0);
    }
    paint.restore();
  }

  function barrier(i, now) {
    const t = clamp((now - (fallen.get(i) ?? 0)) / 430, 0, 1);
    const drop = bounce(t);
    const x = laneX(i); const w = lane * 0.82; const y = barrierY() - (1 - drop) * 150;
    paint.save();
    paint.globalAlpha = 0.4 + 0.6 * drop;
    paint.fillStyle = `rgba(0,0,0,${0.4 * drop})`; paint.fillRect(x - w / 2 + 4, barrierY() + 18, w, 7);
    for (const dx of [-w * 0.34, w * 0.28]) { rr(paint, x + dx, y - 2, 6, 24, 2, '#30333f'); rr(paint, x + dx - 6, y + 18, 18, 6, 3, '#1c1e27'); }
    paint.save(); paint.beginPath(); paint.roundRect(x - w / 2, y - 8, w, 17, 4); paint.clip();
    paint.fillStyle = '#f7f7fb'; paint.fillRect(x - w / 2, y - 8, w, 17);
    paint.fillStyle = '#e8364c';
    for (let k = -w / 2 - 17; k < w / 2; k += 24) { paint.beginPath(); paint.moveTo(x + k, y + 9); paint.lineTo(x + k + 12, y + 9); paint.lineTo(x + k + 29, y - 8); paint.lineTo(x + k + 17, y - 8); paint.fill(); }
    paint.restore();
    const blink = Math.floor(now / 420 + i) % 2;
    for (const [k, dx] of [-w * 0.33, w * 0.33].entries()) {
      const lit = blink === k;
      disc(paint, x + dx, y - 12, 4.5, lit ? '#ffd23f' : '#8a6a18');
      if (lit) glow(x + dx, y - 12, 24, '255,190,40', 0.9);
    }
    paint.restore();
  }

  // ---------- le poulet ----------
  // p : { jump 0..1, stretch, mood 'calm'|'scared'|'cool'|'fire', rot, scale, alpha, shadow }
  function hen(x, y, p, now) {
    const s = size() * (p.scale || 1); const jump = p.jump || 0;
    const still = !jump && !p.rot;
    const cycle = now % 5200;
    const peck = still && p.mood === 'calm' && cycle > 4300 ? Math.abs(Math.sin((cycle - 4300) / 110)) : 0; // picore
    const blink = now % 3100 < 110;
    const breathe = still ? Math.sin(now / 260) : 0;
    const shiver = still && (p.mood === 'scared' || p.mood === 'doom') ? Math.sin(now / (p.mood === 'doom' ? 9 : 28)) * (p.mood === 'doom' ? 2.4 : 1.1) : 0;
    if (p.shadow !== false) { paint.fillStyle = `rgba(0,0,0,${0.4 - jump * 0.22})`; paint.beginPath(); paint.ellipse(x, y + 27 * s, (24 - jump * 9) * s, (7 - jump * 3) * s, 0, 0, 7); paint.fill(); }
    if (p.mood === 'fire') for (let k = 0; k < 3; k++) glow(x - 6 * s - k * 7, y - jump * 40 * s + 4 - k * 9 * Math.sin(now / 90 + k), (34 - k * 6) * s, k ? '255,190,40' : '255,90,30', 0.55);
    paint.save();
    paint.globalAlpha = p.alpha ?? 1;
    paint.translate(x + shiver, y - jump * 40 * s + (p.stretch || 0) * 14 * s);
    paint.rotate((p.rot || 0) + (jump ? (jump - 0.5) * 0.18 : 0));
    paint.scale(s * (1 + (p.stretch || 0) * 0.28 - jump * 0.08), s * (1 - (p.stretch || 0) * 0.3 + jump * 0.12 + breathe * 0.018));
    paint.lineCap = 'round'; paint.lineJoin = 'round';
    const blob = (cx, cy, rx, ry, c0, c1, rot = 0) => {
      const g = paint.createRadialGradient(cx - rx * 0.4, cy - ry * 0.5, 2, cx, cy, rx * 1.3);
      g.addColorStop(0, c0); g.addColorStop(1, c1);
      paint.fillStyle = g; paint.strokeStyle = 'rgba(30,22,40,.85)'; paint.lineWidth = 1.8;
      paint.beginPath(); paint.ellipse(cx, cy, rx, ry, rot, 0, 7); paint.fill(); paint.stroke();
    };
    paint.strokeStyle = '#f59a1b'; paint.lineWidth = 3.4;
    for (const [k, dx] of [-6, 5].entries()) {
      const tuck = jump * 9; const swing = jump ? (k ? 5 : -5) * Math.cos(jump * Math.PI) : 0;
      paint.beginPath(); paint.moveTo(dx, 14); paint.lineTo(dx - tuck * 0.4 + swing, 25 - tuck); paint.lineTo(dx + 6 - tuck * 0.4 + swing, 26 - tuck); paint.stroke();
    }
    const wag = Math.sin(now / 190) * 0.07;
    for (const [a, len] of [[-0.75, 18], [-0.35, 20], [0.05, 16]]) blob(-17 - Math.cos(a + wag) * 7, -3 + Math.sin(a + wag) * 12, len / 2, 4.8, '#ffffff', '#bfc4da', a + wag);
    blob(-2, 3, 21, 16, '#ffffff', '#c4c8dd'); // corps
    paint.save(); // tête et cou, qui piquent quand le poulet picore
    paint.translate(8, 0); paint.rotate(peck * 0.85); paint.translate(-8 + peck * 3, peck * 4 + breathe * 0.7);
    blob(13, -13, 11.5, 12, '#ffffff', '#d3d7e8');
    paint.fillStyle = '#fbfbfe'; paint.beginPath(); paint.ellipse(9, -3, 8, 9, -0.3, 0, 7); paint.fill();
    paint.fillStyle = '#e8364c'; paint.strokeStyle = 'rgba(90,10,22,.9)'; paint.lineWidth = 1.4;
    const flop = jump * 3 + Math.sin(now / 130) * 0.8;
    paint.beginPath(); paint.moveTo(6, -23); paint.quadraticCurveTo(7 - flop, -34, 12, -27); paint.quadraticCurveTo(14 - flop, -36, 18, -26); paint.quadraticCurveTo(22 - flop, -31, 21, -21); paint.quadraticCurveTo(13, -27, 6, -23); paint.fill(); paint.stroke();
    paint.beginPath(); paint.ellipse(21, -5 + flop * 0.4, 3, 5, 0.2, 0, 7); paint.fill(); paint.stroke();
    paint.fillStyle = '#ffb02e'; paint.strokeStyle = 'rgba(110,60,0,.9)';
    const open = p.mood === 'doom' ? 7 : p.mood === 'scared' || jump > 0.3 ? 3.5 : 0;
    paint.beginPath(); paint.moveTo(22, -16); paint.lineTo(33, -11 - open); paint.lineTo(22, -11); paint.closePath(); paint.fill(); paint.stroke();
    paint.beginPath(); paint.moveTo(22, -11); paint.lineTo(31, -10 + open); paint.lineTo(22, -8); paint.closePath(); paint.fill(); paint.stroke();
    if (p.mood === 'cool') { // les lunettes tombent sur le bec
      const d = (1 - bounce(clamp((now - cool) / 500, 0, 1))) * 46;
      rr(paint, 8, -20 - d, 11, 8, 2, '#101018'); rr(paint, 20, -20 - d, 8, 7, 2, '#101018');
      paint.strokeStyle = '#101018'; paint.lineWidth = 2; paint.beginPath(); paint.moveTo(2, -18 - d); paint.lineTo(22, -18 - d); paint.stroke();
      paint.fillStyle = 'rgba(255,255,255,.7)'; paint.fillRect(10, -18.5 - d, 3, 2);
    } else if (p.mood === 'doom') { // les yeux lui sortent de la tête
      for (const [ex, ey, r] of [[10, -19, 7], [21, -18, 8.5]]) { disc(paint, ex, ey, r, '#fff'); paint.strokeStyle = '#17121f'; paint.lineWidth = 1.5; paint.stroke(); disc(paint, ex + Math.sin(now / 25), ey, 1.6, '#17121f'); }
    } else if (blink && p.mood !== 'scared') {
      paint.strokeStyle = '#17121f'; paint.lineWidth = 2; paint.beginPath(); paint.moveTo(13, -15); paint.lineTo(19, -15); paint.stroke();
    } else {
      const wide = p.mood === 'scared';
      if (wide) { disc(paint, 15.5, -15, 5.4, '#fff'); paint.strokeStyle = '#17121f'; paint.lineWidth = 1.4; paint.stroke(); }
      disc(paint, 16 + (wide ? Math.sin(now / 90) : 0), -15, wide ? 2 : 2.8, '#17121f');
      if (!wide) disc(paint, 16.9, -15.9, 0.95, '#fff');
    }
    paint.restore();
    paint.save(); paint.translate(3, -1); paint.rotate(jump ? Math.sin(now / 28) * 0.8 - 0.35 : 0.12 + breathe * 0.05);
    blob(-8, 4, 12.5, 7.8, '#f6f7fc', '#b0b5cf');
    paint.restore();
    paint.restore();
  }

  // Le poulet de face, aplati contre l'écran, ailes et pattes écartées.
  function faceplant(x, y, s, squish, now) {
    paint.save(); paint.translate(x, y); paint.scale(s * (1 + squish), s * (1 - squish * 0.7));
    paint.lineJoin = 'round'; paint.lineCap = 'round';
    const ink = 'rgba(30,22,40,.9)';
    const oval = (cx, cy, rx, ry, fill, rot = 0) => { paint.beginPath(); paint.ellipse(cx, cy, rx, ry, rot, 0, 7); paint.fillStyle = fill; paint.fill(); paint.strokeStyle = ink; paint.lineWidth = 1.6; paint.stroke(); };
    for (const side of [-1, 1]) { // ailes en croix et pattes en grenouille
      for (const [dy, len, a] of [[-12, 19, -0.5], [-2, 23, -0.12], [8, 18, 0.3]]) oval(side * (24 + len / 3), dy, len * 0.7, 5.5, '#f1f2fa', side * a);
      paint.strokeStyle = '#f59a1b'; paint.lineWidth = 4;
      paint.beginPath(); paint.moveTo(side * 11, 20); paint.lineTo(side * 22, 33); paint.lineTo(side * 33, 31); paint.moveTo(side * 22, 33); paint.lineTo(side * 26, 42); paint.moveTo(side * 22, 33); paint.lineTo(side * 15, 43); paint.stroke();
    }
    const g = paint.createRadialGradient(-8, -10, 3, 0, 0, 40); g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#ccd0e4');
    oval(0, 2, 27, 27, g);
    paint.fillStyle = '#e8364c'; paint.strokeStyle = ink;
    paint.beginPath(); paint.moveTo(-10, -23); paint.quadraticCurveTo(-13, -38, -3, -29); paint.quadraticCurveTo(0, -42, 6, -29); paint.quadraticCurveTo(15, -36, 10, -23); paint.closePath(); paint.fill(); paint.stroke();
    paint.lineWidth = 3; paint.strokeStyle = '#17121f';
    for (const ex of [-12, 12]) { paint.beginPath(); paint.moveTo(ex - 5, -13); paint.lineTo(ex + 5, -3); paint.moveTo(ex + 5, -13); paint.lineTo(ex - 5, -3); paint.stroke(); }
    oval(0, 7, 13, 8, '#ffb02e'); paint.beginPath(); paint.moveTo(-12, 7); paint.quadraticCurveTo(0, 12, 12, 7); paint.strokeStyle = '#a5620a'; paint.lineWidth = 1.6; paint.stroke();
    oval(5 + Math.sin(now / 120), 18, 4, 7, '#ff6f91', 0.25); // la langue qui pend
    for (const cx of [-18, 18]) disc(paint, cx, 6, 5, 'rgba(255,100,130,.35)');
    paint.restore();
  }

  // Ce qui se passe sur la vitre de l'écran : envol, choc qui la fêle, puis glissade.
  function lens(x, now) {
    if (!dead?.lens || calm.matches) return;
    const age = now - dead.at;
    if (age < 120 || age > 2300) return;
    const big = Math.min(W, H) / 120; const cx = W / 2; const cy = H * 0.5;
    if (age < 400) { // il vole vers nous en tournoyant
      const t = (age - 120) / 280;
      paint.save(); paint.translate(x - cam + (cx - x + cam) * t, chickenY() + (cy - chickenY()) * t - Math.sin(t * Math.PI) * 70);
      paint.rotate((1 - t) * Math.PI * 4);
      faceplant(0, 0, 0.6 + (big - 0.6) * t * t, 0, now);
      paint.restore();
      return;
    }
    const t = age - 400;
    const slide = clamp((t - 750) / 1100, 0, 1); const y = cy + slide * slide * (H * 0.9);
    const fade = clamp((2300 - age) / 300, 0, 1);
    paint.save(); paint.globalAlpha = fade;
    paint.strokeStyle = 'rgba(235,242,255,.75)'; paint.lineWidth = 1.5; // la vitre se fêle
    const spread = out(clamp(t / 130, 0, 1));
    for (const c of dead.cracks) {
      paint.beginPath(); paint.moveTo(cx, cy);
      for (const [dist, off] of c) paint.lineTo(cx + Math.cos(off) * dist * spread, cy + Math.sin(off) * dist * spread);
      paint.stroke();
    }
    if (slide) { // la trace qu'il laisse en glissant
      const smear = paint.createLinearGradient(0, cy, 0, y);
      smear.addColorStop(0, 'rgba(255,255,255,0)'); smear.addColorStop(1, 'rgba(255,255,255,.28)');
      paint.fillStyle = smear; paint.fillRect(cx - big * 24, cy, big * 48, y - cy);
    }
    faceplant(cx, y + Math.sin(t / 45) * (slide ? 2.5 : 0), big, Math.exp(-t / 120) * 0.45 + 0.06, now);
    paint.restore();
    stamp(cx, H * 0.15, t);
  }
  function stamp(x, y, t) {
    if (t < 0 || t >= 1500) return;
    paint.save(); paint.globalAlpha = clamp((1500 - t) / 250, 0, 1); paint.translate(x, y); paint.rotate(-0.13); const k = pop(clamp(t / 260, 0, 1)); paint.scale(k, k);
    paint.beginPath(); for (let i = 0; i < 28; i++) { const r = i % 2 ? 48 : 78; const a = (i / 28) * Math.PI * 2; paint.lineTo(Math.cos(a) * r * 1.3, Math.sin(a) * r * 0.7); } paint.closePath();
    paint.fillStyle = '#ffd23f'; paint.fill(); paint.lineWidth = 4; paint.strokeStyle = '#17121f'; paint.stroke();
    paint.font = '800 34px "Plus Jakarta Sans", sans-serif'; paint.textAlign = 'center'; paint.textBaseline = 'middle'; paint.lineJoin = 'round';
    paint.lineWidth = 7; paint.strokeText('SPLAT !', 0, 1); paint.fillStyle = '#e8364c'; paint.fillText('SPLAT !', 0, 1);
    paint.restore();
  }

  // Première mort : il s'envole en tournoyant et retombe à plat sur la route.
  function squashed(x, y, age) {
    const s = size(); const k = 1 + Math.exp(-age / 90) * Math.sin(age / 40) * 0.25;
    paint.save(); paint.translate(x, y); paint.scale(s * k, s / k);
    paint.fillStyle = 'rgba(0,0,0,.4)'; paint.beginPath(); paint.ellipse(3, 12, 34, 15, 0.15, 0, 7); paint.fill();
    paint.fillStyle = '#f4f5fb'; paint.strokeStyle = 'rgba(30,22,40,.8)'; paint.lineWidth = 1.6;
    paint.beginPath(); paint.ellipse(0, 6, 31, 15, 0.15, 0, 7); paint.fill(); paint.stroke();
    paint.fillStyle = '#e8364c'; paint.beginPath(); paint.moveTo(-20, -4); paint.lineTo(-17, -15); paint.lineTo(-11, -7); paint.lineTo(-6, -14); paint.lineTo(-3, -4); paint.fill();
    paint.fillStyle = '#ffb02e'; paint.beginPath(); paint.moveTo(22, 8); paint.lineTo(36, 14); paint.lineTo(22, 16); paint.fill();
    paint.strokeStyle = '#17121f'; paint.lineWidth = 2.6; paint.lineCap = 'round';
    for (const ex of [-12, 4]) { paint.beginPath(); paint.moveTo(ex - 3, 1); paint.lineTo(ex + 3, 7); paint.moveTo(ex + 3, 1); paint.lineTo(ex - 3, 7); paint.stroke(); }
    paint.strokeStyle = '#f59a1b'; paint.lineWidth = 3; const tw = Math.sin(age / 60) * 4 * Math.exp(-age / 900);
    paint.beginPath(); paint.moveTo(10, -5); paint.lineTo(13 + tw, -20); paint.lineTo(8 + tw, -25); paint.moveTo(13 + tw, -20); paint.lineTo(18 + tw, -25); paint.stroke();
    paint.restore();
  }
  function flattened(x, now) {
    const age = now - dead.at; const fly = clamp(age / 700, 0, 1);
    if (fly < 1 && !calm.matches) hen(x + Math.sin(fly * Math.PI) * 20, chickenY() - Math.sin(fly * Math.PI) * H * 0.26, { mood: 'scared', rot: fly * Math.PI * 5, scale: 1 + Math.sin(fly * Math.PI) * 0.7, shadow: false }, now);
    else squashed(x, chickenY(), age - 700);
  }

  // Ce qui reste sur la route : des plumes et une petite tombe qui sort du bitume.
  function grave(x, y, age) {
    const t = calm.matches ? 1 : clamp((age - 1900) / 450, 0, 1);
    for (let k = 0; k < 14; k++) { paint.save(); paint.translate(x + Math.sin(k * 7.3) * lane * 0.38, y + 14 + Math.cos(k * 4.1) * 20); paint.rotate(k * 2.3); paint.fillStyle = '#e9ebf6'; paint.beginPath(); paint.ellipse(0, 0, 8, 2.6, 0, 0, 7); paint.fill(); paint.restore(); }
    if (!t) return;
    const s = size(); const up = pop(t);
    paint.save(); paint.translate(x, y + 22 * s);
    paint.fillStyle = 'rgba(0,0,0,.45)'; paint.beginPath(); paint.ellipse(4, 4, 34 * s, 9 * s, 0, 0, 7); paint.fill();
    paint.beginPath(); paint.rect(-60, -100 * s, 120, 100 * s); paint.clip(); // elle monte depuis le sol
    paint.translate(0, (1 - up) * 70 * s); paint.scale(s, s);
    paint.beginPath(); paint.roundRect(-24, -56, 48, 58, [24, 24, 3, 3]);
    paint.fillStyle = across(paint, -24, 24, ['#cfd3e2', '#a7adc2', '#747a93']); paint.fill(); paint.strokeStyle = '#2a2d3d'; paint.lineWidth = 2; paint.stroke();
    paint.fillStyle = '#343850'; paint.textAlign = 'center'; paint.textBaseline = 'middle';
    paint.font = '800 15px "Plus Jakarta Sans", sans-serif'; paint.fillText('RIP', 0, -32);
    paint.font = '700 8px "Plus Jakarta Sans", sans-serif'; paint.fillText(`voie ${pos + 1}`, 0, -18);
    paint.fillStyle = '#ffd23f'; paint.beginPath(); paint.moveTo(-7, -9); paint.lineTo(7, -5); paint.lineTo(-7, -1); paint.fill(); // un petit bec gravé
    paint.restore();
    if (t === 1) glow(x, y - 6, 46 * s, '150,190,255', 0.16);
  }

  // L'âme du poulet monte au ciel, avec son auréole.
  function ghost(x, y, age, now) {
    const t = clamp((age - (dead.lens ? 2100 : 900)) / 2600, 0, 1);
    if (t <= 0 || t >= 1) return;
    const gx = x + Math.sin(t * 9) * 12; const gy = y - out(t) * H * 0.5;
    const alpha = Math.sin(t * Math.PI) * 0.8;
    glow(gx, gy, 60 * size(), '190,220,255', alpha * 0.6);
    paint.save(); paint.globalAlpha = alpha;
    for (const side of [-1, 1]) { paint.fillStyle = '#eef4ff'; paint.beginPath(); paint.ellipse(gx + side * 30 * size(), gy - 4, 17 * size(), 7 * size(), side * (-0.5 + Math.sin(now / 90) * 0.35), 0, 7); paint.fill(); }
    paint.strokeStyle = '#ffe45c'; paint.lineWidth = 4; paint.beginPath(); paint.ellipse(gx + 12 * size(), gy - 40 * size(), 14 * size(), 5 * size(), 0, 0, 7); paint.stroke();
    paint.restore();
    hen(gx, gy, { mood: 'calm', alpha, shadow: false }, now);
  }

  // ---------- effets ----------
  const COLORS = { coin: ['#ffd23f', '#ffb000', '#fff0a8'], feather: ['#ffffff', '#e7e9f5', '#c9cde0'], conf: ['#ff5fa8', '#ffd23f', '#5ee0a0', '#64a8ff', '#c792ff'], spark: ['#fff3b0', '#ffc44d', '#ff7a1f'], dust: ['#b9bdd0', '#8f94ab'], smoke: ['#aab0c6'], sweat: ['#8fd8ff'], flame: ['#ff3d1f', '#ff8a1f', '#ffd23f'], debris: ['#e8364c', '#ffd23f', '#c9cde0', '#101117'] };
  function burst(x, y, kind, count, power = 1) {
    if (calm.matches) return;
    const colors = COLORS[kind];
    for (let i = 0; i < count && bits.length < 420; i++) {
      let a = rnd(0, Math.PI * 2); let v = rnd(60, 280) * power; let lift = 200; let g = 620; let life = rnd(0.7, 1.3); let size_ = rnd(4, 9);
      if (kind === 'feather') { v = rnd(60, 340) * power; lift = 80; g = 130; life = rnd(1, 2.6); }
      if (kind === 'dust') { a = i % 2 ? rnd(-0.3, 0.35) : Math.PI + rnd(-0.35, 0.3); v = rnd(50, 170); lift = 10; g = 0; life = rnd(0.25, 0.55); size_ = rnd(4, 10); }
      if (kind === 'spark') { v = rnd(90, 320); lift = 40; g = 700; life = rnd(0.2, 0.55); size_ = rnd(2, 4); }
      if (kind === 'smoke') { a = -Math.PI / 2 + rnd(-0.35, 0.35); v = rnd(14, 46); lift = 0; g = -14; life = rnd(0.9, 1.9); size_ = rnd(5, 11); }
      if (kind === 'sweat') { a = rnd(-2.8, -1.9); v = rnd(60, 120); lift = 40; g = 420; life = 0.6; size_ = 3.5; }
      if (kind === 'flame') { a = -Math.PI / 2 + rnd(-0.5, 0.5); v = rnd(30, 90); lift = 20; g = -90; life = rnd(0.25, 0.55); size_ = rnd(5, 10); }
      bits.push({ x: x + (kind === 'smoke' ? rnd(-14, 14) : kind === 'flame' ? rnd(-22, 14) : 0), y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - lift, g, life, max: life, color: colors[i % colors.length], size: size_, rot: rnd(0, 7), spin: rnd(-9, 9), kind });
    }
  }
  function particles(dt) {
    for (const b of bits) {
      b.life -= dt; b.vy += b.g * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.rot += b.spin * dt;
      if (b.kind === 'feather') { b.vx *= 0.96; b.vy *= 0.96; b.x += Math.sin(b.rot) * 0.6; }
      const a = clamp(b.life * 1.8, 0, 1);
      if (b.kind === 'spark') { paint.strokeStyle = b.color; paint.globalAlpha = a; paint.lineWidth = b.size * 0.7; paint.beginPath(); paint.moveTo(b.x, b.y); paint.lineTo(b.x - b.vx * 0.03, b.y - b.vy * 0.03); paint.stroke(); paint.globalAlpha = 1; continue; }
      paint.save(); paint.translate(b.x, b.y); paint.globalAlpha = a;
      if (b.kind === 'dust' || b.kind === 'smoke') { paint.globalAlpha = a * (b.kind === 'smoke' ? 0.16 : 0.45); disc(paint, 0, 0, b.size * (1 + (b.max - b.life) * 1.6), b.color); paint.restore(); continue; }
      if (b.kind === 'flame') { paint.globalCompositeOperation = 'lighter'; disc(paint, 0, 0, b.size * (b.life / b.max + 0.25), b.color); paint.restore(); continue; }
      paint.rotate(b.kind === 'sweat' ? 0 : b.rot); paint.fillStyle = b.color;
      if (b.kind === 'feather') { paint.beginPath(); paint.ellipse(0, 0, b.size * 1.5, b.size * 0.45, 0, 0, 7); paint.fill(); paint.strokeStyle = 'rgba(90,95,130,.6)'; paint.lineWidth = 1; paint.beginPath(); paint.moveTo(-b.size * 1.5, 0); paint.lineTo(b.size * 1.5, 0); paint.stroke(); }
      else if (b.kind === 'coin') { const w = b.size * Math.abs(Math.cos(b.rot * 1.6)) + 1; paint.rotate(-b.rot); paint.beginPath(); paint.ellipse(0, 0, w, b.size, 0, 0, 7); paint.fill(); paint.strokeStyle = '#9a6a00'; paint.lineWidth = 1.2; paint.stroke(); }
      else if (b.kind === 'sweat') { paint.beginPath(); paint.moveTo(0, -b.size * 1.8); paint.quadraticCurveTo(b.size * 1.3, b.size, 0, b.size); paint.quadraticCurveTo(-b.size * 1.3, b.size, 0, -b.size * 1.8); paint.fill(); }
      else paint.fillRect(-b.size / 2, -b.size / 4, b.size, b.size / 2);
      paint.restore();
    }
    bits = bits.filter((b) => b.life > 0);
  }
  const mark = (kind, x, y, o = {}) => { if (!calm.matches) marks.push({ kind, x, y, at: clock, ...o }); };
  function overlays(now) {
    for (const m of marks) {
      const t = (now - m.at) / m.ms;
      if (t < 0 || t > 1) continue;
      paint.save();
      if (m.kind === 'ring') {
        paint.globalAlpha = 1 - t; paint.strokeStyle = m.color; paint.lineWidth = 6 * (1 - t) + 1;
        paint.beginPath(); paint.ellipse(m.x, m.y, m.r * out(t), m.r * out(t) * 0.55, 0, 0, 7); paint.stroke();
      } else {
        paint.translate(m.x, m.y - out(t) * 70); const s = pop(clamp(t * 4, 0, 1)); paint.scale(s, s);
        paint.globalAlpha = clamp((1 - t) * 3, 0, 1);
        paint.font = '800 24px "Plus Jakarta Sans", sans-serif'; paint.textAlign = 'center'; paint.textBaseline = 'middle';
        paint.lineWidth = 5; paint.strokeStyle = '#17121f'; paint.strokeText(m.text, 0, 0); paint.fillStyle = m.color; paint.fillText(m.text, 0, 0);
      }
      paint.restore();
    }
    marks = marks.filter((m) => now - m.at <= m.ms);
  }
  // Grand bandeau de victoire, avec des rayons qui tournent.
  function drawBanner(now) {
    if (!banner) return;
    const age = now - banner.at;
    if (age > 3200) { banner = null; return; }
    const alpha = clamp((3200 - age) / 400, 0, 1); const s = pop(clamp(age / 380, 0, 1));
    paint.save(); paint.globalAlpha = alpha; paint.translate(W / 2, H * 0.27); paint.scale(s, s);
    paint.save(); paint.rotate(now / 1800); paint.fillStyle = 'rgba(255,210,63,.13)';
    for (let k = 0; k < 12; k++) { paint.rotate(Math.PI / 6); paint.beginPath(); paint.moveTo(0, 0); paint.lineTo(-24, -170); paint.lineTo(24, -170); paint.fill(); }
    paint.restore();
    paint.textAlign = 'center'; paint.textBaseline = 'middle'; paint.lineJoin = 'round';
    paint.font = '800 44px "Plus Jakarta Sans", sans-serif'; paint.lineWidth = 9; paint.strokeStyle = '#17121f';
    paint.strokeText(banner.title, 0, 0); paint.fillStyle = banner.color; paint.fillText(banner.title, 0, 0);
    paint.font = '800 15px "Plus Jakarta Sans", sans-serif'; paint.lineWidth = 5;
    paint.strokeText(banner.sub, 0, 34); paint.fillStyle = '#fff'; paint.fillText(banner.sub, 0, 34);
    paint.restore();
  }

  // ---------- décor roulant ----------
  function traffic(dt, now) {
    const n = level().mults.length;
    if (!calm.matches && now >= nextCar) {
      nextCar = now + rnd(150, 340);
      const first = shown ? shown.steps : 0; // jamais sur les voies déjà fermées
      const lo = Math.max(first, Math.floor(cam / lane) - 2); const hi = Math.min(n - 1, Math.ceil((cam + W) / lane));
      if (hi >= lo) {
        const i = lo + Math.floor(Math.random() * (hi - lo + 1));
        const busy = hop?.to === i || (Boolean(shown) && i === pos) || cars.some((c) => c.lane === i);
        if (!busy) {
          const roll = Math.random();
          const kind = roll < 0.15 ? 'truck' : roll < 0.27 ? 'taxi' : roll < 0.33 ? 'police' : roll < 0.45 ? 'moto' : 'car';
          cars.push({ lane: i, y: -lengthOf(kind) - 10, v: kind === 'truck' ? rnd(340, 460) : kind === 'moto' ? rnd(700, 940) : rnd(400, 720), color: Math.floor(rnd(0, 6)), kind, stop: null, passed: false });
        }
      }
    }
    const playing = shown?.state === 'playing';
    for (const c of cars) {
      if (c.run) { const t = clamp((now - c.run.at) / c.run.ms, 0, 1); c.y = c.run.from + (c.run.to - c.run.from) * t ** 2.4; if (t >= 1) c.run = null; }
      else if (c.stop === null) c.y += c.v * dt;
      else c.y += (c.stop - c.y) * Math.min(1, dt * 14); // freinage derrière la barrière
      if (!c.passed && c.stop === null && c.y + lengthOf(c.kind) > chickenY()) { // souffle au passage, près du poulet
        c.passed = true;
        const away = Math.abs(c.lane - pos);
        if (playing && away <= 2 && now - lastPass > 320) { lastPass = now; sfx(c.kind === 'moto' ? 'moto' : 'pass', { vol: away <= 1 ? 1 : 0.55 }); }
      }
    }
    cars = cars.filter((c) => c.y < H + 60);
  }

  // Ambiance d'une partie en cours : cœur qui s'emballe, sueur, petits caquètements, vapeur des égouts.
  function life(now) {
    const playing = shown?.state === 'playing';
    window.sfx.street(Boolean(playing));
    if (now >= nextSteam) {
      nextSteam = now + rnd(500, 1500);
      const i = Math.max(shown?.steps ?? 0, Math.floor(cam / lane)) + Math.floor(rnd(0, 4));
      if (i < level().mults.length) burst(laneX(i), chickenY() - 8, 'smoke', 4);
    }
    if (!playing || hop) return;
    if (shown.mult >= 8 && !calm.matches && now >= nextFlame) { nextFlame = now + 45; burst(laneX(pos) - 6, chickenY() + 8, 'flame', 2); }
    if (shown.mult >= 3 && now >= nextBeat) {
      nextBeat = now + clamp(1100 - shown.mult * 30, 520, 1000);
      sfx('heart');
      burst(laneX(pos) + 14, chickenY() - 24 * size(), 'sweat', 2);
    }
    if (now >= nextBok) { if (nextBok) sfx('cluck', { vol: 0.5, n: Math.floor(rnd(0, 4)) }); nextBok = now + rnd(3500, 8000); }
  }

  const mood = () => (stare ? 'doom' : cool ? 'cool' : shown?.state !== 'playing' ? 'calm' : shown.mult >= 8 ? 'fire' : shown.mult >= 3 ? 'scared' : 'calm');

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const real = Math.min(0.05, (now - (last || now)) / 1000);
    last = now; clock = now;
    if (!W || !H) return;
    // Arrêt sur image puis ralenti, à l'impact.
    const dt = now < freeze ? 0 : now < slow ? real * 0.32 : real;
    const { mults } = level(); const n = mults.length;

    let x = laneX(pos); const p = { mood: mood(), jump: 0, stretch: 0 };
    if (hop) {
      const age = now - hop.at;
      if (age < hop.wind) p.stretch = Math.sin((age / hop.wind) * Math.PI / 2) * 0.8; // prend son élan
      else {
        const t = clamp((age - hop.wind) / hop.ms, 0, 1);
        x = laneX(hop.from) + (laneX(hop.to) - laneX(hop.from)) * t;
        p.jump = Math.sin(Math.PI * t);
        if (t >= 1) { pos = hop.to; landed = now; const { done } = hop; hop = null; done(); }
      }
    } else { const t = now - landed; if (t < 420) p.stretch = Math.exp(-t / 110) * Math.cos(t / 42); } // s'écrase et rebondit
    if (shown?.state === 'done' && shown.result.outcome === 'cross' && !hop) { p.jump = Math.abs(Math.sin(now / 220)) * 0.7; p.rot = Math.sin(now / 440) * 0.25; } // danse

    const worldEnd = lane * (n + 3);
    const target = clamp(x - clamp(W * 0.32, lane * 0.5, lane * 1.5), 0, Math.max(0, worldEnd - W));
    cam += (target - cam) * (calm.matches ? 1 : Math.min(1, real * 6));
    zoom = stare && !dead ? Math.min(0.34, zoom + real * 0.75) : Math.max(0, zoom - real * (dead ? 0.5 : 0.28));
    traffic(dt, now);
    life(now);

    paint.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint.clearRect(0, 0, W, H);
    paint.save();
    if (shake > 0) { shake = Math.max(0, shake - real); paint.translate(rnd(-1, 1) * shake * 30, rnd(-1, 1) * shake * 24); }
    if (zoom > 0) { const zx = x - cam; const zy = chickenY(); paint.translate(zx, zy); paint.scale(1 + zoom, 1 + zoom); paint.translate(-zx, -zy); }
    paint.translate(-cam, 0);
    ground(now);
    if (skid !== null) {
      paint.fillStyle = 'rgba(8,9,14,.55)';
      for (const dx of [-carW() * 0.34, carW() * 0.34]) paint.fillRect(laneX(skid) + dx - 4, -20, 8, chickenY() + 60);
    }
    const from = Math.max(0, Math.floor(cam / lane) - 2); const to = Math.min(n, Math.ceil((cam + W) / lane) + 1);
    for (let i = from; i < to; i++) manhole(i, now);

    if (!dead) hen(x, chickenY(), p, now);

    for (const c of cars) drawCar(c, now);
    for (let i = from; i < to; i++) if (fallen.has(i)) barrier(i, now);
    lamps(from, to);
    particles(dt);
    if (dead?.lens) grave(x, chickenY(), now - dead.at); // devant les plumes qui retombent
    else if (dead) { flattened(x, now); stamp(x, chickenY() - H * 0.24, now - dead.at - 200); }
    if (dead) ghost(x, chickenY() - 40, now - dead.at, now);
    if (stare && !dead) { // le noir se fait, les phares l'éblouissent, et il comprend
      const t = clamp((now - stare) / 420, 0, 1);
      paint.fillStyle = `rgba(4,6,16,${t * 0.45})`; paint.fillRect(cam - W, -H, W * 3, H * 3);
      glow(x, barrierY() - 20, lane * (0.8 + t), '255,244,200', 0.35 + t * 0.55);
      hen(x, chickenY(), p, now);
      paint.save(); paint.translate(x + 30 * size(), chickenY() - 52 * size()); const k = pop(clamp(t * 2.4, 0, 1)); paint.scale(k, k);
      disc(paint, 0, 0, 15, '#fff'); paint.strokeStyle = '#17121f'; paint.lineWidth = 3; paint.stroke();
      paint.font = '800 22px "Plus Jakarta Sans", sans-serif'; paint.textAlign = 'center'; paint.textBaseline = 'middle'; paint.fillStyle = '#e8364c'; paint.fillText('!', 0, 1);
      paint.restore();
    }
    overlays(now);
    paint.restore();

    // nuit sur les bords, éclair, bandeau, numéro de voie et avancée
    const shade = paint.createRadialGradient(W / 2, H * 0.62, H * 0.28, W / 2, H * 0.62, Math.max(W, H) * 0.78);
    shade.addColorStop(0, 'rgba(8,10,26,0)'); shade.addColorStop(1, 'rgba(8,10,26,.62)');
    paint.fillStyle = shade; paint.fillRect(0, 0, W, H);
    if (dead) { // le monde perd ses couleurs
      paint.save(); paint.globalCompositeOperation = 'saturation'; paint.globalAlpha = clamp((now - dead.at - 700) / 900, 0, 0.8);
      paint.fillStyle = '#808080'; paint.fillRect(0, 0, W, H); paint.restore();
    }
    if (shown?.state === 'playing' && shown.mult >= 3) { // la tension monte : bords rouges qui battent
      const beat = paint.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.7);
      beat.addColorStop(0, 'rgba(255,40,70,0)'); beat.addColorStop(1, `rgba(255,40,70,${clamp(shown.mult / 40, 0.1, 0.3) * (0.6 + 0.4 * Math.sin(now / 170))})`);
      paint.fillStyle = beat; paint.fillRect(0, 0, W, H);
    }
    if (flash) { const t = (now - flash.at) / flash.ms; if (t >= 1) flash = null; else { paint.fillStyle = `rgba(${flash.color},${(1 - t) * flash.alpha})`; paint.fillRect(0, 0, W, H); } }
    lens(x, now);
    drawBanner(now);
    const steps = shown?.steps ?? 0;
    const label = `Voie ${clamp(steps, 0, n)} / ${n}`;
    paint.font = '700 12px "Plus Jakarta Sans", sans-serif';
    const tw = paint.measureText(label).width;
    rr(paint, 10, 10, tw + 20, 26, 13, 'rgba(8,10,22,.72)');
    paint.fillStyle = '#e9ecf8'; paint.textAlign = 'left'; paint.textBaseline = 'middle'; paint.fillText(label, 20, 23.5);
    const bar = (W - 20) * (steps / n);
    rr(paint, 10, H - 14, W - 20, 6, 3, 'rgba(255,255,255,.14)');
    if (steps) { rr(paint, 10, H - 14, Math.max(6, bar), 6, 3, across(paint, 10, W - 10, ['#ffcd42', '#ff8a1f', '#ff3d5c'])); glow(10 + bar, H - 11, 14, '255,205,66', 0.9); }
  }

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = box.clientWidth; H = box.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    lane = Math.round(clamp(W / 4.4, 80, 128));
    sprites.clear(); cars = [];
    if (shown) place(shown);
    cam = Math.max(0, laneX(pos) - lane * 1.5);
  }
  const watch = new ResizeObserver(resize);
  watch.observe(box);

  // Met la scène dans l'état d'une partie, sans animation.
  function place(g) {
    hop = null;
    const crushed = g?.state === 'done' && g.result.outcome === 'hit';
    stare = null;
    if (!crushed) dead = null; else if (!dead) dead = { at: clock - 8000, cracks: [], lens: false };
    skid = crushed ? g.steps : null;
    pos = !g ? -1 : crushed ? g.steps : g.state === 'done' && g.result.outcome === 'cross' ? g.steps : g.steps - 1;
    for (const i of [...fallen.keys()]) if (!g || i >= g.steps) { fallen.delete(i); flipped.delete(i); }
    if (g) for (let i = 0; i < g.steps; i++) if (!fallen.has(i)) fallen.set(i, 0);
    if (!g) { bits = []; cars = []; marks = []; banner = null; cool = null; }
    cars = cars.filter((c) => !g || g.state === 'done' || c.lane >= g.steps || c.stop !== null);
  }

  const jumpTo = (to, ms, wind = 70) => new Promise((done) => { hop = { from: pos, to, at: clock, wind, ms, done }; });
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

  // Une voie de plus : le poulet saute, la barrière claque derrière, la voiture qui arrivait pile, la plaque se change en or.
  async function advance(g) {
    const i = g.steps - 1; const n = level().mults.length;
    for (const c of cars.filter((k) => k.lane === i)) {
      const len = lengthOf(c.kind);
      if (c.y + len < barrierY() - 16) { c.stop = barrierY() - 18 - len; sfx('brake'); sfx('honk', { at: 0.22 }); burst(laneX(i), barrierY() - 20, 'smoke', 7); }
      else c.v = 1700;
    }
    sfx('cluck', { n: i % 8 });
    sfx('flap', { at: 0.06 });
    await jumpTo(i, 260);
    shown = g;
    const y = chickenY();
    fallen.set(i, clock); flipped.set(i, clock);
    zoom = 0.045;
    sfx('land'); sfx('step', { n: i });
    sfx('slam', { at: 0.15 });
    setTimeout(() => { burst(laneX(i), barrierY() + 20, 'spark', 14); shake = Math.max(shake, calm.matches ? 0 : 0.14); }, 160);
    burst(laneX(i), y + 26 * size(), 'dust', 14);
    burst(laneX(i), y, 'coin', 6 + Math.min(10, Math.floor(g.mult)));
    burst(laneX(i) - 10, y, 'feather', 3, 0.5);
    mark('ring', laneX(i), y + 18, { ms: 420, r: lane * 0.75, color: '#ffd23f' });
    mark('text', laneX(i), y - 50 * size(), { ms: 950, text: times(g.mult), color: g.mult >= 8 ? '#ff6a4d' : g.mult >= 3 ? '#ffb02e' : '#ffe45c' });
    if (g.result?.outcome === 'cross' || g.steps >= n) {
      await wait(160);
      sfx('flap');
      await jumpTo(g.steps, 340);
      celebrate(g, 'TRAVERSÉE !');
      sfx('rooster', { at: 0.1 });
    } else if (g.result?.outcome === 'cap') celebrate(g, 'PLAFOND !');
  }

  // Victoire : bandeau, pluie de pièces, confettis et feux d'artifice.
  function celebrate(g, title) {
    cool = clock;
    banner = { at: clock, title, sub: g.bet ? `${signed(g.result.net)} ROY · ${times(g.result.mult || g.mult || 1)}` : times(g.result.mult || g.mult || 1), color: '#ffd23f' };
    flash = { at: clock, ms: 300, color: '255,230,150', alpha: 0.45 };
    sfx('shades', { at: 0.3 });
    const x = laneX(pos); const y = chickenY();
    burst(x, y - 20, 'coin', 70, 1.5);
    burst(x, y - 40, 'conf', 90, 1.4);
    mark('ring', x, y + 18, { ms: 700, r: lane * 1.8, color: '#ffd23f' });
    for (let k = 0; k < 4; k++) setTimeout(() => {
      const fx = cam + rnd(W * 0.15, W * 0.85); const fy = rnd(H * 0.08, H * 0.34);
      sfx('firework');
      burst(fx, fy, k % 2 ? 'spark' : 'conf', 34, 1.1);
      mark('ring', fx, fy, { ms: 500, r: 60, color: COLORS.conf[k % 5] });
    }, 280 + k * 330);
  }

  // Écrasé : le camion klaxonne, arrêt sur image au choc, le poulet vole au ralenti et retombe à plat.
  async function crush(g) {
    if (Math.random() < 0.5) return flat(g); // deux morts, tirées au hasard à chaque fois
    const i = g.steps;
    cars = cars.filter((c) => c.lane !== i);
    const len = lengthOf('truck');
    const truck = { lane: i, y: -len - 40, v: 1800, color: 0, kind: 'truck', stop: null, passed: true, run: { at: clock, ms: 880, from: -len - 40, to: chickenY() - len - 4 } };
    cars.push(truck);
    sfx('rumble');
    await jumpTo(i, 260);
    stare = clock; // figé dans les phares
    sfx('gasp'); sfx('horn', { at: 0.08 }); sfx('heart', { at: 0.05 }); sfx('screech', { at: 0.2 });
    await wait(540);
    truck.run = null; truck.y = chickenY() - len - 4;
    stare = null;
    shown = g; skid = i;
    const cracks = Array.from({ length: 11 }, (_, k) => { const a = (k / 11) * Math.PI * 2 + rnd(-0.2, 0.2); return [1, 2, 3].map((n) => [n * rnd(34, 70), a + rnd(-0.16, 0.16)]); });
    dead = { at: clock, cracks, lens: true };
    freeze = clock + 120; slow = clock + 420;
    shake = 0.8;
    flash = { at: clock, ms: 420, color: '255,255,255', alpha: 0.9 };
    sfx('crush'); sfx('scream', { at: 0.14 }); sfx('smack', { at: 0.4 }); sfx('flutter', { at: 0.45 }); sfx('squeak', { at: 1.15 }); sfx('thud', { at: 1.9 }); sfx('toll', { at: 2.0 }); sfx('harp', { at: 2.2 }); sfx('womp', { at: 2.3 });
    setTimeout(() => { if (!dead) return; shake = 0.45; flash = { at: clock, ms: 260, color: '255,60,80', alpha: 0.45 }; }, 400);
    const x = laneX(i); const y = chickenY();
    burst(x, y, 'feather', 80, 1.3);
    burst(x, y, 'debris', 26, 1.2);
    burst(x, y, 'spark', 24);
    mark('ring', x, y, { ms: 500, r: lane * 1.6, color: '#fff' });
    setTimeout(() => { if (!dead) return; burst(x, chickenY() + 20, 'dust', 26); burst(x, chickenY(), 'feather', 22, 0.6); }, 1900);
    await wait(1250);
  }

  async function flat(g) {
    const i = g.steps;
    cars = cars.filter((c) => c.lane !== i);
    const len = lengthOf('truck'); const speed = 1500; const reach = 0.3;
    cars.push({ lane: i, y: chickenY() - len - speed * (reach + 0.07), v: speed, color: 0, kind: 'truck', stop: null, passed: true });
    sfx('rumble'); sfx('horn', { at: 0.02 }); sfx('scream', { at: 0.12 });
    await jumpTo(i, reach * 1000);
    shown = g; skid = i;
    dead = { at: clock, cracks: [], lens: false };
    freeze = clock + 110; slow = clock + 620;
    zoom = 0.16; shake = 0.75;
    flash = { at: clock, ms: 520, color: '255,60,80', alpha: 0.65 };
    sfx('crush'); sfx('flutter', { at: 0.18 }); sfx('thud', { at: 0.68 }); sfx('harp', { at: 1.0 }); sfx('womp', { at: 1.15 });
    const x = laneX(i); const y = chickenY();
    burst(x, y, 'feather', 80, 1.3);
    burst(x, y, 'debris', 26, 1.2);
    burst(x, y, 'spark', 24);
    mark('ring', x, y, { ms: 500, r: lane * 1.6, color: '#fff' });
    setTimeout(() => { if (!dead) return; burst(x, chickenY() + 20, 'dust', 24); burst(x, chickenY(), 'feather', 18, 0.6); shake = 0.2; }, 700);
    await wait(820);
  }

  // Le serveur a répondu : on montre ce qui s'est passé avant que le solde bouge.
  async function drop(g) {
    if (!g || !shown || shown.id !== g.id) return;
    const hit = g.state === 'done' && g.result.outcome === 'hit';
    if (calm.matches) { if (hit) sfx('crush'); return; }
    if (hit) await crush(g);
    else if (g.steps > shown.steps) await advance(g);
    else if (g.state === 'done' && g.result.outcome === 'cash') { shown = g; celebrate(g, 'ENCAISSÉ !'); sfx('cluck', { at: 0.4, n: 6 }); }
  }

  function draw(g) {
    const same = g && shown && g.id === shown.id;
    if (!same || g.steps !== shown.steps || g.state !== shown.state) {
      if (!same) { bits = []; marks = []; banner = null; cool = null; dead = null; stare = null; fallen.clear(); flipped.clear(); }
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
  const pick = () => { if (!ctx.game() || ctx.game().state === 'done') { fallen.clear(); flipped.clear(); shown = null; dead = null; stare = null; draw(null); cam = 0; } };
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
    close() { cancelAnimationFrame(raf); window.sfx.street(false); watch.disconnect(); document.removeEventListener('keydown', key); },
  };
};
