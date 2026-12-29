'use strict';
// Membres encore sur le serveur, pour les classements (demandé par le créateur le 23 déc. 2026) : ceux qui sont partis ne s'y
// affichent plus et ne montent plus sur les podiums ; leurs scores restent dans les fichiers s'ils reviennent. Le pont branche
// sa liste de membres (set) ; tant qu'elle n'est pas complète (démarrage), personne n'est retiré. Pas de Discord ici.
let check = () => true;
function set(fn) { check = typeof fn === 'function' ? fn : () => true; }
function here(id) {
  try { return check(id) !== false; } catch { return true; }
}

// Membres « de la maison » (Royaume et ROY Community, CASINO_GUILDS) : depuis que le casino est ouvert à tous les serveurs (demandé
// par le créateur le 29 déc. 2026), eux seuls touchent des ROY gratuits et voient les noms et classements. Strict, à l'inverse de
// here() : sans liste de membres, on ne donne rien. Sans pont (tests, démo), tout le monde en est.
let house = () => true;
function setHome(fn) { house = typeof fn === 'function' ? fn : () => true; }
function home(id) {
  try { return house(id) === true; } catch { return false; }
}

module.exports = { set, here, setHome, home };
