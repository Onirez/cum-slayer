'use strict';
// /chaos mise : jeu de défausse maison entre membres (2 à 6), demandé par le créateur le 25 déc. 2026. Une seule table à la fois,
// la même sur Discord et sur le site (site/chaos.js). Le premier qui n'a plus de carte empoche les mises, moins 5 % pour la banque.
//
// Règles : 7 cartes chacun. On pose une carte de la même couleur (rose, or, turquoise, violet) ou du même symbole que celle du
// dessus, ou un joker. Plusieurs chiffres identiques peuvent partir d'un coup. Gel : le suivant passe. Retour : le sens change.
// Gifle (+2) et Bombe (+4, choisit la couleur) se cumulent : on en repose une ou on encaisse tout (pas de Gifle sur une Bombe).
// Joker : choisit la couleur. Troc : échange sa main avec un joueur. Rien à poser : on pioche, et la carte piochée peut partir
// aussitôt. Le bouton « Dernière ! » est toujours là : quand un joueur n'a plus qu'une carte, le premier clic décide (il se protège,
// ou un autre le contre : +2) ; cliquer alors que personne n'a une seule carte à crier bloque le bouton 5 s (proposé par un membre).
//
// Pas de modèle, pas de Discord hors des messages : slash_games.js les applique.
const crypto = require('crypto');
const { newId, WEB } = require('./game_table');
const appEmojis = require('./app_emojis');
const arena = require('./arena');
const config = require('./config');
const economy = require('./economy');
const ranked = require('./ranked');
const replayLog = require('./replay_log');

const COMMAND_NAME = 'chaos';
const BUTTON_RE = /^cx:(hand|join|start|quit|leave|stay|shout|play|all|draw|pass):([a-f0-9]{8})(?::([a-z0-9]{2,6}))?(?::([rjvb]|\d{1,20}))?$/;
const MIN_BET = 10;
const MAX_BET = 10_000;
const DEFAULT_BET = 100;
const SEATS = 6;
const HAND = 7;
const LOBBY_MS = 90_000;
const TURN_MS = 45_000;
const MAX_MISSED = 3; // tours laissés passer de suite : le joueur sort, sa mise reste dans le pot
const MAX_TURNS = 200; // partie sans fin : le moins de cartes gagne
const DONE_KEEP_MS = 10 * 60_000;
const COOLDOWN_MS = 2_000;
const EARLY_LOCK_MS = 5_000; // « Dernière ! » cliqué trop tôt
const LATE_MS = 2_000; // un clic arrivé juste après que l'occasion est passée n'est pas puni

// Les quatre couleurs du jeu. style : celui de leurs boutons Discord, au plus près ; color : la tranche de la table.
// Parti à L'Arène (src/arena.js), le jeu prend ses couleurs : mêmes clés, mêmes règles, autres noms et dessins.
const FAMILIES = arena.split() ? {
  r: { name: 'Braise', fallback: '🟧', style: 4, color: 0xe8591c }, j: { name: 'Acier', fallback: '🟦', style: 2, color: 0x5679a8 },
  v: { name: 'Pourpre', fallback: '🟪', style: 1, color: 0x93276b }, b: { name: 'Jade', fallback: '🟩', style: 3, color: 0x1f9e74 },
} : {
  r: { name: 'Rose', fallback: '🩷', style: 4, color: 0xf0447f }, j: { name: 'Or', fallback: '🟨', style: 2, color: 0xffb81f },
  v: { name: 'Violet', fallback: '🟪', style: 1, color: 0x8450e0 }, b: { name: 'Turquoise', fallback: '🩵', style: 3, color: 0x0fb5ae },
};
const NUMBERS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const SPECIALS = { gel: { name: 'Gel', fallback: '❄️' }, ret: { name: 'Retour', fallback: '🔁' }, gif: { name: 'Gifle', fallback: '✋' } };
const WILDS = { joker: { name: 'Joker', fallback: '🌈', copies: 4 }, bombe: { name: 'Bombe', fallback: '💣', copies: 4 }, troc: { name: 'Troc', fallback: '🔄', copies: 2 } };
const PENALTY = { gif: 2, bombe: 4 };

// Une carte est sa clé : « r5 » (Rose 5), « bgel » (Gel Turquoise), « bombe ».
const familyOf = (card) => (Object.hasOwn(WILDS, card) ? null : card[0]);
const valueOf = (card) => (Object.hasOwn(WILDS, card) ? card : card.slice(1));
const isNumber = (card) => NUMBERS.includes(valueOf(card));
const FACES = [...NUMBERS, ...Object.keys(SPECIALS)];
const CARD_KEYS = [...Object.keys(FAMILIES).flatMap((f) => FACES.map((v) => f + v)), ...Object.keys(WILDS)];
const EMOJI_KEYS = [...CARD_KEYS, 'dos'].map((k) => `ch_${k}`);
const label = (card) => (WILDS[card] ? WILDS[card].name : SPECIALS[valueOf(card)] ? `${SPECIALS[valueOf(card)].name} ${FAMILIES[familyOf(card)].name}` : `${FAMILIES[familyOf(card)].name} ${valueOf(card)}`);
const fallback = (card) => (WILDS[card] ? WILDS[card].fallback : `${FAMILIES[familyOf(card)].fallback}${SPECIALS[valueOf(card)] ? SPECIALS[valueOf(card)].fallback : `${valueOf(card)}️⃣`}`);
const icon = (card) => appEmojis.markup(`ch_${card}`, fallback(card));
const backIcon = () => appEmojis.markup('ch_dos', '🂠');
const backIconButton = () => appEmojis.button('ch_dos', '🃏');
const buttonIcon = (card) => appEmojis.button(`ch_${card}`, WILDS[card] ? WILDS[card].fallback : FAMILIES[familyOf(card)].fallback);

// Pioche et mélange tirés par crypto, comme les autres jeux à mise.
const random = () => crypto.randomInt(1e9) / 1e9;
function newDeck(rand = random) {
  const cards = [];
  for (const f of Object.keys(FAMILIES)) for (const v of FACES) cards.push(f + v, f + v);
  for (const [k, w] of Object.entries(WILDS)) for (let i = 0; i < w.copies; i++) cards.push(k);
  return shuffle(cards, rand);
}
function shuffle(cards, rand = random) {
  for (let i = cards.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [cards[i], cards[j]] = [cards[j], cards[i]]; }
  return cards;
}

// ---------- table ----------
const tables = new Map();
let deckFor = () => newDeck();
function resetForTests(fn = null) { tables.clear(); deckFor = fn || (() => newDeck()); }
const get = (id) => tables.get(id) || null;
const current = () => [...tables.values()].find((g) => g.state !== 'done') || null;
const holdKey = (g, id) => `${g.id}:${id}`;
const seatOf = (g, userId) => g.seats.find((p) => p.id === userId) || null;
const potOf = (g) => g.stake * g.entered.length;
const note = (g, text) => { g.lastAction = text; g.dirty = true; };
// Vue de la table après un coup, pour /replay : ce qui s'est passé, la carte du dessus et les mains.
const snap = (g) => g.frames.push({ s: g.lastAction, c: top(g), h: g.seats.map((p) => [p.id, sorted(p.hand)]) });

// Ouvre la table, ou s'y assoit. stake : null = celle de la table (ou DEFAULT_BET à l'ouverture), 0 = pour le fun.
function join({ channelId, userId, stake = null, now = Date.now() }) {
  const cur = current();
  if (stake !== null && stake !== 0 && (!Number.isInteger(stake) || stake < MIN_BET || stake > MAX_BET)) return { ok: false, reason: 'stake' };
  if (cur && seatOf(cur, userId)) return { ok: false, reason: 'seated', game: cur };
  if (cur && cur.state !== 'wait') return { ok: false, reason: 'started', game: cur };
  if (cur && stake !== null && stake !== cur.stake) return { ok: false, reason: 'other_stake', game: cur };
  if (cur && cur.seats.length >= SEATS) return { ok: false, reason: 'full', game: cur };
  const bet = cur ? cur.stake : stake ?? DEFAULT_BET;
  if (bet && economy.jailedUntil(userId, now)) return { ok: false, reason: 'jail' };
  const g = cur || { id: newId(), channelId, stake: bet, state: 'wait', seats: [], entered: [], deck: [], pile: [], family: null, turn: 0, dir: 1, pending: 0, pendingKind: null, drawn: null, shout: null, turns: 0, deadline: now + LOBBY_MS, lastAction: null, result: null, frames: [], log: [], message: null, dirty: false };
  if (bet) {
    const held = economy.hold(userId, holdKey(g, userId), bet, COMMAND_NAME);
    if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance, need: bet };
  }
  if (!cur) tables.set(g.id, g);
  g.seats.push({ id: userId, web: channelId === WEB, hand: [], missed: 0 });
  g.entered.push(userId);
  note(g, `<@${userId}> ${cur ? 'rejoint la table' : 'ouvre la table'}.`);
  g.log.push(`join user=${userId} stake=${bet}`);
  g.dirty = Boolean(cur);
  if (g.seats.length === SEATS) deal(g, now);
  return { ok: true, game: g, created: !cur };
}
function start(id, userId, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'wait') return { ok: false, reason: 'gone' };
  if (g.seats[0].id !== userId) return { ok: false, reason: 'not_host' };
  if (g.seats.length < 2) return { ok: false, reason: 'alone' };
  deal(g, now);
  return { ok: true, game: g };
}
function deal(g, now) {
  g.deck = deckFor();
  for (const p of g.seats) p.hand = g.deck.splice(-HAND);
  // La première carte est un chiffre : personne ne subit une carte que personne n'a posée.
  const at = g.deck.findLastIndex(isNumber);
  const [first] = g.deck.splice(at, 1);
  g.pile = [first]; g.family = familyOf(first);
  g.moves = {}; // coups joués par chacun (pas ceux du délai passé) : il faut avoir joué pour toucher la récompense
  g.seq = 0; g.dropped = [{ n: 0, c: first, by: null }]; // les dernières cartes posées, et par qui (la table du site)
  g.state = 'play'; g.turn = 0; g.deadline = now + TURN_MS;
  note(g, `La partie commence sur ${label(first)}.`);
  g.log.push(`start players=${g.seats.length} stake=${g.stake}`);
  snap(g);
}

const HEAP = 14; // cartes du tas montrées sur la table du site
const top = (g) => g.pile[g.pile.length - 1];
function playable(g, card) {
  if (g.pending) return card === 'bombe' || (valueOf(card) === 'gif' && g.pendingKind === 'gif');
  return familyOf(card) === null || familyOf(card) === g.family || valueOf(card) === valueOf(top(g));
}
// Cartes que ce joueur peut poser maintenant (sans doublon) ; [] hors de son tour.
function choices(g, userId) {
  if (g.state !== 'play' || g.seats[g.turn].id !== userId) return [];
  const hand = g.seats[g.turn].hand;
  return [...new Set(g.drawn === null ? hand : [g.drawn])].filter((c) => playable(g, c));
}
const nextSeat = (g, from, steps = 1) => (((from + g.dir * steps) % g.seats.length) + g.seats.length) % g.seats.length;
function advance(g, now, steps = 1) {
  g.turn = nextSeat(g, g.turn, steps);
  g.drawn = null; g.turns += 1; g.deadline = now + TURN_MS; g.dirty = true;
  if (g.turns >= MAX_TURNS) {
    const least = Math.min(...g.seats.map((p) => p.hand.length));
    const first = g.seats.filter((p) => p.hand.length === least);
    finish(g, first.length === 1 ? first[0].id : null, 'turns', now);
  }
}
// Pioche n cartes ; la défausse (sauf le dessus) redevient la pioche quand elle est vide.
function take(g, p, n) {
  let got = 0;
  for (; got < n; got++) {
    if (!g.deck.length && g.pile.length > 1) g.deck = shuffle(g.pile.splice(0, g.pile.length - 1));
    if (!g.deck.length) break;
    p.hand.push(g.deck.pop());
  }
  return got;
}
function turnOf(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'play') return { ok: false, reason: 'gone' };
  const p = seatOf(g, userId);
  if (!p) return { ok: false, reason: 'not_player' };
  if (g.seats[g.turn] !== p) return { ok: false, reason: 'not_turn' };
  return { ok: true, g, p };
}

// L'occasion de crier passe ; on note quand, pour les clics encore en route.
function endShout(g, now) { if (g.shout) g.shoutEnded = now; g.shout = null; }

// Poser une carte. pick : famille choisie (joker, bombe) ou id du joueur visé (troc) ; all : tous les chiffres identiques d'un coup.
function play(id, userId, card, { pick = null, all = false } = {}, now = Date.now()) {
  const t = turnOf(id, userId);
  if (!t.ok) return t;
  const { g, p } = t;
  if (!p.hand.includes(card) || !playable(g, card) || (g.drawn !== null && card !== g.drawn)) return { ok: false, reason: 'card', game: g };
  if ((card === 'joker' || card === 'bombe') && !Object.hasOwn(FAMILIES, pick || '')) return { ok: false, reason: 'family', game: g };
  const foe = card === 'troc' && p.hand.length > 1 ? g.seats.find((q) => q.id === pick && q !== p) : null;
  if (card === 'troc' && p.hand.length > 1 && !foe) return { ok: false, reason: 'target', game: g };
  endShout(g, now); p.missed = 0; g.moves[p.id] = (g.moves[p.id] || 0) + 1;
  p.hand.splice(p.hand.indexOf(card), 1);
  const same = all && isNumber(card) ? p.hand.filter((c) => valueOf(c) === valueOf(card)) : [];
  p.hand = p.hand.filter((c) => !same.includes(c));
  g.pile.push(...same, card); // la carte cliquée reste au-dessus : sa famille compte
  g.dropped = [...(g.dropped || []), ...[...same, card].map((c) => ({ n: (g.seq = (g.seq || 0) + 1), c, by: p.id }))].slice(-HEAP);
  g.family = familyOf(card) || (card === 'troc' ? g.family : pick);
  if (PENALTY[valueOf(card)]) { g.pending += PENALTY[valueOf(card)]; g.pendingKind = valueOf(card); }
  const chosen = card === 'joker' || card === 'bombe' ? `, famille ${FAMILIES[pick].name}` : foe ? ` avec <@${foe.id}>` : '';
  note(g, `<@${p.id}> pose ${same.length ? `${same.length + 1} × ${valueOf(card)}` : label(card)}${chosen}${g.pending && PENALTY[valueOf(card)] ? ` : +${g.pending} en attente` : ''}.`);
  g.log.push(`play user=${p.id} card=${card}${same.length ? ` x${same.length + 1}` : ''}`);
  if (!p.hand.length) { finish(g, p.id, 'empty', now); return { ok: true, game: g }; }
  if (foe) [p.hand, foe.hand] = [foe.hand, p.hand];
  const one = [p, foe].find((q) => q && q.hand.length === 1);
  if (one) g.shout = { id: one.id };
  if (valueOf(card) === 'ret') g.dir = -g.dir;
  const skip = valueOf(card) === 'gel' || (valueOf(card) === 'ret' && g.seats.length === 2);
  advance(g, now, skip ? 2 : 1);
  if (g.state === 'play') snap(g);
  return { ok: true, game: g };
}
function draw(id, userId, now = Date.now()) {
  const t = turnOf(id, userId);
  if (!t.ok) return t;
  const { g, p } = t;
  if (g.drawn !== null) return { ok: false, reason: 'drawn', game: g };
  endShout(g, now); p.missed = 0; g.moves[p.id] = (g.moves[p.id] || 0) + 1;
  if (g.pending) {
    const got = take(g, p, g.pending);
    note(g, `<@${p.id}> encaisse **+${got}** et passe son tour.`);
    g.pending = 0; g.pendingKind = null;
    advance(g, now);
  } else {
    const got = take(g, p, 1);
    const card = p.hand[p.hand.length - 1];
    note(g, `<@${p.id}> pioche.`);
    if (got && playable(g, card)) g.drawn = card; else advance(g, now);
  }
  if (g.state === 'play') snap(g);
  return { ok: true, game: g };
}
// Garder la carte piochée et laisser la main.
function pass(id, userId, now = Date.now()) {
  const t = turnOf(id, userId);
  if (!t.ok) return t;
  if (t.g.drawn === null) return { ok: false, reason: 'cant', game: t.g };
  t.p.missed = 0;
  advance(t.g, now);
  return { ok: true, game: t.g };
}
// Bouton « Dernière ! » : le joueur à une carte se protège, un autre joueur le contre (+2). Trop tôt : bloqué quelques secondes.
function shout(id, userId, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'play') return { ok: false, reason: 'gone' };
  if (!seatOf(g, userId)) return { ok: false, reason: 'not_player' };
  g.locked ||= {};
  if (now < (g.locked[userId] || 0)) return { ok: false, reason: 'locked', until: g.locked[userId] };
  if (!g.shout) {
    if (now - (g.shoutEnded || 0) < LATE_MS) return { ok: false, reason: 'late' };
    g.locked[userId] = now + EARLY_LOCK_MS;
    g.log.push(`shout early user=${userId}`);
    return { ok: false, reason: 'early', until: g.locked[userId] };
  }
  const one = seatOf(g, g.shout.id);
  endShout(g, now);
  if (one.id === userId) note(g, `<@${userId}> : « **Dernière !** »`);
  else { take(g, one, 2); note(g, `<@${userId}> contre <@${one.id}> : **+2**.`); }
  g.log.push(`shout user=${userId} target=${one.id}`);
  snap(g);
  return { ok: true, game: g };
}
function quit(id, userId, now = Date.now()) {
  const g = get(id);
  const p = g && g.state !== 'done' && seatOf(g, userId);
  if (!p) return { ok: false, reason: 'not_player' };
  const at = g.seats.indexOf(p);
  const playing = g.state === 'play';
  const theirs = playing && g.turn === at;
  if (!playing) { // avant la donne : la mise est rendue
    if (g.stake) economy.refund(holdKey(g, p.id));
    g.entered = g.entered.filter((x) => x !== p.id);
  } else g.pile.unshift(...p.hand); // sa mise reste dans le pot, ses cartes sous la défausse
  g.seats.splice(at, 1);
  note(g, `<@${userId}> quitte la table.`);
  g.log.push(`quit user=${userId}`);
  if (!g.seats.length) { g.state = 'done'; g.endedAt = now; return { ok: true, game: g }; }
  if (!playing) return { ok: true, game: g };
  if (g.shout?.id === userId) g.shout = null;
  if (g.seats.length === 1) { finish(g, g.seats[0].id, 'alone', now); return { ok: true, game: g }; }
  snap(g);
  if (at < g.turn) g.turn -= 1;
  if (theirs) { g.turn = g.dir > 0 ? at % g.seats.length : (at - 1 + g.seats.length) % g.seats.length; g.drawn = null; g.pending = 0; g.pendingKind = null; g.deadline = now + TURN_MS; }
  return { ok: true, game: g };
}
// Fin : winnerId empoche le pot ; null (égalité au dernier tour) : chacun reprend sa mise.
function finish(g, winnerId, why, now) {
  const keys = g.entered.map((id) => holdKey(g, id));
  let paid = null;
  if (g.stake) {
    if (winnerId) paid = economy.payPot(winnerId, keys, now, COMMAND_NAME); else for (const k of keys) economy.refund(k);
    if (winnerId) for (const id of g.entered) economy.recordCasino(id, COMMAND_NAME, g.stake, id === winnerId ? paid.paid : 0);
  }
  g.result = { winner: winnerId, why, pot: paid ? paid.paid : 0, fee: paid ? paid.fee : 0, left: g.seats.map((p) => ({ id: p.id, cards: p.hand.length })).sort((a, b) => a.cards - b.cards) };
  g.state = 'done'; g.endedAt = now; g.shout = null; g.dirty = true;
  snap(g);
  // Récompense de la banque comme aux duels, mise ou pas (demandée par le créateur le 28 déc. 2026) : au moins deux joueurs ayant joué
  // deux coups, puis le gagnant et ceux encore à table qui ont joué.
  const moves = (id) => g.moves[id] || 0;
  g.result.reward = g.entered.filter((id) => moves(id) >= 2).length < 2 ? { short: true }
    : ranked.table(COMMAND_NAME, g.entered, g.seats.map((p) => p.id).filter((id) => id === winnerId || moves(id)), winnerId, { now });
  g.result.no = replayLog.add({ g: COMMAND_NAME, players: g.entered, stake: g.stake, winner: winnerId, pot: g.result.pot, frames: g.frames });
  g.log.push(`end winner=${winnerId || 'tie'} why=${why} pot=${g.result.pot} turns=${g.turns}`);
}

// Minuterie : table qui démarre ou se ferme, tour passé. Renvoie les tables à réafficher.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...tables.values()]) {
    if (g.state === 'done') { if (now - g.endedAt > DONE_KEEP_MS) tables.delete(g.id); else if (g.dirty && (g.message || g.log.length)) out.push(g); continue; }
    if (now >= g.deadline) {
      if (g.state === 'wait') {
        if (g.seats.length >= 2) deal(g, now);
        else { for (const p of [...g.seats]) quit(g.id, p.id, now); note(g, 'Personne d\'autre : table fermée, mise rendue.'); }
      } else {
        const p = g.seats[g.turn];
        const missed = p.missed + 1;
        const moves = g.moves[p.id] || 0;
        if (g.drawn !== null) pass(g.id, p.id, now); else draw(g.id, p.id, now);
        if (g.state === 'play' && g.drawn !== null) pass(g.id, p.id, now);
        p.missed = missed;
        g.moves[p.id] = moves;
        if (g.state === 'play' && missed >= MAX_MISSED) { quit(g.id, p.id, now); if (g.state === 'play') note(g, `<@${p.id}> ne répond plus et sort de la partie.`); }
      }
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
const row = (...components) => ({ type: 1, components });
const btn = (g, style, text, emoji, action, rest = '', disabled = false) => ({ type: 2, style, label: text, ...(emoji ? { emoji: typeof emoji === 'string' ? { name: emoji } : emoji } : {}), custom_id: `cx:${action}:${g.id}${rest}`, disabled });
const noReward = (r) => (!r ? null : r.short ? '-# Partie trop courte : pas de récompense.' : !r.paid ? `-# ${ranked.PAIR_PER_DAY} parties récompensées aujourd'hui entre vous : pas de récompense pour celle-ci.` : null);
// Fin de partie : en gros, tout ce que le gagnant touche (pot et récompense), puis le détail (demandé par le créateur le 30 déc.
// 2026 : un pot dans une phrase et « +79 » de récompense en dessous se lisaient comme son seul gain).
function endLines(g) {
  const r = g.result;
  const rewards = r.reward?.rewards || {};
  const bonus = r.winner ? rewards[r.winner] || 0 : 0;
  const others = Object.entries(rewards).filter(([id]) => id !== r.winner).map(([id, n]) => `<@${id}> **+${fmt(n)}** ${economy.UNIT} de récompense`);
  const how = { empty: 'A vidé sa main.', alone: 'Reste seul à la table.', turns: 'Le moins de cartes au bout de 200 tours.' }[r.why];
  const rest = [...r.left.filter((x) => x.id !== r.winner).map((x) => `<@${x.id}> · ${economy.plural(x.cards, 'carte')}`), ...others, noReward(r.reward)].filter(Boolean);
  return [
    r.winner ? `## 🏆 <@${r.winner}> gagne` : null,
    r.winner && r.pot + bonus ? economy.netLine(r.pot + bonus) : null,
    r.pot && bonus ? `-# Pot ${fmt(r.pot)} ${economy.UNIT} + récompense ${fmt(bonus)} ${economy.UNIT}` : null,
    r.winner ? how : `Égalité au bout de 200 tours${g.stake ? ' : mises rendues' : ''}.`,
    g.lastAction ? `-# ${g.lastAction}` : null,
    ...(rest.length ? ['', ...rest] : []), '',
    r.fee ? `-# Banque : ${fmt(r.fee)} ${economy.UNIT}, ${Math.round(economy.DUEL_FEE * 100)} % des mises` : null,
    `-# \`/chaos\` pour rejouer${r.no ? ` · \`/replay ${r.no}\`` : ''}`,
  ];
}
const stakeText = (g) => (g.stake ? `Mise **${fmt(g.stake)}** ${economy.UNIT} chacun` : 'Partie pour le fun');

// La carte en grand dans le message, servie par le site (Discord n'affiche pas le SVG).
const picture = (card) => (config.siteOn() ? { url: `${config.siteBaseUrl()}/static/chaos/${card}.png` } : null);
const COLORS = Object.values(FAMILIES).map((f) => f.fallback).join('');

function gameMessage(g) {
  const footer = { text: `${g.stake ? `Le gagnant empoche les mises, moins ${Math.round(economy.DUEL_FEE * 100)} % pour la banque` : 'Sans mise'} · 2 à ${SEATS} joueurs` };
  const embed = (color, title, lines, components, card = null) => ({ content: '', embeds: [{ color, title, description: lines.filter((l) => l !== null).join('\n'), footer, ...(card && picture(card) ? { thumbnail: picture(card) } : {}) }], components, allowed_mentions: NO_PING });
  const said = g.lastAction ? `-# ${g.lastAction}` : null;
  if (g.state === 'wait') {
    return embed(0x8b5cf6, '🃏 Chaos', [
      `${COLORS}  ${stakeText(g)}`, 'Videz votre main avant les autres.', '',
      ...g.seats.map((p) => `🪑 <@${p.id}>${p.web ? ' 🌐' : ''}`),
      ...Array.from({ length: SEATS - g.seats.length }, () => '▫️ *place libre*'), '',
      g.seats.length < 2 ? `⏳ Il manque un joueur · fermeture ${until(g.deadline)}` : `⏳ Départ ${until(g.deadline)}, ou dès que <@${g.seats[0].id}> lance`,
    ], [row(btn(g, 3, g.stake ? `Rejoindre (${fmt(g.stake)})` : 'Rejoindre', '💺', 'join'), btn(g, 1, 'Lancer', '▶️', 'start', '', g.seats.length < 2), btn(g, 2, 'Quitter', '🚪', 'quit'), ...economy.siteButtons(COMMAND_NAME))], 'dos');
  }
  if (g.state === 'done') {
    const r = g.result;
    if (!r) return embed(0x4f545c, '🃏 Chaos · table fermée', [said, '-# `/chaos` pour en rouvrir une'], economy.siteRow(COMMAND_NAME));
    // Terminée : sans la ligne de règles en bas, qui n'apprend plus rien.
    const end = embed(0xfee75c, r.winner ? '🏆 Chaos · partie finie' : '🤝 Chaos · égalité', endLines(g), economy.siteRow(COMMAND_NAME), g.pile.length ? top(g) : null);
    delete end.embeds[0].footer;
    return end;
  }
  const p = g.seats[g.turn];
  const color = FAMILIES[g.family];
  const next = g.seats[nextSeat(g, g.turn)];
  const order = g.seats.map((q) => `${q === p ? '▶️ **' : '▫️ '}<@${q.id}>${q === p ? '**' : ''}${q.web ? ' 🌐' : ''} · ${backIcon()} ${q.hand.length}${q.hand.length === 1 ? ' ☝️' : ''}${q === next && g.seats.length > 2 ? ' · *ensuite*' : ''}`);
  return embed(color.color, `🃏 Chaos${g.stake ? ` · pot ${fmt(potOf(g))} ${economy.UNIT}` : ''}`, [
    picture(top(g)) ? null : `## ${icon(top(g))}`,
    `### ${color.fallback} ${color.name}`,
    `${label(top(g))} sur la table · sens ${g.dir > 0 ? '⬇️' : '⬆️'}`,
    g.pending ? `⚠️ **+${g.pending} cartes** à encaisser ou à renvoyer` : null, '',
    ...order, '',
    `⏳ <@${p.id}>, à toi · fin du tour ${until(g.deadline)}`,
    g.shout ? `⚡ <@${g.shout.id}> n'a plus qu'une carte : premier clic sur **Dernière !**` : null,
    said,
  ], [row(btn(g, 3, 'Mes cartes', '🎴', 'hand'), btn(g, 4, 'Dernière !', '⚡', 'shout'), btn(g, 2, 'Abandonner', '🏳️', 'quit'), ...economy.siteButtons(COMMAND_NAME))], top(g));
}

const sorted = (hand) => [...hand].sort((a, b) => CARD_KEYS.indexOf(a) - CARD_KEYS.indexOf(b));
const SHORT = { gel: 'Gel', ret: 'Retour', gif: '+2', joker: 'Joker', bombe: '+4', troc: 'Troc' };
// Le bouton d'une carte est de sa couleur (gris pour l'or et les jokers, l'image de la carte les distingue).
const styleOf = (card) => (familyOf(card) ? FAMILIES[familyOf(card)].style : 2);
// Confirmation privée avant d'abandonner : la mise reste au pot.
function quitMessage(g) {
  return { content: `**Abandonner la partie ?**${g.stake ? ` Ta mise de ${fmt(g.stake)} ${economy.UNIT} reste au pot.` : ''}`, embeds: [], components: [row(btn(g, 4, 'Oui, abandonner', '🏳️', 'leave'), btn(g, 2, 'Continuer à jouer', '↩️', 'stay'))] };
}

// Main d'un joueur, pour lui seul (réponse éphémère) : ses cartes, et à son tour un bouton par carte jouable.
// ask : { card } une fois un joker, une bombe ou un troc cliqué, pour choisir la couleur ou le joueur (nameOf donne son nom).
function handMessage(id, userId, { ask = null, nameOf = () => null } = {}) {
  const g = get(id);
  const p = g && g.state === 'play' && seatOf(g, userId);
  if (!p) return null;
  const mine = g.seats[g.turn] === p;
  const cards = sorted(p.hand).map(icon).join(' ');
  const color = FAMILIES[g.family];
  const head = `${cards.length > 1700 ? sorted(p.hand).map(label).join(', ') : `## ${cards}`}\nSur la table : ${icon(top(g))} **${label(top(g))}** · couleur ${color.fallback} **${color.name}**${g.pending ? ` · ⚠️ **+${g.pending}**` : ''}`;
  const reply = (text, components) => ({ content: `${head}\n${text}`, embeds: [], components });
  const cry = [btn(g, 4, 'Dernière !', '⚡', 'shout')];
  if (!mine) return reply(`⏳ Au tour de <@${g.seats[g.turn].id}>. Ce message se met à jour tout seul.`, [row(...cry)]);
  const can = choices(g, userId);
  if (ask && can.includes(ask)) {
    const list = ask === 'troc'
      ? g.seats.filter((q) => q !== p).map((q) => btn(g, 1, `${(nameOf(q.id) || 'Joueur').slice(0, 30)} · ${economy.plural(q.hand.length, 'carte')}`, '🔄', 'play', `:${ask}:${q.id}`))
      : Object.entries(FAMILIES).map(([f, x]) => btn(g, x.style, `${x.name} (${p.hand.filter((c) => familyOf(c) === f).length})`, x.fallback, 'play', `:${ask}:${f}`));
    return reply(ask === 'troc' ? '**Troc** : avec qui échanges-tu ta main ?' : `**${label(ask)}** : quelle couleur ? (entre parenthèses, tes cartes)`, [row(...list), row(btn(g, 2, 'Retour à mes cartes', '↩️', 'hand'))]);
  }
  const plays = sorted(can).flatMap((c) => {
    const count = isNumber(c) ? p.hand.filter((x) => valueOf(x) === valueOf(c)).length : 1;
    const short = SHORT[valueOf(c)] || valueOf(c);
    return [btn(g, styleOf(c), short, buttonIcon(c), 'play', `:${c}`), ...(count > 1 && g.drawn === null ? [btn(g, styleOf(c), `${short} · les ${count}`, buttonIcon(c), 'all', `:${c}`)] : [])];
  }).slice(0, 20);
  const extra = g.drawn !== null ? btn(g, 2, 'Garder et passer', '⏭️', 'pass') : btn(g, g.pending ? 4 : 2, g.pending ? `Encaisser +${g.pending}` : 'Piocher', backIconButton(), 'draw');
  const rows = [];
  for (let i = 0; i < plays.length; i += 5) rows.push(row(...plays.slice(i, i + 5)));
  return reply(`**À toi** · fin du tour ${until(g.deadline)}${g.drawn !== null ? ` · tu as pioché **${label(g.drawn)}**` : plays.length ? '' : ' · rien à poser'}`, [...rows, row(extra, ...cry)]);
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Chaos, le jeu de cartes du Royaume (2 à 6) : ouvre la table ou rejoins-la',
    dm_permission: false,
    options: [{ type: 4, name: 'mise', description: `Mise de chacun en ${economy.UNIT} (${MIN_BET} à ${fmt(MAX_BET)}, ${DEFAULT_BET} par défaut, 0 pour le fun)`, required: false, min_value: 0, max_value: MAX_BET }],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MIN_BET, MAX_BET, DEFAULT_BET, SEATS, HAND, LOBBY_MS, TURN_MS, MAX_TURNS, COOLDOWN_MS, WEB,
  FAMILIES, icon, CARD_KEYS, EMOJI_KEYS, familyOf, valueOf, isNumber, label, newDeck,
  join, start, play, draw, pass, shout, quit, sweep, takeLog, get, current, seatOf, choices, potOf, resetForTests,
  gameMessage, handMessage, quitMessage, commandPayload,
};
