'use strict';
// Journal des parties et calculs de la page des stats du casino (/admin/casino). Hors ligne.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-'));
process.env.ECONOMY_FILE = path.join(dir, 'economy.json');
const casinoLog = require('../src/casino_log');
const { compute } = require('../src/casino_stats');
const economy = require('../src/economy');
const stakes = require('../src/duel_stakes');

const A = '100000000000000001';
const B = '100000000000000002';
economy.useLocal({ bank: 100_000, players: { [A]: 1_000, [B]: 1_000 } });

// Une partie de casino et un duel misé sont notés ; une partie à 0 et une nulle ne le sont pas.
economy.recordCasino(A, 'mines', 100, 250, 2.5);
economy.recordCasino(B, 'mines', 100, 0);
economy.recordCasino(B, 'crash', 0, 0);
const duel = { id: 'd1', a: A, b: B };
assert.ok(stakes.open(duel, 50).ok && stakes.join(duel).ok);
stakes.settle(duel, A);
const draw = { id: 'd2', a: A, b: B };
stakes.open(draw, 50); stakes.join(draw); stakes.settle(draw);
const entries = casinoLog.read();
assert.deepStrictEqual(entries.map((e) => [e.id, e.g, e.b, e.p]), [[A, 'mines', 100, 250], [B, 'mines', 100, 0], [A, 'duel', 50, 95], [B, 'duel', 50, 0]]);

// Sur une période : tout vient du journal. La banque garde les mises perdues et la commission des duels.
const s = compute({ entries, since: 1 });
assert.strictEqual(s.total.games, 4);
assert.strictEqual(s.total.bank, -150 + 100 + 5);
assert.strictEqual(s.total.players, 2);
assert.deepStrictEqual([s.total.maxBet, s.total.best, s.total.worst, s.total.mult], [100, 150, -100, 2.5]);
const a = s.players.find((p) => p.id === A);
assert.deepStrictEqual([a.games, a.net, a.winRun, a.lossRun, a.rate], [2, 195, 2, 0, 1]);
assert.strictEqual(s.games.find((g) => g.game === 'mines').rtp, 1.25);
assert.strictEqual(s.hours.reduce((t, h) => t + h.games, 0), 4);
assert.strictEqual(s.bets.reduce((t, b) => t + b.games, 0), 4);
assert.strictEqual(s.days.at(-1).games, 4);
assert.strictEqual(s.records.wins[0].id, A);
assert.strictEqual(compute({ entries, since: 1, player: B, game: 'mines' }).total.games, 1);

// « Tout » : les bilans, plus anciens, font foi pour leurs jeux (rien compté deux fois) ; les duels viennent du journal.
const bilans = { [A]: { mines: { games: 10, bet: 1000, net: 300, best: 400, mult: 5 } } };
const all = compute({ entries, bilans });
assert.strictEqual(all.games.find((g) => g.game === 'mines').games, 10);
assert.strictEqual(all.games.find((g) => g.game === 'duel').games, 2);
assert.strictEqual(all.total.games, 12);
assert.strictEqual(all.players.find((p) => p.id === A).best, 400);
assert.strictEqual(compute({}).total.games, 0);

// Au-delà de la taille limite, le journal tourne et les deux fichiers sont relus.
fs.appendFileSync(casinoLog.file(), `${' '.repeat(casinoLog.MAX_BYTES)}\n`);
casinoLog.add({ id: A, game: 'pont', bet: 10, payout: 0 });
assert.ok(fs.existsSync(`${casinoLog.file()}.1`));
assert.strictEqual(casinoLog.read().length, 5);

// Dons : ceux qui passent sont notés ; classements, paires, période et fiche d'un joueur.
(async () => {
await economy.give(A, B, 30);
await economy.give(A, B, 20);
await economy.give(B, A, 10);
assert.ok(!(await economy.give(A, A, 5)).ok && !(await economy.give(A, B, 10_000_000)).ok);
const given = casinoLog.readGifts();
assert.deepStrictEqual(given.map((g) => [g.from, g.to, g.n]), [[A, B, 30], [A, B, 20], [B, A, 10]]);
const gs = compute({ gifts: given }).gifts;
assert.deepStrictEqual([gs.total, gs.count, gs.avg, gs.biggest], [60, 3, 20, 30]);
assert.deepStrictEqual(gs.givers.map((r) => [r.from, r.total, r.count, r.max]), [[A, 50, 2, 30], [B, 10, 1, 10]]);
assert.strictEqual(gs.receivers[0].to, B);
assert.strictEqual(gs.pairs.length, 2);
assert.deepStrictEqual([compute({ gifts: given, player: B }).gifts.given, compute({ gifts: given, player: B }).gifts.received], [10, 50]);
assert.strictEqual(compute({ gifts: given, since: Date.now() + 1 }).gifts.count, 0);

// La page se construit, noms échappés.
const views = require('../site/stats-views');
const page = (vue, joueur = null) => views.casinoStats({ user: { id: A, name: 'x', admin: true }, demo: false, stats: compute({ entries: casinoLog.read(), gifts: given, player: joueur }), money: economy.overview(), periode: 'tout', jeu: null, joueur, vue, name: () => '<b>méchant</b>', rev: '1' });
for (const vue of Object.keys(views.VIEWS)) assert.ok(page(vue).includes('Stats du casino') && !page(vue).includes('<b>méchant') && !page(vue, A).includes('<b>méchant'), vue);
assert.ok(page('dons').includes('Ceux qui donnent le plus') && page('resume').includes('% gagnées') && page('resume').includes('&lt;b&gt;méchant') && page('jeux').includes('pour la banque') && page('joueurs').includes('Toutes les statistiques'));
assert.ok(!page('royaume', A).includes('L’argent') && page('royaume', A).includes('Bilan du joueur'), 'une vue qui ne se filtre pas par joueur revient au résumé');

fs.rmSync(dir, { recursive: true, force: true });
console.log('test-casino-stats OK');
})().catch((err) => { console.error(err); process.exit(1); });
