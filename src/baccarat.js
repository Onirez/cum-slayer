'use strict';
// /baccarat mise pari (demandé par le créateur le 27 déc. 2026) : une seule table, la même sur Discord et sur le site
// (site/baccarat.js). On mise sur le joueur (payé ×2), la banque (×1,95) ou l'égalité (×9) ; BET_MS après la première mise, ou dès
// que tous sont prêts, les cartes sortent une à une selon les règles classiques (tirage de la troisième carte compris). Une
// égalité rend les mises posées sur le joueur et sur la banque. Rendu : banque 98,9 %, joueur 98,8 %, égalité 85,9 %.
// Cartes tirées indépendamment les unes des autres (rien à compter), au moment de la donne. Mises débitées tout de suite
// (economy.hold), rendues si le pont redémarre. Une mise que la banque du Royaume ne pourrait pas payer est refusée.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const { newId, WEB } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'baccarat';
const BUTTON_RE = /^bc:(bet|go|clear|again):([a-f0-9]{8})(?::([a-z]+))?$/;
const MODAL_RE = /^bc:mod:([a-f0-9]{8}):([a-z]+)$/;
const MIN_BET = 0;
const MAX_BET = 10_000; // par joueur et par tour, toutes ses mises réunies
const MAX_PLAYERS = 20;
const BET_MS = 20_000;
const CARD_MS = 900; // entre deux cartes retournées
const FINISHED_MS = 30 * 60_000;
const COOLDOWN_MS = 1_000;
const PAST = 12;
const SPOTS = {
  joueur: { name: 'Joueur', icon: '🔵', mult: 2 },
  egalite: { name: 'Égalité', icon: '🟢', mult: 9 },
  banque: { name: 'Banque', icon: '🔴', mult: 1.95 },
};
const OUTCOMES = Object.keys(SPOTS);
const isSpot = (key) => typeof key === 'string' && Object.hasOwn(SPOTS, key);
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];
const drawCard = () => ({ r: RANKS[crypto.randomInt(13)], s: SUITS[crypto.randomInt(4)] });
const value = (c) => (c.r === 'A' ? 1 : ['10', 'J', 'Q', 'K'].includes(c.r) ? 0 : Number(c.r));
const total = (hand) => hand.reduce((t, c) => t + value(c), 0) % 10;

// La donne complète : order = les cartes dans l'ordre où elles sortent, avec leur camp.
function deal(next = drawCard) {
  const player = []; const banker = []; const order = [];
  const give = (side, hand) => { const c = next(); hand.push(c); order.push({ side, c }); return c; };
  give('joueur', player); give('banque', banker); give('joueur', player); give('banque', banker);
  if (total(player) < 8 && total(banker) < 8) {
    const third = total(player) <= 5 ? value(give('joueur', player)) : null;
    const b = total(banker);
    const draws = third === null ? b <= 5
      : b <= 2 || (b === 3 && third !== 8) || (b === 4 && third >= 2 && third <= 7) || (b === 5 && third >= 4 && third <= 7) || (b === 6 && third >= 6 && third <= 7);
    if (draws) give('banque', banker);
  }
  const winner = total(player) > total(banker) ? 'joueur' : total(banker) > total(player) ? 'banque' : 'egalite';
  return { order, winner };
}

const rounds = new Map(); // id -> tour
const past = []; // derniers résultats, le plus récent d'abord
const lastStake = new Map();
let source = drawCard;
function resetForTests(fn = null) { rounds.clear(); past.length = 0; lastStake.clear(); source = fn || drawCard; }
const get = (id) => rounds.get(id) || null;
const current = () => [...rounds.values()].find((g) => g.state !== 'done') || null;
const holdKey = (g, id) => `${g.id}:${id}`;
const players = (g) => [...g.players.values()];
const entries = (g) => players(g).flatMap((p) => [...p.bets]);
const sum = (list) => list.reduce((t, [, amount]) => t + amount, 0);
// Ce que rend une liste de mises pour un résultat, mise comprise.
const payOf = (key, amount, winner) => (key === winner ? Math.floor(amount * SPOTS[key].mult + 1e-9) : winner === 'egalite' ? amount : 0);
const dueFor = (list, winner) => list.reduce((t, [key, amount]) => t + payOf(key, amount, winner), 0);
const exposure = (list) => Math.max(...OUTCOMES.map((w) => dueFor(list, w))) - sum(list);
function roomFor(key, g = current()) {
  const list = g ? entries(g) : [];
  return Math.max(0, Math.floor((economy.maxWin() + sum(list) - dueFor(list, key)) / (SPOTS[key].mult - 1)));
}

// Miser : bets = [[camp, montant], …], tout ou rien. Rejoint la table, ou en ouvre une dans ce salon (created).
function place({ channelId, userId, bets, web = false, now = Date.now() }) {
  if (!bets.length || !bets.every(([key]) => isSpot(key))) return { ok: false, reason: 'spot' };
  if (!bets.every(([, n]) => Number.isInteger(n) && n >= MIN_BET && n <= MAX_BET)) return { ok: false, reason: 'bet' };
  const stake = sum(bets);
  if (stake > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  const cur = current();
  if (cur && cur.state === 'deal') return { ok: false, reason: 'dealing', game: cur };
  const mine = cur && cur.players.get(userId);
  if (cur && !mine && cur.players.size >= MAX_PLAYERS) return { ok: false, reason: 'full', game: cur };
  if ((mine ? mine.stake : 0) + stake > MAX_BET) return { ok: false, reason: 'max', left: MAX_BET - (mine ? mine.stake : 0) };
  const before = cur ? entries(cur) : [];
  const risk = exposure([...before, ...bets]);
  if (stake > 0 && risk > economy.maxWin() && risk > exposure(before)) return { ok: false, reason: 'bank', room: bets.length === 1 ? roomFor(bets[0][0], cur) : null };
  const g = cur || { id: newId(), channelId, state: 'bets', deadline: now + BET_MS, players: new Map(), order: [], winner: null, shown: 0, message: null, dirty: false, result: null };
  const held = economy.hold(userId, holdKey(g, userId), stake, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: stake };
  if (!cur) rounds.set(g.id, g);
  const p = mine || { id: userId, web, bets: new Map(), stake: 0, ready: false, payout: 0 };
  for (const [key, amount] of bets) p.bets.set(key, (p.bets.get(key) || 0) + amount);
  p.stake += stake; p.ready = false;
  g.players.set(userId, p);
  if (bets.length === 1) lastStake.set(userId, stake);
  g.dirty = Boolean(cur);
  return { ok: true, game: g, created: !cur };
}
function mineIn(id, userId) {
  const g = get(id);
  if (!g || g.state === 'done') return { ok: false, reason: 'gone' };
  if (g.state === 'deal') return { ok: false, reason: 'dealing', game: g };
  const p = g.players.get(userId);
  return p ? { ok: true, game: g, player: p } : { ok: false, reason: 'not_player' };
}
function clear(id, userId, now = Date.now()) {
  const m = mineIn(id, userId);
  if (!m.ok) return m;
  const { game: g } = m;
  economy.refund(holdKey(g, userId));
  g.players.delete(userId); g.dirty = true;
  if (!g.players.size) { g.state = 'done'; g.endedAt = now; g.result = { cancelled: true, by: userId }; } else if (players(g).every((q) => q.ready)) start(g, now);
  return { ok: true, game: g };
}
function ready(id, userId, now = Date.now()) {
  const m = mineIn(id, userId);
  if (!m.ok) return m;
  m.player.ready = true; m.game.dirty = true;
  if (players(m.game).every((p) => p.ready)) start(m.game, now);
  return { ok: true, game: m.game };
}
function again(id, userId, { channelId, web = false, now = Date.now() } = {}) {
  const g = get(id);
  if (!g || g.state !== 'done') return { ok: false, reason: 'gone' };
  const p = g.players.get(userId);
  if (!p) return { ok: false, reason: 'not_player' };
  return place({ channelId: channelId ?? g.channelId, userId, bets: [...p.bets], web, now });
}

function start(g, now) {
  Object.assign(g, deal(source), { state: 'deal', dealAt: now, shown: 0, dirty: true });
  g.deadline = now + (g.order.length + 1) * CARD_MS;
}
function settle(g, now) {
  for (const p of players(g)) {
    const due = dueFor([...p.bets], g.winner);
    const res = economy.settle(p.id, holdKey(g, p.id), due, COMMAND_NAME);
    p.payout = p.stake ? res.payout : 0;
    if (res.capped) p.due = due;
    economy.recordCasino(p.id, COMMAND_NAME, p.stake, p.payout, p.stake ? Math.floor((p.payout / p.stake) * 100) / 100 : null, g.message ? g.channelId : WEB);
  }
  g.state = 'done'; g.endedAt = now; g.shown = g.order.length; g.dirty = true;
  g.result = { winner: g.winner };
  past.unshift(g.winner); past.length = Math.min(past.length, PAST);
}
const shownAt = (g, now) => Math.min(g.order.length, Math.floor((now - g.dealAt) / CARD_MS));
function nextEvent() {
  let at = Infinity;
  for (const g of rounds.values()) {
    if (g.state === 'done') continue;
    at = Math.min(at, g.deadline, g.state === 'deal' && g.shown < g.order.length ? g.dealAt + (g.shown + 1) * CARD_MS : Infinity);
  }
  return at === Infinity ? null : at;
}
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...rounds.values()]) {
    if (g.state === 'done') {
      if (now - g.endedAt > FINISHED_MS) rounds.delete(g.id); else if (g.dirty && (g.message || !g.logged)) out.push(g);
      continue;
    }
    if (g.state === 'bets' && now >= g.deadline) start(g, now);
    else if (g.state === 'deal' && now >= g.deadline) settle(g, now);
    else if (g.state === 'deal' && shownAt(g, now) > g.shown) { g.shown = shownAt(g, now); g.dirty = true; }
    if (g.dirty) out.push(g);
  }
  return out;
}
// Les cartes déjà retournées d'un camp.
const hand = (g, side) => g.order.slice(0, g.shown).filter((o) => o.side === side).map((o) => o.c);

// ---------- messages ----------
const NO_PING = { parse: [] };
const { fmt } = economy;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const SUIT_KEY = { '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c' };
const icon = (c) => appEmojis.markup(`c_${c.r.toLowerCase()}_${SUIT_KEY[c.s]}`, `\`${c.r}${c.s}\``);
const spotText = (key) => `${SPOTS[key].icon} ${SPOTS[key].name}`;
const betsText = (p, winner = null) => [...p.bets].map(([key, amount]) => {
  const text = `${amount ? `${fmt(amount)} ${economy.UNIT} sur ` : ''}${spotText(key)}`;
  return key === winner ? `**${text}**` : text;
}).join(' · ');
const siteTag = (p) => (p.web ? ' 🌐' : '');
const listed = (lines) => (lines.length > 12 ? [...lines.slice(0, 12), `… et ${lines.length - 12} autre(s)`] : lines).join('\n');
const pastText = () => (past.length ? `Derniers : ${past.slice(0, 10).map((w) => SPOTS[w].icon).join(' ')}` : null);
const side = (g, key) => {
  const cards = hand(g, key);
  return `**${spotText(key)}**${cards.length ? ` · ${total(cards)}` : ''}\n# ${cards.length ? cards.map(icon).join(' ') : appEmojis.markup('c_back', '`?`')}`;
};
const PHRASES = {
  joueur: ['Le joueur passe devant. Pas toi, l\'autre.', 'Joueur gagnant. La banque tousse.'],
  banque: ['La banque gagne. Quelle surprise.', 'La banque, encore elle.'],
  egalite: ['Égalité : le coup que personne n\'ose.', 'Personne ne passe. Les mises joueur et banque reviennent.'],
};
function phrase(g, rand = Math.random) { if (!g.said) g.said = pick(PHRASES[g.winner], rand); return g.said; }

const btn = (g, style, label, action, arg, disabled, emoji) => ({ type: 2, style, label, ...(emoji ? { emoji: { name: emoji } } : {}), custom_id: `bc:${action}:${g.id}${arg ? `:${arg}` : ''}`, disabled });
function board(g) {
  const off = g.state === 'deal';
  const actions = g.state === 'done'
    ? (g.result.cancelled ? [] : [btn(g, 3, 'Rejouer mes mises', 'again', null, false, '🔁')])
    : [btn(g, 3, 'Distribuer', 'go', null, off, '🃏'), btn(g, 2, 'Reprendre', 'clear', null, off, '↩️')];
  const last = [...actions, ...economy.siteButtons(COMMAND_NAME).map((b) => ({ ...b, label: 'Sur le site' }))];
  return [
    { type: 1, components: OUTCOMES.map((key) => btn(g, 2, SPOTS[key].name, 'bet', key, off, SPOTS[key].icon)) },
    ...(last.length ? [{ type: 1, components: last }] : []),
  ];
}
const FOOTER = `Joueur ×2 · banque ×1,95 · égalité ×9 · ${MIN_BET} à ${fmt(MAX_BET)} ${economy.UNIT}`;
function gameMessage(g, now = Date.now(), rand = Math.random) {
  const embed = (color, title, lines) => ({ content: '', embeds: [{ color, title, description: lines.filter(Boolean).join('\n'), footer: { text: FOOTER } }], components: board(g), allowed_mentions: NO_PING });
  if (g.state === 'bets') {
    return embed(0x1f7a4d, '🎴 Baccarat', [
      `La donne part <t:${Math.ceil(g.deadline / 1000)}:R>, ou dès que tous les joueurs ont cliqué « Distribuer ».`,
      listed(players(g).map((p) => `${p.ready ? '✅' : '👤'} <@${p.id}>${siteTag(p)} · ${betsText(p)}`)),
      pastText(),
    ]);
  }
  if (g.state === 'deal') {
    return embed(0xfee75c, '🎴 Les cartes sortent…', [side(g, 'joueur'), side(g, 'banque'), listed(players(g).map((p) => `👤 <@${p.id}>${siteTag(p)} · ${betsText(p)}`))]);
  }
  if (g.result.cancelled) return embed(0x4f545c, '🎴 Baccarat · table vide', [`<@${g.result.by}> a repris ses mises. Mise sur un camp pour relancer.`, pastText()]);
  const w = g.result.winner;
  const rows = players(g).map((p) => `${p.payout > p.stake ? '🏆' : p.stake && p.payout === p.stake ? '🤝' : p.stake ? '💀' : '🎈'} <@${p.id}>${siteTag(p)} **${p.stake ? `${signed(p.payout - p.stake)} ${economy.UNIT}` : 'pour le fun'}**\n-# ${betsText(p, w)}`);
  const capped = players(g).filter((p) => p.due);
  return embed({ joueur: 0x3b82f6, banque: 0xed4245, egalite: 0x57f287 }[w], `🎴 ${w === 'egalite' ? 'Égalité' : `${SPOTS[w].name} gagne`} · ${total(hand(g, 'joueur'))} à ${total(hand(g, 'banque'))}`, [
    side(g, 'joueur'), side(g, 'banque'), listed(rows), `*${phrase(g, rand)}*`,
    capped.length ? `🏦 La banque n'avait pas assez : gain plafonné pour ${capped.map((p) => `<@${p.id}>`).join(', ')}.` : null,
    pastText(),
  ]);
}

function betModal(id, spot, userId) {
  if (!get(id) || !isSpot(spot)) return null;
  return {
    custom_id: `bc:mod:${id}:${spot}`,
    title: `Baccarat · ${SPOTS[spot].name}`,
    components: [{ type: 1, components: [{ type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12, label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(lastStake.get(userId) || 100) }] }],
  };
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Baccarat à plusieurs : mise sur le joueur, la banque ou l’égalité',
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET },
      { type: 3, name: 'pari', description: 'Sur qui tu mises', required: true, choices: OUTCOMES.map((v) => ({ name: `${SPOTS[v].name} (×${String(SPOTS[v].mult).replace('.', ',')})`, value: v })) },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MIN_BET, MAX_BET, MAX_PLAYERS, BET_MS, CARD_MS, COOLDOWN_MS, SPOTS, OUTCOMES, WEB,
  isSpot, total, value, deal, exposure, roomFor, place, clear, ready, again, sweep, nextEvent, get, current, past: () => [...past], hand, resetForTests,
  phrase, gameMessage, betModal, parseBet, commandPayload,
};
