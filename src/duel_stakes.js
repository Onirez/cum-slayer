'use strict';
// Mise d'un duel entre deux membres (/duel mise, demandé par le créateur le 22 déc. 2026) : chacun mise le même montant et le
// gagnant empoche les deux mises, moins 5 % pour la banque du Royaume (economy.payPot, demandé par le créateur le 23 déc. 2026).
// Nulle, défi refusé, expiré ou retiré, partie annulée : chacun récupère la sienne.
// La mise du défieur est débitée au défi, celle du défié quand il accepte (economy.hold : rendues si le pont redémarre).
// Utilisé par src/duel.js (pierre-feuille-ciseaux) et src/game_table.js (échecs, puissance 4). Pas de Discord ici.
const economy = require('./economy');
const casinoLog = require('./casino_log');

const MIN = 10;
const MAX = 10_000;
const GAME = 'duel';
const holdKey = (g, id) => `${g.id}:${id}`;

// Au défi : la mise du défieur (g.a). { ok: true } ou { ok: false, reason: 'stake' | 'funds', balance }.
function open(g, amount) {
  if (!amount) return { ok: true };
  if (!Number.isInteger(amount) || amount < MIN || amount > MAX) return { ok: false, reason: 'stake' };
  const held = economy.hold(g.a, holdKey(g, g.a), amount, GAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: amount };
  g.stake = { amount, held: [g.a], done: null };
  return { ok: true };
}
// Le défié (g.b) accepte : sa mise. Sans assez de ROY, le défi reste ouvert.
function join(g) {
  if (!g.stake || g.stake.held.includes(g.b)) return { ok: true };
  const held = economy.hold(g.b, holdKey(g, g.b), g.stake.amount, GAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: g.stake.amount };
  g.stake.held.push(g.b);
  return { ok: true };
}
// Fin (une seule fois) : winnerId empoche le pot si les deux mises sont en jeu ; sinon chacun récupère la sienne.
function settle(g, winnerId = null) {
  const s = g.stake;
  if (!s || s.done) return s ? s.done : null;
  const won = winnerId && s.held.length === 2 && s.held.includes(winnerId);
  const keys = s.held.map((id) => holdKey(g, id));
  const paid = won ? economy.payPot(winnerId, keys) : null;
  if (!won) for (const key of keys) economy.refund(key);
  else for (const id of s.held) casinoLog.add({ id, game: GAME, bet: s.amount, payout: id === winnerId ? paid.paid : 0 });
  s.done = won ? { winner: winnerId, pot: paid.paid, fee: paid.fee } : { refunded: s.held.length };
  return s.done;
}

// ---------- textes ----------
const coin = () => economy.coin();
// Défi et partie en cours.
const line = (g) => (g.stake ? `${coin()} Mise : **${economy.fmt(g.stake.amount)}** ${economy.UNIT} chacun · le gagnant empoche **${economy.fmt(g.stake.amount * 2 - Math.floor(g.stake.amount * 2 * economy.DUEL_FEE))}** (${Math.round(economy.DUEL_FEE * 100)} % pour la banque)` : null);
// Fin : qui empoche, ou mises rendues. name(id) : le nom à afficher.
function result(g, name) {
  const d = g.stake && g.stake.done;
  if (!d) return null;
  if (d.winner) return `${coin()} ${name(d.winner)} empoche **${economy.fmt(d.pot)}** ${economy.UNIT}${d.fee ? ` (${economy.fmt(d.fee)} pour la banque)` : ''}`;
  if (!d.refunded) return null;
  return `${coin()} ${d.refunded > 1 ? 'Mises rendues' : 'Mise rendue'} (${economy.fmt(g.stake.amount)} ${economy.UNIT}${d.refunded > 1 ? ' chacun' : ''}).`;
}

module.exports = { MIN, MAX, open, join, settle, line, result };
