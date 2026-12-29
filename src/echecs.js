'use strict';
// Échecs (/echecs) : une partie d'échecs jouée dans le salon, contre un autre membre ou contre l'IA du bot.
// Plateau en emojis d'application (assets/chess-emojis, publiés avec scripts/duel_emojis.js ; repli en caractères Unicode),
// un seul message édité à chaque coup. Coups : menu de la pièce, menu de la case d'arrivée (cases possibles marquées sur le
// plateau), ou saisie d'un coup (« e2e4 », « Cf3 ») dans une fenêtre. Règles complètes par chess.js (roque, prise en passant,
// promotion, mat, pat, nulles automatiques). L'IA calcule dans un worker (src/echecs_ai.js). Parties en mémoire, aucun modèle,
// aucune modification Discord : slash_handlers.js applique les messages.
const { Chess } = require('chess.js');
const duel = require('./duel');
const ranked = require('./ranked');
const stakes = require('./duel_stakes');
const economy = require('./economy');
const ai = require('./echecs_ai');
const appEmojis = require('./app_emojis');
const table = require('./game_table');

const COMMAND_NAME = 'echecs';
const BUTTON_RE = /^ch:(acc|ref|sel|mv|clr|res|rok|typ|nul|ok|no):([a-f0-9]{8})(?::(\d))?$/;
const MODAL_RE = /^ch:mod:([a-f0-9]{8})$/;
const CHALLENGE_MS = 120_000;
const MOVE_MS = 10 * 60_000;
const COOLDOWN_MS = 15_000;
const FILES = 'abcdefgh';

// ---------- emojis ----------
const PIECES = ['k', 'q', 'r', 'b', 'n', 'p'];
const SHADES = ['l', 'd', 'hl', 'hd', 'tl', 'td'];
const EMOJI_KEYS = ['ch_pad', ...[...'abcdefgh'].map((f) => `ch_f${f}`), ...SHADES.flatMap((s) => ['e', ...['w', 'b'].flatMap((c) => PIECES.map((p) => c + p))].map((p) => `ch_${p}_${s}`))];
const GLYPH = { wk: '♔', wq: '♕', wr: '♖', wb: '♗', wn: '♘', wp: '♙', bk: '♚', bq: '♛', br: '♜', bb: '♝', bn: '♞', bp: '♟' };
const NAME_FR = { k: 'Roi', q: 'Dame', r: 'Tour', b: 'Fou', n: 'Cavalier', p: 'Pion' };
const LETTER_FR = { N: 'C', B: 'F', R: 'T', Q: 'D', K: 'R' };
const LETTER_EN = { C: 'N', F: 'B', T: 'R', D: 'Q', R: 'K' };
const frSan = (san) => san.replace(/^[NBRQK]/, (c) => LETTER_FR[c]).replace(/=([NBRQ])/, (_, c) => `=${LETTER_FR[c]}`);
const enSan = (txt) => txt.replace(/^[CFTDR]/, (c) => LETTER_EN[c]).replace(/=([CFTD])/, (_, c) => `=${LETTER_EN[c]}`);

// ---------- parties ----------
const games = table.createTable((g) => [g.a, g.b, g.w, g.bl]);
const { get, busy, of, live } = games;
const resetForTests = () => games.reset();
const other = (c) => (c === 'w' ? 'b' : 'w');
// g.w / g.bl : id du joueur blanc / noir (null = IA) ; g.level : niveau de l'IA ou null
const playerOf = (g, color) => (color === 'w' ? g.w : g.bl);
const colorOf = (g, userId) => (g.w === userId ? 'w' : g.bl === userId ? 'b' : null);
const turn = (g) => g.chess.turn();
const humanTurn = (g) => playerOf(g, turn(g)) !== null;

// g.log : coups joués (objets de chess.js), tenu ici car chess.history() rejoue toute la partie à chaque appel.
function make(fields) {
  return { id: table.newId(), state: 'playing', chess: new Chess(), w: null, bl: null, level: null, log: [], selected: null, last: null, drawOffer: null, thinking: false, message: null, result: null, deadline: 0, ...fields };
}
// Partie contre l'IA : color = 'w' | 'b' | 'r' (au hasard).
function startAI({ channelId, userId, level = 'moyen', color = 'w', now = Date.now(), rand = Math.random }) {
  if (busy(userId)) return { ok: false, reason: 'busy' };
  if (!ai.LEVELS[level]) level = 'moyen';
  const human = color === 'r' ? (rand() < 0.5 ? 'w' : 'b') : color;
  return { ok: true, game: games.add(make({ channelId, level, w: human === 'w' ? userId : null, bl: human === 'b' ? userId : null, deadline: now + MOVE_MS })) };
}
// Défi à un membre (src/game_table.js) : les couleurs sont tirées à l'acceptation ; au temps, le joueur au trait perd.
const { challenge, accept, refuse, sweep } = table.duelFlow({
  table: games, make, finish, other, toMove: turn, wait: (g) => g.thinking, challengeMs: CHALLENGE_MS, moveMs: MOVE_MS,
  seat: (g, flip) => { g.w = flip ? g.a : g.b; g.bl = flip ? g.b : g.a; },
});

const MIN_RANKED_PLIES = 4; // en dessous, l'abandon ou le mat éclair ne compte pas (anti-triche)
// ROY (src/ranked.js) : parties entre deux membres seulement.
function rate(g, winner) {
  if (g.level || !g.w || !g.bl) return null;
  if (g.log.length < MIN_RANKED_PLIES) return { paid: false, short: true };
  const draw = winner === null;
  const wId = draw ? g.w : playerOf(g, winner);
  const lId = draw ? g.bl : playerOf(g, other(winner));
  return ranked.record('echecs', wId, lId, { draw });
}
function finish(g, kind, winner) {
  if (g.state === 'playing') g.reward = rate(g, winner);
  stakes.settle(g, winner ? playerOf(g, winner) : null);
  g.state = 'done'; g.selected = null; g.drawOffer = null; g.thinking = false;
  g.result = { kind, winner };
  g.endedAt = Date.now();
}
// Fin de partie par les règles après un coup.
function checkEnd(g) {
  const c = g.chess;
  if (c.isCheckmate()) finish(g, 'mat', other(turn(g)));
  else if (c.isStalemate()) finish(g, 'pat', null);
  else if (c.isInsufficientMaterial()) finish(g, 'materiel', null);
  else if (c.isThreefoldRepetition()) finish(g, 'repetition', null);
  else if (c.isDraw()) finish(g, 'cinquante', null);
}

// Coups légaux regroupés par case de départ, gardés pour la position en cours (un affichage en a besoin plusieurs fois).
function movesByFrom(g) {
  const fen = g.chess.fen();
  if (g.byFrom && g.byFrom.fen === fen) return g.byFrom.map;
  const map = new Map();
  for (const m of g.chess.moves({ verbose: true })) {
    if (!map.has(m.from)) map.set(m.from, []);
    map.get(m.from).push(m);
  }
  g.byFrom = { fen, map };
  return map;
}
// Contrôle commun : la partie est en cours et c'est bien le tour de ce joueur.
function check(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  const color = colorOf(g, userId);
  if (!color) return { ok: false, reason: 'not_player' };
  return { ok: true, game: g, color };
}
function checkTurn(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  if (c.game.thinking) return { ok: false, reason: 'thinking' };
  if (turn(c.game) !== c.color) return { ok: false, reason: 'not_turn' };
  return c;
}
function select(id, userId, square) {
  const c = checkTurn(id, userId); if (!c.ok) return c;
  if (!movesByFrom(c.game).has(square)) return { ok: false, reason: 'cant' };
  c.game.selected = square;
  return { ok: true, game: c.game };
}
function clear(id, userId) {
  const c = checkTurn(id, userId); if (!c.ok) return c;
  c.game.selected = null;
  return { ok: true, game: c.game };
}
function apply(g, move, now) {
  const m = g.chess.move(move);
  g.log.push(m);
  g.selected = null; g.last = { from: m.from, to: m.to }; g.drawOffer = null; g.deadline = now + MOVE_MS;
  checkEnd(g);
  return m;
}
// Joue un coup { from, to, promotion } ; needAI : c'est maintenant à l'IA de jouer.
function play(id, userId, move, now = Date.now()) {
  const c = checkTurn(id, userId); if (!c.ok) return c;
  try { apply(c.game, { from: move.from, to: move.to, promotion: move.promotion }, now); } catch { return { ok: false, reason: 'illegal' }; }
  return { ok: true, game: c.game, needAI: c.game.state === 'playing' && !humanTurn(c.game) };
}
// Saisie libre : « e2e4 », « e7e8q », « Cf3 », « O-O », « exd5 » (notation française pour les pièces : C F T D R).
function playText(id, userId, text, now = Date.now()) {
  const c = checkTurn(id, userId); if (!c.ok) return c;
  const raw = String(text || '').trim().replace(/\s+/g, '');
  if (!raw) return { ok: false, reason: 'illegal' };
  const g = c.game;
  const uci = /^([a-h][1-8])-?([a-h][1-8])([qrbnQRBNdtfcDTFC])?$/.exec(raw);
  let move;
  if (uci) {
    const promo = uci[3] ? ({ d: 'q', t: 'r', f: 'b', c: 'n' }[uci[3].toLowerCase()] || uci[3].toLowerCase()) : undefined;
    move = { from: uci[1], to: uci[2], promotion: promo };
  } else {
    const legal = [...movesByFrom(g).values()].flat();
    const san = enSan(raw.replace(/^0-0-0$/, 'O-O-O').replace(/^0-0$/, 'O-O'));
    const bare = (t) => t.replace(/[+#]/g, '');
    const found = legal.find((m) => bare(m.san) === bare(san)) || legal.find((m) => m.promotion === 'q' && bare(m.san).replace(/=Q$/, '') === bare(san));
    if (!found) return { ok: false, reason: 'illegal' };
    move = { from: found.from, to: found.to, promotion: found.promotion };
  }
  // Pion qui arrive sur la dernière rangée sans pièce choisie : dame.
  if (!move.promotion && (movesByFrom(g).get(move.from) || []).some((m) => m.to === move.to && m.promotion)) move.promotion = 'q';
  return play(id, userId, move, now);
}
// Tour de l'IA : calcule dans un worker puis joue. Renvoie la partie (peut déjà être terminée par abandon/temps).
const AI_MAX_MS = 15_000;
const aiToMove = (g) => g.state === 'playing' && !humanTurn(g);
async function aiMove(id, now = () => Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'playing' || humanTurn(g) || g.thinking) return g;
  g.thinking = true;
  // Filet de sécurité : si le calcul ne répond pas à temps, move = null et on joue un coup légal quelconque.
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), AI_MAX_MS); });
  const move = await Promise.race([ai.think(g.chess.fen(), g.level), late]).finally(() => { clearTimeout(timer); g.thinking = false; });
  if (g.state !== 'playing' || humanTurn(g)) return g;
  try { apply(g, move, now()); } catch { const m = g.chess.moves({ verbose: true })[0]; if (m) apply(g, m, now()); }
  return g;
}
function resign(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  finish(c.game, 'abandon', other(c.color));
  return { ok: true, game: c.game };
}
// Nulle d'un commun accord (contre un membre seulement).
function offerDraw(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  if (c.game.level) return { ok: false, reason: 'cant' };
  c.game.drawOffer = c.color;
  return { ok: true, game: c.game };
}
function answerDraw(id, userId, yes) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  if (!g.drawOffer || g.drawOffer === c.color) return { ok: false, reason: 'cant' };
  if (yes) finish(g, 'nulle', null); else g.drawOffer = null;
  return { ok: true, game: g };
}
// État affiché dans le message (voir stale) : si une modification Discord se perd, le balayage la renvoie.
const signature = (g) => `${g.state}|${g.log.length}|${g.thinking}|${g.selected}|${g.drawOffer}`;
const MAX_HEALS = 5;
function stale() {
  return [...games.games.values()].filter((g) => g.message && g.shown && !g.thinking && !g.inflight && g.shown !== signature(g) && (g.heals || 0) < MAX_HEALS);
}

// ---------- affichage ----------
const NO_PING = { parse: [] };
const COLOR = { play: 0x769656, win: 0x57f287, draw: 0x4f545c, lose: 0xed4245 };
const mention = (id) => `<@${id}>`;
const who = (g, color) => { const id = playerOf(g, color); return id ? mention(id) : `🤖 **IA ${ai.LEVELS[g.level].label}**`; };
const sideName = (color) => (color === 'w' ? '⬜ Blancs' : '⬛ Noirs');

function shade(file, rank, mode) {
  const dark = (file + rank) % 2 === 0; // a1 est une case sombre
  return `${mode}${dark ? 'd' : 'l'}`;
}
function squareEmoji(piece, file, rank, mode) {
  const key = piece ? `${piece.color}${piece.type}` : 'e';
  const sh = shade(file, rank, mode);
  const dark = (file + rank) % 2 === 0;
  let fallback;
  if (piece) fallback = GLYPH[key];
  else if (mode === 't') fallback = '🔸';
  else if (mode === 'h') fallback = '🟨';
  else fallback = dark ? '⬛' : '⬜';
  return appEmojis.markup(`ch_${key}_${sh}`, fallback);
}
const DIGITS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣'];
// Lettres des colonnes : emojis d'application (alignés sur les cases) ; repli en lettres encadrées séparées (collées, deux lettres forment un drapeau).
const letterEmoji = (f, i) => appEmojis.markup(`ch_f${f}`, String.fromCodePoint(0x1f1e6 + i) + '\u200b');
// Orientation : blancs en bas, sauf contre l'IA quand l'humain joue les noirs.
const flipped = (g) => g.level !== null && g.bl !== null;

function boardText(g) {
  const flip = flipped(g);
  const targets = new Set(g.selected ? (movesByFrom(g).get(g.selected) || []).map((m) => m.to) : []);
  const lit = new Set(g.selected ? [g.selected] : g.last ? [g.last.from, g.last.to] : []);
  const rows = [];
  for (let r = 0; r < 8; r++) {
    const rank = flip ? r : 7 - r;
    let row = DIGITS[rank];
    for (let f = 0; f < 8; f++) {
      const file = flip ? 7 - f : f;
      const sq = FILES[file] + (rank + 1);
      const mode = targets.has(sq) ? 't' : lit.has(sq) ? 'h' : '';
      row += squareEmoji(g.chess.get(sq) || null, file, rank, mode);
    }
    rows.push(row);
  }
  const letters = [...FILES].map(letterEmoji);
  if (flip) letters.reverse();
  rows.push(appEmojis.markup('ch_pad', '⬛') + letters.join(''));
  return rows.join('\n');
}

function historyText(g) {
  const hist = g.log.map((m) => m.san);
  if (!hist.length) return null;
  const from = Math.max(0, hist.length - 8);
  const parts = [];
  for (let i = from; i < hist.length; i++) {
    const move = Math.floor(i / 2) + 1;
    parts.push(`${i % 2 === 0 ? `${move}. ` : (i === from ? `${move}… ` : '')}${frSan(hist[i])}`);
  }
  return `${from ? '… ' : ''}${parts.join(' ')}`;
}

function movePhrase(g) {
  const m = g.log[g.log.length - 1];
  if (!m) return null;
  return `**Dernier coup** : ${frSan(m.san)} (${NAME_FR[m.piece]} ${m.from} → ${m.to})`;
}

function menus(g) {
  const by = movesByFrom(g);
  const squares = [...by.keys()].sort((a, b) => FILES.indexOf(a[0]) - FILES.indexOf(b[0]) || Number(a[1]) - Number(b[1]));
  const rows = [{
    type: 1,
    components: [{
      type: 3, custom_id: `ch:sel:${g.id}`, placeholder: 'Choisis la pièce à jouer', min_values: 1, max_values: 1,
      options: squares.slice(0, 25).map((sq) => {
        const p = g.chess.get(sq);
        return { label: `${GLYPH[`${p.color}${p.type}`]} ${NAME_FR[p.type]} ${sq}`, value: sq, description: `${by.get(sq).length} coup${by.get(sq).length > 1 ? 's' : ''} possible${by.get(sq).length > 1 ? 's' : ''}`, default: sq === g.selected };
      }),
    }],
  }];
  if (g.selected) {
    const list = by.get(g.selected) || [];
    const chunks = [list.slice(0, 25), list.slice(25)].filter((c) => c.length);
    chunks.forEach((chunk, i) => {
      rows.push({
        type: 1,
        components: [{
          type: 3, custom_id: `ch:mv:${g.id}:${i}`, placeholder: `Où jouer ? ${chunks.length > 1 ? `(${i + 1}/${chunks.length})` : ''}`.trim(), min_values: 1, max_values: 1,
          options: chunk.map((m) => ({
            label: `${frSan(m.san)}`.slice(0, 100),
            value: `${m.from}${m.to}${m.promotion || ''}`,
            description: `${m.from} → ${m.to}${m.captured ? ` · prend ${NAME_FR[m.captured].toLowerCase()}` : ''}${m.promotion ? ` · promotion en ${NAME_FR[m.promotion].toLowerCase()}` : ''}`,
          })),
        }],
      });
    });
  }
  return rows;
}
function buttonRow(g) {
  const row = [];
  if (g.selected) row.push({ type: 2, style: 2, label: 'Changer de pièce', emoji: { name: '↩️' }, custom_id: `ch:clr:${g.id}` });
  row.push({ type: 2, style: 2, label: 'Saisir un coup', emoji: { name: '⌨️' }, custom_id: `ch:typ:${g.id}` });
  if (!g.level) row.push({ type: 2, style: 2, label: 'Proposer nulle', emoji: { name: '🤝' }, custom_id: `ch:nul:${g.id}`, disabled: g.drawOffer !== null });
  row.push({ type: 2, style: 4, label: 'Abandonner', emoji: { name: '🏳️' }, custom_id: `ch:res:${g.id}` });
  row.push(...economy.siteButtons('echecs'));
  return { type: 1, components: row };
}
function components(g) {
  if (g.thinking || !humanTurn(g)) return economy.siteRow('echecs');
  const rows = [...menus(g), buttonRow(g)];
  if (g.drawOffer) {
    rows.push({ type: 1, components: [
      { type: 2, style: 3, label: 'Accepter la nulle', emoji: { name: '✅' }, custom_id: `ch:ok:${g.id}` },
      { type: 2, style: 2, label: 'Refuser', emoji: { name: '❌' }, custom_id: `ch:no:${g.id}` },
    ] });
  }
  return rows;
}

const CHALLENGE_TITLE = '♟️ Défi d\'échecs';
const commandPayload = () => duel.versus(COMMAND_NAME, 'Une partie d\'échecs, contre un membre ou contre mon IA', false, 'Ton adversaire (vide = mon IA, sans ROY)');
const challengeMessage = (g) => table.challengeMessage(g, { prefix: 'ch', title: CHALLENGE_TITLE, text: 'Les couleurs sont tirées au sort.', site: 'echecs' });

function resultLine(g) {
  const r = g.result;
  const win = r.winner ? `**${sideName(r.winner)}** (${who(g, r.winner)})` : null;
  if (r.kind === 'mat') return `🏁 **Échec et mat !** Victoire des ${win}`;
  if (r.kind === 'abandon') return `🏳️ ${who(g, other(r.winner))} abandonne. Victoire des ${win}`;
  if (r.kind === 'temps') return `⏱️ Temps écoulé pour ${who(g, other(r.winner))}. Victoire des ${win}`;
  const why = { pat: 'pat', materiel: 'matériel insuffisant', repetition: 'triple répétition', cinquante: 'règle des 50 coups', nulle: 'accord mutuel' }[r.kind];
  return `🤝 **Match nul** (${why})`;
}
const AI_WIN = ['Une IA de niveau {level} t\'a battu. Réfléchis à tes choix de vie.', 'La machine gagne, comme prévu.'];
const AI_LOSS = ['Tu as battu une IA de niveau {level}. Ne prends pas la grosse tête.', 'Bravo, tu as gagné contre un programme qui réfléchit une seconde.'];
const pickOne = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];

function gameMessage(g, rand = Math.random) {
  if (g.state === 'challenge') return challengeMessage(g);
  // Défi fini sans partie (refusé, retiré, expiré) : pas encore de couleurs, le plateau ne s'affiche pas.
  const ended = g.state === 'done' && table.challengeEnd(g, CHALLENGE_TITLE);
  if (ended) return ended;
  const head = `${sideName('w')} : ${who(g, 'w')}\n${sideName('b')} : ${who(g, 'b')}`;
  const last = movePhrase(g);
  if (g.state === 'done') return endMessage(g, head, last, rand);
  const t = turn(g);
  const lines = [head, boardText(g)];
  if (last) lines.push(last + (g.chess.isCheck() ? ' · **Échec !**' : ''));
  if (g.thinking) lines.push('🤔 **L\'IA réfléchit…**');
  else if (g.selected) lines.push(`**${NAME_FR[g.chess.get(g.selected).type]} ${g.selected}** choisi : indique la case d'arrivée (cases marquées sur le plateau).`);
  else lines.push(`Au tour de ${who(g, t)} (${sideName(t)}) · ⏱️ <t:${Math.floor(g.deadline / 1000)}:R>`);
  if (g.drawOffer) lines.push(`🤝 ${who(g, g.drawOffer)} propose la nulle. ${who(g, other(g.drawOffer))} peut accepter ou refuser.`);
  if (g.stake) lines.push(stakes.line(g));
  const hist = historyText(g);
  return {
    content: '',
    embeds: [{ color: COLOR.play, title: '♟️ Échecs', description: lines.join('\n\n'), ...(hist ? { footer: { text: hist } } : {}) }],
    components: components(g),
    allowed_mentions: NO_PING,
  };
}
// ROY des deux joueurs (texte commun à tous les jeux : ranked.rewardText).
function rewardLine(g) {
  const draw = g.result.winner === null;
  const wId = draw ? g.w : playerOf(g, g.result.winner);
  const lId = draw ? g.bl : playerOf(g, other(g.result.winner));
  return ranked.rewardText(g.reward, wId, lId, { shortReason: 'Partie trop courte (moins de 2 coups chacun)' });
}
function endMessage(g, head, last, rand) {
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
  const plies = g.log.length;
  const pgn = plies ? g.chess.pgn().split('\n').filter((l) => !l.startsWith('[')).join(' ').trim().slice(0, 900) : '';
  const lines = [head, boardText(g), resultLine(g)];
  if (last) lines.push(last);
  if (extra) lines.push(`*${extra}*`);
  if (g.stake) lines.push(stakes.result(g, (id) => `<@${id}>`));
  if (g.level) lines.push('_Partie contre l\'IA : sans ROY._');
  else if (g.reward) lines.push(rewardLine(g));
  return {
    content: '',
    embeds: [{ color, title: '♟️ Partie terminée', description: lines.join('\n\n'), ...(pgn ? { footer: { text: `${plies} coup${plies > 1 ? 's' : ''}` } } : {}), ...(pgn ? { fields: [{ name: 'Partie (PGN)', value: `\`\`\`\n${pgn}\n\`\`\`` }] } : {}) }],
    components: economy.siteRow('echecs'),
    allowed_mentions: NO_PING,
  };
}

// Fenêtre de saisie d'un coup (custom_id ch:mod:<id>).
function moveModal(id) {
  return {
    custom_id: `ch:mod:${id}`,
    title: 'Échecs · saisir un coup',
    components: [{ type: 1, components: [{ type: 4, custom_id: 'coup', style: 1, required: true, min_length: 2, max_length: 12, label: 'Ton coup', placeholder: 'e2e4, Cf3, O-O, e7e8d' }] }],
  };
}

module.exports = {
  commandPayload, COMMAND_NAME, BUTTON_RE, MODAL_RE, COOLDOWN_MS, MOVE_MS, CHALLENGE_MS, EMOJI_KEYS,
  LEVELS: ai.LEVELS, movesByFrom, challenge, startAI, accept, refuse, get, busy, of, live, checkPlayer: check, checkTurn, aiToMove, signature, stale, select, clear, play, playText, aiMove, resign, offerDraw, answerDraw, sweep, resetForTests,
  gameMessage, moveModal,  boardText, frSan,
};
