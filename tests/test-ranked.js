'use strict';
// ROY d'une partie entre membres, payés par la banque : victoire / nulle / défaite, plafond du jour, 7 parties par jour et par duo.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ranked-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
eco.useLocal({ bank: 1_000_000 });
const ranked = require('../src/ranked');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const id = (n) => String(n).padStart(18, '0');
const NOW = Date.parse('2026-12-15T12:00:00Z');
const DAY = 24 * 3600 * 1000;

const A = id(1); const B = id(2);
const r = ranked.record('echecs', A, B, { now: NOW });
ok(r.paid && r.rewards.w.amount === 100 && r.rewards.l.amount === 20, 'victoire : 100 ROY, défaite : 20');
ok(eco.balance(A) === 1100 && eco.balance(B) === 1020 && eco.bank() === 1_000_000 - 120, 'versés par la banque');
const dr = ranked.record('duel', id(3), id(4), { now: NOW, draw: true });
ok(dr.rewards.w.amount === 40 && dr.rewards.l.amount === 40, 'nulle : 40 ROY chacun');
const txt = ranked.rewardText(r, A, B);
ok(txt.includes('ROY') && txt.includes('**+100**') && !/Elo/.test(txt), 'texte de fin : les ROY seulement');

// ---- plafond par jour ----
const W = id(10);
let last = null;
for (let i = 0; i < 8; i++) last = ranked.record('duel', W, id(20 + i), { now: NOW });
ok(last.rewards.w.amount === 0 && eco.balance(W) === 1000 + 600, 'plafond de 600 ROY par jour et par joueur');
ok(ranked.record('duel', W, id(40), { now: NOW + DAY }).rewards.w.amount === 100, 'le plafond repart le lendemain');

// ---- bonus (puissance 4 au-delà de quatre alignés) ----
const X = id(90);
const b1 = ranked.record('puissance4', X, id(91), { now: NOW, bonus: 100 });
ok(b1.rewards.w.amount === 200 && b1.rewards.l.amount === 20 && b1.bonus === 100, 'bonus ajouté au vainqueur seulement');
for (let i = 0; i < 3; i++) ranked.record('duel', X, id(92 + i), { now: NOW });
const b2 = ranked.record('puissance4', X, id(96), { now: NOW, bonus: 100 });
ok(b2.rewards.w.amount === 100 && b2.bonus === 0, 'bonus : sous le plafond du jour, et le résultat dit ce qui a été versé');

// ---- 7 parties récompensées par jour, par jeu et par duo ----
const [F, G] = [id(60), id(61)];
for (let i = 0; i < ranked.PAIR_PER_DAY; i++) ranked.record('duel', F, G, { now: NOW });
const capped = ranked.record('duel', G, F, { now: NOW });
ok(!capped.paid && !capped.rewards && ranked.rewardText(capped, F, G).includes('pas de récompense'), 'huitième partie du duo : rien');
ok(ranked.record('echecs', F, G, { now: NOW }).paid, 'un autre jeu a son propre compte');
ok(ranked.record('duel', F, G, { now: NOW + DAY }).paid, 'le compte du duo repart le lendemain');
const doc = JSON.parse(fs.readFileSync(path.join(tmp, 'rewards.json'), 'utf8'));
ok(Object.keys(doc.pairs).length === 1, 'seuls les compteurs du jour restent dans le fichier');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ranked: ok');
