'use strict';
// /mines, /crash, /roulette, /poker, /reflexe, /qui-a-dit, /roy et /braquage de bout en bout avec un faux client : lancement, boutons, fenêtre de mise, refus privés.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jeux-h-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.USERMEM_DIR = path.join(tmp, 'users');
const { txt, buttons, classic, rows } = require('./v2-view');
const { createSlash } = require('../src/slash_handlers');
const eco = require('../src/economy');
const cash = eco.useLocal({ bank: 1e9 }); // caisse en mémoire, banque bien remplie : les parties ne sont pas refusées
const mines = require('../src/mines');
const pont = require('../src/pont');
const crash = require('../src/crash');
const roulette = require('../src/roulette');
const poker = require('../src/poker');
const reflexe = require('../src/reflexe');
const quiadit = require('../src/quiadit');
const usermem = require('../src/usermem');
const duel = require('../src/duel');

// Sous un solde, « Courbe » reste toujours : plus aucun autre bouton.
const onlyCurve = (m) => buttons(m).every((b) => /^cum:(courbe:|boutique$|vue:|solde:)/.test(b.custom_id));
(async () => {
  const client = new EventEmitter();
  client.user = { id: '999' };
  const logs = [];
  const noop = () => {};
  const slashApi = createSlash({
    client, log: (l) => logs.push(l), allowedGuilds: new Set(['1']), rafaleState: {}, webhookConfigured: () => false, postWebhook: noop,
    modelSwitch: { isActive: () => false }, channelInAgents: () => false, USERMEM_AUTHOR_LIMIT: 1, USERMEM_OTHER_LIMIT: 1, USERMEM_HINT: '',
    USERMEM_ENABLED: false, RECENT_LIMIT: 1, toRecentItem: noop, stopConversation: noop, startTypingLoop: noop, silence: {}, shrinkPayload: (p) => p,
    readActiveSkills: () => [], modelProvenance: {}, logPayload: noop, localTs: () => '', loadActiveSkills: () => [], compactGuildInfo: () => ({}),
  });
  const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
  const until = async (seen) => { for (let i = 0; i < 100 && !seen(); i++) await wait(); }; // 3 s au plus : la CI peut être lente
  const edits = [];
  const privates = []; // réponses privées modifiées après coup
  const deleted = [];
  const msgObj = (id) => ({ id, edit: async (o) => { edits.push(classic(o)); }, delete: async () => { deleted.push(id); } });
  const message = msgObj('m0');
  const out = [];
  const last = () => out[out.length - 1];
  const guild = { members: { cache: new Map() }, channels: { cache: new Map() }, roles: { everyone: {} } };
  const base = (user, channelId = 'c1') => ({
    user: { id: user }, guildId: '1', guild, channelId, message,
    reply: async (r) => { out.push({ reply: classic(r) }); }, update: async (r) => { out.push({ update: classic(r) }); },
    deferUpdate: async () => { out.push({ defer: true }); }, showModal: async (m) => { out.push({ modal: m }); }, editReply: async (r) => { if (classic(r).embeds?.length) edits.push(classic(r)); else privates.push({ user, text: r.content }); }, fetchReply: async () => message,
    isChatInputCommand: () => false, isButton: () => false, isStringSelectMenu: () => false, isModalSubmit: () => false,
  });
  const cmd = (user, name, ints = {}, channelId) => ({ ...base(user, channelId), isChatInputCommand: () => true, commandName: name, options: { getInteger: (n) => ints[n] ?? null, getNumber: (n) => ints[n] ?? null, getString: (n) => ints[n] ?? null, getUser: () => null } });
  const button = (user, id, msg = message) => ({ ...base(user), message: msg, isButton: () => true, customId: id });
  const modal = (user, id, fields, msg = message) => ({ ...base(user), message: msg, isModalSubmit: () => true, customId: id, fields: { getTextInputValue: (k) => fields[k] ?? '' } });
  const A = '111111111111111111'; const B = '222222222222222222';

  // /mines : partie lancée, case jouée, encaissement, fenêtre « Autre mise ».
  client.emit('interactionCreate', cmd(A, 'mines', { mise: 100, mines: 1 }));
  await wait();
  const mineId = last().reply.components[4].components[0].custom_id.split(':')[2];
  const mg = mines.get(mineId);
  assert.ok(mg && mg.state === 'playing' && eco.balance(A) === 900, 'mines : partie lancée, mise débitée');
  const safe = [...Array(mines.CELLS).keys()].find((c) => !mg.board.has(c));
  client.emit('interactionCreate', button(B, `mn:c:${mineId}:${safe}`));
  await wait();
  assert.ok(last().reply.flags === 64 && mg.picks.length === 0, 'mines : un tiers est refusé en privé');
  client.emit('interactionCreate', button(A, `mn:c:${mineId}:${safe}`));
  await wait();
  assert.ok(last().update && mg.picks.length === 1, 'mines : case jouée, message mis à jour');
  client.emit('interactionCreate', button(A, `mn:cash:${mineId}`));
  await wait();
  assert.ok(mg.state === 'done' && mg.result.outcome === 'cash' && /Encaissé/.test(last().update.embeds[0].title), 'mines : encaissé');
  client.emit('interactionCreate', button(A, `mn:other:${mineId}`));
  await wait();
  assert.equal(last().modal.custom_id, `mn:mod:${mineId}`, 'mines : fenêtre « Autre mise »');
  client.emit('interactionCreate', modal(A, `mn:mod:${mineId}`, { bet: '50', mines: '4' }));
  await wait();
  const re = mines.get(last().update.components[4].components[0].custom_id.split(':')[2]);
  assert.ok(re && re.bet === 50 && re.mines === 4, 'mines : nouvelle partie avec la mise et les mines saisies');

  // /pont : partie lancée, un pas sur la vitre qui tient, encaissement.
  client.emit('interactionCreate', cmd(A, 'pont', { mise: 100 }));
  await wait();
  const pg = pont.get(last().reply.components[0].components[0].custom_id.split(':')[2]);
  assert.ok(pg && /Pont de verre/.test(last().reply.embeds[0].title), 'pont : partie lancée');
  client.emit('interactionCreate', button(B, `pt:L:${pg.id}`));
  await wait();
  assert.ok(last().reply.flags === 64 && pg.steps.length === 0, 'pont : un tiers est refusé en privé');
  client.emit('interactionCreate', button(A, `pt:${pg.solid[0] ? 'R' : 'L'}:${pg.id}`));
  await wait();
  assert.ok(last().update && pg.steps.length === 1, 'pont : vitre qui tient, message mis à jour');
  client.emit('interactionCreate', button(A, `pt:cash:${pg.id}`));
  await wait();
  assert.ok(pg.state === 'done' && pg.result.outcome === 'cash' && /Encaissé/.test(last().update.embeds[0].title), 'pont : encaissé');
  client.emit('interactionCreate', modal(A, `pt:mod:${pg.id}`, { bet: '50' }));
  await wait();
  assert.ok(pont.get(last().update.components[0].components[0].custom_id.split(':')[2]).bet === 50, 'pont : autre mise');

  // /crash : manche ouverte ; un 2e joueur qui monte avec /crash la fait redescendre sous sa commande (l'ancien message est
  // supprimé) ; clics sans message privé ; encaissement auto.
  const C = '333333333333333333';
  const m1 = msgObj('m1'); const m2 = msgObj('m2'); const m3 = msgObj('m3');
  client.emit('interactionCreate', { ...cmd(A, 'crash', { mise: 100 }, 'c2'), fetchReply: async () => m1 });
  await wait();
  const crashId = last().reply.components[0].components[0].custom_id.split(':')[2];
  const cg = crash.get(crashId);
  assert.ok(cg && /embarquement/.test(last().reply.embeds[0].title) && cg.message === m1, 'crash : manche ouverte');
  client.emit('interactionCreate', { ...cmd(B, 'crash', { mise: 200, auto: 1.5 }, 'c2'), fetchReply: async () => m2 });
  await wait();
  assert.ok(!last().reply.flags && /Passagers \(2\)/.test(last().reply.embeds[0].description) && /auto ×1,50/.test(last().reply.embeds[0].description), 'crash : 2e joueur à bord, la manche est réaffichée sous sa commande');
  assert.ok(cg.message === m2 && deleted.includes('m1') && cg.players.get(B).auto === 1.5, 'crash : ancien message supprimé, encaissement auto noté');
  let n = out.length;
  client.emit('interactionCreate', button(B, `cr:cash:${crashId}`, m2));
  await wait();
  assert.ok(out.length === n + 1 && last().defer, 'crash : encaisser avant le décollage, clic ignoré sans message privé');
  client.emit('interactionCreate', button(B, `cr:bet:${crashId}`, m2));
  await wait();
  assert.ok(/déjà dans une manche/.test(last().reply.content), 'crash : déjà à bord, pas de fenêtre de mise');
  client.emit('interactionCreate', modal(C, `cr:mod:${crashId}`, { bet: '50', auto: 'x2' }, m2));
  await wait();
  assert.ok(/Passagers \(3\)/.test(last().update.embeds[0].description) && cg.players.get(C).auto === 2, 'crash : « Miser » depuis le message de la manche, mis à jour par le clic, sans message privé');
  client.emit('interactionCreate', modal(C, `cr:mod:${crashId}`, { bet: '50', auto: 'beaucoup' }, m2));
  await wait();
  assert.ok(last().reply.flags === 64 && /Encaissement auto/.test(last().reply.content), 'crash : encaissement auto illisible refusé en privé');
  client.emit('interactionCreate', { ...cmd(C, 'crash', { mise: 500 }, 'c2'), fetchReply: async () => m3 });
  await wait();
  assert.ok(!last().reply.flags && cg.message === m3 && deleted.includes('m2') && cg.players.get(C).bet === 50, 'crash : déjà à bord, /crash fait revenir la manche sans remiser');
  const cashLog = logs.find((l) => l.startsWith('crash cash user=') && l.includes(`id=${crashId}`));
  assert.ok(/result=boarding state=boarding lag_ms=/.test(cashLog) && logs.some((l) => l.startsWith('crash join refused user=') && /reason=auto/.test(l)), 'crash : clics et mises refusés notés au journal');
  cg.crash = 1.2; // finie vite : l'encaissement auto ne doit pas tomber au milieu des tests suivants
  cg.launchAt = Date.now() + 40;
  await wait(600);
  assert.ok(cg.state === 'flying' && edits.some((e) => /Passagers|×1,/.test(e.embeds[0].description)), 'crash : la minuterie met à jour le message au décollage');

  // /roulette : tour ouvert, mise ajoutée depuis le tapis, /roulette ailleurs dans le salon fait suivre le message, lancer, rejouer.
  roulette.resetForTests(() => 7);
  const [r1, r2] = [msgObj('r1'), msgObj('r2')];
  client.emit('interactionCreate', cmd(A, 'roulette', { mise: 100 }, 'c4'));
  await wait();
  assert.ok(last().reply.flags === 64 && /pari/.test(last().reply.content) && !roulette.current(), 'roulette : mise sans case refusée en privé');
  slashApi.games.resetLimitsForTests?.();
  await wait(1050);
  client.emit('interactionCreate', { ...cmd(A, 'roulette', { mise: 100, pari: 'rouge' }, 'c4'), fetchReply: async () => r1 });
  await wait();
  const rg = roulette.current();
  assert.ok(/Roulette/.test(last().reply.embeds[0].title) && rg.message === r1, 'roulette : tour ouvert');
  client.emit('interactionCreate', button(B, `ro:bet:${rg.id}:num`, r1));
  await wait();
  assert.equal(last().modal.custom_id, `ro:mod:${rg.id}:num`, 'roulette : fenêtre du numéro');
  client.emit('interactionCreate', modal(B, `ro:mod:${rg.id}:num`, { numero: '37', bet: '50' }, r1));
  await wait();
  assert.ok(last().reply.flags === 64 && /0 à 36/.test(last().reply.content), 'roulette : numéro hors du tapis refusé en privé');
  client.emit('interactionCreate', modal(B, `ro:mod:${rg.id}:num`, { numero: '7', bet: '50' }, r1));
  await wait();
  assert.ok(last().update.embeds[0].description.includes(B) && rg.players.get(B).bets.get('n7') === 50 && rg.route.id === 'r1', 'roulette : numéro misé, montré par la réponse au clic, sans message privé');
  client.emit('interactionCreate', { ...cmd(B, 'roulette', { mise: 10, numero: 0 }, 'c4'), fetchReply: async () => r2 });
  await wait();
  assert.ok(rg.message === r2 && deleted.includes('r1') && rg.players.get(B).stake === 60, 'roulette : la commande fait descendre le tour, ancien message supprimé');
  for (const u of [A, B]) { client.emit('interactionCreate', button(u, `ro:go:${rg.id}`, r2)); await wait(); }
  assert.ok(rg.state === 'spin' && rg.n === 7 && /Rien ne va plus/.test(out.findLast((o) => o.update).update.embeds[0].title), 'roulette : tout le monde est prêt, la bille part avec le clic');
  client.emit('interactionCreate', modal(C, `ro:mod:${rg.id}:noir`, { bet: '50' }, r2));
  await wait();
  assert.ok(last().reply.flags === 64 && /Rien ne va plus/.test(last().reply.content), 'roulette : trop tard pour miser');
  const bRoul = eco.balance(B);
  // Un clic dont la réponse échoue : la mise à jour repart par la voie ordinaire.
  let e0 = edits.length;
  const lost = roulette.nextEvent();
  assert.ok(lost > Date.now() && lost <= rg.spinAt + 2600, 'roulette : prochaine image prévue à la milliseconde');
  rg.spinAt -= 2500; rg.deadline -= 2500; // presque la première image
  const slows = () => edits.slice(e0).some((e) => /ralentit/.test(e.embeds[0].description)); // le crash d'avant peut encore modifier son message
  await until(slows);
  assert.ok(slows(), 'roulette : image affichée à son heure, par la voie rapide');
  rg.deadline = 0;
  await until(() => logs.some((l) => l.startsWith('roulette done')) && edits.some((e) => /7 rouge/.test(e.embeds[0].title)));
  assert.ok(rg.state === 'done' && /edits=\d+ edit_avg_ms=/.test(logs.find((l) => l.startsWith('roulette done'))) && eco.balance(B) === bRoul + 1800 && edits.some((e) => /7 rouge/.test(e.embeds[0].title)) && logs.some((l) => l.startsWith('roulette done') && /n=7/.test(l)), 'roulette : réglée, affichée et journalisée');
  client.emit('interactionCreate', button(C, `ro:again:${rg.id}`, r2));
  await wait();
  assert.ok(last().reply.flags === 64 && /pas de mise/.test(last().reply.content), 'roulette : rien à rejouer pour un spectateur');
  client.emit('interactionCreate', button(B, `ro:again:${rg.id}`, r2));
  await wait();
  const rg2 = roulette.current();
  assert.ok(rg2 !== rg && rg2.players.get(B).stake === 60 && last().update && rg2.message, 'roulette : mises rejouées dans le même message');
  e0 = edits.length;
  client.emit('interactionCreate', { ...button(B, `ro:clear:${rg2.id}`, rg2.message), update: async () => { throw new Error('Unknown interaction'); } });
  await wait();
  assert.ok(edits.length === e0 + 1 && /repris ses mises/.test(edits.at(-1).embeds[0].description) && logs.some((l) => /^roulette edit failed .*via=click/.test(l)), 'roulette : réponse au clic perdue, le message est mis à jour quand même');
  assert.ok(rg2.state === 'done' && eco.balance(B) === bRoul + 1800, 'roulette : mises reprises, table vide');

  // /poker : table ouverte, second joueur, cartes en privé qui suivent la main, relance, clics d'un autre ignorés, départ.
  const hand = (...list) => list.map((c) => ({ r: c.slice(0, -1), s: c.slice(-1) }));
  const rest = require('../src/blackjack').newDeck();
  const top = hand('A♠', 'A♥', '7♣', '2♦', 'K♠', 'Q♠', '3♦', '9♥', '4♣');
  poker.resetForTests(() => [...rest.filter((c) => !top.some((t) => t.r === c.r && t.s === c.s)), ...top.reverse()]);
  for (const u of [A, B, C]) cash.credit(u, 1000);
  const p1 = msgObj('p1');
  const chips = () => eco.balance(A) + eco.balance(B);
  const chipsBefore = chips();
  client.emit('interactionCreate', { ...cmd(A, 'poker', { cave: 500 }, 'c5'), fetchReply: async () => p1 });
  await wait();
  const pt = poker.current();
  assert.ok(/la table/.test(last().reply.embeds[0].title) && pt.message === p1 && pt.state === 'wait', 'poker : table ouverte');
  client.emit('interactionCreate', cmd(B, 'poker', { cave: 900 }, 'c5'));
  await wait();
  assert.ok(last().reply.flags === 64 && /500 de cave/.test(last().reply.content), 'poker : autre cave refusée en privé');
  client.emit('interactionCreate', button(B, `pk:sit:${pt.id}`, p1));
  await wait();
  assert.ok(last().update && pt.state === 'pause' && poker.seated(pt).length === 2, 'poker : second joueur assis, message mis à jour');
  pt.deadline = 0;
  await wait(650);
  assert.ok(pt.state === 'play' && edits.some((e) => /Poker · pot/.test(e.embeds[0].title)), 'poker : main distribuée');
  assert.ok(!edits.some((e) => /Poker/.test(e.embeds[0].title) && /A♠|A♥/.test(e.embeds[0].description)), 'poker : aucune carte cachée dans le salon');
  const [first, other] = pt.turn === poker.seatOf(pt, A).seat ? [A, B] : [B, A];
  for (const u of [first, other]) client.emit('interactionCreate', button(u, `pk:cards:${pt.id}`, p1));
  await wait();
  assert.ok(last().reply.flags === 64 && /Tu as/.test(last().reply.content), 'poker : mes cartes en réponse privée');
  client.emit('interactionCreate', button(C, `pk:cards:${pt.id}`, p1));
  await wait();
  assert.ok(last().reply.flags === 64 && /pas de cartes/.test(last().reply.content), 'poker : rien à montrer à un spectateur');
  n = out.length;
  client.emit('interactionCreate', button(other, `pk:call:${pt.id}`, p1));
  await wait();
  assert.ok(out.length === n + 1 && last().defer && pt.turn === poker.seatOf(pt, first).seat, 'poker : hors de son tour, clic ignoré');
  client.emit('interactionCreate', button(first, `pk:raise:${pt.id}`, p1));
  await wait();
  assert.equal(last().modal.custom_id, `pk:mod:${pt.id}`, 'poker : fenêtre de relance');
  client.emit('interactionCreate', modal(first, `pk:mod:${pt.id}`, { to: '11' }, p1));
  await wait();
  assert.ok(last().reply.flags === 64 && /Relance entre/.test(last().reply.content), 'poker : relance trop petite refusée en privé');
  client.emit('interactionCreate', modal(first, `pk:mod:${pt.id}`, { to: '30' }, p1));
  await wait();
  assert.ok(pt.toMatch === 30 && out.some((o) => o.update && /relance à 30/.test(o.update.embeds[0].description)), 'poker : relancé');
  client.emit('interactionCreate', button(other, `pk:call:${pt.id}`, p1));
  await wait();
  assert.ok(pt.board.length === 3 && privates.some((p) => /Hauteur roi/.test(p.text)), 'poker : flop, les cartes privées suivent');
  client.emit('interactionCreate', button(C, `pk:quit:${pt.id}`, p1));
  await wait();
  assert.ok(last().reply.flags === 64 && /pas à cette table/.test(last().reply.content), 'poker : un spectateur ne quitte rien');
  client.emit('interactionCreate', button(other, `pk:quit:${pt.id}`, p1));
  await wait();
  assert.ok(pt.state === 'wait' && poker.seated(pt).length === 1 && /pot de 60/.test(last().update.embeds[0].title), 'poker : il quitte, la main va à l\'autre');
  client.emit('interactionCreate', button(first, `pk:quit:${pt.id}`, p1));
  await wait();
  assert.ok(pt.state === 'done' && chips() === chipsBefore - 3 && logs.some((l) => l.startsWith('poker end=1 pot=60 fee=3')), 'poker : table fermée, tapis rendus moins 5 % du pot');

  // /reflexe : manche lancée, clic trop tôt éliminé sans message privé.
  client.emit('interactionCreate', cmd(A, 'reflexe', {}, 'c3'));
  await wait();
  const rxId = last().reply.components[0].components[0].custom_id.split(':')[2];
  assert.ok(reflexe.get(rxId).state === 'wait', 'réflexe : manche lancée');
  n = out.length;
  client.emit('interactionCreate', button(B, `rx:early:${rxId}`));
  await wait();
  client.emit('interactionCreate', button(B, `rx:early:${rxId}`));
  await wait();
  assert.ok(out.slice(n).every((o) => o.defer) && reflexe.get(rxId).out.has(B), 'réflexe : clic trop tôt éliminé, clics acquittés sans message privé');
  assert.ok(edits.some((e) => new RegExp(`Trop tôt : <@${B}>`).test(e.embeds[0].description)), 'réflexe : l\'éliminé s\'affiche dans le message de la manche');

  // /qui-a-dit : sans membres citables, refus privé.
  client.emit('interactionCreate', cmd(A, 'qui-a-dit', {}, 'c4'));
  await wait();
  assert.ok(last().reply.flags === 64 && /Pas assez de membres/.test(last().reply.content), 'qui-a-dit : refus sans membres citables');

  // /qui-a-dit avec deux membres citables : un clic (raté, puis refusé) ne renvoie aucun message privé.
  const M1 = '555555555555555551'; const M2 = '555555555555555552';
  fs.mkdirSync(usermem.usersDir(), { recursive: true });
  for (const [u, said] of [[M1, 'franchement ce serveur part complètement en vrille ce soir'], [M2, 'je vais encore perdre au blackjack comme un gros naze']]) {
    fs.writeFileSync(usermem.logPath(u), `${JSON.stringify({ m: `9${u.slice(-3)}`, t: Date.now() - 3 * 86_400_000, ch: 'pub', c: said })}\n`);
    guild.members.cache.set(u, { id: u, displayName: `Membre ${u.slice(-1)}`, user: { id: u, bot: false } });
  }
  guild.channels.cache.set('pub', { id: 'pub', type: 0, nsfw: false, parent: null, permissionsFor: () => ({ has: () => true }) });
  client.emit('interactionCreate', cmd(A, 'qui-a-dit', { manches: 1 }, 'c5'));
  await wait();
  const qdBtn = last().reply.components[0].components;
  const qg = quiadit.get(qdBtn[0].custom_id.split(':')[2]);
  const wrongK = qg.rounds[0].choices.findIndex((c) => c.id !== qg.rounds[0].authorId);
  const before = out.length;
  client.emit('interactionCreate', button(A, `qd:a:${qg.id}:0:${wrongK}`));
  await wait();
  client.emit('interactionCreate', button(A, `qd:a:${qg.id}:0:${wrongK}`));
  await wait(100);
  assert.ok(out.slice(before).every((o) => o.defer) && out.length === before + 2, 'qui-a-dit : clics acquittés sans message privé');
  assert.ok(edits.some((e) => new RegExp(`Raté : <@${A}>`).test(e.embeds[0].description)), 'qui-a-dit : le raté s\'affiche dans le message de la partie');

  // /duel : « Rejouer » sur un duel fini relance un défi dans un nouveau message (qui notifie l'adversaire), le résultat reste
  // affiché sans le bouton.
  const dg = duel.challenge({ channelId: 'c6', a: A, b: B }).game;
  duel.accept(dg.id, B);
  for (let i = 0; i < 2; i++) { duel.move(dg.id, A, 'p'); duel.move(dg.id, B, 'c'); }
  const m4 = msgObj('m4');
  const won = { ...m4, components: [{ type: 17, components: [{ type: 10, content: 'Résultat' }, { type: 1, components: [{ type: 2, style: 1, custom_id: `duel:again:${dg.id}` }] }] }] };
  client.emit('interactionCreate', { ...button(B, `duel:again:${dg.id}`, won), followUp: async (r) => { out.push({ followUp: classic(r) }); return m4; } });
  await wait();
  const rematch = last().followUp;
  assert.ok(JSON.stringify(out[out.length - 2].update.components) === JSON.stringify([{ type: 17, components: [{ type: 10, content: 'Résultat' }] }]) && rematch.content.includes(`<@${A}>`) && rematch.allowedMentions.users.join() === A && duel.busy(A), 'duel : Rejouer relance un défi');
  client.emit('interactionCreate', button(A, `duel:again:${dg.id}`));
  await wait();
  assert.ok(last().reply.flags === 64, 'duel : Rejouer une seule fois');

  // /roy et /braquage
  const sub = (user, name, subName, target = null) => ({ ...cmd(user, name), options: { getSubcommand: () => subName, getUser: () => target, getMember: () => (target ? {} : null), getInteger: () => null, getString: () => null } });
  client.application = { commands: { fetch: async () => new Map([['77', { name: 'roy', id: '77' }], ['78', { name: 'puissance4', id: '78' }]]) } };
  client.emit('interactionCreate', sub(A, 'roy', 'solde'));
  await wait();
  assert.ok(/ ROY/.test(txt(last().reply)) && last().reply.flags === 32768, '/roy solde : public');
  client.emit('interactionCreate', button(A, `cum:vue:jeux:${A}`));
  await wait();
  assert.ok(txt(last().update).includes('</roy jackpot:77>') && txt(last().update).includes('</roy classement:77>') && txt(last().update).includes('</puissance4:78>') && txt(last().update).includes('`/blackjack`') && !/Quotidien\*\*/.test(txt(last().update)), '/roy solde, onglet Jeux : commandes connues cliquables, les autres en texte');
  client.emit('interactionCreate', button(A, `cum:solde:${A}`));
  await wait();
  assert.ok(/Quotidien\*\*/.test(txt(last().update)) && !txt(last().update).includes('/blackjack'), '/roy solde : retour à l\'onglet Solde');
  client.emit('interactionCreate', sub(A, 'roy', 'solde', { id: '999', bot: true }));
  await wait();
  assert.ok(!last().reply.flags && /Banque du Royaume/.test(last().reply.embeds[0].title), '/roy solde sur le bot : la banque');
  client.emit('interactionCreate', sub(A, 'roy', 'solde', { id: '999999999999999990', bot: true }));
  await wait();
  assert.ok(last().reply.flags === 64 && /bots/.test(last().reply.content), '/roy solde sur un autre bot : refus privé');
  client.emit('interactionCreate', sub(A, 'braquage', null, { id: '999999999999999990', bot: true }));
  await wait();
  assert.ok(last().reply.flags === 64 && /bots/.test(last().reply.content), '/braquage : les bots sont refusés en privé');
  client.emit('interactionCreate', sub(B, 'braquage', null, { id: '999', bot: true }));
  await wait();
  const casse = require('../src/casse');
  const opened = casse.current();
  assert.ok(opened && opened.hostId === B && opened.players.get(B).stake === casse.MIN_STAKE && !last().reply.flags && /Casse · l/.test(last().reply.embeds[0].title) && last().reply.allowedMentions.parse.length === 0, '/braquage sur le bot : ouvre un casse en équipe, public, sans ping');
  client.emit('interactionCreate', button(B, `cs:quit:${opened.id}`));
  await wait();
  assert.ok(/annulé/.test(last().update.embeds[0].title) && !casse.current(), '/casse : le chef quitte, casse annulé');
  client.emit('interactionCreate', sub(A, 'braquage', null, { id: B, bot: false }));
  await wait();
  assert.ok(!last().reply.flags && /Braquage/.test(last().reply.embeds[0].title) && last().reply.allowedMentions.users.join() === B, '/braquage : résultat public, seule la victime notifiée');
  client.emit('interactionCreate', sub(A, 'braquage', null, { id: B, bot: false }));
  await wait();
  // Premier vol réussi (au hasard) : la victime est à l'abri, et ce délai-là passe avant celui du braqueur.
  assert.ok(last().reply.flags === 64 && /Prochaine tentative|à l'abri encore/.test(last().reply.content), '/braquage : pas deux fois de suite');

  // /roy banque : la banque et sa courbe (ici sans l'API : pas de chiffres en plus)
  client.emit('interactionCreate', { ...sub(A, 'roy', 'banque'), deferReply: async () => {} });
  await wait(400);
  const bankShown = edits[edits.length - 1];
  assert.ok(bankShown && /Banque du Royaume/.test(bankShown.embeds[0].title) && bankShown.files.length === 1 && bankShown.files[0].name === 'banque.png' && bankShown.embeds[0].image.url === 'attachment://banque.png', '/roy banque : message et courbe');

  // /roy donner
  const give = (user, target, amount) => ({ ...cmd(user, 'roy'), options: { getSubcommand: () => 'donner', getUser: () => target, getMember: () => ({}), getInteger: () => amount, getString: () => null } });
  const [ga, gb] = [eco.balance(A), eco.balance(B)];
  client.emit('interactionCreate', give(A, { id: B, bot: false }, 50));
  await wait();
  assert.ok(!last().reply.flags && /Don/.test(last().reply.embeds[0].title) && eco.balance(A) === ga - 50 && eco.balance(B) === gb + 50, '/roy donner : don public');
  client.emit('interactionCreate', give(A, { id: B, bot: false }, 10_000_000));
  await wait();
  assert.ok(last().reply.flags === 64 && eco.balance(A) === ga - 50, '/roy donner : au-delà du solde, refus privé');
  client.emit('interactionCreate', { ...give(A, { id: B, bot: false }, 20), commandName: 'pay' });
  await wait();
  assert.ok(!last().reply.flags && /Don/.test(last().reply.embeds[0].title) && last().reply.allowedMentions.users.join() === B && eco.balance(A) === ga - 70 && eco.balance(B) === gb + 70, '/pay : même don que /roy donner');
  eco.transfer(B, A, 20);

  const tap = async (who, id) => { const got = []; client.emit('interactionCreate', { ...button(who, id), update: async (r) => { got.push(classic(r)); }, followUp: async (r) => { got.push(classic(r)); } }); await wait(); return got; };
  const confirm = () => tap(last().reply.components[0].components[0].custom_id.split(':')[3], last().reply.components[0].components[0].custom_id);

  // /roy titre, /roy boutique, /roy casino
  const pick = (user, subName, str) => ({ ...cmd(user, 'roy'), options: { getSubcommand: () => subName, getUser: () => null, getMember: () => null, getInteger: () => null, getString: () => str } });
  client.emit('interactionCreate', pick(A, 'titre', 'legende'));
  await wait();
  const [poor] = await confirm();
  assert.ok(/coûte/.test(poor.content) && !poor.components.length, '/roy titre : trop cher, refus privé');
  cash.credit(A, 500);
  const [ta, tb] = [eco.balance(A), eco.bank()];
  client.emit('interactionCreate', pick(A, 'titre', 'fauche'));
  await wait();
  assert.ok(last().reply.flags === 64 && /définitif/.test(last().reply.content) && eco.balance(A) === ta, '/roy titre : à confirmer, rien de prélevé');
  const [, titled] = await confirm();
  assert.ok(!titled.flags && /Titre acheté/.test(titled.embeds[0].title) && eco.balance(A) === ta - 500 && eco.bank() === tb + 500, '/roy titre : acheté, public, l\'argent va à la banque');
  const custom = (user, text) => ({ ...cmd(user, 'roy'), options: { getSubcommand: () => 'titre', getUser: () => null, getMember: () => null, getInteger: () => null, getString: (n) => (n === 'choix' ? 'perso' : text) } });
  client.emit('interactionCreate', custom(A, null));
  await wait();
  assert.ok(last().reply.flags === 64 && /option `texte`/.test(last().reply.content), '/roy titre perso sans texte : refus privé');
  cash.credit(A, eco.CUSTOM_TITLE.price);
  client.emit('interactionCreate', custom(A, 'Chef des **cochons**'));
  await wait();
  const [, customed] = await confirm();
  assert.ok(!customed.flags && /Chef des cochons/.test(customed.embeds[0].description) && eco.balance(A) === ta - 500, '/roy titre perso : acheté, texte nettoyé');
  client.emit('interactionCreate', pick(A, 'titre', 'fauche'));
  await wait();
  client.emit('interactionCreate', pick(A, 'boutique', null));
  await wait();
  assert.ok(/Boutique/.test(txt(last().reply)) && /👑/.test(txt(last().reply)), '/roy boutique : en V2, avec la couronne');
  client.emit('interactionCreate', pick(A, 'casino', null));
  await wait();
  assert.ok(/Classement casino/.test(last().reply.embeds[0].title) && !last().reply.flags, '/roy casino : public');
  client.emit('interactionCreate', pick(A, 'stats', null));
  await wait();
  assert.ok(/Stats du casino · tout le serveur/.test(last().reply.embeds[0].title) && !last().reply.flags && last().reply.embeds[0].fields.some((x) => /Tous les jeux/.test(x.name)), '/roy stats : public, tout le serveur');
  // /roy joker
  cash.credit(A, 2000);
  const [ja, jb] = [eco.balance(A), eco.bank()];
  client.emit('interactionCreate', pick(A, 'joker', null));
  await wait();
  assert.ok(last().reply.flags === 64 && /définitif/.test(last().reply.content) && eco.balance(A) === ja, '/roy joker : à confirmer, rien de prélevé');
  const [, jokered] = await confirm();
  assert.ok(!jokered.flags && /Joker de série acheté/.test(jokered.embeds[0].title) && eco.balance(A) === ja - 1000 && eco.bank() === jb + 1000, '/roy joker : acheté, public, l\'argent va à la banque');
  client.emit('interactionCreate', pick(A, 'joker', null));
  await wait();
  assert.ok(last().reply.flags === 64 && /déjà un joker/.test(last().reply.content) && eco.balance(A) === ja - 1000, '/roy joker : un seul à la fois, refus privé');

  // /roy couronne : rien n'est prélevé avant Confirmer ; un second appui n'achète pas le rang d'après.
  cash.credit(A, 40_000);
  const rich = eco.balance(A);
  client.emit('interactionCreate', pick(A, 'couronne', null));
  await wait();
  const [okId, noId] = last().reply.components[0].components.map((b) => b.custom_id);
  assert.ok(last().reply.flags === 64 && /définitif/.test(last().reply.content) && eco.balance(A) === rich && eco.crownsOf(A) === 1, '/roy couronne : demande de confirmation privée, rien de prélevé');
  assert.ok((await tap(B, okId)).length === 0 && /annulé/.test((await tap(A, noId))[0].content) && eco.balance(A) === rich, 'couronne : un autre membre ne peut rien, Annuler ne prélève rien');
  assert.ok(/déjà traitée/.test((await tap(A, okId))[0].content) && eco.balance(A) === rich, 'couronne : une demande annulée ne s\'achète plus');
  client.emit('interactionCreate', pick(A, 'couronne', null));
  await wait();
  const againId = last().reply.components[0].components[0].custom_id;
  const [closed, shown] = await tap(A, againId);
  assert.ok(closed.components.length === 0 && /Couronne verte/.test(shown.embeds[0].title) && !shown.flags && eco.balance(A) === rich - 8_000 && eco.crownsOf(A) === 2, 'couronne : Confirmer achète et annonce à tous');
  assert.ok(/déjà traitée/.test((await tap(A, againId))[0].content) && eco.balance(A) === rich - 8_000 && eco.crownsOf(A) === 2, 'couronne : le même bouton ne paie pas deux fois');
  cash.credit(A, 8_000 - 40_000);

  // /slots : les rouleaux tournent, puis le résultat ; « Relancer » réservé au joueur.
  {
    const S = '191919191919191919';
    cash.credit(S, 1000);
    const shown = [];
    const slot = (inter) => ({ ...inter, editReply: async (r) => { shown.push(classic(r)); }, reply: async (r) => { shown.push(classic(r)); }, update: async (r) => { shown.push(classic(r)); } });
    const ended = () => shown.at(-1)?.components?.[0]?.components[0]?.custom_id?.startsWith('sl:again:');
    client.emit('interactionCreate', slot(cmd(S, 'slots', { mise: 10, machine: 'tresor' })));
    for (let i = 0; i < 300 && !ended(); i++) await wait();
    assert.ok(/tournent/.test(JSON.stringify(shown[0].embeds[0])) && !shown[0].components.length && ended(), '/slots : rouleaux puis résultat');
    const againSlot = shown.at(-1).components[0].components[0].custom_id;
    shown.length = 0;
    client.emit('interactionCreate', slot(button(B, againSlot)));
    await wait();
    assert.ok(shown.length === 1 && shown[0].flags === 64, '/slots : relance refusée à un autre');
  }

  // Bouton « Prendre mon quotidien » : son solde se met à jour ; ailleurs, réponse publique ; déjà pris, refus privé.
  const [D1, D2] = ['131313131313131313', '141414141414141414'];
  client.emit('interactionCreate', sub(D1, 'roy', 'solde'));
  await wait();
  const dailyId = buttons(last().reply).find((b) => /^cum:quotidien/.test(b.custom_id)).custom_id;
  client.emit('interactionCreate', button(D2, dailyId));
  await wait();
  assert.ok(!last().reply.flags && last().reply.embeds[0].description.startsWith(`<@${D2}>`) && last().reply.allowedMentions.parse.length === 0 && eco.balance(D2) === 1500 && eco.balance(D1) === 1000, 'quotidien : le bouton sert à qui clique');
  client.emit('interactionCreate', button(D1, dailyId));
  await wait();
  assert.ok(onlyCurve(last().update) && /\+500 ROY de quotidien/.test(txt(last().update)) && eco.balance(D1) === 1500, 'quotidien : son propre solde se met à jour, sans bouton');
  {
    const got = [];
    const click = async (who, id) => {
      got.length = 0;
      client.emit('interactionCreate', { ...button(who, id), deferUpdate: async () => { got.push('update'); }, deferReply: async () => { got.push('private'); }, editReply: async (r) => { got.push(classic(r)); }, update: async (r) => { got.push(classic(r)); }, reply: async (r) => { got.push(classic(r)); } });
      await new Promise((r) => { setTimeout(r, 600); });
      return got;
    };
    let [how, m] = await click(D1, `cum:courbe:${D1}`);
    assert.ok(how === 'update' && m.files[0].attachment.subarray(1, 4).toString() === 'PNG' && /Évolution/.test(txt(m)) && buttons(m)[0].custom_id === `cum:solde:${D1}`, 'courbe : le solde laisse place à l\'image, ses chiffres et « Retour »');
    [m] = await click(D1, `cum:solde:${D1}`);
    assert.ok(Array.isArray(m.attachments) && !m.attachments.length && /Quotidien/.test(txt(m)) && !JSON.stringify(m.components).includes('courbe.png'), 'courbe : « Retour » ramène le solde, sans l\'image');
    [how, m] = await click(A, `cum:courbe:${D1}`);
    assert.ok(how === 'private' && !buttons(m).length, 'courbe du solde d\'un autre : en privé');
    [m] = await click(A, `cum:solde:${D1}`);
    assert.ok(m.flags & 64 && !buttons(m).some((b) => /^cum:(vue|solde|quotidien)/.test(b.custom_id)), 'onglet du solde d\'un autre : en privé, sans toucher au message');
  }
  client.emit('interactionCreate', button(D1, dailyId));
  await wait();
  assert.ok(last().update && eco.balance(D1) === 1500, 'quotidien : reclic sur son solde, rien de plus');
  client.emit('interactionCreate', button(D1, 'cum:quotidien'));
  await wait();
  assert.ok(last().reply.flags === 64 && /déjà pris/.test(last().reply.content) && eco.balance(D1) === 1500, 'quotidien : déjà pris, refus privé');
  client.emit('interactionCreate', { ...button(D2, 'cum:quotidien'), guildId: null }); // en message privé : les jeux se jouent sur un serveur
  await wait();
  assert.ok(/non autorisé/.test(last().reply.content), 'quotidien : serveur non autorisé refusé');

  // Journal du crash : un encaissement qui finit la manche est noté, avec le bilan ; accusé de réception raté noté aussi.
  const solo = crash.open({ channelId: 'c5', userId: D2, bet: 100, crash: 50, now: Date.now() - 11_000 }).game;
  solo.message = msgObj('m5'); solo.state = 'flying'; solo.flyAt = Date.now() - 1000; solo.crashAt = solo.flyAt + crash.msFor(50); solo.views = [{ mult: 1.05, at: Date.now() - 500 }];
  client.emit('interactionCreate', { ...button(D2, `cr:cash:${solo.id}`, solo.message), createdTimestamp: Date.now() - 40, deferUpdate: async () => { const e = new Error('Unknown interaction'); e.code = 10062; throw e; } });
  await wait();
  assert.ok(logs.some((l) => new RegExp(`^crash cash user=${D2} id=${solo.id} result=ok mult=1\\.05 paid=105 state=done before_crash_ms=\\d+ lag_ms=\\d+$`).test(l)), logs.slice(-5).join('\n'));
  assert.ok(logs.some((l) => l.startsWith(`crash ack failed user=${D2} id=${solo.id} code=10062`)), 'crash : accusé de réception raté noté');
  assert.equal(logs.filter((l) => l.startsWith(`crash done id=${solo.id} crash=50 players=1 cashed=1 late=0 bet=100 paid=`)).length, 1, 'crash : manche où tout le monde encaisse, notée une fois');

  // Crash réactif : images par la voie des interactions (2 par seconde), clic après le crash mais avant son affichage payé,
  // « Encaisser » encore là juste après le crash, puis le message final ; voie des interactions en panne : voie ordinaire.
  {
    const F = '171717171717171717'; const G2 = '181818181818181818';
    const m7 = msgObj('m7'); const fast = []; let broken = false;
    const viaReply = async (o) => { await wait(120); if (broken) throw new Error('Invalid Webhook Token'); fast.push({ t: Date.now(), o: classic(o) }); return { editedTimestamp: Date.now() - 20 }; };
    client.emit('interactionCreate', { ...cmd(F, 'crash', { mise: 100 }, 'c7'), fetchReply: async () => m7, editReply: viaReply });
    await wait();
    const fg = crash.get(last().reply.components[0].components[0].custom_id.split(':')[2]);
    crash.open({ channelId: 'c7', userId: G2, bet: 100 });
    fg.crash = 1.13; fg.launchAt = Date.now(); // crash 1,2 s après le décollage
    const click = (user) => client.emit('interactionCreate', { ...button(user, `cr:cash:${fg.id}`, m7), createdTimestamp: Date.now() });
    while (fg.state !== 'flying' || Date.now() < fg.crashAt + 10) await wait(5);
    const screen = fg.views.filter((v) => v.at < Infinity).at(-1).mult;
    click(F);
    await wait(5);
    assert.ok(fg.players.get(F).cashed === screen && screen > 1, `crash : clic après le crash, avant son affichage, payé ×${screen}`);
    while (fg.over.at === Infinity) await wait(5);
    const frames = fast.filter((f) => /^🚀 ×/.test(f.o.embeds[0].title));
    assert.ok(frames.length >= 3 && edits.every((e) => !JSON.stringify(e).includes(`cr:cash:${fg.id}`)), `crash : ${frames.length} images par la voie des interactions`);
    assert.ok(frames.slice(1).every((f, i) => f.t - frames[i].t < 900), `crash : une image toutes les 500 ms (${frames.slice(1).map((f, i) => f.t - frames[i].t)})`);
    const crashed = fast.at(-1).o;
    assert.ok(/Crash à ×1,13/.test(crashed.embeds[0].title) && crashed.components[0].components.length === 2, 'crash : « Encaisser » reste sous le crash');
    await wait(crash.LATE_MS + 100);
    click(G2);
    await wait();
    assert.ok(fg.players.get(G2).cashed === null && logs.some((l) => l.startsWith(`crash cash user=${G2} id=${fg.id} result=crashed`) && /after_shown_ms=\d+/.test(l)), 'crash : clic après l\'affichage du crash, trop tard');
    broken = true;
    await wait(crash.CLOSE_MS);
    assert.ok(edits.some((e) => /Crash à ×1,13/.test(e.embeds[0].title) && e.components[0].components.length === 1), 'crash : message final, par la voie ordinaire si l\'autre échoue');
    const done = logs.filter((l) => l.startsWith(`crash done id=${fg.id}`));
    assert.ok(done.length === 1 && /cashed=1 late=1 .*shown_ms=\d+ via=interaction edits=\d+ edit_avg_ms=\d+/.test(done[0]), done.join('\n'));
  }

  // Crash lancé sur le site : message posé sans interaction, le premier clic dessus donne la voie rapide, refusé ou non.
  {
    const sg = crash.open({ channelId: 'c8', userId: '212121212121212121', bet: 100, crash: 50 }).game;
    sg.message = msgObj('m8'); sg.launchAt = Date.now();
    client.emit('interactionCreate', { ...button(A, `cr:cash:${sg.id}`, msgObj('ailleurs')), createdTimestamp: Date.now(), editReply: async () => {} });
    await wait();
    assert.ok(!sg.route, 'crash : un clic sur un autre message ne change rien');
    client.emit('interactionCreate', { ...button(A, `cr:cash:${sg.id}`, sg.message), createdTimestamp: Date.now(), editReply: async () => {} });
    await wait();
    assert.ok(sg.route?.id === 'm8', 'crash lancé sur le site : voie rapide après un clic sur son message');
    crash.abort(sg.id, '212121212121212121');
  }

  // /casse : équipe, fenêtre de mise, départ, vote, refus.
  const [K1, K2] = ['151515151515151515', '161616161616161616'];
  cash.credit(K1, 1000); cash.credit(K2, 1000); cash.setBank(50_000);
  const caseCmd = (user, stake) => ({ ...cmd(user, 'casse', { mise: stake }), options: { getInteger: () => stake, getString: () => 'cerveau', getUser: () => null } });
  client.emit('interactionCreate', caseCmd(K1, 500));
  await wait();
  const cid = casse.current().id;
  assert.ok(!last().reply.flags && /l'équipe/.test(last().reply.embeds[0].title) && eco.balance(K1) === 1500, '/casse : équipe ouverte, public');
  client.emit('interactionCreate', caseCmd(K2, 500));
  await wait();
  assert.ok(last().reply.flags === 64 && /déjà en cours/.test(last().reply.content), '/casse : une équipe à la fois, refus privé');
  client.emit('interactionCreate', button(K2, `cs:role:${cid}:hacker`));
  await wait();
  assert.equal(last().modal.custom_id, `cs:mod:${cid}:hacker`, '/casse : rôle libre, fenêtre de mise');
  client.emit('interactionCreate', modal(K2, `cs:mod:${cid}:hacker`, { bet: '10' }));
  await wait();
  assert.ok(last().reply.flags === 64 && /Mise entre/.test(last().reply.content), '/casse : mise trop basse, refus privé');
  client.emit('interactionCreate', modal(K2, `cs:mod:${cid}:hacker`, { bet: '400' }));
  await wait();
  assert.ok(new RegExp(`<@${K2}> · 400`).test(last().update.embeds[0].description) && eco.balance(K2) === 1600, '/casse : complice ajouté, message mis à jour');
  client.emit('interactionCreate', button(K2, `cs:go:${cid}`));
  await wait();
  assert.ok(last().reply.flags === 64 && /monté le casse/.test(last().reply.content), '/casse : seul le chef lance');
  client.emit('interactionCreate', button(K1, `cs:go:${cid}`));
  await wait();
  assert.ok(/Repérage/.test(last().update.embeds[0].title) && logs.some((l) => l.startsWith('casse start players=2 roles=cerveau+hacker')), '/casse : départ, noté au journal');
  n = out.length;
  client.emit('interactionCreate', button(A, `cs:door:${cid}:1`));
  await wait();
  assert.ok(out.length === n + 1 && last().defer, '/casse : clic d\'un spectateur ignoré');
  const cgame = casse.get(cid);
  const guard = cgame.guards[1];
  client.emit('interactionCreate', button(K1, `cs:door:${cid}:${guard}`));
  client.emit('interactionCreate', button(K2, `cs:door:${cid}:${guard}`));
  await wait();
  assert.ok(cgame.state === 'done' && edits.some((e) => /Casse raté/.test(e.embeds[0].title)) && logs.some((l) => l === `casse done outcome=fail id=${cid}`), '/casse : raté, message et journal');
  client.emit('interactionCreate', cmd(K1, 'mines', { mise: 100 }));
  await wait();
  assert.ok(last().reply.flags === 64 && /en prison/.test(last().reply.content), 'prison : casino refusé en privé');
  // /roy caution : refus en privé, puis payée par quelqu'un de libre.
  client.emit('interactionCreate', sub(K1, 'roy', 'caution', { id: K1 }));
  await wait();
  assert.ok(last().reply.flags === 64 && /demande à un pote/.test(last().reply.content), '/roy caution : pas pour soi');
  cash.credit(A, 1000);
  client.emit('interactionCreate', sub(A, 'roy', 'caution', { id: K1 }));
  await wait();
  assert.ok(!last().reply.flags && /Caution payée/.test(last().reply.embeds[0].title) && last().reply.allowedMentions.users.join() === K1 && !eco.jailedUntil(K1), '/roy caution : payée, public, sortie immédiate');
  client.emit('interactionCreate', pick(A, 'titre', 'judas'));
  await wait();
  assert.ok(last().reply.flags === 64 && /ne s'achète pas : il faut 3 trahisons/.test(last().reply.content), '/roy titre : titre à débloquer, refus privé');
  client.emit('interactionCreate', pick(K1, 'braqueurs', null));
  await wait();
  assert.ok(!last().reply.flags && /braqueurs/.test(last().reply.embeds[0].title) && last().reply.allowedMentions.parse.length === 0, '/roy braqueurs : public, sans ping');
  client.emit('interactionCreate', sub(A, 'roy', 'solde', { id: '999', bot: true }));
  await wait();
  assert.ok(/Alarme/.test(last().reply.embeds[0].description) && /\*\*Casse\*\* · possible maintenant/.test(last().reply.embeds[0].description), '/roy solde sur le bot : niveau d\'alarme et prochain casse');

  // /casse : indice secret en réponse privée, choix du partage sans rien dévoiler.
  const [S1, S2] = ['191919191919191919', '202020202020202020'];
  cash.credit(S1, 1000); cash.credit(S2, 1000);
  const hg = casse.open({ channelId: 'c8', userId: S1, stake: 500, role: 'cerveau' }).game;
  casse.join(hg.id, S2, 'hacker', 500); hg.message = message;
  casse.launch(hg.id, S1);
  const free = [0, 1, 2, 3, 4].find((d) => !hg.guards.includes(d));
  casse.play(hg.id, S1, 'door', String(free)); casse.play(hg.id, S2, 'door', String(free));
  if (hg.state === 'imprevu') { // tiré au sort : seulement s'il tombe avant le coffre
    client.emit('interactionCreate', button(S1, `cs:event:${hg.id}:0`));
    await wait();
    assert.ok(/Imprévu/.test(last().update.embeds[0].title), '/casse : vote sur l\'imprévu');
    casse.play(hg.id, S2, 'event', '0');
  }
  assert.equal(hg.state, 'coffre');
  client.emit('interactionCreate', button(S1, `cs:clue:${hg.id}`));
  await wait();
  assert.ok(last().reply.flags === 64 && /Ton indice/.test(last().reply.content), '/casse : indice secret, visible par soi seul');
  n = out.length;
  client.emit('interactionCreate', button(A, `cs:clue:${hg.id}`));
  await wait();
  assert.ok(out.length === n + 1 && last().defer, '/casse : pas d\'indice pour un spectateur');
  hg.state = 'partage'; hg.kept = 900; hg.votes.clear(); hg.deadline = Date.now() + 30_000;
  client.emit('interactionCreate', button(S1, `cs:watch:${hg.id}`));
  await wait();
  assert.ok(/✅ a choisi/.test(last().update.embeds[0].description) && last().update.components[0].components.length === 3 && hg.state === 'partage', '/casse : choix enregistré sans le montrer');
  client.emit('interactionCreate', button(S2, `cs:betray:${hg.id}`));
  await wait();
  assert.ok(hg.state === 'done' && /quelqu'un surveillait/.test(last().update.embeds[0].description) && eco.jailedUntil(S2, Date.now()), '/casse : traître pris par celui qui surveillait');
  assert.ok(logs.some((l) => l.startsWith('casse share choices=') && l.includes(`caught=1`)), '/casse : partage noté au journal');

  // /roy pret
  client.emit('interactionCreate', pick(D1, 'pret', null));
  await wait();
  assert.ok(last().reply.flags === 64 && /moins de 100/.test(last().reply.content) && eco.balance(D1) === 1500, '/roy pret : solde trop haut, refus privé');
  cash.credit(D1, -1500);
  client.emit('interactionCreate', cmd(D1, 'mines', { mise: 100, mines: 1 }));
  await wait();
  assert.ok(last().reply.flags === 64 && /\/roy pret/.test(last().reply.content), 'mise impossible à sec : le prêt est proposé');
  // Boutons « Emprunter » : sous le refus, sous le solde et en fin de partie.
  const L = ['616161616161616161', '626262626262626262', '636363636363636363'];
  for (const id of L) { eco.claimDaily(id); cash.credit(id, 50 - eco.balance(id)); }
  client.emit('interactionCreate', cmd(L[0], 'mines', { mise: 100, mines: 1 }));
  await wait();
  assert.equal(last().reply.components[0].components[0].custom_id, 'cum:pret', 'refus de mise : bouton « Emprunter »');
  client.emit('interactionCreate', button(L[0], 'cum:pret'));
  await wait();
  assert.ok(!last().reply.flags && /Prêt de la banque/.test(last().reply.embeds[0].title) && eco.balance(L[0]) === 350, 'refus de mise : prêt accordé au clic');
  client.emit('interactionCreate', button(L[1], `cum:pret:solde:${L[1]}`));
  await wait();
  assert.ok(/\+300 ROY prêtés par la banque/.test(txt(last().update)) && onlyCurve(last().update) && eco.balance(L[1]) === 350, 'solde : prêt accordé, message mis à jour');
  client.emit('interactionCreate', cmd(L[2], 'pont', { mise: 50 }));
  await wait();
  const lg = pont.get(last().reply.components[0].components[0].custom_id.split(':')[2]);
  client.emit('interactionCreate', button(L[2], `pt:${lg.solid[0] ? 'L' : 'R'}:${lg.id}`));
  await wait();
  const over = last().update;
  assert.ok(/La banque te prête 300/.test(over.embeds[0].description) && over.components[0].components.map((b) => b.custom_id).join() === `pt:again:${lg.id},pt:other:${lg.id},cum:pret:jeu:${L[2]}` && over.components[0].components[0].disabled, 'partie perdue à sec : bouton « Emprunter »');
  n = out.length;
  const follow = [];
  client.emit('interactionCreate', { ...button(L[2], `cum:pret:jeu:${L[2]}`, { ...message, components: over.components }), followUp: async (r) => { follow.push(classic(r)); } });
  await wait();
  assert.ok(out.length === n + 1 && last().update.components[0].components.length === 2 && !last().update.components[0].components[0].disabled && !last().update.embeds && /Prêt de la banque/.test(follow[0].embeds[0].title) && eco.balance(L[2]) === 300, 'fin de partie : prêt accordé, bouton retiré, « Rejouer » réactivé');
  client.emit('interactionCreate', button(A, `cum:pret:jeu:${L[2]}`));
  await wait();
  assert.ok(last().reply.flags === 64 && /moins de 100/.test(last().reply.content), 'bouton « Emprunter » cliqué par un autre : pour lui-même, refus privé');
  const lb = eco.bank();
  client.emit('interactionCreate', pick(D1, 'pret', null));
  await wait();
  assert.ok(!last().reply.flags && /Prêt de la banque/.test(last().reply.embeds[0].title) && eco.balance(D1) === 300 && eco.bank() === lb - 300, '/roy pret : accordé, public, payé par la banque');
  client.emit('interactionCreate', pick(D1, 'pret', null));
  await wait();
  assert.ok(last().reply.flags === 64 && /déjà un prêt/.test(last().reply.content) && eco.balance(D1) === 300, '/roy pret : un seul à la fois, refus privé');


  // /echecs avec mise : contre l'IA, refusée.
  const duelAI = { ...cmd(A, 'echecs'), options: { getUser: () => null, getMember: () => null, getInteger: (n) => (n === 'mise' ? 100 : null), getString: () => null } };
  client.emit('interactionCreate', duelAI);
  await wait();
  assert.ok(last().reply.flags === 64 && /entre deux membres/.test(last().reply.content), '/echecs : pas de mise contre l\'IA');

  // Serveur non autorisé
  client.emit('interactionCreate', { ...cmd(A, 'mines', { mise: 100 }), guildId: null });
  await wait();
  assert.ok(/non autorisé/.test(last().reply.content), 'serveur non autorisé refusé');
  assert.ok(logs.some((l) => l.startsWith('slash /mines user=')) && logs.some((l) => l.startsWith('slash /crash user=')) && logs.some((l) => l.startsWith('slash /pont user=')), logs.join('\n'));

  // Jeux lancés en parlant au bot : le champ game d'un act.sh réussi lance la commande pour l'auteur du message déclencheur.
  const P = '444444444444444444'; const Q = '555555555555555555'; const BOT2 = '666666666666666666';
  const mem = (id, bot = false) => ({ id, displayName: `n${id.slice(0, 2)}`, user: { id, bot, username: `u${id.slice(0, 2)}`, displayAvatarURL: () => null } });
  const people = new Map([[P, mem(P)], [Q, mem(Q)], [BOT2, mem(BOT2, true)]]);
  const chatGuild = { id: '1', members: { cache: new Map(), fetch: async (id) => { if (people.has(id)) return people.get(id); throw new Error('Unknown Member'); } }, channels: { cache: new Map() }, roles: { everyone: {} } };
  const sentChat = [];
  const chatChannel = { id: 'c9', guildId: '1', guild: chatGuild, send: async (o) => { const m = msgObj(`s${sentChat.length}`); sentChat.push(classic(o)); return m; } };
  client.channels = { fetch: async (id) => (id === 'c9' ? chatChannel : null) };
  client.users = { fetch: async () => { throw new Error('Unknown User'); } };
  const trigger = (id, author, extra = {}) => ({ message_id: id, channel_id: 'c9', guild_id: '1', author_id: author, trigger: 'mention', at: Date.now(), ...extra });
  fs.writeFileSync(path.join(tmp, 'triggers.json'), JSON.stringify({ triggers: [trigger('t1', P), trigger('t2', P), trigger('t3', BOT2), trigger('t4', P, { trigger: 'rafale' }), trigger('t5', P), trigger('t6', P), trigger('t7', P)] }));
  const ACT_OK = '{"ok":true,"dryRun":false,"results":{"reply":{"ok":true}}}';
  const act = (messageId, game, out = ACT_OK) => slashApi.games.chatGame(JSON.stringify({ channel_id: 'c9', message_id: messageId, reply: 'Vas-y.', game }), out);
  const chatBefore = eco.balance(P);
  let chat = await act('t1', { name: 'pont', mise: 100 });
  const pontMsg = sentChat[sentChat.length - 1];
  assert.ok(chat.ok && pont.busy(P) && eco.balance(P) === chatBefore - 100, 'chat : /pont lancé pour l\'auteur du message, mise débitée');
  assert.ok(pontMsg.reply.messageReference === 't1' && pontMsg.allowedMentions.repliedUser === false && /pt:/.test(JSON.stringify(pontMsg.components)), 'chat : partie postée en réponse au message, sans ping');
  assert.equal((await act('t1', { name: 'pont', mise: 100 })).reason, 'used', 'chat : un seul jeu par message');
  assert.equal(await act('t2', { name: 'pont' }, '{"ok":true,"dryRun":false,"results":{"skipped":"duplicate_reply"}}'), null, 'chat : réponse en double, pas de jeu');
  assert.equal((await act('t3', { name: 'pont' })).reason, 'author', 'chat : un bot ne lance pas de jeu');
  assert.equal((await act('t4', { name: 'pont' })).reason, 'trigger', 'chat : pas de jeu depuis une rafale');
  assert.equal((await act('zz', { name: 'pont' })).reason, 'no_trigger', 'chat : message déclencheur exigé');
  chat = await act('t2', { name: 'mines', mise: -5 });
  assert.ok(chat.reason === 'options' && /invalide/.test(sentChat[sentChat.length - 1].content) && sentChat[sentChat.length - 1].flags === undefined, 'chat : option invalide, refus en réponse publique');
  chat = await act('t5', { name: 'braquage', membre: Q });
  const robbed = sentChat[sentChat.length - 1];
  assert.ok(chat.ok && /Braquage/.test(robbed.embeds[0].title) && robbed.allowedMentions.users.join() === Q, 'chat : /braquage d\'un membre par son id');
  chat = await act('t6', { name: 'braquage', membre: '777777777777777777' });
  assert.ok(chat.reason === 'options' && /trouve pas/.test(sentChat[sentChat.length - 1].content), 'chat : membre introuvable refusé');
  const pBefore = eco.balance(P);
  chat = await act('t7', { name: 'roy', sous_commande: 'donner', membre: Q, montant: 10 });
  assert.ok(chat.reason === 'options' && /roy donner/.test(sentChat[sentChat.length - 1].content) && eco.balance(P) === pBefore, 'chat : /roy donner jamais lancé en parlant');
  assert.ok(logs.some((l) => l.startsWith('chat game /pont user=444444444444444444 channel=c9 message=t1')), 'chat : lancement journalisé');

  // Boutique : onglets sur le message, achats et titres par boutons et menu ; celle d'un autre s'ouvre en privé.
  {
    const Q1 = '262626262626262626'; const Q2 = '282828282828282828';
    cash.credit(Q1, 20_000);
    const got = [];
    const press = async (who, id, extra = {}) => { got.length = 0; client.emit('interactionCreate', { ...button(who, id), reply: async (r) => { got.push(classic(r)); }, update: async (r) => { got.push(classic(r)); }, showModal: async (m) => { got.push({ modal: m }); }, ...extra }); await wait(); return got[0]; };
    const shop = await press(Q1, `shop:tab:titres:${Q1}`);
    const menu = (m) => rows(m).flatMap((r) => r.components).find((x) => x.type === 3);
    assert.ok(/Boutique/.test(txt(shop)) && menu(shop).options.length > 8 && rows(shop)[0].components.length === 3, 'boutique : onglet Titres avec son menu');
    const pick = (key) => ({ isButton: () => false, isStringSelectMenu: () => true, values: [key] });
    assert.ok((await press(Q1, `shop:title:${Q1}`, pick('perso'))).modal.custom_id === `shop:perso:${Q1}`, 'boutique : le titre personnalisé demande son texte');
    const ask = await press(Q1, `shop:title:${Q1}`, pick('fauche'));
    assert.ok(ask.flags === 64 && /Fauché/.test(ask.content) && /^buy:ok:/.test(ask.components[0].components[0].custom_id), 'boutique : un titre choisi se confirme en privé');
    assert.ok((await press(Q1, `shop:crown:${Q1}`)).flags === 64, 'boutique : la couronne se confirme en privé');
    const other = await press(Q2, `shop:tab:titres:${Q1}`);
    assert.ok(other.flags & 64 && menu(other).custom_id === `shop:title:${Q2}`, 'boutique d\'un autre : la sienne, en privé');
  }

  // Classements : onglets et menu des jeux sur le même message ; un autre les voit en privé.
  {
    const V = '262626262626262626';
    const got = [];
    const press = async (who, id, extra = {}) => { got.length = 0; client.emit('interactionCreate', { ...button(who, id), reply: async (r) => { got.push(classic(r)); }, update: async (r) => { got.push(classic(r)); }, ...extra }); await wait(); return got[0]; };
    const casino = await press(V, `board:tab:casino:${V}`);
    assert.ok(/Classement casino/.test(casino.embeds[0].title) && rows(casino)[0].components.length === 3 && rows(casino)[1].components[0].options.length > 5 && !(casino.flags & 64), 'classements : onglet Casino et son menu');
    const pont = await press(V, `board:game:${V}`, { isButton: () => false, isStringSelectMenu: () => true, values: ['pont'] });
    assert.ok(/Pont de verre/.test(pont.embeds[0].title), 'classements : un seul jeu au menu');
    assert.ok(/braqueurs/.test((await press(V, `board:tab:braqueurs:${V}`)).embeds[0].title) && /plus riches/.test((await press(V, `board:tab:riches:${V}`)).embeds[0].title), 'classements : braqueurs et riches');
    assert.ok((await press(B, `board:tab:casino:${V}`)).flags & 64, 'classements d\'un autre : en privé');
  }

  // API des ROY lente : accusé de réception avant les 3 s de Discord, puis la suite comme d'habitude.
  const charge = eco.charge;
  eco.charge = async (...args) => { await wait(1500); return charge(...args); };
  const seen = [];
  const late = (i) => Object.assign(i, {
    deferReply: async () => { seen.push('deferReply'); }, deferUpdate: async () => { seen.push('deferUpdate'); },
    editReply: async (r) => { seen.push({ edit: classic(r) }); }, deleteReply: async () => { seen.push('delete'); },
    followUp: async (r) => { seen.push({ follow: classic(r) }); return msgObj('f'); },
  });
  const slow = async (i) => { seen.length = 0; client.emit('interactionCreate', late(i)); await until(() => seen.length >= 2); await wait(100); };
  const R = '888888888888888888'; const S = '999999999999999999';
  await slow({ ...cmd(R, 'mines', { mise: 100, mines: 1 }), message: null });
  assert.ok(seen[0] === 'deferReply' && seen[1].edit.components.length === 5 && mines.busy(R), 'paiement lent, commande : « réfléchit… » puis la partie');
  await slow({ ...cmd(S, 'mines', { mise: 9000, mines: 1 }), message: null });
  assert.ok(seen[0] === 'deferReply' && seen[1] === 'delete' && seen[2].follow.flags === 64 && !mines.busy(S), 'paiement lent, refus d\'une commande : « réfléchit… » retiré, refus privé');
  const lateGame = mines.of(R);
  mines.reveal(lateGame.id, R, [...lateGame.board][0]);
  await slow(button(R, `mn:again:${lateGame.id}`));
  assert.ok(seen[0] === 'deferUpdate' && seen[1].edit.components.length === 5 && mines.busy(R), 'paiement lent, bouton : le message se met à jour après l\'accusé de réception');
  eco.charge = charge;

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ok jeux handlers');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
