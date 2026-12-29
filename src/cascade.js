'use strict';
// /cascade mise:<ROY> risque : une bille lâchée en haut d'un triangle de 12 rangées de clous part à gauche ou à droite à chaque
// rangée et finit dans une des 13 cases, qui multiplie la mise (demandé par le créateur le 26 déc. 2026). Les bords paient le plus
// et tombent rarement. Trois risques, qui rendent tous 97 % des mises. La partie se règle d'un coup : la bille est tirée au sort,
// payée, puis montrée. Jusqu'à MAX_BALLS billes à la fois, chacune à la mise (demandé le 27 déc. 2026). Une mise dont le bord dépasserait ce que la banque paie est refusée : aucun gain n'est jamais rogné.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const { WEB, newId } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'cascade';
const BUTTON_RE = /^cd:(again|other):([a-f0-9]{8})$/;
const MODAL_RE = /^cd:mod:([a-f0-9]{8})$/;
const ROWS = 12;
const MIN_BET = 0; // 0 : partie pour le fun
const MAX_BET = 10_000;
const MAX_BALLS = 10;
const FINISHED_MS = 30 * 60_000; // « Rejouer » reste possible 30 min
const COOLDOWN_MS = 3_000;
// Multiplicateurs du centre vers un bord ; la case k (0 à 12, nombre de rebonds à droite) est à |k − 6| du centre.
const RISKS = {
  faible: { label: 'Faible', table: [0.5, 0.9, 1.1, 1.4, 2.2, 3, 8] },
  moyen: { label: 'Moyen', table: [0.3, 0.6, 1.1, 1.9, 4, 10, 25] },
  eleve: { label: 'Élevé', table: [0.2, 0.3, 0.7, 2, 7, 25, 108] },
};
const DEFAULT_RISK = 'moyen';
const multiplier = (risk, slot) => RISKS[risk].table[Math.abs(slot - ROWS / 2)];
const slots = (risk) => Array.from({ length: ROWS + 1 }, (_, k) => multiplier(risk, k));
const top = (risk) => multiplier(risk, 0);
const pays = (bet, mult) => Math.floor(bet * mult + 1e-9);
// Plus grosse mise que la banque peut suivre à ce risque : son bord ne dépasse pas ce qu'elle paie par partie.
const maxBet = (risk) => Math.min(MAX_BET, Math.floor(economy.maxWin() / (top(risk) - 1)));

const games = new Map(); // parties réglées, gardées pour « Rejouer »
const get = (id) => games.get(id) || null;
function resetForTests() { games.clear(); }
const drawPath = () => Array.from({ length: ROWS }, () => crypto.randomInt(2)); // 0 : à gauche, 1 : à droite

// bet : la mise de chaque bille. Toutes les billes réunies ne dépassent pas maxBet : même toutes au bord, rien n'est rogné.
function start({ userId, channelId, bet, risk = DEFAULT_RISK, balls = 1, now = Date.now(), path = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (!Number.isInteger(balls) || balls < 1 || balls > MAX_BALLS) return { ok: false, reason: 'balls' };
  if (!Object.hasOwn(RISKS, risk)) return { ok: false, reason: 'risk' };
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  const total = bet * balls;
  if (total > 0 && total > maxBet(risk)) return { ok: false, reason: 'bank', max: Math.floor(maxBet(risk) / balls) };
  const id = newId();
  const held = economy.hold(userId, id, total, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: total };
  const drops = Array.from({ length: balls }, () => {
    const way = path || drawPath();
    const slot = way.reduce((n, step) => n + step, 0);
    return { path: way, slot, mult: multiplier(risk, slot) };
  });
  const due = drops.reduce((t, d) => t + pays(bet, d.mult), 0);
  const best = drops.reduce((a, d) => (d.mult > a.mult ? d : a));
  const { payout, balance, capped } = economy.settle(userId, id, due, COMMAND_NAME);
  // Une salve compte pour une partie, avec son meilleur multiplicateur.
  const jackpots = economy.recordCasino(userId, COMMAND_NAME, total, payout, best.mult, channelId === WEB);
  const g = { id, userId, channelId, bet, risk, balls, state: 'done', at: now, message: null, result: { ...best, drops, payout, net: payout - total, balance: jackpots.length ? economy.balance(userId) : balance, jackpots, due: capped ? due : null, outcome: payout > total ? 'win' : payout === total ? 'push' : 'lose' } };
  games.set(id, g);
  return { ok: true, game: g };
}

// Rejouer depuis un message de fin : même mise et même risque, ou d'autres. Seul le joueur de la partie le peut.
function replay(id, userId, bet = null, risk = null, balls = null) {
  const f = get(id);
  if (!f) return { ok: false, reason: 'gone' };
  if (f.userId !== userId) return { ok: false, reason: 'not_player' };
  const res = start({ userId, channelId: f.channelId, bet: bet ?? f.bet, risk: risk ?? f.risk, balls: balls ?? f.balls });
  if (res.ok) games.delete(id);
  return res;
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
// « Élevé », « eleve », « e » → eleve ; rien de reconnu : null.
function parseRisk(text) {
  const t = String(text || '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
  return t ? Object.keys(RISKS).find((k) => k.startsWith(t)) || null : null;
}
function sweep(now = Date.now()) {
  for (const [id, g] of games) if (now - g.at > FINISHED_MS) games.delete(id);
}

// ---------- messages ----------
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const x = (m) => `×${m.toLocaleString('fr-FR')}`;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const PHRASES = {
  win: ['La bille a fait ton boulot à ta place.', 'Tombée du bon côté. Profite, ça ne durera pas.', 'Tu n\'as rien fait et tu gagnes. Ton talent habituel.'],
  push: ['Tout ça pour récupérer ta mise. Palpitant.'],
  lose: ['En plein milieu, là où ça ne paie rien. Bravo.', 'La bille a choisi le trou le plus triste.', 'Même la gravité ne veut pas de toi riche.'],
};
const phrase = (g, rand = Math.random) => pick(PHRASES[g.result.outcome], rand);

// En emojis d'application (demandé par le créateur le 29 déc. 2026, le dessin en texte passait à la ligne sur téléphone) : une
// tuile couvre deux rangées (haut-gauche : la paire, bas-droite : l'impaire), et la bille prend la couleur de ce que paierait la
// case sous elle : rouge (perd), or (gagne), violet (×4 et plus). Dernière ligne : les 13 cases.
const EMOJI_KEYS = [...[...'0prov'].flatMap((a) => [...'0prov'].map((b) => `cas_${a}${b}`)), ...[...'rov'].flatMap((k) => [`cas_s${k}`, `cas_b${k}`])];
const shade = (mult) => (mult < 1 ? 'r' : mult < 4 ? 'o' : 'v');
const emo = (key) => appEmojis.markup(key, '');
const painted = () => EMOJI_KEYS.every(emo);
const cups = (risk, hit) => slots(risk).map((m, k) => emo(`cas_${hit.includes(k) ? 'b' : 's'}${shade(m)}`)).join('');
function tiles(path, risk) {
  const grid = Array.from({ length: ROWS }, () => new Map()); // demi-colonne → clou ou bille, par rangée
  let at = 0;
  for (let row = 0; row < ROWS; row++) {
    for (let j = 0; j <= row; j++) {
      const col = ROWS - row + 2 * j;
      grid[row].set(col, j === at ? shade(multiplier(risk, ROWS / 2 - Math.floor(Math.abs(col - ROWS) / 2))) : 'p');
    }
    at += path[row];
  }
  const lines = Array.from({ length: ROWS / 2 }, (_, i) => {
    const cells = Array.from({ length: ROWS }, (_v, c) => `${grid[2 * i].get(2 * c) || '0'}${grid[2 * i + 1].get(2 * c + 1) || '0'}`);
    while (cells.at(-1) === '00') cells.pop();
    return cells.map((c) => emo(`cas_${c}`)).join('');
  });
  return [...lines, cups(risk, [at])].join('\n');
}
// Le triangle en texte, tant que les emojis ne sont pas publiés.
function board(path) {
  let at = 0;
  return Array.from({ length: ROWS + 1 }, (_, row) => {
    if (row) at += path[row - 1];
    return ' '.repeat(ROWS - row) + Array.from({ length: row + 1 }, (_v, k) => (k === at ? '●' : '·')).join(' ');
  }).join('\n');
}

function gameMessage(g, rand = Math.random) {
  const r = g.result;
  const broke = economy.brokeText(g.userId);
  const many = g.balls > 1;
  const total = g.bet * g.balls;
  // Plusieurs billes : les cases touchées, puis les multiplicateurs dans l'ordre, les gagnants en gras.
  const drops = () => [painted() ? cups(g.risk, r.drops.map((d) => d.slot)) : null, r.drops.map((d) => (d.mult > 1 ? `**${x(d.mult)}**` : x(d.mult))).join(' · ')].filter(Boolean).join('\n');
  return {
    content: '',
    embeds: [{
      color: r.outcome === 'win' ? 0x57f287 : r.outcome === 'push' ? 0x4f545c : 0xed4245,
      title: `🔻 Cascade · ${many ? `${g.balls} billes` : x(r.mult)}`,
      description: [
        economy.jackpotWonLine(r.jackpots),
        economy.netLine(r.net),
        `<@${g.userId}> · risque ${RISKS[g.risk].label.toLowerCase()} · *${phrase(g, rand)}*`,
        many ? drops() : painted() ? tiles(r.path, g.risk) : `\`\`\`\n${board(r.path)}\n\`\`\``,
        `Mise **${many ? `${g.balls} × ` : ''}${fmt(g.bet)}** ${economy.UNIT}\nSolde ${economy.money(r.balance)}`,
        broke || null,
        r.due ? economy.cappedLine(r.due, r.payout) : null,
        economy.jackpotLine(total),
      ].filter(Boolean).join('\n'),
      footer: { text: `Cases, du bord au centre : ${[...RISKS[g.risk].table].reverse().map(x).join(' · ')}` },
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: `Rejouer (${many ? `${g.balls} × ` : ''}${fmt(g.bet)})`, emoji: { name: '🔁' }, custom_id: `cd:again:${g.id}`, disabled: r.balance < total },
      { type: 2, style: 2, label: 'Autre mise', emoji: { name: '🎚️' }, custom_id: `cd:other:${g.id}` },
      ...economy.loanButtons(g.userId, 'jeu'),
      ...economy.siteButtons('cascade'),
    ] }],
    allowed_mentions: NO_PING,
  };
}

// Fenêtre « Autre mise » (custom_id cd:mod:<id>) : la mise et le risque, pré-remplis avec la dernière partie.
function betModal(id, userId) {
  const f = get(id);
  if (!f || f.userId !== userId) return null;
  return {
    custom_id: `cd:mod:${id}`,
    title: 'Cascade · autre mise',
    components: [
      { type: 1, components: [{ type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12, label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(f.bet) }] },
      { type: 1, components: [{ type: 4, custom_id: 'risk', style: 1, required: true, min_length: 1, max_length: 6, label: 'Risque : faible, moyen ou élevé', value: RISKS[f.risk].label.toLowerCase() }] },
      { type: 1, components: [{ type: 4, custom_id: 'balls', style: 1, required: true, min_length: 1, max_length: 2, label: `Billes (1 à ${MAX_BALLS}), chacune à ta mise`, value: String(f.balls) }] },
    ],
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Lâche une bille à travers les clous : les bords paient jusqu'à ×${top('eleve')}`,
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET },
      { type: 3, name: 'risque', description: 'Plus c\'est risqué, plus les bords paient (moyen par défaut)', required: false, choices: Object.entries(RISKS).map(([value, r]) => ({ name: r.label, value })) },
      { type: 4, name: 'billes', description: 'Plusieurs billes d\'un coup, à ta mise chacune', required: false, min_value: 1, max_value: MAX_BALLS },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, ROWS, RISKS, DEFAULT_RISK, MIN_BET, MAX_BET, MAX_BALLS, COOLDOWN_MS,
  multiplier, slots, top, pays, maxBet, start, replay, get, parseBet, parseRisk, sweep, resetForTests,
  phrase, board, tiles, EMOJI_KEYS, gameMessage, betModal, commandPayload,
};
