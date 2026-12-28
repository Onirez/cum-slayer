'use strict';
// Jackpots du casino (src/jackpots.js, src/economy.js) : le tirage, ce qu'ils coûtent à la banque, le maximum jamais dépassé, les jeux
// concernés, le paiement sans rien créer, les messages. Le paiement par l'API des ROY est dans tests/test-roy.js.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jackpots-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const jackpots = require('../src/jackpots');
const mines = require('../src/mines');
const pont = require('../src/pont');
const roulette = require('../src/roulette');
const { mulberry32 } = require('../src/paris_time');
const { WEB } = require('../src/game_table');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const T = (m) => `${m.content}\n${JSON.stringify(m.embeds)}`.replace(/[\u202f\u00a0]/g, ' ');
const [mega, petit] = jackpots.POTS;
const amounts = (fed) => Object.fromEntries(jackpots.now(fed).map((p) => [p.key, p.amount]));

// ---- tirage ----
const never = () => Infinity;
let cash = eco.useLocal({ bank: 1_000_000, luck: never });
ok(amounts({}).mega === 1000 && amounts({}).petit === 100, 'au départ : 1 000 et 100');
let r = jackpots.play({}, 20_000);
ok(r.won.length === 0 && amounts(r.fed).mega === 1100 && amounts(r.fed).petit === 200, '1 % des mises, moitié chacun : 20 000 misés, +100 et +100');
const asked = [];
jackpots.setDraw((n) => { asked.push(n); return Infinity; });
jackpots.play({ mega: 1000, petit: 1000 }, 100);
ok(asked.join() === `${1_800_000 - 1000},${180_000 - 1000}`, 'chance : la mise sur ce qu\'il reste à miser avant le maximum');
jackpots.setDraw(() => 99);
ok(jackpots.play({}, 100).won.length === 2 && jackpots.play({}, 99).won.length === 0, 'une mise de 100 gagne sur 100 tirages, pas un de plus');
jackpots.setDraw((n) => (n > 1_000_000 ? Infinity : 0));
r = jackpots.play({ mega: 40_000, petit: 40_000 }, 200);
ok(r.won.map((w) => `${w.key}:${w.amount}`).join() === 'petit:301' && r.fed.petit === 0 && r.fed.mega === 40_200, 'tombé avec la mise du gagnant dedans : il repart de son point de départ, l\'autre continue');
jackpots.setDraw(never);
r = jackpots.play({ petit: 179_900 }, 100);
ok(r.won.length === 1 && r.won[0].amount === 1000 && jackpots.play({ petit: 179_899 }, 100).won.length === 0, 'il tombe à coup sûr avant de passer son maximum');
ok(jackpots.play({ petit: 500_000 }, 10).won[0].amount === 1000, 'jamais au-dessus du maximum');

// ---- coût : sur la durée, moins de la moitié de ce que ces jeux laissent à la banque ----
const edge = Math.min(...jackpots.GAMES.map((g) => 100 - eco.RETURNS[g])) / 100;
const rand = mulberry32(20261224);
jackpots.setDraw((n) => Math.floor(rand() * n));
let fed = {}; let staked = 0; let paid = 0; let top = 0; const drops = { mega: 0, petit: 0 };
for (let i = 0; i < 600_000; i++) {
  const bet = [10, 100, 100, 500, 1000, 2500, 10_000][Math.floor(rand() * 7)];
  const p = jackpots.play(fed, bet); fed = p.fed; staked += bet;
  for (const w of p.won) { paid += w.amount; drops[w.key] += 1; top = Math.max(top, w.amount / w.max); }
}
ok(jackpots.COST < edge / 2 && Math.abs(paid / staked - jackpots.COST) < 0.0005, `coût : ${(100 * paid / staked).toFixed(2)} % des mises (calculé ${(100 * jackpots.COST).toFixed(2)} %), marge la plus faible ${(100 * edge).toFixed(1)} %`);
ok(top <= 1 && Math.abs(staked / drops.petit / 90_000 - 1) < 0.05 && Math.abs(staked / drops.mega / 900_000 - 1) < 0.1, 'le petit tombe tous les 90 000 ROY misés en moyenne, le méga tous les 900 000');
ok(!jackpots.GAMES.some((g) => ['blackjack', 'crash', 'poker'].includes(g)), 'pas aux jeux où la banque garde trop peu');

// ---- paiement ----
const A = '111111111111111111'; const B = '222222222222222222';
const put = (state) => { const doc = eco.load(); doc.jackpots = state; fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify(doc)); };
const start = (over = {}) => { fs.rmSync(process.env.ECONOMY_FILE, { force: true }); mines.resetForTests(); pont.resetForTests(); roulette.resetForTests(); cash = eco.useLocal({ bank: 100_000, players: { [A]: 5000, [B]: 5000 }, ...over }); };
const total = () => eco.balance(A) + eco.balance(B) + eco.bank() + Object.values(eco.load().pending).reduce((t, h) => t + h.amount, 0);
const news = []; eco.onJackpot((w) => news.push(w));
start(); put({ petit: 179_950, mega: 60_000 });
let g = mines.start({ userId: A, channelId: 'c', bet: 100, mines: 3 }).game;
ok(T(mines.gameMessage(g)).includes('-# 🎰 Jackpots : méga **1 300** · petit **999**'), 'partie en cours : les montants en jeu');
mines.reveal(g.id, A, [...g.board][0]);
ok(g.result.outcome === 'boom' && g.result.net === -100 && g.result.jackpots.length === 1 && g.result.jackpots[0].amount === 1000, 'une partie perdue peut le faire tomber');
ok(eco.balance(A) === 5900 && g.result.balance === 5900 && eco.bank() === 100_000 + 100 - 1000 && total() === 110_000, 'payé par la banque, rien de créé');
ok(eco.load().jackpots.petit === 0 && eco.load().jackpots.mega === 60_100, 'le petit repart, le méga continue');
let m = mines.resultMessage(g);
ok(T(m).includes('## 🎰 Petit jackpot : +1 000 ROY') && /BOUM · -100/.test(m.embeds[0].title) && T(m).includes('Jackpots : méga **1 300** · petit **100**') && m.allowed_mentions.parse.length === 0, 'fin de partie : jackpot en grand, résultat de la partie à part, sans ping');
ok(T(m).includes('avec le jackpot **+900**'), 'ligne du solde : le total avec le jackpot');
const s = eco.casinoOf(A).mines;
ok(s.games === 1 && s.net === 900 && s.best === 900 && s.wins === 1 && eco.recentGames()[0].payout === 1000 && eco.recentGames()[0].jackpot === true, 'compté dans le bilan et les dernières parties');
ok(news.length === 1 && news[0].id === A && news[0].game === 'mines' && news[0].won[0].key === 'petit', 'annoncé');
m = eco.jackpotNewsMessage(news[0]);
ok(m.embeds[0].title === '🎰 Petit jackpot' && T(m).includes(`<@${A}> fait tomber le **petit jackpot** aux mines, avec une mise de 100 !`) && T(m).includes('+1 000') && T(m).includes('repart de 100') && !m.content && m.allowed_mentions.parse.length === 0, 'annonce : qui, où, combien, sans ping');

// Partie à 0, mise rendue, autres jeux : rien ne monte, rien ne tombe.
start(); put({ petit: 179_999, mega: 0 });
g = mines.start({ userId: A, channelId: 'c', bet: 0, mines: 3 }).game; mines.reveal(g.id, A, [...g.board][0]);
ok(!g.result.jackpots.length && !T(mines.resultMessage(g)).includes('Jackpot') && eco.load().jackpots.petit === 179_999, 'partie à 0 : pas de jackpot');
g = mines.start({ userId: A, channelId: 'c', bet: 100, mines: 3 }).game; mines.sweep(g.deadline + 1);
ok(g.result.outcome === 'refund' && !g.result.jackpots.length && eco.load().jackpots.petit === 179_999, 'mise rendue : pas de jackpot');
ok(['blackjack', 'crash', 'poker'].every((k) => !eco.recordCasino(A, k, 1000, 0).length) && eco.load().jackpots.petit === 179_999, 'blackjack, crash et poker : pas concernés');

// Pont et site.
g = pont.start({ userId: A, channelId: WEB, bet: 50 }).game; pont.step(g.id, A, g.solid[0] ? 'R' : 'L'); pont.cashOut(g.id, A);
ok(g.result.outcome === 'cash' && g.result.net === 47 && g.result.jackpots[0].amount === 1000 && T(pont.resultMessage(g)).includes('## 🎰 Petit jackpot : +1 000 ROY') && news.at(-1).game === 'pont', 'pont : jackpot en plus du gain, sur le site aussi');

// Un par membre et par jour : ensuite sa mise fait seulement monter.
put({ petit: 179_999, mega: 0 });
ok(!eco.recordCasino(A, 'mines', 100, 0).length && eco.load().jackpots.petit === 180_099 && eco.recordCasino(B, 'mines', 100, 0).length === 1, 'un jackpot par membre et par jour');

// Roulette : chaque mise de la table compte, celle qui passe le seuil gagne.
start(); put({ petit: 179_850, mega: 0 });
g = roulette.place({ channelId: 'c', userId: A, bets: [['rouge', 100]] }).game; roulette.place({ channelId: 'c', userId: B, bets: [['noir', 100]] });
ok(T(roulette.gameMessage(g)).includes('Jackpots : méga **1 000** · petit **999**'), 'roulette : les montants en jeu');
roulette.ready(g.id, A); roulette.ready(g.id, B); roulette.sweep(g.deadline);
ok(g.state === 'done' && !g.players.get(A).jackpots.length && g.players.get(B).jackpots[0].amount === 1000 && T(roulette.gameMessage(g)).includes(`## 🎰 Petit jackpot : +1 000 ROY pour <@${B}>`) && total() === 110_000, 'roulette : payé au bon joueur, nommé dans le message');

// ---- la banque : un jackpot ne paie jamais plus qu'une partie ----
start({ bank: 5000 }); put({ petit: 0, mega: 1_799_999 });
ok(eco.jackpotsNow().map((j) => j.amount).join() === '500,100', 'banque basse : les montants affichés sont ceux qu\'elle peut payer (10 %)');
ok(eco.recordCasino(A, 'pont', 100, 0)[0].amount === 500 && eco.bank() === 4500, 'et ce sont eux qu\'elle paie');
start({ bank: 0 }); put({ petit: 179_999, mega: 0 });
ok(!eco.jackpotsNow().length && !eco.recordCasino(A, 'pont', 100, 0).length && eco.load().jackpots.petit === 179_999 && eco.jackpotLine(100) === null && /vide/.test(T(eco.jackpotMessage())), 'banque vide : pas de jackpot, il attend');

// ---- /roy jackpot ----
start(); put({ petit: 90_000, mega: 900_000 });
eco.open();
ok(eco.load().jackpots.mega === 900_000, 'redémarrage : les montants restent');
m = eco.jackpotMessage();
ok(T(m).includes('5 500 ROY') && T(m).includes('550 ROY') && T(m).includes('tombe avant 10 000') && /gagnée ou perdue/.test(T(m)) && T(m).includes('1 chance sur 900 pour le petit, 1 chance sur 9 000 pour le méga') && T(m).includes('Personne pour l\'instant') && T(m).includes('1 % de chaque mise') && m.allowed_mentions.parse.length === 0, '/roy jackpot : montants, règle et chances');
put({ petit: 179_999, mega: 0 }); eco.recordCasino(B, 'roulette', 100, 0);
ok(new RegExp(`<@${B}> \\*\\*\\+1 000\\*\\* · petit jackpot · <t:\\d+:R>`).test(T(eco.jackpotMessage())) && eco.jackpotWins()[0].amount === 1000, 'derniers gagnants');
require('../src/on_server').set((id) => id !== B);
ok(!eco.jackpotWins().length, 'sans les membres partis');
require('../src/on_server').set(null);
ok(T(eco.balanceMessage(A)).includes('/roy jackpot` · méga à **1 000**'), '/roy solde : le méga du moment');

eco.onJackpot(null);
fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('jackpots: ok');
