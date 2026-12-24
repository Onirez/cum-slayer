'use strict';
// Résultat d'une partie classée : Elo du jeu, Elo général, ROY gagnés. Tous les jeux classés passent par record().
// ROY payés par la banque (economy.reward) : victoire 100, nulle 40, défaite 20 (plafond de 600 par jour et par joueur), plus un
// bonus unique par jeu et par palier atteint (Argent 150, Or 300, Platine 600, Diamant 1200, hors plafond).
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const economy = require('./economy');
const duel = require('./duel');
const games = require('./games');

const BASE = { win: 100, draw: 40, loss: 20 };
const DAILY_CAP = 600;
const LABEL = 'Partie classée';
const RANK_BONUS = { Argent: 150, Or: 300, Platine: 600, Diamant: 1200 };

const rewardsFile = () => process.env.REWARDS_FILE || path.join(config.DATA_DIR, 'rewards.json');
const day = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

function loadRewards(now) {
  const doc = dataIo.readJson(rewardsFile(), null) || {};
  return {
    day: day(now),
    earned: doc.day === day(now) && doc.earned ? doc.earned : {},
    claimed: doc.claimed || {}, // paliers déjà récompensés
  };
}

// ROY d'un joueur pour cette partie. kind : 'win' | 'draw' | 'loss' ; eloBefore / eloAfter : son Elo du jeu.
// Renvoie { amount, more : ce qui vient d'extra, compris dans amount, bonus : palier atteint (rank), en plus }.
// Le palier se lit sur l'Elo seul : un joueur qui entre dans le top 3 (rang Champion) touche quand même le bonus Diamant.
const tierIndex = (elo) => duel.RANKS.findIndex((r) => elo >= r.min);
function reward(doc, gameKey, id, kind, eloBefore, eloAfter, extra = 0) {
  const room = Math.max(0, DAILY_CAP - (doc.earned[id] || 0));
  const base = economy.reward(id, Math.min(BASE[kind], room), LABEL);
  const more = economy.reward(id, Math.min(extra, room - base), `${LABEL}, bonus`);
  const amount = base + more;
  doc.earned[id] = (doc.earned[id] || 0) + amount;
  let bonus = 0; let rank = null;
  const bonusKey = `${gameKey}:${id}`;
  const claimed = doc.claimed[bonusKey] || [];
  const tier = duel.RANKS[tierIndex(eloAfter)];
  if (tierIndex(eloAfter) < tierIndex(eloBefore) && RANK_BONUS[tier.name] && !claimed.includes(tier.name)) {
    bonus = economy.reward(id, RANK_BONUS[tier.name], `Nouveau rang : ${tier.name}`);
    if (bonus) { rank = duel.tag(tier); doc.claimed[bonusKey] = [...claimed, tier.name]; }
  }
  return { amount, more, bonus, rank };
}

// Enregistre une partie classée. Résultat de duel.recordResult enrichi de `general` (Elo général) et `rewards` (ROY).
// bonus : { elo, roy } en plus pour le vainqueur ; `r.bonus` dit ce qui a vraiment été versé (les ROY restent sous le plafond du jour).
function record(gameKey, winnerId, loserId, { now = Date.now(), draw = false, bonus = null } = {}) {
  const game = games.byKey(gameKey);
  const r = duel.recordResult(winnerId, loserId, now, game.file(), draw, undefined, bonus?.elo);
  if (!r.ranked) return r;
  const gen = duel.recordResult(winnerId, loserId, now, games.GENERAL.file(), draw, Infinity, bonus?.elo);
  r.general = { gain: gen.gain, loss: gen.loss };
  const doc = loadRewards(now);
  r.rewards = {
    w: reward(doc, gameKey, winnerId, draw ? 'draw' : 'win', r.eloBefore.w, r.winner.elo, bonus?.roy),
    l: reward(doc, gameKey, loserId, draw ? 'draw' : 'loss', r.eloBefore.l, r.loser.elo),
  };
  if (bonus) r.bonus = { elo: bonus.elo, roy: r.rewards.w.more };
  dataIo.writeJsonAtomic(rewardsFile(), doc, { space: 1 });
  return r;
}

module.exports = { BASE, DAILY_CAP, RANK_BONUS, record };
