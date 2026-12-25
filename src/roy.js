'use strict';
// API des ROY (https://royaume-games.camilledugas.me/api/docs) : la seule source des soldes et de la banque du Royaume (demandé par
// le créateur le 24 déc. 2026). Ici, seulement les appels ; src/economy.js décide quoi payer et garde ce qui reste à confirmer.
//
// Chaque mouvement porte un numéro (tx) : renvoyé avec le même, l'API ne l'applique qu'une fois, on peut donc réessayer sans risque.
// Réponse : { ok: true, … } avec les nouveaux soldes (duplicate : déjà appliqué, sans les soldes), ou { ok: false, reason } :
//   funds    le joueur n'a pas assez (balance), rien n'a bougé
//   bank     la banque n'a pas assez, rien n'a bougé
//   account  l'API ne connaît pas ce membre
//   refused  demande invalide
//   api      pas de réponse, clé absente ou refusée : le mouvement est peut-être passé, à rejouer avec le même numéro
const config = require('./config');

const TRY_MS = Number(process.env.ROY_TRY_MS) || 4_000; // raccourci par les tests. Discord ne laisse que 3 s pour répondre : au-delà, src/slash_games.js accuse réception en attendant
const TRIES = 2;

let log = () => {};
const setLog = (fn) => { log = fn; };
const ready = () => Boolean(config.royApiKey());

async function call(path, body = null) {
  for (let i = 0; ready() && i < TRIES; i++) {
    const at = Date.now();
    let why;
    try {
      const res = await fetch(`${config.royApiUrl()}/api/${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(TRY_MS),
        headers: { Authorization: `Bearer ${config.royApiKey()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = await res.json().catch(() => null);
      if (data && [200, 400, 404, 422].includes(res.status)) return { status: res.status, data };
      why = `http_${res.status}`;
    } catch (err) { why = err.name === 'TimeoutError' ? 'timeout' : 'network'; }
    log(`roy api failed ${body ? 'POST' : 'GET'} /${path.replace(/\d{5,}/, ':id')} reason=${why} ms=${Date.now() - at}`);
    if (why === 'http_401') break; // clé refusée : inutile d'insister
  }
  return { status: 0, data: null };
}
const REFUSED = { 400: 'refused', 404: 'account' };

async function move(path, tx, body) {
  const { status, data } = await call(path, { transactionID: tx, ...body });
  if (status === 200 && data.status === 'applied') return { ok: true, ...data };
  if (status === 200 && data.status === 'duplicate') return { ok: true, duplicate: true };
  if (status === 422 && data.status === 'insufficient_funds') return { ok: false, reason: 'funds', balance: data.balance };
  if (status === 422 && data.status === 'bank_insufficient_funds') return { ok: false, reason: 'bank' };
  if (status === 400) log(`roy api refused POST /${path}: ${String(data.message).slice(0, 200)}`);
  return { ok: false, reason: REFUSED[status] || 'api' };
}
const reasonOf = (label) => String(label).slice(0, 200);
const withBank = (r) => (r.ok && !r.duplicate ? { ok: true, balance: r.balance, bank: r.bankBalance } : r);
// Un membre paie la banque (mise, achat), la banque paie un membre (gain, récompense), un membre paie un autre membre.
const payment = async (tx, { id, amount, label }) => withBank(await move('bank/payments', tx, { discordID: id, amount, reason: reasonOf(label) }));
const payout = async (tx, { id, amount, label }) => withBank(await move('bank/payouts', tx, { discordID: id, amount, reason: reasonOf(label) }));
async function transfer(tx, { id, to, amount, label }) {
  const r = await move('transfers', tx, { fromDiscordID: id, toDiscordID: to, amount, reason: reasonOf(label) });
  return r.ok && !r.duplicate ? { ok: true, balance: r.fromBalance, toBalance: r.toBalance } : r;
}

async function read(path, pick) {
  const { status, data } = await call(path);
  const value = status === 200 ? pick(data) : null;
  return value === null ? { ok: false, reason: REFUSED[status] || 'api' } : { ok: true, ...value };
}
const amountOf = (data) => (Number.isInteger(data.balance) ? { balance: data.balance } : null);
const bank = () => read('bank', amountOf);
const player = (id) => read(`players/${id}`, amountOf);
const players = () => read('players', (list) => (Array.isArray(list) ? { players: list.filter((p) => Number.isInteger(p?.balance)).map((p) => ({ id: String(p.discordID), balance: p.balance })) } : null));

module.exports = { setLog, ready, payment, payout, transfer, bank, player, players };
