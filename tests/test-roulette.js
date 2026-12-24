'use strict';
// Roulette : cases et gains, mises et refus, ce que la banque peut payer, départ de la bille, règlement, rejouer, messages, et la part
// des mises rendue.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roulette-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const r = require('../src/roulette');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const [A, B, C] = ['1', '2', '3'].map((n) => n.repeat(18));
const NOW = Date.parse('2026-12-24T12:00:00Z');
const T = (m) => JSON.stringify(m).replace(/[\u202f\u00a0]/g, ' ');
const reset = (n = 17, bank = 1e6) => { r.resetForTests(() => n); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); eco.setBankForTests(bank); };
const put = (userId, bets, now = NOW, channelId = '5') => r.place({ channelId, userId, bets, now });

// ---------- tapis ----------
const count = (key) => r.WHEEL.filter(r.SPOTS[key].has).length;
ok(r.WHEEL.length === 37 && new Set(r.WHEEL).size === 37 && r.WHEEL.every((n, i) => !n || !r.WHEEL[(i + 1) % 37] || r.colorOf(n) !== r.colorOf(r.WHEEL[(i + 1) % 37])), 'cylindre : 37 numéros, rouge et noir en alternance');
ok(r.OUTSIDE.every((k) => count(k) === 36 / r.SPOTS[k].mult && !r.SPOTS[k].has(0)) && count('n0') === 1 && count('n36') === 1, 'chaque case couvre 36 / gain numéros, jamais le zéro');
ok(Object.values(r.SPOTS).every((s) => Math.abs((r.WHEEL.filter(s.has).length * s.mult) / 37 - eco.RETURNS.roulette / 100) < 0.001), 'part rendue : 36/37 sur toutes les cases, comme annoncé dans /cum stats');
ok(['rouge', 'impair', 'manque', 'd2', 'c2', 'n17'].filter((k) => r.SPOTS[k].has(17)).join() === 'impair,manque,d2,c2,n17', '17 : noir, impair, 1 à 18, 13 à 24, colonne 2');

// ---------- miser ----------
reset();
ok(put(A, [['rose', 10]]).reason === 'spot' && put(A, [['toString', 10]]).reason === 'spot' && put(A, []).reason === 'spot' && put(A, [['rouge', -1]]).reason === 'bet' && put(A, [['rouge', 1.5]]).reason === 'bet' && put(A, [['rouge', 5000]]).reason === 'funds' && r.current() === null, 'refus : case, montant, solde');
let g = put(A, [['noir', 100]]).game;
ok(eco.balance(A) === 900 && g.deadline === NOW + r.BET_MS && put(A, [['n17', 50], ['noir', 20]]).ok && g.players.get(A).stake === 170 && g.players.get(A).bets.get('noir') === 120 && eco.load().pending[`${g.id}:${A}`].amount === 170, 'mises qui s\'ajoutent, débitées tout de suite');
eco.credit(A, 50_000);
ok(put(A, [['rouge', 9_900]]).reason === 'max' && put(A, Array.from({ length: 12 }, (_, i) => [`n${i}`, 1])).reason === 'spots' && g.players.get(A).stake === 170, 'refus : plafond par tour, trop de cases (rien n\'est débité)');
ok(put(B, [['rouge', 0]], NOW, '9').game === g && eco.balance(B) === 1000 && r.ready(g.id, C).reason === 'not_player', 'une seule table, et une mise de 0 pour le fun');
eco.jail(C, Date.now() + 1e6);
ok(put(C, [['rouge', 10]], Date.now()).reason === 'jail' && put(C, [['rouge', 0]], Date.now()).ok && r.clear(g.id, C, NOW).ok, 'en prison : seulement pour le fun');

// ---------- la bille ----------
ok(r.ready(g.id, A, NOW).ok && g.state === 'bets' && r.ready(g.id, B, NOW).ok && g.state === 'spin' && g.n === 17, 'tout le monde prêt : la bille part');
ok(put(C, [['rouge', 0]]).reason === 'spinning' && r.clear(g.id, A).reason === 'spinning', 'rien ne va plus : ni mise ni reprise');
r.sweep(NOW + 1000);
ok(eco.balance(A) === 50_830 && /▸/.test(r.gameMessage(g, NOW + 1000).embeds[0].description) && r.gameMessage(g, NOW + 6000).embeds[0].description.includes('▸ ⚫\u206017 ◂') && r.gameMessage(g, NOW).components.flatMap((c) => c.components).filter((b) => b.custom_id).every((b) => b.disabled), 'la bille ralentit jusqu\'au numéro, cases fermées');
r.sweep(NOW + r.SPIN_MS);
const p = g.players.get(A);
ok(g.state === 'done' && p.payout === 240 + 1800 && eco.balance(A) === 50_830 + 2040 && eco.bank() === 1e6 + 170 - 2040 && Object.keys(eco.load().pending).length === 0, 'réglé : noir ×2, numéro ×36, la banque paie');
ok(eco.casinoOf(A).roulette.net === 1870 && eco.casinoOf(A).roulette.mult === 12 && !eco.casinoOf(B).roulette && r.past()[0] === 17, 'bilan noté (pas les mises à 0), numéro gardé dans les derniers');
const end = r.gameMessage(g);
ok(/17 noir/.test(end.embeds[0].title) && /\+1 870/.test(T(end)) && /pour le fun/.test(T(end)) && end.allowed_mentions.parse.length === 0, 'message de fin : numéro, gains, sans ping');
ok(end.components.length <= 5 && end.components.every((c) => c.components.length <= 5) && end.components.flatMap((c) => c.components).filter((b) => b.custom_id).every((b) => r.BUTTON_RE.test(b.custom_id) && !b.disabled), 'le tapis reste ouvert pour le tour suivant');

// ---------- rejouer, reprendre, délai ----------
const g2 = r.again(g.id, A, { now: NOW + 9000 }).game;
ok(g2 !== g && g2.players.get(A).stake === 170 && g2.players.get(A).bets.get('n17') === 50 && r.again(g.id, C).reason === 'not_player', 'rejouer ses mises : un nouveau tour');
ok(r.clear(g2.id, A, NOW + 9000).ok && g2.state === 'done' && eco.balance(A) === 52_870 && /repris ses mises/.test(T(r.gameMessage(g2))) && r.current() === null, 'reprendre ses mises : table vide, tout est rendu');
reset(0);
g = put(A, [['rouge', 100], ['d1', 50]]).game; put(B, [['n0', 10]]);
r.sweep(NOW + r.BET_MS); ok(g.state === 'spin', 'fin du délai : la bille part toute seule');
r.sweep(NOW + r.BET_MS + r.SPIN_MS);
ok(eco.balance(A) === 850 && eco.balance(B) === 1350 && /0 vert/.test(r.gameMessage(g).embeds[0].title), 'zéro : tout perd sauf le 0');
put(A, [['rouge', 100]], NOW + 60_000); eco.refundPending();
ok(eco.balance(A) === 850, 'redémarrage : mises rendues');

// ---------- banque ----------
reset(5, 1000);
eco.credit(A, 9000); eco.credit(B, 9000);
const no = put(A, [['n5', 100]]);
ok(no.reason === 'bank' && no.room === 28 && put(A, [['n5', 28]]).ok && put(B, [['n5', 5]]).reason === 'bank' && r.roomFor('n5') === 0, 'numéro : refusé au-delà de ce que la banque peut payer, tous joueurs réunis');
ok(put(B, [['noir', 500]]).ok && r.roomFor('n5') > 0, 'une mise adverse laisse de la place');
g = r.current(); r.ready(g.id, A, NOW); r.ready(g.id, B, NOW); r.sweep(NOW + r.SPIN_MS);
ok(g.players.get(A).payout === 28 * 36 && !g.players.get(A).due && eco.bank() >= 0, 'le gain accepté est payé en entier');

// ---------- commande et fenêtres ----------
ok(r.spotOf('rouge', null) === 'rouge' && r.spotOf('rouge', 0) === 'n0' && r.spotOf(null, null) === null && r.isSpot('n36') && !r.isSpot('n37'), 'commande : un pari, ou un numéro');
ok(r.betModal(g.id, 'num', A).components.length === 2 && r.betModal(g.id, 'rouge', A).components.length === 1 && r.MODAL_RE.test(r.betModal(g.id, 'd1', A).custom_id) && r.betModal(g.id, 'nul', A) === null, 'fenêtre de mise');
ok(r.commandPayload().options[1].choices.length === 12 && r.EMOJI_KEYS.length === 37, 'commande et pastilles');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail ? `\nroulette: ${fail} échec(s)` : '\nroulette: ok');
process.exit(fail ? 1 : 0);
