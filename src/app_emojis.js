'use strict';
// Emojis d'application (images publiées sur l'application Discord) : le pont charge la liste au démarrage,
// chaque jeu les demande par nom avec un emoji standard de repli.
const custom = new Map(); // nom -> { id, name, animated }
function set(list) {
  custom.clear();
  for (const e of list || []) if (e && e.name && e.id) custom.set(e.name, { id: String(e.id), name: e.name, animated: Boolean(e.animated) });
}
const markup = (key, fallback) => { const e = custom.get(key); return e ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : fallback; };
// Emoji d'un bouton : objet { id, name, animated } ou { name } (emoji standard).
const button = (key, fallback) => { const e = custom.get(key); return e ? { id: e.id, name: e.name, animated: e.animated } : { name: fallback }; };
const count = () => custom.size;
const all = () => [...custom.values()];

module.exports = { set, markup, button, count, all };
