'use strict';
// Économie du serveur, en ROY : la monnaie du Royaume, commune à tous ses jeux (demandé par le créateur le 24 déc. 2026, à la place
// des $CUM). Les soldes et la banque sont tenus par l'API des ROY (src/roy.js), seule source : rien ici ne crée de ROY, tout vient
// de la banque du Royaume ou d'un autre membre. data/economy.json ne garde que le reste : quotidien, série, titres, prêts, prison,
// bilans du casino, mises en jeu (pending) et mouvements que l'API n'a pas encore confirmés (queue).
//
// Payer : charge() prélève par l'API, puis lance la partie, qui consomme ce qui vient d'être payé (hold, take). Recevoir : order()
// note le versement dans la file, l'envoie, et le renvoie avec le même numéro jusqu'à la réponse de l'API. Les parties n'attendent
// donc jamais l'API, et un pont qui redémarre en pleine partie rend les mises.
// Pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const path = require('path');
const dataIo = require('./data_io');
const config = require('./config');
const roy = require('./roy');
const jackpots = require('./jackpots');
const casinoLog = require('./casino_log');
const appEmojis = require('./app_emojis');
const v2 = require('./v2');
const onServer = require('./on_server');
const { msUntilNextParisMidnight } = require('./paris_time');

const COMMAND_NAME = 'roy';
const UNIT = 'ROY';
const DAILY = 500;
const TOP = 10;
// La pièce des ROY, donnée par le créateur (assets/cards/roy.png, publiée avec scripts/duel_emojis.js) ; repli 🪙.
const CHIP = '🪙';
const EMOJI_KEYS = ['roy', 'roy_mise', 'roy_gain', 'roy_perte'];
const coin = () => appEmojis.markup('roy', CHIP);
// La même pièce pour une mise, un gain ou une perte (demandé par le créateur le 29 déc. 2026).
const coinMise = () => appEmojis.markup('roy_mise', coin());
const coinGain = () => appEmojis.markup('roy_gain', coin());
const coinPerte = () => appEmojis.markup('roy_perte', coin());
// Le résultat d'une partie, en gros, avec la pièce du gain ou de la perte.
const netLine = (net) => `# ${net > 0 ? '+' : ''}${Number(net).toLocaleString('fr-FR')} ${UNIT} ${net > 0 ? coinGain() : net < 0 ? coinPerte() : coin()}`;
// Gains en parlant : TALK ROY par message, au plus un gain par minute et TALK_DAILY_CAP par jour (jour de Paris).
const TALK = 10;
const TALK_EVERY_MS = 60_000;
const TALK_DAILY_CAP = 200;

let log = () => {};
function file() { return process.env.ECONOMY_FILE || path.join(config.DATA_DIR, 'economy.json'); }
const obj = (v) => (v && typeof v === 'object' ? v : null);
function load() {
  const doc = dataIo.readJson(file(), null) || {};
  if (Number.isInteger(doc.bank)) leaveCum(doc);
  return {
    players: obj(doc.players) || {},
    pending: obj(doc.pending) || {}, // mises en jeu : clé -> { id, amount, game }
    queue: obj(doc.queue) || {}, // mouvements à confirmer : numéro -> { kind, id, to, amount, label, at }
    bankDay: obj(doc.bankDay),
    bankPrev: obj(doc.bankPrev),
    bankReported: typeof doc.bankReported === 'string' ? doc.bankReported : null,
    bankTrend: Array.isArray(doc.bankTrend) ? doc.bankTrend : [], // son solde aux derniers rapports de minuit
    heists: Array.isArray(doc.heists) ? doc.heists : [],
    recent: Array.isArray(doc.recent) ? doc.recent : [],
    jackpot: Number.isFinite(doc.jackpot) ? doc.jackpot : obj(doc.jackpots) ? jackpots.carried(doc.jackpots) : 0, // mises depuis qu'il est tombé
    jackpotWins: Array.isArray(doc.jackpotWins) ? doc.jackpotWins : [],
    ...(doc.crownRefund ? { crownRefund: true } : {}), // trop-perçu des couronnes rendu (une seule fois)
  };
}
function save(doc) { dataIo.writeJsonAtomic(file(), doc, { space: 1 }); }
// Fin des $CUM : à la première lecture d'un fichier en $CUM, une seule fois. Les mises en jeu reviennent à leurs joueurs, puis la banque
// et les soldes partent dans cum-export.json, à importer dans l'API des ROY ; l'ancien fichier est gardé dans economy-cum.json.
function leaveCum(doc) {
  const beside = (name) => path.join(path.dirname(file()), name);
  dataIo.writeJsonAtomic(beside('economy-cum.json'), doc);
  const own = Object.fromEntries(Object.entries(doc.players || {}).map(([id, p]) => [id, p.balance || 0]));
  for (const h of Object.values(doc.pending || {})) own[h.id] = (own[h.id] || 0) + h.amount;
  const players = Object.entries(own).map(([discordID, balance]) => ({ discordID, balance })).sort((a, b) => b.balance - a.balance);
  dataIo.writeJsonAtomic(beside('cum-export.json'), { currency: 'CUM', exportedAt: new Date().toISOString(), bank: doc.bank, players });
  for (const p of Object.values(doc.players || {})) delete p.balance;
  delete doc.bank; doc.pending = {};
  save(doc);
}
const parisDay = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const player = (doc, id) => doc.players[id] || (doc.players[id] = { daily: null });
// Prochaine récompense du jour (minuit, heure de Paris), et au format Discord « dans 5 heures ».
const nextDailyAt = (now = Date.now()) => now + msUntilNextParisMidnight(now);
const nextDaily = (now = Date.now()) => `<t:${Math.floor(nextDailyAt(now) / 1000)}:R>`;

// ---------- soldes et banque ----------
// Derniers soldes donnés par l'API : suivis en direct (open), et mis à jour par la réponse de chaque mouvement.
const accounts = new Map(); // membre -> solde ; absent : pas de compte ROY
let vault = 0; // banque du Royaume
let synced = false; // l'API a déjà tout donné une fois
const moved = new Map(); // membre ou 'bank' -> heure de la dernière réponse d'un mouvement : une lecture partie avant elle ne l'efface pas
let local = null; // démo du site et tests : la caisse est ici, en mémoire, sans API (useLocal)
const known = () => Boolean(local) || synced; // tant que rien n'est lu, on ne montre pas de solde

const own = (id) => accounts.get(id) ?? (local ? local.start : 0);
// Un versement pas encore confirmé compte déjà dans le solde affiché, et plus dans la banque.
// Une mise jouée avant la réponse de l'API (key) est déjà partie.
const waiting = (doc, id) => Object.values(doc.queue).reduce((t, e) => t + (e.kind === 'payment' ? (e.key && e.id === id ? -e.amount : 0) : (e.to || e.id) === id ? e.amount : e.id === id ? -e.amount : 0), 0);
const balance = (id, doc = load()) => own(id) + waiting(doc, id);
const hasAccount = (id) => Boolean(local) || accounts.has(id) || !known();
// Pourquoi ce membre ne peut rien recevoir : 'api' (pas de clé) ou 'account' ; null si tout va bien.
function accountRefusal(id) {
  if (!local && !roy.ready()) return 'api';
  if (hasAccount(id)) return null;
  knock(id); // la prochaine fois, son compte sera ouvert
  return 'account';
}
const knocked = new Map(); // membre -> dernière demande
function knock(id) {
  if (Date.now() - (knocked.get(id) || 0) < KNOCK_MS) return;
  knocked.set(id, Date.now());
  refresh(id).catch((err) => log(`economy: refresh failed: ${err.message}`));
}
const sum = (list) => list.reduce((t, x) => t + x.amount, 0);
// Ce que la banque peut payer : les mises en jeu y sont déjà, mais ne lui appartiennent pas encore.
const fundsOf = (doc) => Math.max(0, vault - sum(Object.values(doc.pending)) - sum(Object.values(doc.queue).filter((e) => e.kind === 'payout')) - (paid ? paid.amount : 0));
// Le jackpot en jeu est mis de côté : ni les gains, ni les récompenses, ni les prêts ne peuvent le dépenser. Il ne prend jamais plus
// de la moitié de ce que la banque a : sinon, une banque basse ne pouvait plus rien payer et toutes les mises étaient refusées.
const potOf = (doc) => Math.min(jackpots.amount(doc.jackpot), Math.floor(fundsOf(doc) / 2));
const bankOf = (doc) => fundsOf(doc) - potOf(doc);
const bank = () => bankOf(load());
// Une partie ne peut pas gagner plus que cette part de la banque : aucun coup de chance ne la vide, et tout le Royaume en dépend.
// La part descend d'un point par semaine, de 10 % le 28 déc. 2026 à 5 % à partir du 1er févr. 2027 (demandé par le créateur).
const SHARE_FROM = '2026-12-28';
const shareOn = (day) => Math.max(5, 10 - Math.max(0, Math.floor((Date.parse(day) - Date.parse(SHARE_FROM)) / (7 * 86_400_000)))) / 100;
let pinned = null; // tests et démo : part fixe, quelle que soit la date
const winShare = (now = Date.now()) => pinned ?? shareOn(parisDay(now));
// Partie dont le gain est plafonné (mines, pont, plus haut ou plus bas) : encaissée d'office dès qu'il reste moins de 1 % à gagner,
// pour qu'on ne risque pas tout pour quelques ROY (demandé par le créateur le 30 déc. 2026).
const atCap = (value, cap) => value * 101 > cap * 100;
const sharePct = () => Math.round(winShare() * 100);
const maxWin = () => Math.floor(bank() * winShare());
// Plus grosse mise acceptée quand le premier gain paie `mult` fois la mise : mise rendue comprise, il doit tenir dans maxWin().
function maxStake(mult, most) {
  const win = maxWin();
  let bet = Math.min(most, Math.ceil((win + 1) / (mult - 1)));
  while (bet > 0 && Math.floor(bet * mult + 1e-9) > win + bet) bet -= 1;
  return bet;
}

// Attente au plus d'un appel dont on peut se passer : la réponse à Discord est due en 3 s.
const within = (p, ms = 500) => Promise.race([p, new Promise((r) => { setTimeout(r, ms).unref(); })]);
// Soldes de ces membres à jour avant d'afficher ou de décider : les autres jeux du Royaume les changent aussi. Quand le flux des soldes
// est ouvert, ils le sont déjà : on ne demande que les comptes pas encore connus.
let live = false;
let link = 0; // connexion du flux en cours
const fresh = (...ids) => within(Promise.all(ids.filter((id) => !live || (id && !accounts.has(id))).map((id) => refresh(id))));
// Note les changements de solde, tous sites confondus : l'API n'en garde qu'un par jour, la courbe les veut tous.
const noted = new Map(); // membre -> dernier solde noté
function note(id, value) {
  if (noted.get(id) === value) return;
  noted.set(id, value);
  casinoLog.addBalance(id, value);
}
// Ce que dit le flux des soldes. resync, à chaque connexion : des changements ont pu nous échapper, on relit tout.
function hear(e) {
  if (e.type === 'balance.changed' && Number.isInteger(e.balance)) { learn(e.discordID, e.balance); note(e.discordID, e.balance); }
  if (e.type === 'bank.changed' && Number.isInteger(e.balance)) learn('bank', e.balance);
  if (e.type !== 'resync') return;
  const mine = link;
  refresh().then((r) => { if (r.ok && mine === link) live = true; }).catch((err) => log(`economy: refresh failed: ${err.message}`));
}
// Relit l'API : un membre (son compte est ouvert s'il n'en a pas), ou tout le monde et la banque. Sans réponse, les derniers soldes connus restent.
async function refresh(id = null) {
  if (local) return { ok: true };
  const at = Date.now();
  const older = (key) => (moved.get(key) || 0) >= at;
  if (id) {
    let r = await roy.player(id);
    if (r.reason === 'account') r = await roy.join(id);
    if (r.ok && !older(id)) { accounts.set(id, r.balance); note(id, r.balance); }
    if (r.reason === 'account') accounts.delete(id);
    return r;
  }
  const [list, safe] = await Promise.all([roy.players(), roy.bank()]);
  if (safe.ok && !older('bank')) { vault = safe.balance; note('bank', vault); }
  if (list.ok) {
    const ids = new Set(list.players.map((p) => p.id));
    for (const k of [...accounts.keys()]) if (!ids.has(k)) accounts.delete(k);
    for (const p of list.players) if (!older(p.id)) { accounts.set(p.id, p.balance); note(p.id, p.balance); }
    if (safe.ok) synced = true;
  }
  return list.ok ? safe : list;
}
function learn(key, value) { moved.set(key, Date.now()); if (key === 'bank') { vault = value; note(key, value); } else { const was = accounts.get(key); accounts.set(key, value); if (was !== value) changed(key); } }
// Solde ou bilan d'un membre qui bouge : /roy solde encore affiché se met à jour (src/slash_games.js).
let balanceNews = null;
const onBalance = (fn) => { balanceNews = fn; };
const changed = (id) => { if (balanceNews) balanceNews(id); };
// Soldes donnés par la réponse d'un mouvement. Déjà appliqué (duplicate) : l'API ne les redonne pas, on les relit.
async function learnMove(e, r) {
  if (r.reason === 'funds') learn(e.id, r.balance);
  if (r.duplicate) await refresh();
  if (!r.ok || r.duplicate) return;
  learn(e.id, r.balance);
  if (e.to) learn(e.to, r.toBalance); else learn('bank', r.bank);
}

// ---------- mouvements ----------
// Motifs lus par les admins des ROY : « Mise au blackjack », « Gain à la roulette ».
const WHERE = { blackjack: 'au blackjack', mines: 'aux mines', pont: 'au pont de verre', poulet: 'à Poulet Pressé', hilo: 'à plus haut ou plus bas', baccarat: 'au baccarat', crash: 'au crash', cascade: 'à la cascade', dice: 'au dice', slots: 'aux machines à sous', roulette: 'à la roulette', poker: 'au poker', chaos: 'au Chaos', casse: 'au casse', duel: 'en duel', pluie: 'à la pluie de ROY' };
const TICK_MS = 10_000;
const REFRESH_TICKS = 6; // sans le flux des soldes : soldes et banque relus une fois par minute
const SAFETY_TICKS = 60; // avec lui : une relecture de contrôle toutes les 10 min
const KNOCK_MS = 60_000; // membre sans compte : pas plus d'une demande d'ouverture par minute
const LOST_MS = 3 * 24 * 60 * 60_000; // versement que l'API refuse toujours (compte introuvable) : abandonné au bout de ce temps

// Versement de la banque (payout) ou d'un membre à un autre (transfer) : ajouté à la file de doc, que l'appelant enregistre, et envoyé
// aussitôt après. Renvoie son numéro.
function order(doc, e) {
  if (!(e.amount > 0)) return null;
  if (local) {
    if (e.to) accounts.set(e.id, own(e.id) - e.amount); else vault -= e.amount;
    const to = e.to || e.id;
    accounts.set(to, own(to) + e.amount);
    changed(e.id); if (e.to) changed(e.to);
    return null;
  }
  const tx = crypto.randomUUID();
  doc.queue[tx] = { ...e, at: Date.now() };
  setImmediate(() => { send(tx).catch((err) => log(`economy: send failed: ${err.message}`)); });
  return tx;
}
const sending = new Map(); // numéro -> envoi en cours
function send(tx) {
  if (!sending.has(tx)) sending.set(tx, deliver(tx).finally(() => sending.delete(tx)));
  return sending.get(tx);
}
async function deliver(tx) {
  const e = load().queue[tx];
  if (!e) return { ok: false, reason: 'gone' };
  if (e.after && load().queue[e.after]) return { ok: false, reason: 'wait' }; // gain d'une partie dont la mise n'est pas confirmée
  return conclude(tx, e, await roy[e.kind](tx, e));
}
// Réponse de l'API à un mouvement de la file.
async function conclude(tx, e, r) {
  failedAt = r.reason === 'api' ? Date.now() : 0;
  await learnMove(e, r);
  // Pas de réponse, ou banque à sec : on réessaiera. Refus définitif : on oublie (un versement, seulement après LOST_MS).
  if (!r.ok && (['api', 'bank'].includes(r.reason) || (e.kind === 'payout' && Date.now() - e.at < LOST_MS))) return r;
  const doc = load();
  const q = doc.queue[tx];
  if (!q) return r; // consommé entre-temps par sa partie (take)
  delete doc.queue[tx];
  if (!r.ok) log(`economy: ${e.kind} dropped user=${e.id} amount=${e.amount} reason=${r.reason} label="${e.label}"`);
  if (e.kind === 'payment') {
    log(`roy payment ms=${Date.now() - e.at} ${r.ok ? 'ok' : r.reason}${q.key ? ' played' : ''}`);
    if (q.key) { if (!r.ok) cancel(doc, tx, q); } // partie déjà lancée : payée, ou annulée
    // Prélèvement sans partie (réponse arrivée trop tard, ou partie refusée entre-temps) : on le rend.
    else if (r.ok) order(doc, { kind: 'payout', id: e.id, amount: e.amount, label: `${e.label}, rendue` });
  }
  save(doc);
  if (q.key && r.ok) setImmediate(() => { flush().catch((err) => log(`economy: flush failed: ${err.message}`)); }); // les gains qui l'attendaient
  return r;
}
// Mises jouées sans attendre l'API (demandé par le créateur le 25 déc. 2026) : aux mines, au pont et au blackjack, si l'API n'a pas
// répondu au bout de INSTANT_MS et que le solde connu suffit, la partie démarre ; aucun gain ne part avant la confirmation, et une
// mise finalement refusée annule la partie. Pas plus d'une mise en attente par membre.
const INSTANT = new Set(['blackjack', 'mines', 'pont', 'poulet']);
const INSTANT_MS = 300;
const FAILED_MS = 60_000; // après un appel resté sans réponse, on attend de nouveau
let failedAt = 0;
const voids = {}; // jeu -> retire la partie annulée
const onVoid = (game, fn) => { voids[game] = fn; };
const unconfirmed = (doc, id, game = null) => Object.keys(doc.queue).filter((tx) => { const e = doc.queue[tx]; return e.kind === 'payment' && e.key && e.id === id && (!game || e.game === game); });
function cancel(doc, tx, e) {
  for (const [k, q] of Object.entries(doc.queue)) if (q.after === tx) delete doc.queue[k];
  delete doc.pending[e.key];
  if (voids[e.game]) voids[e.game](e.key);
  log(`economy: game cancelled user=${e.id} game=${e.game} amount=${e.amount}`);
}
let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  // Pas de réponse de l'API : inutile d'insister avec les suivants.
  try { for (const tx of Object.keys(load().queue)) if ((await send(tx)).reason === 'api') break; } finally { flushing = false; }
}

// Prélève un membre pour la banque. L'intention est écrite avant l'appel : sans réponse, la file rejoue le prélèvement puis le rend.
async function collect(id, amount, label, game) {
  if (!roy.ready()) return { ok: false, reason: 'api' };
  const doc = load();
  if (own(id) < amount) { // ses gains en route d'abord, sans retenir la réponse à Discord
    const mine = Object.entries(doc.queue).filter(([, e]) => (e.to || e.id) === id && e.kind !== 'payment').map(([tx]) => send(tx));
    await within(Promise.all(mine));
  }
  const tx = crypto.randomUUID();
  const e = { kind: 'payment', id, amount, label, game, at: Date.now() };
  const before = load();
  const instant = INSTANT.has(game) && synced && Date.now() - failedAt > FAILED_MS
    && own(id) - sum(Object.values(before.queue).filter((q) => q.kind !== 'payout' && q.id === id)) >= amount;
  before.queue[tx] = e; save(before);
  const asked = roy.payment(tx, e);
  sending.set(tx, asked);
  const r = instant ? await within(asked, INSTANT_MS) : await asked;
  if (!r) { // trop long : la partie démarre, la réponse sera traitée à son arrivée
    sending.set(tx, asked.then((late) => conclude(tx, e, late)).finally(() => sending.delete(tx)));
    return { ok: true, tx, later: true };
  }
  sending.delete(tx);
  failedAt = r.reason === 'api' ? Date.now() : 0;
  log(`roy payment ms=${Date.now() - e.at} ${r.ok ? 'ok' : r.reason}`);
  learnMove(e, r).catch(() => {}); // sans attendre : la réponse à Discord presse
  if (r.ok) return { ok: true, tx };
  if (r.reason !== 'api') { const after = load(); delete after.queue[tx]; save(after); }
  return r;
}
// Fait payer ce que demande action(), puis la joue. action() vérifie tout et refuse avec reason 'funds' et need tant que rien n'est payé :
// on prélève need, puis on la relance ; elle consomme le prélèvement (take). Refusée entre-temps : l'argent est rendu.
// what : jeu de WHERE, ou motif. Un seul prélèvement à la fois par membre.
let paid = null; // { id, amount, tx } : prélèvement confirmé, pour l'action en cours
const turns = new Map();
async function charge(id, what, action) {
  if (local) return action();
  const label = WHERE[what] ? `Mise ${WHERE[what]}` : what;
  const before = turns.get(id);
  let done;
  const mine = new Promise((r) => { done = r; });
  turns.set(id, mine);
  try {
    await before;
    if (known() && !accounts.has(id) && roy.ready()) await within(refresh(id), 1_500); // jamais joué : son compte s'ouvre
    let res = action();
    if (res.reason === 'funds' && unconfirmed(load(), id).length) { // sa mise précédente d'abord (elle peut annuler sa partie)
      await Promise.all(unconfirmed(load(), id).map(send));
      res = action();
      if (res.reason === 'funds' && unconfirmed(load(), id).length) return { ...res, reason: 'api' };
    }
    if (res.reason === 'bank' && !synced) return { ...res, reason: 'api' }; // banque pas encore lue : elle n'est pas vide, on ne sait pas
    if (res.ok || res.reason !== 'funds' || !(res.need > 0)) return res;
    const got = await collect(id, res.need, label, what);
    if (!got.ok) return { ...res, reason: got.reason, balance: got.balance ?? balance(id) };
    paid = { id, amount: res.need, tx: got.tx, later: got.later };
    try { return action(); } finally {
      if (paid) {
        const doc = load();
        if (!paid.later && doc.queue[paid.tx]) { // sinon déjà rendu, ou rendu à l'arrivée de la réponse : jamais deux fois
          delete doc.queue[paid.tx];
          order(doc, { kind: 'payout', id, amount: paid.amount, label: `${label}, rendue` });
          save(doc);
        }
        paid = null;
      }
    }
  } finally {
    done();
    if (turns.get(id) === mine) turns.delete(id);
  }
}
// Consomme le prélèvement de charge(), dans doc que l'appelant enregistre : payé et utilisé d'un seul coup. false : rien de payé.
function take(doc, id, amount, key = null) {
  if (local) {
    if (own(id) < amount) return false;
    accounts.set(id, own(id) - amount); vault += amount;
    return true;
  }
  if (!paid || paid.id !== id || paid.amount !== amount || !doc.queue[paid.tx]) return false;
  if (paid.later) doc.queue[paid.tx].key = key; else delete doc.queue[paid.tx];
  paid = null;
  return true;
}
// D'un membre à un autre (don : kind 'gift' ; braquage). later : l'API n'a pas répondu, il partira dès qu'elle répondra.
async function transfer(from, to, amount, label, kind = 'transfer') {
  if (local && own(from) < amount) return { ok: false, reason: 'funds', balance: own(from) };
  if (!local && !roy.ready()) return { ok: false, reason: 'api' };
  const doc = load();
  const tx = order(doc, { kind, id: from, to, amount, label });
  save(doc);
  const r = tx ? await within(send(tx), 2_000) || { ok: false, reason: 'api' } : { ok: true }; // trop long : il continue sans nous
  return r.ok || r.reason === 'api' ? { ok: true, later: !r.ok, tx } : r;
}
// Dons faits sur les autres sites du Royaume, pour les stats du casino : relus au plus une fois par minute, et gardés ici (l'API
// ne donne que les 100 derniers).
let giftsAt = 0;
async function syncGifts(now = Date.now()) {
  if (local || !roy.ready() || now - giftsAt < 60_000) return;
  giftsAt = now;
  const r = await roy.gifts();
  if (r.ok) casinoLog.mergeGifts(r.gifts);
}
// La courbe des 30 derniers jours. days : le solde à la fin de chaque jour, donné par l'API. points : { t, balance, step } pour le tracé,
// un par jour tant que le bot ne notait rien, puis chaque changement (step : le solde reste le même jusqu'au suivant). La démo n'a
// pas d'historique : son solde du moment, tous les jours.
const HISTORY_DAYS = 30;
async function history(id, now = Date.now()) {
  const r = local ? { ok: true, days: Array.from({ length: HISTORY_DAYS }, (_, i) => ({ day: parisDay(now - (HISTORY_DAYS - 1 - i) * 86_400_000), balance: own(id) })) }
    : await roy.history(id, HISTORY_DAYS);
  if (!r.ok) return r;
  const seen = casinoLog.readBalances(id).filter((p) => p.t >= now - HISTORY_DAYS * 86_400_000 && p.t <= now)
    .filter((p, i, all) => !i || p.s !== all[i - 1].s); // après un redémarrage, le même solde est noté de nouveau
  const from = seen.length ? parisDay(seen[0].t) : null;
  const points = [
    ...r.days.filter((d) => !from || d.day < from).map((d) => ({ t: Math.min(now, Date.parse(`${d.day}T22:59:00Z`)), balance: d.balance })),
    ...seen.map((p) => ({ t: p.t, balance: p.s, step: true })),
  ];
  const last = r.days[r.days.length - 1].balance; // le solde de l'instant
  if (!points.length || points[points.length - 1].t < now) points.push({ t: now, balance: last, step: seen.length > 0 });
  return { ok: true, days: r.days, points, changes: seen.length };
}
const CURVE_BUTTON_RE = /^cum:courbe:(\d+)$/;
const curveButton = (id) => ({ type: 2, style: 2, label: 'Courbe', emoji: { name: '📈' }, custom_id: `cum:courbe:${id}` });
// La courbe, à la place du solde : l'image (ajoutée par src/slash_games.js), ce que disent les chiffres, et « Retour ».
const BACK_BUTTON_RE = /^cum:solde:(\d+)$/;
function curveMessage(userId, { days, points, changes }, who) {
  const closes = days.map((d) => d.balance); // fin de chaque jour
  const now = points[points.length - 1].balance; const diff = now - points[0].balance;
  const on = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'Europe/Paris' });
  const onDay = (day) => on(`${day}T12:00:00Z`);
  const signed = (n) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${fmt(Math.abs(n))} ${UNIT}`;
  const high = points.reduce((a, p) => (p.balance > a.balance ? p : a)); const low = points.reduce((a, p) => (p.balance < a.balance ? p : a));
  const moves = days.slice(1).map((d, i) => ({ day: d.day, n: d.balance - closes[i] }));
  const best = moves.reduce((a, m) => (m.n > (a?.n ?? 0) ? m : a), null); const worst = moves.reduce((a, m) => (m.n < (a?.n ?? 0) ? m : a), null);
  const lines = [
    `## ${fmt(now)} ${UNIT}`,
    `-# ${changes ? 'Chaque changement de solde' : 'Un point par jour pour l\'instant'}, sur ${plural(days.length, 'jour')}. Le point doré : maintenant.`,
    RULE,
    `${diff > 0 ? '🟢' : diff < 0 ? '🔴' : '⚪'} **Évolution** · ${signed(diff)} depuis le ${on(points[0].t)} (${fmt(points[0].balance)} ${UNIT} au départ)`,
    `⬆️ **Plus haut** · ${fmt(high.balance)} ${UNIT} le ${on(high.t)}`,
    `⬇️ **Plus bas** · ${fmt(low.balance)} ${UNIT} le ${on(low.t)}`,
    `📊 **Moyenne** · ${fmt(Math.round(sum(closes.map((amount) => ({ amount }))) / closes.length))} ${UNIT} en fin de journée`,
    best ? `🚀 **Meilleur jour** · ${signed(best.n)} le ${onDay(best.day)}` : null,
    worst ? `💥 **Pire jour** · ${signed(worst.n)} le ${onDay(worst.day)}` : null,
  ];
  return v2.message(0xd9467a, [
    v2.section(who.avatar ? v2.thumbnail(who.avatar) : null, '### 📈 Courbe du solde', `<@${userId}>`),
    v2.image('attachment://courbe.png'),
    v2.text(...lines),
    v2.row({ type: 2, style: 2, label: 'Retour', emoji: { name: '↩️' }, custom_id: `cum:solde:${userId}` }),
  ]);
}

// Au démarrage du pont : les parties en mémoire ont disparu, on rend les mises ; puis les soldes sont suivis en direct (relus chaque
// minute si le flux est coupé) et la file renvoyée toutes les TICK_MS. Renvoie le nombre de mises rendues.
function open(logger = () => {}) {
  log = logger; roy.setLog(logger);
  const doc = load(); const keys = Object.keys(doc.pending);
  for (const key of keys) giveBack(doc, key);
  if (keys.length) save(doc);
  if (local) return keys.length;
  const paidBack = refundCrowns(doc);
  save(doc);
  for (const r of paidBack) log(`economy: crown refund user=${r.id} amount=${r.amount}`);
  if (roy.ready()) roy.events(hear, () => { link++; live = false; });
  let ticks = 0;
  const tick = () => {
    if (ticks % SAFETY_TICKS === 0) syncGifts().catch((err) => log(`economy: gifts failed: ${err.message}`));
    if (ticks++ % (live ? SAFETY_TICKS : REFRESH_TICKS) === 0) refresh().catch((err) => log(`economy: refresh failed: ${err.message}`));
    flush().catch((err) => log(`economy: flush failed: ${err.message}`));
  };
  tick();
  setInterval(tick, TICK_MS).unref();
  return keys.length;
}
// Démo du site et tests : la caisse en mémoire. players : soldes de départ ; start : celui d'un membre jamais vu ; luck : tirage des
// jackpots (par défaut, aucun par hasard : ils ne tombent qu'à leur maximum). Renvoie de quoi la remplir.
function useLocal({ bank: n = 0, start = 1000, players = {}, luck = () => Infinity } = {}) {
  local = { start }; accounts.clear(); vault = n; jackpots.setDraw(luck); pinned = 0.1;
  for (const [id, amount] of Object.entries(players)) accounts.set(id, amount);
  return {
    credit(id, amount) { accounts.set(id, own(id) + amount); return own(id); },
    setBank(amount) { vault = amount + sum(Object.values(load().pending)); },
  };
}

// Refus venus de la caisse, les mêmes pour tous les jeux ; null pour une autre raison.
// Les ROY gratuits (quotidien, prêt, récompenses, airdrop) et le joker de série : réservés à la maison (on_server.home), pour que des
// doubles comptes venus de n'importe quel serveur ne vident pas la banque (choix du créateur, 29 déc. 2026).
const INVITE = require('./config').CASINO_INVITE;
const JOIN = `[**rejoins ROY Community**](<${INVITE}>)`;
const AWAY = `🎁 Pour un quotidien chaque jour, ${JOIN} : avec le prêt et les récompenses, dès ton arrivée.`;
// Hors de la maison, le tout premier quotidien est offert, pour commencer à jouer (demandé par le créateur le 29 déc. 2026).
const mayDaily = (id, p) => onServer.home(id) || !p?.daily;
function moneyWhy(res) {
  if (res.reason === 'away') return AWAY;
  if (res.reason === 'account') return `Tu n'as pas encore de compte ROY\u00a0: connecte-toi une fois avec Discord sur ${config.royApiUrl()}, puis réessaie.`;
  if (res.reason !== 'api') return null;
  return roy.ready()
    ? '🏦 La banque du Royaume ne répond pas\u00a0: réessaie dans un instant. Rien n\'est perdu, une mise partie pour rien revient toute seule.'
    : '🏦 Le casino passe aux ROY\u00a0: les mises rouvrent bientôt. En attendant, joue pour le fun avec 0.';
}

// Pourquoi ce membre ne peut pas miser pour l'instant (casino pas encore ouvert, pas de compte ROY) ; null si tout va bien.
const closedFor = (id) => moneyWhy({ reason: known() ? accountRefusal(id) : 'api' });

// ---------- mises et gains ----------
// Mise en jeu, déjà dans la banque et notée « en cours » jusqu'à la fin de la partie. Sur une mise en cours : s'y ajoute (doubler…).
function hold(id, key, amount, game) {
  const doc = load();
  if (amount === 0) return { ok: true, balance: balance(id, doc) }; // partie à 0 ROY : rien à bloquer
  if (!Number.isInteger(amount) || amount < 0) return { ok: false, balance: balance(id, doc) };
  if (!take(doc, id, amount, key)) return { ok: false, balance: balance(id, doc), need: amount };
  doc.pending[key] = { id, amount: amount + (doc.pending[key] ? doc.pending[key].amount : 0), game };
  save(doc);
  return { ok: true, balance: balance(id, doc) };
}
function giveBack(doc, key) {
  const h = doc.pending[key];
  if (!h) return;
  delete doc.pending[key];
  order(doc, { kind: 'payout', id: h.id, amount: h.amount, after: unconfirmed(doc, h.id, h.game)[0], label: h.game === 'poker' ? 'Tapis repris au poker' : `Mise rendue ${WHERE[h.game]}` });
}
// Rend une mise : tour annulé, défi refusé, départ de la table (avec son tapis)…
function refund(key) { const doc = load(); giveBack(doc, key); save(doc); }

// Relevé du jour de la banque (demandé par le créateur le 23 déc. 2026), pour ce que le bot lui fait gagner et payer : casino,
// braquages, boutique, commissions, prêts, et depuis les ROY les récompenses (gifts). Bilan de chaque membre face à elle (casino et
// braquages seulement : id null pour le reste), remis à zéro chaque jour de Paris. delta > 0 : la banque encaisse.
function bankMove(doc, id, delta, now = Date.now()) {
  if (!delta) return;
  const day = parisDay(now);
  if (!doc.bankDay || doc.bankDay.day !== day) {
    if (doc.bankDay) doc.bankPrev = doc.bankDay; // la veille, pour le rapport de minuit (takeBankReport)
    doc.bankDay = { day, in: 0, out: 0, net: {} };
  }
  const b = doc.bankDay;
  if (delta > 0) b.in += delta; else b.out -= delta;
  if (id) b.net[id] = (b.net[id] || 0) + delta;
}
// Règle une partie de casino : la mise bloquée reste à la banque, qui verse ce qui est dû au joueur (mise comprise), au plus ce qu'elle
// a. Une mise déjà réglée (encaissement de justesse au crash) n'est pas comptée deux fois. capped : la banque n'avait pas tout.
function settle(id, key, due, game) {
  const doc = load();
  const held = doc.pending[key] ? doc.pending[key].amount : 0;
  due = Math.max(0, Math.floor(due));
  if (!held && !due) return { payout: 0, balance: balance(id, doc), capped: false };
  delete doc.pending[key];
  const payout = Math.min(due, bankOf(doc));
  order(doc, { kind: 'payout', id, amount: payout, after: unconfirmed(doc, id, game)[0], label: `${payout === held ? 'Mise rendue' : 'Gain'} ${WHERE[game]}` });
  bankMove(doc, id, held - payout);
  save(doc);
  return { payout, balance: balance(id, doc), capped: payout < due };
}
// Fin d'une main de poker (src/poker.js) : le tapis bloqué de chacun prend sa nouvelle valeur, la commission reste à la banque.
function settleTable(stacks, fee, now = Date.now()) {
  const doc = load();
  for (const { key, id, amount } of stacks) if (amount > 0) doc.pending[key] = { id, amount, game: 'poker' }; else delete doc.pending[key];
  bankMove(doc, null, fee, now); save(doc);
}
// Mises de duel gagnées (src/duel_stakes.js) : le gagnant empoche le pot (les mises bloquées `keys`) moins la commission de la banque
// (DUEL_FEE, demandée par le créateur le 23 déc. 2026). Renvoie { paid, fee }.
const DUEL_FEE = 0.05;
function payPot(id, keys, now = Date.now(), game = 'duel') {
  const doc = load();
  const pot = sum(keys.map((k) => doc.pending[k]).filter(Boolean));
  for (const k of keys) delete doc.pending[k];
  const fee = Math.floor(pot * DUEL_FEE);
  order(doc, { kind: 'payout', id, amount: pot - fee, label: `Gain ${WHERE[game]}` });
  bankMove(doc, null, fee, now); save(doc);
  return { paid: pot - fee, fee };
}

// Pluie de ROY : la somme bloquée `key` revient à la banque, qui en donne `share` à chacun et garde le reste.
function splitHold(key, ids, share, label, now = Date.now()) {
  const doc = load(); const h = doc.pending[key];
  if (!h) return;
  delete doc.pending[key];
  for (const id of ids) order(doc, { kind: 'payout', id, amount: share, label });
  bankMove(doc, null, h.amount - share * ids.length, now); save(doc);
}

// ---------- récompenses ----------
// Quotidien, messages, parties entre membres, jeux à plusieurs : payés par la banque du Royaume, jamais créés (demandé
// par le créateur le 24 déc. 2026). Sous RICH_BANK, ils baissent en proportion : ils ne peuvent pas la vider.
const RICH_BANK = 100_000;
const rewardRate = (doc) => (known() ? Math.min(1, bankOf(doc) / RICH_BANK) : 1);
const giftSize = (doc, id, base) => (accountRefusal(id) ? 0 : Math.floor(base * rewardRate(doc)));
// kept : part gardée par la banque (prêt remboursé).
function gift(doc, id, base, label, now = Date.now(), kept = 0) {
  const amount = giftSize(doc, id, base);
  if (amount <= 0) return 0;
  order(doc, { kind: 'payout', id, amount: amount - kept, label });
  bankMove(doc, null, -amount, now);
  doc.bankDay.gifts = (doc.bankDay.gifts || 0) + amount;
  return amount;
}
// Pourquoi une récompense est nulle.
const noReward = (id) => (onServer.home(id) ? null : 'récompenses réservées au Royaume et à ROY Community') || ({ api: 'banque du Royaume pas encore ouverte', account: 'pas encore de compte ROY' }[accountRefusal(id)] || `plafond de ${UNIT} du jour atteint`);
// base : la récompense pleine. Renvoie ce que la banque verse vraiment (0 sans compte ROY).
function reward(id, base, label) {
  if (!onServer.home(id)) return 0;
  const doc = load();
  const amount = gift(doc, id, base, label);
  if (amount) save(doc);
  return amount;
}

// ---------- prison ----------
// Casse raté (src/casse.js, demandé par le créateur le 23 déc. 2026) : jusqu'à `until`, ni casino (sauf mise de 0), ni braquage, ni
// casse. Fin de la peine en ms, ou null.
function jail(id, until) { const doc = load(); player(doc, id).jail = until; save(doc); }
const jailOf = (p, now) => (p && p.jail > now ? p.jail : null);
const jailedUntil = (id, now = Date.now()) => jailOf(load().players[id], now);
const JAIL_TEXT = `🚔 Tu es en prison après un casse raté : pas de casino, sauf pour le fun avec une mise de 0. \`/${COMMAND_NAME} solde\` pour ta date de sortie, ou demande à un pote de payer ta caution (\`/${COMMAND_NAME} caution\`).`;
// Caution (demandée par le créateur le 23 déc. 2026) : un autre membre, libre, paie la banque et le prisonnier sort tout de suite.
const BAIL = 150; // par heure de prison restante, entamée comprise
const bailFor = (until, now, p) => Math.ceil(Math.ceil((until - now) / 3_600_000) * BAIL * perks(crownLevel(p)).bail); // p : le prisonnier
function bail(payerId, id, now = Date.now()) {
  if (payerId === id) return { ok: false, reason: 'self' };
  const doc = load(); const q = player(doc, id);
  if (!jailOf(q, now)) return { ok: false, reason: 'free' };
  if (jailOf(player(doc, payerId), now)) return { ok: false, reason: 'jail' };
  const price = bailFor(q.jail, now, q);
  if (!take(doc, payerId, price)) return { ok: false, reason: 'funds', price, need: price, balance: balance(payerId, doc) };
  bankMove(doc, null, price, now); delete q.jail; save(doc);
  return { ok: true, price, balance: balance(payerId, doc) };
}
function bailMessage(payerId, id, res) {
  return {
    ...msg({ color: 0x57f287, title: '🔓 Caution payée', description: `<@${payerId}> sort <@${id}> de prison pour ${money(res.price)}. La banque encaisse.\nNouveau solde : ${money(res.balance)}` }),
    content: `<@${id}>`, allowed_mentions: { parse: [], users: [id] },
  };
}
// Un membre en bref (jeux par la conversation) : solde, récompense du jour disponible, gains en parlant aujourd'hui.
function summary(id, now = Date.now()) {
  const doc = load(); const p = doc.players[id] || { daily: null };
  const today = parisDay(now);
  const t = titleOf(p);
  return { balance: balance(id, doc), account: hasAccount(id), daily_available: p.daily !== today, talk_today: p.talkDay === today ? p.talk || 0 : 0, streak: streakOf(p, now), ...(t ? { title: t.label } : {}), ...(p.crowns > 1 ? { crowns: p.crowns } : {}), ...(p.loan ? { loan: loanDue(p, today) } : {}), ...(jailOf(p, now) ? { jail: p.jail } : {}) };
}

// Casse de la banque (src/casse.js), parmi les 5 derniers : par qui, à combien, butin ou mises perdues. L'argent est déjà passé
// par settle().
const HEISTS_KEPT = 5;
function noteTeamHeist(id, team, success, amount, now = Date.now()) {
  const doc = load();
  doc.heists = [{ id, team, success, amount, at: now }, ...doc.heists].slice(0, HEISTS_KEPT);
  save(doc);
}

// ---------- boutique ----------
// Couronnes (demandé par le créateur le 28 déc. 2026) : chacun a la marron ; neuf rangs de plus s'achètent, chacun plus cher et d'une
// autre couleur (assets/crown-emojis, le blason des cases de la cascade), payés à la banque. Affichées à côté du nom, aucun avantage
// au jeu : de quoi dépenser pour les plus riches.
// Prix des rangs, du marron (offert) à la noire : pensés pour le long terme (première à 8 000, fixée par le créateur le 28 déc. 2026).
const CROWN_PRICES = [0, 8_000, 11_000, 15_000, 19_000, 24_000, 29_000, 35_000, 42_000, 50_000];
const OLD_CROWN_STEP = 10_000; // ancien prix : OLD_CROWN_STEP × (rang − 1)
const CROWNS_SHOWN = 3;
const CROWNS = ['marron', 'verte', 'bleue', 'indigo', 'violette', 'rose', 'rouge', 'dorée', 'diamant', 'noire'];
const CROWN_KEYS = CROWNS.map((_, i) => `crown_${i + 1}`);
const CROWN_UP_KEYS = CROWNS.slice(1).map((_, i) => `crown_up_${i + 2}`); // l'animation d'un rang au suivant
const crownName = (level) => `Couronne ${CROWNS[level - 1]}`;
const crownIcon = (level) => appEmojis.markup(`crown_${level}`, `👑${level}`);
// Pluie de ROY (src/pluie.js) : les sommes proposées.
const RAIN_AMOUNTS = [2_500, 5_000, 10_000, 25_000, 50_000, 100_000];
const crownPrice = (level) => CROWN_PRICES[level - 1]; // prix du niveau `level` ; le premier est offert
const crownLevel = (p) => p?.crowns || 1;
const crownsOf = (id) => crownLevel(load().players[id]);
const crownTag = (p) => ` · ${crownIcon(crownLevel(p))}`;
// Avantages des couronnes (demandés par le créateur le 28 déc. 2026) : ils grandissent avec le rang, sans jamais toucher aux gains
// d'une partie (une partie resterait perdante pour la banque). Cashback : une part de ce que la banque gagne en moyenne sur la mise
// (EDGE), jamais de ce que le joueur perd, ce qui se farmerait avec de grosses mises ; au crash, EDGE reste sous l'avantage d'un robot.
const EDGE = { blackjack: 0.006, roulette: 0.027, mines: 0.03, pont: 0.03, poulet: 0.03, crash: 0.01, cascade: 0.03, dice: 0.03, slots: 0.04, hilo: 0.03, baccarat: 0.011 };
const JOKERS_AT = 4; const BAIL_AT = 6; const TITLE_AT = 8; const BANNER_AT = 10;
const perks = (level) => ({
  daily: 25 * (level - 1), // +5 % du quotidien par rang
  cashback: 3 * (level - 1) / 100,
  jackpot: 1 + 5 * (level - 1) / 100,
  shield: 5 * (level - 1) / 100, // part en moins prise par un braquage
  jokers: level >= JOKERS_AT ? 2 : 1,
  bail: level >= BAIL_AT ? 0.5 : 1,
});
const MILESTONES = { [JOKERS_AT]: '2 jokers de série en réserve', [BAIL_AT]: 'caution de prison à moitié prix', [TITLE_AT]: 'titre exclusif « Tête couronnée »', [BANNER_AT]: 'bannière royale sur tes gros gains' };
function perksText(level) {
  if (level < 2) return 'aucun avantage';
  const p = perks(level); const pct = (x) => `${Math.round(x * 100)} %`;
  return [`quotidien +${p.daily}`, `cashback ${pct(p.cashback)}`, `jackpot +${pct(p.jackpot - 1)}`, `braquages -${pct(p.shield)}`,
    ...Object.entries(MILESTONES).filter(([l]) => level >= Number(l)).map(([, t]) => t)].join(' · ');
}
const perksOf = (id) => perks(crownsOf(id));
// Les couronnes déjà achetées l'ont été à l'ancien prix : la différence est rendue par la banque, une seule fois.
function refundCrowns(doc, now = Date.now()) {
  if (doc.crownRefund) return [];
  const paidBack = Object.entries(doc.players).filter(([, p]) => p.crowns > 1).map(([id, p]) => ({ id, amount: OLD_CROWN_STEP * p.crowns * (p.crowns - 1) / 2 - sum(CROWN_PRICES.slice(0, p.crowns).map((amount) => ({ amount }))) }));
  for (const { id, amount } of paidBack) { order(doc, { kind: 'payout', id, amount, label: 'Remboursement couronne' }); bankMove(doc, null, -amount, now); }
  doc.crownRefund = true;
  return paidBack;
}
// Chaque mention d'un membre dans un message de jeu porte sa couronne (demandé par le créateur le 28 déc. 2026), sauf skip (le bot)
// et tant que les emojis ne sont pas publiés. Un texte qui dépasserait la limite de Discord reste tel quel.
// La pièce après chaque valeur (demandé par le créateur le 29 déc. 2026) : après le mot « ROY » d'un montant « 1 250 ROY », sauf s'il
// porte déjà sa pièce (gain, perte, mise), et à la place de 🪙. Seulement quand la pièce est publiée : sinon le message reste tel quel.
const AMOUNT_UNIT = /\d(?:\*\*|`)? ROY(?![\wÀ-ÿ])(?! (?:<:roy|🪙))/g;
// Un montant, son « ROY » et sa pièce ne se coupent jamais : ils passent à la ligne ensemble (vu sur téléphone, la pièce seule).
const UNBROKEN = /(\d(?:\*\*|`)?) ROY (?=<a?:roy|🪙)/g;
function coins(m) {
  const icon = coin();
  if (!icon.startsWith('<')) return m;
  const add = (text, max = 4000) => {
    const out = String(text).replaceAll('🪙', icon).replace(AMOUNT_UNIT, `$& ${icon}`).replace(UNBROKEN, '$1\u00a0ROY\u00a0');
    return out.length <= max ? out : text;
  };
  return {
    ...m,
    content: m.content && add(m.content, 2000),
    ...(m.components && { components: v2.mapText(m.components, (t) => add(t)) }),
    ...(m.embeds && { embeds: m.embeds.map((b) => ({ ...b, ...(b.title && { title: add(b.title, 256) }), ...(b.description && { description: add(b.description, 4096) }), ...(b.fields && { fields: b.fields.map((f) => ({ ...f, value: add(f.value, 1024) })) }), ...(b.footer && { footer: { ...b.footer, text: add(b.footer.text, 2048) } }) })) }),
  };
}
function crowned(m, skip = null) {
  const { players } = load();
  const add = (text, max) => {
    const out = String(text).replace(/<@!?(\d+)>(?!(?: ·)? <a?:crown_)/g, (tag, id) => {
      const icon = crownIcon(crownLevel(players[id]));
      return id !== skip && icon.startsWith('<') ? `${tag} ${icon}` : tag;
    });
    return out.length <= max ? out : text;
  };
  return {
    ...m,
    content: m.content && add(m.content, 2000),
    ...(m.flags & v2.FLAG && { components: v2.mapText(m.components, (t) => add(t, 4000)) }),
    embeds: m.embeds?.map((b) => ({ ...b, ...(b.description && { description: add(b.description, 4096) }), ...(b.fields && { fields: b.fields.map((f) => ({ ...f, value: add(f.value, 1024) })) }) })),
  };
}
function buyCrown(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id);
  const level = crownLevel(p) + 1;
  if (level > CROWNS.length) return { ok: false, reason: 'max', balance: balance(id, doc) };
  const price = crownPrice(level);
  if (!take(doc, id, price)) return { ok: false, reason: 'funds', need: price, level, balance: balance(id, doc) };
  bankMove(doc, null, price, now); p.crowns = level;
  if (level >= TITLE_AT && !(p.titles || []).includes('couronne')) p.titles = [...(p.titles || []), 'couronne'];
  save(doc);
  return { ok: true, level, price, balance: balance(id, doc) };
}
// Boutique de titres (demandée par le créateur le 23 déc. 2026) : un titre acheté s'affiche à côté du nom dans /roy solde et
// /roy classement ; l'argent va à la banque. Un titre acheté reste à soi, on porte celui qu'on veut (ou aucun).
// Prix revus le 23 déc. 2026 (demandé par le créateur) : tout s'atteint, mais avec le temps. En gagnant ~950 par jour (quotidien
// avec série et messages), Légende du Royaume prend ~4 semaines, le titre personnalisé (le plus cher) ~8.
// Les titres moqueurs sont donnés pour presque rien, les titres de prestige montent avec le rang (prix fixés par le créateur le 28 déc. 2026).
const TITLES = [
  { key: 'fauche', label: 'Fauché professionnel', price: 500 },
  { key: 'pigeon', label: 'Pigeon du casino', price: 1000 },
  { key: 'ruine', label: 'Ruiné notoire', price: 2000 },
  { key: 'flambeur', label: 'Flambeur', price: 4000 },
  { key: 'baron', label: 'Baron du tapis vert', price: 6000 },
  { key: 'magnat', label: 'Magnat des ROY', price: 10_000 },
  { key: 'roi', label: 'Roi du casino', price: 15_000 },
  { key: 'legende', label: 'Légende du Royaume', price: 25_000 },
];
// Titres à débloquer, jamais vendus (demandés par le créateur le 23 déc. 2026) : accordés par src/casse.js, d'après les
// statistiques de src/braquage.js (stat, need).
const EARNED = [
  { key: 'perceur', label: 'Perceur de coffres', stat: 'heists', need: 5, unit: 'casses réussis' },
  { key: 'judas', label: 'Judas', stat: 'betrayals', need: 3, unit: 'trahisons réussies' },
  { key: 'couronne', label: 'Tête couronnée', stat: 'crown', need: TITLE_AT, unit: 'rangs de couronne' },
];
const NO_TITLE = 'aucun';
// Titre personnalisé (demandé par le créateur le 23 déc. 2026) : le plus cher, acheté une fois, son texte se change ensuite
// gratuitement. Texte nettoyé : pas de mention, de lien, d'invitation ni de mise en forme, CUSTOM_MAX caractères au plus.
// Unique : un texte déjà pris par un autre membre (même parti du serveur) ou celui d'un titre de la boutique est refusé,
// sans tenir compte des majuscules, des accents, des espaces ni de la ponctuation.
const CUSTOM_TITLE = { key: 'perso', label: 'Titre personnalisé', price: 50_000 };
const CUSTOM_MAX = 30;
const cleanTitle = (text) => String(text || '').normalize('NFC')
  .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ')
  .replace(/(https?:\/\/|www\.|discord(app)?\.(gg|com\/invite))\S*/gi, '')
  .replace(/[*_~`|>[\]()<@\\]/g, '')
  .replace(/\s+/g, ' ').trim();
const cleanTitleText = (text) => [...cleanTitle(text)].slice(0, CUSTOM_MAX).join('').trim(); // sans couper un emoji
const sameTitle = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]/gu, '');
const titleTaken = (doc, id, text) => {
  const k = sameTitle(text);
  return [...TITLES, ...EARNED].some((t) => sameTitle(t.label) === k) || Object.entries(doc.players).some(([other, q]) => other !== id && q.customTitle && sameTitle(q.customTitle) === k);
};
const titleByKey = (key) => [...TITLES, ...EARNED].find((t) => t.key === key) || null;
// Accorde un titre à débloquer ; false s'il est déjà à cette personne.
function unlockTitle(id, key) {
  const doc = load(); const p = player(doc, id);
  if ((p.titles || []).includes(key)) return false;
  p.titles = [...(p.titles || []), key]; save(doc);
  return true;
}
// Acheter (si pas encore à soi) puis porter un titre ; NO_TITLE : n'en porter aucun ; CUSTOM_TITLE avec son texte.
function chooseTitle(id, key, text = null, now = Date.now()) {
  const doc = load(); const p = player(doc, id);
  // Achat : l'argent va à la banque. null s'il est payé, sinon le refus.
  const buy = (t) => {
    if (!take(doc, id, t.price)) return { ok: false, reason: 'funds', need: t.price, balance: balance(id, doc), title: t };
    bankMove(doc, null, t.price, now); p.titles = [...(p.titles || []), t.key];
    return null;
  };
  if (key === NO_TITLE) { const had = titleOf(p); delete p.title; save(doc); return { ok: true, action: 'none', had }; }
  if (key === CUSTOM_TITLE.key) {
    const owned = (p.titles || []).includes(key);
    const clean = text == null || text === '' ? null : cleanTitleText(text);
    if (clean !== null && clean.length < 2) return { ok: false, reason: 'text' };
    if (!clean && !p.customTitle) return { ok: false, reason: 'needtext' };
    if (clean && titleTaken(doc, id, clean)) return { ok: false, reason: 'taken', text: clean };
    const no = owned ? null : buy(CUSTOM_TITLE);
    if (no) return no;
    const renamed = owned && clean && clean !== p.customTitle;
    if (clean) p.customTitle = clean;
    p.title = key; save(doc);
    return { ok: true, action: !owned ? 'buy' : renamed ? 'rename' : 'wear', title: titleOf(p), balance: balance(id, doc) };
  }
  const t = titleByKey(key);
  if (!t) return { ok: false, reason: 'unknown' };
  const owned = (p.titles || []).includes(key);
  if (!owned && t.need) return { ok: false, reason: 'locked', title: t };
  const no = owned ? null : buy(t);
  if (no) return no;
  p.title = key; save(doc);
  return { ok: true, action: owned ? 'wear' : 'buy', title: t, balance: balance(id, doc) };
}
const titleOf = (p) => (p && p.title === CUSTOM_TITLE.key && p.customTitle ? { ...CUSTOM_TITLE, label: p.customTitle } : (p && titleByKey(p.title)) || null);
const titleTag = (p) => { const t = titleOf(p); return `${crownTag(p)}${t ? ` · *${t.label}*` : ''}`; };

// Mise saisie dans une fenêtre « Autre mise » (blackjack, mines, crash) : « 1 000 », « 500 ROY », « 2k », « 1,5k », ou
// « max » / « tout » / « tapis » (tout le solde, plafonné à max) → nombre entier, sinon null.
function parseBet(text, have, max) {
  const t = String(text || '').toLowerCase().replace(/roys?|jetons?/, '').replace(/[\s\u00a0\u202f]/g, '');
  if (/^(max|tout|tapis|all-?in)$/.test(t)) return Math.min(have, max);
  const k = /^(\d{1,6}(?:[.,]\d{1,3})?)k$/.exec(t);
  if (k) return Math.round(Number(k[1].replace(',', '.')) * 1000);
  const digits = t.replace(/[.,]/g, '');
  return /^\d{1,9}$/.test(digits) ? Number(digits) : null;
}

// Don d'un membre à un autre (/roy donner) : montant entier, au plus son solde, jamais à soi-même.
async function give(from, to, amount) {
  if (from === to) return { ok: false, reason: 'self' };
  if (!Number.isInteger(amount) || amount < 1) return { ok: false, reason: 'amount' };
  if (!hasAccount(to)) return { ok: false, reason: 'noaccount' };
  const r = await transfer(from, to, amount, 'Don entre membres', 'gift');
  if (r.ok) casinoLog.addGift({ from, to, amount, id: r.tx });
  return r.ok ? { ok: true, amount, later: r.later, from: balance(from), to: balance(to) } : { ...r, balance: r.balance ?? balance(from) };
}

// Un message d'un membre sur le serveur : TALK ROY, une fois par minute, plafonné par jour. Le délai d'une minute vit en
// mémoire (aucune lecture du fichier entre deux gains) ; le plafond du jour est dans le fichier.
const talkAt = new Map();
function talk(id, now = Date.now()) {
  if (now - (talkAt.get(id) || 0) < TALK_EVERY_MS) return 0;
  talkAt.set(id, now);
  if (talkAt.size > 5000) for (const [k, t] of talkAt) if (now - t >= TALK_EVERY_MS) talkAt.delete(k);
  const doc = load(); const p = player(doc, id); const today = parisDay(now);
  if (p.talkDay !== today) { p.talkDay = today; p.talk = 0; }
  const amount = gift(doc, id, Math.min(TALK, TALK_DAILY_CAP - p.talk), 'Message sur le serveur', now);
  if (!amount) return 0;
  p.talk += amount; save(doc);
  return amount;
}
function resetTalkForTests() { talkAt.clear(); }

// ---------- bilans du casino ----------
// Bilan des jeux de casino par membre (demandé par le créateur le 22 déc. 2026) :
// parties, total misé, gain net, plus gros gain d'une partie, meilleur multiplicateur encaissé (mines, pont, crash, roulette).
// seen, wins, won, lost (demandés par le créateur le 23 déc. 2026, /roy stats) : parties dont l'issue est comptée, gagnées, total
// des gains et des pertes ; seen peut être sous games pour les parties d'avant ces compteurs.
// Poker : une ligne par main, ce qu'on a mis dans le pot et ce qu'on en a tiré.
const CASINO = { blackjack: '♠️ Blackjack', mines: '💣 Mines', pont: '🌉 Pont de verre', poulet: '🐔 Poulet Pressé', hilo: '🔼 Plus haut ou bas', baccarat: '🎴 Baccarat', crash: '🚀 Crash', cascade: '🔻 Cascade', dice: '🎲 Dice', slots: '🎰 Machines à sous', roulette: '🎡 Roulette', poker: '🃏 Poker', chaos: '🌪️ Chaos' };
const RECENT_MAX = 40;
const MULT_GAMES = new Set(['mines', 'pont', 'poulet', 'hilo', 'crash', 'roulette', 'cascade', 'dice', 'slots']);
// Dans les messages, l'as de pique des cartes du bot (fond blanc) : le ♠️ de Discord, presque noir, ne se voit pas en thème sombre.
const gameIcon = (k) => appEmojis.markup(`jeu_${k}`, k === 'blackjack' ? appEmojis.markup('c_a_s', '♠️') : CASINO[k].split(' ')[0]);
const gameName = (k) => CASINO[k].slice(CASINO[k].indexOf(' ') + 1);
// where : salon Discord de la partie, ou 'web' pour le site (game_table.WEB) ; un gros gain joué hors du salon du casino y est
// annoncé (onBigWin). Absent : jamais annoncé (tables entre membres).
// Renvoie les jackpots que la partie a fait tomber, payés en plus de son gain et comptés avec lui.
function recordCasino(id, game, bet, payout, mult = null, where = null) {
  if (!CASINO[game] || !(bet > 0)) return [];
  const doc = load(); const p = player(doc, id);
  const won = unconfirmed(doc, id, game).length ? [] : playJackpots(doc, id, game, bet); // pas de jackpot sur une mise pas encore confirmée
  const casino = p.casino || (p.casino = {});
  const s = casino[game] || (casino[game] = { games: 0, bet: 0, net: 0, best: 0, mult: 0 });
  const net = payout + sum(won) - bet;
  const back = bet * (EDGE[game] || 0) * perks(crownLevel(p)).cashback;
  if (back && !unconfirmed(doc, id, game).length) p.cashback = (p.cashback || 0) + back; // versé avec le quotidien
  s.games += 1; s.bet += bet; s.net += net;
  casinoLog.add({ id, game, bet, payout: payout + sum(won), mult: MULT_GAMES.has(game) && payout > 0 ? mult : null, jackpot: sum(won) });
  changed(id);
  if (casinoNews) casinoNews({ game, bet, net: payout - bet, jackpot: won.length > 0 });
  s.seen = (s.seen || 0) + 1; s.wins = (s.wins || 0) + (net > 0 ? 1 : 0);
  s.won = (s.won || 0) + Math.max(0, net); s.lost = (s.lost || 0) + Math.max(0, -net);
  if (net > s.best) s.best = net;
  if (MULT_GAMES.has(game) && payout > 0 && mult > s.mult) s.mult = mult;
  doc.recent = [{ id, game, bet, payout: payout + sum(won), at: Date.now(), ...(won.length ? { jackpot: true } : {}) }, ...doc.recent].slice(0, RECENT_MAX);
  save(doc);
  if (where) announceWin({ id, game, bet, net: payout - bet, mult: MULT_GAMES.has(game) ? mult : null, where });
  if (won.length && jackpotNews) jackpotNews({ id, game, bet, won });
  return won;
}
// Dernières parties du casino, la plus récente d'abord (accueil et pages de jeu du site, demandé par le créateur le 24 déc. 2026).
const recentGames = () => load().recent.filter((r) => onServer.here(r.id));
// Gros gains joués sur le site (demandé par le créateur le 24 déc. 2026) ou sur Discord hors du salon du casino (le 30) : ils y sont
// annoncés sans ping (src/bridge.js). À partir de BIG_WIN de gain, ou de ×BIG_MULT avec une vraie mise (BIG_BET). Par membre, un
// message toutes les 10 min au plus, sauf gain encore plus gros.
const BIG_WIN = 5_000;
const BIG_MULT = 10;
const BIG_BET = 100;
const BIG_EVERY_MS = 10 * 60_000;
let bigWin = null;
let casinoChannel = null; // salon où les annonces sont postées : une partie jouée là s'y voit déjà
const onBigWin = (fn, channel = null) => { bigWin = fn; casinoChannel = channel; };
const bigWins = new Map(); // membre -> { at, net } de sa dernière annonce
function announceWin(w, now = Date.now()) {
  if (!bigWin || (casinoChannel && w.where === casinoChannel()) || !onServer.home(w.id) || !(w.net >= BIG_WIN || (w.net > 0 && w.mult >= BIG_MULT && w.bet >= BIG_BET))) return;
  const last = bigWins.get(w.id);
  if (last && now - last.at < BIG_EVERY_MS && w.net <= last.net) return;
  bigWins.set(w.id, { at: now, net: w.net });
  bigWin(w);
}
const casinoOf = (id) => (load().players[id] || {}).casino || {};

// ---------- jackpots ----------
// Règle et tirage dans src/jackpots.js. Le montant affiché est celui qu'on gagne (potOf), sans la limite par partie puisqu'il est mis
// de côté. Chaque jackpot tombé est annoncé sans ping dans le salon du casino (src/bridge.js), Discord et site confondus.
const JACKPOTS_KEPT = 5;
// Vide quand la banque est vide ou pas encore lue : pas de jackpot, il attend.
const jackpotsNow = (doc = load()) => (fundsOf(doc) ? [{ key: 'jackpot', name: 'Jackpot', amount: potOf(doc) }] : []);
const jackpotWins = () => load().jackpotWins.filter((w) => onServer.here(w.id)); // derniers gagnants, le plus récent d'abord
let jackpotNews = null;
const onJackpot = (fn) => { jackpotNews = fn; };
function playJackpots(doc, id, game, bet, now = Date.now()) {
  if (!fundsOf(doc) || !jackpots.GAMES.includes(game)) return [];
  const stake = jackpots.part(game, bet);
  doc.jackpot += stake; // la mise du gagnant compte dans ce qu'il gagne
  // Un jackpot par membre et par jour de Paris (demandé par le créateur le 28 déc. 2026, après cinq d'affilée au même).
  const p = player(doc, id);
  const amount = potOf(doc);
  if (p.jackpotDay === parisDay(now) || !jackpots.falls(Math.round(stake * perks(crownLevel(p)).jackpot)) || !amount) return [];
  p.jackpotDay = parisDay(now);
  doc.jackpot = Math.max(0, doc.jackpot - Math.round(amount / jackpots.RATE)); // il repart de 0
  order(doc, { kind: 'payout', id, amount, label: `Jackpot ${WHERE[game]}` });
  bankMove(doc, id, -amount, now);
  doc.jackpotWins = [{ id, amount, game, at: now }, ...doc.jackpotWins].slice(0, JACKPOTS_KEPT);
  log(`jackpot user=${id} amount=${amount} game=${game} bet=${bet}`);
  return [{ key: 'jackpot', name: 'Jackpot', amount }];
}
const multText = (m) => `×${String(m).replace('.', ',')}`;
// /roy solde, compact : peu de lignes, colonnes alignées (chiffres dans une étiquette à largeur fixe, comme la boutique).
const trend = (n) => (n > 0 ? '📈' : n < 0 ? '📉' : '➖');
const plural = (n, word) => `${fmt(n)} ${word}${n > 1 ? 's' : ''}`;
const RULE = '━'.repeat(16); // séparateur : sous le total du casino, avant les commandes
// Nom court : une ligne trop longue passe à la ligne sur téléphone.
const SHORT_NAMES = { pont: 'Pont', poulet: 'Poulet', hilo: 'Haut/bas' };
const cardName = (k) => `${gameIcon(k)} ${SHORT_NAMES[k] || gameName(k)}`;
// Casino : le total, puis les jeux en gain et les jeux en perte, du plus gros au plus petit, une ligne courte chacun (demandé par le
// créateur le 30 déc. 2026, une ligne chargée par jeu passait à la ligne sur téléphone ; records : /roy stats). null si
// aucune partie.
function casinoField(id) {
  const casino = casinoOf(id);
  const keys = Object.keys(CASINO).filter((k) => casino[k]);
  if (!keys.length) return null;
  const games = keys.reduce((t, k) => t + casino[k].games, 0);
  const net = keys.reduce((t, k) => t + casino[k].net, 0);
  const group = (title, list, sign) => (list.length
    ? [title, ...list.sort((a, b) => sign * (casino[b].net - casino[a].net)).map((k) => `${k === 'slots' ? `${gameIcon(k)} Slots` : cardName(k)} **${signedMoney(casino[k].net)}** ${UNIT} · ${plural(casino[k].games, 'partie')}`)].join('\n') : null);
  return {
    head: ['**🎰 Bilan casino**', `## ${signedMoney(net)} ${UNIT}`, `-# ${plural(games, 'partie')}`],
    groups: [group('📈 **En gain**', keys.filter((k) => casino[k].net >= 0), 1), group('📉 **En perte**', keys.filter((k) => casino[k].net < 0), -1)],
  };
}

// ---------- quotidien, prêts, joker ----------
// Série (demandée par le créateur le 23 déc. 2026) : chaque jour de suite ajoute STREAK_STEP au quotidien, jusqu'à STREAK_MAX
// en plus ; un jour sans /roy quotidien et la série repart à 1. Joker de série (/roy joker, demandé par le créateur le 23 déc.
// 2026) : JOKER_PRICE, un seul à la fois, il sauve la série une fois quand on a raté un seul jour ; l'argent va à la banque.
const STREAK_STEP = 50;
const STREAK_MAX = 250;
const JOKER_PRICE = 1000;
const prevDay = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10); };
const streakBonus = (streak) => Math.min(STREAK_MAX, STREAK_STEP * Math.max(0, streak - 1));
// Le joker sauve la série : dernier quotidien avant-hier (un seul jour raté).
const jokerSaves = (p, today) => Boolean(p.joker && p.daily && p.daily === prevDay(prevDay(today)));
// Série en cours (récompense prise aujourd'hui ou hier, ou avant-hier avec un joker), sinon 0.
const streakOf = (p, now = Date.now()) => {
  const today = parisDay(now);
  return p && (p.daily === today || p.daily === prevDay(today) || jokerSaves(p, today)) ? p.streak || 1 : 0;
};
// Cashback versé avec le quotidien : ROY entiers, au plus ce que la banque a ; le reste attend.
const cashbackDue = (doc, p) => Math.max(0, Math.min(Math.floor(p.cashback || 0), bankOf(doc)));
// Ce que donnerait le quotidien maintenant, prêt déduit ; null s'il est déjà pris.
function dailyOffer(id, now = Date.now()) {
  const doc = load(); const p = doc.players[id] || {}; const today = parisDay(now);
  return p.daily === today || !mayDaily(id, p) ? null : Math.max(0, giftSize(doc, id, DAILY + streakBonus(streakOf(p, now) + 1) + perks(crownLevel(p)).daily) - loanDue(p, today)) + cashbackDue(doc, p);
}
function claimDaily(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id); const today = parisDay(now);
  if (!mayDaily(id, p)) return { ok: false, reason: 'away', balance: balance(id, doc), streak: 0 };
  if (p.daily === today) return { ok: false, balance: balance(id, doc), streak: p.streak || 1 };
  const no = accountRefusal(id);
  if (no) return { ok: false, reason: no, balance: balance(id, doc), streak: streakOf(p, now) };
  const joker = jokerSaves(p, today);
  const owed = loanDue(p, today); // avant de changer p.daily : le retard se compte depuis le dernier quotidien
  p.streak = p.daily === prevDay(today) || joker ? (p.streak || 1) + 1 : 1;
  if (joker) { p.joker = Number(p.joker) - 1; if (p.joker <= 0) delete p.joker; }
  const bonus = streakBonus(p.streak);
  // Prêt en cours : la banque garde son dû sur cette récompense. Si elle est réduite (rewardRate), le reste attend la suivante.
  const crown = perks(crownLevel(p)).daily;
  const amount = giftSize(doc, id, DAILY + bonus + crown);
  const repaid = Math.min(owed, amount);
  const late = Math.max(0, repaid - (p.loan || 0));
  delete p.loan;
  if (owed > repaid) p.loan = owed - repaid;
  gift(doc, id, DAILY + bonus + crown, 'Récompense du jour', now, repaid);
  bankMove(doc, null, repaid, now);
  const cashback = cashbackDue(doc, p);
  if (cashback) { order(doc, { kind: 'payout', id, amount: cashback, label: 'Cashback de couronne' }); bankMove(doc, null, -cashback, now); p.cashback -= cashback; }
  p.daily = today; save(doc);
  return { ok: true, away: !onServer.home(id), amount, full: DAILY + bonus + crown, bonus, crown, cashback, streak: p.streak, balance: balance(id, doc), joker, repaid, late };
}

// Prêt de la banque (/roy pret, demandé par le créateur le 23 déc. 2026) : pour qui est à sec (moins de LOAN_UNDER) et a déjà
// pris son quotidien. La banque verse LOAN et reprend LOAN_DUE sur le quotidien suivant ; un seul prêt à la fois. Pénalité de
// retard (demandée par le créateur le 23 déc. 2026) : LOAN_LATE par jour sans quotidien, LOAN_MAX_DUE au plus (sous DAILY : le
// quotidien couvre toujours la dette). Le jour du prêt est celui du dernier quotidien, exigé pour emprunter.
const LOAN = 300;
const LOAN_DUE = 330;
const LOAN_LATE = 30;
const LOAN_MAX_DUE = 450;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const loanDue = (p, today) => (p.loan ? Math.min(LOAN_MAX_DUE, p.loan + LOAN_LATE * Math.max(0, daysBetween(p.daily, today) - 1)) : 0);
const LOAN_UNDER = 100;
function loanRefusal(doc, id, now) {
  if (!onServer.home(id)) return 'away';
  const p = doc.players[id] || {};
  if (p.loan) return 'owed';
  if (balance(id, doc) >= LOAN_UNDER) return 'rich';
  if (p.daily !== parisDay(now)) return 'daily';
  return accountRefusal(id) || (bankOf(doc) < LOAN ? 'bank' : null);
}
function borrow(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id);
  const reason = loanRefusal(doc, id, now);
  if (reason) return { ok: false, reason, balance: balance(id, doc) };
  p.loan = LOAN_DUE;
  order(doc, { kind: 'payout', id, amount: LOAN, label: 'Prêt de la banque' });
  bankMove(doc, null, -LOAN, now); save(doc);
  return { ok: true, balance: balance(id, doc) };
}
// Bouton « Emprunter » (demandé par le créateur le 23 déc. 2026), seulement quand la banque peut prêter à ce membre : sous son
// solde, à la fin d'une partie qui le laisse à sec et sous un refus de mise. where = 'solde' ou 'jeu' : le message du membre
// `id` est mis à jour au clic ; sans where, réponse à part. Il sert à qui clique, comme « Prendre mon quotidien ».
const LOAN_BUTTON_RE = /^cum:pret(?::(solde|jeu):(\d+))?$/;
function loanButtons(id, where = null, now = Date.now()) {
  if (loanRefusal(load(), id, now)) return [];
  return [{ type: 2, style: 3, label: `Emprunter ${LOAN}`, emoji: { name: '🏦' }, custom_id: `cum:pret${where ? `:${where}:${id}` : ''}` }];
}
const loanRow = (id, where = null, now = Date.now()) => { const b = loanButtons(id, where, now); return b.length ? [{ type: 1, components: b }] : []; };
// Fin d'une partie à sec (moins de LOAN_UNDER) : le quotidien s'il est prêt, sinon le prêt, sinon l'heure du prochain quotidien.
function brokeText(id, now = Date.now()) {
  const doc = load();
  if (balance(id, doc) >= LOAN_UNDER) return '';
  if (!onServer.home(id)) return mayDaily(id, doc.players[id]) ? `💸 À sec ? \`/roy quotidien\` t'en donne ${DAILY}, ou rejoue avec une mise de 0.` : `💸 À sec ? ${JOIN} pour ton quotidien, ou rejoue avec une mise de 0.`;
  const help = (doc.players[id] || {}).daily !== parisDay(now) ? `\`/roy quotidien\` t'en donne ${DAILY}`
    : loanButtons(id, null, now).length ? `La banque te prête ${LOAN} (\`/roy pret\`), ${LOAN_DUE} repris sur ton prochain quotidien`
      : `Prochain quotidien ${nextDaily(now)}`;
  return `💸 À sec ? ${help}, ou rejoue avec une mise de 0. Comment ça marche : \`/roy aide\`.`;
}
function buyJoker(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id);
  if (!onServer.home(id)) return { ok: false, reason: 'away', balance: balance(id, doc) };
  if (Number(p.joker || 0) >= perks(crownLevel(p)).jokers) return { ok: false, reason: 'owned', balance: balance(id, doc) };
  if (!take(doc, id, JOKER_PRICE)) return { ok: false, reason: 'funds', need: JOKER_PRICE, balance: balance(id, doc) };
  bankMove(doc, null, JOKER_PRICE, now); p.joker = Number(p.joker || 0) + 1; save(doc);
  return { ok: true, balance: balance(id, doc), streak: streakOf(p, now) };
}

// ---------- bourse (src/bourse.js) ----------
// Achat : la banque encaisse (dans charge, comme le joker). Vente : elle paie, rien n'est créé.
function invest(id, amount, now = Date.now()) {
  const doc = load();
  if (!take(doc, id, amount)) return { ok: false, reason: 'funds', need: amount, balance: balance(id, doc) };
  bankMove(doc, null, amount, now); save(doc);
  return { ok: true };
}
function divest(id, amount, now = Date.now()) {
  const refused = accountRefusal(id);
  if (refused) return { ok: false, reason: refused };
  const doc = load();
  order(doc, { kind: 'payout', id, amount, label: 'Vente à la bourse' });
  bankMove(doc, null, -amount, now); save(doc);
  return { ok: true };
}
// Airdrop (src/airdrop.js) : la banque verse la même part à chacun.
function grant(ids, amount, label, now = Date.now()) {
  const doc = load();
  for (const id of ids) order(doc, { kind: 'payout', id, amount, label });
  bankMove(doc, null, -amount * ids.length, now); save(doc);
}
// Cadeau de nouvel an (src/cadeau.js) : la banque verse, et un joker de série en plus, même au-delà de la réserve.
function present(id, amount, label, now = Date.now()) {
  const doc = load(); const p = player(doc, id);
  order(doc, { kind: 'payout', id, amount, label });
  p.joker = Number(p.joker || 0) + 1;
  bankMove(doc, null, -amount, now); save(doc);
}
// Branchés par les modules qui dépendent de celui-ci : parties de casino réglées (bourse), et leurs lignes sous /roy solde.
let casinoNews = null;
const onCasino = (fn) => { casinoNews = fn; };
const extraLines = [];
const balanceExtra = (fn) => { extraLines.push(fn); };

// Classement : seulement les membres encore sur le serveur (src/on_server.js).
function ladder(doc = load()) {
  return [...accounts.keys()].filter((id) => onServer.here(id)).map((id) => ({ id, balance: balance(id, doc) })).sort((a, b) => b.balance - a.balance || a.id.localeCompare(b.id));
}

// Vue d'ensemble de l'argent du casino pour la page des stats (/admin/casino) : banque, soldes, prêts, prison, boutique, et les bilans.
function overview(now = Date.now()) {
  const doc = load(); const today = parisDay(now);
  const people = Object.entries(doc.players);
  const rich = ladder(doc);
  const b = doc.bankDay && doc.bankDay.day === today ? doc.bankDay : { in: 0, out: 0, gifts: 0 };
  const prices = new Map([...TITLES, CUSTOM_TITLE].map((t) => [t.key, t.price]));
  const titles = people.flatMap(([, p]) => (p.titles || []).filter((k) => prices.has(k)));
  return {
    known: known(), bank: bankOf(doc), day: { in: b.in, out: b.out, gifts: b.gifts || 0 },
    accounts: rich.length, money: sum(rich.map((p) => ({ amount: p.balance }))),
    balances: Object.fromEntries(rich.map((p) => [p.id, p.balance])),
    pending: sum(Object.values(doc.pending)),
    loans: people.filter(([, p]) => p.loan).length, owed: sum(people.map(([, p]) => ({ amount: p.loan || 0 }))),
    jailed: people.filter(([, p]) => p.jail > now).length,
    dailies: people.filter(([, p]) => p.daily === today).length,
    streaks: Object.fromEntries(people.map(([id, p]) => [id, streakOf(p, now)]).filter(([, n]) => n > 0)),
    titles: titles.length, titlesSpent: sum(titles.map((k) => ({ amount: prices.get(k) }))),
    jackpots: jackpotsNow(doc), jackpotWins: doc.jackpotWins, heists: doc.heists,
    bilans: Object.fromEntries(people.filter(([, p]) => p.casino).map(([id, p]) => [id, p.casino])),
  };
}

// ---------- messages ----------
const NO_PING = { parse: [] };
const msg = (embed) => ({ content: '', embeds: [embed], components: [], allowed_mentions: NO_PING });
const fmt = (n) => Number(n).toLocaleString('fr-FR');
// « **1 250** ROY » (gras) ou « 1 250 ROY ».
const money = (n, bold = true) => (bold ? `**${fmt(n)}** ${UNIT}` : `${fmt(n)} ${UNIT}`);
const MEDALS = ['🥇', '🥈', '🥉'];
// Emojis des classements et des jeux (assets/board-emojis, demandés par le créateur le 29 déc. 2026) ; repli standard.
const TOPS = { top_bilan: '📈', top_gain: '💰', top_mult: '✖️', top_perte: '📉' };
const BOARD_KEYS = [...Object.keys(CASINO).map((k) => `jeu_${k}`), ...Array.from({ length: 10 }, (_, i) => `rang_${i + 1}`), ...Object.keys(TOPS)];
// La place d'un classement (i à partir de 0).
const rank = (i, fallback = `\`${String(i + 1).padStart(2, ' ')}.\``) => appEmojis.markup(`rang_${i + 1}`, MEDALS[i] || fallback);
const topName = (key, label) => `${appEmojis.markup(key, TOPS[key])} ${label}`;
const GAMES = ['/blackjack', '/mines', '/pont', '/crash'];
const CHALLENGES = ['/pfc', '/echecs', '/puissance4', '/braquage', '/casse'];
const CARDS = ['/poker', '/chaos', '/cascade', '/hilo', '/dice', '/poulet'];
// Bouton « Prendre mon quotidien » (demandé par le créateur le 23 déc. 2026) : sous /roy solde quand la récompense est prête, et
// sous le rapport de minuit. Il sert à qui clique ; ownerId = le membre du solde affiché, dont le message est mis à jour.
const BUTTON_RE = /^cum:quotidien(?::(\d+))?$/;
const dailyRow = (ownerId = null) => [{ type: 1, components: [{ type: 2, style: 3, label: 'Prendre mon quotidien', emoji: { name: '🎁' }, custom_id: `cum:quotidien${ownerId ? `:${ownerId}` : ''}` }] }];
const TABLES = ['/roulette', '/baccarat', '/slots'];
const PARTY = ['/reflexe', '/qui-a-dit']; // lignes courtes : une commande coupée en fin de ligne sur téléphone, c'est illisible

// who = { name, avatar } : nom et avatar en petite icône en haut (une vignette, sur PC, rétrécirait toute la grille).
// claimed = quotidien (claimDaily) ou prêt ({ loan: true }) pris à l'instant avec le bouton, rappelé sous le solde.
// En Components V2 (demandé par le créateur le 29 déc. 2026), en onglets sur le même message (demandé le même jour : trop d'un
// bloc) : Solde (l'essentiel et la couronne), Stats (casino, courbe, bouton « Bonus »), Jeux (commandes, jackpot).
const SHOP_BUTTON_RE = /^cum:boutique$/;
const TAB_BUTTON_RE = /^cum:vue:(stats|bonus|jeux):(\d+)(?::retour)?$/; // l'onglet Solde est BACK_BUTTON_RE, comme « Retour »
const TABS = [['solde', 'Solde', '🪙'], ['stats', 'Stats', '📊'], ['jeux', 'Jeux', '🎮']];
const tabRow = (id, on) => v2.row(...TABS.map(([key, label, emoji]) => ({ type: 2, style: key === on || (on === 'bonus' && key === 'stats') ? 1 : 2, label, emoji: { name: emoji }, custom_id: key === 'solde' ? `cum:solde:${id}` : `cum:vue:${key}:${id}` })));
function balanceMessage(userId, who = null, now = Date.now(), claimed = null, tab = 'solde') {
  const doc = load(); const p = doc.players[userId] || { daily: null };
  const closed = closedFor(userId); // solde inconnu : on dit pourquoi, pas 0
  const home = onServer.home(userId);
  const code = (cmds) => cmds.map((c) => `\`${c}\``).join(' ');
  const t = titleOf(p);
  const name = t ? `*${t.label}* · <@${userId}>` : `<@${userId}>`;
  const face = who && who.avatar ? v2.thumbnail(who.avatar) : null;
  const level = crownLevel(p);
  const page = (title, ...parts) => v2.message(0xf5b400, [
    ...(title ? [v2.section(face, `### ${title}`, name)] : [v2.section(face, name, closed || `# ${fmt(balance(userId, doc))} ${UNIT}`)]),
    tabRow(userId, tab), v2.sep(), ...parts,
  ]);
  // Les à-côtés des stats ont leur vue sur le même message, avec « Retour » (demandé par le créateur le 30 déc. 2026, comme la
  // courbe) : dessous, l'embed était trop grand. L'onglet allumé reste Stats.
  const view = (label, emoji, to, rest = '') => ({ type: 2, style: 2, label, emoji: { name: emoji }, custom_id: `cum:vue:${to}:${userId}${rest}` });
  if (tab === 'bonus') {
    const talked = p.talkDay === parisDay(now) ? p.talk || 0 : 0;
    const crown = [
      level > 1 ? `${crownIcon(level)} ${perksText(level)}` : null,
      p.cashback >= 1 ? `💸 **Cashback** · ${fmt(Math.floor(p.cashback))} ${UNIT}, versé avec ton quotidien` : null,
      p.joker ? `🃏 **Joker** · ${Number(p.joker) > 1 ? `${Number(p.joker)} prêts, chacun sauve` : 'prêt, il sauve'} ta série une fois` : null,
    ];
    const extras = [closed || !home ? null : `💬 **En parlant** · ${fmt(talked)} / ${fmt(TALK_DAILY_CAP)} ${UNIT} aujourd'hui`, ...extraLines.map((line) => line(userId, now))];
    return page('🎁 Bonus', ...([...crown, ...extras].some(Boolean) ? [v2.text(...crown), v2.text(...extras)] : [v2.text('-# Rien pour le moment.')]),
      v2.row(view('Retour', '↩️', 'stats', ':retour'))); // un identifiant à lui : Discord refuse celui de l'onglet
  }
  if (tab === 'stats') {
    const casino = casinoField(userId);
    const curve = closed ? null : curveButton(userId);
    return page('📊 Statistiques',
      ...(casino ? [v2.section(curve, ...casino.head), ...casino.groups.map((group) => v2.text(group)), v2.section(view('Bonus', '🎁', 'bonus'), '-# Records et détails : `/roy stats`')]
        : [v2.section(curve, '-# Pas encore de partie au casino.'), v2.section(view('Bonus', '🎁', 'bonus'), '-# Couronne, cashback et autres à-côtés')]));
  }
  if (tab === 'jeux') {
    const [pot] = jackpotsNow(doc);
    return page('🎮 Jeux',
      v2.text(...[`🎲 ${code(GAMES)}`, `⚔️ ${code(CHALLENGES)}`, `🃏 ${code(CARDS)}`, `🎡 ${code(TABLES)}`, `🎉 ${code(PARTY)}`, `🏆 ${code(['/roy classement', '/roy casino'])}`, `🛒 ${code(['/roy boutique', '/roy stats', `/${PAY_NAME}`])}`, `❓ ${code(['/roy aide'])}`]),
      v2.section(siteButtons()[0] || null, `🎰 **Jackpot** · ${code(['/roy jackpot'])}${pot ? `\nÀ gagner : **${fmt(pot.amount)}** ${UNIT}` : ''}`,
        home ? `-# Quotidien : ${DAILY} + jusqu'à ${STREAK_MAX} de série, remis à minuit (Paris)` : null));
  }
  const streak = streakOf(p, now);
  const daily1 = mayDaily(userId, p); // hors de la maison : le premier seulement
  const available = daily1 && !closed && p.daily !== parisDay(now);
  const daily = [
    closed ? null : `🎁 **Quotidien** · ${available ? 'prêt, `/roy quotidien`' : `prochain ${nextDaily(now)}`}`,
    `🔥 **Série** · ${streak ? `${plural(streak, 'jour')} · prochain +${fmt(streakBonus(streak + 1))} ${UNIT}` : 'aucune'}`,
  ];
  return page(null,
    jailOf(p, now) ? v2.text(`🚔 **Prison** · sortie <t:${Math.ceil(p.jail / 1000)}:R> · caution ${fmt(bailFor(p.jail, now, p))} ${UNIT}`) : null,
    daily1 ? v2.section(available ? { ...dailyRow(userId)[0].components[0], label: 'Prendre' } : null, ...daily) : v2.section({ type: 2, style: 5, label: 'Rejoindre', url: INVITE }, '🎁 **Quotidien** · à prendre sur ROY Community, avec le prêt et les récompenses'),
    p.loan ? v2.text(`🏦 **Prêt** · ${fmt(loanDue(p, parisDay(now)))} ${UNIT} repris au quotidien`)
      : !loanRefusal(doc, userId, now) ? v2.section(loanButtons(userId, 'solde', now)[0], `🏦 **Prêt** · ${fmt(LOAN)} ${UNIT} possibles, \`/roy pret\``) : null,
    v2.section({ type: 2, style: 2, label: 'Boutique', emoji: { name: '🛒' }, custom_id: 'cum:boutique' },
      `${crownIcon(level)} **${crownName(level)}**${level < CROWNS.length ? ' · `/roy couronne`' : ''}`),
    v2.text(claimed && claimed.loan ? `-# 🏦 +${fmt(LOAN)} ${UNIT} prêtés par la banque` : claimed ? `-# 🎁 +${fmt(claimed.amount)} ${UNIT} de quotidien${claimed.cashback ? ` · 💸 +${fmt(claimed.cashback)} ${UNIT} de cashback` : ''}${claimed.joker ? ' · 🃏 joker utilisé' : ''}${claimed.repaid ? ` · 🏦 -${fmt(claimed.repaid)} ${UNIT} de prêt` : ''}` : null));
}
// userId : nommé dans le message (sans ping) quand le quotidien est pris avec un bouton, où Discord n'affiche pas qui a cliqué.
function dailyMessage(res, now = Date.now(), userId = null) {
  return res.ok
    ? msg({ color: 0x57f287, title: `${coin()} Récompense du jour`, description: `${userId ? `<@${userId}> · ` : ''}**+${fmt(res.amount)}** ${UNIT}${res.amount < res.full ? ` au lieu de ${fmt(res.full)} ${UNIT} : la banque est basse, ses récompenses aussi` : res.bonus || res.crown ? ` (dont ${[res.bonus ? `+${fmt(res.bonus)} ${UNIT} de série` : null, res.crown ? `+${fmt(res.crown)} ${UNIT} de couronne` : null].filter(Boolean).join(', ')})` : ''}${res.cashback ? `\n💸 Cashback de couronne : **+${fmt(res.cashback)}** ${UNIT}` : ''}${res.joker ? '\n🃏 Joker utilisé : ta série continue malgré le jour raté.' : ''}${res.repaid ? `\n🏦 Prêt remboursé : **-${fmt(res.repaid)}** ${UNIT} pour la banque${res.late ? ` (dont ${fmt(res.late)} ${UNIT} de retard)` : ''}.` : ''}\nNouveau solde : ${money(res.balance)}\n\n🔥 Série de ${res.streak} jour${res.streak > 1 ? 's' : ''}${res.bonus < STREAK_MAX ? ` · demain +${fmt(streakBonus(res.streak + 1))} ${UNIT}` : ' · bonus maximum'}\n${res.away ? AWAY : `Prochaine récompense ${nextDaily(now)}`}` })
    : msg({ color: 0x4f545c, title: `${coin()} Déjà récupéré`, description: `Tu as déjà pris ta récompense aujourd'hui.\nSolde : ${money(res.balance)}\nProchaine récompense ${nextDaily(now)} (minuit, heure de Paris), à demain.` });
}
// Don public : seul celui qui reçoit est notifié.
function giveMessage(fromId, toId, res) {
  return {
    content: `<@${toId}>`,
    embeds: [{
      color: 0x57f287,
      title: `${coin()} Don`,
      description: `<@${fromId}> donne ${money(res.amount)} à <@${toId}>.${res.later ? '\n🏦 La banque du Royaume ne répond pas : le don partira dès qu\'elle répondra.' : ''}\n\n**Soldes**\n<@${fromId}> ${money(res.from)}\n<@${toId}> ${money(res.to)}`,
    }],
    components: [],
    allowed_mentions: { parse: [], users: [toId] },
  };
}

// Top 10 ; viewerId hors du top : sa place est ajoutée en dessous. La banque en bas.
const bankLine = (doc) => `🏦 Banque du Royaume · ${money(bankOf(doc))}`;
// Les trois classements en onglets sur le même message (demandé par le créateur le 29 déc. 2026). ownerId : qui peut les changer ;
// sans lui, pas d'onglets.
const BOARD_RE = /^board:(tab|game):(?:(riches|casino|braqueurs):)?(\d{15,20})$/;
const BOARDS = [['riches', 'Riches'], ['casino', 'Casino'], ['braqueurs', 'Braqueurs']];
const boardTabs = (tab, ownerId) => ({ type: 1, components: BOARDS.map(([key, label]) => ({ type: 2, style: key === tab ? 1 : 2, label, emoji: key === 'riches' ? appEmojis.button('roy', '🪙') : { name: key === 'casino' ? '🎰' : '🔫' }, custom_id: `board:tab:${key}:${ownerId}` })) });
// face : avatar du premier. Le premier en grand, une ligne par personne ensuite, puis sa place s'il n'est pas dans les dix.
function leaderboardMessage(doc = load(), viewerId = null) {
  const all = ladder(doc);
  const rows = all.slice(0, TOP);
  const mine = viewerId ? all.findIndex((p) => p.id === viewerId) : -1;
  // Une ligne par personne, la même pour tous ; la pièce après le montant (pas sous la médaille).
  const line = (p, place, title, you = '') => `${place} <@${p.id}>${title ? titleTag(doc.players[p.id]) : ''}${you} · **${fmt(p.balance)}** ${UNIT}`;
  const list = rows.map((p, i) => line(p, rank(i), i < 3));
  const after = [
    mine >= TOP ? `\n${line(all[mine], `\`${mine + 1}.\``, true, ' (toi)')}\n-# Encore ${fmt(rows[TOP - 1].balance - all[mine].balance + 1)} ${UNIT} pour le top ${TOP}` : null,
    known() ? `\n-# ${bankLine(doc)}` : null,
  ];
  // Un trait entre les trois premiers et la suite (demandé par le créateur le 29 déc. 2026) : la suite est un champ à part.
  const rest = list.length > 3 ? [...list.slice(3), ...after].filter(Boolean).join('\n') : null;
  const description = rest ? list.slice(0, 3).join('\n') : [list.join('\n') || (known() ? `Personne n'a encore de ${UNIT}.` : moneyWhy({ reason: 'api' })), ...after].filter(Boolean).join('\n');
  return { ...msg({ color: 0xfee75c, title: `${coin()} Les plus riches`, description, ...(rest && { fields: [{ name: '\u200b', value: rest }] }) }), ...(viewerId && { tabs: [boardTabs('riches', viewerId)] }), ...(rest && { ruled: true }) };
}
const signedMoney = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
// /roy solde sur le bot : la banque, son relevé du jour (membres encore sur le serveur) et les derniers braquages.
// Bilan d'une journée de la banque (bankDay) : encaissé, payé, plus gros perdant et gagnant face à elle (membres présents).
function dayLines(b, label) {
  const net = Object.entries(b.net).filter(([id, v]) => v && onServer.here(id)).sort((x, y) => y[1] - x[1]);
  return [
    `**${label}**\nEncaissé **+${fmt(b.in)}** ${UNIT}\nPayé **-${fmt(b.out)}** ${UNIT}\nBilan **${signedMoney(b.in - b.out)}** ${UNIT}`,
    b.gifts ? `🎁 Dont récompenses (quotidien, messages, duels) : **-${fmt(b.gifts)}** ${UNIT}` : null,
    net.length && net[0][1] > 0 ? `📉 Plus gros perdant du jour : <@${net[0][0]}> (${signedMoney(-net[0][1])} ${UNIT})` : null,
    net.length && net[net.length - 1][1] < 0 ? `📈 Plus gros gagnant du jour : <@${net[net.length - 1][0]}> (${signedMoney(-net[net.length - 1][1])} ${UNIT})` : null,
  ];
}
// extra : lignes en plus (niveau d'alarme, src/braquage.js).
function bankMessage(now = Date.now(), extra = []) {
  const doc = load();
  const b = doc.bankDay && doc.bankDay.day === parisDay(now) ? doc.bankDay : { in: 0, out: 0, net: {} };
  const lines = [
    known() ? money(bankOf(doc)) : moneyWhy({ reason: 'api' }),
    `Commune à tous les jeux du Royaume. Elle encaisse ce que vous perdez au casino, la boutique et 5 % des mises de duel gagnées ; elle paie vos gains (au plus ${sharePct()} % de ce qu'elle a par partie) et vos récompenses.`,
    ...dayLines(b, 'Avec cûm slayer aujourd\'hui'),
    ...extra,
    doc.heists.length ? `**Derniers braquages**\n${doc.heists.map((h) => `${h.success ? '🔫' : '🚨'} <@${h.id}>${h.team > 1 ? ` et ${plural(h.team - 1, 'complice')}` : ''} **${h.success ? '+' : '-'}${fmt(h.amount)}** ${UNIT} · <t:${Math.floor(h.at / 1000)}:R>`).join('\n')}` : null,
  ];
  return msg({ color: 0xfee75c, title: '🏦 Banque du Royaume', description: lines.filter(Boolean).join('\n\n') });
}

// /roy banque (demandée par le créateur le 28 déc. 2026) : le même message, avec les chiffres de l'API et la courbe. L'API ne garde
// pas l'historique de la banque : la courbe part des changements notés par le bot. points : vide tant qu'elle n'est pas lue.
async function bankView(now = Date.now(), extra = []) {
  await fresh(null);
  const api = await roy.stats();
  const seen = casinoLog.readBalances('bank').filter((p) => p.t >= now - HISTORY_DAYS * 86_400_000 && p.t <= now).sort((a, b) => a.t - b.t).map((p) => ({ t: p.t, balance: p.s, step: true }));
  const points = known() ? [...seen, { t: now, balance: vault, step: true }] : [];
  const values = points.map((p) => p.balance);
  const lines = [
    api.ok ? [
      `💰 **En caisse** · ${fmt(api.bankTotal)} ${UNIT}, dont ${fmt(api.reservedBalance)} ${UNIT} bloqués pour des parties en cours`,
      `👥 **Chez les joueurs** · ${fmt(api.playersBalance)} ${UNIT}`,
      `🔁 **Activité** · ${fmt(api.transactionCount)} transactions depuis le début, ${money(api.exchangedToday)} échangés aujourd'hui`,
    ].join('\n') : null,
    points.length ? `📈 **Sa courbe** depuis le <t:${Math.floor(points[0].t / 1000)}:d> · plus haut ${fmt(Math.max(...values))} ${UNIT} · plus bas ${fmt(Math.min(...values))} ${UNIT}` : null,
  ];
  const m = bankMessage(now, [...lines, ...extra]);
  if (points.length) m.embeds[0].image = { url: 'attachment://banque.png' };
  return { ...m, points };
}

// Alerte (demandée par le créateur le 26 déc. 2026) : la banque, relevée à chaque rapport de minuit, a baissé BANK_FALL_DAYS
// jours de suite. { from, to }, sinon null.
const BANK_FALL_DAYS = 3;
function bankFalls(doc, day) {
  if (!known()) return null;
  doc.bankTrend = [...doc.bankTrend, { day, balance: bankOf(doc) }].slice(-(BANK_FALL_DAYS + 1));
  const t = doc.bankTrend;
  const fell = t.length > BANK_FALL_DAYS && t.every((r, i) => !i || (t[i - 1].day === prevDay(r.day) && r.balance < t[i - 1].balance));
  return fell ? { from: t[0].balance, to: t[t.length - 1].balance } : null;
}
// Rapport de minuit (demandé par le créateur le 23 déc. 2026) : le bilan de la veille, une seule fois (bankReported), posté par
// le pont dans le salon du casino. null s'il n'y a rien à poster (déjà fait, ou aucun mouvement la veille).
function takeBankReport(now = Date.now()) {
  const doc = load();
  const yesterday = prevDay(parisDay(now));
  const b = [doc.bankDay, doc.bankPrev].find((d) => d && d.day === yesterday);
  if (!b || doc.bankReported === yesterday) return null;
  doc.bankReported = yesterday;
  const falling = bankFalls(doc, yesterday);
  save(doc);
  if (!b.in && !b.out) return null;
  const [y, m, d] = yesterday.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const heists = doc.heists.filter((h) => parisDay(h.at) === yesterday);
  const won = heists.filter((h) => h.success).length;
  const lines = [
    ...dayLines(b, 'Bilan'),
    falling ? `⚠️ **La banque baisse depuis ${BANK_FALL_DAYS} jours** : ${money(falling.from)} → ${money(falling.to)}.` : null,
    heists.length ? `🔫 Braquages de la banque : ${won} réussi${won > 1 ? 's' : ''}, ${heists.length - won} raté${heists.length - won > 1 ? 's' : ''}` : null,
    known() ? `🏦 Dans le coffre : ${money(bankOf(doc))}` : null,
  ];
  return { ...msg({ color: 0xfee75c, title: `🏦 Rapport de la banque · ${date}`, description: lines.filter(Boolean).join('\n\n'), footer: { text: 'Banque du Royaume, avec cûm slayer · /roy solde sur le bot pour le relevé du jour' } }), components: dailyRow() };
}

// La boutique pour le site : couronne, titres, titre personnalisé et joker d'un membre, avec ce qu'il a et ce qu'il porte.
function shopView(id, stats = {}) {
  const p = load().players[id] || {};
  const owned = new Set(p.titles || []);
  const item = (t) => ({ key: t.key, label: t.label, price: t.price, owned: owned.has(t.key), worn: p.title === t.key });
  const level = crownLevel(p);
  const have = { ...stats, crown: level };
  return {
    crown: { level, names: CROWNS, price: level < CROWNS.length ? crownPrice(level + 1) : null, prices: CROWNS.map((_, i) => crownPrice(i + 1)), perks: perksText(level), next: level < CROWNS.length ? perksText(level + 1) : null },
    titles: [...TITLES.map(item), ...EARNED.map((t) => ({ ...item(t), price: null, need: t.need, unit: t.unit, have: Math.min(have[t.stat] || 0, t.need) }))],
    custom: { ...item(CUSTOM_TITLE), text: p.customTitle || null },
    joker: { price: JOKER_PRICE, owned: Number(p.joker || 0) >= perks(level).jokers, count: Number(p.joker || 0), max: perks(level).jokers },
  };
}
// /roy boutique : les titres, le titre personnalisé et le joker, prix alignés, ce qu'on a et ce qu'on porte.
// stats : casses et trahisons réussis du membre (src/braquage.js), pour l'avancée des titres à débloquer.
function shopMessage(userId, stats = {}) {
  const doc = load(); const p = doc.players[userId] || {};
  const owned = new Set(p.titles || []);
  const width = fmt(CUSTOM_TITLE.price).length;
  // Prix (ou état) dans une étiquette à largeur fixe, puis l'icône : 👑 porté, ✅ à toi, 🏷️ à acheter.
  const cell = (key, price, have = owned.has(key)) => `\`${(have ? 'à toi' : fmt(price)).replace(/\s/g, ' ').padStart(width, ' ')}\` ${p.title === key ? '👑' : have ? '✅' : `${UNIT} ${coin()}`}`;
  const titles = TITLES.map((t) => `${cell(t.key, t.price)} ${t.label}`);
  const custom = owned.has(CUSTOM_TITLE.key);
  const earned = EARNED.map((t) => (owned.has(t.key) ? cell(t.key, 0) : `\`${`${Math.min(t.stat === 'crown' ? crownLevel(p) : stats[t.stat] || 0, t.need)}/${t.need}`.padStart(width, ' ')}\` 🔒`) + ` ${t.label} · ${t.need} ${t.unit}`);
  const level = crownLevel(p); const next = level + 1;
  const kings = Object.entries(doc.players).filter(([id, q]) => q.crowns && onServer.here(id)).sort((a, b) => b[1].crowns - a[1].crowns).slice(0, CROWNS_SHOWN);
  return msg({
    color: 0xfee75c, title: '🛒 Boutique cûm slayer',
    description: `${closedFor(userId) || `Ton solde : ${money(balance(userId, doc))}`}\n-# Tout l'argent de la boutique va à la banque du Royaume.${onServer.home(userId) ? '' : `\n-# ${AWAY} D'ici là, le joker et le cashback des couronnes ne servent pas.`}`,
    fields: [
      { name: '👑 Couronnes', value: [
        CROWN_KEYS.map((_, i) => crownIcon(i + 1)).join(' '),
        `Tu portes ${crownIcon(level)} **${crownName(level)}** (niveau ${level} sur ${CROWNS.length})`,
        next <= CROWNS.length ? `\`${fmt(crownPrice(next)).replace(/\s/g, ' ').padStart(width, ' ')}\` ${UNIT} ${coin()} ${crownIcon(next)} ${crownName(next)}` : 'C\'est la dernière : personne ne fait mieux.',
        `-# La marron est offerte à tous, chaque rang coûte plus que le précédent · \`/roy couronne\``,
        ...(kings.length ? kings.map(([id, q], i) => `${rank(i)} <@${id}> ${crownIcon(q.crowns)}`) : ['-# Personne n\'est encore monté.']),
      ].filter(Boolean).join('\n') },
      { name: '🌧️ Pluie de ROY', value: `\`/roy pluie\` : ${RAIN_AMOUNTS.map(fmt).join(' · ')} ${UNIT} ${coin()}\n-# Tu paies, les autres ramassent pendant 10 min. La banque garde 20 %.` },
      { name: '🏷️ Titres', value: `${titles.join('\n')}\n-# \`/roy titre\` pour acheter ou porter un titre, affiché à côté de ton nom dans \`/roy solde\` et \`/roy classement\`` },
      { name: '🔒 Titres à débloquer', value: `${earned.join('\n')}\n-# Pas à vendre : ils se gagnent avec \`/casse\` ou avec la couronne` },
      { name: '✏️ Titre personnalisé', value: `${cell(CUSTOM_TITLE.key, CUSTOM_TITLE.price)} ${custom ? `*${p.customTitle}*` : 'Ton propre texte'}\n-# ${CUSTOM_MAX} caractères · unique, personne d'autre ne peut le prendre · texte modifiable gratuitement\n-# \`/roy titre\` choix ${CUSTOM_TITLE.label}, option texte` },
      { name: '🃏 Joker de série', value: `${cell('joker', JOKER_PRICE, Number(p.joker || 0) >= perks(level).jokers)} ${p.joker ? (Number(p.joker) > 1 ? `${Number(p.joker)} prêts à servir` : 'Prêt à servir') : 'Sauve ta série une fois si tu rates un jour'}\n-# ${perks(level).jokers > 1 ? '2 au plus en réserve' : 'Un seul à la fois'} · \`/roy joker\`` },
      { name: '✨ Avantages de ta couronne', value: [perksText(level), next <= CROWNS.length ? `-# Au rang suivant : ${perksText(next)}` : null].filter(Boolean).join('\n') },
    ],
    footer: { text: `👑 porté · ✅ à toi · ${coin()} à acheter · 🔒 à débloquer` },
  });
}
// La boutique en onglets sur le même message, avec des boutons pour acheter et un menu pour les titres (demandé par le créateur le
// 29 déc. 2026). Le texte est celui de shopMessage, réparti par onglet ; les achats se confirment comme avec les commandes.
const SHOP_RE = /^shop:(tab|crown|joker|title):(?:(couronnes|titres|bonus):)?(\d{15,20})$/;
const SHOP_MODAL_RE = /^shop:perso:(\d{15,20})$/;
const SHOP_TABS = [['couronnes', 'Couronnes', '👑'], ['titres', 'Titres', '🏷️'], ['bonus', 'Bonus', '🃏']]; // noms courts : une ligne sur téléphone
function titleMenu(userId, stats, p) {
  const owned = new Set(p.titles || []);
  const option = (t, state) => ({ label: t.label, value: t.key, description: p.title === t.key ? 'Porté' : owned.has(t.key) ? 'À toi : le porter' : state, emoji: p.title === t.key ? { name: '👑' } : owned.has(t.key) ? { name: '✅' } : state.includes('/') ? { name: '🔒' } : appEmojis.button('roy', '🪙') });
  const options = [
    ...TITLES.map((t) => option(t, `${fmt(t.price)} ${UNIT}`)),
    option(CUSTOM_TITLE, `${fmt(CUSTOM_TITLE.price)} ${UNIT} · ton texte`),
    ...EARNED.map((t) => option(t, `${Math.min(t.stat === 'crown' ? crownLevel(p) : stats[t.stat] || 0, t.need)}/${t.need} ${t.unit}`)),
    { label: 'Aucun titre', value: NO_TITLE, emoji: { name: '✖️' } },
  ];
  return { type: 1, components: [{ type: 3, custom_id: `shop:title:${userId}`, placeholder: 'Acheter ou porter un titre', options }] };
}
function shopPage(userId, stats = {}, tab = 'couronnes') {
  const full = shopMessage(userId, stats).embeds[0];
  const p = load().players[userId] || {};
  const [key] = SHOP_TABS.find((t) => t[0] === tab) || SHOP_TABS[0];
  const [crowns, rain, titles, earned, custom, joker, gains] = full.fields.map((f) => `**${f.name}**\n${f.value}`);
  const button = (style, label, emoji, custom_id, extra = {}) => ({ type: 2, style, label, emoji: { name: emoji }, custom_id, ...extra });
  const body = key === 'couronnes' ? [
    v2.section(crownLevel(p) < CROWNS.length ? button(3, 'Monter', '⬆️', `shop:crown:${userId}`) : null, crowns),
    v2.text(gains),
  ] : key === 'titres' ? [v2.text(titles), v2.text(earned), v2.text(custom), v2.text(`-# ${full.footer.text}`), titleMenu(userId, stats, p)] : [
    v2.section(button(3, 'Acheter', '🃏', `shop:joker:${userId}`, { disabled: !onServer.home(userId) || Number(p.joker || 0) >= perks(crownLevel(p)).jokers }), joker),
    v2.sep(), v2.text(rain),
  ];
  return v2.message(full.color, [
    v2.text(`### ${full.title}`, full.description.replace(/^Ton solde : \*\*(.*)\*\*(.*)$/m, '# $1$2')),
    v2.row(...SHOP_TABS.map(([k, label, emoji]) => button(k === key ? 1 : 2, label, emoji, `shop:tab:${k}:${userId}`))),
    v2.sep(), ...body,
  ]);
}
const titleModal = (userId) => ({ custom_id: `shop:perso:${userId}`, title: 'Titre personnalisé', components: [{ type: 1, components: [{ type: 4, custom_id: 'texte', style: 1, required: true, min_length: 1, max_length: CUSTOM_MAX, label: `Ton titre (${CUSTOM_MAX} caractères au plus)` }] }] });
// Choisir ce titre dans le menu demande-t-il d'abord un texte ?
const needsText = (userId, key) => { const p = load().players[userId] || {}; return key === CUSTOM_TITLE.key && !((p.titles || []).includes(key) && p.customTitle); };

// Achat ou changement de titre : public, sans ping.
function titleMessage(userId, res) {
  const text = res.action === 'buy'
    ? `<@${userId}> achète le titre ${res.title.key === CUSTOM_TITLE.key ? 'personnalisé ' : ''}**${res.title.label}** pour ${money(res.title.price)}. La banque encaisse.\nNouveau solde : ${money(res.balance)}`
    : res.action === 'rename' ? `<@${userId}> change son titre personnalisé : **${res.title.label}**.`
    : res.action === 'wear' ? `<@${userId}> porte maintenant le titre **${res.title.label}**.` : `<@${userId}> ne porte plus de titre.`;
  return msg({ color: 0x57f287, title: res.action === 'buy' ? '🛒 Titre acheté' : '🏷️ Titre', description: text });
}

// Achat d'une couronne : public, sans ping.
// /roy couronne, /roy titre et /roy joker ne prélèvent rien tout de suite (demandé par le créateur le 28 déc. 2026) : ce qu'on
// achète et son prix, puis Confirmer ou Annuler, en privé (src/slash_games.js, askBuy).
const BUY_BUTTON_RE = /^buy:(ok|no):([a-f0-9]{8}):(\d{15,20})$/;
function buyAskMessage(userId, id, what, price) {
  const button = (verb, style, label) => ({ type: 2, style, label, custom_id: `buy:${verb}:${id}:${userId}` });
  return { content: `${what} pour ${money(price)} ? L'achat est définitif.`, components: [{ type: 1, components: [button('ok', 3, 'Confirmer'), button('no', 2, 'Annuler')] }] };
}
// Le prochain rang à confirmer : { level, what, price }, null au dernier.
function crownQuote(userId) {
  const level = crownsOf(userId) + 1;
  if (level > CROWNS.length) return null;
  return { level, price: crownPrice(level), what: `${crownIcon(level - 1)} → ${crownIcon(level)} Acheter la **${crownName(level).toLowerCase()}** (niveau ${level} sur ${CROWNS.length}), avec : ${perksText(level)}` };
}
// Ce que chooseTitle ferait payer : { what, price }. null s'il ne prélève rien (déjà à soi, à débloquer, texte refusé ou pris…).
function titleQuote(userId, key, text = null) {
  const doc = load(); const p = doc.players[userId] || {};
  const t = key === CUSTOM_TITLE.key ? CUSTOM_TITLE : titleByKey(key);
  if (!t || t.need || (p.titles || []).includes(t.key)) return null;
  if (t !== CUSTOM_TITLE) return { price: t.price, what: `Acheter le titre **${t.label}**` };
  const clean = text ? cleanTitleText(text) : p.customTitle;
  if (!clean || clean.length < 2 || titleTaken(doc, userId, clean)) return null;
  return { price: t.price, what: `Acheter ton titre personnalisé **${clean}**` };
}
// Achat d'une couronne : public, sans ping, avec l'ancienne qui se change en la nouvelle (emoji animé, seul dans le texte pour
// que Discord l'affiche en grand).
function crownMessage(userId, res) {
  const move = appEmojis.markup(`crown_up_${res.level}`, '');
  const text = `<@${userId}> s'offre la **${crownName(res.level).toLowerCase()}** (niveau ${res.level} sur ${CROWNS.length}) pour ${money(res.price)}. La banque encaisse.\nAvantages : ${perksText(res.level)}\nNouveau solde : ${money(res.balance)}`;
  return { ...msg({ color: 0xfee75c, title: `👑 ${crownName(res.level)}`, description: move ? text : `# ${crownIcon(res.level)}\n${text}` }), content: move };
}

// Achat du joker de série : public, sans ping.
function jokerMessage(userId, res) {
  return msg({ color: 0x57f287, title: '🃏 Joker de série acheté', description: `<@${userId}> achète un joker de série pour ${money(JOKER_PRICE)}. La banque encaisse.\nIl sauvera sa série${res.streak ? ` (${res.streak} jour${res.streak > 1 ? 's' : ''})` : ''} une fois s'il rate un jour.\nNouveau solde : ${money(res.balance)}` });
}

// Prêt accordé : public, sans ping.
function loanMessage(userId, res, now = Date.now()) {
  return msg({ color: 0x57f287, title: '🏦 Prêt de la banque', description: `<@${userId}> emprunte ${money(LOAN)} à la banque du Royaume.\nElle reprendra ${money(LOAN_DUE)} sur son prochain quotidien, disponible ${nextDaily(now)} (+${LOAN_LATE} par jour de retard).\nNouveau solde : ${money(res.balance)}` });
}

// Annonce d'un gros gain du site : { id, game, bet, net, mult }.
function bigWinMessage(w) {
  const royal = crownsOf(w.id) >= BANNER_AT; // avantage de la dernière couronne
  return { ...msg({
    color: 0xf5b400,
    title: royal ? `${crownIcon(BANNER_AT)} Gros gain royal ${crownIcon(BANNER_AT)}` : `${coin()} Gros gain ${w.where === 'web' ? 'sur le site' : 'au casino'}`,
    description: `${royal ? `# ${Array(5).fill(crownIcon(BANNER_AT)).join(' ')}\n` : ''}<@${w.id}> empoche **+${fmt(w.net)}** ${UNIT}\n${gameIcon(w.game)} ${gameName(w.game)}${w.mult ? ` · **${multText(w.mult)}**` : ''} · mise de ${fmt(w.bet)} ${UNIT}`,
  }), components: siteRow(w.game) };
}
// Jackpots dans les messages des jeux : la ligne des montants en jeu (pas pour une partie à 0), et celle du gagnant.
const jackpotLine = (bet) => { const [j] = bet > 0 ? jackpotsNow() : []; return j ? `-# 🎰 Jackpot : **${fmt(j.amount)}** ${UNIT}` : null; };
const jackpotWonLine = (won, id = null) => (won.length ? won.map((j) => `## 🎰 ${j.name} : +${fmt(j.amount)} ${UNIT}${id ? ` pour <@${id}>` : ''}`).join('\n') : null);
// Annonce d'un jackpot tombé : { id, game, bet, won }.
function jackpotNewsMessage(w) {
  return { ...msg({
    color: 0xf5b400,
    title: '🎰 Jackpot',
    description: `<@${w.id}> fait tomber le **jackpot** ${WHERE[w.game]}, avec une mise de ${fmt(w.bet)} ${UNIT}\u00a0!\n## +${fmt(sum(w.won))} ${UNIT}\n-# Le jackpot repart de 0. Montant en jeu et règles : \`/${COMMAND_NAME} jackpot\``,
  }), components: siteRow(w.game) };
}
// /roy jackpot : le montant, la règle, les derniers gagnants.
// En blocs courts et en deux onglets sur le même message (demandé par le créateur le 29 déc. 2026, le texte et la liste des
// gagnants faisaient un gros embed) : le montant et la règle ; les derniers gagnants. ownerId : qui a demandé, pour ses onglets.
const JACKPOT_RE = /^jackpot:(pot|wins):(\d{15,20})$/;
const JACKPOT_TABS = [['pot', 'Jackpot', '🎰'], ['wins', 'Gagnants', '🏆']];
const gameTag = (k) => `${gameIcon(k)} ${gameName(k)}`;
function jackpotMessage(tab = 'pot', ownerId = null) {
  const [pot] = jackpotsNow();
  const amount = pot ? `# ${fmt(pot.amount)} ${UNIT}`
    : known() ? 'La banque du Royaume est vide : pas de jackpot pour l\'instant.' : moneyWhy({ reason: 'api' });
  const last = () => jackpotWins().map((w) => `${gameIcon(w.game)} <@${w.id}> **+${fmt(w.amount)}** ${UNIT} · <t:${Math.floor(w.at / 1000)}:R>`).join('\n');
  const page = tab === 'wins' ? {
    title: '🏆 Jackpot · derniers gagnants', description: last() || 'Personne pour l\'instant.',
  } : {
    title: '🎰 Jackpot', description: pot ? `${amount}\n-# Sans maximum : il monte jusqu'à ce que quelqu'un le prenne.` : amount,
    fields: [
      // Deux lignes choisies : un emoji ne reste pas seul au bout d'une ligne, loin de son jeu.
      { name: 'Où le tenter', value: [jackpots.GAMES.slice(0, 3), jackpots.GAMES.slice(3)].map((line) => line.map(gameTag).join(' · ')).join('\n') },
      { name: 'Comment il tombe', value: [
        '🎲 À chaque partie misée, **gagnée ou perdue**',
        `📈 **1 sur ${fmt(jackpots.ODDS / 100)} pour 100 ${UNIT}** misés, plus tu mises plus tu as de chances`,
        '👤 Un par personne et par jour',
        '-# Couronne : +5 % de chances par rang · blackjack : une mise compte cinq fois moins',
      ].join('\n') },
    ],
    footer: { text: `${jackpots.RATE * 100} % de chaque mise le fait monter (${String(jackpots.RATE * jackpots.WEIGHT.blackjack * 100).replace('.', ',')} % au blackjack)` },
  };
  const tabs = ownerId && [{ type: 1, components: JACKPOT_TABS.map(([key, label, emoji]) => ({ type: 2, style: key === tab ? 1 : 2, label, emoji: { name: emoji }, custom_id: `jackpot:${key}:${ownerId}` })) }];
  return { ...msg({ color: 0xf5b400, ...page }), components: siteRow(), ruled: true, ...(tabs && { tabs }) };
}
// Bouton vers le casino du site (demandé par le créateur le 24 déc. 2026) : sous /roy solde et en fin de partie. Rien si le site
// n'est pas servi.
// Les jeux partis à L'Arène (src/arena.js) ont leur page là-bas.
const sitePage = (game) => (game && require('./arena').split() && require('./arena').SITE_GAMES.includes(game) ? 'arene' : 'casino');
const siteButtons = (game = null) => (config.siteOn() ? [{ type: 2, style: 5, label: 'Jouer sur le site', url: `${config.siteBaseUrl()}/${sitePage(game)}${game ? `?jeu=${game}` : ''}` }] : []);
const siteRow = (game = null) => { const b = siteButtons(game); return b.length ? [{ type: 1, components: b }] : []; };

// Classement casino (/roy casino, demandé par le créateur le 23 déc. 2026, et accueil du casino sur le site) : meilleurs bilans,
// plus gros gains, meilleurs multiplicateurs et plus grosses pertes, tous jeux ou un seul, membres encore sur le serveur.
// net : bilan ; best et mult : { v: valeur, k: jeu }.
function casinoBoards(game = null) {
  const keys = game && CASINO[game] ? [game] : Object.keys(CASINO);
  const rows = Object.entries(load().players).filter(([id]) => onServer.here(id)).map(([id, p]) => {
    const st = keys.map((k) => [k, (p.casino || {})[k]]).filter(([, x]) => x && x.games);
    if (!st.length) return null;
    const top = (f) => st.reduce((b, [k, x]) => (x[f] > b.v ? { v: x[f], k } : b), { v: 0, k: null });
    return { id, net: st.reduce((t, [, x]) => t + x.net, 0), best: top('best'), mult: top('mult') };
  }).filter(Boolean);
  return {
    keys,
    net: rows.filter((r) => r.net > 0).sort((a, b) => b.net - a.net),
    best: rows.filter((r) => r.best.v > 0).sort((a, b) => b.best.v - a.best.v),
    mult: rows.filter((r) => r.mult.v > 0).sort((a, b) => b.mult.v - a.mult.v),
    lost: rows.filter((r) => r.net < 0).sort((a, b) => a.net - b.net),
  };
}
function casinoBoardMessage(game = null, ownerId = null) {
  const { keys, net, best, mult, lost } = casinoBoards(game);
  const list = (arr, line) => arr.slice(0, 3).map((r, i) => `${rank(i, `${i + 1}.`)} ${line(r)}`).join('\n');
  const tag = (k) => (keys.length > 1 && k ? ` ${gameIcon(k)}` : '');
  const fields = [
    { name: topName('top_bilan', 'Meilleurs bilans'), value: list(net, (r) => `<@${r.id}> **${signedMoney(r.net)}** ${UNIT}`) },
    { name: topName('top_gain', 'Plus gros gains (une partie)'), value: list(best, (r) => `<@${r.id}> **+${fmt(r.best.v)}** ${UNIT}${tag(r.best.k)}`) },
    { name: topName('top_mult', 'Meilleurs multiplicateurs'), value: list(mult, (r) => `<@${r.id}> **${multText(r.mult.v)}**${tag(r.mult.k)}`) },
    { name: topName('top_perte', 'Plus grosses pertes'), value: list(lost, (r) => `<@${r.id}> **${signedMoney(r.net)}** ${UNIT}`) },
  ].filter((f) => f.value);
  const menu = ownerId && { type: 1, components: [{ type: 3, custom_id: `board:game:${ownerId}`, placeholder: 'Choisir un jeu', options: [{ label: 'Tous les jeux', value: 'all', default: !game }, ...Object.keys(CASINO).map((k) => ({ label: gameName(k), value: k, default: k === game, emoji: appEmojis.button(`jeu_${k}`, CASINO[k].split(' ')[0]) }))] }] };
  return { ...msg({
    color: 0xfee75c, title: `🎰 Classement casino · ${keys.length > 1 ? 'tous les jeux' : `${gameIcon(keys[0])} ${gameName(keys[0])}`}`,
    description: fields.length ? 'Parties jouées avec une mise (pas les parties à 0).' : 'Personne n\'a encore joué au casino.',
    ...(fields.length ? { fields } : {}),
    footer: { text: 'Bilan casino de /roy solde · membres encore sur le serveur' },
  }), ...(menu && { tabs: [boardTabs('casino', ownerId), menu] }), spaced: true };
}

// /roy stats (demandé par le créateur le 23 déc. 2026) : par jeu de casino, parties gagnées, gains, pertes et part des mises
// rendue, pour tout le serveur ou un membre. RETURNS : part rendue en moyenne sur la durée (0,97 dans les gains de mines, pont et
// crash ; blackjack joué parfaitement, simulé).
const RETURNS = { blackjack: 99.4, roulette: 97.3, mines: 97, pont: 97, poulet: 97, crash: 97, cascade: 97, dice: 97, slots: 96, hilo: 97, baccarat: 98.9 };
const percent = (n) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
// Un jeu à la fois, choisi dans un menu (demandé par le créateur le 29 déc. 2026, tous d'un bloc l'embed était immense) ; sans jeu,
// le total. ownerId : qui a demandé, pour son menu ; sans lui, pas de menu.
const STATS_RE = /^stats:game:(\d{15,20}):(\d{15,20}|all)$/;
function statsMessage(userId = null, who = null, game = null, ownerId = null) {
  const all = userId ? [casinoOf(userId)] : Object.values(load().players).map((p) => p.casino || {});
  const sum = (keys) => {
    const s = { games: 0, bet: 0, net: 0, seen: 0, wins: 0, won: 0, lost: 0 };
    for (const c of all) for (const k of keys) for (const f of Object.keys(s)) s[f] += (c[k] || {})[f] || 0;
    return s;
  };
  const played = Object.keys(CASINO).filter((k) => sum([k]).games);
  const s = sum(game ? [game] : Object.keys(CASINO));
  // Les parties d'avant ces compteurs n'ont que leur solde : montré à part, pour que les lignes s'additionnent avec le bilan.
  const older = s.net - (s.won - s.lost);
  const value = s.games ? [
    s.seen ? `🎯 **${Math.round((s.wins / s.seen) * 100)} %** de parties gagnées · ${plural(s.games, 'partie')}` : `🎯 ${plural(s.games, 'partie')}`,
    `💰 ${fmt(s.bet)} ${UNIT} misés`,
    s.seen ? `📈 +${fmt(s.won)} ${UNIT} gagnés\n📉 -${fmt(s.lost)} ${UNIT} perdus` : null,
    s.seen && s.seen < s.games ? `-# ${fmt(s.games - s.seen)} ${s.games - s.seen > 1 ? 'parties plus anciennes' : 'partie plus ancienne'}, sans détail : ${signedMoney(older)} ${UNIT}` : null,
    `${trend(s.net)} Bilan **${signedMoney(s.net)}** ${UNIT} · **${percent(((s.bet + s.net) / s.bet) * 100)}** des mises rendues`,
  ].filter(Boolean).join('\n') : null;
  // La part rendue sur la durée, pour le jeu affiché seulement ; poker et Chaos se jouent entre membres.
  const long = game && (RETURNS[game]
    ? `Sur la durée, ${game === 'blackjack' ? 'bien joué, il' : 'ce jeu'} rend ${percent(RETURNS[game])} des mises${game === 'baccarat' ? ' (l’égalité : 85,9 %)' : ''}${jackpots.GAMES.includes(game) ? ', jackpot en plus' : ''}.`
    : 'Ici, on joue entre membres.');
  const menu = ownerId && { type: 1, components: [{ type: 3, custom_id: `stats:game:${ownerId}:${userId || 'all'}`, placeholder: 'Choisir un jeu', options: [{ label: 'Tous les jeux', value: 'all', default: !game }, ...played.map((k) => ({ label: gameName(k), value: k, default: k === game, emoji: appEmojis.button(`jeu_${k}`, CASINO[k].split(' ')[0]) }))] }] };
  return { ...msg({
    color: 0x5865f2, title: `📊 Stats du casino${userId ? '' : ' · tout le serveur'}`,
    description: value ? long || 'Le total de tous les jeux. Choisis un jeu dans le menu pour le détail.' : 'Aucune partie de casino pour le moment.',
    ...(value ? { fields: [{ name: game ? `${gameIcon(game)} ${gameName(game)}` : '🎰 Tous les jeux', value }] } : {}),
    ...(who ? { author: { name: who.name, ...(who.avatar ? { icon_url: who.avatar } : {}) } } : {}),
    footer: { text: userId ? 'Parties à 0 non comptées' : 'Parties à 0 non comptées · un seul membre : option membre' },
  }), ...(menu && played.length && { tabs: [menu] }) };
}

// Refus d'une partie que la banque ne pourrait pas payer (blackjack, mines, pont, crash, roulette).
const bankShort = () => `🏦 La banque du Royaume ne paie pas plus de ${sharePct()} % de ce qu'elle a sur une partie : mise moins, ou joue pour le fun avec 0 (\`/roy solde\` sur le bot pour voir la banque).`;
// Ligne ajoutée à la fin d'une partie quand la banque n'a pas pu tout payer.
const cappedLine = (due, paid) => `🏦 La banque n'avait pas assez : ${money(paid, false)} versés au lieu de ${money(due, false)}.`;

// /pay (demandé par le créateur le 23 déc. 2026) : raccourci de /roy donner, mêmes options.
const PAY_NAME = 'pay';
const GIVE_OPTIONS = [
  { type: 6, name: 'membre', description: 'Qui reçoit', required: true },
  { type: 4, name: 'montant', description: `Combien de ${UNIT}`, required: true, min_value: 1 },
];
const payPayload = () => ({ name: PAY_NAME, description: `Donner des ${UNIT} à un membre`, dm_permission: false, options: GIVE_OPTIONS });
function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Tes ${UNIT} : solde, quotidien, classements, dons, boutique`,
    dm_permission: false,
    options: [
      { type: 1, name: 'solde', description: 'Voir un solde', options: [{ type: 6, name: 'membre', description: 'Par défaut, toi', required: false }] },
      { type: 1, name: 'quotidien', description: `Récupérer ta récompense du jour (${DAILY} ${UNIT}, payés par la banque)` },
      { type: 1, name: 'classement', description: 'Voir les plus riches' },
      { type: 1, name: 'banque', description: 'La banque du Royaume : solde, stats et courbe' },
      { type: 1, name: 'donner', description: `Donner des ${UNIT} à un membre`, options: GIVE_OPTIONS },
      { type: 1, name: 'casino', description: 'Classement casino : bilans, gros gains, multiplicateurs', options: [
        { type: 3, name: 'jeu', description: 'Par défaut, tous les jeux', required: false, choices: Object.entries(CASINO).map(([value, name]) => ({ name, value })) },
      ] },
      { type: 1, name: 'stats', description: 'Stats de chaque jeu de casino : victoires, gains, pertes', options: [{ type: 6, name: 'membre', description: 'Par défaut, tout le serveur', required: false }] },
      { type: 1, name: 'aide', description: 'Comment ça marche : gagner des ROY, jouer, braquer' },
      { type: 1, name: 'jackpot', description: 'Le jackpot du casino : montant, règle, derniers gagnants' },
      { type: 1, name: 'braqueurs', description: 'Classement des braqueurs : butin, braquages réussis, trahisons' },
      { type: 1, name: 'boutique', description: 'Voir les titres et le joker de série à acheter' },
      { type: 1, name: 'joker', description: `Acheter un joker de série (${fmt(JOKER_PRICE)} ${UNIT}) : sauve ta série si tu rates un jour` },
      { type: 1, name: 'couronne', description: 'Acheter la couronne suivante : quotidien, cashback, jackpot et plus' },
      { type: 1, name: 'pluie', description: 'Faire pleuvoir des ROY : les autres les ramassent', options: [{ type: 4, name: 'montant', description: 'Ce que tu paies', required: true, choices: RAIN_AMOUNTS.map((n) => ({ name: `${fmt(n)} ${UNIT}`, value: n })) }] },
      { type: 1, name: 'pret', description: `Moins de ${LOAN_UNDER} ${UNIT} ? La banque te prête ${LOAN} et reprend ${LOAN_DUE} sur ton prochain quotidien` },
      { type: 1, name: 'caution', description: `Sortir un membre de prison (${BAIL} ${UNIT} par heure restante, pour la banque)`, options: [{ type: 6, name: 'membre', description: 'Qui sort', required: true }] },
      { type: 1, name: 'titre', description: 'Acheter ou porter un titre (l\'argent va à la banque)', options: [
        { type: 3, name: 'choix', description: 'Le titre', required: true, choices: [...TITLES.map((t) => ({ name: `${t.label} (${fmt(t.price)})`, value: t.key })), { name: `${CUSTOM_TITLE.label} (${fmt(CUSTOM_TITLE.price)})`, value: CUSTOM_TITLE.key }, ...EARNED.map((t) => ({ name: `${t.label} (${t.need} ${t.unit})`, value: t.key })), { name: 'Aucun titre', value: NO_TITLE }] },
        { type: 3, name: 'texte', description: `Titre personnalisé : ton texte (${CUSTOM_MAX} caractères max)`, required: false, max_length: CUSTOM_MAX },
      ] },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, UNIT, DAILY, CHIP, EMOJI_KEYS, TALK, TALK_EVERY_MS, TALK_DAILY_CAP, fmt, money, coin,
  overview, jail, jailedUntil, JAIL_TEXT, BAIL, bail, bailMessage, EARNED, unlockTitle, noteTeamHeist, MEDALS, BOARD_KEYS, rank, plural, CASINO, recordCasino, recentGames, casinoOf, summary, nextDailyAt, nextDaily,
  coinMise, coinGain, coinPerte, netLine, SHOP_BUTTON_RE, SHOP_RE, SHOP_MODAL_RE, shopPage, BOARD_RE, boardTabs, coins, titleModal, needsText, TAB_BUTTON_RE, AWAY, INVITE, mayDaily: (id) => mayDaily(id, load().players[id]), invest, divest, grant, onCasino, onBalance, bankView, balanceExtra, history, syncGifts, curveMessage, CURVE_BUTTON_RE, BACK_BUTTON_RE, open, onVoid, useLocal, flush, refresh, fresh, balance, hasAccount, bank, maxWin, charge, hold, refund, settle, settleTable, transfer, reward, noReward, moneyWhy, closedFor,
  DUEL_FEE, atCap, shareOn, winShare, sharePct, maxStake, crownPrice, crownsOf, crowned, shopView, buyCrown, crownMessage, buyAskMessage, BUY_BUTTON_RE, crownQuote, titleQuote, crownName, perks, perksOf, perksText, refundCrowns, CROWNS, CROWN_KEYS, CROWN_UP_KEYS, RAIN_AMOUNTS, splitHold, RICH_BANK, payPot, TITLES, NO_TITLE, CUSTOM_TITLE, CUSTOM_MAX, cleanTitle: cleanTitleText, chooseTitle, STREAK_STEP, STREAK_MAX, JOKER_PRICE, buyJoker, jokerMessage, LOAN, LOAN_DUE, LOAN_LATE, LOAN_MAX_DUE, LOAN_UNDER, borrow, loanMessage, LOAN_BUTTON_RE, loanButtons, loanRow, brokeText, RETURNS, STATS_RE, statsMessage, PAY_NAME, payPayload, takeBankReport, shopMessage, titleMessage, casinoBoards, casinoBoardMessage, onBigWin, bigWinMessage, jackpotsNow, jackpotWins, onJackpot, jackpotLine, jackpotWonLine, jackpotNewsMessage, JACKPOT_RE, jackpotMessage, siteButtons, siteRow, dailyOffer, claimDaily, ladder, load, parseBet, give, talk, resetTalkForTests,
  balanceMessage, dailyMessage, giveMessage, leaderboardMessage, bankMessage, cappedLine, bankShort, commandPayload, present,
};
