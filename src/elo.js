'use strict';
// /elo : l'Elo d'un membre sur tous les jeux classés (duel, échecs…), ou le top 10 d'un jeu. Une seule commande pour tous les jeux :
// un nouveau jeu classé s'ajoute simplement à GAMES (fichier de scores au format de src/duel.js).
const duel = require('./duel');
const echecs = require('./echecs');
const puissance4 = require('./puissance4');

const COMMAND_NAME = 'elo';
const GAMES = [
  { key: 'duel', label: 'Pierre-feuille-ciseaux', icon: '✊', file: () => duel.file(), draws: false, unit: 'duel', empty: 'Aucun duel classé pour le moment. `/duel` pour ouvrir le bal.' },
  { key: 'echecs', label: 'Échecs', icon: '♟️', file: () => echecs.file(), draws: true, unit: 'partie', empty: 'Aucune partie classée pour le moment. `/duel jeu:Échecs` contre un membre pour ouvrir le bal.' },
  { key: 'puissance4', label: 'Puissance 4', icon: '🔴', file: () => puissance4.file(), draws: true, unit: 'partie', empty: 'Aucune partie classée pour le moment. `/duel jeu:Puissance 4` contre un membre pour ouvrir le bal.' },
];
const NO_PING = { parse: [] };
const msg = (embed) => ({ content: '', embeds: [embed], components: [], allowed_mentions: NO_PING });

// Une ligne par jeu auquel le membre a joué : rang, Elo, place, résultats, progression.
function profileMessage(userId, avatarUrl = null) {
  const fields = [];
  for (const game of GAMES) {
    const doc = duel.load(game.file());
    const p = doc.players[userId];
    if (!p) continue;
    const pos = duel.position(doc, userId);
    const record = game.draws ? `${p.wins}V · ${p.draws || 0}N · ${p.losses}D` : `${p.wins}V · ${p.losses}D`;
    const left = duel.PLACEMENT_GAMES - p.games;
    fields.push({
      name: `${game.icon} ${game.label}`,
      value: [`${duel.tag(duel.rankFor(p.elo, pos))} · **${p.elo} Elo** · #${pos}`, `${record} · ${p.games} ${game.unit}${p.games > 1 ? 's' : ''}${left > 0 ? ` · placement : encore ${left}` : ''}`, duel.rankBar(p.elo)].join('\n'),
    });
  }
  return msg({
    color: 0x5865f2,
    title: '📊 Elo',
    description: fields.length ? `<@${userId}>` : `<@${userId}> n'a encore joué à aucun jeu classé.\nEssaie \`/duel\` : pierre-feuille-ciseaux, échecs ou puissance 4.`,
    ...(avatarUrl ? { thumbnail: { url: avatarUrl } } : {}),
    ...(fields.length ? { fields } : {}),
    footer: { text: 'Départ à 0 · Bronze, Argent, Or, Platine, Diamant, Champion (top 3)' },
  });
}

function leaderboardMessage(key) {
  const game = GAMES.find((g) => g.key === key) || GAMES[0];
  return duel.leaderboardMessage(duel.load(game.file()), { title: `🏆 Classement · ${game.icon} ${game.label}`, empty: game.empty });
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Ton Elo (ou celui d\'un membre) sur tous les jeux classés',
    dm_permission: false,
    options: [
      { type: 6, name: 'membre', description: 'Par défaut, toi', required: false },
      { type: 3, name: 'classement', description: 'Voir le top 10 d\'un jeu', required: false, choices: GAMES.map((g) => ({ name: `${g.icon} ${g.label}`, value: g.key })) },
    ],
  };
}

module.exports = { COMMAND_NAME, GAMES, profileMessage, leaderboardMessage, commandPayload };
