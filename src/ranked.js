'use strict';
// ROY d'une partie entre membres (pierre-feuille-ciseaux, échecs, puissance 4, et Chaos à plusieurs), payés par la banque (economy.reward) :
// victoire 100, nulle 40, défaite 20 (plafond de 600 par jour et par joueur). Au plus 7 parties récompensées par jour, par jeu et
// par duo. Ni Elo ni rangs (supprimés à la demande du créateur le 25 déc. 2026).
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const economy = require('./economy');

const BASE = { win: 100, draw: 40, loss: 20 };
const DAILY_CAP = 600;
const PAIR_PER_DAY = 7;
const LABEL = 'Partie entre membres';

const rewardsFile = () => process.env.REWARDS_FILE || path.join(config.DATA_DIR, 'rewards.json');
const day = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

function loadRewards(now) {
  const doc = dataIo.readJson(rewardsFile(), null) || {};
  const today = doc.day === day(now);
  return { day: day(now), earned: (today && doc.earned) || {}, pairs: (today && doc.pairs) || {} };
}

// { amount, more : ce qui vient du bonus, compris dans amount }
function reward(doc, id, kind, extra = 0) {
  const room = Math.max(0, DAILY_CAP - (doc.earned[id] || 0));
  const base = economy.reward(id, Math.min(BASE[kind], room), LABEL);
  const more = economy.reward(id, Math.min(extra, room - base), `${LABEL}, bonus`);
  doc.earned[id] = (doc.earned[id] || 0) + base + more;
  return { amount: base + more, more };
}

// Partie jouée jusqu'au bout. En cas de nulle, « winnerId » et « loserId » ne sont que les deux joueurs. bonus : ROY en plus
// pour le vainqueur ; `r.bonus` dit ce qui a vraiment été versé (le plafond du jour s'applique).
function record(gameKey, winnerId, loserId, { now = Date.now(), draw = false, bonus = 0 } = {}) {
  const doc = loadRewards(now);
  const key = `${gameKey}:${[winnerId, loserId].sort().join(':')}`;
  if ((doc.pairs[key] || 0) >= PAIR_PER_DAY) return { paid: false };
  doc.pairs[key] = (doc.pairs[key] || 0) + 1;
  const r = { paid: true, rewards: { w: reward(doc, winnerId, draw ? 'draw' : 'win', bonus), l: reward(doc, loserId, draw ? 'draw' : 'loss') } };
  if (bonus) r.bonus = r.rewards.w.more;
  dataIo.writeJsonAtomic(rewardsFile(), doc, { space: 1 });
  return r;
}

// Table à plusieurs (Chaos) : la victoire au gagnant, la défaite aux autres, la nulle à chacun sans vainqueur. Même plafond du jour, et
// PAIR_PER_DAY parties récompensées par jour pour les mêmes joueurs. players : ceux de la partie ; paid : ceux qui touchent.
function table(gameKey, players, paid, winnerId, { now = Date.now() } = {}) {
  const doc = loadRewards(now);
  const key = `${gameKey}:${[...players].sort().join(':')}`;
  if ((doc.pairs[key] || 0) >= PAIR_PER_DAY) return { paid: false };
  doc.pairs[key] = (doc.pairs[key] || 0) + 1;
  const rewards = Object.fromEntries(paid.map((id) => [id, reward(doc, id, !winnerId ? 'draw' : id === winnerId ? 'win' : 'loss').amount]));
  dataIo.writeJsonAtomic(rewardsFile(), doc, { space: 1 });
  return { paid: true, rewards };
}

// Ligne de fin de partie. r = résultat de record ou { short: true }.
function rewardText(r, wId, lId, { name = (id) => `<@${id}>`, shortReason = 'Partie trop courte' } = {}) {
  if (r.short) return `_${shortReason} : pas de récompense._`;
  if (!r.paid) return `_Ce duo a déjà fait ${PAIR_PER_DAY} parties récompensées aujourd'hui : pas de récompense pour celle-ci._`;
  return `**Récompenses**\n${name(wId)} **+${r.rewards.w.amount}** ${economy.UNIT}\n${name(lId)} **+${r.rewards.l.amount}** ${economy.UNIT}`;
}

module.exports = { BASE, DAILY_CAP, PAIR_PER_DAY, record, table, rewardText };
