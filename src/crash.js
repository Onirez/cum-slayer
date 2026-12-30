'use strict';
// /crash mise:<ROY> : une manche collective par salon. 10 s d'embarquement (les autres montent avec /crash ou le bouton
// « Miser »), puis le multiplicateur décolle (×2 en 7 s, ×10 en 23 s) jusqu'à un point de crash tiré au départ.
// On encaisse ce qui est affiché : chaque image envoyée est notée (render) avec l'heure de Discord où elle s'est affichée, et un
// clic est payé au multiplicateur de la dernière image affichée à son heure (horodatage de Discord lui aussi). Tant que le crash
// n'est pas affiché, plus LATE_MS (le temps que l'image arrive chez le joueur et que son clic revienne), un clic reste payé. Le
// crash tombe au changement d'image, jamais entre deux (sinon l'image affichée vaudrait un peu moins que ce qu'elle promet).
// Simulé sur 400 000 manches : 97 à 99 % des mises rendues selon la connexion.
// Encaissement automatique (option auto, ou la fenêtre de mise) : payé pile à son multiplicateur s'il est atteint avant le crash
// (minuterie dédiée, et réglé au crash si elle a du retard).
// Point de crash : P(≥ x) ≈ 0,97 / x (quelques crashs immédiats), plafonné à ×100 (ceux encore en vol sont alors payés ×100).
// Les mises sont débitées à l'embarquement (economy.hold), remboursées si le pont redémarre. Une manche par joueur à la fois.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const { newId, WEB } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'crash';
const BUTTON_RE = /^cr:(bet|cash):([a-f0-9]{8})$/;
const MODAL_RE = /^cr:mod:([a-f0-9]{8})$/;
const MIN_BET = 0; // 0 : manche pour le fun, sans ROY en jeu (demandé par le créateur le 22 déc. 2026)
const MAX_BET = 10_000;
const BOARD_MS = 10_000; // embarquement
const DOUBLE_MS = 7_000; // le multiplicateur double toutes les 7 s
const MAX_MULT = 100;
const MIN_AUTO = 1.01;
const HOUSE = 0.97;
const MAX_PLAYERS = 20;
const FRAME_MS = 500; // rafraîchissement en vol par la voie des interactions (Discord y accepte 5 modifications en 2 s)
const SLOW_FRAME_MS = 1_000; // par la voie ordinaire, manche lancée en parlant (5 en 5 s)
const SEEN_MS = 100; // une image compte pour les clics à partir de là : personne ne peut l'avoir vue et cliquée plus tôt
const LATE_MS = 400; // crash affiché : un clic parti avant de le voir met au plus ce temps (au-delà, une connexion lente serait avantagée)
const CLOSE_MS = 1_500; // le bouton « Encaisser » reste sous le crash ce temps-là : retiré d'un coup, Discord refuse les clics en route
const HANG_MS = 10_000; // affichage du crash jamais confirmé : on n'attend pas plus
const STATS_MS = HANG_MS + LATE_MS + 5_000; // plus aucun clic tardif ne peut être payé : bilan casino de la manche
const FINISHED_MS = 30 * 60_000;
const COOLDOWN_MS = 3_000;
// Manche du site (site/casino.js), la même que sur Discord (demandé par le créateur le 24 déc. 2026) : g.web, une seule à la fois.
// Une manche lancée sur Discord s'affiche aussi sur le site ; une manche lancée sur le site (salon WEB, sans message) est publiée
// aussitôt dans le salon du casino (publish, src/slash_games.js), ou à défaut dans le premier salon où quelqu'un tape /crash. La page anime le multiplicateur elle-même et dit ce qu'elle affichait au
// clic ; on paie ça (cashWeb), au moins le multiplicateur d'il y a WEB_SEEN_MS. Le site n'annonce le crash que WEB_LATE_MS après son
// heure : un clic encore en route est payé, au plus au point de crash. Un crash sous WEB_LATE_FROM est annoncé tout de suite, sinon
// encaisser juste après le décollage serait sans risque. Même un robot récupère moins de 99 % de ses mises.
// Personne ne doit voir le crash d'un côté et encaisser encore de l'autre. Quand quelqu'un est sur le site (onSite) : Discord
// montre le crash à son heure, sans attendre le changement d'image, et le clic sur Discord d'un joueur qui a la page ouverte
// n'est plus payé LATE_MS après l'annonce du site (cashLimit). Sans personne sur le site, rien ne change sur Discord.
// (WEB : « salon » d'une manche qui n'est affichée que sur le site, src/game_table.js.)
const WEB_SEEN_MS = 400;
const WEB_LATE_MS = 200;
const WEB_LATE_FROM = 1.05;

const rounds = new Map(); // id -> manche
const byChannel = new Map(); // salon -> id de la manche en embarquement ou en vol
const lastBet = new Map(); // joueur -> dernière mise (pré-remplit « Miser »)
const lastAuto = new Map(); // joueur -> dernier encaissement auto
const PAST = 12; // derniers crashs affichés
const past = []; // points de crash des manches finies, le plus récent d'abord
const history = () => [...past];
let watcher = null; // prévenu à chaque changement d'une manche du site (site/casino.js)
const watch = (fn) => { watcher = fn; };
const viewers = new Map(); // membre -> pages du casino ouvertes sur le crash
function viewing(userId, on) {
  const n = (viewers.get(userId) || 0) + (on ? 1 : -1);
  if (n > 0) viewers.set(userId, n); else viewers.delete(userId);
}
const isViewing = (userId) => viewers.has(userId);
const changed = (g) => { g.dirty = true; if (g.web && watcher) watcher(g); };
function resetForTests() { rounds.clear(); byChannel.clear(); lastBet.clear(); lastAuto.clear(); viewers.clear(); past.length = 0; }

const multAt = (ms) => Math.floor(100 * 2 ** (Math.max(0, ms) / DOUBLE_MS) + 1e-9) / 100;
const msFor = (mult) => DOUBLE_MS * Math.log2(mult);
const random = () => crypto.randomInt(1e9) / 1e9;
function crashPoint(rand = random) {
  return Math.min(MAX_MULT, Math.max(1, Math.floor((100 * HOUSE) / (1 - rand())) / 100));
}
const holdKey = (g, userId) => `${g.id}:${userId}`;
const live = (g) => g && g.state !== 'done';
const get = (id) => rounds.get(id) || null;
const of = (userId) => [...rounds.values()].find((g) => live(g) && g.players.has(userId)) || null;
const busy = (userId) => of(userId) !== null;
const webOnly = (g) => g.channelId === WEB;
const siteRound = () => [...rounds.values()].find((g) => g.web && live(g)) || null;
const onSite = (g) => g.web && (viewers.size > 0 || [...g.players.values()].some((p) => p.web));
const siteOver = (g) => g.crashAt + (g.crash >= WEB_LATE_FROM ? WEB_LATE_MS : 0); // le site annonce le crash
// La manche du site s'affiche dans ce salon : quelqu'un y monte à bord, ou y est déjà et retape /crash.
function attach(g, channelId) {
  byChannel.delete(g.channelId);
  g.channelId = channelId;
  byChannel.set(channelId, g.id);
}
// Manche lancée sur le site, publiée dans ce message du salon du casino. Faux si elle est déjà affichée ailleurs ou si une autre
// manche vole dans ce salon. Le message peut resservir d'une manche à l'autre : les anciennes ne l'écrivent plus.
function publish(g, message) {
  if (!webOnly(g) || live(get(byChannel.get(message.channelId)))) return false;
  for (const r of rounds.values()) if (r !== g && r.message && r.message.id === message.id) r.message = null;
  if (live(g)) attach(g, message.channelId); else g.channelId = message.channelId;
  g.message = message;
  return true;
}

// Encaissement auto saisi : « 2 », « 1,5 », « x2 » ; vide = à la main (null), illisible = NaN (refusé par open).
function parseAuto(text) {
  const s = String(text ?? '').trim().replace(/^[x×]\s*/i, '').replace(',', '.');
  return s ? Number(s) : null;
}

// Monter à bord dans ce salon : rejoint la manche en embarquement, ou en ouvre une. created : la manche vient d'être ouverte.
// auto : multiplicateur d'encaissement automatique (null = à la main).
function open({ channelId, userId, bet, auto = null, now = Date.now(), crash = null }) {
  if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET) return { ok: false, reason: 'bet' };
  if (auto !== null) auto = Math.round(auto * 100) / 100;
  if (auto !== null && !(auto >= MIN_AUTO && auto <= MAX_MULT)) return { ok: false, reason: 'auto' };
  const fromSite = channelId === WEB;
  const mine = of(userId);
  const site = siteRound();
  let cur = fromSite ? site : get(byChannel.get(channelId));
  if (!cur && site && webOnly(site) && (mine === site || (site.state === 'boarding' && site.players.size < MAX_PLAYERS))) cur = site;
  if (cur && mine === cur) {
    if (!fromSite && webOnly(cur)) attach(cur, channelId);
    return { ok: false, reason: 'joined', game: cur };
  }
  if (bet > 0 && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  if (mine) return { ok: false, reason: 'busy' };
  if (cur && cur.state === 'flying') return { ok: false, reason: 'flying', game: cur };
  if (cur && cur.players.size >= MAX_PLAYERS) return { ok: false, reason: 'full', game: cur };
  // Ce que la banque peut payer à ce joueur (mise comprise), en multiplicateur : il encaisse d'office s'il l'atteint.
  const limit = bet > 0 ? Math.floor(((economy.maxWin() + bet) / bet) * 100 + 1e-9) / 100 : MAX_MULT;
  if (limit < MIN_AUTO) return { ok: false, reason: 'bank' };
  const g = cur || { id: newId(), channelId, web: !site, state: 'boarding', launchAt: now + BOARD_MS, crash: crash ?? crashPoint(), flyAt: null, crashAt: null, players: new Map(), message: null, dirty: false, shownAt: 0, views: [], view: null, over: null, closed: false, result: null };
  const held = economy.hold(userId, holdKey(g, userId), bet, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  if (!cur) { rounds.set(g.id, g); byChannel.set(channelId, g.id); } else if (!fromSite && webOnly(g)) attach(g, channelId);
  g.players.set(userId, { id: userId, web: fromSite, bet, auto, limit: limit < MAX_MULT ? limit : null, cashed: null, payout: 0 });
  lastBet.set(userId, bet);
  lastAuto.set(userId, auto);
  changed(g);
  g.dirty = Boolean(cur);
  return { ok: true, game: g, created: !cur };
}
// Depuis le bouton « Miser » d'un message (embarquement ou fin de manche) : même salon.
function join(id, userId, bet, auto = null, now = Date.now()) {
  const g = get(id);
  if (!g) return { ok: false, reason: 'gone' };
  return open({ channelId: g.channelId, userId, bet, auto, now });
}

// Manche jamais affichée (Discord a refusé le message) : on descend avant le décollage, mise rendue.
function abort(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'boarding' || !g.players.has(userId)) return { ok: false };
  economy.refund(holdKey(g, userId)); g.players.delete(userId); changed(g);
  if (!g.players.size) { rounds.delete(g.id); if (byChannel.get(g.channelId) === g.id) byChannel.delete(g.channelId); }
  return { ok: true };
}

// La banque encaisse la mise et paie (au plus ce qu'elle a) ; due : ce qui était dû, si elle n'avait pas tout.
function pay(g, p, mult) {
  p.cashed = mult;
  const due = Math.floor(p.bet * mult + 1e-9);
  const res = economy.settle(p.id, holdKey(g, p.id), due, COMMAND_NAME);
  p.payout = res.payout;
  if (res.capped) p.due = due;
  changed(g);
  return res.balance;
}
// Encaissement d'office d'un joueur : son encaissement auto, ou plus tôt ce que la banque peut lui payer (limit).
const autoAt = (p) => Math.min(p.auto ?? Infinity, p.limit ?? Infinity);
// Heure de l'encaissement d'office d'un joueur encore en vol (null : à la main, ou au-delà du point de crash).
const autoDue = (g, p) => (p.cashed === null && autoAt(p) <= g.crash ? g.flyAt + msFor(autoAt(p)) : null);
const allCashed = (g) => [...g.players.values()].every((q) => q.cashed !== null);
// Encaissements automatiques arrivés à échéance, payés pile à leur multiplicateur (même si la minuterie a un peu de retard).
function autoCash(g, now) {
  for (const p of g.players.values()) {
    const due = autoDue(g, p);
    if (due !== null && now >= due) { p.banked = autoAt(p) < (p.auto ?? Infinity); pay(g, p, autoAt(p)); }
  }
}

// Bilan casino de la manche, une seule fois. Un gros gain d'une manche jouée seulement sur le site est annoncé sur Discord.
function record(g) {
  if (g.recorded) return;
  g.recorded = true;
  for (const p of g.players.values()) economy.recordCasino(p.id, COMMAND_NAME, p.bet, p.payout, p.cashed, g.channelId);
}
// Réglée au crash (ou quand tout le monde a encaissé) : les encaissements auto sous le point de crash sont payés.
function settle(g, now = Date.now()) {
  if (g.flyAt !== null) autoCash(g, Infinity);
  for (const p of g.players.values()) {
    if (p.cashed === null && g.crash >= MAX_MULT) pay(g, p, MAX_MULT);
    if (p.cashed === null) economy.settle(p.id, holdKey(g, p.id), 0, COMMAND_NAME); // mise perdue : à la banque (un clic de justesse reste payé)
  }
  g.state = 'done'; g.endedAt = now;
  g.closed = webOnly(g) || allCashed(g); // jouée seulement sur le site, ou plus personne en vol : aucun clic à attendre
  if (g.closed && g.web) record(g);
  byChannel.delete(g.channelId);
  g.result = { crash: g.crash, early: now < g.crashAt };
  past.unshift(g.crash); past.length = Math.min(past.length, PAST);
  changed(g);
  return g;
}

// Image envoyée au salon. En vol, son multiplicateur est noté ; at (heure de Discord où elle s'est affichée) est posé par
// slash_games.js à la confirmation de l'envoi. over : l'image qui montre le crash.
function render(g, now = Date.now()) {
  g.view = null;
  // Le crash est passé : cette image le montre. La manche se règle avec elle, ou à l'annonce sur le site si quelqu'un y est.
  const crashed = g.state === 'flying' && now >= g.crashAt;
  if (crashed && (!onSite(g) || now >= siteOver(g))) settle(g, now);
  if (g.state === 'flying' && !crashed) { g.view = { mult: Math.min(multAt(now - g.flyAt), g.crash), at: Infinity }; g.views.push(g.view); }
  else if (g.state !== 'boarding') { g.over = g.over || { at: Infinity }; if (g.over.at === Infinity) g.view = g.over; }
  return gameMessage(g, now);
}
const overAt = (g) => Math.min(g.over ? g.over.at : Infinity, (g.endedAt || g.crashAt) + HANG_MS);
// Dernière heure de clic payée sur Discord : le crash y est affiché depuis LATE_MS, ou sur le site pour qui a la page ouverte.
const cashLimit = (g, p) => Math.min(overAt(g), g.web && (p.web || isViewing(p.id)) ? siteOver(g) : Infinity) + LATE_MS;
// Multiplicateur que le joueur avait sous les yeux : une image pas encore confirmée n'a pas pu être vue.
function seenMult(g, t) {
  const seen = g.views.filter((v) => v.at + SEEN_MS <= t);
  return seen.length ? seen[seen.length - 1].mult : 1;
}

// Encaisser. clickedAt : heure du clic chez Discord (horodatage de l'interaction) ; une horloge douteuse (clic « dans le
// futur » ou vieux de plus de 5 s) retombe sur l'heure d'arrivée. late : payé alors que le crash était passé, mais pas encore vu.
function cash(id, userId, now = Date.now(), clickedAt = now) {
  const g = get(id);
  const p = g && g.players.get(userId);
  if (!g || (g.state === 'done' && !p)) return { ok: false, reason: 'gone' };
  if (!p) return { ok: false, reason: 'not_player' };
  if (p.cashed !== null) return { ok: false, reason: 'already', player: p };
  if (g.state === 'boarding') return { ok: false, reason: 'boarding' };
  if (g.state === 'flying' && now >= g.crashAt && (!onSite(g) || now >= siteOver(g))) settle(g, now); // le crash est passé (×100 : settle a payé tout le monde)
  else if (g.state === 'flying') autoCash(g, now); // son encaissement auto est passé avant le clic
  if (p.cashed !== null) return { ok: false, reason: 'already', player: p };
  const t = clickedAt <= now && now - clickedAt < 5_000 ? clickedAt : now;
  const crashed = now >= g.crashAt;
  if (crashed && t >= cashLimit(g, p)) return { ok: false, reason: 'crashed', game: g };
  p.late = crashed;
  const balance = pay(g, p, seenMult(g, t));
  if (g.state !== 'done' && allCashed(g)) settle(g, now);
  g.closed = g.state === 'done' && allCashed(g);
  return { ok: true, game: g, player: p, balance, late: p.late };
}

// Encaisser depuis le site. seen : multiplicateur affiché au clic. Refusé une fois le crash annoncé.
function cashWeb(id, userId, seen, now = Date.now()) {
  const g = get(id);
  const p = g && g.web && g.players.get(userId);
  if (!p) return { ok: false, reason: 'gone' };
  if (g.state === 'boarding') return { ok: false, reason: 'boarding' };
  if (g.state === 'flying' && now >= crashDue(g)) settle(g, now);
  else if (g.state === 'flying') autoCash(g, now); // son encaissement auto est passé avant le clic
  if (p.cashed !== null) return { ok: false, reason: 'already' };
  if (g.state === 'done' || now >= siteOver(g)) return { ok: false, reason: 'crashed' };
  const t = now - g.flyAt;
  p.late = now >= g.crashAt;
  pay(g, p, Math.min(g.crash, multAt(t), Math.max(multAt(t - WEB_SEEN_MS), Number(seen) || 0)));
  if (allCashed(g)) settle(g, now);
  return { ok: true, game: g, player: p };
}

const frameAt = (g) => g.shownAt + (g.route ? FRAME_MS : SLOW_FRAME_MS); // image suivante
// La manche se règle à la première image qui suit le crash ; si quelqu'un est sur le site, quand il y est annoncé.
const crashDue = (g) => (onSite(g) ? siteOver(g) : g.message ? Math.max(g.crashAt, frameAt(g)) : g.crashAt);
// Prochaine image à envoyer sur Discord : le crash n'attend pas le changement d'image si quelqu'un est sur le site.
const imageAt = (g) => (g.over ? Infinity : onSite(g) ? Math.min(frameAt(g), g.crashAt) : frameAt(g));
// Prochain décollage, encaissement auto, crash ou rafraîchissement, pour une minuterie à la milliseconde (la minuterie commune ne
// passe que toutes les 500 ms). Pendant un envoi (pushing), le rafraîchissement suivant est décidé à la fin de l'envoi.
function nextEvent() {
  let at = Infinity;
  for (const g of rounds.values()) {
    if (g.state === 'boarding') at = Math.min(at, g.launchAt);
    else if (g.state === 'done') { if (!g.closed) at = Math.min(at, overAt(g) + CLOSE_MS); } else {
      at = Math.min(at, crashDue(g));
      if (g.message && !g.pushing) at = Math.min(at, imageAt(g));
      for (const p of g.players.values()) { const due = autoDue(g, p); if (due !== null) at = Math.min(at, due); }
    }
  }
  return at === Infinity ? null : at;
}

// Minuterie : décollage, crash, rafraîchissement du vol. Renvoie les manches dont le message est à mettre à jour.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...rounds.values()]) {
    if (g.state === 'done') {
      if (!g.recorded && now - g.endedAt >= STATS_MS) record(g);
      if (!g.closed && now >= overAt(g) + CLOSE_MS) { g.closed = true; g.dirty = true; }
      if (now - g.endedAt > FINISHED_MS) rounds.delete(g.id); else if (g.dirty && (g.message || !g.logged)) out.push(g); // sans message (site) : une fois, pour le journal
      continue;
    }
    if (g.state === 'boarding' && now >= g.launchAt) { g.state = 'flying'; g.flyAt = now; g.crashAt = now + msFor(g.crash); changed(g); }
    if (g.state === 'flying' && now >= crashDue(g)) settle(g, now);
    else if (g.state === 'flying') { autoCash(g, now); if (allCashed(g)) settle(g, now); }
    if (g.dirty || (g.state === 'flying' && now >= imageAt(g))) out.push(g);
  }
  return out;
}

// ---------- messages ----------
// La courbe (demandée par le créateur le 29 déc. 2026), en emojis d'application d'assets/crash-emojis (publiés avec
// scripts/duel_emojis.js) : une aire qui monte, la fusée et les étoiles animées, l'explosion au crash. La fusée avance d'une case
// quand le multiplicateur gagne ×1,19 et arrive en haut à droite à ×4 ; au-delà, les étoiles continuent de défiler. La couleur
// monte avec lui (vert, or à ×2, violet à ×5, diamant à ×10), rouge au crash. Sans les emojis publiés : pas de dessin.
const SKY_COLS = 9;
const SKY_ROWS = 6;
const TINTS = ['v', 'o', 'p', 'd', 'r'];
const EMOJI_KEYS = ['k0', 'ke', 'kf', 'kb', ...TINTS.map((t) => `kt${t}`), ...TINTS.map((t) => `ka${t}`)];
const STARS = [[1, 5], [6, 4], [3, 3], [8, 1]];
const height = (col) => Math.round((SKY_ROWS - 1) * (col / (SKY_COLS - 1)) ** 2);
function sky(m, boom = false) {
  const e = Object.fromEntries(EMOJI_KEYS.map((k) => [k, appEmojis.markup(k, '')]));
  if (!EMOJI_KEYS.every((k) => e[k])) return null;
  const climbed = Math.log2(Math.max(1, m));
  const head = Math.min(SKY_COLS - 1, Math.floor(climbed * 4));
  const tint = boom ? 'r' : m < 2 ? 'v' : m < 5 ? 'o' : m < 10 ? 'p' : 'd';
  const drift = Math.floor(climbed * 12);
  const tile = (col, row) => {
    if (col === head && row === height(col)) return boom ? e.kb : e.kf;
    if (col <= head && row < height(col)) return e[`ka${tint}`];
    if (col < head && row === height(col)) return e[`kt${tint}`];
    return STARS.some(([c, r]) => r === row && (c + SKY_COLS - (drift % SKY_COLS)) % SKY_COLS === col) ? e.ke : e.k0;
  };
  return [...Array(SKY_ROWS).keys()].map((i) => [...Array(SKY_COLS).keys()].map((col) => tile(col, SKY_ROWS - 1 - i)).join('')).join('\n');
}
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const x = (m) => `×${m.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const SHOWN = 15;
const PHRASES = {
  crash: ['Crash. Les mains moites ont eu raison.', 'Boum. Les gourmands paient la tournée.', 'Ça devait monter jusqu\'à la lune, paraît-il.'],
  instant: ['Crash au décollage. Même pas le temps de cligner des yeux.'],
  all: ['Bande de froussards.'],
  max: ['×100. La fusée est sortie de l\'atmosphère.'],
};
function list(lines) {
  return lines.length > SHOWN ? [...lines.slice(0, SHOWN), `… et ${lines.length - SHOWN} autre(s)`].join('\n') : lines.join('\n');
}
const players = (g) => [...g.players.values()];
const siteTag = (p) => (p.web ? ' 🌐' : ''); // monté à bord depuis le site
const autoTag = (p) => `${p.auto !== null ? ` · auto ${x(p.auto)}` : ''}${p.limit !== null && p.limit < (p.auto ?? Infinity) ? ` · 🏦 max ${x(p.limit)}` : ''}`;

const pastText = () => (past.length ? `Derniers : ${past.map(x).join(' · ')}` : null);

function gameMessage(g, now = Date.now(), rand = Math.random) {
  if (g.state === 'done' || g.over) return resultMessage(g, rand);
  if (g.state === 'boarding') {
    return {
      content: '',
      embeds: [{
        color: 0x5865f2,
        title: '🚀 Crash · embarquement',
        description: [
          `Décollage <t:${Math.ceil(g.launchAt / 1000)}:R> · monte à bord avec \`/crash\` ou le bouton.`,
          `**Passagers (${g.players.size})**\n${list(players(g).map((p) => `<@${p.id}>${siteTag(p)} · ${fmt(p.bet)} ${economy.UNIT}${autoTag(p)}`))}`,
          'Le multiplicateur double toutes les 7 s. Encaisse avant le crash (ou d\'office avec l\'encaissement auto), sinon ta mise part en fumée.',
          pastText(),
        ].filter(Boolean).join('\n\n'),
        footer: { text: `${MIN_BET} à ${fmt(MAX_BET)} ${economy.UNIT} · ×${MAX_MULT} maximum` },
      }],
      components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Miser', emoji: { name: '🎟️' }, custom_id: `cr:bet:${g.id}`, disabled: g.players.size >= MAX_PLAYERS }] }],
      allowed_mentions: NO_PING,
    };
  }
  const m = Math.min(multAt(now - g.flyAt), g.crash);
  const lines = players(g).map((p) => (p.cashed !== null
    ? `✅ <@${p.id}> ${x(p.cashed)} · **${signed(p.payout - p.bet)}** ${economy.UNIT}`
    : `🚀 <@${p.id}>${siteTag(p)} ${fmt(p.bet)} → ${fmt(Math.floor(p.bet * m + 1e-9))} ${economy.UNIT}${autoTag(p)}`));
  return {
    content: '',
    embeds: [{ color: 0x57f287, title: `🚀 ${x(m)}`, description: [sky(m), list(lines)].filter(Boolean).join('\n'), footer: { text: 'Encaisse avant le crash : tu touches ce qui est affiché.' } }],
    components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Encaisser', emoji: { name: '💰' }, custom_id: `cr:cash:${g.id}` }] }],
    allowed_mentions: NO_PING,
  };
}

// Phrase de fin de manche, tirée une fois : la même ici et sur le site.
const phrase = (g, rand = Math.random) => {
  if (!g.said) g.said = pick(g.crash >= MAX_MULT ? PHRASES.max : g.result?.early ? PHRASES.all : g.crash <= 1 ? PHRASES.instant : PHRASES.crash, rand);
  return g.said;
};
function resultMessage(g, rand = Math.random) {
  const r = g.result || { crash: g.crash, early: false }; // crash affiché, manche réglée dans un instant
  const lines = players(g).map((p) => (p.cashed !== null
    ? `✅ <@${p.id}> ${x(p.cashed)} · **${signed(p.payout - p.bet)}** ${economy.UNIT}${p.due || p.banked ? ' 🏦' : ''}`
    : `💥 <@${p.id}> **${signed(-p.bet)}** ${economy.UNIT}`));
  const capped = players(g).filter((p) => p.due);
  const banked = players(g).filter((p) => p.banked && !p.due);
  return {
    content: '',
    embeds: [{
      color: r.crash >= MAX_MULT ? 0xfee75c : 0xed4245,
      title: r.early ? '🛬 Tous encaissés' : r.crash >= MAX_MULT ? `🏆 ${x(MAX_MULT)} atteint` : `💥 Crash à ${x(r.crash)}`,
      description: `${[r.early ? `La fusée allait crasher à **${x(r.crash)}**\n` : null, sky(r.crash, !r.early), list(lines)].filter(Boolean).join('\n')}\n\n*${phrase(g, rand)}*${banked.length ? `\n\n🏦 Encaissé d'office au maximum que la banque pouvait payer : ${banked.map((p) => `<@${p.id}>`).join(', ')}.` : ''}${capped.length ? `\n\n🏦 La banque n'avait pas assez : gain plafonné pour ${capped.map((p) => `<@${p.id}>`).join(', ')}.` : ''}${past.length ? `\n\n-# ${pastText()}` : ''}`,
    }],
    // Juste après le crash : « Encaisser » passe en second, à l'écart du doigt, pour que les clics déjà partis arrivent, et
    // « Nouvelle manche » attend (sinon un clic pour encaisser ouvrait la fenêtre de mise).
    components: [{ type: 1, components: [
      { type: 2, style: 1, label: 'Nouvelle manche', emoji: { name: '🔁' }, custom_id: `cr:bet:${g.id}`, disabled: !g.closed },
      ...(g.closed ? economy.siteButtons('crash') : [{ type: 2, style: 2, label: 'Encaisser', emoji: { name: '💰' }, custom_id: `cr:cash:${g.id}` }]),
    ] }],
    allowed_mentions: NO_PING,
  };
}

// Fenêtre de mise (custom_id cr:mod:<id>), pré-remplie avec la dernière mise et le dernier encaissement auto du joueur.
function betModal(id, userId) {
  if (!get(id)) return null;
  const auto = lastAuto.get(userId);
  return {
    custom_id: `cr:mod:${id}`,
    title: 'Crash · ta mise',
    components: [{ type: 1, components: [{
      type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12,
      label: `Ta mise (${MIN_BET} à ${fmt(MAX_BET)}, ou « max »)`, value: String(lastBet.get(userId) || 100),
    }] }, { type: 1, components: [{
      type: 4, custom_id: 'auto', style: 1, required: false, max_length: 8, placeholder: 'ex. 2 pour ×2 · vide = à la main',
      label: 'Encaissement auto (facultatif)', ...(auto ? { value: String(auto).replace('.', ',') } : {}),
    }] }],
  };
}
const parseBet = (text, balance = 0) => economy.parseBet(text, balance, MAX_BET);

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Crash à ${economy.UNIT} : le multiplicateur monte, encaisse avant qu'il s'écrase (manche à plusieurs)`,
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)})`, required: true, min_value: MIN_BET, max_value: MAX_BET },
      { type: 10, name: 'auto', description: 'Encaisse tout seul à ce multiplicateur (ex. 2 pour ×2)', required: false, min_value: MIN_AUTO, max_value: MAX_MULT },
    ],
  };
}

module.exports = {
  EMOJI_KEYS,
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MIN_BET, MAX_BET, BOARD_MS, MAX_MULT, MIN_AUTO, MAX_PLAYERS, COOLDOWN_MS,
  FRAME_MS, SLOW_FRAME_MS, SEEN_MS, LATE_MS, CLOSE_MS, HANG_MS, STATS_MS, multAt, msFor, crashPoint, history, fmtMult: x, open, join, abort, cash, cashWeb, watch, publish, viewing, isViewing, WEB, WEB_SEEN_MS, WEB_LATE_MS, sweep, nextEvent, get, busy, of, parseBet, parseAuto, resetForTests,
  phrase, render, gameMessage, resultMessage, betModal, commandPayload,
};
