'use strict';
// Crash : courbe, point de crash, embarquement à plusieurs, encaisser, crash, crash immédiat, ×100, mises rendues au redémarrage.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const BANK = 1e9; // banque bien remplie : les gains sont payés en entier (plafond de la banque testé à part)
const crash = require('../src/crash');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const reset = () => { crash.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); eco.setBankForTests(BANK); };
const open = (userId, bet, extra = {}) => crash.open({ channelId: 'c1', userId, bet, now: NOW, ...extra });
const LAUNCH = NOW + crash.BOARD_MS;

// Courbe : ×2 toutes les 7 s.
ok(crash.multAt(0) === 1 && crash.multAt(7000) === 2 && crash.multAt(14_000) === 4 && crash.multAt(-5) === 1, 'multiplicateur : ×2 en 7 s, ×4 en 14 s');
ok(Math.abs(crash.msFor(2) - 7000) < 1e-6 && crash.msFor(1) === 0, 'temps pour un multiplicateur');
// Point de crash : P(≥ x) ≈ 0,97 / x.
ok(crash.crashPoint(() => 0) === 1 && crash.crashPoint(() => 0.5) === 1.94 && crash.crashPoint(() => 0.9999999) === crash.MAX_MULT, 'point de crash : immédiat, ×1,94, plafonné à ×100');
let wins = 0; let draws = 0; let n = 0;
for (let u = 0; u < 1; u += 0.0001) { n++; if (crash.crashPoint(() => u) >= 2) wins++; if (crash.crashPoint(() => u) <= 1) draws++; }
ok(Math.abs(wins / n - 0.485) < 0.01 && draws / n < 0.05, `≈ 48,5 % des manches passent ×2 (${(100 * wins / n).toFixed(1)} %), peu de crashs immédiats`);

// Embarquement
reset();
ok(open(A, -5).reason === 'bet' && open(A, 20_000).reason === 'bet', 'mise hors limites refusée');
let r = open(A, 100, { crash: 3 });
const g = r.game;
ok(r.ok && r.created && g.state === 'boarding' && eco.balance(A) === 900, 'manche ouverte, mise débitée');
ok(open(A, 100).reason === 'joined', 'déjà à bord');
ok(crash.open({ channelId: 'c2', userId: A, bet: 100, now: NOW }).reason === 'busy', 'une manche à la fois, même dans un autre salon');
r = open(B, 200);
ok(r.ok && !r.created && r.game === g && g.players.size === 2 && g.dirty, 'un autre joueur monte dans la même manche');
eco.debit(C, 950);
ok(open(C, 100).reason === 'funds', 'solde insuffisant refusé');
ok(crash.cash(g.id, A, NOW + 1000).reason === 'boarding', 'encaisser avant le décollage : impossible');
ok(crash.sweep(NOW + 1000).some((x) => x === g) && g.state === 'boarding', 'embarquement : message mis à jour (nouveau passager)');
g.dirty = false;

// Décollage puis encaissement
crash.sweep(LAUNCH);
ok(g.state === 'flying' && g.flyAt === LAUNCH && Math.abs(g.crashAt - (LAUNCH + crash.msFor(3))) < 1e-6, 'décollage à l\'heure');
ok(open(C, 10).reason === 'flying', 'en vol : on ne monte plus');
ok(crash.cash(g.id, C, LAUNCH + 1).reason === 'not_player', 'pas misé : pas d\'encaissement');
r = crash.cash(g.id, A, LAUNCH + 7000);
ok(r.ok && r.player.cashed === 2 && r.player.payout === 200 && eco.balance(A) === 1100, 'encaissé à ×2 : +100');
ok(crash.cash(g.id, A, LAUNCH + 8000).reason === 'already', 'une seule fois');
ok(crash.sweep(LAUNCH + 7100).includes(g), 'en vol : message rafraîchi');
ok(crash.nextEvent() === g.crashAt, 'prochain événement : le crash (minuterie à la milliseconde)');
r = crash.cash(g.id, B, g.crashAt + crash.GRACE_MS + 1);
ok(!r.ok && r.reason === 'crashed' && g.state === 'done' && eco.balance(B) === 800, 'clic après le crash et la tolérance : trop tard, mise perdue');
ok(crash.nextEvent() === null, 'plus d\'événement en attente');
ok(g.result.crash === 3 && !g.result.early && Object.keys(eco.load().pending).length === 0, 'manche réglée, mises libérées');
let m = crash.gameMessage(g, LAUNCH, () => 0);
ok(/Crash à ×3,00/.test(m.embeds[0].title) && m.components[0].components[0].custom_id === `cr:bet:${g.id}` && m.allowed_mentions.parse.length === 0, 'message de fin : crash et nouvelle manche');

// Nouvelle manche depuis le message de fin
r = crash.join(g.id, B, 50, null, LAUNCH + 60_000);
ok(r.ok && r.created && r.game !== g && r.game.channelId === 'c1', 'nouvelle manche dans le même salon');
ok(crash.betModal(g.id, B).components[0].components[0].value === '50', 'mise pré-remplie avec la dernière');

// Heure du clic chez Discord : un clic fait avant le crash compte même s'il arrive après ; un clic fait dans le quart de seconde
// qui suit le crash (pas encore affiché) est payé au point de crash ; une horloge douteuse retombe sur l'heure d'arrivée.
reset();
const q = open(A, 100, { crash: 2 }).game;
open(B, 100); open(C, 100);
ok(crash.nextEvent() === LAUNCH, 'prochain événement : le décollage');
crash.sweep(LAUNCH);
crash.sweep(q.crashAt);
ok(q.state === 'done' && q.dirty, 'crash réglé à l\'heure');
q.dirty = false;
r = crash.cash(q.id, A, q.crashAt + 400, q.crashAt - 1000);
ok(r.ok && !r.late && r.player.cashed === crash.multAt(q.crashAt - 1000 - q.flyAt) && q.dirty, 'clic fait avant le crash, arrivé après : payé à son multiplicateur');
r = crash.cash(q.id, B, q.crashAt + 700, q.crashAt + 200);
ok(r.ok && r.late && r.player.cashed === 2 && eco.balance(B) === 1100, 'clic dans la tolérance : payé au point de crash');
r = crash.cash(q.id, C, q.crashAt + 600, q.crashAt + 60_000);
ok(!r.ok && r.reason === 'crashed' && eco.balance(C) === 900, 'horloge douteuse (clic dans le futur) : heure d\'arrivée, trop tard');
m = crash.gameMessage(q);
ok(/✅ <@222222222222222222> ×2,00/.test(m.embeds[0].description) && /💥 <@333333333333333333>/.test(m.embeds[0].description), 'message de fin mis à jour avec les clics de justesse');

// Tout le monde encaisse : fin anticipée
reset();
const h = open(A, 100, { crash: 50 }).game;
crash.sweep(LAUNCH);
crash.cash(h.id, A, LAUNCH + 3500);
ok(h.state === 'done' && h.result.early, 'tout le monde a encaissé : fin sans attendre le crash');
ok(/ça allait crasher à ×50,00/.test(crash.gameMessage(h).embeds[0].title), 'fin anticipée : point de crash dévoilé');

// Crash immédiat
reset();
const i = open(A, 100, { crash: 1 }).game;
crash.sweep(LAUNCH);
ok(i.state === 'done' && eco.balance(A) === 900, 'crash immédiat au décollage');

// ×100 : ceux encore en vol sont payés ×100
reset();
const j = open(A, 100, { crash: crash.MAX_MULT }).game;
crash.sweep(LAUNCH);
crash.sweep(LAUNCH + crash.msFor(crash.MAX_MULT));
ok(j.state === 'done' && j.players.get(A).cashed === 100 && eco.balance(A) === 900 + 10_000, '×100 atteint : payé ×100');

// Encaissement auto : payé pile à son multiplicateur s'il passe avant le crash, à la minuterie ou au crash si elle a du retard.
reset();
ok(crash.parseAuto('2') === 2 && crash.parseAuto(' x1,5 ') === 1.5 && crash.parseAuto('×3') === 3 && crash.parseAuto('') === null && Number.isNaN(crash.parseAuto('beaucoup')), 'encaissement auto saisi : 2, x1,5, ×3, vide, illisible');
ok(open(A, 100, { auto: 1 }).reason === 'auto' && open(A, 100, { auto: 101 }).reason === 'auto' && open(A, 100, { auto: NaN }).reason === 'auto', 'encaissement auto hors limites refusé');
const au = open(A, 100, { crash: 3, auto: 2 }).game;
open(B, 100, { auto: 2.5 }); open(C, 100, { auto: 5 });
ok(/auto ×2,00/.test(crash.gameMessage(au, NOW).embeds[0].description), 'embarquement : encaissement auto affiché');
crash.sweep(LAUNCH);
ok(Math.abs(crash.nextEvent() - (LAUNCH + crash.msFor(2))) < 1e-6, 'prochain événement : le premier encaissement auto');
crash.sweep(LAUNCH + crash.msFor(2) + 1);
ok(au.players.get(A).cashed === 2 && eco.balance(A) === 1100 && au.players.get(B).cashed === null && au.state === 'flying', 'auto ×2 : payé pile ×2, les autres volent encore');
crash.sweep(au.crashAt + 2000); // minuterie en retard : ×2,5 passé avant le crash, payé quand même
ok(au.state === 'done' && au.players.get(B).cashed === 2.5 && eco.balance(B) === 1150 && au.players.get(C).cashed === null && eco.balance(C) === 900, 'au crash : auto ×2,5 payé, auto ×5 perdu');
ok(crash.betModal(au.id, B).components[1].components[0].value === '2,5', 'fenêtre de mise : dernier encaissement auto pré-rempli');
reset();
const al = open(A, 100, { crash: 50, auto: 2 }).game;
crash.sweep(LAUNCH);
crash.sweep(LAUNCH + crash.msFor(2));
ok(al.state === 'done' && al.result.early && eco.balance(A) === 1100, 'tous payés par l\'auto : fin sans attendre le crash');
reset();
const ac = open(A, 100, { crash: 50, auto: 2 }).game;
crash.sweep(LAUNCH);
r = crash.cash(ac.id, A, LAUNCH + 8000, LAUNCH + 7500);
ok(!r.ok && r.reason === 'already' && ac.players.get(A).cashed === 2, 'clic après l\'heure de l\'auto : l\'auto a déjà payé');
ok(crash.commandPayload().options[1].name === 'auto' && crash.commandPayload().options[1].type === 10, 'commande : option auto');

// Redémarrage : mises en cours rendues
reset();
open(A, 100); open(B, 300);
ok(eco.refundPending() === 2 && eco.balance(A) === 1000 && eco.balance(B) === 1000, 'mises en cours remboursées au démarrage');

// Messages
reset();
const k = open(A, 100, { crash: 5 }).game;
m = crash.gameMessage(k, NOW);
ok(/embarquement/.test(m.embeds[0].title) && m.components[0].components[0].custom_id === `cr:bet:${k.id}` && crash.BUTTON_RE.test(`cr:bet:${k.id}`), 'embarquement : bouton Miser');
crash.sweep(LAUNCH);
m = crash.gameMessage(k, LAUNCH + 7000);
ok(m.embeds[0].title === '🚀 ×2,00' && m.components[0].components[0].custom_id === `cr:cash:${k.id}` && /100 → 200/.test(m.embeds[0].description), 'en vol : multiplicateur et gain possible');
ok(crash.commandPayload().name === 'crash' && crash.commandPayload().dm_permission === false, 'commande /crash');
ok(crash.sweep(LAUNCH + 31 * 60_000 + 10_000).length >= 0 && crash.get(k.id) && crash.get(k.id).state === 'done', 'crash pendant l\'absence de minuterie : réglé au passage suivant');
crash.sweep(LAUNCH + 62 * 60_000);
ok(crash.get(k.id) === null, 'manche finie oubliée après 30 min');

// Bilan casino : enregistré quelques secondes après le crash (plus aucun clic tardif possible), une seule fois.
reset();
const cr = open(A, 100, { crash: 3 }).game;
open(B, 50);
crash.sweep(LAUNCH);
crash.cash(cr.id, A, LAUNCH + crash.msFor(2));
crash.sweep(LAUNCH + crash.msFor(3));
ok(!eco.casinoOf(A).crash, 'bilan casino : pas encore écrit juste après le crash');
crash.sweep(LAUNCH + crash.msFor(3) + 6_000);
crash.sweep(LAUNCH + crash.msFor(3) + 7_000);
const ca = eco.casinoOf(A).crash; const cb2 = eco.casinoOf(B).crash;
ok(ca && ca.games === 1 && ca.net === 100 && ca.mult === 2 && cb2.games === 1 && cb2.net === -50 && cb2.mult === 0, 'bilan casino de la manche : encaissé ×2, perdu au crash, une seule fois');

// Mise de 0 : une manche pour le fun, même sans $CUM.
reset();
eco.debit(C, 1000);
const z0 = open(C, 0, { crash: 3 }).game;
ok(z0 && eco.balance(C) === 0 && Object.keys(eco.load().pending).length === 0, 'mise de 0 : manche possible sans $CUM, rien de bloqué');
crash.sweep(LAUNCH);
r = crash.cash(z0.id, C, LAUNCH + 7000);
crash.sweep(LAUNCH + 60_000);
ok(r.ok && r.player.cashed === 2 && r.player.payout === 0 && eco.balance(C) === 0 && !eco.casinoOf(C).crash, 'mise de 0 : encaissé sans rien toucher, hors bilan casino');

// Banque cûm slayer : les mises perdues au crash lui reviennent, elle paie les gains, au plus ce qu'elle a ; un clic de
// justesse (mise déjà à la banque) n'est pas compté deux fois.
reset(); eco.setBankForTests(1000);
const bk = open(A, 100, { crash: 2 }).game;
open(B, 100);
crash.sweep(LAUNCH);
crash.sweep(bk.crashAt);
ok(bk.state === 'done' && eco.bank() === 1200, 'mises perdues au crash : à la banque');
r = crash.cash(bk.id, B, bk.crashAt + 300, bk.crashAt + 100);
ok(r.ok && r.late && r.player.payout === 200 && eco.bank() === 1000 && eco.balance(B) === 1100 && eco.balance(A) === 900, 'clic de justesse : payé par la banque, mise pas comptée deux fois');
// Ce que la banque peut payer : affiché à bord, encaissé d'office à ce multiplicateur ; banque vide : on ne monte pas.
reset(); eco.setBankForTests(0);
ok(open(A, 100).reason === 'bank' && eco.balance(A) === 1000, 'banque vide : embarquement refusé');
eco.setBankForTests(50);
const cp = open(A, 100, { crash: 10 }).game;
ok(cp.players.get(A).limit === 1.5 && /🏦 max ×1,50/.test(JSON.stringify(crash.gameMessage(cp, NOW).embeds)), 'à bord : maximum que la banque peut payer affiché');
crash.sweep(LAUNCH);
ok(crash.nextEvent() === LAUNCH + crash.msFor(1.5), 'prochain événement : l\'encaissement d\'office au maximum de la banque');
crash.sweep(LAUNCH + crash.msFor(1.5));
const cpa = cp.players.get(A);
ok(cpa.cashed === 1.5 && cpa.payout === 150 && !cpa.due && eco.bank() === 0 && eco.balance(A) === 1050 && cp.state === 'done', 'encaissé d\'office à ×1,50, payé en entier');
ok(/Encaissé d'office au maximum que la banque pouvait payer/.test(JSON.stringify(crash.gameMessage(cp).embeds)), 'fin de manche : encaissement d\'office par la banque affiché');
// Filet de sécurité : la banque vidée pendant le vol (autres joueurs), le gain est plafonné et la manche le dit.
reset(); eco.setBankForTests(1000);
const cq = open(A, 100, { crash: 10 }).game;
crash.sweep(LAUNCH);
eco.setBankForTests(0);
r = crash.cash(cq.id, A, LAUNCH + crash.msFor(2));
ok(r.ok && r.player.payout === 100 && r.player.due === 200 && /n'avait pas assez/.test(JSON.stringify(crash.gameMessage(cq).embeds)), 'banque vidée pendant le vol : gain plafonné, affiché');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ok crash');
