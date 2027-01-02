'use strict';
// API des ROY (https://roy.leroyaume.fun/) : la seule source des soldes et de la banque du Royaume (demandé par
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
const RETRY_MS = 1000; // flux des soldes coupé : rouvert après ce délai, doublé à chaque échec, jusqu'à RETRY_MAX
const RETRY_MAX = 60_000;

let log = () => {};
const setLog = (fn) => { log = fn; };
const ready = () => Boolean(config.royApiKey());

// Les mouvements des jeux de L'Arène partent avec sa clé : l'API tient ses comptes par clé. Reconnus à leur libellé, gardé avec le
// mouvement : rejoué, il reprend la même clé. Sans cette clé, celle du casino.
const ARENA = /au Chaos|en duel|^Partie entre membres|^Jeu à plusieurs/;
const keyFor = (body) => (ARENA.test(body?.reason) && config.arenaRoyKey()) || config.royApiKey();
async function call(path, body = null) {
  for (let i = 0; ready() && i < TRIES; i++) {
    const at = Date.now();
    let why;
    try {
      const res = await fetch(`${config.royApiUrl()}/${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(TRY_MS),
        headers: { Authorization: `Bearer ${keyFor(body)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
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

async function move(path, body) {
  const { status, data } = await call(path, body);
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
const payment = async (tx, { id, amount, label }) => withBank(await move('bank/payments', { transactionID: tx, discordID: id, amount, reason: reasonOf(label) }));
const payout = async (tx, { id, amount, label }) => withBank(await move('bank/payouts', { transactionID: tx, discordID: id, amount, reason: reasonOf(label) }));
const withBoth = (r) => (r.ok && !r.duplicate ? { ok: true, balance: r.fromBalance, toBalance: r.toBalance } : r);
const transfer = async (tx, { id, to, amount, label }) => withBoth(await move('transfers', { transactionID: tx, fromDiscordID: id, toDiscordID: to, amount, reason: reasonOf(label) }));
// Don voulu par un membre : il rejoint l'historique des dons du Royaume. Jamais pour les ROY d'un jeu (transfer).
const gift = async (tx, { id, to, amount }) => withBoth(await move('gifts', { giftID: tx, fromDiscordID: id, toDiscordID: to, amount }));

async function read(path, pick) {
  const { status, data } = await call(path);
  const value = status === 200 ? pick(data) : null;
  return value === null ? { ok: false, reason: REFUSED[status] || 'api' } : { ok: true, ...value };
}
const amountOf = (data) => (Number.isInteger(data.balance) ? { balance: data.balance } : null);
const bank = () => read('bank', amountOf);
// Chiffres publics de la page d'accueil de l'API : banque, réservations, ROY chez les joueurs, activité.
const stats = () => read('stats', (d) => (Number.isInteger(d?.bankTotal) ? d : null));
const player = (id) => read(`players/${id}`, amountOf);
const players = () => read('players', (list) => (Array.isArray(list) ? { players: list.filter((p) => Number.isInteger(p?.balance)).map((p) => ({ id: String(p.discordID), balance: p.balance })) } : null));

// Ouvre le compte d'un membre du serveur qui n'a jamais joué. 'account' : ce n'est pas un membre.
async function join(id) {
  const { status, data } = await call('players', { discordID: id });
  return status === 200 && Number.isInteger(data.balance) ? { ok: true, balance: data.balance } : { ok: false, reason: REFUSED[status] || 'api' };
}
// Changements de solde en direct (GET /events). onEvent reçoit chaque objet, à commencer par resync à chaque connexion ; onDown quand
// elle tombe. Elle est rouverte tant que le pont tourne. Sans rien pendant 5 min, Node la coupe de lui-même : une connexion morte en
// silence ne dure pas plus.
async function events(onEvent, onDown) {
  let wait = RETRY_MS;
  for (;;) {
    const opening = new AbortController();
    const timer = setTimeout(() => opening.abort(), TRY_MS);
    let reason = 'closed';
    try {
      const res = await fetch(`${config.royApiUrl()}/events`, {
        headers: { Authorization: `Bearer ${config.royApiKey()}` }, redirect: 'error', signal: opening.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`http_${res.status}`);
      let text = '';
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        const lines = (text + chunk).split('\n');
        text = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          onEvent(JSON.parse(line.slice(5)));
          wait = RETRY_MS;
        }
      }
    } catch (err) {
      reason = err.name === 'AbortError' ? 'timeout' : err.cause?.code || err.message;
    }
    clearTimeout(timer);
    onDown();
    log(`roy events closed ${reason}`);
    await new Promise((r) => { setTimeout(r, wait).unref(); });
    wait = Math.min(wait * 2, RETRY_MAX);
  }
}

// Solde d'un membre à la fin de chacun des derniers jours (heure de Paris), le dernier étant l'actuel.
const history = (id, days) => read(`players/${id}/balance-history?days=${days}`, (list) => (Array.isArray(list) && list.length && list.every((d) => Number.isInteger(d?.balance))
  ? { days: list.map((d) => ({ day: String(d.day), balance: d.balance })) } : null));
// Les derniers dons du Royaume, quel que soit le site qui les a faits.
const gifts = () => read('gifts?limit=100', (list) => (Array.isArray(list)
  ? { gifts: list.map((g) => ({ id: String(g.giftID), from: String(g.from?.discordID), to: String(g.to?.discordID), amount: g.amount, at: Date.parse(g.createdAt) })).filter((g) => Number.isInteger(g.amount) && g.at) } : null));

module.exports = { setLog, ready, payment, payout, transfer, gift, bank, stats, player, players, join, events, history, gifts };
