'use strict';
// Airdrop : heure au hasard entre 17 h et 23 h, cagnotte à 10 % des gains de la banque, ayants droit, parts, une seule paie.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'airdrop-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1e6 });
const casinoLog = require('../src/casino_log');
const airdrop = require('../src/airdrop');
const { parisParts } = require('../src/paris_time');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const [A, B, C, D] = ['1', '2', '3', '4'].map((n) => n.repeat(18));
const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-12-27T12:00:00Z');
const state = () => JSON.parse(fs.readFileSync(airdrop.file(), 'utf8'));
const hourOf = (t) => Number(parisParts(new Date(t)).hour);
const bet = (id, b, p, at) => casinoLog.add({ id, game: 'mines', bet: b, payout: p, at });

const draws = Array.from({ length: 500 }, () => airdrop.draw(NOW, 2));
ok(draws.every((t) => hourOf(t) >= 17 && hourOf(t) < 23 && parisParts(new Date(t)).day === '29') && new Set(draws).size > 400, 'heure au hasard entre 17 h et 23 h, le bon jour');

ok(airdrop.tick(NOW) === null && state().next > NOW, 'premier passage : rien, le premier largage est daté');
bet(A, 30000, 10000, NOW - 60_000); // la banque gagne 20 000
bet(B, 600, 600, NOW - 60_000);
bet(C, 400, 0, NOW - 60_000); // 400 misés : pas assez
bet(D, 5000, 0, NOW - 4 * DAY); // trop vieux
airdrop.resetForTests();
ok(airdrop.view(A, NOW).pot === 2040 && airdrop.view(A, NOW).missing === 0 && airdrop.view(C, NOW).missing === 100, 'cagnotte 10 % des gains, et ce qu’il reste à miser');
ok(/Mise encore 100/.test(airdrop.line(C, NOW)) && /▰▰▱ Jour 2\/3/.test(airdrop.line(C, NOW)) && !/<t:|\d h/.test(airdrop.line(C, NOW)), 'ligne sous le solde : le jour du cycle, jamais l’heure');

const at = state().next;
bet(A, 500, 500, at - 60_000); bet(B, 500, 500, at - 60_000);
const open = airdrop.tick(at);
ok(open && open.type === 'open' && open.drop.pot === 2040 && open.message.components.length === 1 && open.message.allowed_mentions.parse.length === 0, 'à l’heure : message avec bouton, sans ping');
ok(airdrop.tick(at + 1000) === null, 'pas deux fois');
const id = open.drop.id;
ok(airdrop.BUTTON_RE.exec(open.message.components[0].components[0].custom_id)[1] === id, 'bouton reconnu');
airdrop.posted(id, '10', '20', at);
ok(airdrop.grab(id, A, at + 1000).ok && airdrop.grab(id, B, at + 2000).ok, 'les joueurs attrapent');
ok(!airdrop.grab(id, A, at + 3000).ok && /100/.test(airdrop.grab(id, C, at + 3000).text) && !airdrop.grab('zz', B, at).ok, 'déjà inscrit, pas assez misé, autre largage : refusés');
ok(!airdrop.grab(id, D, at + airdrop.OPEN_MS).ok, 'trop tard : refusé');
const before = [eco.balance(A), eco.balance(B), eco.bank()];
const closed = airdrop.tick(at + airdrop.OPEN_MS);
ok(closed.type === 'close' && closed.drop.share === 1020 && closed.drop.messageId === '20', 'fermeture : parts égales');
ok(eco.balance(A) === before[0] + 1020 && eco.balance(B) === before[1] + 1020 && eco.bank() === before[2] - 2040, 'payé par la banque, rien de créé');
const s = state();
ok(!s.open && s.since === at && s.next - at > DAY && s.next - at < 4 * DAY && hourOf(s.next) >= 17 && hourOf(s.next) < 23, 'le suivant dans 2 ou 3 jours');
ok(airdrop.tick(at + airdrop.OPEN_MS + 1) === null, 'jamais payé deux fois');

// Seul sur le coup : 1 500 au plus. Aucun gain : plancher 500.
airdrop.resetForTests();
bet(A, 100000, 0, s.next - 60_000);
const big = airdrop.tick(s.next);
ok(big.drop.pot === 5000, 'plafond de la cagnotte');
airdrop.grab(big.drop.id, A, s.next + 1);
ok(airdrop.tick(s.next + airdrop.OPEN_MS).drop.share === 1500, '1 500 au plus par personne');
airdrop.resetForTests();
const s2 = state();
const quiet = airdrop.tick(s2.next);
ok(quiet.drop.pot === 500, 'plancher de la cagnotte');
const bankBefore = eco.bank();
const none = airdrop.tick(s2.next + airdrop.OPEN_MS);
ok(none.drop.share === 0 && eco.bank() === bankBefore && /Personne/.test(none.message.embeds[0].description), 'personne : la banque garde tout');

// Heure passée pendant un arrêt ; message refusé par Discord.
const s3 = state();
const morning = Date.parse(`${new Date(s3.next + DAY).toISOString().slice(0, 10)}T08:00:00Z`);
ok(airdrop.tick(morning) === null && hourOf(state().next) >= 17 && state().next - morning < DAY, 'heure manquée : reporté au soir');
const retry = airdrop.tick(state().next);
airdrop.failed(retry.drop.id, retry.drop.at);
ok(!state().open && state().next === retry.drop.at + 10 * 60_000, 'message refusé : on réessaie');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
