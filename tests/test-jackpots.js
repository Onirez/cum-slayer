'use strict';
// Jackpots du casino (src/jackpots.js, src/economy.js) : le tirage, ce qu'ils coûtent à la banque, le maximum jamais dépassé, les jeux
// concernés, le paiement sans rien créer, les messages. Le paiement par l'API des ROY est dans tests/test-roy.js.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jackpots-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const { txt, tabs } = require('./v2-view');
const eco = require('../src/economy');
const jackpots = require('../src/jackpots');
const mines = require('../src/mines');
const pont = require('../src/pont');
const { WEB } = require('../src/game_table');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const T = (m) => `${m.content}\n${m.flags ? txt(m) : JSON.stringify(m.embeds)}`.replace(/[\u202f\u00a0]/g, ' ');
// ---- règle ----
const never = () => Infinity;
let cash = eco.useLocal({ bank: 1_000_000, luck: never });
ok(jackpots.amount(0) === 0 && jackpots.amount(20_000) === 200 && jackpots.ODDS === 5_000_000, 'il part de 0 et reçoit 1 % des mises');
const asked = [];
jackpots.setDraw((n) => { asked.push(n); return 99; });
ok(jackpots.falls(100) && !jackpots.falls(99) && asked.join() === '5000000,5000000', 'chance : la mise sur 5 000 000, quel que soit le montant en jeu');
jackpots.setDraw(never);
ok(jackpots.falls(5_000_000) && !jackpots.falls(10_000), 'sinon le hasard seul');
ok(jackpots.carried({ petit: 58_806, mega: 684_633 }) === 481_700 && jackpots.carried({}) === 110_000, 'anciens petit et méga : ce qu\'ils affichaient passe dans le nouveau');

// ---- coût : sur la durée, moins de la moitié de ce que ces jeux laissent à la banque ----
ok(jackpots.GAMES.every((g) => jackpots.RATE * (jackpots.WEIGHT[g] ?? 1) <= (100 - eco.RETURNS[g]) / 100 / 3 + 1e-9), 'à chaque jeu, au plus un tiers de la marge de la banque');
ok(!jackpots.GAMES.some((g) => ['roulette', 'crash', 'poker'].includes(g)), 'ni à la roulette, ni au crash, ni au poker');
ok(jackpots.part('blackjack', 1000) === 200 && jackpots.part('hilo', 1000) === 1000, 'au blackjack, une mise compte cinq fois moins');

// ---- part d'une partie, semaine après semaine ----
ok(['2026-12-27', '2026-12-28', '2027-01-03', '2027-01-04', '2027-01-11', '2027-02-01', '2027-06-01'].map(eco.shareOn).join() === '0.1,0.1,0.1,0.09,0.08,0.05,0.05', 'de 10 % à 5 %, un point par semaine');

// ---- paiement ----
const A = '111111111111111111'; const B = '222222222222222222';
// fed : les mises depuis qu'il est tombé (le montant en jeu en est le centième).
const put = (fed) => { const doc = eco.load(); doc.jackpot = fed; fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify(doc)); };
const start = (over = {}) => { fs.rmSync(process.env.ECONOMY_FILE, { force: true }); mines.resetForTests(); pont.resetForTests(); cash = eco.useLocal({ bank: 100_000, players: { [A]: 5000, [B]: 5000 }, ...over }); };
const total = () => eco.balance(A) + eco.balance(B) + eco.bank() + jackpots.amount(eco.load().jackpot) + Object.values(eco.load().pending).reduce((t, h) => t + h.amount, 0);
const news = []; eco.onJackpot((w) => news.push(w));
const win = () => jackpots.setDraw(() => 0);
start(); put(99_900);
ok(eco.bank() === 100_000 - 999, 'le montant en jeu est mis de côté hors de la banque');
let g = mines.start({ userId: A, channelId: 'c', bet: 100, mines: 3 }).game;
ok(T(mines.gameMessage(g)).includes('-# 🎰 Jackpot : **999** ROY'), 'partie en cours : le montant en jeu');
win(); mines.reveal(g.id, A, [...g.board][0]); jackpots.setDraw(never);
ok(g.result.outcome === 'boom' && g.result.net === -100 && g.result.jackpots[0].amount === 1000, 'une partie perdue peut le faire tomber, mise comprise dans le montant');
ok(eco.balance(A) === 5900 && g.result.balance === 5900 && total() === 110_000 && eco.load().jackpot === 0 && eco.jackpotsNow()[0].amount === 0, 'payé, rien de créé, il repart de 0');
let m = mines.resultMessage(g);
ok(T(m).includes('## 🎰 Jackpot : +1 000 ROY') && /BOUM/.test(m.embeds[0].title) && /^# -100 /m.test(m.embeds[0].description) && T(m).includes('Avec le jackpot **+900** ROY') && m.allowed_mentions.parse.length === 0, 'fin de partie : jackpot en grand, sans ping');
const st = eco.casinoOf(A).mines;
ok(st.games === 1 && st.net === 900 && st.best === 900 && st.wins === 1 && eco.recentGames()[0].payout === 1000 && eco.recentGames()[0].jackpot === true, 'compté dans le bilan et les dernières parties');
ok(news.length === 1 && news[0].id === A && news[0].game === 'mines' && news[0].won[0].amount === 1000, 'annoncé');
m = eco.jackpotNewsMessage(news[0]);
ok(m.embeds[0].title === '🎰 Jackpot' && T(m).includes(`<@${A}> fait tomber le **jackpot** aux mines, avec une mise de 100 ROY !`) && T(m).includes('+1 000') && T(m).includes('repart de 0') && !m.content && m.allowed_mentions.parse.length === 0, 'annonce : qui, où, combien, sans ping');

// Partie à 0, mise rendue, autres jeux : rien ne monte, rien ne tombe.
start(); put(99_900); win();
g = mines.start({ userId: A, channelId: 'c', bet: 0, mines: 3 }).game; mines.reveal(g.id, A, [...g.board][0]);
ok(!g.result.jackpots.length && !T(mines.resultMessage(g)).includes('Jackpot') && eco.load().jackpot === 99_900, 'partie à 0 : pas de jackpot');
g = mines.start({ userId: A, channelId: 'c', bet: 100, mines: 3 }).game; mines.sweep(g.deadline + 1);
ok(g.result.outcome === 'refund' && !g.result.jackpots.length && eco.load().jackpot === 99_900, 'mise rendue : pas de jackpot');
ok(['roulette', 'crash', 'poker'].every((k) => !eco.recordCasino(A, k, 1000, 0).length) && eco.load().jackpot === 99_900, 'roulette, crash et poker : pas concernés');

// Pont et site.
g = pont.start({ userId: A, channelId: WEB, bet: 50 }).game; pont.step(g.id, A, g.solid[0] ? 'R' : 'L'); pont.cashOut(g.id, A);
ok(g.result.outcome === 'cash' && g.result.net === 47 && g.result.jackpots[0].amount === 999 && T(pont.resultMessage(g)).includes('## 🎰 Jackpot : +999 ROY') && news.at(-1).game === 'pont', 'pont : jackpot en plus du gain, sur le site aussi');

// Un par membre et par jour : ensuite sa mise le fait seulement monter.
put(50_000);
ok(!eco.recordCasino(A, 'mines', 100, 0).length && eco.load().jackpot === 50_100 && eco.recordCasino(B, 'mines', 100, 0)[0].amount === 502, 'un jackpot par membre et par jour');

// Cascade, plus haut ou plus bas et blackjack : leurs mises comptent, et le jackpot peut y tomber.
const cascade = require('../src/cascade'); const hilo = require('../src/hilo'); const blackjack = require('../src/blackjack');
jackpots.setDraw(never); start(); put(99_900); win();
g = cascade.start({ userId: A, channelId: 'c', bet: 100 }).game;
ok(g.result.jackpots[0].amount === 1000 && g.result.balance === eco.balance(A) && T(cascade.gameMessage(g)).includes('## 🎰 Jackpot : +1 000 ROY'), 'cascade : jackpot payé et annoncé dans la partie');
jackpots.setDraw(never); cascade.resetForTests(); hilo.resetForTests(); start(); put(0);
g = hilo.start({ userId: A, channelId: 'c', bet: 100 }).game;
ok(T(hilo.gameMessage(g)).includes('Jackpot : **0** ROY'), 'plus haut ou plus bas : le montant en jeu');
blackjack.resetForTests(); start(); put(0);
g = blackjack.start({ userId: A, channelId: 'c', bet: 1000 }).game;
if (g.state === 'playing') blackjack.stand(g.id, A);
for (let i = 1; g.state !== 'done' && i < 60; i++) blackjack.sweep(Date.now() + i * 3_600_000);
ok(eco.load().jackpot === 200, 'blackjack : une mise de 1 000 compte pour 200');
ok(!eco.recordCasino(B, 'roulette', 1000, 0).length && eco.load().jackpot === 200, 'roulette : plus de jackpot');
const dice = require('../src/dice');
jackpots.setDraw(never); dice.resetForTests(); start(); put(99_900); win();
g = dice.start({ userId: A, channelId: 'c', bet: 100, roll: 9999 }).game;
ok(g.result.jackpots[0].amount === 1000 && g.result.balance === eco.balance(A) && T(dice.gameMessage(g)).includes('## 🎰 Jackpot : +1 000 ROY') && !T(dice.rollingMessage(g)).includes('Jackpot'), 'dice : jackpot payé, annoncé une fois le dé posé');

// ---- la banque ----
// Au-delà de la part d'une partie, puisqu'il est mis de côté ; jamais plus de la moitié de la banque, qui doit pouvoir payer les parties.
start({ bank: 5000 }); put(400_000);
ok(eco.jackpotsNow()[0].amount === 2500 && eco.bank() === 2500 && eco.maxWin() === 250, 'il dépasse la part d\'une partie, la banque garde le reste');
start({ bank: 3000 }); put(400_000); win();
ok(eco.recordCasino(A, 'pont', 100, 0)[0].amount === 1500 && eco.load().jackpot === 250_100, 'banque basse : il en paie la moitié au plus, le reste attend');
start({ bank: 0 }); put(400_000);
ok(!eco.jackpotsNow().length && !eco.recordCasino(A, 'pont', 100, 0).length && eco.load().jackpot === 400_000 && eco.jackpotLine(100) === null && /vide/.test(T(eco.jackpotMessage())), 'banque vide : pas de jackpot, il attend');

// ---- /roy jackpot ----
jackpots.setDraw(never); start(); put(550_000);
eco.open();
ok(eco.load().jackpot === 550_000, 'redémarrage : le montant reste');
m = eco.jackpotMessage();
ok(T(m).includes('5 500 ROY') && /gagnée ou perdue/.test(T(m)) && T(m).includes('1 sur 50 000 pour 100 ROY') && T(eco.jackpotMessage('wins')).includes('Personne pour l\'instant') && !T(m).includes('Derniers gagnants') && eco.jackpotMessage('pot', A).tabs[0].components.every((b) => eco.JACKPOT_RE.test(b.custom_id)) && T(m).includes('1 % de chaque mise') && m.allowed_mentions.parse.length === 0, '/roy jackpot : montant, règle et chances');
win(); put(99_900); eco.recordCasino(B, 'hilo', 100, 0); jackpots.setDraw(never);
ok(new RegExp(`<@${B}> \\*\\*\\+1 000\\*\\* ROY · <t:\\d+:R>`).test(T(eco.jackpotMessage('wins'))) && eco.jackpotWins()[0].amount === 1000, 'derniers gagnants');
require('../src/on_server').set((id) => id !== B);
ok(!eco.jackpotWins().length, 'sans les membres partis');
require('../src/on_server').set(null);
put(100_000);
ok(T(tabs(eco, A)).includes('/roy jackpot`\nÀ gagner : **1 000**'), '/roy solde : le montant du moment');

eco.onJackpot(null);
fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('jackpots: ok');
