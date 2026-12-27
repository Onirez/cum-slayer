'use strict';
// Plus haut ou plus bas : choix possibles, multiplicateurs, rendu de 97 %, encaisser, raté, plafond, délais, messages.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hilo-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1e9 });
const hilo = require('../src/hilo');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const U = '111111111111111111'; const V = '222222222222222222';
const NOW = Date.parse('2026-12-27T12:00:00Z');
const reset = (bank = 1e9) => { hilo.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank }); };
const C = (r) => ({ r, s: '♠' });
const play = (cards, bet = 100) => hilo.start({ userId: U, channelId: '5', bet, now: NOW, next: cards.map(C) }).game;

// Chaque choix a entre 1 et 12 rangs gagnants sur 13 : jamais de coup sûr ni impossible.
ok(hilo.RANKS.every((r) => ['up', 'down'].every((side) => {
  const n = hilo.RANKS.filter((t) => hilo.hits(C(r), C(t), side)).length;
  return n === hilo.wins(C(r), side) && n >= 1 && n <= 12;
})), 'cartes gagnantes : le compte annoncé est le bon, jamais un coup sûr');
ok(hilo.choice(C('A'), 'up') === 'Plus haut' && hilo.choice(C('A'), 'down') === 'Même' && hilo.choice(C('K'), 'up') === 'Même' && hilo.choice(C('7'), 'up') === 'Plus haut ou égal', 'libellés aux extrêmes');

reset();
let g = play(['7', '10', '3']);
ok(eco.balance(U) === 900 && hilo.busy(U) && hilo.cashOut(g.id, U).reason === 'cant', 'mise débitée, rien à encaisser avant de deviner');
ok(hilo.guess(g.id, V, 'up').reason === 'not_player' && hilo.guess(g.id, U, 'side').reason === 'cant', 'autre joueur ou choix inconnu refusés');
ok(hilo.multiplier(g, 'up') === Math.floor(0.97 * 13 / 7 * 100) / 100, 'multiplicateur : 0,97 × 13 / cartes gagnantes');
hilo.guess(g.id, U, 'up');
ok(g.state === 'playing' && g.picks.length === 1 && hilo.cashValue(g) === 180, 'bonne réponse : ×1,80');
hilo.cashOut(g.id, U);
ok(g.result.outcome === 'cash' && eco.balance(U) === 1080 && eco.casinoOf(U).hilo.net === 80 && eco.casinoOf(U).hilo.mult === 1.8, 'encaissé, noté au bilan');
reset();
g = play(['7', '3']);
hilo.guess(g.id, U, 'up');
ok(g.result.outcome === 'lose' && eco.balance(U) === 900 && !hilo.busy(U), 'mauvaise réponse : tout perdu');
ok(hilo.replay(g.id, V).reason === 'not_player' && hilo.replay(g.id, U).ok && eco.balance(U) === 800, 'rejouer : réservé au joueur, même mise');

reset();
g = play(['7']);
ok(hilo.sweep(NOW + hilo.ACTION_MS)[0] === g && g.result.outcome === 'refund' && eco.balance(U) === 1000, 'délai sans avoir joué : mise rendue');
reset();
g = play(['2', '9']);
hilo.guess(g.id, U, 'up', NOW);
ok(hilo.sweep(NOW + hilo.ACTION_MS + 1)[0].result.outcome === 'cash' && eco.balance(U) > 900, 'délai après une réponse : encaissé');

reset(4000);
g = play(['K', 'A', 'K', 'A', 'K', 'A', 'K', 'A'], 500);
ok(g.cap === 1500, 'plafond : un quart de la banque en plus de la mise');
for (let i = 0; i < 7 && g.state === 'playing'; i++) hilo.guess(g.id, U, i % 2 ? 'up' : 'down');
for (let i = 0; i < 30 && g.state === 'playing'; i++) { g.queue.push({ ...hilo.current(g) }); hilo.guess(g.id, U, hilo.current(g).r === 'A' ? 'down' : 'up'); }
ok(g.result.outcome === 'cap' && g.result.payout === 1500, 'plafond atteint : encaissé d\'office');
reset(0);
ok(hilo.start({ userId: U, channelId: '5', bet: 100, now: NOW }).reason === 'bank', 'banque vide : partie refusée');
reset();
ok(hilo.start({ userId: U, channelId: '5', bet: -1, now: NOW }).reason === 'bet' && hilo.start({ userId: U, channelId: '5', bet: 20_000, now: NOW }).reason === 'bet', 'mise hors limites refusée');

reset();
g = play(['7', '10']);
const m = hilo.gameMessage(g);
ok(m.components[0].components.length === 3 && m.components[0].components[2].disabled && m.components[0].components.every((b) => hilo.BUTTON_RE.test(b.custom_id)) && m.allowed_mentions.parse.length === 0, 'message : deux choix, encaisser grisé, sans ping');
hilo.guess(g.id, U, 'up'); hilo.cashOut(g.id, U);
ok(/Encaissé/.test(hilo.gameMessage(g).embeds[0].title) && hilo.betModal(g.id, U) && !hilo.betModal(g.id, V), 'fin de partie et fenêtre de mise');

// Rendu : 97 % quelle que soit la carte et le choix (à l'arrondi au centième près).
ok(hilo.RANKS.every((r) => ['up', 'down'].every((side) => {
  const n = hilo.wins(C(r), side);
  const rtp = (n / 13) * Math.floor(0.97 * (13 / n) * 100) / 100;
  return rtp <= 0.97 + 1e-9 && rtp > 0.96;
})), 'rendu de 97 % au premier choix, quel qu\'il soit');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail ? `${fail} échec(s)` : 'hilo: ok');
process.exit(fail ? 1 : 0);
