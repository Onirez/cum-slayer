'use strict';

const assert = require('node:assert/strict');
const { ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createModelSwitch } = require('../src/model_switch');
const { commandPayload, createModelProvenance } = require('../src/model_provenance');

const [GUILD, CHANNEL, OTHER_CHANNEL, ORIGINAL, REPLY, SECOND_REPLY] = ['1', '2', '3', '4', '5', '6'].map((digit) => digit.repeat(18));
const CREATOR = 'creator';
const BOT = 'bot';
const DEEPSEEK = 'deepseek/deepseek-v4.1-flash-1017';

function receipt(ids, { status = 0, dryRun = false } = {}) {
  return { status, stdout: `posted reply\n${JSON.stringify({ ok: true, dryRun, results: { reply: ids } })}\n` };
}

function lookup(provenance, value, {
  allowed = true, userId = CREATOR, expectedChannel = CHANNEL, messageId = REPLY, authorId = BOT,
  canRead = true, channelType = ChannelType.GuildText, canManage = true, threadMember = true, editedTimestamp = null,
} = {}) {
  const calls = [];
  const channel = {
    guildId: GUILD,
    type: channelType,
    permissionsFor: (id) => {
      assert.equal(id, userId);
      return { has: (flags) => {
        if (flags === PermissionFlagsBits.ManageThreads) return canManage;
        assert.deepEqual(flags, [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]);
        return canRead;
      } };
    },
    members: { fetch: async ({ member }) => {
      calls.push('threadMember');
      assert.equal(member, userId);
      return threadMember ? { id: member } : null;
    } },
    messages: { fetch: async (info) => {
      assert.deepEqual(info, { message: messageId, force: true, cache: false });
      calls.push('message');
      return { id: messageId, author: { id: authorId }, editedTimestamp };
    } },
  };
  const interaction = {
    guild: { channels: { fetch: async (id, opts) => {
      assert.equal(id, expectedChannel);
      assert.deepEqual(opts, { force: true });
      calls.push('channel');
      return channel;
    } } },
    guildId: GUILD,
    channelId: CHANNEL,
    client: { user: { id: BOT } },
    user: { id: userId },
    options: { getString: () => value },
    reply: async (response) => {
      calls.push('reply');
      assert.equal(response.flags, MessageFlags.Ephemeral);
      return response.content;
    },
    deferReply: async (response) => {
      calls.push('defer');
      assert.equal(response.flags, MessageFlags.Ephemeral);
    },
    editReply: async (response) => {
      calls.push('edit');
      assert.deepEqual(response.allowedMentions, { parse: [] });
      return response.content;
    },
  };
  return provenance.handleCommand(interaction, allowed).then((content) => ({ content, calls }));
}

async function main() {
  const cmd = commandPayload();
  assert.equal(cmd.name, 'modele-message');
  assert.equal(cmd.dm_permission, false);
  assert.ok([cmd, ...cmd.options].every(({ description }) => description.length <= 100));

  const provenance = createModelProvenance({ creatorId: CREATOR });
  const modelSwitch = createModelSwitch({
    apiKey: 'fixture-key', creatorId: CREATOR, recordReply: provenance.record,
    fetchImpl: async () => ({ ok: true, json: async () => ({
      model: `${DEEPSEEK}:test`, provider: 'Sail Research',
      choices: [{ message: { content: '{"reply":"Réponse de test","model":"fake/model","provider":"fake"}' } }],
    }) }),
    sendAct: async (action) => {
      assert.equal(action.message_id, ORIGINAL);
      return receipt([REPLY, SECOND_REPLY]);
    },
  });
  await modelSwitch.handleCommand({ user: { id: CREATOR }, options: { getString: () => DEEPSEEK }, reply: async () => {} }, true);
  assert.equal(await modelSwitch.tryReply({
    trigger: 'mention', channel_id: CHANNEL, message_id: ORIGINAL, author: { id: CREATOR },
  }), true);
  await modelSwitch.handleCommand({ user: { id: CREATOR }, options: { getString: () => 'grok' }, reply: async () => {} }, true);

  const report = await lookup(provenance, REPLY, { editedTimestamp: 123 });
  assert.deepEqual(report.calls, ['defer', 'channel', 'message', 'edit']);
  assert.match(report.content, /DeepSeek|deepseek/);
  assert.ok(report.content.includes(`${DEEPSEEK}:test`) && report.content.includes('Sail Research'));
  assert.match(report.content, /version envoyée à l’origine/);
  assert.doesNotMatch(report.content, /fake|fixture-key/);

  const secondLink = `https://discord.com/channels/${GUILD}/${CHANNEL}/${SECOND_REPLY}`;
  assert.match((await lookup(provenance, secondLink, { messageId: SECOND_REPLY })).content, /Sail Research/);
  assert.match((await lookup(provenance, ORIGINAL, { messageId: ORIGINAL })).content, /Provenance inconnue/);
  assert.match((await lookup(provenance, REPLY, { authorId: 'other-author' })).content, /autre auteur/);
  const checkLink = `https://discord.com/channels/${GUILD}/${OTHER_CHANNEL}/${REPLY}`;
  assert.match((await lookup(provenance, checkLink, { expectedChannel: OTHER_CHANNEL })).content, /Provenance inconnue/);

  for (const [value, options] of [
    [REPLY, { userId: 'other' }], [REPLY, { allowed: false }],
    [secondLink.replace('discord.com', 'discord.com.example'), {}], [secondLink.replace(GUILD, ORIGINAL), {}],
  ]) assert.deepEqual((await lookup(provenance, value, options)).calls, ['reply']);
  assert.deepEqual((await lookup(provenance, REPLY, { canRead: false })).calls, ['defer', 'channel', 'edit']);
  assert.deepEqual((await lookup(provenance, checkLink, {
    expectedChannel: OTHER_CHANNEL, channelType: ChannelType.PrivateThread, canManage: false, threadMember: false,
  })).calls, ['defer', 'channel', 'threadMember', 'edit']);

  const small = createModelProvenance({ creatorId: CREATOR, maxEntries: 1 });
  for (const result of [receipt([REPLY], { dryRun: true }), receipt([REPLY], { status: 1 }), receipt(null)]) {
    small.record({ channelId: CHANNEL, model: DEEPSEEK, result });
    assert.match((await lookup(small, REPLY)).content, /Provenance inconnue/);
  }
  small.record({ channelId: CHANNEL, model: DEEPSEEK, result: receipt([REPLY, SECOND_REPLY]) });
  assert.match((await lookup(small, REPLY)).content, /Provenance inconnue/);
  assert.match((await lookup(small, SECOND_REPLY, { messageId: SECOND_REPLY })).content, /deepseek/);
  console.log('model provenance tests passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
