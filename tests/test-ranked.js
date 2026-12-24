'use strict';
// Parties classées : Elo du jeu + Elo général, jetons (victoire / nulle / défaite, plafond du jour, bonus de palier unique),
// saisons mensuelles (archive, podiums récompensés, remise à zéro, palmarès).
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ranked-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const duel = require('../src/duel');
const games = require('../src/games');
const ranked = require('../src/ranked');
const seasons = require('../src/seasons');
const elo = require('../src/elo');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const T = (m) => JSON.stringify(m);
const id = (n) => String(n).padStart(18, '0');
const NOW = Date.parse('2026-12-15T12:00:00Z');

// ---- jetons et Elo général ----
const A = id(1); const B = id(2);
const r = ranked.record('echecs', A, B, { now: NOW });
ok(r.ranked && r.general && r.general.gain > 0 && r.rewards.w.amount === 100 && r.rewards.l.amount === 20, 'victoire : 100 jetons, défaite : 20, Elo général mis à jour');
ok(eco.balance(A) === 1100 && eco.balance(B) === 1020, 'jetons crédités sur le solde');
const gen = duel.load(games.GENERAL.file());
ok(gen.players[A].games === 1 && gen.players[A].wins === 1 && duel.load(games.byKey('echecs').file()).players[A].games === 1, 'Elo du jeu et Elo général enregistrés à part');
ranked.record('puissance4', A, B, { now: NOW });
ok(duel.load(games.GENERAL.file()).players[A].games === 2, 'l\'Elo général cumule tous les jeux');
const dr = ranked.record('duel', id(3), id(4), { now: NOW, draw: true });
ok(dr.rewards.w.amount === 40 && dr.rewards.l.amount === 40, 'nulle : 40 jetons chacun');
ok(T(duel.ratingText(r, A, B)).includes('Elo général') && T(duel.ratingText(r, A, B)).includes('💧CUM') && T(duel.ratingText(r, A, B)).includes('**+100**'), 'texte de fin : Elo général et jetons');

// ---- plafond par jour ----
const W = id(10);
let last = null;
for (let i = 0; i < 8; i++) last = ranked.record('duel', W, id(20 + i), { now: NOW });
ok(last.rewards.w.amount === 0 && eco.balance(W) === 1000 + 600 + 150, 'plafond de 600 jetons par jour et par joueur (le bonus de palier Argent est hors plafond)');
const nextDay = ranked.record('duel', W, id(40), { now: NOW + 24 * 3600 * 1000 });
ok(nextDay.rewards.w.amount === 100, 'le plafond repart le lendemain');

// ---- bonus de jeu (puissance 4 au-delà de quatre alignés) ----
const X = id(90); const extra = { elo: 10, cum: 100 };
const b1 = ranked.record('puissance4', X, id(91), { now: NOW, bonus: extra });
ok(b1.gain === 34 && b1.general.gain === 34 && b1.rewards.w.amount === 200 && T(b1.bonus) === T(extra), 'bonus : ajouté à l\'Elo du jeu, au général et aux jetons');
for (let i = 0; i < 3; i++) ranked.record('duel', X, id(92 + i), { now: NOW });
const b2 = ranked.record('puissance4', X, id(96), { now: NOW, bonus: extra });
ok(b2.rewards.w.amount === 100 && b2.bonus.cum === 0 && b2.bonus.elo === 10, 'bonus : les jetons restent sous le plafond du jour, et le résultat dit ce qui a été versé');

// ---- bonus de palier, une seule fois par saison ----
const P = id(50); const Q = id(51);
duel.save({ players: { [P]: { elo: 90, wins: 5, losses: 0, draws: 0, games: 12, streak: 5 }, [Q]: { elo: 90, wins: 5, losses: 0, draws: 0, games: 12, streak: 5 } }, pairs: {} }, games.byKey('puissance4').file());
const up = ranked.record('puissance4', P, Q, { now: NOW });
ok(up.after.w.name === 'Argent' && up.rewards.w.bonus === 150 && T(duel.ratingText(up, P, Q)).includes('+150'), 'passage Argent : 150 jetons de bonus');
duel.save({ players: { [P]: { elo: 95, wins: 6, losses: 0, draws: 0, games: 13, streak: 6 }, [Q]: { elo: 200, wins: 6, losses: 0, draws: 0, games: 13, streak: 6 } }, pairs: {} }, games.byKey('puissance4').file());
const down = ranked.record('puissance4', Q, P, { now: NOW });
ok(down.rewards.w.bonus === 0, 'pas de bonus en gagnant sans changer de palier');
duel.save({ players: { [P]: { elo: 98, wins: 6, losses: 0, draws: 0, games: 13, streak: 6 }, [Q]: { elo: 98, wins: 6, losses: 0, draws: 0, games: 13, streak: 6 } }, pairs: {} }, games.byKey('puissance4').file());
const again = ranked.record('puissance4', P, Q, { now: NOW + 3600_000 });
ok(again.after.w.name === 'Argent' && again.rewards.w.bonus === 0, 'le palier déjà récompensé cette saison ne repaie pas');
duel.save({ players: { [P]: { elo: 790, wins: 30, losses: 0, draws: 0, games: 30, streak: 6 }, [Q]: { elo: 790, wins: 30, losses: 0, draws: 0, games: 30, streak: 6 } }, pairs: { 'x:y': { day: '2026-12-01', n: 3 } } }, games.byKey('echecs').file());
const champ = ranked.record('echecs', P, Q, { now: NOW });
ok(champ.after.w.name === 'Champion' && champ.rewards.w.bonus === 1200, 'entrée dans le top 3 au-dessus de 800 (Champion) : bonus Diamant versé');
ok(Object.keys(duel.load(games.byKey('echecs').file()).pairs).length === 1, 'seuls les compteurs de duo du jour restent dans le fichier');

// ---- cas non classé ----
ok(ranked.record('duel', id(60), id(61), { now: NOW }).ranked === true, 'première partie classée');
for (let i = 0; i < 7; i++) ranked.record('duel', id(60), id(61), { now: NOW });
const capped = ranked.record('duel', id(60), id(61), { now: NOW });
ok(capped.ranked === false && !capped.rewards, 'plafond par duo atteint : ni Elo ni jetons');

// ---- saisons ----
ok(seasons.seasonKey(NOW) === '2026-12' && seasons.ensure(NOW) === null && seasons.current(NOW) === '2026-12', 'saison en cours : décembre 2026');
ok(seasons.nextSeasonStart(NOW) === Date.parse('2026-12-31T23:00:00Z') && seasons.seasonKey(Date.parse('2026-12-31T22:59:00Z')) === '2026-12' && seasons.seasonKey(Date.parse('2026-12-31T23:01:00Z')) === '2027-01', 'le mois change à minuit, heure de Paris');
const S = [id(70), id(71), id(72), id(73)];
duel.save({ players: {
  [S[0]]: { elo: 400, wins: 9, losses: 1, draws: 0, games: 10, streak: 3 },
  [S[1]]: { elo: 300, wins: 6, losses: 4, draws: 0, games: 10, streak: 0 },
  [S[2]]: { elo: 200, wins: 5, losses: 5, draws: 0, games: 10, streak: 0 },
  [S[3]]: { elo: 900, wins: 1, losses: 0, draws: 0, games: 1, streak: 1 },
}, pairs: {} }, games.byKey('echecs').file());
const before = [S[0], S[1], S[2], S[3]].map((x) => eco.balance(x));
const JAN = Date.parse('2027-01-03T12:00:00Z');
const closed = seasons.ensure(JAN);
ok(closed && closed.season === '2026-12' && seasons.current(JAN) === '2027-01' && seasons.ensure(JAN) === null, 'changement de mois : saison clôturée une seule fois');
ok(eco.balance(S[0]) === before[0] + 3000 && eco.balance(S[1]) === before[1] + 2000 && eco.balance(S[2]) === before[2] + 1000, 'podium des échecs : 3000 / 2000 / 1000 jetons');
ok(eco.balance(S[3]) === before[3], 'moins de 5 parties : pas de récompense');
ok(closed.prizes.filter((p) => p.game === 'general').length >= 1 && closed.games.echecs[0].id === S[3], 'podium du général récompensé, archive du top');
ok(Object.keys(duel.load(games.byKey('echecs').file()).players).length === 0 && Object.keys(duel.load(games.GENERAL.file()).players).length === 0, 'classements remis à zéro');
const pal = elo.leaderboardMessage('palmares', JAN);
ok(T(pal).includes('saison 2026-12') && T(pal).includes(`<@${S[0]}>`) && pal.allowed_mentions.parse.length === 0, 'palmarès : podiums de la saison terminée, sans ping');
ok(T(elo.profileMessage(S[0], null, JAN)).includes('2027-01'), 'profil : nouvelle saison affichée');
const jan = ranked.record('duel', id(80), id(81), { now: JAN });
ok(jan.rewards.w.amount === 100, 'les parties de la nouvelle saison comptent normalement');
const seasonsDoc = JSON.parse(fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8'));
ok(seasonsDoc.current === '2027-01' && seasonsDoc.archive.length === 1, 'archive conservée dans data/seasons.json');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ranked: ok');
