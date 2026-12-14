'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rappel = require('../src/rappel');
const { zonedTimeToUtc } = require('../src/paris_time');

let n = 0;
const ok = (cond, label) => { assert.ok(cond, label); n += 1; };

const now = zonedTimeToUtc(2026, 12, 14, 20, 0);
const p = (s) => rappel.parse(s, now);
const delay = (s) => (p(s) ? p(s).at - now : null);

ok(delay('cûm rappelle-moi dans 2 h de lancer la game') === 7_200_000 && p('cûm rappelle-moi dans 2 h de lancer la game').text === 'lancer la game', 'dans 2 h + texte');
ok(delay('<@123> rappelle moi dans 10 min stp') === 600_000 && p('<@123> rappelle moi dans 10 min stp').text === '', 'mention, sans texte');
ok(delay('dans 1h30 rappelle-moi de manger') === 5_400_000 && p('dans 1h30 rappelle-moi de manger').text === 'manger', 'dans 1h30, temps avant la demande');
ok(delay('rappelle-moi dans une heure') === 3_600_000 && delay('rappelle-moi dans 3 jours') === 3 * 86_400_000 && delay('rappelle-moi dans 45s') === 45_000, 'une heure, jours, secondes');
ok(p('rappelle-moi à 21h30 d’appeler Léo').at === zonedTimeToUtc(2026, 12, 14, 21, 30) && p('rappelle-moi à 21h30 d’appeler Léo').text === 'appeler Léo', 'heure du jour');
ok(p('rappelle-moi à 9h').at === zonedTimeToUtc(2026, 12, 15, 9, 0), 'heure passée : demain');
ok(p('rappelle-moi demain à 21h').at === zonedTimeToUtc(2026, 12, 15, 21, 0), 'demain à');
ok(p('rappelle-moi ce qu’on disait à 18h') === null, 'question, pas un rappel');
ok(p('rappelle-moi le nom du gars') === null && p('je dors dans 2h') === null && p('rappelle-moi à 99h') === null, 'sans heure ou sans demande : null');
ok(p('rappelle-moi dans 2 secrets') === null, 'unité collée à un mot : ignorée');

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rappel-')), 'reminders.json');
const h = (content, userId = 'u1') => rappel.handle({ content, userId, channelId: 'c', messageId: 'm', now, file });
ok(h('salut') === null && !fs.existsSync(file), 'message normal : rien');
ok(/30 jours/.test(h('rappelle-moi dans 40 jours')) && /Trop court/.test(h('rappelle-moi dans 2s')), 'bornes');
ok(h('rappelle-moi dans 1 min de tester').startsWith('Noté'), 'enregistré');
for (let i = 1; i < rappel.MAX_PER_USER; i += 1) h('rappelle-moi dans 2 h');
ok(/déjà/.test(h('rappelle-moi dans 2 h')) && h('rappelle-moi dans 2 h', 'u2').startsWith('Noté'), 'plafond par personne');
ok(rappel.takeDue(now, file).length === 0, 'rien avant l’heure');
const due = rappel.takeDue(now + 60_000, file);
ok(due.length === 1 && rappel.takeDue(now + 60_000, file).length === 0, 'envoyé une seule fois');
const d = rappel.delivery({ ...due[0], text: '@everyone' });
ok(JSON.stringify(d.allowedMentions.users) === '["u1"]' && !d.allowedMentions.parse, 'seul l’auteur est pingé');

console.log(`test-rappel ok (${n} vérifications)`);
