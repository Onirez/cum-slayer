'use strict';
// Boutique : couronnes, titres, joker de série et pluie de ROY. Le serveur (site/boutique.js) décide de tout ; un achat se
// confirme d'un second appui.
(() => {
  const { h, img, fmt, write, purse, fresh, face, follow } = window.casinoKit;

  window.openBoutique = (el) => {
    const $ = (s) => el.querySelector(s);
    const [rainBox, crownBox, titleBox, jokerBox] = ['rain', 'crowns', 'titles', 'joker'].map((n) => $(`[data-${n}]`));
    let armed = null; // achat en attente du second appui
    let amount = null;
    let disarm = 0;
    const custom = h('input', { type: 'text', maxlength: '40', autocomplete: 'off', placeholder: 'Ton titre', 'aria-label': 'Texte de ton titre personnalisé' });
    const ROY = () => h('img', { src: '/static/roy.png', alt: 'ROY', width: '18', height: '18' });
    const crown = (level) => img(`crown-${level}.png`, 'sh-crown');
    // Montée de rang : l'ancienne couronne se change en la nouvelle, en grand, par-dessus la page. Un appui la ferme.
    let worn = JSON.parse(el.dataset.state).shop.crown.level;
    function celebrate(from, to, name) {
      const show = h('div', { class: 'sh-up', role: 'status', on: () => show.remove() },
        h('div', { class: 'sh-up-stage' }, img(`crown-${from}.png`, 'sh-up-old'), img(`crown-${to}.png`, 'sh-up-new'),
          ...Array.from({ length: 12 }, (_, i) => { const s = h('i', {}); s.style.setProperty('--a', `${i * 30}deg`); return s; })),
        h('strong', {}, `Couronne ${name}`), h('small', {}, `Niveau ${to}`));
      el.append(show);
      setTimeout(() => window.sfx.play('win'), 800);
      setTimeout(() => show.remove(), 4200);
    }

    // Bouton d'achat : le premier appui demande confirmation, le second paie.
    function buy(key, label, price, body) {
      const sure = armed === key;
      return h('button', { type: 'button', class: `sh-buy${sure ? ' sure' : ''}`, disabled: room.busy, on: () => {
        if (!sure) {
          armed = key; window.sfx.play('tap'); draw();
          clearTimeout(disarm); disarm = setTimeout(() => { armed = null; draw(); }, 4000);
          return;
        }
        armed = null; window.sfx.play('bet'); room.act(body());
      } }, ...(sure ? ['Confirmer ', fmt(price), ' ', ROY()] : [label, ...(price ? [' ', fmt(price), ' ', ROY()] : [])]));
    }
    const wear = (label, key) => h('button', { type: 'button', class: 'sh-wear', disabled: room.busy, on: () => room.act({ action: 'titre', titre: key }) }, label);

    function crowns(s) {
      const { level, names, price } = s.crown;
      crownBox.replaceChildren(
        h('ol', { class: 'sh-ladder' }, ...names.map((name, i) => h('li', { class: i + 1 === level ? 'on' : i + 1 < level ? 'had' : 'locked', title: `Couronne ${name}` }, crown(i + 1), h('small', {}, name)))),
        h('p', {}, `Tu portes la couronne ${names[level - 1]} (${level} sur ${names.length}). Elle s’affiche sur ta photo et à côté de ton nom sur Discord.`),
        level < names.length ? buy('crown', `Acheter la ${names[level]}`, price, () => ({ action: 'couronne' })) : h('p', {}, 'C’est la dernière : personne ne fait mieux.'));
    }
    function titles(s) {
      const row = (label, state, control) => h('li', { class: state }, h('span', {}, label), control);
      const owned = (t) => (t.worn ? wear('Porté ✓ · retirer', 'aucun') : wear('Porter', t.key));
      titleBox.replaceChildren(
        ...s.titles.map((t) => row(t.label, t.worn ? 'on' : null, t.owned ? owned(t)
          : t.need ? h('small', {}, `🔒 ${t.have}/${t.need} ${t.unit}`) : buy(`t:${t.key}`, '', t.price, () => ({ action: 'titre', titre: t.key })))),
        h('li', { class: `sh-custom${s.custom.worn ? ' on' : ''}` }, h('span', {}, s.custom.text || 'Titre personnalisé', h('small', {}, 'Unique, texte modifiable ensuite')), custom,
          s.custom.owned ? h('div', {}, owned({ ...s.custom, key: 'perso' }), h('button', { type: 'button', class: 'sh-wear', disabled: room.busy, on: () => room.act({ action: 'titre', titre: 'perso', texte: custom.value }) }, 'Changer le texte'))
            : buy('perso', '', s.custom.price, () => ({ action: 'titre', titre: 'perso', texte: custom.value }))));
    }
    function joker(s) {
      jokerBox.replaceChildren(h('p', {}, 'Sauve ta série de quotidiens une fois si tu rates un jour. Un seul à la fois.'),
        s.joker.owned ? h('p', { class: 'sh-ready' }, '✅ Prêt à servir') : buy('joker', 'Acheter', s.joker.price, () => ({ action: 'joker' })));
    }
    const left = (until) => { const s = Math.max(0, Math.ceil((until - room.clock()) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    const clock = h('b', { class: 'sh-clock' });
    function rain(s, g) {
      const open = g?.state === 'open';
      const sky = open ? h('div', { class: 'sh-sky', 'aria-hidden': 'true' }, ...[1, 2, 3].flatMap((row) => [1, 2, 3, 4, 5].map((col) => img(`pluie-${row}${col}.gif`)))) : null;
      const people = (list) => h('ul', { class: 'sh-people' }, ...list.map((p) => h('li', {}, face(p), h('span', {}, p.name || 'Quelqu’un'))));
      const parts = [];
      if (open) {
        parts.push(sky, h('h3', {}, `${g.mine ? 'Tu fais' : `${g.host.name || 'Quelqu’un'} fait`} pleuvoir ${fmt(g.amount)} ROY`),
          h('p', {}, `${fmt(g.pot)} à partager à parts égales, la banque garde ${s.cut} %. Fin dans `, clock),
          g.joiners.length ? people(g.joiners) : h('p', {}, 'Personne sous la pluie pour l’instant.'));
        if (!g.mine) parts.push(h('button', { type: 'button', class: 'cs-go cash', disabled: g.in || room.busy, on: () => room.act({ action: 'ramasser', id: g.id }) }, g.in ? 'Tu es dessous' : '🫳 Ramasser'));
      } else {
        if (g) parts.push(h('p', { class: 'sh-ready' }, g.share ? `Dernière pluie : +${fmt(g.share)} ROY chacun pour ${g.joiners.map((p) => p.name || 'quelqu’un').join(', ')}.` : 'Personne n’a ramassé la dernière pluie : elle est rendue.'));
        parts.push(h('p', {}, `Fais pleuvoir des ROY : les autres les ramassent pendant ${s.open} min, à parts égales. La banque garde ${s.cut} %. La pluie s’affiche aussi sur Discord.`),
          h('div', { class: 'cs-chips', role: 'group', 'aria-label': 'Somme à faire pleuvoir' }, ...s.amounts.map((n) => h('button', { type: 'button', class: `cs-chip${n === amount ? ' on' : ''}`, 'aria-pressed': String(n === amount), on: () => { amount = n; armed = null; draw(); } }, `${(n / 1000).toLocaleString('fr-FR')}k`))),
          buy('pluie', 'Faire pleuvoir', amount, () => ({ action: 'pluie', montant: amount })));
      }
      rainBox.replaceChildren(...parts.filter(Boolean));
    }

    function draw() {
      const { shop: s, game: g } = room.state;
      money.draw(room.state.me);
      amount ??= s.amounts[0];
      // La pastille de sa propre couronne, en haut de page, suit un achat.
      for (const n of document.querySelectorAll('.who .crown-badge')) n.src = `/static/crown-${s.crown.level}.png`;
      if (s.closed) write(room.say, s.closed, true);
      if (s.crown.level > worn) celebrate(worn, s.crown.level, s.crown.names[s.crown.level - 1]);
      worn = s.crown.level;
      if (fresh(crownBox, s.crown, armed, room.busy)) crowns(s);
      if (fresh(titleBox, s.titles, s.custom, armed, room.busy)) titles(s);
      if (fresh(jokerBox, s.joker, armed, room.busy)) joker(s);
      if (fresh(rainBox, g, armed, amount, room.busy)) rain(s, g);
      if (g?.state === 'open') clock.textContent = left(g.until);
    }

    const room = follow(el, 'boutique', { draw, panel: () => draw(), pace: (g) => (g ? 1000 : 10_000) });
    const money = purse(room.state.me, room.act);
    draw();
    room.plan();
    return { refresh: room.refresh, close() { clearTimeout(disarm); room.close(); money.close(); } };
  };
})();
