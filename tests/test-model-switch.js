'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { commandPayload, createModelSwitch } = require('../src/model_switch');

const CREATOR = 'creator';
const GUILD = 'guild';
const NEMO = 'mistralai/mistral-nemo';
const SOLAR = 'upstage/solar-mini-4-5';
const LING = 'inclusionai/ling-3.0-flash';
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
    { message_id: 'url', author: 'Membre', content: 'lien privé', links: ['https://example.test'] },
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
    'grok', NEMO, SOLAR, LING,
  ]);

  const requests = [];
  const actions = [];
  const logs = [];
  let answer = () => completion({
    reply: 'Salut **Onirez**', react: '💀', channel_id: 'fake', author_id: 'fake',
    actions: [{ type: 'purge' }], files: [{ path: '/etc/passwd' }], memory_append: ['fake'],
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
  assert.equal(await modelSwitch.tryReply(payload), false);
  assert.match(await command(modelSwitch, NEMO, { id: 'admin' }), /Seul le créateur/);
  assert.match(await command(modelSwitch, NEMO, { allowed: false }), /Seul le créateur/);
  assert.match(await command(modelSwitch, 'model/inconnu'), /liste/);
  assert.match(await command(createModelSwitch({ creatorId: CREATOR }), NEMO), /clé API/);
  assert.match(await command(modelSwitch, NEMO), /Nemo/);
  assert.match(await command(modelSwitch, null), /Nemo/);
  assert.match(await command(modelSwitch, null, { guildId: 'other' }), /Grok/);

  const excluded = [
    { guild_id: 'other' }, { is_dm: true }, { interaction_id: 'ix' }, { rafale: {} },
    { trigger: 'daily_roast' }, { trigger: 'slash_fiche' }, { simple: false },
    { content: 'Regarde cette photo' }, { content: 'Supprime ce salon' },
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
  const userMessage = requests[0].messages[1].content;
  assert.deepEqual(JSON.parse(userMessage.slice(userMessage.indexOf('\n') + 1)), {
    author: { display_name: 'Onirez', bot: false, is_creator: true },
    content: 'Salut !', in_agents: true, trigger: 'mention',
    referenced: { author: 'Membre', content: 'Bienvenue' },
    recent: [{ author: 'Membre', content: 'Quelqu’un est là ?' }],
  });
  assert.deepEqual(actions, [{
    channel_id: 'channel', message_id: 'original', author_id: CREATOR,
    reply: 'Salut **Onirez**', react: '💀',
  }]);

  answer = () => completion({ reply: null, react: null });
  assert.match(await command(modelSwitch, SOLAR), /Solar/);
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(requests.at(-1).model, SOLAR);
  assert.equal(requests.at(-1).reasoning, undefined);
  assert.match(await command(modelSwitch, LING), /Ling/);
  assert.equal(await modelSwitch.tryReply({ ...payload, trigger: 'follow' }), true);
  assert.equal(requests.at(-1).model, LING);
  assert.deepEqual(requests.at(-1).reasoning, { enabled: false });
  assert.equal(actions.length, 1);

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
  assert.equal(actions.length, 1);
  assert.ok(logs.every((line) => !line.includes('test-key') && !line.includes('private context')));

  answer = () => completion({ reply: 'Envoyé', react: '💀' });
  sendResult = () => { throw new Error('send result unknown'); };
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(actions.length, 2);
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
  assert.equal(await modelSwitch.tryReply(payload), false);
  console.log('model switch tests passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
