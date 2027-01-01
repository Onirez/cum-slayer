'use strict';
// Les trois machines à sous du site : le choix de la machine, puis les rouleaux et les bonus. Le serveur a déjà réglé le tour
// (src/slots.js) et envoie ses étapes : la page ne fait que les montrer (effets dans slotfx.js). casino.js l'ouvre comme ses autres jeux.
window.casinoSlots = (ctx) => {
  const { h, store, calm, fmt } = window.casinoKit;
  const { stage, tween, anim, shake, rnd } = window.slotFx;
  const { machines, max } = ctx.rules.slots;
  const HOUSES = ['vide', 'paille', 'bois', 'brique', 'villa'];
  const WHEEL = ['x5', 'casques', 'x10', 'mini', 'x20', 'mineur', 'x5', 'casques', 'x10', 'villas', 'x20', 'majeur', 'grand'];
  const WHEEL_TEXT = { x5: '×5', x10: '×10', x20: '×20', mini: 'MINI', mineur: 'MINEUR', majeur: 'MAJEUR', grand: 'GRAND', casques: '⛑️', villas: '🧱' };
  const SPECIAL = new Set(['casque', 'scie', 'porte', 'etoile', 'cadeau', 'sceau']);
  // La couleur des éclats de chaque symbole.
  const TINT = { rubis: '#ff4d6d', saphir: '#4aa3ff', emeraude: '#35d07f', amethyste: '#b06cff', bourse: '#e6a94f', calice: '#ffd75e', sceptre: '#c9a6ff', couronne: '#ffcf33', sceau: '#ff5a5a', orbe: '#c9a6ff' };
  const STRAW = { 1: ['#ffd75e', '#e6a94f'], 2: ['#b9722f', '#8a4a1c'], 3: ['#d9583b', '#9c3a2a'], 4: ['#8fa7ff', '#ffd75e'] };
  // Les gros gains, du plus petit au plus gros : à partir de ce multiple de la mise.
  const TIERS = [[10, 'Gros gain', 'gros', 2600, 18], [30, 'Méga gain', 'mega', 3600, 34], [100, 'Gain légendaire', 'legende', 5200, 60]];
  const src = (s) => `/static/slots/${s[0] === 'x' ? 'orbe' : s}.svg`;
  const name = (s) => (s[0] === 'x' ? 'orbe' : s);
  const field = ctx.form.elements.namedItem('machine');
  const root = h('div', { class: 'sl' });
  const stats = window.casinoKit.liveStats('slots-stats');
  ctx.stage.replaceChildren(root);

  let key = null; // machine choisie
  let ui = null;
  let fx = null;
  let spinning = false;
  let fast = false; // un toucher pendant le tour l'accélère
  let gone = false;
  let shown = 0; // le multiplicateur affiché dans la bannière
  let prev = null; // grille précédente du Trésor, pour faire tomber les bons symboles
  let played = null; // le tour qu'on vient de montrer, à fêter une fois
  let drawn = null; // le résultat déjà affiché : la page redessine souvent
  const rate = () => (fast ? 0.22 : 1);
  const sleep = (ms) => new Promise((r) => { setTimeout(r, calm.matches ? 0 : ms * rate()); });
  const run = (el, frames, { duration, delay = 0, ...more }) => anim(el, frames, { duration: duration * rate(), delay: delay * rate(), ...more });
  const num = (v) => (Math.round(v * 100) / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
  const x = (v, scale) => `×${num(v * scale)}`;
  const jolt = (force, ms) => { if (ui) shake(ui.frame, force, ms); };

  function cell(s) {
    const el = h('div', { class: `sl-cell${SPECIAL.has(s) ? ' special' : ''}`, 'data-s': name(s) }, h('img', { src: src(s), alt: s, draggable: 'false' }));
    if (s[0] === 'x') el.append(h('b', {}, `×${s.slice(1)}`));
    return el;
  }
  const column = (list) => h('div', { class: 'sl-col' }, ...list.map(cell));
  function grid(cols) {
    ui.board.className = 'sl-board';
    ui.board.style.setProperty('--cols', cols.length);
    ui.board.replaceChildren(...cols.map(column));
    return [...ui.board.children];
  }
  const sample = (m, rows = m.rows) => Array.from({ length: m.reels }, () => Array.from({ length: rows }, () => m.show[Math.floor(Math.random() * m.show.length)]));
  const cellAt = (r, y) => ui.board.children[r]?.children[y];

  // ---------- les liaisons ----------
  const svg = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const clearLinks = () => { if (ui) for (const el of ui.frame.querySelectorAll('.sl-links')) el.remove(); };
  // Des traits de lumière d'un symbole gagnant à l'autre, qui se dessinent puis restent. parts : des suites de points [x, y].
  function link(parts, color, dots) {
    const [w, hgt] = fx.size();
    const box = svg('svg', { class: 'sl-links', viewBox: `0 0 ${w} ${hgt}`, 'aria-hidden': 'true' });
    const d = parts.map((list) => list.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join('')).join('');
    const lines = [['glow', color], ['core', color], ['flow', '#fff']].map(([kind, stroke]) => svg('path', { class: kind, d, stroke }));
    box.append(...lines, ...dots.map(([px, py]) => svg('circle', { cx: px, cy: py, r: 5, fill: '#fff', stroke: color })));
    ui.frame.append(box);
    const length = lines[0].getTotalLength?.() || 0;
    // Le halo et le cœur se dessinent d'un bout à l'autre ; les pointillés blancs courent ensuite dessus.
    for (const line of lines.slice(0, 2)) run(line, [{ strokeDasharray: `${length} ${length}`, strokeDashoffset: length }, { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0 }], { duration: 340, easing: 'ease-out' });
    run(lines[2], [{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 320, fill: 'backwards' });
    run(ui.frame, [{ borderColor: '#fff' }, { borderColor: color }, { borderColor: '#ffd75e' }], { duration: 520 });
    return box;
  }
  // Aux machines à chemins : chaque case d'un rouleau reliée à celles du suivant, depuis le bord gauche du cadre.
  function linkWays(win, color) {
    const reels = [];
    for (const [r, y] of win.cells) (reels[r] ||= []).push(fx.at(cellAt(r, y)));
    const parts = reels[0].map(([px, py]) => [[0, py], [px, py]]);
    for (let r = 0; r + 1 < reels.length; r++) for (const a of reels[r]) for (const b of reels[r + 1]) parts.push([a, b]);
    return link(parts, color, reels.flat());
  }
  // Au Trésor, où les symboles paient n'importe où : un fil qui serpente de colonne en colonne.
  function linkCluster(cells, color) {
    const columns = new Map();
    for (const el of cells) { const p = fx.at(el); const key = Math.round(p[0]); columns.set(key, [...(columns.get(key) || []), p]); }
    const points = [...columns.keys()].sort((a, b) => a - b).flatMap((key, i) => columns.get(key).sort((a, b) => (i % 2 ? b[1] - a[1] : a[1] - b[1])));
    return link([points], color, points);
  }
  const LINE = ['#4ae3ff', '#ff5fa8', '#7dff8a', '#ffb020'];

  // ---------- la bannière ----------
  function say(big, small = '', kind = '') {
    ui.banner.className = `sl-banner ${kind}`;
    ui.banner.replaceChildren(h('strong', {}, big), h('span', {}, small));
    run(ui.banner.firstChild, [{ scale: 0.6 }, { offset: 0.6, scale: 1.18 }, { scale: 1 }], { duration: 320 });
  }
  // Le multiplicateur grimpe jusqu'à sa nouvelle valeur.
  async function count(to, small, kind = 'gold', ms = 650) {
    const from = shown;
    shown = to;
    ui.banner.className = `sl-banner ${kind}`;
    const big = h('strong', {}, `×${num(from)}`);
    ui.banner.replaceChildren(big, h('span', {}, small));
    let tick = 0;
    await tween(ms * rate(), (t) => {
      big.textContent = `×${num(from + (to - from) * (1 - (1 - t) ** 3))}`;
      if (t * 9 > tick) { tick += 1; window.sfx.play('count', { n: tick * 2 }); }
    });
    run(big, [{ scale: 1.35 }, { scale: 1 }], { duration: 260 });
  }

  // ---------- panneaux ----------
  // Une annonce en grand : des rayons, le titre lettre par lettre et les symboles qui l'ont déclenchée.
  async function splash(title, text, ms = 1600, icons = []) {
    const letters = [...title].map((c, i) => h('i', { style: `--i:${i}` }, c === ' ' ? ' ' : c));
    const el = h('div', { class: 'sl-splash' }, h('div', { class: 'sl-rays' }),
      icons.length ? h('div', { class: 'sl-icons' }, ...icons.map((s, i) => h('img', { src: src(s), alt: '', style: `--i:${i}` }))) : null,
      h('strong', { 'aria-label': title }, ...letters), h('span', {}, text));
    ui.frame.append(el);
    fx.air(key);
    const [w, hgt] = fx.size();
    for (let i = 0; i < 3; i++) setTimeout(() => fx?.burst(rnd(w * 0.2, w * 0.8), rnd(hgt * 0.2, hgt * 0.6), { n: 22, speed: 260, size: 8 }), i * 220 * rate());
    await sleep(ms);
    await run(el, [{ opacity: 1 }, { opacity: 0, scale: 1.15 }], { duration: 220, fill: 'forwards' });
    el.remove();
  }
  // Un gros gain : l'écran entier, le montant qui grimpe et une pluie de pièces. Un toucher le referme.
  async function bigWin(mult, payout) {
    const tier = [...TIERS].reverse().find(([from]) => mult >= from);
    if (!tier || calm.matches) return;
    const [, title, kind, ms, coins] = tier;
    const amount = h('b', {}, '0');
    let closed = false;
    let close = () => {};
    const el = h('div', { class: `sl-big ${kind}`, on: () => { closed = true; close(); } }, h('div', { class: 'sl-rays' }),
      h('strong', {}, title), h('p', {}, amount, payout ? h('small', {}, 'ROY') : null), h('span', {}, `×${num(mult)} la mise`));
    ui.frame.append(el); // les pièces passent devant : la toile est au-dessus
    fx.rain(coins);
    window.sfx.play('big', { n: TIERS.indexOf(tier) });
    jolt(10 + TIERS.indexOf(tier) * 5, 600);
    const goal = payout || mult;
    const wait = new Promise((r) => { close = r; });
    let tick = 0;
    tween(ms * 0.65, (t) => {
      if (closed) return;
      amount.textContent = payout ? fmt(Math.round(goal * (1 - (1 - t) ** 2.4))) : `×${num(goal * t)}`;
      if (t * 24 > tick) { tick += 1; window.sfx.play('count', { n: tick }); }
      if (t === 1) { window.sfx.play('coins'); run(amount, [{ scale: 1.4 }, { scale: 1 }], { duration: 360 }); }
    });
    await Promise.race([wait, new Promise((r) => { setTimeout(r, ms); })]);
    closed = true;
    fx.rain(0);
    await run(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' });
    el.remove();
  }

  // ---------- le choix ----------
  function picker() {
    key = null;
    ui = null;
    fx?.stop();
    fx = null;
    field.value = '';
    root.dataset.m = '';
    root.replaceChildren(h('h2', {}, 'Choisis ta machine'), h('div', { class: 'sl-pick' }, ...Object.entries(machines).map(([k, m], i) => h('button', { type: 'button', style: `--i:${i}`, on: () => { window.sfx.play('tap'); open(k); } },
      h('img', { src: `/static/${m.art}.webp`, alt: '' }), h('strong', {}, m.label), h('small', {}, m.hook)))));
    ctx.refresh();
  }
  function open(k) {
    key = k;
    const m = machines[k];
    field.value = k;
    store.set('slot', k);
    root.dataset.m = k;
    ui = { board: h('div', { class: 'sl-board' }), banner: h('div', { class: 'sl-banner' }), extra: h('div', { class: 'sl-extra' }) };
    ui.back = h('button', { type: 'button', class: 'sl-back', on: () => picker() }, '← Machines');
    ui.frame = h('div', { class: 'sl-frame', on: () => hurry() }, ui.board, ui.extra);
    // Chaque rouleau a son cadre et sa coiffe : maisons, cadeaux sous la neige, tours du château.
    ui.frame.prepend(h('div', { class: 'sl-roofs', 'aria-hidden': 'true' }, ...Array.from({ length: m.reels }, () => h('i'))));
    root.replaceChildren(h('div', { class: 'sl-head' }, ui.back, h('h2', {}, m.label)), ui.banner, ui.frame, stats.el,
      h('details', { class: 'sl-pays' }, h('summary', {}, 'Gains et bonus'), h('ul', {}, ...m.pays.map(([s, list]) => h('li', {}, h('img', { src: src(s), alt: s }), h('span', {}, list.map((v, i) => `${m.counts[i]} : ×${v.toLocaleString('fr-FR')}`).join(' · '))))), ...m.notes.map((n) => h('p', {}, n))));
    fx?.stop();
    fx = stage(ui.frame);
    fx.air(k);
    prev = null;
    shown = 0;
    drawn = null;
    grid(sample(m));
    say(`jusqu’à ×${max}`, 'mise, puis lance les rouleaux');
    ctx.refresh();
  }
  // Toucher la machine : tout va plus vite, ce qui bouge déjà compris.
  function hurry() {
    if (!spinning || fast) return;
    fast = true;
    for (const a of ui.frame.getAnimations({ subtree: true })) if (a.effect?.getTiming().iterations !== Infinity) a.playbackRate = 4;
  }

  // ---------- les rouleaux ----------
  // Ce qui fait durer un rouleau : le bonus est encore possible et il lui manque peu.
  function suspense(cols, i) {
    const before = cols.slice(0, i).flat();
    const seen = (s) => before.filter((c) => c === s).length;
    if (key === 'tresor') return i >= 3 && seen('sceau') >= 3;
    if (key === 'cochons') return seen('casque') >= 4 || (i === 4 && cols[0].includes('scie') && cols[2].includes('scie'));
    if (key === 'minuit') return i >= 2 && seen('cadeau') >= 2;
    return false;
  }
  // Le rouleau attendu s'anime pendant que le reste s'assombrit : braises qui montent, neige qui tombe ou éclats d'or.
  const AURA = {
    cochons: { top: false, every: 60, p: { kind: 'dot', colors: ['#ffd75e', '#ff8a1f', '#ff4d1f'], n: 4, speed: 70, size: 5, gravity: -320, life: 0.6 } },
    minuit: { top: true, every: 55, p: { kind: 'dot', colors: ['#ffffff', '#cfeeff', '#8fd0ff'], n: 4, speed: 80, size: 4, gravity: 300, life: 0.8 } },
    tresor: { top: false, every: 70, p: { kind: 'spark', colors: ['#ffd75e', '#fff4c2', '#c9a6ff'], n: 4, speed: 150, size: 6, gravity: -180, life: 0.6 } },
  };
  function blaze(reel) {
    ui.frame.classList.add('tense');
    const { top, every, p } = AURA[key];
    const sparks = setInterval(() => {
      if (!reel.isConnected || !fx) return;
      const [px, py] = fx.at(reel);
      fx.burst(px + rnd(-reel.offsetWidth / 2, reel.offsetWidth / 2), py + (top ? -1 : 1) * reel.offsetHeight / 2, p);
    }, every);
    return () => { clearInterval(sparks); ui?.frame.classList.remove('tense'); };
  }
  function landed(reel, r) {
    window.sfx.play('reel', { n: r });
    for (const el of reel.children) {
      if (!el.classList.contains('special')) continue;
      const [px, py] = fx.at(el);
      fx.ring(px, py, '#ffd75e', 190);
      fx.burst(px, py, { n: 12, speed: 170 });
      run(el, [{ scale: 1 }, { scale: 1.3, rotate: '-6deg' }, { scale: 1.08, rotate: '5deg' }, { scale: 1, rotate: '0deg' }], { duration: 420 });
      window.sfx.play('gem', { n: r * 3 + 5 });
    }
  }
  // Chaque rouleau défile de haut en bas, s'arrête après le précédent, dépasse un peu et revient.
  async function roll(cols) {
    const m = machines[key];
    const old = [...ui.board.children].map((c) => [...c.children].map((el) => el.dataset.s)).filter((c) => c.length === m.rows);
    if (calm.matches) { grid(cols); return; }
    const before = old.length === m.reels ? old.map((c) => c.map((s) => (s === 'orbe' ? 'x2' : s))) : sample(m);
    const reels = grid(before);
    const height = reels[0].offsetHeight;
    const gap = parseFloat(getComputedStyle(reels[0]).rowGap) || 0;
    const tile = reels[0].firstChild.offsetHeight + gap;
    ui.frame.classList.add('spinning');
    window.sfx.play('whoosh');
    let time = 650;
    const stops = cols.map((final, i) => {
      const slow = suspense(cols, i);
      time += slow ? (key === 'cochons' ? 1700 : 1300) : 230;
      const length = Math.round(time / 70) + (slow ? 6 : 0);
      const strip = h('div', { class: 'sl-strip' }, ...[...final, ...sample({ ...m, reels: 1 }, length)[0], ...before[i]].map(cell));
      const far = (length + m.rows) * tile;
      reels[i].style.height = `${height}px`;
      reels[i].classList.add('rolling');
      reels[i].replaceChildren(strip);
      return { i, strip, slow, far, time };
    });
    let cool = null; // éteint le feu du rouleau attendu
    await Promise.all(stops.map(async ({ i, strip, far, time: ms }) => {
      const reel = reels[i];
      const spin = run(strip, [
        { transform: `translateY(${-far}px)`, easing: 'cubic-bezier(.45,0,.75,.75)' },
        { offset: 0.16, transform: `translateY(${-far * 0.9}px)`, easing: 'cubic-bezier(.3,.55,.6,1)' },
        { offset: 0.9, transform: `translateY(${tile * 0.24}px)`, easing: 'ease-out' },
        { transform: 'translateY(0)' },
      ], { duration: ms, fill: 'both' });
      // Le flou du mouvement tombe un peu avant l'arrêt.
      setTimeout(() => reel.classList.remove('rolling'), ms * 0.72 * rate());
      const next = stops[i + 1];
      await spin;
      reel.style.height = '';
      reel.classList.remove('hold', 'rolling');
      reel.replaceChildren(...column(cols[i]).children);
      landed(reel, i);
      cool?.();
      cool = null;
      if (next?.slow) { reels[i + 1].classList.add('hold'); cool = blaze(reels[i + 1]); window.sfx.play('riser'); jolt(2.5, 700); }
    }));
    ui.frame.classList.remove('spinning');
  }
  // Les combinaisons, l'une après l'autre : le reste s'efface, les symboles gagnants éclatent.
  async function wins(list, scale, total) {
    const cells = [...ui.board.querySelectorAll('.sl-cell')];
    const sorted = [...list].sort((a, b) => a.mult - b.mult).slice(-4);
    for (const w of sorted) {
      cells.forEach((el) => { el.classList.add('dim'); el.classList.remove('win'); });
      for (const [r, y] of w.cells) {
        const el = cellAt(r, y);
        el.classList.remove('dim');
        el.classList.add('win');
        const [px, py] = fx.at(el);
        fx.burst(px, py, { n: 7, speed: 130, size: 5 });
      }
      total.v += w.mult;
      clearLinks();
      linkWays(w, LINE[sorted.indexOf(w) % LINE.length]);
      window.sfx.play('gem', { n: sorted.indexOf(w) * 4 + w.n });
      await count(total.v * scale, `${w.n} rouleaux${w.paths > 1 ? ` · ${w.paths} chemins` : ''}`, 'gold', 380);
      await sleep(260);
    }
    cells.forEach((el) => { el.classList.remove('dim'); el.classList.remove('win'); });
    clearLinks();
    list.forEach((w, i) => linkWays(w, LINE[i % LINE.length]));
    for (const w of list) for (const [r, y] of w.cells) { const el = cellAt(r, y); el.classList.add('win'); const [px, py] = fx.at(el); fx.ring(px, py, '#ffd75e', 130, 3); }
    // Les combinaisons au-delà de quatre comptent quand même.
    total.v += list.reduce((t, w) => t + w.mult, 0) - sorted.reduce((t, w) => t + w.mult, 0);
    await count(total.v * scale, 'sur les symboles', 'gold', 300);
  }

  // ---------- les cochons : maisons, loup et roue ----------
  function houses(levels, up = [], prizes = null, scale = 1) {
    const cols = grid(levels.map((col) => col.map((l) => HOUSES[l])));
    ui.board.classList.add('houses');
    for (const [r, y] of up) cols[r].children[y].classList.add('up');
    if (prizes) prizes.forEach((col, r) => col.forEach((v, y) => { if (v) cols[r].children[y].append(h('b', {}, x(v, scale))); }));
    return cols;
  }
  // Un casque tombe sur la case, la poussière vole et la maison monte.
  async function helmets(s) {
    const cols = houses(s.houses);
    const hats = s.landed.map(([r, y], i) => {
      const el = cols[r].children[y];
      const house = el.firstChild;
      const level = s.houses[r][y];
      house.style.visibility = 'hidden';
      const hat = h('img', { class: 'sl-hat', src: src('casque'), alt: '' });
      el.append(hat);
      return (async () => {
        await run(hat, [{ translate: '0 -260%', rotate: `${rnd(-200, 200)}deg`, opacity: 0 }, { offset: 0.2, opacity: 1 }, { translate: '0 0', rotate: '0deg' }], { duration: 430, delay: i * 130, easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'backwards' });
        hat.remove();
        house.style.visibility = '';
        const [px, py] = fx.at(el);
        fx.burst(px, py + el.offsetHeight / 3, { kind: 'dot', colors: ['#d9c3a0aa', '#fff8'], n: 16, speed: 150, size: 5, gravity: -40, life: 0.5 });
        fx.burst(px, py, { kind: 'straw', colors: STRAW[level], n: 10, speed: 200, size: 7 });
        window.sfx.play('knock');
        window.sfx.play('gem', { n: level * 4 });
        jolt(3 + level, 220);
        await run(house, [{ scale: '1.5 0.2' }, { offset: 0.55, scale: '0.85 1.3' }, { scale: '1 1' }], { duration: 380 });
      })();
    });
    await Promise.all(hats);
  }
  // Le loup entre, gonfle ses joues, souffle : chaque rouleau de maisons s'envole à son tour et laisse son gain.
  async function wolf(s, scale, total) {
    const cols = houses(s.houses);
    const beast = h('img', { class: 'sl-wolf', src: src('loup'), alt: '' });
    ui.frame.append(beast);
    window.sfx.play('alarm');
    await run(beast, [{ translate: '-130% 0', rotate: '-30deg' }, { offset: 0.7, translate: '6% 0', rotate: '8deg' }, { translate: '0 0', rotate: '0deg' }], { duration: 620, easing: 'ease-out', fill: 'both' });
    say('Il inspire…', 'accrochez-vous');
    await run(beast, [{ scale: 1 }, { offset: 0.8, scale: 1.45, rotate: '-9deg' }, { scale: 1.5, rotate: '-10deg' }], { duration: 800, fill: 'forwards' });
    window.sfx.play('blow');
    run(beast, [{ scale: 1.5 }, { scale: 0.95, rotate: '9deg', translate: '-8% 0' }], { duration: 260, fill: 'forwards' });
    fx.wind(46);
    jolt(12, 1300);
    ui.frame.classList.add('gust');
    shown = total.v * scale;
    for (let r = 0; r < cols.length; r++) {
      const here = [...cols[r].children].map((el, y) => ({ el, y, level: s.houses[r][y], prize: s.prizes[r][y] })).filter((c) => c.level);
      if (!here.length) continue;
      fx.wind(10);
      let sum = 0;
      for (const c of here) {
        const [px, py] = fx.at(c.el);
        fx.burst(px, py, { kind: 'straw', colors: STRAW[c.level], n: 18, speed: 320, size: 9, gravity: 420, up: 80 });
        const house = c.el.firstChild;
        const tag = h('b', { class: 'sl-prize' }, x(c.prize, scale));
        c.el.append(tag);
        run(house, [{ translate: '0 0', rotate: '0deg', opacity: 1 }, { translate: '260% -90%', rotate: '540deg', opacity: 0 }], { duration: 560, easing: 'cubic-bezier(.4,0,.9,.5)', fill: 'forwards' });
        run(tag, [{ scale: 0, rotate: '-40deg' }, { offset: 0.7, scale: 1.35 }, { scale: 1, rotate: '0deg' }], { duration: 440, delay: 180, fill: 'backwards' });
        if (c.prize * scale >= 10) { fx.ring(px, py, '#ffd75e', 320, 7); fx.burst(px, py, { n: 30, speed: 300, size: 9 }); }
        sum += c.prize;
      }
      total.v += sum;
      window.sfx.play('gem', { n: r * 4 + 6 });
      await count(total.v * scale, 'les maisons paient', 'gold', 340);
      await sleep(180);
    }
    ui.frame.classList.remove('gust');
    await run(beast, [{ translate: '-8% 0' }, { translate: '-160% 0', rotate: '-30deg' }], { duration: 420, fill: 'forwards' });
    beast.remove();
    await sleep(900);
  }
  async function wheel(prize, mult, scale, total) {
    const n = WHEEL.length;
    const disc = h('div', { class: 'sl-disc' }, ...WHEEL.map((w, i) => h('span', { class: ['grand', 'majeur'].includes(w) ? 'top' : '', style: `transform: rotate(${(i * 360) / n}deg)` }, WHEEL_TEXT[w])));
    const pointer = h('i', {}, '▼');
    const rim = h('div', { class: 'sl-rim' }, ...Array.from({ length: 20 }, (_, i) => h('em', { style: `--i:${i}` })));
    const box = h('div', { class: 'sl-wheel' }, h('div', { class: 'sl-rays' }), h('div', { class: 'sl-turn' }, pointer, disc, rim));
    ui.frame.append(box);
    await run(box, [{ opacity: 0, scale: 0.6 }, { offset: 0.7, scale: 1.06 }, { opacity: 1, scale: 1 }], { duration: 380 });
    const turn = 360 * 5 - (WHEEL.indexOf(prize) * 360) / n;
    let passed = 0;
    await tween((fast ? 900 : 4600), (t) => {
      const angle = turn * (1 - (1 - t) ** 3.4);
      disc.style.transform = `rotate(${angle}deg)`;
      const k = Math.floor((angle + 180 / n) / (360 / n));
      if (k !== passed) { passed = k; window.sfx.play('ball'); pointer.animate?.([{ rotate: '-24deg' }, { rotate: '0deg' }], { duration: 110 }); }
    });
    box.classList.add('hit');
    window.sfx.play(mult >= 100 ? 'big' : 'cash', { n: 2 });
    const [w, hgt] = fx.size();
    fx.burst(w / 2, hgt / 2, { n: 70, speed: 420, size: 10, life: 1.1 });
    fx.burst(w / 2, hgt / 2, { kind: 'confetti', colors: ['#ff8fc8', '#ffe228', '#7dff8a', '#8fd3ff'], n: 60, speed: 380, size: 5, life: 1.4 });
    jolt(9, 420);
    say(mult ? x(mult, scale) : prize === 'villas' ? 'Maisons de brique !' : 'Les casques !', 'la roue de la scie', 'gold');
    await sleep(1500);
    box.remove();
    if (mult) { total.v += mult; shown = total.v * scale; }
  }

  // ---------- la tournée : la hotte ----------
  // La hotte reste à l'écran d'un tour à l'autre : seuls le palier, le butin et la boîte changent.
  function sack(left) {
    const ladder = [1, 2, 3, 5, 10].map((f) => h('span', {}, `×${f}`));
    const box = h('div', { class: 'sl-gift' });
    const loot = h('strong', {}, '×0');
    const lives = h('div', { class: 'sl-lives' });
    ui.board.className = 'sl-board sack';
    ui.board.replaceChildren(h('div', { class: 'sl-stages' }, ...ladder), box, h('div', { class: 'sl-loot' }, h('small', {}, 'Butin'), loot), lives);
    ui.sack = { ladder, box, loot, lives, value: 0, stage: 1 };
    setSack(1, left);
    return ui.sack;
  }
  function setSack(at, left) {
    ui.sack.ladder.forEach((el, i) => { el.className = i + 1 === at ? 'on' : i + 1 < at ? 'past' : ''; });
    ui.sack.lives.replaceChildren(...Array.from({ length: 3 }, (_, i) => h('i', { class: i < left ? 'on' : '' })));
    ui.sack.stage = at;
  }
  async function gift(s, scale) {
    const k = ui.sack?.box.isConnected ? ui.sack : sack(3);
    const box = h('img', { src: src(s.got === 'rien' ? 'vide' : s.got === 'etage' ? 'etoile' : 'cadeau'), alt: '' });
    k.box.replaceChildren(box);
    await run(box, [{ translate: '0 -190px', rotate: '-25deg', opacity: 0 }, { offset: 0.15, opacity: 1 }, { offset: 0.75, translate: '0 8px', scale: '1.18 0.82' }, { translate: '0 0', scale: '1 1', rotate: '0deg' }], { duration: 300, easing: 'ease-in' });
    if (s.got === 'rien') {
      const [px, py] = fx.at(box);
      fx.burst(px, py, { kind: 'snow', n: 14, speed: 90, size: 3, gravity: 120 });
      window.sfx.play('thump');
      setSack(s.stage, s.left);
      await sleep(160);
      return;
    }
    window.sfx.play('knock');
    await run(box, [{ rotate: '0deg' }, { rotate: '-14deg' }, { rotate: '14deg' }, { rotate: '-10deg' }, { rotate: '10deg', scale: 1.2 }, { rotate: '0deg', scale: 1.3 }], { duration: 300 });
    const [px, py] = fx.at(box);
    fx.ring(px, py, '#fff', 340, 6);
    fx.burst(px, py, { kind: 'confetti', colors: ['#ff4d6d', '#ffd75e', '#35d07f', '#fff'], n: 34, speed: 320, size: 5, up: 90 });
    fx.burst(px, py, { n: 18, speed: 240 });
    const text = { cadeau: x(s.value || 0, scale), double: 'Butin ×2 !', etage: 'Palier +1 !' }[s.got];
    const tag = h('b', {}, text);
    k.box.append(tag);
    run(tag, [{ scale: 0, translate: '0 30px' }, { offset: 0.7, scale: 1.3 }, { scale: 1, translate: '0 0' }], { duration: 380 });
    window.sfx.play('gem', { n: s.stage * 4 });
    if (s.got !== 'etage') {
      await sleep(60);
      await fx.comet(fx.at(box), fx.at(k.loot), '#ffd75e', 280 * rate());
      const from = k.value;
      k.value = s.loot;
      await tween(300 * rate(), (t) => { k.loot.textContent = x(from + (s.loot - from) * t, scale); });
      run(k.loot, [{ scale: 1.6 }, { scale: 1 }], { duration: 300 });
      if (s.got === 'double') jolt(8, 320);
    }
    if (s.stage > k.stage) {
      setSack(s.stage, s.left);
      const on = k.ladder[s.stage - 1];
      const [lx, ly] = fx.at(on);
      fx.ring(lx, ly, '#ffd75e', 260, 5);
      fx.burst(lx, ly, { n: 24, speed: 220 });
      run(on, [{ scale: 2 }, { scale: 1.12 }], { duration: 420 });
      window.sfx.play('cash');
      jolt(6, 300);
    } else setSack(s.stage, s.left);
    await count(s.loot * s.factor * scale, `butin × palier ${s.factor}`, 'gold', 260);
    await sleep(120);
  }
  // La livraison : le père Noël passe, le butin est multiplié par le palier.
  async function delivery(s, scale) {
    const santa = h('img', { class: 'sl-santa', src: src('noel'), alt: '' });
    ui.frame.append(santa);
    window.sfx.play('magic');
    const [w] = fx.size();
    const flight = run(santa, [{ translate: '-30px 0', rotate: '-12deg' }, { offset: 0.5, translate: `${w / 2}px -40px`, rotate: '8deg' }, { translate: `${w + 90}px 0`, rotate: '-6deg' }], { duration: 1300, fill: 'both' });
    const trail = setInterval(() => { if (!santa.isConnected) return; const [px, py] = fx.at(santa); fx.burst(px - 20, py + 14, { n: 4, speed: 60, size: 6, gravity: 90, colors: ['#ffd75e', '#fff', '#8fd3ff'] }); }, 45);
    await flight;
    clearInterval(trail);
    santa.remove();
    window.sfx.play('coins');
    await splash('Livraison !', `${x(s.loot, scale)} × ${s.factor} = ${x(s.mult, scale)}`, 1800, ['cadeau', 'noel', 'cadeau']);
  }

  // ---------- le trésor : les gemmes tombent ----------
  // Les symboles restés descendent de ce qui manque sous eux, les nouveaux arrivent d'en haut, colonne après colonne.
  async function tumble(s, scale, first) {
    clearLinks();
    let fresh = !prev;
    if (first) await roll(s.grid); // le tour payé : les rouleaux tournent ; ensuite, les gemmes tombent
    else if (fresh) {
      const out = [...ui.board.children].flatMap((c, r) => [...c.children].map((el, y) => run(el, [{ translate: '0 0', opacity: 1 }, { translate: '0 420%', opacity: 0 }], { duration: 300, delay: r * 45 + (c.children.length - y) * 18, easing: 'ease-in', fill: 'forwards' })));
      window.sfx.play('whoosh');
      await Promise.all(out);
    }
    const cols = first ? [...ui.board.children] : grid(s.grid);
    if (s.free) ui.board.classList.add('bonus');
    const tile = cols[0].firstChild.offsetHeight + (parseFloat(getComputedStyle(cols[0]).rowGap) || 0);
    const drops = [];
    if (!first) cols.forEach((col, r) => {
      // Positions d'avant des symboles restés, dans l'ordre : ils glissent vers le bas.
      const kept = fresh ? [] : prev.grid[r].map((sym, y) => (prev.won.has(sym) ? null : y)).filter((y) => y !== null);
      const added = s.grid[r].length - kept.length;
      [...col.children].forEach((el, y) => {
        const fall = fresh ? s.grid[r].length + 1 : y < added ? added : y - kept[y - added];
        if (!fall) return;
        const delay = fresh ? r * 75 + (s.grid[r].length - y) * 30 : r * 30 + (s.grid[r].length - y) * 20;
        drops.push(run(el, [{ translate: `0 ${-fall * tile}px`, easing: 'cubic-bezier(.45,0,.9,.55)' }, { offset: 0.76, translate: '0 0', scale: '1.1 0.86' }, { offset: 0.88, translate: `0 ${-tile * 0.1}px`, scale: '0.96 1.05' }, { translate: '0 0', scale: '1 1' }], { duration: 260 + fall * 30, delay, fill: 'backwards' }));
      });
      drops.push(sleep(r * 75 + 330).then(() => window.sfx.play('reel', { n: r })));
    });
    await Promise.all(drops);
    prev = s.wins.length ? { grid: s.grid, won: new Set(s.wins.map((w) => w.sym)) } : null;
    for (const el of ui.board.querySelectorAll('.sl-cell.special')) { const [px, py] = fx.at(el); fx.ring(px, py, TINT[el.dataset.s] || '#ffd75e', 120, 3); }
    if (!s.wins.length) return;
    const cells = [...ui.board.querySelectorAll('.sl-cell')];
    const winners = cells.filter((el) => prev.won.has(el.dataset.s));
    cells.forEach((el) => el.classList.add(winners.includes(el) ? 'win' : 'dim'));
    window.sfx.play('gem', { n: s.wins.length * 5 });
    for (const sym of prev.won) linkCluster(winners.filter((el) => el.dataset.s === sym), TINT[sym] || '#ffd75e');
    say(x(s.mult, scale), s.wins.map((w) => `${w.n} ${{ emeraude: 'émeraude', amethyste: 'améthyste' }[w.sym] || w.sym}`).join(' · '), 'gold');
    await sleep(560);
    clearLinks();
    winners.forEach((el, i) => run(el, [{ scale: 1.1, opacity: 1 }, { offset: 0.35, scale: 1.45 }, { scale: 0, opacity: 0, rotate: '50deg' }], { duration: 300, delay: (i % 6) * 22, fill: 'forwards' }));
    await sleep(120);
    for (const el of winners) {
      const [px, py] = fx.at(el);
      const tint = TINT[el.dataset.s] || '#ffd75e';
      fx.burst(px, py, { kind: 'shard', colors: [tint, tint, '#fff'], n: 11, speed: 260, size: 8, gravity: 560, up: 70 });
      fx.ring(px, py, tint, 150, 3);
    }
    window.sfx.play('shatter', { vol: 0.5 });
    jolt(Math.min(10, winners.length / 2), 260);
    await sleep(220);
    cells.forEach((el) => el.classList.remove('dim'));
  }
  // Les orbes lâchent leur valeur vers la bannière, puis tout le gain du tour est multiplié.
  async function orbs(s, scale) {
    const list = [...ui.board.querySelectorAll('.sl-cell[data-s="orbe"]')];
    const big = h('strong', {}, x(s.won, scale));
    const small = h('span', {}, '×0');
    ui.banner.className = 'sl-banner gold';
    ui.banner.replaceChildren(big, small);
    let sum = s.factor - list.reduce((t, el) => t + Number(el.textContent.slice(1)), 0); // en tours gratuits, ce qui était déjà cumulé
    small.textContent = `multiplicateur ×${num(Math.max(0, sum))}`;
    for (const el of list) {
      el.classList.add('win');
      run(el, [{ scale: 1 }, { scale: 1.4 }, { scale: 1 }], { duration: 320 });
      window.sfx.play('magic');
      await fx.comet(fx.at(el), fx.at(small), '#c9a6ff', 420 * rate());
      sum += Number(el.textContent.slice(1));
      small.textContent = `multiplicateur ×${num(sum)}`;
      run(small, [{ scale: 1.7, color: '#fff' }, { scale: 1 }], { duration: 300 });
    }
    await sleep(350);
    const [px, py] = fx.at(big);
    fx.ring(px, py, '#c9a6ff', 520, 9);
    fx.burst(px, py, { n: 40, speed: 380, size: 9, colors: ['#c9a6ff', '#ffd75e', '#fff'] });
    window.sfx.play('boom', { vol: 0.45 });
    jolt(9, 380);
    shown = s.won * scale;
    await count(s.mult * scale, `${x(s.won, scale)} × ${num(s.factor)}`, 'gold', 600);
    await sleep(500);
  }

  async function step(s, scale, total) {
    if (s.type === 'spin') {
      await roll(s.grid);
      if (s.wins.length) await wins(s.wins, scale, total); else say('…', 'aucune combinaison');
      await sleep(s.wins.length ? 420 : 100);
    } else if (s.type === 'trigger') {
      clearLinks();
      window.sfx.play('cash');
      say('BONUS !', s.bonus === 'casques' ? 'les casques' : s.bonus === 'hotte' ? 'la hotte' : 'les sceaux', 'gold');
      jolt(8, 400);
      await sleep(350);
      if (s.bonus === 'casques') { await splash('Casques !', 'Tours gratuits : les maisons se construisent', 1700, ['casque', 'casque', 'casque']); houses(s.houses); }
      else if (s.bonus === 'hotte') { await splash('La hotte s’ouvre !', 'Chaque cadeau remet les tours à trois', 1700, ['cadeau', 'cadeau', 'cadeau']); sack(3); }
      else await splash(`${s.seals} sceaux !`, 'Sept tours gratuits, les multiplicateurs s’additionnent', 1900, ['sceau', 'couronne', 'sceau']);
      prev = null;
    } else if (s.type === 'hats') {
      say(`Tours restants : ${s.left}`, s.landed.length ? 'les maisons montent' : 'rien cette fois');
      if (s.landed.length) await helmets(s);
      else { houses(s.houses); await sleep(300); }
      await sleep(330);
    } else if (s.type === 'blow') {
      await splash('Le loup souffle !', 'Chaque maison rend ce qu’elle cachait', 1300, ['loup']);
      await wolf(s, scale, total);
    } else if (s.type === 'wheel') {
      await splash('Trois scies !', 'La roue tourne', 1000, ['scie', 'scie', 'scie']);
      await wheel(s.prize, s.mult, scale, total);
    } else if (s.type === 'sack') await gift(s, scale);
    else if (s.type === 'delivery') {
      total.v += s.mult;
      await delivery(s, scale);
      shown = total.v * scale;
      say(x(total.v, scale), 'livré', 'gold');
    } else if (s.type === 'tumble') { await tumble(s, scale, total.first); total.first = false; }
    else if (s.type === 'total') {
      total.v += s.mult;
      if (s.factor > 1) await orbs(s, scale);
      shown = total.v * scale;
      say(x(total.v, scale), 'ce tour', 'gold');
      await sleep(260);
    } else if (s.type === 'free') {
      ui.extra.textContent = `Tours gratuits restants : ${s.left} · multiplicateur cumulé ×${s.bank || 1} · total ${x(s.won, scale)}`;
      run(ui.extra, [{ scale: 1.15 }, { scale: 1 }], { duration: 260 });
      prev = null;
      await sleep(420);
    }
  }

  // ---------- mode automatique ----------
  // Tour après tour à la même mise, jusqu'au nombre demandé ou à une limite. Arrêté si l'onglet est caché ou si un tour est refusé.
  const auto = ctx.form.querySelector('[data-auto]');
  let running = false;
  let stopping = false;
  const autoOn = () => ctx.form.elements.namedItem('mode').value === 'auto';
  const number = (name) => Math.max(0, Number(String(ctx.form.elements.namedItem(name).value).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')) || 0);
  ctx.form.addEventListener('change', (e) => { if (e.target.name === 'mode') { auto.hidden = !autoOn(); ctx.refresh(); } });
  async function series(bet) {
    if (running) return;
    running = true; stopping = false;
    let left = number('tours') || Infinity;
    const up = number('stop_gain'); const down = number('stop_perte');
    let total = 0;
    let why = '';
    ctx.refresh();
    while (left > 0 && !stopping && !gone && ctx.stage.isConnected && !document.hidden) {
      const before = ctx.game()?.id;
      await ctx.act({ action: 'jouer', mise: String(bet), machine: key });
      const g = ctx.game();
      if (!g || g.id === before) break; // refusé : le message dit pourquoi
      left -= 1;
      total += g.result.net;
      const sum = `${total < 0 ? '−' : '+'}${Math.abs(total).toLocaleString('fr-FR')} ROY`;
      if (up && total >= up) { why = `Arrêt : ${sum}, ton objectif est atteint.`; break; }
      if (down && -total >= down) { why = `Arrêt : ${sum}, ta limite de perte est atteinte.`; break; }
      if (bet > ctx.me().balance) { why = 'Arrêt : ton solde ne couvre plus la mise.'; break; }
      await sleep(450);
    }
    await sleep(250); // le clic qui arrête ne relance pas
    running = false;
    if (gone || !ctx.stage.isConnected) return;
    if (ui) ui.back.disabled = false;
    if (why) ctx.tell(why);
    ctx.refresh();
  }

  return {
    verb: 'Lancer',
    locked: () => spinning || running,
    main() {
      if (running) return { text: stopping ? 'Arrêt…' : 'Arrêter l’auto', off: stopping, now: true, run: () => { stopping = true; ctx.refresh(); } };
      if (!key) return { text: 'Choisis une machine', off: true };
      if (!autoOn()) return null;
      const bet = ctx.bet();
      if (bet === null) return { text: 'Mise invalide', off: true };
      return { text: bet > ctx.me().balance ? 'Pas assez de ROY' : `Lancer l’auto · ${bet ? bet.toLocaleString('fr-FR') : 'fun'}`, off: bet > ctx.me().balance, run: () => { series(bet); } };
    },
    async drop(g) {
      if (!ui || key !== g.machine) open(g.machine);
      spinning = true;
      played = g.id;
      drawn = null;
      fast = false;
      shown = 0;
      prev = null;
      ui.back.disabled = true;
      ui.extra.textContent = '';
      say('…', 'les rouleaux tournent');
      ctx.refresh();
      const total = { v: 0, first: true };
      clearLinks();
      for (const s of g.steps) { if (gone) return; await step(s, g.scale, total); }
      if (!gone && g.result.net > 0) await bigWin(g.result.mult, g.result.payout);
      // Compté une fois le tour montré (les stats n'annoncent pas le résultat). Pour le fun, « gagné » : le tour a payé.
      stats.add(g.result.net, g.bet, g.bet ? g.result.net > 0 : g.result.mult > 0);
      spinning = false;
      ui.back.disabled = running;
    },
    draw(g) {
      if (spinning) return;
      if (!key) { if (!root.firstChild) picker(); return; }
      if (!g || g.state !== 'done' || g.machine !== key || drawn === g.id) return;
      drawn = g.id;
      const net = g.result.net;
      say(x(g.result.mult, 1), net > 0 ? `gagné : ${net.toLocaleString('fr-FR')} ROY` : net < 0 ? `perdu : ${(-net).toLocaleString('fr-FR')} ROY` : 'mise rendue', net > 0 ? 'win' : net < 0 ? 'lose' : '');
      if (net > 0 && !gone && played === g.id) { const [w, hgt] = fx.size(); fx.burst(w / 2, hgt * 0.1, { kind: 'coin', n: Math.min(30, 8 + Math.round(g.result.mult * 3)), speed: 260, size: 8, gravity: 620, up: 120, life: 1.1 }); }
    },
    close() { gone = true; stopping = true; fx?.stop(); },
  };
};
