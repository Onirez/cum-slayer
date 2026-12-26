'use strict';
// Poker : force des mains, blindes et tour de parole, relances, pots séparés, commission, tapis rendus, départs, délais, secret des
// cartes ; puis des milliers de mains au hasard pour vérifier qu'aucun ROY ne se crée ni ne se perd.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poker-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const poker = require('../src/poker');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const [A, B, C] = ['1', '2', '3'].map((n) => n.repeat(18));
const NOW = Date.parse('2026-12-24T12:00:00Z');
const cards = (text) => text.split(' ').map((t) => ({ r: t.slice(0, -1), s: { p: '♠', c: '♥', k: '♦', t: '♣' }[t.slice(-1)] }));
const name = (text) => poker.best(cards(text)).name;
const beats = (x, y) => poker.compare(poker.best(cards(x)).score, poker.best(cards(y)).score);
const T = (m) => JSON.stringify(m).replace(/[\u202f\u00a0]/g, ' ');

// ---------- force des mains ----------
ok(name('Ap Kp Qp Jp 10p 2c 3k') === 'Quinte flush royale' && name('5p 4p 3p 2p Ap Kc Kk') === 'Quinte flush au 5' && name('9p 9c 9k 9t Ap Kc Kk') === 'Carré de 9', 'mains : quintes flush et carré');
ok(name('Ap Ac Ak Kt Kp 2c 3k') === 'Full, as par les rois' && name('Ap 9p 7p 4p 2p Ac Ak') === 'Couleur, as en tête' && name('Ap 2c 3k 4t 5p Kc Kk') === 'Suite au 5', 'mains : full, couleur, petite suite');
ok(name('Ap Kc Qk Jt 10p 2c 2k') === 'Suite à l\'as' && name('Qp Jc 10k 9t 8p 2c 2k') === 'Suite à la dame' && name('Ap Ac Ak 9t 7p 4c 2k') === 'Brelan d\'as', 'mains : suites et brelan');
ok(name('Kp Kc 4k 4t 3p 3c Ak') === 'Double paire, rois et 4' && name('Ap Ac') === 'Paire d\'as' && name('Ap Kc') === 'Hauteur as' && name('Qp Qc 7k 5t 2p') === 'Paire de dames', 'mains : paires, et avec deux cartes');
ok(beats('Ap Kp Qp Jp 10p', '9p 9c 9k 9t Ap') > 0 && beats('2p 2c 2k 3t 3p', 'Ap Kp 9p 4p 2p') > 0 && beats('Ap 2c 3k 4t 5p', '2p 3c 4k 5t 6p') < 0 && beats('Ap 9p 7p 4p 2p', 'Ap Kc Qk Jt 10p') > 0, 'mains : ordre des catégories');
ok(beats('Kp Kc Ak 7t 5p', 'Kk Kt Qp Jc 9k') > 0 && beats('Ap Ac Kk Qt Jp 3c 2k', 'Ak At Kp Qc Jk 5t 4p') === 0 && beats('Ap Ac Ak Kp Kt', 'Kp Kt Kc Ap Ac') > 0, 'mains : départages, et égalité sur les cinq meilleures');

// ---------- outillage ----------
let clock = NOW;
let g = null;
// order : cartes dans l'ordre où elles sortent (deux par joueur dans l'ordre des sièges, puis les cinq communes).
const stack = (text) => () => [...cards(text)].reverse();
function table(deck, { cave = 1000, users = [A, B], bank = 5000, money = {} } = {}) {
  fs.rmSync(process.env.ECONOMY_FILE, { force: true });
  poker.resetForTests(deck);
  cash = eco.useLocal({ bank, players: Object.fromEntries(users.map((u) => [u, money[u] ?? cave])) });
  clock = NOW;
  for (const u of users) { const r = poker.sit({ channelId: '5', userId: u, cave: u === users[0] ? cave : null, now: clock }); if (!r.ok) throw new Error(r.reason); g = r.game; }
  return g;
}
const next = () => { clock = Math.max(clock, g.deadline); poker.sweep(clock); return g; };
const stackOf = (u) => (poker.seatOf(g, u) || { stack: null }).stack;
const turn = () => (g.state === 'play' ? g.seats[g.turn].id : null);
const act = (u, action, to) => poker.act(g.id, u, action, to, clock);

// ---------- s'asseoir ----------
fs.rmSync(process.env.ECONOMY_FILE, { force: true });
poker.resetForTests();
ok(poker.sit({ channelId: '5', userId: A, cave: 50 }).reason === 'cave' && poker.sit({ channelId: '5', userId: A, cave: 20_000 }).reason === 'cave' && poker.sit({ channelId: '5', userId: A, cave: 5000 }).reason === 'funds' && poker.current() === null, 'cave refusée hors limites ou sans assez de ROY');
eco.jail(A, Date.now() + 1e6);
ok(poker.sit({ channelId: '5', userId: A }).reason === 'jail', 'refusé en prison');
table(stack('Ap Ac Kp Kc 2p 7c 9k Jt 3p'));
ok(g.cave === 1000 && g.small === 10 && g.big === 20 && eco.balance(A) === 0 && g.state === 'pause' && g.deadline === NOW + poker.FIRST_MS, 'deux joueurs : caves débitées, première main bientôt');
ok(poker.sit({ channelId: '5', userId: A }).reason === 'seated' && poker.sit({ channelId: '5', userId: C, cave: 500 }).reason === 'other_cave', 'déjà assis, ou une autre cave que celle de la table');

// ---------- bouton Pot ----------
next();
ok(act(A, 'pot').ok && g.toMatch === 60 && poker.BUTTON_RE.test(`pk:pot:${g.id}`), 'pot : la petite blinde relance à la taille du pot (20 + pot de 30 + 10 à suivre)');
table(stack('Ap Ac Kp Kc 2p 7c 9k Jt 3p'));

// ---------- tête-à-tête ----------
next();
ok(g.state === 'play' && g.button === 0 && g.smallSeat === 0 && turn() === A && stackOf(A) === 990 && stackOf(B) === 980 && poker.potOf(g) === 30, 'tête-à-tête : le bouton paie la petite blinde et parle en premier');
ok(act(B, 'call').reason === 'not_turn' && act(C, 'call').reason === 'not_player' && act(A, 'raise', 30).reason === 'raise' && act(A, 'raise', 5000).reason === 'raise', 'refus : pas son tour, relance trop petite ou trop grosse');
act(A, 'raise', 60);
ok(turn() === B && poker.options(g, g.seats[1]).call === 40 && poker.options(g, g.seats[1]).raise.min === 100, 'relance à 60 : 40 à suivre, relance suivante d\'au moins autant');
act(B, 'call');
ok(g.board.length === 3 && turn() === B && poker.potOf(g) === 120, 'flop : celui qui n\'a pas le bouton parle en premier');
act(B, 'call'); ok(turn() === A && g.board.length === 3, 'parole, au suivant');
act(A, 'call'); ok(g.board.length === 4, 'parole partout : la carte suivante tombe');
act(B, 'call'); act(A, 'raise', 100); act(B, 'call'); ok(g.board.length === 5 && poker.potOf(g) === 320, 'mise suivie au tournant');
const secret = T(poker.gameMessage(g));
ok(!/A♠|K♠|A♥|K♥/.test(secret) && /2♠/.test(secret), 'le message du salon ne montre que les cartes communes');
ok(/A♠/.test(poker.handMessage(g.id, A).content) && !/K♠/.test(poker.handMessage(g.id, A).content) && /Paire d'as/.test(poker.handMessage(g.id, A).content) && poker.handMessage(g.id, C) === null, 'chacun ne voit que ses cartes, un spectateur rien');
act(B, 'call'); act(A, 'call');
ok(g.state === 'pause' && g.last.showdown && g.last.pot === 320 && g.last.fee === 16 && stackOf(A) === 1144 && stackOf(B) === 840 && eco.bank() === 5016, 'abattage : les as gagnent, 5 % du pot à la banque');
ok(eco.load().pending[`${g.id}:${A}`].amount === 1144 && eco.load().pending[`${g.id}:${B}`].amount === 840, 'tapis bloqués à jour après la main');
ok(eco.casinoOf(A).poker.net === 144 && eco.casinoOf(B).poker.net === -160 && /Paire d'as/.test(T(poker.gameMessage(g))), 'bilan de la main noté, main gagnante affichée');
next();
ok(g.button === 1 && turn() === B, 'main suivante : le bouton tourne');
act(B, 'fold');
ok(g.state === 'pause' && !g.last.showdown && g.last.fee === 0 && stackOf(A) === 1154 && !/A♠/.test(T(poker.gameMessage(g))), 'couché avant le flop : pas de commission, cartes jamais montrées');
poker.quit(g.id, A, clock);
ok(eco.balance(A) === 1154 && g.state === 'wait' && !eco.load().pending[`${g.id}:${A}`], 'on repart avec son tapis');
clock = g.deadline; poker.sweep(clock);
ok(g.state === 'done' && eco.balance(B) === 830 && Object.keys(eco.load().pending).length === 0 && poker.current() === null, 'seul trop longtemps : table fermée, tapis rendu');

// ---------- à trois : blindes, pots séparés ----------
// A (court) les as, B les rois, C les dames : A gagne le pot principal, B le pot à part.
table(stack('Ap Ac Kp Kc Qp Qc 2p 7c 9k Jt 3p'), { users: [A, B, C], money: { A: 1000, B: 1000, C: 1000 } });
g.seats[0].stack = 200; g.seats[1].stack = 500; // tapis inégaux
next();
ok(g.button === 0 && g.smallSeat === 1 && g.bigSeat === 2 && turn() === A, 'à trois : petite blinde, grosse blinde, puis le bouton parle');
act(A, 'allin'); act(B, 'allin'); act(C, 'call');
ok(g.state === 'run' && g.board.length === 0 && /A♠/.test(T(poker.gameMessage(g))) && /Q♠/.test(T(poker.gameMessage(g))), 'tout le monde à tapis : cartes retournées, les communes tombent une à une');
next(); ok(g.board.length === 3, 'le flop'); next(); next();
const rows = Object.fromEntries(g.last.rows.map((r) => [r.id, r]));
ok(g.last.pot === 1200 && rows[A].won === 570 && rows[B].won === 570 && rows[C].won === 0 && g.last.fee === 60 && stackOf(C) === 500, 'pots séparés : principal au plus fort, le reste au suivant');

// Tapis plus petit qu'une relance : on suit ou on se couche, sans pouvoir relancer.
table(null, { users: [A, B, C] });
g.seats[2].stack = 130;
next();
act(A, 'raise', 100); act(B, 'call'); act(C, 'allin');
ok(g.toMatch === 130 && turn() === A && poker.options(g, g.seats[0]).raise === null && poker.options(g, g.seats[0]).call === 30 && act(A, 'raise', 300).reason === 'no_raise', 'tapis trop petit : ne rouvre pas les relances');
act(A, 'call'); act(B, 'call');
ok(g.state === 'play' && g.board.length === 3 && poker.potOf(g) === 390, 'suivi : le flop tombe');

// Égalité : pot partagé, reste au premier après le bouton.
table(stack('Ap Kc Ac Kp 2p 7c 9k Jt 3t'), { cave: 100 });
g.button = 1; next();
act(A, 'raise', 7); act(B, 'call');
for (let i = 0; i < 3; i++) { act(turn(), 'call'); act(turn(), 'call'); }
ok(g.last.rows.every((r) => r.won === 7) && g.last.fee === 0 && /Pot partagé/.test(T(poker.gameMessage(g))), 'égalité : pot partagé');

// ---------- départs et délais ----------
table(null, { users: [A, B, C] });
next();
poker.quit(g.id, C, clock);
ok(poker.seatOf(g, C).folded && turn() === A && poker.inHand(g).length === 3, 'partir hors de son tour : couché, la parole ne change pas');
act(A, 'raise', 60); act(B, 'fold');
ok(eco.balance(C) === 980 && !poker.seatOf(g, C) && stackOf(A) === 1030, 'il se lève à la fin de la main, sa blinde reste dans le pot');
next();
const late = turn();
next();
ok(g.last && g.last.rows.find((r) => r.id === late).folded && poker.seatOf(g, late), 'tour passé : couché d\'office');
let guard = 0;
while (poker.seatOf(g, late) && g.state !== 'done' && guard++ < 20) { if (turn() && turn() !== late) act(turn(), 'call'); else next(); }
ok(!poker.seatOf(g, late) && guard < 20, 'deux tours passés de suite : il quitte la table');

// Partir quand le dernier adversaire est à tapis pour moins : chacun récupère ce qui dépasse.
table(null, { users: [A, B, C] });
g.seats[2].stack = 50;
next();
act(A, 'raise', 100); act(B, 'call'); act(C, 'allin');
ok(g.board.length === 3 && turn() === B, 'un tapis court, deux joueurs qui continuent');
poker.quit(g.id, A, clock); poker.quit(g.id, B, clock);
ok(eco.balance(A) === 950 && eco.balance(B) === 950 && stackOf(C) === 143, 'partis tous les deux : ce que le tapis ne couvrait pas leur est rendu');

// Recaver après avoir tout perdu.
table(stack('Ap Ac Kp Kc 2p 7c 9k Jt 3p'), { money: { [B]: 2500 } });
next(); act(A, 'allin'); act(B, 'call'); next(); next(); next();
ok(stackOf(B) === 0 && g.state === 'wait' && /à sec/.test(T(poker.gameMessage(g))) && poker.sit({ channelId: '5', userId: B, now: clock }).ok && stackOf(B) === 1000 && eco.balance(B) === 500 && g.state === 'pause', 'à sec : une nouvelle cave et la partie reprend');

// Redémarrage en pleine main : tapis du début de la main rendus.
next(); act(turn(), 'call');
const held = Object.values(eco.load().pending).reduce((t, p) => t + p.amount, 0);
eco.open();
ok(held === 2900 && eco.balance(A) + eco.balance(B) === 3400, 'redémarrage : chacun récupère son tapis');

// Fenêtre de relance.
table(null, {}); next();
ok(poker.raiseModal(g.id, A).components[0].components[0].value === '40' && poker.raiseModal(g.id, B) === null && poker.parseRaise(g.id, 'pot') === 60 && poker.parseRaise(g.id, 'max') === 1000 && poker.parseRaise(g.id, '1 20') === 120, 'fenêtre de relance : minimum proposé, « pot » et « max »');
const m = poker.gameMessage(g);
ok(m.allowed_mentions.parse.length === 0 && m.components.length === 2 && m.components.every((r) => r.components.length <= 5 && r.components.every((b) => b.url || poker.BUTTON_RE.test(b.custom_id))), 'message sans ping, boutons valides');

// ---------- au hasard : rien ne se crée, rien ne se perd, aucune table bloquée ----------
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const ALL = ['5', '6', '7', '8', '9', '0'].map((n) => `9${n.repeat(17)}`);
fs.rmSync(process.env.ECONOMY_FILE, { force: true });
poker.resetForTests(); cash = eco.useLocal({ bank: 1000, start: 201_000 });
const onTable = (d) => Object.values(d.pending).reduce((t, p) => t + p.amount, 0);
const wealth = (d = eco.load()) => eco.bank() + ALL.reduce((t, u) => t + eco.balance(u, d), 0) + onTable(d);
const start = wealth();
let hands = 0; let bad = null; let maxPots = 0; clock = NOW;
for (let step = 0; step < 3000 && !bad; step++) {
  g = poker.current();
  const who = ALL[Math.floor(rnd() * ALL.length)];
  if (!g || rnd() < 0.06) { poker.sit({ channelId: '5', userId: who, now: clock }); continue; }
  if (rnd() < 0.012) { poker.quit(g.id, who, clock); continue; }
  if (g.state === 'play' && rnd() < 0.985) {
    const p = g.seats[g.turn]; const o = poker.options(g, p); const x = rnd();
    const res = x < 0.12 ? poker.act(g.id, p.id, 'fold', null, clock) : x < 0.7 || !o.raise ? poker.act(g.id, p.id, 'call', null, clock)
      : x < 0.76 ? poker.act(g.id, p.id, 'allin', null, clock) : poker.act(g.id, p.id, 'raise', o.raise.min + Math.floor(rnd() * Math.min(200, o.raise.max - o.raise.min + 1)), clock);
    if (!res.ok) bad = `coup refusé ${res.reason}`;
  } else { clock = Math.max(clock + 1, g.deadline); poker.sweep(clock); }
  if (poker.seated(g).some((p) => p.stack < 0 || !Number.isInteger(p.stack))) bad = 'tapis invalide';
  if (g.last && g.hands !== hands) { hands = g.hands; maxPots = Math.max(maxPots, g.last.rows.filter((r) => r.won).length); }
  const doc = eco.load();
  if (wealth(doc) !== start) bad = `total ${wealth(doc)} au lieu de ${start} (étape ${step})`;
  if (poker.seated(g).reduce((t, p) => t + p.stack + p.put, 0) !== onTable(doc)) bad = `jetons sur la table (étape ${step})`;
}
ok(!bad && maxPots > 1, `au hasard : total constant, aucun blocage${bad ? ` (${bad})` : ''}`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail ? `\npoker: ${fail} échec(s)` : '\npoker: ok');
process.exit(fail ? 1 : 0);
