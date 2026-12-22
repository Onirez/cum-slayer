'use strict';
// /blackjack mise:<jetons> : une partie contre le croupier (le bot), jouée dans le salon avec des boutons.
// Règles : le croupier tire jusqu'à 17 et s'arrête sur tous les 17 ; blackjack payé 3:2 ; victoire 1:1 ; égalité = mise rendue ;
// doubler possible avec les deux premières cartes (une seule carte puis on reste) ; pas de split ni d'assurance.
// La mise est débitée au départ (economy.hold) et le paiement se règle à la fin. Les parties vivent en mémoire.
// Pas de modèle, pas de Discord ici : slash_handlers.js applique les messages.
const crypto = require('crypto');
const economy = require('./economy');

const COMMAND_NAME = 'blackjack';
const BUTTON_RE = /^bj:(hit|std|dbl):([a-f0-9]{8})$/;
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
function total(hand) {
  let sum = 0; let aces = 0;
  for (const c of hand) {
    if (c.r === 'A') { aces++; sum += 11; } else sum += ['J', 'Q', 'K'].includes(c.r) ? 10 : Number(c.r);
  }
  while (sum > 21 && aces > 0) { sum -= 10; aces--; }
  return sum;
}
const isBlackjack = (hand) => hand.length === 2 && total(hand) === 21;
const show = (hand) => hand.map((c) => `\`${c.r}${c.s}\``).join(' ');

// ---------- parties ----------
const games = new Map();
let seq = 0;
const newId = () => (Date.now().toString(16) + (seq++).toString(16)).slice(-8).padStart(8, '0');
function resetForTests() { games.clear(); seq = 0; }
const get = (id) => games.get(id) || null;
const busy = (userId) => [...games.values()].some((g) => g.userId === userId);

function start({ userId, channelId, bet, now = Date.now(), deck = newDeck() }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (busy(userId)) return { ok: false, reason: 'busy' };
  const id = newId();
  const held = economy.hold(userId, id, bet);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance };
  const g = { id, userId, channelId, bet, deck, player: [deck.pop(), deck.pop()], dealer: [deck.pop(), deck.pop()], state: 'playing', doubled: false, deadline: now + ACTION_MS, message: null, result: null };
  games.set(id, g);
  if (isBlackjack(g.player) || isBlackjack(g.dealer)) settle(g);
  return { ok: true, game: g };
}

// Règle la partie : le croupier joue si besoin, on paie, on libère la mise.
function settle(g, timeout = false) {
  const pt = total(g.player);
  let outcome; let payout;
  if (isBlackjack(g.player) && isBlackjack(g.dealer)) { outcome = 'push'; payout = g.bet; }
  else if (isBlackjack(g.player)) { outcome = 'blackjack'; payout = g.bet + Math.floor(g.bet * 1.5); }
  else if (isBlackjack(g.dealer)) { outcome = 'lose'; payout = 0; }
  else if (pt > 21) { outcome = 'bust'; payout = 0; }
  else {
    while (total(g.dealer) < 17) g.dealer.push(g.deck.pop());
    const dt = total(g.dealer);
    if (dt > 21 || pt > dt) { outcome = 'win'; payout = g.bet * 2; }
    else if (pt === dt) { outcome = 'push'; payout = g.bet; }
    else { outcome = 'lose'; payout = 0; }
  }
  const balance = payout ? economy.credit(g.userId, payout) : economy.balance(g.userId);
  economy.release(g.id);
  games.delete(g.id);
  g.state = 'done';
  g.result = { outcome, payout, net: payout - g.bet, balance, timeout };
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
  g.player.push(g.deck.pop());
  if (total(g.player) >= 21) settle(g); else g.deadline = now + ACTION_MS;
  return { ok: true, game: g };
}
function stand(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  settle(c.game);
  return { ok: true, game: c.game };
}
function double(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  if (g.player.length !== 2 || g.doubled) return { ok: false, reason: 'cant' };
  const more = economy.addToHold(userId, g.id, g.bet);
  if (!more.ok) return { ok: false, reason: 'funds', balance: more.balance };
  g.bet *= 2; g.doubled = true;
  g.player.push(g.deck.pop());
  settle(g);
  return { ok: true, game: g };
}
// Délai dépassé : on reste (le croupier joue).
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

const handLine = (label, hand, hidden = false) => (hidden
  ? `**${label}** · ${total(hand.slice(0, 1))} + ?\n${show(hand.slice(0, 1))} \`?\``
  : `**${label}** · ${total(hand)}\n${show(hand)}`);

function buttons(g) {
  const canDouble = g.player.length === 2 && economy.balance(g.userId) >= g.bet;
  return [{ type: 1, components: [
    { type: 2, style: 1, label: 'Tirer', emoji: { name: '🃏' }, custom_id: `bj:hit:${g.id}` },
    { type: 2, style: 3, label: 'Rester', emoji: { name: '✋' }, custom_id: `bj:std:${g.id}` },
    { type: 2, style: 2, label: `Doubler (${fmt(g.bet)})`, emoji: { name: '⏫' }, custom_id: `bj:dbl:${g.id}`, disabled: !canDouble },
  ] }];
}

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g, rand);
  return {
    content: '',
    embeds: [{
      color: COLOR.table,
      title: `🃏 Blackjack · mise ${economy.CHIP} ${fmt(g.bet)}`,
      description: [
        `Partie de <@${g.userId}>`,
        handLine('Croupier', g.dealer, true),
        handLine('Toi', g.player),
        `Tire, reste ou double. ⏱️ Fin du tour <t:${Math.floor(g.deadline / 1000)}:R>`,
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
  const net = r.net > 0 ? `**+${fmt(r.net)}**` : r.net < 0 ? `**-${fmt(-r.net)}**` : '**±0**';
  return {
    content: '',
    embeds: [{
      color: COLOR[r.outcome === 'bust' ? 'lose' : r.outcome],
      title: TITLE[r.outcome],
      description: [
        `Partie de <@${g.userId}>`,
        handLine('Croupier', g.dealer),
        handLine('Toi', g.player),
        phrase,
        `${economy.CHIP} Mise ${fmt(g.bet)}${g.doubled ? ' (doublée)' : ''} → ${net}\nSolde : **${fmt(r.balance)}** jetons`,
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
  newDeck, total, isBlackjack, start, get, busy, hit, stand, double, sweep, resetForTests, gameMessage, resultMessage, commandPayload,
};
