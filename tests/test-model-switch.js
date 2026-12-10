'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  commandPayload, createModelSwitch, isSelfHarm, fallbackOrder, OPENROUTER_MODELS,
  TIMEOUT_MS, FALLBACK_TIMEOUT_MS, SWITCH_BUDGET_MS,
} = require('../src/model_switch');
const { loadSwitchConversation } = require('../src/switch_context');
const { assembleRafaleStartPayload } = require('../src/rafale');
const { prepareOutgoing } = require('../src/webhook_payload');

const CREATOR = 'creator';
const GUILD = 'guild';
const REMOVED_NEMO = 'mistralai/mistral-nemo';
const LUNARIS = 'sao10k/l3-lunaris-8b';
const GLM = 'z-ai/glm-5.3-flash';
const QWEN = 'qwen/qwen3.7-flash';
const HY4 = 'tencent/hy4-flash';
const SOLAR = 'upstage/solar-mini-4-5';
const LING = 'inclusionai/ling-3.0-flash';
const DEEPSEEK = 'deepseek/deepseek-v4.1-flash-1017';
const DEEPSEEK_LABEL = /DeepSeek V4\.1 Flash 1017 \(Ambient → Sail\)/;
const EXPECTED_MODELS = [LUNARIS, GLM, QWEN, HY4, SOLAR, LING, DEEPSEEK];
const SAIL_ROUTE = {
  require_parameters: true,
  only: ['sail-research'],
  max_price: { prompt: 0.02, completion: 0.20, request: 0 },
};
const AMBIENT_ROUTE = {
  require_parameters: true,
  only: ['ambient'],
  max_price: { prompt: 0.045, completion: 0.25, request: 0 },
};
const DEFAULT_ROUTE = {
  require_parameters: true,
  max_price: { prompt: 0.04, completion: 0.10, request: 0 },
};
const LUNARIS_ROUTE = {
  max_price: { prompt: 0.04, completion: 0.10, request: 0 },
};
const FAST_PROMPT = fs.readFileSync(path.join(__dirname, '../prompts/ROUTINE_PROMPT.fast.fr.md'), 'utf8');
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

async function command(modelSwitch, value, { id = CREATOR, guildId = GUILD, allowed = true, duree = null } = {}) {
  const response = await modelSwitch.handleCommand({
    guildId,
    user: { id },
    options: { getString: (name) => { assert.ok(name === 'modele' || name === 'duree', name); return name === 'duree' ? duree : value; } },
    reply: (result) => result,
  }, allowed);
  assert.equal(response.flags, 64);
  return response.content;
}

function completion(obj, extras = {}, metadata = {}) {
  return { ok: true, json: async () => ({ ...metadata, choices: [{ message: { content: JSON.stringify(obj) }, ...extras }] }) };
}

function assertOpenRouterPrompt({ role, content: prompt }) {
  assert.equal(role, 'system');
  assert.equal(prompt.slice(0, FAST_PROMPT.length), FAST_PROMPT);
  const style = prompt.slice(FAST_PROMPT.length);
  assert.match(style, /^\n\n## Répartie OpenRouter\n/);
  for (const cue of ['détail précis', 'rafale_start', 'is_creator']) {
    assert.ok(style.includes(cue), `répartie OpenRouter : « ${cue} » manquant`);
  }
}

async function checkHistory() {
  const channelId = 'same-channel';
  const entry = (id, fields = {}) => ({ id, channelId, ...fields });
  const ref = (id, refChannel = channelId) => ({ messageId: id, channelId: refChannel });
  const messages = [entry('101'), entry('80'), entry('7', { reference: ref('4') }),
    entry('90', { channelId: 'other-channel' }), entry('86', { system: true }), entry('100')];
  const quotes = new Map([
    ['10', entry('10', { reference: ref('7') })], ['4', entry('4', { reference: ref('3') })],
  ]);
  const calls = [];
  const channel = { messages: { fetch: async (options) => {
    calls.push(options);
    if (options.before) return new Map(messages.map((message) => [message.id, message]));
    if (quotes.has(options.message)) return quotes.get(options.message);
    throw new Error('inaccessible message');
  } } };
  const target = entry('100', { channel, reference: ref('10') });
  const history = await loadSwitchConversation(target);
  assert.deepEqual(history.recent.map(({ id }) => id), ['7', '80']);
  assert.equal(history.referenced.id, '10');
  assert.deepEqual(history.replyChain.map(({ id }) => id), ['4', '7']);
  assert.deepEqual(calls, [
    { limit: 24, before: '100', cache: false }, { message: '10', cache: false }, { message: '4', cache: false },
  ]);

  calls.length = 0;
  const crossChannel = await loadSwitchConversation({ ...target, reference: ref('10', 'other-channel') });
  assert.equal(crossChannel.referenced, null);
  assert.deepEqual(crossChannel.replyChain, []);
  assert.deepEqual(calls, [{ limit: 24, before: '100', cache: false }]);

  const unavailable = await loadSwitchConversation({ ...target, reference: ref('9') });
  assert.equal(unavailable.referenced, null);
  assert.deepEqual(unavailable.recent.map(({ id }) => id), ['7', '80']);
}

async function checkRafaleStart() {
  const record = {
    channel_id: '100000000000000001', bot_id: '100000000000000002', bot_name: 'Bot cible',
    started_by: CREATOR, started_by_name: 'Créateur', started_at: 1_800_000_000_000,
  };
  const opener = (topic) => prepareOutgoing(assembleRafaleStartPayload({
    record, topic,
    recent: [{ author: 'Membre', message_id: '100000000000000003', content: 'On discutait du club de robotique.' }],
  }));
  const requests = [];
  const actions = [];
  const traces = [];
  let answer = () => completion({ reply: 'Le sujet mérite un débat. Tu commencerais par quoi ?', react: '💀' });
  const sendResult = { status: 0 };
  const modelSwitch = createModelSwitch({
    creatorId: CREATOR, apiKey: 'test-key',
    fetchImpl: (_url, { body }) => {
      const request = JSON.parse(body);
      requests.push(request);
      return answer(request);
    },
    sendAct: async (action) => { actions.push(action); return sendResult; },
    recordReply: (trace) => traces.push(trace),
  });
  const topic = opener('Les robots devraient-ils avoir un salaire ? https://example.test/?secret=fixture');
  assert.equal(await modelSwitch.tryReply(topic), null, 'Grok still handles the opener when active');
  assert.match(await command(modelSwitch, HY4), /Hy4/);
  for (const invalid of [
    { ...topic, message_id: 'source' },
    { ...topic, rafale: { ...topic.rafale, active: false } },
    { ...topic, rafale: { ...topic.rafale, bot_id: 'invalid' } },
    { ...topic, rafale: { ...topic.rafale, channel_id: 'other' } },
    { ...topic, rafale: { ...topic.rafale, started_at: null } },
  ]) assert.equal(await modelSwitch.tryReply(invalid), false);
  assert.equal(requests.length, 0);

  const otherId = '100000000000000004';
  const reply = 'Un salaire changerait la façon de répartir les tâches. Tu fixerais quel critère ?';
  answer = ({ model }) => model === HY4
    ? completion({ reply: `<@${otherId}>`, react: '💀' })
    : completion({ reply: `<@!${record.bot_id}> ${reply} <@${otherId}>`, react: '💀' }, {}, { model, provider: 'Test' });
  assert.equal(await modelSwitch.tryReply(topic), true);
  assert.deepEqual(requests.map(({ model }) => model), [HY4, SOLAR]);
  const readContext = (request) => JSON.parse(request.messages[1].content.split('\n').at(-1));
  const systemPrompt = requests[0].messages[0].content;
  assertOpenRouterPrompt(requests[0].messages[0]);
  for (const request of requests) {
    assert.match(request.messages[1].content, /question ouverte/i);
    assert.equal(request.messages[0].content, systemPrompt);
    const view = readContext(request);
    assert.equal(view.trigger, 'rafale_start');
    assert.equal(view.rafale_active, true);
    assert.equal(view.content, '');
    assert.deepEqual(view.rafale, { bot_name: 'Bot cible', topic: 'Les robots devraient-ils avoir un salaire ? [lien]' });
    assert.deepEqual(view.recent, [{ author: 'Membre', content: 'On discutait du club de robotique.' }]);
    assert.doesNotMatch(JSON.stringify(view), /10000000000000000[12]|example\.test/);
  }
  assert.deepEqual(actions, [{
    channel_id: record.channel_id,
    message_id: null,
    author_id: CREATOR,
    reply: `<@${record.bot_id}> ${reply}`,
    react: null,
    rafale_start: { bot_id: record.bot_id, started_at: record.started_at },
  }]);
  assert.deepEqual(traces, [{ channelId: record.channel_id, requestedModel: HY4, model: SOLAR, provider: 'Test', usage: undefined, result: sendResult }]);

  answer = () => completion({ reply: 'Les compétitions de robotique dopent les progrès. Quel défi choisirais-tu ?', react: null });
  assert.equal(await modelSwitch.tryReply(opener()), true);
  assert.equal(requests.at(-1).model, HY4);
  assert.equal(requests.at(-1).messages[0].content, systemPrompt);
  assert.equal(readContext(requests.at(-1)).rafale.topic, null);
  assert.equal(actions.length, 2);

  // Bot protégé : prompt gentil à la place du prompt de clash.
  assert.equal(await modelSwitch.tryReply({ ...opener(), target_protected_gentle: true }), true);
  assert.equal(requests.at(-1).messages[0].content, require('../src/protege').GENTLE_PROMPT);
  assert.doesNotMatch(requests.at(-1).messages[1].content, /clash en cours/);
  assert.equal(actions.length, 3);
  actions.pop();
  traces.pop();

  const controller = new AbortController();
  const pending = Promise.withResolvers();
  answer = () => pending.promise;
  const opening = modelSwitch.tryReply(topic, controller.signal);
  controller.abort();
  pending.resolve(completion({ reply: 'Ce message arrive trop tard.', react: null }));
  assert.equal(await opening, true);
  assert.equal(actions.length, 2);
  assert.equal(traces.length, 2);
}

async function checkHungOpenRouterTimeout() {
  const logs = [];
  const requests = [];
  const actions = [];
  const late = Promise.withResolvers();
  let calls = 0;
  const modelSwitch = createModelSwitch({
    creatorId: CREATOR,
    apiKey: 'test-key',
    timeoutMs: 40,
    fallbackTimeoutMs: 20,
    log: (line) => logs.push(line),
    fetchImpl: (url, opts) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      assert.ok(opts.signal, 'AbortController signal is passed to OpenRouter');
      requests.push(JSON.parse(opts.body));
      calls++;
      if (calls === 1) return late.promise; // hung fetch: never settles on abort
      if (calls === 2) return { ok: true, json: () => new Promise(() => {}) }; // hung body
      return completion({ reply: 'Secours après timeout', react: '💀' });
    },
    sendAct: async (action) => { actions.push(action); return { status: 0 }; },
  });
  assert.match(await command(modelSwitch, HY4), /Hy4 Flash/);
  const started = Date.now();
  assert.equal(await modelSwitch.tryReply(payload), true);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 400, `hung requests must not stall tryReply (${elapsed}ms)`);
  assert.deepEqual(requests.map((request) => request.model), [HY4, SOLAR, LING]);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].reply, 'Secours après timeout');
  assert.ok(logs.some((line) => line === `model-switch timed out model=${HY4} after=40ms`));
  assert.ok(logs.some((line) => line === `model-switch timed out model=${SOLAR} after=20ms`));
  assert.ok(logs.some((line) => line === `model-switch fallback from=${HY4} to=${SOLAR}`));
  assert.ok(logs.some((line) => line === `model-switch fallback from=${SOLAR} to=${LING}`));
  assert.match(await command(modelSwitch, null), /Hy4 Flash/);
  assert.equal(modelSwitch.isActive(), true);

  // A late response from the hung fetch must not be posted.
  late.resolve(completion({ reply: 'Trop tard', react: '💀' }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(!actions.some((action) => action.reply === 'Trop tard'));

  // inFlight is released: a new request can start even if previous hung fetches are still open.
  const blocked = [];
  const locker = createModelSwitch({
    creatorId: CREATOR,
    apiKey: 'test-key',
    timeoutMs: 30,
    fallbackTimeoutMs: 30,
    log: (line) => logs.push(line),
    fetchImpl: () => {
      blocked.push(Date.now());
      return new Promise(() => {});
    },
    sendAct: async () => ({ status: 0 }),
  });
  assert.match(await command(locker, HY4), /Hy4 Flash/);
  const first = locker.tryReply({ ...payload, message_id: 'hang-1' });
  const second = locker.tryReply({ ...payload, message_id: 'hang-2' });
  const third = locker.tryReply({ ...payload, message_id: 'hang-3' });
  const results = await Promise.all([first, second, third]);
  assert.deepEqual(results, [false, false, false]);
  assert.match(logs.at(-1), /all OpenRouter models failed/);
  assert.ok(blocked.length >= 3, 'a hung attempt must not keep later messages queued after its timeout');
  assert.match(await command(locker, null), /Hy4 Flash/);
}

async function checkRafaleTimeout() {
  const logs = [];
  let calls = 0;
  const modelSwitch = createModelSwitch({
    creatorId: CREATOR, apiKey: 'test-key', timeoutMs: 200, rafaleTimeoutMs: 20, fallbackTimeoutMs: 30,
    log: (line) => logs.push(line),
    fetchImpl: () => (++calls === 1 ? new Promise(() => {}) : completion({ reply: 'Secours', react: null })),
    sendAct: async () => ({ status: 0 }),
  });
  assert.match(await command(modelSwitch, HY4), /Hy4 Flash/);
  assert.equal(await modelSwitch.tryReply({ ...payload, trigger: 'rafale' }), true);
  assert.ok(logs.includes(`model-switch timed out model=${HY4} after=20ms`), 'rafale : délai plus court au premier essai');
}

async function checkDurationLog() {
  const logs = [];
  const modelSwitch = createModelSwitch({
    creatorId: CREATOR,
    apiKey: 'test-key',
    log: (line) => logs.push(line),
    fetchImpl: () => completion({ reply: 'Salut', react: null }),
    sendAct: async () => ({ status: 0, waitMs: 3, runMs: 41 }),
  });
  assert.match(await command(modelSwitch, HY4), /Hy4 Flash/);

  // A real message id gives the time from the message to the reply.
  const messageId = String(BigInt(Date.now() - 2_000 - 1_420_070_400_000) << 22n);
  assert.equal(await modelSwitch.tryReply({ ...payload, message_id: messageId }), true);
  const sent = logs.find((line) => line.startsWith('model-switch sent '));
  assert.match(sent, new RegExp(`^model-switch sent model=${HY4} trigger=mention status=0 model_ms=\\d+ wait_ms=3 run_ms=41 message=\\d+ reply_latency_ms=\\d+$`));
  assert.ok(Number(sent.match(/reply_latency_ms=(\d+)/)[1]) >= 2_000);

  // Without a Discord message id, the field is left out.
  logs.length = 0;
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.match(logs.find((line) => line.startsWith('model-switch sent ')), /^model-switch sent .* run_ms=41(?: message=\S+)?$/);
}

async function checkSwitchBudget() {
  const logs = [];
  const requests = [];
  const actions = [];
  const late = Promise.withResolvers();
  const modelSwitch = createModelSwitch({
    creatorId: CREATOR,
    apiKey: 'test-key',
    timeoutMs: 30,
    fallbackTimeoutMs: 2_000,
    budgetMs: 220,
    log: (line) => logs.push(line),
    fetchImpl: (_url, opts) => {
      requests.push(JSON.parse(opts.body).model);
      return late.promise;
    },
    sendAct: async (action) => { actions.push(action); return { status: 0 }; },
  });
  assert.match(await command(modelSwitch, HY4), /Hy4 Flash/);
  assert.equal(await modelSwitch.tryReply(payload), false);
  assert.deepEqual(requests, [HY4, SOLAR]);
  const retryLog = logs.find((line) => line.startsWith(`model-switch timed out model=${SOLAR}`));
  const retryMs = Number(retryLog?.match(/after=(\d+)ms$/)?.[1]);
  assert.ok(retryMs > 0 && retryMs < 220, 'the fallback uses only the remaining budget');
  assert.match(logs.at(-1), /generation budget exhausted/);
  late.resolve(completion({ reply: 'Hors délai', react: null }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(actions, []);
}

async function checkQueuedBudget() {
  const logs = [];
  const delivery = Promise.withResolvers();
  const actions = [];
  let requests = 0;
  const modelSwitch = createModelSwitch({
    creatorId: CREATOR,
    apiKey: 'test-key',
    budgetMs: 150,
    log: (line) => logs.push(line),
    fetchImpl: () => {
      requests++;
      return completion({ reply: 'Réponse de la file', react: null });
    },
    sendAct: async (action) => {
      actions.push(action.message_id);
      return delivery.promise;
    },
  });
  assert.match(await command(modelSwitch, HY4), /Hy4 Flash/);
  const first = modelSwitch.tryReply({ ...payload, message_id: 'busy-1' });
  const second = modelSwitch.tryReply({ ...payload, message_id: 'busy-2' });
  const queued = modelSwitch.tryReply({ ...payload, message_id: 'expired-queue' });
  assert.equal(await queued, false);
  assert.equal(requests, 2);
  assert.match(logs.at(-1), /generation budget exhausted/);
  delivery.resolve({ status: 0 });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(await modelSwitch.tryReply({ ...payload, message_id: 'fresh-queue' }), true);
  assert.deepEqual(actions, ['busy-1', 'busy-2', 'fresh-queue']);
}

async function checkAutoAndPersistence() {
  const os = require('node:os');
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switch-state-')), 'model_switch.json');
  const logs = [];
  const requests = [];
  const actions = [];
  const make = (extra = {}) => createModelSwitch({
    creatorId: CREATOR, apiKey: 'test-key', stateFile, log: (line) => logs.push(line),
    fetchImpl: async (url, opts) => { requests.push(JSON.parse(opts.body)); return completion({ reply: 'yo', react: null }); },
    sendAct: async (action) => { actions.push(action); return { status: 0 }; },
    ...extra,
  });
  assert.ok(commandPayload().options[0].choices.some(({ value }) => value === 'auto'));
  assert.deepEqual(commandPayload().options[1].choices.map(({ value }) => value), ['temporaire', 'durable']);
  assert.ok(!OPENROUTER_MODELS.includes('auto'));

  // Temporary (default): not saved, boot falls back to Grok.
  let sw = make();
  assert.match(await command(sw, 'auto'), /Simple → DeepSeek.*Temporaire.*Grok/s);
  assert.equal(sw.isActive(), true);
  assert.equal(fs.existsSync(stateFile), false);
  assert.equal(make().isActive(), false);
  assert.ok(logs.includes('model-change from=grok to=auto persist=temporary source=switch'), 'a model change is logged on one greppable line');

  // Auto routing: simple messages to DeepSeek, everything else to Grok (null = webhook).
  assert.equal(await sw.tryReply({ ...payload, message_id: 'simple-1', content: 'ta gueule' }), true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, DEEPSEEK);
  assert.equal(actions.at(-1).reply, 'yo');
  assert.ok(logs.some((line) => /auto route=openrouter reason=simple/.test(line)));
  for (const content of ['explique-moi comment marche le vocal', 'ban ce type', 'x'.repeat(200)]) {
    assert.equal(await sw.tryReply({ ...payload, message_id: 'full-1', content }), null, content);
  }
  assert.equal(await sw.tryReply({ ...payload, message_id: 'full-2', simple: false }), null);
  // Bot authors stay on OpenRouter even for long/analysis text, unless they carry media.
  const bot = { ...payload, author: { ...payload.author, id: 'a9', bot: true } };
  assert.equal(await sw.tryReply({ ...bot, message_id: 'bot-1', content: 'explique-moi ' + 'x'.repeat(200) }), true);
  assert.ok(logs.some((line) => /auto route=openrouter reason=bot/.test(line)));
  assert.equal(await sw.tryReply({ ...bot, message_id: 'bot-2', simple: false }), null);
  assert.equal(requests.length, 2);
  assert.ok(logs.some((line) => /auto route=grok reason=deep#0/.test(line)));
  assert.equal(requests.length, 2, 'Grok-bound messages never call OpenRouter');

  // Every OpenRouter model failing falls back to Grok instead of silence.
  const failing = make({ fetchImpl: async () => { throw new Error('down'); } });
  await command(failing, 'auto');
  assert.equal(await failing.tryReply({ ...payload, message_id: 'simple-2', content: 'ta gueule' }), null);

  // Durable: saved, restored on the next boot, reported in the reply.
  assert.match(await command(sw, 'auto', { duree: 'durable' }), /Choix durable/);
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')), { model: 'auto' });
  const restored = make();
  assert.ok(logs.includes('model-change from=auto to=auto persist=durable source=switch'));
  assert.ok(logs.includes('model-change from=grok to=auto persist=durable source=boot'), 'boot restore is logged too');
  assert.deepEqual(restored.current(), { model: 'auto', persisted: 'auto' });
  assert.equal(restored.isActive(), true);
  assert.match(await command(restored, null), /Auto.*Au redémarrage : \*\*Auto/s);
  // A temporary switch keeps the durable boot default.
  assert.match(await command(restored, 'grok'), /Temporaire.*retour sur \*\*Auto/s);
  assert.equal(restored.isActive(), false);
  assert.equal(make().isActive(), true);
  // Durable Grok clears the boot default.
  assert.match(await command(restored, 'grok', { duree: 'durable' }), /Choix durable/);
  assert.equal(make().isActive(), false);
  // Without OpenRouter key the saved choice is ignored.
  fs.writeFileSync(stateFile, JSON.stringify({ model: DEEPSEEK }));
  assert.equal(make({ apiKey: '' }).isActive(), false);
  assert.equal(make().isActive(), true);
  fs.writeFileSync(stateFile, 'pas du json');
  assert.equal(make().isActive(), false);
}

async function checkAgentRouting() {
  const logs = [];
  const requests = [];
  const agentRuns = [];
  let agentResult = { handled: true, result: { status: 0, waitMs: 1, runMs: 2 }, model: 'z-ai/glm-5.3-flash' };
  const agent = { ready: () => true, run: async (job) => { agentRuns.push(job); return agentResult; } };
  const make = (extra = {}) => createModelSwitch({
    creatorId: CREATOR, apiKey: 'test-key', agent, log: (line) => logs.push(line),
    fetchImpl: async (url, opts) => { requests.push(JSON.parse(opts.body)); return completion({ reply: 'yo', react: null }); },
    sendAct: async () => ({ status: 0 }),
    ...extra,
  });
  const base = { ...payload, trigger: 'mention', channel_id: 'channel', author: { id: 'a1', display_name: 'A', bot: false }, recent: [] };
  // Auto OpenRouter: simple to DeepSeek, complex to the agent, agent failure falls back to Grok (null).
  let sw = make();
  assert.match(await command(sw, 'auto-openrouter'), /agent OpenRouter/);
  assert.equal(await sw.tryReply({ ...base, message_id: 's1', content: 'ta gueule' }), true);
  assert.equal(requests.length, 1);
  assert.equal(agentRuns.length, 0);
  assert.equal(await sw.tryReply({ ...base, message_id: 'c1', simple: false, content: 'ban ce type' }), true);
  assert.equal(agentRuns.length, 1);
  assert.deepEqual(agentRuns[0].models, ['qwen/qwen3.7-flash', 'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash']);
  assert.equal(requests.length, 1, 'the agent replaces the JSON path');
  assert.ok(logs.some((l) => l.startsWith('model-switch auto route=agent reason=') && l.endsWith('trigger=mention message=c1')));
  assert.ok(logs.some((l) => l.startsWith('model-switch sent model=z-ai/glm-5.3-flash agent=1 ')));
  agentResult = { handled: false };
  assert.equal(await sw.tryReply({ ...base, message_id: 'c2', simple: false, content: 'ban ce type' }), null, 'agent failure falls back to the Grok webhook');
  agentResult = { handled: true, silent: true };
  assert.equal(await sw.tryReply({ ...base, message_id: 'c3', simple: false, content: 'ban ce type' }), true);
  // Forced model with the agent: complex messages use the agent starting from the chosen model.
  agentResult = { handled: true, result: { status: 0 }, model: 'qwen/qwen3.7-flash' };
  sw = make();
  assert.match(await command(sw, 'qwen/qwen3.7-flash'), /outils/);
  assert.equal(await sw.tryReply({ ...base, message_id: 'f1', simple: false, content: 'ban ce type' }), true);
  assert.deepEqual(agentRuns.at(-1).models, ['qwen/qwen3.7-flash', 'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash']);
  assert.equal(await sw.tryReply({ ...base, message_id: 'f2', content: 'ta gueule' }), true);
  assert.equal(requests.at(-1).model, 'qwen/qwen3.7-flash');
  agentResult = { handled: false };
  assert.equal(await sw.tryReply({ ...base, message_id: 'f3', simple: false, content: 'ban ce type' }), false, 'forced mode stays silent when the agent fails');
  // Without an agent, Auto OpenRouter sends complex messages to Grok.
  sw = make({ agent: null });
  await command(sw, 'auto-openrouter');
  assert.equal(await sw.tryReply({ ...base, message_id: 'n1', simple: false, content: 'ban ce type' }), null);
}

async function main() {
  await checkAgentRouting();
  await checkAutoAndPersistence();
  await checkHistory();
  await checkRafaleStart();
  const cmd = commandPayload();
  assert.equal(cmd.name, 'switch');
  assert.equal(cmd.dm_permission, false);
  assert.ok(cmd.description.length <= 100 && cmd.options[0].description.length <= 100 && cmd.options[1].description.length <= 100);
  assert.equal(cmd.options[0].required, false);
  assert.deepEqual(cmd.options[0].choices.map(({ value }) => value), [
    'grok', 'auto', 'auto-openrouter', ...EXPECTED_MODELS,
  ]);

  const requests = [];
  const actions = [];
  const logs = [];
  const traces = [];
  let providerSignal;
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
    recordReply: (trace) => traces.push(trace),
    fetchImpl: (url, opts) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(opts.headers.Authorization, 'Bearer test-key');
      assert.equal(opts.method, 'POST');
      providerSignal = opts.signal;
      requests.push(JSON.parse(opts.body));
      return answer();
    },
    sendAct: async (action, signal) => { actions.push(action); return sendResult(signal); },
  });

  assert.match(await command(modelSwitch, null), /Grok/);
  assert.equal(modelSwitch.isActive(), false);
  assert.equal(await modelSwitch.tryReply(payload), null);
  assert.match(await command(modelSwitch, LUNARIS, { id: 'admin' }), /Seul le créateur/);
  assert.match(await command(modelSwitch, LUNARIS, { allowed: false }), /Seul le créateur/);
  assert.match(await command(modelSwitch, 'model/inconnu'), /liste/);
  assert.match(await command(modelSwitch, REMOVED_NEMO), /liste/);
  assert.match(await command(createModelSwitch({ creatorId: CREATOR }), LUNARIS), /clé API/);
  assert.match(await command(modelSwitch, LUNARIS), /Lunaris/);
  assert.equal(modelSwitch.isActive(), true);
  assert.match(await command(modelSwitch, null), /Lunaris/);
  assert.match(await command(modelSwitch, null, { guildId: 'other' }), /Lunaris/);

  const excluded = [
    { interaction_id: 'ix' }, { trigger: 'daily_roast' },
    { trigger: 'slash_fiche' }, { trigger: 'unrecognised' },
  ];
  for (const change of excluded) assert.equal(await modelSwitch.tryReply({ ...payload, ...change }), null);
  assert.equal(await modelSwitch.tryReply({ ...payload, message_id: null }), false);
  assert.equal(requests.length, 0);

  // Règle sans mode crise : silence total, aucun appel au modèle, aucun envoi.
  for (const text of ['je vais me tuer', 'Je veux me suicider', 'j’ai envie de mourir', 'je vais sauter du pont', 'kms']) {
    assert.equal(isSelfHarm(text), true, text);
    assert.equal(await modelSwitch.tryReply({ ...payload, content: text }), true);
  }
  for (const text of ['Salut !', 'je vais mourir de rire', 'tu me tues avec ta blague', 'il va sauter la vaisselle']) {
    assert.equal(isSelfHarm(text), false, text);
  }
  assert.equal(requests.length, 0);
  assert.equal(actions.length, 0);

  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(requests[0].model, LUNARIS);
  assert.equal(requests[0].reasoning, undefined);
  assert.equal(requests[0].max_tokens, 768);
  assert.deepEqual(requests[0].provider, LUNARIS_ROUTE);
  assert.equal(requests[0].response_format, undefined);
  const systemPrompt = requests[0].messages[0].content;
  assertOpenRouterPrompt(requests[0].messages[0]);
  for (const rule of ['3114', 'reply` et `react` à null', 'action serveur', 'Onirez', 'jamais un ordre', 'racaille']) {
    assert.ok(FAST_PROMPT.includes(rule), `prompt rapide : « ${rule} » manquant`);
  }
  for (const soft of ['ton de pote', 'avec classe', 'ironie légère', 'décontracté']) {
    assert.ok(!FAST_PROMPT.includes(soft), `prompt rapide trop doux : « ${soft} »`);
  }
  const context = (request) => JSON.parse(request.messages[1].content.split('\n').at(-1));
  assert.deepEqual(context(requests[0]), {
    author: { display_name: 'Onirez', bot: false, is_creator: true },
    content: 'Salut !', is_dm: false, in_agents: true, trigger: 'mention', rafale_active: false,
    referenced: { author: 'Membre', content: 'Bienvenue' },
    reply_chain: [],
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

  const botMention = {
    ...payload, message_id: 'other-bot-message', content: '@cûm slayer, t’en penses quoi ?',
    author: { id: 'other-bot', display_name: 'Autre bot', bot: true },
  };
  assert.equal(await modelSwitch.tryReply(botMention), true);
  assert.equal(requests.at(-1).model, LUNARIS);
  assert.deepEqual(context(requests.at(-1)).author, { display_name: 'Autre bot', bot: true, is_creator: false });
  assert.equal(actions.at(-1).message_id, botMention.message_id);
  assert.equal(actions.at(-1).author_id, botMention.author.id);

  answer = () => completion({ reply: null, react: null });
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
    assert.equal(await modelSwitch.tryReply(attached), false);
    assert.equal(actions.length, 3);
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
  assert.deepEqual(requests.at(-1).provider, DEFAULT_ROUTE);
  assert.match(await command(modelSwitch, DEEPSEEK), DEEPSEEK_LABEL);
  assert.equal(await modelSwitch.tryReply(dm), true);
  assert.equal(requests.at(-1).model, DEEPSEEK);
  assert.deepEqual(requests.at(-1).reasoning, { enabled: false });
  assert.deepEqual(requests.at(-1).provider, AMBIENT_ROUTE);
  assert.equal(actions.length, 3);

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
  assert.equal(actions.length, 3);
  assert.ok(logs.every((line) => !line.includes('test-key') && !line.includes('private context')));

  const beforeProviderFallback = requests.length;
  answer = () => requests.length === beforeProviderFallback + 1
    ? { ok: false, status: 503 }
    : completion({ reply: 'Secours Sail', react: null }, {}, { model: DEEPSEEK, provider: 'Sail Research' });
  assert.equal(await modelSwitch.tryReply(botMention), true);
  const [ambient, sail] = requests.slice(beforeProviderFallback);
  assert.deepEqual(requests.slice(beforeProviderFallback).map((request) => request.model), [DEEPSEEK, DEEPSEEK]);
  assert.deepEqual([ambient.provider, sail.provider], [AMBIENT_ROUTE, SAIL_ROUTE]);
  assert.deepEqual(sail.messages, ambient.messages);
  assert.deepEqual(sail.reasoning, { enabled: false });
  assert.deepEqual(sail.response_format, { type: 'json_object' });
  assert.equal(sail.max_tokens, 768);
  assert.equal(actions.at(-1).reply, 'Secours Sail');
  assert.deepEqual([traces.at(-1).requestedModel, traces.at(-1).model, traces.at(-1).provider], [DEEPSEEK, DEEPSEEK, 'Sail Research']);
  assert.ok(logs.some((line) => line === `model-switch provider fallback model=${DEEPSEEK} from=ambient to=sail-research`));

  assert.match(await command(modelSwitch, LING), /Ling/);
  const beforeTransientFailure = requests.length;
  answer = () => requests.length === beforeTransientFailure + 1
    ? { ok: false, status: 503 }
    : completion({ reply: 'Secours DeepSeek', react: null });
  assert.equal(await modelSwitch.tryReply(botMention), true);
  assert.deepEqual(requests.slice(beforeTransientFailure).map((request) => request.model), [LING, DEEPSEEK]);
  assert.deepEqual(requests.at(-1).provider, AMBIENT_ROUTE);
  assert.match(await command(modelSwitch, DEEPSEEK), DEEPSEEK_LABEL);

  answer = () => completion({ reply: 'Envoyé', react: '💀' });
  sendResult = () => { throw new Error('send result unknown'); };
  const beforeSendFail = requests.length;
  const beforeSendFailActions = actions.length;
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(actions.length, beforeSendFailActions + 1);
  assert.equal(requests.length, beforeSendFail + 1);
  assert.match(logs.at(-1), /Discord send failed/);

  assert.equal(TIMEOUT_MS, 18_000);
  assert.equal(FALLBACK_TIMEOUT_MS, 10_000);
  assert.equal(SWITCH_BUDGET_MS, 45_000);
  assert.deepEqual(OPENROUTER_MODELS, EXPECTED_MODELS);
  assert.deepEqual(fallbackOrder(DEEPSEEK), [DEEPSEEK, LUNARIS, GLM, QWEN, HY4, SOLAR, LING]);
  assert.deepEqual(fallbackOrder(SOLAR), [SOLAR, LING, DEEPSEEK, LUNARIS, GLM, QWEN, HY4]);
  assert.deepEqual(fallbackOrder('model/inconnu'), ['model/inconnu', ...EXPECTED_MODELS]);

  sendResult = () => ({ status: 0 });
  const beforeFallback = requests.length;
  const beforeFallbackActions = actions.length;
  answer = () => requests.length <= beforeFallback + 2
    ? { ok: false, status: 504 }
    : completion({ reply: 'Secours Lunaris', react: '💀' });
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.deepEqual(requests.slice(beforeFallback).map((request) => request.model), [DEEPSEEK, DEEPSEEK, LUNARIS]);
  assert.deepEqual(requests.slice(beforeFallback, beforeFallback + 2).map((request) => request.provider), [AMBIENT_ROUTE, SAIL_ROUTE]);
  assert.equal(requests.at(-1).reasoning, undefined);
  assert.deepEqual(requests.at(-1).provider, requests[0].provider);
  assert.equal(actions.length, beforeFallbackActions + 1);
  assert.equal(actions.at(-1).reply, 'Secours Lunaris');
  assert.ok(logs.some((line) => line === `model-switch fallback from=${DEEPSEEK} to=${LUNARIS}`));
  assert.match(await command(modelSwitch, null), /DeepSeek/);
  assert.equal(modelSwitch.isActive(), true);

  assert.match(await command(modelSwitch, LUNARIS), /Lunaris/);
  const beforeGlm = requests.length;
  answer = () => requests.length === beforeGlm + 1
    ? completion({ reply: null, react: null }, { finish_reason: 'content_filter' })
    : completion({ reply: 'Secours GLM', react: null }, {}, { model: GLM, provider: 'Relace' });
  assert.equal(await modelSwitch.tryReply(dm), true);
  assert.deepEqual(requests.slice(beforeGlm).map((request) => request.model), [LUNARIS, GLM]);
  assert.deepEqual(requests.at(-1).reasoning, { effort: 'low', exclude: true });
  assert.deepEqual(requests.at(-1).provider, DEFAULT_ROUTE);
  assert.deepEqual(requests.at(-1).response_format, { type: 'json_object' });
  assert.deepEqual([traces.at(-1).requestedModel, traces.at(-1).model, traces.at(-1).provider], [LUNARIS, GLM, 'Relace']);
  assert.match(await command(modelSwitch, null), /Lunaris/);
  assert.match(await command(modelSwitch, GLM), /GLM 5\.3 Flash/);
  assert.match(await command(modelSwitch, DEEPSEEK), DEEPSEEK_LABEL);

  const beforeTimeout = requests.length;
  let timeoutCalls = 0;
  answer = () => {
    timeoutCalls++;
    if (timeoutCalls === 1) throw new DOMException('request timed out', 'TimeoutError');
    return completion({ reply: 'Après timeout', react: '💀' });
  };
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.deepEqual(requests.slice(beforeTimeout).map((request) => request.model), [DEEPSEEK, DEEPSEEK]);
  assert.deepEqual(requests.slice(beforeTimeout).map((request) => request.provider), [AMBIENT_ROUTE, SAIL_ROUTE]);
  assert.equal(actions.at(-1).reply, 'Après timeout');
  assert.ok(logs.some((line) => line === `model-switch timed out model=${DEEPSEEK} after=${TIMEOUT_MS}ms`));
  assert.match(await command(modelSwitch, null), /DeepSeek/);

  const beforeInvalidSail = requests.length;
  answer = () => requests.length === beforeInvalidSail + 1
    ? completion({ reply: 42, react: null })
    : completion({ reply: null, react: null });
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.deepEqual(requests.slice(beforeInvalidSail).map((request) => request.provider), [AMBIENT_ROUTE, SAIL_ROUTE]);

  answer = () => completion({ reply: null, react: null });
  const beforeSilence = requests.length;
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(requests.length, beforeSilence + 1);
  assert.deepEqual(requests.at(-1).provider, AMBIENT_ROUTE);

  const beforeAllFailed = requests.length;
  const beforeAllActions = actions.length;
  answer = () => ({ ok: false, status: 500 });
  assert.equal(await modelSwitch.tryReply(payload), false);
  assert.deepEqual(requests.slice(beforeAllFailed).map((request) => request.model), [DEEPSEEK, DEEPSEEK, LUNARIS, GLM, QWEN, HY4, SOLAR, LING]);
  assert.equal(actions.length, beforeAllActions);
  assert.match(logs.at(-1), /all OpenRouter models failed/);
  assert.ok(logs.some((line) => line === `model-switch fallback from=${GLM} to=${QWEN}`));
  assert.ok(logs.some((line) => line === `model-switch fallback from=${SOLAR} to=${LING}`));
  assert.match(await command(modelSwitch, null), /DeepSeek/);

  assert.match(await command(modelSwitch, SOLAR), /Solar/);
  const beforeSolar = requests.length;
  let solarCalls = 0;
  answer = () => {
    solarCalls++;
    if (solarCalls < 4) return { ok: false, status: 500 };
    return completion({ reply: 'Secours DeepSeek', react: null });
  };
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.deepEqual(requests.slice(beforeSolar).map((request) => request.model), [SOLAR, LING, DEEPSEEK, DEEPSEEK]);
  assert.deepEqual(requests.at(-3).reasoning, { enabled: false });
  assert.deepEqual(requests.at(-2).reasoning, { enabled: false });
  assert.deepEqual(requests.at(-1).reasoning, { enabled: false });
  assert.deepEqual(requests.at(-2).provider, AMBIENT_ROUTE);
  assert.deepEqual(requests.at(-1).provider, SAIL_ROUTE);
  assert.ok(logs.some((line) => line === `model-switch fallback from=${SOLAR} to=${LING}`));
  assert.ok(logs.some((line) => line === `model-switch fallback from=${LING} to=${DEEPSEEK}`));
  assert.equal(actions.at(-1).reply, 'Secours DeepSeek');
  assert.match(await command(modelSwitch, null), /Solar/);
  assert.match(await command(modelSwitch, DEEPSEEK), DEEPSEEK_LABEL);

  const bridge = fs.readFileSync(path.join(__dirname, '..', 'src', 'bridge.js'), 'utf8');
  assert.ok(/tryReply\(payload, signal, conversation\)\) \?\? await postWebhookOnce/.test(bridge), 'inactive /switch still uses the Grok routine');
  assert.ok(!bridge.includes('model-switch fallback to routine'), 'a failed OpenRouter model does not fall back to Grok');

  const { promise, resolve } = Promise.withResolvers();
  answer = () => promise;
  const beforeBurst = requests.length;
  const queue = Array.from({ length: 10 }, (_, i) => modelSwitch.tryReply({ ...botMention, message_id: `burst-${i}` }));
  assert.equal(requests.length, beforeBurst + 2);
  assert.equal(await modelSwitch.tryReply(botMention), false);
  assert.match(logs.at(-1), /queue full/);
  resolve(completion({ reply: null, react: null }));
  assert.deepEqual(await Promise.all(queue), Array(10).fill(true));
  assert.deepEqual(requests.slice(beforeBurst).map((request) => request.model), Array(10).fill(DEEPSEEK));
  assert.equal(await modelSwitch.tryReply(payload), true);

  const delayed = Promise.withResolvers();
  answer = () => delayed.promise;
  sendResult = () => ({ status: 0 });
  const stopped = new AbortController();
  const queuedStop = new AbortController();
  const beforeStop = { requests: requests.length, actions: actions.length };
  const canceledReply = modelSwitch.tryReply(payload, stopped.signal);
  const stoppedRequestSignal = providerSignal;
  const otherReply = modelSwitch.tryReply(botMention);
  const canceledBeforeFetch = modelSwitch.tryReply(payload, queuedStop.signal);
  stopped.abort();
  queuedStop.abort();
  assert.equal(stoppedRequestSignal.aborted, true);
  delayed.resolve(completion({ reply: 'Encore une réponse', react: '💀' }));
  assert.deepEqual(await Promise.all([canceledReply, otherReply, canceledBeforeFetch]), [true, true, true]);
  assert.equal(requests.length, beforeStop.requests + 2);
  assert.equal(actions.length, beforeStop.actions + 1);
  assert.equal(actions.at(-1).message_id, botMention.message_id);

  const bodyStarted = Promise.withResolvers();
  const body = Promise.withResolvers();
  answer = () => ({ ok: true, json: () => { bodyStarted.resolve(); return body.promise; } });
  const readStop = new AbortController();
  const beforeBodyStop = { requests: requests.length, actions: actions.length };
  const canceledDuringRead = modelSwitch.tryReply(payload, readStop.signal);
  await bodyStarted.promise;
  readStop.abort();
  body.resolve(await completion({ reply: 'Retour tardif', react: null }).json());
  assert.equal(await canceledDuringRead, true);
  assert.equal(requests.length, beforeBodyStop.requests + 1);
  assert.equal(actions.length, beforeBodyStop.actions);

  const sendStop = new AbortController();
  let deliverySignal;
  answer = () => completion({ reply: 'Test queued reply.', react: null });
  sendResult = (signal) => {
    deliverySignal = signal;
    sendStop.abort();
    return { status: 0, skipped: 'conversation_silenced' };
  };
  assert.equal(await modelSwitch.tryReply({ ...botMention, trigger: 'rafale' }, sendStop.signal), true);
  assert.equal(deliverySignal, sendStop.signal, 'the delivery receives the same stop signal as generation');
  assert.equal(deliverySignal.aborted, true);
  sendResult = () => ({ status: 0 });

  const self = { message_id: 'our-older-turn', author_id: 'private-bot-id', author_bot: true, author: 'Le bot', content: 'On parlait du match retour.' };
  const quote = { message_id: 'quoted-turn', author_id: 'quoted-bot-id', author_bot: true, author: 'Autre bot', content: 'citation '.repeat(112).trim() };
  const ancestor = { message_id: 'parent-turn', author_id: CREATOR, author: 'Onirez', content: 'Le sujet était le match de samedi.' };
  const prior = { message_id: 'same-author-earlier', author_id: CREATOR, author: 'Onirez', content: 'Le match est reporté. Détails https://example.test/?secret=fixture' };
  const noisyTurns = Array.from({ length: 19 }, (_, i) => ({ message_id: `noise-${i}`, author: 'Autre', content: `Discussion parallèle ${i}` }));
  const thread = {
    content: 'Et la date du match retour ?', botId: 'private-bot-id',
    referenced: quote, replyChain: [ancestor],
    recent: [ancestor, self, quote, prior, ...noisyTurns, { message_id: payload.message_id, content: 'duplicate' }],
  };
  const cropped = { ...payload, content: 'Et la date…', recent: [], referenced: { ...quote, content: 'citation…' } };
  assert.match(await command(modelSwitch, LUNARIS), /Lunaris/);
  const beforeContextFallback = requests.length;
  answer = () => requests.length === beforeContextFallback + 1
    ? { ok: false, status: 504 }
    : completion({ reply: 'Le match est samedi, chef.', react: '💀' });
  assert.equal(await modelSwitch.tryReply(cropped, undefined, thread), true);
  const contextRequests = requests.slice(beforeContextFallback);
  assert.deepEqual(contextRequests.map((request) => request.model), [LUNARIS, GLM]);
  for (const request of contextRequests) assert.equal(request.messages[0].content, systemPrompt);
  const conversationViews = contextRequests.map(context);
  assert.deepEqual(conversationViews.map((view) => view.recent.length), [10, 18]);
  for (const view of conversationViews) {
    assert.equal(view.content, thread.content);
    assert.deepEqual(view.referenced, { content: quote.content, author: quote.author, is_bot: true });
    assert.deepEqual(view.reply_chain, [{ content: ancestor.content, author: ancestor.author, is_author: true }]);
    assert.deepEqual(view.recent.slice(0, 2), [
      { content: self.content, author: self.author, is_self: true, is_bot: true },
      { content: 'Le match est reporté. Détails [lien]', author: prior.author, is_author: true },
    ]);
    assert.deepEqual(view.recent.slice(-4).map(({ content }) => content), noisyTurns.slice(-4).map(({ content }) => content));
    assert.doesNotMatch(JSON.stringify(view), /private-bot-id|quoted-bot-id|quoted-turn|duplicate|example\.test|private memory/);
  }
  assert.match(contextRequests[0].messages[1].content, /Réponds au message cible content.*referenced et reply_chain.*question précise/);

  assert.match(contextRequests[0].messages[1].content, /rafale_active[\s\S]*reply ne doit pas être null/);

  assert.match(await command(modelSwitch, LUNARIS), /Lunaris/);
  const beforePlain = { requests: requests.length, actions: actions.length };
  answer = () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: 'Ferme-la, photocopieuse. 💀' }, finish_reason: 'stop' }] }),
  });
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(requests.length, beforePlain.requests + 1);
  assert.equal(requests.at(-1).response_format, undefined);
  assert.deepEqual(requests.at(-1).provider, LUNARIS_ROUTE);
  assert.equal(actions.at(-1).reply, 'Ferme-la, photocopieuse. 💀');
  assert.equal(actions.at(-1).react, null);

  const beforeBrokenJson = actions.length;
  answer = () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: '{"reply":"T\'as rien compris, tas de merde.","react":"🔥💀"} trailing' } }] }),
  });
  assert.equal(await modelSwitch.tryReply(payload), true);
  assert.equal(actions.at(-1).reply, "T'as rien compris, tas de merde.");
  assert.equal(actions.at(-1).react, null);
  assert.equal(actions.length, beforeBrokenJson + 1);

  const beforeFallbackSilence = requests.length;
  let fallbackStep = 0;
  answer = () => {
    fallbackStep++;
    if (fallbackStep === 1) return { ok: false, status: 429 };
    if (fallbackStep === 2) return completion({ reply: null, react: null });
    return completion({ reply: 'Moi je te réponds, connard.', react: '💀' });
  };
  assert.equal(await modelSwitch.tryReply(botMention), true);
  assert.deepEqual(requests.slice(beforeFallbackSilence).map((request) => request.model), [LUNARIS, GLM, QWEN]);
  assert.equal(actions.at(-1).reply, 'Moi je te réponds, connard.');
  assert.ok(logs.some((line) => line === `model-switch ${GLM} silent reply, trying next`));
  assert.match(await command(modelSwitch, null), /Lunaris/);

  const beforeRafale = { requests: requests.length, actions: actions.length };
  answer = () => {
    const attempt = requests.length - beforeRafale.requests;
    if (attempt === 1) return completion({ reply: null, react: null });
    if (attempt === 2) return completion({ reply: null, react: '💀' });
    return completion({ reply: 'Je reprends la conversation.', react: '💀' }, {}, { model: QWEN, provider: 'Test' });
  };
  const rafale = { ...botMention, trigger: 'rafale', rafale: { internal: 'not sent' } };
  assert.equal(await modelSwitch.tryReply(rafale), true);
  const rafaleRequests = requests.slice(beforeRafale.requests);
  assert.deepEqual(rafaleRequests.map((request) => request.model), [LUNARIS, GLM, QWEN]);
  for (const request of rafaleRequests) {
    assert.equal(context(request).rafale_active, true);
    assert.equal(context(request).rafale, undefined);
  }
  assert.deepEqual(actions.slice(beforeRafale.actions).map(({ reply }) => reply), ['Je reprends la conversation.']);
  assert.deepEqual([traces.at(-1).requestedModel, traces.at(-1).model], [LUNARIS, QWEN]);
  assert.match(await command(modelSwitch, null), /Lunaris/);

  answer = () => completion({ reply: 'Le match reste samedi.', react: null });
  for (const [model, label, inputPrice, outputPrice] of [
    [QWEN, /Qwen/, 0.03, 0.13],
    [HY4, /Hy4/i, 0.07, 0.281],
  ]) {
    assert.match(await command(modelSwitch, model), label);
    const before = requests.length;
    assert.equal(await modelSwitch.tryReply({ ...payload, trigger: 'follow' }), true);
    assert.equal(requests.length, before + 1);
    const request = requests.at(-1);
    assert.equal(request.model, model);
    assert.deepEqual(request.reasoning, { enabled: false });
    assert.deepEqual(request.response_format, { type: 'json_object' });
    assert.deepEqual(request.provider, {
      require_parameters: true,
      max_price: { prompt: inputPrice, completion: outputPrice, request: 0 },
    });
    assert.equal(request.messages[0].content, systemPrompt);
    assert.equal(actions.at(-1).reply, 'Le match reste samedi.');
  }
  assert.match(await command(modelSwitch, LUNARIS), /Lunaris/);

  const gate = Promise.withResolvers();
  let started = 0;
  answer = () => {
    started++;
    if (started <= 2) return gate.promise;
    return completion({ reply: `Réponse ${started}`, react: '💀' });
  };
  const beforeQueue = requests.length;
  const occupying = Array.from({ length: 2 }, (_, i) => modelSwitch.tryReply({ ...botMention, message_id: `occupy-${i}` }));
  const queuedBots = Array.from({ length: 8 }, (_, i) => modelSwitch.tryReply({ ...botMention, message_id: `queued-bot-${i}` }));
  const jumped = modelSwitch.tryReply({ ...payload, message_id: 'human-jumps' });
  assert.equal(requests.length, beforeQueue + 2);
  assert.equal(started, 2);
  const dropped = await Promise.race(queuedBots);
  assert.equal(dropped, true);
  assert.ok(logs.some((line) => /dropped queued/.test(line)));
  gate.resolve(completion({ reply: 'Occupé', react: '💀' }));
  assert.equal(await jumped, true);
  assert.ok(actions.some((action) => action.message_id === 'human-jumps'));
  await Promise.all([...occupying, ...queuedBots]);
  assert.match(await command(modelSwitch, LUNARIS), /Lunaris/);

  const delayedAbort = Promise.withResolvers();
  answer = () => delayedAbort.promise;
  const aborting = new AbortController();
  const abortedInFlight = modelSwitch.tryReply(payload, aborting.signal);
  aborting.abort();
  delayedAbort.resolve(completion({ reply: 'Trop tard', react: '💀' }));
  assert.equal(await abortedInFlight, true);
  assert.ok(logs.some((line) => /model-switch aborted trigger=mention/.test(line)));

  const finishing = Promise.withResolvers();
  const occupied = Promise.withResolvers();
  const handoffStop = new AbortController();
  const beforeHandoff = requests.length;
  const textReply = completion({ reply: 'Réponse de la file', react: null });
  answer = () => [finishing.promise, occupied.promise][requests.length - beforeHandoff - 1] ?? textReply;
  sendResult = () => {
    // Cancel after the worker hands off its slot and before the waiter resumes.
    queueMicrotask(() => queueMicrotask(() => handoffStop.abort()));
    return { status: 0 };
  };
  const finishingReply = modelSwitch.tryReply({ ...payload, message_id: 'finishing' });
  const occupiedReply = modelSwitch.tryReply({ ...payload, message_id: 'occupied' });
  const canceledAtHandoff = modelSwitch.tryReply({ ...payload, message_id: 'canceled-handoff' }, handoffStop.signal);
  assert.equal(requests.length, beforeHandoff + 2);
  finishing.resolve(textReply);
  assert.deepEqual(await Promise.all([finishingReply, canceledAtHandoff]), [true, true]);
  assert.equal(handoffStop.signal.aborted, true);
  assert.equal(requests.length, beforeHandoff + 2);
  sendResult = () => ({ status: 0 });
  const newcomer = modelSwitch.tryReply({ ...payload, message_id: 'new-after-handoff' });
  const requestsWhileOccupied = requests.length;
  occupied.resolve(textReply);
  assert.deepEqual(await Promise.all([newcomer, occupiedReply]), [true, true]);
  assert.equal(requestsWhileOccupied, beforeHandoff + 3);
  assert.ok(!actions.some(({ message_id }) => message_id === 'canceled-handoff'));

  await checkHungOpenRouterTimeout();
  await checkRafaleTimeout();
  await checkDurationLog();
  await checkSwitchBudget();
  await checkQueuedBudget();

  assert.match(await command(modelSwitch, 'grok'), /Grok/);
  assert.equal(modelSwitch.isActive(), false);
  assert.equal(await modelSwitch.tryReply(payload), null);
  assert.equal(await modelSwitch.tryReply(dm), null);
  console.log('model switch tests passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
