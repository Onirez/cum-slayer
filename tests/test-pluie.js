'use strict';
// Pluie de ROY, caisse en mémoire : la somme est bloquée, partagée à la fin (20 % à la banque), ou rendue.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-pluie-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const pluie = require('../src/pluie');

let failed = 0;
const ok = (cond, name) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) failed += 1; };
const [HOST, B, C, D] = ['111111111111111111', '222222222222222222', '333333333333333333', '444444444444444444'];
eco.useLocal({ bank: 100_000, players: { [HOST]: 60_000, [B]: 0, [C]: 0, [D]: 0 } });
const total = () => eco.bank() + [HOST, B, C, D].reduce((t, id) => t + eco.balance(id), 0);
const now = Date.now();

ok(pluie.start({ hostId: HOST, channelId: 'c', amount: 1234 }).reason === 'amount' && pluie.start({ hostId: B, channelId: 'c', amount: 5000 }).reason === 'funds', 'montant non proposé ou sans les ROY : refusée');
let g = pluie.start({ hostId: HOST, channelId: 'c', amount: 10_000, now }).game;
ok(eco.balance(HOST) === 50_000 && eco.bank() === 100_000 && pluie.start({ hostId: HOST, channelId: 'c', amount: 5000 }).reason === 'busy', 'la somme est bloquée hors de la banque ; une pluie à la fois');
ok(pluie.click(g.id, HOST, now).reason === 'host' && [B, C, D].every((id) => pluie.click(g.id, id, now).ok) && pluie.click(g.id, B, now).reason === 'already', 'chacun ramasse une fois, pas celui qui paie');
ok(pluie.sweep(now + 1000).length === 1 && g.state === 'open', 'message à jour pendant la pluie');
g.dirty = false;
pluie.sweep(now + pluie.OPEN_MS);
ok(g.state === 'done' && g.result.share === 2666 && eco.balance(B) === 2666 && eco.balance(D) === 2666 && eco.bank() === 102_002 && total() === 160_000, 'fin : 80 % à parts égales, le reste à la banque, rien de créé');
let m = pluie.gameMessage(g);
ok(/\+2.666 ROY chacun/.test(m.embeds[0].description) && !m.components.length && m.allowed_mentions.parse.length === 0 && pluie.click(g.id, B).reason === 'gone', 'résultat sans ping ni bouton');

pluie.resetForTests();
g = pluie.start({ hostId: HOST, channelId: 'c', amount: 5000, now }).game;
pluie.sweep(now + pluie.OPEN_MS);
ok(g.result.share === 0 && eco.balance(HOST) === 50_000 && /rendus/.test(pluie.gameMessage(g).embeds[0].description), 'personne ne ramasse : rendue');
pluie.resetForTests();
g = pluie.start({ hostId: HOST, channelId: 'c', amount: 5000, now }).game;
ok(pluie.abort(g.id, HOST).ok && eco.balance(HOST) === 50_000 && total() === 160_000, 'message jamais affiché : rendue');

// La pluie animée : seulement quand toutes les tuiles sont publiées, seules dans le texte, et rien une fois tombée.
const appEmojis = require('../src/app_emojis');
g = pluie.start({ hostId: HOST, channelId: 'c', amount: 5000, now }).game;
appEmojis.set(pluie.EMOJI_KEYS.slice(1).map((name) => ({ id: '1', name })));
ok(pluie.gameMessage(g).content === '' && /🌧️ /.test(pluie.gameMessage(g).embeds[0].description.split('\n')[0]), 'tuiles incomplètes : ligne d\'emojis standard');
appEmojis.set(pluie.EMOJI_KEYS.map((name) => ({ id: '1', name })));
m = pluie.gameMessage(g);
ok(/^(?:(?:<:pluie_[1-3][1-5]:1>){5}\n?){3}$/.test(m.content) && m.embeds[0].description.startsWith('## '), 'pluie animée : quinze tuiles, une scène, seules dans le texte');
pluie.sweep(now + pluie.OPEN_MS);
ok(pluie.gameMessage(g).content === '', 'pluie finie : plus d\'animation');

process.exit(failed ? 1 : 0);
