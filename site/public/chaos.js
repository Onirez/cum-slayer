'use strict';
// Chaos : la table, la main et les choix (famille, échange). Le serveur (site/chaos.js) n'envoie que les cartes du joueur ; la page
// relit la table à intervalle court, car les autres jouent d'ici ou de Discord.
(() => {
  const { h, fmt, write, purse, broke, fresh, face, follow, betBox, casinoStats, fx } = window.casinoKit;
  // À L'Arène, les quatre couleurs et leurs cartes sont les siennes (comme src/chaos.js).
  const inArena = () => document.body.dataset.area === 'arene';
  const CASINO = { r: 'Rose', j: 'Or', b: 'Turquoise', v: 'Violet' };
  const FAMILIES = inArena() ? { r: 'Braise', j: 'Acier', b: 'Jade', v: 'Pourpre' } : CASINO;
  const SPECIALS = { gel: 'Gel', ret: 'Retour', gif: 'Gifle', joker: 'Joker', bombe: 'Bombe', troc: 'Troc' };
  const wild = (c) => c === 'joker' || c === 'bombe' || c === 'troc';
  const label = (c) => (wild(c) ? SPECIALS[c] : `${SPECIALS[c.slice(1)] || c.slice(1)} ${FAMILIES[c[0]]}`);
  const verso = () => cardSrc('dos');
  const cardSrc = (c) => (inArena() ? `/static/arene/${c}.svg` : `/static/chaos/${c}.svg?v=2`);
  const art = (c) => h('img', { class: 'cx-card', src: cardSrc(c), alt: c === 'dos' ? 'Carte cachée' : label(c), draggable: 'false' });

  window.openChaos = (el) => {
    const $ = (s) => el.querySelector(s);
    const user = el.dataset.user;
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const [go, setup, moves, say, stats] = ['go', 'setup', 'moves', 'say', 'stats'].map((n) => $(`[data-${n}]`));

    const info = h('p', { class: 'cx-info' });
    const clock = h('div', { class: 'cx-clock', 'aria-hidden': 'true' }, h('i'));
    const players = h('ul', { class: 'cx-seats' });
    // La pioche se clique : c'est piocher (ou encaisser).
    const deck = h('button', { type: 'button', class: 'cx-deck', on: () => send('piocher') }, art('dos'), h('span'));
    const discard = h('div', { class: 'cx-discard' });
    const colour = h('p', { class: 'cx-colour' });
    const pile = h('div', { class: 'cx-pile' }, deck, discard, colour);
    // La table : le tas au milieu, chacun à sa place autour (la sienne en bas).
    const felt = h('div', { class: 'cx-table' }, h('div', { class: 'cx-felt' }), pile, players);
    const said = h('p', { class: 'cx-said', 'aria-live': 'polite' });
    const cry = h('button', { type: 'button', class: 'cx-cry', hidden: true, on: () => send('crier') });
    const ask = h('div', { class: 'cx-ask', hidden: true });
    const mine = h('div', { class: 'cx-hand' });
    const stage = $('[data-stage]');
    stage.replaceChildren(info, clock, felt, said, cry, mine, ask);
    const quit = h('button', { type: 'button', class: 'cx-quit', hidden: true });
    say.after(quit);

    const room = follow(el, 'chaos', { draw, panel, took, pace: (g) => (!g ? 3000 : g.seats.some((p) => p.id === user) ? 500 : 1000) });
    const { act } = room;
    const money = purse(room.state.me, act);
    const bet = betBox(form, 'chaos', () => ({ min: 0, max: rules.maxBet, balance: room.state.me.balance }), () => { write(say, ''); panel(); });
    const game = () => room.state.game;
    const nameOf = (p) => (p.id === user ? 'Toi' : p.name || 'Quelqu’un');
    const me = (g) => g?.seats.find((p) => p.id === user) || null;
    let asked = null; // en attente d'un choix : joker, bombe, troc, chiffres identiques, ou 'quit' (confirmer l'abandon)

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
      // La donne vise des places : elle attend que la table soit redessinée (draw() suit took()), sinon la pioche est encore cachée.
      queueMicrotask(() => dealt(a, g));
      if (g.seats.length > a.seats.length) window.sfx.play('join');
      if (a.state === 'wait' && g.state === 'play') window.sfx.play('shuffle');
      if (a.state === 'play') {
        if (g.drop?.at(-1)?.n !== a.drop?.at(-1)?.n && g.top) {
          window.sfx.play('card');
          window.sfx.play('flip', { at: 0.45 }); // la carte se retourne en touchant le tas
          const sound = SPECIAL[wild(g.top) ? g.top : g.top.slice(1)];
          if (sound) window.sfx.play(sound, { at: 0.6, vol: sound === 'boom' ? 0.6 : 1 });
        }
        const drawn = (g.hand?.length || 0) - (a.hand?.length || 0);
        for (let i = 0; i < Math.min(drawn, 6); i++) window.sfx.play('card', { at: 0.1 + i * 0.09 });
        if (drawn <= 0 && g.seats.some((p) => p.id !== user && p.cards > (a.seats.find((q) => q.id === p.id)?.cards ?? p.cards))) window.sfx.play('card', { at: 0.2, vol: 0.5 });
      }
      if (g.shout && !a.shout) window.sfx.play('alert', { at: 0.3 });
      if (g.state === 'play' && me(g)?.turn && !me(a)?.turn) window.sfx.play('turn', { at: 0.35 });
      if (g.result && !a.result && me(g)) { const won = g.result.winner?.id === user; window.sfx.play(won ? 'jackpot' : g.result.winner ? 'lose' : 'push', { at: 0.4 }); fx.end(won ? 1 : -1, 0, { at: 0.4, lost: Boolean(g.result.winner) }); }
    }
    const count = (g, c) => (/\d$/.test(c) && g.drawn === null ? g.hand.filter((x) => x.slice(1) === c.slice(1)).length : 1);
    function playCard(card, all = null) {
      const g = game();
      if (wild(card) && !(card === 'troc' && g.hand.length === 1)) { asked = card; draw(); return; }
      if (all === null && count(g, card) > 1) { asked = card; draw(); return; } // chiffres identiques : une seule, ou toutes ?
      send('poser', { carte: card, ...(all ? { tous: true } : {}) });
    }

    // Les cartes des autres : des dos en éventail, et le compte.
    const backs = (n) => h('span', { class: 'cx-backs' }, ...Array.from({ length: Math.min(n, 8) }, (_, i) => h('i', { style: `--i:${i - (Math.min(n, 8) - 1) / 2}` })));
    // Places autour de la table, dans le sens du jeu en partant de la sienne ; en partie, on les écarte selon le nombre de joueurs.
    const PLACES = { 1: [0], 2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 5], 5: [0, 1, 2, 4, 5], 6: [0, 1, 2, 3, 4, 5] };
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    const seatNode = (id) => [...players.children].find((n) => n.dataset.id === id);
    const gap = (from, to) => { const [a, b] = [from.getBoundingClientRect(), to.getBoundingClientRect()]; return [a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2]; };
    // Jamais posées droites : chaque carte a son angle et son décalage, toujours les mêmes d'une relecture à l'autre.
    let seed = 0;
    const jitter = (n, k, span) => ((Math.imul(n * 31 + k + seed, 2654435761) >>> 8) % (2 * span + 1)) - span;
    const lie = (n) => { const r = jitter(n, 1, 48); return { r: r + (r < 0 ? -7 : 7), x: jitter(n, 2, 24), y: jitter(n, 3, 19) }; };
    // La carte part de la place de qui la pose, face cachée, et se retourne au moment de toucher le tas.
    function heapCard(d, delay) {
      const at = lie(d.n);
      const flip = h('span', { class: 'cx-flip' }, art(d.c), h('img', { class: 'cx-card back', src: verso(), alt: '', draggable: 'false' }));
      const node = h('div', { class: 'cx-heap', style: `translate:${at.x}px ${at.y}px;rotate:${at.r}deg;z-index:${d.n + 1}` }, flip);
      discard.append(node);
      const from = d.by && seatNode(d.by);
      if (delay === null || !from || calm.matches || !node.animate) return;
      const [x, y] = gap(from, discard);
      const time = { duration: 620, delay, fill: 'backwards' };
      node.animate([{ translate: `${x}px ${y}px`, rotate: `${at.r - 150}deg`, scale: 0.6 }, { offset: 0.8, scale: 1.18 }, { translate: `${at.x}px ${at.y}px`, rotate: `${at.r}deg`, scale: 1 }], { ...time, easing: 'cubic-bezier(.3,.7,.4,1)' });
      flip.animate([{ transform: 'rotateY(180deg)' }, { offset: 0.7, transform: 'rotateY(180deg)' }, { transform: 'rotateY(0deg)' }], time);
    }
    let shown = null; // { id, n } : la partie dont le tas est à l'écran, et sa dernière carte
    function heap(g) {
      const drop = g?.drop || [];
      const last = drop.length ? drop[drop.length - 1].n : -1;
      if (shown && shown.id === g?.id && shown.n === last) return;
      const known = shown && shown.id === g?.id ? shown.n : null;
      if (known === null) { discard.replaceChildren(); seed = [...String(g?.id || '')].reduce((s, c) => s + c.charCodeAt(0), 0); }
      shown = g && drop.length ? { id: g.id, n: last } : null;
      let k = 0;
      for (const d of drop) if (known === null || d.n > known) heapCard(d, known === null ? null : 140 * k++);
      while (discard.children.length > drop.length) discard.firstChild.remove();
      for (const n of discard.children) n.classList.toggle('top', n === discard.lastChild);
    }
    // Pioche et donne : des dos partent de la pioche vers la place qui les reçoit.
    function toSeat(node, count, start = 0) {
      if (!node || calm.matches) return;
      const [x, y] = gap(node, deck);
      for (let i = 0; i < Math.min(count, 7); i++) {
        const back = h('img', { class: 'cx-card cx-fly', src: verso(), alt: '' });
        deck.append(back);
        if (!back.animate) { back.remove(); return; }
        back.animate([{ translate: '0 0', rotate: '0deg', opacity: 1 }, { offset: 0.85, opacity: 1 }, { translate: `${x}px ${y}px`, rotate: `${jitter(i, 4, 40)}deg`, scale: 0.55, opacity: 0 }], { duration: 480, delay: start + i * 110, easing: 'ease-in-out', fill: 'backwards' }).finished.then(() => back.remove(), () => back.remove());
      }
    }
    function dealt(was, g) {
      if (!was || !g || was.id !== g.id || g.state !== 'play') return;
      g.seats.forEach((p, i) => {
        const before = was.state === 'wait' ? 0 : was.seats.find((q) => q.id === p.id)?.cards ?? p.cards;
        // Un Troc échange les mains : rien ne vient de la pioche.
        const swapped = (g.drop || []).some((d) => d.c === 'troc' && d.n > (was.drop?.at(-1)?.n ?? 0));
        // Les siennes vont dans sa main, celles des autres à leur place.
        if (p.cards > before && !swapped) toSeat(p.id === user ? mine : seatNode(p.id), p.cards - before, was.state === 'wait' ? i * 60 : 0);
      });
    }
    function table(g) {
      const playing = g?.state === 'play';
      stage.dataset.family = playing ? g.family : '';
      if (fresh(players, g?.seats, g?.state)) {
        const list = g?.seats || [];
        const mineAt = Math.max(0, list.findIndex((p) => p.id === user));
        const around = list.map((_, i) => list[(mineAt + i) % list.length]);
        const open = !g || g.state === 'wait'; // avant la partie, les places libres restent visibles
        const places = open ? PLACES[rules.seats] : PLACES[Math.min(6, around.length)] || [];
        players.replaceChildren(...places.map((at, i) => {
          const p = around[i];
          if (!p) return h('li', { class: 'cx-seat free', 'data-at': at }, h('span', {}, 'libre'));
          return h('li', { class: `cx-seat${p.turn ? ' turn' : ''}${p.cards === 1 && g.state === 'play' ? ' last' : ''}`, 'data-at': at, 'data-id': p.id }, face(p),
            h('span', { class: 'cx-who' }, h('b', {}, nameOf(p)), h('small', {}, g.state === 'wait' ? 'prêt' : `${p.cards} carte${p.cards > 1 ? 's' : ''}`)),
            playing && p.id !== user ? backs(p.cards) : null);
        }));
      }
      pile.hidden = !playing && !g?.result;
      heap(g);
      if (fresh(colour, g?.family, g?.pending, g?.dir, playing)) {
        colour.replaceChildren(...(playing ? [h('b', {}, FAMILIES[g.family]), h('span', {}, g.dir > 0 ? 'sens ↻' : 'sens ↺'), g.pending ? h('strong', {}, `+${g.pending}`) : null].filter(Boolean) : []));
      }
      let end = '';
      if (g?.result) end = g.result.winner ? `${g.result.winner.name || 'Quelqu’un'} gagne${g.result.pot ? ` ${fmt(g.result.pot)} ROY` : ''} !${g.result.no ? ` Replay n° ${g.result.no}.` : ''}` : 'Égalité, mises rendues.';
      const gain = g?.result?.reward?.rewards?.[user];
      if (gain) end += ` Tu touches +${fmt(gain)} ROY.`;
      said.classList.toggle('end', Boolean(end));
      said.textContent = !g ? 'Ouvre une table : tes potes s’assoient d’ici ou de Discord.' : end || g.said;
    }
    function handCards(g) {
      if (!fresh(mine, g?.hand, g?.can, g?.drawn, room.busy)) return;
      mine.classList.toggle('many', (g?.hand?.length || 0) > 9);
      mine.replaceChildren(...(g?.hand || []).map((c, i) => {
        const ok = g.can.includes(c);
        const n = ok ? count(g, c) : 1;
        return h('div', { class: `cx-slot${ok ? ' ok' : ''}${g.drawn === c ? ' drawn' : ''}`, style: `--i:${i - (g.hand.length - 1) / 2}` },
          h('button', { type: 'button', disabled: !ok || room.busy, 'aria-label': label(c), title: label(c), on: () => playCard(c) }, art(c)),
          n > 1 ? h('span', { class: 'cx-all', 'aria-hidden': 'true' }, `×${n}`) : null);
      }));
    }
    function choice(g) {
      if (asked && !(asked === 'quit' ? g?.state === 'play' && me(g) : g?.can.includes(asked))) asked = null;
      ask.hidden = !asked;
      if (!asked || !fresh(ask, asked, g.seats, g.hand)) return;
      const cancel = h('button', { type: 'button', class: 'cs-chip', on: () => { asked = null; draw(); } }, 'Annuler');
      const box = (title, kind, ...options) => ask.replaceChildren(h('div', { class: 'cx-box' }, h('b', {}, title), h('div', { class: kind }, ...options), cancel));
      const pick = (text, kind, run) => h('button', { type: 'button', class: `cs-move ${kind}`, on: run }, text);
      if (asked === 'quit') return box(g.stake ? `Abandonner ? Ta mise de ${fmt(g.stake)} ROY reste au pot.` : 'Abandonner la partie ?', 'cx-picks', pick('Oui, abandonner', 'red', () => send('quitter')));
      if (!wild(asked)) {
        const card = asked;
        return box(`Tu as ${count(g, card)} cartes « ${card.slice(1)} »`, 'cx-picks', pick(`Poser les ${count(g, card)}`, 'pink', () => send('poser', { carte: card, tous: true })), pick('Une seule', '', () => send('poser', { carte: card })));
      }
      const options = asked === 'troc'
        ? g.seats.filter((p) => p.id !== user).map((p) => h('button', { type: 'button', class: 'cx-foe', on: () => send('poser', { carte: 'troc', choix: p.id }) }, face(p), h('b', {}, nameOf(p)), h('small', {}, `${p.cards} carte${p.cards > 1 ? 's' : ''}`)))
        : Object.entries(FAMILIES).map(([f, name]) => h('button', { type: 'button', class: `cx-color ${f}`, on: ((card) => () => send('poser', { carte: card, choix: f }))(asked) }, h('b', {}, name), h('small', {}, `${g.hand.filter((c) => !wild(c) && c[0] === f).length} en main`)));
      box(asked === 'troc' ? 'Échanger ta main avec…' : `${label(asked)} : quelle couleur ?`, asked === 'troc' ? 'cx-foes' : 'cx-colors', ...options);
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
    let unlock = null;
    function panel() {
      if (room.closed) return;
      const g = game()?.state === 'done' ? null : game();
      const seat = me(g);
      const turn = Boolean(seat?.turn);
      setup.hidden = Boolean(g);
      // Sous la table : piocher ou passer à son tour, et le cri quand quelqu'un n'a plus qu'une carte.
      const extra = [];
      if (turn) extra.push(g.drawn !== null ? ['Garder et passer', 'passer'] : [g.pending ? `Encaisser +${g.pending}` : 'Piocher', 'piocher']);
      // Toujours là en partie : à chacun de voir quand quelqu'un n'a plus qu'une carte. Trop tôt : grisé 5 s.
      cry.hidden = !(seat && g.state === 'play');
      const locked = Math.max(0, (g?.locked || 0) - room.clock());
      cry.disabled = room.busy || locked > 0;
      cry.textContent = '⚡ Dernière !';
      clearTimeout(unlock);
      if (locked) unlock = setTimeout(panel, locked + 50);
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
      quit.onclick = seat ? () => { if (g.state !== 'play') { send('quitter'); return; } asked = 'quit'; draw(); } : null;
    }

    draw();
    room.plan();
    if (room.state.me.closed) write(say, room.state.me.closed, true);
    return { refresh: room.refresh, close() { room.close(); clearTimeout(unlock); clearInterval(ticking); money.close(); } };
  };
})();
