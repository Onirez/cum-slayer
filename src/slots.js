'use strict';
// /slots mise:<ROY> machine : trois machines à sous originales (demandées par le créateur le 28 déc. 2026), sur Discord et sur le
// site, avec les gains et les bonus de src/slots_math.js. Un tour se règle d'un coup : tiré au sort, payé, puis montré. La banque
// doit pouvoir payer COVER fois la mise ; au-delà de ce qu'elle paie par partie, le gain est plafonné et la partie l'affiche (🏦).
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const { WEB, newId } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');
const { MACHINES, MAX_WIN, play } = require('./slots_math');

const COMMAND_NAME = 'slots';
const BUTTON_RE = /^sl:(again|other):([a-f0-9]{8})$/;
const MODAL_RE = /^sl:mod:([a-f0-9]{8})$/;
const MIN_BET = 0; // 0 : partie pour le fun
const MAX_BET = 10_000;
const COVER = 50;
const FINISHED_MS = 30 * 60_000;
const COOLDOWN_MS = 3_000;
const DEFAULT_MACHINE = 'cochons';
const pays = (bet, mult) => Math.floor(bet * mult + 1e-9);
const maxBet = () => Math.max(0, Math.min(MAX_BET, Math.floor(economy.maxWin() / COVER)));

const games = new Map();
const get = (id) => games.get(id) || null;
function resetForTests() { games.clear(); }

function start({ userId, channelId, bet, machine = DEFAULT_MACHINE, now = Date.now(), round = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (!Object.hasOwn(MACHINES, machine)) return { ok: false, reason: 'machine' };
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  if (bet > maxBet()) return { ok: false, reason: 'bank', max: maxBet() };
  const ceiling = Math.max(bet, economy.maxWin()); // ce que la banque paie par partie, lu avant la mise
  const id = newId();
  const held = economy.hold(userId, id, bet, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  const drawn = round || play(machine);
  const due = pays(bet, drawn.mult);
  const { payout, balance } = economy.settle(userId, id, Math.min(due, ceiling), COMMAND_NAME);
  const capped = payout < due;
  const jackpots = economy.recordCasino(userId, COMMAND_NAME, bet, payout, drawn.mult, channelId === WEB);
  const g = { id, userId, channelId, bet, machine, state: 'done', at: now, message: null, result: { ...drawn, payout, net: payout - bet, balance: jackpots.length ? economy.balance(userId) : balance, jackpots, due: capped ? due : null, outcome: payout > bet ? 'win' : payout === bet ? 'push' : 'lose' } };
  games.set(id, g);
  return { ok: true, game: g };
}

function replay(id, userId, bet = null, machine = null) {
  const f = get(id);
  if (!f) return { ok: false, reason: 'gone' };
  if (f.userId !== userId) return { ok: false, reason: 'not_player' };
  const res = start({ userId, channelId: f.channelId, bet: bet ?? f.bet, machine: machine ?? f.machine });
  if (res.ok) games.delete(id);
  return res;
}
// La page du site tire une phrase par partie finie, comme pour les autres jeux ; ici les rouleaux parlent d'eux-mêmes.
const phrase = () => '';
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
function sweep(now = Date.now()) {
  for (const [id, g] of games) if (now - g.at > FINISHED_MS) games.delete(id);
}

// ---------- messages ----------
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const x = (m) => `×${m.toLocaleString('fr-FR')}`;

// Emojis d'application (assets/slot-emojis, sl_<symbole>), repli sur un emoji standard.
const FALLBACK = {
  marteau: '🔨', truelle: '🧱', metre: '📏', pomme: '🍎', navet: '🥕', rose: '🐷', bleu: '🐽', vert: '🐖', porte: '🚪', casque: '⛑️', scie: '🪚',
  paille: '🌾', bois: '🪵', brique: '🧱', villa: '🏰', loup: '🐺', vide: '⬛',
  sucre: '🍬', boule: '🔮', chaussette: '🧦', cloche: '🔔', biscuit: '🍪', renne: '🦌', lutin: '🧝', noel: '🎅', etoile: '🌟', cadeau: '🎁',
  rubis: '🔴', saphir: '🔵', emeraude: '🟢', amethyste: '🟣', bourse: '💰', calice: '🏆', sceptre: '🪄', couronne: '👑', sceau: '📜', orbe: '✨', tourne_cochons: '🎰', tourne_minuit: '🎰', tourne_tresor: '🎰',
};
const EMOJI_KEYS = Object.keys(FALLBACK).map((k) => `sl_${k}`);
const icon = (s) => (s[0] === 'x' ? appEmojis.markup('sl_orbe', '✨') : appEmojis.markup(`sl_${s}`, FALLBACK[s]));
const HOUSES = ['vide', 'paille', 'bois', 'brique', 'villa'];
// Une grille en colonnes, affichée ligne par ligne.
const gridText = (grid) => grid[0].map((_, y) => grid.map((col) => icon(col[y])).join('')).join('\n');
const orbsOf = (grid) => grid.flat().filter((s) => s[0] === 'x');
const PRIZE_NAMES = { x5: '×5', x10: '×10', x20: '×20', mini: 'MINI ×25', mineur: 'MINEUR ×50', majeur: 'MAJEUR ×100', grand: 'GRAND ×500', casques: 'les casques !', villas: 'six maisons de brique !' };

const houseGrid = (levels) => gridText(levels.map((c) => c.map((l) => HOUSES[l])));

// Les images d'un tour, dans l'ordre, pour Discord : { grid, text, key }. key : grand moment.
function scenes(g) {
  const k = g.result.scale;
  const m = (v) => x(Math.round(v * k * 100) / 100);
  const out = [];
  const add = (text, grid = '', key = false) => out.push({ text, grid, key });
  for (const s of g.result.steps) {
    if (s.type === 'spin') add(s.mult ? `**${m(s.mult)}** sur les symboles` : '', gridText(s.grid), true);
    else if (s.type === 'trigger') add(s.bonus === 'casques' ? `${icon('casque')} **Casques !** Les tours gratuits commencent.` : s.bonus === 'hotte' ? `${icon('cadeau')} **La hotte s'ouvre !** Trois tours, chaque cadeau les remet à trois.` : `${icon('sceau')} **${s.seals} sceaux !** Dix tours gratuits, les multiplicateurs s'additionnent.`, s.houses ? houseGrid(s.houses) : '', true);
    else if (s.type === 'hats') add(`${icon('casque')} Tours restants : **${s.left}**`, houseGrid(s.houses));
    else if (s.type === 'blow') add(`${icon('loup')} **Le loup souffle tout !**\n${s.prizes[0].map((_, y) => s.prizes.map((col) => (col[y] ? `\`${m(col[y])}\`` : '`  · `')).join(' ')).join('\n')}\nMaisons : **${m(s.mult)}**`, houseGrid(s.houses), true);
    else if (s.type === 'wheel') add(`${icon('scie')} **La roue de la scie** s'arrête sur **${PRIZE_NAMES[s.prize]}**`, '', true);
    else if (s.type === 'sack') add(`Butin **${m(s.loot)}** · palier **${s.stage}/5** (×${s.factor}) · tours **${s.left}**\n${{ rien: 'Rien ce tour-ci.', cadeau: `Un cadeau : **${m(s.value)}**`, double: '**Le butin double !**', etage: '**Un palier de plus !**' }[s.got]}`, s.got === 'rien' ? icon('vide') : icon(s.got === 'etage' ? 'etoile' : 'cadeau'));
    else if (s.type === 'delivery') add(`${icon('renne')} **Livraison !** Butin ${m(s.loot)} × palier ${s.factor} = **${m(s.mult)}**`, '', true);
    else if (s.type === 'tumble') add([orbsOf(s.grid).length ? `Orbes : ${orbsOf(s.grid).join(' ')}` : '', s.wins.length ? `${s.wins.map((w) => `${w.n} ${icon(w.sym)}`).join(' · ')} : **${m(s.mult)}**` : ''].filter(Boolean).join('\n'), gridText(s.grid), s.wins.length === 0 && !s.free);
    else if (s.type === 'total' && s.factor > 1) add(`${icon('orbe')} ${m(s.won)} × ${s.factor} = **${m(s.mult)}**`, '', !s.free);
    else if (s.type === 'free') add(`${icon('sceau')} Tours restants : **${s.left}** · multiplicateur cumulé ×${s.bank || 1} · total **${m(s.won)}**`);
  }
  // Une image sans grille garde la dernière affichée.
  out.forEach((o, i) => { if (!o.grid) o.grid = out[i - 1]?.grid || ''; });
  return out;
}
// Les rouleaux de la première grille s'arrêtent de gauche à droite ; les autres tournent encore.
function reelStops(g) {
  const { grid } = g.result.steps[0];
  const stop = (n) => ({ text: 'Les rouleaux s\'arrêtent…', grid: gridText(grid.map((col, r) => (r < n ? col : col.map(() => `tourne_${g.machine}`)))) });
  return [stop(2), stop(grid.length - 1)];
}
// Les images intermédiaires : l'arrêt des rouleaux, puis au plus `max` moments du tour, avant le résultat.
function frames(g, max = 4) {
  const rest = scenes(g).slice(0, -1);
  const picked = rest.length <= max ? rest : Array.from({ length: max }, (_, i) => rest[Math.floor((i * (rest.length - 1)) / (max - 1))]);
  return [...reelStops(g), ...picked];
}

const BASE = (g) => ({ title: `${MACHINES[g.machine].emoji} ${MACHINES[g.machine].label}`, footer: { text: `Gain maximal ×${MAX_WIN} · rend 96 % des mises sur la durée` } });
// Tout est dans le bloc (demandé par le créateur le 29 déc. 2026, la grille au-dessus faisait bizarre) : la machine entre deux
// traits, emojis en grand, puis ce qui se passe. Les deux parties sont toujours là, pour que le message ne saute pas.
const big = (grid) => grid.split('\n').map((l) => `# ${l}`).join('\n');
const reelsFields = (grid, lines) => [{ name: '\u200b', value: big(grid) }, { name: '\u200b', value: lines.filter(Boolean).join('\n') }];
// Une image en cours de tour : pas de résultat ni de boutons.
function frameMessage(g, scene) {
  return { content: '', embeds: [{ ...BASE(g), color: 0x4f545c, fields: reelsFields(scene.grid, [`<@${g.userId}> · mise **${fmt(g.bet)}** ${economy.UNIT}`, scene.text]) }], components: [], ruled: true, allowed_mentions: NO_PING };
}
const spinning = (g) => {
  const { reels, rows } = MACHINES[g.machine].rules;
  return frameMessage(g, { grid: Array(rows).fill(icon(`tourne_${g.machine}`).repeat(reels)).join('\n'), text: 'Les rouleaux tournent…' });
};

function gameMessage(g) {
  const r = g.result;
  const all = scenes(g);
  const bonus = r.steps.some((s) => s.type === 'trigger' || s.type === 'wheel');
  // Avec bonus : son dernier grand moment ; sans : la dernière grille.
  const shown = bonus ? all.filter((s) => s.key).pop() : all.filter((s) => s.grid).pop();
  const broke = economy.brokeText(g.userId);
  return {
    content: '',
    ruled: true,
    embeds: [{
      ...BASE(g),
      color: r.outcome === 'win' ? 0x57f287 : r.outcome === 'push' ? 0x4f545c : 0xed4245,
      fields: reelsFields(shown.grid, [
        economy.jackpotWonLine(r.jackpots),
        economy.netLine(r.net),
        `<@${g.userId}> · mise **${fmt(g.bet)}** ${economy.UNIT} · ${x(r.mult)}${bonus ? ' · **bonus !**' : ''}`,
        shown.text,
        `Solde ${economy.money(r.balance)}`,
        broke,
        r.due ? economy.cappedLine(r.due, r.payout) : null,
        economy.jackpotLine(g.bet),
      ]),
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: `Relancer (${fmt(g.bet)})`, emoji: { name: '🎰' }, custom_id: `sl:again:${g.id}`, disabled: r.balance < g.bet },
      { type: 2, style: 2, label: 'Autre mise', emoji: { name: '🎚️' }, custom_id: `sl:other:${g.id}` },
      ...economy.loanButtons(g.userId, 'jeu'),
      ...economy.siteButtons('slots'),
    ] }],
    allowed_mentions: NO_PING,
  };
}

// « Élevé » → rien ; « cochons », « noel », « tresor » ou le nom d'une machine → sa clé.
function parseMachine(text) {
  const clean = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
  const t = clean(text);
  return t ? Object.keys(MACHINES).find((k) => k.startsWith(t) || clean(MACHINES[k].label).includes(t)) || null : null;
}

function betModal(id, userId) {
  const f = get(id);
  if (!f || f.userId !== userId) return null;
  return {
    custom_id: `sl:mod:${id}`,
    title: 'Machines à sous · autre mise',
    components: [
      { type: 1, components: [{ type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12, label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(f.bet) }] },
      { type: 1, components: [{ type: 4, custom_id: 'machine', style: 1, required: true, min_length: 1, max_length: 30, label: 'Machine : cochons, minuit ou trésor', value: f.machine }] },
    ],
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Trois machines à sous, avec leurs bonus : jusqu'à ×${MAX_WIN}`,
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET },
      { type: 3, name: 'machine', description: 'Quelle machine (Les Trois Cochons par défaut)', required: false, choices: Object.entries(MACHINES).map(([value, m]) => ({ name: m.label, value })) },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MACHINES, DEFAULT_MACHINE, MIN_BET, MAX_BET, MAX_WIN, COVER, COOLDOWN_MS, EMOJI_KEYS,
  pays, maxBet, start, replay, get, phrase, parseBet, parseMachine, sweep, resetForTests, scenes, frames, frameMessage, spinning, gameMessage, betModal, commandPayload,
};
