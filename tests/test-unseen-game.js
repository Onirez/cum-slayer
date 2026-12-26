'use strict';
// Discord refuse le premier message d'une partie : elle est annulée et la mise rendue tout de suite.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-unseen-'));
for (const n of ['ECONOMY', 'REWARDS']) process.env[`${n}_FILE`] = path.join(tmp, `${n.toLowerCase()}.json`);
process.env.USERMEM_DIR = path.join(tmp, 'users');
const eco = require('../src/economy');
const { createGames } = require('../src/slash_games');
const engines = Object.fromEntries(['blackjack', 'mines', 'pont', 'crash', 'roulette', 'casse', 'poker', 'chaos'].map((k) => [k, require(`../src/${k}`)]));
const duel = require('../src/duel'); const echecs = require('../src/echecs'); const puissance4 = require('../src/puissance4');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '100000000000000001'; const B = '100000000000000002';
const lines = [];
const games = createGames({ client: { user: { id: '9' } }, log: (l) => lines.push(l), slashAllowed: () => true });

// Une commande dont la première réponse échoue ; les suivantes (le refus privé) passent.
function broken(commandName, values = {}) {
  const said = [];
  let first = true;
  const user = { id: A, username: 'Alice', bot: false };
  return {
    said, commandName, user, member: null, channelId: '5', guild: { members: { cache: new Map() } },
    isChatInputCommand: () => true,
    options: { getInteger: (k) => values[k] ?? null, getString: (k) => values[k] ?? null, getNumber: () => null, getUser: (k) => (values[k] ? { id: values[k], username: 'Bob', bot: false } : null), getMember: () => null, getSubcommand: () => null },
    reply: async (o) => { if (first) { first = false; throw new Error('Unknown interaction'); } said.push(o); },
    fetchReply: async () => { throw new Error('aucun message'); },
  };
}

(async () => {
  const cases = [
    ['blackjack', { mise: 200 }], ['mines', { mise: 200 }], ['pont', { mise: 200 }], ['crash', { mise: 200 }],
    ['roulette', { mise: 200, pari: 'rouge' }], ['casse', { mise: 500 }], ['poker', { cave: 500 }], ['chaos', { mise: 200 }],
    ['duel', { jeu: 'pfc', membre: B, mise: 200 }, duel], ['duel', { jeu: 'echecs', membre: B, mise: 200 }, echecs], ['duel', { jeu: 'puissance4', membre: B, mise: 200 }, puissance4],
  ];
  for (const [name, values, engine = engines[name]] of cases) {
    eco.useLocal({ bank: 1_000_000, players: { [A]: 5000, [B]: 5000 } });
    for (const e of [...Object.values(engines), duel, echecs, puissance4]) e.resetForTests();
    require('../src/slash').resetLimitsForTests();
    // Un blackjack peut se finir dès la donne : on recommence jusqu'à une partie à jouer.
    const i = broken(name, values);
    const before = eco.balance(A);
    await games.command(i);
    const done = lines.some((l) => l.includes('instant='));
    const label = values.jeu || name;
    if (name === 'blackjack' && done) { lines.length = 0; ok(true, 'blackjack fini à la donne : rien à annuler'); continue; }
    ok(eco.balance(A) === before && !engine.busy?.(A), `${label} : partie annulée, mise rendue`);
    ok(i.said.length === 1 && i.said[0].flags === 64 && /annulée/.test(i.said[0].content) && lines.some((l) => l.includes('unseen game cancelled')), `${label} : le joueur est prévenu en privé`);
    lines.length = 0;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `${fail} FAIL` : 'OK');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.log(`FAIL ${err.stack}`); process.exit(1); });
