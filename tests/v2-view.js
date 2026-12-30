'use strict';
// Lire un message en Components V2 (src/v2.js) : ses textes, ses rangées de boutons, tous ses boutons.
const { CLASSIC, FIELD } = require('../src/v2');
const walk = (list, fn) => (list || []).forEach((c) => { fn(c); walk(c.components, fn); if (c.accessory) fn(c.accessory); });
const all = (m, keep) => { const out = []; walk(m.components, (c) => { if (keep(c)) out.push(c); }); return out; };
const texts = (m) => all(m, (c) => c.type === 10).map((c) => c.content);
const txt = (m) => texts(m).join('\n');
const rows = (m) => all(m, (c) => c.type === 1);
const buttons = (m) => all(m, (c) => c.type === 2);
const thumbnail = (m) => all(m, (c) => c.type === 11)[0]?.media.url || null;
// Tous les onglets de /roy solde réunis : pour vérifier ce qu'il dit, quel que soit l'onglet.
const tabs = (eco, ...args) => {
  const [id, who, now, claimed] = args;
  const all = ['solde', 'stats', 'bonus', 'jeux'].map((tab) => eco.balanceMessage(id, who, now, claimed, tab));
  return { ...all[0], components: all.flatMap((m) => m.components) };
};
// Un message habillé par v2.fromEmbed, relu comme le message à embed d'avant ; les autres passent tels quels.
function classic(o) {
  const box = o && Array.isArray(o.components) && o.components.find((c) => c.type === 17 && c.id === CLASSIC);
  if (!box) return o;
  const content = o.components.filter((c) => c.type === 10).map((c) => c.content).join('\n');
  const fields = box.components.filter((c) => c.type === 10 && c.id >= FIELD).map((c) => { const [first, ...rest] = c.content.split('\n'); return /^\*\*.*\*\*$/.test(first) ? { name: first.slice(2, -2), value: rest.join('\n') } : { name: '\u200b', value: c.content }; });
  const blocks = box.components.filter((c) => !(c.id >= FIELD)).flatMap((c) => (c.type === 10 ? [c.content] : c.type === 9 ? [c.components[0].content] : []));
  const isFoot = (t) => t.split('\n').every((l) => l.startsWith('-# '));
  const footer = blocks.length && isFoot(blocks[blocks.length - 1]) ? blocks.pop().replace(/^-# /gm, '') : null;
  const all = blocks.join('\n\n').split('\n');
  const at = all.findIndex((l) => l.startsWith('### '));
  const title = at >= 0 ? all.splice(at, 1)[0].slice(4) : undefined;
  const picture = box.components.find((c) => c.type === 12);
  const embed = { color: box.accent_color, title, description: all.join('\n'), ...(fields.length && { fields }), ...(footer && { footer: { text: footer } }), ...(picture && { image: { url: picture.items[0].media.url } }) };
  const flags = (o.flags || 0) & ~32768;
  return { ...o, content, embeds: [embed], components: box.components.filter((c) => c.type === 1), flags: flags || undefined };
}
module.exports = { texts, txt, rows, buttons, thumbnail, tabs, classic };
