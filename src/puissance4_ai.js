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
  difficile: { label: 'Difficile', depth: 12, ms: 200, noise: 0 },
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
  let best = null;
  for (const [dc, dr] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const cells = [[col, row]];
    for (const sign of [1, -1]) {
      let c = col + dc * sign; let r = row + dr * sign;
      while (c >= 0 && c < COLS && r >= 0 && r < ROWS && board[r * COLS + c] === player) {
        cells.push([c, r]); c += dc * sign; r += dr * sign;
      }
    }
    if (cells.length >= 4 && cells.length > (best?.length || 0)) best = cells;
  }
  return best;
}

// Même test sans rien allouer (la recherche l'appelle à chaque coup) : vrai si (col, row) aligne 4 jetons de ce joueur.
const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];
function connects(board, col, row, player) {
  for (const [dc, dr] of DIRS) {
    let n = 1;
    for (let c = col + dc, r = row + dr; c >= 0 && c < COLS && r >= 0 && r < ROWS && board[r * COLS + c] === player; c += dc, r += dr) n++;
    for (let c = col - dc, r = row - dr; c >= 0 && c < COLS && r >= 0 && r < ROWS && board[r * COLS + c] === player; c -= dc, r -= dr) n++;
    if (n >= 4) return true;
  }
  return false;
}

// Score d'une fenêtre de 4 cases pour `me`.
function windowScore(mine, theirs, empty) {
  if (mine && theirs) return 0;
  if (mine === 3 && empty === 1) return 5;
  if (mine === 2 && empty === 2) return 2;
  if (theirs === 3 && empty === 1) return -6;
  return 0;
}
// Les 69 fenêtres de 4 cases du plateau, calculées une fois (4 index par fenêtre).
const WINDOWS = Uint8Array.from(DIRS.flatMap(([dc, dr]) => {
  const out = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const er = r + 3 * dr; const ec = c + 3 * dc;
      if (ec >= 0 && ec < COLS && er >= 0 && er < ROWS) for (let k = 0; k < 4; k++) out.push((r + k * dr) * COLS + c + k * dc);
    }
  }
  return out;
}));
function evaluate(board, me) {
  let score = 0;
  for (let r = 0; r < ROWS; r++) if (board[r * COLS + 3] === me) score += 3;
  for (let i = 0; i < WINDOWS.length; i += 4) {
    let mine = 0; let theirs = 0;
    for (let k = 0; k < 4; k++) {
      const v = board[WINDOWS[i + k]];
      if (v === me) mine++; else if (v !== 0) theirs++;
    }
    score += windowScore(mine, theirs, 4 - mine - theirs);
  }
  return score;
}

class Timeout extends Error {}

// Valeur de la position pour `player` qui doit jouer (me = le joueur dont on cherche le meilleur coup).
function negamax(board, player, me, depth, alpha, beta, ply, ctx) {
  if ((++ctx.nodes & 1023) === 0 && Date.now() > ctx.deadline) throw new Timeout();
  if (depth === 0) return board.includes(0) ? (player === me ? 1 : -1) * evaluate(board, me) : 0;
  let best = -Infinity;
  for (const c of ORDER) {
    const r = freeRow(board, c);
    if (r < 0) continue;
    board[r * COLS + c] = player;
    const v = connects(board, c, r, player) ? WIN - ply : -negamax(board, 3 - player, me, depth - 1, -beta, -alpha, ply + 1, ctx);
    board[r * COLS + c] = 0;
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best === -Infinity ? 0 : best; // plateau plein : nulle
}

// Meilleure colonne pour `player` (0..6), ou -1 si le plateau est plein.
function bestMove(board, player, level = 'moyen', rand = Math.random) {
  const cfg = LEVELS[level] || LEVELS.moyen;
  const work = Uint8Array.from(board);
  let cols = ORDER.filter((c) => work[(ROWS - 1) * COLS + c] === 0);
  if (!cols.length) return -1;
  if (cols.length === 1) return cols[0];
  const ctx = { deadline: Date.now() + cfg.ms, nodes: 0 };
  let scored = null;
  for (let depth = 1; depth <= cfg.depth; depth++) {
    try {
      const out = [];
      for (const c of cols) {
        const r = freeRow(work, c);
        work[r * COLS + c] = player;
        const v = connects(work, c, r, player) ? WIN : -negamax(work, 3 - player, player, depth - 1, -Infinity, Infinity, 1, ctx);
        work[r * COLS + c] = 0;
        out.push({ c, v });
      }
      scored = out;
      // Profondeur suivante : les meilleures colonnes d'abord (à égalité, le centre), pour couper plus tôt.
      cols = out.slice().sort((a, b) => b.v - a.v || ORDER.indexOf(a.c) - ORDER.indexOf(b.c)).map((x) => x.c);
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
