'use strict';
// Cascade : cases, rendu de 97 % à chaque risque, mise et gain, refus (banque, solde, prison), « Rejouer » et messages.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const cascade = require('../src/cascade');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222';
const BANK = 1e7;
const reset = (bank = BANK, have = 10_000) => { cascade.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); eco.useLocal({ bank, players: { [A]: have } }); };
const way = (rights) => Array.from({ length: cascade.ROWS }, (_, i) => (i < rights ? 1 : 0));
const start = (extra) => cascade.start({ userId: A, channelId: 'c1', bet: 100, ...extra });

// Rendu exact : les 4 096 chemins sont aussi probables les uns que les autres.
for (const risk of Object.keys(cascade.RISKS)) {
  let total = 0;
  for (let n = 0; n < 2 ** cascade.ROWS; n++) total += cascade.multiplier(risk, n.toString(2).split('1').length - 1);
  const rtp = (total / 2 ** cascade.ROWS) * 100;
  ok(Math.abs(rtp - eco.RETURNS.cascade) < 0.1, `risque ${risk} : rend ${rtp.toFixed(2)} % des mises`);
  const s = cascade.slots(risk);
  ok(s.length === cascade.ROWS + 1 && s.every((m, k) => m === s[cascade.ROWS - k]) && s[0] === cascade.top(risk) && s[6] < 1, `risque ${risk} : 13 cases symétriques, bords les plus hauts, centre perdant`);
}

reset();
let r = start({ path: way(0) });
ok(r.ok && r.game.state === 'done' && r.game.result.slot === 0 && r.game.result.payout === 2500 && r.game.result.net === 2400 && eco.balance(A) === 12_400 && eco.bank() === BANK - 2400, 'bord au risque moyen : ×25 payé par la banque');
r = start({ path: way(6), risk: 'eleve' });
ok(r.game.result.payout === 20 && r.game.result.net === -80 && r.game.result.outcome === 'lose' && eco.balance(A) === 12_320, 'centre au risque élevé : ×0,2');
ok(eco.casinoOf(A).cascade.games === 2 && eco.casinoOf(A).cascade.net === 2320 && eco.casinoOf(A).cascade.mult === 25, 'bilan casino noté');
const drawn = start({ bet: 0 }).game.result;
ok(drawn.path.length === cascade.ROWS && drawn.path.every((v) => v === 0 || v === 1) && drawn.slot === drawn.path.reduce((a, b) => a + b, 0) && eco.casinoOf(A).cascade.games === 2, 'bille tirée au sort ; à 0, hors bilan');

ok(start({ bet: -1 }).reason === 'bet' && start({ bet: 10_001 }).reason === 'bet' && start({ risk: 'toString' }).reason === 'risk', 'mise et risque vérifiés');
r = start({ bet: 10_000 }); ok(r.ok, 'grosse mise acceptée quand la banque suit');
reset(BANK, 50);
r = start({});
ok(r.reason === 'funds' && r.need === 100 && eco.balance(A) === 50, 'pas assez de ROY : refusé, rien débité');
reset(10_000);
ok(cascade.maxBet('eleve') === Math.floor(2500 / 107) && start({ risk: 'eleve' }).reason === 'bank' && start({ risk: 'eleve' }).max === 23 && eco.balance(A) === 10_000, 'bord impayable : mise refusée avec le maximum');
r = start({ risk: 'eleve', bet: 23, path: way(12) });
ok(r.ok && r.game.result.payout === 2484 && r.game.result.due === null, 'à la mise maximale, le bord est payé en entier');
ok(start({ risk: 'eleve', bet: 0 }).ok, 'à 0, toujours possible');

reset();
const g = start({ path: way(0) }).game;
ok(cascade.replay(g.id, B).reason === 'not_player' && cascade.betModal(g.id, B) === null, 'rejouer et « Autre mise » réservés au joueur');
r = cascade.replay(g.id, A, 200, 'faible');
ok(r.ok && r.game.bet === 200 && r.game.risk === 'faible' && r.game.channelId === 'c1' && cascade.replay(g.id, A).reason === 'gone', 'rejouer avec une autre mise, une seule fois par message');
ok(cascade.parseRisk('Élevé') === 'eleve' && cascade.parseRisk(' faible ') === 'faible' && cascade.parseRisk('x') === null && cascade.parseRisk('') === null, 'risque saisi en toutes lettres');

const m = cascade.gameMessage(g);
const text = m.embeds[0].description;
const lines = text.split('```')[1].trim().split('\n');
ok(lines.length === 13 && lines.every((l) => l.length <= 25 && l.split('●').length === 2) && /×25/.test(m.embeds[0].title) && m.allowed_mentions.parse.length === 0, 'message : un seul passage de la bille par rangée, assez étroit pour un téléphone, sans ping');
ok(m.components[0].components.every((c) => !c.custom_id || cascade.BUTTON_RE.test(c.custom_id)) && cascade.MODAL_RE.test(cascade.betModal(r.game.id, A).custom_id), 'boutons et fenêtre reconnus');

if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('Cascade : tout passe');
