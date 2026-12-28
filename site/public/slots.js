'use strict';
// Les trois machines à sous du site : le choix de la machine, puis les rouleaux et les bonus. Le serveur a déjà réglé le tour
// (src/slots.js) et envoie ses étapes : la page ne fait que les montrer. casino.js l'ouvre comme ses autres jeux.
window.casinoSlots = (ctx) => {
  const { h, store, calm } = window.casinoKit;
  const { machines, max } = ctx.rules.slots;
  const HOUSES = ['vide', 'paille', 'bois', 'brique', 'villa'];
  const WHEEL = ['x5', 'casques', 'x10', 'mini', 'x20', 'mineur', 'x5', 'casques', 'x10', 'villas', 'x20', 'majeur', 'grand'];
  const WHEEL_TEXT = { x5: '×5', x10: '×10', x20: '×20', mini: 'MINI', mineur: 'MINEUR', majeur: 'MAJEUR', grand: 'GRAND', casques: '⛑️', villas: '🧱' };
  const src = (s) => `/static/slots/${s[0] === 'x' ? 'orbe' : s}.svg`;
  const field = ctx.form.elements.namedItem('machine');
  const root = h('div', { class: 'sl' });
  ctx.stage.replaceChildren(root);

  let key = null; // machine choisie
  let ui = null;
  let spinning = false;
  let fast = false; // un toucher pendant le tour l'accélère
  let gone = false;
  const sleep = (ms) => new Promise((r) => { setTimeout(r, calm.matches ? 0 : fast ? ms / 5 : ms); });
  const x = (v, scale) => `×${(Math.round(v * scale * 100) / 100).toLocaleString('fr-FR')}`;

  function cell(s) {
    const el = h('div', { class: 'sl-cell' }, h('img', { src: src(s), alt: s }));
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
  const sample = (m) => Array.from({ length: m.reels }, () => Array.from({ length: m.rows }, () => m.show[Math.floor(Math.random() * m.show.length)]));
  function say(big, small = '', kind = '') {
    ui.banner.className = `sl-banner ${kind}`;
    ui.banner.replaceChildren(h('strong', {}, big), h('span', {}, small));
  }
  async function splash(title, text, ms = 1500) {
    const el = h('div', { class: 'sl-splash' }, h('strong', {}, title), h('span', {}, text));
    ui.frame.append(el);
    await sleep(ms);
    el.remove();
  }

  // ---------- le choix ----------
  function picker() {
    key = null;
    ui = null;
    field.value = '';
    root.dataset.m = '';
    root.replaceChildren(h('h2', {}, 'Choisis ta machine'), h('div', { class: 'sl-pick' }, ...Object.entries(machines).map(([k, m]) => h('button', { type: 'button', on: () => { window.sfx.play('tap'); open(k); } },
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
    ui.frame = h('div', { class: 'sl-frame', on: () => { if (spinning) fast = true; } }, ui.board, ui.extra);
    root.replaceChildren(h('div', { class: 'sl-head' }, ui.back, h('h2', {}, m.label)), ui.banner, ui.frame,
      h('details', { class: 'sl-pays' }, h('summary', {}, 'Gains et bonus'), h('ul', {}, ...m.pays.map(([s, list]) => h('li', {}, h('img', { src: src(s), alt: s }), h('span', {}, list.map((v, i) => `${m.counts[i]} : ×${v.toLocaleString('fr-FR')}`).join(' · '))))), ...m.notes.map((n) => h('p', {}, n))));
    grid(sample(m));
    say(`jusqu’à ×${max}`, 'mise, puis lance les rouleaux');
    ctx.refresh();
  }

  // ---------- un tour ----------
  async function roll(cols) {
    const m = machines[key];
    const reels = grid(sample(m));
    if (calm.matches) { grid(cols); return; }
    reels.forEach((r) => r.classList.add('rolling'));
    const timer = setInterval(() => reels.forEach((r) => { if (r.classList.contains('rolling')) r.replaceChildren(...column(sample({ ...m, reels: 1 })[0]).children); }), 75);
    window.sfx.play('flip');
    await sleep(450);
    for (let i = 0; i < reels.length; i++) {
      reels[i].classList.remove('rolling');
      reels[i].classList.add('stop');
      reels[i].replaceChildren(...column(cols[i]).children);
      window.sfx.play('tick');
      await sleep(190);
    }
    clearInterval(timer);
  }
  const light = (cells) => cells.forEach(([r, y]) => ui.board.children[r]?.children[y]?.classList.add('win'));

  function houses(levels, landed = [], prizes = null, scale = 1) {
    const cols = grid(levels.map((col) => col.map((l) => HOUSES[l])));
    ui.board.classList.add('houses');
    for (const [r, y] of landed) cols[r].children[y].classList.add('pop');
    if (prizes) prizes.forEach((col, r) => col.forEach((v, y) => { if (v) cols[r].children[y].append(h('b', {}, x(v, scale))); }));
  }
  async function wheel(prize, mult, scale) {
    const n = WHEEL.length;
    const disc = h('div', { class: 'sl-disc' }, ...WHEEL.map((w, i) => h('span', { style: `transform: rotate(${(i * 360) / n}deg)` }, WHEEL_TEXT[w])));
    const box = h('div', { class: 'sl-wheel' }, h('i', {}, '▼'), disc);
    ui.frame.append(box);
    const turn = 360 * 4 - (WHEEL.indexOf(prize) * 360) / n;
    if (!calm.matches) await Promise.race([disc.animate([{ transform: 'rotate(0deg)' }, { transform: `rotate(${turn}deg)` }], { duration: fast ? 700 : 3200, easing: 'cubic-bezier(.15,.7,.1,1)', fill: 'forwards' }).finished, new Promise((r) => { setTimeout(r, 3600); })]).catch(() => {});
    else disc.style.transform = `rotate(${turn}deg)`;
    window.sfx.play('coins');
    say(mult ? x(mult, scale) : prize === 'villas' ? 'Maisons de brique !' : 'Les casques !', 'la roue de la scie', 'gold');
    await sleep(1200);
    box.remove();
  }
  function hotte(s, scale) {
    ui.board.className = 'sl-board sack';
    ui.board.replaceChildren(
      h('div', { class: 'sl-stages' }, ...[1, 2, 3, 5, 10].map((f, i) => h('span', { class: i + 1 === s.stage ? 'on' : i + 1 < s.stage ? 'past' : '' }, `×${f}`))),
      h('div', { class: `sl-drop ${s.got || ''}` }, s.got && s.got !== 'rien' ? h('img', { src: src(s.got === 'etage' ? 'etoile' : 'cadeau'), alt: '' }) : h('img', { src: src('vide'), alt: '' }),
        h('strong', {}, !s.got ? '' : { rien: 'Rien', cadeau: x(s.value || 0, scale), double: 'Butin ×2', etage: 'Palier +1' }[s.got])),
      h('p', {}, `Butin ${x(s.loot, scale)} · tours ${s.left ?? 0}`));
  }

  async function step(s, scale, total) {
    if (s.type === 'spin') {
      await roll(s.grid);
      if (s.wins.length) { s.wins.forEach((w) => light(w.cells)); total.v += s.mult; say(x(total.v, scale), 'sur les symboles', 'gold'); window.sfx.play('gem', { n: s.wins.length }); await sleep(900); }
    } else if (s.type === 'trigger') {
      window.sfx.play('cash');
      if (s.bonus === 'casques') { await splash('Casques !', 'Tours gratuits : les maisons se construisent'); houses(s.houses); }
      else if (s.bonus === 'hotte') { await splash('La hotte s’ouvre !', 'Chaque cadeau remet les tours à trois'); hotte({ stage: 1, loot: 0, left: 3 }, scale); }
      else await splash(`${s.seals} sceaux !`, 'Dix tours gratuits, les multiplicateurs s’additionnent');
    } else if (s.type === 'hats') {
      houses(s.houses, s.landed);
      say(`Tours restants : ${s.left}`, s.landed.length ? 'les maisons montent' : 'rien cette fois');
      if (s.landed.length) window.sfx.play('gem', { n: s.landed.length });
      await sleep(850);
    } else if (s.type === 'blow') {
      await splash('Le loup souffle !', 'Chaque maison rend ce qu’elle cachait', 1300);
      window.sfx.play('boom');
      houses(s.houses, [], s.prizes, scale);
      total.v += s.mult;
      say(x(total.v, scale), `maisons : ${x(s.mult, scale)}`, 'gold');
      await sleep(2400);
    } else if (s.type === 'wheel') {
      await splash('Trois scies !', 'La roue tourne', 900);
      total.v += s.mult;
      await wheel(s.prize, s.mult, scale);
    } else if (s.type === 'sack') {
      hotte(s, scale);
      say(x(s.loot * s.factor, scale), `butin × palier ${s.factor}`);
      window.sfx.play(s.got === 'rien' ? 'tap' : 'gem', { n: s.stage * 2 });
      await sleep(s.got === 'rien' ? 450 : 900);
    } else if (s.type === 'delivery') {
      total.v += s.mult;
      window.sfx.play('coins');
      await splash('Livraison !', `${x(s.loot, scale)} × ${s.factor} = ${x(s.mult, scale)}`, 2000);
    } else if (s.type === 'tumble') {
      // La première grille d'un tour tombe d'un coup ; les suivantes ne font tomber que les nouveaux symboles.
      const cols = grid(s.grid);
      cols.forEach((c) => c.classList.add('fall'));
      if (s.free) ui.board.classList.add('bonus');
      window.sfx.play('tick');
      await sleep(520);
      if (s.wins.length) {
        const won = new Set(s.wins.map((w) => w.sym));
        cols.forEach((c, r) => s.grid[r].forEach((sym, y) => { if (won.has(sym)) c.children[y].classList.add('win'); }));
        say(x(s.mult, scale), s.wins.map((w) => `${w.n} ${{ emeraude: 'émeraude', amethyste: 'améthyste' }[w.sym] || w.sym}`).join(' · '), 'gold');
        window.sfx.play('gem', { n: s.wins.length * 3 });
        await sleep(750);
        cols.forEach((c) => c.querySelectorAll('.win').forEach((el) => el.classList.add('out')));
        await sleep(250);
      }
    } else if (s.type === 'total') {
      total.v += s.mult;
      if (s.factor > 1) { ui.board.querySelectorAll('.sl-cell b').forEach((b) => b.parentNode.classList.add('win')); say(x(s.mult, scale), `${x(s.won, scale)} × ${s.factor}`, 'gold'); window.sfx.play('coins'); await sleep(1100); }
    } else if (s.type === 'free') {
      ui.extra.textContent = `Tours gratuits restants : ${s.left} · multiplicateur cumulé ×${s.bank || 1} · total ${x(s.won, scale)}`;
      await sleep(450);
    }
  }

  return {
    verb: 'Lancer',
    locked: () => spinning,
    main: () => (key ? null : { text: 'Choisis une machine', off: true }),
    async drop(g) {
      if (!ui || key !== g.machine) open(g.machine);
      spinning = true;
      fast = false;
      ui.back.disabled = true;
      ui.extra.textContent = '';
      say('…', 'les rouleaux tournent');
      ctx.refresh();
      const total = { v: 0 };
      for (const s of g.steps) { if (gone) return; await step(s, g.scale, total); }
      spinning = false;
      ui.back.disabled = false;
    },
    draw(g) {
      if (spinning) return;
      if (!key) { if (!root.firstChild) picker(); return; }
      if (!g || g.state !== 'done' || g.machine !== key) return;
      const net = g.result.net;
      say(x(g.result.mult, 1), net > 0 ? `gagné : ${net.toLocaleString('fr-FR')} ROY` : net < 0 ? `perdu : ${(-net).toLocaleString('fr-FR')} ROY` : 'mise rendue', net > 0 ? 'win' : net < 0 ? 'lose' : '');
    },
    close() { gone = true; },
  };
};
