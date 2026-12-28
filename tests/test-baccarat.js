'use strict';
// Baccarat : tirage de la troisième carte, rendu exact, mises, table commune, donne carte par carte, gains, refus, messages.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'baccarat-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1e9 });
const bc = require('../src/baccarat');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const U = '111111111111111111'; const V = '222222222222222222';
const NOW = Date.parse('2026-12-27T12:00:00Z');
const cards = (list) => { let i = 0; return () => ({ r: list[i++ % list.length], s: '♠' }); };
const reset = (list = null, bank = 1e9) => { bc.resetForTests(list && cards(list)); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank }); };

// Ordre des cartes : joueur, banque, joueur, banque, puis les troisièmes.
ok(bc.deal(cards(['9', '2', 'K', '3'])).order.length === 4 && bc.deal(cards(['9', '2', 'K', '3'])).winner === 'joueur', '9 naturel : personne ne tire');
ok(bc.deal(cards(['2', 'K', '3', '3', '8'])).order.length === 5, 'banque à 3, troisième carte du joueur 8 : elle reste');
ok(bc.deal(cards(['3', '4', '3', '3', '5'])).order.length === 4, 'joueur à 6, banque à 7 : personne ne tire');
ok(bc.deal(cards(['K', '2', 'K', '3', '4', '9'])).order.length === 6, 'banque à 5 contre un 4 : elle tire');

// Rendu exact sur un sabot infini : tous les tirages possibles, pondérés.
const odds = { joueur: 0, banque: 0, egalite: 0 };
const VALUES = [['10', 4], ['A', 1], ['2', 1], ['3', 1], ['4', 1], ['5', 1], ['6', 1], ['7', 1], ['8', 1], ['9', 1]];
(function walk(seq, p) {
  let used = 0;
  const need = new Error('plus de cartes');
  try {
    const d = bc.deal(() => { if (used >= seq.length) throw need; return { r: seq[used++], s: '♠' }; });
    odds[d.winner] += p;
  } catch (e) {
    if (e !== need) throw e;
    for (const [r, w] of VALUES) walk([...seq, r], (p * w) / 13);
  }
}([], 1));
const rtp = { joueur: 2 * odds.joueur + odds.egalite, banque: 1.95 * odds.banque + odds.egalite, egalite: 9 * odds.egalite };
ok(Math.abs(rtp.banque - 0.9894) < 0.001 && Math.abs(rtp.joueur - 0.9876) < 0.001 && Math.abs(rtp.egalite - 0.8588) < 0.001, `rendu : banque ${(rtp.banque * 100).toFixed(2)} %, joueur ${(rtp.joueur * 100).toFixed(2)} %, égalité ${(rtp.egalite * 100).toFixed(2)} %`);

// Table commune
reset(['9', '2', 'K', '3']); // joueur 9, banque 5
const a = bc.place({ channelId: '5', userId: U, bets: [['joueur', 100]], now: NOW });
const b = bc.place({ channelId: '5', userId: V, bets: [['banque', 100]], now: NOW + 1000 });
ok(a.created && !b.created && a.game === b.game && a.game.deadline === NOW + bc.BET_MS && eco.balance(U) === 900, 'une table, délai à partir de la première mise');
ok(bc.place({ channelId: '5', userId: U, bets: [['zero', 1]] }).reason === 'spot' && bc.place({ channelId: '5', userId: U, bets: [['joueur', 20_000]] }).reason === 'bet' && bc.place({ channelId: '5', userId: U, bets: [['joueur', 9950]], now: NOW }).reason === 'max', 'camp inconnu, mise hors limites, plafond par tour');
const g = a.game;
bc.ready(g.id, U, NOW + 2000); bc.ready(g.id, V, NOW + 2000);
ok(g.state === 'deal' && g.shown === 0 && bc.place({ channelId: '5', userId: U, bets: [['joueur', 1]] }).reason === 'dealing' && bc.clear(g.id, U).reason === 'dealing', 'tous prêts : les cartes sortent, plus de mises');
ok(bc.nextEvent() === NOW + 2000 + bc.CARD_MS, 'prochaine carte à son heure');
bc.sweep(NOW + 2000 + bc.CARD_MS);
ok(g.shown === 1 && bc.hand(g, 'joueur').length === 1 && !bc.hand(g, 'banque').length, 'une carte à la fois');
bc.sweep(g.deadline);
ok(g.state === 'done' && g.winner === 'joueur' && eco.balance(U) === 1100 && eco.balance(V) === 900 && bc.past()[0] === 'joueur', 'joueur payé ×2, banque perdue, résultat gardé');
ok(eco.casinoOf(U).baccarat.net === 100 && eco.casinoOf(V).baccarat.net === -100, 'notés au bilan');
const again = bc.again(g.id, U, { now: g.deadline });
ok(again.ok && again.created && eco.balance(U) === 1000 && bc.again(g.id, '333333333333333333').reason === 'not_player', 'rejouer ses mises, réservé aux joueurs du tour');
bc.clear(again.game.id, U);
ok(again.game.result.cancelled && eco.balance(U) === 1100 && !bc.current(), 'mises reprises : table vide');

// Banque : ×1,95 ; égalité : mises joueur et banque rendues, égalité ×9.
reset(['K', '9', 'K', 'K']);
let r = bc.place({ channelId: '5', userId: U, bets: [['banque', 100]], now: NOW }).game;
bc.sweep(r.deadline); bc.sweep(r.deadline);
ok(r.winner === 'banque' && eco.balance(U) === 1095, 'banque payée ×1,95');
reset(['8', '8', 'K', 'K']);
r = bc.place({ channelId: '5', userId: U, bets: [['joueur', 100], ['banque', 100], ['egalite', 10]], now: NOW }).game;
bc.sweep(r.deadline); bc.sweep(r.deadline);
ok(r.winner === 'egalite' && eco.balance(U) === 1080, 'égalité : ×9, joueur et banque rendus');

reset(null, 2500);
const no = bc.place({ channelId: '5', userId: U, bets: [['egalite', 100]], now: NOW });
ok(no.reason === 'bank' && no.room === 31 && eco.balance(U) === 1000, 'mise que la banque ne pourrait pas payer : refusée avec le maximum');
ok(bc.place({ channelId: '5', userId: U, bets: [['egalite', no.room]], now: NOW }).ok, 'le maximum annoncé passe');

reset(['9', '2', 'K', '3']);
r = bc.place({ channelId: '5', userId: U, bets: [['joueur', 100]], now: NOW }).game;
const ids = (m) => m.components.flatMap((row) => row.components).filter((x) => x.custom_id);
ok(ids(bc.gameMessage(r)).every((x) => bc.BUTTON_RE.test(x.custom_id)) && bc.gameMessage(r).allowed_mentions.parse.length === 0 && bc.betModal(r.id, 'banque', U) && !bc.betModal(r.id, 'x', U), 'message de mise : boutons, sans ping, fenêtre');
bc.sweep(r.deadline);
ok(/Les cartes sortent/.test(bc.gameMessage(r).embeds[0].title), 'message de la donne');
bc.sweep(r.deadline);
ok(/Joueur gagne · 9 à 5/.test(bc.gameMessage(r).embeds[0].title) && ids(bc.gameMessage(r)).some((x) => x.custom_id.startsWith('bc:again:')), 'message du résultat');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail ? `${fail} échec(s)` : 'baccarat: ok');
process.exit(fail ? 1 : 0);
