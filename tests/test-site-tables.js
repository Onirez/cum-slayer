'use strict';
// Roulette et poker du site : les mêmes tables que /roulette et /poker, jouées des deux côtés, publiées dans le salon du casino ; rien
// de caché envoyé à la page (numéro avant le départ de la bille, cartes des autres, paquet).
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-tables-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.USERMEM_DIR = path.join(tmp, 'users');
const eco = require('../src/economy');
const roulette = require('../src/roulette');
const poker = require('../src/poker');
const slash = require('../src/slash');
const { createCasino } = require('../site/casino');
const { createGames } = require('../src/slash_games');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const [A, B, C, D] = ['Alice', 'Bob', 'Chloé', 'Dan'].map((name, i) => ({ id: `10000000000000000${i + 1}`, name }));
const lines = [];
const CASINO = '777';
let sent = [];
const { site: discord } = createGames({ client: { user: { id: '9' } }, log: (l) => lines.push(l), slashAllowed: () => true });
const send = async (body) => {
  const m = { id: String(sent.length + 1), channelId: CASINO, body, edits: [], edit: async (x) => { m.edits.push(x); return m; }, delete: async () => {} };
  sent.push(m);
  return m;
};
const casino = createCasino({ person: (id) => (id === D.id ? null : { name: `n${id.slice(-1)}` }), log: (l) => lines.push(l), discord: { post: (jeu, g) => discord.post(jeu, g, send), sync: discord.sync } });
const text = (r) => JSON.stringify(r).replace(/[\u202f\u00a0]/g, ' ');
const last = (m) => m.edits.at(-1) || m.body;
// Toutes ces demandes sont refusées, avec une raison.
const refusals = async (ask, list) => { for (const x of list) { const res = await ask(x); if (res.ok || !res.error) return false; } return true; };
function reset({ n = 17, deck = null } = {}) {
  roulette.resetForTests(() => n); poker.resetForTests(deck); slash.resetLimitsForTests(); sent = [];
  fs.rmSync(process.env.ECONOMY_FILE, { force: true });
  eco.useLocal({ bank: 50_000 });
}

(async () => {
  // ---------- roulette ----------
  reset();
  const ro = (user, action, extra = {}) => casino.act(user, { jeu: 'roulette', action, ...extra });
  let r = await ro(A, 'etat');
  ok(r.game === null && r.past.length === 0, 'roulette : table vide');
  ok((await refusals((mises) => ro(A, 'jouer', { mises }), [undefined, 'rouge', [], [['rose', 10]], [['toString', 10]], [['rouge', '10']], [['rouge', 1.5]], [['rouge', -5]], [null], [['rouge', 5000]]])) && eco.balance(A.id) === 1000 && roulette.current() === null, 'roulette : mises illisibles, inconnues ou au-dessus du solde refusées, rien de débité');
  r = await ro(A, 'jouer', { mises: [['noir', 100], ['n17', 50]] });
  await wait(5);
  const id = r.game.id;
  ok(r.ok && r.me.balance === 850 && r.game.state === 'bets' && r.game.players[0].stake === 150 && !('n' in r.game) && !('spinAt' in r.game), 'roulette : mises posées, aucun numéro envoyé');
  ok(sent.length === 1 && sent[0].body.allowed_mentions.parse.length === 0 && text(sent[0].body.components).includes(`ro:`) && roulette.get(id).channelId === CASINO, 'roulette : publiée dans le salon du casino, sans ping');
  ok(roulette.place({ channelId: 'c1', userId: D.id, bets: [['rouge', 200]] }).game.id === id && (await ro(B, 'jouer', { mises: [['rouge', 0]] })).ok && sent.length === 1, 'roulette : une seule table, rejointe des deux côtés');
  r = await ro(C, 'etat');
  ok(r.game.players.length === 3 && r.game.players.find((p) => p.id === D.id).name === undefined && !(await ro(C, 'lancer', { id })).ok && !(await ro(C, 'reprendre', { id })).ok, 'roulette : membre en opt-out jamais nommé, un spectateur ne lance rien');
  await wait(5);
  ok(/<@100000000000000004>/.test(text(last(sent[0]))), 'roulette : message du salon à jour');
  await ro(A, 'lancer', { id }); await ro(B, 'lancer', { id });
  ok(!('n' in (await ro(A, 'etat')).game), 'roulette : toujours aucun numéro tant qu\'un joueur peut miser');
  roulette.ready(id, D.id);
  r = await ro(A, 'etat');
  ok(r.game.state === 'spin' && r.game.n === 17 && /Rien ne va plus/.test((await ro(A, 'jouer', { mises: [['rouge', 10]] })).error) && !(await ro(A, 'reprendre', { id })).ok && r.me.balance === 850, 'roulette : la bille part, plus de mise, gain pas encore versé');
  roulette.sweep(Date.now() + roulette.SPIN_MS);
  r = await ro(A, 'etat');
  ok(r.game.state === 'done' && r.game.players[0].payout === 2000 && r.me.balance === 2850 && r.past[0] === 17 && r.game.phrase, 'roulette : réglée, noir ×2 et numéro ×36');
  ok(casino.state(A, 'roulette', { fresh: true }).game === null && (await ro(A, 'constructor', { id })).ok === false, 'roulette : page rouverte sans le vieux tour, action inconnue refusée');
  r = await ro(A, 'jouer', { mises: [['d1', 100]] });
  ok(r.game.id !== id && (await ro(A, 'reprendre', { id: r.game.id })).me.balance === 2850 && (await ro(A, 'etat')).game.cancelled, 'roulette : mises reprises, tour annulé');
  // Jackpot : envoyé une fois le tour réglé, avec le nom de celui qui le fait tomber.
  fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify({ ...eco.load(), jackpots: { petit: 179_999, mega: 0 } }));
  r = await ro(A, 'jouer', { mises: [['rouge', 100]] });
  await ro(A, 'lancer', { id: r.game.id });
  const spinning = text((await ro(B, 'etat')).game);
  roulette.sweep(Date.now() + roulette.SPIN_MS);
  r = await ro(B, 'etat'); await wait(5);
  ok(!spinning.includes('jackpot') && r.game.players[0].payout === 0 && r.game.players[0].jackpots[0].amount === 1000 && r.me.jackpots.petit === 100 && text(last(sent.at(-1))).includes('Petit jackpot : +1 000 ROY pour <@100000000000000001>'), 'roulette : jackpot montré à toute la table, des deux côtés');

  // ---------- poker ----------
  // Dans l'ordre des sièges : Alice as, Bob rois, Dan 7-2 ; puis les cinq cartes communes.
  const deal = 'A♠ A♥ K♠ K♥ 7♣ 2♦ 9♣ 5♦ J♠ 3♥ 4♣'.split(' ').map((c) => ({ r: c.slice(0, -1), s: c.slice(-1) }));
  reset({ deck: () => [...deal].reverse() });
  const pk = (user, action, extra = {}) => casino.act(user, { jeu: 'poker', action, ...extra });
  ok((await pk(A, 'etat')).game === null && (await refusals((mise) => pk(A, 'jouer', { mise }), ['50', 'abc', '20000', '5000'])) && eco.balance(A.id) === 1000 && poker.current() === null, 'poker : cave trop basse, illisible ou au-dessus du solde refusée');
  r = await pk(A, 'jouer', { mise: '1000' });
  await wait(5);
  const t = poker.current();
  ok(r.ok && r.me.balance === 0 && r.game.state === 'wait' && r.game.cave === 1000 && sent.length === 1 && sent[0].body.allowed_mentions.parse.length === 0 && t.channelId === CASINO, 'poker : table ouverte et publiée dans le salon du casino, sans ping');
  eco.jail(C.id, Date.now() + 1e6);
  ok(/prison/.test((await pk(C, 'jouer')).error) && /déjà à table/.test((await pk(A, 'jouer')).error), 'poker : refusé en prison ou deux fois');
  await pk(B, 'jouer', { mise: '300' });
  poker.sit({ channelId: 'c1', userId: D.id }); // depuis Discord, membre en opt-out
  ok(eco.balance(B.id) === 0 && eco.balance(D.id) === 0 && sent.length === 1 && (await pk(C, 'etat')).game.seats.find((p) => p?.id === D.id).name === undefined, 'poker : même cave pour tous, rejoint des deux côtés, opt-out jamais nommé');
  poker.sweep(t.deadline);
  const holes = new Map(t.seats.filter(Boolean).map((p) => [p.id, p.cards]));
  const sees = async (user) => (await pk(user, 'etat')).game.seats.filter((p) => p?.cards).map((p) => p.id).join();
  r = await pk(A, 'etat');
  ok(r.game.state === 'play' && (await sees(A)) === A.id && (await sees(B)) === B.id && (await sees(C)) === '' && !/deck/.test(text(r)) && r.game.board.length === 0 && r.game.hand === 'Paire d’as', 'poker : chacun ne reçoit que ses cartes, jamais le paquet');
  const who = () => [A, B, C, D].find((u) => u.id === t.seats[t.turn].id);
  const first = who();
  const other = first === A ? B : A;
  ok((await pk(first, 'etat')).game.moves && (await pk(other, 'etat')).game.moves === null && /plus ton tour/.test((await pk(other, 'suivre', { id: t.id })).error) && !(await pk(C, 'suivre', { id: t.id })).ok && !(await pk(first, 'toString', { id: t.id })).ok, 'poker : chacun son tour');
  ok(/Relance entre/.test((await pk(first, 'relancer', { id: t.id, montant: 1 })).error) && !(await pk(first, 'relancer', { id: t.id, montant: '40' })).ok && !(await pk(first, 'relancer', { id: t.id })).ok, 'poker : relance trop basse ou illisible refusée');
  r = await pk(first, 'relancer', { id: t.id, montant: 60 });
  ok(r.ok && r.game.said.id === first.id && r.game.pot === 90, 'poker : relancé');
  const follow = async () => { const u = who(); return u === D ? poker.act(t.id, D.id, 'call') : pk(u, 'suivre', { id: t.id }); };
  await follow(); await follow();
  await wait(5);
  ok(t.board.length === 3 && (await pk(C, 'etat')).game.board.length === 3 && /9/.test(text(last(sent[0]))), 'poker : flop des deux côtés, message du salon à jour');
  for (let i = 0; i < 6 && t.board.length < 5; i++) await follow();
  ok((await sees(A)) === A.id && !text((await pk(A, 'etat')).game).includes(text(holes.get(B.id))), 'poker : cartes des autres toujours cachées à la rivière');
  for (let i = 0; i < 4 && t.state === 'play'; i++) await follow();
  r = await pk(C, 'etat');
  ok(t.state === 'pause' && r.game.last.showdown && r.game.last.rows.length === 3 && r.game.last.rows.find((x) => x.won).id === A.id && r.game.last.rows.every((x) => x.cards) && r.game.last.rows.find((x) => x.id === A.id).net === 111, 'poker : abattage montré à tous, pot de 180 moins 9 pour la banque');
  ok(eco.bank() === 50_009, 'poker : commission à la banque');
  r = await pk(A, 'quitter', { id: t.id });
  ok(r.ok && r.me.balance === 1111 && (await pk(B, 'quitter', { id: t.id })).me.balance === 940 && poker.quit(t.id, D.id).ok && t.state === 'done' && eco.balance(D.id) === 940, 'poker : on repart avec son tapis');
  ok((await pk(A, 'etat')).game.state === 'done' && casino.state(A, 'poker', { fresh: true }).game === null && lines.some((l) => l.startsWith('site /poker')), 'poker : table fermée, page rouverte vide');
  ok(!lines.some((l) => /failed/.test(l)), 'aucun envoi raté');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `${fail} échec(s)` : 'ok roulette et poker du site');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
