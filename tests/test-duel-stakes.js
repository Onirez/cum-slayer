'use strict';
// Mises de duel (src/duel_stakes.js) : pierre-feuille-ciseaux, échecs, puissance 4. Le gagnant empoche les deux mises ;
// nulle, refus, défi expiré ou retiré : mises rendues ; mise débitée au défi et à l'acceptation, rendue au redémarrage.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duel-stakes-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const duel = require('../src/duel');
const echecs = require('../src/echecs');
const p4 = require('../src/puissance4');
const stakes = require('../src/duel_stakes');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const T = (m) => `${m.content}\n${JSON.stringify(m.embeds)}`;
const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const bal = () => [eco.balance(A), eco.balance(B)];
const reset = () => { fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank: 1_000_000 }); duel.resetForTests(); echecs.resetForTests(); p4.resetForTests(); };

// ---- pierre-feuille-ciseaux ----
reset();
ok(duel.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 5 }).reason === 'stake' && duel.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 20_000 }).reason === 'stake', 'mise hors limites refusée');
const poor = duel.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 5000 });
ok(poor.reason === 'funds' && poor.need === 5000 && poor.balance === 1000 && !duel.busy(A), 'défieur sans assez de ROY : refusé, rien n\'est ouvert');
let c = duel.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 300 });
ok(c.ok && eco.balance(A) === 700 && eco.balance(B) === 1000, 'défi : la mise du défieur est débitée');
ok(/Mise/.test(T(duel.challengeMessage(c.game))) && /570/.test(T(duel.challengeMessage(c.game))) && /5 % pour la banque/.test(T(duel.challengeMessage(c.game))), 'défi : mise et pot affichés (moins 5 % pour la banque)');
ok(duel.accept(c.game.id, B, NOW).ok && eco.balance(B) === 700, 'acceptation : la mise du défié est débitée');
ok(/mise 300/.test(T(duel.roundMessage(c.game))), 'manche : mise rappelée');
duel.move(c.game.id, A, 'p', NOW); duel.move(c.game.id, B, 'c', NOW);
duel.move(c.game.id, A, 'p', NOW); let res = duel.move(c.game.id, B, 'c', NOW);
ok(res.status === 'done' && res.winner === A && eco.balance(A) - 700 === 570 + res.result.rewards.w.amount && eco.balance(B) - 700 === res.result.rewards.l.amount, 'victoire : le gagnant empoche les deux mises moins 5 % (570)');
ok(/empoche \*\*570\*\*/.test(T(duel.afterMove(res))) && /30 pour la banque/.test(T(duel.afterMove(res))), 'fin : « empoche 570 (30 pour la banque) » affiché');
// Rejouer : même mise.
const again = duel.rematch(c.game.id, B, NOW + 1000);
ok(again.ok && again.game.stake.amount === 300, 'rejouer : même mise');
ok(duel.refuse(again.game.id, A).ok && /Mise rendue/.test(T(duel.declinedMessage(again.game))), 'refus : mise du défieur rendue');

reset();
c = duel.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 400 });
cash.credit(B, -800); // B n'a plus que 200
const nope = duel.accept(c.game.id, B, NOW);
ok(nope.reason === 'funds' && nope.need === 400 && duel.get(c.game.id).state === 'pending', 'défié sans assez de ROY : refus, le défi reste ouvert');
duel.sweep(NOW + 10 * 60_000);
ok(eco.balance(A) === 1000 && !duel.get(c.game.id), 'défi expiré : mise rendue');

reset();
c = duel.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 100 });
duel.accept(c.game.id, B, NOW);
for (let i = 0; i < duel.MAX_ROUNDS; i++) { duel.move(c.game.id, A, 'p', NOW); res = duel.move(c.game.id, B, 'p', NOW); }
ok(res.status === 'draw' && eco.balance(A) === 1000 && eco.balance(B) === 1000 && /Mises rendues/.test(T(duel.afterMove(res))), 'trop de nulles : mises rendues');

reset();
c = duel.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 250 });
duel.accept(c.game.id, B, NOW);
ok(eco.open() === 2 && eco.balance(A) === 1000 && eco.balance(B) === 1000, 'redémarrage en plein duel : les deux mises rendues');
duel.resetForTests();

reset();
c = duel.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 100 });
duel.accept(c.game.id, B, NOW);
duel.move(c.game.id, B, 'f', NOW);
const swept = duel.sweep(NOW + 10 * 60_000);
ok(swept[0].kind === 'forfeit' && swept[0].winner === B && eco.balance(B) - 900 === 190 + swept[0].result.rewards.w.amount && eco.balance(A) === 900 + swept[0].result.rewards.l.amount, 'forfait : celui qui a joué empoche les mises');
const plain = duel.challenge({ channelId: '5', a: A, b: C, now: NOW });
ok(plain.ok && !plain.game.stake && !/Mise/.test(T(duel.challengeMessage(plain.game))), 'sans mise : rien ne change');

// ---- échecs ----
reset();
c = echecs.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 200 });
ok(c.ok && eco.balance(A) === 800 && /Mise/.test(T(echecs.gameMessage(c.game))), 'échecs : défi avec mise');
echecs.accept(c.game.id, B, NOW, () => 0.1);
ok(eco.balance(B) === 800 && /Mise/.test(T(echecs.gameMessage(c.game))), 'échecs : mise du défié, rappelée pendant la partie');
const loserColor = c.game.w === A ? 'w' : 'b';
echecs.resign(c.game.id, A);
ok(c.game.state === 'done' && c.game.stake.done.winner === B && eco.balance(B) === 1180 && eco.balance(A) === 800 && /empoche/.test(T(echecs.gameMessage(c.game))), `échecs : abandon (${loserColor}), l'adversaire empoche 380 (400 moins 5 %)`);
c = echecs.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 100 });
echecs.refuse(c.game.id, B);
ok(eco.balance(A) === 800 && /Mise rendue/.test(T(echecs.gameMessage(c.game))), 'échecs : défi refusé, mise rendue');
ok(echecs.startAI({ channelId: '5', userId: C }).ok, 'échecs : contre l\'IA, sans mise');

// ---- puissance 4 ----
reset();
c = p4.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 150 });
p4.accept(c.game.id, B, NOW, () => 0.1);
const first = p4.get(c.game.id).p1;
const second = first === A ? B : A;
for (const col of [0, 1, 0, 1, 0, 1, 0]) p4.play(c.game.id, p4.get(c.game.id).turn === 1 ? first : second, col, NOW);
const rw = c.game.rating && c.game.rating.rewards ? c.game.rating.rewards : { w: { amount: 0, bonus: 0 }, l: { amount: 0, bonus: 0 } };
ok(c.game.state === 'done' && c.game.stake.done.winner === first && eco.balance(first) === 1135 + rw.w.amount + rw.w.bonus && eco.balance(second) === 850 + rw.l.amount + rw.l.bonus && /empoche/.test(T(p4.gameMessage(c.game))), 'puissance 4 : quatre alignés, le gagnant empoche 285 (300 moins 5 %)');
c = p4.challenge({ channelId: '5', a: A, b: B, now: NOW, stake: 100 });
const [a0] = bal();
p4.sweep(NOW + 60 * 60_000);
ok(eco.balance(A) === a0 + 100 && /Mise rendue/.test(T(p4.gameMessage(c.game))), 'puissance 4 : défi expiré, mise rendue');

ok(stakes.MIN === 10 && stakes.MAX === 10_000, 'mise de 10 à 10 000 ROY');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('duel stakes: ok');
