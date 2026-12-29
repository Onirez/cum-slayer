'use strict';
// Lire un message en Components V2 (src/v2.js) : ses textes, ses rangées de boutons, tous ses boutons.
const walk = (list, fn) => (list || []).forEach((c) => { fn(c); walk(c.components, fn); if (c.accessory) fn(c.accessory); });
const all = (m, keep) => { const out = []; walk(m.components, (c) => { if (keep(c)) out.push(c); }); return out; };
const texts = (m) => all(m, (c) => c.type === 10).map((c) => c.content);
const txt = (m) => texts(m).join('\n');
const rows = (m) => all(m, (c) => c.type === 1);
const buttons = (m) => all(m, (c) => c.type === 2);
const thumbnail = (m) => all(m, (c) => c.type === 11)[0]?.media.url || null;
module.exports = { texts, txt, rows, buttons, thumbnail };
