'use strict';
// Parties classées : Elo du jeu + Elo général, ROY payés par la banque (victoire / nulle / défaite, plafond du jour, bonus de palier unique).
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ranked-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const duel = require('../src/duel');
const games = require('../src/games');
const ranked = require('../src/ranked');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const T = (m) => JSON.stringify(m);
const id = (n) => String(n).padStart(18, '0');
const NOW = Date.parse('2026-12-15T12:00:00Z');

// ---- ROY et Elo général ----
const A = id(1); const B = id(2);
const r = ranked.record('echecs', A, B, { now: NOW });
ok(r.ranked && r.general && r.general.gain > 0 && r.rewards.w.amount === 100 && r.rewards.l.amount === 20, 'victoire : 100 ROY, défaite : 20, Elo général mis à jour');
ok(eco.balance(A) === 1100 && eco.balance(B) === 1020 && eco.bank() === 1_000_000 - 120, 'versés par la banque');
const gen = duel.load(games.GENERAL.file());
ok(gen.players[A].games === 1 && gen.players[A].wins === 1 && duel.load(games.byKey('echecs').file()).players[A].games === 1, 'Elo du jeu et Elo général enregistrés à part');
ranked.record('puissance4', A, B, { now: NOW });
ok(duel.load(games.GENERAL.file()).players[A].games === 2, 'l\'Elo général cumule tous les jeux');
const dr = ranked.record('duel', id(3), id(4), { now: NOW, draw: true });
ok(dr.rewards.w.amount === 40 && dr.rewards.l.amount === 40, 'nulle : 40 ROY chacun');
ok(T(duel.ratingText(r, A, B)).includes('Elo général') && T(duel.ratingText(r, A, B)).includes(' ROY') && T(duel.ratingText(r, A, B)).includes('**+100**'), 'texte de fin : Elo général et ROY');

// ---- plafond par jour ----
const W = id(10);
let last = null;
for (let i = 0; i < 8; i++) last = ranked.record('duel', W, id(20 + i), { now: NOW });
ok(last.rewards.w.amount === 0 && eco.balance(W) === 1000 + 600 + 150, 'plafond de 600 ROY par jour et par joueur (le bonus de palier Argent est hors plafond)');
const nextDay = ranked.record('duel', W, id(40), { now: NOW + 24 * 3600 * 1000 });
ok(nextDay.rewards.w.amount === 100, 'le plafond repart le lendemain');

// ---- bonus de jeu (puissance 4 au-delà de quatre alignés) ----
const X = id(90); const extra = { elo: 10, roy: 100 };
const b1 = ranked.record('puissance4', X, id(91), { now: NOW, bonus: extra });
ok(b1.gain === 34 && b1.general.gain === 34 && b1.rewards.w.amount === 200 && T(b1.bonus) === T(extra), 'bonus : ajouté à l\'Elo du jeu, au général et aux ROY');
for (let i = 0; i < 3; i++) ranked.record('duel', X, id(92 + i), { now: NOW });
const b2 = ranked.record('puissance4', X, id(96), { now: NOW, bonus: extra });
ok(b2.rewards.w.amount === 100 && b2.bonus.roy === 0 && b2.bonus.elo === 10, 'bonus : les ROY restent sous le plafond du jour, et le résultat dit ce qui a été versé');

// ---- bonus de palier, une seule fois ----
const P = id(50); const Q = id(51);
duel.save({ players: { [P]: { elo: 90, wins: 5, losses: 0, draws: 0, games: 12, streak: 5 }, [Q]: { elo: 90, wins: 5, losses: 0, draws: 0, games: 12, streak: 5 } }, pairs: {} }, games.byKey('puissance4').file());
const up = ranked.record('puissance4', P, Q, { now: NOW });
ok(up.after.w.name === 'Argent' && up.rewards.w.bonus === 150 && T(duel.ratingText(up, P, Q)).includes('+150'), 'passage Argent : 150 ROY de bonus');
duel.save({ players: { [P]: { elo: 95, wins: 6, losses: 0, draws: 0, games: 13, streak: 6 }, [Q]: { elo: 200, wins: 6, losses: 0, draws: 0, games: 13, streak: 6 } }, pairs: {} }, games.byKey('puissance4').file());
const down = ranked.record('puissance4', Q, P, { now: NOW });
ok(down.rewards.w.bonus === 0, 'pas de bonus en gagnant sans changer de palier');
duel.save({ players: { [P]: { elo: 98, wins: 6, losses: 0, draws: 0, games: 13, streak: 6 }, [Q]: { elo: 98, wins: 6, losses: 0, draws: 0, games: 13, streak: 6 } }, pairs: {} }, games.byKey('puissance4').file());
const again = ranked.record('puissance4', P, Q, { now: NOW + 40 * 24 * 3600_000 });
ok(again.after.w.name === 'Argent' && again.rewards.w.bonus === 0, 'le palier déjà récompensé ne repaie pas, même le mois suivant');
duel.save({ players: { [P]: { elo: 790, wins: 30, losses: 0, draws: 0, games: 30, streak: 6 }, [Q]: { elo: 790, wins: 30, losses: 0, draws: 0, games: 30, streak: 6 } }, pairs: { 'x:y': { day: '2026-12-01', n: 3 } } }, games.byKey('echecs').file());
const champ = ranked.record('echecs', P, Q, { now: NOW });
ok(champ.after.w.name === 'Champion' && champ.rewards.w.bonus === 1200, 'entrée dans le top 3 au-dessus de 800 (Champion) : bonus Diamant versé');
ok(Object.keys(duel.load(games.byKey('echecs').file()).pairs).length === 1, 'seuls les compteurs de duo du jour restent dans le fichier');

// ---- cas non classé ----
ok(ranked.record('duel', id(60), id(61), { now: NOW }).ranked === true, 'première partie classée');
for (let i = 0; i < 7; i++) ranked.record('duel', id(60), id(61), { now: NOW });
const capped = ranked.record('duel', id(60), id(61), { now: NOW });
ok(capped.ranked === false && !capped.rewards, 'plafond par duo atteint : ni Elo ni ROY');

// ---- duel amical : la mise se joue, pas l'Elo ----
const echecs = require('../src/echecs'); const p4 = require('../src/puissance4'); const pfc = require('../src/duel');
const [F, G] = [id(70), id(71)];
const ids = {};
const elo = () => T([games.GENERAL, ...games.GAMES].map((g) => duel.load(g.file()).players[F] || null));
const eloBefore = elo(); const cashBefore = eco.balance(F) + eco.balance(G);
for (const [name, engine] of [['pfc', pfc], ['echecs', echecs], ['puissance4', p4]]) {
  const c = engine.challenge({ channelId: 'c', a: F, b: G, stake: 100, friendly: true, now: NOW });
  engine.accept(c.game.id, G, NOW);
  const g = c.game; ids[name] = g.id;
  if (name === 'pfc') { pfc.move(g.id, F, 'p', NOW); pfc.move(g.id, G, 'c', NOW); pfc.move(g.id, F, 'p', NOW); pfc.move(g.id, G, 'c', NOW); }
  else { for (let i = 0; i < 3; i++) engine.sweep(NOW); engine.resign(g.id, G); }
  ok(g.state === 'done' && g.rating.friendly === true && !g.rating.ranked && g.stake.done.winner === F, `${name} amical : la mise va au gagnant, sans classement`);
}
ok(elo() === eloBefore && eco.balance(F) + eco.balance(G) === cashBefore - 3 * 10, 'amical : ni Elo ni récompense, seule la commission de la banque sort du duo');
const re = pfc.rematch(ids.pfc, F, NOW);
ok(re.ok && re.game.friendly, 'rejouer un duel amical reste amical');

// ---- pas de saisons (retirées par le créateur le 24 déc. 2026) : rien ne repart de zéro au changement de mois ----
const eloOf = (file, who) => duel.load(file).players[who].elo;
const before = eloOf(games.GENERAL.file(), W);
const JAN = Date.parse('2027-01-03T12:00:00Z');
const jan = ranked.record('duel', W, id(80), { now: JAN });
ok(jan.rewards.w.amount === 100 && eloOf(games.GENERAL.file(), W) > before && eco.balance(id(81)) === 1000, 'nouveau mois : l\'Elo continue, aucun podium payé');
const rewards = JSON.parse(fs.readFileSync(path.join(tmp, 'rewards.json'), 'utf8'));
ok(rewards.claimed[`puissance4:${P}`].includes('Argent') && !('season' in rewards), 'paliers déjà récompensés gardés, une fois pour toutes');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ranked: ok');
