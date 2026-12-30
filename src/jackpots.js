'use strict';
// Jackpot du casino (demandé par le créateur le 24 déc. 2026, un seul depuis le 28) : le même sur Discord et sur le site, en jeu aux
// mines, au pont de verre, au blackjack, à la cascade, à plus haut ou plus bas et au dice. Ici, la règle et le tirage ; src/economy.js garde le
// montant, le met de côté et le paie.
//
// Il part de 0 et reçoit RATE de chaque mise : de l'argent misé par les joueurs, pris sur la part de la banque, mis de côté et jamais
// dépensé ailleurs. Il n'a donc pas de maximum. Chaque partie, gagnée ou perdue, peut le faire tomber : la chance est la mise divisée
// par ODDS, quel que soit le montant en jeu. Rien n'est tiré d'avance. En moyenne il tombe une fois tous les ODDS ROY comptés, et
// vaut alors RATE × ODDS.
// Au blackjack, bien joué, la banque ne garde que 0,6 % : une mise n'y compte que pour un cinquième (WEIGHT), pour le versement
// comme pour la chance, sinon elle perdrait à chaque main.
const crypto = require('crypto');

const GAMES = ['mines', 'pont', 'blackjack', 'cascade', 'hilo', 'dice'];
const WEIGHT = { blackjack: 0.2 };
// Ce qu'une mise à ce jeu compte pour le jackpot.
const part = (game, bet) => Math.round(bet * (WEIGHT[game] ?? 1));
const RATE = 0.01;
const ODDS = 5_000_000;
// Anciens petit et méga jackpot (mises depuis que chacun était tombé) : ce qu'ils affichaient passe dans le nouveau.
const OLD = [{ key: 'mega', start: 1_000, max: 10_000 }, { key: 'petit', start: 100, max: 1_000 }];
const carried = (fed) => Math.round(OLD.reduce((t, p) => t + Math.min(p.max, p.start + Math.floor((fed[p.key] || 0) * 0.005)), 0) / RATE);

let draw = crypto.randomInt;
const setDraw = (fn) => { draw = fn; }; // tests

// fed : les mises depuis qu'il est tombé ; son montant en est la part RATE.
const amount = (fed) => Math.floor(fed * RATE);
// Une partie jouée avec cette mise : la fait-elle tomber ?
const falls = (bet) => bet >= ODDS || draw(ODDS) < bet;

module.exports = { GAMES, WEIGHT, part, RATE, ODDS, carried, amount, falls, setDraw };
