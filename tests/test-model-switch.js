'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { commandPayload, createModelSwitch, NEEDS_TOOLS } = require('../src/model_switch');

const CREATOR = 'creator';
const GUILD = 'guild';
const NEMO = 'mistralai/mistral-nemo';
const SOLAR = 'upstage/solar-mini-4-5';
const LING = 'inclusionai/ling-3.0-flash';
const DEEPSEEK = 'deepseek/deepseek-v4.1-flash-1017';
const payload = {
  guild_id: GUILD,
  channel_id: 'channel',
  message_id: 'original',
  trigger: 'mention',
  simple: true,
  in_agents: true,
  author: { id: CREATOR, display_name: 'Onirez', bot: false, avatar_url: 'private avatar' },
  content: 'Salut !',
  recent: [
    { message_id: 'previous', author: 'Membre', content: 'Quelqu’un est là ?' },
    { message_id: 'url', author: 'Membre', content: 'lien privé https://example.test/?signature=secret', links: ['https://example.test'] },
    { message_id: 'original', author: 'Onirez', content: 'Salut !' },
  ],
  referenced: { message_id: 'ref', author: 'Membre', content: 'Bienvenue', avatar_url: 'private avatar' },
  memory: { author: 'private memory' },
  users: { author: 'private profile' },
  skills: [{ rule: 'private skill' }],
};

async function command(modelSwitch, value, { id = CREATOR, guildId = GUILD, allowed = true } = {}) {
  const response = await modelSwitch.handleCommand({
    guildId,
    user: { id },
    options: { getString: (name) => { assert.equal(name, 'modele'); return value; } },
    reply: (result) => result,
  }, allowed);
  assert.equal(response.flags, 64);
  return response.content;
}

function completion(obj, extras = {}) {
  return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(obj) }, ...extras }] }) };
}

async function main() {
  const cmd = commandPayload();
  assert.equal(cmd.name, 'switch');
  assert.equal(cmd.dm_permission, false);
  assert.ok(cmd.description.length <= 100 && cmd.options[0].description.length <= 100);
  assert.equal(cmd.options[0].required, false);
  assert.deepEqual(cmd.options[0].choices.map(({ value }) => value), [
    'grok', NEMO, SOLAR, LING, DEEPSEEK,
  ]);

  const requests = [];
  const actions = [];
  const logs = [];
  let answer = () => completion({
    reply: 'Salut **Onirez**', react: '💀', channel_id: 'fake', author_id: 'fake',
    memory_append: ['fake'],
    user_notes: ['fake'], skill_create: { rule: 'fake' },
  });
  let sendResult = () => ({ status: 0 });
  const modelSwitch = createModelSwitch({
    creatorId: CREATOR,
    apiKey: 'test-key',
    log: (line) => logs.push(line),
    fetchImpl: (url, opts) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(opts.headers.Authorization, 'Bearer test-key');
      assert.equal(opts.method, 'POST');
      requests.push(JSON.parse(opts.body));
      return answer();
    },
    sendAct: async (action) => { actions.push(action); return sendResult(); },
  });

  assert.match(await command(modelSwitch, null), /Grok/);
  assert.equal(modelSwitch.isActive(), false);
  assert.equal(await modelSwitch.tryReply(payload), false);
  assert.match(await command(modelSwitch, NEMO, { id: 'admin' }), /Seul le créateur/);
  assert.match(await command(modelSwitch, NEMO, { allowed: false }), /Seul le créateur/);
  assert.match(await command(modelSwitch, 'model/inconnu'), /liste/);
  assert.match(await command(createModelSwitch({ creatorId: CREATOR }), NEMO), /clé API/);
  assert.match(await command(modelSwitch, NEMO), /Nemo/);
  assert.equal(modelSwitch.isActive(), true);
  assert.match(await command(modelSwitch, null), /Nemo/);
  assert.match(await command(modelSwitch, null, { guildId: 'other' }), /Nemo/);

  const excluded = [
    { interaction_id: 'ix' }, { message_id: null }, { trigger: 'daily_roast' },
    { trigger: 'slash_fiche' }, { trigger: 'rafale_start' }, { trigger: 'unrecognised' },
  ];
  for (const change of excluded) assert.equal(await modelSwitch.tryReply({ ...payload, ...change }), false);
  assert.equal(requests.length, 0);

  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(requests[0].model, NEMO);
  assert.equal(requests[0].reasoning, undefined);
  assert.equal(requests[0].max_tokens, 768);
  assert.deepEqual(requests[0].provider, {
    require_parameters: true,
    max_price: { prompt: 0.04, completion: 0.10, request: 0 },
  });
  assert.equal(requests[0].messages[0].content, fs.readFileSync(path.join(__dirname, '../prompts/ROUTINE_PROMPT.fast.fr.md'), 'utf8'));
  const context = (request) => JSON.parse(request.messages[1].content.split('\n').at(-1));
  assert.deepEqual(context(requests[0]), {
    author: { display_name: 'Onirez', bot: false, is_creator: true },
    content: 'Salut !', is_dm: false, in_agents: true, trigger: 'mention', rafale_active: false,
    referenced: { author: 'Membre', content: 'Bienvenue' },
    recent: [
      { author: 'Membre', content: 'Quelqu’un est là ?' },
      { author: 'Membre', content: 'lien privé [lien]', link_count: 1 },
    ],
  });
  assert.deepEqual(actions, [{
    channel_id: 'channel', message_id: 'original', author_id: CREATOR,
    reply: 'Salut **Onirez**', react: '💀',
  }]);

  const dm = { ...payload, guild_id: null, channel_id: 'dm-channel', trigger: 'dm', is_dm: true, in_agents: false };
  assert.equal(await modelSwitch.tryReply(dm), true);
  assert.equal(context(requests.at(-1)).is_dm, true);
  assert.equal(actions.at(-1).channel_id, 'dm-channel');

  answer = () => completion({ reply: null, react: null });
  assert.equal(await modelSwitch.tryReply({ ...payload, trigger: 'rafale', rafale: { internal: 'not sent' } }), true);
  assert.equal(context(requests.at(-1)).rafale_active, true);
  assert.equal(context(requests.at(-1)).rafale, undefined);

  const attached = {
    ...payload, simple: false, content: '',
    attachments_summary: [{ kind: 'video', filename: 'clip.mp4', duration: 10, url: 'https://example.test/signed' }],
    embeds: [{ title: 'Un extrait', description: 'Regarde https://example.test/signed', video: { url: 'http://example.test' } }],
    videos: [{ url: 'https://example.test/download' }],
  };
  assert.equal(await modelSwitch.tryReply(attached), true);
  const mediaContext = context(requests.at(-1));
  assert.deepEqual(mediaContext.attachments_summary, [{ kind: 'video', filename: 'clip.mp4', duration: 10 }]);
  assert.deepEqual(mediaContext.embeds, [{ title: 'Un extrait', description: 'Regarde [lien]', media: true }]);
  assert.equal(mediaContext.video_count, 1);
  assert.ok(!JSON.stringify(mediaContext).includes('example.test'));

  for (const output of [
    { delegate: true },
    { reply: 'Action fictive', actions: [{ type: 'delete_channel' }] },
    { reply: 'Fichier fictif', files: [{ path: 'local.txt' }] },
  ]) {
    answer = () => completion(output);
    assert.equal(await modelSwitch.tryReply(attached), NEEDS_TOOLS);
    assert.equal(actions.length, 2);
  }

  answer = () => completion({ reply: null, react: null });
  assert.match(await command(modelSwitch, SOLAR), /Solar/);
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(requests.at(-1).model, SOLAR);
  assert.equal(requests.at(-1).reasoning, undefined);
  assert.match(await command(modelSwitch, LING), /Ling/);
  assert.equal(await modelSwitch.tryReply({ ...payload, trigger: 'follow' }), true);
  assert.equal(requests.at(-1).model, LING);
  assert.deepEqual(requests.at(-1).reasoning, { enabled: false });
  assert.deepEqual(requests.at(-1).provider, requests[0].provider);
  assert.match(await command(modelSwitch, DEEPSEEK), /DeepSeek V4\.1 Flash 1017 \(Sail\)/);
  assert.equal(await modelSwitch.tryReply(dm), true);
  assert.equal(requests.at(-1).model, DEEPSEEK);
  assert.deepEqual(requests.at(-1).reasoning, { enabled: false });
  assert.deepEqual(requests.at(-1).provider, {
    require_parameters: true,
    only: ['sail-research'],
    max_price: { prompt: 0.02, completion: 0.20, request: 0 },
  });
  assert.equal(actions.length, 2);

  for (const badAnswer of [
    () => ({ ok: false, status: 404 }),
    () => ({ ok: false, status: 429 }),
    () => { throw new Error('test-key and private context'); },
    () => completion({ reply: 42, react: null }),
    () => completion({ reply: null, react: 'not an emoji' }),
    () => completion({ reply: 'hidden', react: '💀' }, { finish_reason: 'content_filter' }),
    () => completion({ files: [] }),
  ]) {
    answer = badAnswer;
    assert.equal(await modelSwitch.tryReply(payload), false);
  }
  assert.equal(actions.length, 2);
  assert.ok(logs.every((line) => !line.includes('test-key') && !line.includes('private context')));

  answer = () => completion({ reply: 'Envoyé', react: '💀' });
  sendResult = () => { throw new Error('send result unknown'); };
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(actions.length, 3);
  assert.match(logs.at(-1), /Discord send failed/);

  const { promise, resolve } = Promise.withResolvers();
  answer = () => promise;
  const first = modelSwitch.tryReply(payload);
  const second = modelSwitch.tryReply(payload);
  assert.equal(await modelSwitch.tryReply(payload), false);
  resolve(completion({ reply: null, react: null }));
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(await modelSwitch.tryReply(payload), true);

  assert.match(await command(modelSwitch, 'grok'), /Grok/);
  assert.equal(modelSwitch.isActive(), false);
  assert.equal(await modelSwitch.tryReply(payload), false);
  assert.equal(await modelSwitch.tryReply(dm), false);
  console.log('model switch tests passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
