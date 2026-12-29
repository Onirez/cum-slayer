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

// L'habillage commun du casino (demandé par le créateur le 29 déc. 2026) : un message à un embed devient un bloc V2. Les jeux
// continuent de décrire leur embed, converti à l'envoi. Titre, texte et champs, image, petite ligne de bas, puis les boutons dans
// le bloc (le lien vers le site, lui, monte à droite du titre, pour que les boutons du jeu tiennent sur une ligne). m.tabs : rangées
// d'onglets, sous le titre ; le content (ping, grands emojis) reste au-dessus, hors du bloc. Un message sans embed ne change pas.
const CLASSIC = 1; // identifiant du bloc issu d'un embed (les tests le relisent comme avant : tests/v2-view.js)
const FIELD = 100; // et ses champs : FIELD, FIELD + 1…
const MAX_TEXT = 4000; // limite de Discord pour tous les textes d'un message
function fromEmbed(m) {
  if (m.flags & FLAG || m.embeds?.length !== 1) return m;
  const e = m.embeds[0];
  const top = m.content ? [text(m.content)] : [];
  let room = MAX_TEXT - (m.content || '').length;
  const block = (...lines) => { const t = text(...lines); t.content = t.content.slice(0, Math.max(0, room)); room -= t.content.length; return t; };
  const foot = e.footer?.text ? block(...e.footer.text.split('\n').map((l) => `-# ${l}`)) : null; // réservée avant le reste
  const head = [e.author?.name && `-# ${e.author.name}`, e.title && `### ${e.title}`, !m.tabs && e.description].filter(Boolean);
  // m.lead : les premières lignes du texte vont sous les onglets, avec l'image à leur droite (le premier d'un classement).
  const lines = m.lead && e.description ? e.description.split('\n') : null;
  const face = lines ? null : e.thumbnail?.url || e.author?.icon_url;
  const fields = (e.fields || []).map((f) => [f.name && f.name !== '\u200b' ? `**${f.name}**` : null, f.value].filter(Boolean));
  // Sans image à droite du titre : le premier bouton lien y monte.
  const link = !face && head.length ? (m.components || []).flatMap((r) => r.components || []).find((b) => b.style === 5) : null;
  const rows = link ? mapButtons(m.components, (list) => list.filter((b) => b !== link)) : m.components || [];
  const parts = [
    head.length ? section(face ? thumbnail(face) : link, block(...head).content) : null,
    ...(m.tabs ? [...m.tabs, sep()] : []),
    lines ? section(e.thumbnail?.url ? thumbnail(e.thumbnail.url) : null, block(...lines.slice(0, m.lead)).content) : null,
    lines?.length > m.lead ? sep() : null,
    lines?.length > m.lead ? block(...lines.slice(m.lead)) : null,
    !lines && m.tabs && e.description ? block(e.description) : null,
    ...fields.map((lines, i) => ({ ...block(...lines), id: FIELD + i })),
    e.image?.url ? image(e.image.url) : null,
    foot,
    rows.length ? sep() : null,
    ...rows,
  ];
  const out = message(e.color, parts);
  out.components[0].id = CLASSIC;
  return { ...m, ...out, components: [...top, ...out.components], allowed_mentions: m.allowed_mentions };
}

module.exports = { FLAG, CLASSIC, FIELD, fromEmbed, text, sep, row, section, thumbnail, image, message, mapText, mapButtons };
