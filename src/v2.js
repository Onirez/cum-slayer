'use strict';
// Messages Discord en « Components V2 » : un bloc coloré, du texte, des traits et des boutons, sans embed ni content.
// Un message passé en V2 ne peut plus revenir en arrière : toutes ses vues doivent l'être aussi.
const FLAG = 1 << 15; // IsComponentsV2

const text = (...lines) => ({ type: 10, content: lines.filter(Boolean).join('\n') });
const sep = () => ({ type: 14, divider: true, spacing: 1 });
const row = (...buttons) => ({ type: 1, components: buttons });
// Texte avec un bouton ou une image à droite ; sans accessoire, simple texte.
const section = (accessory, ...lines) => (accessory ? { type: 9, components: [text(...lines)], accessory } : text(...lines));
const thumbnail = (url) => ({ type: 11, media: { url } });
const image = (url) => ({ type: 12, items: [{ media: { url } }] });
// parts : les éléments dans l'ordre ; les vides (null, texte sans ligne, rangée sans bouton) sont retirés.
const message = (color, parts) => ({
  content: '',
  embeds: [],
  components: [{ type: 17, accent_color: color, components: parts.filter((p) => p && (p.type !== 10 || p.content) && (p.type !== 1 || p.components.length)) }],
  flags: FLAG,
  allowed_mentions: { parse: [] },
});

// Applique fn à chaque texte, à toute profondeur.
const mapText = (components, fn) => components.map((c) => (c.type === 10 ? { ...c, content: fn(c.content) } : c.components ? { ...c, components: mapText(c.components, fn) } : c));
// Applique fn aux boutons de chaque rangée, à toute profondeur (les messages classiques aussi) ; une rangée vidée s'en va.
const mapButtons = (components, fn) => components.flatMap((c) => {
  if (c.type === 1) { const buttons = fn(c.components); return buttons.length ? [{ ...c, components: buttons }] : []; }
  return [c.components ? { ...c, components: mapButtons(c.components, fn) } : c];
});

module.exports = { FLAG, text, sep, row, section, thumbnail, image, message, mapText, mapButtons };
