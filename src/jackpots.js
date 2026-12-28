'use strict';
// Jackpots du casino (demandés par le créateur le 24 déc. 2026) : un petit et un méga, les mêmes sur Discord et sur le site, en jeu aux
// mines, au pont de verre et à la roulette. Ici, la règle et le tirage ; src/economy.js garde les montants, les paie et les affiche.
//
// Chaque mise fait monter les deux (RATE), et peut en faire tomber un, que la partie soit gagnée ou perdue : la chance est la mise
// divisée par ce qu'il reste à miser avant le maximum. Un jackpot tombe donc toujours avant son maximum, de plus en plus probable à
// mesure qu'il monte, et chaque ROY misé a la même chance pour tout le monde. Rien n'est tiré d'avance : rien à deviner, rien à cacher.
//
// Aucun ROY créé, et la banque ne peut pas y perdre : un jackpot rend ce que les mises y ont mis, plus son point de départ. Sur la durée,
// les deux coûtent COST (1,2 % des mises), moins de la moitié de ce que ces jeux rapportent (2,7 % à la roulette, 3 % aux mines et au
// pont). Pas de jackpot au blackjack ni au crash, où un joueur parfait ne laisse pas 0,5 % à la banque, ni au poker, joué entre membres.
const crypto = require('crypto');

const GAMES = ['mines', 'pont', 'roulette'];
const RATE = 0.005; // part de chaque mise, pour chacun des deux
const POTS = [
  { key: 'mega', name: 'Méga jackpot', start: 1_000, max: 10_000 },
  { key: 'petit', name: 'Petit jackpot', start: 100, max: 1_000 },
];
// Mises qui mènent un jackpot de son point de départ à son maximum ; en moyenne, il tombe à la moitié.
const span = (p) => Math.round((p.max - p.start) / RATE);
const COST = POTS.reduce((t, p) => t + (p.start + p.max) / span(p), 0);

let draw = crypto.randomInt;
const setDraw = (fn) => { draw = fn; }; // tests

// fed : { mega, petit }, les mises depuis que chacun est tombé. left : ce qu'il reste à miser avant le maximum.
const now = (fed) => POTS.map((p) => {
  const staked = fed[p.key] || 0;
  return { ...p, amount: Math.min(p.max, p.start + Math.floor(staked * RATE)), left: Math.max(1, span(p) - staked) };
});
// Une partie jouée avec cette mise : { fed, won }, won = les jackpots tombés, mise du gagnant comprise. open : ce membre peut en
// gagner un ; sinon sa mise les fait seulement monter.
function play(fed, bet, open = true) {
  const fell = new Set(now(fed).filter((p) => open && (bet >= p.left || draw(p.left) < bet)).map((p) => p.key));
  const next = Object.fromEntries(POTS.map((p) => [p.key, (fed[p.key] || 0) + bet]));
  const won = now(next).filter((p) => fell.has(p.key));
  for (const key of fell) next[key] = 0;
  return { fed: next, won };
}

module.exports = { GAMES, RATE, POTS, COST, setDraw, now, play };
