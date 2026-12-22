'use strict';

// Câblage de src/slash_handlers.js avec un faux client : un seul écouteur interactionCreate,
// /restart refusé à un non-créateur (réponse éphémère), bouton inconnu ignoré, rien ne plante.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// Données dans un dossier jetable : createSlash vérifie la saison et rembourse les mises au démarrage (sinon data/ du dépôt).
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'slash-h-'));
const { createSlash } = require('../src/slash_handlers');
const restart = require('../src/restart');

(async () => {
  const client = new EventEmitter();
  const logs = [];
  const noop = () => {};
  createSlash({
    client,
    log: (m) => logs.push(m),
    allowedGuilds: new Set(['1']),
    rafaleState: {},
    webhookConfigured: () => false,
    postWebhook: noop,
    modelSwitch: { isActive: () => false },
    channelInAgents: () => false,
    USERMEM_AUTHOR_LIMIT: 1,
    USERMEM_OTHER_LIMIT: 1,
    USERMEM_HINT: '',
    USERMEM_ENABLED: false,
    RECENT_LIMIT: 1,
    toRecentItem: noop,
    stopConversation: noop,
    startTypingLoop: noop,
    silence: {},
    shrinkPayload: (p) => p,
    readActiveSkills: () => [],
    modelProvenance: {},
    logPayload: noop,
    localTs: () => '',
    loadActiveSkills: () => [],
    compactGuildInfo: () => ({}),
  });
  assert.equal(client.listenerCount('interactionCreate'), 1);

  const replies = [];
  const command = {
    isChatInputCommand: () => true,
    isButton: () => false,
    commandName: restart.COMMAND_NAME,
    user: { id: '42' },
    guildId: '1',
    reply: async (r) => { replies.push(r); },
  };
  client.emit('interactionCreate', command);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(replies.length, 1, 'une réponse');
  assert.equal(replies[0].flags, 64, 'éphémère');
  assert.ok(logs.some((l) => l.startsWith('slash /restart refused user=42')), logs.join('\n'));

  client.emit('interactionCreate', { isChatInputCommand: () => false, isButton: () => true, customId: 'autre:chose' });
  client.emit('interactionCreate', { isChatInputCommand: () => false, isButton: () => false });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(replies.length, 1, 'bouton inconnu et interaction muette ignorés');

  console.log('ok slash handlers');
})().catch((e) => { console.error(e); process.exit(1); });
