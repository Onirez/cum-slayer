'use strict';
// /roulette mise pari numero : roulette européenne (0 à 36, un seul zéro), demandée par le créateur le 24 déc. 2026. Une seule
// table, la même sur Discord et sur le site (site/roulette.js) : BET_MS pour miser à partir de la première mise, moins si tous les
// joueurs sont prêts, puis la bille tourne SPIN_MS et tout le monde est réglé en même temps.
// Gains, mise comprise : numéro ×36, douzaine et colonne ×3, les autres ×2. Le zéro fait perdre tout sauf le 0 : 36/37 des mises
// rendues en moyenne (97,3 %).
// Le numéro est tiré quand les jeux sont faits (rien à deviner avant). Mises débitées tout de suite (economy.hold), rendues si le
// pont redémarre. Une mise que la banque ne pourrait pas payer, avec toutes celles de la table, est refusée.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const { newId, WEB } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'roulette';
const BUTTON_RE = /^ro:(bet|go|clear|again):([a-f0-9]{8})(?::([a-z0-9]+))?$/;
const MODAL_RE = /^ro:mod:([a-f0-9]{8}):([a-z0-9]+)$/;
const MIN_BET = 0; // 0 : pour le fun, comme aux autres jeux de casino
const MAX_BET = 10_000; // par joueur et par tour, toutes ses mises réunies
const MAX_SPOTS = 12; // cases différentes par joueur
const MAX_PLAYERS = 20;
const BET_MS = 30_000;
const SPIN_MS = 7_000;
// Sur Discord, la roue ralentit image par image : [ms après le lancer, cases encore à passer, colonne de la bille sur la piste (null :
// tombée dans sa case)]. Avant la première image, des emojis animés défilent tout seuls. Une image sur deux par la voie lente (SLOW).
const FRAMES = [[2_600, 11, 1], [3_050, 8, 3], [3_500, 5, 0], [4_000, 3, 4], [4_600, 2, 3], [5_250, 1, 2], [5_950, 0, null]];
const FINISHED_MS = 30 * 60_000;
const COOLDOWN_MS = 1_000;
const PAST = 12; // derniers numéros affichés

// Ordre des numéros sur le cylindre européen.
const WHEEL = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const colorOf = (n) => (n === 0 ? 'vert' : RED.has(n) ? 'rouge' : 'noir');
// Cases du tapis : name, ce qu'elle rend (mise comprise) et les numéros qu'elle couvre.
const dozen = (d) => (n) => n > 0 && Math.ceil(n / 12) === d;
const column = (c) => (n) => n > 0 && (n - 1) % 3 === c - 1;
const SPOTS = {
  rouge: { icon: '🔴', name: 'Rouge', mult: 2, has: (n) => RED.has(n) },
  noir: { icon: '⚫', name: 'Noir', mult: 2, has: (n) => n > 0 && !RED.has(n) },
  pair: { name: 'Pair', mult: 2, has: (n) => n > 0 && n % 2 === 0 },
  impair: { name: 'Impair', mult: 2, has: (n) => n % 2 === 1 },
  manque: { name: '1 à 18', mult: 2, has: (n) => n > 0 && n <= 18 },
  passe: { name: '19 à 36', mult: 2, has: (n) => n >= 19 },
  d1: { name: '1 à 12', mult: 3, has: dozen(1) },
  d2: { name: '13 à 24', mult: 3, has: dozen(2) },
  d3: { name: '25 à 36', mult: 3, has: dozen(3) },
  c1: { name: 'Colonne 1', mult: 3, has: column(1) },
  c2: { name: 'Colonne 2', mult: 3, has: column(2) },
  c3: { name: 'Colonne 3', mult: 3, has: column(3) },
};
const OUTSIDE = Object.keys(SPOTS);
for (let k = 0; k <= 36; k++) SPOTS[`n${k}`] = { name: `Numéro ${k}`, number: k, mult: 36, has: (n) => n === k };
const isSpot = (key) => typeof key === 'string' && Object.hasOwn(SPOTS, key);

const rounds = new Map(); // id -> tour
const past = []; // derniers numéros sortis, le plus récent d'abord
const lastStake = new Map(); // joueur -> dernière mise saisie (pré-remplit la fenêtre)
let draw = () => crypto.randomInt(37);
function resetForTests(fn = null) { rounds.clear(); past.length = 0; lastStake.clear(); draw = fn || (() => crypto.randomInt(37)); }
const get = (id) => rounds.get(id) || null;
const current = () => [...rounds.values()].find((g) => g.state !== 'done') || null;
const holdKey = (g, id) => `${g.id}:${id}`;
const players = (g) => [...g.players.values()];
const entries = (g) => players(g).flatMap((p) => [...p.bets]);
const total = (list) => list.reduce((t, [, amount]) => t + amount, 0);
const dueFor = (list, n) => list.reduce((t, [key, amount]) => t + (SPOTS[key].has(n) ? amount * SPOTS[key].mult : 0), 0);
// Le plus que la banque peut perdre sur ces mises, au pire numéro.
const exposure = (list) => Math.max(...WHEEL.map((n) => dueFor(list, n))) - total(list);
// Ce qu'on peut encore miser sur une case sans dépasser ce que la banque peut payer.
function roomFor(key, g = current()) {
  const list = g ? entries(g) : [];
  const worst = Math.max(...WHEEL.filter(SPOTS[key].has).map((n) => dueFor(list, n)));
  return Math.max(0, Math.floor((economy.maxWin() + total(list) - worst) / (SPOTS[key].mult - 1)));
}

// Miser : bets = [[case, montant], …], tout ou rien. Rejoint la table, ou en ouvre une dans ce salon (created).
function place({ channelId, userId, bets, web = false, now = Date.now() }) {
  if (!bets.length || !bets.every(([key]) => isSpot(key))) return { ok: false, reason: 'spot' };
  if (!bets.every(([, n]) => Number.isInteger(n) && n >= MIN_BET && n <= MAX_BET)) return { ok: false, reason: 'bet' };
  const stake = total(bets);
  if (stake > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  const cur = current();
  if (cur && cur.state === 'spin') return { ok: false, reason: 'spinning', game: cur };
  const mine = cur && cur.players.get(userId);
  if (cur && !mine && cur.players.size >= MAX_PLAYERS) return { ok: false, reason: 'full', game: cur };
  if ((mine ? mine.stake : 0) + stake > MAX_BET) return { ok: false, reason: 'max', left: MAX_BET - (mine ? mine.stake : 0) };
  if (new Set([...(mine ? mine.bets.keys() : []), ...bets.map(([key]) => key)]).size > MAX_SPOTS) return { ok: false, reason: 'spots' };
  const before = cur ? entries(cur) : [];
  const risk = exposure([...before, ...bets]);
  if (stake > 0 && risk > economy.maxWin() && risk > exposure(before)) return { ok: false, reason: 'bank', room: bets.length === 1 ? roomFor(bets[0][0], cur) : null };
  const g = cur || { id: newId(), channelId, state: 'bets', deadline: now + BET_MS, players: new Map(), n: null, message: null, dirty: false, result: null };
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
  if (g.state === 'spin') return { ok: false, reason: 'spinning', game: g };
  const p = g.players.get(userId);
  return p ? { ok: true, game: g, player: p } : { ok: false, reason: 'not_player' };
}
// Reprendre ses mises avant que la bille parte. Plus personne à la table : le tour est annulé.
function clear(id, userId, now = Date.now()) {
  const m = mineIn(id, userId);
  if (!m.ok) return m;
  const { game: g } = m;
  economy.refund(holdKey(g, userId));
  g.players.delete(userId); g.dirty = true;
  if (!g.players.size) { g.state = 'done'; g.endedAt = now; g.result = { cancelled: true, by: userId }; } else if (players(g).every((q) => q.ready)) spin(g, now);
  return { ok: true, game: g };
}
// Prêt : la bille part dès que tous ceux qui ont misé le sont.
function ready(id, userId, now = Date.now()) {
  const m = mineIn(id, userId);
  if (!m.ok) return m;
  m.player.ready = true; m.game.dirty = true;
  if (players(m.game).every((p) => p.ready)) spin(m.game, now);
  return { ok: true, game: m.game };
}
// Refaire ses mises d'un tour fini.
function again(id, userId, { channelId, web = false, now = Date.now() } = {}) {
  const g = get(id);
  if (!g || g.state !== 'done') return { ok: false, reason: 'gone' };
  const p = g.players.get(userId);
  if (!p) return { ok: false, reason: 'not_player' };
  return place({ channelId: channelId ?? g.channelId, userId, bets: [...p.bets], web, now });
}

function spin(g, now) {
  g.state = 'spin'; g.n = draw(); g.spinAt = now; g.deadline = now + SPIN_MS; g.frame = -1; g.dirty = true;
}
function settle(g, now) {
  for (const p of players(g)) {
    const due = dueFor([...p.bets], g.n);
    const res = economy.settle(p.id, holdKey(g, p.id), due, COMMAND_NAME);
    p.payout = p.stake ? res.payout : 0;
    if (res.capped) p.due = due;
    economy.recordCasino(p.id, COMMAND_NAME, p.stake, p.payout, p.stake ? Math.floor((p.payout / p.stake) * 100) / 100 : null, g.message ? g.channelId : WEB);
  }
  g.state = 'done'; g.endedAt = now; g.dirty = true;
  g.result = { n: g.n, color: colorOf(g.n) };
  past.unshift(g.n); past.length = Math.min(past.length, PAST);
}
// Image de la course à montrer, et prochaine image : toutes par la voie rapide (g.route, voir setRoute dans slash_games.js), une sur
// deux sinon (Discord n'accepte alors que 5 modifications en 5 s).
const frameOf = (g, now) => FRAMES.findLastIndex(([ms]) => now - g.spinAt >= ms);
const nextFrame = (g) => FRAMES.findIndex((f, i) => i > g.frame && (g.route || i % 2 === 0));
// Heure du prochain événement (départ de la bille, image, arrivée), pour une minuterie à la milliseconde près ; null : rien.
function nextEvent() {
  let at = Infinity;
  for (const g of rounds.values()) {
    if (g.state === 'done') continue;
    const next = g.state === 'spin' ? nextFrame(g) : -1;
    at = Math.min(at, g.deadline, next < 0 ? Infinity : g.spinAt + FRAMES[next][0]);
  }
  return at === Infinity ? null : at;
}
// Minuterie : départ de la bille, images de la course, arrivée. Renvoie les tours dont le message est à mettre à jour.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...rounds.values()]) {
    if (g.state === 'done') {
      if (now - g.endedAt > FINISHED_MS) rounds.delete(g.id); else if (g.dirty && (g.message || !g.logged)) out.push(g);
      continue;
    }
    if (g.state === 'bets' && now >= g.deadline) spin(g, now);
    else if (g.state === 'spin' && now >= g.deadline) settle(g, now);
    else if (g.state === 'spin' && nextFrame(g) >= 0 && frameOf(g, now) >= nextFrame(g)) { g.frame = frameOf(g, now); g.dirty = true; }
    if (g.dirty) out.push(g);
  }
  return out;
}

// ---------- messages ----------
// Emojis d'application (assets/roulette-emojis, publiés avec scripts/duel_emojis.js), repli standard : pastilles des numéros (rl_),
// tuiles de la roue (rp_ : les numéros ; ro_ : le bord et la piste, les cases, les versions animées), paris, jetons et boutons.
const CASE = { rouge: 'r', noir: 'n', vert: 'v' };
const WHEEL_KEYS = [
  ...WHEEL.map((n) => `rp_${n}`), ...['bord', 'repere'].flatMap((k) => [`ro_${k}`, `ro_${k}_b`, `ro_${k}_v`]), 'ro_repere_g', 'ro_vite', 'ro_vite_case',
  ...Object.values(CASE).flatMap((c) => [`ro_case_${c}`, `ro_case_${c}_b`]),
];
const EMOJI_KEYS = [...WHEEL.map((n) => `rl_${n}`), ...WHEEL_KEYS, ...OUTSIDE.map((key) => `ro_${key}`), ...[0, 1, 2, 3, 4, 5].map((k) => `ro_j${k}`), 'ro_numero', 'ro_roue', 'ro_rejouer', 'ro_reprendre'].sort();
const DOT = { rouge: '🔴', noir: '⚫', vert: '🟢' };
const puck = (n) => appEmojis.markup(`rl_${n}`, `${DOT[colorOf(n)]}\u2060${n}`);
// Jeton de la couleur de la mise, comme sur le site : gris (pour le fun), bleu, rose, vert, violet, or.
const chip = (n) => appEmojis.markup(`ro_j${[1, 100, 500, 1000, 5000].filter((v) => n >= v).length}`, '🪙');
// La roue vue de près, 5 cases de large : le bord et la piste de la bille, les numéros, les cases. Dans un bloc de texte à elle,
// fait seulement d'emojis. null tant que les emojis ne sont pas tous publiés.
// at : place au repère sur le cylindre ; ball : colonne de la bille sur la piste ; mode : 'vite' (la roue défile) ou 'fin' (bille tombée).
function wheel(at, { ball = null, mode = null } = {}) {
  if (!WHEEL_KEYS.every((k) => appEmojis.markup(k, null))) return null;
  const cols = [0, 1, 2, 3, 4];
  const row = (key) => cols.map((c) => appEmojis.markup(key(c), '')).join('');
  const rim = (c) => (c === 2 ? 'ro_repere' : 'ro_bord');
  // Le même emoji animé sur toute la rangée : les cases défilent d'un bord à l'autre sans se désaccorder.
  if (mode === 'vite') return [row((c) => `${rim(c)}_v`), row(() => 'ro_vite'), row(() => 'ro_vite_case')].join('\n');
  const n = (c) => WHEEL[(at + c - 2 + WHEEL.length) % WHEEL.length];
  return [
    row((c) => `${rim(c)}${c === ball ? '_b' : mode === 'fin' && c === 2 ? '_g' : ''}`),
    row((c) => `rp_${n(c)}`),
    row((c) => `ro_case_${CASE[colorOf(n(c))]}${mode === 'fin' && c === 2 ? '_b' : ''}`),
  ].join('\n');
}
function wheelOf(g, now) {
  if (g.state === 'bets' || !Number.isInteger(g.n)) return wheel(WHEEL.indexOf(past[0] ?? 0));
  const [, left, ball] = g.state === 'spin' ? FRAMES[frameOf(g, now)] || [0, null] : [0, 0, null];
  return left === null ? wheel(0, { mode: 'vite' }) : wheel(WHEEL.indexOf(g.n) + left, left ? { ball } : { mode: 'fin' });
}
const NO_PING = { parse: [] };
const { fmt } = economy;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const spotText = (key) => { const { number, icon = '', name } = SPOTS[key]; return number !== undefined ? puck(number) : `${appEmojis.markup(`ro_${key}`, icon)} ${name}`.trim(); };
const betsText = (p, n = null) => [...p.bets].map(([key, amount]) => {
  const text = `${amount ? `${fmt(amount)} ${economy.UNIT} sur ` : ''}${spotText(key)}`;
  return n !== null && SPOTS[key].has(n) ? `**${text}**` : text;
}).join(' · ');
const siteTag = (p) => (p.web ? ' 🌐' : '');
const SHOWN = 12;
const listed = (lines) => (lines.length > SHOWN ? [...lines.slice(0, SHOWN), `… et ${lines.length - SHOWN} autre(s)`] : lines).join('\n');
const pastText = () => (past.length ? `Derniers : ${past.slice(0, 10).map(puck).join(' ')}` : null);
const COLOR = { rouge: 0xed4245, noir: 0x2b2d31, vert: 0x57f287 };
const PHRASES = {
  win: ['La bille t\'aime bien. Pour l\'instant.', 'La banque fait la gueule.', 'Un coup de chance, ne t\'y habitue pas.'],
  mixed: ['Il y a des heureux, et il y a les autres.', 'La banque rend d\'une main ce qu\'elle reprend de l\'autre.', 'Les uns ramassent, les autres regardent.'],
  lose: ['La banque ramasse, comme d\'habitude.', 'La bille avait un autre avis.', 'Presque. Enfin, non.'],
  zero: ['Zéro. La banque se frotte les mains.', 'Le zéro : l\'ami de personne, sauf de la banque.'],
};
// Phrase de fin, tirée une fois : la même ici et sur le site.
function phrase(g, rand = Math.random) {
  const played = players(g).filter((p) => p.stake);
  const won = played.filter((p) => p.payout > p.stake).length;
  if (!g.said) g.said = pick(won ? (won === played.length ? PHRASES.win : PHRASES.mixed) : g.n === 0 ? PHRASES.zero : PHRASES.lose, rand);
  return g.said;
}
// Sans les emojis de la roue : un bout du cylindre qui défile devant le repère, jusqu'au numéro sorti.
function strip(g, now) {
  const at = WHEEL.indexOf(g.n) + (FRAMES[frameOf(g, now)] || [0, 16])[1];
  const n = (d) => puck(WHEEL[(at + d + WHEEL.length * 2) % WHEEL.length]);
  return `## ${n(-2)} ${n(-1)} ▸ ${n(0)} ◂ ${n(1)} ${n(2)}`;
}
// Ce que fait la bille, d'après les cases encore à passer.
function spinText(g, now) {
  const f = FRAMES[frameOf(g, now)];
  return !f ? 'La bille est lancée…' : f[1] > 2 ? 'Elle ralentit…' : f[1] ? 'Elle hésite…' : `Elle tombe sur le ${puck(g.n)} !`;
}

const btn = (g, style, label, action, arg, disabled, emoji) => ({ type: 2, style, label, ...(emoji ? { emoji } : {}), custom_id: `ro:${action}:${g.id}${arg ? `:${arg}` : ''}`, disabled });
// Le tapis : les paris courants en boutons, les autres dans un menu (demandé par le créateur le 29 déc. 2026, quatorze boutons
// passaient à la ligne n'importe comment), les commandes en dernier. Tour fini, il sert à miser pour le suivant.
const MENU = OUTSIDE.filter((key) => !['rouge', 'noir'].includes(key));
function board(g) {
  const off = g.state === 'spin';
  const icon = (key, fallback) => { const e = appEmojis.button(`ro_${key}`, fallback); return e.id || e.name ? e : null; };
  const spot = (key) => btn(g, 2, SPOTS[key].name, 'bet', key, off, icon(key, SPOTS[key].icon));
  const menu = { type: 3, custom_id: `ro:bet:${g.id}:menu`, placeholder: 'Autre pari : pair, douzaine, colonne…', disabled: off, options: MENU.map((key) => {
    const emoji = icon(key, SPOTS[key].icon);
    return { label: SPOTS[key].name, value: key, description: `Paie ×${SPOTS[key].mult}`, ...(emoji && { emoji }) };
  }) };
  const row = (...components) => ({ type: 1, components });
  const actions = g.state === 'done'
    ? (g.result.cancelled ? [] : [btn(g, 3, 'Rejouer mes mises', 'again', null, false, icon('rejouer', '🔁'))])
    : [btn(g, 3, 'Lancer', 'go', null, off, icon('roue', '🎡')), btn(g, 2, 'Reprendre', 'clear', null, off, icon('reprendre', '↩️'))];
  const last = [...actions, ...economy.siteButtons(COMMAND_NAME).map((b) => ({ ...b, label: 'Sur le site' }))];
  return [
    row(spot('rouge'), spot('noir'), btn(g, 1, 'Numéro', 'bet', 'num', off, icon('numero', '🎯'))),
    row(menu),
    ...(last.length ? [row(...last)] : []),
  ];
}
const FOOTER = `Numéro ×36 · douzaine et colonne ×3 · le reste ×2 · ${MIN_BET} à ${fmt(MAX_BET)} ${economy.UNIT}`;
function gameMessage(g, now = Date.now(), rand = Math.random) {
  const art = wheelOf(g, now);
  // La roue est dans le bloc, entre deux traits (demandé par le créateur le 29 déc. 2026, au-dessus elle faisait bizarre).
  const embed = (color, title, lines, footer = FOOTER) => {
    const text = lines.filter(Boolean).join('\n');
    const body = art ? { fields: [{ name: '\u200b', value: art }, { name: '\u200b', value: text }] } : { description: text };
    return { content: '', embeds: [{ color, title, ...body, ...(footer ? { footer: { text: footer } } : {}) }], components: board(g), allowed_mentions: NO_PING, ...(art && { ruled: true }) };
  };
  if (g.state === 'bets') {
    return embed(0x1f7a4d, '🎡 Roulette', [
      `La bille part <t:${Math.ceil(g.deadline / 1000)}:R>, ou dès que tous les joueurs ont cliqué « Lancer ».`,
      listed(players(g).map((p) => `${p.ready ? '✅' : chip(p.stake)} <@${p.id}>${siteTag(p)} · ${betsText(p)}`)),
      pastText(),
    ]);
  }
  if (g.state === 'spin') {
    return embed(0xfee75c, '🎡 Rien ne va plus…', [art ? null : strip(g, now), spinText(g, now), listed(players(g).map((p) => `${chip(p.stake)} <@${p.id}>${siteTag(p)} · ${betsText(p)}`))]);
  }
  if (g.result.cancelled) return embed(0x4f545c, '🎡 Roulette · table vide', [`<@${g.result.by}> a repris ses mises. Mise sur une case pour relancer.`, pastText()]);
  const rows = players(g).map((p) => `${p.payout > p.stake ? '🏆' : p.stake && p.payout === p.stake ? '🤝' : p.stake ? '💀' : '🎈'} <@${p.id}>${siteTag(p)} **${p.stake ? `${signed(p.payout - p.stake)} ${economy.UNIT}` : 'pour le fun'}**\n-# ${betsText(p, g.n)}`);
  const capped = players(g).filter((p) => p.due);
  return embed(COLOR[g.result.color], `🎡 ${g.n} ${g.result.color}`, [
    art ? null : `## ${puck(g.n)}`, listed(rows), `*${phrase(g, rand)}*`,
    capped.length ? `🏦 La banque n'avait pas assez : gain plafonné pour ${capped.map((p) => `<@${p.id}>`).join(', ')}.` : null,
    pastText(),
  ]);
}

// Fenêtre de mise (custom_id ro:mod:<id>:<case>), pré-remplie avec la dernière mise ; num : il faut aussi le numéro.
function betModal(id, spot, userId) {
  if (!get(id) || !(spot === 'num' || isSpot(spot))) return null;
  const field = (custom_id, label, extra) => ({ type: 1, components: [{ type: 4, custom_id, style: 1, required: true, min_length: 1, max_length: 12, label, ...extra }] });
  return {
    custom_id: `ro:mod:${id}:${spot}`,
    title: `Roulette · ${spot === 'num' ? 'un numéro' : SPOTS[spot].name}`,
    components: [
      ...(spot === 'num' ? [field('numero', 'Le numéro (0 à 36)', { max_length: 2 })] : []),
      field('bet', `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, { value: String(lastStake.get(userId) || 100) }),
    ],
  };
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);
// Case choisie dans la commande : un pari, un numéro, ou rien.
const spotOf = (pari, numero) => (Number.isInteger(numero) ? `n${numero}` : pari || null);

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Roulette à plusieurs : rouge ou noir, douzaine, colonne, ou un numéro à ×36',
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET },
      { type: 3, name: 'pari', description: 'Sur quoi tu mises (ou un numéro, juste après)', required: false, choices: OUTSIDE.map((value) => ({ name: `${SPOTS[value].name} (×${SPOTS[value].mult})`, value })) },
      { type: 4, name: 'numero', description: 'Un numéro de 0 à 36 (×36)', required: false, min_value: 0, max_value: 36 },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MIN_BET, MAX_BET, MAX_SPOTS, MAX_PLAYERS, BET_MS, SPIN_MS, COOLDOWN_MS, EMOJI_KEYS, WHEEL, SPOTS, OUTSIDE, WEB,
  isSpot, colorOf, exposure, roomFor, place, clear, ready, again, sweep, nextEvent, get, current, past: () => [...past], resetForTests,
  phrase, gameMessage, betModal, parseBet, spotOf, commandPayload,
};
