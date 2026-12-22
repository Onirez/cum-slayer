'use strict';
// /blackjack mise:<jetons> : une partie contre le croupier (le bot), jouée dans le salon avec des boutons.
// Règles : le croupier tire jusqu'à 17 et s'arrête sur tous les 17 ; blackjack payé 3:2 ; victoire 1:1 ; égalité = mise rendue ;
// doubler avec les deux premières cartes d'une main (une seule carte puis on reste) ; séparer deux cartes de même valeur
// (une seule séparation, mise égale sur la 2e main, doubler permis ensuite, un 21 après séparation paie 1:1 ; après une
// séparation d'as, une seule carte par main) ; pas d'assurance.
// La mise est débitée au départ (economy.hold) et le paiement se règle à la fin. Les parties vivent en mémoire.
// Pas de modèle, pas de Discord ici : slash_handlers.js applique les messages.
const crypto = require('crypto');
const economy = require('./economy');

const COMMAND_NAME = 'blackjack';
const BUTTON_RE = /^bj:(hit|std|dbl|spl):([a-f0-9]{8})$/;
const MIN_BET = 10;
const MAX_BET = 10_000;
const ACTION_MS = 120_000;
const COOLDOWN_MS = 5_000;

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

// ---------- cartes ----------
function newDeck(randomInt = crypto.randomInt) {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push({ r, s });
  for (let i = deck.length - 1; i > 0; i--) { const j = randomInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  return deck;
}
const cardValue = (c) => (c.r === 'A' ? 11 : ['J', 'Q', 'K'].includes(c.r) ? 10 : Number(c.r));
function total(hand) {
  let sum = 0; let aces = 0;
  for (const c of hand) { if (c.r === 'A') aces++; sum += cardValue(c); }
  while (sum > 21 && aces > 0) { sum -= 10; aces--; }
  return sum;
}
const isBlackjack = (hand) => hand.length === 2 && total(hand) === 21;
const show = (hand) => hand.map((c) => `\`${c.r}${c.s}\``).join(' ');

// ---------- parties ----------
// g.hands : une main (ou deux après séparation) { cards, bet, doubled, locked } ; g.active : la main en cours.
const games = new Map();
let seq = 0;
const newId = () => (Date.now().toString(16) + (seq++).toString(16)).slice(-8).padStart(8, '0');
function resetForTests() { games.clear(); seq = 0; }
const get = (id) => games.get(id) || null;
const busy = (userId) => [...games.values()].some((g) => g.userId === userId);
const cur = (g) => g.hands[g.active];
const totalBet = (g) => g.hands.reduce((s, h) => s + h.bet, 0);

function start({ userId, channelId, bet, now = Date.now(), deck = newDeck() }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (busy(userId)) return { ok: false, reason: 'busy' };
  const id = newId();
  const held = economy.hold(userId, id, bet);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance };
  const g = { id, userId, channelId, deck, hands: [{ cards: [deck.pop(), deck.pop()], bet, doubled: false, locked: false }], active: 0, dealer: [deck.pop(), deck.pop()], state: 'playing', deadline: now + ACTION_MS, message: null, result: null };
  games.set(id, g);
  if (isBlackjack(g.hands[0].cards) || isBlackjack(g.dealer)) settle(g);
  return { ok: true, game: g };
}

// Passe à la main suivante ; saute celles qui n'ont plus rien à jouer (21, main verrouillée). Fin des mains : on règle.
function advance(g, now = Date.now(), moved = true) {
  if (moved) g.active++;
  while (g.active < g.hands.length && (total(cur(g).cards) >= 21 || cur(g).locked)) g.active++;
  if (g.active >= g.hands.length) settle(g); else g.deadline = now + ACTION_MS;
}

// Règle la partie : le croupier joue s'il reste une main vivante, on paie chaque main, on libère la mise.
function settle(g, timeout = false) {
  const natural = g.hands.length === 1 && isBlackjack(g.hands[0].cards);
  const dealerNatural = isBlackjack(g.dealer);
  if (!natural && !dealerNatural && g.hands.some((h) => total(h.cards) <= 21)) {
    while (total(g.dealer) < 17) g.dealer.push(g.deck.pop());
  }
  const dt = total(g.dealer);
  const results = g.hands.map((h) => {
    const pt = total(h.cards);
    let outcome; let payout;
    if (natural && dealerNatural) { outcome = 'push'; payout = h.bet; }
    else if (natural) { outcome = 'blackjack'; payout = h.bet + Math.floor(h.bet * 1.5); }
    else if (dealerNatural) { outcome = 'lose'; payout = 0; }
    else if (pt > 21) { outcome = 'bust'; payout = 0; }
    else if (dt > 21 || pt > dt) { outcome = 'win'; payout = h.bet * 2; }
    else if (pt === dt) { outcome = 'push'; payout = h.bet; }
    else { outcome = 'lose'; payout = 0; }
    return { outcome, payout, bet: h.bet, net: payout - h.bet };
  });
  const payout = results.reduce((s, r) => s + r.payout, 0);
  const net = payout - totalBet(g);
  const balance = payout ? economy.credit(g.userId, payout) : economy.balance(g.userId);
  economy.release(g.id);
  games.delete(g.id);
  g.state = 'done';
  const outcome = results.length === 1 ? results[0].outcome : (net > 0 ? 'win' : net < 0 ? 'lose' : 'push');
  g.result = { outcome, payout, net, balance, timeout, hands: results };
  return g;
}

function check(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  if (g.userId !== userId) return { ok: false, reason: 'not_player' };
  return { ok: true, game: g };
}
function hit(id, userId, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  cur(g).cards.push(g.deck.pop());
  if (total(cur(g).cards) >= 21) advance(g, now); else g.deadline = now + ACTION_MS;
  return { ok: true, game: g };
}
function stand(id, userId, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  advance(c.game, now);
  return { ok: true, game: c.game };
}
const canDouble = (g) => cur(g).cards.length === 2 && !cur(g).doubled && !cur(g).locked;
function double(id, userId, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game; const h = cur(g);
  if (!canDouble(g)) return { ok: false, reason: 'cant' };
  const more = economy.addToHold(userId, g.id, h.bet);
  if (!more.ok) return { ok: false, reason: 'funds', balance: more.balance };
  h.bet *= 2; h.doubled = true;
  h.cards.push(g.deck.pop());
  advance(g, now);
  return { ok: true, game: g };
}
// Séparer : deux cartes de même valeur, une seule fois ; la 2e main reçoit la même mise.
const canSplit = (g) => g.hands.length === 1 && g.hands[0].cards.length === 2 && cardValue(g.hands[0].cards[0]) === cardValue(g.hands[0].cards[1]);
function split(id, userId, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  if (!canSplit(g)) return { ok: false, reason: 'cant' };
  const bet = g.hands[0].bet;
  const more = economy.addToHold(userId, g.id, bet);
  if (!more.ok) return { ok: false, reason: 'funds', balance: more.balance };
  const [a, b] = g.hands[0].cards;
  const aces = a.r === 'A';
  g.hands = [
    { cards: [a, g.deck.pop()], bet, doubled: false, locked: aces },
    { cards: [b, g.deck.pop()], bet, doubled: false, locked: aces },
  ];
  g.active = 0;
  advance(g, now, false);
  return { ok: true, game: g };
}
// Délai dépassé : on reste partout (le croupier joue).
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...games.values()]) if (now >= g.deadline) out.push(settle(g, true));
  return out;
}

// ---------- messages ----------
const COLOR = { table: 0x1f7a4d, win: 0x57f287, blackjack: 0xfee75c, push: 0x4f545c, lose: 0xed4245 };
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const PHRASES = {
  win: ['Bien joué, ça ne durera pas.', 'Le croupier a mal dormi, profites-en.', 'Gagne autant que tu veux, la maison se rattrape toujours.'],
  blackjack: ['Blackjack ! La chance de cocu.', 'Vingt-et-un d\'entrée, ça s\'appelle du vol.'],
  push: ['Égalité. Ni gagnant, ni perdant, ni intérêt.', 'Personne ne gagne, tu récupères ta mise.'],
  lose: ['Le croupier te ramasse. Prévisible.', 'Perdu. La maison remercie ton généreux don.', 'Tu joues comme tu penses : mal.'],
  bust: ['Sauté ! Tu as voulu trop en prendre, comme toujours.', 'Plus de 21 : même ton cerveau a fait bust.'],
  timeout: ['Tu as laissé filer le temps, le croupier a joué à ta place.'],
};
const TITLE = { win: '🏆 Gagné', blackjack: '🃏 BLACKJACK !', push: '🤝 Égalité', lose: '💀 Perdu', bust: '💥 Sauté' };
const HAND_END = { win: '🏆 gagné', blackjack: '🃏 blackjack', push: '🤝 égalité', lose: '💀 perdu', bust: '💥 sauté' };
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');

function dealerLine(g, hidden) {
  return hidden
    ? `**Croupier** · ${total(g.dealer.slice(0, 1))} + ?\n${show(g.dealer.slice(0, 1))} \`?\``
    : `**Croupier** · ${total(g.dealer)}\n${show(g.dealer)}`;
}
function playerLines(g, done) {
  const multi = g.hands.length > 1;
  return g.hands.map((h, i) => {
    const label = multi ? `Main ${i + 1}` : 'Toi';
    const mark = !done && multi && i === g.active ? '👉 ' : '';
    const tail = done ? ` · ${HAND_END[g.result.hands[i].outcome]} **${signed(g.result.hands[i].net)}**` : (multi ? ` · mise ${fmt(h.bet)}` : '');
    return `${mark}**${label}** · ${total(h.cards)}${tail}\n${show(h.cards)}`;
  }).join('\n\n');
}

function buttons(g) {
  const h = cur(g);
  const bal = economy.balance(g.userId);
  const row = [
    { type: 2, style: 1, label: 'Tirer', emoji: { name: '🃏' }, custom_id: `bj:hit:${g.id}` },
    { type: 2, style: 3, label: 'Rester', emoji: { name: '✋' }, custom_id: `bj:std:${g.id}` },
    { type: 2, style: 2, label: `Doubler (${fmt(h.bet)})`, emoji: { name: '⏫' }, custom_id: `bj:dbl:${g.id}`, disabled: !canDouble(g) || bal < h.bet },
  ];
  if (canSplit(g)) row.push({ type: 2, style: 2, label: `Séparer (${fmt(h.bet)})`, emoji: { name: '✂️' }, custom_id: `bj:spl:${g.id}`, disabled: bal < h.bet });
  return [{ type: 1, components: row }];
}

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g, rand);
  const multi = g.hands.length > 1;
  return {
    content: '',
    embeds: [{
      color: COLOR.table,
      title: `🃏 Blackjack · mise ${economy.CHIP} ${fmt(totalBet(g))}`,
      description: [
        `Partie de <@${g.userId}>`,
        dealerLine(g, true),
        playerLines(g, false),
        `${multi ? `Joue la main ${g.active + 1}.` : 'Tire, reste, double ou sépare.'} ⏱️ Fin du tour <t:${Math.floor(g.deadline / 1000)}:R>`,
      ].join('\n\n'),
      footer: { text: 'Blackjack payé 3:2 · le croupier s\'arrête à 17' },
    }],
    components: buttons(g),
    allowed_mentions: NO_PING,
  };
}

function resultMessage(g, rand = Math.random) {
  const r = g.result;
  const phrase = r.timeout && r.outcome !== 'win' ? pick(PHRASES.timeout, rand) : pick(PHRASES[r.outcome], rand);
  const doubled = g.hands.some((h) => h.doubled);
  return {
    content: '',
    embeds: [{
      color: COLOR[r.outcome === 'bust' ? 'lose' : r.outcome],
      title: TITLE[r.outcome],
      description: [
        `Partie de <@${g.userId}>`,
        dealerLine(g, false),
        playerLines(g, true),
        phrase,
        `${economy.CHIP} Mise ${fmt(totalBet(g))}${doubled ? ' (doublée)' : ''} → **${signed(r.net)}**\nSolde : **${fmt(r.balance)}** jetons`,
      ].join('\n\n'),
    }],
    components: [],
    allowed_mentions: NO_PING,
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Une partie de blackjack contre le croupier, avec tes jetons',
    dm_permission: false,
    options: [{ type: 4, name: 'mise', description: `Ta mise en jetons (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET }],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MIN_BET, MAX_BET, COOLDOWN_MS, ACTION_MS,
  newDeck, total, isBlackjack, start, get, busy, hit, stand, double, split, sweep, resetForTests, gameMessage, resultMessage, commandPayload,
};
