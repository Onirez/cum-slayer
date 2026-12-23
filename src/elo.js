'use strict';
// /elo : l'Elo d'un membre sur tous les jeux classés + l'Elo général, le top 10 d'un jeu ou du général, le palmarès des saisons.
// Les jeux sont déclarés dans src/games.js ; les récompenses et les saisons dans src/ranked.js et src/seasons.js.
const duel = require('./duel');
const economy = require('./economy');
const games = require('./games');
const seasons = require('./seasons');

const COMMAND_NAME = 'elo';
const PALMARES = 'palmares';
const NO_PING = { parse: [] };
const MEDALS = ['🥇', '🥈', '🥉'];
const msg = (embed) => ({ content: '', embeds: [embed], components: [], allowed_mentions: NO_PING });
const seasonLine = (now) => `Saison **${seasons.seasonKey(now)}** · se termine <t:${Math.floor(seasons.nextSeasonStart(now) / 1000)}:R>`;

// Bilan V / N / D (les nulles seulement pour les jeux qui en ont).
const recordText = (game, p, sep) => (game.draws ? `${p.wins}V${sep}${p.draws || 0}N${sep}${p.losses}D` : `${p.wins}V${sep}${p.losses}D`);
// Une ligne par classement où le membre figure : général d'abord, puis chaque jeu joué.
function profileField(game, userId) {
  const doc = duel.load(game.file());
  const p = doc.players[userId];
  if (!p) return null;
  const pos = duel.position(doc, userId);
  const record = recordText(game, p, ' · ');
  const left = duel.PLACEMENT_GAMES - p.games;
  return {
    name: `${game.icon} ${game.label}`,
    value: [`${duel.tag(duel.rankFor(p.elo, pos))} · **${p.elo} Elo**${pos ? ` · #${pos}` : ''}`, `${record} · ${p.games} ${game.unit}${p.games > 1 ? 's' : ''}${left > 0 ? ` · placement : encore ${left}` : ''}`, duel.rankBar(p.elo)].join('\n'),
  };
}
function profileMessage(userId, avatarUrl = null, now = Date.now()) {
  seasons.ensure(now);
  const fields = [games.GENERAL, ...games.GAMES].map((g) => profileField(g, userId)).filter(Boolean);
  const intro = fields.length ? `<@${userId}>` : `<@${userId}> n'a encore joué à aucun jeu classé cette saison.\nEssaie \`/duel\` : pierre-feuille-ciseaux, échecs ou puissance 4.`;
  return msg({
    color: 0x5865f2,
    title: '📊 Elo',
    description: `${intro}\n\n${seasonLine(now)}`,
    ...(avatarUrl ? { thumbnail: { url: avatarUrl } } : {}),
    ...(fields.length ? { fields } : {}),
    footer: { text: 'Départ à 0 chaque saison · Bronze, Argent, Or, Platine, Diamant, Champion (top 3)' },
  });
}

// Palmarès de la dernière saison terminée : le podium de chaque classement.
function palmaresMessage(now = Date.now()) {
  seasons.ensure(now);
  const last = seasons.lastClosed();
  if (!last) return msg({ color: 0xfee75c, title: '🏅 Palmarès des saisons', description: `Aucune saison terminée pour le moment.\n\n${seasonLine(now)}\nÀ la fin du mois, le podium de chaque classement gagne des ${economy.unit()}.` });
  const fields = [games.GENERAL, ...games.GAMES].map((game) => {
    const rows = (last.games[game.key] || []).slice(0, 3);
    return { name: `${game.icon} ${game.label}`, value: rows.length ? rows.map((p, i) => `${MEDALS[i]} <@${p.id}> · **${p.elo} Elo** · ${recordText(game, p, '/')}`).join('\n') : 'Personne n\'a joué.' };
  });
  return msg({ color: 0xfee75c, title: `🏅 Palmarès · saison ${last.season}`, description: `${seasonLine(now)}\nPodiums récompensés en ${economy.unit()} (5 parties minimum).`, fields });
}

// Top 10 d'un jeu (ou du général) de la saison en cours ; PALMARES renvoie le palmarès.
function leaderboardMessage(key, now = Date.now(), viewerId = null) {
  if (key === PALMARES) return palmaresMessage(now);
  seasons.ensure(now);
  const game = games.byKey(key) || games.GAMES[0];
  return duel.leaderboardMessage(duel.load(game.file()), { title: `🏆 Classement · ${game.icon} ${game.label}`, empty: game.empty, footer: `Saison ${seasons.seasonKey(now)} · Top 10`, draws: game.draws, viewerId });
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Ton Elo (ou celui d\'un membre), les classements et le palmarès des saisons',
    dm_permission: false,
    options: [
      { type: 6, name: 'membre', description: 'Par défaut, toi', required: false },
      {
        type: 3, name: 'classement', description: 'Voir un top 10 ou le palmarès des saisons', required: false,
        choices: [games.GENERAL, ...games.GAMES].map((g) => ({ name: `${g.icon} ${g.label}`, value: g.key })).concat([{ name: '🏅 Palmarès des saisons', value: PALMARES }]),
      },
    ],
  };
}

module.exports = { COMMAND_NAME, GAMES: games.GAMES, profileMessage, leaderboardMessage, palmaresMessage, commandPayload };
