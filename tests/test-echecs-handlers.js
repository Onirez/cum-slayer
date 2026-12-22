'use strict';
// /echecs de bout en bout avec un faux client : lancement contre l'IA, menu de la pièce, menu de la case, réponse de l'IA,
// saisie d'un coup par fenêtre, refus d'un tiers, abandon.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = path.dirname(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'echecs-h-')), 'echecs.json'));
process.env.ECHECS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'echecs-h-')), 'echecs.json');
const { EventEmitter } = require('node:events');
const { createSlash } = require('../src/slash_handlers');
const echecs = require('../src/echecs');

(async () => {
  const client = new EventEmitter();
  client.user = { id: '999' };
  const noop = () => {};
  createSlash({
    client, log: noop, allowedGuilds: new Set(['1']), rafaleState: {}, webhookConfigured: () => false, postWebhook: noop,
    modelSwitch: { isActive: () => false }, channelInAgents: () => false, USERMEM_AUTHOR_LIMIT: 1, USERMEM_OTHER_LIMIT: 1, USERMEM_HINT: '',
    USERMEM_ENABLED: false, RECENT_LIMIT: 1, toRecentItem: noop, stopConversation: noop, startTypingLoop: noop, silence: {}, shrinkPayload: (p) => p,
    readActiveSkills: () => [], modelProvenance: {}, logPayload: noop, localTs: () => '', loadActiveSkills: () => [], compactGuildInfo: () => ({}),
  });
  const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
  // Attend une condition (la réponse de l'IA arrive en quelques dizaines de ms) au lieu d'une pause fixe.
  const until = async (cond, ms = 5000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await wait(20); };
  const edits = [];
  const message = { edit: async (o) => { edits.push(o); } };
  const out = [];
  const base = (user) => ({ user: { id: user }, guildId: '1', channelId: 'c1', message, reply: async (r) => { out.push({ reply: r }); }, update: async (r) => { out.push({ update: r }); } });

  const cmd = { ...base('42'), isChatInputCommand: () => true, isButton: () => false, commandName: 'duel', fetchReply: async () => message,
    options: { getUser: () => null, getInteger: () => null, getString: (n) => (n === 'jeu' ? 'echecs' : n === 'niveau' ? 'facile' : n === 'couleur' ? 'w' : null) } };
  client.emit('interactionCreate', cmd);
  await wait();
  assert.equal(out.length, 1, 'partie lancée');
  assert.ok(out[0].reply.embeds[0].description.includes('IA Facile'), 'affiche le niveau de l\'IA');
  const g = [...[echecs.get(out[0].reply.components[0].components[0].custom_id.split(':')[2])]][0];
  assert.ok(g && g.state === 'playing');

  const select = (user, id, values) => ({ ...base(user), isChatInputCommand: () => false, isButton: () => false, isModalSubmit: () => false, isStringSelectMenu: () => true, customId: id, values });
  client.emit('interactionCreate', select('42', `ch:sel:${g.id}`, ['e2']));
  await wait();
  assert.ok(out[1].update.components.length === 3, 'case d\'arrivée proposée après le choix de la pièce');
  client.emit('interactionCreate', select('77', `ch:sel:${g.id}`, ['d2']));
  await wait();
  assert.ok(out[2].reply.flags === 64 && /ne joues pas|Pas touche/.test(out[2].reply.content), 'un tiers est refusé en privé');
  client.emit('interactionCreate', select('42', `ch:mv:${g.id}:0`, ['e2e4']));
  await until(() => edits.length >= 1 && g.chess.history().length === 2);
  assert.ok(out[3].update.embeds[0].description.includes('réfléchit'), 'message « l\'IA réfléchit »');
  assert.ok(edits.length >= 1 && g.chess.history().length === 2, 'l\'IA répond en éditant le message');

  const modal = (user, id, text) => ({ ...base(user), isChatInputCommand: () => false, isButton: () => false, isStringSelectMenu: () => false, isModalSubmit: () => true, customId: id, fields: { getTextInputValue: () => text } });
  client.emit('interactionCreate', modal('42', `ch:mod:${g.id}`, 'zzzz'));
  await wait();
  assert.ok(out[4].reply.flags === 64 && out[4].reply.content.includes('pas un coup légal'), 'saisie invalide : explication privée');
  client.emit('interactionCreate', modal('42', `ch:mod:${g.id}`, 'Cf3'));
  await until(() => g.chess.history().length === 4 && !g.thinking);
  assert.ok(g.chess.history().length === 4, 'saisie valide : coup joué puis réponse de l\'IA');

  const button = (user, id) => ({ ...base(user), isChatInputCommand: () => false, isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false, customId: id });
  client.emit('interactionCreate', button('77', `ch:res:${g.id}`));
  await wait();
  assert.ok(out[out.length - 1].reply.flags === 64 && g.state === 'playing', 'abandon : un tiers est refusé');
  client.emit('interactionCreate', button('42', `ch:res:${g.id}`));
  await wait();
  const ask = out[out.length - 1].reply;
  assert.ok(ask.flags === 64 && ask.components[0].components[0].custom_id === `ch:rok:${g.id}` && g.state === 'playing', 'abandon : confirmation privée d\'abord, la partie continue');
  const editsBefore = edits.length;
  client.emit('interactionCreate', button('42', `ch:rok:${g.id}`));
  await wait();
  const last = out[out.length - 1];
  assert.ok(last.update.components.length === 0 && g.state === 'done' && g.result.kind === 'abandon', 'abandon confirmé : partie terminée');
  assert.ok(edits.length === editsBefore + 1 && edits[edits.length - 1].components.length === 0, 'abandon confirmé : le message de la partie est mis à jour');
  client.emit('interactionCreate', button('42', `ch:res:${g.id}`));
  await wait();
  assert.ok(/terminée/.test(out[out.length - 1].reply.content), 'bouton d\'une partie finie : réponse privée');
  const eloCmd = (opts) => ({ ...base('42'), isChatInputCommand: () => true, isButton: () => false, commandName: 'elo', options: { getString: () => opts.board || null, getUser: () => opts.user || null } });
  client.emit('interactionCreate', eloCmd({}));
  client.emit('interactionCreate', eloCmd({ board: 'echecs', user: { id: '43' } }));
  await wait();
  const eloOut = out.slice(-2).map((x) => JSON.stringify(x.reply));
  assert.ok(eloOut[0].includes('📊 Elo') && eloOut[0].includes('<@42>'), '/elo : profil de soi');
  assert.ok(eloOut[1].includes('Classement') && eloOut[1].includes('Échecs'), '/elo classement : top 10 du jeu');
  const pfc = (user) => ({ ...base('42'), isChatInputCommand: () => true, isButton: () => false, commandName: 'duel', fetchReply: async () => message, options: { getUser: () => user, getInteger: () => null, getString: () => null, getMember: () => null } });
  client.emit('interactionCreate', pfc(null));
  await wait();
  assert.ok(out[out.length - 1].reply.flags === 64 && /Choisis un membre/.test(out[out.length - 1].reply.content), '/duel sans membre ni jeu : refus clair');
  client.emit('interactionCreate', pfc({ id: '4343', bot: false, username: 'x' }));
  await wait();
  assert.ok(out[out.length - 1].reply.embeds[0].title.includes('Duel') || JSON.stringify(out[out.length - 1].reply).includes('<@4343>'), '/duel pierre-feuille-ciseaux par défaut : défi envoyé');
  assert.ok(require('../src/slash').RETIRED_COMMANDS.includes('echecs'), 'ancienne commande /echecs désenregistrée');
  // ---- puissance 4 ----
  const p4cmd = { ...base('50'), isChatInputCommand: () => true, isButton: () => false, commandName: 'duel', fetchReply: async () => message,
    options: { getUser: () => null, getInteger: () => null, getString: (n) => (n === 'jeu' ? 'puissance4' : n === 'niveau' ? 'facile' : null) } };
  client.emit('interactionCreate', p4cmd);
  await wait();
  const p4reply = out[out.length - 1].reply;
  assert.ok(p4reply.embeds[0].title.includes('Puissance 4') && p4reply.components.length === 2, '/duel jeu:Puissance 4 contre l\'IA : partie lancée avec les boutons');
  const p4id = p4reply.components[0].components[0].custom_id.split(':')[2];
  const p4btn = (user, id) => ({ ...base(user), isChatInputCommand: () => false, isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false, customId: id });
  client.emit('interactionCreate', p4btn('50', `p4:col:${p4id}:3`));
  await wait();
  assert.ok(JSON.stringify(out[out.length - 1].update).includes('IA : colonne'), 'puissance 4 : un clic joue ton coup et celui de l\'IA en un seul affichage');
  client.emit('interactionCreate', p4btn('51', `p4:col:${p4id}:3`));
  await wait();
  assert.ok(out[out.length - 1].reply.flags === 64, 'puissance 4 : un tiers est refusé en privé');
  client.emit('interactionCreate', p4btn('50', `p4:res:${p4id}`));
  await wait();
  assert.ok(out[out.length - 1].reply.flags === 64 && out[out.length - 1].reply.components[0].components[0].custom_id === `p4:rok:${p4id}`, 'puissance 4 : abandon à confirmer');
  const p4edits = edits.length;
  client.emit('interactionCreate', p4btn('50', `p4:rok:${p4id}`));
  await wait();
  assert.ok(out[out.length - 1].update.components.length === 0 && edits.length === p4edits + 1 && edits[edits.length - 1].components.length === 0, 'puissance 4 : abandon confirmé, message de la partie mis à jour');
  console.log('echecs-handlers: ok');
})().catch((err) => { console.error(err); process.exit(1); });
