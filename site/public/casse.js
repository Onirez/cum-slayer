'use strict';
// Casse de la banque : dessine l'équipe et chaque étape, et envoie les intentions du joueur à /casino/api. Le serveur
// (site/casse.js) vérifie tout ; la page relit le casse à intervalle court, car les autres jouent d'ici ou de Discord.
(() => {
  const { h, fmt, signed, store, ask, write, purse, fresh, face, readBet, LOST } = window.casinoKit;
  // Planche d'objets /static/casse.webp, 7 par ligne.
  const OBJECTS = ['cerveau', 'hacker', 'bras', 'chauffeur', 'porte', 'aeration', 'egouts', 'parking', 'toit', 'foncer', 'ruelles', 'lacher', 'partager', 'surveiller',
    'trahir', 'chien', 'courant', 'badge', 'garde', 'reserve', 'helico', 'chaud', 'froid', 'alarme', 'sac'];
  function icon(name, cls = '') {
    const i = OBJECTS.indexOf(name);
    const el = h('i', { class: `ca-i ${cls}`, 'aria-hidden': 'true' });
    el.style.setProperty('--x', i % 7);
    el.style.setProperty('--y', Math.floor(i / 7));
    return el;
  }
  const DOORS = ['porte', 'aeration', 'egouts', 'parking', 'toit'];
  const TRACK = [['lobby', 'Équipe'], ['reperage', 'Repérage'], ['coffre', 'Coffre'], ['fuite', 'Fuite'], ['partage', 'Partage']];
  const STEPS = { reperage: 'Repérage', imprevu: 'Imprévu', coffre: 'Coffre', fuite: 'Fuite' };
  const CHOICES = { share: ['partager', 'Partager'], watch: ['surveiller', 'Surveiller'], betray: ['trahir', 'Trahir'] };
  const pct = (x) => `${Math.round(x * 100)} %`;

  window.openCasse = (el) => {
    const $ = (s) => el.querySelector(s);
    const user = el.dataset.user;
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const [go, setup, moves, say, stats] = ['go', 'setup', 'moves', 'say', 'stats'].map((n) => $(`[data-${n}]`));
    const bet = form.elements.namedItem('mise');
    const track = h('ol', { class: 'ca-track', 'aria-label': 'Étapes' }, ...TRACK.map(([, name]) => h('li', {}, name)));
    const clock = h('time', { class: 'ca-clock' });
    const main = h('div', { class: 'ca-main' });
    const crew = h('ul', { class: 'ca-crew', 'aria-label': 'Équipe' });
    const past = h('ol', { class: 'ca-past', 'aria-label': 'Ce qui s’est passé' });
    $('[data-stage]').replaceChildren(h('div', { class: 'ca-top' }, track, clock), main);
    say.before(crew, past);
    let state = JSON.parse(el.dataset.state);
    let skew = state.now - performance.now();
    let closed = false;
    let busy = false;
    let timer = null;
    let rest = 0;
    let role = store.get('casse:role') || 'cerveau';
    let refusal = ''; // raison affichée de ne pas pouvoir jouer (prison, coffre sous bonne garde…)

    // ---------- serveur ----------
    async function act(body) {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      panel();
      let r = null;
      try { r = await ask('casse', body); } catch { write(say, LOST, true); }
      busy = false;
      if (closed) return;
      if (r) take(r, true); else draw();
    }
    const play = (action, more) => () => act({ action, id: state.game.id, ...more });
    async function look() {
      if (busy || closed) return;
      const r = await ask('casse', { action: 'etat' }).catch(() => null);
      if (closed) return;
      if (r && !busy) take(r); else plan();
    }
    function take(r, mine = false) {
      if (r.now < state.now) { plan(); return; }
      const before = state.game;
      state = r;
      skew = Math.max(skew, r.now - performance.now());
      if (before && before.state !== 'done' && !r.game) write(say, before.inside ? 'Le bot a redémarré : casse annulé, ta mise est rendue.' : '', true);
      else if (mine) write(say, r.error || r.note || '', !r.ok);
      if (r.game?.state === 'done' && before?.state !== 'done') rest = performance.now() + 900;
      draw();
      if (r.game?.inside && before?.state !== r.game.state && innerWidth <= 720) scrollTo({ top: 0 });
    }
    function plan() {
      clearTimeout(timer);
      const g = state.game;
      const live = g && g.state !== 'done';
      if (closed || (document.hidden && !live)) return;
      timer = setTimeout(look, document.hidden ? 5000 : live ? (g.inside ? 900 : 1500) : 4000);
    }
    const wake = () => { if (!document.hidden) look(); };
    document.addEventListener('visibilitychange', wake);

    // ---------- étapes ----------
    const member = (id) => state.game.team.find((p) => p.id === id);
    const nameOf = (id) => (id === user ? 'Toi' : member(id)?.name || 'Quelqu’un');
    const voters = (ids) => (ids.length ? h('span', { class: 'ca-votes', title: ids.map(nameOf).join(', ') }, ...ids.map((id) => face(member(id)))) : null);
    // Une carte à choisir : dessin, nom, détail, votes.
    function card({ pic, name, text, votes = [], on = votes.includes(user), off, run, cls = '' }) {
      return h('button', { type: 'button', class: `ca-card ${cls}${on ? ' on' : ''}`, disabled: Boolean(off), 'aria-pressed': on ? 'true' : null, on: run }, icon(pic), h('b', {}, name), text ? h('small', {}, text) : null, voters(votes));
    }
    const cards = (list, cls = '') => h('div', { class: `ca-cards ${cls}` }, ...list);
    const head = (title, text) => h('header', { class: 'ca-head' }, h('h2', {}, title), text ? h('p', {}, text) : null);
    const vault = (open, ...inside) => h('div', { class: `ca-vault${open ? ' open' : ''}` }, ...inside);
    const clueText = (g) => (g.clue ? h('p', { class: 'ca-clue' }, icon('surveiller'), h('span', {}, h('b', {}, 'Ton indice secret'), `${g.clue[0].toUpperCase()}${g.clue.slice(1)}. Dis-le à ton équipe.`)) : null);

    // Rôles : ceux de l'équipe, ou celui qu'on va prendre.
    function roles(g) {
      const open = !g || g.state === 'lobby';
      const taken = (k) => g?.team.find((p) => p.role === k);
      if (open && !g?.inside && taken(role)) role = rules.roles.find((r) => !taken(r.key))?.key || role;
      return cards(rules.roles.map((r) => {
        const p = taken(r.key);
        return card({
          pic: r.key, name: r.name, text: p ? `${nameOf(p.id)} · ${fmt(p.stake)}` : r.bonus, votes: p ? [p.id] : [], cls: 'role', on: p ? p.id === user : !g?.inside && role === r.key, off: Boolean(p) || !open,
          run: () => { if (g?.inside) { act({ action: 'role', id: g.id, role: r.key }); return; } role = r.key; store.set('casse:role', role); draw(); },
        });
      }), 'four');
    }
    const STAGES = {
      none: () => [h('div', { class: 'ca-hero' }, vault(false), h('div', {}, head('La banque cûm slayer', 'Monte une équipe de deux à quatre. Choisis ton rôle, les autres te rejoignent d’ici ou de Discord.'),
        h('dl', { class: 'ca-facts' }, h('div', {}, h('dt', {}, 'Dans le coffre'), h('dd', {}, fmt(state.me.bank))), h('div', {}, h('dt', {}, 'Alarme'), h('dd', {}, `${state.alarm}/5`))))), roles(null)],
      lobby: (g) => {
        const alone = g.team.length < rules.minTeam;
        return [h('div', { class: 'ca-hero' }, vault(false), h('div', {}, head(g.kind === 'code' ? 'Coffre à code' : 'Coffre à percer', g.kind === 'code' ? 'Trois chiffres différents à trouver, chacun son tour.' : 'Un point faible caché à percer, chacun son tour.'),
          h('dl', { class: 'ca-facts' }, h('div', {}, h('dt', {}, 'Butin'), h('dd', {}, alone ? '—' : fmt(g.loot))), h('div', {}, h('dt', {}, 'Chances, bien joué'), h('dd', {}, alone ? '—' : pct(g.chance))),
            h('div', {}, h('dt', {}, g.kind === 'code' ? 'Essais' : 'Mèches'), h('dd', {}, g.tries)), h('div', {}, h('dt', {}, 'Alarme'), h('dd', {}, `${state.alarm}/5`))))), roles(g)];
      },
      reperage: (g) => [head('Par où on entre ?', 'Deux entrées sur cinq sont gardées. Votez pour la vôtre.'), cards(g.options.map((votes, n) => (n === g.spotted
        ? card({ pic: 'garde', name: rules.doors[n], text: 'Garde repéré', off: true, cls: 'bad' })
        : card({ pic: DOORS[n], name: rules.doors[n], votes, off: !g.inside, run: play('porte', { n }) }))), 'five')],
      imprevu: (g) => [h('div', { class: 'ca-event' }, icon(g.event), head(g.name, `${g.text} Votez.`)),
        h('div', { class: 'ca-choices' }, ...g.options.map((o, n) => h('button', { type: 'button', class: `ca-choice${o.votes.includes(user) ? ' on' : ''}`, disabled: !g.inside, on: play('reaction', { n }) }, h('b', {}, o.name), h('small', {}, o.effect), voters(o.votes))))],
      coffre: (g) => {
        const mine = g.turn === user;
        const left = g.max - g.tries.length;
        const what = g.kind === 'code' ? 'essai' : 'mèche';
        const title = head(mine ? 'À toi de jouer' : `Au tour de ${nameOf(g.turn)}`, `Encore ${left} ${what}${left > 1 ? 's' : ''}.`);
        if (g.kind === 'code') {
          const known = new Map(); // ce qu'on sait de chaque chiffre
          for (const t of g.tries) t.value?.forEach((d, i) => known.set(d, Math.max(known.get(d) ?? 0, t.hint[i])));
          const row = (value, hint, cls = '') => h('li', { class: cls }, ...Array.from({ length: rules.codeLen }, (_, i) => h('b', { 'data-h': hint ? hint[i] : null }, value?.[i] ?? '')));
          return [title, h('div', { class: 'ca-safe' },
            vault(false, h('ol', { class: 'ca-tries' }, ...g.tries.map((t) => (t.value ? row(t.value, t.hint) : h('li', { class: 'miss' }, 'Tour passé'))), row(g.entry, null, 'now'))),
            h('div', { class: 'ca-side' }, clueText(g),
              h('div', { class: 'ca-pad', role: 'group', 'aria-label': 'Clavier du coffre' }, ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((n) => h('button', { type: 'button', 'data-h': known.has(n) ? known.get(n) : null, disabled: !mine || g.entry.includes(n), on: play('chiffre', { n }) }, n)),
                h('button', { type: 'button', class: 'wide', disabled: !mine || !g.entry.length, on: play('effacer') }, 'Effacer')),
              h('p', { class: 'ca-legend' }, h('i', { 'data-h': 2 }), 'bien placé', h('i', { 'data-h': 1 }), 'mal placé', h('i', { 'data-h': 0 }), 'absent')))];
        }
        const hits = new Map(g.tries.filter((t) => t.value !== null).map((t) => [t.value, t.hint]));
        return [title, h('div', { class: 'ca-safe drill' },
          h('div', { class: 'ca-plates', role: 'group', 'aria-label': 'Coffre à percer' }, ...Array.from({ length: rules.grid[0] * rules.grid[1] }, (_, n) => h('button', { type: 'button', class: hits.has(n) ? 'hit' : null, disabled: !mine || hits.has(n), 'aria-label': `Case ${n + 1}${hits.has(n) ? (hits.get(n) ? ', chaud' : ', froid') : ''}`, on: play('percer', { n }) }, hits.has(n) ? icon(hits.get(n) ? 'chaud' : 'froid') : null))),
          h('div', { class: 'ca-side' }, clueText(g), h('p', { class: 'ca-legend icons' }, icon('chaud'), 'le point faible est juste à côté', icon('froid'), 'il est plus loin')))];
      },
      fuite: (g) => [head('On sort comment ?', 'Plus c’est risqué, plus on garde de butin. Votez.'), cards(g.options.map((o) => card({ pic: o.key, name: rules.roads[o.key], text: `${pct(o.chance)} · butin ${fmt(o.loot)}`, votes: o.votes, off: !g.inside, run: play('route', { route: o.key }) })), 'three')],
      partage: (g) => {
        const me = g.parts[user];
        const text = { share: () => `Tu prends ta part, +${fmt(me.part)}.`, watch: () => `Ta part moins ${rules.watchFee} %, mais un traître est pris à coup sûr.`, betray: () => `${pct(me.betray)} de chances de tout rafler. Raté : tout perdu et ${rules.traitorJail} h de prison.` };
        return [h('div', { class: 'ca-hero mini' }, vault(true), head(`${fmt(g.loot)} sur la table`, g.inside ? 'Choisis en secret : tout est révélé en même temps.' : 'L’équipe choisit en secret, tout est révélé en même temps.')),
          g.inside ? cards(Object.entries(CHOICES).map(([k, [pic, name]]) => card({ pic, name, text: text[k](), on: g.choice === k, run: play('choix', { choix: k }), cls: k })), 'three') : null].filter(Boolean);
      },
      done: (g) => {
        const r = g.result;
        const names = r.traitors.map(nameOf).join(' et ');
        const many = r.traitors.length > 1;
        const [title, text, kind] = r.outcome === 'cancel' ? ['Casse annulé', `${{ host: `${nameOf(g.host)} : on annule.`, alone: 'Personne n’a rejoint l’équipe à temps.', bank: 'Il ne reste presque rien dans le coffre.' }[r.why]} Mises rendues.`, '']
          : r.outcome === 'fail' ? ['Casse raté', `Mises perdues, et ${rules.jail} h de prison pour toute l’équipe.`, 'lose']
            : r.gained <= 0 ? ['Tout le monde a trahi', 'La banque garde le butin et les mises.', 'lose']
              : [`Butin : ${fmt(r.loot)}`, !names ? 'Du travail propre. Mises rendues, butin partagé.' : r.stolen ? `Trahison de ${names}, qui part avec tout le butin.` : `Trahison ratée de ${names} : mise${many ? 's' : ''} et part${many ? 's' : ''} aux autres, ${rules.traitorJail} h de prison.`, 'win'];
        return [h('div', { class: `ca-hero end ${kind}` }, kind === 'win' ? vault(true) : icon(kind ? 'alarme' : 'porte', 'big'), h('div', {}, head(title, text),
          r.rows.length ? h('ul', { class: 'ca-rows' }, ...r.rows.map((x) => h('li', {}, face(member(x.id)), h('span', {}, nameOf(x.id), x.choice ? h('small', {}, { share: 'a partagé', watch: 'a surveillé', betray: 'a trahi' }[x.choice]) : null), h('b', { class: x.net > 0 ? 'up' : x.net < 0 ? 'down' : null }, signed(x.net))))) : null,
          ...r.unlocked.map((u) => h('p', { class: 'ca-title' }, `Titre débloqué pour ${nameOf(u.id)} : ${u.label}`))))];
      },
    };

    // ---------- affichage ----------
    const money = purse(el, state.me, act);
    function tick() {
      const g = state.game;
      const live = g && g.state !== 'done';
      const left = live ? Math.max(0, Math.ceil((g.deadline - performance.now() - skew) / 1000)) : 0;
      clock.textContent = live ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : '';
      clock.classList.toggle('late', Boolean(live && g.state !== 'lobby' && left <= 10));
    }
    const ticking = setInterval(tick, 250);

    function draw() {
      if (closed) return;
      const g = state.game;
      const at = g ? TRACK.findIndex(([k]) => k === (g.state === 'imprevu' ? (g.steps.some((s) => s.name === 'coffre') ? 'fuite' : 'coffre') : g.state)) : -1;
      track.hidden = !g || g.state === 'done';
      [...track.children].forEach((li, i) => { li.classList.toggle('ok', i < at); li.classList.toggle('now', i === at); });
      el.dataset.phase = !g ? 'idle' : g.state;
      if (fresh(main, g, g ? null : [role, state.me.bank], state.alarm)) main.replaceChildren(...STAGES[g ? g.state : 'none'](g));
      past.hidden = !g?.steps.length;
      if (g && fresh(past, g.steps)) past.replaceChildren(...g.steps.map((s) => h('li', { class: s.ok ? 'ok' : 'ko' }, h('b', {}, STEPS[s.name]), h('span', {}, s.text))));
      crew.hidden = !g || ['lobby', 'done'].includes(g.state);
      if (!crew.hidden && fresh(crew, g.team, g.turn, g.ready)) {
        crew.replaceChildren(...g.team.map((p) => h('li', { class: g.turn === p.id ? 'turn' : null }, face(p), h('span', {}, nameOf(p.id), h('small', {}, `${rules.roles.find((r) => r.key === p.role).name} · ${fmt(p.stake)}`)), g.ready?.includes(p.id) ? h('em', {}, 'a choisi') : null)));
      }
      money.draw(state.me);
      const s = state.record;
      if (fresh(stats, s)) stats.replaceChildren(...(s ? [['Casses réussis', fmt(s.heists)], ['Trahisons', fmt(s.betrayals)], ['Butin volé', fmt(s.loot)]] : [['Tes casses', 'Aucun pour l’instant']]).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
      panel();
      tick();
      plan();
    }

    function panel() {
      if (closed) return;
      const g = state.game;
      const lobby = g?.state === 'lobby';
      const live = g && g.state !== 'done';
      const list = !live || !g.inside ? [] : !lobby ? [] : g.host === user
        ? [{ text: g.team.length < rules.minTeam ? 'Il manque un complice' : 'Lancer le casse', kind: 'pink wide', off: g.team.length < rules.minTeam, run: play('lancer') }, { text: 'Annuler', kind: 'wide', run: play('quitter') }]
        : [{ text: 'Quitter l’équipe', kind: 'wide', run: play('quitter') }];
      moves.hidden = !list.length;
      if (list.length && fresh(moves, busy, g.id, list)) moves.replaceChildren(...list.map((m) => h('button', { type: 'button', class: `cs-move ${m.kind}`, disabled: busy || m.off, on: m.run }, m.text)));
      const inside = Boolean(live && g.inside);
      setup.hidden = inside || (live && !lobby);
      go.hidden = inside;
      const n = readBet(bet.value, Math.min(state.me.balance, rules.maxStake));
      const bad = n === null || n < rules.minStake || n > rules.maxStake;
      const full = lobby && g.team.length >= rules.roles.length;
      const wait = rest - performance.now();
      if (wait > 0) setTimeout(panel, wait + 20);
      const off = live && !lobby ? 'Une équipe est dans la banque' : full ? 'L’équipe est au complet' : bad ? 'Mise invalide' : n > state.me.balance ? 'Pas assez de 💧CUM' : null;
      go.textContent = off || `${lobby ? 'Rejoindre' : 'Monter le casse'} · ${fmt(n)}`;
      go.disabled = busy || Boolean(off || state.no) || wait > 0;
      const no = (!inside && state.no) || '';
      if (no !== refusal) { if (say.textContent === refusal) write(say, no, true); refusal = no; }
      form.onsubmit = (e) => { e.preventDefault(); if (!go.disabled) act({ action: 'jouer', mise: bet.value, role }); };
    }
    bet.value = store.get('casse:mise') || bet.value;
    const setBet = (v) => { bet.value = v; store.set('casse:mise', v); write(say, ''); panel(); };
    bet.addEventListener('input', () => setBet(bet.value));
    form.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const now = readBet(bet.value, rules.maxStake) || 0;
      if (b.dataset.mise) setBet(b.dataset.mise);
      else if ('half' in b.dataset) setBet(String(Math.max(rules.minStake, Math.floor(now / 2))));
      else if ('double' in b.dataset) setBet(String(Math.min(rules.maxStake, state.me.balance, now * 2)));
      else if ('max' in b.dataset) setBet(String(Math.min(rules.maxStake, state.me.balance)));
    });

    draw();
    return { close() { closed = true; clearTimeout(timer); clearInterval(ticking); document.removeEventListener('visibilitychange', wake); money.close(); } };
  };
})();
