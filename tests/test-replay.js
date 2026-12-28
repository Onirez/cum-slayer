'use strict';
// /replay : numéros, vues coup par coup des mines, du pont et du Chaos, parties privées.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
eco.useLocal({ bank: 1e9 });
const mines = require('../src/mines');
const pont = require('../src/pont');
const chaos = require('../src/chaos');
const replay = require('../src/replay');
const replayLog = require('../src/replay_log');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222';
const T = (m) => JSON.stringify(m.embeds);
const ids = (m) => m.components[0].components.map((c) => c.custom_id);

let g = mines.start({ userId: A, channelId: 'c', bet: 100, mines: 3, minesAt: [0, 1, 2] }).game;
mines.reveal(g.id, A, 5); mines.reveal(g.id, A, 0);
ok(g.result.no === 1 && T(mines.resultMessage(g)).includes('/replay 1'), 'mines : partie numérotée, numéro affiché');
let m = replay.message(1, B);
ok(m && !T(m).includes('💣💣') && T(m).includes('Départ') && new Set(ids(m)).size === 4 && ids(m).every((i) => replay.BUTTON_RE.test(i)), 'départ : rien de dévoilé, quatre boutons distincts');
ok(T(replay.message(1, B, 1)).includes('💎') && T(replay.message(1, B, 99)).includes('💥') && /-100/.test(T(replay.message(1, B, 99))), 'coup par coup, puis la mine');
g = mines.start({ userId: A, channelId: 'c', bet: 100, mines: 3 }).game; mines.sweep(g.deadline + 1);
ok(!g.result.no, 'mise rendue : pas de replay');

g = pont.start({ userId: A, channelId: 'c', bet: 50, solid: Array(10).fill(0) }).game;
pont.step(g.id, A, 'L'); pont.step(g.id, A, 'R');
ok(g.result.no === 2 && T(pont.resultMessage(g)).includes('/replay 2') && /Fin\*\* · la vitre casse/.test(T(replay.message(2, A, 99))), 'pont : numéro suivant, chute rejouée');

g = chaos.join({ channelId: 'c', userId: A, stake: 100 }).game; chaos.join({ channelId: 'c', userId: B }); chaos.start(g.id, A);
chaos.draw(g.id, A);
chaos.quit(g.id, B);
ok(g.result.no === 3 && JSON.stringify(chaos.gameMessage(g)).includes('/replay 3'), 'chaos : numéro affiché');
const rec = replayLog.get(3);
ok(rec.frames.length >= 3 && rec.frames[0].h.length === 2 && rec.winner === A, 'chaos : la donne, les coups, la fin');
m = replay.message(3, B, 0);
ok(m && T(m).includes(`<@${A}> (7)`) && T(m).includes(`<@${B}> (7)`) && m.allowed_mentions.parse.length === 0 && T(replay.message(3, B, 99)).includes('gagne'), 'chaos : les mains, puis le gagnant, sans ping');
ok(replay.message(999, A) === null && replayLog.get(3).n === 3, 'numéro inconnu');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
// Stats instantanées : un changement de solde ou de bilan est signalé.
const seen = []; eco.onBalance((id) => seen.push(id));
eco.recordCasino(B, 'mines', 100, 0);
if (!seen.includes(B)) { console.log('FAIL stats : changement signalé'); process.exit(1); }
