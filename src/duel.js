'use strict';
// /duel : pierre-feuille-ciseaux entre deux membres, directement dans le salon (boutons secrets, jamais en DM),
// Une partie : premier à 2 manches. Les parties en cours vivent en mémoire ; le vainqueur et
// le perdant touchent des ROY (src/ranked.js). Mise en ROY facultative entre les deux joueurs (src/duel_stakes.js). Pas de modèle, pas de
// Discord ici : slash_handlers.js applique les messages.
const phrases = require('./duel_phrases');
const appEmojis = require('./app_emojis');
const economy = require('./economy');
const { newId, createTable } = require('./game_table');
const stakes = require('./duel_stakes');
const ranked = require('./ranked');
const { LEVELS: AI_LEVELS } = require('./echecs_ai'); // les niveaux de l'IA (facile, moyen, difficile) sont communs aux jeux

const COMMAND_NAME = 'duel';
const BUTTON_RE = /^duel:(acc|ref|mv|again):([a-f0-9]{8})(?::([pfc]))?$/;

const WIN_ROUNDS = 2;
const MAX_ROUNDS = 6; // manches nulles comprises
const CHALLENGE_MS = 120_000;
const ROUND_MS = 90_000;
const COOLDOWN_MS = 20_000;
const REMATCH_MS = 30 * 60_000; // « Rejouer » sur un duel fini

const MOVES = {
  p: { label: 'Pierre', key: 'duel_pierre', beats: 'c' },
  f: { label: 'Feuille', key: 'duel_feuille', beats: 'p' },
  c: { label: 'Ciseaux', key: 'duel_ciseaux', beats: 'f' },
};
// ---------- emojis d'application ----------
// Les images sont dans assets/duel-emojis/<clé>.png et publiées une fois sur l'application avec scripts/duel_emojis.js.
// Le pont charge la liste au démarrage (setEmojis) ; sans emoji d'application, on retombe sur les emojis standard.
const FALLBACK = {
  duel_pierre: '🪨', duel_feuille: '📄', duel_ciseaux: '✂️',
  duel_epees: '⚔️', duel_vs: '🆚',
};
const EMOJI_KEYS = Object.keys(FALLBACK);
const setEmojis = appEmojis.set;
const emoji = (key) => appEmojis.markup(key, FALLBACK[key]);
const buttonEmoji = (key) => appEmojis.button(key, FALLBACK[key]);

// ---------- parties en cours (mémoire) ----------
const table = createTable((g) => [g.a, g.b]); // id -> partie (src/game_table.js)
const games = table.games;
const { get, busy, of, live } = table;
const finished = new Map(); // id -> duel joué jusqu'au bout (pour « Rejouer »)
const resetForTests = () => { table.reset(); finished.clear(); };
// Fin d'un duel : sorti de la table, mais l'objet garde son résultat (le site le montre, site/duels.js). kind : manches, temps
// (forfait), nulles, vide (personne n'a joué), refus, annule, expire.
function close(g, kind, winner = null) { games.delete(g.id); g.state = 'done'; g.result = { kind, winner }; }
const ended = (g, now) => finished.set(g.id, { a: g.a, b: g.b, names: g.names, channelId: g.channelId, stake: g.stake ? g.stake.amount : 0, endedAt: now });

// stake : mise de chaque joueur en ROY (0 = sans mise), débitée tout de suite au défieur.
function challenge({ channelId, a, b, names = null, now = Date.now(), stake = 0 }) {
  if (a === b) return { ok: false, reason: 'self' };
  if (busy(a) || busy(b)) return { ok: false, reason: 'busy' };
  const g = { id: newId(), channelId, a, b, state: 'pending', score: { [a]: 0, [b]: 0 }, rounds: 0, moves: {}, history: [], names, deadline: now + CHALLENGE_MS, message: null };
  const st = stakes.open(g, stake);
  if (!st.ok) return st;
  games.set(g.id, g);
  return { ok: true, game: g };
}

function accept(id, userId, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'pending') return { ok: false, reason: 'gone' };
  if (userId !== g.b) return { ok: false, reason: 'not_target' };
  const st = stakes.join(g);
  if (!st.ok) return st;
  g.state = 'playing'; g.rounds = 1; g.moves = {}; g.deadline = now + ROUND_MS;
  return { ok: true, game: g };
}
// « Rejouer » : l'un des deux joueurs d'un duel fini défie l'autre à nouveau (il doit encore accepter).
function rematch(id, userId, now = Date.now()) {
  const f = finished.get(id);
  if (!f || now - f.endedAt > REMATCH_MS) return { ok: false, reason: 'gone' };
  if (userId !== f.a && userId !== f.b) return { ok: false, reason: 'not_player' };
  const res = challenge({ channelId: f.channelId, a: userId, b: userId === f.a ? f.b : f.a, names: f.names, now, stake: f.stake });
  if (res.ok) finished.delete(id);
  return res;
}

// Le défié refuse, ou le défieur retire son défi (cancelled).
function refuse(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'pending') return { ok: false, reason: 'gone' };
  if (userId !== g.b && userId !== g.a) return { ok: false, reason: 'not_target' };
  close(g, userId === g.a ? 'annule' : 'refus');
  stakes.settle(g);
  return { ok: true, game: g, cancelled: userId === g.a };
}

// Un coup. status : 'waiting' (l'autre n'a pas joué), 'tie' / 'round' (manche suivante), 'done' (duel fini).
function move(id, userId, m, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  if (userId !== g.a && userId !== g.b) return { ok: false, reason: 'not_player' };
  if (!MOVES[m]) return { ok: false, reason: 'bad_move' };
  if (g.moves[userId]) return { ok: false, reason: 'already' };
  g.moves[userId] = m;
  if (!g.moves[g.a] || !g.moves[g.b]) return { ok: true, status: 'waiting', game: g };
  const ma = g.moves[g.a]; const mb = g.moves[g.b];
  g.moves = {};
  let roundWinner = null;
  if (ma !== mb) roundWinner = MOVES[ma].beats === mb ? g.a : g.b;
  g.history.push({ [g.a]: ma, [g.b]: mb, w: roundWinner });
  if (roundWinner) g.score[roundWinner] += 1;
  const winner = [g.a, g.b].find((u) => g.score[u] >= WIN_ROUNDS) || null;
  if (winner) return { ok: true, status: 'done', game: g, roundWinner, winner, loser: winner === g.a ? g.b : g.a, ...finish(g, winner, now) };
  if (g.rounds >= MAX_ROUNDS) { close(g, 'nulles'); ended(g, now); stakes.settle(g); return { ok: true, status: 'draw', game: g, roundWinner }; }
  g.rounds += 1; g.deadline = now + ROUND_MS;
  return { ok: true, status: roundWinner ? 'round' : 'tie', game: g, roundWinner };
}
function finish(g, winner, now, kind = 'manches') {
  close(g, kind, winner);
  ended(g, now);
  const loser = winner === g.a ? g.b : g.a;
  stakes.settle(g, winner);
  g.reward = ranked.record('duel', winner, loser, { now });
  return { result: g.reward };
}

// Parties dont le délai est dépassé. Un seul coup joué = forfait de l'autre ; aucun = annulé ; défi sans réponse = expiré.
function sweep(now = Date.now()) {
  const out = [];
  for (const [id, f] of finished) if (now - f.endedAt > REMATCH_MS) finished.delete(id);
  for (const g of [...games.values()]) {
    if (now < g.deadline) continue;
    if (g.state === 'pending') { close(g, 'expire'); stakes.settle(g); out.push({ game: g, kind: 'expired' }); continue; }
    const played = [g.a, g.b].filter((u) => g.moves[u]);
    if (played.length === 1) {
      const winner = played[0];
      out.push({ game: g, kind: 'forfeit', winner, loser: winner === g.a ? g.b : g.a, result: finish(g, winner, now, 'temps').result });
    } else { close(g, 'vide'); stakes.settle(g); out.push({ game: g, kind: 'cancelled' }); }
  }
  return out;
}

// ---------- messages (embeds) ----------
const mention = (id) => `<@${id}>`;
const NO_PING = { parse: [] };
const COLOR = { challenge: 0xed4245, round: 0x5865f2, waiting: 0xfaa61a, win: 0x57f287, grey: 0x4f545c };
// Dans le duel on écrit les noms en gras (une seule mention par message, celle du défi) ; repli sur la mention.
const who = (g, id) => (g.names && g.names[id] ? `**${g.names[id]}**` : mention(id));
const plain = (g, id) => (g.names && g.names[id]) || mention(id);
const unix = (ms) => Math.floor(ms / 1000);

// Blocs séparés par une ligne vide (les champs d'embed étaient trop serrés).
const blocks = (...parts) => parts.filter(Boolean).join('\n\n');
const msg = (embed, components = [], allowed = NO_PING) => ({ content: '', embeds: [embed], components, allowed_mentions: allowed });

const againButton = (g) => [{ type: 1, components: [{ type: 2, style: 1, label: 'Rejouer', emoji: { name: '🔁' }, custom_id: `duel:again:${g.id}` }, ...economy.siteButtons('pfc')] }];

function moveButtons(g, off = false) {
  return [{ type: 1, components: [...Object.entries(MOVES).map(([k, v]) => ({
    type: 2, style: 2, label: v.label, emoji: buttonEmoji(v.key), custom_id: `duel:mv:${g.id}:${k}`, disabled: off,
  })), ...economy.siteButtons('pfc')] }];
}

// Défi : la mention du défié est dans le contenu (c'est elle qui le notifie), l'embed attend sa réponse.
function challengeMessage(g) {
  return {
    content: `${mention(g.b)}, on te défie !`,
    embeds: [{
      color: COLOR.challenge,
      title: '⚔️ Défi de duel',
      description: blocks(
        `${who(g, g.a)} défie ${who(g, g.b)} au **pierre-feuille-ciseaux**.`,
        `🎯 Premier à **${WIN_ROUNDS}** manches\n🪙 ${economy.UNIT} à la clé${g.stake ? `\n${stakes.line(g)}` : ''}\n⏱️ Réponse <t:${unix(g.deadline)}:R>`,
        `_${plain(g, g.b)}, accepte ou dégonfle-toi avec les boutons._`,
      ),
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: 'Accepter', emoji: buttonEmoji('duel_epees'), custom_id: `duel:acc:${g.id}` },
      { type: 2, style: 4, label: 'Refuser', emoji: { name: '🏳️' }, custom_id: `duel:ref:${g.id}` },
      ...economy.siteButtons('pfc'),
    ] }],
    allowed_mentions: { users: [g.b] },
  };
}

// Manches jouées, une par ligne.
function historyBlock(g, title, list = g.history) {
  if (!list.length) return '';
  const from = g.history.length - list.length;
  return `**${title}**\n${list.map((h, i) => `\`${from + i + 1}\` ${emoji(MOVES[h[g.a]].key)} ${plain(g, g.a)} ${emoji('duel_vs')} ${plain(g, g.b)} ${emoji(MOVES[h[g.b]].key)} → ${h.w ? `**${plain(g, h.w)}**` : 'égalité'}`).join('\n')}`;
}
const scoreBoard = (g) => `**${plain(g, g.a)}**  \`${g.score[g.a]}\` – \`${g.score[g.b]}\`  **${plain(g, g.b)}**`;
const status = (g, id) => (g.moves[id] ? `✅ **${plain(g, id)}** a joué` : `⏳ **${plain(g, id)}** n'a pas encore joué`);

// Une manche en cours. note = ce qui vient de se passer à la manche précédente (coups révélés + commentaire).
function roundMessage(g, note = g.lastNote || '') {
  g.lastNote = note; // la mise à jour « a joué » réaffiche la même note
  const played = [g.a, g.b].filter((id) => g.moves[id]);
  const waiting = [g.a, g.b].find((id) => !g.moves[id]);
  const title = played.length === 1 ? `⚔️ Manche ${g.rounds} · on attend ${plain(g, waiting)}` : `⚔️ Manche ${g.rounds} · à vous de jouer`;
  const last = g.history[g.history.length - 1];
  const lastBlock = last ? `**Dernière manche**\n> ${emoji(MOVES[last[g.a]].key)} ${plain(g, g.a)} ${emoji('duel_vs')} ${plain(g, g.b)} ${emoji(MOVES[last[g.b]].key)}\n> ${note}` : '';
  return msg({
    color: played.length === 1 ? COLOR.waiting : COLOR.round,
    title,
    description: blocks(
      scoreBoard(g),
      lastBlock,
      `${status(g, g.a)}\n${status(g, g.b)}`,
      historyBlock(g, 'Manches précédentes', g.history.slice(0, -1)),
      `Choisis ton coup avec les boutons, **personne ne le voit**.\n⏱️ Fin de la manche <t:${unix(g.deadline)}:R>`,
    ),
    footer: { text: `Premier à ${WIN_ROUNDS} manches · égalité = on rejoue${g.stake ? ` · mise ${economy.fmt(g.stake.amount)} ${economy.UNIT} chacun` : ''}` },
  }, moveButtons(g));
}

function afterMove(res, rand = Math.random) {
  const g = res.game;
  if (res.status === 'tie') return roundMessage(g, `🤝 ${phrases.pick(phrases.TIE, rand)}`);
  if (res.status === 'round') {
    const w = res.roundWinner; const l = w === g.a ? g.b : g.a;
    return roundMessage(g, `🔥 ${phrases.fill(phrases.pick(phrases.ROUND_WIN, rand), { w: who(g, w), l: who(g, l) })}`);
  }
  if (res.status === 'draw') {
    return msg({ color: COLOR.grey, title: '🤝 Duel annulé', description: blocks('Trop de manches nulles. Aucun point en jeu.', stakes.result(g, (id) => who(g, id)), historyBlock(g, 'Manches jouées')) }, againButton(g));
  }
  return doneMessage(g, res, phrases.MATCH_WIN, rand);
}

function doneMessage(g, res, pool, rand = Math.random) {
  const vars = { w: who(g, res.winner), l: who(g, res.loser) };
  const r = res.result;
  const parts = [scoreBoard(g), phrases.fill(phrases.pick(pool, rand), vars), stakes.result(g, (id) => who(g, id)), historyBlock(g, 'Manches jouées')];
  if (r) parts.push(ranked.rewardText(r, res.winner, res.loser, { name: (id) => `**${plain(g, id)}**` }));
  return msg({ color: COLOR.win, title: `🏁 ${plain(g, res.winner)} remporte le duel`, description: blocks(...parts) }, againButton(g));
}

function sweepMessage(item, rand = Math.random) {
  const g = item.game;
  const vars = { t: who(g, g.b), c: who(g, g.a) };
  const back = stakes.result(g, (id) => who(g, id));
  if (item.kind === 'expired') return msg({ color: COLOR.grey, title: '⌛ Défi expiré', description: blocks(phrases.fill(phrases.pick(phrases.EXPIRED, rand), vars), back) });
  if (item.kind === 'cancelled') return msg({ color: COLOR.grey, title: '⌛ Duel annulé', description: blocks(phrases.NO_FIGHT, back) });
  return doneMessage(g, item, phrases.FORFEIT, rand);
}
function declinedMessage(g, rand = Math.random, cancelled = false) {
  const back = stakes.result(g, (id) => who(g, id));
  if (cancelled) return msg({ color: COLOR.grey, title: '✖️ Défi retiré', description: blocks(`${who(g, g.a)} retire son défi. ${who(g, g.b)} peut souffler.`, back) });
  return msg({ color: COLOR.grey, title: '🏳️ Défi refusé', description: blocks(phrases.fill(phrases.pick(phrases.DECLINED, rand), { t: who(g, g.b), c: who(g, g.a) }), back) });
}

// Jeux proposés par /duel : « pfc » est joué ici (src/duel.js), les autres dans leur module (src/echecs.js, src/puissance4.js).
const GAMES = [{ value: 'pfc', label: '✊ Pierre-feuille-ciseaux' }, { value: 'echecs', label: '♟️ Échecs' }, { value: 'puissance4', label: '🔴 Puissance 4' }];

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Défie un membre (ou l\'IA du bot) à un jeu, pour des ROY',
    dm_permission: false,
    options: [
      { type: 6, name: 'membre', description: 'Ton adversaire (échecs, puissance 4 : vide = l\'IA du bot, sans ROY)', required: false },
      { type: 3, name: 'jeu', description: 'Le jeu (par défaut : pierre-feuille-ciseaux)', required: false, choices: GAMES.map((g) => ({ name: g.label, value: g.value })) },
      { type: 3, name: 'niveau', description: 'Contre l\'IA : son niveau (par défaut : moyen)', required: false, choices: Object.entries(AI_LEVELS).map(([value, l]) => ({ name: l.label, value })) },
      { type: 3, name: 'couleur', description: 'Contre l\'IA : qui commence (par défaut : toi)', required: false, choices: [{ name: 'Je commence (blancs / rouge)', value: 'w' }, { name: 'L\'IA commence (noirs / jaune)', value: 'b' }, { name: 'Au hasard', value: 'r' }] },
      { type: 4, name: 'mise', description: `Contre un membre : ta mise en ${economy.UNIT}, il mise pareil, le gagnant empoche tout (${stakes.MIN} à ${economy.fmt(stakes.MAX)})`, required: false, min_value: stakes.MIN, max_value: stakes.MAX },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, COOLDOWN_MS, MAX_ROUNDS, MOVES, EMOJI_KEYS, setEmojis, emoji,
  WIN_ROUNDS, challenge, rematch, get, accept, refuse, move, sweep, busy, of, live, resetForTests,
  challengeMessage, roundMessage, afterMove, sweepMessage, declinedMessage, commandPayload, moveButtons,
};
