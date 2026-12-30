'use strict';
// /pont mise:<ROY> : un pont de 10 rangées de deux vitres. Dans chaque rangée, une vitre tient et l'autre casse ; le joueur
// choisit gauche ou droite, rangée après rangée. Chaque vitre qui tient fait monter le gain ; on encaisse quand on veut, une
// vitre qui casse fait tout perdre. Multiplicateur juste moins 3 % pour la maison : après k rangées, ×0,97 · 2^k. Gain plafonné
// à MAX_PAYOUT (encaissé d'office), pont traversé = encaissé d'office. La mise est débitée au départ (economy.hold), remboursée
// si le pont redémarre. Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const { WEB, newId, createTable } = require('./game_table');
const economy = require('./economy');
const replayLog = require('./replay_log');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'pont';
const BUTTON_RE = /^pt:(L|R|cash|again|other):([a-f0-9]{8})$/;
const MODAL_RE = /^pt:mod:([a-f0-9]{8})$/;
const STEPS = 10;
const MIN_BET = 0; // 0 : partie pour le fun, sans ROY en jeu (demandé par le créateur le 22 déc. 2026)
const MAX_BET = 10_000;
const MAX_PAYOUT = 250_000;
const HOUSE = 0.97;
const ACTION_MS = 120_000;
const FINISHED_MS = 30 * 60_000; // « Rejouer » reste possible 30 min
const COOLDOWN_MS = 5_000;
const SIDES = { L: 0, R: 1 };

// Vitres en emojis d'application (assets/pont-emojis, publiés avec scripts/duel_emojis.js), repli sur les emojis standard.
const FALLBACK = { pont_vitre: '⬜', pont_passe: '🟩', pont_joueur: '🧍', pont_tient: '🟦', pont_cassante: '🟥', pont_chute: '💥' };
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
const finished = new Map(); // id -> { userId, channelId, bet, at }
function resetForTests() { table.reset(); finished.clear(); }

// Multiplicateur après `steps` rangées traversées (arrondi au centième inférieur, comme l'affichage).
const multiplier = (steps) => Math.floor(HOUSE * 2 ** steps * 100 + 1e-9) / 100;
// Plafond de la partie : MAX_PAYOUT, ou moins si la banque ne peut pas payer plus (fixé au départ, mise comprise).
const cashValue = (g, steps = g.steps.length) => Math.min(g.cap, Math.floor(g.bet * multiplier(steps) + 1e-9));

const maxStake = () => economy.maxStake(multiplier(1), MAX_BET);

// solid : côté de la vitre qui tient dans chaque rangée (0 = gauche, 1 = droite), tiré au départ.
function start({ userId, channelId, bet, now = Date.now(), solid = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  if (busy(userId)) return { ok: false, reason: 'busy' };
  // Ce que la banque peut payer (mise comprise) ; si elle ne peut même pas payer la première vitre, on ne joue pas.
  const cap = bet > 0 ? Math.min(MAX_PAYOUT, economy.maxWin() + bet) : MAX_PAYOUT;
  if (bet > 0 && cap < Math.floor(bet * multiplier(1) + 1e-9)) return { ok: false, reason: 'bank' };
  const id = newId();
  const held = economy.hold(userId, id, bet, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  const g = { id, userId, channelId, bet, cap, solid: solid || Array.from({ length: STEPS }, () => crypto.randomInt(2)), steps: [], state: 'playing', deadline: now + ACTION_MS, message: null, result: null };
  games.set(id, g);
  return { ok: true, game: g };
}

// Fin de partie : outcome 'cash' (encaissé), 'cross' (pont traversé), 'cap' (plafond), 'fall' (vitre cassée), 'refund' (délai
// dépassé sans avoir avancé : mise rendue).
function settle(g, outcome, { fell = null, timeout = false } = {}) {
  const due = outcome === 'fall' ? 0 : outcome === 'refund' ? g.bet : cashValue(g);
  // La banque encaisse la mise et paie (au plus ce qu'elle a) ; mise rendue : rien ne change pour elle.
  const { payout, balance, capped } = economy.settle(g.userId, g.id, due, COMMAND_NAME);
  const full = multiplier(g.steps.length);
  const mult = g.bet ? Math.min(full, g.cap / g.bet) : full; // au plafond, ce qui est vraiment payé
  const jackpots = outcome === 'refund' ? [] : economy.recordCasino(g.userId, COMMAND_NAME, g.bet, payout, mult, g.channelId);
  games.delete(g.id);
  finished.set(g.id, { userId: g.userId, channelId: g.channelId, bet: g.bet, at: Date.now() });
  g.state = 'done';
  g.result = { outcome, payout, net: payout - g.bet, balance: jackpots.length ? economy.balance(g.userId) : balance, fell, timeout, mult, due: capped ? due : null, jackpots };
  if (outcome !== 'refund') g.result.no = replayLog.add({ g: COMMAND_NAME, u: g.userId, b: g.bet, p: payout, o: outcome, solid: g.solid, steps: g.steps, fell });
  return g;
}

function check(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  if (g.userId !== userId) return { ok: false, reason: 'not_player' };
  return { ok: true, game: g };
}
// Un pas sur la vitre de gauche ('L') ou de droite ('R') de la rangée suivante.
function step(id, userId, side, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  if (!(side in SIDES)) return { ok: false, reason: 'cant' };
  const s = SIDES[side];
  if (g.solid[g.steps.length] !== s) return { ok: true, game: settle(g, 'fall', { fell: s }) };
  g.steps.push(s);
  if (g.steps.length >= STEPS) settle(g, 'cross');
  else if (economy.atCap(cashValue(g), g.cap)) settle(g, 'cap');
  else g.deadline = now + ACTION_MS;
  return { ok: true, game: g };
}
function cashOut(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  if (!c.game.steps.length) return { ok: false, reason: 'cant' };
  return { ok: true, game: settle(c.game, 'cash') };
}
// Rejouer depuis un message de fin : même mise, ou une autre. Seul le joueur de la partie le peut.
function replay(id, userId, bet = null) {
  const f = finished.get(id);
  if (!f) return { ok: false, reason: 'gone' };
  if (f.userId !== userId) return { ok: false, reason: 'not_player' };
  const res = start({ userId, channelId: f.channelId, bet: bet ?? f.bet });
  if (res.ok) finished.delete(id);
  return res;
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
// Délai dépassé : on encaisse ce qui est gagné, ou on rend la mise si le joueur n'a pas avancé.
function sweep(now = Date.now()) {
  const out = [];
  for (const [id, f] of finished) if (now - f.at > FINISHED_MS) finished.delete(id);
  for (const g of [...games.values()]) if (now >= g.deadline) out.push(settle(g, g.steps.length ? 'cash' : 'refund', { timeout: true }));
  return out;
}

// ---------- messages ----------
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const x = (m) => `×${m.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const COLOR = { playing: 0x5865f2, cash: 0x57f287, cross: 0xfee75c, cap: 0xfee75c, fall: 0xed4245, refund: 0x4f545c };
const TITLE = { cash: '💰 Encaissé', cross: '🏁 Pont traversé', cap: '💰 Plafond atteint', fall: '💥 Crac', refund: '⏱️ Partie annulée' };
const PHRASES = {
  cash: ['Tu redescends du pont avec le magot. Prudent, ou froussard.', 'Tu t\'arrêtes là. Les vitres te remercient.', 'Encaissé avant le grand plongeon. Pas mal.'],
  cross: ['Tout le pont traversé. Tu as signé un pacte avec qui ?', 'Dix rangées, zéro chute. Respect.'],
  cap: ['Plafond atteint, la banque te fait descendre du pont.'],
  fall: ['Crac. Mauvaise vitre.', 'Chute libre. Ta mise aussi.', 'La vitre était fragile. Comme ton jugement.', 'Il fallait encaisser. Évidemment.'],
  refund: ['Tu n\'as pas posé un pied sur le pont, je te rends ta mise.'],
  timeout: ['Tu t\'es figé sur le pont, j\'ai encaissé pour toi.'],
};
const legend = () => `${emoji('pont_passe')} traversée · ${emoji('pont_tient')} tenait · ${emoji('pont_cassante')} cassante · ${emoji('pont_chute')} chute`;

// Le pont vu d'en haut : l'arrivée en haut, le départ en bas, une rangée par ligne avec son multiplicateur.
function bridge(g) {
  const done = g.state === 'done';
  const here = g.steps.length; // rangée suivante
  const key = (row, side) => {
    if (row < here) return g.steps[row] === side ? (!done && row === here - 1 ? 'pont_joueur' : 'pont_passe') : done ? 'pont_cassante' : 'pont_vitre';
    if (done && row === here && g.result.fell !== null) return side === g.result.fell ? 'pont_chute' : 'pont_tient';
    if (done) return g.solid[row] === side ? 'pont_tient' : 'pont_cassante';
    return 'pont_vitre';
  };
  const pane = (row, side) => emoji(key(row, side));
  const lines = [];
  for (let row = STEPS - 1; row >= 0; row--) {
    const mark = !done && row === here ? ' ◀️' : '';
    lines.push(`\`${String(row + 1).padStart(2, '0')}\` ${pane(row, 0)}${pane(row, 1)} ${x(multiplier(row + 1))}${mark}`);
  }
  lines.push(`${!done && !here ? '🧍' : '🚩'} Départ`);
  return lines.join('\n');
}

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g, rand);
  const steps = g.steps.length;
  const now = cashValue(g);
  const next = cashValue(g, steps + 1);
  return {
    content: '',
    embeds: [{
      color: COLOR.playing,
      title: '🌉 Pont de verre',
      description: [
        `Partie de <@${g.userId}>\nMise ${economy.money(g.bet)}`,
        bridge(g),
        steps ? `## 💰 **${fmt(now)}** ${economy.UNIT}\nÀ encaisser maintenant · ${x(multiplier(steps))}` : '💰 Choisis ta première vitre.',
        `➡️ Rangée ${steps + 1}/${STEPS} : **${fmt(next)}** ${economy.UNIT} \n-# ${x(g.bet ? Math.min(multiplier(steps + 1), g.cap / g.bet) : multiplier(steps + 1))} · une vitre sur deux casse`,
        `⏱️ Fin du tour <t:${Math.floor(g.deadline / 1000)}:R>`,
        economy.jackpotLine(g.bet),
      ].filter(Boolean).join('\n\n'),
      footer: { text: `Gain plafonné à ${fmt(g.cap)} ${economy.UNIT}${g.cap < MAX_PAYOUT ? ' : ce que la banque peut payer' : ''}` },
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 1, label: 'Gauche', emoji: { name: '⬅️' }, custom_id: `pt:L:${g.id}` },
      { type: 2, style: 1, label: 'Droite', emoji: { name: '➡️' }, custom_id: `pt:R:${g.id}` },
      { type: 2, style: 3, label: steps ? `Encaisser ${fmt(now)}` : 'Encaisser', emoji: { name: '💰' }, custom_id: `pt:cash:${g.id}`, disabled: !steps },
    ] }],
    allowed_mentions: NO_PING,
  };
}

// Phrase de fin de partie, la même ici et sur le site.
const phrase = (g, rand = Math.random) => pick(g.result.timeout && g.result.outcome === 'cash' ? PHRASES.timeout : PHRASES[g.result.outcome], rand);
function resultMessage(g, rand = Math.random) {
  const r = g.result;
  const broke = economy.brokeText(g.userId);
  const steps = g.steps.length;
  return {
    content: '',
    embeds: [{
      color: r.jackpots.length ? COLOR.cross : COLOR[r.outcome],
      title: TITLE[r.outcome],
      description: [
        economy.jackpotWonLine(r.jackpots),
        economy.netLine(r.net),
        `Partie de <@${g.userId}> · ${steps} rangée${steps > 1 ? 's' : ''} traversée${steps > 1 ? 's' : ''}${r.outcome === 'fall' || r.outcome === 'refund' ? '' : ` (${x(r.mult)})`}`,
        bridge(g),
        `*${phrase(g, rand)}*`,
        `Mise **${fmt(g.bet)}** ${economy.UNIT} → **${signed(r.net)}** ${economy.UNIT}${r.jackpots.length ? `\nAvec le jackpot **${signed(r.net + r.jackpots.reduce((t, j) => t + j.amount, 0))}** ${economy.UNIT}` : ''}\nSolde ${economy.money(r.balance)}${broke ? `\n${broke}` : ''}${r.due ? `\n${economy.cappedLine(r.due, r.payout)}` : ''}`,
        [`-# ${legend()}`, economy.jackpotLine(g.bet), r.no ? `-# Revoir : \`/replay ${r.no}\`` : null].filter(Boolean).join('\n'),
      ].filter(Boolean).join('\n\n'),
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: `Rejouer (${fmt(g.bet)})`, emoji: { name: '🔁' }, custom_id: `pt:again:${g.id}`, disabled: r.balance < g.bet },
      { type: 2, style: 2, label: 'Autre mise', emoji: { name: '🎚️' }, custom_id: `pt:other:${g.id}` },
      ...economy.loanButtons(g.userId, 'jeu'),
      ...economy.siteButtons('pont'),
    ] }],
    allowed_mentions: NO_PING,
  };
}

// Fenêtre « Autre mise » (custom_id pt:mod:<id>), pré-remplie avec la mise de la dernière partie.
function betModal(id, userId) {
  const f = finished.get(id);
  if (!f || f.userId !== userId) return null;
  return {
    custom_id: `pt:mod:${id}`,
    title: 'Pont de verre · autre mise',
    components: [{ type: 1, components: [{ type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12, label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(f.bet) }] }],
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Pont de verre à ${economy.UNIT} : une vitre sur deux casse, encaisse avant de tomber`,
    dm_permission: false,
    options: [{ type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET }],
  };
}

module.exports = { maxStake,
  bridge,
  COMMAND_NAME, BUTTON_RE, MODAL_RE, STEPS, MIN_BET, MAX_BET, MAX_PAYOUT, ACTION_MS, COOLDOWN_MS, EMOJI_KEYS,
  multiplier, cashValue, start, abort, get, busy, of, live, step, cashOut, replay, parseBet, sweep, resetForTests,
  phrase, gameMessage, resultMessage, betModal, commandPayload,
};
