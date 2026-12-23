'use strict';
// Économie du serveur : la monnaie $CUM (appelée « jetons » dans le code), un solde par membre dans data/economy.json.
// Départ à 1000, +500 par jour (jour de Paris) avec /cum quotidien, quelques $CUM en parlant (talk), et des dons entre membres
// (/cum donner). Aucune commande ne crée ni ne retire de $CUM (demandé par le créateur le 23 déc. 2026).
// Les mises en cours (blackjack…) sont débitées tout de suite et notées dans `pending` : si le pont redémarre en pleine
// partie, elles sont remboursées au démarrage. La banque cûm slayer (`bank`) encaisse les mises perdues au casino et paie les
// gains (settle). Pas de Discord ici : slash_games.js applique les messages.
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
  };
}
function save(doc) { dataIo.writeJsonAtomic(file(), doc, { space: 1 }); }
const parisDay = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const player = (doc, id) => doc.players[id] || (doc.players[id] = { balance: START, daily: null });
// Prochaine récompense du jour (minuit, heure de Paris), et au format Discord « dans 5 heures ».
const nextDailyAt = (now = Date.now()) => now + msUntilNextParisMidnight(now);
const nextDaily = (now = Date.now()) => `<t:${Math.floor(nextDailyAt(now) / 1000)}:R>`;

function balance(id) { return (load().players[id] || { balance: START }).balance; }
// Un membre en bref (jeux par la conversation) : solde, récompense du jour disponible, gains en parlant aujourd'hui.
function summary(id, now = Date.now()) {
  const p = load().players[id] || { balance: START, daily: null };
  const today = parisDay(now);
  return { balance: p.balance, daily_available: p.daily !== today, talk_today: p.talkDay === today ? p.talk || 0 : 0 };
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
  save(doc);
  return { payout, balance: p.balance, capped: payout < due };
}
const bank = () => load().bank;
// Braquage de la banque (src/braquage.js) : butin pris à la banque (au plus ce qu'elle a), ou amende versée à la banque (au plus
// le solde). Renvoie le montant déplacé.
function fromBank(id, amount) {
  const doc = load(); const p = player(doc, id);
  const moved = Math.max(0, Math.min(Math.floor(amount), doc.bank));
  doc.bank -= moved; p.balance += moved; save(doc);
  return moved;
}
function toBank(id, amount) {
  const doc = load(); const p = player(doc, id);
  const moved = Math.max(0, Math.min(Math.floor(amount), p.balance));
  p.balance -= moved; doc.bank += moved; save(doc);
  return moved;
}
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
// parties, total misé, gain net, plus gros gain d'une partie, meilleur multiplicateur encaissé (mines, pont, crash).
const CASINO = { blackjack: '🃏 Blackjack', mines: '💣 Mines', pont: '🌉 Pont de verre', crash: '🚀 Crash' };
const MULT_GAMES = new Set(['mines', 'pont', 'crash']);
function recordCasino(id, game, bet, payout, mult = null) {
  if (!CASINO[game] || !(bet > 0)) return;
  const doc = load(); const p = player(doc, id);
  const casino = p.casino || (p.casino = {});
  const s = casino[game] || (casino[game] = { games: 0, bet: 0, net: 0, best: 0, mult: 0 });
  const net = payout - bet;
  s.games += 1; s.bet += bet; s.net += net;
  if (net > s.best) s.best = net;
  if (MULT_GAMES.has(game) && payout > 0 && mult > s.mult) s.mult = mult;
  save(doc);
}
const casinoOf = (id) => (load().players[id] || {}).casino || {};
const multText = (m) => `×${String(m).replace('.', ',')}`;
// Une ligne par jeu joué, ou null si aucun.
function casinoLines(id) {
  const casino = casinoOf(id);
  const lines = Object.keys(CASINO).filter((k) => casino[k]).map((k) => {
    const s = casino[k];
    const net = s.net > 0 ? `+${fmt(s.net)}` : s.net < 0 ? `-${fmt(-s.net)}` : '±0';
    return `${CASINO[k]} · ${fmt(s.games)} partie${s.games > 1 ? 's' : ''} · bilan **${net}**${s.best > 0 ? ` · record +${fmt(s.best)}` : ''}${s.mult ? ` (meilleur ${multText(s.mult)})` : ''}`;
  });
  return lines.length ? lines.join('\n') : null;
}

function claimDaily(id, now = Date.now()) {
  const doc = load(); const p = player(doc, id); const today = parisDay(now);
  if (p.daily === today) return { ok: false, balance: p.balance };
  p.daily = today; p.balance += DAILY; save(doc);
  return { ok: true, amount: DAILY, balance: p.balance };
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
const GAMES = '/blackjack, /mines, /pont, /crash, /braquage';

function balanceMessage(userId, avatarUrl = null, now = Date.now()) {
  const p = load().players[userId] || { balance: START, daily: null };
  const daily = p.daily === parisDay(now) ? `🎁 Prochaine récompense du jour ${nextDaily(now)}` : '🎁 Récompense du jour disponible : `/cum quotidien`';
  const talked = p.talkDay === parisDay(now) ? p.talk || 0 : 0;
  const casino = casinoLines(userId);
  return msg({
    color: 0xf5b400, title: `${coin()} Solde`,
    description: `<@${userId}>\n\n${coin()} ${money(p.balance)}\n\n${daily}\n💬 En parlant aujourd'hui : ${fmt(talked)}/${fmt(TALK_DAILY_CAP)} ${unit()}${casino ? `\n\n**🎰 Casino**\n${casino}` : ''}`,
    ...(avatarUrl ? { thumbnail: { url: avatarUrl } } : {}),
    footer: { text: `+${DAILY} ${UNIT} par jour avec /cum quotidien · jeux : ${GAMES}` },
  });
}
function dailyMessage(res, now = Date.now()) {
  return res.ok
    ? msg({ color: 0x57f287, title: `${coin()} Récompense du jour`, description: `**+${fmt(res.amount)}** ${unit()}\nNouveau solde : ${money(res.balance)}\n\nProchaine récompense ${nextDaily(now)}` })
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
    ? rows.map((p, i) => `${MEDALS[i] || `\`${String(i + 1).padStart(2, ' ')}.\``} <@${p.id}>\n┗ ${money(p.balance)}`).join('\n\n') + (mine >= TOP ? `\n\n━━━━━━━━━━\n\`${mine + 1}.\` <@${viewerId}> (toi)\n┗ ${money(all[mine].balance)}` : '')
    : `Personne n'a encore de ${unit()}.`) + `\n\n━━━━━━━━━━\n${bankLine(doc)}`;
  return msg({ color: 0xfee75c, title: `${coin()} Les plus riches`, description, footer: { text: `Top ${TOP} · la banque encaisse les mises perdues au casino et paie les gains` } });
}
// /cum solde sur le bot : la banque.
function bankMessage() {
  return msg({
    color: 0xfee75c, title: '🏦 Banque cûm slayer',
    description: `${money(bank())}\n\nTout ce que vous perdez au casino (/blackjack, /mines, /pont, /crash), c'est elle qui l'encaisse ; c'est aussi elle qui paie vos gains. Si elle n'a pas assez, le gain est plafonné à ce qu'elle a.`,
  });
}
// Ligne ajoutée à la fin d'une partie quand la banque n'a pas pu tout payer.
// Refus d'une partie que la banque ne pourrait pas payer (blackjack, mines, pont, crash).
const BANK_SHORT = '🏦 La banque cûm slayer n\'a pas de quoi payer cette mise : mise moins, ou joue pour le fun avec 0 (`/cum solde` sur le bot pour voir la banque).';
const cappedLine = (due, paid) => `🏦 La banque n'avait pas assez : ${money(paid, false)} versés au lieu de ${money(due, false)}.`;

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Tes ${UNIT} : solde, récompense du jour, classement, dons`,
    dm_permission: false,
    options: [
      { type: 1, name: 'solde', description: 'Voir un solde', options: [{ type: 6, name: 'membre', description: 'Par défaut, toi', required: false }] },
      { type: 1, name: 'quotidien', description: `Récupérer tes ${DAILY} ${UNIT} du jour` },
      { type: 1, name: 'classement', description: 'Voir les plus riches' },
      { type: 1, name: 'donner', description: `Donner des ${UNIT} à un membre`, options: [
        { type: 6, name: 'membre', description: 'Qui reçoit', required: true },
        { type: 4, name: 'montant', description: `Combien de ${UNIT}`, required: true, min_value: 1 },
      ] },
    ],
  };
}

module.exports = {
  COMMAND_NAME, UNIT, unit, START, DAILY, CHIP, EMOJI_KEYS, TALK, TALK_EVERY_MS, TALK_DAILY_CAP, fmt, money, coin,
  CASINO, recordCasino, casinoOf, balance, summary, nextDailyAt, debit, credit, hold, addToHold, release, settle, bank, fromBank, toBank, setBankForTests, refundPending, claimDaily, ladder, load, parseBet, transfer, give, talk, resetTalkForTests,
  balanceMessage, dailyMessage, giveMessage, leaderboardMessage, bankMessage, cappedLine, BANK_SHORT, commandPayload,
};
