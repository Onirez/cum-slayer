'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createModelSwitch } = require('../src/model_switch');
const { commandPayload, createModelProvenance } = require('../src/model_provenance');
const { Rafale } = require('../src/rafale');

const [GUILD, CHANNEL, OTHER_CHANNEL, ORIGINAL, REPLY, SECOND_REPLY, GROK_REPLY, TOOL_REPLY, DISCORD_REPLY, DM_REPLY]
  = Array.from({ length: 10 }, (_, index) => String(index + 1).padStart(18, '1'));
const CREATOR = 'creator';
const WHITELISTED_MEMBER = '111111111111111123';
const BOT = 'bot';
const DEEPSEEK = 'deepseek/deepseek-v4.1-flash-1017';

function receipt(ids, { status = 0, dryRun = false, delivery = { channelId: CHANNEL, sourceId: ORIGINAL } } = {}) {
  return { status, stdout: `posted reply\n${JSON.stringify({ ok: true, dryRun, results: { reply: ids }, delivery })}\n` };
}

function lookup(provenance, value, {
  allowed = true, userId = CREATOR, expectedChannel = CHANNEL, messageId = REPLY, authorId = BOT,
  canRead = true, channelType = ChannelType.GuildText, canManage = true, threadMember = true, editedTimestamp = null,
  recipientId = CREATOR,
} = {}) {
  const calls = [];
  const channel = {
    guildId: GUILD,
    type: channelType,
    recipient: { id: recipientId },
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
    client: { user: { id: BOT }, channels: { fetch: async (id) => {
      assert.equal(id, expectedChannel);
      calls.push('dm');
      return channel;
    } } },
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
      usage: { prompt_tokens: 123, completion_tokens: 12 },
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
  assert.match(report.content, /123 en entrée · 12 en sortie/);
  assert.match(report.content, /version envoyée à l’origine/);
  assert.doesNotMatch(report.content, /fake|fixture-key/);

  const secondLink = `https://discord.com/channels/${GUILD}/${CHANNEL}/${SECOND_REPLY}`;
  assert.match((await lookup(provenance, secondLink, { messageId: SECOND_REPLY })).content, /Sail Research/);
  assert.match((await lookup(provenance, ORIGINAL, { messageId: ORIGINAL })).content, /antérieur à la collecte/);
  assert.match((await lookup(provenance, REPLY, { authorId: 'other-author' })).content, /autre auteur/);
  const checkLink = `https://discord.com/channels/${GUILD}/${OTHER_CHANNEL}/${REPLY}`;
  assert.match((await lookup(provenance, checkLink, { expectedChannel: OTHER_CHANNEL })).content, /antérieur à la collecte/);

  for (const [value, options] of [
    [REPLY, { userId: 'other' }], [REPLY, { allowed: false }],
    [secondLink.replace('discord.com', 'discord.com.example'), {}], [secondLink.replace(GUILD, ORIGINAL), {}],
  ]) assert.deepEqual((await lookup(provenance, value, options)).calls, ['reply']);
  assert.deepEqual((await lookup(provenance, REPLY, { canRead: false })).calls, ['defer', 'channel', 'edit']);
  assert.deepEqual((await lookup(provenance, checkLink, {
    expectedChannel: OTHER_CHANNEL, channelType: ChannelType.PrivateThread, canManage: false, threadMember: false,
  })).calls, ['defer', 'channel', 'threadMember', 'edit']);

  const empty = createModelProvenance({ creatorId: CREATOR });
  for (const result of [receipt([REPLY], { dryRun: true }), receipt([REPLY], { status: 1 }), receipt(null)]) {
    empty.record({ channelId: CHANNEL, model: DEEPSEEK, result });
    assert.match((await lookup(empty, REPLY)).content, /antérieur à la collecte/);
  }

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'model-provenance-'));
  const file = path.join(folder, 'provenance.sqlite');
  let durable = createModelProvenance({ creatorId: CREATOR, file });
  try {
    durable.observe(DM_REPLY, ORIGINAL);
    durable.observe(DISCORD_REPLY, CHANNEL);
    durable.observe(REPLY, CHANNEL);
    durable.record({ channelId: CHANNEL, model: DEEPSEEK, provider: 'Sail Research', result: receipt([REPLY]) });
    durable.observe(REPLY, CHANNEL);
    durable.observe(GROK_REPLY, CHANNEL);
    durable.noteRoutine({ channel_id: CHANNEL, message_id: ORIGINAL }, 'fast');
    durable.recordTool({ tool: 'act', result: receipt([GROK_REPLY]) });
    durable.noteRoutine({ channel_id: CHANNEL, interaction_id: ORIGINAL }, 'full');
    durable.recordTool({ tool: 'act', result: receipt({ messageId: SECOND_REPLY, channelId: CHANNEL }, {
      delivery: { channelId: CHANNEL, interactionId: ORIGINAL },
    }) });
    durable.recordTool({ tool: 'send', args: [CHANNEL, 'texte'], result: {
      status: 0, stdout: `posted message ids=${TOOL_REPLY} channel=${CHANNEL}\n`,
    } });
    durable.close();
    const whitelist = new Rafale({ file: path.join(folder, 'rafale.json') });
    durable = createModelProvenance({
      creatorId: CREATOR, file, isWhitelisted: (id) => whitelist.isWhitelisted(id),
    });
    assert.match((await lookup(durable, REPLY)).content, /Sail Research/);
    assert.match((await lookup(durable, GROK_REPLY, { messageId: GROK_REPLY })).content, /Routine Grok rapide/);
    assert.match((await lookup(durable, SECOND_REPLY, { messageId: SECOND_REPLY })).content, /Routine Grok complète/);
    assert.match((await lookup(durable, TOOL_REPLY, { messageId: TOOL_REPLY })).content, /Outil Discord/);
    assert.match((await lookup(durable, DISCORD_REPLY, { messageId: DISCORD_REPLY })).content, /observé sur Discord/);
    const dmLink = `https://discord.com/channels/@me/${ORIGINAL}/${DM_REPLY}`;
    assert.match((await lookup(durable, dmLink, {
      expectedChannel: ORIGINAL, messageId: DM_REPLY, channelType: ChannelType.DM,
    })).content, /observé sur Discord/);
    assert.deepEqual((await lookup(durable, dmLink, {
      expectedChannel: ORIGINAL, messageId: DM_REPLY, channelType: ChannelType.DM, recipientId: 'other',
    })).calls, ['defer', 'dm', 'edit']);

    const member = { userId: WHITELISTED_MEMBER };
    assert.deepEqual((await lookup(durable, REPLY, member)).calls, ['reply']);
    assert.ok(whitelist.whitelistAdd(WHITELISTED_MEMBER));
    assert.ok(whitelist.canToggle(WHITELISTED_MEMBER));
    assert.match((await lookup(durable, REPLY, member)).content, /Sail Research/);
    assert.deepEqual((await lookup(durable, REPLY, { ...member, allowed: false })).calls, ['reply']);
    assert.match((await lookup(durable, REPLY, { ...member, canRead: false })).content, /inaccessible/);

    const memberDm = { ...member, expectedChannel: ORIGINAL, messageId: DM_REPLY, channelType: ChannelType.DM };
    assert.match((await lookup(durable, dmLink, { ...memberDm, recipientId: WHITELISTED_MEMBER })).content, /observé sur Discord/);
    assert.match((await lookup(durable, dmLink, memberDm)).content, /inaccessible/);

    const switchRefusal = await modelSwitch.handleCommand({
      user: { id: WHITELISTED_MEMBER },
      reply: async (response) => {
        assert.equal(response.flags, MessageFlags.Ephemeral);
        return response.content;
      },
    }, true);
    assert.match(switchRefusal, /Seul le créateur/);
    assert.equal(modelSwitch.isActive(), false);

    assert.ok(whitelist.whitelistRemove(WHITELISTED_MEMBER));
    assert.ok(!whitelist.canToggle(WHITELISTED_MEMBER));
    assert.deepEqual((await lookup(durable, REPLY, member)).calls, ['reply']);
  } finally {
    durable.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
  console.log('model provenance tests passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
