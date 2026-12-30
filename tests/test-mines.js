'use strict';
// Mines : multiplicateurs, mises, case sûre, mine, encaisser, grille nettoyée, plafond, délais, rejouer, mise rendue au redémarrage.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mines-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
require('../src/jackpots').GAMES.length = 0; // jackpot testé dans test-jackpots.js : ici la banque ne met rien de côté
let cash = eco.useLocal({ bank: 1_000_000 });
const BANK = 1e9; // banque bien remplie : les gains sont payés en entier (plafond de la banque testé à part)
const mines = require('../src/mines');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const U = '111111111111111111'; const V = '222222222222222222';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const reset = () => { mines.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank: BANK }); };
// Mines aux cases 0, 1, 2 par défaut.
const play = (bet = 100, at = [0, 1, 2], uid = U) => mines.start({ userId: uid, channelId: '5', bet, mines: at.length, now: NOW, minesAt: at });

// Multiplicateurs : juste moins 3 %, au centième inférieur.
ok(mines.multiplier(3, 0) === 0.97 && mines.multiplier(1, 1) === 1.02 && mines.multiplier(3, 1) === 1.14, 'multiplicateurs de départ');
ok(mines.multiplier(1, 19) === 19.4 && mines.multiplier(15, 1) === 3.88, 'multiplicateurs extrêmes');
let up = true; for (let k = 1; k < 17; k++) up = up && mines.multiplier(3, k) > mines.multiplier(3, k - 1);
ok(up, 'le gain monte à chaque case sûre');

// Mises et nombre de mines
reset();
ok(play(-5).reason === 'bet' && play(20_000).reason === 'bet', 'mise hors limites refusée');
// Mise de 0 : une partie pour le fun, même sans ROY.
cash.credit(U, -1000);
const z0 = play(0).game;
ok(z0 && eco.balance(U) === 0 && Object.keys(eco.load().pending).length === 0, 'mise de 0 : partie possible sans ROY, rien de bloqué');
mines.reveal(z0.id, U, 5); mines.cashOut(z0.id, U);
ok(z0.state === 'done' && z0.result.payout === 0 && eco.balance(U) === 0 && !eco.casinoOf(U).mines && /mise de 0/.test(JSON.stringify(mines.gameMessage(z0).embeds)), 'mise de 0 : encaissé sans rien toucher, hors bilan casino');
reset();
ok(mines.start({ userId: U, channelId: '5', bet: 100, mines: 0 }).reason === 'mines' && mines.start({ userId: U, channelId: '5', bet: 100, mines: 16 }).reason === 'mines', 'nombre de mines hors limites refusé');
cash.credit(U, -950);
ok(play(100).reason === 'funds', 'solde insuffisant refusé');
reset();
const r0 = mines.start({ userId: U, channelId: '5', bet: 100, now: NOW });
ok(r0.ok && r0.game.mines === mines.DEFAULT_MINES && r0.game.board.size === mines.DEFAULT_MINES && [...r0.game.board].every((c) => c >= 0 && c < mines.CELLS), 'mines placées au hasard, 3 par défaut');
reset();

// Encaisser
let g = play(100).game;
ok(eco.balance(U) === 900 && mines.busy(U), 'mise débitée, partie en cours');
ok(play(100).reason === 'busy', 'une partie à la fois');
ok(mines.cashOut(g.id, U).reason === 'cant', 'encaisser sans case jouée : impossible');
ok(mines.reveal(g.id, V, 5).reason === 'not_player', 'un autre joueur ne peut pas jouer');
ok(mines.reveal(g.id, U, 5).ok && g.picks.length === 1 && g.state === 'playing', 'case sûre');
ok(mines.reveal(g.id, U, 5).reason === 'cant' && mines.reveal(g.id, U, 20).reason === 'cant', 'case déjà jouée ou hors grille refusée');
mines.reveal(g.id, U, 6);
const expected = Math.floor(100 * mines.multiplier(3, 2));
g = mines.cashOut(g.id, U).game;
ok(g.result.outcome === 'cash' && g.result.payout === expected && eco.balance(U) === 900 + expected && !mines.busy(U), `encaissé après 2 cases : ${expected}`);
ok(mines.reveal(g.id, U, 7).reason === 'gone', 'partie finie : plus d\'action');
ok(Object.keys(eco.load().pending).length === 0, 'mise libérée');

// Mine
reset();
g = play(100).game;
mines.reveal(g.id, U, 10);
g = mines.reveal(g.id, U, 1).game;
ok(g.result.outcome === 'boom' && g.result.payout === 0 && g.result.hit === 1 && eco.balance(U) === 900, 'mine : mise perdue');

// Grille nettoyée : une seule mine, toutes les autres cases.
reset();
g = play(100, [0]).game;
for (let c = 1; c < 20; c++) mines.reveal(g.id, U, c);
ok(g.state === 'done' && g.result.outcome === 'clear' && g.result.payout === 1940 && eco.balance(U) === 2840, 'grille nettoyée : encaissé d\'office (×19,40)');

// Plafond
reset();
cash.credit(U, 20_000);
g = mines.start({ userId: U, channelId: '5', bet: 10_000, mines: 15, now: NOW, minesAt: [...Array(15).keys()] }).game;
mines.reveal(g.id, U, 15); mines.reveal(g.id, U, 16);
ok(g.state === 'playing', 'sous le plafond : on continue');
mines.reveal(g.id, U, 17);
ok(g.state === 'done' && g.result.outcome === 'cap' && g.result.payout === mines.MAX_PAYOUT, 'plafond atteint : encaissé d\'office');

// Délais : rien joué → mise rendue ; sinon on encaisse.
reset();
play(100);
ok(mines.sweep(NOW + 1000).length === 0, 'avant le délai : rien');
let swept = mines.sweep(NOW + mines.ACTION_MS + 1);
ok(swept.length === 1 && swept[0].result.outcome === 'refund' && eco.balance(U) === 1000, 'délai sans case jouée : mise rendue');
reset();
g = play(100).game;
mines.reveal(g.id, U, 9, NOW);
swept = mines.sweep(NOW + mines.ACTION_MS + 1);
ok(swept.length === 1 && swept[0].result.outcome === 'cash' && swept[0].result.timeout && eco.balance(U) === 1014, 'délai après une case : encaissé');

// Rejouer
ok(mines.replay(g.id, V).reason === 'not_player', 'rejouer : réservé au joueur');
const re = mines.replay(g.id, U);
ok(re.ok && re.game.bet === 100 && re.game.mines === 3 && re.game.id !== g.id, 'rejouer : même mise, mêmes mines');
ok(mines.replay(g.id, U).reason === 'gone', 'rejouer une seule fois');
const fin = mines.reveal(re.game.id, U, [...Array(20).keys()].find((c) => re.game.board.has(c))).game;
ok(mines.betModal(fin.id, V) === null && mines.betModal(fin.id, U).components.length === 2, 'fenêtre « Autre mise » : mise et mines');
const re2 = mines.replay(fin.id, U, 50, 5);
ok(re2.ok && re2.game.bet === 50 && re2.game.mines === 5, 'autre mise et autre nombre de mines');
ok(mines.parseBet('2k') === 2000 && mines.parseBet('max', 50_000) === mines.MAX_BET, 'saisie de la mise');

// Redémarrage : la mise en cours est rendue.
const before = eco.balance(U);
ok(eco.open() === 1 && eco.balance(U) === before + 50, 'mise en cours remboursée au démarrage');

// Messages : 4 rangées de 5 cases + 1 rangée de boutons, identifiants uniques.
reset();
g = play(100).game;
let m = mines.gameMessage(g);
const ids = m.components.flatMap((r) => r.components.map((b) => b.custom_id));
ok(m.components.length === 5 && m.components.every((r) => r.components.length <= 5) && new Set(ids).size === ids.length, 'grille dans les limites de Discord (5 rangées de 5)');
ok(ids.every((id) => mines.BUTTON_RE.test(id)) && m.components[4].components[0].disabled, 'boutons reconnus, encaisser grisé au départ');
mines.reveal(g.id, U, 12);
m = mines.gameMessage(g);
ok(!m.components[4].components[0].disabled && m.components[2].components[2].emoji.name === '💎' && /À encaisser maintenant/.test(m.embeds[0].description), 'case sûre affichée, encaisser possible');
g = mines.reveal(g.id, U, 0).game;
m = mines.gameMessage(g, () => 0);
const flat = m.components.slice(0, 4).flatMap((r) => r.components);
ok(flat.every((b) => b.disabled) && flat[0].emoji.name === '💥' && flat[1].emoji.name === '💣' && /BOUM/.test(m.embeds[0].title), 'fin : grille dévoilée');
ok(m.components[4].components.map((b) => b.custom_id).join() === `mn:again:${g.id},mn:other:${g.id}`, 'fin : rejouer ou autre mise');
ok(m.allowed_mentions.parse.length === 0, 'aucun ping');
const p = mines.commandPayload();
ok(p.name === 'mines' && p.dm_permission === false && p.options.length === 2, 'commande /mines');

// Bilan casino : une partie encaissée et une mine, le remboursement ne compte pas.
reset();
let cm = play(100, [0]);
mines.reveal(cm.game.id, U, 5); mines.cashOut(cm.game.id, U);
cm = play(100, [0]);
mines.reveal(cm.game.id, U, 0);
play(100, [0]);
mines.sweep(NOW + mines.ACTION_MS + 1);
const cs = eco.casinoOf(U).mines;
ok(cs.games === 2 && cs.bet === 200 && cs.net === mines.multiplier(1, 1) * 100 - 200 && cs.mult === mines.multiplier(1, 1), 'bilan casino : parties jouées, bilan, meilleur multiplicateur (remboursement exclu)');

// Banque du Royaume : une mine lui donne la mise ; un gain ne dépasse pas 10 % de ce qu'elle a, et la partie le dit.
reset(); cash.setBank(10);
ok(play(100).reason === 'bank' && eco.balance(U) === 1000, 'banque qui ne peut même pas payer la première case : partie refusée');
cash.setBank(300);
g = play(100).game;
ok(g.cap === 130 && /130 .*ce que la banque peut payer/.test(JSON.stringify(mines.gameMessage(g).embeds)), 'plafond de la partie : ce que la banque peut payer, affiché');
mines.reveal(g.id, U, 5);
ok(g.state === 'playing' && mines.cashOut(g.id, U).ok === true && g.result.payout === 114 && eco.bank() === 286, 'gain sous le plafond : payé par la banque');
cash.setBank(300);
g = play(100).game;
mines.reveal(g.id, U, 5); mines.reveal(g.id, U, 6);
ok(g.state === 'done' && g.result.outcome === 'cap' && g.result.payout === 130 && !g.result.due && eco.bank() === 270, 'plafond de la banque atteint : encaissé d\'office');
ok(g.result.mult === g.cap / g.bet, 'au plafond : le multiplicateur affiché est celui payé');
g = (cash.setBank(1000), play(100)).game;
mines.reveal(g.id, U, 0);
ok(g.result.outcome === 'boom' && eco.bank() === 1100, 'mine : la mise va à la banque');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ok mines');
