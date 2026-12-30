'use strict';
// Poulet Pressé : multiplicateurs, part rendue, avancer, écrasé, encaisser, route traversée, plafond, délais, rejouer, messages.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poulet-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const BANK = 1e9; // banque bien remplie : les gains sont payés en entier
eco.useLocal({ bank: BANK });
const poulet = require('../src/poulet');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const U = '111111111111111111'; const V = '222222222222222222';
const NOW = Date.parse('2026-12-30T12:00:00Z');
let cash;
const reset = (bank = BANK) => { poulet.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank }); };
const play = (o = {}) => poulet.start({ userId: U, channelId: '5', bet: 100, now: NOW, level: 'moyen', hit: 99, ...o });
const T = (m) => JSON.stringify(m.embeds);

// Multiplicateurs : ×0,97 / chance^n, et jamais plus de 97 % rendus, où qu'on s'arrête.
ok(poulet.multiplier('facile', 1) === 1.01 && poulet.multiplier('moyen', 1) === 1.1 && poulet.multiplier('extreme', 1) === 1.61, 'première voie : ×1,01, ×1,10, ×1,61');
let low = 1; let high = 0;
for (const [level, l] of Object.entries(poulet.LEVELS)) {
  for (let n = 1; n <= l.lanes; n++) {
    const back = (l.safe / poulet.DRAW) ** n * poulet.multiplier(level, n);
    low = Math.min(low, back); high = Math.max(high, back);
  }
}
ok(high <= 0.97 + 1e-9 && low > 0.96, `part rendue entre ${(low * 100).toFixed(2)} et ${(high * 100).toFixed(2)} %`);
ok(poulet.parseLevel('Extrême') === 'extreme' && poulet.parseLevel(' FACILE ') === 'facile' && poulet.parseLevel('toString') === null, 'difficulté tapée à la main');

reset();
ok(play({ bet: -1 }).reason === 'bet' && play({ bet: 20_000 }).reason === 'bet' && play({ level: 'toString' }).reason === 'level', 'mise et difficulté vérifiées');
let g = play().game;
ok(eco.balance(U) === 900 && play().reason === 'busy' && poulet.cashOut(g.id, U).reason === 'cant', 'mise débitée, une partie à la fois, rien à encaisser au départ');
ok(poulet.step(g.id, V).reason === 'not_player', 'un autre joueur ne peut pas jouer');
poulet.step(g.id, U);
ok(g.steps === 1 && poulet.cashValue(g) === 110, 'une voie passée : ×1,10');
ok(poulet.step(g.id, U, 0).reason === 'cant' && g.steps === 1, 'clic en double de la page : pas deux voies');
poulet.step(g.id, U, 1); poulet.cashOut(g.id, U);
ok(g.result.outcome === 'cash' && eco.balance(U) === 900 + g.result.payout && g.result.payout === 125 && eco.casinoOf(U).poulet.games === 1, 'encaissé, noté au bilan');
ok(poulet.replay(g.id, V).reason === 'not_player' && poulet.replay(g.id, U).ok, 'rejouer réservé au joueur');

reset();
g = play({ hit: 1 }).game;
poulet.step(g.id, U); poulet.step(g.id, U);
ok(g.state === 'done' && g.result.outcome === 'hit' && g.result.payout === 0 && eco.balance(U) === 900, 'écrasé à la deuxième voie : mise perdue');
ok(/Écrasé/.test(T(poulet.gameMessage(g))), 'message de fin');

reset();
g = play({ level: 'extreme', bet: 10, hit: 15 }).game;
for (let i = 0; i < 15; i++) poulet.step(g.id, U);
ok(g.result.outcome === 'cross' && g.result.payout === Math.floor(10 * poulet.multiplier('extreme', 15)), 'route traversée : encaissé d\'office');

reset(100_000);
g = play({ level: 'extreme', bet: 1000 }).game;
while (g.state === 'playing') poulet.step(g.id, U);
ok(g.result.outcome === 'cap' && g.result.payout <= g.cap, 'plafond de la banque : encaissé d\'office');
reset(100);
ok(play({ bet: 10_000, level: 'extreme' }).reason === 'bank' && poulet.maxStake('extreme') < poulet.maxStake('facile'), 'banque trop petite : refusé, maximum selon la difficulté');

reset();
play();
ok(poulet.sweep(NOW + poulet.ACTION_MS)[0].result.outcome === 'refund' && eco.balance(U) === 1000, 'délai sans avancer : mise rendue');
g = play().game; poulet.step(g.id, U, null, NOW); // ×1,10
ok(poulet.sweep(NOW + poulet.ACTION_MS)[0].result.outcome === 'cash' && eco.balance(U) === 1010, 'délai après une voie : encaissé');

// Route dessinée : toujours 3 lignes de 6 cases, un seul poulet.
reset();
g = play({ hit: 8 }).game;
let shape = true;
while (g.state === 'playing') {
  const rows = poulet.road(g).split('\n');
  shape = shape && rows.length === 3 && rows.every((r) => [...r].length === 6) && rows[1].split('🐔').length === 2;
  poulet.step(g.id, U);
}
ok(shape && poulet.road(g).split('\n')[1].includes('💥'), 'route : 3 × 6, un poulet, puis écrasé');

process.exit(fail ? 1 : 0);
