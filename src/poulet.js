'use strict';
// /poulet mise:<ROY> : « Poulet Pressé », un poulet traverse une route voie par voie (demandé par le créateur le 30 déc. 2026).
// Chaque voie passée fait monter le gain ; on encaisse quand on veut, une voiture fait tout perdre. La difficulté fixe la chance
// de passer chaque voie, la même d'un bout à l'autre ; multiplicateur juste moins 3 % pour la maison : après n voies,
// ×0,97 / chance^n. La voie de l'accident est tirée au départ. Gain plafonné (encaissé d'office), route traversée = encaissé
// d'office. La mise est débitée au départ (economy.hold), remboursée si le pont redémarre. Pas de modèle, pas de Discord ici :
// slash_games.js applique les messages.
const crypto = require('crypto');
const { newId, createTable } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'poulet';
const BUTTON_RE = /^pq:(go|cash|again|other):([a-f0-9]{8})$/;
const MODAL_RE = /^pq:mod:([a-f0-9]{8})$/;
const MIN_BET = 0; // 0 : partie pour le fun
const MAX_BET = 10_000;
const MAX_PAYOUT = 250_000;
const HOUSE = 0.97;
const DRAW = 25; // chance d'une voie : safe / DRAW
const LEVELS = {
  facile: { label: 'Facile', safe: 24, lanes: 24 },
  moyen: { label: 'Moyen', safe: 22, lanes: 22 },
  difficile: { label: 'Difficile', safe: 20, lanes: 20 },
  extreme: { label: 'Extrême', safe: 15, lanes: 15 },
};
const DEFAULT_LEVEL = 'moyen';
const ACTION_MS = 120_000;
const FINISHED_MS = 30 * 60_000; // « Rejouer » reste possible 30 min
const COOLDOWN_MS = 5_000;

// Dessins en emojis d'application (assets/poulet-emojis, publiés avec scripts/duel_emojis.js), repli sur les emojis standard.
const FALLBACK = {
  po_trottoir: '🟫', po_herbe: '🟩', po_route: '⬛', po_bouche: '⚪', po_poulet: '🐔', po_depart: '🐔', po_barriere: '🚧',
  po_auto_r: '🚗', po_auto_b: '🚙', po_camion: '🚚', po_arret: '🚕', po_choc: '🚛', po_splat: '💥',
};
const EMOJI_KEYS = Object.keys(FALLBACK);
const emoji = (key) => appEmojis.markup(key, FALLBACK[key]);

const table = createTable((g) => [g.userId]);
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
const finished = new Map(); // id -> { userId, channelId, bet, level, at }
function resetForTests() { table.reset(); finished.clear(); }

// « Extrême », « extreme », « difficile »… → clé ; illisible : null.
function parseLevel(text) {
  const t = String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  return Object.hasOwn(LEVELS, t) ? t : null;
}
// Multiplicateur après n voies passées (arrondi au centième inférieur, comme l'affichage).
const multiplier = (level, n) => Math.floor(HOUSE * (DRAW / LEVELS[level].safe) ** n * 100 + 1e-9) / 100;
// Plafond de la partie : MAX_PAYOUT, ou moins si la banque ne peut pas payer plus (fixé au départ, mise comprise).
const cashValue = (g, n = g.steps) => Math.min(g.cap, Math.floor(g.bet * multiplier(g.level, n) + 1e-9));
const maxStake = (level) => economy.maxStake(multiplier(level, 1), MAX_BET);

// Première voie où une voiture passe (0 pour la première), ou le nombre de voies : route libre jusqu'au bout.
function draw(level) {
  const { safe, lanes } = LEVELS[level];
  for (let i = 0; i < lanes; i++) if (crypto.randomInt(DRAW) >= safe) return i;
  return lanes;
}

function start({ userId, channelId, bet, level = DEFAULT_LEVEL, now = Date.now(), hit = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (!Object.hasOwn(LEVELS, level)) return { ok: false, reason: 'level' };
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  if (busy(userId)) return { ok: false, reason: 'busy' };
  // Ce que la banque peut payer (mise comprise) ; si elle ne peut même pas payer la première voie, on ne joue pas.
  const cap = bet > 0 ? Math.min(MAX_PAYOUT, economy.maxWin() + bet) : MAX_PAYOUT;
  if (bet > 0 && cap < Math.floor(bet * multiplier(level, 1) + 1e-9)) return { ok: false, reason: 'bank' };
  const id = newId();
  const held = economy.hold(userId, id, bet, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  const g = { id, userId, channelId, bet, level, cap, hit: hit ?? draw(level), steps: 0, state: 'playing', deadline: now + ACTION_MS, message: null, result: null };
  games.set(id, g);
  return { ok: true, game: g };
}

// Fin de partie : outcome 'cash' (encaissé), 'cross' (route traversée), 'cap' (plafond), 'hit' (écrasé), 'refund' (délai
// dépassé sans avoir avancé : mise rendue).
function settle(g, outcome, { timeout = false } = {}) {
  const due = outcome === 'hit' ? 0 : outcome === 'refund' ? g.bet : cashValue(g);
  // La banque encaisse la mise et paie (au plus ce qu'elle a) ; mise rendue : rien ne change pour elle.
  const { payout, balance, capped } = economy.settle(g.userId, g.id, due, COMMAND_NAME);
  const full = multiplier(g.level, g.steps);
  const mult = g.bet ? Math.min(full, g.cap / g.bet) : full; // au plafond, ce qui est vraiment payé
  const jackpots = outcome === 'refund' ? [] : economy.recordCasino(g.userId, COMMAND_NAME, g.bet, payout, mult, g.channelId);
  games.delete(g.id);
  finished.set(g.id, { userId: g.userId, channelId: g.channelId, bet: g.bet, level: g.level, at: Date.now() });
  g.state = 'done';
  g.result = { outcome, payout, net: payout - g.bet, balance: jackpots.length ? economy.balance(g.userId) : balance, timeout, mult, due: capped ? due : null, jackpots };
  return g;
}

function check(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  if (g.userId !== userId) return { ok: false, reason: 'not_player' };
  return { ok: true, game: g };
}
// Une voie de plus. `from` : nombre de voies passées qu'affichait la page ; un clic en double n'avance pas deux fois.
function step(id, userId, from = null, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  if (from !== null && from !== g.steps) return { ok: false, reason: 'cant' };
  if (g.steps === g.hit) return { ok: true, game: settle(g, 'hit') };
  g.steps += 1;
  if (g.steps >= LEVELS[g.level].lanes) settle(g, 'cross');
  else if (economy.atCap(cashValue(g), g.cap)) settle(g, 'cap');
  else g.deadline = now + ACTION_MS;
  return { ok: true, game: g };
}
function cashOut(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  if (!c.game.steps) return { ok: false, reason: 'cant' };
  return { ok: true, game: settle(c.game, 'cash') };
}
// Rejouer depuis un message de fin : même mise et même difficulté, ou d'autres. Seul le joueur de la partie le peut.
function replay(id, userId, bet = null, level = null) {
  const f = finished.get(id);
  if (!f) return { ok: false, reason: 'gone' };
  if (f.userId !== userId) return { ok: false, reason: 'not_player' };
  const res = start({ userId, channelId: f.channelId, bet: bet ?? f.bet, level: level ?? f.level });
  if (res.ok) finished.delete(id);
  return res;
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
// Délai dépassé : on encaisse ce qui est gagné, ou on rend la mise si le joueur n'a pas avancé.
function sweep(now = Date.now()) {
  const out = [];
  for (const [id, f] of finished) if (now - f.at > FINISHED_MS) finished.delete(id);
  for (const g of [...games.values()]) if (now >= g.deadline) out.push(settle(g, g.steps ? 'cash' : 'refund', { timeout: true }));
  return out;
}

// ---------- messages ----------
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const x = (m) => `×${m.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const COLOR = { playing: 0xf5b82e, cash: 0x57f287, cross: 0xfee75c, cap: 0xfee75c, hit: 0xed4245, refund: 0x4f545c };
const TITLE = { cash: '💰 Encaissé', cross: '🏁 Route traversée', cap: '💰 Plafond atteint', hit: '💥 Écrasé', refund: '⏱️ Partie annulée' };
const PHRASES = {
  cash: ['Le poulet rentre avec le magot. Il n\'est pas si bête.', 'Tu t\'arrêtes sur le bas-côté. Sage, ou dégonflé.', 'Encaissé avant le pare-chocs. Propre.'],
  cross: ['Toute la route, pas une plume de perdue. Ce poulet est immortel.', 'De l\'autre côté. Maintenant tu sais pourquoi il traversait : pour ton argent.'],
  cap: ['Plafond atteint, la banque ramasse le poulet et te paie.'],
  hit: ['Nuggets.', 'Le camion n\'a même pas freiné.', 'Une voie de trop. Il restera des plumes.', 'Il fallait encaisser. Évidemment.'],
  refund: ['Le poulet n\'a pas quitté le trottoir, je te rends ta mise.'],
  timeout: ['Tu t\'es figé au milieu de la route, j\'ai encaissé avant le camion.'],
};

// La route vue d'en haut, de gauche à droite : six colonnes autour du poulet. Au-dessus, les voitures ; au milieu, le poulet,
// les barrières derrière lui et les plaques d'égout devant ; en dessous, l'asphalte.
const VIEW = 6;
const CARS = ['po_auto_r', 'po_auto_b', 'po_camion'];
function road(g) {
  const { lanes } = LEVELS[g.level];
  const crushed = g.state === 'done' && g.result.outcome === 'hit';
  // Colonne du poulet : -1 = trottoir de départ, sinon la voie (celle de l'accident s'il est écrasé).
  const at = crushed ? g.steps : g.steps - 1;
  const first = Math.max(-1, Math.min(at - 2, lanes + 1 - VIEW));
  const top = [], mid = [], low = [];
  for (let i = first; i < first + VIEW; i++) {
    const out = i < 0 ? 'po_trottoir' : i >= lanes ? 'po_herbe' : null; // hors de la route
    const car = !out && i > at && (i * 7 + g.hit) % 3 === 0 ? CARS[(i + g.hit) % CARS.length] : null; // décor, sans lien avec le tirage
    top.push(out || (crushed && i === at ? 'po_choc' : i < at ? 'po_arret' : car || 'po_route'));
    mid.push(crushed && i === at ? 'po_splat' : i === at ? (i < 0 ? 'po_depart' : 'po_poulet') : out || (i < at ? 'po_barriere' : 'po_bouche'));
    low.push(out || 'po_route');
  }
  return [top, mid, low].map((row) => row.map(emoji).join('')).join('\n');
}

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g, rand);
  const { label, safe, lanes } = LEVELS[g.level];
  const now = cashValue(g);
  const next = cashValue(g, g.steps + 1);
  const mult = multiplier(g.level, g.steps + 1);
  return {
    content: '',
    embeds: [{
      color: COLOR.playing,
      title: '🐔 Poulet Pressé',
      description: [
        `Partie de <@${g.userId}> · ${label}\nMise ${economy.money(g.bet)}`,
        road(g),
        g.steps ? `## 💰 **${fmt(now)}** ${economy.UNIT}\nÀ encaisser maintenant · ${x(multiplier(g.level, g.steps))}` : '💰 Fais-le traverser.',
        `➡️ Voie ${g.steps + 1}/${lanes} : **${fmt(next)}** ${economy.UNIT}\n-# ${x(g.bet ? Math.min(mult, g.cap / g.bet) : mult)} · ${Math.round((safe / DRAW) * 100)} % de passer`,
        `⏱️ Fin du tour <t:${Math.floor(g.deadline / 1000)}:R>`,
      ].join('\n\n'),
      footer: { text: `Gain plafonné à ${fmt(g.cap)} ${economy.UNIT}${g.cap < MAX_PAYOUT ? ' : ce que la banque peut payer' : ''}` },
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 1, label: 'Avancer', emoji: { name: '🐔' }, custom_id: `pq:go:${g.id}` },
      { type: 2, style: 3, label: g.steps ? `Encaisser ${fmt(now)}` : 'Encaisser', emoji: { name: '💰' }, custom_id: `pq:cash:${g.id}`, disabled: !g.steps },
    ] }],
    allowed_mentions: NO_PING,
  };
}

// Phrase de fin de partie, la même ici et sur le site.
const phrase = (g, rand = Math.random) => pick(g.result.timeout && g.result.outcome === 'cash' ? PHRASES.timeout : PHRASES[g.result.outcome], rand);
function resultMessage(g, rand = Math.random) {
  const r = g.result;
  const broke = economy.brokeText(g.userId);
  return {
    content: '',
    embeds: [{
      color: COLOR[r.outcome],
      title: TITLE[r.outcome],
      description: [
        economy.netLine(r.net),
        `Partie de <@${g.userId}> · ${LEVELS[g.level].label} · ${g.steps} voie${g.steps > 1 ? 's' : ''} passée${g.steps > 1 ? 's' : ''}${r.outcome === 'hit' || r.outcome === 'refund' ? '' : ` (${x(r.mult)})`}`,
        road(g),
        `*${phrase(g, rand)}*`,
        `Mise ${economy.money(g.bet)}\nSolde ${economy.money(r.balance)}${broke ? `\n${broke}` : ''}${r.due ? `\n${economy.cappedLine(r.due, r.payout)}` : ''}`,
      ].join('\n\n'),
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: `Rejouer (${fmt(g.bet)})`, emoji: { name: '🔁' }, custom_id: `pq:again:${g.id}`, disabled: r.balance < g.bet },
      { type: 2, style: 2, label: 'Autre mise', emoji: { name: '🎚️' }, custom_id: `pq:other:${g.id}` },
      ...economy.loanButtons(g.userId, 'jeu'),
      ...economy.siteButtons('poulet'),
    ] }],
    allowed_mentions: NO_PING,
  };
}

// Fenêtre « Autre mise » (custom_id pq:mod:<id>), pré-remplie avec la mise et la difficulté de la dernière partie.
function betModal(id, userId) {
  const f = finished.get(id);
  if (!f || f.userId !== userId) return null;
  return {
    custom_id: `pq:mod:${id}`,
    title: 'Poulet Pressé · autre mise',
    components: [
      { type: 1, components: [{ type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12, label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(f.bet) }] },
      { type: 1, components: [{ type: 4, custom_id: 'level', style: 1, required: true, min_length: 1, max_length: 12, label: 'Facile, moyen, difficile ou extrême', value: LEVELS[f.level].label }] },
    ],
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Poulet Pressé à ${economy.UNIT} : traverse la route voie par voie, encaisse avant le camion`,
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET },
      { type: 3, name: 'difficulte', description: 'Moyen si tu ne choisis pas', required: false, choices: Object.entries(LEVELS).map(([value, l]) => ({ name: l.label, value })) },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, LEVELS, DEFAULT_LEVEL, DRAW, MIN_BET, MAX_BET, MAX_PAYOUT, ACTION_MS, COOLDOWN_MS, EMOJI_KEYS,
  multiplier, cashValue, maxStake, parseLevel, start, abort, get, busy, of, live, step, cashOut, replay, parseBet, sweep, resetForTests,
  road, phrase, gameMessage, resultMessage, betModal, commandPayload,
};
