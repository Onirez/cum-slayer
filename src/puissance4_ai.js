'use strict';
// Adversaire IA du puissance 4 : negamax alpha-bêta avec approfondissement itératif et délai maximal.
// Plateau : tableau plat de 42 cases, index = rangée * 7 + colonne, rangée 0 en bas ; 0 = vide, 1 / 2 = joueurs.
const COLS = 7;
const ROWS = 6;
const WIN = 1_000_000;

// niveau -> { depth, ms (délai max), noise (écart de score toléré pour jouer moins bien) }
const LEVELS = {
  facile: { label: 'Facile', depth: 2, ms: 100, noise: 60 },
  moyen: { label: 'Moyen', depth: 5, ms: 150, noise: 6 },
  difficile: { label: 'Difficile', depth: 12, ms: 300, noise: 0 },
};
const ORDER = [3, 2, 4, 1, 5, 0, 6]; // le centre d'abord : meilleure coupure alpha-bêta

const newBoard = () => new Uint8Array(COLS * ROWS);
// Première rangée libre de la colonne, ou -1 si elle est pleine.
function freeRow(board, col) {
  for (let r = 0; r < ROWS; r++) if (!board[r * COLS + col]) return r;
  return -1;
}
// Cases de l'alignement de 4 passant par (col, row) pour ce joueur, ou null.
function lineAt(board, col, row, player) {
  for (const [dc, dr] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const cells = [[col, row]];
    for (const sign of [1, -1]) {
      let c = col + dc * sign; let r = row + dr * sign;
      while (c >= 0 && c < COLS && r >= 0 && r < ROWS && board[r * COLS + c] === player) {
        cells.push([c, r]); c += dc * sign; r += dr * sign;
      }
    }
    if (cells.length >= 4) return cells;
  }
  return null;
}

// Score d'une fenêtre de 4 cases pour `me`.
function windowScore(mine, theirs, empty) {
  if (mine && theirs) return 0;
  if (mine === 3 && empty === 1) return 5;
  if (mine === 2 && empty === 2) return 2;
  if (theirs === 3 && empty === 1) return -6;
  return 0;
}
function evaluate(board, me) {
  let score = 0;
  for (let r = 0; r < ROWS; r++) if (board[r * COLS + 3] === me) score += 3;
  for (const [dc, dr] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const er = r + 3 * dr; const ec = c + 3 * dc;
        if (ec < 0 || ec >= COLS || er < 0 || er >= ROWS) continue;
        let mine = 0; let theirs = 0; let empty = 0;
        for (let k = 0; k < 4; k++) {
          const v = board[(r + k * dr) * COLS + c + k * dc];
          if (v === me) mine++; else if (v === 0) empty++; else theirs++;
        }
        score += windowScore(mine, theirs, empty);
      }
    }
  }
  return score;
}

class Timeout extends Error {}

// Valeur de la position pour `player` qui doit jouer (me = le joueur dont on cherche le meilleur coup).
function negamax(board, player, me, depth, alpha, beta, ply, ctx) {
  if (Date.now() > ctx.deadline) throw new Timeout();
  const cols = ORDER.filter((c) => board[(ROWS - 1) * COLS + c] === 0);
  if (!cols.length) return 0;
  if (depth === 0) return (player === me ? 1 : -1) * evaluate(board, me);
  let best = -Infinity;
  for (const c of cols) {
    const r = freeRow(board, c);
    board[r * COLS + c] = player;
    const v = lineAt(board, c, r, player) ? WIN - ply : -negamax(board, 3 - player, me, depth - 1, -beta, -alpha, ply + 1, ctx);
    board[r * COLS + c] = 0;
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

// Meilleure colonne pour `player` (0..6), ou -1 si le plateau est plein.
function bestMove(board, player, level = 'moyen', rand = Math.random) {
  const cfg = LEVELS[level] || LEVELS.moyen;
  const work = Uint8Array.from(board);
  const cols = ORDER.filter((c) => work[(ROWS - 1) * COLS + c] === 0);
  if (!cols.length) return -1;
  if (cols.length === 1) return cols[0];
  const ctx = { deadline: Date.now() + cfg.ms };
  let scored = null;
  for (let depth = 1; depth <= cfg.depth; depth++) {
    try {
      const out = [];
      for (const c of cols) {
        const r = freeRow(work, c);
        work[r * COLS + c] = player;
        const v = lineAt(work, c, r, player) ? WIN : -negamax(work, 3 - player, player, depth - 1, -Infinity, Infinity, 1, ctx);
        work[r * COLS + c] = 0;
        out.push({ c, v });
      }
      scored = out;
      if (out.some((s) => s.v >= WIN - 50)) break; // victoire forcée trouvée
    } catch (err) {
      if (!(err instanceof Timeout)) throw err;
      break;
    }
  }
  if (!scored) return cols[0];
  scored.sort((a, b) => b.v - a.v);
  const top = scored[0].v;
  // Une victoire ou une défaite forcée n'est jamais « arrondie » par le bruit.
  const pool = Math.abs(top) >= WIN - 50 ? [scored[0]] : scored.filter((s) => s.v >= top - cfg.noise && s.v > -WIN + 50);
  return (pool.length ? pool : [scored[0]])[Math.floor(rand() * (pool.length || 1))].c;
}

module.exports = { COLS, ROWS, LEVELS, newBoard, freeRow, lineAt, bestMove };
