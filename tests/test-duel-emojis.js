'use strict';
// Emojis d'application du /duel : repli sur les emojis standard, markup personnalisé, une image par emoji.
const fs = require('fs');
const path = require('path');
const duel = require('../src/duel');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const dir = path.join(__dirname, '..', 'assets', 'duel-emojis');

ok(duel.EMOJI_KEYS.length === 15, '15 emojis');
for (const k of duel.EMOJI_KEYS) {
  const f = path.join(dir, `${k}.png`);
  const png = fs.existsSync(f) ? fs.readFileSync(f) : null;
  ok(png && png.length < 256 * 1024 && png.subarray(1, 4).toString() === 'PNG', `${k}.png : image PNG de moins de 256 Ko`);
  ok(/^[a-z0-9_]{2,32}$/.test(k), `${k} : nom valide pour Discord`);
}

// Sans emoji d'application : emojis standard
duel.setEmojis([]);
ok(duel.emoji('duel_pierre') === '🪨' && duel.emoji('bar_plein') === '🟨', 'repli : emojis standard');
const g = duel.challenge({ channelId: '1', a: '111111111111111111', b: '222222222222222222', names: { '111111111111111111': 'A', '222222222222222222': 'B' } }).game;
duel.accept(g.id, '222222222222222222');
let btn = duel.roundMessage(g).components[0].components;
ok(btn.length === 3 && btn.every((b) => b.emoji.name && !b.emoji.id), 'boutons : emoji standard sans identifiant');

// Avec emojis d'application
duel.setEmojis([{ id: '123456789012345678', name: 'duel_pierre', animated: false }, { id: '223456789012345678', name: 'rang_champion', animated: true }, { id: '1', name: 'inconnu' }]);
ok(duel.emoji('duel_pierre') === '<:duel_pierre:123456789012345678>', 'emoji personnalisé : <:nom:id>');
ok(duel.emoji('rang_champion') === '<a:rang_champion:223456789012345678>', 'emoji animé : <a:nom:id>');
ok(duel.emoji('duel_feuille') === '📄', 'un emoji non publié garde son repli');
btn = duel.roundMessage(g).components[0].components;
ok(btn[0].emoji.id === '123456789012345678' && !btn[1].emoji.id, 'bouton : identifiant pour Pierre, repli pour Feuille');
ok(duel.rankFor(900, 1).key === 'rang_champion' && duel.rankFor(0).key === 'rang_bronze', 'rangs : clé d\'emoji');
duel.setEmojis([]);

if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('duel-emojis: ok');
