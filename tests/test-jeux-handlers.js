'use strict';
// /mines, /crash, /reflexe, /qui-a-dit, /cum et /braquage de bout en bout avec un faux client : lancement, boutons, fenêtre de mise, refus privés.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jeux-h-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.USERMEM_DIR = path.join(tmp, 'users');
const { createSlash } = require('../src/slash_handlers');
const eco = require('../src/economy');
const mines = require('../src/mines');
const crash = require('../src/crash');
const reflexe = require('../src/reflexe');
const quiadit = require('../src/quiadit');
const usermem = require('../src/usermem');

(async () => {
  const client = new EventEmitter();
  client.user = { id: '999' };
  const logs = [];
  const noop = () => {};
  createSlash({
    client, log: (l) => logs.push(l), allowedGuilds: new Set(['1']), rafaleState: {}, webhookConfigured: () => false, postWebhook: noop,
    modelSwitch: { isActive: () => false }, channelInAgents: () => false, USERMEM_AUTHOR_LIMIT: 1, USERMEM_OTHER_LIMIT: 1, USERMEM_HINT: '',
    USERMEM_ENABLED: false, RECENT_LIMIT: 1, toRecentItem: noop, stopConversation: noop, startTypingLoop: noop, silence: {}, shrinkPayload: (p) => p,
    readActiveSkills: () => [], modelProvenance: {}, logPayload: noop, localTs: () => '', loadActiveSkills: () => [], compactGuildInfo: () => ({}),
  });
  const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
  const edits = [];
  const message = { edit: async (o) => { edits.push(o); } };
  const out = [];
  const last = () => out[out.length - 1];
  const guild = { members: { cache: new Map() }, channels: { cache: new Map() }, roles: { everyone: {} } };
  const base = (user, channelId = 'c1') => ({
    user: { id: user }, guildId: '1', guild, channelId, message,
    reply: async (r) => { out.push({ reply: r }); }, update: async (r) => { out.push({ update: r }); },
    deferUpdate: async () => { out.push({ defer: true }); }, showModal: async (m) => { out.push({ modal: m }); }, fetchReply: async () => message,
    isChatInputCommand: () => false, isButton: () => false, isStringSelectMenu: () => false, isModalSubmit: () => false,
  });
  const cmd = (user, name, ints = {}, channelId) => ({ ...base(user, channelId), isChatInputCommand: () => true, commandName: name, options: { getInteger: (n) => ints[n] ?? null, getString: () => null, getUser: () => null } });
  const button = (user, id) => ({ ...base(user), isButton: () => true, customId: id });
  const modal = (user, id, fields) => ({ ...base(user), isModalSubmit: () => true, customId: id, fields: { getTextInputValue: (k) => fields[k] } });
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

  // /crash : manche ouverte, un 2e joueur monte à bord en privé, encaisser avant le décollage refusé.
  client.emit('interactionCreate', cmd(A, 'crash', { mise: 100 }, 'c2'));
  await wait();
  const crashId = last().reply.components[0].components[0].custom_id.split(':')[2];
  assert.ok(crash.get(crashId) && /embarquement/.test(last().reply.embeds[0].title), 'crash : manche ouverte');
  client.emit('interactionCreate', cmd(B, 'crash', { mise: 200 }, 'c2'));
  await wait();
  assert.ok(last().reply.flags === 64 && /À bord/.test(last().reply.content) && crash.get(crashId).players.size === 2, 'crash : 2e joueur à bord');
  client.emit('interactionCreate', button(B, `cr:cash:${crashId}`));
  await wait();
  assert.ok(/pas encore décollé/.test(last().reply.content), 'crash : encaisser avant le décollage refusé');
  client.emit('interactionCreate', button(B, `cr:bet:${crashId}`));
  await wait();
  assert.ok(/déjà dans une manche/.test(last().reply.content), 'crash : déjà à bord, pas de fenêtre de mise');
  await wait(600);
  assert.ok(edits.some((e) => /Passagers \(2\)/.test(e.embeds[0].description)), 'crash : la minuterie met à jour le message (2 passagers)');

  // /reflexe : manche lancée, clic trop tôt éliminé en privé.
  client.emit('interactionCreate', cmd(A, 'reflexe', {}, 'c3'));
  await wait();
  const rxId = last().reply.components[0].components[0].custom_id.split(':')[2];
  assert.ok(reflexe.get(rxId).state === 'wait', 'réflexe : manche lancée');
  client.emit('interactionCreate', button(B, `rx:early:${rxId}`));
  await wait();
  assert.ok(last().reply.flags === 64 && /Trop tôt/.test(last().reply.content) && reflexe.get(rxId).out.has(B), 'réflexe : clic trop tôt éliminé');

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

  // /cum et /braquage
  const sub = (user, name, subName, target = null) => ({ ...cmd(user, name), options: { getSubcommand: () => subName, getUser: () => target, getMember: () => (target ? {} : null), getInteger: () => null, getString: () => null } });
  client.emit('interactionCreate', sub(A, 'cum', 'solde'));
  await wait();
  assert.ok(/\$CUM/.test(last().reply.embeds[0].description) && !last().reply.flags, '/cum solde : public, en $CUM');
  client.emit('interactionCreate', sub(A, 'braquage', null, { id: '999999999999999990', bot: true }));
  await wait();
  assert.ok(last().reply.flags === 64 && /bots/.test(last().reply.content), '/braquage : les bots sont refusés en privé');
  client.emit('interactionCreate', sub(A, 'braquage', null, { id: B, bot: false }));
  await wait();
  assert.ok(!last().reply.flags && /Braquage/.test(last().reply.embeds[0].title) && last().reply.allowedMentions.users.join() === B, '/braquage : résultat public, seule la victime notifiée');
  client.emit('interactionCreate', sub(A, 'braquage', null, { id: B, bot: false }));
  await wait();
  assert.ok(last().reply.flags === 64 && /Prochaine tentative/.test(last().reply.content), '/braquage : une tentative par heure');

  // /cum donner
  const give = (user, target, amount) => ({ ...cmd(user, 'cum'), options: { getSubcommand: () => 'donner', getUser: () => target, getMember: () => ({}), getInteger: () => amount, getString: () => null } });
  const [ga, gb] = [eco.balance(A), eco.balance(B)];
  client.emit('interactionCreate', give(A, { id: B, bot: false }, 50));
  await wait();
  assert.ok(!last().reply.flags && /Don/.test(last().reply.embeds[0].title) && eco.balance(A) === ga - 50 && eco.balance(B) === gb + 50, '/cum donner : don public');
  client.emit('interactionCreate', give(A, { id: B, bot: false }, 10_000_000));
  await wait();
  assert.ok(last().reply.flags === 64 && eco.balance(A) === ga - 50, '/cum donner : au-delà du solde, refus privé');

  // Serveur non autorisé
  client.emit('interactionCreate', { ...cmd(A, 'mines', { mise: 100 }), guildId: '2' });
  await wait();
  assert.ok(/non autorisé/.test(last().reply.content), 'serveur non autorisé refusé');
  assert.ok(logs.some((l) => l.startsWith('slash /mines user=')) && logs.some((l) => l.startsWith('slash /crash user=')), logs.join('\n'));

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ok jeux handlers');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
