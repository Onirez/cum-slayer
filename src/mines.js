'use strict';
// /mines mise:<ROY> mines:<1-15> : une grille de 20 cases (4 rangées de 5 boutons, la 5e rangée sert à encaisser) avec des
// mines cachées. Chaque case sûre fait monter le gain ; on encaisse quand on veut, une mine fait tout perdre.
// Multiplicateur juste moins 3 % pour la maison : après k cases sûres, ×0,97 · C(20, k) / C(20 − mines, k). Gain plafonné à
// MAX_PAYOUT (encaissé d'office). La mise est débitée au départ (economy.hold), remboursée si le pont redémarre.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const { WEB, newId, createTable } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');
const replayLog = require('./replay_log');

const COMMAND_NAME = 'mines';
const BUTTON_RE = /^mn:(c|cash|again|other):([a-f0-9]{8})(?::(\d{1,2}))?$/;
const MODAL_RE = /^mn:mod:([a-f0-9]{8})$/;
const COLS = 5;
const ROWS = 4;
const CELLS = COLS * ROWS;
const MIN_MINES = 1;
const MAX_MINES = 15;
const DEFAULT_MINES = 3;
const MIN_BET = 0; // 0 : partie pour le fun, sans ROY en jeu (demandé par le créateur le 22 déc. 2026)
const MAX_BET = 10_000;
const MAX_PAYOUT = 250_000;
const HOUSE = 0.97;
const ACTION_MS = 120_000;
const FINISHED_MS = 30 * 60_000; // « Rejouer » reste possible 30 min
const COOLDOWN_MS = 5_000;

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
const finished = new Map(); // id -> { userId, channelId, bet, mines, at }
function resetForTests() { table.reset(); finished.clear(); }

// Multiplicateur après `picks` cases sûres (arrondi au centième inférieur, comme l'affichage).
function multiplier(mines, picks) {
  let m = HOUSE;
  for (let i = 0; i < picks; i++) m *= (CELLS - i) / (CELLS - mines - i);
  return Math.floor(m * 100 + 1e-9) / 100;
}
// Plafond de la partie : MAX_PAYOUT, ou moins si la banque ne peut pas payer plus (fixé au départ, mise comprise).
const cashValue = (g, picks = g.picks.length) => Math.min(g.cap, Math.floor(g.bet * multiplier(g.mines, picks) + 1e-9));
const safeLeft = (g) => CELLS - g.mines - g.picks.length;

function layout(count, randomInt = crypto.randomInt) {
  const cells = [...Array(CELLS).keys()];
  for (let i = 0; i < count; i++) { const j = i + randomInt(CELLS - i); [cells[i], cells[j]] = [cells[j], cells[i]]; }
  return new Set(cells.slice(0, count));
}

const maxStake = (count) => economy.maxStake(multiplier(count, 1), MAX_BET);

function start({ userId, channelId, bet, mines = DEFAULT_MINES, now = Date.now(), minesAt = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (!Number.isInteger(mines) || mines < MIN_MINES || mines > MAX_MINES) return { ok: false, reason: 'mines' };
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  if (busy(userId)) return { ok: false, reason: 'busy' };
  // Ce que la banque peut payer (mise comprise) ; si elle ne peut même pas payer la première case, on ne joue pas.
  const cap = bet > 0 ? Math.min(MAX_PAYOUT, economy.maxWin() + bet) : MAX_PAYOUT;
  if (bet > 0 && cap < Math.floor(bet * multiplier(mines, 1) + 1e-9)) return { ok: false, reason: 'bank' };
  const id = newId();
  const held = economy.hold(userId, id, bet, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  const g = { id, userId, channelId, bet, mines, cap, board: minesAt ? new Set(minesAt) : layout(mines), picks: [], state: 'playing', deadline: now + ACTION_MS, message: null, result: null };
  games.set(id, g);
  return { ok: true, game: g };
}

// Multiplicateur de la case suivante tel qu'il sera payé : jamais au-dessus du plafond de la partie.
const shownMult = (g, m) => (g.bet ? Math.min(m, g.cap / g.bet) : m);

// Fin de partie : outcome 'cash' (encaissé), 'clear' (toutes les cases sûres), 'cap' (plafond), 'boom' (mine), 'refund'
// (délai dépassé sans case jouée : mise rendue).
function settle(g, outcome, { hit = null, timeout = false } = {}) {
  const due = outcome === 'boom' ? 0 : outcome === 'refund' ? g.bet : cashValue(g);
  // La banque encaisse la mise et paie (au plus ce qu'elle a) ; mise rendue : rien ne change pour elle.
  const { payout, balance, capped } = economy.settle(g.userId, g.id, due, COMMAND_NAME);
  const mult = shownMult(g, multiplier(g.mines, g.picks.length)); // au plafond, ce qui est vraiment payé
  const jackpots = outcome === 'refund' ? [] : economy.recordCasino(g.userId, COMMAND_NAME, g.bet, payout, mult, g.channelId);
  games.delete(g.id);
  finished.set(g.id, { userId: g.userId, channelId: g.channelId, bet: g.bet, mines: g.mines, at: Date.now() });
  g.state = 'done';
  g.result = { outcome, payout, net: payout - g.bet, balance: jackpots.length ? economy.balance(g.userId) : balance, hit, timeout, mult, due: capped ? due : null, jackpots };
  if (outcome !== 'refund') g.result.no = replayLog.add({ g: COMMAND_NAME, u: g.userId, b: g.bet, p: payout, o: outcome, mines: g.mines, board: [...g.board], picks: g.picks, hit });
  return g;
}

function check(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  if (g.userId !== userId) return { ok: false, reason: 'not_player' };
  return { ok: true, game: g };
}
function reveal(id, userId, cell, now = Date.now()) {
  const c = check(id, userId); if (!c.ok) return c;
  const g = c.game;
  if (!Number.isInteger(cell) || cell < 0 || cell >= CELLS || g.picks.includes(cell)) return { ok: false, reason: 'cant' };
  if (g.board.has(cell)) return { ok: true, game: settle(g, 'boom', { hit: cell }) };
  g.picks.push(cell);
  if (!safeLeft(g)) settle(g, 'clear');
  else if (economy.atCap(cashValue(g), g.cap)) settle(g, 'cap');
  else g.deadline = now + ACTION_MS;
  return { ok: true, game: g };
}
function cashOut(id, userId) {
  const c = check(id, userId); if (!c.ok) return c;
  if (!c.game.picks.length) return { ok: false, reason: 'cant' };
  return { ok: true, game: settle(c.game, 'cash') };
}
// Rejouer depuis un message de fin : même mise et même nombre de mines, ou d'autres. Seul le joueur de la partie le peut.
function replay(id, userId, bet = null, mines = null) {
  const f = finished.get(id);
  if (!f) return { ok: false, reason: 'gone' };
  if (f.userId !== userId) return { ok: false, reason: 'not_player' };
  const res = start({ userId, channelId: f.channelId, bet: bet ?? f.bet, mines: mines ?? f.mines });
  if (res.ok) finished.delete(id);
  return res;
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
// Délai dépassé : on encaisse ce qui est gagné, ou on rend la mise si rien n'a été joué.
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
const COLOR = { playing: 0x2b2d31, cash: 0x57f287, clear: 0xfee75c, cap: 0xfee75c, boom: 0xed4245, refund: 0x4f545c };
const TITLE = { cash: '💰 Encaissé', clear: '💎 Grille nettoyée', cap: '💰 Plafond atteint', boom: '💥 BOUM', refund: '⏱️ Partie annulée' };
const PHRASES = {
  cash: ['Tu encaisses. Lâche, mais riche.', 'Sage décision, pour une fois.', 'Tu repars avec le magot avant de tout faire sauter. Étonnant.'],
  clear: ['Toutes les cases sûres. Tricheur ou génie, on ne saura jamais.', 'Grille nettoyée. Même le démineur est jaloux.'],
  cap: ['Plafond atteint, la banque t\'arrête là. Va dépenser ça.'],
  boom: ['Boum. Tu as marché dessus comme un grand.', 'La cupidité, ça explose à la figure.', 'Une mine. Ta mise est partie en fumée.', 'Il fallait encaisser. Évidemment.'],
  refund: ['Tu n\'as rien touché, je te rends ta mise. Reviens quand tu auras du courage.'],
  timeout: ['Tu t\'es endormi, j\'ai encaissé pour toi.'],
};

// Tuiles en pixel art (demandées par le créateur le 29 déc. 2026), emojis d'application d'assets/mines-emojis (publiées avec
// scripts/duel_emojis.js), repli sur les emojis standard. Le jeu reste le même : une case, un bouton.
const FALLBACK = { mine_tuile: '▫️', mine_diamant: '💎', mine_bombe: '💣', mine_boum: '💥', mine_vide: '▫️' };
const EMOJI_KEYS = Object.keys(FALLBACK);
const face = (key) => appEmojis.button(key, FALLBACK[key]);
const icon = (key) => appEmojis.markup(key, FALLBACK[key]);
function cell(g, i, done) {
  const custom_id = `mn:c:${g.id}:${i}`;
  if (g.picks.includes(i)) return { type: 2, style: 3, emoji: face('mine_diamant'), custom_id, disabled: true };
  if (!done) return { type: 2, style: 2, emoji: face('mine_tuile'), custom_id };
  if (i === g.result.hit) return { type: 2, style: 4, emoji: face('mine_boum'), custom_id, disabled: true };
  return { type: 2, style: 2, emoji: face(g.board.has(i) ? 'mine_bombe' : 'mine_vide'), custom_id, disabled: true };
}
function grid(g, done) {
  return [...Array(ROWS).keys()].map((r) => ({ type: 1, components: [...Array(COLS).keys()].map((c) => cell(g, r * COLS + c, done)) }));
}

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g, rand);
  const picks = g.picks.length;
  const now = cashValue(g);
  const next = cashValue(g, picks + 1);
  return {
    content: '',
    embeds: [{
      color: COLOR.playing,
      title: `${icon('mine_bombe')} Mines`,
      description: [
        `Partie de <@${g.userId}> · ${g.mines} mine${g.mines > 1 ? 's' : ''} cachée${g.mines > 1 ? 's' : ''} dans ${CELLS} cases`,
        `${icon('mine_diamant')} ${picks} case${picks > 1 ? 's' : ''} sûre${picks > 1 ? 's' : ''}\nMise ${economy.money(g.bet)}`,
        picks ? `## 💰 **${fmt(now)}** ${economy.UNIT}\nÀ encaisser maintenant · ${x(multiplier(g.mines, picks))}` : '💰 Choisis une première case.',
        `➡️ Case suivante : **${fmt(next)}** ${economy.UNIT} \n-# ${x(shownMult(g, multiplier(g.mines, picks + 1)))} · risque ${(Math.floor((g.mines * 1000) / (CELLS - picks)) / 10).toLocaleString('fr-FR')} %`,
        `⏱️ Fin du tour <t:${Math.floor(g.deadline / 1000)}:R>`,
        economy.jackpotLine(g.bet),
      ].filter(Boolean).join('\n'),
      footer: { text: `Gain plafonné à ${fmt(g.cap)} ${economy.UNIT}${g.cap < MAX_PAYOUT ? ' : ce que la banque peut payer' : ''}` },
    }],
    components: [...grid(g, false), { type: 1, components: [
      { type: 2, style: 3, label: picks ? `Encaisser ${fmt(now)}` : 'Encaisser', emoji: { name: '💰' }, custom_id: `mn:cash:${g.id}`, disabled: !picks },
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
      color: r.jackpots.length ? COLOR.clear : COLOR[r.outcome],
      title: TITLE[r.outcome],
      description: [
        economy.jackpotWonLine(r.jackpots),
        economy.netLine(r.net),
        `Partie de <@${g.userId}> · ${g.mines} mine${g.mines > 1 ? 's' : ''} · ${icon('mine_diamant')} ${g.picks.length} case${g.picks.length > 1 ? 's' : ''} sûre${g.picks.length > 1 ? 's' : ''}${r.outcome === 'boom' || r.outcome === 'refund' ? '' : ` (${x(r.mult)})`}`,
        `*${phrase(g, rand)}*`,
        `Mise **${fmt(g.bet)}** ${economy.UNIT} → **${signed(r.net)}** ${economy.UNIT}${r.jackpots.length ? `\nAvec le jackpot **${signed(r.net + r.jackpots.reduce((t, j) => t + j.amount, 0))}** ${economy.UNIT}` : ''}\nSolde ${economy.money(r.balance)}${broke ? `\n${broke}` : ''}${r.due ? `\n${economy.cappedLine(r.due, r.payout)}` : ''}`,
        economy.jackpotLine(g.bet),
        r.no ? `-# Revoir : \`/replay ${r.no}\`` : null,
      ].filter(Boolean).join('\n\n'),
    }],
    components: [...grid(g, true), { type: 1, components: [
      { type: 2, style: 3, label: `Rejouer (${fmt(g.bet)})`, emoji: { name: '🔁' }, custom_id: `mn:again:${g.id}`, disabled: r.balance < g.bet },
      { type: 2, style: 2, label: 'Autre mise', emoji: { name: '🎚️' }, custom_id: `mn:other:${g.id}` },
      ...economy.loanButtons(g.userId, 'jeu'),
      ...economy.siteButtons('mines'),
    ] }],
    allowed_mentions: NO_PING,
  };
}

// Fenêtre « Autre mise » (custom_id mn:mod:<id>) : la mise et le nombre de mines, pré-remplis avec la dernière partie.
function betModal(id, userId) {
  const f = finished.get(id);
  if (!f || f.userId !== userId) return null;
  return {
    custom_id: `mn:mod:${id}`,
    title: 'Mines · autre mise',
    components: [
      { type: 1, components: [{ type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12, label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(f.bet) }] },
      { type: 1, components: [{ type: 4, custom_id: 'mines', style: 1, required: true, min_length: 1, max_length: 2, label: `Nombre de mines (${MIN_MINES} à ${MAX_MINES})`, value: String(f.mines) }] },
    ],
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Démineur à ${economy.UNIT} : chaque case sûre fait monter le gain, encaisse avant de sauter`,
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET },
      { type: 4, name: 'mines', description: `Nombre de mines sur ${CELLS} cases (${MIN_MINES} à ${MAX_MINES}, ${DEFAULT_MINES} par défaut)`, required: false, min_value: MIN_MINES, max_value: MAX_MINES },
    ],
  };
}

module.exports = {
  EMOJI_KEYS, maxStake,
  COMMAND_NAME, BUTTON_RE, MODAL_RE, CELLS, COLS, MIN_BET, MAX_BET, MIN_MINES, MAX_MINES, DEFAULT_MINES, MAX_PAYOUT, ACTION_MS, COOLDOWN_MS,
  multiplier, cashValue, start, abort, get, busy, of, live, reveal, cashOut, replay, parseBet, sweep, resetForTests,
  phrase, gameMessage, resultMessage, betModal, commandPayload,
};
