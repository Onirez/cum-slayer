'use strict';
// Journal des parties à mise, pour la page des stats du casino (/admin/casino, demandée par le créateur le 25 déc. 2026) : une
// ligne JSON par joueur et par partie réglée. Les bilans (data/economy.json) ne gardent que des totaux, sans dates. Ajouté en fin
// de fichier ; au-delà de MAX_BYTES, le fichier passe en « .1 » et remplace le précédent.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const MAX_BYTES = 4 * 1024 * 1024; // ~45 000 parties par fichier : lisible sans peine sur la box à 256 Mo
const beside = (name) => path.join(path.dirname(process.env.ECONOMY_FILE || path.join(config.DATA_DIR, 'economy.json')), name);
const file = () => beside('casino_games.jsonl');
const giftFile = () => beside('casino_gifts.jsonl'); // dons entre membres (/roy donner, /pay), même format de fichier

function append(f, row) {
  try {
    if (fs.existsSync(f) && fs.statSync(f).size >= MAX_BYTES) fs.renameSync(f, `${f}.1`);
    fs.appendFileSync(f, `${JSON.stringify(row)}\n`);
  } catch (err) { console.error(`casino log: ${err.code || err.message}`); }
}

// p : ce qui revient au joueur (mise comprise, jackpot compris) ; j : la part du jackpot. Un disque plein ne casse pas la partie.
function add({ id, game, bet, payout, mult = null, jackpot = 0, at = Date.now() }) {
  if (!(bet > 0)) return;
  append(file(), { t: at, id, g: game, b: bet, p: payout, ...(mult ? { m: mult } : {}), ...(jackpot ? { j: jackpot } : {}) });
}
const addGift = ({ from, to, amount, id = null, at = Date.now() }) => append(giftFile(), { t: at, from, to, n: amount, ...(id ? { id } : {}) });
// Ajoute les dons du Royaume pas encore notés ({ id, from, to, amount, at }). Un don d'ici noté sans numéro se reconnaît à ses
// membres, son montant et son heure.
const SAME_MS = 10 * 60_000;
function mergeGifts(list) {
  const known = readGifts();
  const ids = new Set(known.map((g) => g.id));
  const unnamed = known.filter((g) => !g.id);
  for (const g of [...list].sort((a, b) => a.at - b.at)) {
    if (ids.has(g.id)) continue;
    const i = unnamed.findIndex((k) => k.from === g.from && k.to === g.to && k.n === g.amount && Math.abs(k.t - g.at) < SAME_MS);
    if (i >= 0) unnamed.splice(i, 1); else addGift(g);
  }
}
// Chaque changement de solde vu par le bot (flux des ROY et relectures), pour la courbe.
const balanceFile = () => beside('casino_balances.jsonl');
const addBalance = (id, balance, at = Date.now()) => append(balanceFile(), { t: at, id, s: balance });
const readBalances = (id) => lines(balanceFile()).filter((r) => r.id === id);
// Toutes les lignes gardées, dans l'ordre où elles ont été écrites.
function lines(name) {
  const out = [];
  for (const f of [`${name}.1`, name]) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch { /* ligne coupée par un arrêt */ }
    }
  }
  return out;
}
// Change dès qu'une partie, un don, economy.json ou un montant du Royaume change : la page ouverte des stats s'y fie.
function revision({ bank, money, pending }) {
  const stamp = (f) => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '0'; } };
  return [...[file(), giftFile(), process.env.ECONOMY_FILE || beside('economy.json')].map(stamp), bank, money, pending].join('_');
}
const read = () => lines(file());
const readGifts = () => lines(giftFile()).sort((a, b) => a.t - b.t);

module.exports = { add, addGift, mergeGifts, addBalance, readBalances, balanceFile, revision, read, readGifts, file, giftFile, MAX_BYTES };
