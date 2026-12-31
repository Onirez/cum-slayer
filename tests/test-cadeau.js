'use strict';
// Cadeau de nouvel an : posté à minuit, 800 ROY et un joker une seule fois, fermé 48 h après.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cadeau-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
eco.useLocal({ bank: 1e6 });
const cadeau = require('../src/cadeau');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const [A, B] = ['1', '2'].map((n) => n.repeat(18));
const { OPENS, CLOSES } = cadeau;
const BEFORE = OPENS - 1000;

ok(new Date(OPENS).toISOString() === '2026-12-31T23:00:00.000Z' && CLOSES - OPENS === 48 * 3_600_000, 'minuit à Paris, 48 h');
ok(cadeau.tick(OPENS - 1) === null && !cadeau.claim(A, BEFORE, OPENS - 1).ok, 'rien avant minuit');
const open = cadeau.tick(OPENS);
ok(open && open.type === 'open' && open.message.components.length === 1 && open.message.allowed_mentions.parse.length === 0, 'à minuit : message avec bouton, sans ping');
ok(cadeau.tick(OPENS + 1000) === null && cadeau.tick(OPENS + 61_000).type === 'open', 'message refusé : un nouvel essai une minute après');
cadeau.posted('10', '20');
ok(cadeau.tick(OPENS + 200_000) === null, 'posté une fois');

const before = eco.balance(A); const bank = eco.bank();
const res = cadeau.claim(A, BEFORE, OPENS + 5000);
ok(res.ok && eco.balance(A) === before + 800 && eco.bank() === bank - 800, '800 ROY payés par la banque');
ok(JSON.parse(fs.readFileSync(process.env.ECONOMY_FILE, 'utf8')).players[A].joker === 1, 'un joker de série');
ok(!cadeau.claim(A, BEFORE, OPENS + 6000).ok && eco.balance(A) === before + 800, 'une seule fois');
ok(!cadeau.claim(B, OPENS + 10, OPENS + 7000).ok && !cadeau.claim(B, undefined, OPENS + 7000).ok, 'arrivé après minuit : refusé');

const close = cadeau.tick(CLOSES);
ok(close && close.type === 'close' && close.messageId === '20' && !close.message.components.length, 'fermé 48 h après');
ok(!cadeau.claim(B, BEFORE, CLOSES).ok && cadeau.tick(CLOSES + 1000) === null, 'plus rien ensuite');

fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
