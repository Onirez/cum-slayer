'use strict';
// Économie du serveur : des jetons, un solde par membre dans data/economy.json. Départ à 1000, +500 par jour (jour de Paris).
// Les mises en cours (blackjack…) sont débitées tout de suite et notées dans `pending` : si le pont redémarre en pleine
// partie, elles sont remboursées au démarrage. Pas de Discord ici : slash_handlers.js applique les messages.
const path = require('path');
const dataIo = require('./data_io');
const config = require('./config');

const COMMAND_NAME = 'jetons';
const START = 1000;
const DAILY = 500;
const TOP = 10;
const CHIP = '🪙';

function file() { return process.env.ECONOMY_FILE || path.join(config.DATA_DIR, 'economy.json'); }
function load() {
  const doc = dataIo.readJson(file(), null);
  return {
    players: doc && typeof doc.players === 'object' && doc.players ? doc.players : {},
    pending: doc && typeof doc.pending === 'object' && doc.pending ? doc.pending : {},
  };
}
function save(doc) { dataIo.writeJsonAtomic(file(), doc, { space: 1 }); }
const parisDay = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const player = (doc, id) => doc.players[id] || (doc.players[id] = { balance: START, daily: null });

function balance(id) { return (load().players[id] || { balance: START }).balance; }

// Débit : refusé si le solde ne couvre pas le montant.
function debit(id, amount) {
  const doc = load(); const p = player(doc, id);
  if (!Number.isInteger(amount) || amount <= 0 || p.balance < amount) return { ok: false, balance: p.balance };
  p.balance -= amount; save(doc);
  return { ok: true, balance: p.balance };
}
function credit(id, amount) {
  const doc = load(); const p = player(doc, id);
  p.balance += Math.max(0, Math.floor(amount)); save(doc);
  return p.balance;
}

// Mise en jeu : débit + note « en cours ». release() une fois la partie réglée (le paiement se fait avec credit()).
function hold(id, gameId, amount) {
  const doc = load(); const p = player(doc, id);
  if (!Number.isInteger(amount) || amount <= 0 || p.balance < amount) return { ok: false, balance: p.balance };
  p.balance -= amount;
  doc.pending[gameId] = { id, amount };
  save(doc);
  return { ok: true, balance: p.balance };
}
function addToHold(id, gameId, amount) {
  const doc = load(); const p = player(doc, id);
  if (!doc.pending[gameId] || p.balance < amount) return { ok: false, balance: p.balance };
  p.balance -= amount; doc.pending[gameId].amount += amount; save(doc);
  return { ok: true, balance: p.balance };
}
function release(gameId) {
  const doc = load();
  if (doc.pending[gameId]) { delete doc.pending[gameId]; save(doc); }
}
// Au démarrage : les parties en mémoire ont disparu, on rend les mises.
function refundPending() {
  const doc = load(); const ids = Object.keys(doc.pending);
  for (const gid of ids) { const h = doc.pending[gid]; player(doc, h.id).balance += h.amount; }
  doc.pending = {};
  if (ids.length) save(doc);
  return ids.length;
}

function claimDaily(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id); const today = parisDay(now);
  if (p.daily === today) return { ok: false, balance: p.balance };
  p.daily = today; p.balance += DAILY; save(doc);
  return { ok: true, amount: DAILY, balance: p.balance };
}

function ladder(doc = load()) {
  return Object.entries(doc.players).map(([id, p]) => ({ id, balance: p.balance })).sort((a, b) => b.balance - a.balance || a.id.localeCompare(b.id));
}

const NO_PING = { parse: [] };
const msg = (embed) => ({ content: '', embeds: [embed], components: [], allowed_mentions: NO_PING });
const fmt = (n) => Number(n).toLocaleString('fr-FR');
const MEDALS = ['🥇', '🥈', '🥉'];

function balanceMessage(userId, avatarUrl = null) {
  const b = balance(userId);
  return msg({
    color: 0xf5b400, title: `${CHIP} Solde`,
    description: `<@${userId}>\n\n**${fmt(b)}** jetons`,
    ...(avatarUrl ? { thumbnail: { url: avatarUrl } } : {}),
    footer: { text: `+${DAILY} jetons par jour avec /jetons quotidien · jeu : /blackjack` },
  });
}
function dailyMessage(res) {
  return res.ok
    ? msg({ color: 0x57f287, title: `${CHIP} Récompense du jour`, description: `**+${fmt(res.amount)}** jetons\nNouveau solde : **${fmt(res.balance)}**` })
    : msg({ color: 0x4f545c, title: `${CHIP} Déjà récupéré`, description: `Tu as déjà pris ta récompense aujourd'hui.\nSolde : **${fmt(res.balance)}**\nReviens demain (minuit, heure de Paris).` });
}
function leaderboardMessage(doc = load()) {
  const rows = ladder(doc).slice(0, TOP);
  const description = rows.length
    ? rows.map((p, i) => `${MEDALS[i] || `\`${String(i + 1).padStart(2, ' ')}.\``} <@${p.id}>\n┗ **${fmt(p.balance)}** jetons`).join('\n\n')
    : 'Personne n\'a encore joué.';
  return msg({ color: 0xfee75c, title: `${CHIP} Les plus riches`, description, footer: { text: `Top ${TOP}` } });
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Tes jetons : solde, récompense du jour, classement',
    dm_permission: false,
    options: [
      { type: 1, name: 'solde', description: 'Voir un solde', options: [{ type: 6, name: 'membre', description: 'Par défaut, toi', required: false }] },
      { type: 1, name: 'quotidien', description: `Récupérer tes ${DAILY} jetons du jour` },
      { type: 1, name: 'classement', description: 'Voir les plus riches' },
    ],
  };
}

module.exports = {
  COMMAND_NAME, START, DAILY, CHIP, fmt,
  balance, debit, credit, hold, addToHold, release, refundPending, claimDaily, ladder, load,
  balanceMessage, dailyMessage, leaderboardMessage, commandPayload,
};
