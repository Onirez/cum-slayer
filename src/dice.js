'use strict';
// /dice mise:<ROY> : un nombre de 0,00 à 99,99 est tiré, on parie qu'il tombe au-dessus ou en dessous d'un seuil qu'on règle
// (demandé par le créateur le 30 déc. 2026). La chance de gagner va de 1 à 95 %, et le multiplicateur vaut 97 / chance : quel que
// soit le réglage, la mise rend 97 % en moyenne. Réglé d'un coup, puis montré. Une mise dont le gain dépasserait ce que la banque
// paie par partie est refusée : aucun gain n'est rogné. Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const { newId } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'dice';
const BUTTON_RE = /^dc:(roll|half|double|flip|edit|odds):([a-f0-9]{8})$/;
const MODAL_RE = /^dc:mod:([a-f0-9]{8})$/;
const MIN_BET = 0; // 0 : partie pour le fun
const MAX_BET = 10_000;
// Les chances et les seuils se comptent en centièmes : 4 850 = 48,50 %. Le tirage va de 0 à 9 999.
const SIDES = 10_000;
const MIN_CHANCE = 100;
const MAX_CHANCE = 9500;
const DEFAULT_CHANCE = 4850; // ×2
const PRESETS = [9500, 7500, 4850, 3233, 1940, 970, 388, 100];
const HISTORY = 12;
const FINISHED_MS = 30 * 60_000;
const COOLDOWN_MS = 1500;

// Gagne ce que paie une chance : 97 / chance, à quatre décimales, arrondi en dessous.
const multiplier = (chance) => Math.floor(97_000_000 / chance) / 10_000;
const pays = (bet, chance) => Math.floor(bet * multiplier(chance) + 1e-9);
// Au-dessus : gagne si le tirage dépasse le seuil ; en dessous : s'il reste sous lui. Les deux couvrent exactement la chance.
const target = (chance, over) => (over ? SIDES - 1 - chance : chance);
const wins = (roll, chance, over) => (over ? roll > target(chance, over) : roll < target(chance, over));
const maxBet = (chance) => Math.min(MAX_BET, Math.floor(economy.maxWin() / (multiplier(chance) - 1)));

const games = new Map(); // parties réglées, gardées pour rejouer
const history = new Map(); // membre → derniers tirages { roll, win }, le plus récent en dernier ; Discord et site
const get = (id) => games.get(id) || null;
const historyOf = (userId) => history.get(userId) || [];
function resetForTests() { games.clear(); history.clear(); }

// « 49,5 », « 49.5 % » → 4950 ; hors bornes ou illisible : null.
function parseChance(text) {
  const t = String(text ?? '').replace(/[%\s]/g, '').replace(',', '.');
  const n = /^\d{1,2}(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : NaN;
  return n >= MIN_CHANCE && n <= MAX_CHANCE ? n : null;
}
const parseSide = (text) => (/^\s*(au[- ]?dessus|dessus|plus|sur|\+)/i.test(text) ? true : /^\s*(en[- ]?dessous|dessous|moins|sous|-)/i.test(text) ? false : null);

function start({ userId, channelId, bet, chance = DEFAULT_CHANCE, over = true, now = Date.now(), roll = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (!Number.isInteger(chance) || chance < MIN_CHANCE || chance > MAX_CHANCE) return { ok: false, reason: 'chance' };
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  if (bet > 0 && bet > maxBet(chance)) return { ok: false, reason: 'bank', max: maxBet(chance) };
  const id = newId();
  const held = economy.hold(userId, id, bet, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  const drawn = roll ?? crypto.randomInt(SIDES);
  const win = wins(drawn, chance, over);
  const { payout, balance } = economy.settle(userId, id, win ? pays(bet, chance) : 0, COMMAND_NAME);
  const jackpots = economy.recordCasino(userId, COMMAND_NAME, bet, payout, multiplier(chance), channelId);
  history.set(userId, [...historyOf(userId), { roll: drawn, win }].slice(-HISTORY));
  const result = { roll: drawn, win, chance, over, bet, mult: multiplier(chance), payout, net: payout - bet, balance: jackpots.length ? economy.balance(userId) : balance, jackpots, outcome: win ? 'win' : 'lose' };
  // bet, chance, over : les réglages du prochain lancer, que les boutons changent sans rejouer.
  const g = { id, userId, channelId, bet, chance, over, state: 'done', at: now, message: null, result };
  games.set(id, g);
  return { ok: true, game: g };
}

const own = (id, userId) => {
  const g = get(id);
  if (!g) return { ok: false, reason: 'gone' };
  return g.userId === userId ? { ok: true, game: g } : { ok: false, reason: 'not_player' };
};

// Relancer depuis un message : les réglages affichés. Seul le joueur de la partie le peut.
function replay(id, userId) {
  const f = own(id, userId);
  if (!f.ok) return f;
  const { channelId, bet, chance, over } = f.game;
  const res = start({ userId, channelId, bet, chance, over });
  if (res.ok) games.delete(id);
  return res;
}

// Change les réglages du prochain lancer, sans rien miser.
function adjust(id, userId, { bet, chance, over } = {}) {
  const f = own(id, userId);
  if (!f.ok) return f;
  const g = f.game;
  if (bet !== undefined && !(Number.isInteger(bet) && bet >= MIN_BET && bet <= MAX_BET)) return { ok: false, reason: 'bet' };
  if (chance !== undefined && !(Number.isInteger(chance) && chance >= MIN_CHANCE && chance <= MAX_CHANCE)) return { ok: false, reason: 'chance' };
  Object.assign(g, bet === undefined ? {} : { bet }, chance === undefined ? {} : { chance }, over === undefined ? {} : { over });
  g.at = Date.now();
  return { ok: true, game: g };
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
function sweep(now = Date.now()) {
  for (const [id, g] of games) if (now - g.at > FINISHED_MS) games.delete(id);
}

const PHRASES = { win: ['Le dé t\'aime bien. Pour l\'instant.'], lose: ['Le dé a parlé, et pas pour toi.'] };
const phrase = (g) => PHRASES[g.result.outcome][0];

// ---------- messages ----------
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const two = (n) => (n / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const x = (m) => `×${m.toLocaleString('fr-FR', { maximumFractionDigits: 4 })}`;
const sideName = (over) => (over ? 'au-dessus de' : 'en dessous de');

// Le dessin (assets/dice-emojis), trois rangées de douze emojis : le dé posé sur le tirage, la barre rouge et verte coupée au
// seuil, l'échelle 0-25-50-75-100. Chaque case de la barre couvre dix points, au point près.
const TILES = 10;
const SHIFTS = 8; // positions du dé dans une case ; il déborde sur la voisine
const EMOJI_KEYS = [
  'dice_blank', 'dice_capl', 'dice_capr', 'dice_roll',
  ...Array.from({ length: TILES + 1 }, (_, k) => `dice_rg${k}`),
  ...Array.from({ length: TILES - 1 }, (_, k) => `dice_gr${k + 1}`),
  ...['w', 'l'].flatMap((c) => Array.from({ length: SHIFTS }, (_, s) => [`dice_${c}${s}`, `dice_${c}${s}x`]).flat()),
  ...Array.from({ length: TILES + 2 }, (_, k) => `dice_s${k}`),
];
const emo = (key) => appEmojis.markup(key, '');
const painted = () => EMOJI_KEYS.every(emo);
// La barre : « rg3 » = trois points rouges puis verts ; « gr3 » l'inverse.
function barKeys(chance, over) {
  const cut = Math.round(target(chance, over) / 100); // seuil en points, 0 à 100
  return Array.from({ length: TILES }, (_, i) => {
    const k = Math.max(0, Math.min(TILES, cut - i * TILES));
    if (over) return `dice_rg${k}`;
    return k === 0 ? `dice_rg${TILES}` : k === TILES ? 'dice_rg0' : `dice_gr${k}`;
  });
}
// La rangée du dé : sa face est centrée sur le tirage, sans jamais passer de l'autre côté du seuil.
function markerKeys(roll, win, chance, over) {
  let at = Math.floor((roll / SIDES) * TILES * SHIFTS); // en pas d'un huitième de case
  const cut = Math.round(target(chance, over) / 100) * SHIFTS / TILES; // seuil en pas
  const right = over === win; // le dé doit rester à droite du seuil
  at = right ? Math.max(at, Math.ceil(cut)) : Math.min(at, Math.floor(cut) - 1);
  at = Math.max(3, Math.min(TILES * SHIFTS - 4, at)); // le dé reste entier aux deux bouts
  const tile = Math.min(TILES - 1, Math.floor(at / SHIFTS));
  const shift = at - tile * SHIFTS;
  const c = win ? 'w' : 'l';
  const row = Array.from({ length: TILES }, () => 'dice_blank');
  row[tile] = `dice_${c}${shift}`;
  const next = shift < SHIFTS / 2 ? tile - 1 : tile + 1;
  if (next >= 0 && next < TILES) row[next] = `dice_${c}${shift}x`;
  return row;
}
const SCALE = Array.from({ length: TILES + 2 }, (_, k) => `dice_s${k}`);
function picture(g, rolling = false) {
  const r = g.result;
  const marker = rolling ? Array.from({ length: TILES }, (_, i) => (i === 4 ? 'dice_roll' : 'dice_blank')) : markerKeys(r.roll, r.win, r.chance, r.over);
  // Au repos, la barre est celle du tirage ; après un réglage, celle du prochain lancer, sans le dé.
  const tuned = !rolling && (g.chance !== r.chance || g.over !== r.over);
  return [
    tuned ? null : ['dice_blank', ...marker, 'dice_blank'],
    ['dice_capl', ...barKeys(g.chance, g.over), 'dice_capr'],
    SCALE,
  ].filter(Boolean).map((row) => row.map(emo).join('')).join('\n');
}
// La barre en texte, tant que les emojis ne sont pas publiés.
function textPicture(g) {
  const cut = Math.round(target(g.chance, g.over) / 500);
  return Array.from({ length: 20 }, (_, i) => ((i < cut) !== g.over ? '🟩' : '🟥')).join('');
}
const pills = (userId) => historyOf(userId).slice(-5).map((h) => `${h.win ? '🟢' : '⚫'} ${two(h.roll)}`).reverse().join('  ');

function view(g, rolling) {
  const r = g.result;
  const broke = economy.brokeText(g.userId);
  const tuned = g.bet !== r.bet || g.chance !== r.chance || g.over !== r.over;
  const past = pills(g.userId);
  return {
    content: '',
    embeds: [{
      color: rolling ? 0x4f545c : r.win ? 0x57f287 : 0xed4245,
      title: rolling ? '🎲 Dice · …' : `🎲 Dice · ${two(r.roll)}`,
      description: [
        rolling ? null : economy.jackpotWonLine(r.jackpots),
        rolling ? '# …' : economy.netLine(r.net),
        `<@${g.userId}> · ${sideName(r.over)} **${two(target(r.chance, r.over))}** · ${x(r.mult)}`,
        painted() ? picture(g, rolling) : textPicture(g),
        past && !rolling ? past : null,
        tuned ? `**Prochain lancer** : ${sideName(g.over)} **${two(target(g.chance, g.over))}**` : null,
        `Mise **${fmt(g.bet)}** ${economy.UNIT} · chance **${two(g.chance)} %** · ${x(multiplier(g.chance))}`,
        `Gain possible **${fmt(pays(g.bet, g.chance))}** ${economy.UNIT}`,
        rolling ? null : `Solde ${economy.money(r.balance)}`,
        !rolling && broke ? broke : null,
        rolling ? null : economy.jackpotLine(g.bet),
      ].filter(Boolean).join('\n'),
    }],
    components: [
      { type: 1, components: [
        { type: 2, style: 3, label: `Lancer (${fmt(g.bet)})`, emoji: { name: '🎲' }, custom_id: `dc:roll:${g.id}`, disabled: rolling || r.balance < g.bet },
        { type: 2, style: 2, label: '½', custom_id: `dc:half:${g.id}`, disabled: rolling || g.bet <= 1 },
        { type: 2, style: 2, label: '2×', custom_id: `dc:double:${g.id}`, disabled: rolling || g.bet >= MAX_BET || g.bet === 0 },
      ] },
      { type: 1, components: [
        { type: 2, style: 2, label: g.over ? 'Au-dessus' : 'En dessous', emoji: { name: '🔃' }, custom_id: `dc:flip:${g.id}`, disabled: rolling },
        { type: 2, style: 2, label: 'Réglages', emoji: { name: '🎚️' }, custom_id: `dc:edit:${g.id}`, disabled: rolling },
        ...economy.loanButtons(g.userId, 'jeu'),
        ...economy.siteButtons('dice'),
      ] },
      { type: 1, components: [{
        type: 3, custom_id: `dc:odds:${g.id}`, disabled: rolling, placeholder: `Chance ${two(g.chance)} % · ${x(multiplier(g.chance))}`,
        options: PRESETS.map((c) => ({ label: `${x(multiplier(c))}`, description: `${two(c)} % de chances`, value: String(c) })),
      }] },
    ],
    allowed_mentions: NO_PING,
  };
}
const gameMessage = (g) => view(g, false);
const rollingMessage = (g) => view(g, true);

// Fenêtre « Réglages » (custom_id dc:mod:<id>) : mise, chance et côté, pré-remplis.
function settingsModal(id, userId) {
  const g = get(id);
  if (!g || g.userId !== userId) return null;
  const input = (custom_id, label, value, max_length) => ({ type: 1, components: [{ type: 4, custom_id, style: 1, required: true, min_length: 1, max_length, label, value }] });
  return {
    custom_id: `dc:mod:${id}`,
    title: 'Dice · réglages',
    components: [
      input('bet', `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, String(g.bet), 12),
      input('chance', 'Chance de gagner, en % (1 à 95)', two(g.chance), 6),
      input('side', 'Au-dessus ou en dessous du seuil', g.over ? 'au-dessus' : 'en dessous', 12),
    ],
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Lance le dé : règle ta chance, jusqu'à ×${multiplier(MIN_CHANCE)}`,
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET },
      { type: 10, name: 'chance', description: 'Chance de gagner en % (48,5 par défaut : ×2)', required: false, min_value: MIN_CHANCE / 100, max_value: MAX_CHANCE / 100 },
      { type: 3, name: 'sens', description: 'Au-dessus du seuil (par défaut) ou en dessous', required: false, choices: [{ name: 'Au-dessus', value: 'dessus' }, { name: 'En dessous', value: 'dessous' }] },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MIN_BET, MAX_BET, SIDES, MIN_CHANCE, MAX_CHANCE, DEFAULT_CHANCE, PRESETS, COOLDOWN_MS,
  multiplier, pays, target, wins, maxBet, start, replay, adjust, get, historyOf, parseBet, parseChance, parseSide, sweep, resetForTests,
  EMOJI_KEYS, phrase, barKeys, markerKeys, gameMessage, rollingMessage, settingsModal, commandPayload,
};
