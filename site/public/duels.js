'use strict';
// Échecs, puissance 4 et pierre-feuille-ciseaux du casino : dessine le plateau et envoie les intentions du joueur à /casino/api. Le serveur
// (site/duels.js) vérifie tout ; la page relit la partie à intervalle court, car l'autre peut jouer d'ici ou de Discord.
(() => {
  const { h, img, fmt, signed, store, ask, write, purse, broke, fresh, face, readBet, calm, LOST, fx } = window.casinoKit;
  const FILES = 'abcdefgh';
  const PIECE = { k: 'roi', q: 'dame', r: 'tour', b: 'fou', n: 'cavalier', p: 'pion' };
  const SIDES = { echecs: ['Blancs', 'Noirs'], puissance4: ['Rouges', 'Jaunes'] };

  // ---------- plateau d'échecs ----------
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
  function readFen(fen) {
    const out = new Map();
    fen.split('/').forEach((row, r) => {
      let c = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) { c += Number(ch); continue; }
        out.set(FILES[c] + (8 - r), (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toLowerCase());
        c += 1;
      }
    });
    return out;
  }
  function chessBoard(play) {
    const cells = Array.from({ length: 64 }, (_, i) => h('button', { type: 'button', class: `ch-sq ${((i >> 3) + i) % 2 ? 'dark' : 'light'}` }));
    const layer = h('div', { class: 'ch-pieces', 'aria-hidden': 'true' });
    const chooser = h('div', { class: 'ch-promo', role: 'group', 'aria-label': 'Promotion', hidden: true });
    const el = h('div', { class: 'du-board ch', role: 'group', 'aria-label': 'Échiquier' }, ...cells, layer, chooser);
    let flip = false;
    let pos = new Map(); // case -> pièce affichée
    let nodes = new Map(); // case -> élément de la pièce
    let moves = null; // coups possibles, seulement à son tour
    let picked = null;
    let drag = null;
    let last = null;
    let check = null;
    const spot = (sq) => { const c = FILES.indexOf(sq[0]); const r = 8 - Number(sq[1]); return flip ? [7 - c, 7 - r] : [c, r]; };
    const name = (c, r) => (flip ? FILES[7 - c] + (r + 1) : FILES[c] + (8 - r));
    const place = (node, sq) => { const [c, r] = spot(sq); node.style.translate = `${c * 100}% ${r * 100}%`; };

    // Garde l'élément d'une pièce qui a bougé : c'est lui qui glisse vers sa nouvelle case.
    function sync(next, from) {
      const kept = new Map();
      const free = [];
      for (const [sq, node] of nodes) if (next.get(sq) === pos.get(sq)) kept.set(sq, node); else free.push([sq, pos.get(sq), node]);
      for (const [sq, piece] of next) {
        if (kept.has(sq)) continue;
        const i = free.findIndex(([s, p]) => p === piece && s === from);
        const j = i >= 0 ? i : free.findIndex(([, p]) => p === piece);
        const node = j >= 0 ? free.splice(j, 1)[0][2] : h('i', { class: `ch-p ${piece}` });
        place(node, sq);
        kept.set(sq, node);
      }
      for (const [, , node] of free) node.remove();
      for (const node of kept.values()) if (!node.parentNode) layer.append(node);
      nodes = kept;
      pos = next;
    }
    function paint() {
      const targets = picked && moves ? moves[picked] || [] : [];
      cells.forEach((cell, i) => {
        const sq = name(i % 8, i >> 3);
        const piece = pos.get(sq);
        const can = Boolean(moves?.[sq]);
        const target = targets.includes(sq);
        cell.dataset.sq = sq;
        cell.dataset.file = i >> 3 === 7 ? sq[0] : '';
        cell.dataset.rank = i % 8 === 0 ? sq[1] : '';
        cell.classList.toggle('last', Boolean(last && (last.from === sq || last.to === sq)));
        cell.classList.toggle('check', check === sq);
        cell.classList.toggle('picked', picked === sq);
        cell.classList.toggle('can', can);
        cell.classList.toggle('target', target);
        cell.classList.toggle('take', target && Boolean(piece));
        cell.disabled = !can && !target;
        cell.setAttribute('aria-label', `${sq}${piece ? `, ${PIECE[piece[1]]} ${piece[0] === 'w' ? 'blanc' : 'noir'}` : ''}${target ? ', coup possible' : ''}`);
      });
    }
    async function go(from, to) {
      let promotion;
      if (pos.get(from)[1] === 'p' && /[18]/.test(to[1])) {
        promotion = await promote(pos.get(from)[0]);
        if (!promotion) { place(nodes.get(from), from); return; }
      }
      const next = new Map(pos);
      next.set(to, promotion ? pos.get(from)[0] + promotion : pos.get(from));
      next.delete(from);
      picked = null; moves = null; last = { from, to }; check = null;
      window.sfx.play(pos.has(to) ? 'capture' : 'move');
      sync(next, from);
      paint();
      play({ de: from, vers: to, promotion });
    }
    function promote(color) {
      return new Promise((done) => {
        const end = (v) => { chooser.hidden = true; done(v); };
        chooser.replaceChildren(...['q', 'r', 'b', 'n'].map((p) => h('button', { type: 'button', 'aria-label': PIECE[p], on: () => end(p) }, h('i', { class: `ch-p ${color}${p}` }))),
          h('button', { type: 'button', class: 'ch-cancel', on: () => end(null) }, 'Annuler'));
        chooser.hidden = false;
        chooser.firstChild.focus();
      });
    }
    // Toucher : la pièce puis la case. Glisser : la pièce suit le doigt ou la souris. Le clavier passe par click (detail 0).
    function tap(sq, again) {
      if (picked && (moves[picked] || []).includes(sq)) { go(picked, sq); return; }
      picked = moves[sq] && !again ? sq : null;
      if (picked) window.sfx.play('tap');
      paint();
    }
    el.addEventListener('click', (e) => { const cell = e.target.closest('.ch-sq'); if (cell && moves && e.detail === 0) tap(cell.dataset.sq, picked === cell.dataset.sq); });
    el.addEventListener('pointerdown', (e) => {
      const cell = e.target.closest('.ch-sq');
      if (!cell || !moves || e.button || drag || !chooser.hidden) return;
      const sq = cell.dataset.sq;
      if (!moves[sq]) { if (picked) tap(sq); return; }
      e.preventDefault();
      drag = { id: e.pointerId, sq, x: e.clientX, y: e.clientY, was: picked === sq, moved: false, node: nodes.get(sq) };
      el.setPointerCapture(e.pointerId);
      picked = sq;
      paint();
    });
    const under = (e) => {
      const box = el.getBoundingClientRect();
      const c = Math.floor(((e.clientX - box.left) / box.width) * 8); const r = Math.floor(((e.clientY - box.top) / box.height) * 8);
      return c >= 0 && c < 8 && r >= 0 && r < 8 ? name(c, r) : null;
    };
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
      drag.moved = true;
      const box = el.getBoundingClientRect();
      const size = box.width / 8;
      drag.node.classList.add('held');
      drag.node.style.translate = `${e.clientX - box.left - size / 2}px ${e.clientY - box.top - size / (e.pointerType === 'touch' ? 1 : 2)}px`; // au doigt, au-dessus du doigt
      const over = under(e);
      for (const cell of cells) cell.classList.toggle('over', cell.dataset.sq === over && cell.classList.contains('target'));
    });
    const drop = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { sq, was, moved, node } = drag;
      drag = null;
      node.classList.remove('held');
      for (const cell of cells) cell.classList.remove('over');
      const to = under(e);
      if (moved && moves && e.type === 'pointerup' && to && (moves[sq] || []).includes(to)) { place(node, to); go(sq, to); return; }
      place(node, sq);
      if (!moved && was) { picked = null; paint(); }
    };
    el.addEventListener('pointerup', drop);
    el.addEventListener('pointercancel', drop);
    return {
      el,
      draw(g, me) {
        const turned = flip !== (me === 1);
        flip = me === 1;
        if (turned) { layer.replaceChildren(); nodes = new Map(); pos = new Map(); }
        const next = readFen(g?.fen || START);
        const mine = g?.state === 'playing' ? g.moves : null;
        if (JSON.stringify(mine) !== JSON.stringify(moves)) { picked = null; drag = null; chooser.hidden = true; }
        moves = mine;
        last = g?.last || null;
        check = g?.check ? [...next].find(([, p]) => p === (g.turn ? 'bk' : 'wk'))?.[0] : null;
        if (!drag) sync(next, last?.from);
        paint();
      },
    };
  }

  // ---------- plateau du puissance 4 ----------
  function fourBoard(play) {
    const layer = h('div', { class: 'p4-discs', 'aria-hidden': 'true' });
    const cols = Array.from({ length: 7 }, (_, c) => h('button', { type: 'button', class: 'p4-col', on: () => {
      if (!open || full(c)) return;
      open = false;
      dropped = performance.now();
      add(c, moves.length % 2);
      moves = [...moves, c];
      paint();
      play({ colonne: c });
    } }));
    const el = h('div', { class: 'du-board p4' }, h('div', { class: 'p4-in' }, layer, h('div', { class: 'p4-front', 'aria-hidden': 'true' }), h('div', { class: 'p4-cols', role: 'group', 'aria-label': 'Colonnes' }, ...cols)));
    let id = null;
    let moves = []; // colonnes jouées ; les rouges commencent
    let open = false; // à soi de jouer
    let dropped = 0; // heure de son dernier jeton : la réponse tombe après lui
    let discs = [];
    const height = (c) => moves.filter((m) => m === c).length;
    const full = (c) => height(c) >= 6;
    function add(c, side, wait = 0, still = false) {
      const row = height(c);
      const node = h('i', { class: `p4-d ${side ? 'y' : 'r'}${still ? '' : ' drop'}` });
      node.style.setProperty('--c', c);
      node.style.setProperty('--r', 5 - row);
      node.style.animationDelay = `${wait}s`;
      discs.push({ node, at: row * 7 + c });
      if (!still) window.sfx.play('disc', { at: wait + 0.28 });
      layer.append(node);
    }
    function paint(win = null) {
      el.classList.toggle('mine', open);
      el.classList.toggle('won', Boolean(win));
      el.dataset.side = moves.length % 2 ? 'y' : 'r';
      cols.forEach((col, c) => { col.disabled = !open || full(c); col.setAttribute('aria-label', `Colonne ${c + 1}${full(c) ? ', pleine' : ''}`); });
      discs.forEach(({ node, at }, i) => { node.classList.toggle('win', Boolean(win?.includes(at))); node.classList.toggle('last', !win && i === discs.length - 1); });
    }
    return {
      el,
      draw(g) {
        const next = g?.moves || [];
        const same = id === (g?.id || null) && moves.every((c, i) => next[i] === c);
        if (!same) { layer.replaceChildren(); discs = []; moves = []; }
        const still = !same && next.length > 1; // page ouverte en cours de partie : les jetons sont déjà posés
        const late = Math.max(0, 0.45 - (performance.now() - dropped) / 1000);
        next.slice(moves.length).forEach((c, i) => { add(c, moves.length % 2, late + i * 0.45, still); moves = [...moves, c]; });
        id = g?.id || null;
        open = g?.state === 'playing' && g.turn === g.me;
        paint(g?.win || null);
      },
    };
  }

  // ---------- arène de pierre-feuille-ciseaux ----------
  const SIGNS = { p: 'Pierre', f: 'Feuille', c: 'Ciseaux' };
  const SHAKE_MS = 900; // les poings s'agitent, puis les coups se montrent
  const SHOW_MS = 2600;
  function signBoard(play) {
    const hand = (row, k = 'p') => h('i', { class: `pf-hand ${row}`, 'data-k': k, 'aria-hidden': 'true' });
    const mine = hand('own');
    const his = hand('foe');
    const note = h('p', { class: 'pf-note', role: 'status' });
    const dots = [h('span', { class: 'pf-dots own' }), h('span', { class: 'pf-dots foe' })];
    const past = h('ol', { class: 'pf-past', 'aria-label': 'Manches jouées' });
    const picks = Object.entries(SIGNS).map(([k, name]) => h('button', { type: 'button', class: 'pf-pick', 'data-pick': k, on: () => { if (open) { chosen = k; open = false; window.sfx.play('tap'); paint(); play({ coup: k }); } } }, hand('up', k), h('b', {}, name)));
    const arena = h('div', { class: 'pf-arena' }, dots[0], dots[1], mine, h('span', { class: 'pf-burst' }), his, note);
    const el = h('div', { class: 'du-board pf' }, arena, h('div', { class: 'pf-picks', role: 'group', 'aria-label': 'Ton coup' }, ...picks), past);
    let g = null;
    let id = null;
    let rounds = 0; // manches déjà montrées
    let until = 0; // fin du dévoilement en cours
    let timer = null;
    let open = false;
    let chosen = null; // coup cliqué, avant la réponse du serveur
    function paint() {
      const now = performance.now();
      const live = g?.state === 'playing';
      const last = g?.history?.[rounds - 1];
      const showing = last && (now < until || !live);
      const shaking = showing && now < until - SHOW_MS + SHAKE_MS;
      open = live && !showing && !g.pick && !chosen;
      const pick = g?.pick || chosen;
      const mood = shaking ? 'shake' : showing ? (last.winner === null ? 'tie' : last.winner === g.me ? 'win' : 'lose') : live ? 'play' : 'idle';
      arena.dataset.mood = mood;
      mine.dataset.k = shaking ? 'p' : showing ? last.picks[g.me] : pick || 'p';
      his.dataset.k = shaking || !showing ? 'p' : last.picks[1 - g.me];
      mine.classList.toggle('set', Boolean(live && !showing && pick));
      his.classList.toggle('set', Boolean(live && !showing && g.played[1 - g.me]));
      note.textContent = shaking ? 'Pierre, feuille…' : showing ? { tie: 'Égalité, on rejoue', win: 'Manche pour toi', lose: 'Manche perdue' }[mood]
        : live ? (pick ? (g.played[1 - g.me] ? '' : 'On attend l’autre') : `Manche ${g.round} : à toi`) : '';
      const seen = shaking ? rounds - 1 : rounds;
      dots.forEach((d, i) => {
        const side = i ? 1 - (g?.me || 0) : g?.me || 0;
        const won = (g?.history || []).slice(0, seen).filter((r) => r.winner === side).length;
        if (fresh(d, won)) d.replaceChildren(...[0, 1].map((n) => h('i', { class: n < won ? 'on' : null })));
      });
      if (fresh(past, g?.id, seen)) past.replaceChildren(...(g?.history || []).slice(0, seen).map((r) => h('li', { class: r.winner === null ? null : r.winner === g.me ? 'win' : 'lose' }, hand('own', r.picks[g.me]), hand('foe', r.picks[1 - g.me]))));
      for (const b of picks) { b.disabled = !open; b.classList.toggle('on', live && !showing && b.dataset.pick === pick); }
      clearTimeout(timer);
      if (showing && now < until) timer = setTimeout(paint, (shaking ? until - SHOW_MS + SHAKE_MS : until) - now + 5);
    }
    return {
      el,
      draw(next) {
        const n = next?.history?.length || 0;
        if (id !== (next?.id || null)) { id = next?.id || null; rounds = n; until = 0; chosen = null; } // partie ouverte en cours de route : rien à rejouer
        g = next;
        if (n > rounds) {
          rounds = n; chosen = null; until = performance.now() + (calm.matches ? SHOW_MS - SHAKE_MS : SHOW_MS);
          const shake = calm.matches ? 0 : SHAKE_MS / 1000;
          for (let i = 0; i < 3 && shake; i++) window.sfx.play('thump', { at: (i * shake) / 3 });
          const winner = next.history[n - 1].winner;
          window.sfx.play(winner === null ? 'push' : winner === next.me ? 'gem' : 'thump', { at: shake, n: 7 });
        }
        if (g?.pick) chosen = null;
        paint();
      },
      failed() { chosen = null; paint(); },
      close() { clearTimeout(timer); },
    };
  }

  const BOARDS = { echecs: chessBoard, puissance4: fourBoard, pfc: signBoard };

  window.openDuel = (el) => {
    const $ = (s) => el.querySelector(s);
    const jeu = el.dataset.jeu;
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const [go, setup, moves, sheet, result, say, foeButton] = ['go', 'setup', 'moves', 'sheet', 'result', 'say', 'foe'].map((n) => $(`[data-${n}]`));
    let state = JSON.parse(el.dataset.state);
    let skew = state.now - performance.now(); // heure du serveur moins la nôtre
    let closed = false;
    let busy = false;
    let sure = false; // « Abandonner » demandé une fois
    let timer = null;
    let rest = 0;
    let counted = 0; // dernière seconde entendue quand le temps presse
    let foe = null;
    try { foe = JSON.parse(store.get('adversaire')); } catch { /* rien d'enregistré */ }

    const board = BOARDS[jeu]((body) => act({ action: 'coup', id: state.game.id, ...body }).then((r) => { if (!r?.ok) board.failed?.(); }));
    const seat = () => {
      const node = { face: h('span'), name: h('b'), sub: h('small'), clock: h('time') };
      node.el = h('div', { class: 'du-seat' }, node.face, h('span', { class: 'du-who' }, node.name, node.sub), node.clock);
      return node;
    };
    const seats = [seat(), seat()]; // l'autre en haut, soi en bas
    const ribbon = h('div', { class: 'du-ribbon', role: 'status' });
    const veil = h('div', { class: 'du-veil', hidden: true });
    $('[data-stage]').replaceChildren(seats[0].el, h('div', { class: 'du-frame' }, board.el, veil, ribbon), seats[1].el);

    // ---------- serveur ----------
    async function act(body) {
      if (busy) return null;
      busy = true;
      clearTimeout(timer);
      panel();
      let r = null;
      try { r = await ask(jeu, body); } catch { write(say, LOST, true); }
      busy = false;
      if (closed) return null;
      if (r) take(r, true); else draw();
      return r;
    }
    async function look(neuf = false) {
      if (busy || closed) return;
      clearTimeout(timer);
      const r = await ask(jeu, { action: 'etat', ...(neuf ? { neuf } : {}) }).catch(() => null);
      if (closed) return;
      if (r && !busy) take(r); else plan();
    }
    function take(r, mine = false) {
      if (r.now < state.now) { plan(); return; }
      const before = state.game;
      state = { me: r.me, now: r.now, game: r.game };
      skew = Math.max(skew, r.now - performance.now());
      const g = r.game;
      if (before && before.state !== 'done' && !g) write(say, 'Le bot a redémarré : partie annulée, ta mise est rendue.', true);
      else if (mine) write(say, r.error || r.note || '', !r.ok);
      if (before?.id !== g?.id || g?.state === 'done') sure = false;
      if (g?.state === 'done' && before?.id === g.id && before.state !== 'done') over(g);
      if (g) sounds(before, g);
      const starts = g && g.state !== 'done' && before?.id !== g.id;
      draw();
      if (starts && innerWidth <= 720) scrollTo({ top: 0 }); // sur téléphone, le plateau remonte au-dessus des réglages
    }
    // Sons : défi reçu, partie lancée, et le coup de l'autre aux échecs (le sien sonne dès qu'il le pose).
    function sounds(a, g) {
      const same = a?.id === g.id;
      if (g.state === 'challenge' && !same && g.me === 1) window.sfx.play('alert');
      else if (g.state === 'playing' && (!same || a.state === 'challenge')) window.sfx.play('join');
      if (jeu === 'echecs' && same && (g.log?.length || 0) > (a.log?.length || 0) && (g.turn === g.me || g.state === 'done')) {
        const san = g.log[g.log.length - 1];
        window.sfx.play(/[+#]/.test(san) ? 'check' : san.includes('x') ? 'capture' : 'move', { at: 0.05 });
      }
    }

    // Rythme de relecture : court quand on attend l'autre, long quand c'est à soi (il peut abandonner ou proposer nulle).
    function plan() {
      clearTimeout(timer);
      if (closed) return;
      const g = state.game;
      const live = g && g.state !== 'done';
      if (document.hidden && !live) return;
      const ms = !live ? 5000 : g.state === 'challenge' ? 800 : g.thinking ? 450 : g.played ? (g.played[g.me] ? 450 : 1000) : g.turn === g.me ? 2000 : 450;
      timer = setTimeout(() => look(), document.hidden ? 5000 : ms);
    }
    const wake = () => { if (!document.hidden) look(); };
    document.addEventListener('visibilitychange', wake);

    function over(g) {
      rest = performance.now() + 900;
      const rival = g.players[1 - g.me];
      if (rival.id) choose(rival);
      if (g.result.outcome === 'void') return;
      window.sfx.play({ win: g.stake ? 'cash' : 'win', lose: 'lose', draw: 'push' }[g.result.outcome], { at: jeu === 'pfc' ? 1.5 : 0.8 });
        fx.end({ win: 1, lose: -1, draw: 0 }[g.result.outcome], 0, { at: jeu === 'pfc' ? 1.5 : 0.8 });
      ribbon.textContent = g.result.why;
      ribbon.dataset.kind = g.result.outcome;
      ribbon.classList.remove('show'); void ribbon.offsetWidth; ribbon.classList.add('show');
    }

    // ---------- réglages ----------
    const field = (n) => form.elements.namedItem(n);
    const contre = () => field('contre').value;
    const bet = field('mise');
    const stake = () => (bet.value.trim() ? readBet(bet.value, Math.min(state.me.balance, rules.maxStake)) : 0);
    function choose(p) {
      foe = { id: p.id, name: p.name, avatar: p.avatar };
      store.set('adversaire', JSON.stringify(foe));
      field('contre').value = 'membre';
    }
    for (const n of ['contre', 'niveau', 'couleur', 'salon']) {
      const kept = store.get(`${jeu}:${n}`);
      if (kept && field(n) instanceof RadioNodeList && [...field(n)].some((i) => i.value === kept)) field(n).value = kept;
    }
    form.addEventListener('change', (e) => { if (e.target.type === 'radio') { store.set(`${jeu}:${e.target.name}`, e.target.value); draw(); } });
    bet.addEventListener('input', () => { write(say, ''); panel(); });
    form.addEventListener('click', (e) => { const chip = e.target.closest('[data-mise]'); if (chip) { bet.value = chip.dataset.mise; write(say, ''); panel(); } });
    foeButton.addEventListener('click', pick);

    // Liste des membres, avec une recherche.
    async function pick() {
      const search = h('input', { type: 'search', placeholder: 'Chercher un membre', 'aria-label': 'Chercher un membre' });
      const list = h('ul', {}, h('li', { class: 'none' }, 'Chargement…'));
      const box = h('dialog', { class: 'du-picker', 'aria-label': 'Choisir un adversaire' }, h('div', { class: 'du-find' }, search, h('button', { type: 'button', class: 'cs-mini', autofocus: true, on: () => box.close() }, 'Fermer')), list);
      box.addEventListener('close', () => { box.remove(); foeButton.focus(); });
      box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
      el.append(box);
      box.showModal();
      if (window.matchMedia('(pointer: fine)').matches) search.focus(); // au doigt, pas de clavier tant qu'on ne touche pas le champ
      const r = await ask(jeu, { action: 'membres' }).catch(() => null);
      const all = r?.membres || [];
      const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const show = () => {
        const q = plain(search.value.trim());
        const found = all.filter((m) => plain(m.name).includes(q)).slice(0, 60);
        list.replaceChildren(...(found.length ? found.map((m) => h('li', {}, h('button', { type: 'button', on: () => { choose(m); box.close(); draw(); } }, face(m), h('span', {}, m.name))))
          : [h('li', { class: 'none' }, r ? 'Personne à ce nom.' : LOST)]));
      };
      search.addEventListener('input', show);
      show();
    }

    // ---------- affichage ----------
    const money = purse(state.me, act);
    const clock = () => performance.now() + skew;
    function tick() {
      const g = state.game;
      if (!g || g.state === 'done') { for (const s of seats) s.clock.textContent = ''; return; }
      const left = Math.max(0, Math.ceil((g.deadline - clock()) / 1000));
      const text = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      if (g.state === 'challenge') { const t = veil.querySelector('time'); if (t) t.textContent = text; return; }
      const mine = g.played ? !g.played[g.me] : g.turn === g.me;
      if (mine && left <= 10 && left > 0 && left !== counted) window.sfx.play('tick');
      counted = left;
      seats.forEach((s, i) => {
        const his = g.played ? !g.played[i ? g.me : 1 - g.me] : (i === 1) === (g.turn === g.me);
        s.clock.textContent = his && !g.thinking ? text : '';
        s.clock.classList.toggle('late', his && left <= 30);
      });
    }
    const ticking = setInterval(tick, 250);

    function draw() {
      if (closed) return;
      const g = state.game;
      const live = g && g.state !== 'done';
      const played = g && g.turn !== undefined; // un défi n'a pas encore de camps
      const color = field('couleur')?.value;
      // Avant la partie, le plateau montre déjà les réglages choisis.
      const me = played ? g.me : contre() === 'ia' && color === 'b' ? 1 : 0;
      const names = SIDES[jeu] || ['', ''];
      const rival = g && (live || played) ? g.players[1 - g.me] : contre() === 'ia' ? { ai: true, name: 'L’IA', level: field('niveau').value } : foe;
      const myself = g ? g.players[g.me] : { name: 'Toi', avatar: el.dataset.avatar, crown: state.me?.crown?.level };
      const known = played || (contre() === 'ia' && color !== 'r' && !live);
      seats.forEach((s, i) => {
        const p = i ? myself : rival;
        const side = i ? me : 1 - me;
        if (fresh(s.face, p)) s.face.replaceChildren(face(p));
        s.name.textContent = i ? 'Toi' : p?.name || (g ? 'Ton adversaire' : 'Choisis un adversaire');
        s.sub.textContent = known ? names[side] : live || contre() !== 'ia' ? 'Tirage au sort' : 'Au hasard';
        if (p?.ai) s.sub.textContent += ` · niveau ${p.level}`;
        s.el.dataset.side = known ? side : '';
        s.el.classList.toggle('turn', Boolean(live && played && g.turn === side));
        s.el.classList.toggle('win', Boolean(!live && g?.result && g.result.winner === side));
        if (live && played && g.turn === side) s.sub.textContent += i ? ' · à toi de jouer' : g.thinking ? ' · réfléchit…' : ' · joue';
        if (jeu === 'pfc') s.sub.textContent = live && played ? (g.played[side] ? 'A joué' : i ? 'À toi de jouer' : 'Réfléchit…') : '';
      });
      board.draw(played ? g : null, me);
      veil.hidden = !(g?.state === 'challenge');
      if (!veil.hidden && fresh(veil, g)) {
        const mine = g.me === 0;
        veil.replaceChildren(h('div', { class: 'du-vs' }, face(g.players[0], 'big'), h('b', {}, 'VS'), face(g.players[1], 'big')),
          h('p', {}, mine ? `En attente de ${rival.name || 'ton adversaire'}` : `${rival.name || 'Un membre'} te défie`),
          h('p', { class: 'cs-small' }, g.stake ? `${fmt(g.stake)} en jeu chacun · ` : '', !mine ? 'Il te reste ' : g.quiet ? 'Préviens ton adversaire : le défi n’est visible que sur le site. Réponse dans ' : 'Réponse d’ici ou de Discord dans ', h('time')));
      }
      if (live) ribbon.classList.remove('show');
      wallet();
      panel();
      tick();
      plan();
    }

    function wallet() {
      money.draw(state.me);
    }

    function outcome(g) {
      const r = g.result;
      const title = { win: 'Gagné', lose: 'Perdu', draw: 'Match nul', void: r.why }[r.outcome];
      const line = (k, v, n) => h('li', {}, h('span', {}, k), h('b', { class: n > 0 ? 'up' : n < 0 ? 'down' : null }, v));
      const rows = [];
      if (g.stake && r.outcome !== 'void') rows.push(line('Mise', r.net ? signed(r.net) : 'rendue', r.net));
      if (r.roy) rows.push(line('Récompense', `+${fmt(r.roy)}`, 1));
      if (!fresh(result, g.id, r)) return;
      result.dataset.kind = r.outcome;
      result.replaceChildren(...[h('strong', {}, title), r.outcome === 'void' ? null : h('span', {}, `${r.why}.${r.note ? ` ${r.note}` : ''}`), rows.length ? h('ul', {}, ...rows) : null].filter(Boolean));
    }

    // Boutons de la partie en cours, sinon réglages et bouton de lancement.
    function panel() {
      if (closed) return;
      const g = state.game;
      const live = g && g.state !== 'done';
      el.dataset.phase = live ? 'live' : g ? 'over' : 'idle';
      setup.hidden = live;
      go.hidden = live;
      moves.hidden = !live;
      result.hidden = !g || live;
      if (g && !live) outcome(g);
      const vsAI = contre() === 'ia';
      if ($('[data-ia]')) $('[data-ia]').hidden = !vsAI;
      $('[data-membre]').hidden = vsAI;
      sheet.hidden = !(live && g.turn !== undefined && (g.stake || g.log?.length));
      if (!sheet.hidden && fresh(sheet, g.id, g.log?.length)) {
        const plies = g.log || [];
        const rows = [];
        for (let i = 0; i < plies.length; i += 2) rows.push(h('li', {}, h('span', {}, plies[i]), h('span', {}, plies[i + 1] || '')));
        sheet.replaceChildren(...[g.stake ? h('p', {}, img('roy.png'), `${fmt(g.stake)} chacun, ${fmt(Math.ceil(g.stake * 2 * (1 - rules.fee / 100)))} au gagnant`) : null, rows.length ? h('ol', {}, ...rows) : null].filter(Boolean));
        const list = sheet.querySelector('ol');
        if (list) list.scrollTop = list.scrollHeight;
      }
      if (live) {
        const list = choices(g);
        moves.hidden = !list.length;
        if (fresh(moves, g.id, busy, list)) moves.replaceChildren(...list.map((m) => h('button', { type: 'button', class: `cs-move ${m.kind || ''}`, disabled: busy || m.off, on: m.run }, m.text)));
        return;
      }

      const p = foe;
      if (fresh(foeButton, p)) foeButton.replaceChildren(p ? face(p) : h('span', { class: 'du-face ini' }, '?'), h('span', {}, p ? p.name : 'Choisir un membre'), h('small', {}, p ? 'Changer' : ''));
      const n = stake();
      const bad = !vsAI && (n === null || (n && n < rules.minStake) || n > rules.maxStake);
      const short = !vsAI && n > state.me.balance;
      const wait = rest - performance.now();
      if (wait > 0) setTimeout(panel, wait + 20);
      const main = vsAI ? { text: g && g.level ? 'Rejouer contre l’IA' : 'Jouer contre l’IA', run: () => act({ action: 'jouer', contre: 'ia', niveau: field('niveau').value, couleur: field('couleur').value }) }
        : !p ? { text: 'Choisir un adversaire', run: pick }
          : { text: bad ? 'Mise invalide' : short ? broke(state.me) : `Défier ${p.name}${n ? ` · ${fmt(n)}` : ''}`, off: bad || short, run: () => act({ action: 'jouer', contre: p.id, mise: String(n), salon: field('salon').value }) };
      go.textContent = main.text;
      go.disabled = busy || Boolean(main.off) || wait > 0;
      form.onsubmit = (e) => { e.preventDefault(); if (!go.disabled) main.run(); };
    }
    function choices(g) {
      const run = (action, more) => () => act({ action, id: g.id, ...more });
      if (g.state === 'challenge') {
        return g.me === 0 ? [{ text: 'Retirer mon défi', kind: 'wide', run: run('refuser') }]
          : [{ text: g.stake ? `Accepter · ${fmt(g.stake)}` : 'Accepter', kind: 'pink', off: g.stake > state.me.balance, run: run('accepter') }, { text: 'Refuser', run: run('refuser') }];
      }
      if (jeu === 'pfc') return []; // les coups sont sous les mains
      if (sure) return [{ text: 'Oui, j’abandonne', kind: 'red', run: run('abandonner') }, { text: 'Continuer', run: () => { sure = false; panel(); } }];
      const leave = { text: 'Abandonner', run: () => { sure = true; panel(); } };
      if (jeu !== 'echecs' || g.level) return [{ ...leave, kind: 'wide' }];
      if (g.offer === 1 - g.me) return [{ text: 'Accepter la nulle', kind: 'pink', run: run('repondre', { oui: true }) }, { text: 'Non, on joue', run: run('repondre', { oui: false }) }, { ...leave, kind: 'wide' }];
      return [{ text: g.offer === g.me ? 'Nulle proposée' : 'Proposer nulle', off: g.offer === g.me, run: run('nulle') }, leave];
    }

    draw();
    return { refresh: () => look(true), close() { closed = true; clearTimeout(timer); clearInterval(ticking); document.removeEventListener('visibilitychange', wake); board.close?.(); money.close(); } };
  };
})();
