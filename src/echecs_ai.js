'use strict';
// Adversaire IA des échecs : alpha-bêta avec approfondissement itératif, recherche des prises aux feuilles (l'IA ne laisse
// plus une pièce en prise juste après l'horizon), évaluation matériel + tables de position mise à jour coup par coup.
// Vitesse : l'API publique de chess.js calcule la notation, la FEN et le mat de chaque coup (environ 80 fois plus lent).
// La recherche passe donc par ses méthodes internes _moves / _makeMove / _undoMove (chess.js 1.4.0, version figée dans
// package.json et vérifiée par tests/test-echecs.js). Elle tourne dans un worker_thread jetable (src/echecs_worker.js).
const path = require('path');
const { Worker } = require('worker_threads');
const { Chess } = require('chess.js');

// niveau -> { depth, q (profondeur de la recherche des prises, 0 = aucune), ms (délai max), noise (bruit en centipions, pour jouer moins bien) }
const LEVELS = {
  facile: { label: 'Facile', depth: 1, q: 0, ms: 500, noise: 90 },
  moyen: { label: 'Moyen', depth: 3, q: 4, ms: 1500, noise: 15 },
  difficile: { label: 'Difficile', depth: 8, q: 8, ms: 3000, noise: 0 },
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
// Cases : index 0..63, a8 = 0 (comme les tables). Pour les noirs, miroir vertical.
const idx = (sq) => (8 - Number(sq[1])) * 8 + (sq.charCodeAt(0) - 97);
const pst = (piece, color, i) => PST[piece][color === 'w' ? i : i ^ 56];
// Coups internes de chess.js : from / to en 0x88 (a8 = 0, h1 = 119), flags en bits.
const EP = 8; const KSIDE = 32; const QSIDE = 64;
const sq64 = (i) => (i >> 4) * 8 + (i & 7);
const algebraic = (i) => 'abcdefgh'[i & 7] + (8 - (i >> 4));

// Évaluation du point de vue des blancs, calculée une fois puis mise à jour coup par coup (delta).
function evaluate(chess) {
  let score = 0;
  for (const row of chess.board()) {
    for (const p of row) if (p) score += (p.color === 'w' ? 1 : -1) * (VALUE[p.type] + pst(p.type, p.color, idx(p.square)));
  }
  return score;
}
function delta(m) {
  const from = sq64(m.from); const to = sq64(m.to);
  const end = m.promotion || m.piece;
  let d = VALUE[end] - VALUE[m.piece] + pst(end, m.color, to) - pst(m.piece, m.color, from);
  if (m.captured) {
    // Prise en passant : le pion pris est derrière la case d'arrivée.
    const at = m.flags & EP ? to + (m.color === 'w' ? 8 : -8) : to;
    d += VALUE[m.captured] + pst(m.captured, m.color === 'w' ? 'b' : 'w', at);
  }
  if (m.flags & KSIDE) d += pst('r', m.color, to - 1) - pst('r', m.color, to + 1); // roque : la tour bouge aussi
  else if (m.flags & QSIDE) d += pst('r', m.color, to + 1) - pst('r', m.color, to - 2);
  return m.color === 'w' ? d : -d;
}
// Ordre des coups : prises (grosse victime, petit attaquant) et promotions d'abord.
const orderKey = (m) => (m.captured ? VALUE[m.captured] * 10 - VALUE[m.piece] : 0) + (m.promotion ? 800 + VALUE[m.promotion] : 0);
function sorted(moves) {
  return moves.map((m) => ({ m, k: orderKey(m) })).sort((a, b) => b.k - a.k).map((x) => x.m);
}

class Timeout extends Error {}
const tick = (ctx) => { if ((++ctx.nodes & 1023) === 0 && Date.now() > ctx.deadline) throw new Timeout(); };

// Recherche des prises : on ne s'arrête que sur une position calme (le camp au trait peut toujours « ne rien prendre »).
// En échec, toutes les parades sont examinées. Mat et pat sont détectés ici aussi.
function quiesce(c, alpha, beta, score, ply, ctx, q) {
  tick(ctx);
  const moves = c._moves({ legal: true });
  const check = c.isCheck();
  if (!moves.length) return check ? -(MATE - ply) : 0;
  const stand = (c.turn() === 'w' ? 1 : -1) * score;
  if (q <= 0) return stand;
  let best = -Infinity;
  if (!check) {
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    best = stand;
  }
  for (const m of sorted(check ? moves : moves.filter((x) => x.captured || x.promotion))) {
    c._makeMove(m);
    const v = -quiesce(c, -beta, -alpha, score + delta(m), ply + 1, ctx, q - 1);
    c._undoMove();
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

function search(c, depth, alpha, beta, score, ply, ctx) {
  if (depth <= 0) return quiesce(c, alpha, beta, score, ply, ctx, ctx.q);
  tick(ctx);
  const moves = c._moves({ legal: true });
  if (!moves.length) return c.isCheck() ? -(MATE - ply) : 0;
  let best = -Infinity;
  for (const m of sorted(moves)) {
    c._makeMove(m);
    const v = -search(c, depth - 1, -beta, -alpha, score + delta(m), ply + 1, ctx);
    c._undoMove();
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

const pick = (m) => ({ from: algebraic(m.from), to: algebraic(m.to), promotion: m.promotion });

// Meilleur coup de la position (FEN) pour un niveau : { from, to, promotion } ou null s'il n'y a aucun coup.
function bestMove(fen, level = 'moyen', rand = Math.random) {
  const cfg = LEVELS[level] || LEVELS.moyen;
  const chess = new Chess(fen);
  let moves = sorted(chess._moves({ legal: true }));
  if (!moves.length) return null;
  if (moves.length === 1) return pick(moves[0]);
  const base = evaluate(chess);
  const ctx = { deadline: Date.now() + cfg.ms, nodes: 0, q: cfg.q };
  let scored = null;
  // Approfondissement itératif : on garde la dernière profondeur terminée à temps.
  for (let depth = 1; depth <= cfg.depth; depth++) {
    const out = [];
    try {
      // Fenêtre : un coup à plus de `noise` du meilleur ne sera jamais choisi, on n'a besoin que d'une borne pour lui.
      let alpha = -Infinity;
      for (const m of moves) {
        chess._makeMove(m);
        const v = -search(chess, depth - 1, -Infinity, -alpha, base + delta(m), 1, ctx);
        chess._undoMove();
        out.push({ m, v });
        if (v - (cfg.noise ? cfg.noise + 1 : 0) > alpha) alpha = v - (cfg.noise ? cfg.noise + 1 : 0);
      }
      scored = out.sort((a, b) => b.v - a.v);
      moves = scored.map((x) => x.m); // profondeur suivante : le meilleur coup d'abord, les coupures arrivent plus tôt
      if (scored[0].v > MATE / 2) break; // mat trouvé
    } catch (err) {
      if (!(err instanceof Timeout)) throw err;
      // Profondeur interrompue : sans bruit, les coups déjà examinés (le meilleur précédent d'abord) valent mieux que l'ancien calcul.
      if (!cfg.noise && out.length) scored = out.sort((a, b) => b.v - a.v);
      break;
    }
  }
  if (!scored) return pick(moves[Math.floor(rand() * moves.length)]);
  const top = scored[0].v;
  // Bruit : parmi les coups à moins de `noise` centipions du meilleur, on en prend un au hasard (jamais si un mat est en vue).
  const pool = top > MATE / 2 ? [scored[0]] : scored.filter((x) => x.v >= top - cfg.noise);
  return pick(pool[Math.floor(rand() * pool.length)].m);
}

// Lance la recherche dans un worker jetable ; repli sur un coup légal quelconque si le worker échoue.
// Au plus WORKERS calculs à la fois (machine de 256 Mo, parties du site comprises) : les autres attendent leur tour.
const WORKERS = 2;
let running = 0;
const waiting = [];
async function think(fen, level = 'moyen') {
  if (running >= WORKERS) await new Promise((go) => { waiting.push(go); }); else running += 1;
  try { return await compute(fen, level); } finally { const go = waiting.shift(); if (go) go(); else running -= 1; }
}
function compute(fen, level) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (move) => { if (done) return; done = true; clearTimeout(timer); worker.terminate().catch(() => {}); resolve(move); };
    const fallback = () => { const ms = new Chess(fen).moves({ verbose: true }); const m = ms[Math.floor(Math.random() * ms.length)]; return m ? { from: m.from, to: m.to, promotion: m.promotion } : null; };
    const worker = new Worker(path.join(__dirname, 'echecs_worker.js'), { workerData: { fen, level }, resourceLimits: { maxOldGenerationSizeMb: 48 } });
    const timer = setTimeout(() => finish(fallback()), (LEVELS[level] || LEVELS.moyen).ms + 3000);
    worker.once('message', (m) => finish(m));
    worker.once('error', () => finish(fallback()));
    worker.once('exit', () => finish(fallback()));
  });
}

module.exports = { LEVELS, bestMove, think, evaluate, delta };
