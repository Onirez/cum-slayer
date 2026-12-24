'use strict';
// Réflexe : signal, faux signal, clic trop tôt (éliminé), podium, partie solo sans récompense, personne, rejouer, points
// et plafond quotidien de ROY des jeux à plusieurs (src/party_scores.js).
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reflexe-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.PARTY_SCORES_FILE = path.join(tmp, 'party.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const partyScores = require('../src/party_scores');
const reflexe = require('../src/reflexe');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };

// Sans faux signal : attente de 3 + 0,5 × 7 = 6,5 s.
let g = reflexe.start({ channelId: 'c1', hostId: A, now: NOW, rand: seq(0.5, 0.9) }).game;
ok(g.state === 'wait' && g.goAt === NOW + 6500 && g.fakeAt === null, 'manche lancée, signal dans 6,5 s');
ok(reflexe.start({ channelId: 'c1', hostId: B, now: NOW }).reason === 'busy', 'une manche à la fois par salon');
let m = reflexe.gameMessage(g);
ok(m.components[0].components[0].custom_id === `rx:early:${g.id}` && m.components[0].components[0].style === 2, 'bouton gris « Attends… »');
let r = reflexe.click(g.id, C, 'early', NOW + 1000);
ok(r.ok && r.early && g.out.has(C) && g.dirty, 'clic trop tôt : éliminé');
ok(reflexe.click(g.id, C, 'go', NOW + 7000).reason === 'out', 'éliminé : plus de clic');
ok(/Trop tôt : <@333333333333333333>/.test(reflexe.gameMessage(g).embeds[0].description), 'éliminés affichés');
g.dirty = false;
ok(reflexe.sweep(NOW + 6000).length === 0 && g.state === 'wait', 'avant le signal : rien');
ok(reflexe.sweep(NOW + 6500).includes(g) && g.state === 'go' && g.signaledAt === NOW + 6500, 'signal vert');
m = reflexe.gameMessage(g);
ok(m.components[0].components[0].custom_id === `rx:go:${g.id}` && m.components[0].components[0].style === 3, 'bouton vert « CLIQUE ! »');
r = reflexe.click(g.id, A, 'go', NOW + 6812);
ok(r.ok && r.place === 1 && r.ms === 312, 'premier clic : 0,312 s');
ok(reflexe.click(g.id, A, 'go', NOW + 6900).reason === 'already', 'un seul clic par personne');
// Bouton gris cliqué alors que le vert était déjà parti : c'est le bouton cliqué qui compte.
ok(reflexe.click(g.id, B, 'early', NOW + 6900).early, 'bouton gris cliqué après le signal : éliminé quand même');
reflexe.sweep(NOW + 6812 + reflexe.WINDOW_MS);
ok(g.state === 'done' && g.result.winner.id === A && g.result.players === 3, 'fin après la fenêtre de 1,5 s');
ok(g.result.award && g.result.award.points === 1 && g.result.award.roy === 30 && eco.balance(A) === 1030, 'gagnant : 1 point et 30 ROY');
m = reflexe.resultMessage(g, () => 0);
ok(/0,312 s/.test(m.embeds[0].title) && /🥇 <@111111111111111111>/.test(m.embeds[0].description) && /🏅 Classement : 🥇/.test(m.embeds[0].description), 'podium, temps et classement');
ok(m.components[0].components[0].custom_id === `rx:again:${g.id}` && m.allowed_mentions.parse.length === 0, 'bouton Rejouer, aucun ping');
ok(reflexe.click(g.id, B, 'go', NOW + 9000).reason === 'gone', 'manche finie : clic refusé');

// Rejouer : partie solo, pas de récompense.
r = reflexe.again(g.id, B, NOW + 20_000, seq(0, 0.9));
const s = r.game;
ok(r.ok && s.channelId === 'c1' && s.hostId === B, 'rejouer dans le même salon');
reflexe.sweep(s.goAt);
reflexe.click(s.id, B, 'go', s.goAt + 250);
reflexe.sweep(s.goAt + 250 + reflexe.WINDOW_MS);
ok(s.result.winner.id === B && s.result.award === null && eco.balance(B) === 1000, 'partie solo : ni point ni ROY');
ok(/Partie solo/.test(reflexe.resultMessage(s).embeds[0].description), 'partie solo expliquée');

// Personne ne clique
const q = reflexe.start({ channelId: 'c2', hostId: A, now: NOW, rand: seq(0, 0.9) }).game;
reflexe.sweep(q.goAt);
reflexe.sweep(q.goAt + reflexe.NO_CLICK_MS);
ok(q.state === 'done' && q.result.winner === null && /personne/.test(reflexe.resultMessage(q).embeds[0].title), 'personne n\'a cliqué');

// Faux signal (bleu) entre le départ et le vrai signal.
const f = reflexe.start({ channelId: 'c3', hostId: A, now: NOW, rand: seq(1 - 1e-9, 0.1, 0.5) }).game;
ok(f.fakeAt !== null && f.fakeAt >= NOW + 1500 && f.fakeAt <= f.goAt - 1500, 'faux signal programmé');
reflexe.sweep(f.fakeAt);
ok(f.state === 'fake' && reflexe.gameMessage(f).components[0].components[0].custom_id === `rx:early:${f.id}`, 'faux signal : cliquer élimine');
reflexe.sweep(f.goAt);
ok(f.state === 'go', 'puis le vrai signal');

// Plafond quotidien des ROY (300) partagé par les jeux à plusieurs ; les points continuent.
const big = partyScores.award('reflexe', [{ id: C, points: 5, roy: 1000 }], NOW);
ok(big[0].roy === partyScores.DAILY_CAP && eco.balance(C) === 1000 + partyScores.DAILY_CAP, 'ROY plafonnés à 300 par jour');
const more = partyScores.award('quiadit', [{ id: C, points: 2, roy: 40 }], NOW);
ok(more[0].roy === 0 && more[0].points === 2, 'plafond commun à tous les jeux à plusieurs');
ok(partyScores.award('quiadit', [{ id: C, points: 1, roy: 40 }], NOW + 24 * 3600 * 1000)[0].roy === 40, 'le plafond repart le lendemain');
partyScores.award('quiadit', [{ id: C, points: 1, roy: 0 }], Date.parse('2027-01-02T12:00:00Z'));
ok(partyScores.top('quiadit')[0].points === 4 && partyScores.top('reflexe')[0].id === C, 'points gardés d\'un mois à l\'autre');
ok(reflexe.commandPayload().name === 'reflexe' && reflexe.BUTTON_RE.test('rx:go:0123abcd'), 'commande /reflexe');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ok reflexe');
