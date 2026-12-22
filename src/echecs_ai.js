'use strict';
// Adversaire IA des échecs : recherche alpha-bêta simple (matériel + tables de position) sur chess.js.
// La recherche tourne dans un worker_thread jetable (src/echecs_worker.js) pour ne jamais bloquer le pont.
const path = require('path');
const { Worker } = require('worker_threads');
const { Chess } = require('chess.js');

// niveau -> { depth, ms (délai max), noise (bruit en centipions, pour jouer moins bien) }
const LEVELS = {
  facile: { label: 'Facile', depth: 1, ms: 500, noise: 90 },
  moyen: { label: 'Moyen', depth: 2, ms: 1500, noise: 15 },
  difficile: { label: 'Difficile', depth: 4, ms: 3000, noise: 0 },
};
const VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const MATE = 100000;

// Tables de position (point de vue des blancs, rangée 8 en haut) : centre et développement valorisés.
const PST = {
  p: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  n: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
  b: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
  r: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
  q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
  k: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
};
// Case « e4 » -> index 0..63 (a8 = 0). Pour les noirs, miroir vertical.
const idx = (sq) => (8 - Number(sq[1])) * 8 + (sq.charCodeAt(0) - 97);
const pst = (piece, color, sq) => PST[piece][color === 'w' ? idx(sq) : idx(sq) ^ 56];

// Évaluation du point de vue des blancs, calculée une fois puis mise à jour coup par coup.
function evaluate(chess) {
  let score = 0;
  for (const row of chess.board()) {
    for (const p of row) if (p) score += (p.color === 'w' ? 1 : -1) * (VALUE[p.type] + pst(p.type, p.color, p.square));
  }
  return score;
}
function delta(m) {
  const sign = m.color === 'w' ? 1 : -1;
  const end = m.promotion || m.piece;
  let d = VALUE[end] - VALUE[m.piece] + pst(end, m.color, m.to) - pst(m.piece, m.color, m.from);
  if (m.captured) d += VALUE[m.captured] + pst(m.captured, m.color === 'w' ? 'b' : 'w', m.to);
  if (m.flags.includes('e')) d += VALUE.p; // prise en passant : on a compté la case d'arrivée, pas celle du pion
  return sign * d;
}
const order = (a, b) => (b.captured ? VALUE[b.captured] * 10 - VALUE[b.piece] : 0) - (a.captured ? VALUE[a.captured] * 10 - VALUE[a.piece] : 0) + (b.promotion ? 800 : 0) - (a.promotion ? 800 : 0);

class Timeout extends Error {}

function search(chess, depth, alpha, beta, score, ply, ctx) {
  if (Date.now() > ctx.deadline) throw new Timeout();
  if (depth === 0) {
    // Mat d�tect� seulement quand le roi est en �chec : �vite de g�n�rer tous les coups � chaque feuille.
    if (chess.isCheck() && !chess.moves().length) return -(MATE - ply);
    return (chess.turn() === 'w' ? 1 : -1) * score;
  }
  const moves = chess.moves({ verbose: true });
  if (!moves.length) return chess.isCheck() ? -(MATE - ply) : 0;
  moves.sort(order);
  let best = -Infinity;
  for (const m of moves) {
    chess.move(m);
    const v = -search(chess, depth - 1, -beta, -alpha, score + delta(m), ply + 1, ctx);
    chess.undo();
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

// Meilleur coup de la position (FEN) pour un niveau : { from, to, promotion } ou null s'il n'y a aucun coup.
function bestMove(fen, level = 'moyen', rand = Math.random) {
  const cfg = LEVELS[level] || LEVELS.moyen;
  const chess = new Chess(fen);
  const moves = chess.moves({ verbose: true });
  if (!moves.length) return null;
  if (moves.length === 1) return pick(moves[0]);
  const base = evaluate(chess);
  const ctx = { deadline: Date.now() + cfg.ms };
  let scored = null;
  // Approfondissement itératif : on garde la dernière profondeur terminée à temps.
  for (let depth = 1; depth <= cfg.depth; depth++) {
    try {
      const out = [];
      moves.sort(order);
      let alpha = -Infinity;
      for (const m of moves) {
        chess.move(m);
        const v = -search(chess, depth - 1, -Infinity, -alpha, base + delta(m), 1, ctx);
        chess.undo();
        out.push({ m, v });
        if (!cfg.noise && v > alpha) alpha = v;
      }
      scored = out;
      if (scored.some((s) => s.v > MATE / 2)) break; // mat trouvé
    } catch (err) {
      if (!(err instanceof Timeout)) throw err;
      break;
    }
  }
  if (!scored) return pick(moves[Math.floor(rand() * moves.length)]);
  scored.sort((a, b) => b.v - a.v);
  const top = scored[0].v;
  // Bruit : parmi les coups à moins de `noise` centipions du meilleur, on en prend un au hasard (jamais si un mat est en vue).
  const pool = top > MATE / 2 ? [scored[0]] : scored.filter((s) => s.v >= top - cfg.noise);
  return pick(pool[Math.floor(rand() * pool.length)].m);
}
const pick = (m) => ({ from: m.from, to: m.to, promotion: m.promotion });

// Lance la recherche dans un worker jetable ; repli sur un coup légal quelconque si le worker échoue.
function think(fen, level = 'moyen') {
  return new Promise((resolve) => {
    let done = false;
    const finish = (move) => { if (done) return; done = true; clearTimeout(timer); worker.terminate().catch(() => {}); resolve(move); };
    const fallback = () => { const ms = new Chess(fen).moves({ verbose: true }); return ms.length ? pick(ms[Math.floor(Math.random() * ms.length)]) : null; };
    const worker = new Worker(path.join(__dirname, 'echecs_worker.js'), { workerData: { fen, level }, resourceLimits: { maxOldGenerationSizeMb: 48 } });
    const timer = setTimeout(() => finish(fallback()), (LEVELS[level] || LEVELS.moyen).ms + 3000);
    worker.once('message', (m) => finish(m));
    worker.once('error', () => finish(fallback()));
    worker.once('exit', () => finish(fallback()));
  });
}

module.exports = { LEVELS, bestMove, think, evaluate };
