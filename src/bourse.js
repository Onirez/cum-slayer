'use strict';
// La bourse du Royaume (/bourse, demandée par le créateur le 27 déc. 2026) : le CûmCoin, un cours en ROY qui bouge avec le temps et
// avec ce qui se passe sur le serveur. On en achète à la banque du Royaume et on le lui revend (long), ou on parie contre elle sur sa
// baisse (short, demandé par le créateur le 27 déc. 2026) : rien ne crée de ROY.
//
// Règle qui tient tout : chaque mouvement du cours est nul en moyenne, quoi qu'on sache et quoi qu'on fasse. Personne ne peut donc
// gagner à coup sûr, en choisissant son moment, en faisant du bruit ou en provoquant un événement ; seuls les frais (FEE à l'achat
// et à la vente) sont certains, et ils vont à la banque.
// - le temps : un pas par minute, au hasard, vers le haut ou le bas avec la même chance ;
// - l'activité (messages, parties, vocal) : elle ne change que la force des pas, jamais leur sens ;
// - casse et braquage : réussis, le cours baisse ; ratés, il monte, chaque sens pesé par les chances exactes du coup ;
// - victoires et défaites au casino : les joueurs perdent, il monte ; ils gagnent, il baisse, comparé à ce que le jeu rend en
//   moyenne, au pas suivant et de SWING_MAX au plus, sous les frais d'un aller-retour ;
// - jackpot, rumeur : une secousse dans un sens tiré au hasard.
// Ici : le cours, les ordres et les messages. Données dans bourse.json, à côté de economy.json. Pas de Discord.
const crypto = require('crypto');
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const economy = require('./economy');
const onServer = require('./on_server');
const appEmojis = require('./app_emojis');

const COMMAND_NAME = 'bourse';
const NAME = 'CûmCoin';
const START = 1000; // cours d'ouverture, en ROY
const FEE = 0.01;
const MIN_TRADE = 10;
const MAX_TRADE = 10_000;
const MAX_HELD = 20_000; // valeur détenue au plus après un achat, par membre
// Short sans levier : il vaut le double de la mise, moins ce que coûterait le rachat. Fermé d'office quand il ne reste que
// SHORT_STOP de la mise (cours à 1,8 fois l'entrée), bien avant zéro : aucun mouvement ne saute de là à une valeur négative, la
// valeur suit donc le cours en ligne droite et le pari reste nul en moyenne.
const SHORT_STOP = 0.2;
const TICK_MS = 60_000;
const CALM = 0.0012; // force d'un pas (écart type) quand le serveur dort : environ 4 % par jour
const HOT = 0.004; // quand il est en feu : environ 15 % par jour
const RUMOR = 1 / 360; // par minute : environ quatre par jour
const HEAT_MS = 15 * 60_000;
const HEAT_FULL = 150; // points d'activité sur 15 min pour le marché le plus agité
const MOVE = { braquage: 0.03, casse: 0.08 };
// Une partie pèse ce que la banque a gagné en plus de son dû, divisé par SWING fois la banque : aucun gain possible (20 % de
// la banque au plus) ne dépasse SWING_MAX, la pesée reste donc exacte.
const SWING = 25;
const SWING_MAX = 0.01;
const SWING_BANK = 10_000; // banque au moins comptée
const SWING_NEWS = 0.0025; // à partir de là, c'est une nouvelle
const ALERT = 0.07; // variation sur 1 h qui mérite une alerte dans le salon : environ une par jour
const ALERT_EVERY_MS = 3_600_000;
const DAY = 86_400_000;
const NEWS_KEPT = 2000; // l'historique que le site feuillette : des mois, sans laisser grossir bourse.json sans fin
const NEWS_SHOWN = 8; // sur le message Discord, et par page sur le site
const TOP = 10;

let rand = () => crypto.randomInt(2 ** 32) / 2 ** 32;
let log = () => {};
const setLog = (fn) => { log = fn; };

const file = () => process.env.BOURSE_FILE || path.join(process.env.ECONOMY_FILE ? path.dirname(process.env.ECONOMY_FILE) : config.DATA_DIR, 'bourse.json');
let doc = null;
function state() {
  if (doc) return doc;
  const d = dataIo.readJson(file(), null) || {};
  doc = { price: d.price > 0 ? d.price : START, at: d.at || 0, ticks: d.ticks || [], hours: d.hours || [], news: d.news || [], pos: d.pos || {}, shorts: d.shorts || {}, gains: d.gains || {}, life: d.life || null, alertAt: d.alertAt || 0 };
  return doc;
}
const save = () => dataIo.writeJsonAtomic(file(), state());
function resetForTests(r = null) { doc = null; acts.length = 0; flow = 0; rand = r || (() => crypto.randomInt(2 ** 32) / 2 ** 32); }

// ---------- activité du serveur ----------
const acts = []; // { at, w } des 15 dernières minutes
let voices = () => 0;
const setVoiceCount = (fn) => { voices = fn; };
function pulse(w = 1, now = Date.now()) {
  acts.push({ at: now, w });
  if (acts.length > 2000) acts.shift();
}
function heat(now = Date.now()) {
  while (acts.length && now - acts[0].at > HEAT_MS) acts.shift();
  return Math.min(1, (acts.reduce((t, a) => t + a.w, 0) + 5 * voices()) / HEAT_FULL);
}
const mood = (h) => (h >= 0.66 ? '🔥 en feu' : h >= 0.25 ? '🙂 animé' : '😴 calme');

// ---------- cours ----------
// Tirage centré sur 0 et symétrique : autant de chances de monter que de descendre, d'autant.
function gauss() {
  const g = Math.min(4, Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(Math.PI * rand()));
  return rand() < 0.5 ? g : -g;
}
const sign = () => (rand() < 0.5 ? 1 : -1);
const between = (a, b) => a + rand() * (b - a);
const pick = (list) => list[Math.floor(rand() * list.length)];

// Depuis l'ouverture, jamais effacé : un point par jour, records, volumes et frais.
const lifeOf = (d, now) => d.life || (d.life = { from: now, days: [], high: [now, d.price], low: [now, d.price], up: 0, down: 0, buys: 0, sells: 0, bought: 0, sold: 0, fees: 0 });
function point(d, now) {
  const l = lifeOf(d, now);
  const day = l.days[l.days.length - 1];
  if (!day || now - day[0] >= DAY) l.days.push([now, Math.round(d.price * 100) / 100]);
  if (d.price > l.high[1]) l.high = [now, d.price];
  if (d.price < l.low[1]) l.low = [now, d.price];
  d.ticks.push([now, Math.round(d.price * 100) / 100]);
  d.ticks = d.ticks.filter((p) => now - p[0] <= DAY).slice(-1600);
  const last = d.hours[d.hours.length - 1];
  if (!last || now - last[0] >= 3_600_000) d.hours.push([now, Math.round(d.price * 100) / 100]);
  d.hours = d.hours.filter((p) => now - p[0] <= 30 * DAY);
}
// Le cours bouge de pct ; text : la nouvelle affichée. Les ordres automatiques passent ensuite, au nouveau cours.
function move(pct, text = null, now = Date.now()) {
  const d = state();
  if (!d.ticks.length) point(d, now - TICK_MS); // le cours d'ouverture
  d.price *= 1 + pct;
  // Cours devenu illisible : division ou regroupement, la valeur détenue ne change pas.
  const k = d.price < 10 ? 100 : d.price > 1_000_000 ? 0.01 : 1;
  if (k !== 1) {
    d.price *= k;
    for (const p of [...Object.values(d.pos), ...Object.values(d.shorts)]) p.units /= k;
    for (const list of [d.ticks, d.hours, d.life.days, [d.life.high, d.life.low]]) for (const p of list) p[1] *= k;
  }
  if (text) {
    d.life.up = Math.max(d.life.up, pct); d.life.down = Math.min(d.life.down, pct); // plus fortes secousses
    d.news = [{ at: now, pct, text }, ...d.news].slice(0, NEWS_KEPT);
    log(`bourse news pct=${(pct * 100).toFixed(2)} price=${d.price.toFixed(2)}`);
  }
  point(d, now);
  runOrders(now);
  alert(now);
  save();
}
// Cours qui bouge fort (demandé par le créateur le 27 déc. 2026) : annoncé par le pont dans le salon du casino (onAlert).
let alerts = null;
const onAlert = (fn) => { alerts = fn; };
function alert(now) {
  const d = state();
  const change = d.price / at(d.ticks, now - 3_600_000) - 1;
  if (Math.abs(change) < ALERT || now - d.alertAt < ALERT_EVERY_MS) return;
  d.alertAt = now;
  log(`bourse alert change=${(change * 100).toFixed(1)} price=${d.price.toFixed(2)}`);
  if (alerts) alerts(alertMessage(change, now));
}

const RUMORS = {
  1: ['Une baleine achète en silence', 'Un influenceur en dit du bien', 'De bons chiffres ont fuité', 'Tout le monde en veut'],
  [-1]: ['Une baleine vide son sac', 'Rumeur de piratage', 'Un influenceur retourne sa veste', 'Panique sans raison'],
};
// Minuterie du pont : un pas par minute. Pont arrêté : le cours reprend où il en était, sans rattraper.
function sweep(now = Date.now()) {
  const d = state();
  if (now - d.at < TICK_MS) return [];
  d.at = now;
  const h = heat(now);
  move((CALM + (HOT - CALM) * h) * gauss(), null, now);
  const swing = Math.max(-SWING_MAX, Math.min(SWING_MAX, flow));
  flow = 0;
  if (swing) move(swing, Math.abs(swing) < SWING_NEWS ? null : swing > 0 ? '🎲 Les joueurs se font plumer au casino' : '🎲 Les joueurs raflent la mise au casino', now);
  if (rand() < RUMOR) { const s = sign(); move(s * between(0.02, 0.06), pick(RUMORS[s]), now); }
  return [];
}

// Coup joué au hasard (casse, braquage) : chance = sa probabilité exacte de réussir. Réussi : -(1 - chance) × A ; raté : +chance × A.
// En moyenne : chance × -(1 - chance) × A + (1 - chance) × chance × A = 0.
function heist(kind, success, chance, now = Date.now()) {
  if (!(chance > 0 && chance < 1)) return;
  const pct = success ? -(1 - chance) * MOVE[kind] : chance * MOVE[kind];
  const text = kind === 'casse' ? (success ? 'La banque s\'est fait casser' : 'Un casse échoue, la banque tient')
    : (success ? 'Braquage réussi en ville' : 'Un braqueur se fait prendre');
  move(pct, `${kind === 'casse' ? '🏦' : '🔫'} ${text}`, now);
}
// Partie de casino réglée (src/economy.js) : elle anime le marché, et son résultat attend le pas suivant ; un jackpot le secoue
// tout de suite, dans un sens au hasard. game sans taux de retour connu (poker, Chaos : entre membres) : pas de sens.
let flow = 0;
function casino({ game, bet, net, jackpot }, now = Date.now()) {
  pulse(3, now);
  const back = economy.RETURNS[game];
  if (back) flow += ((back / 100) * bet - (bet + net)) / (SWING * Math.max(SWING_BANK, economy.bank()));
  if (!jackpot) return;
  const s = sign();
  move(s * between(0.03, 0.08), `🎰 Jackpot tombé : ${s > 0 ? 'le marché s\'emballe' : 'le marché prend peur'}`, now);
}

// ---------- positions ----------
// Deux livres : les longs (pos) et les shorts. base, au short : la mise moins les frais, soit les CûmCoin vendus × leur cours d'entrée.
const book = (d, short) => (short ? d.shorts : d.pos);
const valueOf = (p, d = state(), short = false) => (p ? Math.max(0, Math.floor((short ? 2 * p.base - p.units * d.price : p.units * d.price) + 1e-6)) : 0);
const held = (id, d = state()) => valueOf(d.pos[id], d) + valueOf(d.shorts[id], d, true);
const marketValue = () => { const d = state(); return [...new Set([...Object.keys(d.pos), ...Object.keys(d.shorts)])].reduce((t, id) => t + held(id, d), 0); };
// Un côté d'une position. even : le cours où il ne gagne ni ne perd, frais de fermeture compris.
function leg(id, short) {
  const d = state();
  const p = book(d, short)[id];
  const value = valueOf(p, d, short);
  const cash = Math.floor(value * (1 - FEE));
  const cost = p ? Math.round(p.cost) : 0;
  return {
    units: p ? p.units : 0, value, cost, cash, latent: p ? cash - cost : 0, take: p?.take || null, stop: p?.stop || null,
    even: p ? (short ? (2 * p.base - p.cost / (1 - FEE)) / p.units : p.cost / (p.units * (1 - FEE))) : 0,
    ...(short ? { entry: p ? p.base / p.units : 0, liquidation: p ? (p.base * (2 - SHORT_STOP)) / p.units : 0 } : {}),
  };
}
const position = (id) => ({ ...leg(id, false), realized: state().gains[id] || 0, short: leg(id, true) });

// Ordres automatiques en pourcentage du cours du moment, pris dans le sens du gain et de la perte. Vide ou 0 : aucun.
const pctOk = (v, max) => v == null || v === 0 || (Number.isFinite(v) && v >= 1 && v <= max);
const ordersOk = (take, stop, short) => (short ? pctOk(take, 90) && pctOk(stop, 75) : pctOk(take, 1000) && pctOk(stop, 90));
function target(p, takePct, stopPct, short) {
  const { price } = state();
  const way = short ? -1 : 1;
  if (takePct != null) p.take = takePct ? price * (1 + (way * takePct) / 100) : null;
  if (stopPct != null) p.stop = stopPct ? price * (1 - (way * stopPct) / 100) : null;
}
function setOrders(id, takePct, stopPct, short = false) {
  const p = book(state(), short)[id];
  if (!p) return { ok: false, reason: 'empty', short };
  if (!ordersOk(takePct, stopPct, short)) return { ok: false, reason: 'order', short };
  target(p, takePct ?? 0, stopPct ?? 0, short); save();
  return { ok: true, position: position(id) };
}

// Achat ou short : appelé par economy.charge (deux fois : avant le paiement, puis après), au cours du moment.
function buy(id, amount, { take = null, stop = null, short = false } = {}, now = Date.now()) {
  if (economy.jailedUntil(id, now)) return { ok: false, reason: 'jail' };
  if (!Number.isInteger(amount) || amount < MIN_TRADE || amount > MAX_TRADE) return { ok: false, reason: 'amount' };
  if (!ordersOk(take, stop, short)) return { ok: false, reason: 'order', short };
  if (held(id) + amount > MAX_HELD) return { ok: false, reason: 'cap', max: Math.max(0, MAX_HELD - held(id)) };
  const room = Math.floor(economy.bank() * economy.winShare()) /* toutes les positions réunies : la part d'une partie */ - marketValue();
  if (amount > room) return { ok: false, reason: 'market', max: Math.max(0, room) };
  const paid = economy.invest(id, amount, now);
  if (!paid.ok) return paid;
  const d = state();
  const fee = Math.ceil(amount * FEE);
  const list = book(d, short);
  const p = list[id] || (list[id] = { units: 0, cost: 0, ...(short ? { base: 0 } : {}) });
  const units = (amount - fee) / d.price;
  p.units += units; p.cost += amount;
  if (short) p.base += amount - fee;
  target(p, take, stop, short);
  const l = lifeOf(d, now); l.buys += 1; l.bought += amount; l.fees += fee;
  save();
  log(`bourse ${short ? 'short' : 'buy'} user=${id} amount=${amount} price=${d.price.toFixed(2)}`);
  return { ok: true, short, amount, fee, units, price: d.price, balance: economy.balance(id), position: position(id) };
}

// Fermeture d'une part (0 à 1) d'un long ou d'un short, au cours du moment. La banque paie, moins les frais.
function sell(id, part = 1, now = Date.now(), why = null, short = false) {
  const d = state();
  const list = book(d, short);
  const p = list[id];
  if (!p) return { ok: false, reason: 'empty', short };
  if (!(part > 0 && part <= 1)) return { ok: false, reason: 'part' };
  const value = valueOf(p, d, short) * part;
  const payout = Math.floor((short ? value : p.units * part * d.price) * (1 - FEE));
  if (payout <= 0 && !why) return { ok: false, reason: 'dust' }; // d'office, un short sans valeur se ferme à zéro
  if (payout > economy.bank()) return { ok: false, reason: 'bank' };
  const cost = p.cost * part;
  if (payout > 0) {
    const paid = economy.divest(id, payout, now);
    if (!paid.ok) return paid;
  }
  d.gains[id] = (d.gains[id] || 0) + Math.round(payout - cost);
  const l = lifeOf(d, now); l.sells += 1; l.sold += payout; l.fees += Math.max(0, Math.floor(short ? value : p.units * part * d.price) - payout);
  if (part === 1) delete list[id]; else { p.units -= p.units * part; p.cost -= cost; if (short) p.base -= p.base * part; }
  save();
  log(`bourse ${short ? 'cover' : 'sell'} user=${id} payout=${payout} price=${d.price.toFixed(2)}${why ? ` auto=${why}` : ''}`);
  return { ok: true, short, payout, gain: Math.round(payout - cost), price: d.price, balance: economy.balance(id), position: position(id) };
}

// Ordres atteints, et ventes forcées : une position qui dépasse ce que la banque paie d'un coup (economy.maxWin) est vendue.
function runOrders(now) {
  const d = state();
  const max = economy.maxWin(); // 0 : banque pas encore lue
  for (const short of [false, true]) {
    const way = short ? -1 : 1;
    for (const [id, p] of Object.entries(book(d, short))) {
      const value = valueOf(p, d, short);
      const why = short && value <= p.base * SHORT_STOP ? 'liquidation' : p.take && way * (d.price - p.take) >= 0 ? 'gain'
        : p.stop && way * (p.stop - d.price) >= 0 ? 'stop' : max > 0 && value > max ? 'plafond' : null;
      if (why) sell(id, 1, now, why, short);
    }
  }
}

// ---------- vue ----------
const at = (list, t) => { let v = list.length ? list[0][1] : state().price; for (const p of list) { if (p[0] > t) break; v = p[1]; } return v; };
function quote(now = Date.now()) {
  const d = state();
  const ref = d.ticks.length ? d.ticks : [[now, d.price]];
  const prices = ref.map((p) => p[1]).concat(d.price);
  return {
    price: d.price, hour: d.price / at(ref, now - 3_600_000) - 1, day: d.price / at(ref, now - DAY) - 1,
    high: Math.max(...prices), low: Math.min(...prices), mood: mood(heat(now)), news: d.news.slice(0, 5),
  };
}
// Une page de l'historique des nouvelles, la plus récente d'abord ; page hors limites : la plus proche.
function newsPage(page = 1) {
  const { news } = state();
  const pages = Math.max(1, Math.ceil(news.length / NEWS_SHOWN));
  const at = Math.min(pages, Math.max(1, Math.trunc(page) || 1));
  return { rows: news.slice((at - 1) * NEWS_SHOWN, at * NEWS_SHOWN), page: at, pages, total: news.length };
}
// Depuis l'ouverture, au plus fin qu'on ait gardé : à la minute pour les dernières 24 h, à l'heure sur 30 jours, au jour avant.
function whole(d) {
  const before = (list, next) => (next.length ? list.filter((p) => p[0] < next[0][0]) : list);
  const recent = [...before(d.hours, d.ticks), ...d.ticks];
  return [...before(d.life?.days || [], recent), ...recent];
}
// Points de la courbe : « 1h », « 24h », « 30j » ou « tout ».
function series(span = '24h', now = Date.now()) {
  const d = state();
  const list = span === 'tout' ? whole(d) : span === '30j' ? d.hours : span === '1h' ? d.ticks.filter((p) => now - p[0] <= 3_600_000) : d.ticks;
  const points = list.map(([t, balance]) => ({ t, balance }));
  if (!points.length) points.push({ t: now - TICK_MS, balance: d.price }); // tout juste ouverte : une ligne plate
  return [...points, { t: now, balance: d.price }];
}
// Le coin depuis son ouverture.
function lifetime(now = Date.now()) {
  const d = state();
  const l = d.life || { from: now, high: [now, d.price], low: [now, d.price], up: 0, down: 0, buys: 0, sells: 0, bought: 0, sold: 0, fees: 0 };
  const open = series('tout', now)[0].balance;
  return {
    from: l.from, days: Math.floor((now - l.from) / DAY) + 1, open, change: d.price / open - 1,
    high: l.high[1], highAt: l.high[0], low: l.low[1], lowAt: l.low[0], up: l.up, down: l.down,
    buys: l.buys, sells: l.sells, bought: l.bought, sold: l.sold, fees: l.fees,
    traders: new Set([...Object.keys(d.gains), ...Object.keys(d.pos), ...Object.keys(d.shorts)]).size,
    holders: new Set([...Object.keys(d.pos), ...Object.keys(d.shorts)]).size, held: marketValue(),
  };
}
// Classement : gains encaissés plus gains en cours, membres encore sur le serveur.
function ranking() {
  const d = state();
  return [...new Set([...Object.keys(d.gains), ...Object.keys(d.pos), ...Object.keys(d.shorts)])].filter((id) => onServer.here(id))
    .map((id) => { const p = position(id); return { id, total: p.realized + p.latent + p.short.latent, value: p.value, units: p.units, cost: p.cost, short: p.short }; })
    .sort((a, b) => b.total - a.total || a.id.localeCompare(b.id)).slice(0, TOP);
}

// ---------- messages Discord ----------
const BUTTON_RE = /^bourse:(buy|short|sell|me|top|refresh|market|news|life|half|all|part|orders|shalf|sall|spart|sorders)(?::(\d+))?$/; // le membre d'un portefeuille affiché
const MODAL_RE = /^bourse:modal:(buy|sell|cover|close|orders|short|sorders)$/;
const NO_PING = { parse: [] };
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${economy.fmt(Math.abs(Math.round(n)))}`;
const flat = (v) => (Math.abs(v) < 0.0005 ? 0 : v); // arrondi à 0,0 % : ni signe ni couleur
const pct = (v) => `${flat(v) > 0 ? '+' : flat(v) < 0 ? '-' : ''}${Math.abs(v * 100).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const dot = (v) => (v > 0 ? '🟢' : v < 0 ? '🔴' : '⚪');
const moveDot = (v) => dot(flat(v));
const btn = (action, label, style, emoji) => ({ type: 2, style, label, custom_id: `bourse:${action}`, emoji: { name: emoji } });
// Baromètre des traders (demandé par le créateur le 27 déc. 2026) : de quel côté penche la valeur détenue. Que des totaux, et
// aucun effet sur le cours. part : celle des longs en %, null si personne n'est en position ; jamais 0 ni 100 avec les deux côtés.
function sentiment() {
  const d = state();
  const total = (list, short) => Object.values(list).reduce((t, p) => t + valueOf(p, d, short), 0);
  const long = total(d.pos, false); const short = total(d.shorts, true);
  const share = long + short ? Math.round((long * 100) / (long + short)) : null;
  return { long, short, longs: Object.keys(d.pos).length, shorts: Object.keys(d.shorts).length, part: long && short ? Math.max(1, Math.min(99, share)) : share };
}
// Emojis d'application (assets/bourse-emojis, publiés avec scripts/duel_emojis.js), repli sur les emojis standard.
const EMOJI_KEYS = ['bo_long', 'bo_short', 'bo_vert', 'bo_rouge', 'bo_vide'];
const FALLBACK = { bo_long: '🐂', bo_short: '🐻', bo_vert: '🟩', bo_rouge: '🟥', bo_vide: '⬛' };
const emo = (key) => appEmojis.markup(key, FALLBACK[key]);
const CELLS = 10;
function barometer() {
  const { part, long, short } = sentiment();
  if (part === null) return `${emo('bo_long')} Personne en position, fais pencher la balance ${emo('bo_short')}\n${emo('bo_vide').repeat(CELLS)}`;
  const green = Math.max(long ? 1 : 0, Math.min(short ? CELLS - 1 : CELLS, Math.round((part * CELLS) / 100)));
  return `${emo('bo_long')} **Long ${part} %** · **${100 - part} % Short** ${emo('bo_short')}\n${emo('bo_vert').repeat(green)}${emo('bo_rouge').repeat(CELLS - green)}`;
}
const COINS_FMT = (u) => u.toLocaleString('fr-FR', { maximumFractionDigits: 4 });

// Le cours en gros : on lit ce que vaut un coin.
const priceLine = (price) => `## 1 ${NAME} = ${economy.fmt(Math.round(price))} ${economy.UNIT}`;

// Sur le marché (demandé par le créateur le 27 déc. 2026, pour l'alléger) : les dernières nouvelles dans l'ordre, la plus récente en
// haut, une ligne courte en petit chacune, sans heure (Discord l'encadre et la fait passer à la ligne).
const RULE = '━'.repeat(16);
const newsLines = (news) => news.slice(0, NEWS_SHOWN).map((n) => `-# ${dot(n.pct)} **${pct(n.pct)}** · ${n.text}`).join('\n');
// Le message public en onglets (demandé par le créateur le 29 déc. 2026, trop d'informations d'un bloc) : le cours et sa courbe,
// les nouvelles, les traders, depuis le début. components : ce qu'on peut faire, sous chaque onglet.
const TABS = [['market', 'Cours', '💹'], ['news', 'Actus', '📰'], ['top', 'Traders', '👥'], ['life', 'Historique', '📊']];
const tabs = (tab) => [{ type: 1, components: TABS.map(([key, label, emoji]) => btn(key, label, key === tab ? 1 : 2, emoji)) }];
const TRADE = () => [btn('buy', 'Long', 3, '🐂'), btn('short', 'Short', 4, '🐻'), btn('sell', 'Fermer', 2, '💰'), btn('me', 'Mon portefeuille', 2, '💼')];
const view = (tab, embed, extra = []) => ({ content: '', embeds: [embed], tabs: tabs(tab), components: [{ type: 1, components: [...TRADE(), ...extra] }], allowed_mentions: NO_PING });
// Le cours : avec la courbe des 24 h (ajoutée en image par src/slash_games.js).
function marketMessage(now = Date.now()) {
  const q = quote(now);
  return view('market', {
    color: q.day >= 0 ? 0x3be38b : 0xff6480,
    title: `📈 ${NAME} · la bourse du Royaume`,
    description: [
      priceLine(q.price),
      `${moveDot(q.hour)} **1 h** ${pct(q.hour)} · ${moveDot(q.day)} **24 h** ${pct(q.day)}`,
      `⬆️ ${economy.fmt(Math.round(q.high))} ${economy.UNIT} · ⬇️ ${economy.fmt(Math.round(q.low))} ${economy.UNIT}\nMarché ${q.mood}`,
    ].join('\n'),
    image: { url: 'attachment://bourse.png' },
    footer: { text: `Long : gagne si ça monte · Short : si ça baisse · frais ${FEE * 100} % à l'achat et à la vente` },
  }, [btn('refresh', 'Actualiser', 2, '🔄')]);
}
function newsMessage() {
  const { news } = state();
  return view('news', { color: 0xfee75c, title: `📰 ${NAME} · dernières nouvelles`, description: news.length ? newsLines(news) : 'Rien pour le moment.' });
}
// Alerte : publique, sans ping, avec de quoi réagir.
function alertMessage(change, now = Date.now()) {
  const last = state().news.find((n) => now - n.at < 3_600_000 && Math.sign(n.pct) === Math.sign(change));
  return {
    content: '',
    embeds: [{
      color: change > 0 ? 0x3be38b : 0xff6480,
      title: change > 0 ? `🚀 Le ${NAME} s'envole` : `💥 Le ${NAME} s'effondre`,
      description: [
        priceLine(state().price),
        `${dot(change)} **${pct(change)}** en une heure`,
        last ? `${last.text}` : null,
        `-# \`/${COMMAND_NAME}\` pour la courbe`,
      ].filter(Boolean).join('\n'),
    }],
    components: [{ type: 1, components: TRADE() }],
    allowed_mentions: NO_PING,
  };
}
// Depuis le début : l'onglet « Historique » (courbe ajoutée par src/slash_games.js).
function lifeMessage(now = Date.now()) {
  const l = lifetime(now);
  const day = (t) => `<t:${Math.floor(t / 1000)}:d>`;
  const n = (v) => economy.fmt(Math.round(v));
  return view('life', {
      color: l.change >= 0 ? 0x3be38b : 0xff6480,
      title: `📊 ${NAME} · depuis le début`,
      description: [
        priceLine(state().price),
        `${moveDot(l.change)} **${pct(l.change)}** depuis l'ouverture à ${n(l.open)}, le ${day(l.from)} (${economy.plural(l.days, 'jour')})`,
        `⬆️ **Record** · ${n(l.high)} le ${day(l.highAt)}`,
        `⬇️ **Plus bas** · ${n(l.low)} le ${day(l.lowAt)}`,
        `💥 **Plus fortes secousses** · ${pct(l.up)} et ${pct(l.down)}`,
        `🔁 **Ordres** · ${economy.plural(l.buys, 'achat')} (${n(l.bought)}) · ${economy.plural(l.sells, 'vente')} (${n(l.sold)})`,
        `👥 **Traders** · ${n(l.traders)}, dont ${n(l.holders)} en position (${n(l.held)} détenus)`,
        `🏦 **Frais à la banque** · ${n(l.fees)}`,
      ].join('\n'),
      image: { url: 'attachment://bourse.png' },
  });
}
// Le portefeuille prend la place du marché dans le même message ; « Retour » le ramène.
const BACK = btn('refresh', 'Retour', 2, '↩️');
// Portefeuille, à la place du marché (demandé par le créateur le 27 déc. 2026) : ses boutons de vente ne servent qu'à son membre.
// note : ce qui vient d'être fait (achat, vente, ordres).
function walletMessage(id, { name = null, note = null } = {}) {
  const p = position(id);
  const short = p.short;
  const n = (v) => economy.fmt(Math.round(v));
  const orders = (l) => [l.take ? `gain auto à **${n(l.take)}**` : null, l.stop ? `stop à **${n(l.stop)}**` : null].filter(Boolean).join(' · ') || 'aucun';
  const open = p.units || short.units;
  const lines = [
    ...(open ? [`## ${n(p.value + short.value)} ${economy.UNIT}`, `Cours : ${n(state().price)} ${economy.UNIT}`] : [`Aucune position en ${NAME}.`]),
    ...(p.units ? [
      `📈 **Long** · ${COINS_FMT(p.units)} ${NAME} = ${n(p.value)} ${economy.UNIT}`,
      `${dot(p.latent)} ${signed(p.latent)} ${economy.UNIT} (acheté ${n(p.cost)} ${economy.UNIT}, tu toucherais ${n(p.cash)} ${economy.UNIT}) · 🤖 ${orders(p)}`,
    ] : []),
    ...(short.units ? [
      `📉 **Short** · ${COINS_FMT(short.units)} ${NAME} à découvert depuis ${n(short.entry)} = ${n(short.value)} ${economy.UNIT}`,
      `${dot(short.latent)} ${signed(short.latent)} ${economy.UNIT} (misé ${n(short.cost)} ${economy.UNIT}, tu toucherais ${n(short.cash)} ${economy.UNIT}) · fermé d'office à ${n(short.liquidation)} ${economy.UNIT} · 🤖 ${orders(short)}`,
    ] : []),
    `${dot(p.realized)} **Déjà encaissé** · ${signed(p.realized)} ${economy.UNIT}`,
  ];
  // Peu de boutons (demandé par le créateur le 27 déc. 2026) : « Fermer » ouvre la fenêtre où l'on choisit la part de chaque côté.
  const both = p.units && short.units;
  const autos = [
    ...(p.units ? [btn(`orders:${id}`, both ? 'Auto long' : 'Ordres auto', 2, '🤖')] : []),
    ...(short.units ? [btn(`sorders:${id}`, both ? 'Auto short' : 'Ordres auto', 2, '🤖')] : []),
  ];
  const rows = [
    ...(open ? [[btn(`part:${id}`, 'Fermer', 4, '💰'), ...autos]] : []),
    [btn('buy', 'Long', 3, '🐂'), btn('short', 'Short', 4, '🐻'), BACK],
  ];
  return {
    content: '',
    embeds: [{ color: 0xf5b400, title: name ? `💼 Portefeuille de ${name}` : '💼 Portefeuille', description: (note ? [note, '', ...lines] : lines).join('\n') }],
    components: rows.map((components) => ({ type: 1, components })),
    allowed_mentions: NO_PING,
  };
}
// Sous chaque trader encore en position : ce qu'il détient, comme dans son portefeuille.
function topMessage() {
  const rows = ranking();
  const price = economy.fmt(Math.round(state().price));
  const long = (r) => (r.units ? `\n-# 📈 ${COINS_FMT(r.units)} ${NAME} au cours de ${price} ${economy.UNIT} = ${economy.fmt(r.value)} ${economy.UNIT} (acheté ${economy.fmt(r.cost)} ${economy.UNIT})` : '');
  const short = (s) => (s.units ? `\n-# 📉 ${COINS_FMT(s.units)} ${NAME} à découvert depuis ${economy.fmt(Math.round(s.entry))} ${economy.UNIT} = ${economy.fmt(s.value)} ${economy.UNIT} (misé ${economy.fmt(s.cost)} ${economy.UNIT})` : '');
  const line = (r, i) => `${economy.rank(i)} <@${r.id}> · **${signed(r.total)}** ${economy.UNIT}${long(r)}${short(r.short)}`;
  const list = rows.length ? rows.map(line).join('\n') : 'Personne n\'a encore investi.';
  return view('top', { color: 0xfee75c, title: '🏆 Les meilleurs traders', description: `**Baromètre des traders**\n${barometer()}`, fields: [{ name: RULE, value: list }] });
}
const input = (id, label, placeholder, required, value) => ({ type: 1, components: [{ type: 4, custom_id: id, label, style: 1, placeholder, required, max_length: 10, ...(value ? { value } : {}) }] });
const ORDER_INPUTS = [input('take', 'Vendre tout seul à +… % (facultatif)', 'ex. 10', false), input('stop', 'Vendre tout seul à -… % (facultatif)', 'ex. 5', false)];
const SHORT_INPUTS = [input('take', 'Gain auto si le cours baisse de … %', 'ex. 10', false), input('stop', 'Stop auto si le cours monte de … %', 'ex. 5', false)];
const AMOUNT = input('amount', `Montant en ROY (${MIN_TRADE} à ${MAX_TRADE})`, '500, 2k, max', true);
const MODALS = {
  buy: { title: `Long : acheter du ${NAME}`, components: [AMOUNT, ...ORDER_INPUTS] },
  short: { title: `Short : parier sur la baisse`, components: [AMOUNT, ...SHORT_INPUTS] },
  sorders: { title: 'Ordres automatiques du short', components: SHORT_INPUTS },
  sell: { title: 'Fermer le long', components: [input('part', 'Part à fermer, en % (100 = tout)', 'ex. 30', true, '100')] },
  cover: { title: 'Fermer le short', components: [input('part', 'Part à fermer, en % (100 = tout)', 'ex. 30', true, '100')] },
  // Long et short à la fois : une case chacun, vide : on n'y touche pas.
  close: { title: 'Fermer mes positions', components: [input('long', 'Long : % à fermer (vide : on garde)', 'ex. 50', false), input('short', 'Short : % à fermer (vide : on garde)', 'ex. 100', false)] },
  orders: { title: 'Ordres automatiques', components: ORDER_INPUTS },
};
const modal = (kind) => ({ custom_id: `bourse:modal:${kind}`, ...MODALS[kind] });
// La fenêtre du bouton « Fermer », selon ce qu'on détient (null : rien à fermer).
const closeKind = (id) => { const p = position(id); return p.units && p.short.units ? 'close' : p.units ? 'sell' : p.short.units ? 'cover' : null; };
// Saisie « 10 », « 10 % », « 2,5 » ; vide : null ; illisible : NaN (refusé par les ordres).
const parsePct = (text) => { const t = String(text || '').replace(/[%\s+-]/g, '').replace(',', '.'); return t ? Number(t) : null; };
const parsePart = (text) => (/^\s*(tout|max|all)\s*$/i.test(text || '') ? 1 : /^\s*moiti/i.test(text || '') ? 0.5 : (parsePct(text) ?? NaN) / 100);
// Fenêtre « Fermer mes positions » : les deux saisies sont vérifiées avant de fermer quoi que ce soit.
function closeBoth(id, longText, shortText, now = Date.now()) {
  const asked = [[longText, false], [shortText, true]].filter(([t]) => String(t || '').trim()).map(([t, short]) => [parsePart(t), short]);
  if (!asked.length || asked.some(([part]) => !(part > 0 && part <= 1))) return { ok: false, reason: 'part' };
  const done = asked.map(([part, short]) => sell(id, part, now, null, short));
  if (done.every((r) => !r.ok)) return done[0];
  return { ok: true, note: done.map((r) => (r.ok ? soldText(r) : whyText(r))).join('\n') };
}

const WHY = {
  jail: () => '🚔 En prison, on n\'achète pas. Tu peux encore vendre.',
  amount: () => `Montant entre ${MIN_TRADE} et ${economy.fmt(MAX_TRADE)} ${economy.UNIT}.`,
  order: (r) => (r.short ? 'Ordres du short : gain à 1 à 90 % de baisse, stop à 1 à 75 % de hausse, ou rien.' : 'Ordres : de 1 à 1 000 % de hausse, de 1 à 90 % de baisse, ou rien.'),
  cap: (r) => `Un membre détient au plus ${economy.fmt(MAX_HELD)} : il te reste ${economy.fmt(r.max)} ${economy.UNIT}.`,
  market: (r) => `La banque ne peut pas couvrir plus : ${r.max ? `${economy.fmt(r.max)} au plus en ce moment.` : 'le marché est complet pour l\'instant.'}`,
  funds: (r) => `Pas assez de ${economy.UNIT} : il te reste ${economy.fmt(r.balance)}.`,
  empty: (r) => (r.short ? 'Tu n\'as pas de short.' : `Tu n'as pas de ${NAME}.`),
  part: () => 'Part à fermer : de 1 à 100 %.',
  dust: () => 'Trop peu pour être fermé.',
  bank: () => 'La banque n\'a pas de quoi te racheter pour l\'instant : réessaie plus tard.',
};
const whyText = (res) => economy.moneyWhy(res) || (WHY[res.reason] || (() => 'Ordre refusé.'))(res);
const boughtText = (r) => (r.short ? `📉 Short de **${economy.fmt(r.amount)}** ${economy.UNIT} : ${COINS_FMT(r.units)} ${NAME} à découvert à ${economy.fmt(Math.round(r.price))} ${economy.UNIT} (frais ${economy.fmt(r.fee)} ${economy.UNIT}).` : `🛒 Acheté pour **${economy.fmt(r.amount)}** ${economy.UNIT} : ${COINS_FMT(r.units)} ${NAME} à ${economy.fmt(Math.round(r.price))} (frais ${economy.fmt(r.fee)}).`);
const soldText = (r) => `💰 ${r.short ? 'Short fermé' : 'Vendu'} : **${economy.fmt(r.payout)}** ${economy.UNIT} au cours de ${economy.fmt(Math.round(r.price))} ${economy.UNIT} (${signed(r.gain)} ${economy.UNIT}).`;

function commandPayload() {
  return { name: COMMAND_NAME, description: `La bourse du Royaume : long ou short sur le ${NAME} avec tes ${economy.UNIT}`, dm_permission: false };
}

module.exports = {
  ALERT, NEWS_SHOWN, onAlert, COMMAND_NAME, NAME, START, FEE, MIN_TRADE, MAX_TRADE, MAX_HELD, SHORT_STOP, TICK_MS, SWING, SWING_MAX, BUTTON_RE, MODAL_RE,
  setLog, resetForTests, setVoiceCount, pulse, heat, move, sweep, heist, casino, buy, sell, setOrders, position, marketValue, quote, newsPage, series, lifetime, ranking,
  marketMessage, newsMessage, lifeMessage, walletMessage, topMessage, modal, closeKind, closeBoth, sentiment, barometer, EMOJI_KEYS, parsePct, parsePart, whyText, boughtText, soldText, commandPayload,
};

economy.onCasino(casino);
economy.balanceExtra((id) => {
  const p = position(id);
  const value = p.value + p.short.value;
  return value ? `📈 **Bourse** · ${economy.fmt(value)} ${economy.UNIT} en ${NAME} (${signed(p.latent + p.short.latent)} ${economy.UNIT})` : null;
});
