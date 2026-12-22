'use strict';
// Saisons mensuelles (mois civil de Paris) : à chaque changement de mois, le top 3 de chaque jeu et du classement général
// reçoit des jetons, le palmarès est archivé dans data/seasons.json, puis les classements repartent de zéro.
// Le changement est appliqué au premier accès du mois (record, /elo) ou par la vérification horaire du pont.
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const economy = require('./economy');
const duel = require('./duel');
const games = require('./games');
const { parisDateKey, parisParts, zonedTimeToUtc } = require('./paris_time');

const MIN_GAMES = 5; // parties dans la saison pour prétendre à une récompense
const PRIZES = { general: [6000, 4000, 2000], game: [3000, 2000, 1000] };
const KEEP = 12; // saisons gardées dans l'archive
const TOP_ARCHIVED = 10;

const seasonsFile = () => process.env.SEASONS_FILE || path.join(config.DATA_DIR, 'seasons.json');
const seasonKey = (now = Date.now()) => parisDateKey(new Date(now)).slice(0, 7);
function load() {
  const doc = dataIo.readJson(seasonsFile(), null);
  return { current: doc && doc.current ? doc.current : null, archive: doc && Array.isArray(doc.archive) ? doc.archive : [] };
}
function save(doc) { dataIo.writeJsonAtomic(seasonsFile(), doc, { space: 1 }); }

// Début de la saison suivante (premier du mois suivant, minuit, heure de Paris), en ms.
function nextSeasonStart(now = Date.now()) {
  const p = parisParts(new Date(now));
  const y = Number(p.year); const m = Number(p.month);
  return zonedTimeToUtc(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1);
}

// Clôture la saison : archive, récompenses, remise à zéro. Renvoie ce qui a été archivé.
function closeSeason(season) {
  const entry = { season, closedAt: Date.now(), games: {}, prizes: [] };
  for (const game of [...games.GAMES, games.GENERAL]) {
    const file = game.file();
    const rows = duel.ladder(duel.load(file));
    entry.games[game.key] = rows.slice(0, TOP_ARCHIVED).map((p) => ({ id: p.id, elo: p.elo, wins: p.wins, draws: p.draws || 0, losses: p.losses, games: p.games }));
    const prizes = game.key === 'general' ? PRIZES.general : PRIZES.game;
    rows.filter((p) => p.games >= MIN_GAMES).slice(0, 3).forEach((p, i) => {
      try { economy.credit(p.id, prizes[i]); entry.prizes.push({ game: game.key, place: i + 1, id: p.id, amount: prizes[i] }); } catch { /* jetons non crédités : on garde la trace du classement */ }
    });
    duel.save({ players: {}, pairs: {} }, file);
  }
  return entry;
}

// À appeler avant de lire ou d'écrire un classement. Premier lancement : on note la saison en cours sans rien effacer.
function ensure(now = Date.now()) {
  const key = seasonKey(now);
  const doc = load();
  if (doc.current === key) return null;
  let entry = null;
  if (doc.current) {
    entry = closeSeason(doc.current);
    doc.archive = [entry, ...doc.archive].slice(0, KEEP);
  }
  doc.current = key;
  save(doc);
  return entry;
}

const lastClosed = () => load().archive[0] || null;
const current = (now = Date.now()) => { ensure(now); return seasonKey(now); };

module.exports = { MIN_GAMES, PRIZES, seasonKey, nextSeasonStart, ensure, current, lastClosed, closeSeason };
