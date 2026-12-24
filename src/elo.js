'use strict';
// /elo : l'Elo d'un membre sur tous les jeux classés + l'Elo général, ou le top 10 d'un jeu ou du général.
// Les jeux sont déclarés dans src/games.js, les récompenses dans src/ranked.js.
const duel = require('./duel');
const games = require('./games');

const COMMAND_NAME = 'elo';
const NO_PING = { parse: [] };
const msg = (embed) => ({ content: '', embeds: [embed], components: [], allowed_mentions: NO_PING });

// Bilan V / N / D (les nulles seulement pour les jeux qui en ont).
const recordText = (game, p) => (game.draws ? `${p.wins}V · ${p.draws || 0}N · ${p.losses}D` : `${p.wins}V · ${p.losses}D`);
// Une ligne par classement où le membre figure : général d'abord, puis chaque jeu joué.
function profileField(game, userId) {
  const doc = duel.load(game.file());
  const p = doc.players[userId];
  if (!p) return null;
  const pos = duel.position(doc, userId);
  const left = duel.PLACEMENT_GAMES - p.games;
  return {
    name: `${game.icon} ${game.label}`,
    value: [`${duel.tag(duel.rankFor(p.elo, pos))} · **${p.elo} Elo**${pos ? ` · #${pos}` : ''}`, `${recordText(game, p)} · ${p.games} ${game.unit}${p.games > 1 ? 's' : ''}${left > 0 ? ` · placement : encore ${left}` : ''}`, duel.rankBar(p.elo)].join('\n'),
  };
}
function profileMessage(userId, avatarUrl = null) {
  const fields = [games.GENERAL, ...games.GAMES].map((g) => profileField(g, userId)).filter(Boolean);
  const intro = fields.length ? `<@${userId}>` : `<@${userId}> n'a encore joué à aucun jeu classé.\nEssaie \`/duel\` : pierre-feuille-ciseaux, échecs ou puissance 4.`;
  return msg({
    color: 0x5865f2,
    title: '📊 Elo',
    description: intro,
    ...(avatarUrl ? { thumbnail: { url: avatarUrl } } : {}),
    ...(fields.length ? { fields } : {}),
    footer: { text: 'Départ à 0 · Bronze, Argent, Or, Platine, Diamant, Champion (top 3)' },
  });
}

// Top 10 d'un jeu (ou du général).
function leaderboardMessage(key, viewerId = null) {
  const game = games.byKey(key) || games.GAMES[0];
  return duel.leaderboardMessage(duel.load(game.file()), { title: `🏆 Classement · ${game.icon} ${game.label}`, empty: game.empty, footer: 'Top 10', draws: game.draws, viewerId });
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Ton Elo (ou celui d\'un membre) et les classements',
    dm_permission: false,
    options: [
      { type: 6, name: 'membre', description: 'Par défaut, toi', required: false },
      {
        type: 3, name: 'classement', description: 'Voir un top 10', required: false,
        choices: [games.GENERAL, ...games.GAMES].map((g) => ({ name: `${g.icon} ${g.label}`, value: g.key })),
      },
    ],
  };
}

module.exports = { COMMAND_NAME, GAMES: games.GAMES, profileMessage, leaderboardMessage, commandPayload };
