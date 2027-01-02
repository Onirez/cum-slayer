'use strict';

/**
 * Ossature des pages du site : tête HTML, menu de gauche, en-tête avec le portefeuille, recherche, barre du téléphone et pied de
 * page, plus les petits outils communs aux gabarits (views.js, casino-views.js). Tout texte variable est échappé.
 */

const fs = require('fs');
const path = require('path');
const economy = require('../src/economy');
const arena = require('../src/arena');

// Jeton de cache des CSS/JS et dessins (Safari garde sinon les anciennes feuilles).
const SCRIPTS = ['sounds', 'slotfx', 'slots', 'poulet', 'casino', 'duels', 'casse', 'roulette', 'baccarat', 'poker', 'chaos', 'bourse', 'boutique', 'site'];
const ASSET_V = (() => {
  try {
    const h = require('crypto').createHash('sha1');
    const art = fs.readdirSync(path.join(__dirname, 'public')).filter((f) => f.endsWith('.webp')).sort(); // une image redessinée change d'adresse
    for (const f of ['style.css', 'icones.svg', 'logo.svg', 'arene.svg', 'arene-logo.svg', ...SCRIPTS.map((s) => `${s}.js`), ...art]) h.update(fs.readFileSync(path.join(__dirname, 'public', f)));
    return h.digest('hex').slice(0, 10);
  } catch { return String(Date.now()); }
})();

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fr(n) { return n == null ? '—' : Number(n).toLocaleString('fr-FR'); }
// Texte où l'adresse d'un site devient un lien.
const linked = (text) => esc(text).replace(/https:\/\/[^\s,&]+/g, (u) => `<a href="${u}">${u.slice(8).replace(/\./g, '.<wbr>')}</a>`);
function initial(name) { return esc(Array.from(String(name || '?').replace(/^Exemple_/, ''))[0]?.toUpperCase() || '?'); }
function icon(name) { return `<svg class="icon" aria-hidden="true"><use href="/static/icones.svg?v=${ASSET_V}#${name}"/></svg>`; }
// La couronne du membre en pastille sur sa photo, partout sur le site.
function avatar(m) {
  const face = m.avatar ? `<img class="av" src="${esc(m.avatar)}" alt="" width="68" height="68" loading="lazy">` : `<span class="av" aria-hidden="true">${initial(m.name)}</span>`;
  if (!m.id) return face;
  const level = economy.crownsOf(m.id);
  return `<span class="crowned">${face}<img class="crown-badge" src="/static/crown-${level}.png" alt="Couronne ${economy.CROWNS[level - 1]}"></span>`;
}
function arrowLink(href, label) { return `<a class="more" href="${href}">${label} ${icon('next')}</a>`; }
// Montant en ROY, suivi de la pièce.
function amount(n, sign = '') { return `<span class="amount">${sign}${fr(n)}<img src="/static/roy.png" alt=" ROY" width="18" height="18"></span>`; }

// Jeux du casino, dans l'ordre du menu : nom, accroche, nom court (menu, barre étroite).
const GAMES = {
  blackjack: ['Blackjack', 'Bats le croupier à 21'],
  roulette: ['Roulette', 'Rouge, noir, ou le 17'],
  baccarat: ['Baccarat', 'Vise le 9'],
  mines: ['Mines', 'Un clic de trop, boum'],
  slots: ['Machines à sous', 'Trois machines, trois bonus', 'Slots'],
  cascade: ['Cascade', 'Lâche la bille'],
  dice: ['Dice', 'Au-dessus ou en dessous ?'],
  pont: ['Pont', 'Gauche ou droite ?'],
  poulet: ['Poulet Pressé', 'Traverse avant le camion', 'Poulet'],
  hilo: ['Plus haut ou plus bas', 'Devine la carte', 'Haut ou bas'],
  crash: ['Crash', 'Encaisse à temps'],
  bourse: ['Bourse', 'Achète bas, revends haut'],
  poker: ['Poker', 'Bluffe tes potes'],
  chaos: ['Chaos', 'Vide ta main avant tes potes'],
  casse: ['Casse', 'La banque, à plusieurs'],
  pfc: ['Pierre-feuille-ciseaux', 'En deux manches', 'Pierre-feuille…'],
  echecs: ['Échecs', 'Mate ton pote, ou l’IA'],
  puissance4: ['Puissance 4', 'Quatre à la suite'],
};
// L'Arène du Royaume (src/arena.js) : les jeux qui ont quitté le casino ont leur page sous /arene.
const inArena = (k) => arena.split() && arena.SITE_GAMES.includes(k);
const gameHref = (k) => `/${inArena(k) ? 'arene' : 'casino'}?jeu=${k}`;
const gameArt = (k) => `/static/${inArena(k) ? 'arene' : 'casino'}-${k}.webp?v=${ASSET_V}`; // l'affiche
const PAGES = [
  ['/', 'QG', 'home'], ['/classement', 'Classement', 'rank'], ['/membres', 'Membres', 'people'],
  ['/hall-of-fame', 'Hall of Fame', 'trophy'], ['/guide', 'Mode d\'emploi', 'guide'],
];
const LOGS = ['/admin/logs', 'Logs', 'log'];
const COINS = 'Les ROY n’ont aucune valeur réelle.';
const DEMO_NOTICE = '<span class="demo" title="Données fictives">Mode démo</span>';

function head(title, area) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="${area ? '#140d12' : '#0e1628'}">
<title>${esc(title)} · ${area ? arena.NAME : 'cûm slayer'}</title>
<link rel="icon" href="/static/${area ? 'arene.svg' : 'avatar.jpg'}"><link rel="preload" href="/static/fonts/jakarta-variable.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/static/style.css?v=${ASSET_V}">${SCRIPTS.map((s) => `<script src="/static/${s}.js?v=${ASSET_V}" defer></script>`).join('')}</head>`;
}
function logo(href = '/', area = false) {
  const img = `<img src="/static/${area ? 'arene-logo' : 'logo'}.svg?v=${ASSET_V}" alt="${area ? arena.NAME : 'cûm slayer'}" width="307" height="66">`;
  return href ? `<a class="logo" href="${href}">${img}</a>` : `<span class="logo">${img}</span>`;
}

// Portefeuille : le solde et le bouton de l'en-tête, le détail dans un panneau. site/public/casino.js le tient à jour.
function purse(me) {
  const sum = fr(me.closed ? null : me.balance); // solde inconnu : pas 0
  return `<details class="drop purse" data-purse="${esc(JSON.stringify(me))}">
    <summary aria-label="Portefeuille"><span class="purse-sum"><b data-balance>${sum}</b><img src="/static/roy.png" alt="ROY" width="22" height="22"></span><span class="purse-go${me.daily === null ? '' : ' gift'}" data-purse-go>${icon(me.daily === null ? 'wallet' : 'gift')}<span>${me.daily === null ? 'Portefeuille' : 'Récupérer'}</span></span></summary>
    <div class="drop-panel purse-panel">
      <div class="purse-top"><img src="/static/roy.png" alt="" width="54" height="54"><div><span class="small">Ton solde</span><b class="purse-total" data-balance>${sum}</b></div></div>
      ${me.closed ? `<p class="purse-say bad">${linked(me.closed)}</p>` : ''}
      <figure class="purse-curve" data-curve hidden></figure>
      <button type="button" class="btn go" data-claim hidden></button>
      <button type="button" class="btn dark" data-loan hidden></button>
      <p class="purse-say" role="status" data-purse-say></p>
      <details class="purse-give" data-give><summary class="btn dark"><span class="give-closed">${icon('gift')} Faire un don</span><span class="give-open">${icon('left')} Retour</span></summary>
        <form class="cs-setup">
          <label class="cs-option"><span>À qui</span><select name="membre"><option value="">Choisir un membre</option></select></label>
          <label class="cs-option"><span>Montant</span><span class="cs-field"><input name="montant" inputmode="decimal" autocomplete="off" maxlength="12" placeholder="500, 2k ou max"><img src="/static/roy.png" alt="ROY"></span></label>
          <fieldset class="cs-seg"><legend>Annoncer sur Discord</legend><div><label><input type="radio" name="salon" value="oui" checked><span>Oui</span></label><label><input type="radio" name="salon" value="non"><span>Non</span></label></div></fieldset>
          <button class="btn go" disabled>Donner</button>
        </form>
      </details>
      <dl class="purse-facts">
        <div><dt>${icon('flame')} Série</dt><dd data-streak></dd></div>
        <div data-crown hidden><dt><a href="/casino?jeu=boutique">${icon('crown')} Couronne</a></dt><dd></dd></div>
        <div><dt>${icon('gift')} Quotidien</dt><dd data-next></dd></div>
        <div><dt>${icon('bank')} Banque</dt><dd data-bank></dd></div>
        <div data-airdrop hidden><dt>${icon('gift')} Airdrop</dt><dd></dd></div>
        <div data-jail hidden><dt>${icon('lock')} Prison</dt><dd></dd></div>
      </dl>
      <p class="small">Le même solde que sur Discord et dans tous les jeux du Royaume. Braquages : sur Discord, avec /braquage.</p>
    </div>
  </details>`;
}

function layout({ title, active = '', jeu = null, user = null, demo = false, area = false, body }) {
  const casino = Boolean(user && user.casino);
  const guest = Boolean(user && user.guest); // membre d'un serveur du casino seul : aucune page du Royaume
  // L'Arène ouverte, le site a trois maisons qui ne se mélangent pas : le casino, L'Arène et Le Royaume (classements, fiches,
  // stats des membres). Dans les deux premières, seul le passage de l'une à l'autre reste ; « / » propose les trois.
  const zone = !arena.split() ? null : area ? 'arene' : active.startsWith('/casino') ? 'casino' : 'royaume';
  const play = zone === 'casino' || zone === 'arene';
  const royal = zone ? [['/royaume', 'QG', 'home'], ...PAGES.slice(1)] : PAGES;
  const pages = guest || play ? [] : user && user.admin ? [...royal, LOGS] : royal;
  const here = (href) => `href="${href}"${href === active || (jeu && href === gameHref(jeu)) ? ' aria-current="page"' : ''}`;
  const home = area ? '/arene' : '/casino';
  const entry = ([href, label, glyph]) => `<a ${here(href)} title="${esc(label)}">${icon(glyph)}<span>${label}</span></a>`;
  const games = casino && zone !== 'royaume' ? Object.entries(GAMES).filter(([k]) => inArena(k) === area).map(([k, [name, , short]]) => [gameHref(k), short || name, k]) : [];
  // Le casino et L'Arène, côte à côte tant qu'ils sont séparés.
  const places = !casino ? [] : [['/casino', 'Casino', 'casino'], ...(arena.split() ? [['/arene', 'L’Arène', 'duel']] : [])];
  const store = ['/casino?jeu=boutique', 'Boutique', 'crown'];
  const royaume = active !== '/casino' && active !== '/arene';
  const rail = `<aside class="rail" id="menu" aria-label="Menu" data-shell>
  <div class="rail-head"><button type="button" class="bar-btn" data-rail aria-label="Réduire ou agrandir le menu">${icon('menu')}</button>
    <div class="rail-tiles">${places.map(([href, label, glyph]) => `<a class="rail-tile" ${here(href)} title="${label}">${icon(glyph)}<span>${label}</span></a>`).join('')}${guest || play ? '' : `<a class="rail-tile royaume${royaume ? ' on' : ''}" href="${zone ? '/royaume' : '/'}" title="Royaume">${icon('crown')}<span>Royaume</span></a>`}</div>
  </div>
  <div class="rail-scroll">
    ${games.length ? `<nav class="rail-box" aria-label="Jeux"><h2>Jeux</h2>${[...(area ? [] : [store]), ...games].map(entry).join('')}</nav>` : ''}
    ${guest || play ? '' : `<nav class="rail-box" aria-label="Navigation"><h2>Le Royaume</h2>${pages.map(entry).join('')}</nav>`}
  </div>
</aside>`;
  const me = user ? `<details class="drop who"><summary aria-label="Ton compte · ${esc(user.name)}">${avatar(user)}</summary>
      <div class="drop-panel"><p class="who-name">${avatar(user)}<strong>${esc(user.name)}</strong></p>
        ${guest || play ? '' : `<a href="/moi">${icon('user')} Ma fiche</a><a href="/guide">${icon('guide')} Mode d’emploi</a>`}
        <form method="post" action="/logout"><button>${icon('logout')} Se déconnecter</button></form></div></details>` : '';
  // Dessins des jeux en fond (style) : ce ne sont que des vignettes.
  const finder = `<dialog class="finder" data-finder aria-label="Rechercher">
  <form method="get" action="${guest || play ? home : '/membres'}" class="field">${icon('search')}<input type="search" name="q" maxlength="60" autocomplete="off" placeholder="${play ? 'Chercher un jeu' : 'Jeu, page ou membre'}" aria-label="Rechercher"><button type="button" class="cs-mini" data-close autofocus>Fermer</button></form>
  <div class="finder-list">${games.length ? `<div class="finder-games">${games.map(([href, , k]) => `<a href="${href}" data-name="${esc(GAMES[k][0])}"><i style="background-image:url(${gameArt(k)})"></i><span>${GAMES[k][0]}</span></a>`).join('')}</div>` : ''}
    <div class="finder-pages">${[...places, ...pages, ...(guest || play ? [] : [['/moi', 'Ma fiche', 'user']])].map(([href, label, glyph]) => `<a href="${href}" data-name="${esc(label)}">${icon(glyph)}<span>${label}</span></a>`).join('')}
      <button type="button" data-members${play ? ' data-off' : ''} hidden>${icon('people')}<span></span></button></div></div>
</dialog>`;
  const dock = `<nav class="dock" aria-label="Raccourcis" data-shell><button type="button" data-menu aria-expanded="false" aria-controls="menu">${icon('menu')}<span>Menu</span></button>${[...places, ...(guest || play ? [] : royal.slice(0, 4 - Math.max(1, places.length)))].map(entry).join('')}</nav>`;
  const cols = [
    ...(games.length ? [[area ? 'L’Arène' : 'Casino', games.map(([href, , k]) => [href, GAMES[k][0]])]] : []),
    ...(guest || play ? [] : [['Le Royaume', [...royal, ['/moi', 'Ma fiche']]]]),
  ];
  const foot = `<footer class="foot">
  <div class="foot-cols">${cols.map(([name, links]) => `<div><h2>${name}</h2><ul>${links.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ul></div>`).join('')}
    <div><h2>Sur Discord</h2><ul>${(area ? ['/pfc', '/echecs', '/puissance4', '/chaos', '/reflexe', '/qui-a-dit'] : [...(casino ? ['/roy solde', '/roy boutique', '/braquage', '/casse', ...(arena.split() ? [] : ['/pfc', '/echecs', '/puissance4'])] : []), ...(guest || play ? [] : ['/stats'])]).map((c) => `<li><code>${c}</code></li>`).join('')}</ul></div></div>
  <div class="foot-end">${logo(play ? `/${zone}` : !zone && (area || guest) ? home : '/', area)}<p>${casino ? `${COINS} Ici, on ne gagne que le droit de la ramener.` : 'Le site du Royaume.'}</p></div>
</footer>`;
  return `${head(title, area)}
<body class="app"${zone ? ` data-area="${zone}"` : ''}${user && user.rail ? ` data-rail="${user.rail}"` : ''}>
<a class="skip" href="#contenu">Aller au contenu</a>
<div class="page-progress" aria-hidden="true" hidden></div>
${rail}
<div class="veil" data-veil hidden></div>
<div class="stage">
  <header class="bar">${logo(play ? `/${zone}` : !zone && casino ? home : '/', area)}${user && user.wallet ? purse(user.wallet) : ''}
    <div class="bar-side">${demo ? DEMO_NOTICE : ''}<button type="button" class="bar-btn" data-find aria-label="Rechercher">${icon('search')}<span>Rechercher</span></button>${me}</div></header>
  <main id="contenu" tabindex="-1">${body}</main>
  ${foot}
</div>
${dock}
${finder}
</body></html>`;
}

// Bandeau de tête d'une page : titre sur le fond du site (site/public/fond.svg), avec un décor (site/public/deco-*.webp).
function banner({ title, lead, art, extra = '' }) {
  return `<header class="banner"><div><h1>${title}</h1><p class="lead">${lead}</p>${extra}</div>${art ? `<img class="banner-art" src="/static/deco-${art}.webp" alt="">` : ''}</header>`;
}

module.exports = { ASSET_V, GAMES, inArena, gameHref, gameArt, COINS, DEMO_NOTICE, esc, linked, fr, initial, icon, avatar, arrowLink, amount, head, logo, layout, banner };
