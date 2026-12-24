'use strict';
// Économie du serveur : la monnaie $CUM (appelée « jetons » dans le code), un solde par membre dans data/economy.json.
// Départ à 1000, +500 par jour (jour de Paris) avec /cum quotidien (plus la série), quelques $CUM en parlant (talk), des dons
// entre membres (/cum donner) et une boutique de titres. Aucune commande ne crée ni ne retire de $CUM (demandé par le créateur le 23 déc. 2026).
// Les mises en cours (blackjack…) sont débitées tout de suite et notées dans `pending` : si le pont redémarre en pleine
// partie, elles sont remboursées au démarrage. La banque cûm slayer (`bank`) encaisse les mises perdues au casino et paie les
// gains (settle) ; elle prête aussi à qui est à sec (borrow). Pas de Discord ici : slash_games.js applique les messages.
const path = require('path');
const dataIo = require('./data_io');
const config = require('./config');
const appEmojis = require('./app_emojis');
const onServer = require('./on_server');
const { msUntilNextParisMidnight } = require('./paris_time');

const COMMAND_NAME = 'cum';
// La monnaie s'écrit avec une goutte blanche à la place du « $ » (demandé par le créateur le 23 déc. 2026) : emoji
// d'application `goutte` (assets/cards/goutte.png) dans les messages, 💧 en texte brut (descriptions des commandes, pieds de
// page, boutons, fenêtres), où Discord n'affiche pas les emojis d'application.
const UNIT = '💧CUM';
const unit = () => `${appEmojis.markup('goutte', '💧')}CUM`;
const START = 1000;
const DAILY = 500;
const TOP = 10;
const CHIP = '🪙';
// La pièce d'or à la tête du bot et la goutte de la monnaie (assets/cards, publiées avec scripts/duel_emojis.js) ; repli 🪙.
const EMOJI_KEYS = ['cum', 'goutte'];
const coin = () => appEmojis.markup('cum', CHIP);
// Gains en parlant : TALK $CUM par message, au plus un gain par minute et TALK_DAILY_CAP par jour (jour de Paris).
const TALK = 10;
const TALK_EVERY_MS = 60_000;
const TALK_DAILY_CAP = 200;

function file() { return process.env.ECONOMY_FILE || path.join(config.DATA_DIR, 'economy.json'); }
function load() {
  const doc = dataIo.readJson(file(), null);
  const players = doc && typeof doc.players === 'object' && doc.players ? doc.players : {};
  return {
    players,
    pending: doc && typeof doc.pending === 'object' && doc.pending ? doc.pending : {},
    // Banque cûm slayer : au premier passage, elle démarre avec ce que le casino avait déjà fait perdre aux joueurs (bilans).
    bank: doc && Number.isInteger(doc.bank) ? doc.bank : Math.max(0, -Object.values(players).reduce((s, p) => s + Object.values(p.casino || {}).reduce((t, c) => t + (c.net || 0), 0), 0)),
    bankDay: doc && doc.bankDay && typeof doc.bankDay === 'object' ? doc.bankDay : null,
    heists: doc && Array.isArray(doc.heists) ? doc.heists : [],
    bankPrev: doc && doc.bankPrev && typeof doc.bankPrev === 'object' ? doc.bankPrev : null,
    bankReported: doc && typeof doc.bankReported === 'string' ? doc.bankReported : null,
    recent: doc && Array.isArray(doc.recent) ? doc.recent : [],
  };
}
function save(doc) { dataIo.writeJsonAtomic(file(), doc, { space: 1 }); }
const parisDay = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const player = (doc, id) => doc.players[id] || (doc.players[id] = { balance: START, daily: null });
// Prochaine récompense du jour (minuit, heure de Paris), et au format Discord « dans 5 heures ».
const nextDailyAt = (now = Date.now()) => now + msUntilNextParisMidnight(now);
const nextDaily = (now = Date.now()) => `<t:${Math.floor(nextDailyAt(now) / 1000)}:R>`;

function balance(id) { return (load().players[id] || { balance: START }).balance; }
// Prison (casse raté, src/casse.js, demandé par le créateur le 23 déc. 2026) : jusqu'à `until`, ni casino (sauf mise de 0), ni
// braquage, ni casse. Fin de la peine en ms, ou null.
function jail(id, until) { const doc = load(); player(doc, id).jail = until; save(doc); }
const jailOf = (p, now) => (p && p.jail > now ? p.jail : null);
const jailedUntil = (id, now = Date.now()) => jailOf(load().players[id], now);
const JAIL_TEXT = '🚔 Tu es en prison après un casse raté : pas de casino, sauf pour le fun avec une mise de 0. `/cum solde` pour ta date de sortie, ou demande à un pote de payer ta caution (`/cum caution`).';
// Caution (demandée par le créateur le 23 déc. 2026) : un autre membre, libre, paie la banque et le prisonnier sort tout de suite.
const BAIL = 150; // par heure de prison restante, entamée comprise
const bailFor = (until, now) => Math.ceil((until - now) / 3_600_000) * BAIL;
function bail(payerId, id, now = Date.now()) {
  if (payerId === id) return { ok: false, reason: 'self' };
  const doc = load(); const p = player(doc, payerId); const q = player(doc, id);
  if (!jailOf(q, now)) return { ok: false, reason: 'free' };
  if (jailOf(p, now)) return { ok: false, reason: 'jail' };
  const price = bailFor(q.jail, now);
  if (p.balance < price) return { ok: false, reason: 'funds', price, balance: p.balance };
  p.balance -= price; doc.bank += price; bankMove(doc, null, price, now); delete q.jail; save(doc);
  return { ok: true, price, balance: p.balance };
}
function bailMessage(payerId, id, res) {
  return {
    ...msg({ color: 0x57f287, title: '🔓 Caution payée', description: `<@${payerId}> sort <@${id}> de prison pour ${money(res.price)}. La banque encaisse.\nNouveau solde : ${money(res.balance)}` }),
    content: `<@${id}>`, allowed_mentions: { parse: [], users: [id] },
  };
}
// Un membre en bref (jeux par la conversation) : solde, récompense du jour disponible, gains en parlant aujourd'hui.
function summary(id, now = Date.now()) {
  const p = load().players[id] || { balance: START, daily: null };
  const today = parisDay(now);
  const t = titleOf(p);
  return { balance: p.balance, daily_available: p.daily !== today, talk_today: p.talkDay === today ? p.talk || 0 : 0, streak: streakOf(p, now), ...(t ? { title: t.label } : {}), ...(p.loan ? { loan: loanDue(p, today) } : {}), ...(jailOf(p, now) ? { jail: p.jail } : {}) };
}

// Débit : refusé si le solde ne couvre pas le montant.
function debit(id, amount) {
  const doc = load(); const p = player(doc, id);
  if (!Number.isInteger(amount) || amount <= 0 || p.balance < amount) return { ok: false, balance: p.balance };
  p.balance -= amount; save(doc);
  return { ok: true, balance: p.balance };
}
function credit(id, amount) {
  const doc = load(); const p = player(doc, id);
  p.balance += Math.max(0, Math.floor(amount)); save(doc);
  return p.balance;
}

// Mise en jeu : débit + note « en cours ». release() une fois la partie réglée (le paiement se fait avec credit()).
function hold(id, gameId, amount) {
  const doc = load(); const p = player(doc, id);
  if (amount === 0) return { ok: true, balance: p.balance }; // partie à 0 $CUM : rien à bloquer
  if (!Number.isInteger(amount) || amount <= 0 || p.balance < amount) return { ok: false, balance: p.balance };
  p.balance -= amount;
  doc.pending[gameId] = { id, amount };
  save(doc);
  return { ok: true, balance: p.balance };
}
function addToHold(id, gameId, amount) {
  const doc = load(); const p = player(doc, id);
  if (amount === 0) return { ok: true, balance: p.balance };
  if (!doc.pending[gameId] || p.balance < amount) return { ok: false, balance: p.balance };
  p.balance -= amount; doc.pending[gameId].amount += amount; save(doc);
  return { ok: true, balance: p.balance };
}
function release(gameId) {
  const doc = load();
  if (doc.pending[gameId]) { delete doc.pending[gameId]; save(doc); }
}
// Relevé du jour de la banque (demandé par le créateur le 23 déc. 2026) : encaissé et payé (casino, braquages, boutique,
// commissions, prêts), bilan de chaque membre face à elle (casino et braquages seulement : id null pour la boutique, les
// commissions et les prêts), remis à zéro chaque jour de Paris. delta > 0 : la banque encaisse.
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

// Règle une partie de casino (blackjack, mines, pont, crash ; demandé par le créateur le 23 déc. 2026) : la mise bloquée part
// à la banque cûm slayer, qui verse ce qui est dû au joueur (mise comprise), au plus ce qu'elle a. Une mise déjà réglée
// (encaissement de justesse au crash) n'est pas comptée deux fois. capped : la banque n'avait pas tout.
function settle(id, gameId, due) {
  const doc = load();
  const held = doc.pending[gameId] ? doc.pending[gameId].amount : 0;
  due = Math.max(0, Math.floor(due));
  if (!held && !due) return { payout: 0, balance: balance(id), capped: false };
  const p = player(doc, id);
  delete doc.pending[gameId];
  const payout = Math.min(due, doc.bank + held);
  doc.bank += held - payout; p.balance += payout;
  bankMove(doc, id, held - payout);
  save(doc);
  return { payout, balance: p.balance, capped: payout < due };
}
// Fin d'une main de poker (src/poker.js) : le tapis bloqué de chacun prend sa nouvelle valeur, la commission va à la banque.
function settleTable(stacks, fee, now = Date.now()) {
  const doc = load();
  for (const { key, id, amount } of stacks) if (amount > 0) doc.pending[key] = { id, amount }; else delete doc.pending[key];
  doc.bank += fee; bankMove(doc, null, fee, now); save(doc);
}
const bank = () => load().bank;
// Casse de la banque (src/casse.js), parmi les 5 derniers : par qui, à combien, butin ou mises perdues. L'argent est déjà passé
// par settle().
const HEISTS_KEPT = 5;
function noteTeamHeist(id, team, success, amount, now = Date.now()) {
  const doc = load();
  doc.heists = [{ id, team, success, amount, at: now }, ...doc.heists].slice(0, HEISTS_KEPT);
  save(doc);
}

// Mise de duel gagnée (src/duel_stakes.js) : le gagnant empoche le pot moins la commission de la banque (DUEL_FEE, demandée
// par le créateur le 23 déc. 2026). Les mises bloquées sont libérées à part (release). Renvoie { paid, fee }.
const DUEL_FEE = 0.05;
function payPot(id, pot, now = Date.now()) {
  const doc = load(); const p = player(doc, id);
  const fee = Math.floor(pot * DUEL_FEE);
  p.balance += pot - fee; doc.bank += fee; bankMove(doc, null, fee, now); save(doc);
  return { paid: pot - fee, fee };
}

// Boutique de titres (demandée par le créateur le 23 déc. 2026) : un titre acheté s'affiche à côté du nom dans /cum solde et
// /cum classement ; l'argent va à la banque. Un titre acheté reste à soi, on porte celui qu'on veut (ou aucun).
// Prix revus le 23 déc. 2026 (demandé par le créateur) : tout s'atteint, mais avec le temps. En gagnant ~950 par jour (quotidien
// avec série et messages), Légende du Royaume prend ~3 mois et demi, le titre personnalisé (le plus cher) ~5 mois.
const TITLES = [
  { key: 'fauche', label: 'Fauché professionnel', price: 1000 },
  { key: 'pigeon', label: 'Pigeon du casino', price: 2500 },
  { key: 'flambeur', label: 'Flambeur', price: 5000 },
  { key: 'ruine', label: 'Ruiné notoire', price: 10_000 },
  { key: 'baron', label: 'Baron du cum', price: 20_000 },
  { key: 'roi', label: 'Roi du casino', price: 35_000 },
  { key: 'magnat', label: 'Magnat de la goutte', price: 60_000 },
  { key: 'legende', label: 'Légende du Royaume', price: 100_000 },
];
// Titres à débloquer, jamais vendus (demandés par le créateur le 23 déc. 2026) : accordés par src/casse.js, d'après les
// statistiques de src/braquage.js (stat, need).
const EARNED = [
  { key: 'perceur', label: 'Perceur de coffres', stat: 'heists', need: 5, unit: 'casses réussis' },
  { key: 'judas', label: 'Judas', stat: 'betrayals', need: 3, unit: 'trahisons réussies' },
];
const NO_TITLE = 'aucun';
// Titre personnalisé (demandé par le créateur le 23 déc. 2026) : le plus cher, acheté une fois, son texte se change ensuite
// gratuitement. Texte nettoyé : pas de mention, de lien, d'invitation ni de mise en forme, CUSTOM_MAX caractères au plus.
// Unique : un texte déjà pris par un autre membre (même parti du serveur) ou celui d'un titre de la boutique est refusé,
// sans tenir compte des majuscules, des accents, des espaces ni de la ponctuation.
const CUSTOM_TITLE = { key: 'perso', label: 'Titre personnalisé', price: 150_000 };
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
  if (key === NO_TITLE) { const had = titleOf(p); delete p.title; save(doc); return { ok: true, action: 'none', had }; }
  if (key === CUSTOM_TITLE.key) {
    const owned = (p.titles || []).includes(key);
    const clean = text == null || text === '' ? null : cleanTitleText(text);
    if (clean !== null && clean.length < 2) return { ok: false, reason: 'text' };
    if (!clean && !p.customTitle) return { ok: false, reason: 'needtext' };
    if (clean && titleTaken(doc, id, clean)) return { ok: false, reason: 'taken', text: clean };
    if (!owned && p.balance < CUSTOM_TITLE.price) return { ok: false, reason: 'funds', balance: p.balance, title: CUSTOM_TITLE };
    if (!owned) { p.balance -= CUSTOM_TITLE.price; doc.bank += CUSTOM_TITLE.price; bankMove(doc, null, CUSTOM_TITLE.price, now); p.titles = [...(p.titles || []), key]; }
    const renamed = owned && clean && clean !== p.customTitle;
    if (clean) p.customTitle = clean;
    p.title = key; save(doc);
    return { ok: true, action: !owned ? 'buy' : renamed ? 'rename' : 'wear', title: titleOf(p), balance: p.balance };
  }
  const t = titleByKey(key);
  if (!t) return { ok: false, reason: 'unknown' };
  const owned = (p.titles || []).includes(key);
  if (!owned && t.need) return { ok: false, reason: 'locked', title: t };
  if (!owned && p.balance < t.price) return { ok: false, reason: 'funds', balance: p.balance, title: t };
  if (!owned) { p.balance -= t.price; doc.bank += t.price; bankMove(doc, null, t.price, now); p.titles = [...(p.titles || []), key]; }
  p.title = key; save(doc);
  return { ok: true, action: owned ? 'wear' : 'buy', title: t, balance: p.balance };
}
const titleOf = (p) => (p && p.title === CUSTOM_TITLE.key && p.customTitle ? { ...CUSTOM_TITLE, label: p.customTitle } : (p && titleByKey(p.title)) || null);
const titleTag = (p) => { const t = titleOf(p); return t ? ` · *${t.label}*` : ''; };
function setBankForTests(n) { const doc = load(); doc.bank = n; save(doc); }

// Au démarrage : les parties en mémoire ont disparu, on rend les mises.
function refundPending() {
  const doc = load(); const ids = Object.keys(doc.pending);
  for (const gid of ids) { const h = doc.pending[gid]; player(doc, h.id).balance += h.amount; }
  doc.pending = {};
  if (ids.length) save(doc);
  return ids.length;
}

// Mise saisie dans une fenêtre « Autre mise » (blackjack, mines, crash) : « 1 000 », « 500 jetons », « 2k », « 1,5k », ou
// « max » / « tout » / « tapis » (tout le solde, plafonné à max) → nombre entier, sinon null.
function parseBet(text, balance, max) {
  const t = String(text || '').toLowerCase().replace(/jetons?/, '').replace(/[\s\u00a0\u202f]/g, '');
  if (/^(max|tout|tapis|all-?in)$/.test(t)) return Math.min(balance, max);
  const k = /^(\d{1,6}(?:[.,]\d{1,3})?)k$/.exec(t);
  if (k) return Math.round(Number(k[1].replace(',', '.')) * 1000);
  const digits = t.replace(/[.,]/g, '');
  return /^\d{1,9}$/.test(digits) ? Number(digits) : null;
}

// Transfert entre deux membres (braquage) : au plus le solde de celui qui paie. Renvoie le montant déplacé.
function transfer(from, to, amount) {
  const doc = load(); const a = player(doc, from); const b = player(doc, to);
  const moved = Math.max(0, Math.min(Math.floor(amount), a.balance));
  a.balance -= moved; b.balance += moved; save(doc);
  return moved;
}

// Don d'un membre à un autre (/cum donner) : montant entier, au plus son solde, jamais à soi-même.
function give(from, to, amount) {
  if (from === to) return { ok: false, reason: 'self' };
  if (!Number.isInteger(amount) || amount < 1) return { ok: false, reason: 'amount' };
  const have = balance(from);
  if (have < amount) return { ok: false, reason: 'funds', balance: have };
  transfer(from, to, amount);
  return { ok: true, amount, from: balance(from), to: balance(to) };
}

// Un message d'un membre sur le serveur : TALK $CUM, une fois par minute, plafonné par jour. Le délai d'une minute vit en
// mémoire (aucune lecture du fichier entre deux gains) ; le plafond du jour est dans le fichier.
const talkAt = new Map();
function talk(id, now = Date.now()) {
  if (now - (talkAt.get(id) || 0) < TALK_EVERY_MS) return 0;
  talkAt.set(id, now);
  if (talkAt.size > 5000) for (const [k, t] of talkAt) if (now - t >= TALK_EVERY_MS) talkAt.delete(k);
  const doc = load(); const p = player(doc, id); const today = parisDay(now);
  if (p.talkDay !== today) { p.talkDay = today; p.talk = 0; }
  const amount = Math.min(TALK, TALK_DAILY_CAP - p.talk);
  if (amount <= 0) return 0;
  p.talk += amount; p.balance += amount; save(doc);
  return amount;
}
function resetTalkForTests() { talkAt.clear(); }

// Bilan des jeux de casino par membre (demandé par le créateur le 22 déc. 2026), dans le même fichier que les soldes :
// parties, total misé, gain net, plus gros gain d'une partie, meilleur multiplicateur encaissé (mines, pont, crash, roulette).
// seen, wins, won, lost (demandés par le créateur le 23 déc. 2026, /cum stats) : parties dont l'issue est comptée, gagnées, total
// des gains et des pertes ; seen peut être sous games pour les parties d'avant ces compteurs.
// Poker : une ligne par main, ce qu'on a mis dans le pot et ce qu'on en a tiré.
const CASINO = { blackjack: '♠️ Blackjack', mines: '💣 Mines', pont: '🌉 Pont de verre', crash: '🚀 Crash', roulette: '🎡 Roulette', poker: '🃏 Poker' };
const RECENT_MAX = 40;
const MULT_GAMES = new Set(['mines', 'pont', 'crash', 'roulette']);
// Dans les messages, l'as de pique des cartes du bot (fond blanc) : le ♠️ de Discord, presque noir, ne se voit pas en thème sombre.
const gameIcon = (k) => (k === 'blackjack' ? appEmojis.markup('c_a_s', '♠️') : CASINO[k].split(' ')[0]);
const gameName = (k) => CASINO[k].slice(CASINO[k].indexOf(' ') + 1);
// web : partie jouée sur le site, dont un gros gain est annoncé sur Discord (onBigWin).
function recordCasino(id, game, bet, payout, mult = null, web = false) {
  if (!CASINO[game] || !(bet > 0)) return;
  const doc = load(); const p = player(doc, id);
  const casino = p.casino || (p.casino = {});
  const s = casino[game] || (casino[game] = { games: 0, bet: 0, net: 0, best: 0, mult: 0 });
  const net = payout - bet;
  s.games += 1; s.bet += bet; s.net += net;
  s.seen = (s.seen || 0) + 1; s.wins = (s.wins || 0) + (net > 0 ? 1 : 0);
  s.won = (s.won || 0) + Math.max(0, net); s.lost = (s.lost || 0) + Math.max(0, -net);
  if (net > s.best) s.best = net;
  if (MULT_GAMES.has(game) && payout > 0 && mult > s.mult) s.mult = mult;
  doc.recent = [{ id, game, bet, payout, at: Date.now() }, ...doc.recent].slice(0, RECENT_MAX);
  save(doc);
  if (web) announceWin({ id, game, bet, net, mult: MULT_GAMES.has(game) ? mult : null });
}
// Dernières parties du casino, la plus récente d'abord (accueil et pages de jeu du site, demandé par le créateur le 24 déc. 2026).
const recentGames = () => load().recent.filter((r) => onServer.here(r.id));
// Gros gains du site (demandé par le créateur le 24 déc. 2026) : invisibles sur Discord, ils y sont annoncés sans ping dans le
// salon du casino (src/bridge.js). À partir de BIG_WIN de gain, ou de ×BIG_MULT avec une vraie mise (BIG_BET). Par membre, un
// message toutes les 10 min au plus, sauf gain encore plus gros.
const BIG_WIN = 5_000;
const BIG_MULT = 10;
const BIG_BET = 100;
const BIG_EVERY_MS = 10 * 60_000;
let bigWin = null;
const onBigWin = (fn) => { bigWin = fn; };
const bigWins = new Map(); // membre -> { at, net } de sa dernière annonce
function announceWin(w, now = Date.now()) {
  if (!bigWin || !(w.net >= BIG_WIN || (w.net > 0 && w.mult >= BIG_MULT && w.bet >= BIG_BET))) return;
  const last = bigWins.get(w.id);
  if (last && now - last.at < BIG_EVERY_MS && w.net <= last.net) return;
  bigWins.set(w.id, { at: now, net: w.net });
  bigWin(w);
}
const casinoOf = (id) => (load().players[id] || {}).casino || {};
const multText = (m) => `×${String(m).replace('.', ',')}`;
// /cum solde, compact : peu de lignes, colonnes alignées (chiffres dans une étiquette à largeur fixe, comme la boutique).
const trend = (n) => (n > 0 ? '📈' : n < 0 ? '📉' : '➖');
const plural = (n, word) => `${fmt(n)} ${word}${n > 1 ? 's' : ''}`;
const RULE = '━'.repeat(16); // séparateur : sous le total du casino, avant les commandes
// Nom court : une ligne trop longue passe à la ligne sur téléphone.
const cardName = (k) => `${gameIcon(k)} ${k === 'pont' ? 'Pont' : gameName(k)}`;
// Casino : le total, un séparateur, puis une ligne par jeu joué (bilan aligné à droite) ; null si aucune partie.
function casinoField(id) {
  const casino = casinoOf(id);
  const keys = Object.keys(CASINO).filter((k) => casino[k]);
  if (!keys.length) return null;
  const games = keys.reduce((t, k) => t + casino[k].games, 0);
  const net = keys.reduce((t, k) => t + casino[k].net, 0);
  const cells = keys.map((k) => signedMoney(casino[k].net).replace(/\s/g, ' '));
  const width = Math.max(...cells.map((c) => c.length));
  const lines = keys.map((k, i) => `\`${cells[i].padStart(width, ' ')}\` ${cardName(k)} · ${plural(casino[k].games, 'partie')}${casino[k].mult ? ` · ${multText(casino[k].mult)}` : ''}`);
  return { name: '🎰 Casino', value: `${trend(net)} Bilan **${signedMoney(net)}** ${unit()} · ${plural(games, 'partie')}\n${RULE}\n${lines.join('\n')}` };
}

// Série (demandée par le créateur le 23 déc. 2026) : chaque jour de suite ajoute STREAK_STEP au quotidien, jusqu'à STREAK_MAX
// en plus ; un jour sans /cum quotidien et la série repart à 1. Joker de série (/cum joker, demandé par le créateur le 23 déc.
// 2026) : JOKER_PRICE, un seul à la fois, il sauve la série une fois quand on a raté un seul jour ; l'argent va à la banque.
const STREAK_STEP = 50;
const STREAK_MAX = 250;
const JOKER_PRICE = 1500;
const prevDay = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10); };
const streakBonus = (streak) => Math.min(STREAK_MAX, STREAK_STEP * Math.max(0, streak - 1));
// Le joker sauve la série : dernier quotidien avant-hier (un seul jour raté).
const jokerSaves = (p, today) => Boolean(p.joker && p.daily && p.daily === prevDay(prevDay(today)));
// Série en cours (récompense prise aujourd'hui ou hier, ou avant-hier avec un joker), sinon 0.
const streakOf = (p, now = Date.now()) => {
  const today = parisDay(now);
  return p && (p.daily === today || p.daily === prevDay(today) || jokerSaves(p, today)) ? p.streak || 1 : 0;
};
function claimDaily(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id); const today = parisDay(now);
  if (p.daily === today) return { ok: false, balance: p.balance, streak: p.streak || 1 };
  const joker = jokerSaves(p, today);
  const repaid = loanDue(p, today); // avant de changer p.daily : le retard se compte depuis le dernier quotidien
  const late = repaid - (p.loan || 0);
  p.streak = p.daily === prevDay(today) || joker ? (p.streak || 1) + 1 : 1;
  if (joker) delete p.joker;
  const bonus = streakBonus(p.streak);
  // Prêt en cours : la banque reprend son dû sur cette récompense, toujours plus grosse que lui.
  delete p.loan;
  doc.bank += repaid; bankMove(doc, null, repaid, now);
  p.daily = today; p.balance += DAILY + bonus - repaid; save(doc);
  return { ok: true, amount: DAILY + bonus, bonus, streak: p.streak, balance: p.balance, joker, repaid, late };
}

// Prêt de la banque (/cum pret, demandé par le créateur le 23 déc. 2026) : pour qui est à sec (moins de LOAN_UNDER) et a déjà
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
function loanRefusal(p, now) {
  if (p.loan) return 'owed';
  if (p.balance >= LOAN_UNDER) return 'rich';
  return p.daily === parisDay(now) ? null : 'daily';
}
function borrow(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id);
  const reason = loanRefusal(p, now) || (doc.bank < LOAN ? 'bank' : null);
  if (reason) return { ok: false, reason, balance: p.balance };
  doc.bank -= LOAN; p.balance += LOAN; p.loan = LOAN_DUE; bankMove(doc, null, -LOAN, now); save(doc);
  return { ok: true, balance: p.balance };
}
// Bouton « Emprunter » (demandé par le créateur le 23 déc. 2026), seulement quand la banque peut prêter à ce membre : sous son
// solde, à la fin d'une partie qui le laisse à sec et sous un refus de mise. where = 'solde' ou 'jeu' : le message du membre
// `id` est mis à jour au clic ; sans where, réponse à part. Il sert à qui clique, comme « Prendre mon quotidien ».
const LOAN_BUTTON_RE = /^cum:pret(?::(solde|jeu):(\d+))?$/;
function loanButtons(id, where = null, now = Date.now()) {
  const doc = load(); const p = doc.players[id];
  if (!p || loanRefusal(p, now) || doc.bank < LOAN) return [];
  return [{ type: 2, style: 3, label: `Emprunter ${LOAN}`, emoji: { name: '🏦' }, custom_id: `cum:pret${where ? `:${where}:${id}` : ''}` }];
}
const loanRow = (id, where = null, now = Date.now()) => { const b = loanButtons(id, where, now); return b.length ? [{ type: 1, components: b }] : []; };
// Fin d'une partie à sec (moins de LOAN_UNDER) : le quotidien s'il est prêt, sinon le prêt, sinon l'heure du prochain quotidien.
function brokeText(id, now = Date.now()) {
  const p = load().players[id];
  if (!p || p.balance >= LOAN_UNDER) return '';
  const help = p.daily !== parisDay(now) ? `\`/cum quotidien\` t'en donne ${DAILY}`
    : loanButtons(id, null, now).length ? `La banque te prête ${LOAN} (\`/cum pret\`), ${LOAN_DUE} repris sur ton prochain quotidien`
      : `Prochain quotidien ${nextDaily(now)}`;
  return `💸 À sec ? ${help}, ou rejoue avec une mise de 0.`;
}
function buyJoker(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id);
  if (p.joker) return { ok: false, reason: 'owned', balance: p.balance };
  if (p.balance < JOKER_PRICE) return { ok: false, reason: 'funds', balance: p.balance };
  p.balance -= JOKER_PRICE; doc.bank += JOKER_PRICE; bankMove(doc, null, JOKER_PRICE, now); p.joker = true; save(doc);
  return { ok: true, balance: p.balance, streak: streakOf(p, now) };
}

// Classement : seulement les membres encore sur le serveur (src/on_server.js).
function ladder(doc = load()) {
  return Object.entries(doc.players).filter(([id]) => onServer.here(id)).map(([id, p]) => ({ id, balance: p.balance })).sort((a, b) => b.balance - a.balance || a.id.localeCompare(b.id));
}

const NO_PING = { parse: [] };
const msg = (embed) => ({ content: '', embeds: [embed], components: [], allowed_mentions: NO_PING });
const fmt = (n) => Number(n).toLocaleString('fr-FR');
// « **1 250** 💧CUM » (gras) ou « 1 250 💧CUM », avec l'emoji de la goutte s'il est publié.
const money = (n, bold = true) => (bold ? `**${fmt(n)}** ${unit()}` : `${fmt(n)} ${unit()}`);
const MEDALS = ['🥇', '🥈', '🥉'];
const GAMES = ['/blackjack', '/mines', '/pont', '/crash'];
const CHALLENGES = ['/duel', '/braquage', '/casse', '/poker'];
// Bouton « Prendre mon quotidien » (demandé par le créateur le 23 déc. 2026) : sous /cum solde quand la récompense est prête, et
// sous le rapport de minuit. Il sert à qui clique ; ownerId = le membre du solde affiché, dont le message est mis à jour.
const BUTTON_RE = /^cum:quotidien(?::(\d+))?$/;
const dailyRow = (ownerId = null) => [{ type: 1, components: [{ type: 2, style: 3, label: 'Prendre mon quotidien', emoji: { name: '🎁' }, custom_id: `cum:quotidien${ownerId ? `:${ownerId}` : ''}` }] }];
const PARTY = ['/roulette', '/reflexe', '/qui-a-dit']; // lignes courtes : une commande coupée en fin de ligne sur téléphone, c'est illisible

// who = { name, avatar } : nom et avatar en petite icône en haut (une vignette, sur PC, rétrécirait toute la grille).
// claimed = quotidien (claimDaily) ou prêt ({ loan: true }) pris à l'instant avec le bouton, rappelé sous le solde.
// Le solde en gros, puis entre deux séparateurs une ligne pleine par info (lisible sur téléphone), le casino, les commandes.
function balanceMessage(userId, who = null, now = Date.now(), claimed = null) {
  const p = load().players[userId] || { balance: START, daily: null };
  const streak = streakOf(p, now);
  const talked = p.talkDay === parisDay(now) ? p.talk || 0 : 0;
  const code = (cmds) => cmds.map((c) => `\`${c}\``).join(' ');
  const t = titleOf(p);
  const casino = casinoField(userId);
  const available = p.daily !== parisDay(now);
  const lines = [
    who ? null : `<@${userId}>`,
    t ? `*${t.label}*` : null,
    `## ${coin()} ${fmt(p.balance)} ${unit()}`,
    claimed && claimed.loan ? `-# 🏦 +${fmt(LOAN)} prêtés par la banque` : claimed ? `-# 🎁 +${fmt(claimed.amount)} de quotidien${claimed.joker ? ' · 🃏 joker utilisé' : ''}${claimed.repaid ? ` · 🏦 -${fmt(claimed.repaid)} de prêt` : ''}` : null,
    RULE,
    jailOf(p, now) ? `🚔 **Prison** · sortie <t:${Math.ceil(p.jail / 1000)}:R> · caution ${fmt(bailFor(p.jail, now))}` : null,
    `🎁 **Quotidien** · ${available ? 'prêt, `/cum quotidien`' : `prochain ${nextDaily(now)}`}`,
    `🔥 **Série** · ${streak ? `${plural(streak, 'jour')} · prochain +${fmt(streakBonus(streak + 1))}` : 'aucune'}`,
    p.joker ? '🃏 **Joker** · prêt, il sauve ta série une fois' : null,
    p.loan ? `🏦 **Prêt** · ${fmt(loanDue(p, parisDay(now)))} repris au quotidien` : !loanRefusal(p, now) ? `🏦 **Prêt** · ${fmt(LOAN)} possibles, \`/cum pret\`` : null,
    `💬 **En parlant** · ${fmt(talked)} / ${fmt(TALK_DAILY_CAP)} aujourd'hui`,
    casino ? RULE : null, // sans casino, le séparateur des commandes suffit
  ];
  const m = msg({
    color: 0xf5b400,
    description: lines.filter(Boolean).join('\n'),
    fields: [
      casino,
      // Les commandes sous un séparateur (dans le nom du champ : pas de ligne vide au-dessus).
      { name: RULE, value: [`🎲 ${code(GAMES)}`, `⚔️ ${code(CHALLENGES)}`, `🎉 ${code(PARTY)}`, `🏆 ${code(['/cum classement', '/cum casino'])}`, `🛒 ${code(['/cum boutique', '/cum stats', `/${PAY_NAME}`])}`].join('\n') },
    ].filter(Boolean),
    ...(who ? { author: { name: who.name, ...(who.avatar ? { icon_url: who.avatar } : {}) } } : { title: `${coin()} Solde` }),
    footer: { text: `Quotidien : ${DAILY} + jusqu'à ${STREAK_MAX} de série, remis à minuit (Paris)` },
  });
  const main = available ? dailyRow(userId)[0].components : loanButtons(userId, 'solde', now);
  const buttons = [...main, ...siteButtons()];
  return { ...m, components: buttons.length ? [{ type: 1, components: buttons }] : [] };
}
// userId : nommé dans le message (sans ping) quand le quotidien est pris avec un bouton, où Discord n'affiche pas qui a cliqué.
function dailyMessage(res, now = Date.now(), userId = null) {
  return res.ok
    ? msg({ color: 0x57f287, title: `${coin()} Récompense du jour`, description: `${userId ? `<@${userId}> · ` : ''}**+${fmt(res.amount)}** ${unit()}${res.bonus ? ` (dont +${fmt(res.bonus)} de série)` : ''}${res.joker ? '\n🃏 Joker utilisé : ta série continue malgré le jour raté.' : ''}${res.repaid ? `\n🏦 Prêt remboursé : **-${fmt(res.repaid)}** pour la banque${res.late ? ` (dont ${fmt(res.late)} de retard)` : ''}.` : ''}\nNouveau solde : ${money(res.balance)}\n\n🔥 Série de ${res.streak} jour${res.streak > 1 ? 's' : ''}${res.bonus < STREAK_MAX ? ` · demain +${fmt(streakBonus(res.streak + 1))}` : ' · bonus maximum'}\nProchaine récompense ${nextDaily(now)}` })
    : msg({ color: 0x4f545c, title: `${coin()} Déjà récupéré`, description: `Tu as déjà pris ta récompense aujourd'hui.\nSolde : ${money(res.balance)}\nProchaine récompense ${nextDaily(now)} (minuit, heure de Paris), à demain.` });
}
// Don public : seul celui qui reçoit est notifié.
function giveMessage(fromId, toId, res) {
  return {
    content: `<@${toId}>`,
    embeds: [{
      color: 0x57f287,
      title: `${coin()} Don`,
      description: `<@${fromId}> donne ${coin()} ${money(res.amount)} à <@${toId}>.\n\nSoldes : <@${fromId}> ${money(res.from)} · <@${toId}> ${money(res.to)}`,
    }],
    components: [],
    allowed_mentions: { parse: [], users: [toId] },
  };
}

// Top 10 ; viewerId hors du top : sa place est ajoutée en dessous. La banque en bas.
const bankLine = (doc) => `🏦 Banque cûm slayer · ${money(doc.bank)}`;
function leaderboardMessage(doc = load(), viewerId = null) {
  const all = ladder(doc);
  const rows = all.slice(0, TOP);
  const mine = viewerId ? all.findIndex((p) => p.id === viewerId) : -1;
  const description = (rows.length
    ? rows.map((p, i) => `${MEDALS[i] || `\`${String(i + 1).padStart(2, ' ')}.\``} <@${p.id}>${titleTag(doc.players[p.id])}\n┗ ${money(p.balance)}`).join('\n\n') + (mine >= TOP ? `\n\n━━━━━━━━━━\n\`${mine + 1}.\` <@${viewerId}>${titleTag(doc.players[viewerId])} (toi)\n┗ ${money(all[mine].balance)}` : '')
    : `Personne n'a encore de ${unit()}.`) + `\n\n━━━━━━━━━━\n${bankLine(doc)}`;
  return msg({ color: 0xfee75c, title: `${coin()} Les plus riches`, description, footer: { text: `Top ${TOP} · la banque encaisse les mises perdues au casino et paie les gains` } });
}
const signedMoney = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
// /cum solde sur le bot : la banque, son relevé du jour (membres encore sur le serveur) et les derniers braquages.
// Bilan d'une journée de la banque (bankDay) : encaissé, payé, plus gros perdant et gagnant face à elle (membres présents).
function dayLines(b, label) {
  const net = Object.entries(b.net).filter(([id, v]) => v && onServer.here(id)).sort((x, y) => y[1] - x[1]);
  return [
    `**${label}** · encaissé **+${fmt(b.in)}** · payé **-${fmt(b.out)}** · bilan **${signedMoney(b.in - b.out)}**`,
    net.length && net[0][1] > 0 ? `📉 Plus gros perdant du jour : <@${net[0][0]}> (${signedMoney(-net[0][1])})` : null,
    net.length && net[net.length - 1][1] < 0 ? `📈 Plus gros gagnant du jour : <@${net[net.length - 1][0]}> (${signedMoney(-net[net.length - 1][1])})` : null,
  ];
}
// extra : lignes en plus (niveau d'alarme, src/braquage.js).
function bankMessage(now = Date.now(), extra = []) {
  const doc = load();
  const b = doc.bankDay && doc.bankDay.day === parisDay(now) ? doc.bankDay : { in: 0, out: 0, net: {} };
  const lines = [
    `${money(doc.bank)}`,
    'Tout ce que vous perdez au casino (/blackjack, /mines, /pont, /crash), c\'est elle qui l\'encaisse, comme la boutique et 5 % des mises de duel gagnées ; c\'est aussi elle qui paie vos gains, au plus ce qu\'elle a.',
    ...dayLines(b, 'Aujourd\'hui'),
    ...extra,
    doc.heists.length ? `**Derniers braquages**\n${doc.heists.map((h) => `${h.success ? '🔫' : '🚨'} <@${h.id}>${h.team > 1 ? ` et ${plural(h.team - 1, 'complice')}` : ''} **${h.success ? '+' : '-'}${fmt(h.amount)}** · <t:${Math.floor(h.at / 1000)}:R>`).join('\n')}` : null,
  ];
  return msg({ color: 0xfee75c, title: '🏦 Banque cûm slayer', description: lines.filter(Boolean).join('\n\n') });
}

// Rapport de minuit (demandé par le créateur le 23 déc. 2026) : le bilan de la veille, une seule fois (bankReported), posté par
// le pont dans le salon du casino. null s'il n'y a rien à poster (déjà fait, ou aucun mouvement la veille).
function takeBankReport(now = Date.now()) {
  const doc = load();
  const yesterday = prevDay(parisDay(now));
  const b = [doc.bankDay, doc.bankPrev].find((d) => d && d.day === yesterday);
  if (!b || doc.bankReported === yesterday) return null;
  doc.bankReported = yesterday; save(doc);
  if (!b.in && !b.out) return null;
  const [y, m, d] = yesterday.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const heists = doc.heists.filter((h) => parisDay(h.at) === yesterday);
  const won = heists.filter((h) => h.success).length;
  const lines = [
    ...dayLines(b, 'Bilan'),
    heists.length ? `🔫 Braquages de la banque : ${won} réussi${won > 1 ? 's' : ''}, ${heists.length - won} raté${heists.length - won > 1 ? 's' : ''}` : null,
    `🏦 Dans le coffre : ${money(doc.bank)}`,
  ];
  return { ...msg({ color: 0xfee75c, title: `🏦 Rapport de la banque · ${date}`, description: lines.filter(Boolean).join('\n\n'), footer: { text: 'Banque cûm slayer · /cum solde sur le bot pour le relevé du jour' } }), components: dailyRow() };
}

// /cum boutique : les titres, le titre personnalisé et le joker, prix alignés, ce qu'on a et ce qu'on porte.
// stats : casses et trahisons réussis du membre (src/braquage.js), pour l'avancée des titres à débloquer.
function shopMessage(userId, stats = {}) {
  const p = load().players[userId] || {};
  const owned = new Set(p.titles || []);
  const width = fmt(CUSTOM_TITLE.price).length;
  // Prix (ou état) dans une étiquette à largeur fixe, puis l'icône : 👑 porté, ✅ à toi, 🏷️ à acheter.
  const cell = (key, price, have = owned.has(key)) => `\`${(have ? 'à toi' : fmt(price)).replace(/\s/g, ' ').padStart(width, ' ')}\` ${p.title === key ? '👑' : have ? '✅' : '🏷️'}`;
  const titles = TITLES.map((t) => `${cell(t.key, t.price)} ${t.label}`);
  const custom = owned.has(CUSTOM_TITLE.key);
  const earned = EARNED.map((t) => (owned.has(t.key) ? cell(t.key, 0) : `\`${`${Math.min(stats[t.stat] || 0, t.need)}/${t.need}`.padStart(width, ' ')}\` 🔒`) + ` ${t.label} · ${t.need} ${t.unit}`);
  return msg({
    color: 0xfee75c, title: '🛒 Boutique cûm slayer',
    description: `Ton solde : ${money(p.balance ?? START)}\n-# Tout l'argent de la boutique va à la banque cûm slayer.`,
    fields: [
      { name: '🏷️ Titres', value: `${titles.join('\n')}\n-# \`/cum titre\` pour acheter ou porter un titre, affiché à côté de ton nom dans /cum solde et /cum classement` },
      { name: '🔒 Titres à débloquer', value: `${earned.join('\n')}\n-# Pas à vendre : ils se gagnent avec \`/casse\`` },
      { name: '✏️ Titre personnalisé', value: `${cell(CUSTOM_TITLE.key, CUSTOM_TITLE.price)} ${custom ? `*${p.customTitle}*` : 'Ton propre texte'}\n-# ${CUSTOM_MAX} caractères · unique, personne d'autre ne peut le prendre · texte modifiable gratuitement\n-# \`/cum titre\` choix ${CUSTOM_TITLE.label}, option texte` },
      { name: '🃏 Joker de série', value: `${cell('joker', JOKER_PRICE, Boolean(p.joker))} ${p.joker ? 'Prêt à servir' : 'Sauve ta série une fois si tu rates un jour'}\n-# Un seul à la fois · \`/cum joker\`` },
    ],
    footer: { text: '👑 porté · ✅ à toi · 🏷️ à acheter · 🔒 à débloquer' },
  });
}
// Achat ou changement de titre : public, sans ping.
function titleMessage(userId, res) {
  const text = res.action === 'buy'
    ? `<@${userId}> achète le titre ${res.title.key === CUSTOM_TITLE.key ? 'personnalisé ' : ''}**${res.title.label}** pour ${money(res.title.price)}. La banque encaisse.\nNouveau solde : ${money(res.balance)}`
    : res.action === 'rename' ? `<@${userId}> change son titre personnalisé : **${res.title.label}**.`
    : res.action === 'wear' ? `<@${userId}> porte maintenant le titre **${res.title.label}**.` : `<@${userId}> ne porte plus de titre.`;
  return msg({ color: 0x57f287, title: res.action === 'buy' ? '🛒 Titre acheté' : '🏷️ Titre', description: text });
}

// Achat du joker de série : public, sans ping.
function jokerMessage(userId, res) {
  return msg({ color: 0x57f287, title: '🃏 Joker de série acheté', description: `<@${userId}> achète un joker de série pour ${money(JOKER_PRICE)}. La banque encaisse.\nIl sauvera sa série${res.streak ? ` (${res.streak} jour${res.streak > 1 ? 's' : ''})` : ''} une fois s'il rate un jour.\nNouveau solde : ${money(res.balance)}` });
}

// Prêt accordé : public, sans ping.
function loanMessage(userId, res, now = Date.now()) {
  return msg({ color: 0x57f287, title: '🏦 Prêt de la banque', description: `<@${userId}> emprunte ${money(LOAN)} à la banque cûm slayer.\nElle reprendra ${money(LOAN_DUE)} sur son prochain quotidien, disponible ${nextDaily(now)} (+${LOAN_LATE} par jour de retard).\nNouveau solde : ${money(res.balance)}` });
}

// Annonce d'un gros gain du site : { id, game, bet, net, mult }.
function bigWinMessage(w) {
  return { ...msg({
    color: 0xf5b400,
    title: `${coin()} Gros gain sur le site`,
    description: `<@${w.id}> empoche **+${fmt(w.net)}** ${unit()}\n${gameIcon(w.game)} ${gameName(w.game)}${w.mult ? ` · **${multText(w.mult)}**` : ''} · mise de ${fmt(w.bet)}`,
  }), components: siteRow(w.game) };
}
// Bouton vers le casino du site (demandé par le créateur le 24 déc. 2026) : sous /cum solde et en fin de partie. Rien si le site
// n'est pas servi.
const siteButtons = (game = null) => (config.siteOn() ? [{ type: 2, style: 5, label: 'Jouer sur le site', url: `${config.siteBaseUrl()}/casino${game ? `?jeu=${game}` : ''}` }] : []);
const siteRow = (game = null) => { const b = siteButtons(game); return b.length ? [{ type: 1, components: b }] : []; };

// Classement casino (/cum casino, demandé par le créateur le 23 déc. 2026, et accueil du casino sur le site) : meilleurs bilans,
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
function casinoBoardMessage(game = null) {
  const { keys, net, best, mult, lost } = casinoBoards(game);
  const list = (arr, line) => arr.slice(0, 5).map((r, i) => `${MEDALS[i] || `${i + 1}.`} ${line(r)}`).join('\n');
  const tag = (k) => (keys.length > 1 && k ? ` ${gameIcon(k)}` : '');
  const fields = [
    { name: '📈 Meilleurs bilans', value: list(net, (r) => `<@${r.id}> **${signedMoney(r.net)}**`) },
    { name: '💰 Plus gros gains (une partie)', value: list(best, (r) => `<@${r.id}> **+${fmt(r.best.v)}**${tag(r.best.k)}`) },
    { name: '✖️ Meilleurs multiplicateurs', value: list(mult, (r) => `<@${r.id}> **${multText(r.mult.v)}**${tag(r.mult.k)}`) },
    { name: '📉 Plus grosses pertes', value: list(lost, (r) => `<@${r.id}> **${signedMoney(r.net)}**`) },
  ].filter((f) => f.value);
  return msg({
    color: 0xfee75c, title: `🎰 Classement casino · ${keys.length > 1 ? 'tous les jeux' : `${gameIcon(keys[0])} ${gameName(keys[0])}`}`,
    description: fields.length ? 'Parties jouées avec une mise (pas les parties à 0).' : 'Personne n\'a encore joué au casino.',
    ...(fields.length ? { fields } : {}),
    footer: { text: 'Bilan casino de /cum solde · membres encore sur le serveur' },
  });
}

// /cum stats (demandé par le créateur le 23 déc. 2026) : par jeu de casino, parties gagnées, gains, pertes et part des mises
// rendue, pour tout le serveur ou un membre. RETURNS : part rendue en moyenne sur la durée (0,97 dans les gains de mines, pont et
// crash ; blackjack joué parfaitement, simulé).
const RETURNS = { blackjack: 99.7, roulette: 97.3, mines: 97, pont: 97, crash: 97 };
const percent = (n) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
function statsMessage(userId = null, who = null) {
  const all = userId ? [casinoOf(userId)] : Object.values(load().players).map((p) => p.casino || {});
  const fields = Object.keys(CASINO).map((k) => {
    const s = { games: 0, bet: 0, net: 0, seen: 0, wins: 0, won: 0, lost: 0 };
    for (const c of all) for (const f of Object.keys(s)) s[f] += (c[k] || {})[f] || 0;
    if (!s.games) return null;
    return { name: `${gameIcon(k)} ${gameName(k)}`, value: [
      s.seen ? `🎯 **${Math.round((s.wins / s.seen) * 100)} %** de parties gagnées · ${plural(s.games, 'partie')}` : `🎯 ${plural(s.games, 'partie')}`,
      s.seen ? `📈 +${fmt(s.won)} gagnés · 📉 -${fmt(s.lost)} perdus` : null,
      s.seen && s.seen < s.games ? `-# ↑ sur les ${fmt(s.seen)} dernières parties seulement` : null,
      `${trend(s.net)} Bilan **${signedMoney(s.net)}** · **${percent(((s.bet + s.net) / s.bet) * 100)}** des mises rendues`,
    ].filter(Boolean).join('\n') };
  }).filter(Boolean);
  return msg({
    color: 0x5865f2, title: `📊 Stats du casino${userId ? '' : ' · tout le serveur'}`,
    description: fields.length ? `Sur la durée, le blackjack bien joué rend ${percent(RETURNS.blackjack)} des mises, la roulette ${percent(RETURNS.roulette)}, mines, pont et crash ${percent(RETURNS.mines)}. Au poker, on joue entre membres.` : 'Aucune partie de casino pour le moment.',
    ...(fields.length ? { fields } : {}),
    ...(who ? { author: { name: who.name, ...(who.avatar ? { icon_url: who.avatar } : {}) } } : {}),
    footer: { text: userId ? 'Parties à 0 non comptées' : 'Parties à 0 non comptées · un seul membre : option membre' },
  });
}

// Refus d'une partie que la banque ne pourrait pas payer (blackjack, mines, pont, crash, roulette).
const BANK_SHORT = '🏦 La banque cûm slayer n\'a pas de quoi payer cette mise : mise moins, ou joue pour le fun avec 0 (`/cum solde` sur le bot pour voir la banque).';
// Ligne ajoutée à la fin d'une partie quand la banque n'a pas pu tout payer.
const cappedLine = (due, paid) => `🏦 La banque n'avait pas assez : ${money(paid, false)} versés au lieu de ${money(due, false)}.`;

// /pay (demandé par le créateur le 23 déc. 2026) : raccourci de /cum donner, mêmes options.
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
      { type: 1, name: 'quotidien', description: `Récupérer tes ${DAILY} ${UNIT} du jour` },
      { type: 1, name: 'classement', description: 'Voir les plus riches' },
      { type: 1, name: 'donner', description: `Donner des ${UNIT} à un membre`, options: GIVE_OPTIONS },
      { type: 1, name: 'casino', description: 'Classement casino : bilans, gros gains, multiplicateurs', options: [
        { type: 3, name: 'jeu', description: 'Par défaut, tous les jeux', required: false, choices: Object.entries(CASINO).map(([value, name]) => ({ name, value })) },
      ] },
      { type: 1, name: 'stats', description: 'Stats de chaque jeu de casino : victoires, gains, pertes', options: [{ type: 6, name: 'membre', description: 'Par défaut, tout le serveur', required: false }] },
      { type: 1, name: 'braqueurs', description: 'Classement des braqueurs : butin, braquages réussis, trahisons' },
      { type: 1, name: 'boutique', description: 'Voir les titres et le joker de série à acheter' },
      { type: 1, name: 'joker', description: `Acheter un joker de série (${fmt(JOKER_PRICE)} ${UNIT}) : sauve ta série si tu rates un jour` },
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
  COMMAND_NAME, BUTTON_RE, UNIT, unit, START, DAILY, CHIP, EMOJI_KEYS, TALK, TALK_EVERY_MS, TALK_DAILY_CAP, fmt, money, coin,
  jail, jailedUntil, JAIL_TEXT, BAIL, bail, bailMessage, EARNED, unlockTitle, noteTeamHeist, MEDALS, plural, CASINO, recordCasino, recentGames, casinoOf, balance, summary, nextDailyAt, nextDaily, debit, credit, hold, addToHold, release, settle, settleTable, bank, setBankForTests,
  DUEL_FEE, payPot, TITLES, NO_TITLE, CUSTOM_TITLE, CUSTOM_MAX, cleanTitle: cleanTitleText, chooseTitle, STREAK_STEP, STREAK_MAX, JOKER_PRICE, buyJoker, jokerMessage, LOAN, LOAN_DUE, LOAN_LATE, LOAN_MAX_DUE, LOAN_UNDER, borrow, loanMessage, LOAN_BUTTON_RE, loanButtons, loanRow, brokeText, RETURNS, statsMessage, PAY_NAME, payPayload, takeBankReport, shopMessage, titleMessage, casinoBoards, casinoBoardMessage, onBigWin, bigWinMessage, siteButtons, siteRow, refundPending, claimDaily, ladder, load, parseBet, transfer, give, talk, resetTalkForTests,
  balanceMessage, dailyMessage, giveMessage, leaderboardMessage, bankMessage, cappedLine, BANK_SHORT, commandPayload,
};
