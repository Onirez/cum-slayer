'use strict';
// Membres encore sur le serveur, pour les classements (demandé par le créateur le 23 déc. 2026) : ceux qui sont partis ne s'y
// affichent plus et ne montent plus sur les podiums ; leurs scores restent dans les fichiers s'ils reviennent. Le pont branche
// sa liste de membres (set) ; tant qu'elle n'est pas complète (démarrage), personne n'est retiré. Pas de Discord ici.
let check = () => true;
function set(fn) { check = typeof fn === 'function' ? fn : () => true; }
function here(id) {
  try { return check(id) !== false; } catch { return true; }
}

module.exports = { set, here };
