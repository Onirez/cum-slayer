'use strict';
// Résultat d'une partie classée : Elo du jeu, Elo général, jetons gagnés. Tous les jeux classés passent par record().
// Jetons : victoire 100, nulle 40, défaite 20 (plafond de 600 par jour et par joueur), plus un bonus unique par saison,
// par jeu et par palier atteint (Argent 150, Or 300, Platine 600, Diamant 1200, hors plafond).
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const economy = require('./economy');
const duel = require('./duel');
const games = require('./games');
const seasons = require('./seasons');

const BASE = { win: 100, draw: 40, loss: 20 };
const DAILY_CAP = 600;
const RANK_BONUS = { Argent: 150, Or: 300, Platine: 600, Diamant: 1200 };

const rewardsFile = () => process.env.REWARDS_FILE || path.join(config.DATA_DIR, 'rewards.json');
const day = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

function loadRewards(now, season) {
  const doc = dataIo.readJson(rewardsFile(), null) || {};
  return {
    day: doc.day === day(now) ? doc.day : day(now),
    earned: doc.day === day(now) && doc.earned ? doc.earned : {},
    season,
    claimed: doc.season === season && doc.claimed ? doc.claimed : {},
  };
}

// Jetons d'un joueur pour cette partie. kind : 'win' | 'draw' | 'loss' ; before / after : rangs avant et après.
function reward(doc, gameKey, id, kind, before, after) {
  const room = Math.max(0, DAILY_CAP - (doc.earned[id] || 0));
  const amount = Math.min(BASE[kind], room);
  doc.earned[id] = (doc.earned[id] || 0) + amount;
  let bonus = 0; let rank = null;
  const bonusKey = `${gameKey}:${id}`;
  const claimed = doc.claimed[bonusKey] || [];
  if (after.name !== before.name && RANK_BONUS[after.name] && !claimed.includes(after.name) && duel.RANKS.findIndex((r) => r.name === after.name) < duel.RANKS.findIndex((r) => r.name === before.name)) {
    bonus = RANK_BONUS[after.name]; rank = `${duel.tag(after)}`;
    doc.claimed[bonusKey] = [...claimed, after.name];
  }
  if (amount + bonus > 0) economy.credit(id, amount + bonus);
  return { amount, bonus, rank };
}

// Enregistre une partie classée. Résultat de duel.recordResult enrichi de `general` (Elo général) et `rewards` (jetons).
function record(gameKey, winnerId, loserId, { now = Date.now(), draw = false } = {}) {
  const game = games.byKey(gameKey);
  seasons.ensure(now);
  const r = duel.recordResult(winnerId, loserId, now, game.file(), draw);
  if (!r.ranked) return r;
  const gen = duel.recordResult(winnerId, loserId, now, games.GENERAL.file(), draw, Infinity);
  r.general = { gain: gen.gain, loss: gen.loss };
  const doc = loadRewards(now, seasons.seasonKey(now));
  r.rewards = {
    w: reward(doc, gameKey, winnerId, draw ? 'draw' : 'win', r.before.w, r.after.w),
    l: reward(doc, gameKey, loserId, draw ? 'draw' : 'loss', r.before.l, r.after.l),
  };
  dataIo.writeJsonAtomic(rewardsFile(), doc, { space: 1 });
  return r;
}

module.exports = { BASE, DAILY_CAP, RANK_BONUS, record };
