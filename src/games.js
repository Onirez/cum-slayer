'use strict';
// Registre des jeux classés à l'Elo : un fichier de scores par jeu (format de src/duel.js) + le classement général.
// Un nouveau jeu classé s'ajoute ici : /elo, le classement général, les récompenses et les saisons le prennent en compte.
const path = require('path');
const config = require('./config');
const duel = require('./duel');

const dataFile = (envName, name) => () => process.env[envName] || path.join(config.DATA_DIR, name);
const GAMES = [
  { key: 'duel', label: 'Pierre-feuille-ciseaux', icon: '✊', file: () => duel.file(), draws: false, unit: 'duel', empty: 'Aucun duel classé pour le moment. `/duel` pour ouvrir le bal.' },
  { key: 'echecs', label: 'Échecs', icon: '♟️', file: dataFile('ECHECS_FILE', 'echecs.json'), draws: true, unit: 'partie', empty: 'Aucune partie classée pour le moment. `/duel jeu:Échecs` contre un membre pour ouvrir le bal.' },
  { key: 'puissance4', label: 'Puissance 4', icon: '🔴', file: dataFile('P4_FILE', 'puissance4.json'), draws: true, unit: 'partie', empty: 'Aucune partie classée pour le moment. `/duel jeu:Puissance 4` contre un membre pour ouvrir le bal.' },
];
// Elo général : un score unique mis à jour par toutes les parties classées, tous jeux confondus.
const GENERAL = { key: 'general', label: 'Général', icon: '🌐', file: dataFile('ELO_GENERAL_FILE', 'elo_general.json'), draws: true, unit: 'partie', empty: 'Aucune partie classée pour le moment.' };

const byKey = (key) => GAMES.find((g) => g.key === key) || (key === GENERAL.key ? GENERAL : null);

module.exports = { GAMES, GENERAL, byKey, dataFile };
