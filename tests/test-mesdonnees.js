'use strict';
// Export /mesdonnees : uniquement les données de la personne, rien si rien n'est stocké, troncature au-delà de la limite.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesdonnees-'));
process.env.USERMEM_DIR = path.join(tmp, 'users');
const um = require('../src/usermem');
const md = require('../src/mesdonnees');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111';
const B = '222222222222222222';
const C = '333333333333333333';

const entry = (i, content) => um.makeEntry({ messageId: String(9000000000000000 + i), channelId: '555555555555555555', channelName: 'blabla', timestamp: 1763856000000 + i * 1000, content });
(async () => {
await um.mergeEntries(A, [entry(1, 'bonjour A'), entry(2, 'salut encore')]);
await um.mergeEntries(B, [entry(3, 'secret de B')]);
um.addNote(A, B, 'aime les chats');

const exp = md.buildExport(A);
ok(exp && exp.entries === 2 && exp.notes === 1 && exp.truncated === 0, 'export A : 2 messages, 1 note');
const doc = JSON.parse(exp.json);
ok(doc.utilisateur === A && doc.messages.length === 2 && doc.notes[0].text === 'aime les chats', 'contenu de A');
ok(!exp.json.includes('secret de B'), "rien d'un autre membre");
ok(md.buildExport(C) === null, 'rien de stocké : null');
um.setOptout(C, true);
ok(md.buildExport(C) && JSON.parse(md.buildExport(C).json).opt_out === true, 'opt-out seul : export non vide');

// Troncature : on garde les plus récents.
const big = [];
for (let i = 0; i < 40; i++) big.push(entry(100 + i, 'x'.repeat(400)));
await um.mergeEntries(B, big);
const cut = md.buildExport(B, { maxBytes: 8000 });
ok(cut.truncated > 0 && cut.entries + cut.truncated === 41 && Buffer.byteLength(cut.json) <= 8000, 'trop gros : les plus anciens sont retirés');
ok(JSON.parse(cut.json).messages.at(-1).c === 'x'.repeat(400), 'les plus récents sont gardés');
ok(md.MAX_BYTES < 10 * 1024 * 1024, 'limite sous 10 Mio');
ok(md.commandPayload().name === 'mesdonnees' && md.commandPayload().dm_permission === false, 'commande slash sans DM');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('mesdonnees: ok');
})();
