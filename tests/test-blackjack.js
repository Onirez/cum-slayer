'use strict';
// Blackjack : valeur des mains, règles du croupier, paiements (3:2, 1:1, égalité), doubler, délais, mise rendue au redémarrage.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blackjack-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const { txt, rows } = require('./v2-view');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const BANK = 1e9; // banque bien remplie : les gains sont payés en entier (plafond de la banque testé à part)
const bj = require('../src/blackjack');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const U = '111111111111111111'; const V = '222222222222222222';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const card = (s) => ({ r: s.slice(0, -1), s: s.slice(-1) });
// Paquet truqué : on donne les cartes dans l'ordre de distribution (joueur, joueur, croupier, croupier, puis les tirages).
const rig = (...cs) => cs.map(card).reverse();
const reset = (balance = 1000) => { bj.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank: BANK }); if (balance !== 1000) { cash.credit(U, 0); cash.credit(U, -(1000 - balance)); } };
const play = (bet, cards, uid = U) => bj.start({ userId: uid, channelId: '5', bet, now: NOW, deck: rig(...cards) });
// Le croupier joue à son rythme (sweep, une carte par seconde) : fin() le fait jouer jusqu'au bout.
const T = (m) => `${m.content}\n${m.flags ? txt(m) : JSON.stringify(m.embeds)}`;
const fin = (res) => { const g = res && res.game; while (g && g.state === 'dealer') bj.dealerStep(g, g.dealerAt); return res; };
const stand = (...a) => fin(bj.stand(...a));
const hit = (...a) => fin(bj.hit(...a));
const double = (...a) => fin(bj.double(...a));
const split = (...a) => fin(bj.split(...a));
const sweep = (now) => bj.sweep(now).map((g) => fin({ game: g }).game);

// Valeurs
const t = (...c) => bj.total(c.map(card));
ok(t('A♠', 'A♥') === 12 && t('A♠', '9♥') === 20 && t('A♠', 'K♥') === 21 && t('A♠', '5♥', 'K♣') === 16 && t('K♠', 'Q♥', '5♦') === 25, 'valeur des mains (as = 1 ou 11)');
const deck = bj.newDeck();
ok(deck.length === 52 && new Set(deck.map((c) => c.r + c.s)).size === 52, 'paquet de 52 cartes uniques');
ok(bj.newDeck(() => 0).length === 52, 'mélange avec tirage injectable');

// Mises
reset();
ok(play(-5, ['10♠', '9♥', '10♦', '7♣']).reason === 'bet' && play(20000, ['10♠', '9♥', '10♦', '7♣']).reason === 'bet', 'mise hors limites refusée');
// Mise de 0 : une partie pour le fun, même sans ROY.
reset(0);
const z0 = play(0, ['10♠', '9♥', '10♦', '7♣']);
ok(z0.ok && eco.balance(U) === 0 && Object.keys(eco.load().pending).length === 0, 'mise de 0 : partie possible sans ROY, rien de bloqué');
stand(z0.game.id, U);
ok(z0.game.result.outcome === 'win' && z0.game.result.payout === 0 && eco.balance(U) === 0 && !eco.casinoOf(U).blackjack && /mise de 0/.test(T(bj.gameMessage(z0.game))), 'mise de 0 : gagnée sans rien toucher, hors bilan casino');
reset(0);
const zd = double(play(0, ['5♠', '6♥', '10♦', '7♣', '10♣']).game.id, U);
ok(zd.ok && zd.game.state === 'done' && zd.game.result.outcome === 'win' && eco.balance(U) === 0, 'mise de 0 : doubler possible');
reset();
ok(play(1000, ['10♠', '9♥', '10♦', '7♣']).ok, 'tapis (toute sa mise) accepté');
reset(100);
ok(play(500, ['10♠', '9♥', '10♦', '7♣']).reason === 'funds', 'solde insuffisant refusé');
reset();

// Victoire 1:1
let r = play(100, ['10♠', '9♥', '10♦', '7♣']);
ok(r.ok && eco.balance(U) === 900 && bj.busy(U), 'mise débitée, partie en cours');
ok(play(50, ['10♠', '9♥', '10♦', '7♣']).reason === 'busy', 'une partie à la fois');
ok(stand(r.game.id, V).reason === 'not_player', 'un autre joueur ne peut pas jouer');
let g = stand(r.game.id, U).game;
ok(g.result.outcome === 'win' && g.result.net === 100 && eco.balance(U) === 1100 && !bj.busy(U), '19 contre 17 : gagné, +100');
ok(stand(g.id, U).reason === 'gone', 'partie finie : plus d\'action');

// Blackjack 3:2
reset();
g = play(100, ['A♠', 'K♥', '9♦', '7♣']).game;
ok(g.state === 'done' && g.result.outcome === 'blackjack' && g.result.net === 150 && eco.balance(U) === 1150, 'blackjack payé 3:2');
// Banque du Royaume : 10 % de ce qu'elle a doivent couvrir un blackjack (3:2) pour qu'on joue, et toute la mise pour doubler ou séparer.
reset(); cash.setBank(1499);
ok(play(100, ['A♠', 'K♥', '9♦', '7♣']).reason === 'bank' && eco.balance(U) === 1000, 'banque trop pauvre pour payer un blackjack : partie refusée, rien de débité');
cash.setBank(1500);
g = play(100, ['A♠', 'K♥', '9♦', '7♣']).game;
ok(g.result.outcome === 'blackjack' && g.result.payout === 250 && eco.bank() === 1350 && eco.balance(U) === 1150, 'blackjack payé par la banque');
cash.setBank(1500);
g = play(100, ['6♠', '5♥', 'K♦', '7♣', '10♠']).game;
ok(bj.double(g.id, U, NOW).reason === 'bank' && /"disabled":true/.test(JSON.stringify(rows(bj.gameMessage(g))[0].components[2])), 'doubler refusé si la banque ne couvre pas toute la mise');
fin(bj.stand(g.id, U, NOW));
ok(g.result.outcome === 'lose' && eco.bank() === 1600, 'main perdue : la mise va à la banque');
// Filet de sécurité : la banque vidée pendant la partie (autres joueurs), le gain est plafonné et la partie le dit.
g = play(100, ['10♠', '9♥', 'K♦', '7♣']).game;
cash.setBank(0);
fin(bj.stand(g.id, U, NOW));
ok(g.result.outcome === 'win' && g.result.payout === 100 && g.result.due === 200 && /n'avait pas assez/.test(T(bj.gameMessage(g))), 'banque vidée en cours de partie : gain plafonné, affiché');
reset();
g = play(10, ['A♠', 'K♥', '9♦', '7♣']).game;
ok(g.result.net === 15, 'blackjack sur 10 : +15');
reset();
g = play(15, ['A♠', 'K♥', '9♦', '7♣']).game;
ok(g.result.net === 22, '3:2 arrondi vers le bas (15 → +22)');

// Blackjack du croupier, double blackjack
reset();
g = play(100, ['10♠', '9♥', 'A♦', 'K♣']).game;
ok(g.result.outcome === 'lose' && eco.balance(U) === 900, 'blackjack du croupier : perdu');
reset();
g = play(100, ['A♠', 'K♥', 'A♦', 'K♣']).game;
ok(g.result.outcome === 'push' && eco.balance(U) === 1000, 'deux blackjacks : égalité, mise rendue');

// Sauter
reset();
r = play(100, ['10♠', '6♥', '10♦', '7♣', '10♣']);
g = hit(r.game.id, U, NOW).game;
ok(g.state === 'done' && g.result.outcome === 'bust' && eco.balance(U) === 900 && g.dealer.length === 2, 'plus de 21 : perdu, le croupier ne joue pas');

// Égalité
reset();
r = play(100, ['10♠', '8♥', '10♦', '8♣']);
g = stand(r.game.id, U).game;
ok(g.result.outcome === 'push' && eco.balance(U) === 1000, '18 contre 18 : mise rendue');

// Le croupier tire à 16 et s'arrête sur tous les 17
reset();
r = play(100, ['10♠', '9♥', '10♦', '6♣', '5♠']);
g = stand(r.game.id, U).game;
ok(g.dealer.length === 3 && bj.total(g.dealer) === 21 && g.result.outcome === 'lose', 'croupier à 16 : il tire (21), il gagne');
reset();
r = play(100, ['10♠', '9♥', 'A♦', '6♣', '2♠']);
g = stand(r.game.id, U).game;
ok(g.dealer.length === 3 && bj.total(g.dealer) === 19 && g.result.outcome === 'push', 'croupier à 17 souple (as + 6) : il tire (19)');
reset();
r = play(100, ['10♠', '9♥', '10♦', '7♣', '5♠']);
g = stand(r.game.id, U).game;
ok(g.dealer.length === 2 && bj.total(g.dealer) === 17 && g.result.outcome === 'win', 'croupier à 17 dur (10 + 7) : il s\'arrête');
reset();
r = play(100, ['10♠', '9♥', 'A♦', '6♣', 'K♠']);
g = stand(r.game.id, U).game;
ok(g.dealer.length === 3 && bj.total(g.dealer) === 17 && g.result.outcome === 'win', 'croupier à 17 souple qui tire une figure : 17 dur, il s\'arrête');

// Le croupier joue carte par carte : il retourne sa carte, puis une carte par seconde
reset();
r = play(100, ['10♠', '9♥', '10♦', '4♣', '2♠', 'A♣']);
g = bj.stand(r.game.id, U, NOW).game;
const dm = bj.gameMessage(g);
ok(g.state === 'dealer' && bj.busy(U) && T(dm).includes('retourne sa carte') && !T(dm).includes('4♣') && rows(dm)[0].components.every((b) => b.disabled), 'rester : le croupier va retourner sa carte, boutons grisés');
ok(bj.hit(g.id, U, NOW).reason === 'dealer' && bj.stand(g.id, U, NOW).reason === 'dealer', 'pendant que le croupier joue, plus d\'action');
ok(bj.sweep(NOW + bj.DEALER_STEP_MS - 1).length === 0, 'le croupier prend son temps');
ok(bj.sweep(NOW + bj.DEALER_STEP_MS).length === 1 && g.dealer.length === 2 && T(bj.gameMessage(g)).includes('4♣') && T(bj.gameMessage(g)).includes('il tire'), 'carte retournée (14) : il annonce qu\'il tire');
bj.sweep(NOW + 2 * bj.DEALER_STEP_MS);
ok(g.state === 'dealer' && g.dealer.length === 3 && bj.total(g.dealer) === 16 && eco.balance(U) === 900, 'une seule carte à la fois (16), rien n\'est encore payé');
ok(bj.sweep(NOW + 3 * bj.DEALER_STEP_MS).length === 1 && g.state === 'done' && g.dealer.length === 4 && bj.total(g.dealer) === 17 && g.result.outcome === 'win' && eco.balance(U) === 1100 && !bj.busy(U), 'à 17 il s\'arrête : partie réglée');
reset();
r = play(100, ['10♠', '9♥', '10♦', '8♣']);
g = bj.stand(r.game.id, U, NOW).game;
bj.sweep(NOW + bj.DEALER_STEP_MS);
ok(g.state === 'done' && g.dealer.length === 2 && g.result.outcome === 'win', 'carte retournée à 18 : il reste, partie réglée');

// Tirer sans sauter, tirer à 21
reset();
r = play(100, ['5♠', '6♥', '10♦', '7♣', '10♣', '5♦']);
g = hit(r.game.id, U, NOW).game;
ok(g.state === 'done' && bj.total(g.hands[0].cards) === 21 && g.result.outcome === 'win', 'tirer jusqu\'à 21 : on reste automatiquement');

// Doubler
reset();
r = play(100, ['5♠', '6♥', '10♦', '7♣', '10♣']);
g = double(r.game.id, U).game;
ok(g.state === 'done' && g.hands[0].bet === 200 && g.hands[0].doubled && g.result.outcome === 'win' && g.result.net === 200 && eco.balance(U) === 1200, 'doubler : mise doublée, une carte, +200');
reset();
r = play(100, ['2♠', '3♥', '10♦', '7♣', '4♣', '10♣']);
hit(r.game.id, U, NOW);
ok(double(r.game.id, U).reason === 'cant', 'doubler impossible après avoir tiré');
stand(r.game.id, U);
reset(150);
r = play(100, ['5♠', '6♥', '10♦', '7♣', '10♣']);
ok(double(r.game.id, U).reason === 'funds' && bj.get(r.game.id).hands[0].bet === 100, 'doubler impossible sans assez de jetons');
stand(r.game.id, U);

// Séparer
reset();
r = play(100, ['10♠', '9♥', '10♦', '7♣']);
ok(split(r.game.id, U).reason === 'cant', 'séparer impossible avec deux valeurs différentes');
reset();
r = play(100, ['8♠', '8♥', '10♦', '7♣', '10♣', '9♠']);
ok(rows(bj.gameMessage(r.game))[0].components.some((b) => b.custom_id.startsWith('bj:spl:')), 'bouton Séparer proposé avec une paire');
g = split(r.game.id, U).game;
ok(g.hands.length === 2 && g.active === 0 && eco.balance(U) === 800 && g.hands[0].bet === 100 && g.hands[1].bet === 100, 'séparation : 2 mains, 2e mise débitée');
ok(bj.total(g.hands[0].cards) === 18 && bj.total(g.hands[1].cards) === 17, 'chaque main reçoit une carte');
ok(!rows(bj.gameMessage(g))[0].components.some((b) => b.custom_id.startsWith('bj:spl:')) && split(r.game.id, U).reason === 'cant', 'une seule séparation');
let m = JSON.stringify(bj.gameMessage(g).components);
ok(m.includes('Main 1') && m.includes('Main 2') && m.includes('▶'), 'les deux mains sont affichées, la main en cours est repérée');
stand(g.id, U);
ok(g.active === 1, 'on passe à la 2e main');
stand(g.id, U);
ok(g.state === 'done' && g.result.hands.map((x) => x.outcome).join() === 'win,push' && g.result.net === 100 && eco.balance(U) === 1100 && g.result.outcome === 'win', 'main 1 gagnée (18 contre 17), main 2 égalité : +100 au total');
m = JSON.stringify(bj.gameMessage(g).components);
ok(m.includes('Main 1') && m.includes('🏆') && m.includes('🤝') && m.includes('Mise **200**'), 'résultat par main');

reset(150);
r = play(100, ['8♠', '8♥', '10♦', '7♣']);
ok(split(r.game.id, U).reason === 'funds' && r.game.hands.length === 1, 'séparer impossible sans assez de jetons');
ok(rows(bj.gameMessage(r.game))[0].components.find((b) => b.custom_id.startsWith('bj:spl:')).disabled === true, 'bouton Séparer grisé sans assez de jetons');
reset();
r = play(100, ['10♠', 'K♥', '10♦', '7♣', '5♦', '9♠']);
ok(split(r.game.id, U).ok, 'séparer deux figures de même valeur (10 et roi)');
stand(r.game.id, U); stand(r.game.id, U);

// Séparer des as : une carte par main, tout est réglé tout de suite, 21 = 1:1
reset();
r = play(100, ['A♠', 'A♥', '10♦', '7♣', '9♠', 'K♣']);
g = split(r.game.id, U).game;
ok(g.state === 'done' && g.result.hands.map((x) => x.outcome).join() === 'win,win' && g.result.net === 200 && eco.balance(U) === 1200, 'as séparés : une carte chacun, 21 payé 1:1 (pas blackjack)');

// Mains successives : sauter, puis doubler la 2e main
reset();
r = play(100, ['8♠', '8♥', '10♦', '7♣', '5♦', '3♠', '10♣', '9♦']);
split(r.game.id, U);
g = hit(r.game.id, U, NOW).game;
ok(g.active === 1 && g.state === 'playing' && bj.total(g.hands[0].cards) === 23, 'main 1 sautée : on passe à la 2e');
g = double(r.game.id, U).game;
ok(g.state === 'done' && g.hands[1].bet === 200 && g.result.hands.map((x) => x.outcome).join() === 'bust,win' && g.result.net === 100 && eco.balance(U) === 1100, 'doubler sur la 2e main : 100 perdus, 200 gagnés');

// Toutes les mains sautent : le croupier ne joue pas
reset();
r = play(100, ['8♠', '8♥', '10♦', '6♣', '5♦', '4♠', '10♣', 'K♥']);
split(r.game.id, U);
hit(r.game.id, U, NOW);
g = hit(r.game.id, U, NOW).game;
ok(g.state === 'done' && g.dealer.length === 2 && g.result.net === -200 && g.result.outcome === 'lose', 'deux mains sautées : le croupier ne tire pas');

// Délai pendant une séparation, redémarrage avec mise doublée
reset();
r = play(100, ['8♠', '8♥', '10♦', '7♣', '10♣', '9♠']);
split(r.game.id, U, NOW);
ok(eco.balance(U) === 800, 'deux mises en jeu');
const timed = sweep(NOW + bj.ACTION_MS + 1);
ok(timed.length === 1 && timed[0].result.timeout && timed[0].result.hands.length === 2 && eco.balance(U) === 1100, 'délai : on reste sur les deux mains');
reset();
r = play(100, ['8♠', '8♥', '10♦', '7♣', '10♣', '9♠']);
split(r.game.id, U);
ok(eco.open() === 1 && eco.balance(U) === 1000, 'redémarrage après séparation : les deux mises sont rendues');

// Délai : on reste
reset();
play(100, ['10♠', '9♥', '10♦', '7♣']);
ok(sweep(NOW + 1000).length === 0, 'partie encore valide');
const done = sweep(NOW + bj.ACTION_MS + 1);
ok(done.length === 1 && done[0].result.timeout && done[0].result.outcome === 'win' && !bj.busy(U), 'délai dépassé : on reste, le croupier joue');

// Redémarrage : la mise en cours est rendue
reset();
play(300, ['10♠', '9♥', '10♦', '7♣']);
ok(eco.balance(U) === 700, 'mise en jeu');
ok(eco.open() === 1 && eco.balance(U) === 1000, 'redémarrage en pleine partie : mise rendue');

// Messages
reset();
r = play(100, ['10♠', '9♥', 'K♦', '7♣']);
m = bj.gameMessage(r.game);
ok(T(m).includes('`K♦`') && !T(m).includes('7♣') && T(m).includes('`?`'), 'la 2e carte du croupier reste cachée');
ok(rows(m)[0].components.length === 3 && !rows(m)[0].components[2].disabled && m.allowed_mentions.parse.length === 0, 'trois boutons, aucun ping');
reset(100);
r = play(100, ['10♠', '9♥', 'K♦', '7♣']);
ok(rows(bj.gameMessage(r.game))[0].components[2].disabled === true, 'doubler grisé sans assez de jetons');
g = stand(r.game.id, U).game;
m = bj.gameMessage(g);
ok(T(m).includes('7♣') && rows(m)[0].components.length === 2 && T(m).includes('Solde'), 'fin : toutes les cartes, solde, plus de boutons');
// ---- Rejouer / Autre mise ----
const ids2 = rows(m)[0].components.map((x) => x.custom_id);
ok(ids2.every((x) => bj.BUTTON_RE.test(x)) && ids2[0].startsWith('bj:again:') && ids2[1].startsWith('bj:other:'), 'fin : boutons Rejouer et Autre mise');
ok(rows(m)[0].components[0].label === 'Rejouer (100)', 'Rejouer affiche la mise');
ok(bj.replay(g.id, '999999999999999999').reason === 'not_player' && bj.betModal(g.id, '999999999999999999') === null, 'rejouer : seul le joueur');
ok(bj.replay('deadbeef', U).reason === 'gone', 'rejouer : partie inconnue');
const modal = bj.betModal(g.id, U);
ok(bj.MODAL_RE.test(modal.custom_id) && modal.components[0].components[0].type === 4 && modal.components[0].components[0].value === '100', 'fenêtre de saisie préremplie avec la dernière mise');
ok(bj.parseBet('1 000') === 1000 && bj.parseBet('250 ROY') === 250 && bj.parseBet('abc') === null && bj.parseBet('-5') === null && bj.parseBet('') === null, 'saisie de la mise tolérante');
ok(bj.parseBet('2k') === 2000 && bj.parseBet('1,5k') === 1500 && bj.parseBet('2.5 k') === 2500 && bj.parseBet('max', 3456) === 3456 && bj.parseBet('Tapis', 50_000) === bj.MAX_BET && bj.parseBet('tout', 0) === 0, 'mise : « 2k », « 1,5k », « max » / « tapis » (solde plafonné)');
ok(bj.replay(g.id, U, -1).reason === 'bet' && bj.get(g.id) === null, 'rejouer : mise invalide refusée, rejouable ensuite');
const again = bj.replay(g.id, U, 50);
ok(again.ok && again.game.baseBet === 50, 'rejouer avec une autre mise');
ok(bj.replay(g.id, U).reason === 'gone', 'un message de fin ne rejoue qu\'une fois');
stand(again.game.id, U);

// ---- Emojis de cartes ----
const am = require('../src/app_emojis');
am.set([]);
const r3 = play(10, ['10♠', '9♥', 'K♦', '7♣']);
ok(T(bj.gameMessage(r3.game)).includes('`10♠`'), 'sans emojis d\'application : cartes en texte');
stand(r3.game.id, U);
am.set([{ id: '123456789012345678', name: 'c_10_s' }, { id: '223456789012345678', name: 'c_back' }]);
const r4 = play(10, ['10♠', '9♥', 'K♦', '7♣']);
const mm = T(bj.gameMessage(r4.game));
stand(r4.game.id, U);
ok(mm.includes('<:c_10_s:123456789012345678>') && mm.includes('<:c_back:223456789012345678>'), 'avec emojis d\'application : cartes et dos');
am.set([]);
ok(bj.EMOJI_KEYS.length === 53 && bj.EMOJI_KEYS.every((k) => fs.existsSync(require('path').join(__dirname, '..', 'assets', 'cards', `${k}.png`))), '53 images de cartes présentes');
{
  const v2 = require('../src/v2');
  const m = v2.message(1, [v2.text('a'), v2.row({ type: 2, custom_id: 'bj:again:x', disabled: true }, { type: 2, custom_id: 'cum:pret:jeu:1' }), v2.row({ type: 2, custom_id: 'cum:pret' })]);
  const out = v2.mapButtons(m.components, (b) => b.filter((x) => !x.custom_id.startsWith('cum:pret')));
  ok(rows({ components: out }).length === 1 && rows({ components: out })[0].components.length === 1, 'bouton retiré dans un bloc V2 ; la rangée vidée s\'en va');
}
const ids = rows(bj.gameMessage(play(10, ['10♠', '9♥', 'K♦', '7♣']).game))[0].components.map((x) => x.custom_id);
ok(ids.length === 3 && ids.every((x) => bj.BUTTON_RE.test(x)), 'identifiants de boutons conformes');
const cmd = bj.commandPayload();
ok(cmd.name === 'blackjack' && cmd.dm_permission === false && cmd.options[0].min_value === 0, 'commande de salon, mise de 0 permise');

// ---- Sabot neuf à chaque partie : rien à compter ----
bj.resetForTests();
const s1 = bj.start({ userId: U, channelId: '1', bet: 10 });
if (s1.game.state === 'playing') stand(s1.game.id, U);
const s2 = bj.start({ userId: U, channelId: '1', bet: 10 });
const cardsOf = (g) => [...g.deck, ...g.dealer, ...g.hands.flatMap((h) => h.cards)];
const counts = {};
for (const c of cardsOf(s2.game)) counts[c.r + c.s] = (counts[c.r + c.s] || 0) + 1;
ok(s2.game.deck !== s1.game.deck && Object.keys(counts).length === 52 && Object.values(counts).every((n) => n === bj.DECKS), 'sabot : 4 paquets complets, neufs à chaque partie');
ok(!/Sabot|Carte rouge/.test(JSON.stringify(bj.gameMessage(s2.game))) && txt(bj.gameMessage(s2.game)).includes('payé 3:2'), 'sabot : ni cartes restantes ni carte rouge');
bj.resetForTests();

// Bilan casino : une victoire 1:1 puis un blackjack.
reset();
stand(play(100, ['10♠', '9♥', '10♦', '7♣']).game.id, U);
play(100, ['A♠', 'K♥', '9♦', '7♣']);
const cb = eco.casinoOf(U).blackjack;
ok(cb.games === 2 && cb.bet === 200 && cb.net === 250 && cb.best === 150 && cb.mult === 0, 'bilan casino du blackjack');

// Le rendement affiché suit les règles du jeu : stratégie de base sur 2 millions de mains jouées avec le moteur, cartes d'un tirage
// reproductible (un changement de règle ou de nombre de paquets non reporté dans RETURNS fait échouer le test).
{
  let seed = 7;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const base = bj.newDeck(() => 0, bj.DECKS);
  const value = (c) => (c.r === 'A' ? 11 : ['J', 'Q', 'K'].includes(c.r) ? 10 : Number(c.r));
  const act = (g) => {
    const h = g.hands[g.active].cards; const u = value(g.dealer[0]); const t = bj.total(h); const two = h.length === 2;
    if (bj.canSplit(g)) { const v = value(h[0]); if (v === 11 || v === 8 || (v === 9 && u !== 7 && u < 10) || ([2, 3, 7].includes(v) && u <= 7) || (v === 6 && u <= 6) || (v === 4 && (u === 5 || u === 6))) return bj.split; }
    const dbl = (yes, other) => (yes ? (two ? bj.double : other) : null);
    if (bj.isSoft(h)) {
      if (t >= 19) return dbl(t === 19 && u === 6, bj.stand) || bj.stand;
      if (t === 18) return dbl(u <= 6, bj.stand) || (u <= 8 ? bj.stand : bj.hit);
      return dbl(u <= 6 && u >= (t === 17 ? 3 : t >= 15 ? 4 : 5), bj.hit) || bj.hit;
    }
    if (t >= 17 || (t >= 13 && u <= 6) || (t === 12 && u >= 4 && u <= 6)) return bj.stand;
    if (t >= 12) return bj.hit;
    return dbl(t === 11 || (t === 10 && u <= 9) || (t === 9 && u >= 3 && u <= 6), bj.hit) || bj.hit;
  };
  const N = 2_000_000; let net = 0;
  const deck = [...base];
  // Sans la caisse (ni fichier) : seules les règles comptent.
  const real = { ...eco };
  Object.assign(eco, { hold: () => ({ ok: true }), settle: (id, key, due) => ({ payout: due, balance: 0, capped: false }), recordCasino: () => [], maxWin: () => 1e12, jailedUntil: () => 0, balance: () => 0 });
  for (let i = 0; i < N; i++) {
    bj.resetForTests();
    const cards = [];
    for (let k = 0; k < 24; k++) { const j = rnd(deck.length - k); const last = deck.length - 1 - k; [deck[j], deck[last]] = [deck[last], deck[j]]; cards.unshift(deck[last]); }
    const g = bj.start({ userId: 'sim', channelId: '1', bet: 0, deck: cards.reverse() }).game;
    while (g.state === 'playing') act(g)(g.id, 'sim');
    while (g.state === 'dealer') bj.dealerStep(g);
    g.hands.forEach((h, k) => { const o = g.result.hands[k].outcome; net += (o === 'blackjack' ? 1.5 : o === 'win' ? 1 : o === 'push' ? 0 : -1) * (h.doubled ? 2 : 1); });
  }
  Object.assign(eco, real);
  bj.resetForTests();
  const rtp = 100 * (1 + net / N);
  ok(Math.abs(rtp - eco.RETURNS.blackjack) < 0.15, `rendement affiché du blackjack (${eco.RETURNS.blackjack} %) : ${rtp.toFixed(2)} % simulé`);
  const views = fs.readFileSync(require('path').join(__dirname, '..', 'site', 'casino-views.js'), 'utf8');
  ok(views.includes(`blackjack: '${eco.RETURNS.blackjack.toLocaleString('fr-FR')} %'`), 'le site affiche le même rendement');
}

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('blackjack: ok');
