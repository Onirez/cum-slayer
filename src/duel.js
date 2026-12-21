'use strict';
// /duel : pierre-feuille-ciseaux entre deux membres, directement dans le salon (boutons secrets, jamais en DM),
// classé à l'Elo. Une partie : premier à 2 manches. Les parties en cours vivent en mémoire ; les scores
// sont dans data/duel.json. Pas de modèle, pas de Discord ici : slash_handlers.js applique les messages.
const path = require('path');
const dataIo = require('./data_io');
const phrases = require('./duel_phrases');
const config = require('./config');

const COMMAND_NAME = 'duel';
const BUTTON_RE = /^duel:(acc|ref|mv):([a-f0-9]{8})(?::([pfc]))?$/;

const ELO_START = 0;
const K = 32;
const K_PLACEMENT = 48;
const PLACEMENT_GAMES = 10;
const WIN_ROUNDS = 2;
const MAX_ROUNDS = 6; // manches nulles comprises
const PAIR_RANKED_PER_DAY = 3;
const CHALLENGE_MS = 120_000;
const ROUND_MS = 90_000;
const COOLDOWN_MS = 20_000;
const TOP = 10;

const MOVES = { p: { label: 'Pierre', emoji: '🪨', beats: 'c' }, f: { label: 'Feuille', emoji: '📄', beats: 'p' }, c: { label: 'Ciseaux', emoji: '✂️', beats: 'f' } };
const RANKS = [
  { name: 'Diamant', min: 800, emoji: '💎' },
  { name: 'Platine', min: 500, emoji: '🔷' },
  { name: 'Or', min: 250, emoji: '🥇' },
  { name: 'Argent', min: 100, emoji: '🥈' },
  { name: 'Bronze', min: 0, emoji: '🥉' },
];
const CHAMPION = { name: 'Champion', emoji: '👑' };

function duelFile() { return process.env.DUEL_FILE || path.join(config.DATA_DIR, 'duel.json'); }

// ---------- Elo ----------
function expected(ra, rb) { return 1 / (1 + 10 ** ((rb - ra) / 400)); }
function kFor(player) { return (player.games || 0) < PLACEMENT_GAMES ? K_PLACEMENT : K; }
function eloChange(player, opponent, score) {
  return Math.round(kFor(player) * (score - expected(player.elo, opponent.elo)));
}
function rankFor(elo, position = null) {
  if (position !== null && position <= 3 && elo >= RANKS[0].min) return CHAMPION;
  return RANKS.find((r) => elo >= r.min) || RANKS[RANKS.length - 1];
}

// ---------- scores ----------
function load() {
  const doc = dataIo.readJson(duelFile(), null);
  return {
    players: doc && typeof doc.players === 'object' && doc.players ? doc.players : {},
    pairs: doc && typeof doc.pairs === 'object' && doc.pairs ? doc.pairs : {},
  };
}
function save(doc) { dataIo.writeJsonAtomic(duelFile(), doc, { space: 1 }); }
const fresh = () => ({ elo: ELO_START, wins: 0, losses: 0, games: 0, streak: 0 });
const day = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

function ladder(doc = load()) {
  return Object.entries(doc.players)
    .map(([id, p]) => ({ id, ...p }))
    .sort((a, b) => b.elo - a.elo || b.wins - a.wins || a.id.localeCompare(b.id));
}
function position(doc, id) { return ladder(doc).findIndex((p) => p.id === id) + 1 || null; }

// Applique le résultat d'un duel. Au-delà de PAIR_RANKED_PER_DAY duels par jour pour le même duo, il ne compte plus.
function recordResult(winnerId, loserId, now = Date.now()) {
  const doc = load();
  const key = [winnerId, loserId].sort().join(':');
  const d = day(now);
  const pair = doc.pairs[key] && doc.pairs[key].day === d ? doc.pairs[key] : { day: d, n: 0 };
  if (pair.n >= PAIR_RANKED_PER_DAY) return { ranked: false };
  pair.n += 1;
  doc.pairs[key] = pair;
  const w = doc.players[winnerId] || fresh();
  const l = doc.players[loserId] || fresh();
  const before = { w: rankFor(w.elo, position(doc, winnerId)), l: rankFor(l.elo, position(doc, loserId)) };
  const gain = eloChange(w, l, 1);
  const loss = eloChange(l, w, 0);
  const lossApplied = l.elo - Math.max(0, l.elo + loss);
  w.elo = Math.max(0, w.elo + gain); w.wins += 1; w.games += 1; w.streak = Math.max(0, w.streak) + 1;
  l.elo = Math.max(0, l.elo + loss); l.losses += 1; l.games += 1; l.streak = 0;
  doc.players[winnerId] = w; doc.players[loserId] = l;
  save(doc);
  const after = { w: rankFor(w.elo, position(doc, winnerId)), l: rankFor(l.elo, position(doc, loserId)) };
  return { ranked: true, gain, loss: lossApplied, winner: w, loser: l, before, after };
}

// ---------- parties en cours (mémoire) ----------
const games = new Map(); // id -> game
let seq = 0;
const newId = () => (Date.now().toString(16) + (seq++).toString(16)).slice(-8).padStart(8, '0');
function resetForTests() { games.clear(); seq = 0; }
function busy(userId) { return [...games.values()].some((g) => g.a === userId || g.b === userId); }

function challenge({ channelId, a, b, names = null, now = Date.now() }) {
  if (a === b) return { ok: false, reason: 'self' };
  if (busy(a) || busy(b)) return { ok: false, reason: 'busy' };
  const g = { id: newId(), channelId, a, b, state: 'pending', score: { [a]: 0, [b]: 0 }, rounds: 0, moves: {}, history: [], names, deadline: now + CHALLENGE_MS, message: null };
  games.set(g.id, g);
  return { ok: true, game: g };
}
const get = (id) => games.get(id) || null;

function accept(id, userId, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'pending') return { ok: false, reason: 'gone' };
  if (userId !== g.b) return { ok: false, reason: 'not_target' };
  g.state = 'playing'; g.rounds = 1; g.moves = {}; g.deadline = now + ROUND_MS;
  return { ok: true, game: g };
}
function refuse(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'pending') return { ok: false, reason: 'gone' };
  if (userId !== g.b) return { ok: false, reason: 'not_target' };
  games.delete(id);
  return { ok: true, game: g };
}

// Un coup. status : 'waiting' (l'autre n'a pas joué), 'tie' / 'round' (manche suivante), 'done' (duel fini).
function move(id, userId, m, now = Date.now(), rand = Math.random) {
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
  if (g.rounds >= MAX_ROUNDS) { games.delete(g.id); return { ok: true, status: 'draw', game: g, roundWinner }; }
  g.rounds += 1; g.deadline = now + ROUND_MS;
  return { ok: true, status: roundWinner ? 'round' : 'tie', game: g, roundWinner };
}
function finish(g, winner, now) {
  games.delete(g.id);
  const loser = winner === g.a ? g.b : g.a;
  return { result: recordResult(winner, loser, now) };
}

// Parties dont le délai est dépassé. Un seul coup joué = forfait de l'autre ; aucun = annulé ; défi sans réponse = expiré.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...games.values()]) {
    if (now < g.deadline) continue;
    if (g.state === 'pending') { games.delete(g.id); out.push({ game: g, kind: 'expired' }); continue; }
    const played = [g.a, g.b].filter((u) => g.moves[u]);
    if (played.length === 1) {
      const winner = played[0];
      out.push({ game: g, kind: 'forfeit', winner, loser: winner === g.a ? g.b : g.a, result: finish(g, winner, now).result });
    } else { games.delete(g.id); out.push({ game: g, kind: 'cancelled' }); }
  }
  return out;
}

// ---------- messages ----------
const mention = (id) => `<@${id}>`;
const eloText = (p) => `${p.elo} Elo`;
const tag = (r) => `${r.emoji} ${r.name}`;
const NO_PING = { parse: [] };
// Dans le duel on écrit les noms en gras (une seule mention par message, celle du défi) ; repli sur la mention.
const who = (g, id) => (g.names && g.names[id] ? `**${g.names[id]}**` : mention(id));

function moveButtons(g, off = false) {
  return [{ type: 1, components: Object.entries(MOVES).map(([k, v]) => ({
    type: 2, style: 2, label: v.label, emoji: { name: v.emoji }, custom_id: `duel:mv:${g.id}:${k}`, disabled: off,
  })) }];
}
function challengeMessage(g) {
  // Le contenu mentionne le défié (c'est lui qui est notifié) ; l'embed porte le défi et attend sa réponse.
  return {
    content: `${mention(g.b)}, on te défie !`,
    embeds: [{
      title: '⚔️ Défi de duel',
      description: `${mention(g.a)} défie ${mention(g.b)} au pierre-feuille-ciseaux.\nPremier à 2 manches, classé à l'Elo.\n\n${mention(g.b)}, accepte ou dégonfle-toi avec les boutons ci-dessous.`,
      color: 0xed4245,
      footer: { text: 'Sans réponse sous 2 minutes, le défi expire' },
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: 'Accepter', custom_id: `duel:acc:${g.id}` },
      { type: 2, style: 4, label: 'Refuser', custom_id: `duel:ref:${g.id}` },
    ] }],
    allowed_mentions: { users: [g.b] },
  };
}
function scoreLine(g) { return `${who(g, g.a)} **${g.score[g.a]}** – **${g.score[g.b]}** ${who(g, g.b)}`; }
function roundMessage(g, note = '') {
  return {
    content: `${note ? `${note}\n` : ''}⚔️ ${scoreLine(g)}\n**Manche ${g.rounds}** : choisissez, personne ne voit votre coup (90 s).`,
    embeds: [], components: moveButtons(g), allowed_mentions: NO_PING,
  };
}
// Toutes les manches jouées, pour que chacun voie ce qui a compté (le message est remplacé à chaque manche).
function revealLine(g) {
  return g.history.map((h, i) => `Manche ${i + 1} : ${MOVES[h[g.a]].emoji} ${who(g, g.a)} vs ${who(g, g.b)} ${MOVES[h[g.b]].emoji} → ${h.w ? `point ${who(g, h.w)}` : 'égalité'}`).join('\n');
}
function afterMove(res, rand = Math.random) {
  const g = res.game;
  if (res.status === 'tie') return roundMessage(g, `${revealLine(g)}\n${phrases.pick(phrases.TIE, rand)}`);
  if (res.status === 'round') {
    const w = res.roundWinner; const l = w === g.a ? g.b : g.a;
    return roundMessage(g, `${revealLine(g)}\n${phrases.fill(phrases.pick(phrases.ROUND_WIN, rand), { w: who(g, w), l: who(g, l) })}`);
  }
  if (res.status === 'draw') return { content: `${revealLine(g)}\nTrop de manches nulles, duel annulé. Aucun point en jeu.`, embeds: [], components: [], allowed_mentions: NO_PING };
  return doneMessage(g, res, `${revealLine(g)}\n`, phrases.MATCH_WIN, rand);
}
function doneMessage(g, res, intro, pool, rand = Math.random) {
  const vars = { w: who(g, res.winner), l: who(g, res.loser) };
  let text = `${intro}🏁 ${phrases.fill(phrases.pick(pool, rand), vars)} (${scoreLine(g)})`;
  const r = res.result;
  if (r && r.ranked) {
    text += `\n📈 ${who(g, res.winner)} **+${r.gain}** → ${eloText(r.winner)} (${tag(r.after.w)})`;
    text += `\n📉 ${who(g, res.loser)} **${r.loss ? `-${r.loss}` : '±0'}** → ${eloText(r.loser)} (${tag(r.after.l)})`;
    if (r.after.w.name !== r.before.w.name) text += `\n🎉 ${who(g, res.winner)} passe ${tag(r.after.w)} !`;
    if (r.after.l.name !== r.before.l.name) text += `\n🔻 ${who(g, res.loser)} tombe ${tag(r.after.l)}.`;
  } else if (r) text += `\n(Ce duo a déjà fait ${PAIR_RANKED_PER_DAY} duels classés aujourd'hui : celui-ci ne compte pas.)`;
  return { content: text, embeds: [], components: [], allowed_mentions: NO_PING };
}
function sweepMessage(item, rand = Math.random) {
  const g = item.game;
  if (item.kind === 'expired') return { content: phrases.fill(phrases.pick(phrases.EXPIRED, rand), { t: who(g, g.b), c: who(g, g.a) }), embeds: [], components: [], allowed_mentions: NO_PING };
  if (item.kind === 'cancelled') return { content: phrases.NO_FIGHT, embeds: [], components: [], allowed_mentions: NO_PING };
  return doneMessage(g, item, g.history.length ? `${revealLine(g)}\n` : '', phrases.FORFEIT, rand);
}
function declinedMessage(g, rand = Math.random) {
  return { content: phrases.fill(phrases.pick(phrases.DECLINED, rand), { t: who(g, g.b), c: who(g, g.a) }), embeds: [], components: [], allowed_mentions: NO_PING };
}

function leaderboardText(doc = load()) {
  const rows = ladder(doc).slice(0, TOP);
  if (!rows.length) return 'Aucun duel classé pour le moment. `/duel defier` pour ouvrir le bal.';
  return `🏆 **Classement des duels**\n${rows.map((p, i) => `${i + 1}. ${tag(rankFor(p.elo, i + 1))} ${mention(p.id)} : ${eloText(p)} (${p.wins}V/${p.losses}D)`).join('\n')}`;
}
function profileText(userId, doc = load()) {
  const p = doc.players[userId];
  if (!p) return `${mention(userId)} n'a encore fait aucun duel classé : 0 Elo, ${tag(RANKS[RANKS.length - 1])}.`;
  const pos = position(doc, userId);
  const left = PLACEMENT_GAMES - p.games;
  return `${tag(rankFor(p.elo, pos))} ${mention(userId)} : ${eloText(p)}, #${pos} au classement, ${p.wins}V/${p.losses}D, série de ${p.streak} victoire${p.streak > 1 ? 's' : ''}.${left > 0 ? ` Placement : encore ${left} duel${left > 1 ? 's' : ''} (gains boostés).` : ''}`;
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Duel au pierre-feuille-ciseaux, classé à l\'Elo',
    dm_permission: false,
    options: [
      { type: 1, name: 'defier', description: 'Défier un membre', options: [{ type: 6, name: 'membre', description: 'Ta victime', required: true }] },
      { type: 1, name: 'classement', description: 'Voir le top 10' },
      { type: 1, name: 'profil', description: 'Voir un rang et un Elo', options: [{ type: 6, name: 'membre', description: 'Par défaut, toi', required: false }] },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, COOLDOWN_MS, ELO_START, K, K_PLACEMENT, PLACEMENT_GAMES, PAIR_RANKED_PER_DAY, MAX_ROUNDS, MOVES, RANKS,
  expected, eloChange, rankFor, load, ladder, recordResult,
  challenge, get, accept, refuse, move, sweep, busy, resetForTests,
  challengeMessage, roundMessage, afterMove, sweepMessage, declinedMessage, leaderboardText, profileText, commandPayload, moveButtons,
};
