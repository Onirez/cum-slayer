'use strict';
// /elo : l'Elo d'un membre sur tous les jeux classés, top 10 par jeu, commande unique.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'elo-'));
process.env.DATA_DIR = path.dirname(path.join(tmp, 'duel.json'));
process.env.DUEL_FILE = path.join(tmp, 'duel.json');
process.env.ECHECS_FILE = path.join(tmp, 'echecs.json');
const duel = require('../src/duel');
const elo = require('../src/elo');
const ranked = require('../src/ranked');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const T = (m) => JSON.stringify(m);
const A = '111111111111111111';
const B = '222222222222222222';
const C = '333333333333333333';

ok(T(elo.profileMessage(A)).includes('aucun jeu classé') && !elo.profileMessage(A).embeds[0].fields, 'aucun jeu : message clair');
ok(T(elo.leaderboardMessage('duel')).includes('Aucun duel classé') && T(elo.leaderboardMessage('duel')).includes('Pierre-feuille-ciseaux') && T(elo.leaderboardMessage('echecs')).includes('Aucune partie classée'), 'top 10 vide, par jeu');

duel.recordResult(A, B, Date.now(), process.env.DUEL_FILE);
let m = elo.profileMessage(A);
ok(m.embeds[0].fields.length === 1 && m.embeds[0].fields[0].name.includes('Pierre-feuille-ciseaux') && T(m).includes('Elo') && T(m).includes('1V · 0D'), 'duel seul : une ligne Duel');
duel.recordResult(A, C, Date.now(), process.env.ECHECS_FILE, true);
m = elo.profileMessage(A);
ok(m.embeds[0].fields.length === 2 && m.embeds[0].fields[1].name.includes('Échecs') && T(m).includes('0V · 1N · 0D'), 'duel + échecs : une ligne par jeu, nulles comptées aux échecs');
ok(elo.profileMessage(C).embeds[0].fields.length === 1 && elo.profileMessage(B).embeds[0].fields.length === 1, 'chacun ne voit que ses jeux');
ok(T(elo.leaderboardMessage('echecs')).includes('Classement') && T(elo.leaderboardMessage('echecs')).includes(`<@${A}>`) && elo.leaderboardMessage('echecs').allowed_mentions.parse.length === 0, 'top 10 des échecs, sans ping');
ok(T(elo.leaderboardMessage('inconnu')).includes('Pierre-feuille-ciseaux'), 'jeu inconnu : repli sur le duel');
ok(T(elo.leaderboardMessage('echecs')).includes('0V/1N/0D') && T(elo.leaderboardMessage('duel')).includes('1V/0D'), 'classement : nulles affichées pour les jeux qui en ont');
// Elo général, saison, palmarès
ranked.record('echecs', B, C);
m = elo.profileMessage(B);
ok(m.embeds[0].fields[0].name.includes('Général') && T(m).includes('Saison') && m.embeds[0].fields.length >= 2, 'profil : Elo général en premier, saison affichée');
ok(T(elo.leaderboardMessage('general')).includes('Général') && T(elo.leaderboardMessage('general')).includes(`<@${B}>`), 'top 10 du général');
ok(T(elo.leaderboardMessage('palmares')).includes('Aucune saison terminée'), 'palmarès vide avant la première saison');
const cmd = elo.commandPayload();
ok(cmd.name === 'elo' && cmd.dm_permission === false && cmd.options[0].name === 'membre' && cmd.options[1].choices.length === elo.GAMES.length + 2 && cmd.options[1].choices.some((c) => c.value === 'general') && cmd.options[1].choices.some((c) => c.value === 'palmares'), 'commande unique : membre + classement (jeux, général, palmarès)');

// Membres partis (src/on_server.js) : hors du classement et sans place, leurs scores restent dans le fichier.
const onServer = require('../src/on_server');
const partyScores = require('../src/party_scores');
partyScores.award('reflexe', [{ id: A, points: 3, jetons: 0 }, { id: B, points: 1, jetons: 0 }]);
onServer.set((id) => id !== A);
const board = T(elo.leaderboardMessage('duel'));
ok(!board.includes(A) && board.includes(B) && !duel.ladder(duel.load(process.env.DUEL_FILE)).some((p) => p.id === A) && duel.load(process.env.DUEL_FILE).players[A], 'membre parti : hors du classement, scores gardés');
ok(!T(elo.profileMessage(A)).includes('#') && partyScores.top('reflexe').map((r) => r.id).join() === B, 'membre parti : pas de place dans son profil, hors des points de saison');
onServer.set(null);
ok(T(elo.leaderboardMessage('duel')).includes(A) && partyScores.top('reflexe')[0].id === A, 'il revient : de nouveau classé');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('elo: ok');
