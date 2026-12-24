'use strict';
// Gestionnaire messageCreate (src/message_handler.js) : un seul écouteur, messages ignorés (serveur non autorisé,
// message système), une mention humaine dans AGENTS qui part vers la routine, et les ROY gagnés en parlant (serveur
// autorisé, un gain par minute). Faux client, sans Discord.
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-handler-'));
const { createMessageHandler } = require('../src/message_handler');
const economy = require('../src/economy');
economy.useLocal({ bank: 1_000_000, start: 1000 });

const GUILD = '100000000000000001';
const CHAN = '100000000000000003';
const BOT = '100000000000000002';
const HUMAN = '100000000000000009';
const noop = () => {};
const logs = [];
const posted = [];
const triggers = [];
const listeners = [];
const client = { user: { id: BOT }, on: (ev, fn) => listeners.push([ev, fn]) };
const typing = { enabled: false, noteRealTrigger: noop };
const deps = {
  client, log: (m) => logs.push(m), debug: noop, allowedGuilds: new Set([GUILD]), getHallOfFame: () => null,
  silence: { isStale: () => false, isPaused: () => false, resume: noop, handle: () => false, note: noop },
  rafaleState: { onBotMessage: () => ({ inactive: true }), get: () => null },
  botLoopGuard: { noteHuman: noop, isCapped: () => false, check: () => ({ ok: true }), record: noop, max: 5 },
  botClashCap: { noteHuman: noop, isCapped: () => false, record: noop, max: 5 },
  followSessions: typing, modelSwitch: { isActive: () => true }, modelProvenance: { note: noop },
  USERMEM_ENABLED: false, ALLOW_DMS: true, CREATOR_USER_ID: '1', stopTypingLoop: noop, startTypingLoop: noop,
  channelInAgents: () => true, webhookConfigured: () => true,
  postWebhook: async (payload) => { posted.push(payload); return true; },
  recordTrigger: (m, t) => triggers.push(t), isSlashResponse: () => false, tryReminder: async () => false,
  maybeScheduleFollow: () => false, markTriggered: noop, isReplyToBot: async () => false,
  isBotMentioned: () => true, hasKeyword: () => false, hasBotAlias: () => false, hasExplicitMentionToken: () => true,
  getMessageConversation: async (m) => ({ content: m.content, referenced: null, recent: [], conversation: undefined }),
  compactMentions: () => ({}), compactGuildInfo: () => null, checkRateLimits: () => ({ ok: true }),
  authorName: () => 'Humain', voiceContextOf: () => null, protegeFieldsFor: () => ({}), gamesFieldFor: () => ({}),
  loadUserContext: () => undefined, loadPrefetchedMemory: () => undefined, loadActiveSkills: () => [],
  logPayload: noop, shrinkPayload: noop,
};
createMessageHandler(deps);
assert.deepStrictEqual(listeners.map((l) => l[0]), ['messageCreate'], 'un seul écouteur messageCreate');
const handle = listeners[0][1];

const msg = (extra = {}) => ({
  id: '100000000000000100', guildId: GUILD, channelId: CHAN, content: '<@' + BOT + '> salut', system: false,
  author: { id: HUMAN, username: 'h', bot: false, displayAvatarURL: () => null },
  attachments: new Map(), embeds: [], stickers: new Map(), mentions: { users: new Map(), roles: new Map(), repliedUser: null },
  reference: null, createdTimestamp: Date.now(), channel: { id: CHAN, name: 'c' }, guild: { id: GUILD }, ...extra,
});

(async () => {
  await handle(msg({ guildId: '100000000000000777' }));
  await handle(msg({ system: true }));
  assert.strictEqual(posted.length, 0, 'serveur non autorisé et message système : rien envoyé');
  assert.strictEqual(economy.balance(HUMAN), 1000, 'serveur non autorisé : pas de ROY');

  await handle(msg());
  assert.strictEqual(posted.length, 1, 'une mention humaine part vers la routine');
  assert.strictEqual(posted[0].trigger, 'mention');
  assert.strictEqual(posted[0].author.id, HUMAN);
  assert.deepStrictEqual(triggers, ['mention']);
  assert.strictEqual(economy.balance(HUMAN), 1000 + economy.TALK, 'message humain : +10 ROY');
  await handle(msg({ id: '100000000000000101', content: 'encore' }));
  assert.strictEqual(economy.balance(HUMAN), 1000 + economy.TALK, 'un gain par minute au plus');
  console.log('test-message-handler ok');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
