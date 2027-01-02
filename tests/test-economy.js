'use strict';
// Économie en ROY, caisse en mémoire (useLocal) : mises en jeu, banque, récompenses payées par la banque, prêts, titres, classements. Les échanges avec
// l'API des ROY sont dans tests/test-roy.js.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'economy-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const { texts, txt, buttons, thumbnail, tabs } = require('./v2-view');
const eco = require('../src/economy');
require('../src/jackpots').GAMES.length = 0; // jackpot testé dans test-jackpots.js : ici la banque ne met rien de côté
const cash = eco.useLocal({ bank: 1_000_000, start: 1000 });

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
(async () => {
const A = '111111111111111111'; const B = '222222222222222222';

// Mise en jeu : prise au joueur, déjà à la banque, mais pas encore à elle.
ok(eco.hold(A, 'g1', 200, 'mines').ok && eco.balance(A) === 800 && eco.bank() === 1_000_000, 'mise prélevée, pas encore gagnée par la banque');
const refusedBet = eco.hold(A, 'g2', 9999, 'mines');
ok(!refusedBet.ok && refusedBet.need === 9999 && refusedBet.balance === 800 && !eco.load().pending.g2, 'mise trop grosse refusée, avec ce qu\'il faut payer');
ok(!eco.hold(A, 'g2', -5, 'mines').ok && !eco.hold(A, 'g2', 1.5, 'mines').ok && eco.hold(A, 'g2', 0, 'mines').ok && !eco.load().pending.g2, 'montant invalide refusé, partie à 0 sans mise bloquée');
ok(eco.hold(A, 'g1', 200, 'mines').ok && eco.balance(A) === 600 && eco.load().pending.g1.amount === 400, 'mise augmentée (doubler)');
ok(eco.open() === 1 && eco.balance(A) === 1000 && eco.bank() === 1_000_000 && Object.keys(eco.load().pending).length === 0, 'redémarrage : mise rendue');
eco.hold(A, 'g3', 100, 'mines'); eco.refund('g3');
ok(eco.balance(A) === 1000 && Object.keys(eco.load().pending).length === 0, 'mise rendue : plus rien en cours');
cash.credit(A, -350);

// Récompense du jour
const D1 = Date.parse('2026-12-22T10:00:00Z');
let r = eco.claimDaily(B, D1);
ok(r.ok && r.amount === 500 && r.balance === 1500, 'récompense du jour : +500');
ok(!eco.claimDaily(B, D1 + 3600_000).ok, 'une seule fois par jour');
ok(!eco.claimDaily(B, Date.parse('2026-12-22T22:30:00Z')).ok, 'même jour de Paris à 23h30');
r = eco.claimDaily(B, Date.parse('2026-12-22T23:30:00Z'));
ok(r.ok && r.streak === 2 && r.bonus === 50 && r.amount === 550, 'jour suivant à minuit (heure de Paris) : série de 2, +50');

// Classement et messages
const lad = eco.ladder();
ok(lad[0].id === B && lad[0].balance === 2050 && lad[1].id === A && eco.bank() === 1_000_000 - 1050, 'classement trié par solde ; quotidiens payés par la banque');
const T = (m) => `${m.content}\n${m.flags ? txt(m) : JSON.stringify(m.embeds)}`;
ok(T(eco.leaderboardMessage()).includes(`<@${B}>`) && eco.leaderboardMessage().allowed_mentions.parse.length === 0, 'classement : sans ping');
ok(T(tabs(eco, A)).includes('650'), 'solde affiché');
const who = eco.balanceMessage(A, { name: 'Alice', avatar: 'https://cdn.example/a.png' });
ok(thumbnail(who) === 'https://cdn.example/a.png' && texts(who)[0].startsWith(`<@${A}>\n# `) && !who.embeds.length && !who.content && who.flags === 32768 && who.allowed_mentions.parse.length === 0, 'solde : en V2, la mention sans ping, le montant en gros et l\'avatar à droite');
ok(T(eco.dailyMessage({ ok: false, balance: 10 })).includes('demain'), 'déjà récupéré');
const MIDNIGHT = Math.floor(Date.parse('2026-12-22T23:00:00Z') / 1000);
ok(T(eco.dailyMessage({ ok: false, balance: 10 }, D1)).includes(`<t:${MIDNIGHT}:R>`), 'prochaine récompense : minuit heure de Paris, en compte à rebours');
ok(T(tabs(eco, B, null, Date.parse('2026-12-25T10:00:00Z'))).includes('prêt, `/roy quotidien`') && T(tabs(eco, B, null, Date.parse('2026-12-22T23:45:00Z'))).includes('**Quotidien** · prochain <t:'), 'solde : récompense du jour disponible ou non');
for (let i = 0; i < 9; i++) cash.credit(`9999999999999999${10 + i}`, 5000);
ok(T(eco.leaderboardMessage(undefined, A)).includes(`<@${A}> · 👑1 (toi)`) && !T(eco.leaderboardMessage(undefined, B)).includes('(toi)'), 'classement : ta place sous le top 10 si tu n\'y es pas');
ok(eco.commandPayload().dm_permission === false && eco.commandPayload().options.map((o) => o.name).join() === 'solde,quotidien,classement,banque,donner,casino,stats,aide,jackpot,braqueurs,boutique,joker,couronne,pluie,pret,caution,titre', 'commande de salon (aucune pour créer ou retirer des ROY)');
// Classements sans les membres partis (src/on_server.js).
const onServer = require('../src/on_server');
onServer.set((id) => id !== B);
ok(!eco.ladder().some((p) => p.id === B) && !T(eco.leaderboardMessage()).includes(`<@${B}>`), 'classement : sans les membres partis');
onServer.set(() => { throw new Error('liste indisponible'); });
ok(eco.ladder().some((p) => p.id === B), 'liste des membres indisponible : personne n\'est retiré');
onServer.set(null);

// Bilan casino : parties, bilan, record, meilleur multiplicateur (mines, pont, crash ; pas le blackjack).
const CS = '444444444444444444';
eco.recordCasino(CS, 'mines', 100, 0, 1.5);
eco.recordCasino(CS, 'mines', 100, 420, 4.2);
eco.recordCasino(CS, 'blackjack', 200, 500, 2.5);
eco.recordCasino(CS, 'loto', 100, 0);
const cs = eco.casinoOf(CS);
ok(cs.mines.seen === 2 && cs.mines.wins === 1 && cs.mines.won === 320 && cs.mines.lost === 100 && cs.blackjack.wins === 1, 'bilan casino : parties gagnées, gains et pertes');
ok(cs.mines.games === 2 && cs.mines.bet === 200 && cs.mines.net === 220 && cs.mines.best === 320 && cs.mines.mult === 4.2 && cs.blackjack.mult === 0 && !cs.loto, 'bilan casino par jeu');
const sol = T(tabs(eco, CS));
const view0 = texts(tabs(eco, CS)).join('\n');
ok(view0.includes('**🎰 Bilan casino**\n## +520 ROY\n-# 3 parties') && view0.includes('📈 **En gain**\n♠️ Blackjack **+300** ROY · 1 partie\n💣 Mines **+220** ROY · 2 parties') && !/En perte|Crash/.test(sol), 'solde : bilan casino, une ligne courte par jeu, du plus gros au plus petit');
const order = texts(tabs(eco, CS));
const at = (re) => order.findIndex((t) => re.test(t));
const view = (tab) => texts(eco.balanceMessage(CS, null, undefined, null, tab)).join('\n');
ok(/^<@/.test(view('solde')) && /\*\*Quotidien\*\*/.test(view('solde')) && !/Casino|Jackpot|\/blackjack/.test(view('solde')), 'solde : le premier onglet ne dit que l\'essentiel');
ok(/Bilan casino\*\*/.test(view('stats')) && /Couronne marron/.test(view('solde')) && /\*\*Jackpot\*\*/.test(view('jeux')) && ['/blackjack', '/pfc', '/echecs', '/puissance4', '/poker', '/roulette', '/reflexe', '/roy classement', '/pay'].every((c) => view('jeux').includes(c)), 'solde : casino, couronne, commandes et jackpot dans leurs onglets');
ok(buttons(eco.balanceMessage(CS)).filter((b) => /^cum:(vue|solde):/.test(b.custom_id)).map((b) => b.label).join() === 'Solde,Stats,Jeux', 'solde : trois onglets');
for (const tab of ['solde', 'stats', 'bonus', 'jeux']) {
  const ids = buttons(eco.balanceMessage(CS, null, undefined, null, tab)).map((b) => b.custom_id).filter(Boolean);
  ok(new Set(ids).size === ids.length && ids.every((id) => !id.startsWith('cum:vue:') || eco.TAB_BUTTON_RE.test(id)), `solde, vue ${tab} : boutons tous différents (Discord refuse les doublons)`);
}
eco.recordCasino('565656565656565656', 'crash', 100, 43_660, 436.6); eco.recordCasino('565656565656565656', 'pont', 100, 0, 0);
ok(/En gain\*\*\n🚀 Crash \*\*\+43 560\*\* ROY · 1 partie/.test(txt(tabs(eco, '565656565656565656')).replace(/\u202f/g, ' ')) && /En perte\*\*\n🌉 Pont \*\*-100\*\* ROY · 1 partie/.test(txt(tabs(eco, '565656565656565656'))), 'solde : gains et pertes séparés');
ok(!/Casino/.test(T(tabs(eco, '555555555555555555'))), 'solde : rien sans partie de casino');
// /roy stats : un membre ou tout le serveur ; parties d'avant les compteurs signalées.
const stv = (m, name) => ((m.embeds[0].fields.find((f) => f.name.includes(name)) || {}).value || '').replace(/[\u202f\u00a0]/g, ' ');
const stOne = eco.statsMessage(CS, { name: 'Carl', avatar: null }, 'mines');
ok(stv(stOne, 'Mines') === '🎯 **50 %** de parties gagnées · 2 parties\n💰 200 ROY misés\n📈 +320 ROY gagnés\n📉 -100 ROY perdus\n📈 Bilan **+220** ROY · **210 %** des mises rendues' && stOne.embeds[0].fields.length === 1 && stOne.embeds[0].author.name === 'Carl' && stOne.allowed_mentions.parse.length === 0, 'stats d\'un membre, par jeu joué');
const before = eco.load(); before.players['575757575757575757'] = { daily: null, casino: { mines: { games: 8, bet: 800, net: -300, best: 50, mult: 2 }, crash: { games: 3, bet: 300, net: -300, best: 0, mult: 0 } } };
fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify(before));
const stAll = eco.statsMessage(null, null, 'mines');
ok(/^🎯 \*\*50 %\*\* de parties gagnées · 10 parties/.test(stv(stAll, 'Mines')) && /Bilan \*\*-80\*\* ROY · \*\*92 %\*\*/.test(stv(stAll, 'Mines')) && /perdus\n-# 8 parties plus anciennes, sans détail : [+±-]\d+ ROY\n/.test(stv(stAll, 'Mines')) && stAll.embeds[0].fields.length === 1 && !/NaN/.test(T(stAll)) && /tout le serveur/.test(stAll.embeds[0].title), 'stats de tout le serveur, parties non comptées signalées');
ok(stv(eco.statsMessage('575757575757575757', null, 'crash'), 'Crash') === '🎯 3 parties\n💰 300 ROY misés\n📉 Bilan **-300** ROY · **0 %** des mises rendues' && /Aucune partie/.test(eco.statsMessage('585858585858585858').embeds[0].description), 'stats sans compteur, ou sans partie');
ok([['mines', require('../src/mines').multiplier(3, 1) * (17 / 20)], ['pont', require('../src/pont').multiplier(1) / 2]].every(([k, r]) => Math.abs(r * 100 - eco.RETURNS[k]) < 0.5), 'part des mises rendue annoncée : celle des gains des jeux');
const stTotal = eco.statsMessage(null, null, null, CS);
ok(stTotal.embeds[0].fields.length === 1 && /Tous les jeux/.test(stTotal.embeds[0].fields[0].name) && stTotal.tabs[0].components[0].options.map((o) => o.value).includes('mines') && eco.STATS_RE.test(stTotal.tabs[0].components[0].custom_id), 'stats : le total, puis un jeu à la fois par le menu');
const pay = eco.payPayload();
ok(pay.name === 'pay' && pay.dm_permission === false && pay.options.map((o) => `${o.name}${o.required}`).join() === 'membretrue,montanttrue', '/pay : mêmes options que /roy donner');
// Banque du Royaume : elle encaisse les mises perdues au casino et paie les gains, au plus ce qu'elle a.
const BK = '888888888888888888';
cash.setBank(1000);
eco.hold(BK, 'k1', 300, 'mines');
let st = eco.settle(BK, 'k1', 0, 'mines');
ok(st.payout === 0 && eco.bank() === 1300 && eco.balance(BK) === 700 && !eco.load().pending.k1, 'mise perdue : à la banque');
eco.hold(BK, 'k2', 200, 'mines');
st = eco.settle(BK, 'k2', 500, 'mines');
ok(st.payout === 500 && !st.capped && eco.bank() === 1000 && eco.balance(BK) === 1000, 'gain payé par la banque, mise comprise');
eco.hold(BK, 'k3', 100, 'mines');
st = eco.settle(BK, 'k3', 5000, 'mines');
ok(st.payout === 1100 && st.capped && eco.bank() === 0 && eco.balance(BK) === 2000, 'banque à court : gain plafonné à ce qu\'elle a');
eco.hold(BK, 'k4', 100, 'mines');
st = eco.settle(BK, 'k4', 100, 'mines');
ok(st.payout === 100 && !st.capped && eco.bank() === 0 && eco.balance(BK) === 2000, 'mise rendue, même banque vide');
cash.setBank(1000); eco.hold(BK, 'k5', 100, 'mines'); eco.settle(BK, 'k5', 0, 'mines');
st = eco.settle(BK, 'k5', 250, 'mines');
ok(st.payout === 250 && eco.bank() === 850 && eco.balance(BK) === 2150, 'mise déjà à la banque (clic de justesse au crash) : pas comptée deux fois');
ok(eco.settle(BK, 'k6', 0, 'mines').payout === 0 && eco.bank() === 850, 'partie à 0 : rien ne bouge');
ok(T(eco.leaderboardMessage()).includes('Banque du Royaume') && T(eco.leaderboardMessage()).includes('850') && /850/.test(T(eco.bankMessage())), 'banque affichée sous le classement et sur /roy solde du bot');
ok(/n'avait pas assez/.test(eco.cappedLine(5000, 1100)) && eco.cappedLine(5000, 1100).includes(eco.money(1100, false)) && eco.cappedLine(5000, 1100).includes(eco.money(5000, false)), 'ligne de gain plafonné');
cash.setBank(1000);
ok(eco.maxWin() === 100 && eco.winShare() === 0.1, 'une partie gagne au plus 10 % de la banque');
cash.setBank(1_000_000);

ok(eco.commandPayload().name === 'roy' && eco.UNIT === 'ROY' && T(tabs(eco, A)).includes(' ROY') && !/CUM|jetons/.test(T(tabs(eco, A)) + JSON.stringify(eco.commandPayload())), 'monnaie affichée en ROY, commande /roy, plus de $CUM');
ok(eco.money(1250) === `**${(1250).toLocaleString('fr-FR')}** ROY` && eco.money(5, false) === '5 ROY' && eco.coin() === '🪙', 'montant et pièce (repli 🪙 sans emoji publié)');
require('../src/app_emojis').set([{ id: '123456789012345678', name: 'roy' }]);
ok(eco.coin() === '<:roy:123456789012345678>' && fs.existsSync(path.join(__dirname, '..', 'assets', 'cards', 'roy.png')), 'pièce en emoji d\'application');
require('../src/app_emojis').set([]);

// Gains en parlant : 10 ROY, une fois par minute, 200 par jour (jour de Paris).
const TK = '333333333333333333';
const T0 = Date.parse('2026-12-22T10:00:00Z');
eco.resetTalkForTests();
ok(eco.talk(TK, T0) === 10 && eco.balance(TK) === 1010, 'message : +10 ROY');
ok(eco.talk(TK, T0 + 30_000) === 0 && eco.balance(TK) === 1010, 'moins d\'une minute après : rien');
let got = 0;
for (let i = 1; i <= 30; i++) got += eco.talk(TK, T0 + i * 60_000);
ok(got === 190 && eco.balance(TK) === 1200, 'plafond de 200 ROY par jour en parlant');
ok(T(tabs(eco, TK, null, T0 + 3_600_000)).includes('**En parlant** · 200 / 200 ROY aujourd'), 'solde : gains du jour en parlant affichés');
ok(eco.talk(TK, Date.parse('2026-12-23T10:00:00Z')) === 10, 'le plafond repart le lendemain');

// Récompenses : payées par la banque, réduites en proportion quand elle est sous RICH_BANK, et comptées dans son relevé.
{
  const RW = '343434343434343434'; const t = Date.parse('2026-12-26T10:00:00Z');
  cash.setBank(eco.RICH_BANK / 2);
  ok(eco.dailyOffer(RW, t) === 250, 'banque à moitié : la page annonce un quotidien de moitié');
  const half = eco.claimDaily(RW, t);
  ok(half.amount === 250 && half.full === 500 && eco.bank() === eco.RICH_BANK / 2 - 250 && /la banque est basse/.test(T(eco.dailyMessage(half, t))) && eco.dailyOffer(RW, t) === null, 'quotidien de moitié, et le message dit pourquoi');
  ok(eco.reward(RW, 100, 'Victoire') === 49 && eco.balance(RW) === 1299, 'autre récompense : réduite aussi');
  cash.setBank(100);
  ok(eco.reward(RW, 100, 'Victoire') === 0 && eco.balance(RW) === 1299, 'banque presque vide : plus de récompense');
  cash.setBank(1_000_000);
  ok(eco.reward(RW, 100, 'Victoire') === 100 && eco.load().bankDay.gifts > 0 && /Dont récompenses/.test(T(eco.bankMessage())), 'récompense pleine quand la banque va bien, comptée dans son relevé');
}

// Transfert (braquage, don) : refusé au-delà du solde.
const TA = '444444444444444444'; const TB = '555555555555555555';
ok((await eco.transfer(TA, TB, 300, 'Braquage')).ok && eco.balance(TA) === 700 && eco.balance(TB) === 1300, 'transfert');
ok((await eco.transfer(TA, TB, 5000, 'Braquage')).reason === 'funds' && eco.balance(TA) === 700 && eco.balance(TB) === 1300, 'transfert refusé au-delà du solde');

// Dons (/roy donner)
const GA = '666666666666666666'; const GB = '777777777777777777';
ok((await eco.give(GA, GA, 10)).reason === 'self', 'don à soi-même refusé');
ok((await eco.give(GA, GB, 0)).reason === 'amount' && (await eco.give(GA, GB, 1.5)).reason === 'amount', 'montant invalide refusé');
const tooMuch = await eco.give(GA, GB, 5000);
ok(tooMuch.reason === 'funds' && tooMuch.balance === 1000 && eco.balance(GB) === 1000, 'don au-delà du solde refusé, rien ne bouge');
const gift = await eco.give(GA, GB, 250);
ok(gift.ok && gift.amount === 250 && gift.from === 750 && gift.to === 1250, 'don de 250');
const gm = eco.giveMessage(GA, GB, gift);
ok(gm.content === `<@${GB}>` && gm.allowed_mentions.users.join() === GB && gm.allowed_mentions.parse.length === 0 && /donne/.test(gm.embeds[0].description), 'message de don : seul celui qui reçoit est notifié');

// Série de quotidiens : +50 par jour de suite, jusqu'à +250 en plus ; un jour raté et elle repart à 1.
const SR = '121212121212121212';
const day = (n) => Date.parse('2026-12-01T10:00:00Z') + n * 86_400_000;
const amounts = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => eco.claimDaily(SR, day(n)).amount);
ok(amounts.join() === '500,550,600,650,700,750,750,750', 'série : +50 par jour, plafonnée à +250');
ok(T(tabs(eco, SR, null, day(7))).includes('**Série** · 8 jours · prochain +250') && T(eco.dailyMessage(eco.claimDaily(SR, day(8)), day(8))).includes('bonus maximum'), 'série affichée dans le solde et le quotidien');
const broken = eco.claimDaily(SR, day(10));
ok(broken.streak === 1 && broken.amount === 500 && txt(tabs(eco, SR, null, day(12))).includes('**Série** · aucune'), 'un jour raté : la série repart à 1');
const dst = eco.claimDaily(SR, Date.parse('2027-03-28T09:00:00Z'));
ok(dst.ok && eco.claimDaily(SR, Date.parse('2027-03-29T09:00:00Z')).streak === 2, 'série : jours de Paris, même au changement d\'heure');

// Joker de série : 1 000, un seul à la fois, sauve la série une fois quand on rate un seul jour ; l'argent va à la banque.
const JK = '181818181818181818';
cash.credit(JK, -1);
ok(eco.buyJoker(JK).reason === 'funds' && eco.buyJoker(JK).need === 1000 && eco.balance(JK) === 999, 'joker trop cher : refusé, rien de débité');
cash.credit(JK, 2001);
[0, 1, 2].forEach((n) => eco.claimDaily(JK, day(n)));
const bj = eco.bank();
const jb = eco.buyJoker(JK, day(2));
ok(jb.ok && jb.streak === 3 && eco.balance(JK) === 2000 + 500 + 550 + 600 && eco.bank() === bj + 1000 && eco.buyJoker(JK, day(2)).reason === 'owned', 'joker acheté : à la banque, un seul à la fois');
ok(txt(tabs(eco, JK, null, day(3))).includes('🃏 **Joker** · prêt') && T(tabs(eco, JK, null, day(4))).includes('**Série** · 3 jours') && eco.shopMessage(JK).embeds[0].fields[5].value.startsWith('` à toi` ✅ Prêt à servir'), 'joker affiché ; la série tient encore le lendemain du jour raté');
const saved = eco.claimDaily(JK, day(4));
ok(saved.joker && saved.streak === 4 && saved.amount === 650 && !eco.load().players[JK].joker && /Joker utilisé/.test(T(eco.dailyMessage(saved, day(4)))), 'un jour raté avec un joker : la série continue, le joker est utilisé');
eco.buyJoker(JK, day(4));
const lost = eco.claimDaily(JK, day(7));
ok(lost.streak === 1 && !lost.joker && eco.load().players[JK].joker, 'deux jours ratés : la série repart à 1, le joker reste');
ok(/Joker de série acheté/.test(T(eco.jokerMessage(JK, jb))) && eco.jokerMessage(JK, jb).allowed_mentions.parse.length === 0, 'message du joker : public, sans ping');

// Prêt de la banque : à sec et quotidien déjà pris ; 300 prêtés, 330 repris sur le quotidien suivant, un seul à la fois.
const PR = '212121212121212121'; const DBL = '424242424242424242';
const poor = (n) => cash.credit(PR, n - eco.balance(PR));
cash.setBank(200_000);
ok(eco.borrow(PR, day(0)).reason === 'rich' && eco.bank() === 200_000, 'prêt : refusé avec 100 ou plus');
poor(40);
ok(eco.borrow(PR, day(0)).reason === 'daily' && eco.balance(PR) === 40, 'prêt : le quotidien d\'abord');
eco.claimDaily(PR, day(0)); poor(100);
ok(eco.borrow(PR, day(0)).reason === 'rich', 'prêt : 100 pile, refusé');
poor(40);
cash.setBank(299);
ok(eco.borrow(PR, day(0)).reason === 'bank' && eco.balance(PR) === 40 && eco.bank() === 299, 'prêt : banque à court, refusé, rien ne bouge');
cash.setBank(200_000);
ok(txt(tabs(eco, PR, null, day(0))).includes('🏦 **Prêt** · 300 ROY possibles, `/roy pret`'), 'solde : prêt proposé à qui est à sec');
const lb = (m) => buttons(m).map((b) => b.custom_id).filter((id) => id && !/^cum:(courbe:|boutique$|vue:|solde:)/.test(id)).join(); // onglets, « Courbe » et « Boutique » mis à part
ok(lb(tabs(eco, PR, null, day(0))) === `cum:pret:solde:${PR}` && eco.LOAN_BUTTON_RE.exec(`cum:pret:jeu:${PR}`)[2] === PR && eco.LOAN_BUTTON_RE.test('cum:pret') && eco.loanRow(PR, null, day(0))[0].components[0].label === 'Emprunter 300', 'solde : bouton « Emprunter » à sec');
ok(/La banque te prête 300/.test(eco.brokeText(PR, day(0))) && /`\/roy quotidien` t'en donne 500/.test(eco.brokeText(PR, day(1))) && !eco.loanButtons(PR, null, day(1)).length, 'fin de partie à sec : prêt, ou quotidien s\'il est prêt');
cash.setBank(299);
ok(!eco.loanButtons(PR, null, day(0)).length && /Prochain quotidien <t:\d+:R>/.test(eco.brokeText(PR, day(0))), 'banque à court : pas de bouton, heure du prochain quotidien');
cash.setBank(200_000);
const loan = eco.borrow(PR, day(0));
ok(loan.ok && loan.balance === 340 && eco.balance(PR) === 340 && eco.bank() === 199_700 && eco.summary(PR, day(0)).loan === 330, 'prêt : 300 versés par la banque');
ok(txt(tabs(eco, PR, null, day(0))).includes('🏦 **Prêt** · 330 ROY repris au quotidien') && eco.loanMessage(PR, loan, day(0)).allowed_mentions.parse.length === 0, 'prêt affiché dans le solde ; annonce sans ping');
poor(0);
ok(eco.borrow(PR, day(0)).reason === 'owed' && eco.bank() === 199_700, 'prêt : un seul à la fois');
ok(!lb(tabs(eco, PR, null, day(0))) && /Prochain quotidien/.test(eco.brokeText(PR, day(0))) && eco.brokeText(DBL, day(0)) === '', 'prêt en cours : plus de bouton ; rien à dire à qui n\'est pas à sec');
const repay = eco.claimDaily(PR, day(1));
ok(repay.amount === 550 && repay.repaid === 330 && repay.balance === 220 && eco.balance(PR) === 220 && eco.bank() === 199_700 - 220 && !eco.summary(PR, day(1)).loan, 'prêt repris sur le quotidien suivant, banque remboursée');
ok(/Prêt remboursé : \*\*-330\*\*/.test(T(eco.dailyMessage(repay, day(1)))) && !eco.load().bankDay.net[PR], 'remboursement affiché ; un prêt n\'est ni un gain ni une perte au relevé');
poor(0);
ok(eco.borrow(PR, day(1)).ok && txt(tabs(eco, PR, null, day(2))).includes('330 ROY repris') && txt(tabs(eco, PR, null, day(4))).includes('390 ROY repris'), 'prêt : +30 par jour de retard, affiché dans le solde');
const lateB = eco.balance(PR);
const lateR = eco.claimDaily(PR, day(4));
ok(lateR.repaid === 390 && lateR.late === 60 && eco.balance(PR) === lateB + 500 - 390 && /dont 60 ROY de retard/.test(T(eco.dailyMessage(lateR, day(4)))) && eco.claimDaily(PR, day(5)).repaid === 0, 'prêt repris avec la pénalité de retard, une seule fois');
poor(0);
ok(eco.borrow(PR, day(5)).ok && eco.claimDaily(PR, day(40)).repaid === eco.LOAN_MAX_DUE && eco.LOAN_MAX_DUE < eco.DAILY, 'pénalité plafonnée : le quotidien couvre toujours la dette');
// Banque basse : le quotidien réduit ne couvre pas toute la dette, le reste attend le suivant.
poor(0); eco.borrow(PR, day(40)); cash.setBank(eco.RICH_BANK / 2);
const partB = eco.balance(PR); const part = eco.claimDaily(PR, day(41));
ok(part.repaid === part.amount && part.amount < 330 && eco.balance(PR) === partB && eco.summary(PR, day(41)).loan === 330 - part.repaid && eco.bank() === eco.RICH_BANK / 2, 'prêt : remboursé en deux fois si le quotidien est réduit');
cash.setBank(200_000);

// Bouton du quotidien : sous le solde quand il est prêt, retiré une fois pris.
const DB = '232323232323232323';
const bid = (m) => lb(m).split(',')[0] || null;
ok(bid(tabs(eco, DB, null, day(0))) === `cum:quotidien:${DB}` && eco.BUTTON_RE.exec(`cum:quotidien:${DB}`)[1] === DB && eco.BUTTON_RE.test('cum:quotidien'), 'solde : bouton du quotidien quand il est prêt');
const dc = eco.claimDaily(DB, day(0));
const after = tabs(eco, DB, null, day(0), dc);
ok(bid(after) === null && txt(after).includes('-# 🎁 +500 ROY de quotidien\n') && eco.dailyMessage(dc, day(0), DB).embeds[0].description.startsWith(`<@${DB}> · **+500** ROY`), 'quotidien pris : plus de bouton, gain rappelé sous le solde, membre nommé hors de son solde');

// Caution : un autre membre, libre, paie la banque et le prisonnier sort.
{
  const [P1, P2, P3] = ['711111111111111111', '722222222222222222', '733333333333333333'];
  const t = Date.now(); const H = 3_600_000; const b0 = eco.bank();
  eco.jail(P2, t + 2 * H); eco.jail(P3, t + 30 * 60_000);
  ok(eco.bail(P2, P2, t).reason === 'self' && eco.bail(P3, P2, t).reason === 'jail' && eco.bail(P2, P1, t).reason === 'free', 'caution : ni pour soi, ni depuis sa cellule, ni pour quelqu\'un de libre');
  ok(/caution 300/.test(T(tabs(eco, P2, null, t))) && /caution 150/.test(T(tabs(eco, P3, null, t))), 'caution affichée dans le solde : 150 par heure entamée');
  cash.credit(P1, -800);
  ok(eco.bail(P1, P2, t).reason === 'funds' && eco.jailedUntil(P2, t), 'caution trop chère : refusée');
  cash.credit(P1, 800);
  const paid = eco.bail(P1, P2, t);
  ok(paid.ok && paid.price === 300 && eco.balance(P1) === 700 && eco.bank() === b0 + 300 && !eco.jailedUntil(P2, t), 'caution payée : à la banque, sortie immédiate');
  const bm = eco.bailMessage(P1, P2, paid);
  ok(bm.allowed_mentions.users.join() === P2 && bm.allowed_mentions.parse.length === 0 && /sort <@722/.test(T(bm)), 'caution : seule la personne libérée est notifiée');
}

// Boutique de titres : l'argent va à la banque, on porte un titre acheté, ou aucun.
const TT = '131313131313131313';
cash.setBank(0);
ok(eco.chooseTitle(TT, 'baron').reason === 'funds' && eco.balance(TT) === 1000, 'titre trop cher : refusé, rien de débité');
const bought = eco.chooseTitle(TT, 'fauche');
ok(bought.ok && bought.action === 'buy' && eco.balance(TT) === 500 && eco.bank() === 500, 'titre acheté : l\'argent va à la banque');
ok(T(tabs(eco, TT)).includes('Fauché professionnel') && T(eco.leaderboardMessage(undefined, TT)).includes('Fauché professionnel') && eco.shopMessage(TT).embeds[0].fields[2].value.includes('` à toi` 👑 Fauché professionnel') && eco.shopMessage(TT).embeds[0].fields[2].value.includes('`25 000` ROY 🪙 Légende du Royaume'), 'titre affiché dans le solde, le classement et la boutique');
ok(eco.chooseTitle(TT, eco.NO_TITLE).action === 'none' && !T(tabs(eco, TT)).includes('Fauché') && eco.chooseTitle(TT, 'fauche').action === 'wear' && eco.balance(TT) === 500, 'on retire son titre, on le remet sans le repayer');
ok(eco.chooseTitle(TT, 'nimporte').reason === 'unknown' && eco.commandPayload().options.find((o) => o.name === 'titre').options[0].choices.length === eco.TITLES.length + eco.EARNED.length + 2, 'titre inconnu refusé ; tous les titres dans la commande, avec le titre personnalisé');

// Couronnes : la marron pour tous, les suivantes de plus en plus chères, payées à la banque et affichées à côté du nom.
const CR = '181818181818181818';
ok(eco.crownsOf(CR) === 1 && eco.buyCrown(CR).reason === 'funds' && eco.buyCrown(CR).need === 8_000, 'la marron offerte ; la verte trop chère : refusée, rien de débité');
cash.credit(CR, 24_000 - eco.balance(CR));
ok(T(tabs(eco, CR)).includes('Couronne marron') && T(tabs(eco, CR)).includes('· `/roy couronne`'), 'le solde dit sa couronne et comment l\'améliorer');
const bankWas = eco.bank(); const one = eco.buyCrown(CR); const two = eco.buyCrown(CR);
ok(one.level === 2 && two.level === 3 && two.price === 11_000 && eco.balance(CR) === 5000 && eco.bank() === bankWas + 19_000 && eco.buyCrown(CR).need === 15_000, 'deux rangs payés à la banque, le suivant plus cher');
ok(T(tabs(eco, CR)).includes('👑3 **Couronne bleue**') && T(eco.leaderboardMessage(undefined, CR)).includes('👑3') && eco.shopMessage(CR).embeds[0].fields[0].value.includes('Couronne indigo') && eco.shopMessage(CR).embeds[0].fields[0].value.includes(`<@${CR}> 👑3`) && /couronne bleue/.test(T(eco.crownMessage(CR, two))) && eco.crownMessage(CR, two).allowed_mentions.parse.length === 0, 'couronne dans le solde, le classement, la boutique et l\'annonce, sans ping');
cash.credit(CR, 1_000_000);
for (let i = 3; i < eco.CROWNS.length; i++) eco.buyCrown(CR);
ok(eco.perksText(1) === 'aucun avantage' && eco.perks(10).daily === 225 && eco.perks(10).cashback === 0.27 && eco.perks(4).jokers === 2 && eco.perks(6).bail === 0.5, 'avantages : ils grandissent avec le rang');
ok(eco.shopMessage(CR).embeds[0].fields.every((f) => f.value.length <= 1024) && eco.shopView(CR).titles.find((t) => t.key === 'couronne').owned, 'dernier rang : titre exclusif accordé, champs dans la limite de Discord');
{
  const PK = '888888888888888801'; cash.credit(PK, 100_000);
  for (let i = 0; i < 4; i++) eco.buyCrown(PK); // rang 5 : quotidien +100, cashback 12 %
  const at = Date.parse('2027-02-01T10:00:00Z'); const before = eco.balance(PK);
  eco.recordCasino(PK, 'mines', 10_000, 0);
  ok(Math.abs(eco.load().players[PK].cashback - 36) < 1e-9, 'cashback : 12 % de ce que la banque gagne en moyenne sur la mise, pas de la perte');
  const got = eco.claimDaily(PK, at);
  ok(got.crown === 100 && got.cashback === 36 && eco.balance(PK) === before + got.amount + 36 && !(eco.load().players[PK].cashback >= 1), 'quotidien : part de la couronne en plus, cashback versé une fois');
  ok(eco.buyJoker(PK).ok && eco.buyJoker(PK).ok && eco.buyJoker(PK).reason === 'owned', 'rang 4 et plus : deux jokers en réserve');
}
ok(eco.CROWNS.length === 10 && eco.crownsOf(CR) === 10 && eco.buyCrown(CR).reason === 'max' && eco.shopMessage(CR).embeds[0].fields[0].value.includes('la dernière'), 'dix rangs, pas un de plus');

// Couronne après chaque mention d'un message de jeu : jamais en double, pas sur le bot, rien sans emojis publiés.
const appEmojis = require('../src/app_emojis');
const said = { content: '<@1> vs <@2>', embeds: [{ description: '<@1> · <:crown_1:9>', fields: [{ name: 'n', value: '<@1>' }] }] };
ok(eco.crowned(said).content === said.content, 'emojis pas publiés : message inchangé');
appEmojis.set([{ id: '9', name: 'crown_1' }]);
const worn = eco.crowned(said, '2');
ok(worn.content === '<@1> <:crown_1:9> vs <@2>' && worn.embeds[0].description === said.embeds[0].description && worn.embeds[0].fields[0].value === '<@1> <:crown_1:9>', 'couronne après les mentions, sans doublon ni sur le bot');
appEmojis.set([]);

// Titre personnalisé : 50 000 (le plus cher), son texte nettoyé et unique, changé gratuitement ensuite.
const CT = '191919191919191919';
ok(eco.chooseTitle(CT, 'perso', 'Le roi des rats').reason === 'funds' && eco.chooseTitle(CT, 'perso').reason === 'needtext' && eco.balance(CT) === 1000, 'titre personnalisé : trop cher ou sans texte, rien de débité');
ok(eco.CUSTOM_TITLE.price > Math.max(...eco.TITLES.map((t) => t.price)), 'le titre personnalisé est le plus cher');
cash.credit(CT, 55_000);
const bank0 = eco.bank();
ok(eco.chooseTitle(CT, 'perso', '**x**').reason === 'text' && eco.balance(CT) === 56_000, 'titre personnalisé : texte trop court une fois nettoyé, refusé');
const cbuy = eco.chooseTitle(CT, 'perso', '  Le **roi** <@123> des @everyone rats https://x.y discord.gg/abc ');
ok(cbuy.ok && cbuy.action === 'buy' && cbuy.title.label === 'Le roi 123 des everyone rats' && eco.balance(CT) === 6000 && eco.bank() === bank0 + 50_000, 'titre personnalisé acheté : texte nettoyé (mentions, liens, mise en forme), argent à la banque');
ok(T(tabs(eco, CT)).includes('*Le roi 123 des everyone rats*') && eco.shopMessage(CT).embeds[0].fields[4].value.startsWith('` à toi` 👑 *Le roi 123') && /achète le titre personnalisé/.test(T(eco.titleMessage(CT, cbuy))), 'titre personnalisé affiché dans le solde, la boutique et l\'annonce');
const ren = eco.chooseTitle(CT, 'perso', 'Cochon 🐷 en chef');
ok(ren.action === 'rename' && ren.title.label === 'Cochon 🐷 en chef' && eco.balance(CT) === 6000 && /change son titre personnalisé/.test(T(eco.titleMessage(CT, ren))), 'texte changé gratuitement');
eco.chooseTitle(CT, eco.NO_TITLE);
ok(eco.chooseTitle(CT, 'perso').action === 'wear' && T(tabs(eco, CT)).includes('Cochon 🐷 en chef') && [...eco.cleanTitle('🐷'.repeat(40))].length === eco.CUSTOM_MAX, 'on le remet sans texte ni paiement ; 30 caractères sans couper d\'emoji');
const C2 = '202020202020202020';
cash.credit(C2, 50_000);
ok(eco.chooseTitle(C2, 'perso', 'COCHON 🐷 en chèf !').reason === 'taken' && eco.chooseTitle(C2, 'perso', 'roi du casino').reason === 'taken' && eco.balance(C2) === 51_000, 'titre personnalisé unique : déjà pris (même sans le porter) ou titre de la boutique, refusé sans débit');
ok(eco.chooseTitle(CT, 'perso', 'COCHON 🐷 EN CHEF').ok && eco.chooseTitle(C2, 'perso', 'Cochon en chef').ok && eco.balance(C2) === 1000, 'son propre texte se reprend ; un texte différent passe');

// Commission de la banque sur les mises de duel gagnées.
cash.setBank(0);
cash.credit(TT, 300); eco.hold(TT, 'd1', 300, 'duel'); eco.hold(CT, 'd2', 300, 'duel');
const pot = eco.payPot(TT, ['d1', 'd2']);
ok(pot.paid === 570 && pot.fee === 30 && eco.balance(TT) === 1070 && eco.bank() === 30 && !eco.load().pending.d1, 'mise de duel : 5 % pour la banque');

// Relevé du jour de la banque : encaissé, payé, plus gros perdant et gagnant, derniers braquages.
const NOWB = Date.now();
const L1 = '141414141414141414'; const W1 = '151515151515151515';
cash.setBank(10_000);
eco.hold(L1, 'r1', 400, 'mines'); eco.settle(L1, 'r1', 0, 'mines');
eco.hold(W1, 'r2', 100, 'mines'); eco.settle(W1, 'r2', 300, 'mines');
eco.noteTeamHeist(W1, 3, true, 50, NOWB); eco.noteTeamHeist(L1, 2, false, 20, NOWB);
const bm = T(eco.bankMessage(NOWB));
ok(/Plus gros perdant du jour : <@141414141414141414> \(-400 ROY\)/.test(bm) && /Plus gros gagnant du jour : <@\d+> \(\+[\d\s\u202f]+ ROY\)/.test(bm) && eco.load().bankDay.net[W1] === -200 && /🔫 <@151515151515151515> et 2 complices \*\*\+50\*\* ROY/.test(bm) && /🚨 <@141414141414141414> et 1 complice \*\*-20\*\* ROY/.test(bm), 'relevé de la banque : perdant, gagnant et braquages du jour');
ok(/Encaissé \*\*\+/.test(bm) && /Payé \*\*-/.test(bm) && eco.load().heists.length === 2, 'relevé : encaissé et payé ; braquages gardés');

// Rapport de minuit : le bilan de la veille, une seule fois, rien si la veille n'a rien bougé.
const TOMORROW = NOWB + 86_400_000;
ok(eco.takeBankReport(NOWB) === null, 'rapport : rien tant que la journée n\'est pas finie');
eco.hold(L1, 'r3', 200, 'duel'); eco.payPot(L1, ['r3'], TOMORROW);
const rep = eco.takeBankReport(TOMORROW);
const rt = T(rep);
ok(rep && /Rapport de la banque/.test(rep.embeds[0].title) && /Plus gros perdant du jour : <@141414141414141414> \(-400 ROY\)/.test(rt) && /1 réussi, 1 raté/.test(rt) && /Dans le coffre/.test(rt) && bid(rep) === 'cum:quotidien' && rep.allowed_mentions.parse.length === 0, 'rapport de la veille : bilan, braquages, coffre, sans ping');
ok(eco.takeBankReport(TOMORROW + 60_000) === null && eco.load().bankReported === eco.load().bankPrev.day, 'rapport : une seule fois');
ok(eco.takeBankReport(TOMORROW + 2 * 86_400_000) === null, 'rapport : rien si la veille n\'a rien bougé');
// Alerte : trois jours de baisse de suite, relevés au rapport de minuit.
const falls = [];
for (let d = 4; d <= 8; d++) { cash.credit(L1, 1000); eco.hold(L1, `f${d}`, 1000, 'duel'); eco.payPot(L1, [`f${d}`], NOWB + (d - 1) * 86_400_000); cash.setBank(500_000 - d * 1000); falls.push(T(eco.takeBankReport(NOWB + d * 86_400_000))); }
ok(!falls[0].includes('baisse depuis') && falls[4].includes('La banque baisse depuis 3 jours'), 'rapport : alerte après trois jours de baisse');

// Classement casino : meilleurs bilans, gros gains, multiplicateurs, pertes ; membres partis exclus ; par jeu.
const CA = '161616161616161616'; const CB = '171717171717171717';
eco.recordCasino(CA, 'crash', 100, 4400, 44);
eco.recordCasino(CB, 'pont', 100, 0, 1.94);
const cb = eco.casinoBoardMessage();
const cbt = T(cb);
ok(cb.embeds[0].fields.length === 4 && /<@161616161616161616> \*\*\+4/.test(cbt) && /×44/.test(cbt) && /Plus grosses pertes/.test(cbt) && cbt.includes('<@171717171717171717> **-100**'), 'classement casino : bilans, gains, multiplicateurs, pertes');
require('../src/on_server').set((id) => id !== CA);
ok(!T(eco.casinoBoardMessage()).includes(CA), 'classement casino : sans les membres partis');
require('../src/on_server').set(null);
ok(!T(eco.casinoBoardMessage('pont')).includes(CA) && /Pont de verre/.test(eco.casinoBoardMessage('pont').embeds[0].title), 'classement casino d\'un seul jeu');

// Gros gains du site : annoncés à partir de 5 000, ou de ×10 avec une vraie mise ; un message par membre et par 10 min, sauf plus gros.
const wins = []; eco.onBigWin((w) => wins.push(w), () => 'casino');
const G1 = '181818181818181818'; const G2 = '191919191919191919';
eco.recordCasino(G1, 'crash', 1000, 5999, 6, 'web'); // +4 999 à ×6
eco.recordCasino(G1, 'crash', 50, 1000, 20, 'web'); // ×20 sur une petite mise
eco.recordCasino(G1, 'blackjack', 10_000, 25_000, null, 'casino'); // gros, mais joué dans le salon du casino
ok(wins.length === 0, 'gros gains : sous le seuil ou joués dans le salon du casino, rien');
eco.recordCasino(G1, 'crash', 100, 1000, 10, 'web'); eco.recordCasino(G1, 'mines', 1000, 6000, 6, 'web'); eco.recordCasino(G1, 'mines', 1000, 6000, 6, 'web'); eco.recordCasino(G2, 'blackjack', 5000, 10_000, null, 'web');
ok(wins.map((w) => `${w.id === G1 ? 1 : 2}:${w.net}`).join() === '1:900,1:5000,2:5000', 'gros gains : ×10 et 5 000 annoncés, pas de répétition');
eco.recordCasino('202020202020202020', 'mines', 1000, 9000, 9, 'ailleurs');
ok(wins.length === 4 && /Gros gain au casino/.test(T(eco.bigWinMessage(wins.pop()))), 'gros gains : joués sur Discord hors du salon du casino, annoncés');
ok(eco.atCap(17_500, 17_538) && eco.atCap(100, 100) && !eco.atCap(17_000, 17_538) && !eco.atCap(0, 250_000), 'plafond : encaissé d\'office sous 1 % restant');
process.env.SITE = 'on';
const bw = eco.bigWinMessage(wins[0]);
ok(bw.allowed_mentions.parse.length === 0 && !bw.allowed_mentions.users && /\+900/.test(T(bw)) && /×10/.test(T(bw)) && bw.components[0].components[0].url.endsWith('/casino?jeu=crash'), 'gros gains : message sans ping, lien vers le jeu');
ok(buttons(tabs(eco, G2)).some((b) => b.style === 5 && b.url.endsWith('/casino')) && require('../src/puissance4').gameMessage(require('../src/puissance4').startAI({ channelId: 'c', userId: G2 }).game).components[1].components.at(-1).url.endsWith('jeu=puissance4'), 'bouton « Jouer sur le site » sous le solde et dans les parties');
delete process.env.SITE;
ok(eco.siteRow('crash').length === 0, 'site coupé : pas de bouton');
eco.onBigWin(null);

// Blackjack : l'as de pique du bot dans les messages (le ♠️ de Discord est presque noir), ♠️ dans les choix de la commande.
require('../src/app_emojis').set([{ id: '123456789012345679', name: 'c_a_s' }]);
ok(T(tabs(eco, CS)).includes('<:c_a_s:123456789012345679> Blackjack') && eco.casinoBoardMessage('blackjack').embeds[0].title.endsWith('<:c_a_s:123456789012345679> Blackjack') && JSON.stringify(eco.commandPayload()).includes('♠️ Blackjack'), 'blackjack : as de pique du bot dans les messages');
require('../src/app_emojis').set([]);

// La pièce ROY après chaque montant, une fois publiée.
{
  const emojis = require('../src/app_emojis');
  const say = (content) => eco.coins({ content }).content;
  ok(say('12\u202f977 ROY') === '12\u202f977 ROY', 'pièce pas publiée : rien ne change');
  emojis.set([{ name: 'roy', id: '123456789012345678' }]);
  const c = '<:roy:123456789012345678>';
  ok(say('# 12\u202f977 ROY') === `# 12\u202f977\u00a0ROY\u00a0${c}` && say('perd **+1\u202f000** ROY') === `perd **+1\u202f000**\u00a0ROY\u00a0${c}` && say('`+300` ROY') === `\`+300\`\u00a0ROY\u00a0${c}` && say(`# 500\u00a0ROY\u00a0${c}`) === `# 500\u00a0ROY\u00a0${c}` && say('🪙 Mise **100** → 200 ROY') === `${c} Mise **100** → 200\u00a0ROY\u00a0${c}` && say('les ROY') === 'les ROY', 'la pièce après chaque montant et son « ROY », jamais en double');
  emojis.set([]);
}

// Casino ouvert à tous : hors de la maison, aucun ROY gratuit (quotidien, prêt, récompense, joker), mais on joue et on paie.
{
  const onServer = require('../src/on_server');
  const OUT = '272727272727272727';
  onServer.setHome((id) => id !== OUT);
  cash.credit(OUT, 50 - eco.balance(OUT));
  const first = eco.claimDaily(OUT);
  ok(first.ok && first.away && first.amount === 500 && T(eco.dailyMessage(first)).includes('ROY Community') && eco.balance(OUT) === 550, 'inconnu : le premier quotidien est offert, avec l\'invitation pour la suite');
  cash.credit(OUT, 50 - eco.balance(OUT));
  const bank = eco.bank();
  ok(eco.claimDaily(OUT, Date.now() + 86_400_000).reason === 'away' && eco.claimDaily(OUT).reason === 'away' && eco.borrow(OUT).reason === 'away' && eco.reward(OUT, 100, 'Victoire') === 0 && eco.buyJoker(OUT).reason === 'away' && eco.dailyOffer(OUT) === null && eco.balance(OUT) === 50 && eco.bank() === bank, 'inconnu : ni quotidien, ni prêt, ni récompense, ni joker ; la banque ne bouge pas');
  const view = tabs(eco, OUT);
  ok(txt(view).includes('ROY Community') && buttons(view).some((b) => b.style === 5 && b.url === eco.INVITE) && eco.moneyWhy(eco.claimDaily(OUT)).includes(`(<${eco.INVITE}>)`), 'quotidien d\'un inconnu : on l\'envoie sur ROY Community');
  ok(txt(view).includes('à prendre sur ROY Community') && !/roy quotidien|En parlant|\*\*Prêt\*\*/.test(txt(view)) && !buttons(view).some((b) => /^cum:(quotidien|pret)/.test(b.custom_id || '')), 'inconnu : le solde le dit, sans bouton de quotidien ni de prêt');
  ok(eco.brokeText(OUT).includes(eco.INVITE) && eco.shopMessage(OUT).embeds[0].description.includes(eco.INVITE), 'inconnu : ni quotidien ni prêt proposés, la boutique prévient');
  ok(eco.hold(OUT, 'x', 50, 'mines').ok && eco.balance(OUT) === 0, 'inconnu : il mise ses ROY');
  onServer.setHome(null);
}

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('economy: ok');
})().catch((err) => { console.error(err); process.exit(1); });
