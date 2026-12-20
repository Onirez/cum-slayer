'use strict';
// Voix automatique (src/auto_voice.js) : rejoindre le salon le plus rempli, partir quand il n'y a plus d'humain,
// revenir quand le bot est déplacé. Faux client et faux serveur, sans Discord.
const assert = require('assert');
const { createAutoVoice } = require('../src/auto_voice');

const GUILD = '100000000000000001';
const BOT = '100000000000000002';
const A = '100000000000000011';
const B = '100000000000000012';
const logs = [];
const sent = [];
global.fetch = async () => ({ status: 404, json: async () => null }); // le repli REST du départ ne doit jamais toucher Discord

const channels = new Map([[A, { id: A, name: 'a', type: 2, joinable: true }], [B, { id: B, name: 'b', type: 2, joinable: true }]]);
const voiceStates = new Map();
const guild = {
  id: GUILD, afkChannelId: null, channels: { cache: channels }, members: { cache: new Map() },
  voiceStates: { cache: voiceStates }, shard: { send: (p) => sent.push(p.d) },
};
const client = { user: { id: BOT }, guilds: { cache: new Map([[GUILD, guild]]) }, users: { cache: new Map() } };
const setHuman = (id, channelId) => {
  if (channelId) voiceStates.set(id, { id, channelId, member: { user: { bot: false } } });
  else voiceStates.delete(id);
};
const greeter = { heldChannel: () => null };
const av = createAutoVoice({
  client, log: (m) => logs.push(m), allowedGuilds: new Set([GUILD]), getGreeter: () => greeter,
  AUTO_VOICE: true, AUTO_VOICE_DEBOUNCE_MS: 10, AUTO_VOICE_RESYNC_MS: 60000, AUTO_VOICE_RETURN_MS: 20, AUTO_VOICE_LEAVE_RETURN_MS: 20, VOICE_GREET: false,
});

// 2 humains en A, 1 en B : le bot rejoint A, micro ouvert, casque coupé
setHuman('1', A); setHuman('2', A); setHuman('3', B);
av.syncAutoVoice('ready');
assert.deepStrictEqual(sent.at(-1), { guild_id: GUILD, channel_id: A, self_mute: false, self_deaf: true });
assert.ok(logs.some((l) => /auto-voice join .*channel=a\(/.test(l)), 'join journalisé');

// le bot est dans A (état Discord) : pas de nouvel op 4
voiceStates.set(BOT, { id: BOT, channelId: A, member: { user: { bot: true } } });
const n = sent.length;
av.syncAutoVoice('resync');
assert.strictEqual(sent.length, n, 'déjà en place : rien à renvoyer');

// déplacé de force dans un salon vide alors que des humains restent : retour programmé
voiceStates.set(BOT, { id: BOT, channelId: B, member: { user: { bot: true } } });
setHuman('3', null);
assert.strictEqual(av.handleBotVoiceDisplacement(guild, B, 'voiceStateUpdate'), true, 'retour programmé');
assert.ok(logs.some((l) => /auto-voice return scheduled/.test(l)));

// plus aucun humain : le bot part
setHuman('1', null); setHuman('2', null);
av.syncAutoVoice('voiceStateUpdate');
assert.deepStrictEqual(sent.at(-1), { guild_id: GUILD, channel_id: null, self_mute: false, self_deaf: true });
assert.ok(logs.some((l) => /auto-voice leave/.test(l)));

// arrêt propre : plus aucune minuterie en attente côté module
av.stopAutoVoice();
console.log('test-auto-voice ok');
process.exit(0); // le repli REST du départ garde un minuteur de 8 s
