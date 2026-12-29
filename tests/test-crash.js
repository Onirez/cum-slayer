'use strict';
// Crash : courbe, point de crash, embarquement à plusieurs, encaisser, crash, crash immédiat, ×100, mises rendues au redémarrage.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const BANK = 1e9; // banque bien remplie : les gains sont payés en entier (plafond de la banque testé à part)
const crash = require('../src/crash');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const reset = () => { crash.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank: BANK }); };
const open = (userId, bet, extra = {}) => crash.open({ channelId: 'c1', userId, bet, now: NOW, ...extra });
const LAUNCH = NOW + crash.BOARD_MS;
// Image du vol (ou du crash) affichée chez Discord à l'heure at : les clics la comptent SEEN_MS plus tard.
const see = (game, at) => { crash.render(game, at); if (game.view) game.view.at = at; };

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
cash.credit(C, -950);
ok(open(C, 100).reason === 'funds', 'solde insuffisant refusé');
ok(crash.cash(g.id, A, NOW + 1000).reason === 'boarding', 'encaisser avant le décollage : impossible');
ok(crash.sweep(NOW + 1000).some((x) => x === g) && g.state === 'boarding', 'embarquement : message mis à jour (nouveau passager)');
g.dirty = false;

// Décollage puis encaissement
crash.sweep(LAUNCH);
ok(g.state === 'flying' && g.flyAt === LAUNCH && Math.abs(g.crashAt - (LAUNCH + crash.msFor(3))) < 1e-6, 'décollage à l\'heure');
ok(open(C, 10).reason === 'flying', 'en vol : on ne monte plus');
ok(crash.cash(g.id, C, LAUNCH + 1).reason === 'not_player', 'pas misé : pas d\'encaissement');
see(g, LAUNCH + 7000);
r = crash.cash(g.id, A, LAUNCH + 7000 + crash.SEEN_MS);
ok(r.ok && r.player.cashed === 2 && r.player.payout === 200 && eco.balance(A) === 1100, 'encaissé à ×2 : +100');
ok(crash.cash(g.id, A, LAUNCH + 8000).reason === 'already', 'une seule fois');
ok(crash.sweep(LAUNCH + 7100).includes(g), 'en vol : message rafraîchi');
ok(crash.nextEvent() === g.crashAt, 'prochain événement : le crash (minuterie à la milliseconde)');
see(g, g.crashAt);
r = crash.cash(g.id, B, g.crashAt + crash.LATE_MS);
ok(!r.ok && r.reason === 'crashed' && g.state === 'done' && eco.balance(B) === 800, 'crash affiché depuis LATE_MS : trop tard, mise perdue');
ok(crash.nextEvent() === g.crashAt + crash.CLOSE_MS, 'prochain événement : la fin des clics tardifs');
ok(g.result.crash === 3 && !g.result.early && Object.keys(eco.load().pending).length === 0, 'manche réglée, mises libérées');
ok(crash.history()[0] === 3 && crash.gameMessage(g, LAUNCH, () => 0).embeds[0].description.includes('Derniers : ×3,00'), 'historique : le crash de la manche finie');
let m = crash.gameMessage(g, LAUNCH, () => 0);
let bt = m.components[0].components;
ok(bt[0].disabled && bt[0].custom_id === `cr:bet:${g.id}` && bt[1].custom_id === `cr:cash:${g.id}` && !bt[1].disabled, 'juste après le crash : « Encaisser » reste là, en second, « Nouvelle manche » attend');
g.dirty = false;
ok(!crash.sweep(g.crashAt + crash.CLOSE_MS - 1).includes(g) && crash.sweep(g.crashAt + crash.CLOSE_MS).includes(g) && g.closed, 'puis le message final part');
ok(crash.nextEvent() === null, 'plus d\'événement en attente');
m = crash.gameMessage(g, LAUNCH, () => 0); bt = m.components[0].components;
ok(bt.length === 1 && !bt[0].disabled, 'message final : « Nouvelle manche » seul');
ok(/Crash à ×3,00/.test(m.embeds[0].title) && m.components[0].components[0].custom_id === `cr:bet:${g.id}` && m.allowed_mentions.parse.length === 0, 'message de fin : crash et nouvelle manche');

// Nouvelle manche depuis le message de fin
r = crash.join(g.id, B, 50, null, LAUNCH + 60_000);
ok(r.ok && r.created && r.game !== g && r.game.channelId === 'c1', 'nouvelle manche dans le même salon');
ok(crash.betModal(g.id, B).components[0].components[0].value === '50', 'mise pré-remplie avec la dernière');

// On encaisse ce qui est affiché : le crash n'est compté qu'une fois affiché, et un clic déjà parti à ce moment-là est payé à la
// dernière image du vol ; une horloge douteuse retombe sur l'heure d'arrivée.
reset();
const q = open(A, 100, { crash: 2 }).game;
open(B, 100); open(C, 100);
ok(crash.nextEvent() === LAUNCH, 'prochain événement : le décollage');
crash.sweep(LAUNCH);
see(q, LAUNCH + 5500); see(q, LAUNCH + 6500);
const [v1, v2] = q.views.map((v) => v.mult);
crash.sweep(q.crashAt);
ok(q.state === 'done' && q.dirty, 'crash réglé à l\'heure');
crash.render(q, q.crashAt); q.dirty = false; // image du crash envoyée, pas encore affichée
r = crash.cash(q.id, A, q.crashAt + 400, LAUNCH + 6500 + crash.SEEN_MS - 1);
ok(r.ok && r.player.cashed === v1 && q.dirty, 'image tout juste affichée : le clic visait la précédente');
r = crash.cash(q.id, B, q.crashAt + 700, q.crashAt + 600);
ok(r.ok && r.late && r.player.cashed === v2 && v2 === 1.9 && eco.balance(B) === 1090, `crash passé mais pas affiché : payé ce qui était à l'écran (×${v2})`);
q.over.at = q.crashAt + 650;
r = crash.cash(q.id, C, q.crashAt + 650 + crash.LATE_MS, q.crashAt + 60_000);
ok(!r.ok && r.reason === 'crashed' && eco.balance(C) === 900, 'horloge douteuse (clic dans le futur) : heure d\'arrivée, trop tard');
m = crash.gameMessage(q);
ok(/✅ <@222222222222222222> ×1,90/.test(m.embeds[0].description) && /💥 <@333333333333333333>/.test(m.embeds[0].description), 'message de fin mis à jour avec les clics de justesse');

// Le crash tombe au changement d'image, jamais entre deux ; affichage jamais confirmé : on n'attend pas plus de HANG_MS.
reset();
const fr = open(A, 100, { crash: 2 }).game;
open(B, 100);
crash.sweep(LAUNCH);
fr.message = { id: 'x' }; fr.route = {}; fr.shownAt = fr.crashAt - 200; fr.dirty = false;
ok(crash.nextEvent() === fr.shownAt + crash.FRAME_MS && !crash.sweep(fr.crashAt + 1).length && fr.state === 'flying', 'crash entre deux images : montré à la suivante');
crash.sweep(fr.shownAt + crash.FRAME_MS);
ok(fr.state === 'done' && fr.result.crash === 2, 'image suivante : le crash');
ok(crash.cash(fr.id, A, fr.endedAt + crash.HANG_MS + crash.LATE_MS).reason === 'crashed' && crash.cash(fr.id, B, fr.endedAt + 5_000).ok, 'affichage du crash non confirmé : clics payés 10 s au plus');
fr.route = null; fr.state = 'flying'; fr.shownAt = LAUNCH;
ok(crash.nextEvent() === fr.crashAt || crash.nextEvent() === LAUNCH + crash.SLOW_FRAME_MS, 'sans voie rapide : une image par seconde');

// Tout le monde encaisse : fin anticipée
reset();
const h = open(A, 100, { crash: 50 }).game;
crash.sweep(LAUNCH);
crash.cash(h.id, A, LAUNCH + 3500);
ok(h.state === 'done' && h.result.early, 'tout le monde a encaissé : fin sans attendre le crash');
ok(crash.gameMessage(h).embeds[0].title === '🛬 Tous encaissés' && /^La fusée allait crasher à \*\*×50,00\*\*\n/.test(crash.gameMessage(h).embeds[0].description), 'fin anticipée : point de crash dévoilé');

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
ok(eco.open() === 2 && eco.balance(A) === 1000 && eco.balance(B) === 1000, 'mises en cours remboursées au démarrage');

// Messages
reset();
const k = open(A, 100, { crash: 5 }).game;
m = crash.gameMessage(k, NOW);
ok(/embarquement/.test(m.embeds[0].title) && m.components[0].components[0].custom_id === `cr:bet:${k.id}` && crash.BUTTON_RE.test(`cr:bet:${k.id}`), 'embarquement : bouton Miser');
crash.sweep(LAUNCH);
m = crash.gameMessage(k, LAUNCH + 7000);
ok(m.embeds[0].title === '🚀 ×2,00' && m.components[0].components[0].custom_id === `cr:cash:${k.id}` && /100 → 200 ROY/.test(m.embeds[0].description), 'en vol : multiplicateur et gain possible');
ok(crash.commandPayload().name === 'crash' && crash.commandPayload().dm_permission === false, 'commande /crash');
ok(crash.sweep(LAUNCH + 31 * 60_000 + 10_000).length >= 0 && crash.get(k.id) && crash.get(k.id).state === 'done', 'crash pendant l\'absence de minuterie : réglé au passage suivant');
crash.sweep(LAUNCH + 62 * 60_000);
ok(crash.get(k.id) === null, 'manche finie oubliée après 30 min');

// Bilan casino : enregistré quelques secondes après le crash (plus aucun clic tardif possible), une seule fois.
reset();
const cr = open(A, 100, { crash: 3 }).game;
open(B, 50);
crash.sweep(LAUNCH);
see(cr, LAUNCH + crash.msFor(2));
crash.cash(cr.id, A, LAUNCH + crash.msFor(2) + crash.SEEN_MS);
crash.sweep(LAUNCH + crash.msFor(3));
ok(!eco.casinoOf(A).crash, 'bilan casino : pas encore écrit juste après le crash');
crash.sweep(LAUNCH + crash.msFor(3) + crash.STATS_MS);
crash.sweep(LAUNCH + crash.msFor(3) + crash.STATS_MS + 1_000);
const ca = eco.casinoOf(A).crash; const cb2 = eco.casinoOf(B).crash;
ok(ca && ca.games === 1 && ca.net === 100 && ca.mult === 2 && cb2.games === 1 && cb2.net === -50 && cb2.mult === 0, 'bilan casino de la manche : encaissé ×2, perdu au crash, une seule fois');

// Manche commune à Discord et au site.
reset();
const W = crash.WEB;
let sh = open(A, 100, { crash: 3 }).game;
r = open(B, 100, { channelId: W });
ok(r.ok && !r.created && r.game === sh && sh.web && sh.players.get(B).web && !sh.players.get(A).web, 'manche lancée sur Discord : le site monte dans la même');
ok(/<@222222222222222222> 🌐/.test(crash.gameMessage(sh, NOW).embeds[0].description), 'passager du site signalé dans le salon');
ok(open(A, 100, { channelId: W }).reason === 'joined', 'déjà à bord depuis Discord');
r = open(C, 100, { channelId: 'c2' });
ok(r.ok && r.created && !r.game.web && crash.of(C) !== sh, 'autre salon : sa propre manche, pas mélangée');
reset();
sh = open(A, 100, { crash: 3, channelId: W }).game;
r = open(B, 100);
ok(r.ok && !r.created && r.game === sh && sh.channelId === 'c1' && !sh.message, 'manche lancée sur le site : /crash y monte, elle s\'affiche dans le salon');
ok(open(C, 100).game === sh && open(C, 100).reason === 'joined', 'et le salon continue avec elle');
reset();
sh = open(A, 100, { crash: 3, channelId: W }).game;
crash.sweep(LAUNCH);
r = open(B, 100);
ok(r.ok && r.created && r.game !== sh, 'manche du site déjà en vol : le salon ouvre la sienne, sans attendre');
r = open(A, 100, { channelId: 'c3' });
ok(r.reason === 'joined' && r.game === sh && sh.channelId === 'c3', 'déjà à bord sur le site : /crash affiche la manche dans le salon');
// Crash d'une manche commune : Discord le montre à son heure, le site WEB_LATE_MS après, et personne n'encaisse après l'avoir vu.
const shared = (point = 3) => {
  reset();
  const x = open(A, 100, { crash: point }).game;
  open(B, 100, { channelId: W }); open(C, 100);
  crash.sweep(LAUNCH);
  x.message = { id: 'x' }; x.route = {};
  see(x, x.crashAt - 300); x.shownAt = x.crashAt - 300; x.dirty = false;
  return x;
};
sh = shared();
ok(crash.nextEvent() === sh.crashAt && crash.sweep(sh.crashAt).includes(sh), 'quelqu\'un sur le site : Discord montre le crash à son heure');
m = crash.render(sh, sh.crashAt);
ok(/Crash à ×3,00/.test(m.embeds[0].title) && sh.state === 'flying' && sh.over, 'image du crash envoyée, manche pas encore réglée (rien ne fuit vers le site)');
sh.over.at = sh.crashAt + 250; sh.dirty = false;
ok(!crash.sweep(sh.crashAt + 100).length && crash.nextEvent() === sh.crashAt + crash.WEB_LATE_MS, 'plus d\'image en attendant l\'annonce sur le site');
r = crash.cashWeb(sh.id, B, 2.98, sh.crashAt + 150);
ok(r.ok && r.player.cashed === 2.98 && sh.state === 'flying', 'clic du site parti juste avant le crash : payé');
crash.sweep(sh.crashAt + crash.WEB_LATE_MS);
ok(sh.state === 'done' && !sh.closed, 'annoncé sur le site : manche réglée, Discord attend encore les clics en route');
r = crash.cash(sh.id, A, sh.crashAt + 640, sh.crashAt + 600);
ok(r.ok && r.late && r.player.cashed === sh.views.at(-1).mult, 'joueur de Discord : clic payé tant que le crash vient à peine de s\'afficher');
ok(crash.cash(sh.id, C, sh.crashAt + 700, sh.crashAt + 250 + crash.LATE_MS).reason === 'crashed', 'puis plus rien');
sh = shared();
crash.viewing(A, true);
crash.render(sh, sh.crashAt); // affichage sur Discord en retard : seul celui qui regarde aussi le site est limité
crash.sweep(sh.crashAt + crash.WEB_LATE_MS);
ok(crash.cash(sh.id, A, sh.crashAt + 1000, sh.crashAt + crash.WEB_LATE_MS + crash.LATE_MS).reason === 'crashed', 'Discord lent, page du site ouverte : pas d\'encaissement après y avoir vu le crash');
ok(crash.cash(sh.id, C, sh.crashAt + 1000, sh.crashAt + 900).ok, 'Discord lent, sans le site : payé comme avant');
crash.viewing(A, false);
sh = shared();
ok(crash.cash(sh.id, A, sh.crashAt + 50, sh.crashAt + 20).ok && sh.state === 'flying', 'clic sur Discord entre le crash et l\'annonce du site : payé sans rien annoncer');
r = crash.cash(sh.id, B, sh.crashAt + 60, sh.crashAt + 30);
ok(r.ok, 'monté à bord sur le site, encaissé avec le bouton de Discord');

// Mise de 0 : une manche pour le fun, même sans ROY.
reset();
cash.credit(C, -1000);
const z0 = open(C, 0, { crash: 3 }).game;
ok(z0 && eco.balance(C) === 0 && Object.keys(eco.load().pending).length === 0, 'mise de 0 : manche possible sans ROY, rien de bloqué');
crash.sweep(LAUNCH);
see(z0, LAUNCH + 7000);
r = crash.cash(z0.id, C, LAUNCH + 7000 + crash.SEEN_MS);
crash.sweep(LAUNCH + 60_000);
ok(r.ok && r.player.cashed === 2 && r.player.payout === 0 && eco.balance(C) === 0 && !eco.casinoOf(C).crash, 'mise de 0 : encaissé sans rien toucher, hors bilan casino');

// Banque du Royaume : les mises perdues au crash lui reviennent, elle paie les gains, au plus ce qu'elle a ; un clic de
// justesse (mise déjà à la banque) n'est pas compté deux fois.
reset(); cash.setBank(2000);
const bk = open(A, 100, { crash: 2 }).game;
open(B, 100);
crash.sweep(LAUNCH);
see(bk, LAUNCH + 6500);
crash.sweep(bk.crashAt);
ok(bk.state === 'done' && eco.bank() === 2200, 'mises perdues au crash : à la banque');
r = crash.cash(bk.id, B, bk.crashAt + 300, bk.crashAt + 100);
ok(r.ok && r.late && r.player.payout === 190 && eco.bank() === 2010 && eco.balance(B) === 1090 && eco.balance(A) === 900, 'clic de justesse : payé par la banque, mise pas comptée deux fois');
// Ce que la banque peut payer : affiché à bord, encaissé d'office à ce multiplicateur ; banque vide : on ne monte pas.
reset(); cash.setBank(0);
ok(open(A, 100).reason === 'bank' && eco.balance(A) === 1000, 'banque vide : embarquement refusé');
cash.setBank(500); // 10 % au plus : 50 de gain
const cp = open(A, 100, { crash: 10 }).game;
ok(cp.players.get(A).limit === 1.5 && /🏦 max ×1,50/.test(JSON.stringify(crash.gameMessage(cp, NOW).embeds)), 'à bord : maximum que la banque peut payer affiché');
crash.sweep(LAUNCH);
ok(crash.nextEvent() === LAUNCH + crash.msFor(1.5), 'prochain événement : l\'encaissement d\'office au maximum de la banque');
crash.sweep(LAUNCH + crash.msFor(1.5));
const cpa = cp.players.get(A);
ok(cpa.cashed === 1.5 && cpa.payout === 150 && !cpa.due && eco.bank() === 450 && eco.balance(A) === 1050 && cp.state === 'done', 'encaissé d\'office à ×1,50, payé en entier');
ok(/Encaissé d'office au maximum que la banque pouvait payer/.test(JSON.stringify(crash.gameMessage(cp).embeds)), 'fin de manche : encaissement d\'office par la banque affiché');
// Filet de sécurité : la banque vidée pendant le vol (autres joueurs), le gain est plafonné et la manche le dit.
reset(); cash.setBank(2000);
const cq = open(A, 100, { crash: 10 }).game;
crash.sweep(LAUNCH);
cash.setBank(0);
see(cq, LAUNCH + crash.msFor(2));
r = crash.cash(cq.id, A, LAUNCH + crash.msFor(2) + crash.SEEN_MS);
ok(r.ok && r.player.payout === 100 && r.player.due === 200 && /n'avait pas assez/.test(JSON.stringify(crash.gameMessage(cq).embeds)), 'banque vidée pendant le vol : gain plafonné, affiché');

// La courbe en emojis, une fois publiés : 6 lignes de 9 cases au-dessus des passagers, l'explosion au crash, et 20 passagers
// tiennent encore dans la limite de Discord.
{
  const emojis = require('../src/app_emojis');
  emojis.set(crash.EMOJI_KEYS.map((name, i) => ({ name, id: String(1000000000000000000n + BigInt(i)) })));
  const players = new Map([...Array(20).keys()].map((i) => { const id = String(100000000000000000n + BigInt(i)); return [id, { id, bet: 10000, cashed: null, payout: 0, auto: null, limit: null }]; }));
  const fly = crash.gameMessage({ id: 'aaaaaaaa', state: 'flying', flyAt: 0, crash: 100, players }, 20_000).embeds[0].description;
  const rows = fly.split('\n').slice(0, 6);
  ok(rows.every((r) => [...r.matchAll(/<a?:k\w+:\d+>/g)].length === 9) && rows.join('').includes(':kf:') && fly.length < 4000, 'en vol : la courbe et la fusée, dans la limite');
  const end = crash.gameMessage({ id: 'aaaaaaaa', state: 'done', crash: 3, players, result: { crash: 3, early: false }, closed: true }).embeds[0].description;
  ok(end.includes(':kb:') && end.includes(':ktr:') && !end.includes(':kf:'), 'crash : explosion et courbe rouge');
  emojis.set([]);
}

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ok crash');
