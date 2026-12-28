'use strict';
// Chaos : la table, la main et les choix (famille, échange). Le serveur (site/chaos.js) n'envoie que les cartes du joueur ; la page
// relit la table à intervalle court, car les autres jouent d'ici ou de Discord.
(() => {
  const { h, fmt, write, purse, broke, fresh, face, follow, betBox, casinoStats } = window.casinoKit;
  const FAMILIES = { r: 'Rose', j: 'Or', b: 'Turquoise', v: 'Violet' };
  const SPECIALS = { gel: 'Gel', ret: 'Retour', gif: 'Gifle', joker: 'Joker', bombe: 'Bombe', troc: 'Troc' };
  const wild = (c) => c === 'joker' || c === 'bombe' || c === 'troc';
  const label = (c) => (wild(c) ? SPECIALS[c] : `${SPECIALS[c.slice(1)] || c.slice(1)} ${FAMILIES[c[0]]}`);
  const art = (c) => h('img', { class: 'cx-card', src: `/static/chaos/${c}.svg?v=2`, alt: c === 'dos' ? 'Carte cachée' : label(c), draggable: 'false' });

  window.openChaos = (el) => {
    const $ = (s) => el.querySelector(s);
    const user = el.dataset.user;
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const [go, setup, moves, say, stats] = ['go', 'setup', 'moves', 'say', 'stats'].map((n) => $(`[data-${n}]`));

    const info = h('p', { class: 'cx-info' });
    const clock = h('div', { class: 'cx-clock', 'aria-hidden': 'true' }, h('i'));
    const players = h('ul', { class: 'cx-players' });
    // La pioche se clique : c'est piocher (ou encaisser).
    const deck = h('button', { type: 'button', class: 'cx-deck', on: () => send('piocher') }, art('dos'), h('span'));
    const discard = h('div', { class: 'cx-discard' });
    const colour = h('p', { class: 'cx-colour' });
    const pile = h('div', { class: 'cx-pile' }, deck, discard, colour);
    const said = h('p', { class: 'cx-said', 'aria-live': 'polite' });
    const cry = h('button', { type: 'button', class: 'cx-cry', hidden: true, on: () => send('crier') });
    const ask = h('div', { class: 'cx-ask', hidden: true });
    const mine = h('div', { class: 'cx-hand' });
    const stage = $('[data-stage]');
    stage.replaceChildren(info, clock, players, pile, said, cry, mine, ask);
    const quit = h('button', { type: 'button', class: 'cx-quit', hidden: true });
    say.after(quit);

    const room = follow(el, 'chaos', { draw, panel, took, pace: (g) => (!g ? 3000 : g.seats.some((p) => p.id === user) ? 900 : 1500) });
    const { act } = room;
    const money = purse(room.state.me, act);
    const bet = betBox(form, 'chaos', () => ({ min: 0, max: rules.maxBet, balance: room.state.me.balance }), () => { write(say, ''); panel(); });
    const game = () => room.state.game;
    const nameOf = (p) => (p.id === user ? 'Toi' : p.name || 'Quelqu’un');
    const me = (g) => g?.seats.find((p) => p.id === user) || null;
    let asked = null; // joker, bombe ou troc en attente d'un choix

    const send = (action, more = {}) => {
      asked = null;
      window.sfx.play(action === 'poser' ? 'card' : action === 'crier' ? 'cry' : 'tap');
      return act({ action, id: game().id, ...more });
    };
    // Sons : la carte posée (chaque spéciale a le sien), la pioche, le cri, son tour et la fin.
    const SPECIAL = { gel: 'freeze', ret: 'swap', gif: 'slap', bombe: 'boom', joker: 'magic', troc: 'swap' };
    function took(was) {
      const [a, g] = [was.game, room.state.game];
      if (!a || !g) return;
      if (g.seats.length > a.seats.length) window.sfx.play('join');
      if (a.state === 'wait' && g.state === 'play') window.sfx.play('shuffle');
      if (a.state === 'play') {
        if (JSON.stringify([a.top, a.under]) !== JSON.stringify([g.top, g.under]) && g.top) {
          window.sfx.play('flip');
          const sound = SPECIAL[wild(g.top) ? g.top : g.top.slice(1)];
          if (sound) window.sfx.play(sound, { at: 0.1, vol: sound === 'boom' ? 0.6 : 1 });
        }
        const drawn = (g.hand?.length || 0) - (a.hand?.length || 0);
        for (let i = 0; i < Math.min(drawn, 6); i++) window.sfx.play('card', { at: 0.1 + i * 0.09 });
        if (drawn <= 0 && g.seats.some((p) => p.id !== user && p.cards > (a.seats.find((q) => q.id === p.id)?.cards ?? p.cards))) window.sfx.play('card', { at: 0.2, vol: 0.5 });
      }
      if (g.shout && !a.shout) window.sfx.play('alert', { at: 0.3 });
      if (g.state === 'play' && me(g)?.turn && !me(a)?.turn) window.sfx.play('turn', { at: 0.35 });
      if (g.result && !a.result && me(g)) window.sfx.play(g.result.winner?.id === user ? 'jackpot' : g.result.winner ? 'lose' : 'push', { at: 0.4 });
    }
    function playCard(card, all = false) {
      const g = game();
      if (wild(card) && !(card === 'troc' && g.hand.length === 1)) { asked = card; draw(); return; }
      send('poser', { carte: card, ...(all ? { tous: true } : {}) });
    }

    // Les cartes des autres : des dos en éventail, et le compte.
    const backs = (n) => h('span', { class: 'cx-backs' }, ...Array.from({ length: Math.min(n, 8) }, (_, i) => h('i', { style: `--i:${i - (Math.min(n, 8) - 1) / 2}` })));
    function table(g) {
      const playing = g?.state === 'play';
      stage.dataset.family = playing ? g.family : '';
      if (fresh(players, g?.seats, g?.state)) {
        players.replaceChildren(...(g?.seats || []).map((p) => h('li', { class: `${p.turn ? 'turn' : ''}${p.cards === 1 && g.state === 'play' ? ' last' : ''}` }, face(p),
          h('span', { class: 'cx-who' }, h('b', {}, nameOf(p)), h('small', {}, g.state === 'wait' ? 'prêt' : `${p.cards} carte${p.cards > 1 ? 's' : ''}`)),
          playing && p.id !== user ? backs(p.cards) : null)));
      }
      pile.hidden = !playing && !g?.result;
      if (fresh(discard, g?.top, g?.under)) {
        discard.replaceChildren(...[...(g?.under || []), ...(g?.top ? [g.top] : [])].map(art));
      }
      if (fresh(colour, g?.family, g?.pending, g?.dir, playing)) {
        colour.replaceChildren(...(playing ? [h('b', {}, FAMILIES[g.family]), h('span', {}, g.dir > 0 ? 'sens ↻' : 'sens ↺'), g.pending ? h('strong', {}, `+${g.pending}`) : null].filter(Boolean) : []));
      }
      let end = '';
      if (g?.result) end = g.result.winner ? `${nameOf(g.result.winner)} gagne${g.result.pot ? ` ${fmt(g.result.pot)} ROY` : ''} !${g.result.no ? ` Replay n° ${g.result.no}.` : ''}` : 'Égalité, mises rendues.';
      said.classList.toggle('end', Boolean(end));
      said.textContent = !g ? 'Ouvre une table : tes potes s’assoient d’ici ou de Discord.' : end || g.said;
    }
    function handCards(g) {
      if (!fresh(mine, g?.hand, g?.can, g?.drawn, room.busy)) return;
      const count = (c) => (/\d$/.test(c) ? g.hand.filter((x) => x.slice(1) === c.slice(1)).length : 1);
      mine.classList.toggle('many', (g?.hand?.length || 0) > 9);
      mine.replaceChildren(...(g?.hand || []).map((c, i) => {
        const ok = g.can.includes(c);
        const n = ok && g.drawn === null ? count(c) : 1;
        return h('div', { class: `cx-slot${ok ? ' ok' : ''}${g.drawn === c ? ' drawn' : ''}`, style: `--i:${i - (g.hand.length - 1) / 2}` },
          h('button', { type: 'button', disabled: !ok || room.busy, 'aria-label': label(c), title: label(c), on: () => playCard(c) }, art(c)),
          n > 1 ? h('button', { type: 'button', class: 'cx-all', disabled: room.busy, 'aria-label': `Poser tous les ${c.slice(1)}`, on: () => playCard(c, true) }, `×${n}`) : null);
      }));
    }
    function choice(g) {
      if (asked && !g?.can.includes(asked)) asked = null;
      ask.hidden = !asked;
      if (!asked || !fresh(ask, asked, g.seats, g.hand)) return;
      const cancel = h('button', { type: 'button', class: 'cs-chip', on: () => { asked = null; draw(); } }, 'Annuler');
      const options = asked === 'troc'
        ? g.seats.filter((p) => p.id !== user).map((p) => h('button', { type: 'button', class: 'cx-foe', on: () => send('poser', { carte: 'troc', choix: p.id }) }, face(p), h('b', {}, nameOf(p)), h('small', {}, `${p.cards} carte${p.cards > 1 ? 's' : ''}`)))
        : Object.entries(FAMILIES).map(([f, name]) => h('button', { type: 'button', class: `cx-color ${f}`, on: ((card) => () => send('poser', { carte: card, choix: f }))(asked) }, h('b', {}, name), h('small', {}, `${g.hand.filter((c) => !wild(c) && c[0] === f).length} en main`)));
      ask.replaceChildren(h('div', { class: 'cx-box' }, h('b', {}, asked === 'troc' ? 'Échanger ta main avec…' : `${label(asked)} : quelle couleur ?`), h('div', { class: asked === 'troc' ? 'cx-foes' : 'cx-colors' }, ...options), cancel));
    }

    const until = (g) => Math.max(0, Math.ceil((g.deadline - room.clock()) / 1000));
    function tick() {
      const g = game();
      const turn = g?.seats.find((p) => p.turn);
      const text = !g || g.state === 'done' ? '' : g.state === 'wait' ? (g.seats.length < 2 ? 'Il manque un joueur' : `Départ dans ${until(g)} s`) : turn.id === user ? `À toi de jouer · ${until(g)} s` : `Au tour de ${nameOf(turn)} · ${until(g)} s`;
      // La barre du tour se vide.
      const span = g?.state === 'play' ? rules.turn : 0;
      clock.hidden = !span;
      if (span) clock.firstChild.style.width = `${Math.min(100, Math.max(0, ((g.deadline - room.clock()) / span) * 100))}%`;
      clock.classList.toggle('mine', Boolean(turn && turn.id === user));
      if (fresh(info, text, g?.pot, g?.stake)) info.replaceChildren(h('b', {}, text || 'La table est libre'), h('span', {}, g && g.state !== 'done' ? (g.stake ? `Pot ${fmt(g.pot)} ROY` : 'Pour le fun') : `De deux à ${rules.seats} joueurs`));
    }
    const ticking = setInterval(tick, 250);

    function draw() {
      const g = game();
      el.dataset.phase = g ? g.state : 'idle';
      table(g);
      handCards(g);
      choice(g);
      money.draw(room.state.me);
      casinoStats(stats, room.state.me.stats);
      tick();
      panel();
    }
    function panel() {
      if (room.closed) return;
      const g = game()?.state === 'done' ? null : game();
      const seat = me(g);
      const turn = Boolean(seat?.turn);
      setup.hidden = Boolean(g);
      // Sous la table : piocher ou passer à son tour, et le cri quand quelqu'un n'a plus qu'une carte.
      const extra = [];
      if (turn) extra.push(g.drawn !== null ? ['Garder et passer', 'passer'] : [g.pending ? `Encaisser +${g.pending}` : 'Piocher', 'piocher']);
      cry.hidden = !(seat && g.shout);
      cry.disabled = room.busy;
      if (!cry.hidden) cry.textContent = g.shout.id === user ? '⚡ Dernière !' : `⚡ Contrer ${nameOf(g.shout)}`;
      deck.disabled = !turn || g.drawn !== null || room.busy;
      deck.classList.toggle('go', !deck.disabled);
      const take = g?.pending ? `+${g.pending}` : turn && g.drawn === null ? 'Piocher' : '';
      deck.lastChild.textContent = take;
      deck.setAttribute('aria-label', g?.pending ? `Encaisser ${g.pending} cartes` : 'Piocher');
      moves.hidden = !extra.length;
      if (fresh(moves, extra, room.busy)) moves.replaceChildren(...extra.map(([text, action]) => h('button', { type: 'button', class: 'cs-move wide', disabled: room.busy, on: () => send(action) }, text)));
      let main = null;
      if (!g) {
        const n = bet();
        main = { text: n === null ? `Mise de ${rules.minBet} à ${fmt(rules.maxBet)}, ou 0` : n > room.state.me.balance ? broke(room.state.me) : `Ouvrir une table · ${n ? fmt(n) : 'fun'}`, off: n === null || n > room.state.me.balance, run: () => { window.sfx.play('chip'); act({ action: 'jouer', mise: String(n) }); } };
      } else if (!seat) {
        const no = g.state !== 'wait' ? 'Partie en cours' : g.seats.length >= rules.seats ? 'La table est complète' : g.stake > room.state.me.balance ? `Il te faut ${fmt(g.stake)}` : '';
        main = { text: no || `Rejoindre · ${g.stake ? fmt(g.stake) : 'fun'}`, off: Boolean(no), run: () => act({ action: 'jouer' }) };
      } else if (g.state === 'wait') {
        main = g.host === user ? { text: g.seats.length < 2 ? 'En attente d’un joueur' : 'Lancer la partie', off: g.seats.length < 2, run: () => send('lancer') } : { text: 'En attente du départ', off: true };
      }
      go.hidden = !main;
      if (main) { go.textContent = main.text; go.disabled = room.busy || Boolean(main.off); }
      form.onsubmit = (e) => { e.preventDefault(); if (main && !go.disabled) main.run(); };
      quit.hidden = !seat;
      quit.disabled = room.busy;
      quit.textContent = g?.state === 'play' ? 'Abandonner (la mise reste au pot)' : 'Quitter la table';
      quit.onclick = seat ? () => send('quitter') : null;
    }

    draw();
    room.plan();
    if (room.state.me.closed) write(say, room.state.me.closed, true);
    return { refresh: room.refresh, close() { room.close(); clearInterval(ticking); money.close(); } };
  };
})();
