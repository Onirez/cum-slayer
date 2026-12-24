'use strict';
// Jeux à plusieurs sans Elo (réflexe, qui a dit ça ?) : des points, jamais remis à zéro, et des $CUM (« jetons » dans le code)
// plafonnés par jour et par joueur, tous jeux à plusieurs confondus. data/party_scores.json. Pas de Discord ici.
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const economy = require('./economy');
const onServer = require('./on_server');

const DAILY_CAP = 300;
const file = () => process.env.PARTY_SCORES_FILE || path.join(config.DATA_DIR, 'party_scores.json');
const day = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

function load(now) {
  const doc = dataIo.readJson(file(), null) || {};
  return {
    games: doc.games || {},
    day: day(now),
    earned: doc.day === day(now) && doc.earned ? doc.earned : {},
  };
}

// Points et jetons pour une partie. wins : [{ id, points, jetons }]. Renvoie [{ id, points (total), jetons (crédités) }].
function award(game, wins, now = Date.now()) {
  const doc = load(now);
  const board = doc.games[game] || (doc.games[game] = {});
  const out = wins.map(({ id, points = 0, jetons = 0 }) => {
    board[id] = (board[id] || 0) + points;
    const paid = Math.min(jetons, Math.max(0, DAILY_CAP - (doc.earned[id] || 0)));
    doc.earned[id] = (doc.earned[id] || 0) + paid;
    if (paid > 0) economy.credit(id, paid);
    return { id, points: board[id], jetons: paid };
  });
  dataIo.writeJsonAtomic(file(), doc, { space: 1 });
  return out;
}

function top(game, n = 5) {
  return Object.entries(load(Date.now()).games[game] || {})
    .filter(([id]) => onServer.here(id)) // membres encore sur le serveur (src/on_server.js)
    .map(([id, points]) => ({ id, points }))
    .sort((a, b) => b.points - a.points || a.id.localeCompare(b.id))
    .slice(0, n);
}

// « 🏅 Classement : 🥇 <@a> 12 · 🥈 <@b> 9 » ; null si personne n'a encore marqué.
const MEDALS = ['🥇', '🥈', '🥉'];
function boardLine(game) {
  const rows = top(game);
  if (!rows.length) return null;
  return `🏅 Classement : ${rows.map((r, i) => `${MEDALS[i] || `${i + 1}.`} <@${r.id}> ${r.points}`).join(' · ')}`;
}

module.exports = { DAILY_CAP, award, top, boardLine };
