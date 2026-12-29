'use strict';
// Lire un message en Components V2 (src/v2.js) : ses textes, ses rangées de boutons, tous ses boutons.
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
  const all = ['solde', 'stats', 'jeux'].map((tab) => eco.balanceMessage(id, who, now, claimed, tab));
  return { ...all[0], components: all.flatMap((m) => m.components) };
};
module.exports = { texts, txt, rows, buttons, thumbnail, tabs };
