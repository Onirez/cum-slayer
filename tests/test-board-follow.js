'use strict';
// /roy classement : le message des riches suit les soldes, et lâche l'affaire quand on change d'onglet.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-board-'));
for (const n of ['ECONOMY', 'REWARDS', 'BRAQUAGE']) process.env[`${n}_FILE`] = path.join(tmp, `${n.toLowerCase()}.json`);
process.env.USERMEM_DIR = path.join(tmp, 'users');
const eco = require('../src/economy');
const { createGames } = require('../src/slash_games');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '100000000000000001'; const B = '100000000000000002';
const games = createGames({ client: { user: { id: '9' } }, log: () => {}, slashAllowed: () => true });
const wait = () => new Promise((r) => { setTimeout(r, 2200); });
// Une mise perdue, comme dans un jeu : le solde bouge, puis le bilan le signale.
const lose = (id, key, bet) => { eco.hold(id, key, bet, 'crash'); eco.settle(id, key, 0, 'crash'); eco.recordCasino(id, 'crash', bet, 0); };
const user = { id: A, username: 'Alice', bot: false };
const edits = [];
const base = { user, member: null, channelId: '5', guildId: null, guild: { members: { cache: new Map() } }, editReply: async (o) => { edits.push(JSON.stringify(o)); } };
const command = { ...base, commandName: 'roy', isChatInputCommand: () => true, options: { getSubcommand: () => 'classement', getString: () => null, getUser: () => null }, reply: async () => {} };
const tab = (key) => ({ ...base, customId: `board:tab:${key}:${A}`, isChatInputCommand: () => false, isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false, update: async () => {}, reply: async () => {} });

(async () => {
  eco.useLocal({ bank: 100_000, players: { [A]: 5000, [B]: 3000 } });
  await games.command(command);
  lose(B, 'x1', 1000);
  await wait();
  ok(edits.length === 1 && edits[0].includes('2 000'.replace(' ', '\u202f')) , 'un solde qui bouge : le classement est modifié');
  eco.recordCasino(A, 'crash', 100, 0);
  await wait();
  ok(edits.length === 1, 'rien de changé à l’écran : pas de modification');
  await games.component(tab('casino'));
  lose(B, 'x2', 100);
  await wait();
  ok(edits.length === 1, 'autre onglet : le classement ne l’écrase pas');
  await games.component(tab('riches'));
  lose(B, 'x3', 100);
  await wait();
  ok(edits.length === 2, 'retour aux riches : il suit de nouveau');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `${fail} FAIL` : 'OK');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.log(`FAIL ${err.stack}`); process.exit(1); });
