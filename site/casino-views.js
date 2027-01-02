'use strict';

/**
 * Pages du casino (gabarits) : l'accueil et les onze jeux, dans l'ossature de site/shell.js. La page donne la structure et l'état de
 * départ ; site/public/*.js dessine les parties et parle à /casino/api (site/casino.js).
 */

const jackpots = require('../src/jackpots');
const economy = require('../src/economy');
const arena = require('../src/arena');
const { ASSET_V, GAMES, COINS, esc, linked, fr, icon, avatar, amount, layout, inArena, gameHref, gameArt } = require('./shell');

// Règle du jeu, et pour les duels la partie trop courte pour être récompensée.
const TEXTS = {
  blackjack: ['Approche-toi de 21 sans dépasser, et bats le croupier. Il tire jusqu’à 16 et sur 17 souple, puis s’arrête. Un blackjack paie 3 pour 2, une égalité rend la mise. On peut doubler sur deux cartes et séparer deux cartes de même valeur, une fois.'],
  roulette: ['Une seule table pour tout le monde. Choisis la valeur de ton jeton et pose-le sur les cases qui te plaisent : la bille part trente secondes après la première mise, ou dès que tous les joueurs l’ont lancée.'],
  mines: ['Vingt cases, et des mines cachées dedans. Chaque case sûre fait monter le gain, une mine fait tout perdre. Encaisse quand tu veux. Plus il y a de mines, plus ça monte vite.'],
  cascade: ['Lâche une bille en haut des clous : à chaque rangée elle part à gauche ou à droite, puis tombe dans une case qui multiplie ta mise. Les bords paient gros et tombent rarement, le milieu rend moins que la mise. Plus le risque est haut, plus l’écart est grand.'],
  dice: ['Un nombre de 0 à 99,99 est tiré : tu paries qu’il tombe au-dessus ou en dessous du seuil. Règle ta chance de 1 à 95 % avec la barre : moins tu en as, plus ça paie (97 divisé par la chance). Le mode Auto enchaîne les paris jusqu’à tes limites ; aucune façon de miser ne bat la banque sur la durée.'],
  slots: ['Trois machines à sous : Les Trois Cochons (casques et grand méchant loup), La Tournée de Minuit (la hotte à paliers) et Le Trésor du Royaume (les symboles tombent, les orbes multiplient). Le gain maximal d’un tour est de ×500, et la banque doit pouvoir payer cinquante fois la mise.'],
  poulet: ['Un poulet traverse une route, voie par voie. Chaque voie passée fait monter le gain, une voiture fait tout perdre. Encaisse quand tu veux. La difficulté fixe la chance de passer chaque voie : plus elle est basse, plus ça monte vite. Touche la route ou appuie sur Espace pour avancer.'],
  pont: ['Dix rangées de deux vitres : une tient, l’autre casse. Chaque rangée traversée double le gain. Encaisse avant la chute, ou va au bout pour ×993,28.'],
  hilo: ['Une carte est retournée : la suivante sera-t-elle plus haute ou plus basse ? L’as est la plus basse, le roi la plus haute. Chaque bonne réponse multiplie le gain, d’autant plus que le pari était risqué ; une mauvaise fait tout perdre. Encaisse quand tu veux.'],
  baccarat: ['Deux mains, le joueur et la banque : la plus proche de 9 gagne, on ne garde que le dernier chiffre. Tu ne fais que miser sur l’une des deux, ou sur l’égalité : les tirages suivent les règles classiques. Une égalité rend les mises posées sur le joueur et sur la banque. Une seule table pour tout le monde.'],
  crash: ['Une seule manche pour tout le monde, ici et sur Discord. Après dix secondes d’embarquement, le multiplicateur double toutes les sept secondes, jusqu’au crash. Encaisse avant, à la main ou avec l’encaissement auto.'],
  poker: ['Texas Hold’em sans limite, de deux à six membres, une seule table. Deux cartes chacun, cinq au milieu, la meilleure main de cinq cartes gagne. On suit, on relance, on bluffe ou on se couche.'],
  chaos: ['Sept cartes chacun, quatre couleurs. Pose la même couleur ou le même symbole que la carte du dessus ; des chiffres identiques partent d’un coup. Gel fait passer, Retour change le sens, Gifle (+2) et Bombe (+4) se cumulent, Joker choisit la couleur, Troc échange ta main. À une carte, crie « Dernière ! » avant qu’on te contre. Le premier sans carte gagne, et la banque récompense la table comme aux duels, même sans mise.'],
  casse: ['Deux à quatre complices, chacun son rôle et sa mise, une seule équipe à la fois. Trois étapes : choisir une entrée, ouvrir le coffre, semer la police. Puis chacun choisit en secret de partager, de surveiller ou de trahir.'],
  bourse: ['Le CûmCoin est un cours en ROY qui bouge chaque minute et avec le serveur. Plus il y a d’activité, plus il secoue ; un casse ou un braquage réussi le fait baisser, raté monter ; quand les joueurs perdent au casino il monte, quand ils gagnent il baisse ; jackpots et rumeurs le bousculent. Long ou short, ferme quand tu veux, ou laisse un ordre le faire pour toi.'],
  pfc: ['Choisis ton coup : l’autre ne le voit qu’à la fin de la manche. Le premier à deux manches gagne, une égalité se rejoue. Une minute et demie par manche, sinon elle est perdue pour qui n’a pas joué.'],
  echecs: ['Glisse une pièce ou touche-la, puis touche sa case d’arrivée. Toutes les règles y sont : roque, prise en passant, promotion, pat et nulles. Dix minutes par coup, sinon la partie est perdue.', 'moins de deux coups chacun'],
  puissance4: ['Touche une colonne pour y lâcher ton jeton. Le premier qui en aligne quatre, en ligne, en colonne ou en diagonale, a gagné. Entre membres, chaque jeton aligné en plus rapporte 50 ROY de plus. Trois minutes par coup, sinon la partie est perdue.', 'moins de trois coups chacun'],
};
const HOUSE = ['blackjack', 'roulette', 'baccarat', 'mines', 'dice', 'slots', 'cascade', 'pont', 'poulet', 'hilo', 'crash', 'casse', 'bourse']; // contre la banque ; les autres se jouent entre membres
const SHARED = ['poker', 'chaos', 'pfc', 'echecs', 'puissance4'];
const DUELS = ['pfc', 'echecs', 'puissance4'];
const lucky = (k) => jackpots.GAMES.includes(k); // jeu où un jackpot peut tomber

// ---------- affiches ----------
const playing = (n) => (n ? `${fr(n)} en jeu` : '');
function poster(k, live = {}) {
  const [name, hook, short] = GAMES[k];
  const kind = `${HOUSE.includes(k) ? 'maison' : 'potes'}${DUELS.includes(k) ? ' duel' : ''}`;
  return `<li data-kind="${kind}" data-name="${esc(name)}"><a class="cs-poster cs-poster-${k}" href="${gameHref(k)}">
      <img src="${gameArt(k)}" alt="" width="800" height="1000">${lucky(k) ? '<span class="cs-tag">Jackpot</span>' : ''}
      <span class="cs-poster-text"><b>${(k === 'slots' || k === 'hilo' ? short : name).replaceAll('-', ' ')}</b></span>
    </a><p class="cs-under"><span>${hook}</span><span class="cs-live" data-live="${k}"${live[k] ? '' : ' hidden'}>${playing(live[k])}</span></p></li>`;
}
function row(title, glyph, keys, live) {
  return `<section class="cs-row-games"><div class="cs-title"><h2>${icon(glyph)} ${title}</h2></div><ul class="cs-posters">${keys.map((k) => poster(k, live)).join('')}</ul></section>`;
}
// Rangée qui défile, pour le bas des jeux et le QG.
function shelf(title, glyph, keys, live, home = '/casino') {
  return `<section class="shelf" data-shelf><div class="cs-title"><h2>${icon(glyph)} <a href="${home}">${title}</a></h2><div class="shelf-nav" hidden><button type="button" data-back aria-label="Reculer">${icon('left')}</button><button type="button" data-on aria-label="Avancer">${icon('next')}</button></div></div><ul class="cs-posters">${keys.map((k) => poster(k, live)).join('')}</ul></section>`;
}

// ---------- tableau des parties et classements ----------
const HOUR = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', timeStyle: 'short' });
const times = (m) => `×${m.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Les fiches sont au Royaume : le casino séparé n'y mène plus.
const who = (r) => { const in_ = `${avatar(r)}<span>${esc(r.name || 'Quelqu’un')}</span>`; return arena.split() ? `<span class="who-cell">${in_}</span>` : `<a class="who-cell" href="/membres/${esc(r.id)}">${in_}</a>`; };
const gameCell = (k) => `<a class="game-cell" href="${gameHref(k)}">${icon(k)}<span>${GAMES[k][0]}</span></a>`;
// Lignes de « Dernières parties » et « Mes parties » : la page les redemande toutes les quelques secondes (action « salle »).
function feedRows(list, empty) {
  return list.map((r) => {
    const net = r.payout - r.bet;
    return `<tr data-at="${r.at}-${esc(r.id)}"><td>${gameCell(r.game)}</td><td>${who(r)}</td><td class="opt">${HOUR.format(r.at)}</td><td class="opt num">${amount(r.bet)}</td><td class="opt num">${r.jackpot ? '<b class="jk-word">Jackpot</b>' : times(r.payout / r.bet)}</td><td class="num ${net > 0 ? 'up' : ''}">${amount(Math.abs(net), net > 0 ? '+' : net < 0 ? '−' : '')}</td></tr>`;
  }).join('') || `<tr><td colspan="6" class="none">${empty}</td></tr>`;
}
const casinoFeed = ({ feed, mine }) => ({ feed: feedRows(feed, 'Personne n’a joué pour l’instant. À toi l’honneur.'), mine: feedRows(mine, 'Tu n’as rien joué récemment.') });
function boardTable({ list, mine }, user, sign = '') {
  const line = (r) => `<tr${r.id === user.id ? ' class="you"' : ''}><td class="rk"><span class="place">${r.place}</span></td><td>${who({ ...r, name: r.name || (r.id === user.id ? user.name : null) })}</td>${r.k ? `<td class="opt">${gameCell(r.k)}</td>` : ''}<td class="num${sign ? ' up' : ''}">${amount(r.v, sign)}</td></tr>`;
  return `<table class="tab-list"><tbody>${list.length ? list.map(line).join('') + (mine ? line(mine) : '') : '<tr><td class="none">Personne pour l’instant.</td></tr>'}</tbody></table>`;
}
function bets({ user, salle, boards = null }) {
  const rows = casinoFeed(salle);
  const feed = (key) => `<table class="tab-list bets"><thead><tr><th>Jeu</th><th>Joueur</th><th class="opt">Heure</th><th class="opt num">Mise</th><th class="opt num">Multi</th><th class="num">Résultat</th></tr></thead><tbody data-feed="${key}">${rows[key]}</tbody></table>`;
  const tabs = [['Dernières parties', feed('feed')], ['Mes parties', feed('mine')],
    ...(boards ? [['Les plus riches', boardTable(boards.rich, user)], ['Meilleurs bilans', boardTable(boards.net, user, '+')], ['Plus gros gains', boardTable(boards.best, user, '+')]] : [])];
  return `<section class="cs-bets" data-tabs>
  <div class="tabs" role="tablist" aria-label="Parties et classements">${tabs.map(([name], i) => `<button type="button" role="tab" class="tab${i ? '' : ' on'}" id="onglet-${i}" aria-controls="volet-${i}" aria-selected="${!i}"${i ? ' tabindex="-1"' : ''}>${name}</button>`).join('')}</div>
  ${tabs.map(([, html], i) => `<div role="tabpanel" id="volet-${i}" aria-labelledby="onglet-${i}"${i ? ' hidden' : ''}>${html}</div>`).join('')}
</section>`;
}

// ---------- jackpots ----------
// Le compteur, sur l'accueil et sous la mise des jeux concernés. casino.js le tient à jour (pots). now : { jackpot }, vide quand la
// banque est fermée ou vide.
function counters(now) {
  const n = now.jackpot ?? 0;
  return `<div class="jk-pot jk-mega" data-jackpot="jackpot"><h2>Jackpot</h2>
        <p class="jk-num" role="img" aria-label="${fr(n)} ROY"><span>${[...fr(n)].map((c) => (c.trim() ? `<i>${c}</i>` : `<span>${c}</span>`)).join('')}</span><img src="/static/roy.png" alt=""></p></div>`;
}
const AT = { mines: 'aux mines', pont: 'au pont', poulet: 'à Poulet Pressé', roulette: 'à la roulette', blackjack: 'au blackjack', cascade: 'à la cascade', hilo: 'à plus haut ou plus bas' };
const ago = (at) => { const min = Math.floor((Date.now() - at) / 60_000); return min < 1 ? 'à l’instant' : min < 60 ? `il y a ${min} min` : min < 1440 ? `il y a ${Math.floor(min / 60)} h` : `il y a ${Math.floor(min / 1440)} j`; };
// last : dernier gagnant { id, name, avatar, amount, game, at }, sans id ni nom s'il est en opt-out.
function jackpotBand(now, last) {
  return `<section class="jk" data-jackpots aria-label="Jackpot"${now.jackpot === undefined ? ' hidden' : ''}><div class="jk-in">
    <img class="jk-art" src="/static/deco-jackpot.webp" alt="" width="640" height="673">
    ${counters(now)}
    <div class="jk-how"><p>Chaque partie misée à l’un de ces jeux peut le faire tomber, <b>même perdue</b>.</p>
      <div class="jk-games">${jackpots.GAMES.map((k) => `<a class="btn dark" href="/casino?jeu=${k}">${icon(k)}${GAMES[k][0]}</a>`).join('')}</div>
      <p class="jk-last">${last ? `Dernier gagnant : ${last.id && !arena.split() ? `<a href="/membres/${esc(last.id)}">${esc(last.name || 'Quelqu’un')}</a>` : esc(last.id ? last.name || 'Quelqu’un' : 'quelqu’un')}, <b>+${fr(last.amount)}</b> ${AT[last.game]}, ${ago(last.at)}.` : 'Personne ne l’a encore fait tomber. À toi l’honneur.'}</p></div>
  </div></section>`;
}

// ---------- accueil ----------
function promos(me, salle) {
  const pips = Array.from({ length: 5 }, (_, i) => `<i${i < Math.min(5, me.streak) ? ' class="on"' : ''}></i>`).join('');
  const ready = me.daily !== null;
  // Sans compte ROY, ou avant l'ouverture : l'encart dit pourquoi on ne peut pas miser.
  // Visiteur d'un autre serveur : pas de quotidien.
  const daily = me.away ? `<a class="promo promo-shut" href="${me.invite}" target="_blank" rel="noopener"><div><span class="promo-tag">Quotidien</span><h2>Ta paie t’attend</h2><p>Rejoins ROY Community : le quotidien, le prêt et les récompenses sont à toi.</p><span class="btn go">Rejoindre</span></div><img src="/static/deco-quotidien.webp" alt=""></a>`
    : me.closed ? `<div class="promo promo-shut"><div><span class="promo-tag">Tes ROY</span><h2>Pas encore de mise</h2><p>${linked(me.closed)}</p></div><img src="/static/deco-quotidien.webp" alt=""></div>`
    : `<div class="promo promo-daily" data-daily><div><span class="promo-tag">Quotidien</span><h2>${ready ? 'Ta paie t’attend' : me.streak > 1 ? `${me.streak} jours de suite` : 'À demain'}</h2>
      <p>${ready ? `+${fr(me.daily)} ROY à récupérer.` : 'Déjà pris aujourd’hui.'} Chaque jour de suite rapporte plus.</p><span class="pips" role="img" aria-label="Série : ${fr(me.streak)} jours">${pips}</span>
      ${ready ? '<button type="button" class="btn go" data-claim></button>' : ''}</div><img src="/static/deco-quotidien.webp" alt=""></div>`;
  const bank = `<a class="promo promo-bank" href="/casino?jeu=casse"><div><span class="promo-tag">La banque</span><h2>${me.bank === null ? 'Coffre fermé' : `<span data-bank-total>${fr(me.bank)}</span> ROY`}</h2>
      <p>${me.bank === null ? 'Le temps de compter les ROY. Il rouvre bientôt.' : 'Dans le coffre du Royaume, là, tout de suite. À deux, ça s’ouvre.'}</p><span class="btn dark">Monter un casse</span></div><img src="/static/deco-banque.webp" alt=""></a>`;
  // La table la plus vivante parmi celles que tout le monde partage.
  const [k, n] = ['crash', 'poker', 'chaos', 'roulette', 'baccarat', 'casse'].map((g) => [g, salle.live[g] || 0]).sort((a, b) => b[1] - a[1])[0];
  const tables = `<a class="promo promo-tables" href="/casino?jeu=${n ? k : 'roulette'}"><div><span class="promo-tag">${n ? 'En direct' : 'Tables communes'}</span><h2>${n ? `${GAMES[k][0]} : ${fr(n)} en jeu` : 'Tous à la même table'}</h2>
      <p>${n ? 'Il reste de la place. Viens te faire plumer.' : 'Roulette, baccarat, crash, poker, Chaos et casse se jouent d’ici et de Discord.'}</p><span class="btn dark">${n ? 'Rejoindre' : 'Ouvrir une table'}</span></div><img src="/static/deco-tables.webp" alt=""></a>`;
  return `<div class="promos">${daily}${bank}${tables}</div>`;
}
function casinoHome({ user, demo, me, boards, last, salle }) {
  const chips = [['tous', 'Tous les jeux', 'grid'], ['maison', 'Contre la banque', 'bank'], ['potes', 'Entre potes', 'people'], ...(arena.split() ? [] : [['duel', 'Duels', 'duel']])];
  const body = `
<section class="casino cs-home">
  <h1 class="sr-only">Casino</h1>
  ${promos(me, salle)}
  ${jackpotBand(me.jackpots, last)}
  <a class="sh-banner" href="/casino?jeu=boutique"><span aria-hidden="true">${[1, 4, 7, 10].map((n) => `<img src="/static/crown-${n}.png" alt="">`).join('')}</span><div><strong>Boutique</strong><small>${salle.live.boutique ? '🌧️ Il pleut des ROY, viens ramasser !' : 'Couronnes, titres, pluie de ROY'}</small></div>${icon('next')}</a>
  <div class="cs-find"><label class="field">${icon('search')}<input type="search" data-filter autocomplete="off" placeholder="Chercher un jeu" aria-label="Chercher un jeu"></label>
    <div class="chips" role="group" aria-label="Filtrer les jeux">${chips.map(([v, label, glyph], i) => `<button type="button" class="chip${i ? '' : ' on'}" data-kind-filter="${v}" aria-pressed="${!i}">${icon(glyph)} ${label}</button>`).join('')}</div></div>
  ${row('Contre la banque', 'bank', HOUSE, salle.live)}
  ${row('Entre potes', 'people', SHARED.filter((k) => !inArena(k)), salle.live)}
  ${arena.split() ? `<a class="sh-banner ar-door" href="/arene"><img src="/static/arene.svg?v=${ASSET_V}" alt=""><div><strong>${arena.NAME}</strong><small>Échecs, puissance 4, Chaos et duels ont leur propre maison</small></div>${icon('next')}</a>` : ''}
  <p class="cs-none" data-none hidden>Aucun jeu ne porte ce nom.</p>
  ${bets({ user, salle, boards })}
</section>`;
  return layout({ title: 'Casino', active: '/casino', user, demo, body });
}

// ---------- L'Arène du Royaume (src/arena.js) : mêmes tables, mêmes ROY, sa propre maison ----------
function arenaHome({ user, demo, salle }) {
  const chat = [['/reflexe', 'Le bouton passe au vert : le premier qui clique gagne.'], ['/qui-a-dit', 'Un vrai message du serveur : à vous de trouver qui l’a écrit.']];
  const body = `
<section class="casino cs-home ar-home">
  <header class="ar-hero"><img src="/static/arene.svg?v=${ASSET_V}" alt="" width="132" height="132"><div><h1>${arena.NAME}</h1><p class="lead">Ici, on ne joue pas contre la banque : on se mesure aux potes.</p></div></header>
  <section class="cs-row-games" data-parties hidden><div class="cs-title"><h2>${icon('duel')} Tes parties en cours</h2></div><ul class="ar-live"></ul></section>
  <section class="cs-row-games"><div class="cs-title"><h2>${icon('duel')} Choisis ton terrain</h2></div><ul class="cs-posters">${arena.SITE_GAMES.map((k) => poster(k, salle.live)).join('')}</ul></section>
  <section class="cs-row-games"><div class="cs-title"><h2>${icon('people')} Sur Discord, à tout le salon</h2></div><ul class="ar-chat">${chat.map(([c, text]) => `<li><code>${c}</code><span>${text}</span></li>`).join('')}</ul></section>
</section>`;
  return layout({ title: 'Accueil', active: '/arene', area: true, user, demo, body });
}

// ---------- jeux ----------
function betField(max, value = max ? 100 : 0, label = 'Mise') {
  return `<label class="cs-bet"><span>${label}</span>
        <span class="cs-field"><input name="mise" inputmode="text" maxlength="12" value="${value}" aria-describedby="cs-say"><img src="/static/roy.png" alt="" width="20" height="20">${max ? '<button type="button" class="cs-mini" data-half aria-label="Diviser la mise par deux">½</button><button type="button" class="cs-mini" data-double aria-label="Doubler la mise">2×</button><button type="button" class="cs-mini" data-max>Max</button>' : ''}</span>${max ? '<small class="cs-limit" data-limit></small>' : ''}</label>`;
}
const chipRow = (list, label, text) => `<div class="cs-chips" role="group" aria-label="${label}">${list.map((n) => `<button type="button" class="cs-chip" data-mise="${n}">${text(n)}</button>`).join('')}</div>`;
const SAY = '<p class="cs-say" id="cs-say" role="status" data-say></p>';

/** Le cadre commun : panneau de mise à gauche, scène à droite, barre dessous, puis règles, parties et autres jeux. */
function gamePage({ user, demo, jeu, kind = '', attrs = '', state, panel, back, rule, salle }) {
  const [name, hook] = GAMES[jeu];
  const area = inArena(jeu);
  const others = (area ? arena.SITE_GAMES : [...(HOUSE.includes(jeu) ? HOUSE : SHARED), ...(HOUSE.includes(jeu) ? SHARED : HOUSE)].filter((k) => !inArena(k))).filter((k) => k !== jeu);
  const body = `
<section class="casino cs-${jeu}${kind ? ' cs-duel' : ''}" data-jeu="${jeu}"${attrs} data-user="${esc(user.id)}" data-avatar="${esc(user.avatar || '')}" data-state="${esc(JSON.stringify(state))}">
  <div class="cs-frame">
    <div class="cs-table">
      <form class="cs-panel" data-panel autocomplete="off">${panel}${lucky(jeu) ? `
      <section class="jk jk-side" data-jackpots aria-label="Jackpot"${state.me.jackpots.jackpot === undefined ? ' hidden' : ''}><div class="jk-in">${counters(state.me.jackpots)}</div></section>` : ''}</form>
      <div class="cs-stage" data-stage><noscript>Le casino a besoin de JavaScript.</noscript></div>
    </div>
    <div class="cs-bar"><div><button type="button" class="cs-tool" data-theatre aria-pressed="false" aria-label="Mode théâtre" title="Mode théâtre">${icon('theatre')}</button><button type="button" class="cs-tool" data-sound aria-pressed="true" aria-label="Son" title="Son">${icon('sound')}${icon('mute')}</button><a class="cs-tool" href="#regles" aria-label="Règles du jeu" title="Règles du jeu">${icon('info')}</a></div><b aria-hidden="true">${area ? 'L’Arène' : 'cûm slayer'}</b><span>${back}${lucky(jeu) ? ', plus les jackpots' : ''}</span></div>
  </div>
  <div class="cs-about" id="regles" tabindex="-1">
    <i class="cs-thumb cs-poster-${jeu}" style="background-image:url(${gameArt(jeu)})" aria-hidden="true"></i>
    <div><h1>${name}</h1><p class="lead">${hook}</p><dl class="cs-stats" data-stats></dl></div>
    <p class="cs-rules">${rule}${lucky(jeu) ? ' Chaque partie misée peut aussi faire tomber le jackpot, gagnée ou perdue : plus tu mises, plus tu as de chances.' : ''}${jeu === 'blackjack' ? ' Au blackjack, une mise compte cinq fois moins.' : ''} ${COINS}</p>
  </div>
  ${area ? '' : bets({ user, salle })}
</section>
${shelf('Autres jeux', area ? 'duel' : 'casino', others, salle.live, area ? '/arene' : '/casino')}`;
  return layout({ title: area ? name : `Casino · ${name}`, active: area ? '/arene' : '/casino', jeu, area, user, demo, body });
}

// Échecs, puissance 4, pierre-feuille-ciseaux : choix de l'adversaire, puis la partie. site/public/duels.js dessine le plateau.
function duelPage({ user, demo, jeu, state, rules, salle }) {
  const [rule, short] = TEXTS[jeu];
  const { minStake, maxStake, fee } = rules.duel;
  const seg = (field, legend, options, on) => `<fieldset class="cs-seg"><legend>${legend}</legend><div>${options.map(([v, label]) => `<label><input type="radio" name="${field}" value="${v}"${v === on ? ' checked' : ''}><span>${label}</span></label>`).join('')}</div></fieldset>`;
  const colors = jeu === 'echecs' ? [['w', 'Blancs'], ['b', 'Noirs'], ['r', 'Hasard']] : [['w', 'Moi'], ['b', 'L’IA'], ['r', 'Hasard']];
  const panel = `
      <div class="cs-result" data-result hidden></div>
      <div class="cs-setup" data-setup>
        ${jeu === 'pfc' ? '<input type="hidden" name="contre" value="membre">' : `${seg('contre', 'Adversaire', [['ia', 'L’IA'], ['membre', 'Un membre']], 'ia')}
        <div class="cs-setup" data-ia>${seg('niveau', 'Niveau', [['facile', 'Facile'], ['moyen', 'Moyen'], ['difficile', 'Difficile']], 'moyen')}${seg('couleur', jeu === 'echecs' ? 'Je joue les' : 'Qui commence', colors, 'w')}</div>`}
        <div class="cs-setup" data-membre${jeu === 'pfc' ? '' : ' hidden'}><button type="button" class="cs-foe" data-foe></button>
          ${betField(0)}
          ${chipRow([0, 100, 500, 1000], 'Mises rapides', (n) => (n ? fr(n) : 'Sans'))}
          ${seg('salon', 'Annoncer le défi sur Discord', [['oui', 'Oui'], ['non', 'Non']], 'oui')}</div>
      </div>
      <button class="cs-go" data-go disabled>Jouer</button>
      <div class="cs-moves" data-moves hidden></div>
      ${SAY}
      <div class="cs-sheet" data-sheet hidden></div>`;
  return gamePage({ user, demo, jeu, kind: 'duel', attrs: ` data-duel data-rules="${esc(JSON.stringify(rules.duel))}"`, state, panel, salle, back: `Banque : ${fee} % de la mise`,
    rule: `${rule} ${jeu === 'pfc' ? 'La' : 'Contre un membre, la'} partie rapporte des ROY aux deux, comme sur Discord${short ? ` (sauf une partie de ${short})` : ''}. Le défi s’affiche aussi sur Discord, sauf si tu choisis « Non » : chacun joue alors sur le site. Mise facultative de ${minStake} à ${fr(maxStake)} chacun : le gagnant empoche tout, moins ${fee} % pour la banque, et une nulle rend les mises.` });
}

// Casse, roulette, baccarat, poker et Chaos : une seule table, commune à Discord et au site. site/public/<jeu>.js dessine la partie.
const ROOMS = {
  bourse: (r) => ({
    go: 'Long', max: r.maxTrade, bet: 100, chips: [100, 500, 1000, 5000], label: 'Montant', back: `Frais ${r.fee} % à l’entrée et à la sortie`,
    extra: '<fieldset class="cs-seg"><legend>Sens</legend><div><label><input type="radio" name="sens" value="long" checked><span>Long : ça monte</span></label><label><input type="radio" name="sens" value="short"><span>Short : ça baisse</span></label></div></fieldset>' + ['take', 'stop'].map((n) => `<label class="cs-option cs-auto"><span>${n === 'take' ? 'Gain auto à' : 'Stop à'} <small>facultatif</small></span><span class="cs-field"><input name="${n}" inputmode="decimal" autocomplete="off" maxlength="6" placeholder="non"><b aria-hidden="true">%</b></span></label>`).join(''),
    rule: `Chaque mouvement est nul en moyenne : aucune technique ne permet de gagner à coup sûr, et les frais de ${r.fee} % vont à la banque. Long : tu gagnes quand le cours monte. Short : tu gagnes quand il baisse, sans levier, et ta position est fermée d’office si le cours atteint 1,8 fois son prix d’entrée. « Gain auto » et « Stop » : de combien le cours doit bouger pour toi ou contre toi. De ${r.minTrade} à ${fr(r.maxTrade)} par position prise, ${fr(r.maxHeld)} détenus au plus. Le même portefeuille qu’avec /bourse sur Discord. Une position qui dépasse ${economy.sharePct()} % de la banque est vendue d’office.`,
  }),
  casse: (r) => ({
    go: 'Monter le casse', max: r.maxStake, bet: r.minStake, chips: [r.minStake, 1000, 2500, r.maxStake], back: `De ${r.minTeam} à ${r.roles.length} complices`,
    more: `Réussi : chacun reprend sa mise et sa part du butin, selon ce qu’il a misé. Raté : mises perdues et ${r.jail} h de prison (ni casino, ni braquage). Surveiller coûte ${r.watchFee} % de ta part, mais un traître est pris à coup sûr ; un traître pris perd tout et fait ${r.traitorJail} h de prison. Mise de ${fr(r.minStake)} à ${fr(r.maxStake)}. L’équipe s’affiche`,
  }),
  roulette: (r) => ({
    go: 'Lancer la bille', max: r.maxBet, bet: 100, chips: [0, 50, 100, 500, 1000, 5000], label: 'Valeur du jeton', back: 'Rend 97,3 % des mises',
    more: `Un numéro paie 36 fois la mise, une douzaine ou une colonne 3 fois, le reste 2 fois. Le zéro fait perdre tout ce qui n’est pas le zéro : elle rend 97,3 % des mises en moyenne. ${fr(r.maxBet)} au plus par tour, 0 pour jouer pour le fun. La table s’affiche`,
  }),
  baccarat: (r) => ({
    go: 'Distribuer', max: r.maxBet, bet: 100, chips: [0, 100, 500, 1000, 5000], label: 'Valeur du jeton', back: 'Rend 98,9 % (banque)',
    more: `Le joueur paie 2 fois la mise, la banque 1,95 fois, l’égalité 9 fois. Sur la durée, la banque rend 98,9 % des mises, le joueur 98,8 % et l’égalité 85,9 %. ${fr(r.maxBet)} au plus par tour, 0 pour jouer pour le fun. La table s’affiche`,
  }),
  chaos: (r) => ({
    go: 'Ouvrir une table', max: r.maxBet, bet: r.bet, chips: [0, 100, 500, 1000], label: 'Mise, la même pour tous', back: `Banque : ${r.fee} % du pot`,
    more: `De deux à ${r.seats} joueurs, ${r.turn / 1000} secondes par tour. Mise de ${r.minBet} à ${fr(r.maxBet)}, ou 0 pour le fun : le gagnant empoche les mises, moins ${r.fee} % pour la banque. Abandonner en pleine partie laisse sa mise au pot. La table s’affiche`,
  }),
  poker: (r) => ({
    go: 'Ouvrir une table', max: r.maxCave, bet: r.cave, chips: [500, 1000, 2500, 5000], label: 'Cave, la même pour tous', back: `Banque : ${r.fee} % du pot`,
    more: `Cave de ${r.minCave} à ${fr(r.maxCave)}, blindes de 1 % et 2 % de la cave. ${r.turn / 1000} secondes par tour ; deux tours sans réponse et tu quittes la table. Tu pars quand tu veux, avec ton tapis. La banque prend ${r.fee} % du pot, sauf si la main s’arrête avant les trois premières cartes. La table s’affiche`,
  }),
};
function roomPage({ user, demo, jeu, state, rules, salle }) {
  const { go, max, bet, chips, label = 'Mise', back, more, extra = '', rule } = ROOMS[jeu](rules[jeu]);
  const panel = `
      <div class="cs-setup" data-setup>
        ${betField(max, bet, label)}
        ${chipRow(chips, label === 'Mise' ? 'Mises rapides' : label, (n) => (!n ? 'Fun' : jeu === 'roulette' && n >= 1000 ? `${n / 1000}k` : fr(n)))}
        ${extra}
      </div>
      <button class="cs-go" data-go disabled>${go}</button>
      <div class="cs-moves" data-moves hidden></div>
      ${SAY}`;
  return gamePage({ user, demo, jeu, attrs: ` data-room data-rules="${esc(JSON.stringify(rules[jeu]))}"`, state, panel, back, salle, rule: `${TEXTS[jeu][0]} ${rule || `${more} aussi sur Discord : chacun joue d’où il veut, comme avec /${jeu}.`}` });
}

// Blackjack, mines, cascade, pont, plus haut ou plus bas et crash : contre la banque.
const RETURNS = { blackjack: '99,4 %', mines: '97 %', cascade: '97 %', dice: '97 %', slots: '96 %', pont: '97 %', poulet: '97 %', hilo: '97 %', crash: '97 %' };
// La boutique : pas de table ni de mise, des étals. site/public/boutique.js les remplit.
function shopPage({ user, demo, state }) {
  const shelfBox = (id, glyph, title) => `<section class="sh-box sh-${id}"><h2>${icon(glyph)} ${title}</h2>${id === 'titles' ? '<ul data-titles></ul>' : `<div data-${id}></div>`}</section>`;
  const body = `
<section class="casino cs-boutique" data-jeu="boutique" data-room data-user="${esc(user.id)}" data-state="${esc(JSON.stringify(state))}">
  <h1>Boutique</h1>
  <p class="lead">Dépense tes ROY : tout va à la banque du Royaume, sauf la pluie, que les autres ramassent. ${COINS}</p>
  ${SAY}
  <noscript>La boutique a besoin de JavaScript.</noscript>
  <div class="sh-grid">${shelfBox('crowns', 'crown', 'Couronnes')}${shelfBox('rain', 'gift', 'Pluie de ROY')}${shelfBox('titles', 'star', 'Titres')}${shelfBox('joker', 'flame', 'Joker de série')}</div>
</section>`;
  return layout({ title: 'Boutique', active: '/casino?jeu=boutique', jeu: 'boutique', user, demo, body });
}

// Manuel ou automatique, avec les limites de la série (Dice et machines à sous).
const autoFields = (fields) => {
  const box = ([name, label, placeholder]) => `<label><span>${label}</span><span class="cs-field"><input name="${name}" inputmode="decimal" autocomplete="off" maxlength="7" placeholder="${placeholder}"></span></label>`;
  return `<fieldset class="cs-seg"><legend>Mode</legend><div><label><input type="radio" name="mode" value="manual" checked><span>Manuel</span></label><label><input type="radio" name="mode" value="auto"><span>Auto</span></label></div></fieldset>
      <div class="dc-auto" data-auto hidden>${fields.map(box).join('')}</div>`;
};

// Dice : mode manuel ou automatique ; la chance et le côté, réglés sur la scène, voyagent dans deux champs cachés.
function diceOption() {
  return `${autoFields([['paris', 'Nombre de paris', '∞'], ['hausse_gain', 'Mise +% si gagné', 'retour'], ['hausse_perte', 'Mise +% si perdu', 'retour'], ['stop_gain', 'Stop à +ROY', 'aucun'], ['stop_perte', 'Stop à −ROY', 'aucun']])}
      <input type="hidden" name="chance"><input type="hidden" name="dessus">`;
}

function casino(page) {
  const { jeu, rules } = page;
  if (jeu === 'boutique') return shopPage(page);
  if (Object.hasOwn(ROOMS, jeu)) return roomPage(page);
  if (DUELS.includes(jeu)) return duelPage(page);
  const option = jeu === 'mines' ? `<label class="cs-option"><span>Mines <output data-mines-out>${rules.mines.start}</output></span>
      <input type="range" name="mines" min="${rules.mines.min}" max="${rules.mines.max}" value="${rules.mines.start}"></label>`
    : jeu === 'crash' ? `<label class="cs-option cs-auto"><span>Encaissement auto <small>facultatif</small></span>
      <span class="cs-field"><input name="auto" inputmode="decimal" autocomplete="off" maxlength="6" placeholder="à la main"><b aria-hidden="true">×</b></span></label>`
    : jeu === 'slots' ? `${autoFields([['tours', 'Nombre de tours', '∞'], ['stop_gain', 'Stop à +ROY', 'aucun'], ['stop_perte', 'Stop à −ROY', 'aucun']])}<input type="hidden" name="machine">`
    : jeu === 'poulet' ? `<fieldset class="cs-seg cs-levels"><legend>Difficulté</legend><div>${Object.entries(rules.poulet.levels).map(([v, l]) => `<label><input type="radio" name="risque" value="${v}"${v === rules.poulet.preset ? ' checked' : ''}><span>${l.label}</span></label>`).join('')}</div></fieldset>`
    : jeu === 'dice' ? diceOption()
    : jeu === 'cascade' ? `<fieldset class="cs-seg"><legend>Risque</legend><div>${Object.entries(rules.cascade.labels).map(([v, label]) => `<label><input type="radio" name="risque" value="${v}"${v === rules.cascade.risk ? ' checked' : ''}><span>${label}</span></label>`).join('')}</div></fieldset>` : '';
  const panel = `
      ${betField(rules.maxBet)}
      ${chipRow([100, 500, 1000, 5000], 'Mises rapides', fr)}
      ${option}
      <button class="cs-go" data-go disabled>Jouer</button>
      <div class="cs-moves" data-moves hidden></div>
      ${SAY}`;
  return gamePage({ ...page, attrs: ` data-rules="${esc(JSON.stringify(rules))}"`, panel, back: `Rend ${RETURNS[jeu]} des mises`,
    rule: `${TEXTS[jeu][0]} ${jeu === 'blackjack' ? 'Bien joué, il rend' : 'Il rend'} ${RETURNS[jeu]} des mises en moyenne. Mise de 0 à ${fr(rules.maxBet)}, 0 pour jouer pour le fun. Une partie ne peut pas gagner plus de ${economy.sharePct()} % de la banque. Même solde, même banque et mêmes règles que sur Discord.` });
}

module.exports = { casino, casinoHome, arenaHome, casinoFeed, shelf };
