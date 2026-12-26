'use strict';
// /blackjack mise:<ROY> : une partie contre le croupier (le bot), jouée dans le salon avec des boutons.
// Règles : le croupier tire à 16 et sur 17 souple (un as compté 11), s'arrête sur les autres 17 (demandé par le créateur le
// 23 déc. 2026 : en restant sur tous les 17, le jeu rendait plus que la mise à qui jouait parfaitement) ; blackjack payé 3:2 ; victoire 1:1 ; égalité = mise rendue ;
// doubler avec les deux premières cartes d'une main (une seule carte puis on reste) ; séparer deux cartes de même valeur
// (une seule séparation, mise égale sur la 2e main, doubler permis ensuite, un 21 après séparation paie 1:1 ; après une
// séparation d'as, une seule carte par main) ; pas d'assurance.
// Comme un vrai croupier, il joue carte par carte quand les mains sont finies : il retourne sa carte cachée, puis tire une
// carte par seconde (DEALER_STEP_MS, avancé par sweep) jusqu'à 17 dur ou 18 et plus.
// La mise est débitée au départ (economy.hold) et le paiement se règle à la fin. Les parties vivent en mémoire.
// Pas de modèle, pas de Discord ici : slash_handlers.js applique les messages.
const crypto = require('crypto');
const { WEB, newId, createTable } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'blackjack';
const BUTTON_RE = /^bj:(hit|std|dbl|spl|again|other):([a-f0-9]{8})$/;
const MODAL_RE = /^bj:mod:([a-f0-9]{8})$/;
const FINISHED_MS = 30 * 60_000; // durée pendant laquelle « Rejouer » reste possible
const MIN_BET = 0; // 0 : partie pour le fun, sans ROY en jeu (demandé par le créateur le 22 déc. 2026)
const MAX_BET = 10_000;
const ACTION_MS = 120_000;
const COOLDOWN_MS = 5_000;
const DEALER_STEP_MS = 1_000; // pause entre deux gestes du croupier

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
// Main « souple » : un as compte encore pour 11.
const isSoft = (hand) => hand.some((c) => c.r === 'A') && hand.reduce((sum, c) => sum + (c.r === 'A' ? 1 : cardValue(c)), 0) + 10 <= 21;
// Le croupier s'arrête à 18 et plus, ou à 17 sans as compté 11 ; il tire sur 17 souple.
const dealerStands = (hand) => total(hand) > 17 || (total(hand) === 17 && !isSoft(hand));

// ---------- parties ----------
// g.hands : une main (ou deux après séparation) { cards, bet, doubled, locked } ; g.active : la main en cours.
const table = createTable((g) => [g.userId]); // id -> partie (src/game_table.js)
const games = table.games;
const { get, busy, of, live } = table;
economy.onVoid(COMMAND_NAME, (id) => games.delete(id)); // mise finalement refusée par la caisse
// Partie jamais affichée (Discord a refusé le message) : mise rendue, comme si elle n'avait pas commencé.
function abort(id, userId) {
  const g = games.get(id);
  if (!g || g.userId !== userId || g.state === 'done') return { ok: false };
  economy.refund(g.id); games.delete(g.id);
  return { ok: true };
}
const finished = new Map(); // id -> { userId, channelId, bet, at } : parties terminées qu'on peut rejouer
function resetForTests() { table.reset(); finished.clear(); shoe.length = 0; }
const cur = (g) => g.hands[g.active];
const totalBet = (g) => g.hands.reduce((s, h) => s + h.bet, 0);

// Sabot : un vrai jeu de 52 cartes partagé entre les parties, remélangé quand il reste moins de RESHUFFLE_AT cartes.
// Comme à une vraie table, les cartes encore devant les joueurs des parties en cours ne reviennent pas dans le sabot remélangé.
const RESHUFFLE_AT = 20;
const shoe = [];
function freshShoe() {
  const inPlay = new Set();
  for (const g of games.values()) for (const c of [...g.dealer, ...g.hands.flatMap((h) => h.cards)]) inPlay.add(c.r + c.s);
  return newDeck().filter((c) => !inPlay.has(c.r + c.s));
}
const draw = (deck) => { if (!deck.length) deck.push(...freshShoe()); return deck.pop(); };
function start({ userId, channelId, bet, now = Date.now(), deck = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  if (busy(userId)) return { ok: false, reason: 'busy' };
  // La banque doit pouvoir payer un blackjack (3:2) ; doubler ou séparer demandent ensuite qu'elle couvre toute la mise.
  if (economy.maxWin() < Math.floor(bet * 1.5)) return { ok: false, reason: 'bank' };
  const id = newId();
  const held = economy.hold(userId, id, bet, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  let reshuffled = false;
  if (!deck) {
    if (shoe.length < RESHUFFLE_AT) { shoe.length = 0; shoe.push(...freshShoe()); reshuffled = true; }
    deck = shoe;
  }
  const g = { id, userId, channelId, deck, baseBet: bet, hands: [{ cards: [draw(deck), draw(deck)], bet, doubled: false, locked: false }], active: 0, dealer: [draw(deck), draw(deck)], reshuffled, state: 'playing', deadline: now + ACTION_MS, message: null, result: null };
  games.set(id, g);
  if (isBlackjack(g.hands[0].cards) || isBlackjack(g.dealer)) settle(g);
  return { ok: true, game: g };
}

// Passe à la main suivante ; saute celles qui n'ont plus rien à jouer (21, main verrouillée). Fin des mains : le croupier joue.
function advance(g, now = Date.now(), moved = true) {
  if (moved) g.active++;
  while (g.active < g.hands.length && (total(cur(g).cards) >= 21 || cur(g).locked)) g.active++;
  if (g.active >= g.hands.length) endHands(g, now); else g.deadline = now + ACTION_MS;
}
// Mains finies : s'il en reste une sous 22, le croupier joue à son rythme (état « dealer ») ; sinon on règle tout de suite.
function endHands(g, now = Date.now(), timeout = false) {
  if (!g.hands.some((h) => total(h.cards) <= 21)) return settle(g, timeout);
  g.active = g.hands.length;
  g.state = 'dealer'; g.revealed = false; g.timedOut = timeout; g.dealerAt = now + DEALER_STEP_MS;
  return g;
}
// Un geste du croupier : retourner sa carte cachée, puis tirer une carte ; arrêté (dealerStands), la partie se règle.
function dealerStep(g, now = Date.now()) {
  if (g.revealed) g.dealer.push(draw(g.deck)); else g.revealed = true;
  if (dealerStands(g.dealer)) return settle(g, g.timedOut);
  g.dealerAt = now + DEALER_STEP_MS;
  return g;
}

// Règle la partie : le croupier joue s'il reste une main vivante, on paie chaque main, on libère la mise.
function settle(g, timeout = false) {
  const natural = g.hands.length === 1 && isBlackjack(g.hands[0].cards);
  const dealerNatural = isBlackjack(g.dealer);
  if (!natural && !dealerNatural && g.hands.some((h) => total(h.cards) <= 21)) {
    while (!dealerStands(g.dealer)) g.dealer.push(draw(g.deck));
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
  const due = results.reduce((s, r) => s + r.payout, 0);
  // La banque encaisse la mise et paie (au plus ce qu'elle a).
  const { payout, balance, capped } = economy.settle(g.userId, g.id, due, COMMAND_NAME);
  const net = payout - totalBet(g);
  economy.recordCasino(g.userId, COMMAND_NAME, totalBet(g), payout, null, g.channelId === WEB);
  games.delete(g.id);
  finished.set(g.id, { userId: g.userId, channelId: g.channelId, bet: g.baseBet, at: Date.now() });
  g.state = 'done';
  const outcome = results.length === 1 ? results[0].outcome : (net > 0 ? 'win' : net < 0 ? 'lose' : 'push');
  g.result = { outcome, payout, net, balance, timeout, hands: results, due: capped ? due : null };
  return g;
}

function check(id, userId) {
  const g = get(id);
  if (!g || g.state === 'done') return { ok: false, reason: 'gone' };
  if (g.state === 'dealer') return { ok: false, reason: 'dealer' };
  if (g.userId !== userId) return { ok: false, reason: 'not_player' };
  return { ok: true, game: g };
}
function hit(id, userId, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  cur(g).cards.push(draw(g.deck));
  if (total(cur(g).cards) >= 21) advance(g, now); else g.deadline = now + ACTION_MS;
  return { ok: true, game: g };
}
function stand(id, userId, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  advance(c.game, now);
  return { ok: true, game: c.game };
}
const canDouble = (g) => cur(g).cards.length === 2 && !cur(g).doubled && !cur(g).locked;
// Doubler ou séparer : la banque doit pouvoir payer le gain de toute la mise, rallonge comprise.
const bankCovers = (g) => economy.maxWin() >= totalBet(g) + cur(g).bet;
function double(id, userId, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game; const h = cur(g);
  if (!canDouble(g)) return { ok: false, reason: 'cant' };
  if (!bankCovers(g)) return { ok: false, reason: 'bank' };
  const more = economy.hold(userId, g.id, h.bet, COMMAND_NAME);
  if (!more.ok) return { ok: false, reason: 'funds', balance: more.balance, need: h.bet };
  h.bet *= 2; h.doubled = true;
  h.cards.push(draw(g.deck));
  advance(g, now);
  return { ok: true, game: g };
}
// Séparer : deux cartes de même valeur, une seule fois ; la 2e main reçoit la même mise.
const canSplit = (g) => g.hands.length === 1 && g.hands[0].cards.length === 2 && cardValue(g.hands[0].cards[0]) === cardValue(g.hands[0].cards[1]);
function split(id, userId, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  if (!canSplit(g)) return { ok: false, reason: 'cant' };
  if (!bankCovers(g)) return { ok: false, reason: 'bank' };
  const bet = g.hands[0].bet;
  const more = economy.hold(userId, g.id, bet, COMMAND_NAME);
  if (!more.ok) return { ok: false, reason: 'funds', balance: more.balance, need: bet };
  const [a, b] = g.hands[0].cards;
  const aces = a.r === 'A';
  g.hands = [
    { cards: [a, draw(g.deck)], bet, doubled: false, locked: aces },
    { cards: [b, draw(g.deck)], bet, doubled: false, locked: aces },
  ];
  g.active = 0;
  advance(g, now, false);
  return { ok: true, game: g };
}
// Rejouer depuis un message de fin : même mise, ou une autre (bet). Seul le joueur de la partie peut le faire.
function replay(id, userId, bet = null) {
  const f = finished.get(id);
  if (!f) return { ok: false, reason: 'gone' };
  if (f.userId !== userId) return { ok: false, reason: 'not_player' };
  const res = start({ userId, channelId: f.channelId, bet: bet ?? f.bet });
  if (res.ok) finished.delete(id);
  return res;
}
// Texte saisi dans la fenêtre « Autre mise » (voir economy.parseBet), « max » plafonné à MAX_BET.
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
// Gestes du croupier, et délai dépassé : on reste partout (le croupier joue). Renvoie les parties dont l'affichage change.
function sweep(now = Date.now()) {
  const out = [];
  for (const [id, f] of finished) if (now - f.at > FINISHED_MS) finished.delete(id);
  for (const g of [...games.values()]) {
    if (g.state === 'dealer' && now >= g.dealerAt) out.push(dealerStep(g, now));
    else if (g.state === 'playing' && now >= g.deadline) out.push(endHands(g, now, true));
  }
  return out;
}

// ---------- emojis d'application ----------
// Les cartes (assets/cards/<clé>.png) sont publiées avec scripts/duel_emojis.js ; sans elles, texte `A♠`.
const SUIT_KEY = { '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c' };
const cardKey = (c) => `c_${c.r.toLowerCase()}_${SUIT_KEY[c.s]}`;
const EMOJI_KEYS = ['c_back', 'c_rouge', ...SUITS.flatMap((s) => RANKS.map((r) => cardKey({ r, s })))];
const cardIcon = (c) => appEmojis.markup(cardKey(c), `\`${c.r}${c.s}\``);
const backIcon = () => appEmojis.markup('c_back', '`?`');
const chip = economy.coin;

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
const TITLE = { win: '🏆 Gagné', blackjack: '🃏 BLACKJACK', push: '🤝 Égalité', lose: '💀 Perdu', bust: '💥 Sauté' };
const HAND_END = { win: '🏆', blackjack: '🃏', push: '🤝', lose: '💀', bust: '💥' };
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const score = (hand) => `${total(hand)}${isSoft(hand) ? ' *(souple)*' : ''}`;

// Carte rouge : sous le seuil, la prochaine partie remélange le sabot.
const redCard = (g) => (g.deck.length < RESHUFFLE_AT ? `${appEmojis.markup('c_rouge', '🟥')} **Carte rouge !** Le sabot sera remélangé à la prochaine partie.` : null);
const sabot = (g) => `🂠 Sabot : ${g.deck.length}/52 cartes${g.reshuffled ? ' (remélangé)' : ''}`;

function dealerLine(g, hidden) {
  return hidden
    ? `**Croupier** · ${total(g.dealer.slice(0, 1))}\n${cardIcon(g.dealer[0])} ${backIcon()}`
    : `**Croupier** · ${score(g.dealer)}\n${g.dealer.map(cardIcon).join(' ')}`;
}
function playerLines(g, done) {
  const multi = g.hands.length > 1;
  return g.hands.map((h, i) => {
    const label = multi ? `Main ${i + 1}` : 'Toi';
    const mark = !done && multi && i === g.active ? '▶ ' : '';
    const tail = done ? ` · ${HAND_END[g.result.hands[i].outcome]} **${signed(g.result.hands[i].net)}**` : (multi ? ` · mise ${fmt(h.bet)}` : '');
    return `${mark}**${label}** · ${score(h.cards)}${tail}\n${h.cards.map(cardIcon).join(' ')}`;
  }).join('\n\n');
}

function buttons(g, bal) {
  if (g.state === 'dealer') {
    return [{ type: 1, components: [
      { type: 2, style: 1, label: 'Tirer', emoji: { name: '🃏' }, custom_id: `bj:hit:${g.id}`, disabled: true },
      { type: 2, style: 3, label: 'Rester', emoji: { name: '✋' }, custom_id: `bj:std:${g.id}`, disabled: true },
    ] }];
  }
  const h = cur(g);
  const covered = bankCovers(g);
  const row = [
    { type: 2, style: 1, label: 'Tirer', emoji: { name: '🃏' }, custom_id: `bj:hit:${g.id}` },
    { type: 2, style: 3, label: 'Rester', emoji: { name: '✋' }, custom_id: `bj:std:${g.id}` },
    { type: 2, style: 2, label: `Doubler (${fmt(h.bet)})`, emoji: { name: '⏫' }, custom_id: `bj:dbl:${g.id}`, disabled: !canDouble(g) || bal < h.bet || !covered },
  ];
  if (canSplit(g)) row.push({ type: 2, style: 2, label: `Séparer (${fmt(h.bet)})`, emoji: { name: '✂️' }, custom_id: `bj:spl:${g.id}`, disabled: bal < h.bet || !covered });
  return [{ type: 1, components: row }];
}
// Fin de partie : rejouer la même mise, ou choisir une autre mise dans une fenêtre de saisie.
function replayButtons(g) {
  const bet = g.baseBet;
  const bal = g.result.balance;
  return [{ type: 1, components: [
    { type: 2, style: 3, label: `Rejouer (${fmt(bet)})`, emoji: { name: '🔁' }, custom_id: `bj:again:${g.id}`, disabled: bal < bet },
    { type: 2, style: 2, label: 'Autre mise', emoji: { name: '🎚️' }, custom_id: `bj:other:${g.id}` },
    ...economy.loanButtons(g.userId, 'jeu'),
    ...economy.siteButtons('blackjack'),
  ] }];
}

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g, rand);
  const multi = g.hands.length > 1;
  const bal = economy.balance(g.userId);
  const dealing = g.state === 'dealer';
  const turn = dealing
    ? (g.revealed ? `🎴 Le croupier a **${total(g.dealer)}**, il tire…` : '🎴 Le croupier retourne sa carte…')
    : `${multi ? `Joue la main ${g.active + 1}.` : 'Tire, reste, double ou sépare.'} ⏱️ Fin du tour <t:${Math.floor(g.deadline / 1000)}:R>`;
  return {
    content: '',
    embeds: [{
      color: COLOR.table,
      title: '🃏 Blackjack',
      description: [
        `Partie de <@${g.userId}>`,
        dealerLine(g, !(dealing && g.revealed)),
        playerLines(g, false),
        `${chip()} Mise **${fmt(totalBet(g))}** · Solde **${fmt(bal)}**`,
        redCard(g),
        turn,
      ].filter(Boolean).join('\n\n'),
      footer: { text: `${sabot(g)} · blackjack payé 3:2 · le croupier tire à 16 et sur 17 souple` },
    }],
    components: buttons(g, bal),
    allowed_mentions: NO_PING,
  };
}

// Phrase de fin de partie, la même ici et sur le site.
const phrase = (g, rand = Math.random) => pick(g.result.timeout && g.result.outcome !== 'win' ? PHRASES.timeout : PHRASES[g.result.outcome], rand);
function resultMessage(g, rand = Math.random) {
  const r = g.result;
  const doubled = g.hands.some((h) => h.doubled);
  return {
    content: '',
    embeds: [{
      color: COLOR[r.outcome === 'bust' ? 'lose' : r.outcome],
      title: `${TITLE[r.outcome]} · ${signed(r.net)}`,
      description: [
        `Partie de <@${g.userId}>`,
        dealerLine(g, false),
        playerLines(g, true),
        `*${phrase(g, rand)}*`,
        redCard(g),
        `${chip()} Mise **${fmt(totalBet(g))}**${doubled ? ' (doublée)' : ''} → **${signed(r.net)}** · Solde **${fmt(r.balance)}**`,
        economy.brokeText(g.userId),
        r.due ? economy.cappedLine(r.due, r.payout) : null,
      ].filter(Boolean).join('\n\n'),
      footer: { text: sabot(g) },
    }],
    components: replayButtons(g),
    allowed_mentions: NO_PING,
  };
}

// Fenêtre de saisie de « Autre mise » (custom_id bj:mod:<id>), pré-remplie avec la dernière mise.
function betModal(id, userId) {
  const f = finished.get(id);
  if (!f || f.userId !== userId) return null;
  return {
    custom_id: `bj:mod:${id}`,
    title: 'Blackjack · autre mise',
    components: [{ type: 1, components: [{
      type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12,
      label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(f.bet),
    }] }],
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Une partie de blackjack contre le croupier, avec tes ${economy.UNIT}`,
    dm_permission: false,
    options: [{ type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET }],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MIN_BET, MAX_BET, COOLDOWN_MS, ACTION_MS, DEALER_STEP_MS, EMOJI_KEYS,
  newDeck, total, isSoft, isBlackjack, totalBet, canDouble, canSplit, start, abort, get, busy, of, live, hit, stand, double, split, dealerStep, replay, parseBet, sweep, resetForTests,
  cardIcon, backIcon, phrase, gameMessage, resultMessage, betModal, commandPayload,
};
