'use strict';
// Baccarat : les deux mains et les trois camps. On touche un camp pour y poser un jeton ; le serveur (site/baccarat.js) retourne
// les cartes une à une, et la page relit la table à intervalle court, car les autres misent d'ici ou de Discord.
(() => {
  const { h, fmt, signed, calm, write, purse, jailed, fresh, face, card, follow, betBox, casinoStats } = window.casinoKit;
  const ORDER = ['joueur', 'egalite', 'banque'];
  const PAYS = { joueur: '×2', egalite: '×9', banque: '×1,95' };
  const KEEP_MS = 8000; // les jetons d'un tour fini restent ce temps-là sur le tapis
  const RANK = { A: 1, 10: 0, J: 0, Q: 0, K: 0 };
  const total = (cards) => cards.reduce((t, c) => t + (RANK[c.r] ?? Number(c.r)), 0) % 10;
  const tier = (n) => [1, 100, 500, 1000, 5000].filter((v) => n >= v).length;
  function token(n, cls = '') {
    const el = h('span', { class: `ro-token ${cls}` }, n >= 1000 ? `${(Math.floor(n / 100) / 10).toLocaleString('fr-FR')}k` : String(n || 'fun'));
    el.style.setProperty('--x', tier(n));
    return el;
  }

  window.openBaccarat = (el) => {
    const $ = (s) => el.querySelector(s);
    const user = el.dataset.user;
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const [go, moves, say, stats] = ['go', 'moves', 'say', 'stats'].map((n) => $(`[data-${n}]`));

    // ---------- décor ----------
    const hands = Object.fromEntries(['joueur', 'banque'].map((side) => {
      const sum = h('span', { class: 'bc-total' });
      const cards = h('div', { class: 'cs-cards' });
      return [side, { sum, cards, el: h('div', { class: `bc-hand ${side}` }, h('span', { class: 'bc-name' }, rules.spots[side].name, sum), cards) }];
    }));
    const big = h('div', { class: 'cs-big' });
    const small = h('p', { class: 'cs-small' });
    const hud = h('div', { class: 'cs-hud' }, big, small);
    const spots = Object.fromEntries(ORDER.map((key) => {
      const chips = h('span', { class: 'bc-chips' });
      const b = h('button', { type: 'button', class: `bc-spot ${key}`, 'data-spot': key, 'aria-label': `${rules.spots[key].name}, payé ${PAYS[key]}` },
        h('b', {}, rules.spots[key].name), h('small', {}, PAYS[key]), chips);
      return [key, { el: b, chips }];
    }));
    const past = h('ol', { class: 'bc-past', 'aria-label': 'Derniers résultats' });
    const crew = h('ul', { class: 'cs-crew bc-crew', 'aria-label': 'Joueurs du tour' });
    $('[data-stage]').replaceChildren(
      past,
      h('div', { class: 'bc-hands' }, hands.joueur.el, h('span', { class: 'bc-vs', 'aria-hidden': 'true' }, 'contre'), hands.banque.el),
      hud,
      h('div', { class: 'bc-mat', role: 'group', 'aria-label': 'Tapis' }, ...ORDER.map((key) => spots[key].el)),
      crew,
    );

    // ---------- table ----------
    let queue = []; // jetons posés, pas encore partis : [camp, montant]
    let sent = []; // partis, réponse pas encore reçue
    let again = null; // dernières mises jouées, pour les refaire
    const room = follow(el, 'baccarat', { draw, panel, took, pace: (g) => (g?.state === 'deal' ? 450 : g ? 900 : 3000) });
    const act = (body) => room.act(body).then(send);
    const money = purse(room.state.me, act);
    const chip = betBox(form, 'baccarat', () => ({ min: 0, max: rules.maxBet, balance: room.state.me.balance }), () => { write(say, ''); panel(); });
    const mineIn = (g) => g?.players.find((p) => p.id === user) || null;
    const sum = (list) => list.reduce((t, [, n]) => t + n, 0);
    const count = (g) => (g?.joueur?.length || 0) + (g?.banque?.length || 0);
    const onMat = (g) => Boolean(g && (g.state !== 'done' || (!g.cancelled && room.clock() - g.deadline < KEEP_MS)));
    let seenDone = null;

    function took(was) {
      const [a, b] = [was.game, room.state.game];
      if (a && a.state !== 'done' && !b) write(say, mineIn(a) ? 'Le bot a redémarré : tour annulé, ta mise est rendue.' : '', true);
      if (b?.state === 'deal' && a?.state !== 'deal' && innerWidth <= 720) scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' });
      if (mineIn(b)) again = mineIn(b).bets;
      if (b && count(b) > (a?.id === b.id ? count(a) : 0) && a) window.sfx.play('card');
      if (b?.state === 'deal' && a?.state !== 'deal') window.sfx.play('bell');
      if (a && b?.state === 'done' && a.state !== 'done' && seenDone !== b.id) {
        seenDone = b.id;
        const me = mineIn(b);
        if (me) window.sfx.result(me.payout - me.stake, me.stake, { lost: !me.bets.some(([k]) => k === b.winner) && b.winner !== 'egalite' });
      }
    }
    function lay(key) {
      const g = room.state.game;
      if (g?.state === 'deal') return;
      const n = chip();
      if (n === null) { write(say, `Valeur du jeton entre 0 et ${fmt(rules.maxBet)}.`, true); return; }
      if (n > room.state.me.balance - sum(queue) - sum(sent)) { write(say, 'Pas assez de ROY pour ce jeton.', true); return; }
      queue.push([key, n]);
      window.sfx.play('chip');
      draw();
      send();
    }
    for (const key of ORDER) spots[key].el.addEventListener('click', () => lay(key));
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

    // ---------- affichage ----------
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
      const over = g?.state === 'done' && !g.cancelled;
      hud.dataset.kind = '';
      for (const side of ['joueur', 'banque']) {
        const { cards, sum: label, el: box } = hands[side];
        const list = g?.[side] || [];
        // Une carte déjà posée ne rejoue pas son animation.
        if (fresh(cards, g?.id, list)) {
          const had = cards.dataset.game === String(g?.id) ? cards.querySelectorAll('.cs-card:not(.back)').length : 0;
          cards.dataset.game = String(g?.id);
          cards.replaceChildren(...(list.length ? list.map((c, i) => { const node = card(c); if (i >= had) node.classList.add('bc-in'); return node; }) : [card(null), card(null)]));
        }
        label.textContent = list.length ? String(total(list)) : '';
        box.classList.toggle('won', Boolean(over && g.winner === side));
        box.classList.toggle('lost', Boolean(over && g.winner !== side && g.winner !== 'egalite'));
      }
      if (!g || g.cancelled) { if (fresh(big, 'idle')) big.textContent = 'Faites vos jeux'; small.textContent = 'La donne part vingt secondes après la première mise.'; }
      else if (g.state === 'bets') { tick(); small.textContent = me?.ready ? 'Prêt. On attend les autres joueurs.' : 'Faites vos jeux.'; }
      else if (g.state === 'deal') { if (fresh(big, 'deal')) big.textContent = 'Rien ne va plus'; small.textContent = 'Les cartes sortent…'; }
      else {
        const net = me ? me.payout - me.stake : null;
        if (fresh(big, g.id, 'done', net)) big.textContent = net === null ? (g.winner === 'egalite' ? 'Égalité' : `${rules.spots[g.winner].name} gagne`) : me.stake ? signed(net) : me.bets.some(([k]) => k === g.winner) ? 'Gagné' : 'Perdu';
        small.textContent = me?.due ? 'La banque n’avait pas assez : gain plafonné.' : `${g.winner === 'egalite' ? 'Égalité' : `${rules.spots[g.winner].name} gagne`}. ${g.phrase}`;
        hud.dataset.kind = net > 0 ? 'win' : net < 0 ? 'lose' : net === null ? '' : 'even';
      }
      if (fresh(past, room.state.past)) past.replaceChildren(...room.state.past.map((w) => h('li', { class: w, title: rules.spots[w].name }, w === 'egalite' ? 'É' : rules.spots[w].name[0])));
      crew.hidden = !g || g.cancelled;
      if (!crew.hidden && fresh(crew, g.state, g.players)) {
        crew.replaceChildren(...g.players.map((p) => h('li', { class: over && p.stake ? (p.payout > p.stake ? 'out' : p.payout < p.stake ? 'dead' : null) : p.ready ? 'out' : null }, face(p),
          h('span', {}, p.id === user ? 'Toi' : p.name || 'Quelqu’un'), h('strong', {}, !p.stake ? 'pour le fun' : over ? signed(p.payout - p.stake) : fmt(p.stake)))));
      }
      chips(g, me);
      money.draw(room.state.me);
      casinoStats(stats, room.state.me.stats);
      panel();
    }
    // Un jeton par camp : le mien en entier, ceux des autres en petit à côté.
    function chips(g, me) {
      const shown = onMat(g);
      const mine = new Map(shown && me ? me.bets : []);
      const others = new Map();
      const soon = new Set();
      if (shown) for (const p of g.players) if (p !== me) for (const [k, n] of p.bets) others.set(k, (others.get(k) || 0) + n);
      if (g?.state === 'done' && (queue.length || sent.length)) { mine.clear(); others.clear(); }
      for (const [k, n] of [...sent, ...queue]) { mine.set(k, (mine.get(k) || 0) + n); soon.add(k); }
      const winner = shown && g.state === 'done' ? g.winner : null;
      for (const key of ORDER) {
        const { el: b, chips: box } = spots[key];
        b.disabled = g?.state === 'deal';
        b.classList.toggle('hit', winner === key);
        if (!fresh(box, mine.get(key), others.get(key), winner, soon.has(key))) continue;
        const lost = winner && winner !== key && winner !== 'egalite' ? 'lost' : '';
        box.replaceChildren(...[mine.has(key) ? token(mine.get(key), `${lost} ${soon.has(key) ? 'soon' : ''}`) : null, others.has(key) ? token(others.get(key), `other ${lost}`) : null].filter(Boolean));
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
      const cost = again ? sum(again) : 0;
      const waiting = queue.length || sent.length;
      const main = g?.state === 'deal' ? { text: 'Rien ne va plus', off: true }
        : waiting ? { text: 'Jetons posés…', off: true }
          : betting && me ? (me.ready ? { text: 'En attente des autres', off: true } : { text: me.stake ? `Distribuer · ${fmt(me.stake)}` : 'Distribuer', run: () => act({ action: 'lancer', id: g.id }) })
            : again ? { text: cost ? `Rejouer mes mises · ${fmt(cost)}` : 'Rejouer mes mises', off: cost > wallet.balance, run: () => act({ action: 'jouer', mises: again }) }
              : { text: 'Pose un jeton sur un camp', off: true };
      go.textContent = main.text;
      go.disabled = room.busy || Boolean(main.off);
      form.onsubmit = (e) => { e.preventDefault(); if (!go.disabled) main.run(); };
      moves.hidden = !(betting && me && !waiting);
      if (!moves.hidden && fresh(moves, g.id, room.busy)) moves.replaceChildren(h('button', { type: 'button', class: 'cs-move wide', disabled: room.busy, on: () => { window.sfx.play('coins'); act({ action: 'reprendre', id: g.id }); } }, 'Reprendre mes mises'));
    }

    draw();
    room.plan();
    if (jailed(room.state.me)) write(say, jailed(room.state.me), true);
    return { refresh: room.refresh, close() { room.close(); clearInterval(ticking); money.close(); } };
  };
})();
