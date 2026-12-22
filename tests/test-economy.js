'use strict';
// Économie : solde de départ, récompense quotidienne (jour de Paris), mises en cours remboursables, classement.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'economy-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222';

ok(eco.balance(A) === 1000 && eco.START === 1000, 'solde de départ : 1000');
ok(eco.debit(A, 300).ok && eco.balance(A) === 700, 'débit');
ok(!eco.debit(A, 5000).ok && eco.balance(A) === 700, 'débit refusé si solde insuffisant');
ok(!eco.debit(A, -5).ok && !eco.debit(A, 1.5).ok && !eco.debit(A, 0).ok, 'montants invalides refusés');
ok(eco.credit(A, 50) === 750, 'crédit');

// Mise en cours
ok(eco.hold(A, 'g1', 200).ok && eco.balance(A) === 550, 'mise débitée');
ok(!eco.hold(A, 'g2', 9999).ok, 'mise trop grosse refusée');
ok(eco.addToHold(A, 'g1', 200).ok && eco.balance(A) === 350 && eco.load().pending.g1.amount === 400, 'mise augmentée (doubler)');
ok(eco.refundPending() === 1 && eco.balance(A) === 750 && Object.keys(eco.load().pending).length === 0, 'redémarrage : mise remboursée');
eco.hold(A, 'g3', 100); eco.release('g3');
ok(eco.balance(A) === 650 && Object.keys(eco.load().pending).length === 0, 'mise réglée : plus rien en cours');

// Récompense du jour
const D1 = Date.parse('2026-12-22T10:00:00Z');
let r = eco.claimDaily(B, D1);
ok(r.ok && r.amount === 500 && r.balance === 1500, 'récompense du jour : +500');
ok(!eco.claimDaily(B, D1 + 3600_000).ok, 'une seule fois par jour');
ok(!eco.claimDaily(B, Date.parse('2026-12-22T22:30:00Z')).ok, 'même jour de Paris à 23h30');
ok(eco.claimDaily(B, Date.parse('2026-12-22T23:30:00Z')).ok, 'jour suivant à minuit (heure de Paris)');

// Classement et messages
const lad = eco.ladder();
ok(lad[0].id === B && lad[0].balance === 2000 && lad[1].id === A, 'classement trié par solde');
const T = (m) => `${m.content}\n${JSON.stringify(m.embeds)}`;
ok(T(eco.leaderboardMessage()).includes(`<@${B}>`) && eco.leaderboardMessage().allowed_mentions.parse.length === 0, 'classement : sans ping');
ok(T(eco.balanceMessage(A)).includes('650'), 'solde affiché');
ok(T(eco.dailyMessage({ ok: false, balance: 10 })).includes('demain'), 'déjà récupéré');
const MIDNIGHT = Math.floor(Date.parse('2026-12-22T23:00:00Z') / 1000);
ok(T(eco.dailyMessage({ ok: false, balance: 10 }, D1)).includes(`<t:${MIDNIGHT}:R>`), 'prochaine récompense : minuit heure de Paris, en compte à rebours');
ok(T(eco.balanceMessage(B, null, Date.parse('2026-12-23T10:00:00Z'))).includes('/cum quotidien') && T(eco.balanceMessage(B, null, Date.parse('2026-12-22T23:45:00Z'))).includes('Prochaine récompense'), 'solde : récompense du jour disponible ou non');
for (let i = 0; i < 9; i++) eco.credit(`9999999999999999${10 + i}`, 5000);
ok(T(eco.leaderboardMessage(undefined, A)).includes(`<@${A}> (toi)`) && !T(eco.leaderboardMessage(undefined, B)).includes('(toi)'), 'classement : ta place sous le top 10 si tu n\'y es pas');
ok(eco.commandPayload().dm_permission === false && eco.commandPayload().options.map((o) => o.name).join() === 'solde,quotidien,classement,donner,ajouter,retirer' && eco.commandPayload().options[4].options[0].max_value === eco.MINT_MAX && eco.commandPayload().options[5].options[0].max_value === eco.MINT_MAX, 'commande de salon (avec /cum ajouter)');

// Bilan casino : parties, bilan, record, meilleur multiplicateur (mines, pont, crash ; pas le blackjack).
const CS = '444444444444444444';
eco.recordCasino(CS, 'mines', 100, 0, 1.5);
eco.recordCasino(CS, 'mines', 100, 420, 4.2);
eco.recordCasino(CS, 'blackjack', 200, 500, 2.5);
eco.recordCasino(CS, 'roulette', 100, 0);
const cs = eco.casinoOf(CS);
ok(cs.mines.games === 2 && cs.mines.bet === 200 && cs.mines.net === 220 && cs.mines.best === 320 && cs.mines.mult === 4.2 && cs.blackjack.mult === 0 && !cs.roulette, 'bilan casino par jeu');
const sol = T(eco.balanceMessage(CS));
ok(/Casino/.test(sol) && /Mines · 2 parties · bilan \*\*\+220\*\* · record \+320 \(meilleur ×4,2\)/.test(sol) && /Blackjack · 1 partie · bilan \*\*\+300\*\*/.test(sol) && !/Crash/.test(sol), 'solde : bilan casino affiché');
ok(!/Casino/.test(T(eco.balanceMessage('555555555555555555'))), 'solde : rien sans partie de casino');
const mm = eco.mintMessage(A, A, 5000, 6000);
ok(/s'ajoute/.test(T(mm)) && mm.allowed_mentions.users.length === 0 && eco.mintMessage(A, B, 10, 20).allowed_mentions.users.join() === B, '/cum ajouter : message public, seul l\'autre membre est notifié');
const rm = eco.mintMessage(A, B, 10, 20, true);
ok(/retirés/.test(T(rm)) && /> retire /.test(T(rm)) && rm.allowed_mentions.users.join() === B && /se retire/.test(T(eco.mintMessage(A, A, 10, 20, true))), '/cum retirer : message public, seul l\'autre membre est notifié');
const BR = '888888888888888888';
eco.credit(BR, 0);
const b1 = eco.burn(BR, 300);
const b2 = eco.burn(BR, 1_000_000);
const b3 = eco.burn(BR, 50);
ok(b1.amount === 300 && b1.balance === eco.START - 300 && b2.amount === eco.START - 300 && b2.balance === 0 && b3.amount === 0 && eco.balance(BR) === 0, 'retrait : au plus le solde, jamais sous 0');

ok(eco.commandPayload().name === 'cum' && eco.UNIT === '$CUM' && T(eco.balanceMessage(A)).includes('$CUM') && !T(eco.balanceMessage(A)).includes('jetons'), 'monnaie affichée en $CUM, commande /cum');
ok(eco.money(1250) === `**${(1250).toLocaleString('fr-FR')}** $CUM` && eco.coin() === '🪙', 'montant et pièce (repli 🪙 sans emoji publié)');

// Gains en parlant : 10 $CUM, une fois par minute, 200 par jour (jour de Paris).
const TK = '333333333333333333';
const T0 = Date.parse('2026-12-22T10:00:00Z');
eco.resetTalkForTests();
ok(eco.talk(TK, T0) === 10 && eco.balance(TK) === 1010, 'message : +10 $CUM');
ok(eco.talk(TK, T0 + 30_000) === 0 && eco.balance(TK) === 1010, 'moins d\'une minute après : rien');
let got = 0;
for (let i = 1; i <= 30; i++) got += eco.talk(TK, T0 + i * 60_000);
ok(got === 190 && eco.balance(TK) === 1200, 'plafond de 200 $CUM par jour en parlant');
ok(T(eco.balanceMessage(TK, null, T0 + 3_600_000)).includes('200/200'), 'solde : gains du jour en parlant affichés');
ok(eco.talk(TK, Date.parse('2026-12-23T10:00:00Z')) === 10, 'le plafond repart le lendemain');

// Transfert (braquage) : jamais plus que le solde de celui qui paie.
const TA = '444444444444444444'; const TB = '555555555555555555';
ok(eco.transfer(TA, TB, 300) === 300 && eco.balance(TA) === 700 && eco.balance(TB) === 1300, 'transfert');
ok(eco.transfer(TA, TB, 5000) === 700 && eco.balance(TA) === 0 && eco.balance(TB) === 2000, 'transfert limité au solde');

// Dons (/cum donner)
const GA = '666666666666666666'; const GB = '777777777777777777';
ok(eco.give(GA, GA, 10).reason === 'self', 'don à soi-même refusé');
ok(eco.give(GA, GB, 0).reason === 'amount' && eco.give(GA, GB, 1.5).reason === 'amount', 'montant invalide refusé');
const tooMuch = eco.give(GA, GB, 5000);
ok(tooMuch.reason === 'funds' && tooMuch.balance === 1000 && eco.balance(GB) === 1000, 'don au-delà du solde refusé, rien ne bouge');
const gift = eco.give(GA, GB, 250);
ok(gift.ok && gift.amount === 250 && gift.from === 750 && gift.to === 1250, 'don de 250');
const gm = eco.giveMessage(GA, GB, gift);
ok(gm.content === `<@${GB}>` && gm.allowed_mentions.users.join() === GB && gm.allowed_mentions.parse.length === 0 && /donne/.test(gm.embeds[0].description), 'message de don : seul celui qui reçoit est notifié');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('economy: ok');
