'use strict';
// Page Casino : dessine les parties et envoie les intentions du joueur à /casino/api. Aucune règle ici, le serveur décide de tout
// et n'envoie jamais ce qui est caché. site.js appelle initializeCasino à chaque page affichée. Échecs, puissance 4 et pierre-feuille-ciseaux : duels.js,
// et casse : casse.js, qui reprennent les outils communs (casinoKit).
(() => {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const fmt = (n) => Number(n).toLocaleString('fr-FR');
  const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '±0');
  const times = (m) => `×${Number(m).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const store = {
    get(k) { try { return localStorage.getItem(`casino:${k}`); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(`casino:${k}`, v); } catch { /* navigation privée */ } },
  };
  // Petit constructeur d'éléments : le texte passe toujours par textContent.
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k === 'on') el.addEventListener('click', v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...children.filter((c) => c != null));
    return el;
  }
  const img = (src, cls) => h('img', { src: `/static/${src}`, alt: '', class: cls });
  // Une partie à plusieurs est relue sans arrêt : on ne refait un bloc que s'il change, sinon un clic en cours serait perdu.
  const shown = new WeakMap();
  const fresh = (node, ...key) => { const k = JSON.stringify(key); if (shown.get(node) === k) return false; shown.set(node, k); return true; };
  const face = (p, cls = '') => (p?.ai ? h('span', { class: `du-face ${cls}` }, img('avatar.jpg')) : p?.avatar ? h('span', { class: `du-face ${cls}` }, h('img', { src: p.avatar, alt: '' }))
    : h('span', { class: `du-face ini ${cls}` }, p?.name ? Array.from(p.name)[0].toUpperCase() : '?'));
  // Mise saisie : « 1 000 », « 2k », « max » ; null si elle est illisible.
  function readBet(text, max) {
    const t = text.toLowerCase().replace(/[\s\u00a0\u202f]/g, '');
    if (/^(max|tout|tapis)$/.test(t)) return max;
    const k = /^(\d{1,6}(?:[.,]\d{1,3})?)k$/.exec(t);
    return k ? Math.round(Number(k[1].replace(',', '.')) * 1000) : /^\d{1,9}$/.test(t) ? Number(t) : null;
  }

  let app = null;
  window.initializeCasino = (root) => {
    app?.close();
    app = null;
    const el = root.querySelector('.casino');
    // Sur téléphone les onglets défilent : celui du jeu ouvert reste en vue.
    const tab = el?.querySelector('.cs-tabs [aria-current]');
    if (tab) tab.parentNode.scrollLeft = tab.offsetLeft - (tab.parentNode.clientWidth - tab.offsetWidth) / 2;
    if (el) app = 'duel' in el.dataset ? window.openDuel(el) : 'casse' in el.dataset ? window.openCasse(el) : el.dataset.jeu ? open(el) : home(el);
  };

  async function ask(jeu, body) {
    const res = await fetch('/casino/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jeu, ...body }) });
    if (!res.headers.get('content-type')?.includes('json')) { location.reload(); return null; } // session expirée
    return res.json();
  }
  function write(say, text, bad = false) {
    say.textContent = text;
    say.classList.toggle('bad', bad);
  }
  const LOST = 'Connexion perdue, réessaie.';
  const jailed = (me) => (me.jail && me.jail > Date.now() ? `En prison jusqu’à ${new Date(me.jail).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} après un casse raté : seulement pour le fun, avec une mise de 0.` : '');

  // Porte-monnaie en tête de page : solde animé, banque, quotidien et prêt.
  function purse(el, me, act) {
    const $ = (s) => el.querySelector(s);
    const balance = $('[data-balance]');
    const claim = $('[data-claim]');
    const loan = $('[data-loan]');
    let shown = me.balance;
    let rolling = 0;
    function roll(to) {
      if (to === shown) return;
      const from = shown;
      shown = to;
      cancelAnimationFrame(rolling);
      balance.classList.remove('up', 'down');
      if (calm.matches) { balance.textContent = fmt(to); return; }
      balance.classList.add(to > from ? 'up' : 'down');
      const start = performance.now();
      const step = (t) => {
        const k = Math.min(1, Math.max(0, (t - start) / 520));
        balance.textContent = fmt(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
        if (k < 1) rolling = requestAnimationFrame(step); else balance.classList.remove('up', 'down');
      };
      rolling = requestAnimationFrame(step);
    }
    claim.addEventListener('click', () => act({ action: 'quotidien' }));
    loan.addEventListener('click', () => act({ action: 'pret' }));
    return {
      draw(now) {
        roll(now.balance);
        $('[data-bank]').textContent = `banque ${fmt(now.bank)}`;
        claim.hidden = !now.daily;
        claim.textContent = `Prendre mon quotidien +${fmt(now.daily)}`;
        loan.hidden = !now.loan;
        loan.textContent = `Emprunter ${fmt(now.loan)}`;
        loan.title = `La banque reprendra ${fmt(now.loanDue)} sur ton prochain quotidien`;
      },
      close() { cancelAnimationFrame(rolling); },
    };
  }

  window.casinoKit = { h, img, fmt, signed, store, calm, ask, write, purse, jailed, fresh, face, readBet, LOST };

  // Accueil : seul le porte-monnaie est vivant. Quotidien et prêt ne dépendent d'aucun jeu, mais une demande en nomme toujours un.
  function home(el) {
    const { me } = JSON.parse(el.dataset.state);
    const say = el.querySelector('[data-say]');
    let closed = false;
    let busy = false;
    const money = purse(el, me, async (body) => {
      if (busy) return;
      busy = true;
      try {
        const r = await ask('blackjack', body);
        if (r && !closed) { money.draw(r.me); write(say, r.error || r.note || '', !r.ok); }
      } catch { write(say, LOST, true); } finally { busy = false; }
    });
    money.draw(me);
    write(say, jailed(me), true);
    return { close() { closed = true; money.close(); } };
  }

  function open(el) {
    const $ = (s) => el.querySelector(s);
    const jeu = el.dataset.jeu;
    const user = el.dataset.user;
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const go = $('[data-go]');
    const moves = $('[data-moves]');
    const say = $('[data-say]');
    let state = JSON.parse(el.dataset.state);
    let closed = false;
    let busy = false;
    let restUntil = 0; // juste après une fin de partie : un double clic sur « Encaisser » ne relance pas une partie
    let poll = null;

    const ctx = {
      stage: $('[data-stage]'), user, rules, form, act, refresh: panel,
      game: () => state.game,
      crashCash,
      now: () => state.now,
      take(next) { state = { ...state, ...next }; },
      rest(ms) { restUntil = performance.now() + ms; },
      async reload() { const r = await send({ action: 'etat' }).catch(() => null); if (r) apply(r); },
    };
    const game = GAMES[jeu](ctx);

    // ---------- serveur ----------
    const send = (body) => ask(jeu, body);
    async function act(body) {
      if (busy) return;
      busy = true;
      panel();
      try {
        const r = await send(body);
        if (r) apply(r);
      } catch {
        tell(LOST, true);
      } finally {
        busy = false;
        if (!closed) panel();
      }
    }
    // Encaisser au crash n'attend personne : le clic part tout de suite, avec le multiplicateur affiché.
    async function crashCash(vu) {
      try { const r = await send({ action: 'encaisser', id: state.game.id, vu }); if (r) apply(r); } catch { tell(LOST, true); }
    }
    function apply(r) {
      if (closed) return;
      const before = state.game;
      const { ok, error, note, ...next } = r;
      if (next.now < state.now) { next.game = state.game; next.now = state.now; } // réponse doublée par le flux du crash
      state = { ...state, ...next };
      if (before && before.state !== 'done' && !state.game) tell('Le bot a redémarré : partie annulée, ta mise est rendue.', true);
      else tell(error || note || '', !ok);
      if (state.game?.state === 'done' && before?.state !== 'done') ctx.rest(700);
      draw();
    }
    const tell = (text, bad) => write(say, text, bad);
    const money = purse(el, state.me, act);

    function wallet() {
      const { me } = state;
      money.draw(me);
      const s = me.stats;
      const cells = s ? [['Parties', fmt(s.games)], ['Bilan', signed(s.net), s.net], ['Plus gros gain', s.best ? `+${fmt(s.best)}` : '—'], ...(jeu === 'blackjack' ? [] : [['Meilleur ×', s.mult ? times(s.mult) : '—']])]
        : [['Tes parties', 'Aucune pour l’instant']];
      $('[data-stats]').replaceChildren(...cells.map(([k, v, n]) => h('div', {}, h('dt', {}, k), h('dd', { class: n > 0 ? 'up' : n < 0 ? 'down' : null }, v))));
    }

    // ---------- mise et bouton principal ----------
    const bet = form.elements.namedItem('mise');
    const parse = () => readBet(bet.value, Math.min(state.me.balance, rules.maxBet));
    const setBet = (n) => { bet.value = String(Math.max(0, Math.min(rules.maxBet, Math.floor(n)))); store.set('mise', bet.value); tell(''); panel(); };
    const live = () => Boolean(state.game && state.game.state !== 'done');

    // Le jeu dit ce que fait le bouton : { text, run, off } ; sans rien, il lance une partie.
    function panel() {
      if (closed) return;
      const locked = game.locked ? game.locked(state.game) : live();
      for (const input of form.querySelectorAll('input, .cs-chip, .cs-mini')) input.disabled = locked;
      form.classList.toggle('locked', locked);
      const list = game.moves?.(state.game) || null;
      moves.hidden = !list;
      go.hidden = Boolean(list);
      if (list) {
        moves.replaceChildren(...list.map((m) => h('button', { type: 'button', class: `cs-move ${m.kind || ''}`, disabled: busy || m.off, on: m.run }, m.text, m.sub ? h('small', {}, m.sub) : null)));
        return;
      }
      const rest = restUntil - performance.now();
      if (rest > 0) setTimeout(panel, rest + 20);
      let main = state.elsewhere ? { text: jeu === 'crash' ? 'Tu es dans une autre manche sur Discord' : 'Partie en cours sur Discord', off: true } : game.main?.(state.game);
      if (!main) {
        const n = parse();
        const again = state.game?.state === 'done' && jeu !== 'crash' ? 'Rejouer' : jeu === 'crash' ? 'Embarquer' : 'Jouer';
        const short = n !== null && n > state.me.balance;
        main = {
          text: n === null || n > rules.maxBet ? 'Mise invalide' : short ? 'Pas assez de 💧CUM' : n === 0 ? `${again} pour le fun` : `${again} · ${fmt(n)}`,
          run: start, off: n === null || n > rules.maxBet || short || rest > 0,
        };
      }
      go.textContent = main.text;
      go.classList.toggle('cash', Boolean(main.cash));
      go.disabled = Boolean(main.off) || (busy && !main.now);
      go.onpointerdown = main.now ? (e) => { if (e.button === 0 && !go.disabled) main.run(); } : null; // au crash, dès l'appui
      form.onsubmit = (e) => { e.preventDefault(); if (!go.disabled) main.run(); };
    }
    function start() {
      const body = { action: 'jouer', mise: bet.value };
      const count = form.elements.namedItem('mines');
      const auto = form.elements.namedItem('auto');
      if (count) body.mines = Number(count.value);
      if (auto) body.auto = auto.value;
      act(body);
    }

    function draw() {
      wallet();
      game.draw(state.game);
      panel();
      clearTimeout(poll);
      // Le croupier joue à son rythme, et une partie oubliée finit toute seule : on va chercher la suite.
      const g = state.game;
      if (g && g.state === 'dealer') poll = setTimeout(ctx.reload, 420);
      else if (g && g.state === 'playing') poll = setTimeout(ctx.reload, Math.max(1500, g.deadline - state.now + 1500));
    }

    // ---------- écoute ----------
    bet.value = store.get('mise') || '100';
    for (const name of ['mines', 'auto']) {
      const input = form.elements.namedItem(name);
      if (!input) continue;
      input.value = store.get(name) ?? input.value;
      input.addEventListener('input', () => { store.set(name, input.value); game.option?.(input.value); });
    }
    bet.addEventListener('input', () => { store.set('mise', bet.value); tell(''); panel(); });
    form.addEventListener('click', (e) => {
      const chip = e.target.closest('button');
      if (!chip || chip.disabled) return;
      if (chip.dataset.mise) setBet(Number(chip.dataset.mise));
      else if ('half' in chip.dataset) setBet((parse() || 0) / 2);
      else if ('double' in chip.dataset) setBet(Math.min(state.me.balance, (parse() || 0) * 2));
      else if ('max' in chip.dataset) setBet(state.me.balance);
    });

    draw();
    if (jailed(state.me)) tell(jailed(state.me), true);
    return { close() { closed = true; clearTimeout(poll); money.close(); game.close?.(); } };
  }

  // Bandeau en haut du plateau : une phrase avant, le gain pendant, le résultat après. Toujours la même place, rien ne saute.
  const LOSE = new Set(['boom', 'fall', 'lose', 'bust']);
  function hud(ctx) {
    const big = h('b', { class: 'cs-big' });
    const small = h('span', { class: 'cs-small' });
    const el = h('div', { class: 'cs-hud' }, big, small);
    return {
      el,
      set(text, sub, kind = '') { big.textContent = text; small.textContent = sub; el.dataset.kind = kind; },
      result(g, title) {
        const r = g.result;
        const named = g.bet && !r.phrase.startsWith(title); // « Crac. Crac. Mauvaise vitre. »
        this.set(g.bet ? signed(r.net) : title, `${named ? `${title}. ` : ''}${r.phrase}${r.due ? ` La banque n’avait que ${fmt(r.payout)} sur ${fmt(r.due)}.` : ''}`, LOSE.has(r.outcome) ? 'lose' : r.net > 0 || !g.bet ? 'win' : 'even');
      },
    };
  }

  // ---------- Mines ----------
  const BOMB = '<svg viewBox="0 0 48 48" aria-hidden="true"><g stroke="#2a0b16" stroke-width="4" stroke-linecap="round"><path d="M24 5v38M5 24h38M10.5 10.5l27 27M37.5 10.5l-27 27"/></g><circle cx="24" cy="24" r="13" fill="#2a0b16"/><circle cx="19.5" cy="19.5" r="3.6" fill="#ff9aaf"/></svg>';
  function minesGame(ctx) {
    const top = hud(ctx);
    const tiles = Array.from({ length: ctx.rules.mines.cells }, (_, n) => h('button', {
      type: 'button', class: 'cs-tile', on: () => {
        const g = ctx.game();
        if (!g || g.state !== 'playing' || g.picks.includes(n)) return;
        tiles[n].classList.add('wait');
        ctx.act({ action: 'case', id: g.id, n });
      },
    }));
    const board = h('div', { class: 'cs-mines-board', role: 'group', 'aria-label': 'Grille' }, ...tiles);
    ctx.stage.replaceChildren(top.el, board);
    const TITLES = { cash: 'Encaissé', clear: 'Grille nettoyée', cap: 'Plafond atteint', boom: 'Boum', refund: 'Mise rendue' };
    const count = ctx.form.elements.namedItem('mines');
    const idle = () => {
      const n = Number(count.value);
      ctx.form.querySelector('[data-mines-out]').textContent = n;
      top.set(times(ctx.rules.mines.first[n - 1]), `dès la première case, avec ${n} mine${n > 1 ? 's' : ''} sur ${tiles.length}`);
    };
    let last = null;
    return {
      option() { if (!ctx.game() || ctx.game().state === 'done') idle(); },
      draw(g) {
        const over = g?.state === 'done';
        tiles.forEach((tile, n) => {
          const open = g?.picks.includes(n);
          const mine = over && g.board.includes(n);
          const kind = open ? 'safe' : mine ? (g.hit === n ? 'boom' : 'mine') : over ? 'rest' : '';
          if (tile.dataset.kind !== kind || last !== g?.id) {
            tile.dataset.kind = kind;
            tile.replaceChildren();
            if (open || kind === 'rest') tile.append(img('goutte.png'));
            else if (mine) tile.innerHTML = BOMB;
          }
          tile.classList.remove('wait');
          tile.disabled = !g || over || open;
          tile.setAttribute('aria-label', `Case ${n + 1}${open ? ', sûre' : mine ? ', mine' : ''}`);
        });
        board.classList.toggle('over', Boolean(over));
        last = g?.id;
        ctx.form.querySelector('[data-mines-out]').textContent = g && !over ? g.mines : count.value;
        if (!g) idle();
        else if (over) top.result(g, TITLES[g.result.outcome]);
        else top.set(times(g.mult), g.next ? `${g.picks.length ? '' : 'Choisis une case. '}Prochaine case sûre : ${times(g.next)}` : '');
      },
      main(g) {
        if (!g || g.state === 'done') return null;
        if (!g.picks.length) return { text: 'Choisis une case', off: true };
        return { text: g.bet ? `Encaisser ${fmt(g.cash)}` : 'Encaisser', cash: true, run: () => ctx.act({ action: 'encaisser', id: g.id }) };
      },
    };
  }

  // ---------- Pont de verre ----------
  function pontGame(ctx) {
    const top = hud(ctx);
    const { mults } = ctx.rules.pont;
    const rows = mults.map((m, i) => {
      const panes = ['L', 'R'].map((cote, s) => h('button', {
        type: 'button', class: 'cs-pane', 'aria-label': `Rangée ${i + 1}, vitre de ${s ? 'droite' : 'gauche'}`, on: () => {
          const g = ctx.game();
          if (!g || g.state !== 'playing' || g.steps.length !== i) return;
          panes[s].classList.add('wait');
          ctx.act({ action: 'pas', id: g.id, cote });
        },
      }));
      return { panes, el: h('div', { class: 'cs-row' }, panes[0], h('span', { class: 'cs-mult' }, m < 100 ? times(m) : `×${Math.floor(m)}`), panes[1]) };
    });
    const bridge = h('div', { class: 'cs-bridge' }, ...rows.map((r) => r.el));
    ctx.stage.replaceChildren(top.el, bridge);
    const TITLES = { cash: 'Encaissé', cross: 'Pont traversé', cap: 'Plafond atteint', fall: 'Crac', refund: 'Mise rendue' };
    return {
      draw(g) {
        const over = g?.state === 'done';
        const at = g ? g.steps.length : -1;
        rows.forEach(({ panes, el }, i) => {
          el.classList.toggle('now', Boolean(g) && !over && i === at);
          panes.forEach((pane, s) => {
            const walked = g && g.steps[i] === s;
            const fell = over && g.fell === s && i === at;
            const kind = fell ? 'fell' : walked ? (i === at - 1 && g.result?.fell == null ? 'here' : 'walked') : over ? (g.solid[i] === s ? 'solid' : 'weak') : '';
            if (pane.dataset.kind !== kind) {
              pane.dataset.kind = kind;
              pane.replaceChildren(...(kind === 'here' || kind === 'fell' ? [img('cum.png', 'cs-token')] : []));
            }
            pane.classList.remove('wait');
            pane.disabled = !g || over || i !== at;
          });
        });
        bridge.classList.toggle('over', Boolean(over));
        if (!g) top.set(times(mults[0]), 'dès la première vitre, puis ça double à chaque rangée');
        else if (over) top.result(g, TITLES[g.result.outcome]);
        else top.set(times(g.mult), `${at ? '' : 'Choisis une vitre. '}Prochaine rangée : ${times(mults[at])}`);
      },
      main(g) {
        if (!g || g.state === 'done') return null;
        if (!g.steps.length) return { text: 'Choisis une vitre', off: true };
        return { text: g.bet ? `Encaisser ${fmt(g.cash)}` : 'Encaisser', cash: true, run: () => ctx.act({ action: 'encaisser', id: g.id }) };
      },
    };
  }

  // ---------- Blackjack ----------
  const RED = new Set(['♥', '♦']);
  const FACES = { A: 'As', J: 'Valet', Q: 'Dame', K: 'Roi' };
  const SUITS = { '♠': 'pique', '♥': 'cœur', '♦': 'carreau', '♣': 'trèfle' };
  function card(c) {
    if (!c) return h('span', { class: 'cs-card back', role: 'img', 'aria-label': 'Carte cachée' });
    return h('span', { class: `cs-card${RED.has(c.s) ? ' red' : ''}`, role: 'img', 'aria-label': `${FACES[c.r] || c.r} de ${SUITS[c.s]}` },
      h('b', {}, c.r), h('i', {}, `${c.s}\ufe0e`), h('em', {}, `${c.s}\ufe0e`));
  }
  function blackjackGame(ctx) {
    const top = hud(ctx);
    const dealer = h('div', { class: 'cs-cards' });
    const dealerTotal = h('span', { class: 'cs-total' });
    const mine = h('div', { class: 'cs-hands' });
    const shoe = h('span', { class: 'cs-shoe' });
    ctx.stage.replaceChildren(
      h('div', { class: 'cs-seat' }, h('span', { class: 'cs-who' }, 'Croupier', dealerTotal), dealer, shoe),
      top.el,
      h('div', { class: 'cs-seat you' }, mine),
    );
    const TITLES = { win: 'Gagné', blackjack: 'Blackjack', push: 'Égalité', lose: 'Perdu', bust: 'Sauté' };
    // Ne redonne que les cartes nouvelles ; la carte cachée se retourne sur place.
    function deal(box, cards, hidden = 0, delay = 0) {
      const keys = [...cards.map((c) => c.r + c.s), ...Array(hidden).fill('?')];
      const had = [...box.children].map((n) => n.dataset.k);
      while (box.children.length > keys.length) box.lastChild.remove();
      keys.forEach((k, i) => {
        if (had[i] === k) return;
        const node = card(cards[i]);
        node.dataset.k = k;
        node.classList.add(had[i] === '?' ? 'flip' : 'deal');
        node.style.animationDelay = had[i] === '?' ? '0s' : `${delay + (had.length ? 0 : i * 0.16)}s`;
        if (box.children[i]) box.children[i].replaceWith(node); else box.append(node);
      });
    }
    const total = (x) => (x.soft && x.total < 21 ? `${x.total} souple` : String(x.total));
    let last = null;
    return {
      draw(g) {
        if (last !== g?.id) { dealer.replaceChildren(); mine.replaceChildren(); last = g?.id; }
        if (!g) {
          deal(dealer, [], 2);
          mine.replaceChildren(h('div', { class: 'cs-hand' }, h('div', { class: 'cs-cards' }, card(null), card(null))));
          dealerTotal.textContent = '';
          shoe.textContent = '';
          top.set('21', 'Blackjack payé 3 pour 2. Le croupier tire sur 17 souple.');
          last = null;
          return;
        }
        const over = g.state === 'done';
        deal(dealer, g.dealer.cards, g.dealer.hidden, 0.1);
        dealerTotal.textContent = total(g.dealer);
        shoe.textContent = `Sabot ${g.left}/52`;
        while (mine.children.length > g.hands.length) mine.lastChild.remove();
        g.hands.forEach((hand, i) => {
          let box = mine.children[i];
          if (!box) { box = h('div', { class: 'cs-hand' }, h('div', { class: 'cs-cards' }), h('span', { class: 'cs-who' })); mine.append(box); }
          deal(box.firstChild, hand.cards);
          box.dataset.kind = over ? (hand.net > 0 ? 'win' : hand.net < 0 || LOSE.has(hand.outcome) ? 'lose' : 'even') : '';
          box.classList.toggle('active', g.state === 'playing' && g.active === i && g.hands.length > 1);
          box.classList.toggle('idle', g.state === 'playing' && g.active !== i);
          box.lastChild.replaceChildren(g.hands.length > 1 ? `Main ${i + 1}` : 'Toi', h('span', { class: 'cs-total' }, total(hand)), g.hands.length > 1 ? h('small', {}, over ? TITLES[hand.outcome] : `mise ${fmt(hand.bet)}`) : '');
        });
        if (over) top.result(g, TITLES[g.result.outcome]);
        else if (g.state === 'dealer') top.set('…', 'Le croupier joue');
        else top.set(g.total ? fmt(g.total) : 'Pour le fun', g.total ? 'en jeu' : 'rien en jeu');
      },
      main: (g) => (g?.state === 'dealer' ? { text: 'Le croupier joue…', off: true } : null),
      moves(g) {
        if (g?.state !== 'playing') return null;
        const run = (action) => () => ctx.act({ action, id: g.id });
        const more = g.hands[g.active]?.bet ? `+${fmt(g.hands[g.active].bet)}` : '';
        return [{ text: 'Tirer', kind: 'pink', run: run('tirer') }, { text: 'Rester', run: run('rester') },
          { text: 'Doubler', sub: more, off: !g.canDouble, run: run('doubler') }, { text: 'Séparer', sub: g.canSplit ? more : '', off: !g.canSplit, run: run('separer') }];
      },
    };
  }

  // ---------- Crash ----------
  const DOUBLE_MS = 7000; // comme src/crash.js
  const multAt = (ms) => Math.floor(100 * 2 ** (Math.max(0, ms) / DOUBLE_MS) + 1e-9) / 100;
  function crashGame(ctx) {
    const canvas = h('canvas', { class: 'cs-sky', 'aria-hidden': 'true' });
    const big = h('b', { class: 'cs-fly' });
    const small = h('span', { class: 'cs-small' });
    const list = h('ul', { class: 'cs-crew' });
    const sky = h('div', { class: 'cs-flight' }, canvas, h('div', { class: 'cs-readout' }, big, small));
    ctx.stage.replaceChildren(sky, list);
    const pen = canvas.getContext('2d');
    const coin = img('cum.png');
    const drop = img('goutte.png');
    const stars = Array.from({ length: 46 }, (_, i) => [((i * 73) % 97) / 97, ((i * 41) % 89) / 89, 0.5 + (i % 3) * 0.45]);
    let skew = ctx.now() - performance.now(); // heure du serveur moins la nôtre : la plus grande mesure est la moins retardée par le réseau
    let source = null;
    let raf = 0;
    let retry = null;
    let bits = [];
    let boomAt = 0;
    let drawn = 1; // multiplicateur affiché, celui qu'on paie au clic
    let seen = null; // manche déjà rendue en liste
    let sent = null; // clic parti, pas encore confirmé : { id, vu }
    const clock = () => performance.now() + skew;
    const mineIn = (g) => g?.players.find((p) => p.id === ctx.user) || null;

    function connect() {
      source = new EventSource('/casino/flux');
      source.onmessage = (e) => {
        const d = JSON.parse(e.data);
        skew = Math.max(skew, d.now - performance.now());
        receive(d);
      };
      source.onerror = () => { if (source.readyState === 2) { clearTimeout(retry); retry = setTimeout(connect, 3000); } };
    }
    function receive(d) {
      const before = ctx.game();
      const g = d.game;
      ctx.take(d);
      if (g?.state === 'done' && before && before.id === g.id && before.state !== 'done') {
        ctx.rest(1200);
        if (!g.result.early && g.result.crash < 100) explode();
        ctx.reload(); // solde et bilan à jour
      }
      render(g);
      ctx.refresh();
    }

    // Trajectoire : le temps en largeur, le multiplicateur en hauteur ; la vue recule quand ça monte.
    function view(t) {
      const w = canvas.clientWidth; const hgt = canvas.clientHeight;
      const pad = { l: 66, r: Math.max(52, w * 0.12), t: 46, b: 36 };
      const tMax = Math.max(6000, t);
      const mMax = Math.max(1.9, 2 ** (t / DOUBLE_MS));
      return { w, hgt, x: (ms) => pad.l + (ms / tMax) * (w - pad.l - pad.r), y: (m) => hgt - pad.b - ((m - 1) / (mMax - 1)) * (hgt - pad.b - pad.t), mMax };
    }
    function paint(t, dead) {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const v = view(t);
      if (!v.w) return;
      if (canvas.width !== Math.round(v.w * ratio) || canvas.height !== Math.round(v.hgt * ratio)) { canvas.width = Math.round(v.w * ratio); canvas.height = Math.round(v.hgt * ratio); }
      pen.setTransform(ratio, 0, 0, ratio, 0, 0);
      pen.clearRect(0, 0, v.w, v.hgt);
      const drift = calm.matches ? 0 : t / 90;
      pen.fillStyle = '#ffe9f6';
      for (const [sx, sy, r] of stars) {
        pen.globalAlpha = 0.18 + r * 0.28;
        pen.beginPath(); pen.arc(((sx * v.w - drift * r) % v.w + v.w) % v.w, ((sy * v.hgt + drift * r * 0.6) % v.hgt), r, 0, 7); pen.fill();
      }
      pen.globalAlpha = 1;
      pen.font = '600 11px Inter, sans-serif'; pen.textBaseline = 'middle';
      const gap = [0.25, 0.5, 1, 2, 5, 10, 25, 50].find((s) => (v.mMax - 1) / s <= 4.5) || 50;
      for (let m = 1; m <= v.mMax; m += gap) {
        const y = v.y(m);
        pen.strokeStyle = '#ffffff14'; pen.lineWidth = 1; pen.beginPath(); pen.moveTo(40, y); pen.lineTo(v.w, y); pen.stroke();
        pen.fillStyle = '#c5b2ca'; pen.fillText(`×${m.toLocaleString('fr-FR')}`, 8, y);
      }
      const curve = new Path2D();
      const N = 64;
      for (let i = 0; i <= N; i++) { const ms = (t * i) / N; curve.lineTo(v.x(ms), v.y(2 ** (ms / DOUBLE_MS))); }
      const tipX = v.x(t); const tipY = v.y(2 ** (t / DOUBLE_MS));
      const area = new Path2D(curve); area.lineTo(tipX, v.y(1)); area.lineTo(v.x(0), v.y(1));
      const fill = pen.createLinearGradient(0, tipY, 0, v.y(1));
      fill.addColorStop(0, dead ? '#ff5c7c55' : '#ff91c666'); fill.addColorStop(1, '#ff91c600');
      pen.fillStyle = fill; pen.fill(area);
      const line = pen.createLinearGradient(v.x(0), 0, Math.max(v.x(0) + 1, tipX), 0);
      line.addColorStop(0, dead ? '#a13a55' : '#c9549a'); line.addColorStop(1, dead ? '#ff6d8a' : '#ffd884');
      pen.strokeStyle = line; pen.lineWidth = 5; pen.lineCap = 'round'; pen.lineJoin = 'round'; pen.stroke(curve);
      // Ceux qui ont déjà sauté, là où ils ont encaissé (nom sous la courbe).
      let lastX = -99;
      for (const p of (ctx.game()?.players || []).filter((q) => q.cashed !== null).sort((a, b) => a.cashed - b.cashed)) {
        const px = v.x(Math.min(t, DOUBLE_MS * Math.log2(p.cashed))); const py = v.y(Math.min(p.cashed, 2 ** (t / DOUBLE_MS)));
        pen.fillStyle = '#140e18'; pen.strokeStyle = '#94ebbc'; pen.lineWidth = 3;
        pen.beginPath(); pen.arc(px, py, 5, 0, 7); pen.fill(); pen.stroke();
        if (px - lastX > 64) { pen.fillStyle = '#94ebbc'; pen.fillText(String(p.name || '').slice(0, 14), px + 9, py + 14); lastX = px; }
      }
      if (!dead && coin.complete) {
        const slope = Math.atan2(v.y(2 ** (Math.max(0, t - 120) / DOUBLE_MS)) - tipY, Math.max(1, tipX - v.x(Math.max(0, t - 120))));
        pen.save(); pen.translate(tipX, tipY); pen.rotate(-slope * 0.45 + (calm.matches ? 0 : Math.sin(t / 130) * 0.05));
        pen.shadowColor = '#ffb3dc'; pen.shadowBlur = 24; pen.drawImage(coin, -27, -27, 54, 54); pen.restore();
      }
      if (bits.length) {
        const age = (performance.now() - boomAt) / 1000;
        for (const b of bits) {
          pen.globalAlpha = Math.max(0, 1 - age / 1.1);
          pen.drawImage(drop, tipX + b.x * age - b.r / 2, tipY + b.y * age + 260 * age * age - b.r / 2, b.r, b.r);
        }
        pen.globalAlpha = 1;
        if (age > 1.1) bits = [];
      }
    }
    function explode() {
      boomAt = performance.now();
      if (!calm.matches) bits = Array.from({ length: 26 }, (_, i) => { const a = i * 2.4; const s = 70 + ((i * 53) % 170); return { x: Math.cos(a) * s, y: Math.sin(a) * s - 90, r: 9 + (i % 5) * 4 }; });
      sky.classList.remove('boom'); void sky.offsetWidth; sky.classList.add('boom');
    }

    function frame() {
      cancelAnimationFrame(raf);
      const g = ctx.game();
      if (g?.state === 'boarding') {
        const left = Math.max(0, g.launchAt - clock());
        big.textContent = `${Math.ceil(left / 1000)} s`;
        small.textContent = 'avant le décollage';
        sky.dataset.kind = 'board';
        paint(0);
      } else if (g?.state === 'flying') {
        const t = Math.max(0, clock() - g.flyAt);
        drawn = Math.min(100, multAt(t));
        big.textContent = times(drawn);
        const p = mineIn(g);
        small.textContent = p ? (p.cashed !== null ? `Encaissé à ${times(p.cashed)}` : p.auto ? `Encaissement auto à ${times(p.auto)}` : 'Encaisse avant le crash') : 'En vol';
        sky.dataset.kind = p && p.cashed !== null ? 'out' : 'fly';
        paint(t);
        if (p && p.cashed === null) ctx.refresh();
      } else if (g) {
        const r = g.result;
        big.textContent = times(r.crash);
        small.textContent = r.early ? `Ça allait crasher là. ${r.phrase}` : r.phrase;
        sky.dataset.kind = r.early ? '' : r.crash >= 100 ? 'out' : 'dead';
        paint(DOUBLE_MS * Math.log2(Math.max(1.0001, r.crash)), !r.early);
        if (!bits.length) return;
      } else {
        big.textContent = '×1,00';
        small.textContent = 'Embarque pour lancer une manche';
        sky.dataset.kind = '';
        paint(0);
        return;
      }
      raf = requestAnimationFrame(frame);
    }

    function render(g) {
      const key = g && JSON.stringify([g.id, g.state, g.players]);
      if (key !== seen) {
        seen = key;
        const over = g?.state === 'done';
        list.replaceChildren(...(g ? g.players.map((p) => h('li', { class: p.cashed !== null ? 'out' : over ? 'dead' : null },
          p.avatar ? h('img', { src: p.avatar, alt: '' }) : h('b', { class: 'ini' }, Array.from(p.name || '?')[0].toUpperCase()),
          h('span', {}, p.id === ctx.user ? 'Toi' : p.name || 'Quelqu’un'),
          h('strong', {}, p.cashed !== null ? `${times(p.cashed)} · ${signed(p.payout - p.bet)}` : over ? signed(-p.bet) : `${p.bet ? fmt(p.bet) : 'pour le fun'}${p.auto ? ` · auto ${times(p.auto)}` : ''}${p.limit ? ` · max ${times(p.limit)}` : ''}`)))
          : [h('li', { class: 'none' }, 'Personne à bord')]));
      }
      frame();
    }

    const resize = new ResizeObserver(() => frame());
    resize.observe(sky);
    coin.onload = () => frame();
    connect();
    return {
      draw: render,
      locked: (g) => Boolean(g && g.state !== 'done' && mineIn(g)),
      main(g) {
        if (!g || g.state === 'done') return null;
        const p = mineIn(g);
        if (g.state === 'boarding') return p ? { text: 'À bord, accroche-toi', off: true } : null;
        if (!p) return { text: 'En vol, attends la prochaine', off: true };
        if (p.cashed !== null) return { text: `Encaissé à ${times(p.cashed)}`, off: true };
        if (sent?.id === g.id) return { text: `Encaissement à ${times(sent.vu)}…`, off: true };
        return { text: p.bet ? `Encaisser ${fmt(Math.floor(p.bet * drawn + 1e-9))}` : `Encaisser ${times(drawn)}`, cash: true, now: true, run: () => {
          if (sent?.id === g.id) return;
          const click = { id: g.id, vu: drawn };
          sent = click;
          ctx.crashCash(drawn).finally(() => { if (sent === click) { sent = null; ctx.refresh(); } });
          ctx.refresh();
        } };
      },
      close() { source?.close(); clearTimeout(retry); cancelAnimationFrame(raf); resize.disconnect(); },
    };
  }

  const GAMES = { mines: minesGame, pont: pontGame, blackjack: blackjackGame, crash: crashGame };
})();
