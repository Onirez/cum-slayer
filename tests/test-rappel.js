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

// Rappels pour quelqu'un d'autre
const BOT = '999999999999999999';
const BL = '233351173665456129';
const po = (s) => rappel.parse(s, now, { botId: BOT });
const ex = po(`rappel à <@${BL}> de se lever dans 6h stp <@${BOT}>`);
ok(ex && ex.target === BL && ex.at - now === 6 * 3_600_000 && ex.text === 'se lever', 'rappel à @X de … dans 6h');
ok(po(`<@${BOT}> rappelle à <@!${BL}> de bosser dans 30 min`).target === BL, 'rappelle à <@!id>');
ok(po(`rappelle <@${BL}> de dormir dans 30 min`).text === 'dormir' && po(`rappel pour <@${BL}> : manger dans 1h`).text === 'manger', 'rappelle @X / rappel pour @X');
ok(po('rappelle-moi dans 2h').target === null && po(`rappelle-moi de ping <@${BL}> dans 2h`).target === null, 'rappel perso inchangé');
ok(po('rappelle à @everyone de dormir dans 2h') === null && po('rappelle à <@&123456> de dormir dans 2h') === null, 'ni @everyone ni rôle');
ok(po(`rappelle à <@${BOT}> de dormir dans 2h`) === null, 'le bot lui-même : pas un rappel');
const file2 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rappel-')), 'reminders.json');
const h2 = (content, userId = 'u1') => rappel.handle({ content, userId, channelId: 'c', messageId: 'm', botId: BOT, now, file: file2 });
const conf = h2(`rappel à <@${BL}> de se lever dans 6h`);
ok(conf.startsWith('Noté') && conf.includes(`<@${BL}>`), 'confirmation avec la cible');
const dd = rappel.takeDue(now + 6 * 3_600_000, file2);
ok(dd.length === 1 && dd[0].user_id === BL && dd[0].by === 'u1', 'stocké pour la cible, demandeur noté');
const dl = rappel.delivery({ ...dd[0], text: '@everyone se lever' });
ok(dl.content.startsWith(`<@${BL}> ⏰ Rappel (demandé par <@u1>)`) && JSON.stringify(dl.allowedMentions.users) === `["${BL}"]` && !dl.allowedMentions.parse, 'ping la cible seule, cite le demandeur');
for (let i = 0; i < rappel.MAX_PER_USER; i += 1) h2(`rappel à <@${BL}> de x dans 2h`);
ok(/déjà/.test(h2(`rappel à <@${BL}> de x dans 2h`)), 'plafond par demandeur');
ok(/assez/.test(h2(`rappel à <@${BL}> de x dans 2h`, 'u2')), 'plafond par cible');

ok(!('reply' in rappel.delivery({ user_id: 'u9', message_id: null, text: 'x' })), 'sans message d’origine : pas de reply');
// Rappels récurrents
const rec = (s) => rappel.parse(s, now, { botId: BOT });
let rc = rec('cûm rappelle-moi tous les lundis à 18h de lancer la game');
ok(rc.every === 1 && rc.at === zonedTimeToUtc(2026, 12, 21, 18, 0) && rc.text === 'lancer la game', 'tous les lundis à 18h : lundi suivant (aujourd’hui lundi, 18h déjà passée)');
rc = rec('rappelle-moi chaque jour à 9h30 de boire');
ok(rc.every === 'day' && rc.at === zonedTimeToUtc(2026, 12, 15, 9, 30) && rc.text === 'boire', 'chaque jour : demain 9h30');
ok(rec('rappelle-moi tous les jours à 21h').at === zonedTimeToUtc(2026, 12, 14, 21, 0), 'tous les jours à 21h : ce soir');
ok(rec('rappelle-moi tous les dimanches à 21h').at === zonedTimeToUtc(2026, 12, 20, 21, 0) && rec('rappelle-moi chaque vendredi à 8h').every === 5, 'dimanche = 0, vendredi = 5');
ok(/heure/.test(rec('rappelle-moi tous les lundis').error) && /heure/.test(rec('rappelle-moi tous les lundis à 99h').error), 'sans heure valable : message d’aide');
ok(/toi seulement/.test(rec(`rappelle à <@${BL}> de bosser tous les lundis à 18h`).error), 'récurrent pour un autre : refusé');
ok(rec('rappelle-moi tous les lundis à 18h ce qu’on disait') === null, 'question : pas un rappel');
const file3 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rappel-')), 'reminders.json');
const h3 = (content, userId = 'u1', t = now) => rappel.handle({ content, userId, channelId: 'c', messageId: 'm', botId: BOT, now: t, file: file3 });
ok(/Tous les lundis à 18h00/.test(h3('rappelle-moi tous les lundis à 18h de x')) && /Tous les jours à 9h30/.test(h3('rappelle-moi chaque jour à 9h30')), 'confirmation lisible');
h3('rappelle-moi tous les mardis à 10h');
ok(/3 rappels récurrents/.test(h3('rappelle-moi tous les mercredis à 10h')) && h3('rappelle-moi tous les mercredis à 10h', 'u2').startsWith('Noté'), 'plafond de 3 récurrents par personne');
const lundi = zonedTimeToUtc(2026, 12, 21, 18, 0);
const fired = rappel.takeDue(lundi, file3);
const lun = fired.filter((x) => x.every === 1);
ok(lun.length === 1 && lun[0].text === 'x' && fired.some((x) => x.every === 'day'), 'le rappel du lundi part, avec le quotidien en retard (une seule occurrence chacun)');
const again = rappel.takeDue(lundi + 3_600_000, file3);
ok(again.length === 0, 'et rien ne repart tout de suite');
ok(rappel.takeDue(zonedTimeToUtc(2026, 12, 28, 18, 0), file3).some((x) => x.every === 1), 'il revient le lundi suivant');
ok(rappel.takeDue(zonedTimeToUtc(2027, 1, 20, 18, 0), file3).some((x) => x.every === 1), 'et après un long arrêt, une seule occurrence est envoyée');
ok(!('reply' in rappel.delivery({ ...lun[0] })), 'récurrent : pas de reply sur le message d’origine');
// Annulation
ok(/Fait, \d+ rappels supprimés/.test(h3('cûm annule mes rappels')) && /aucun rappel/.test(h3('annule mes rappels')), 'annule mes rappels');
ok(JSON.parse(fs.readFileSync(file3, 'utf8')).reminders.every((x) => x.user_id === 'u2') && JSON.parse(fs.readFileSync(file3, 'utf8')).reminders.length === 1, 'les rappels des autres ne sont pas touchés par l’annulation');

console.log(`test-rappel ok (${n} vérifications)`);
