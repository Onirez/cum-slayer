'use strict';
// Pont de verre : multiplicateurs, mises, vitre qui tient, vitre qui casse, encaisser, pont traversé, plafond, délais, rejouer,
// mise rendue au redémarrage, messages.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pont-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const BANK = 1e9; // banque bien remplie : les gains sont payés en entier (plafond de la banque testé à part)
const pont = require('../src/pont');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const U = '111111111111111111'; const V = '222222222222222222';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const reset = () => { pont.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank: BANK }); };
// Vitres qui tiennent : à gauche partout par défaut.
const LEFT = Array(pont.STEPS).fill(0);
const play = (bet = 100, solid = LEFT, uid = U) => pont.start({ userId: uid, channelId: '5', bet, now: NOW, solid });
const T = (m) => JSON.stringify(m.embeds);

// Multiplicateurs : ×0,97 · 2^k, au centième inférieur.
ok(pont.multiplier(0) === 0.97 && pont.multiplier(1) === 1.94 && pont.multiplier(3) === 7.76 && pont.multiplier(10) === 993.28, 'multiplicateurs : ×1,94, ×7,76, ×993,28 au bout');

// Mises
reset();
ok(play(-5).reason === 'bet' && play(20_000).reason === 'bet', 'mise hors limites refusée');
// Mise de 0 : une partie pour le fun, même sans ROY.
cash.credit(U, -1000);
const z0 = play(0).game;
ok(z0 && eco.balance(U) === 0 && Object.keys(eco.load().pending).length === 0, 'mise de 0 : partie possible sans ROY, rien de bloqué');
pont.step(z0.id, U, 'L'); pont.cashOut(z0.id, U);
ok(z0.state === 'done' && z0.result.payout === 0 && eco.balance(U) === 0 && !eco.casinoOf(U).pont && /mise de 0/.test(T(pont.gameMessage(z0))), 'mise de 0 : encaissé sans rien toucher, hors bilan casino');
reset();
cash.credit(U, -950);
ok(play(100).reason === 'funds', 'solde insuffisant refusé');
reset();
const r0 = pont.start({ userId: U, channelId: '5', bet: 100, now: NOW });
ok(r0.ok && r0.game.solid.length === pont.STEPS && r0.game.solid.every((s) => s === 0 || s === 1), 'vitres tirées au hasard, 10 rangées');
reset();

// Avancer puis encaisser
let g = play(100).game;
ok(eco.balance(U) === 900 && pont.busy(U) && play(100).reason === 'busy', 'mise débitée, une partie à la fois');
ok(pont.cashOut(g.id, U).reason === 'cant', 'encaisser sans avoir avancé : impossible');
ok(pont.step(g.id, V, 'L').reason === 'not_player', 'un autre joueur ne peut pas jouer');
ok(pont.step(g.id, U, 'X').reason === 'cant', 'côté inconnu refusé');
ok(pont.step(g.id, U, 'L').ok && g.steps.length === 1 && g.state === 'playing', 'vitre qui tient : on avance');
pont.step(g.id, U, 'L');
g = pont.cashOut(g.id, U).game;
ok(g.result.outcome === 'cash' && g.result.payout === 388 && eco.balance(U) === 1288 && !pont.busy(U), 'encaissé après 2 rangées : ×3,88');
ok(pont.step(g.id, U, 'L').reason === 'gone' && Object.keys(eco.load().pending).length === 0, 'partie finie, mise libérée');

// Chute
reset();
g = play(100).game;
pont.step(g.id, U, 'L');
g = pont.step(g.id, U, 'R').game;
ok(g.result.outcome === 'fall' && g.result.payout === 0 && g.result.fell === 1 && g.steps.length === 1 && eco.balance(U) === 900, 'vitre qui casse : mise perdue');

// Pont traversé : encaissé d'office
reset();
const alt = Array.from({ length: pont.STEPS }, (_, i) => i % 2);
g = play(10, alt).game;
for (let i = 0; i < pont.STEPS; i++) pont.step(g.id, U, alt[i] ? 'R' : 'L');
ok(g.state === 'done' && g.result.outcome === 'cross' && g.result.payout === 9932 && eco.balance(U) === 990 + 9932, 'pont traversé : encaissé d\'office (×993,28)');

// Plafond
reset();
cash.credit(U, 20_000);
g = play(10_000).game;
for (let i = 0; i < 4; i++) pont.step(g.id, U, 'L');
ok(g.state === 'playing', 'sous le plafond : on continue');
pont.step(g.id, U, 'L');
ok(g.state === 'done' && g.result.outcome === 'cap' && g.result.payout === pont.MAX_PAYOUT, 'plafond atteint : encaissé d\'office');

// Délais : rien joué → mise rendue ; sinon on encaisse.
reset();
play(100);
ok(pont.sweep(NOW + 1000).length === 0, 'avant le délai : rien');
let swept = pont.sweep(NOW + pont.ACTION_MS + 1);
ok(swept.length === 1 && swept[0].result.outcome === 'refund' && eco.balance(U) === 1000, 'délai sans avancer : mise rendue');
reset();
g = play(100).game;
pont.step(g.id, U, 'L', NOW);
swept = pont.sweep(NOW + pont.ACTION_MS + 1);
ok(swept.length === 1 && swept[0].result.outcome === 'cash' && swept[0].result.timeout && eco.balance(U) === 1094, 'délai après une rangée : encaissé');

// Rejouer
ok(pont.replay(g.id, V).reason === 'not_player', 'rejouer : réservé au joueur');
const re = pont.replay(g.id, U);
ok(re.ok && re.game.bet === 100 && re.game.id !== g.id && pont.replay(g.id, U).reason === 'gone', 'rejouer : même mise, une seule fois');
const fin = pont.step(re.game.id, U, re.game.solid[0] ? 'L' : 'R').game;
ok(pont.betModal(fin.id, V) === null && pont.betModal(fin.id, U).components[0].components[0].value === '100', 'fenêtre « Autre mise » pré-remplie');
const re2 = pont.replay(fin.id, U, 50);
ok(re2.ok && re2.game.bet === 50, 'autre mise');
ok(pont.parseBet('2k') === 2000 && pont.parseBet('max', 50_000) === pont.MAX_BET, 'saisie de la mise');
const before = eco.balance(U);
ok(eco.open() === 1 && eco.balance(U) === before + 50, 'mise en cours remboursée au démarrage');

// Messages
reset();
g = play(100).game;
let m = pont.gameMessage(g);
const ids = m.components[0].components.map((b) => b.custom_id);
ok(ids.join() === `pt:L:${g.id},pt:R:${g.id},pt:cash:${g.id}` && ids.every((id) => pont.BUTTON_RE.test(id)) && m.components[0].components[2].disabled, 'gauche, droite, encaisser grisé au départ');
ok(/🧍 Départ/.test(T(m)) && (T(m).match(/⬜/g) || []).length === 20 && /`01` ⬜⬜ ×1,94 ◀️/.test(m.embeds[0].description), 'pont affiché : 10 rangées inconnues, joueur au départ');
pont.step(g.id, U, 'L');
m = pont.gameMessage(g);
ok(/`01` 🧍⬜/.test(m.embeds[0].description) && /`02` ⬜⬜ ×3,88 ◀️/.test(m.embeds[0].description) && !m.components[0].components[2].disabled && /À encaisser maintenant/.test(T(m)), 'joueur sur la 1re rangée, encaisser possible');
g = pont.step(g.id, U, 'R').game;
m = pont.gameMessage(g, () => 0);
const d = m.embeds[0].description;
ok(/`01` 🟩🟥/.test(d) && /`02` 🟦💥/.test(d) && /`03` 🟦🟥/.test(d) && /Crac/.test(m.embeds[0].title), 'fin : chute affichée, pont dévoilé');
ok(m.components[0].components.map((b) => b.custom_id).join() === `pt:again:${g.id},pt:other:${g.id}` && m.allowed_mentions.parse.length === 0, 'fin : rejouer ou autre mise, aucun ping');
ok(/traversée · .* tenait · .* cassante · .* chute/.test(d), 'fin : légende des vitres');

// Emojis d'application : une image par vitre, utilisée dès que l'emoji est publié.
for (const k of pont.EMOJI_KEYS) {
  const png = fs.readFileSync(path.join(__dirname, '..', 'assets', 'pont-emojis', `${k}.png`));
  ok(png.length < 256 * 1024 && png.subarray(1, 4).toString() === 'PNG', `${k}.png : image PNG`);
}
ok(fs.readFileSync(path.join(__dirname, '..', '.dockerignore'), 'utf8').includes('!assets/pont-emojis/*.png'), 'images des vitres incluses dans l\'image Docker');
const appEmojis = require('../src/app_emojis');
appEmojis.set([{ name: 'pont_vitre', id: '123456789012345678' }]);
ok((pont.gameMessage(play(100, LEFT, V).game).embeds[0].description.match(/<:pont_vitre:123456789012345678>/g) || []).length === 20, 'vitres en emoji d\'application');
appEmojis.set([]);
const p = pont.commandPayload();
ok(p.name === 'pont' && p.dm_permission === false && p.options.length === 1 && p.description.length <= 100, 'commande /pont');

// Bilan casino : une rangée puis encaissé, puis une chute.
reset();
let cp = play(100);
pont.step(cp.game.id, U, 'L'); pont.cashOut(cp.game.id, U);
cp = play(100);
pont.step(cp.game.id, U, 'R');
const cs = eco.casinoOf(U).pont;
ok(cs.games === 2 && cs.bet === 200 && cs.net === 194 - 200 && cs.best === 94 && cs.mult === 1.94, 'bilan casino du pont');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ok pont');
