'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const anniv = require('../src/anniv');
const { zonedTimeToUtc } = require('../src/paris_time');

let n = 0;
const ok = (cond, label) => { assert.ok(cond, label); n += 1; };
const same = (s, exp) => JSON.stringify(anniv.parse(s)) === JSON.stringify(exp);

ok(same('cûm mon anniversaire est le 12 mars', { userId: null, day: 12, month: 3 }), 'date en lettres');
ok(same('mon anniv c’est le 1er août', { userId: null, day: 1, month: 8 }) && same('c’est mon anniversaire le 03/05', { userId: null, day: 3, month: 5 }), '1er, accents, jj/mm');
ok(same('l’anniversaire de <@111> est le 9 fevrier', { userId: '111', day: 9, month: 2 }), 'un membre');
ok(anniv.parse('mon anniversaire était génial') === null && anniv.parse('c’est quand mon anniversaire ?') === null && anniv.parse('mon anniv est le 31/02') === null && anniv.parse('mon anniv est le 12 marseille') === null, 'pas de date valide : null');

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'anniv-')), 'birthdays.json');
const h = (content, userId, extra = {}) => anniv.handle({ content, userId, channelId: 'c', creatorId: 'boss', file, ...extra });
ok(h('salut', 'u') === null && !fs.existsSync(file), 'message normal : rien');
ok(/Seul Onirez/.test(h('anniversaire de <@111> le 3 mai', 'u')) && !fs.existsSync(file), 'les autres : créateur seulement');
ok(/Un bot/.test(h('anniversaire de <@222> le 3 mai', 'boss', { botIds: ['222'] })), 'pas de bot');
ok(h('mon anniv est le 15 décembre', 'u').includes('15 décembre') && h('anniversaire de <@111> le 29/02', 'boss').includes('<@111>'), 'enregistré');

const bot = (content) => h(content, 'arch', { helperIds: ['arch'], botIds: ['222'] });
ok(/je la garde/.test(bot('anniversaire de <@111> le 1/01')), 'bot autorisé : ne remplace jamais');
ok(bot('anniversaire de <@333> le 1/01').startsWith('Noté') && /Un bot/.test(bot('anniversaire de <@222> le 1/01')), 'bot autorisé : ajoute un membre, pas un bot');

const at = (y, mo, d, hh) => zonedTimeToUtc(y, mo, d, hh, 0);
ok(anniv.takeDue(at(2026, 12, 15, 9), file).length === 0, 'pas avant 10 h');
ok(anniv.takeDue(at(2026, 12, 15, 10), file)[0].userId === 'u' && anniv.takeDue(at(2026, 12, 15, 18), file).length === 0, 'une fois par an');
ok(anniv.takeDue(at(2027, 12, 15, 11), file).length === 1, 'de nouveau l’année suivante');
ok(anniv.takeDue(at(2027, 2, 28, 12), file)[0].userId === '111', '29 février fêté le 28 hors année bissextile');
ok(JSON.stringify(anniv.wish('u').allowedMentions) === '{"users":["u"]}', 'seule la personne est pingée');

console.log(`test-anniv ok (${n} vérifications)`);
