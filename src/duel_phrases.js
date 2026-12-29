'use strict';
// Phrases préécrites des duels (aucun modèle). {w} = vainqueur, {l} = perdant (mentions Discord).
const ROUND_WIN = [
  '{w} prend la manche, {l} a joué comme un sac.',
  'Point pour {w}. {l}, même le hasard te déteste.',
  '{w} te ridiculise, {l}. Continue, c\'est drôle.',
  'Manche à {w}. {l} cherche encore ce qui vient de se passer.',
];
const TIE = [
  'Égalité, vous êtes aussi nuls l\'un que l\'autre. On refait.',
  'Même coup tous les deux. Un peu d\'originalité, bordel. On refait.',
];
const MATCH_WIN = [
  '{w} gagne le duel. {l}, va pleurer dans un coin.',
  'Fin du duel : {w} écrase {l}. Aucune pitié.',
  '{w} repart debout, {l} repart en morceaux.',
  'Victoire de {w}. {l}, range ton ego, il traîne par terre.',
];
const FORFEIT = [
  '{l} a pris peur et s\'est barré. Victoire de {w} sans même transpirer.',
  '{l} n\'a même pas osé jouer. {w} gagne par forfait.',
];
const DECLINED = [
  '{t} refuse le duel. Couard.',
  '{t} se dégonfle devant {c}. Pathétique.',
];
const EXPIRED = [
  '{t} n\'a pas répondu à {c}. Duel annulé, personne ne regrette.',
];
const NO_FIGHT = 'Personne n\'a joué, duel annulé.';

const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const fill = (text, vars) => text.replace(/\{(\w)\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : `{${k}}`));

module.exports = { ROUND_WIN, TIE, MATCH_WIN, FORFEIT, DECLINED, EXPIRED, NO_FIGHT, pick, fill };
