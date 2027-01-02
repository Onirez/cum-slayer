'use strict';
// Casino, et portefeuille de l'en-tête : dessine les parties et envoie les intentions du joueur à /casino/api. Aucune règle ici, le serveur décide de tout
// et n'envoie jamais ce qui est caché. site.js appelle initializeCasino à chaque page affichée. Échecs, puissance 4 et pierre-feuille-ciseaux : duels.js,
// casse, roulette, poker et Chaos : casse.js, roulette.js, poker.js et chaos.js, qui reprennent les outils communs (casinoKit).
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
  // N'écrit que ce qui change : réécrire le même texte fait recalculer les styles de toute la page.
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  // La couronne du membre en pastille sur sa photo.
  const badge = (level) => (level ? img(`crown-${level}.png`, 'crown-badge') : null);
  const face = (p, cls = '') => (p?.ai ? h('span', { class: `du-face ${cls}` }, img('avatar.jpg')) : p?.avatar ? h('span', { class: `du-face ${cls}` }, h('img', { src: p.avatar, alt: '' }), badge(p.crown))
    : h('span', { class: `du-face ini ${cls}` }, p?.name ? Array.from(p.name)[0].toUpperCase() : '?', badge(p?.crown)));
  // ---------- effets : quelques particules par-dessus la table (slotfx.js), rien en continu ni pour qui demande moins d'animations ----------
  const fx = (() => {
    let host = null;
    let api = null;
    function layer() {
      if (calm.matches) return null;
      if (!host?.isConnected) { host = h('div', { class: 'cs-fx', 'aria-hidden': 'true' }); document.body.append(host); api = window.slotFx.stage(host); }
      return api;
    }
    // Un éclat au centre d'un élément, avec une onde si on donne sa couleur. SIZE : la taille de tous les effets.
    const SIZE = 0.65;
    function pop(el, { n = 14, speed = 210, size = 6, up = 0, ...options }, ring) {
      const f = el?.isConnected && layer();
      if (!f) return;
      const [x, y] = f.at(el);
      if (ring) f.ring(x, y, ring, 190 * SIZE, 2.5);
      f.burst(x, y, { ...options, n: Math.round(n * 0.75), speed: speed * SIZE, size: size * SIZE, up: up * SIZE });
    }
    function glow(stage, cls) {
      stage.classList.remove('fx-win', 'fx-lose');
      stage.getBoundingClientRect(); // relance l'animation
      stage.classList.add(cls);
      setTimeout(() => stage.classList.remove(cls), 800);
    }
    // Fin de partie : des pièces selon la taille du gain, ou un voile rouge. at : délai en secondes, comme le son.
    function end(net, bet, { at = 0, lost = net < 0 } = {}) {
      setTimeout(() => {
        const stage = document.querySelector('.casino .cs-stage');
        if (!stage) return;
        if (net > 0) {
          const big = bet ? net / bet : 0;
          const target = stage.querySelector('.cs-hud, .cs-readout') || stage;
          glow(stage, 'fx-win');
          pop(target, { kind: 'coin', n: big >= 4 ? 34 : big >= 1 ? 20 : 10, speed: 300, size: 8, gravity: 620, up: 160, life: 1.1 }, '#ffd75e');
          if (big >= 1) pop(target, { kind: 'confetti', colors: ['#ff8fc8', '#ffe228', '#7dff8a', '#8fd3ff'], n: big >= 4 ? 44 : 18, speed: 340, size: 5, up: 120, life: 1.2 });
        } else if (lost) glow(stage, 'fx-lose');
      }, at * 1000);
    }
    return { pop, end };
  })();
  // Le son de fin et ses effets.
  const fanfare = (net, bet, options) => { window.sfx.result(net, bet, options); fx.end(net, bet, options); };
  const sparks = { colors: ['#7dffb0', '#fff', '#ffd75e'], n: 14, speed: 190, size: 6, gravity: 160, life: 0.6 };
  const shards = (colors) => ({ kind: 'shard', colors, n: 26, speed: 330, size: 9, gravity: 620, up: 90, life: 0.9 });

  // Mise saisie : « 1 000 », « 2k », « max » ; null si elle est illisible.
  function readBet(text, max) {
    const t = text.toLowerCase().replace(/[\s\u00a0\u202f]/g, '');
    if (/^(max|tout|tapis)$/.test(t)) return max;
    const k = /^(\d{1,6}(?:[.,]\d{1,3})?)k$/.exec(t);
    return k ? Math.round(Number(k[1].replace(',', '.')) * 1000) : /^\d{1,9}$/.test(t) ? Number(t) : null;
  }

  const ROOMS = { casse: 'openCasse', roulette: 'openRoulette', baccarat: 'openBaccarat', poker: 'openPoker', chaos: 'openChaos', bourse: 'openBourse', boutique: 'openBoutique' };
  let app = null;
  // swapped : page changée sans rechargement, on relit ce qui bouge ; kept : elle avait été préchargée (site.js), sa partie et son
  // solde peuvent dater, on ne s'y fie pas.
  window.initializeCasino = (root, { swapped = false, kept = false } = {}) => {
    app?.close();
    app = null;
    const el = root.querySelector('.casino');
    if (kept && el?.dataset.state) {
      const old = JSON.parse(el.dataset.state);
      el.dataset.state = JSON.stringify({ ...old, game: null, ...(wallet?.me ? { me: { ...old.me, ...wallet.me, stats: old.me.stats, most: old.me.most } } : {}) });
    }
    room.start(root, swapped);
    if (el) app = 'duel' in el.dataset ? window.openDuel(el) : 'room' in el.dataset ? window[ROOMS[el.dataset.jeu]](el) : el.dataset.jeu ? open(el) : home(el);
    if (el?.dataset.jeu) theatre(el); else document.body.classList.remove('theatre');
    if (swapped) { if (app?.refresh) app.refresh(); else wallet?.refresh(); }
  };

  // Demande refusée : le bouton pressé, la mise et le message virent au rouge et tremblent, avec un buzz (demandé par le créateur
  // le 28 déc. 2026). Les lectures, que la page fait seule, n'en ont pas.
  const READS = new Set(['etat', 'salle', 'courbe', 'membres', 'donnables']);
  let pressed = null;
  for (const type of ['pointerdown', 'click']) document.addEventListener(type, (e) => { const b = e.target.closest?.('button'); if (b) pressed = { b, text: b.textContent }; }, true);
  function deny() {
    window.sfx.play('error');
    const was = pressed;
    setTimeout(() => { // après le redessin, qui peut avoir recréé le bouton
      const button = was?.b.isConnected ? was.b : [...document.querySelectorAll('.casino button')].find((b) => b.textContent === was?.text);
      for (const node of [button, document.querySelector('.casino [name=mise]')?.closest('.cs-field'), ...document.querySelectorAll('.casino .cs-say.bad')]) {
        if (!node) continue;
        node.classList.remove('denied');
        node.getBoundingClientRect(); // un second refus relance la secousse
        node.classList.add('denied');
        setTimeout(() => node.classList.remove('denied'), 700);
      }
    }, 40);
  }
  async function ask(jeu, body) {
    const quiet = READS.has(body.action);
    try {
      const res = await fetch('/casino/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jeu, ...body }) });
      if (!res.headers.get('content-type')?.includes('json')) { location.reload(); return null; } // session expirée
      const r = await res.json();
      if (r?.ok === false && !quiet) deny();
      return r;
    } catch (err) {
      if (!quiet) deny();
      throw err;
    }
  }
  // La réponse à une demande faite depuis le portefeuille s'affiche aussi dans son panneau.
  function write(say, text, bad = false) {
    for (const node of wallet?.open && say !== wallet.say ? [say, wallet.say] : [say]) {
      node.textContent = text;
      node.classList.toggle('bad', bad);
    }
  }
  const LOST = 'Connexion perdue, réessaie.';
  // Pourquoi on ne peut pas miser : pas de compte ROY (closed), ou prison.
  const jailed = (me) => me.closed || (me.jail && me.jail > Date.now() ? `En prison jusqu’à ${new Date(me.jail).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} après un casse raté : seulement pour le fun, avec une mise de 0.` : '');

  const broke = (me) => (me.closed ? 'Mises fermées' : 'Pas assez de ROY'); // libellé du bouton quand la mise dépasse le solde

  // ---------- jackpots ----------
  // Compteurs de l'accueil et des jeux concernés (écrits par site/casino-views.js) : seuls les chiffres qui changent basculent.
  const digit = (c, cls) => h(c.trim() ? 'i' : 'span', { class: cls }, c); // espace des milliers : pas de volet
  const flaps = (n, was) => { const chars = [...fmt(n)]; return chars.map((c, i) => { const old = was[i + was.length - chars.length]; return old?.textContent === c ? old : digit(c, 'flip'); }); };
  function pots(now) {
    for (const el of document.querySelectorAll('[data-jackpot]')) {
      const n = now[el.dataset.jackpot];
      el.closest('[data-jackpots]').hidden = n === undefined; // banque fermée ou vide
      if (n === undefined || !fresh(el, n)) continue;
      const num = el.querySelector('.jk-num');
      num.setAttribute('aria-label', `${fmt(n)} ROY`);
      num.firstChild.replaceChildren(...flaps(n, [...num.firstChild.children]));
    }
  }
  const wonNames = (won) => won.map((j) => j.name).join(' et ');
  const wonSum = (won) => won.reduce((t, j) => t + j.amount, 0);
  // Jackpot gagné : pluie de pièces devant la table, le temps que la partie finisse de s'afficher, puis jusqu'au clic ou quelques secondes.
  function party(stage, won) {
    if (!won?.length) return;
    const digits = h('span');
    const box = h('button', { type: 'button', class: 'jk-win', 'aria-label': `${wonNames(won)}, plus ${fmt(wonSum(won))} ROY. Fermer.`, on: () => box.remove() },
      ...Array.from({ length: 26 }, (_, i) => { const c = img('roy.png', 'jk-coin'); c.style.cssText = `--x:${(i * 37) % 100}%;--s:${22 + ((i * 13) % 5) * 7}px;--t:${2 + ((i * 7) % 9) / 6}s;--w:${-((i * 11) % 26) / 9}s`; return c; }),
      img('deco-jackpot.webp', 'jk-star'), h('b', {}, wonNames(won)), h('span', { class: 'jk-num' }, digits, img('roy.png')), h('small', {}, 'En plus de ta partie, payé par la banque.'));
    const to = wonSum(won);
    setTimeout(() => {
      if (!stage.isConnected) return;
      stage.append(box);
      box.focus({ preventScroll: true });
      const start = performance.now();
      const step = (t) => { const k = calm.matches ? 1 : Math.min(1, Math.max(0, (t - start) / 1100)); digits.replaceChildren(...[...fmt(Math.round(to * (1 - (1 - k) ** 3)))].map((c) => digit(c))); if (k < 1 && box.isConnected) requestAnimationFrame(step); };
      step(start);
      setTimeout(() => box.remove(), 9000);
    }, calm.matches ? 0 : 700);
  }

  // ---------- portefeuille de l'en-tête, sur toutes les pages ----------
  // Solde animé, quotidien, prêt, série, banque et prison. Le jeu ouvert peut traiter lui-même les demandes (purse) : il voit alors
  // le nouveau solde. Sinon elles partent d'ici ; elles ne dépendent d'aucun jeu, mais une demande en nomme toujours un.
  const wallet = (() => {
    const el = document.querySelector('[data-purse]');
    if (!el) return null;
    const say = el.querySelector('[data-purse-say]');
    const go = el.querySelector('[data-purse-go]');
    const all = (s) => document.querySelectorAll(s);
    const put = (s, text) => { for (const n of all(s)) n.textContent = text; };
    const hour = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const inTime = (t) => { const min = Math.max(1, Math.ceil((t - Date.now()) / 60_000)); return min < 60 ? `dans ${min} min` : `dans ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`; };
    const icon = (name) => { const use = go.querySelector('use'); use.setAttribute('href', use.getAttribute('href').replace(/#.*/, `#${name}`)); };
    let shown = JSON.parse(el.dataset.purse).balance;
    let rolling = 0;
    let busy = false;
    const self = {
      act: null, // le jeu ouvert, ou personne
      say,
      get open() { return el.open; },
      me: null, // dernier état connu
      async refresh() { const r = await ask('blackjack', { action: 'etat', neuf: true }).catch(() => null); if (r?.me) self.draw(r.me); },
      async ask(body) {
        if (busy) return;
        if (self.act) { self.act(body); return; }
        busy = true;
        try { const r = await ask('blackjack', body); if (r) { self.draw(r.me); write(say, r.error || r.note || '', !r.ok); } } catch { write(say, LOST, true); } finally { busy = false; }
      },
      draw(me) {
        self.me = me;
        if (me.closed) put('[data-balance]', '—'); else roll(me.balance);
        put('[data-bank]', me.bank === null ? '—' : fmt(me.bank));
        const drop = el.querySelector('[data-airdrop]');
        drop.hidden = !me.airdrop;
        if (me.airdrop) drop.querySelector('dd').textContent = `${fmt(me.airdrop.pot)} ROY · ${me.airdrop.cycle ? `jour ${me.airdrop.cycle.day}/${me.airdrop.cycle.total}` : 'attrape-le sur Discord !'} · ${me.airdrop.missing ? `mise encore ${fmt(me.airdrop.missing)}` : 'tu y as droit'}`;
        put('[data-streak]', `${fmt(me.streak)} jour${me.streak > 1 ? 's' : ''}`);
        const ready = me.daily !== null; // 0 : il ne ferait que rembourser le prêt
        put('[data-next]', ready ? 'à récupérer' : me.closed || me.away ? '—' : inTime(me.dailyAt));
        for (const b of all('[data-claim]')) { b.hidden = !ready; b.textContent = me.daily ? `Récupérer +${fmt(me.daily)}` : 'Rembourser ton prêt'; }
        pots(me.jackpots);
        for (const b of all('[data-loan]')) { b.hidden = !me.loan; b.textContent = `Emprunter ${fmt(me.loan)}`; b.title = `La banque reprendra ${fmt(me.loanDue)} sur ton prochain quotidien`; }
        const crown = el.querySelector('[data-crown]');
        crown.hidden = !me.crown;
        if (me.crown) crown.querySelector('dd').replaceChildren(img(`crown-${me.crown.level}.png`, 'purse-crown'), `${me.crown.level}/${me.crown.max}`);
        const jail = el.querySelector('[data-jail]');
        jail.hidden = !(me.jail > Date.now());
        jail.querySelector('dd').textContent = jail.hidden ? '' : `jusqu’à ${hour(me.jail)}`;
        go.classList.toggle('gift', ready);
        go.querySelector('span').textContent = ready ? 'Récupérer' : 'Portefeuille';
        icon(ready ? 'gift' : 'wallet');
        // Accueil du casino : l'encart du quotidien une fois pris.
        const promo = document.querySelector('[data-daily]');
        if (promo && !ready) {
          promo.querySelector('h2').textContent = me.streak > 1 ? `${fmt(me.streak)} jours de suite` : 'À demain';
          promo.querySelector('p').textContent = 'Déjà pris aujourd’hui. Chaque jour de suite rapporte plus.';
          promo.querySelectorAll('.pips i').forEach((pip, i) => pip.classList.toggle('on', i < me.streak));
        }
      },
    };
    function roll(to) {
      const nodes = all('[data-balance]');
      if (to === shown) { for (const n of nodes) n.textContent = fmt(to); return; }
      const from = shown;
      shown = to;
      cancelAnimationFrame(rolling);
      const mark = (cls) => { for (const n of nodes) { n.classList.remove('up', 'down'); if (cls) n.classList.add(cls); } };
      if (calm.matches) { mark(''); for (const n of nodes) n.textContent = fmt(to); return; }
      mark(to > from ? 'up' : 'down');
      const start = performance.now();
      const step = (t) => {
        const k = Math.min(1, Math.max(0, (t - start) / 520));
        for (const n of nodes) n.textContent = fmt(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
        if (k < 1) rolling = requestAnimationFrame(step); else mark('');
      };
      rolling = requestAnimationFrame(step);
    }
    document.addEventListener('click', (e) => {
      const b = e.target.closest?.('[data-claim], [data-loan]');
      if (b) { window.sfx.play('coins'); self.ask({ action: 'claim' in b.dataset ? 'quotidien' : 'pret' }); }
    });
    // Courbe du solde sur 30 jours, demandée à l'ouverture du panneau (au plus une fois par minute).
    const curve = el.querySelector('[data-curve]');
    let curveAt = 0;
    function drawCurve(points) {
      const list = points.length > 1 ? points : [points[0], points[0]];
      const values = list.map((p) => p.balance);
      const low = values.reduce((a, v) => Math.min(a, v)); const high = values.reduce((a, v) => Math.max(a, v));
      const start = list[0].t; const span = list[list.length - 1].t - start || 1;
      const at = (t, v) => `${(((t - start) * 300) / span).toFixed(1)},${(high === low ? 40 : 4 + ((high - v) * 72) / (high - low)).toFixed(1)}`;
      // step : le solde est resté le même jusqu'à ce point, tracé en escalier.
      const line = list.flatMap((p, i) => (p.step && i ? [at(p.t, list[i - 1].balance), at(p.t, p.balance)] : [at(p.t, p.balance)])).join(' ');
      const diff = values[values.length - 1] - values[0];
      const day = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
      curve.innerHTML = `<figcaption>Depuis le ${day(start)} <b class="${diff < 0 ? 'down' : 'up'}">${diff < 0 ? '−' : '+'}${fmt(Math.abs(diff))}</b></figcaption>
        <svg viewBox="0 0 300 80" preserveAspectRatio="none" role="img" aria-label="Solde de ${fmt(low)} à ${fmt(high)} ROY"><polygon points="0,80 ${line} 300,80"/><polyline points="${line}"/></svg>
        <p><span>${day(start)}</span><span>bas ${fmt(low)} · haut ${fmt(high)}</span><span>${day(start + span)}</span></p>`;
      curve.hidden = false;
    }
    async function loadCurve() {
      if (self.me?.closed || Date.now() - curveAt < 60_000) return;
      curveAt = Date.now();
      const r = await ask('blackjack', { action: 'courbe' }).catch(() => null);
      if (r?.history) drawCurve(r.history); else curveAt = 0;
    }
    el.addEventListener('toggle', () => { if (el.open) loadCurve(); else write(say, ''); });
    // Don à un membre : la liste est demandée à la première ouverture, le bouton dit ce qui va partir.
    const give = el.querySelector('[data-give]');
    const form = give.querySelector('form');
    const { membre, montant, salon } = form.elements;
    const send = form.querySelector('button');
    function gift() {
      const n = readBet(montant.value, self.me?.balance ?? 0);
      send.disabled = !(membre.value && n);
      send.textContent = send.disabled ? 'Donner' : `Donner ${fmt(n)} ROY`;
    }
    give.addEventListener('toggle', async () => {
      if (!give.open || membre.options.length > 1) return;
      const r = await ask('blackjack', { action: 'donnables' }).catch(() => null);
      if (!r?.membres) { write(say, LOST, true); return; }
      if (membre.options.length > 1) return;
      membre.append(...r.membres.sort((a, b) => a.name.localeCompare(b.name, 'fr')).map((m) => new Option(m.name, m.id)));
    });
    el.addEventListener('toggle', () => { if (!el.open) give.open = false; }); // rouvert, le portefeuille est de nouveau net
    form.addEventListener('input', gift);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (send.disabled) return;
      window.sfx.play('coins');
      self.ask({ action: 'don', membre: membre.value, montant: montant.value, salon: salon.value });
      montant.value = ''; // un second appui ne redonne pas
      gift();
      give.open = false; // la réponse s'affiche juste au-dessus
    });
    self.draw(JSON.parse(el.dataset.purse));
    return self;
  })();
  window.casinoWallet = wallet;
  // Le jeu ouvert prend la main sur le portefeuille, jusqu'à sa fermeture.
  function purse(me, act) {
    wallet.act = act;
    wallet.draw(me);
    return { draw: wallet.draw, close() { if (wallet.act === act) wallet.act = null; } };
  }

  // Bilan casino du joueur à ce jeu, sous les boutons.
  function casinoStats(box, s) {
    const cells = s ? [['Parties', fmt(s.games)], ['Bilan', signed(s.net), s.net], ['Plus gros gain', s.best ? `+${fmt(s.best)}` : '—'], ...(s.mult ? [['Meilleur ×', times(s.mult)]] : [])]
      : [['Tes parties', 'Aucune pour l’instant']];
    if (fresh(box, cells)) box.replaceChildren(...cells.map(([k, v, n]) => h('div', {}, h('dt', {}, k), h('dd', { class: n > 0 ? 'up' : n < 0 ? 'down' : null }, v))));
  }

  // Table commune à Discord et au site (casse, roulette, poker) : les autres jouent de partout, alors la page relit l'état à intervalle
  // court. on.draw() : tout redessiner ; on.panel() : seule l'attente d'une réponse a changé ; on.took(état d'avant, demande du
  // joueur) : juste avant de dessiner un nouvel état ; on.pace(partie en cours, ou null) : délai avant la prochaine lecture.
  function follow(el, jeu, on) {
    const say = el.querySelector('[data-say]');
    const room = { state: JSON.parse(el.dataset.state), busy: false, closed: false, say };
    let skew = room.state.now - performance.now();
    let timer = null;
    const live = () => (room.state.game && room.state.game.state !== 'done' ? room.state.game : null);
    room.clock = () => performance.now() + skew; // heure du serveur
    room.plan = () => {
      clearTimeout(timer);
      if (room.closed || (document.hidden && !live())) return;
      timer = setTimeout(() => look(), document.hidden ? 5000 : on.pace(live()));
    };
    room.act = async (body) => {
      if (room.busy) return;
      room.busy = true;
      clearTimeout(timer);
      on.panel();
      let r = null;
      try { r = await ask(jeu, body); } catch { write(say, LOST, true); }
      room.busy = false;
      if (room.closed) return;
      if (r) take(r, true); else { on.draw(); room.plan(); }
    };
    room.refresh = () => look(true);
    async function look(neuf = false) {
      if (room.busy || room.closed) return;
      clearTimeout(timer);
      const r = await ask(jeu, { action: 'etat', ...(neuf ? { neuf } : {}) }).catch(() => null);
      if (room.closed) return;
      if (r && !room.busy) take(r); else room.plan();
    }
    function take(r, mine = false) {
      if (r.now >= room.state.now) {
        const before = room.state;
        room.state = r;
        skew = Math.max(skew, r.now - performance.now());
        if (mine) write(say, r.error || r.note || '', !r.ok);
        on.took?.(before, mine);
        on.draw();
      }
      room.plan();
    }
    const wake = () => { if (!document.hidden) look(); };
    document.addEventListener('visibilitychange', wake);
    room.close = () => { room.closed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
    return room;
  }
  // Champ de mise et ses raccourcis (½, ×2, Max, mises rapides), retenu d'une visite à l'autre. limits() : { min, max, balance }.
  function betBox(form, jeu, limits, changed) {
    const bet = form.elements.namedItem('mise');
    bet.value = store.get(`${jeu}:mise`) || bet.value;
    const set = (v) => { bet.value = v; store.set(`${jeu}:mise`, v); changed(); };
    bet.addEventListener('input', () => set(bet.value));
    form.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const { min, max, balance } = limits();
      const now = readBet(bet.value, max) || 0;
      if (b.dataset.mise) set(b.dataset.mise);
      else if ('half' in b.dataset) set(String(Math.max(min, Math.floor(now / 2))));
      else if ('double' in b.dataset) set(String(Math.min(max, balance, now * 2)));
      else if ('max' in b.dataset) set(String(Math.min(max, balance)));
    });
    // Montant saisi, ou null s'il est illisible ou hors limites.
    return () => { const { min, max, balance } = limits(); const n = readBet(bet.value, Math.min(balance, max)); return n === null || n < min || n > max ? null : n; };
  }

  window.casinoKit = { fx, fanfare, h, img, fmt, signed, store, calm, ask, write, purse, jailed, broke, fresh, face, readBet, card, follow, betBox, casinoStats, liveStats, party, wonNames, wonSum, LOST };

  // ---------- la salle : parties récentes et compteurs « en jeu », relus tant que la page est regardée ----------
  const room = (() => {
    let timer = null;
    let feeds = [];
    let counts = [];
    async function look() {
      clearTimeout(timer);
      if (!feeds.length && !counts.length) return;
      timer = setTimeout(look, 6000);
      if (document.hidden) return;
      const r = await ask('blackjack', { action: 'salle' }).catch(() => null);
      if (!r?.ok) return;
      for (const body of feeds) {
        const html = r[body.dataset.feed];
        if (body.shown === html) continue;
        const known = new Set([...body.children].map((tr) => tr.dataset.at));
        body.innerHTML = html; // lignes écrites et échappées par le serveur (site/casino-views.js)
        if (body.shown !== undefined) for (const tr of body.children) if (tr.dataset.at && !known.has(tr.dataset.at)) tr.classList.add('new');
        body.shown = html;
      }
      for (const n of counts) { const c = r.live[n.dataset.live]; n.hidden = !c; n.textContent = c ? `${fmt(c)} en jeu` : ''; }
      for (const n of document.querySelectorAll('[data-bank-total]')) n.textContent = fmt(r.bank);
      pots(r.jackpots);
    }
    return { start(root, now) { clearTimeout(timer); feeds = [...root.querySelectorAll('[data-feed]')]; counts = [...root.querySelectorAll('[data-live]')]; if (feeds.length || counts.length) timer = setTimeout(look, now ? 0 : 3000); } };
  })();

  // Mode théâtre : le menu s'efface et la partie prend la largeur.
  function theatre(el) {
    const button = el.querySelector('[data-theatre]');
    if (!button) { document.body.classList.remove('theatre'); return; } // la boutique n'a pas de table
    const set = (on) => { document.body.classList.toggle('theatre', on); button.setAttribute('aria-pressed', String(on)); store.set('theatre', on ? '1' : ''); window.dispatchEvent(new Event('resize')); };
    set(store.get('theatre') === '1');
    button.addEventListener('click', () => set(!document.body.classList.contains('theatre')));
  }

  // Accueil : recherche et filtres des affiches.
  function home(el) {
    const input = el.querySelector('[data-filter]');
    if (!input) return { close() {} }; // l'accueil de L'Arène n'a que quatre jeux : ni recherche ni filtres
    const chips = [...el.querySelectorAll('[data-kind-filter]')];
    const key = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
    let kind = 'tous';
    function sift() {
      const q = key(input.value);
      let found = 0;
      for (const group of el.querySelectorAll('.cs-row-games')) {
        let n = 0;
        for (const li of group.querySelectorAll('li')) { li.hidden = !(key(li.dataset.name).includes(q) && (kind === 'tous' || li.dataset.kind.split(' ').includes(kind))); n += !li.hidden; }
        group.hidden = !n;
        found += n;
      }
      el.querySelector('[data-none]').hidden = found > 0;
    }
    input.addEventListener('input', sift);
    for (const chip of chips) {
      chip.addEventListener('click', () => {
        kind = chip.dataset.kindFilter;
        for (const c of chips) { c.classList.toggle('on', c === chip); c.setAttribute('aria-pressed', String(c === chip)); }
        sift();
      });
    }
    return { close() {} };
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
    const queued = []; // cases cliquées pendant qu'une autre s'ouvre : { body, tile }

    const ctx = {
      stage: $('[data-stage]'), user, rules, form, act, refresh: panel,
      later(body, tile) { if (!busy) return act(body); if (!queued.some((q) => q.body.n === body.n)) queued.push({ body, tile }); return null; },
      game: () => state.game,
      me: () => state.me,
      bet: () => parse(),
      tell: (text) => tell(text),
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
      if (body.action === 'jouer') window.sfx.play('chip');
      panel();
      // La partie finie s'efface dès le clic, sans attendre la banque.
      const reset = body.action === 'jouer' && jeu !== 'crash' && state.game?.state === 'done';
      if (reset) game.draw(null);
      let ok = false;
      try {
        const r = await send(body);
        ok = Boolean(r?.ok);
        if (ok && game.drop && !closed) await game.drop(r.game); // la bille tombe avant que le solde bouge
        // Mise refusée : la table reste vide. Réafficher une partie finie la rejouait, comme si on venait de reperdre ou de regagner,
        // y compris au refus suivant, la table déjà vide.
        if (body.action === 'jouer' && r && !r.ok && r.game?.state === 'done') r.game = null;
        if (r) apply(r);
        else if (reset) game.draw(state.game);
      } catch {
        tell(LOST, true);
        if (reset) game.draw(state.game);
      } finally {
        busy = false;
        if (!closed) { panel(); next(ok); }
      }
    }
    function next(ok) {
      const g = state.game;
      const q = queued.shift();
      if (!q) return;
      if (!ok || g?.state !== 'playing' || g.id !== q.body.id) { queued.length = 0; q.tile.classList.remove('wait'); return; }
      for (const item of [q, ...queued]) item.tile.classList.add('wait');
      act(q.body);
    }
    async function refresh() {
      const at = state;
      const r = await send({ action: 'etat', neuf: true }).catch(() => null);
      if (r && state === at && !busy) apply(r);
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
      // Au dice, une manche finie en remplace une autre : c'est son numéro qui la dit nouvelle. La cascade fête à l'arrivée de la bille.
      if (state.game?.state === 'done' && (before?.state !== 'done' || before.id !== state.game.id) && !game.spam) { ctx.rest(game.quick ? 150 : 350); party(ctx.stage, state.game.result.jackpots); }
      ended(before, state.game);
      draw();
    }
    const tell = (text, bad) => write(say, text, bad);
    // Son de fin, une fois par partie (le crash a les siens).
    let sounded = null;
    function ended(before, g) {
      if (jeu === 'crash' || g?.state !== 'done' || sounded === g.id || (before?.id === g.id && before.state === 'done')) return;
      sounded = g.id;
      const { outcome, net, jackpots } = g.result;
      if (outcome === 'boom' || outcome === 'fall') { window.sfx.play(outcome === 'boom' ? 'boom' : 'shatter'); fx.end(net, g.bet, { lost: true }); }
      else if (outcome === 'hit') return; // Poulet Pressé : le choc a déjà sonné, à l'impact
      else if (['cash', 'cap', 'clear', 'cross'].includes(outcome) && net > 0 && !jackpots) { window.sfx.play('cash'); fx.end(net, g.bet); }
      else fanfare(net, g.bet, { at: jeu === 'blackjack' ? 0.35 : 0, lost: ['lose', 'bust'].includes(outcome) || net < 0, jackpot: Boolean(jackpots) });
    }
    const money = purse(state.me, act);

    function wallet() {
      const { me } = state;
      money.draw(me);
      casinoStats($('[data-stats]'), me.stats);
    }

    // ---------- mise et bouton principal ----------
    const bet = form.elements.namedItem('mise');
    // Plus grosse mise que la banque accepte à ce jeu, avec les réglages choisis ; null si elle n'est pas connue.
    const most = () => {
      const m = state.me.most;
      return game.most ? game.most(m) : m && typeof m === 'object' ? m[(form.elements.namedItem('mines') || form.elements.namedItem('risque'))?.value] ?? null : m ?? null;
    };
    const parse = () => readBet(bet.value, Math.min(state.me.balance, rules.maxBet, most() ?? rules.maxBet));
    const setBet = (n) => { bet.value = String(Math.max(0, Math.min(rules.maxBet, Math.floor(n)))); store.set('mise', bet.value); tell(''); panel(); };
    const live = () => Boolean(state.game && state.game.state !== 'done');

    // Le jeu dit ce que fait le bouton : { text, run, off } ; sans rien, il lance une partie.
    function panel() {
      if (closed) return;
      const locked = game.locked ? game.locked(state.game) : live();
      for (const input of form.querySelectorAll('input, .cs-chip, .cs-mini')) input.disabled = locked;
      form.classList.toggle('locked', locked);
      // Le risque peint les cases : on n'en change pas tant que des billes tombent.
      if (game.spam) for (const input of form.querySelectorAll('[name=risque]')) input.disabled = flying > 0;
      const top = most();
      const limit = form.querySelector('[data-limit]');
      if (limit) {
        setText(limit, top === null ? '' : `Mise max : ${fmt(top)}`);
        limit.classList.toggle('over', top !== null && (readBet(bet.value, top) ?? 0) > top);
      }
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
        const again = game.verb || (state.game?.state === 'done' && jeu !== 'crash' ? 'Rejouer' : jeu === 'crash' ? 'Embarquer' : 'Jouer');
        const short = n !== null && n > state.me.balance;
        main = {
          text: n === null || n > rules.maxBet ? 'Mise invalide' : short ? broke(state.me) : n === 0 ? `${again} pour le fun` : `${again} · ${fmt(n)}`,
          run: start, off: n === null || n > rules.maxBet || short || rest > 0,
        };
      }
      setText(go, main.text);
      go.classList.toggle('cash', Boolean(main.cash));
      go.classList.toggle('busy', busy);
      go.disabled = Boolean(main.off) || (busy && !main.now);
      go.onpointerdown = main.now ? (e) => { if (e.button === 0 && !go.disabled) main.run(); } : null; // au crash, dès l'appui
      form.onsubmit = (e) => { e.preventDefault(); if (!go.disabled) main.run(); };
    }
    function start() {
      const body = { action: 'jouer', mise: bet.value };
      const count = form.elements.namedItem('mines');
      const auto = form.elements.namedItem('auto');
      if (count) body.mines = Number(count.value);
      const risk = form.elements.namedItem('risque');
      if (risk) body.risque = risk.value;
      if (jeu === 'dice') { body.chance = Number(form.elements.namedItem('chance').value); body.dessus = form.elements.namedItem('dessus').value; }
      const slot = form.elements.namedItem('machine');
      if (slot) body.machine = slot.value;
      if (auto) body.auto = auto.value;
      if (game.spam) volley(body); else act(body);
    }
    // Cascade : chaque clic lâche une bille sans attendre les précédentes. Le solde baisse de la mise au clic et remonte du gain
    // quand la bille se pose ; la dernière posée, on relit le vrai solde.
    const FLYING_MAX = 15;
    let flying = 0;
    let fired = 0;
    let landed = 0;
    const credit = (n) => { state = { ...state, me: { ...state.me, balance: state.me.balance + n } }; };
    async function volley(body) {
      if (flying >= FLYING_MAX) return;
      const stake = parse() ?? 0;
      flying += 1;
      const n = ++fired;
      window.sfx.play('chip');
      credit(-stake);
      wallet();
      panel();
      let r = null;
      try {
        r = await send(body);
        if (r?.ok && !closed) { await game.drop(r.game); party(ctx.stage, r.game.result.jackpots); }
      } catch { tell(LOST, true); }
      flying -= 1;
      if (closed) return;
      credit(r?.ok ? r.game.result.payout : stake); // refusée : la mise revient
      // Une réponse plus ancienne que celle déjà affichée ne rejoue ni son résultat ni son bilan.
      if (r?.ok && n > landed) { landed = n; apply({ ...r, me: { ...r.me, balance: state.me.balance } }); }
      else { if (r && !r.ok) tell(r.error, true); wallet(); panel(); }
      if (flying) return;
      const now = await send({ action: 'etat' }).catch(() => null);
      if (now?.me && !flying && !closed) { state = { ...state, me: now.me }; wallet(); panel(); }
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
    form.addEventListener('change', () => panel()); // le nombre de mines ou le risque change la mise max
    form.addEventListener('click', (e) => {
      const chip = e.target.closest('button');
      if (!chip || chip.disabled) return;
      if (chip.dataset.mise) setBet(Number(chip.dataset.mise));
      else if ('half' in chip.dataset) setBet((parse() || 0) / 2);
      else if ('double' in chip.dataset) setBet(Math.min(state.me.balance, (parse() || 0) * 2));
      else if ('max' in chip.dataset) setBet(Math.min(state.me.balance, most() ?? rules.maxBet));
    });

    draw();
    if (jailed(state.me)) tell(jailed(state.me), true);
    return { refresh, close() { closed = true; clearTimeout(poll); money.close(); game.close?.(); } };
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
        this.set(g.bet ? signed(r.net) : title, `${named ? `${title}. ` : ''}${r.phrase}${r.due ? ` La banque n’avait que ${fmt(r.payout)} sur ${fmt(r.due)}.` : ''}${r.jackpots ? ` ${wonNames(r.jackpots)} : +${fmt(wonSum(r.jackpots))}.` : ''}${r.no ? ` Replay n° ${r.no}.` : ''}`, LOSE.has(r.outcome) ? 'lose' : r.net > 0 || !g.bet ? 'win' : 'even');
      },
    };
  }

  // ---------- Mines ----------
  const BOMB = '<svg viewBox="0 0 48 48" aria-hidden="true"><g stroke="#0e1627" stroke-width="4" stroke-linecap="round"><path d="M24 5v38M5 24h38M10.5 10.5l27 27M37.5 10.5l-27 27"/></g><circle cx="24" cy="24" r="13" fill="#0e1627"/><circle cx="19.5" cy="19.5" r="3.6" fill="#ff9aaf"/></svg>';
  function minesGame(ctx) {
    const top = hud(ctx);
    const tiles = Array.from({ length: ctx.rules.mines.cells }, (_, n) => h('button', {
      type: 'button', class: 'cs-tile', on: () => {
        const g = ctx.game();
        if (!g || g.state !== 'playing' || g.picks.includes(n)) return;
        tiles[n].classList.add('wait');
        window.sfx.play('tap');
        ctx.later({ action: 'case', id: g.id, n }, tiles[n]);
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
    let found = 0;
    return {
      option() { if (!ctx.game() || ctx.game().state === 'done') idle(); },
      draw(g) {
        const over = g?.state === 'done';
        tiles.forEach((tile, n) => {
          const open = g?.picks.includes(n);
          const mine = over && g.board.includes(n);
          const kind = open ? 'safe' : mine ? (g.hit === n ? 'boom' : 'mine') : over ? 'rest' : '';
          const turned = last === g?.id && tile.dataset.kind !== kind; // ouverte à l'instant, pas au chargement
          if (turned && kind === 'safe') fx.pop(tile, sparks, '#59ffb0');
          if (turned && kind === 'boom') fx.pop(tile, shards(['#ff6f8c', '#ffb36b', '#2a0f1c']), '#ff5279');
          if (tile.dataset.kind !== kind || last !== g?.id) {
            tile.dataset.kind = kind;
            tile.replaceChildren();
            if (open || kind === 'rest') tile.append(img('roy.png'));
            else if (mine) tile.innerHTML = BOMB;
          }
          tile.classList.remove('wait');
          tile.disabled = !g || over || open;
          tile.setAttribute('aria-label', `Case ${n + 1}${open ? ', sûre' : mine ? ', mine' : ''}`);
        });
        board.classList.toggle('over', Boolean(over));
        if (g && !over && last === g.id && g.picks.length > found) window.sfx.play('gem', { n: g.picks.length });
        found = g ? g.picks.length : 0;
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

  // Stats en direct (Dice et machines à sous, les jeux à mode auto) : depuis l'ouverture de la page, ou la dernière remise à zéro.
  // Ouvert ou replié, retenu d'une visite à l'autre.
  function liveStats(key) {
    let totals;
    const svg = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
    const line = svg('polyline', { class: 'dc-line', fill: 'none' });
    const zero = svg('line', { class: 'dc-zero', x1: 0, x2: 200 });
    const graph = svg('svg', { viewBox: '0 0 200 70', preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Courbe des gains' });
    graph.append(zero, line);
    const cell = (label) => { const b = h('b', {}, '0'); return { b, el: h('div', {}, h('span', {}, label), b) }; };
    const profit = cell('Gains'); const wagered = cell('Misé'); const wonCount = cell('Gagnées'); const lostCount = cell('Perdues');
    const el = h('details', { class: 'dc-stats' }, h('summary', {}, 'Stats en direct'),
      h('div', { class: 'dc-grid' }, profit.el, wonCount.el, wagered.el, lostCount.el), graph,
      h('button', { type: 'button', class: 'cs-mini', on: () => { reset(); paint(); } }, 'Remettre à zéro'));
    el.open = store.get(key) === '1';
    el.addEventListener('toggle', () => store.set(key, el.open ? '1' : '0'));
    function reset() { totals = { net: 0, bet: 0, wins: 0, losses: 0, points: [0] }; }
    function paint() {
      profit.b.textContent = signed(totals.net);
      profit.b.className = totals.net > 0 ? 'up' : totals.net < 0 ? 'down' : '';
      wagered.b.textContent = fmt(totals.bet);
      wonCount.b.textContent = fmt(totals.wins);
      lostCount.b.textContent = fmt(totals.losses);
      const hi = Math.max(...totals.points, 1); const lo = Math.min(...totals.points, -1);
      const y = (v) => 66 - ((v - lo) / (hi - lo)) * 62;
      const n = Math.max(1, totals.points.length - 1);
      line.setAttribute('points', totals.points.map((v, i) => `${(i / n) * 200},${y(v).toFixed(1)}`).join(' '));
      zero.setAttribute('y1', y(0)); zero.setAttribute('y2', y(0));
      line.classList.toggle('down', totals.net < 0);
    }
    function add(net, bet, won) {
      totals.net += net;
      totals.bet += bet;
      totals[won ? 'wins' : 'losses'] += 1;
      totals.points.push(totals.net);
      if (totals.points.length > 400) totals.points.shift();
      paint();
    }
    reset(); paint();
    return { el, add };
  }

  // ---------- Dice ----------
  // Comptes en centièmes, comme src/dice.js : chance 4850 = 48,50 %, seuil « au-dessus » = 9999 − chance.
  function diceGame(ctx) {
    const { min, max, preset } = ctx.rules.dice;
    const form = ctx.form;
    const chanceField = form.elements.namedItem('chance');
    const sideField = form.elements.namedItem('dessus');
    const auto = form.querySelector('[data-auto]');
    const clamp = (c) => Math.max(min, Math.min(max, Math.round(c) || preset));
    const two = (n) => (n / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const mult = (c) => Math.floor(97_000_000 / c) / 10_000;
    let chance = clamp(Number(store.get('dice-chance')) || preset);
    let over = store.get('dice-side') !== 'under';
    const threshold = () => (over ? 9999 - chance : chance);

    const past = h('ul', { class: 'dc-past', 'aria-label': 'Derniers tirages' });
    // Un cube uni : le tirage sur la face avant. Il fait un tour à chaque lancer.
    const value = h('b', {});
    const cube = h('div', { class: 'dc-cube' }, h('i', { class: 'dc-face front' }, value), ...['back', 'right', 'left', 'top', 'bottom'].map((side) => h('i', { class: `dc-face ${side}` })));
    const die = h('div', { class: 'dc-die', hidden: true }, cube);
    let turns = 0;
    let rolled = null;
    const range = h('input', { type: 'range', class: 'dc-range', min: 0, max: 10000, step: 1, 'aria-label': 'Seuil' });
    const rail = h('div', { class: 'dc-rail' }, range, die);
    const scale = h('div', { class: 'dc-scale', 'aria-hidden': 'true' }, ...[0, 25, 50, 75, 100].map((n) => { const s = h('span', {}, String(n)); s.style.setProperty('--p', n / 100); return s; }));
    const net = h('p', { class: 'dc-net', role: 'status' });
    const field = (label, suffix, on) => {
      const input = h('input', { inputmode: 'decimal', autocomplete: 'off', maxlength: 8 });
      input.addEventListener('change', () => on(Number(input.value.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'))));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
      const name = h('span', {}, label);
      return { input, name, el: h('label', { class: 'dc-field' }, name, h('span', {}, input, suffix)) };
    };
    const multField = field('Multiplicateur', h('i', {}, '×'), (m) => set(m > 0 ? 9700 / m : preset));
    const swap = h('button', { type: 'button', class: 'dc-swap', 'aria-label': 'Passer au-dessus ou en dessous', title: 'Au-dessus / en dessous', on: () => { over = !over; set(chance); window.sfx.play('flip'); } }, '⇄');
    const cutField = field('Au-dessus de', swap, (t) => set(over ? 9999 - t * 100 : t * 100));
    const chanceBox = field('Chance de gagner', h('i', {}, '%'), (c) => set(c * 100));
    const fields = h('div', { class: 'dc-fields' }, multField.el, cutField.el, chanceBox.el);

    const stats = liveStats('dice-stats');
    ctx.stage.replaceChildren(past, h('div', { class: 'dc-board' }, scale, rail, net), fields, stats.el);

    // Réglages : un seul chiffre, la chance ; les trois cases et la barre en découlent.
    function paint() {
      const cut = threshold();
      range.value = cut;
      rail.style.setProperty('--cut', cut / 10000);
      rail.classList.toggle('under', !over);
      multField.input.value = mult(chance).toLocaleString('fr-FR', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
      cutField.name.textContent = over ? 'Au-dessus de' : 'En dessous de';
      cutField.input.value = two(cut);
      chanceBox.input.value = two(chance);
      chanceField.value = String(chance);
      sideField.value = over ? '1' : '0';
    }
    function set(c) {
      if (running) return;
      chance = clamp(c);
      store.set('dice-chance', chance);
      store.set('dice-side', over ? 'over' : 'under');
      paint();
      ctx.refresh();
    }
    let ticked = 0;
    range.addEventListener('input', () => {
      set(over ? 9999 - Number(range.value) : Number(range.value));
      if (performance.now() - ticked > 45) { ticked = performance.now(); window.sfx.play('count', { n: Math.round(chance / 400) }); }
    });
    paint();

    const place = (roll, win) => {
      die.hidden = false;
      die.style.setProperty('--p', roll / 10000);
      value.textContent = two(roll);
      if (rolled !== null && rolled !== roll) cube.style.setProperty('--turns', ++turns);
      rolled = roll;
      die.dataset.kind = win ? 'win' : 'lose';
    };
    function pills() {
      const list = ctx.me().history || [];
      if (!fresh(past, list)) return;
      past.replaceChildren(...list.map((t, i) => h('li', { class: `${t.win ? 'win' : ''}${i === list.length - 1 ? ' last' : ''}` }, two(t.roll))));
    }

    // ---------- mode automatique ----------
    let running = false;
    let stopping = false;
    let counted = null; // dernière partie comptée dans les stats
    const autoOn = () => form.elements.namedItem('mode').value === 'auto';
    const number = (name) => Math.max(0, Number(String(form.elements.namedItem(name).value).replace(/[\s\u00a0\u202f%]/g, '').replace(',', '.')) || 0);
    form.addEventListener('change', (e) => { if (e.target.name === 'mode') { auto.hidden = !autoOn(); ctx.refresh(); } });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    async function run(base) {
      if (running) return;
      running = true; stopping = false;
      const plan = { left: number('paris') || Infinity, win: number('hausse_gain'), loss: number('hausse_perte'), up: number('stop_gain'), down: number('stop_perte') };
      let stake = base;
      let total = 0;
      let why = '';
      ctx.refresh();
      while (plan.left > 0 && !stopping && ctx.stage.isConnected && !document.hidden) {
        const before = ctx.game()?.id;
        await ctx.act({ action: 'jouer', mise: String(stake), chance, dessus: over ? '1' : '0' });
        const g = ctx.game();
        if (!g || g.id === before) break; // refusée : le message dit pourquoi
        plan.left -= 1;
        total += g.result.net;
        if (plan.up && total >= plan.up) { why = `Arrêt : ${signed(total)} ROY, ton objectif est atteint.`; break; }
        if (plan.down && -total >= plan.down) { why = `Arrêt : ${signed(total)} ROY, ta limite de perte est atteinte.`; break; }
        const step = g.result.net > 0 ? plan.win : plan.loss;
        stake = step ? Math.min(ctx.rules.maxBet, Math.round(stake * (1 + step / 100))) : base;
        if (stake > ctx.me().balance) { why = 'Arrêt : ton solde ne couvre plus la mise suivante.'; break; }
        ctx.next = stake;
        ctx.refresh();
        await wait(350);
      }
      await wait(250); // le clic qui arrête ne relance pas
      running = false; ctx.next = null;
      if (!ctx.stage.isConnected) return;
      if (why) ctx.tell(why);
      ctx.refresh();
    }

    return {
      verb: 'Lancer',
      quick: true,
      locked: () => running,
      most: (bank) => (typeof bank === 'number' ? Math.floor(bank / (mult(chance) - 1)) : null),
      main() {
        range.disabled = running;
        swap.disabled = running;
        for (const f of [multField, cutField, chanceBox]) f.input.disabled = running;
        if (running) return { text: stopping ? 'Arrêt…' : `Arrêter · mise ${fmt(ctx.next ?? 0)}`, off: stopping, now: true, run: () => { stopping = true; ctx.refresh(); } };
        if (!autoOn()) return null;
        const bet = ctx.bet();
        if (bet === null) return { text: 'Mise invalide', off: true };
        return { text: bet > ctx.me().balance ? 'Pas assez de ROY' : `Lancer l’auto · ${bet ? fmt(bet) : 'fun'}`, off: bet > ctx.me().balance, run: () => { ctx.next = bet; run(bet); } };
      },
      async drop(g) {
        net.textContent = '';
        place(g.roll, g.result.outcome === 'win');
        window.sfx.play('pop');
        window.sfx.play('land', { at: 0.42 });
        if (!calm.matches) await wait(470);
        const win = g.result.outcome === 'win';
        fx.pop(die, { ...sparks, colors: win ? sparks.colors : ['#ff6f8c', '#fff'], n: win ? 16 : 8 }, win ? '#59ffb0' : '#ff5279');
      },
      draw(g) {
        pills();
        if (!g || g.state !== 'done') return;
        place(g.roll, g.result.outcome === 'win');
        net.textContent = g.result.net > 0 ? `+${fmt(g.result.net)} ROY` : g.result.net < 0 ? `−${fmt(-g.result.net)} ROY` : g.result.outcome === 'win' ? 'Gagné, pour le fun' : 'Perdu';
        net.dataset.kind = g.result.outcome;
        if (counted === g.id) return;
        counted = g.id;
        stats.add(g.result.net, g.bet, g.result.outcome === 'win');
      },
      close() { stopping = true; },
    };
  }

  // ---------- Cascade ----------
  // Dessin en 260 × 236 : après r rangées, dont k rebonds à droite, la bille est en (130 + (2k − r) × 10, 18 + r × 16).
  function cascadeGame(ctx) {
    const top = hud(ctx);
    const { rows, slots, labels } = ctx.rules.cascade;
    const radios = ctx.form.elements.namedItem('risque');
    const svg = (tag, attrs, ...kids) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      el.append(...kids);
      return el;
    };
    const at = (r, k) => [130 + (2 * k - r) * 10, 18 + r * 16];
    const pins = [];
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k <= r; k++) {
        const [x, y] = at(r, k);
        pins.push(svg('ellipse', { class: 'cs-shade', cx: x + 0.6, cy: y + 7.8, rx: 3, ry: 1.3 }), svg('circle', { class: 'cs-pin', cx: x, cy: y + 5, r: 2.7 }));
      }
    }
    // Le décor de l'affiche : billes et clous en volume, plateau translucide, mascotte, pièces et étincelles.
    const glossy = (id, ...stops) => svg('radialGradient', { id, cx: '35%', cy: '30%', r: '78%' }, ...stops.map(([offset, color]) => svg('stop', { offset, 'stop-color': color })));
    const spark = (x, y, size) => svg('path', { class: 'cs-spark', transform: `translate(${x} ${y}) scale(${size})`, d: 'M0-20C2-6 6-2 16 0C6 2 2 6 0 20C-2 6-6 2-16 0C-6-2-2-6 0-20Z' });
    const coin = (x, y, s) => svg('image', { href: '/static/roy.png', x, y, width: s, height: s });
    const scenery = [
      svg('defs', {}, glossy('cs-peg', [0, '#fff'], [0.35, '#ffc4e2'], [1, '#e02a86']), glossy('cs-gold', [0, '#ffe9b0'], [0.35, '#ffbd2e'], [1, '#d96f0a'])),
      svg('path', { class: 'cs-plate', d: 'M117 14H143L256 204H4Z' }),
      ...[[117, 14, 3.4], [143, 14, 3.4], [4, 204, 4.6], [256, 204, 4.6]].map(([x, y, r]) => svg('circle', { class: 'cs-knob', cx: x, cy: y, r })),
      svg('image', { href: '/static/mascotte-cascade.webp', x: -8, y: 6, width: 96, height: 58 }),
      coin(226, 22, 19), coin(196, 6, 11), coin(236, 74, 9),
      spark(212, 52, 0.3), spark(84, 16, 0.22), spark(14, 92, 0.26), spark(250, 118, 0.18),
    ];
    const cups = slots[ctx.rules.cascade.risk].map((m, k) => {
      const [x, y] = at(rows, k);
      const text = svg('text', { x, y: y + 9 });
      const tier = Math.ceil((Math.abs(k - rows / 2) / (rows / 2)) * 3); // 0 au centre, 3 aux bords
      const box = (cls, dy, height) => svg('rect', { class: cls, x: x - 9.3, y: y + dy, width: 18.6, height, rx: 3.6 });
      return { text, el: svg('g', { class: `cs-cup t${tier}` }, box('side', 2, 15), box('face', -1, 14.4), svg('rect', { class: 'shine', x: x - 7, y: y + 0.2, width: 14, height: 2.6, rx: 1.3 }), text) };
    });
    const ball = svg('circle', { class: 'cs-ball', r: 5, cx: 0, cy: 0 });
    const board = svg('svg', { class: 'cs-cascade-board', viewBox: '0 0 260 230', role: 'img', 'aria-label': 'Clous et cases' }, ...scenery, ...pins, ...cups.map((c) => c.el), ball);
    ctx.stage.replaceChildren(top.el, board);
    let flying = 0; // billes en train de tomber
    const place = (x, y) => { ball.style.transform = `translate(${x}px, ${y}px)`; };
    const rest = (slot) => { const [x, y] = at(rows, slot); return [x, y - 7]; }; // posée sur sa case, sans cacher le montant
    const paint = (risk) => cups.forEach(({ text }, k) => { text.textContent = slots[risk][k].toLocaleString('fr-FR'); });
    const light = (slot) => cups.forEach(({ el }, k) => el.classList.toggle('hit', k === slot));
    const idle = () => {
      paint(radios.value);
      light(-1);
      place(...at(0, 0));
      ball.classList.remove('gone');
      top.set(`jusqu’à ${times(slots[radios.value][0])}`, `risque ${labels[radios.value].toLowerCase()} : les bords paient le plus`);
    };
    radios.value = store.get('risque') && slots[store.get('risque')] ? store.get('risque') : radios.value;
    ctx.form.addEventListener('change', (e) => { if (e.target.name === 'risque' && !flying) { store.set('risque', radios.value); idle(); } });
    idle();
    return {
      verb: 'Lâcher',
      spam: true,
      locked: () => false,
      async drop(g) {
        if (!flying) { light(-1); top.set('…', 'La bille tombe'); }
        flying += 1;
        paint(g.risk);
        ball.style.display = 'none';
        const falling = svg('circle', { class: 'cs-ball', r: 5, cx: 0, cy: 0 }); // chaque bille a la sienne
        board.append(falling);
        let k = 0;
        const points = [at(0, 0)];
        g.path.forEach((step, r) => { k += step; points.push(at(r + 1, k)); });
        const end = rest(k);
        points[points.length - 1] = end;
        if (!calm.matches) {
          // Un petit rebond entre deux clous : on remonte avant de tomber.
          const frames = [];
          points.forEach(([x, y], i) => {
            frames.push({ transform: `translate(${x}px, ${y}px)`, easing: 'ease-out' });
            const next = points[i + 1];
            if (next) frames.push({ transform: `translate(${(x + next[0]) / 2}px, ${y - 4}px)`, easing: 'ease-in' });
          });
          const fall = falling.animate(frames, { duration: 2200, fill: 'forwards' });
          if (flying <= 3) g.path.forEach((_, r) => window.sfx.play('pin', { at: (r * 2.2) / g.path.length, n: Math.abs(2 * g.path.slice(0, r).reduce((a, b) => a + b, 0) - r) }));
          window.sfx.play('land', { at: 2.15 });
          await Promise.race([fall.finished, new Promise((r) => setTimeout(r, 2600))]).catch(() => {});
        }
        falling.remove();
        flying -= 1;
        const cup = cups[k].el;
        const high = g.result.mult > 1;
        cup.animate?.([{ translate: '0 0' }, { translate: '0 5px' }, { translate: '0 0' }], { duration: 220 });
        fx.pop(cup, { ...sparks, colors: high ? ['#ffd75e', '#fff', '#ff8fc8'] : ['#9fd8ff', '#fff'], n: high ? 18 : 6, speed: high ? 220 : 110 }, high ? '#ffd75e' : null);
      },
      draw(g) {
        if (!g || g.state !== 'done') { if (!flying) idle(); return; }
        ball.style.display = flying ? 'none' : '';
        paint(g.risk);
        light(g.slot);
        place(...rest(g.slot));
        top.result(g, times(g.result.mult));
      },
      main: () => null,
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
    let crossed = null; // { id, n } : rangées déjà entendues
    return {
      draw(g) {
        if (g && g.state === 'playing' && crossed?.id === g.id && g.steps.length > crossed.n) window.sfx.play('glass', { n: g.steps.length });
        const crossedNow = Boolean(g) && crossed?.id === g.id; // suivie depuis la page, pas relue au chargement
        crossed = g ? { id: g.id, n: g.steps.length } : null;
        const over = g?.state === 'done';
        const at = g ? g.steps.length : -1;
        rows.forEach(({ panes, el }, i) => {
          el.classList.toggle('now', Boolean(g) && !over && i === at);
          panes.forEach((pane, s) => {
            const walked = g && g.steps[i] === s;
            const fell = over && g.fell === s && i === at;
            const kind = fell ? 'fell' : walked ? (i === at - 1 && g.result?.fell == null ? 'here' : 'walked') : over ? (g.solid[i] === s ? 'solid' : 'weak') : '';
            if (pane.dataset.kind !== kind) {
              if (g && crossedNow && kind === 'here') fx.pop(pane, { ...sparks, colors: ['#8fe6ff', '#fff', '#ffd75e'] }, '#8fe6ff');
              if (g && crossedNow && kind === 'fell') fx.pop(pane, shards(['#bfefff', '#8fd3ff', '#fff']), '#bfefff');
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
  // ---------- Plus haut ou plus bas ----------
  function hiloGame(ctx) {
    const top = hud(ctx);
    const big = h('div', { class: 'hl-card' });
    const trail = h('div', { class: 'hl-trail', 'aria-label': 'Cartes sorties' });
    const sides = ['up', 'down'].map((cote) => {
      const name = h('b', {}, cote === 'up' ? 'Plus haut' : 'Plus bas');
      const odds = h('small', {}, '');
      const el = h('button', { type: 'button', class: `hl-side ${cote}`, on: () => {
        const g = ctx.game();
        if (g?.state === 'playing') ctx.act({ action: 'choisir', id: g.id, cote });
      } }, h('i', { 'aria-hidden': 'true' }, cote === 'up' ? '▲' : '▼'), name, odds);
      return { cote, el, name, odds };
    });
    ctx.stage.replaceChildren(top.el, h('div', { class: 'hl-table' }, sides[0].el, big, sides[1].el), trail);
    const TITLES = { cash: 'Encaissé', cap: 'Plafond atteint', lose: 'Raté', refund: 'Mise rendue' };
    let seen = null; // « partie:nombre de cartes » déjà dessiné
    return {
      draw(g) {
        const playing = g?.state === 'playing';
        const last = g ? g.cards[g.cards.length - 1] : null;
        const key = g ? `${g.id}:${g.cards.length}` : '';
        if (key !== seen) {
          const drew = seen !== null && g;
          if (drew) window.sfx.play('card');
          seen = key;
          big.replaceChildren(card(last));
          if (drew) { big.firstChild.classList.add('flip'); if (g.picks && g.result?.outcome !== 'lose') fx.pop(big, sparks, '#59ffb0'); }
          trail.replaceChildren(...(g ? g.cards.slice(0, -1).slice(-7) : []).map(card));
        }
        for (const { cote, el, name, odds } of sides) {
          const s = g?.sides?.[cote];
          name.textContent = s ? s.label : cote === 'up' ? 'Plus haut' : 'Plus bas';
          odds.textContent = playing && s ? `${times(s.mult)} · ${s.wins} sur 13` : '';
          el.disabled = !playing;
        }
        if (!g) top.set('A → K', 'Joue : la première carte sort, puis tu devines la suivante.');
        else if (g.state === 'done') top.result(g, TITLES[g.result.outcome]);
        else top.set(times(g.picks ? g.mult : 1), g.picks ? `${g.picks} bonne${g.picks > 1 ? 's' : ''} réponse${g.picks > 1 ? 's' : ''}` : 'Plus haut ou plus bas ?');
      },
      main(g) {
        if (!g || g.state === 'done') return null;
        if (!g.picks) return { text: 'Devine la carte', off: true };
        return { text: g.bet ? `Encaisser ${fmt(g.cash)}` : 'Encaisser', cash: true, run: () => ctx.act({ action: 'encaisser', id: g.id }) };
      },
    };
  }

  function blackjackGame(ctx) {
    const top = hud(ctx);
    const dealer = h('div', { class: 'cs-cards' });
    const dealerTotal = h('span', { class: 'cs-total' });
    const mine = h('div', { class: 'cs-hands' });
    ctx.stage.replaceChildren(
      h('div', { class: 'cs-seat' }, h('span', { class: 'cs-who' }, 'Croupier', dealerTotal), dealer),
      top.el,
      h('div', { class: 'cs-seat you' }, mine),
    );
    const TITLES = { win: 'Gagné', blackjack: 'Blackjack', push: 'Égalité', lose: 'Perdu', bust: 'Sauté' };
    // Ne redonne que les cartes nouvelles ; la carte cachée se retourne sur place.
    function deal(box, cards, hidden = 0, delay = 0) {
      const keys = [...cards.map((c) => c.r + c.s), ...Array(hidden).fill('?')];
      const had = [...box.children].map((n) => n.dataset.k);
      const was = [...box.children].map((n) => n.offsetLeft);
      while (box.children.length > keys.length) box.lastChild.remove();
      keys.forEach((k, i) => {
        if (had[i] === k) return;
        const node = card(cards[i]);
        node.dataset.k = k;
        const turns = had[i] === '?' || (k === '?' && had[i] !== undefined); // un dos qui se découvre, ou une carte qu'on retourne
        node.classList.add(turns ? 'flip' : 'deal');
        node.style.animationDelay = turns ? '0s' : `${delay + (had.length ? 0 : i * 0.16)}s`;
        window.sfx.play(turns ? 'flip' : 'card', { at: turns ? 0 : delay + (had.length ? 0 : i * 0.16) });
        if (box.children[i]) box.children[i].replaceWith(node); else box.append(node);
      });
      // La rangée reste centrée : les cartes déjà là glissent à leur nouvelle place au lieu de sauter.
      if (!calm.matches) [...box.children].forEach((node, i) => {
        const dx = i < was.length ? was[i] - node.offsetLeft : 0;
        if (dx) node.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 260, easing: 'ease-out' });
      });
    }
    const total = (x) => (x.soft && x.total < 21 ? `${x.total} souple` : String(x.total));
    let last = null;
    return {
      draw(g) {
        // D'une partie à la table en attente (dos) puis à la suivante, les cartes se retournent sur place : rien n'est retiré.
        if (g && last !== null && last !== g.id) { dealer.replaceChildren(); mine.replaceChildren(); }
        last = g?.id ?? null;
        if (!g) {
          deal(dealer, [], 2);
          while (mine.children.length > 1) mine.lastChild.remove();
          if (!mine.firstChild) mine.append(h('div', { class: 'cs-hand' }, h('div', { class: 'cs-cards' }), h('span', { class: 'cs-who' })));
          const box = mine.firstChild;
          deal(box.firstChild, [], 2);
          box.dataset.kind = '';
          box.classList.remove('active', 'idle');
          box.lastChild.replaceChildren();
          dealerTotal.textContent = '';
          top.set('21', 'Blackjack payé 3 pour 2. Le croupier tire sur 17 souple.');
          return;
        }
        const over = g.state === 'done';
        deal(dealer, g.dealer.cards, g.dealer.hidden, 0.1);
        dealerTotal.textContent = total(g.dealer);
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
    const past = h('ol', { class: 'cs-past', 'aria-label': 'Derniers crashs' });
    const showPast = (all = []) => past.replaceChildren(...all.map((m) => h('li', { class: m >= 2 ? 'high' : null }, times(m))));
    const sky = h('div', { class: 'cs-flight' }, canvas, h('div', { class: 'cs-readout' }, big, small));
    ctx.stage.replaceChildren(past, sky, list);
    const pen = canvas.getContext('2d');
    const coin = img('cum.png');
    const drop = img('roy.png');
    const stars = Array.from({ length: 46 }, (_, i) => [((i * 73) % 97) / 97, ((i * 41) % 89) / 89, 0.5 + (i % 3) * 0.45]);
    let skew = ctx.now() - performance.now(); // heure du serveur moins la nôtre : la plus grande mesure est la moins retardée par le réseau
    let source = null;
    let raf = 0;
    let retry = null;
    let bits = [];
    let boomAt = 0;
    let drawn = 1; // multiplicateur affiché, celui qu'on paie au clic
    let counted = 0; // dernière seconde d'embarquement entendue
    let asked = 0; // multiplicateur déjà porté sur le bouton
    let area = { w: 0, h: 0 }; // taille du ciel, relue seulement quand elle change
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
      showPast(d.past);
      if (before && g && before.id === g.id) {
        if (before.state === 'boarding' && g.state === 'flying') window.sfx.play('launch');
        if (g.players.length > before.players.length) window.sfx.play('join');
        // Quelqu'un d'autre vient d'encaisser.
        if (g.state === 'flying' && g.players.some((p) => p.id !== ctx.user && p.cashed !== null && before.players.find((q) => q.id === p.id)?.cashed === null)) window.sfx.play('pop');
      }
      if (g?.state === 'done' && before && before.id === g.id && before.state !== 'done') {
        window.sfx.engine(null);
        window.sfx.play('boom', { vol: 0.8 });
        const p = mineIn(g);
        if (p) fanfare(p.payout - p.bet, p.bet, { at: 0.45, lost: p.cashed === null });
      }
      if (g?.state === 'done' && before && before.id === g.id && before.state !== 'done') {
        ctx.rest(600);
        if (!g.result.early && g.result.crash < 100) explode();
        ctx.reload(); // solde et bilan à jour
      }
      render(g);
      ctx.refresh();
    }

    // Trajectoire : le temps en largeur, le multiplicateur en hauteur ; la vue recule quand ça monte.
    function view(t) {
      const { w, h: hgt } = area;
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
      pen.font = '600 11px "Plus Jakarta Sans", sans-serif'; pen.textBaseline = 'middle';
      const gap = [0.25, 0.5, 1, 2, 5, 10, 25, 50].find((s) => (v.mMax - 1) / s <= 4.5) || 50;
      for (let m = 1; m <= v.mMax; m += gap) {
        const y = v.y(m);
        pen.strokeStyle = '#ffffff14'; pen.lineWidth = 1; pen.beginPath(); pen.moveTo(40, y); pen.lineTo(v.w, y); pen.stroke();
        pen.fillStyle = '#b4bac8'; pen.fillText(`×${m.toLocaleString('fr-FR')}`, 8, y);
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
      const kind = (k) => { if (sky.dataset.kind !== k) sky.dataset.kind = k; };
      if (g?.state === 'boarding') {
        const left = Math.max(0, g.launchAt - clock());
        setText(big, `${Math.ceil(left / 1000)} s`);
        const s = Math.ceil(left / 1000);
        if (s !== counted && s <= 3 && s > 0 && mineIn(g)) window.sfx.play('tick');
        counted = s;
        window.sfx.engine(null);
        setText(small, 'avant le décollage');
        kind('board');
        paint(0);
      } else if (g?.state === 'flying') {
        const t = Math.max(0, clock() - g.flyAt);
        drawn = Math.min(100, multAt(t));
        setText(big, times(drawn));
        const p = mineIn(g);
        // Gain pris : la fusée se tait, même si la manche continue pour les autres.
        window.sfx.engine(p && (p.cashed !== null || sent?.id === g.id) ? null : drawn);
        setText(small, p ? (p.cashed !== null ? `Encaissé à ${times(p.cashed)}` : p.auto ? `Encaissement auto à ${times(p.auto)}` : 'Encaisse avant le crash') : 'En vol');
        kind(p && p.cashed !== null ? 'out' : 'fly');
        paint(t);
        if (p && p.cashed === null && asked !== drawn) { asked = drawn; ctx.refresh(); }
      } else if (g) {
        window.sfx.engine(null); // la fin peut arriver par la réponse à « Encaisser », pas seulement par le flux
        const r = g.result;
        setText(big, times(r.crash));
        setText(small, r.early ? `Ça allait crasher là. ${r.phrase}` : r.phrase);
        kind(r.early ? '' : r.crash >= 100 ? 'out' : 'dead');
        paint(DOUBLE_MS * Math.log2(Math.max(1.0001, r.crash)), !r.early);
        if (!bits.length) return;
      } else {
        window.sfx.engine(null);
        setText(big, '×1,00');
        setText(small, 'Embarque pour lancer une manche');
        kind('');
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
          face(p),
          h('span', {}, p.id === ctx.user ? 'Toi' : p.name || 'Quelqu’un'),
          h('strong', {}, p.cashed !== null ? `${times(p.cashed)} · ${signed(p.payout - p.bet)}` : over ? signed(-p.bet) : `${p.bet ? fmt(p.bet) : 'pour le fun'}${p.auto ? ` · auto ${times(p.auto)}` : ''}${p.limit ? ` · max ${times(p.limit)}` : ''}`)))
          : [h('li', { class: 'none' }, 'Personne à bord')]));
      }
      frame();
    }

    const resize = new ResizeObserver(() => { area = { w: canvas.clientWidth, h: canvas.clientHeight }; frame(); });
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
          window.sfx.play('cash');
          fx.pop(ctx.stage.querySelector('.cs-readout'), { kind: 'coin', n: 16, speed: 260, size: 7, gravity: 600, up: 140, life: 0.9 }, '#7dffb0');
          ctx.crashCash(drawn).finally(() => { if (sent === click) { sent = null; ctx.refresh(); } });
          ctx.refresh();
        } };
      },
      close() { window.sfx.engine(null); source?.close(); clearTimeout(retry); cancelAnimationFrame(raf); resize.disconnect(); },
    };
  }

  const GAMES = { slots: window.casinoSlots, cascade: cascadeGame, dice: diceGame, mines: minesGame, pont: pontGame, poulet: window.casinoPoulet, hilo: hiloGame, blackjack: blackjackGame, crash: crashGame };
})();
