'use strict';
// Puissance 4 (lancé par /duel jeu:Puissance 4) : une partie dans le salon contre un autre membre ou contre l'IA du bot.
// Plateau 7×6 en emojis d'application (assets/p4-emojis, publiés avec scripts/duel_emojis.js ; repli Unicode), un seul message
// édité à chaque coup, un bouton par colonne. Classement Elo comme les autres jeux (membres seulement). Contre l'IA le coup de
// l'IA est joué tout de suite : un seul affichage par tour. Parties en mémoire, aucun modèle, aucune modification Discord.
const crypto = require('crypto');
const path = require('path');
const duel = require('./duel');
const config = require('./config');
const ai = require('./puissance4_ai');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'puissance4';
const BUTTON_RE = /^p4:(acc|ref|col|res):([a-f0-9]{8})(?::([0-6]))?$/;
const CHALLENGE_MS = 120_000;
const MOVE_MS = 3 * 60_000;
const COOLDOWN_MS = 15_000;
const MIN_RANKED_MOVES = 6; // en dessous, l'abandon éclair ne compte pas (anti-triche)
const { COLS, ROWS } = ai;

// ---------- emojis ----------
const EMOJI_KEYS = ['p4_e', 'p4_r', 'p4_y', 'p4_rl', 'p4_yl', 'p4_rw', 'p4_yw', 'p4_dr', 'p4_dy', ...[1, 2, 3, 4, 5, 6, 7].map((n) => `p4_n${n}`)];
const FALLBACK = { p4_e: '⚫', p4_r: '🔴', p4_y: '🟡', p4_rl: '🔴', p4_yl: '🟡', p4_rw: '⭕', p4_yw: '🟠', p4_dr: '🔴', p4_dy: '🟡' };
const KEYCAP = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣'];
const emoji = (key) => appEmojis.markup(key, FALLBACK[key]);
const disc = (player) => emoji(player === 1 ? 'p4_dr' : 'p4_dy');
const colorName = (player) => (player === 1 ? 'Rouges' : 'Jaunes');

// ---------- parties ----------
const games = new Map();
let seq = 0;
const newId = () => (Date.now().toString(16) + (seq++).toString(16)).slice(-8).padStart(8, '0');
function resetForTests() { games.clear(); seq = 0; }
const get = (id) => games.get(id) || null;
const live = (g) => g.state !== 'done';
const busy = (userId) => [...games.values()].some((g) => live(g) && (g.a === userId || g.b === userId || g.p1 === userId || g.p2 === userId));
// g.p1 : id du joueur rouge (il commence), g.p2 : jaune ; null = IA. g.turn : 1 ou 2. g.moves : colonnes jouées.
const playerOf = (g, n) => (n === 1 ? g.p1 : g.p2);
const seatOf = (g, userId) => (g.p1 === userId ? 1 : g.p2 === userId ? 2 : null);
const humanTurn = (g) => playerOf(g, g.turn) !== null;
const other = (n) => 3 - n;

function make(fields) {
  return { id: newId(), state: 'playing', board: ai.newBoard(), turn: 1, moves: [], last: null, win: null, message: null, result: null, deadline: 0, ...fields };
}
function challenge({ channelId, a, b, now = Date.now() }) {
  if (busy(a) || busy(b)) return { ok: false, reason: 'busy' };
  const g = make({ channelId, state: 'challenge', a, b, p1: null, p2: null, level: null, deadline: now + CHALLENGE_MS });
  games.set(g.id, g);
  return { ok: true, game: g };
}
// Contre l'IA : color = 'w' (je commence, rouge) | 'b' (l'IA commence) | 'r' (au hasard). Si l'IA commence, elle joue tout de suite.
function startAI({ channelId, userId, level = 'moyen', color = 'w', now = Date.now(), rand = Math.random }) {
  if (busy(userId)) return { ok: false, reason: 'busy' };
  if (!ai.LEVELS[level]) level = 'moyen';
  const seat = color === 'r' ? (rand() < 0.5 ? 1 : 2) : (color === 'b' ? 2 : 1);
  const g = make({ channelId, level, p1: seat === 1 ? userId : null, p2: seat === 2 ? userId : null, deadline: now + MOVE_MS });
  games.set(g.id, g);
  if (!humanTurn(g)) aiPlay(g, now, rand);
  return { ok: true, game: g };
}
function accept(id, userId, now = Date.now(), rand = Math.random) {
  const g = get(id);
  if (!g || g.state !== 'challenge') return { ok: false, reason: 'gone' };
  if (g.b !== userId) return { ok: false, reason: 'not_target' };
  const flip = rand() < 0.5;
  g.p1 = flip ? g.a : g.b; g.p2 = flip ? g.b : g.a;
  g.state = 'playing'; g.deadline = now + MOVE_MS;
  return { ok: true, game: g };
}
function refuse(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'challenge') return { ok: false, reason: 'gone' };
  if (g.b !== userId && g.a !== userId) return { ok: false, reason: 'not_target' };
  finish(g, g.a === userId ? 'annule' : 'refus', null);
  return { ok: true, game: g };
}

// Classement Elo (même système que /duel, fichier à part) : parties entre deux membres seulement.
const p4File = () => process.env.P4_FILE || path.join(config.DATA_DIR, 'puissance4.json');
function rate(g, winner) {
  if (g.level || !g.p1 || !g.p2) return null;
  if (g.moves.length < MIN_RANKED_MOVES) return { ranked: false, short: true };
  const draw = winner === null;
  return duel.recordResult(draw ? g.p1 : playerOf(g, winner), draw ? g.p2 : playerOf(g, other(winner)), Date.now(), p4File(), draw);
}
function finish(g, kind, winner) {
  if (g.state === 'playing') g.rating = rate(g, winner);
  g.state = 'done';
  g.result = { kind, winner };
  g.endedAt = Date.now();
}

// Pose un jeton dans la colonne ; termine la partie sur un alignement de 4 ou un plateau plein.
function drop(g, col, now) {
  const row = ai.freeRow(g.board, col);
  const player = g.turn;
  g.board[row * COLS + col] = player;
  g.moves.push(col);
  g.last = { col, row, player };
  g.deadline = now + MOVE_MS;
  const line = ai.lineAt(g.board, col, row, player);
  if (line) { g.win = line; finish(g, 'align', player); } else if (g.moves.length === COLS * ROWS) finish(g, 'plein', null);
  else g.turn = other(player);
}
function aiPlay(g, now, rand = Math.random) {
  const col = ai.bestMove(g.board, g.turn, g.level, rand);
  if (col >= 0) { g.aiLast = col; drop(g, col, now); }
}
// Le joueur joue dans une colonne (0..6) ; contre l'IA, elle répond aussitôt (g.aiLast = sa colonne).
function play(id, userId, col, now = Date.now(), rand = Math.random) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  const seat = seatOf(g, userId);
  if (!seat) return { ok: false, reason: 'not_player' };
  if (g.turn !== seat) return { ok: false, reason: 'not_turn' };
  if (!Number.isInteger(col) || col < 0 || col >= COLS || ai.freeRow(g.board, col) < 0) return { ok: false, reason: 'full' };
  g.aiLast = null;
  drop(g, col, now);
  if (g.state === 'playing' && !humanTurn(g)) aiPlay(g, now, rand);
  return { ok: true, game: g };
}
function resign(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  const seat = seatOf(g, userId);
  if (!seat) return { ok: false, reason: 'not_player' };
  finish(g, 'abandon', other(seat));
  return { ok: true, game: g };
}
// Délais : défi non répondu, coup non joué (le joueur au trait perd). Les parties finies sortent de la mémoire plus tard.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...games.values()]) {
    if (g.state === 'done') { if (now - g.endedAt > 10 * 60_000) games.delete(g.id); continue; }
    if (now < g.deadline) continue;
    if (g.state === 'challenge') finish(g, 'expire', null); else finish(g, 'temps', other(g.turn));
    out.push(g);
  }
  return out;
}

// ---------- affichage ----------
const NO_PING = { parse: [] };
const COLOR = { 1: 0xe63946, 2: 0xffd23f, win: 0x57f287, draw: 0x4f545c, lose: 0xed4245, ask: 0x5865f2 };
const mention = (id) => `<@${id}>`;
const who = (g, n) => { const id = playerOf(g, n); return id ? mention(id) : `🤖 **IA ${ai.LEVELS[g.level].label}**`; };
const pickOne = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];

function boardText(g) {
  const win = new Set((g.win || []).map(([c, r]) => r * COLS + c));
  const header = KEYCAP.map((k, i) => appEmojis.markup(`p4_n${i + 1}`, k)).join('');
  const rows = [header];
  for (let r = ROWS - 1; r >= 0; r--) {
    let row = '';
    for (let c = 0; c < COLS; c++) {
      const v = g.board[r * COLS + c];
      const suffix = win.has(r * COLS + c) ? 'w' : (g.last && g.last.col === c && g.last.row === r && !g.win ? 'l' : '');
      row += v ? emoji(`p4_${v === 1 ? 'r' : 'y'}${suffix}`) : emoji('p4_e');
    }
    rows.push(row);
  }
  return rows.join('\n');
}

function buttons(g) {
  const player = g.turn; // le disque affiché sur les boutons est celui du joueur au trait
  const col = (c) => ({ type: 2, style: 2, label: String(c + 1), emoji: appEmojis.button(player === 1 ? 'p4_dr' : 'p4_dy', player === 1 ? '🔴' : '🟡'), custom_id: `p4:col:${g.id}:${c}`, disabled: ai.freeRow(g.board, c) < 0 });
  return [
    { type: 1, components: [0, 1, 2, 3, 4].map(col) },
    { type: 1, components: [col(5), col(6), { type: 2, style: 4, label: 'Abandonner', emoji: { name: '🏳️' }, custom_id: `p4:res:${g.id}` }] },
  ];
}

function challengeMessage(g) {
  return {
    content: mention(g.b),
    embeds: [{
      color: COLOR.ask,
      title: '🔴 Défi de Puissance 4',
      description: `${mention(g.a)} défie ${mention(g.b)} au Puissance 4.\nLe premier à aligner 4 jetons gagne. Qui commence est tiré au sort.\n\n${mention(g.b)}, tu acceptes ? Réponse <t:${Math.floor(g.deadline / 1000)}:R>`,
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: 'Accepter', emoji: { name: '✅' }, custom_id: `p4:acc:${g.id}` },
      { type: 2, style: 4, label: 'Refuser', emoji: { name: '✖️' }, custom_id: `p4:ref:${g.id}` },
    ] }],
    allowed_mentions: { parse: [], users: [g.b] },
  };
}

const AI_WIN = ['Une IA de niveau {level} t\'a battu. Réfléchis à tes choix de vie.', 'Quatre jetons alignés, zéro cerveau de ton côté.'];
const AI_LOSS = ['Tu as battu une IA de niveau {level}. Ne prends pas la grosse tête.', 'Bravo, tu as gagné contre un programme qui joue au hasard avec style.'];

function lastMoveText(g) {
  if (!g.last) return null;
  const mine = `${disc(g.last.player)} ${who(g, g.last.player)} a joué en colonne **${g.last.col + 1}**`;
  if (g.level && g.aiLast !== null && g.aiLast !== undefined && g.moves.length >= 2) {
    const human = g.moves[g.moves.length - 2];
    const aiSeat = g.last.player;
    return `${disc(other(aiSeat))} Toi : colonne **${human + 1}**\n${disc(aiSeat)} IA : colonne **${g.aiLast + 1}**`;
  }
  return mine;
}

function gameMessage(g, rand = Math.random) {
  if (g.state === 'challenge') return challengeMessage(g);
  const head = `${disc(1)} ${who(g, 1)}  ·  ${disc(2)} ${who(g, 2)}`;
  if (g.state === 'done') return endMessage(g, head, rand);
  const mine = g.level && playerOf(g, g.turn) !== null;
  const lines = [head, boardText(g)];
  const last = lastMoveText(g);
  if (last) lines.push(last);
  lines.push(`${disc(g.turn)} ${mine ? '**À toi de jouer**' : `Au tour de ${who(g, g.turn)}`} · ⏱️ <t:${Math.floor(g.deadline / 1000)}:R>`);
  return {
    content: '',
    embeds: [{ color: COLOR[g.turn], title: '🔴 Puissance 4', description: lines.join('\n\n'), footer: { text: `Coup ${g.moves.length + 1} · aligne 4 jetons pour gagner` } }],
    components: buttons(g),
    allowed_mentions: NO_PING,
  };
}

function resultLine(g) {
  const r = g.result;
  const win = r.winner ? `${disc(r.winner)} **${colorName(r.winner)}** (${who(g, r.winner)})` : null;
  if (r.kind === 'align') return `🏁 **Quatre alignés !** Victoire des ${win}`;
  if (r.kind === 'abandon') return `🏳️ ${who(g, other(r.winner))} abandonne. Victoire des ${win}`;
  if (r.kind === 'temps') return `⏱️ Temps écoulé pour ${who(g, other(r.winner))}. Victoire des ${win}`;
  return '🤝 **Match nul** (plateau plein)';
}
function endMessage(g, head, rand) {
  const r = g.result;
  if (r.kind === 'expire' || r.kind === 'refus' || r.kind === 'annule') {
    const text = { expire: `⏱️ ${mention(g.b)} n'a pas répondu : défi expiré.`, refus: `✖️ ${mention(g.b)} refuse le défi de ${mention(g.a)}.`, annule: `✖️ ${mention(g.a)} annule son défi.` }[r.kind];
    return { content: '', embeds: [{ color: COLOR.draw, title: '🔴 Défi de Puissance 4', description: text }], components: [], allowed_mentions: NO_PING };
  }
  let color = COLOR.draw;
  let extra = null;
  if (r.winner) {
    const humanWon = playerOf(g, r.winner) !== null;
    color = humanWon ? COLOR.win : COLOR.lose;
    if (g.level) extra = pickOne(humanWon ? AI_LOSS : AI_WIN, rand).replace('{level}', ai.LEVELS[g.level].label.toLowerCase());
  }
  const lines = [head, boardText(g), resultLine(g)];
  const last = lastMoveText(g);
  if (last && r.kind === 'align') lines.push(last);
  if (extra) lines.push(`*${extra}*`);
  if (g.level) lines.push('_Partie contre l\'IA : non classée._');
  else if (g.rating) {
    const draw = r.winner === null;
    lines.push(duel.ratingText(g.rating, draw ? g.p1 : playerOf(g, r.winner), draw ? g.p2 : playerOf(g, other(r.winner)), 'Partie trop courte (moins de 3 coups chacun)'));
  }
  return {
    content: '',
    embeds: [{ color, title: '🏁 Puissance 4 · partie terminée', description: lines.join('\n\n'), footer: { text: `${g.moves.length} coup${g.moves.length > 1 ? 's' : ''}` } }],
    components: [],
    allowed_mentions: NO_PING,
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, COOLDOWN_MS, MOVE_MS, CHALLENGE_MS, EMOJI_KEYS, LEVELS: ai.LEVELS,
  challenge, startAI, accept, refuse, get, busy, play, resign, sweep, resetForTests, gameMessage, boardText, file: p4File,
};
