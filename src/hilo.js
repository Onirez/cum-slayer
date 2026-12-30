'use strict';
// /hilo mise:<ROY> (« Plus haut ou plus bas », demandé par le créateur le 27 déc. 2026) : une carte est retournée, le joueur dit si
// la suivante sera plus haute ou plus basse (égal compris ; sur un as, « plus haut » est strict et l'autre choix est « même » ;
// sur un roi, l'inverse). Chaque bonne réponse multiplie le gain par 13 / cartes gagnantes ; on encaisse quand on veut, une
// mauvaise fait tout perdre. Cartes tirées une à une, indépendantes (rien à compter). ×0,97 une seule fois pour la maison : 97 %
// des mises rendues quelle que soit la façon de jouer. Gain plafonné, encaissé d'office. La mise est débitée au départ
// (economy.hold), remboursée si le pont redémarre. Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const { WEB, newId, createTable } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'hilo';
const BUTTON_RE = /^hl:(up|down|cash|again|other):([a-f0-9]{8})$/;
const MODAL_RE = /^hl:mod:([a-f0-9]{8})$/;
const MAX_STEPS = 30;
const MIN_BET = 0;
const MAX_BET = 10_000;
const MAX_PAYOUT = 250_000;
const HOUSE = 0.97;
const ACTION_MS = 120_000;
const FINISHED_MS = 30 * 60_000;
const COOLDOWN_MS = 5_000;
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']; // l'as est la plus basse
const SUITS = ['♠', '♥', '♦', '♣'];
const rank = (c) => RANKS.indexOf(c.r) + 1;
const drawCard = () => ({ r: RANKS[crypto.randomInt(13)], s: SUITS[crypto.randomInt(4)] });
// Nombre de rangs (sur 13) qui donnent raison.
const wins = (c, side) => (side === 'up' ? (rank(c) === 1 ? 12 : 14 - rank(c)) : rank(c) === 13 ? 12 : rank(c));
const hits = (from, to, side) => (side === 'up' ? (rank(from) === 1 ? rank(to) > 1 : rank(to) >= rank(from)) : (rank(from) === 13 ? rank(to) < 13 : rank(to) <= rank(from)));
const choice = (c, side) => (side === 'up' ? (rank(c) === 1 ? 'Plus haut' : rank(c) === 13 ? 'Même' : 'Plus haut ou égal') : rank(c) === 13 ? 'Plus bas' : rank(c) === 1 ? 'Même' : 'Plus bas ou égal');
const EMOJI_KEYS = []; // les cartes du blackjack

const table = createTable((g) => [g.userId]);
const games = table.games;
const { get, busy, of, live } = table;
economy.onVoid(COMMAND_NAME, (id) => games.delete(id));
function abort(id, userId) {
  const g = games.get(id);
  if (!g || g.userId !== userId || g.state === 'done') return { ok: false };
  economy.refund(g.id); games.delete(g.id);
  return { ok: true };
}
const finished = new Map(); // id -> { userId, channelId, bet, at }
function resetForTests() { table.reset(); finished.clear(); }

const current = (g) => g.cards[g.cards.length - 1];
// Multiplicateur après les réponses déjà bonnes (arrondi au centième inférieur, comme l'affichage) ; extra : une de plus.
const multiplier = (g, extra = null) => (g.picks.length || extra ? Math.floor(HOUSE * g.odds * (extra ? 13 / wins(current(g), extra) : 1) * 100 + 1e-9) / 100 : 1);
const cashValue = (g, extra = null) => Math.min(g.cap, Math.floor(g.bet * multiplier(g, extra) + 1e-9));

// Le plus petit premier gain possible : la seule mise que la banque refuse au départ est celle qui le dépasse.
const maxStake = () => economy.maxStake(Math.floor(HOUSE * (13 / 12) * 100) / 100, MAX_BET);

// next : cartes imposées (tests).
function start({ userId, channelId, bet, now = Date.now(), next = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  if (busy(userId)) return { ok: false, reason: 'busy' };
  const cap = bet > 0 ? Math.min(MAX_PAYOUT, economy.maxWin() + bet) : MAX_PAYOUT;
  if (bet > 0 && cap < Math.floor(bet * Math.floor(HOUSE * (13 / 12) * 100) / 100)) return { ok: false, reason: 'bank' };
  const id = newId();
  const held = economy.hold(userId, id, bet, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  const queue = next ? [...next] : [];
  const g = { id, userId, channelId, bet, cap, queue, cards: [queue.shift() || drawCard()], picks: [], odds: 1, state: 'playing', deadline: now + ACTION_MS, message: null, result: null };
  games.set(id, g);
  return { ok: true, game: g };
}

// outcome 'cash', 'cap' (plafond ou MAX_STEPS), 'lose', 'refund' (délai dépassé sans avoir joué).
function settle(g, outcome, { timeout = false } = {}) {
  const mult = g.bet ? Math.min(multiplier(g), g.cap / g.bet) : multiplier(g); // au plafond, ce qui est vraiment payé
  const due = outcome === 'lose' ? 0 : outcome === 'refund' ? g.bet : cashValue(g);
  const { payout, balance, capped } = economy.settle(g.userId, g.id, due, COMMAND_NAME);
  const jackpots = outcome === 'refund' ? [] : economy.recordCasino(g.userId, COMMAND_NAME, g.bet, payout, mult, g.channelId);
  games.delete(g.id);
  finished.set(g.id, { userId: g.userId, channelId: g.channelId, bet: g.bet, at: Date.now() });
  g.state = 'done';
  g.result = { outcome, payout, net: payout - g.bet, balance: jackpots.length ? economy.balance(g.userId) : balance, jackpots, timeout, mult, due: capped ? due : null };
  return g;
}

function check(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  if (g.userId !== userId) return { ok: false, reason: 'not_player' };
  return { ok: true, game: g };
}
function guess(id, userId, side, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  if (side !== 'up' && side !== 'down') return { ok: false, reason: 'cant' };
  const from = current(g);
  const to = g.queue.shift() || drawCard();
  const good = hits(from, to, side);
  if (good) g.odds *= 13 / wins(from, side);
  g.cards.push(to);
  if (!good) return { ok: true, game: settle(g, 'lose') };
  g.picks.push(side);
  if (g.picks.length >= MAX_STEPS || economy.atCap(cashValue(g), g.cap)) settle(g, 'cap');
  else g.deadline = now + ACTION_MS;
  return { ok: true, game: g };
}
function cashOut(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  if (!c.game.picks.length) return { ok: false, reason: 'cant' };
  return { ok: true, game: settle(c.game, 'cash') };
}
function replay(id, userId, bet = null) {
  const f = finished.get(id);
  if (!f) return { ok: false, reason: 'gone' };
  if (f.userId !== userId) return { ok: false, reason: 'not_player' };
  const res = start({ userId, channelId: f.channelId, bet: bet ?? f.bet });
  if (res.ok) finished.delete(id);
  return res;
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
function sweep(now = Date.now()) {
  const out = [];
  for (const [id, f] of finished) if (now - f.at > FINISHED_MS) finished.delete(id);
  for (const g of [...games.values()]) if (now >= g.deadline) out.push(settle(g, g.picks.length ? 'cash' : 'refund', { timeout: true }));
  return out;
}

// ---------- messages ----------
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const x = (m) => `×${m.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const SUIT_KEY = { '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c' };
const icon = (c) => appEmojis.markup(`c_${c.r.toLowerCase()}_${SUIT_KEY[c.s]}`, `\`${c.r}${c.s}\``);
const COLOR = { playing: 0x5865f2, cash: 0x57f287, cap: 0xfee75c, lose: 0xed4245, refund: 0x4f545c };
const TITLE = { cash: '💰 Encaissé', cap: '💰 Plafond atteint', lose: '💀 Raté', refund: '⏱️ Partie annulée' };
const PHRASES = {
  cash: ['Tu t\'arrêtes là. Pour une fois que tu réfléchis.', 'Encaissé. La carte suivante, tu ne la sauras jamais.'],
  cap: ['Plafond atteint : la banque retire le paquet.'],
  lose: ['Raté. La carte s\'est moquée de toi.', 'Il fallait encaisser. Évidemment.', 'Une chance sur deux et tu trouves la mauvaise.'],
  refund: ['Tu n\'as rien choisi, je te rends ta mise.'],
  timeout: ['Tu t\'es figé, j\'ai encaissé pour toi.'],
};
// Une seule suite de cartes en grand, les 12 dernières (demandé par le créateur le 29 déc. 2026, la carte en cours était en double) :
// la nouvelle s'ajoute à droite, et pendant la partie le dos qui la suit montre sur laquelle on mise.
const SHOWN = 12;
const trail = (g) => `# ${g.cards.length > SHOWN ? '… ' : ''}${[...g.cards.slice(-SHOWN).map(icon), ...(g.state === 'done' ? [] : [appEmojis.markup('c_back', '`?`')])].join(' ')}`;

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g, rand);
  const steps = g.picks.length;
  const now = cashValue(g);
  const c = current(g);
  return {
    content: '',
    embeds: [{
      color: COLOR.playing,
      title: '🔼 Plus haut ou plus bas',
      description: [
        `Partie de <@${g.userId}>\nMise ${economy.money(g.bet)}`,
        trail(g),
        steps ? `💰 **${x(multiplier(g))}** en cours` : '💰 La carte suivante : plus haute, ou plus basse ?',
        `🔼 ${choice(c, 'up')} : **${x(multiplier(g, 'up'))}** · ${wins(c, 'up')} cartes sur 13\n🔽 ${choice(c, 'down')} : **${x(multiplier(g, 'down'))}** · ${wins(c, 'down')} cartes sur 13`,
        `⏱️ Fin du tour <t:${Math.floor(g.deadline / 1000)}:R>`,
        economy.jackpotLine(g.bet),
      ].filter(Boolean).join('\n'),
      footer: { text: `L'as est la plus basse · gain plafonné à ${fmt(g.cap)} ${economy.UNIT}` },
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 1, label: choice(c, 'up'), emoji: { name: '🔼' }, custom_id: `hl:up:${g.id}` },
      { type: 2, style: 1, label: choice(c, 'down'), emoji: { name: '🔽' }, custom_id: `hl:down:${g.id}` },
      { type: 2, style: 3, label: steps ? `Encaisser ${fmt(now)}` : 'Encaisser', emoji: { name: '💰' }, custom_id: `hl:cash:${g.id}`, disabled: !steps },
    ] }],
    allowed_mentions: NO_PING,
  };
}

const phrase = (g, rand = Math.random) => pick(g.result.timeout && g.result.outcome === 'cash' ? PHRASES.timeout : PHRASES[g.result.outcome], rand);
function resultMessage(g, rand = Math.random) {
  const r = g.result;
  const broke = economy.brokeText(g.userId);
  const n = g.picks.length;
  return {
    content: '',
    embeds: [{
      color: COLOR[r.outcome],
      title: TITLE[r.outcome],
      description: [
        economy.jackpotWonLine(r.jackpots),
        economy.netLine(r.net),
        `Partie de <@${g.userId}> · ${n} bonne${n > 1 ? 's' : ''} réponse${n > 1 ? 's' : ''}${r.outcome === 'lose' || r.outcome === 'refund' ? '' : ` (${x(r.mult)})`}`,
        trail(g),
        `*${phrase(g, rand)}*`,
        `Mise **${fmt(g.bet)}** ${economy.UNIT} → **${signed(r.net)}** ${economy.UNIT}\nSolde ${economy.money(r.balance)}${broke ? `\n${broke}` : ''}${r.due ? `\n${economy.cappedLine(r.due, r.payout)}` : ''}`,
        economy.jackpotLine(g.bet),
      ].filter(Boolean).join('\n'),
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: `Rejouer (${fmt(g.bet)})`, emoji: { name: '🔁' }, custom_id: `hl:again:${g.id}`, disabled: r.balance < g.bet },
      { type: 2, style: 2, label: 'Autre mise', emoji: { name: '🎚️' }, custom_id: `hl:other:${g.id}` },
      ...economy.loanButtons(g.userId, 'jeu'),
      ...economy.siteButtons('hilo'),
    ] }],
    allowed_mentions: NO_PING,
  };
}

// Fenêtre « Autre mise » (custom_id hl:mod:<id>), pré-remplie avec la mise de la dernière partie.
function betModal(id, userId) {
  const f = finished.get(id);
  if (!f || f.userId !== userId) return null;
  return {
    custom_id: `hl:mod:${id}`,
    title: 'Plus haut ou plus bas · autre mise',
    components: [{ type: 1, components: [{ type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12, label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(f.bet) }] }],
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Plus haut ou plus bas : devine la carte suivante et encaisse quand tu veux`,
    dm_permission: false,
    options: [{ type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET }],
  };
}

module.exports = { maxStake,
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MAX_STEPS, MIN_BET, MAX_BET, MAX_PAYOUT, ACTION_MS, COOLDOWN_MS, EMOJI_KEYS, RANKS,
  wins, hits, choice, multiplier, cashValue, current, start, abort, get, busy, of, live, guess, cashOut, replay, parseBet, sweep, resetForTests,
  phrase, gameMessage, resultMessage, betModal, commandPayload,
};
