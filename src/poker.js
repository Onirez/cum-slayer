'use strict';
// /poker cave : Texas Hold'em sans limite entre membres (2 à 6), demandé par le créateur le 24 déc. 2026. Une seule table à la
// fois, la même sur Discord et sur le site (site/poker.js), dans un seul message mis à jour.
// Celui qui ouvre la table choisit la cave (MIN_CAVE à MAX_CAVE) ; tout le monde s'assoit avec la même, blindes 1/100 et 2/100 de
// la cave. Les mains s'enchaînent dès que deux joueurs ont des jetons ; on quitte quand on veut et on repart avec son tapis.
// Règles habituelles : au tête-à-tête le bouton paie la petite blinde et parle en premier avant le flop, relance d'au moins la
// précédente, pots séparés, mise non suivie rendue. Une main gagnée après le flop laisse FEE du pot à la banque (comme les duels).
// Le tapis de chacun est bloqué (economy.hold) et remis à jour après chaque main (settleTable) : si le pont redémarre en pleine
// main, chacun récupère son tapis du début de la main. Les cartes d'un joueur ne vont qu'à lui, jusqu'à l'abattage.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const { newId, WEB } = require('./game_table');
const { newDeck, cardIcon, backIcon } = require('./blackjack');
const economy = require('./economy');

const COMMAND_NAME = 'poker';
const BUTTON_RE = /^pk:(fold|call|raise|pot|allin|cards|sit|quit):([a-f0-9]{8})$/;
const MODAL_RE = /^pk:mod:([a-f0-9]{8})$/;
const MIN_CAVE = 100;
const MAX_CAVE = 10_000;
const DEFAULT_CAVE = 1_000;
const SEATS = 6;
const FEE = economy.DUEL_FEE;
const FIRST_MS = 20_000; // deux joueurs assis : le temps que d'autres arrivent
const PAUSE_MS = 10_000; // entre deux mains, après un abattage
const FOLD_PAUSE_MS = 5_000; // après une main gagnée sans abattage
const TURN_MS = 45_000;
const RUN_MS = 1_800; // tout le monde à tapis : une carte commune à la fois
const WAIT_MS = 5 * 60_000; // seul à la table
const MAX_MISSED = 2; // tours laissés passer de suite : le joueur se lève
const DONE_KEEP_MS = 10 * 60_000;
const COOLDOWN_MS = 2_000;

// ---------- force d'une main ----------
const VALUE = { J: 11, Q: 12, K: 13, A: 14 };
const valueOf = (c) => VALUE[c.r] || Number(c.r);
const NAMES = { 14: ['as', 'as'], 13: ['roi', 'rois'], 12: ['dame', 'dames'], 11: ['valet', 'valets'] };
const rankName = (v, many = true) => (NAMES[v] ? NAMES[v][many ? 1 : 0] : String(v));
const of = (v) => (v === 14 ? 'd\'as' : `de ${rankName(v)}`);
// Cinq cartes au plus → [catégorie, départages…], du plus fort au plus faible.
function score(cards) {
  const values = cards.map(valueOf).sort((a, b) => b - a);
  const groups = [...new Set(values)].map((v) => [values.filter((x) => x === v).length, v]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const flush = cards.length === 5 && cards.every((c) => c.s === cards[0].s);
  let top = groups.length === 5 && values[0] - values[4] === 4 ? values[0] : 0;
  if (groups.length === 5 && values.join() === '14,5,4,3,2') top = 5; // l'as compte aussi pour 1
  const [a, b] = groups.map(([n]) => n);
  const cat = flush && top ? 8 : a === 4 ? 7 : a === 3 && b === 2 ? 6 : flush ? 5 : top ? 4 : a === 3 ? 3 : a === 2 && b === 2 ? 2 : a === 2 ? 1 : 0;
  return top ? [cat, top] : [cat, ...groups.map(([, v]) => v)];
}
const compare = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; };
const TEXT = [
  (s) => `Hauteur ${rankName(s[1], false)}`, (s) => `Paire ${of(s[1])}`, (s) => `Double paire, ${rankName(s[1])} et ${rankName(s[2])}`, (s) => `Brelan ${of(s[1])}`,
  (s) => `Suite au ${rankName(s[1], false)}`, (s) => `Couleur, ${rankName(s[1], false)} en tête`, (s) => `Full, ${rankName(s[1])} par les ${rankName(s[2])}`, (s) => `Carré ${of(s[1])}`,
  (s) => (s[1] === 14 ? 'Quinte flush royale' : `Quinte flush au ${rankName(s[1], false)}`),
];
// La meilleure main de cinq cartes : { score, cards, name }.
function best(cards) {
  let top = null;
  const choose = (from, kept) => {
    if (kept.length === Math.min(5, cards.length)) { const s = score(kept); if (!top || compare(s, top.score) > 0) top = { score: s, cards: kept }; return; }
    for (let i = from; i < cards.length; i++) choose(i + 1, [...kept, cards[i]]);
  };
  choose(0, []);
  return { ...top, name: TEXT[top.score[0]](top.score).replace('Suite au as', 'Suite à l\'as').replace('au dame', 'à la dame') };
}

// ---------- table ----------
const tables = new Map();
let deckFor = () => newDeck();
function resetForTests(fn = null) { tables.clear(); deckFor = fn || (() => newDeck()); }
const get = (id) => tables.get(id) || null;
const current = () => [...tables.values()].find((g) => g.state !== 'done') || null;
const holdKey = (g, id) => `${g.id}:${id}`;
const seated = (g) => g.seats.filter(Boolean);
const seatOf = (g, userId) => seated(g).find((p) => p.id === userId) || null;
const playing = (g) => g.state === 'play' || g.state === 'run';
const inHand = (g) => seated(g).filter((p) => p.cards);
const live = (g) => inHand(g).filter((p) => !p.folded);
const able = (g) => seated(g).filter((p) => p.stack > 0 && !p.leaving); // jouera la prochaine main
const potOf = (g) => inHand(g).reduce((t, p) => t + p.put, 0);
const blindsFor = (cave) => { const small = Math.max(1, Math.floor(cave / 100)); return { small, big: small * 2 }; };
// Joueur suivant dans le sens du jeu, à partir d'un siège, qui remplit la condition.
function after(g, seat, ok) {
  for (let i = 1; i <= SEATS; i++) { const p = g.seats[(seat + i) % SEATS]; if (p && ok(p)) return p; }
  return null;
}
const note = (g, text) => { g.lastAction = text; g.dirty = true; };

function sit({ channelId, userId, cave = null, now = Date.now() }) {
  const cur = current();
  if (cave !== null && (!Number.isInteger(cave) || cave < MIN_CAVE || cave > MAX_CAVE)) return { ok: false, reason: 'cave' };
  if (cur && cave !== null && cave !== cur.cave) return { ok: false, reason: 'other_cave', game: cur };
  const mine = cur && seatOf(cur, userId);
  if (mine && mine.leaving) { mine.leaving = false; mine.missed = 0; note(cur, `<@${userId}> reste à table.`); return { ok: true, game: cur }; }
  if (mine && (mine.stack > 0 || mine.cards)) return { ok: false, reason: 'seated', game: cur };
  if (economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  const seat = mine ? mine.seat : cur ? cur.seats.indexOf(null) : 0;
  if (seat < 0) return { ok: false, reason: 'full', game: cur };
  const g = cur || { id: newId(), channelId, cave: cave ?? DEFAULT_CAVE, ...blindsFor(cave ?? DEFAULT_CAVE), state: 'wait', seats: Array(SEATS).fill(null), button: -1, hands: 0, board: [], deadline: now + WAIT_MS, last: null, lastAction: null, log: [], message: null, dirty: false };
  const held = economy.hold(userId, holdKey(g, userId), g.cave, COMMAND_NAME);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: g.cave };
  if (!cur) tables.set(g.id, g);
  if (mine) mine.stack = g.cave;
  else g.seats[seat] = { id: userId, seat, web: channelId === WEB, stack: g.cave, cards: null, bet: 0, put: 0, folded: false, acted: false, leaving: false, missed: 0 };
  note(g, `<@${userId}> ${mine ? 'reprend une cave' : 's\'assoit'}.`);
  g.log.push(`sit user=${userId} cave=${g.cave}${mine ? ' again' : ''}`);
  if (g.state === 'wait' && able(g).length >= 2) { g.state = 'pause'; g.deadline = now + (g.hands ? PAUSE_MS : FIRST_MS); }
  g.dirty = Boolean(cur);
  return { ok: true, game: g, created: !cur };
}
// Se lever : tout de suite entre deux mains ou une fois couché, sinon à la fin de la main (à tapis, on va au bout).
function quit(id, userId, now = Date.now()) {
  const g = get(id);
  const p = g && g.state !== 'done' && seatOf(g, userId);
  if (!p) return { ok: false, reason: 'not_player' };
  if (playing(g) && p.cards) {
    p.leaving = true; note(g, `<@${userId}> quitte la table à la fin de la main.`);
    if (g.state === 'play' && !p.folded && p.stack > 0) { fold(g, p); proceed(g, now, g.turn === p.seat); }
    return { ok: true, game: g };
  }
  stand(g, p); settleSeats(g, now);
  return { ok: true, game: g };
}
function stand(g, p) {
  economy.refund(holdKey(g, p.id)); // la mise bloquée est son tapis (settleTable)
  g.seats[p.seat] = null;
  note(g, `<@${p.id}> se lève${p.stack ? ` avec ${economy.fmt(p.stack)} ${economy.UNIT}` : ''}.`);
  g.log.push(`quit user=${p.id} stack=${p.stack}`);
}
// Entre deux mains : assez de joueurs pour continuer, ou on attend, ou la table ferme.
function settleSeats(g, now) {
  if (!seated(g).length) { close(g, now); return; }
  if (able(g).length < 2 && g.state !== 'wait') { g.state = 'wait'; g.deadline = now + WAIT_MS; }
  g.dirty = true;
}
function close(g, now) {
  for (const p of seated(g)) stand(g, p);
  g.state = 'done'; g.endedAt = now; g.dirty = true;
  g.log.push(`closed hands=${g.hands}`);
}

// ---------- une main ----------
function pay(p, amount) { const n = Math.min(amount, p.stack); p.stack -= n; p.bet += n; p.put += n; return n; }
function deal(g, now) {
  for (const p of seated(g)) if (p.leaving || p.stack <= 0) stand(g, p); // à sec sans avoir recavé
  if (able(g).length < 2) { settleSeats(g, now); return; }
  g.hands += 1; g.deck = deckFor(); g.board = []; g.last = null; g.lastAction = null;
  const button = after(g, g.button < 0 ? SEATS - 1 : g.button, () => true);
  g.button = button.seat;
  const small = able(g).length === 2 ? button : after(g, button.seat, () => true);
  const big = after(g, small.seat, () => true);
  for (const p of seated(g)) Object.assign(p, { cards: [g.deck.pop(), g.deck.pop()], bet: 0, put: 0, folded: false, acted: false });
  pay(small, g.small); pay(big, g.big);
  g.smallSeat = small.seat; g.bigSeat = big.seat;
  g.toMatch = g.big; g.step = g.big; // mise à suivre, et relance minimale
  g.state = 'play'; g.turn = big.seat;
  g.log.push(`hand=${g.hands} players=${inHand(g).length}`);
  proceed(g, now, true);
}
// Peut encore parler : pas couché, des jetons, et une mise à suivre ou un tour de parole pas encore pris.
function mustAct(g, p) {
  if (!p.cards || p.folded || p.stack <= 0) return false;
  const others = live(g).filter((q) => q !== p);
  if (others.every((q) => q.stack <= 0) && p.bet >= Math.max(...others.map((q) => q.bet))) return false; // plus personne à qui parler
  return !p.acted || p.bet < g.toMatch;
}
function fold(g, p) { p.folded = true; note(g, `<@${p.id}> se couche.`); }
// Suite de la main ; moved : celui qui avait la parole vient de jouer.
function proceed(g, now, moved = true) {
  g.dirty = true;
  if (live(g).length === 1) { finish(g, now); return; }
  if (!moved) return; // quelqu'un s'est couché hors de son tour : la parole ne change pas
  const next = after(g, g.turn, (p) => mustAct(g, p));
  if (next) { g.turn = next.seat; g.deadline = now + TURN_MS; return; }
  for (const p of inHand(g)) { p.bet = 0; p.acted = false; }
  g.toMatch = 0; g.step = g.big;
  if (live(g).filter((p) => p.stack > 0).length <= 1) { // tout le monde est à tapis : les cartes tombent une à une
    if (g.board.length === 5) { finish(g, now); return; }
    g.state = 'run'; g.turn = null; g.deadline = now + RUN_MS;
    return;
  }
  if (g.board.length === 5) { finish(g, now); return; }
  street(g);
  g.turn = after(g, g.button, (p) => !p.folded && p.cards && p.stack > 0).seat;
  g.deadline = now + TURN_MS;
}
function street(g) { g.board.push(...Array.from({ length: g.board.length ? 1 : 3 }, () => g.deck.pop())); g.dirty = true; }

// Ce que peut faire celui qui a la parole : à suivre (0 : parole), et relance de min à max (null : impossible).
function options(g, p) {
  const call = Math.min(g.toMatch - p.bet, p.stack);
  const top = p.bet + p.stack;
  const foes = live(g).some((q) => q !== p && q.stack > 0);
  const raise = !p.acted && foes && top > g.toMatch ? { min: Math.min(g.toMatch + g.step, top), max: top } : null;
  return { call, raise };
}
// action : fold, call (parole ou suivre), raise (monter sa mise du tour à `to`), pot (relancer de la taille du pot), allin.
function act(id, userId, action, to = null, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'play') return { ok: false, reason: 'gone' };
  const p = seatOf(g, userId);
  if (!p) return { ok: false, reason: 'not_player' };
  if (g.turn !== p.seat) return { ok: false, reason: 'not_turn' };
  const o = options(g, p);
  if (action === 'pot') { if (!o.raise) return { ok: false, reason: 'no_raise' }; action = 'raise'; to = parseRaise(id, 'pot'); }
  if (action === 'allin') { if (o.raise) { action = 'raise'; to = o.raise.max; } else action = 'call'; }
  if (action === 'raise') {
    if (!o.raise) return { ok: false, reason: 'no_raise' };
    if (!Number.isInteger(to) || to < o.raise.min || to > o.raise.max) return { ok: false, reason: 'raise', ...o.raise };
    const step = to - g.toMatch;
    if (step >= g.step) { g.step = step; for (const q of live(g)) if (q !== p) q.acted = false; } // un tapis trop petit ne rouvre pas les relances
    const opened = g.toMatch === 0;
    pay(p, to - p.bet); g.toMatch = to;
    note(g, `<@${p.id}> ${p.stack ? `${opened ? 'mise' : 'relance à'} ${economy.fmt(to)} ${economy.UNIT}` : `fait tapis à ${economy.fmt(to)} ${economy.UNIT}`}.`);
  } else if (action === 'call') {
    pay(p, o.call);
    note(g, `<@${p.id}> ${!o.call ? 'dit parole' : p.stack ? `suit ${economy.fmt(o.call)} ${economy.UNIT}` : `suit à tapis, ${economy.fmt(o.call)} ${economy.UNIT}`}.`);
  } else if (action === 'fold') fold(g, p); else return { ok: false, reason: 'cant' };
  p.acted = true; p.missed = 0;
  proceed(g, now);
  return { ok: true, game: g };
}

// Pots : chaque palier de mise a ses ayants droit ; les mises des joueurs couchés restent dedans.
function potsOf(g) {
  const all = inHand(g); const out = []; let from = 0;
  for (const level of [...new Set(live(g).map((p) => p.put))].sort((a, b) => a - b)) {
    const amount = all.reduce((t, p) => t + Math.max(0, Math.min(p.put, level) - from), 0);
    if (amount) out.push({ amount, who: live(g).filter((p) => p.put >= level) });
    from = level;
  }
  return out;
}
// Fin de la main : mise non suivie rendue, pots partagés, commission, tapis mis à jour.
function finish(g, now) {
  const all = inHand(g);
  const back = (p, n) => { if (n > 0) { p.put -= n; p.stack += n; } };
  const top = Math.max(...live(g).map((p) => p.put));
  for (const p of all) back(p, p.put - top); // parti alors que les autres sont à tapis pour moins
  const [first, second] = [...all].sort((a, b) => b.put - a.put);
  back(first, first.put - second.put);
  const showdown = live(g).length > 1;
  const hands = new Map(showdown ? live(g).map((p) => [p, best([...p.cards, ...g.board])]) : []);
  const won = new Map(all.map((p) => [p, 0]));
  let fee = 0; let total = 0;
  for (const pot of potsOf(g)) {
    const cut = g.board.length ? Math.floor(pot.amount * FEE) : 0;
    fee += cut; total += pot.amount;
    const strongest = pot.who.reduce((b, p) => (b === null || (showdown && compare(hands.get(p).score, hands.get(b).score) > 0) ? p : b), null);
    // Ex æquo : parts égales, le reste au premier après le bouton.
    const winners = pot.who.filter((p) => p === strongest || (showdown && compare(hands.get(p).score, hands.get(strongest).score) === 0))
      .sort((a, b) => ((a.seat - g.button + SEATS - 1) % SEATS) - ((b.seat - g.button + SEATS - 1) % SEATS));
    const share = Math.floor((pot.amount - cut) / winners.length);
    winners.forEach((p, i) => won.set(p, won.get(p) + share + (i < (pot.amount - cut) % winners.length ? 1 : 0)));
  }
  for (const [p, n] of won) p.stack += n;
  economy.settleTable(all.map((p) => ({ key: holdKey(g, p.id), id: p.id, amount: p.stack })), fee, now);
  for (const [p, n] of won) economy.recordCasino(p.id, COMMAND_NAME, p.put, n);
  g.last = {
    showdown, pot: total, fee, board: g.board,
    rows: all.map((p) => ({ id: p.id, net: won.get(p) - p.put, won: won.get(p), folded: p.folded, cards: showdown && !p.folded ? p.cards : null, name: hands.get(p)?.name || null, best: won.get(p) && showdown ? hands.get(p).cards : null, out: p.stack === 0 }))
      .sort((a, b) => b.won - a.won || a.folded - b.folded),
  };
  g.log.push(`end=${g.hands} pot=${total} fee=${fee} showdown=${showdown ? 'yes' : 'no'} winners=${g.last.rows.filter((r) => r.won).map((r) => r.id).join('+')}`);
  for (const p of all) Object.assign(p, { cards: null, bet: 0, put: 0, folded: false, acted: false });
  g.state = 'pause'; g.turn = null; g.toMatch = 0; g.lastAction = null; g.deadline = now + (showdown ? PAUSE_MS : FOLD_PAUSE_MS);
  for (const p of seated(g)) if (p.leaving) stand(g, p);
  settleSeats(g, now);
}

// Minuterie : tour passé (parole, sinon couché), cartes à tapis, main suivante, table abandonnée. Renvoie les tables à réafficher.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...tables.values()]) {
    if (g.state === 'done') { if (now - g.endedAt > DONE_KEEP_MS) tables.delete(g.id); else if (g.dirty && (g.message || g.log.length)) out.push(g); continue; }
    if (now >= g.deadline) {
      if (g.state === 'play') {
        const p = g.seats[g.turn];
        const missed = p.missed + 1;
        act(g.id, p.id, options(g, p).call ? 'fold' : 'call', null, now);
        p.missed = missed;
        if (missed >= MAX_MISSED && !p.leaving) { quit(g.id, p.id, now); note(g, `<@${p.id}> ne répond plus et quitte la table.`); }
      } else if (g.state === 'run') { street(g); if (g.board.length === 5) finish(g, now + RUN_MS); else g.deadline = now + RUN_MS; } else if (g.state === 'pause') deal(g, now); else close(g, now);
    }
    if (g.dirty) out.push(g);
  }
  return out;
}
const takeLog = (g) => g.log.splice(0);

// ---------- messages ----------
const NO_PING = { parse: [] };
const { fmt } = economy;
const until = (ms) => `<t:${Math.ceil(ms / 1000)}:R>`;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const row = (...components) => ({ type: 1, components });
const btn = (g, style, label, emoji, action, disabled = false) => ({ type: 2, style, label, emoji: { name: emoji }, custom_id: `pk:${action}:${g.id}`, disabled });
const cardsText = (cards) => cards.map(cardIcon).join(' ');
const boardText = (cards) => `## ${[...cards.map(cardIcon), ...Array(5 - cards.length).fill(backIcon())].join(' ')}`;
const siteTag = (p) => (p.web ? ' 🌐' : '');

function seatLine(g, p) {
  const turn = g.state === 'play' && g.turn === p.seat;
  const role = playing(g) && p.cards ? [p.seat === g.button ? '🔘' : null, p.seat === g.smallSeat ? 'PB' : null, p.seat === g.bigSeat ? 'GB' : null].filter(Boolean).join(' ') : '';
  const what = !playing(g) || !p.cards ? (p.stack ? null : 'à sec') : p.folded ? 'couché' : !p.stack ? '**tapis**' : null;
  const shown = g.state === 'run' && p.cards && !p.folded ? cardsText(p.cards) : null;
  return `${turn ? '▶️' : p.folded ? '▫️' : '👤'} <@${p.id}>${siteTag(p)} · **${fmt(p.stack)}** ${economy.UNIT}${role ? ` · ${role}` : ''}${p.bet ? ` · mise ${fmt(p.bet)} ${economy.UNIT}` : ''}${what ? ` · ${what}` : ''}${p.leaving ? ' · s\'en va' : ''}${shown ? ` · ${shown}` : ''}`;
}
function tableButtons(g) {
  const p = g.state === 'play' ? g.seats[g.turn] : null;
  const o = p && options(g, p);
  const free = g.seats.includes(null) || seated(g).some((q) => !q.stack && !q.cards);
  return [
    ...(p ? [row(btn(g, 4, 'Se coucher', '✖️', 'fold'), btn(g, 3, o.call ? `Suivre ${fmt(o.call)}` : 'Parole', '✋', 'call'), btn(g, 1, 'Relancer', '⬆️', 'raise', !o.raise), btn(g, 1, 'Pot', '💰', 'pot', !o.raise), btn(g, 2, 'Tapis', '🔥', 'allin', !o.raise && o.call < p.stack))] : []),
    row(...(playing(g) ? [btn(g, 1, 'Mes cartes', '🎴', 'cards')] : []), btn(g, playing(g) ? 2 : 3, `S'asseoir (${fmt(g.cave)})`, '💺', 'sit', !free), btn(g, 2, 'Quitter', '🚪', 'quit'), ...economy.siteButtons(COMMAND_NAME)),
  ];
}
function gameMessage(g) {
  const footer = { text: `Cave ${fmt(g.cave)} ${economy.UNIT} · blindes ${fmt(g.small)}/${fmt(g.big)} ${economy.UNIT}${g.hands ? ` · main ${g.hands}` : ''} · ${Math.round(FEE * 100)} % du pot pour la banque dès le flop` };
  const embed = (color, title, lines, components) => ({ content: '', embeds: [{ color, title, description: lines.filter((l) => l !== null && l !== undefined).join('\n'), footer }], components, allowed_mentions: NO_PING });
  if (g.state === 'done') return embed(0x4f545c, '🃏 Poker · table fermée', [g.hands ? `${economy.plural(g.hands, 'main')} jouée${g.hands > 1 ? 's' : ''}. Chacun est reparti avec son tapis.` : 'Personne n\'a rejoint la table.', '-# `/poker` pour en rouvrir une'], economy.siteRow(COMMAND_NAME));
  const seats = seated(g).map((p) => seatLine(g, p));
  const said = g.lastAction ? `*${g.lastAction}*` : null;
  if (playing(g)) {
    const p = g.state === 'play' ? g.seats[g.turn] : null;
    const o = p && options(g, p);
    return embed(0x1f7a4d, `🃏 Poker · pot ${fmt(potOf(g))} ${economy.UNIT}`, [
      boardText(g.board), ...seats, '', said,
      p ? `<@${p.id}>, à toi : ${o.call ? `${fmt(o.call)} ${economy.UNIT} pour suivre` : 'parole ou mise'} · fin du tour ${until(g.deadline)}` : 'Tout le monde est à tapis, les cartes tombent…',
    ], tableButtons(g));
  }
  const next = g.state === 'pause' ? `Prochaine main ${until(g.deadline)}, on peut encore s'asseoir.` : `Il manque un joueur : assieds-toi avec ${economy.money(g.cave, false)}. Fermeture ${until(g.deadline)}.`;
  if (!g.last) return embed(0x5865f2, '🃏 Poker · la table', ['Texas Hold\'em sans limite, de 2 à 6 joueurs. On repart quand on veut, avec son tapis.', '', ...seats, '', said, next], tableButtons(g));
  const r = g.last;
  const winners = r.rows.filter((x) => x.won);
  return embed(0xfee75c, `🏆 Poker · pot de ${fmt(r.pot)} ${economy.UNIT}`, [
    r.board.length ? boardText(r.board) : null,
    ...r.rows.filter((x) => x.won || x.cards).map((x) => `${x.won ? '🏆' : '💀'} <@${x.id}> **${signed(x.net)}** ${economy.UNIT}${x.cards ? ` · ${cardsText(x.cards)} · ${x.name}` : ' · tout le monde s\'est couché'}`),
    winners.length > 1 ? '-# Pot partagé.' : null, '',
    ...seats, '', said, next,
  ], tableButtons(g));
}
// Cartes d'un joueur, pour lui seul (réponse éphémère) ; null s'il n'est pas dans la main.
function handMessage(id, userId) {
  const g = get(id);
  const p = g && playing(g) && seatOf(g, userId);
  if (!p || !p.cards) return null;
  return { content: `## ${cardsText(p.cards)}\n${p.folded ? 'Cartes jetées.' : `Tu as : **${best([...p.cards, ...g.board]).name}**.`}\n-# Main ${g.hands} · ce message suit tes cartes pendant un quart d'heure, personne d'autre ne le voit.`, embeds: [], components: [] };
}
// Fenêtre de relance (custom_id pk:mod:<id>) : à combien monter sa mise du tour.
function raiseModal(id, userId) {
  const g = get(id);
  const p = g && g.state === 'play' && g.seats[g.turn];
  if (!p || p.id !== userId) return null;
  const { raise } = options(g, p);
  if (!raise) return null;
  return {
    custom_id: `pk:mod:${id}`, title: 'Poker · relancer',
    components: [row({ type: 4, custom_id: 'to', style: 1, required: true, min_length: 1, max_length: 12, label: `Monter ta mise à (${fmt(raise.min)} à ${fmt(raise.max)})`, value: String(raise.min), placeholder: 'un montant, « pot » ou « max »' })],
  };
}
// « 200 », « 2k », « pot » (suivre puis relancer du pot) ou « max ».
function parseRaise(id, text) {
  const g = get(id);
  const p = g && g.state === 'play' ? g.seats[g.turn] : null;
  if (!p) return null;
  const { call, raise } = options(g, p);
  if (!raise) return null;
  if (/^\s*pot\s*$/i.test(String(text))) return Math.max(raise.min, Math.min(raise.max, g.toMatch + potOf(g) + call));
  return economy.parseBet(text, raise.max, raise.max);
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Poker Texas Hold\'em entre membres (2 à 6) : ouvre la table ou assieds-toi à celle en cours',
    dm_permission: false,
    options: [{ type: 4, name: 'cave', description: `Ce que chacun met sur la table (${MIN_CAVE} à ${fmt(MAX_CAVE)}, ${fmt(DEFAULT_CAVE)} par défaut), rendu en partant`, required: false, min_value: MIN_CAVE, max_value: MAX_CAVE }],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MIN_CAVE, MAX_CAVE, DEFAULT_CAVE, SEATS, FEE, FIRST_MS, PAUSE_MS, FOLD_PAUSE_MS, TURN_MS, RUN_MS, WAIT_MS, COOLDOWN_MS, WEB,
  score, compare, best, blindsFor, sit, quit, act, options, sweep, takeLog, get, current, seated, seatOf, playing, inHand, live, potOf, resetForTests,
  gameMessage, handMessage, raiseModal, parseRaise, commandPayload,
};
