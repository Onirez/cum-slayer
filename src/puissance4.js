'use strict';
// Puissance 4 (lancé par /duel jeu:Puissance 4) : une partie dans le salon contre un autre membre ou contre l'IA du bot.
// Plateau 7×6 en emojis d'application (assets/p4-emojis, publiés avec scripts/duel_emojis.js ; repli Unicode), un seul message
// édité à chaque coup, un bouton par colonne. Classement Elo comme les autres jeux (membres seulement). Contre l'IA le coup de
// l'IA est joué tout de suite : un seul affichage par tour. Parties en mémoire, aucun modèle, aucune modification Discord.
const duel = require('./duel');
const ranked = require('./ranked');
const stakes = require('./duel_stakes');
const economy = require('./economy');
const ai = require('./puissance4_ai');
const appEmojis = require('./app_emojis');
const table = require('./game_table');

const COMMAND_NAME = 'puissance4';
const BUTTON_RE = /^p4:(acc|ref|col|res|rok):([a-f0-9]{8})(?::([0-6]))?$/;
const CHALLENGE_MS = 120_000;
const MOVE_MS = 3 * 60_000;
const COOLDOWN_MS = 15_000;
const MIN_RANKED_MOVES = 6; // en dessous, l'abandon éclair ne compte pas (anti-triche)
const BONUS = { elo: 5, roy: 50 }; // partie classée, pour chaque jeton aligné au-delà de 4 (7 au plus)
const { COLS, ROWS } = ai;

// ---------- emojis ----------
const EMOJI_KEYS = ['p4_e', 'p4_r', 'p4_y', 'p4_rl', 'p4_yl', 'p4_rw', 'p4_yw', 'p4_dr', 'p4_dy', ...[1, 2, 3, 4, 5, 6, 7].map((n) => `p4_n${n}`)];
const FALLBACK = { p4_e: '⚫', p4_r: '🔴', p4_y: '🟡', p4_rl: '🔴', p4_yl: '🟡', p4_rw: '⭕', p4_yw: '🟠', p4_dr: '🔴', p4_dy: '🟡' };
const KEYCAP = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣'];
const emoji = (key) => appEmojis.markup(key, FALLBACK[key]);
const disc = (player) => emoji(player === 1 ? 'p4_dr' : 'p4_dy');
const colorName = (player) => (player === 1 ? 'Rouges' : 'Jaunes');

// ---------- parties ----------
const games = table.createTable((g) => [g.a, g.b, g.p1, g.p2]);
const { get, busy, of, live } = games;
const resetForTests = () => games.reset();
// g.p1 : id du joueur rouge (il commence), g.p2 : jaune ; null = IA. g.turn : 1 ou 2. g.moves : colonnes jouées.
const playerOf = (g, n) => (n === 1 ? g.p1 : g.p2);
const seatOf = (g, userId) => (g.p1 === userId ? 1 : g.p2 === userId ? 2 : null);
const humanTurn = (g) => playerOf(g, g.turn) !== null;
const other = (n) => 3 - n;

function make(fields) {
  return { id: table.newId(), state: 'playing', board: ai.newBoard(), turn: 1, p1: null, p2: null, level: null, moves: [], last: null, win: null, message: null, result: null, deadline: 0, ...fields };
}
// Contre l'IA : color = 'w' (je commence, rouge) | 'b' (l'IA commence) | 'r' (au hasard). Si l'IA commence, elle joue tout de suite.
function startAI({ channelId, userId, level = 'moyen', color = 'w', now = Date.now(), rand = Math.random }) {
  if (busy(userId)) return { ok: false, reason: 'busy' };
  if (!ai.LEVELS[level]) level = 'moyen';
  const seat = color === 'r' ? (rand() < 0.5 ? 1 : 2) : (color === 'b' ? 2 : 1);
  const g = games.add(make({ channelId, level, p1: seat === 1 ? userId : null, p2: seat === 2 ? userId : null, deadline: now + MOVE_MS }));
  if (!humanTurn(g)) aiPlay(g, now, rand);
  return { ok: true, game: g };
}
// Défi à un membre (src/game_table.js) : qui commence est tiré à l'acceptation ; au temps, le joueur au trait perd.
const { challenge, accept, refuse, sweep } = table.duelFlow({
  table: games, make, finish, other, toMove: (g) => g.turn, challengeMs: CHALLENGE_MS, moveMs: MOVE_MS,
  seat: (g, flip) => { g.p1 = flip ? g.a : g.b; g.p2 = flip ? g.b : g.a; },
});

const extraOf = (g) => (g.win ? g.win.length - 4 : 0);
const alignText = (g) => `${{ 4: 'Quatre', 5: 'Cinq', 6: 'Six', 7: 'Sept' }[g.win.length]} alignés`;
// Classement Elo (même système que /duel, fichier à part) : parties entre deux membres seulement.
function rate(g, winner) {
  if (g.level || !g.p1 || !g.p2) return null;
  if (g.friendly) return { ranked: false, friendly: true };
  if (g.moves.length < MIN_RANKED_MOVES) return { ranked: false, short: true };
  const draw = winner === null;
  const extra = extraOf(g);
  return ranked.record('puissance4', draw ? g.p1 : playerOf(g, winner), draw ? g.p2 : playerOf(g, other(winner)), { draw, bonus: extra ? { elo: BONUS.elo * extra, roy: BONUS.roy * extra } : null });
}
function finish(g, kind, winner) {
  if (g.state === 'playing') g.rating = rate(g, winner);
  stakes.settle(g, winner ? playerOf(g, winner) : null);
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
// Contrôle commun : la partie est en cours et ce membre y joue.
function checkPlayer(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  const seat = seatOf(g, userId);
  if (!seat) return { ok: false, reason: 'not_player' };
  return { ok: true, game: g, seat };
}
function resign(id, userId) {
  const c = checkPlayer(id, userId); if (!c.ok) return c;
  finish(c.game, 'abandon', other(c.seat));
  return { ok: true, game: c.game };
}

// ---------- affichage ----------
const NO_PING = { parse: [] };
const COLOR = { 1: 0xe63946, 2: 0xffd23f, win: 0x57f287, draw: 0x4f545c, lose: 0xed4245 };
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
    { type: 1, components: [col(5), col(6), { type: 2, style: 4, label: 'Abandonner', emoji: { name: '🏳️' }, custom_id: `p4:res:${g.id}` }, ...economy.siteButtons('puissance4')] },
  ];
}

const CHALLENGE_TITLE = '🔴 Défi de Puissance 4';
const challengeMessage = (g) => table.challengeMessage(g, { prefix: 'p4', title: CHALLENGE_TITLE, game: 'au Puissance 4', text: 'Le premier à aligner 4 jetons gagne, et en aligner plus rapporte un bonus. Qui commence est tiré au sort.', site: 'puissance4' });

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
  // Défi fini sans partie (refusé, retiré, expiré) : pas encore de places, le plateau ne s'affiche pas.
  const ended = g.state === 'done' && table.challengeEnd(g, CHALLENGE_TITLE);
  if (ended) return ended;
  const head = `${disc(1)} ${who(g, 1)}  ·  ${disc(2)} ${who(g, 2)}`;
  if (g.state === 'done') return endMessage(g, head, rand);
  const mine = g.level && playerOf(g, g.turn) !== null;
  const lines = [head, boardText(g)];
  const last = lastMoveText(g);
  if (last) lines.push(last);
  lines.push(`${disc(g.turn)} ${mine ? '**À toi de jouer**' : `Au tour de ${who(g, g.turn)}`} · ⏱️ <t:${Math.floor(g.deadline / 1000)}:R>`);
  if (g.stake) lines.push(stakes.line(g));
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
  if (r.kind === 'align') return `🏁 **${alignText(g)} !** Victoire des ${win}`;
  if (r.kind === 'abandon') return `🏳️ ${who(g, other(r.winner))} abandonne. Victoire des ${win}`;
  if (r.kind === 'temps') return `⏱️ Temps écoulé pour ${who(g, other(r.winner))}. Victoire des ${win}`;
  return '🤝 **Match nul** (plateau plein)';
}
function endMessage(g, head, rand) {
  const r = g.result;
  const ended = table.challengeEnd(g, CHALLENGE_TITLE);
  if (ended) return ended;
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
  if (g.stake) lines.push(stakes.result(g, (id) => `<@${id}>`));
  if (g.level) lines.push('_Partie contre l\'IA : non classée._');
  else if (g.rating) {
    const draw = r.winner === null;
    lines.push(duel.ratingText(g.rating, draw ? g.p1 : playerOf(g, r.winner), draw ? g.p2 : playerOf(g, other(r.winner)), 'Partie trop courte (moins de 3 coups chacun)'));
    if (g.rating.bonus) lines.push(`🎯 **${alignText(g)}** : bonus de **+${g.rating.bonus.elo} Elo**${g.rating.bonus.roy ? ` et **+${g.rating.bonus.roy}** ${economy.UNIT}` : ''}, déjà compté`);
  }
  return {
    content: '',
    embeds: [{ color, title: '🏁 Puissance 4 · partie terminée', description: lines.join('\n\n'), footer: { text: `${g.moves.length} coup${g.moves.length > 1 ? 's' : ''}` } }],
    components: economy.siteRow('puissance4'),
    allowed_mentions: NO_PING,
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, COOLDOWN_MS, MOVE_MS, CHALLENGE_MS, EMOJI_KEYS, BONUS, LEVELS: ai.LEVELS, alignText,
  challenge, startAI, accept, refuse, get, busy, of, live, checkPlayer, play, resign, sweep, resetForTests, gameMessage, boardText,
};
