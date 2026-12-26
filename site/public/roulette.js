'use strict';
// Roulette : la roue, le tapis et les jetons. Chaque jeton posé part tout de suite à /casino/api ; le serveur (site/roulette.js) tire
// le numéro quand la bille part, et la page relit la table à intervalle court, car les autres misent d'ici ou de Discord.
(() => {
  const { h, img, fmt, signed, calm, write, purse, jailed, fresh, face, follow, betBox, casinoStats, party, wonNames, wonSum } = window.casinoKit;
  const ROW = ['manque', 'pair', 'rouge', 'noir', 'impair', 'passe'];
  const TURN = 20; // vitesse du plateau, en degrés par seconde
  const TRACK = 0.77; // rayon de la piste, puis des cases, en part du rayon de la roue
  const POCKET = 0.445;
  const REST_MS = 900; // la bille est dans sa case un peu avant l'annonce
  const KEEP_MS = 9000; // les jetons d'un tour fini restent ce temps-là sur le tapis
  // Jeton de la planche /static/jetons.webp : gris (pour le fun), bleu, rose, vert, violet, or.
  const tier = (n) => [1, 100, 500, 1000, 5000].filter((v) => n >= v).length;
  const short = (n) => (n >= 1000 ? `${(Math.floor(n / 100) / 10).toLocaleString('fr-FR')}k` : n || 'fun');
  function token(n, cls = '') {
    const el = h('span', { class: `ro-token ${cls}` }, String(short(n)));
    el.style.setProperty('--x', tier(n));
    return el;
  }

  window.openRoulette = (el) => {
    const $ = (s) => el.querySelector(s);
    const user = el.dataset.user;
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const [go, moves, say, stats] = ['go', 'moves', 'say', 'stats'].map((n) => $(`[data-${n}]`));
    const reds = new Set(rules.spots.rouge.on);
    const tint = (n) => (n === 0 ? 'green' : reds.has(n) ? 'red' : 'black');
    const COLOR = { green: 'vert', red: 'rouge', black: 'noir' };

    // ---------- décor ----------
    const rotor = img('plateau.webp', 'ro-rotor');
    const ball = h('span', { class: 'ro-arm' }, h('i'));
    const big = h('div', { class: 'cs-big' });
    const small = h('p', { class: 'cs-small' });
    const hud = h('div', { class: 'cs-hud ro-hud' }, big, small);
    const past = h('ol', { class: 'ro-past', 'aria-label': 'Derniers numéros sortis' });
    const crew = h('ul', { class: 'cs-crew ro-crew', 'aria-label': 'Joueurs du tour' });
    const mat = h('div', { class: 'ro-mat', role: 'group', 'aria-label': 'Tapis' });
    const cells = new Map(); // case -> bouton
    function cell(key, label, name, cls, vars = {}) {
      const b = h('button', { type: 'button', class: `ro-cell ${cls}`, 'data-spot': key, 'aria-label': name }, h('b', {}, label));
      for (const [k, v] of Object.entries(vars)) b.style.setProperty(k, v);
      cells.set(key, b);
      mat.append(b);
    }
    for (let n = 0; n <= 36; n++) cell(`n${n}`, String(n), `Numéro ${n}, ${COLOR[tint(n)]}, 36 fois la mise`, `num ${tint(n)}`, n ? { '--k': Math.ceil(n / 3), '--l': ((n - 1) % 3) + 1 } : {});
    for (const l of [1, 2, 3]) cell(`c${l}`, '×3', `Colonne ${l}, 3 fois la mise`, 'col', { '--l': l });
    for (const d of [1, 2, 3]) cell(`d${d}`, rules.spots[`d${d}`].name, `${rules.spots[`d${d}`].name}, 3 fois la mise`, 'doz', { '--d': d - 1 });
    ROW.forEach((key, i) => cell(key, rules.spots[key].name, `${rules.spots[key].name}, 2 fois la mise`, `out ${key === 'rouge' ? 'red' : key === 'noir' ? 'black' : ''}`, { '--m': i }));
    $('[data-stage]').replaceChildren(
      h('div', { class: 'ro-top' }, h('div', { class: 'ro-wheel', 'aria-hidden': 'true' }, img('cuvette.webp'), rotor, ball), h('div', { class: 'ro-side' }, hud, past, crew)),
      mat,
    );
    // Les numéros couverts par une case s'éclairent quand on la survole.
    const light = (key) => { for (const [k, b] of cells) b.classList.toggle('lit', Boolean(key && rules.spots[key]?.on.includes(Number(k.slice(1))) && k[0] === 'n')); };
    mat.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') light(e.target.closest('[data-spot]')?.dataset.spot); });
    mat.addEventListener('pointerleave', () => light(null));

    // ---------- table ----------
    let queue = []; // jetons posés, pas encore partis : [case, montant]
    let sent = []; // partis, réponse pas encore reçue
    let again = null; // dernières mises jouées, pour les refaire
    const room = follow(el, 'roulette', { draw, panel, took, pace: (g) => (g ? 900 : 3000) });
    const act = (body) => room.act(body).then(send);
    const money = purse(room.state.me, act);
    const chip = betBox(form, 'roulette', () => ({ min: 0, max: rules.maxBet, balance: room.state.me.balance }), () => { write(say, ''); panel(); });
    const mineIn = (g) => g?.players.find((p) => p.id === user) || null;
    const total = (list) => list.reduce((t, [, n]) => t + n, 0);
    const onMat = (g) => Boolean(g && (g.state !== 'done' || (!g.cancelled && room.clock() - g.deadline < KEEP_MS))); // jetons encore sur le tapis

    function took(was) {
      const [a, b] = [was.game, room.state.game];
      if (a && a.state !== 'done' && !b) write(say, mineIn(a) ? 'Le bot a redémarré : tour annulé, ta mise est rendue.' : '', true);
      if (b?.state === 'spin' && a?.state !== 'spin' && innerWidth <= 720) scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' });
      if (mineIn(b)) again = mineIn(b).bets;
      if (b?.state === 'done' && a?.state !== 'done') party($('[data-stage]'), mineIn(b)?.jackpots);
      // Sons : les jetons des autres, les jeux faits, puis le résultat.
      if (a?.state === 'bets' && b?.state === 'bets' && others(b) > others(a)) window.sfx.play('chip', { vol: 0.6 });
      if (b?.state === 'spin' && a?.state !== 'spin') window.sfx.play('bell');
      if (a && b?.state === 'done' && a.state !== 'done') {
        const me = mineIn(b);
        if (!me) window.sfx.play('bell');
        else window.sfx.result(me.payout - me.stake, me.stake, { lost: !me.bets.some(([k]) => covers(k, b.n)), jackpot: Boolean(me.jackpots) });
      }
    }
    function lay(key) {
      const g = room.state.game;
      if (g?.state === 'spin') return;
      const n = chip();
      if (n === null) { write(say, `Valeur du jeton entre 0 et ${fmt(rules.maxBet)}.`, true); return; }
      if (n > room.state.me.balance - total(queue) - total(sent)) { write(say, 'Pas assez de ROY pour ce jeton.', true); return; }
      queue.push([key, n]);
      window.sfx.play('chip');
      draw();
      send();
    }
    mat.addEventListener('click', (e) => { const b = e.target.closest('[data-spot]'); if (b) lay(b.dataset.spot); });
    // Les jetons posés pendant une demande partent ensemble juste après.
    async function send() {
      if (room.busy || room.closed || !queue.length) return;
      const sums = new Map();
      for (const [key, n] of queue) sums.set(key, (sums.get(key) || 0) + n);
      [sent, queue] = [queue, []];
      await room.act({ action: 'jouer', mises: [...sums] });
      sent = [];
      if (!room.closed) { draw(); send(); }
    }

    const others = (g) => g.players.filter((p) => p.id !== user).reduce((t, p) => t + total(p.bets), 0);

    // ---------- roue ----------
    let raf = 0;
    let pocket = null; // case que la bille survole, pour son cliquetis
    function frame() {
      const { game: g, past: list } = room.state;
      const now = room.clock();
      const turn = calm.matches ? 0 : ((now / 1000) * TURN) % 360;
      const n = g && g.state !== 'bets' && g.n !== null && g.n !== undefined ? g.n : list[0];
      rotor.style.rotate = `${turn}deg`;
      ball.hidden = n === undefined || g?.state === 'bets';
      if (!ball.hidden) {
        const home = (rules.wheel.indexOf(n) * 360) / 37;
        const p = g?.state === 'spin' && !calm.matches ? Math.min(1, Math.max(0, (now - g.spinAt) / (rules.spin - REST_MS))) : 1;
        const q = Math.max(0, (p - 0.6) / 0.4); // la bille quitte la piste, rebondit, puis se cale dans sa case
        ball.style.rotate = `${turn + home - 1980 * (1 - p) ** 2}deg`;
        const at = p < 1 ? Math.floor(((home - 1980 * (1 - p) ** 2) * 37) / 360 / 2) : null; // une case sur deux : un cliquetis net qui ralentit
        if (at !== null && at !== pocket) window.sfx.play('ball', { vol: 0.5 + p * 0.5 });
        pocket = at;
        ball.style.setProperty('--r', POCKET + (TRACK - POCKET) * (1 - q) ** 1.6 * (q ? 0.3 + 0.7 * Math.abs(Math.cos(q * 8.6)) : 1));
      }
      if (!calm.matches && !room.closed) raf = requestAnimationFrame(frame);
    }

    // ---------- affichage ----------
    const puck = (n, cls = '') => h('span', { class: `ro-num ${tint(n)} ${cls}` }, String(n));
    function tick() {
      const g = room.state.game;
      if (g?.state !== 'bets') return;
      const left = Math.max(0, Math.ceil((g.deadline - room.clock()) / 1000));
      if (fresh(big, 'bets', left)) { big.textContent = `0:${String(left).padStart(2, '0')}`; if (left <= 5 && left > 0 && mineIn(g)) window.sfx.play('tick'); }
    }
    const ticking = setInterval(tick, 250);

    function draw() {
      const g = room.state.game;
      const me = mineIn(g);
      const over = g?.state === 'done';
      el.dataset.phase = g ? g.state : 'idle';
      hud.dataset.kind = '';
      if (!g || g.cancelled) { if (fresh(big, 'idle')) big.textContent = 'Faites vos jeux'; small.textContent = 'La bille part trente secondes après la première mise.'; }
      else if (g.state === 'bets') { tick(); small.textContent = me?.ready ? 'Prêt. On attend les autres joueurs.' : 'Faites vos jeux.'; }
      else if (g.state === 'spin') { if (fresh(big, 'spin')) big.textContent = 'Rien ne va plus'; small.textContent = 'La bille tourne…'; }
      else {
        const net = me ? me.payout - me.stake : null;
        if (fresh(big, g.id, 'done', net)) big.replaceChildren(puck(g.n, 'big'), h('span', {}, net === null ? COLOR[tint(g.n)] : me.stake ? signed(net) : me.bets.some(([k]) => covers(k, g.n)) ? 'Gagné' : 'Perdu'));
        small.textContent = me?.due ? 'La banque n’avait pas assez : gain plafonné.' : g.phrase;
        hud.dataset.kind = net > 0 ? 'win' : net < 0 ? 'lose' : net === null ? '' : 'even';
      }
      if (fresh(past, room.state.past)) past.replaceChildren(...room.state.past.map((n) => h('li', {}, puck(n))));
      crew.hidden = !g || g.cancelled;
      if (!crew.hidden && fresh(crew, g.state, g.players)) {
        crew.replaceChildren(...g.players.map((p) => h('li', { class: over && p.stake ? (p.payout > p.stake ? 'out' : p.payout < p.stake ? 'dead' : null) : p.ready ? 'out' : null }, face(p),
          h('span', {}, p.id === user ? 'Toi' : p.name || 'Quelqu’un'), h('strong', {}, !p.stake ? 'pour le fun' : over ? signed(p.payout - p.stake) : fmt(p.stake)),
          p.jackpots ? h('b', { class: 'jk-word' }, `${wonNames(p.jackpots)} +${fmt(wonSum(p.jackpots))}`) : null)));
      }
      chips(g, me);
      if (calm.matches) frame();
      money.draw(room.state.me);
      casinoStats(stats, room.state.me.stats);
      panel();
    }
    const covers = (key, n) => (key[0] === 'n' && key !== 'noir' ? Number(key.slice(1)) === n : rules.spots[key].on.includes(n));
    // Un jeton par case : le mien en entier, ceux des autres en petit dans le coin.
    function chips(g, me) {
      const shown = onMat(g);
      const mine = new Map(shown && me ? me.bets : []);
      const others = new Map();
      const soon = new Set();
      if (shown) for (const p of g.players) if (p !== me) for (const [k, n] of p.bets) others.set(k, (others.get(k) || 0) + n);
      if (g?.state === 'done' && (queue.length || sent.length)) { mine.clear(); others.clear(); }
      for (const [k, n] of [...sent, ...queue]) { mine.set(k, (mine.get(k) || 0) + n); soon.add(k); }
      const n = shown && g.state === 'done' ? g.n : null;
      for (const [key, b] of cells) {
        b.disabled = g?.state === 'spin';
        const hit = n !== null && covers(key, n);
        if (!fresh(b, mine.get(key), others.get(key), hit, n !== null, soon.has(key))) continue;
        b.classList.toggle('hit', hit);
        while (b.children.length > 1) b.lastChild.remove();
        const lost = n !== null && !hit ? 'lost' : '';
        if (mine.has(key)) b.append(token(mine.get(key), `${lost} ${soon.has(key) ? 'soon' : ''}`));
        if (others.has(key)) b.append(token(others.get(key), `other ${lost}`));
      }
    }

    function panel() {
      if (room.closed) return;
      const g = room.state.game;
      const me = mineIn(g);
      const { me: wallet } = room.state;
      const betting = g?.state === 'bets';
      const n = chip();
      for (const b of form.querySelectorAll('[data-mise]')) b.classList.toggle('on', Number(b.dataset.mise) === n);
      const cost = again ? total(again) : 0;
      const waiting = queue.length || sent.length;
      const main = g?.state === 'spin' ? { text: 'Rien ne va plus', off: true }
        : waiting ? { text: 'Jetons posés…', off: true }
          : betting && me ? (me.ready ? { text: 'En attente des autres', off: true } : { text: me.stake ? `Lancer la bille · ${fmt(me.stake)}` : 'Lancer la bille', run: () => act({ action: 'lancer', id: g.id }) })
            : again ? { text: cost ? `Rejouer mes mises · ${fmt(cost)}` : 'Rejouer mes mises', off: cost > wallet.balance, run: () => act({ action: 'jouer', mises: again }) }
              : { text: 'Pose un jeton sur le tapis', off: true };
      go.textContent = main.text;
      go.disabled = room.busy || Boolean(main.off);
      form.onsubmit = (e) => { e.preventDefault(); if (!go.disabled) main.run(); };
      moves.hidden = !(betting && me && !waiting);
      if (!moves.hidden && fresh(moves, g.id, room.busy)) moves.replaceChildren(h('button', { type: 'button', class: 'cs-move wide', disabled: room.busy, on: () => { window.sfx.play('coins'); act({ action: 'reprendre', id: g.id }); } }, 'Reprendre mes mises'));
    }

    draw();
    frame();
    room.plan();
    if (jailed(room.state.me)) write(say, jailed(room.state.me), true);
    return { refresh: room.refresh, close() { room.close(); clearInterval(ticking); cancelAnimationFrame(raf); money.close(); } };
  };
})();
