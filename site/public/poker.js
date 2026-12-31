'use strict';
// Poker : la table, les cartes et les relances. Le serveur (site/poker.js) n'envoie que les cartes du joueur ; la page relit la table à
// intervalle court, car les autres jouent d'ici ou de Discord.
(() => {
  const { h, fmt, signed, write, purse, broke, fresh, face, card, follow, betBox, casinoStats, fx } = window.casinoKit;
  const key = (c) => c.r + c.s;

  window.openPoker = (el) => {
    const $ = (s) => el.querySelector(s);
    const user = el.dataset.user;
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const [go, setup, moves, say, stats] = ['go', 'setup', 'moves', 'say', 'stats'].map((n) => $(`[data-${n}]`));

    // ---------- décor : six places autour de la table, la sienne en bas ----------
    const info = h('p', { class: 'pk-info' });
    const pot = h('div', { class: 'pk-pot' });
    const board = h('div', { class: 'pk-board', 'aria-label': 'Cartes communes' });
    const said = h('p', { class: 'pk-said', 'aria-live': 'polite' });
    const spots = Array.from({ length: rules.seats }, (_, i) => h('div', { class: 'pk-seat', 'data-at': i }));
    const bets = Array.from({ length: rules.seats }, (_, i) => h('div', { class: 'pk-bet', 'data-at': i }));
    const hand = h('p', { class: 'pk-hand' });
    $('[data-stage]').replaceChildren(info, h('div', { class: 'pk-table' }, h('div', { class: 'pk-felt' }), h('div', { class: 'pk-mid' }, pot, board, said), ...bets, ...spots), hand);
    // Relance : construite une fois, pour ne pas perdre le curseur sous le doigt quand la page relit la table.
    const slide = h('input', { type: 'range', 'aria-label': 'Montant de la relance' });
    const typed = h('input', { inputmode: 'numeric', maxlength: 9, 'aria-label': 'Montant de la relance' });
    const quick = h('div', { class: 'cs-chips pk-quick' });
    const raise = h('div', { class: 'pk-raise', hidden: true }, quick, h('div', { class: 'pk-to' }, slide, h('span', { class: 'cs-field' }, typed)));
    const quit = h('button', { type: 'button', class: 'pk-quit', hidden: true });
    moves.after(raise);
    say.after(quit);

    const room = follow(el, 'poker', { draw, panel, took, pace: (g) => (!g ? 3000 : seatOf(g) ? 500 : 1000) });
    const { act } = room;
    const money = purse(room.state.me, act);
    const cave = betBox(form, 'poker', () => ({ min: rules.minCave, max: rules.maxCave, balance: room.state.me.balance }), () => { write(say, ''); panel(); });
    const seatOf = (g) => g?.seats.find((p) => p?.id === user) || null;
    const nameOf = (p) => (p.id === user ? 'Toi' : p.name || 'Quelqu’un');
    const playing = (g) => g.state === 'play' || g.state === 'run';
    let to = 0; // relance choisie
    let asked = ''; // tour pour lequel elle a été proposée

    function took(was) {
      const [a, b] = [was.game, room.state.game];
      if (a && a.state !== 'done' && !b && seatOf(a)) write(say, 'Le bot a redémarré : table fermée, ton tapis est rendu.', true);
      const turn = (g) => g?.turn !== null && g?.seats[g.turn]?.id === user;
      if (turn(b) && !turn(a) && innerWidth <= 720) $('[data-stage]').scrollIntoView({ block: 'start' }); // table et boutons sur le même écran
      if (a && b) sounds(a, b);
    }

    // Sons : distribution, mises, couchés, parole, cartes du milieu, gagnant et son tour.
    function sounds(a, g) {
      const taken = (t) => t.seats.filter(Boolean).length;
      const laid = (t) => t.seats.reduce((s, p) => s + (p?.bet || 0), 0);
      const folded = (t) => t.seats.filter((p) => p?.folded).length;
      const fresh5 = (g.board?.length || 0) - (a.hands === g.hands ? a.board?.length || 0 : 0);
      if (taken(g) > taken(a)) window.sfx.play('join');
      if (g.hands > a.hands) window.sfx.play('shuffle');
      else if (folded(g) > folded(a)) window.sfx.play('fold');
      else if (laid(g) > laid(a) || g.pot > a.pot) window.sfx.play('chip');
      else if (a.state === 'play' && a.turn !== g.turn && g.said) window.sfx.play('knock');
      for (let i = 0; i < fresh5; i++) window.sfx.play('card', { at: 0.15 + i * 0.12 });
      if (a.state !== 'pause' && g.state === 'pause' && g.last) {
        const mine = g.last.rows.find((r) => r.id === user);
        if (mine?.won) { window.sfx.play('cash', { at: 0.6 }); fx.end(Math.max(1, mine.net), 0, { at: 0.6 }); }
        else if (mine && mine.net < 0 && g.last.showdown) { window.sfx.play('lose', { at: 0.6 }); fx.end(mine.net, 0, { at: 0.6 }); }
        else window.sfx.play('coins', { at: 0.6, vol: 0.6 });
      }
      if (g.turn !== null && g.seats[g.turn]?.id === user && !(a.turn !== null && a.seats[a.turn]?.id === user)) window.sfx.play('turn', { at: 0.3 });
    }

    // ---------- table ----------
    function seat(g, p, i, last) {
      const row = last?.rows.find((r) => r.id === p.id);
      const shown = p.cards || row?.cards;
      const mine = p.id === user;
      const best = new Set((row?.won && row.best) || []).size ? new Set(row.best.map(key)) : null;
      const cards = shown ? shown.map((c) => { const n = card(c); if (best && !best.has(key(c))) n.classList.add('dim'); return n; }) : p.playing && !p.folded ? [card(null), card(null)] : [];
      const state = row ? h('small', {}, row.name || (row.won ? 'gagne sans abattre' : 'couché'))
        : h('small', {}, p.folded ? 'couché' : p.leaving ? 's’en va' : !p.stack ? (p.playing ? 'tapis' : 'à sec') : fmt(p.stack));
      const badge = p.dealer ? 'D' : p.small ? 'PB' : p.big ? 'GB' : null;
      return [cards.length ? h('div', { class: `pk-cards${mine || shown ? ' open' : ''}` }, ...cards) : null,
        h('div', { class: 'pk-pod' }, h('span', { class: 'pk-ring' }, face(p)), h('span', { class: 'pk-who' }, h('b', {}, h('span', {}, nameOf(p)), row && row.net ? h('em', { class: row.net > 0 ? 'up' : 'down' }, signed(row.net)) : null), state), badge ? h('i', { class: 'pk-badge', title: { D: 'Bouton', PB: 'Petite blinde', GB: 'Grosse blinde' }[badge] }, badge) : null)];
    }
    function table(g) {
      const mine = g?.seats.findIndex((p) => p?.id === user) ?? -1;
      const last = g && !playing(g) ? g.last : null;
      for (let at = 0; at < rules.seats; at++) {
        const i = (at + Math.max(0, mine)) % rules.seats;
        const p = g?.seats[i] || null;
        const box = spots[at];
        box.classList.toggle('empty', !p);
        box.classList.toggle('own', p?.id === user);
        box.classList.toggle('turn', Boolean(p && g.turn === i));
        box.classList.toggle('out', Boolean(p?.folded));
        box.classList.toggle('told', Boolean(p && last?.rows.some((r) => r.id === p.id)));
        box.classList.toggle('won', Boolean(p && last?.rows.some((r) => r.id === p.id && r.won)));
        if (fresh(box, p, last && p && last.rows.find((r) => r.id === p.id), i)) box.replaceChildren(...(p ? seat(g, p, i, last).filter(Boolean) : [h('span', { class: 'pk-free' }, 'Libre')]));
        if (fresh(bets[at], p?.bet || 0)) bets[at].replaceChildren(...(p?.bet ? [chip(p.bet)] : []));
      }
      const cards = g?.board || [];
      const winner = last?.rows.find((r) => r.won && r.best);
      const best = winner ? new Set(winner.best.map(key)) : null;
      if (fresh(board, g?.hands || 0, cards, winner?.best)) {
        const had = board.dataset.hand === String(g?.hands) ? Number(board.dataset.n) : 0;
        board.replaceChildren(...Array.from({ length: 5 }, (_, i) => {
          if (!cards[i]) return h('span', { class: 'pk-slot' });
          const n = card(cards[i]);
          if (i >= had) { n.classList.add('flip'); n.style.animationDelay = `${(i - had) * 0.12}s`; }
          if (best && !best.has(key(cards[i]))) n.classList.add('dim');
          return n;
        }));
        Object.assign(board.dataset, { hand: g?.hands || 0, n: cards.length });
      }
      const amount = !g ? 0 : playing(g) ? g.pot : last?.pot || 0;
      if (fresh(pot, amount)) pot.replaceChildren(...(amount ? ['Pot ', chip(amount)] : []));
    }
    function chip(n) {
      const icon = h('i', { class: 'ro-token' });
      icon.style.setProperty('--x', [1, 100, 500, 1000, 5000].filter((v) => n >= v).length);
      return h('span', { class: 'pk-chip' }, icon, fmt(n));
    }

    const until = (g) => Math.max(0, Math.ceil((g.deadline - room.clock()) / 1000));
    function tick() {
      const g = room.state.game;
      for (const [at, box] of spots.entries()) {
        const mine = g?.seats.findIndex((p) => p?.id === user) ?? -1;
        if (g?.turn === (at + Math.max(0, mine)) % rules.seats && g.turn !== null) box.style.setProperty('--left', Math.max(0, Math.min(1, (g.deadline - room.clock()) / rules.turn)));
      }
      const text = !g || g.state === 'done' ? '' : g.state === 'wait' ? 'Il manque un joueur' : g.state === 'pause' ? `${g.hands ? 'Prochaine main' : 'Première main'} dans ${until(g)} s`
        : g.state === 'run' ? 'Tout le monde est à tapis' : g.seats[g.turn].id === user ? `À toi de jouer · ${until(g)} s` : `Au tour de ${nameOf(g.seats[g.turn])} · ${until(g)} s`;
      if (fresh(info, text, g?.hands, g?.cave)) info.replaceChildren(h('b', {}, text || 'La table est libre'), g && g.state !== 'done' ? h('span', {}, `${g.hands ? `Main ${g.hands} · ` : ''}blindes ${fmt(g.small)}/${fmt(g.big)}`) : h('span', {}, 'De deux à six joueurs'));
    }
    const ticking = setInterval(tick, 200);

    function draw() {
      const g = room.state.game?.state === 'done' ? null : room.state.game;
      const me = seatOf(g);
      el.dataset.phase = g ? g.state : 'idle';
      el.dataset.seated = me ? 'oui' : 'non';
      table(g);
      const line = !g ? 'Ouvre une table : tes potes s’assoient d’ici ou de Discord.' : g.said ? `${g.said.id === user ? 'Toi : ' : `${g.said.name || 'Quelqu’un'} `}${g.said.text}` : g.last && !playing(g) && !g.last.showdown ? 'Tout le monde s’est couché.' : '';
      said.textContent = line;
      hand.textContent = g?.hand ? `Tu as : ${g.hand}` : '';
      money.draw(room.state.me);
      casinoStats(stats, room.state.me.stats);
      tick();
      panel();
    }

    // ---------- actions ----------
    function setTo(n, from) {
      const m = room.state.game?.moves?.raise;
      if (!m) return;
      to = n;
      if (from !== slide) slide.value = String(n);
      if (from !== typed) typed.value = String(n);
      panel();
    }
    // Au curseur, par petites blindes ; tout à droite, le tapis.
    slide.addEventListener('input', () => {
      const [n, { min, max }] = [Number(slide.value), room.state.game?.moves?.raise || {}];
      setTo(n >= max ? max : Math.max(min, Math.round(n / room.state.game.small) * room.state.game.small), slide);
    });
    typed.addEventListener('input', () => setTo(Number(typed.value.replace(/\D/g, '')) || 0, typed));

    function panel() {
      if (room.closed) return;
      const g = room.state.game?.state === 'done' ? null : room.state.game;
      const me = seatOf(g);
      const m = g?.moves || null;
      const play = (action, more) => () => act({ action, id: g.id, ...more });
      const dry = Boolean(me && !me.stack && !me.playing);
      setup.hidden = Boolean(g);
      go.hidden = Boolean(me && !dry && !m?.raise);
      raise.hidden = !m?.raise;
      moves.hidden = !m;
      if (m && fresh(moves, m.call, me.stack, room.busy, g.hands, g.board.length)) {
        moves.replaceChildren(
          h('button', { type: 'button', class: 'cs-move', disabled: room.busy || !m.call, on: play('coucher') }, 'Se coucher'),
          h('button', { type: 'button', class: 'cs-move pink', disabled: room.busy, on: play('suivre') }, m.call ? (m.call >= me.stack ? 'Tapis' : 'Suivre') : 'Parole', m.call ? h('small', {}, fmt(m.call)) : null),
        );
      }
      let main;
      if (m?.raise) {
        const { min, max } = m.raise;
        const turn = [g.id, g.hands, g.board.length, m.toMatch].join();
        if (asked !== turn) {
          asked = turn;
          Object.assign(slide, { min, max });
          const after = m.toMatch + g.pot + m.call; // relance du pot : suivre, puis remettre autant
          const clamp = (n) => Math.max(min, Math.min(max, Math.floor(n)));
          quick.replaceChildren(...[['Min', min], ['½ pot', clamp(m.toMatch + (g.pot + m.call) / 2)], ['Pot', clamp(after)], ['Tapis', max]].map(([t, n]) => h('button', { type: 'button', class: 'cs-chip', on: () => setTo(n) }, t)));
          setTo(min);
          return;
        }
        const ok = Number.isInteger(to) && to >= min && to <= max;
        main = { text: !ok ? `Entre ${fmt(min)} et ${fmt(max)}` : to === max ? `Tapis · ${fmt(to)}` : `${m.toMatch ? 'Relancer à' : 'Miser'} ${fmt(to)}`, off: !ok, run: play('relancer', { montant: to }) };
      } else if (!g) {
        const n = cave();
        main = { text: n === null ? `Cave entre ${fmt(rules.minCave)} et ${fmt(rules.maxCave)}` : n > room.state.me.balance ? broke(room.state.me) : `Ouvrir une table · ${fmt(n)}`, off: n === null || n > room.state.me.balance, run: () => { window.sfx.play('chip'); act({ action: 'jouer', mise: String(n) }); } };
      } else {
        const full = !me && !g.seats.includes(null);
        main = { text: full ? 'La table est complète' : g.cave > room.state.me.balance ? `Il te faut ${fmt(g.cave)}` : `${dry ? 'Reprendre une cave' : 'S’asseoir'} · ${fmt(g.cave)}`, off: full || g.cave > room.state.me.balance, run: () => { window.sfx.play('chip'); act({ action: 'jouer' }); } };
      }
      go.textContent = main.text;
      go.classList.toggle('raise', Boolean(m?.raise));
      go.disabled = room.busy || Boolean(main.off);
      form.onsubmit = (e) => { e.preventDefault(); if (!go.hidden && !go.disabled) main.run(); };
      quit.hidden = !me || me.leaving;
      quit.disabled = room.busy;
      if (me) quit.textContent = me.stack ? `Quitter la table avec ${fmt(me.stack)}` : 'Quitter la table';
      quit.onclick = me ? play('quitter') : null;
    }

    draw();
    room.plan();
    if (room.state.me.closed) write(say, room.state.me.closed, true);
    return { refresh: room.refresh, close() { room.close(); clearInterval(ticking); money.close(); } };
  };
})();
