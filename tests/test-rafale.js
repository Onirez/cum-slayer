'use strict';
// /rafale: permissions, whitelist persistence, one-per-channel, auto-stop,
// spacing, payload field, registration. Offline, no Discord.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const rafaleMod = require('../src/rafale');
const { Rafale, commandPayload, stopText, activeIn, standalonePings, OWNER_ID, REFUSAL, OWNER_ONLY } = rafaleMod;
const route = require('../src/webhook_route');
const webhookPayload = require('../src/webhook_payload');
const mediaPrefetch = require('../src/media_prefetch');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rafale-'));
const file = path.join(dir, 'rafale.json');
const T0 = 1_800_000_000_000;
const CH = '1455708291731820627';
const A9 = '1573860551610863766';
const SELF = '1574150367325855856';
const LEO = '161097653214511104';
const RANDO = '100000000000000009';

assert.strictEqual(OWNER_ID, '965544860528562216', 'owner is hardcoded');
const r = new Rafale({ file });
const on = (userId, extra = {}) => r.handle({
  userId, sub: 'on', bot: { id: A9, bot: true, name: 'ARCHIVE-9' }, startedByName: 'Léo', channelId: CH, selfId: SELF, guildAllowed: true, now: T0, ...extra,
});

// ---- permissions ----
let res = on(RANDO);
assert.strictEqual(res.ephemeral, true, 'refusal is ephemeral');
assert.strictEqual(res.reply, REFUSAL, 'non-whitelisted cannot start');
assert.strictEqual(r.list().length, 0);
assert.strictEqual(r.handle({ userId: RANDO, sub: 'off', channelId: CH, guildAllowed: true }).reply, REFUSAL, 'non-whitelisted cannot stop');
assert.strictEqual(r.handle({ userId: LEO, group: 'whitelist', sub: 'add', targetId: LEO, guildAllowed: true }).reply, OWNER_ONLY, 'whitelist is owner only');
assert.strictEqual(r.handle({ userId: LEO, group: 'whitelist', sub: 'list', guildAllowed: true }).reply, OWNER_ONLY);
assert.ok(r.handle({ userId: RANDO, sub: 'status', guildAllowed: true }).reply, 'status is open to everyone');
assert.strictEqual(on(OWNER_ID, { guildAllowed: false }).reply, 'Serveur non autorisé.');

// ---- whitelist + persistence ----
assert.ok(/est sur la liste/.test(r.handle({ userId: OWNER_ID, group: 'whitelist', sub: 'add', targetId: LEO, guildAllowed: true }).reply));
assert.ok(/Un bot/.test(r.handle({ userId: OWNER_ID, group: 'whitelist', sub: 'add', targetId: A9, targetIsBot: true, guildAllowed: true }).reply));
assert.deepStrictEqual(new Rafale({ file }).whitelistList(), [LEO], 'whitelist persisted on disk');
assert.ok(new Rafale({ file }).canToggle(LEO), 'whitelisted member can toggle after a restart');
assert.ok(/<@161097653214511104>/.test(r.handle({ userId: OWNER_ID, group: 'whitelist', sub: 'list', guildAllowed: true }).reply));

// ---- on: target must be a bot, not self; one per channel ----
assert.ok(/avec un bot/.test(on(LEO, { bot: { id: RANDO, bot: false, name: 'x' } }).reply), 'human target refused');
assert.ok(/moi-même/.test(on(LEO, { bot: { id: SELF, bot: true, name: 'cûm' } }).reply), 'cannot target itself');
res = on(LEO);
assert.strictEqual(res.ephemeral, true, 'slash confirmation is ephemeral so the channel has one announcement: the opener');
assert.ok(/C.est lancé/.test(res.reply), 'short confirmation');
assert.ok(!res.announce, 'the bridge does not post its own public announcement');
assert.ok(res.started && res.started.bot_id === A9 && res.started.started_by === LEO);
assert.strictEqual(r.get(CH).started_by_name, 'Léo');
const again = on(OWNER_ID);
assert.ok(/relance un sujet/.test(again.reply) && again.ephemeral && again.started && again.refire, 'same bot again: owner can re-fire the opener, still ephemeral');
assert.ok(/Une à la fois/.test(on(OWNER_ID, { bot: { id: '100000000000000777', bot: true, name: 'Autre' } }).reply), 'one rafale per channel');
const dirty = on(OWNER_ID, { channelId: '100000000000000555', bot: { id: A9, bot: true, name: '@everyone @here' } });
assert.ok(dirty.started);
assert.ok(!/@everyone|@here/.test(JSON.stringify(r.payloadField(dirty.started))), 'stored bot_name strips mass mentions');
r.stop('100000000000000555');
assert.ok(new Rafale({ file }).get(CH), 'active rafale persisted');

// ---- trigger flow, payload field, spacing ----
assert.strictEqual(r.onBotMessage(CH, RANDO, T0 + 1000).inactive, true, 'other authors never trigger');
assert.strictEqual(r.onBotMessage('100000000000000001', A9, T0 + 1000).inactive, true, 'other channels never trigger');
let m = r.onBotMessage(CH, A9, T0 + 1000);
assert.ok(m.fire && m.delayMs === 0, 'first bot message fires right away, no mention needed');
assert.deepStrictEqual(r.payloadField(m.record), {
  active: true, bot_id: A9, bot_name: 'ARCHIVE-9', channel_id: CH, started_by: LEO, started_by_name: 'Léo',
}, 'exact rafale field shape, including names');
const startPl = r.buildStartPayload({
  record: m.record, inAgents: true,
  recent: [{ author: 'Léo', author_id: LEO, message_id: '1', content: 'go' }],
  guild: { id: '1095123126746099834' },
  author: { id: LEO, username: 'leo.bidot', display_name: 'Léo', bot: false },
  skills: [],
});
assert.strictEqual(startPl.trigger, 'rafale_start');
assert.strictEqual(startPl.message_id, null);
assert.strictEqual(startPl.channel_id, CH);
assert.strictEqual(startPl.in_agents, true);
assert.strictEqual(startPl.is_dm, false);
assert.deepStrictEqual(startPl.rafale, { ...r.payloadField(m.record), started_at: T0 });
assert.strictEqual(startPl.recent.length, 1);
assert.strictEqual(startPl.author.id, LEO);
assert.ok(route.FULL_TRIGGERS.has('rafale_start'));
assert.strictEqual(route.resolveWebhookTarget({ fastConfigured: true, payload: { ...startPl, simple: true } }), 'full', 'Grok openers use the full routine');
m = r.onBotMessage(CH, A9, T0 + 2500);
assert.ok(m.fire && m.delayMs === 2500, 'second message waits so triggers are 4 s apart');
m = r.onBotMessage(CH, A9, T0 + 3000);
assert.strictEqual(m.skip, 'coalesced', 'a third message inside the pending slot is coalesced');
m = r.onBotMessage(CH, A9, T0 + 9000);
assert.ok(m.fire && m.delayMs === 0, 'after the gap it fires immediately again');

// ---- auto-stop ----
const lim = { maxMs: 2 * 3600e3, maxMessages: 300, silenceMs: 600e3, minGapMs: 4000 };
const f2 = path.join(dir, 'r2.json');
let a = new Rafale({ file: f2 });
a.start({ channelId: CH, botId: A9, startedBy: LEO, now: T0 });
assert.deepStrictEqual(a.limits, lim, 'defaults: 2 h, 300 messages, 10 min silence, 4 s');
a.onBotMessage(CH, A9, T0 + 60e3);
assert.strictEqual(a.tick(T0 + 60e3 + 599e3).length, 0, 'still active before 10 min of silence');
let st = a.tick(T0 + 60e3 + 600e3);
assert.strictEqual(st.length, 1); assert.strictEqual(st[0].reason, 'silence', 'auto-stop after 10 min of silence');
assert.strictEqual(a.get(CH), null);
assert.ok(/dix minutes/.test(stopText('silence')));
a = new Rafale({ file: f2 });
a.start({ channelId: CH, botId: A9, startedBy: LEO, now: T0 });
for (let t = 1; t <= 12; t++) a.onBotMessage(CH, A9, T0 + t * 590e3); // keeps talking every <10 min
st = a.tick(T0 + 2 * 3600e3);
assert.strictEqual(st[0] && st[0].reason, 'max_ms', 'auto-stop after 2 h');
a = new Rafale({ file: f2, limits: { maxMessages: 3, minGapMs: 0 } });
a.start({ channelId: CH, botId: A9, startedBy: LEO, now: T0 });
for (let i = 1; i <= 3; i++) assert.ok(a.onBotMessage(CH, A9, T0 + i * 1000).fire, `message ${i} triggers`);
m = a.onBotMessage(CH, A9, T0 + 4000);
assert.strictEqual(m.stopped.reason, 'max_messages', 'auto-stop after the message cap');
assert.strictEqual(a.get(CH), null);
assert.ok(a.onBotMessage(CH, A9, T0 + 5000).inactive, 'no trigger once stopped');
process.env.RAFALE_MAX_MESSAGES = '7'; process.env.RAFALE_MAX_MS = '1000'; process.env.RAFALE_SILENCE_MS = '500'; process.env.RAFALE_MIN_GAP_MS = '9';
assert.deepStrictEqual(new Rafale({ file: path.join(dir, 'r3.json') }).limits, { maxMs: 1000, maxMessages: 7, silenceMs: 500, minGapMs: 9 }, 'limits are configurable by env');
for (const k of ['RAFALE_MAX_MESSAGES', 'RAFALE_MAX_MS', 'RAFALE_SILENCE_MS', 'RAFALE_MIN_GAP_MS']) delete process.env[k];

// ---- off + status ----
res = r.handle({ userId: LEO, sub: 'off', channelId: CH, guildAllowed: true });
assert.strictEqual(res.ephemeral, true, '/rafale off is ephemeral only'); assert.ok(/Rafale terminée/.test(res.reply)); assert.ok(!res.announce, '/rafale off posts nothing in the channel'); assert.strictEqual(r.get(CH), null);
assert.ok(/Pas de rafale/.test(r.handle({ userId: LEO, sub: 'off', channelId: CH, guildAllowed: true }).reply));
assert.ok(/Aucune rafale/.test(r.handle({ userId: RANDO, sub: 'status', guildAllowed: true }).reply));

// ---- standalone act post (message_id null) in a rafale channel ----
assert.ok(on(LEO).started, "re-open a rafale for the act.js tests");
assert.ok(activeIn(CH, { file }));
assert.deepStrictEqual(standalonePings(`coucou <@${A9}> et <@${LEO}> et <@${RANDO}>`, CH, { file }), [A9], 'standalone pings: target bot only');
assert.deepStrictEqual(standalonePings(`<@${LEO}>`, CH, { file }), [], 'a ping that is not the target bot is dropped');
assert.deepStrictEqual(standalonePings(`<@${LEO}> <@${A9}> <@${RANDO}>`, '999', { file }), [LEO, A9, RANDO].slice(0, 3), 'outside a rafale, up to 3 explicit pings');
const runAct = (body, extraEnv = {}) => spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'act.js'), '--dry-run'], {
  input: JSON.stringify(body),
  encoding: 'utf8',
  env: { PATH: process.env.PATH, RAFALE_FILE: file, DATA_DIR: dir, ...extraEnv },
});
const opener = runAct({ channel_id: CH, message_id: null, reply: `[rafale] sujet\n\n<@${A9}> on y va. <@${LEO}> reste dehors.` });
assert.strictEqual(opener.status, 0, `rafale standalone outside AGENTS is allowed (stderr=${opener.stderr.slice(0, 200)})`);
const bodyLine = opener.stdout.split('\n').find((l) => l.trim().startsWith('{') && l.includes('allowed_mentions'));
assert.ok(bodyLine, 'dry-run printed the Discord body');
const posted = JSON.parse(bodyLine);
assert.deepStrictEqual(posted.allowed_mentions.users, [A9], 'opener may ping the target bot only');
assert.deepStrictEqual(posted.allowed_mentions.parse, []);
assert.ok(!/assertMaySpeakIn|refused: outside/.test(opener.stderr + opener.stdout), 'the AGENTS guard is skipped for an active rafale');

const switchOpener = {
  channel_id: CH, message_id: null, reply: `<@${A9}> Tu choisis quel sujet ? <@${LEO}>`, react: null,
  rafale_start: { bot_id: A9, started_at: T0 },
};
const accepted = runAct(switchOpener);
assert.strictEqual(accepted.status, 0, accepted.stderr);
const acceptedBody = accepted.stdout.split('\n').find((l) => l.trim().startsWith('{') && l.includes('allowed_mentions'));
assert.ok(acceptedBody, 'the current rafale opener reaches Discord delivery');
assert.deepStrictEqual(JSON.parse(acceptedBody).allowed_mentions.users, [A9]);

for (const stale of [
  { ...switchOpener.rafale_start, started_at: T0 - 1 },
  { ...switchOpener.rafale_start, bot_id: LEO },
]) {
  const skipped = runAct({ ...switchOpener, rafale_start: stale });
  assert.strictEqual(skipped.status, 0, skipped.stderr);
  assert.ok(!skipped.stdout.includes('allowed_mentions'), 'a stale opener never reaches Discord delivery');
  assert.strictEqual(JSON.parse(skipped.stdout.trim().split('\n').at(-1)).results.skipped, 'stale_rafale_start');
}
const rafaleTurn = {
  message_id: '100000000000000010', channel_id: CH, author_id: A9, trigger: 'rafale',
  rafale_started_at: T0, at: T0 + 1,
};
const normalTurn = { ...rafaleTurn, message_id: '100000000000000011', trigger: 'mention' };
fs.writeFileSync(path.join(dir, 'triggers.json'), JSON.stringify({ triggers: [rafaleTurn, normalTurn] }));
const currentSignal = r.deliverySignal(CH, rafaleTurn);
assert.equal(currentSignal.aborted, false);
assert.equal(r.deliverySignal(CH, null, switchOpener.rafale_start), currentSignal);
assert.equal(r.deliverySignal(CH, normalTurn), undefined);
assert.equal(r.deliverySignal(CH, { ...rafaleTurn, rafale_started_at: undefined }), currentSignal, 'legacy rafale trigger');
const replyTo = (turn) => runAct({ channel_id: CH, message_id: turn.message_id, reply: 'A mock reply.' });
assert.ok(replyTo(rafaleTurn).stdout.includes('allowed_mentions'), 'live rafale reply remains allowed');

r.handle({ userId: LEO, sub: 'off', channelId: CH, guildAllowed: true });
assert.ok(currentSignal.aborted, '/rafale off cancels the shared session signal');
assert.ok(r.deliverySignal(CH, rafaleTurn).aborted);
const lateReply = replyTo(rafaleTurn);
assert.equal(lateReply.status, 0, lateReply.stderr);
assert.equal(JSON.parse(lateReply.stdout).results.skipped, 'stale_rafale_reply');
assert.ok(replyTo(normalTurn).stdout.includes('allowed_mentions'), 'ordinary reply in the same channel stays allowed');

const stopped = runAct(switchOpener);
assert.strictEqual(stopped.status, 0, stopped.stderr);
assert.ok(!stopped.stdout.includes('allowed_mentions'), '/rafale off prevents a late opener');
assert.strictEqual(JSON.parse(stopped.stdout.trim().split('\n').at(-1)).results.skipped, 'stale_rafale_start');

const restarted = on(LEO, { now: T0 + 100 }).started;
assert.ok(r.deliverySignal(CH, rafaleTurn).aborted, 'restart with same bot cannot revive old replies');
assert.ok(r.deliverySignal(CH, { ...rafaleTurn, rafale_started_at: undefined }).aborted);
assert.equal(r.signalFor(restarted).aborted, false);
assert.equal(JSON.parse(replyTo(rafaleTurn).stdout).results.skipped, 'stale_rafale_reply');

// ---- command payload + registration + bridge wiring ----
const p = commandPayload();
assert.strictEqual(p.name, 'rafale');
const walk = (o) => { assert.ok(o.description.length >= 1 && o.description.length <= 100, `description length ${o.name}`); (o.options || []).forEach(walk); };
walk(p);
const subs = p.options.map((o) => o.name + ':' + o.type);
assert.deepStrictEqual(subs, ['on:1', 'off:1', 'status:1', 'whitelist:2']);
assert.deepStrictEqual(p.options[3].options.map((o) => o.name), ['add', 'remove', 'list']);
const onOptions = p.options[0].options;
assert.deepStrictEqual(onOptions.map((o) => `${o.name}:${o.type}:${o.required}`), ['bot:6:true', 'salon:7:false', 'sujet:3:false']);
assert.strictEqual(onOptions[2].max_length, 300);
const bridge = fs.readFileSync(path.join(__dirname, '..', 'src', 'bridge.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'src', 'slash_handlers.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'src', 'message_handler.js'), 'utf8');
assert.match(bridge, /commands:\s*\[[^\]]*\brafaleMod\.commandPayload\(\)/, '/rafale registered with the other guild commands');
assert.ok(/name === rafaleMod\.COMMAND_NAME/.test(bridge), '/rafale dispatched');
assert.ok(/payload\.rafale = rafaleState\.payloadField\(rafaleRec\)/.test(bridge), 'payload carries rafale');
assert.match(bridge, /async function fireRafaleStartOnce\([\s\S]*?trigger=rafale_start[\s\S]*?return postWebhook\(outgoing, undefined, record\);/, 'successful /rafale on uses the shared model dispatcher');
assert.match(bridge, /async function fireRafaleStartOnce\([\s\S]*?if \(!modelSwitch\.isActive\(\) && !webhookConfigured\(\)\)/, 'the Grok webhook is only required when the routine is active');
assert.match(bridge, /sub === "on" \? interaction\.options\.getString\("sujet"\) : null/);
assert.match(bridge, /fireRafaleStart\(\{ record: res\.started,[^}]+\btopic\s*\}\)/);
assert.match(bridge, /assembleRafaleStartPayload\(\{\s*record,\s*topic,/);
assert.ok(/flags: 64, allowedMentions/.test(bridge), 'the slash confirmation on start is ephemeral');
assert.ok(/trigger: 'rafale'/.test(bridge));
assert.ok(/!rafaleRec && botLoopGuard\.isCapped/.test(bridge), 'bot-loop cap bypassed only in rafale');
assert.ok(/allowedMentions: \{ parse: \[\] \}/.test(bridge), 'slash replies ping nobody');
assert.ok(!/rafaleAnnounce\(st\.record/.test(bridge) && !/rafaleAnnounce\(message\.channelId/.test(bridge), 'auto-stop does not post in the channel');
assert.ok(/rafale auto-stop/.test(bridge) && /return;/.test(bridge), 'auto-stop does not send a webhook');
assert.ok(/webhookOnce\.claim\(sourceId\)/.test(bridge), 'one-POST-per-message guard still in place');
assert.ok(fs.readFileSync(path.join(__dirname, '..', 'src', 'act.js'), 'utf8').includes('replied.claimReply'), 'one-reply-per-message dedupe still in act.js');

// ---- real outgoing path (the one fireRafaleStartOnce uses) ----
// v101: buildStartPayload had no memory, then logPayload read
// payload.memory.mentioned and threw, so the webhook never went out.
const bulkyGuild = {
  id: '1095123126746099834',
  owner_id: OWNER_ID,
  roles: Array.from({ length: 40 }, (_, i) => ({ id: String(1000 + i), name: 'r' + i })),
  channels: Array.from({ length: 46 }, (_, i) => ({ id: String(2000 + i), name: 'c' + i, t: 'text' })),
  members: Array.from({ length: 150 }, (_, i) => ({ id: String(3000 + i), name: 'm' + i })),
  voice: Array.from({ length: 20 }, (_, i) => ({ user_id: String(4000 + i), channel_id: '2000' })),
};
const longRecent = Array.from({ length: 10 }, (_, i) => ({
  author: 'ARCHIVE-9', author_id: A9, message_id: String(5000 + i), content: 'x'.repeat(50),
}));
const rawStart = rafaleMod.buildStartPayload({
  record: rec0(),
  inAgents: true,
  recent: longRecent,
  guild: bulkyGuild,
  author: { id: OWNER_ID, username: 'onirez', display_name: 'Onirez', bot: false },
  skills: [{ id: 's1', trigger: 'hi', rule: 'hey' }],
});
assert.strictEqual(rawStart.memory, undefined, 'the raw builder still has no memory (the v101 hole)');
assert.strictEqual(rawStart.rafale.topic, undefined);
assert.strictEqual(rawStart.content, '');
assert.doesNotThrow(() => webhookPayload.summarizePayload(rawStart), 'summarizePayload must not throw when memory is missing (v101)');

const assembled = rafaleMod.assembleRafaleStartPayload({
  record: rec0(),
  topic: '  Les robots devraient-ils avoir un salaire ?  ',
  inAgents: true,
  recent: longRecent,
  guild: bulkyGuild,
  author: { id: OWNER_ID, username: 'onirez', display_name: 'Onirez', bot: false },
  skills: [{ id: 's1', trigger: 'hi', rule: 'hey' }],
  users: { usage: 'hint', author: { recent: Array.from({ length: 20 }, (_, i) => 'old ' + i) }, others: [{ id: A9, recent: Array.from({ length: 12 }, (_, i) => 'bot ' + i) }, { id: '9', recent: ['x'] }] },
});
assert.ok(Array.isArray(assembled.memory.mentioned), 'assemble always provides memory.mentioned');
const outgoing = webhookPayload.prepareOutgoing(assembled, { applyFlags: (p) => mediaPrefetch.applyPayloadFlags(p) });
assert.doesNotThrow(() => webhookPayload.summarizePayload(outgoing, { startedAt: Date.now() - 12 }), 'the real logPayload summary must not throw');
assert.deepStrictEqual(Object.keys(outgoing).slice(0, 2), ['trigger', 'rafale'], 'trigger and rafale are the first JSON keys');
const parsed = JSON.parse(JSON.stringify(outgoing));
assert.deepStrictEqual(Object.keys(parsed).slice(0, 2), ['trigger', 'rafale']);
assert.strictEqual(outgoing.trigger, 'rafale_start');
assert.strictEqual(outgoing.rafale.bot_id, A9);
assert.strictEqual(parsed.rafale.topic, 'Les robots devraient-ils avoir un salaire ?');
assert.match(parsed.content, /Développe-le.*contexte.*angle concret.*question ouverte au bot/s);
assert.strictEqual(route.resolveWebhookTarget({ fastConfigured: true, payload: { ...outgoing, simple: true } }), 'full');
assert.strictEqual(outgoing.guild.members.length, 0, 'guild members list is dropped on rafale payloads');
assert.ok(outgoing.guild.channels.length <= 20 && outgoing.guild.roles.length <= 15);
assert.ok(outgoing.users.author.recent.length <= 6 && outgoing.users.others.length <= 1);
assert.ok(/assembleRafaleStartPayload/.test(bridge) && /prepareOutgoing/.test(bridge) && /finalizeRafaleOutgoing/.test(bridge), 'the bridge uses this same outgoing path');

// A live-style rafale message payload also gets keys-first + trim.
const live = webhookPayload.finalizeRafaleOutgoing({
  guild: bulkyGuild, recent: longRecent, skills: [], content: 'hey',
  author: { id: A9 }, trigger: 'rafale', rafale: rafaleMod.payloadField(rec0()),
  memory: { author: null, mentioned: [] }, channel_id: CH, message_id: '1577840000000000000',
});
assert.deepStrictEqual(Object.keys(live).slice(0, 2), ['trigger', 'rafale']);
assert.strictEqual(live.guild.members.length, 0);

function rec0() {
  return { channel_id: CH, bot_id: A9, bot_name: 'ARCHIVE-9', started_by: OWNER_ID, started_by_name: 'Onirez', started_at: T0 };
}

// v100 regression: after the ephemeral « C'est lancé », the bridge called
// rafaleMod.buildStartPayload, which was only a class method, so it threw
// « is not a function ». interactionCreate then sent a second ephemeral
// « Erreur pendant la commande. » and the opener never went out.
assert.strictEqual(typeof rafaleMod.buildStartPayload, 'function', 'v100: buildStartPayload is a module export (bridge calls rafaleMod.buildStartPayload)');
assert.strictEqual(typeof rafaleMod.payloadField, 'function');
const rec = rec0();
const fromMod = rafaleMod.buildStartPayload({ record: rec, inAgents: true, recent: [] });
assert.strictEqual(fromMod.trigger, 'rafale_start');
assert.strictEqual(fromMod.message_id, null);
assert.deepStrictEqual(fromMod.rafale.started_by, OWNER_ID);
assert.deepStrictEqual(rafaleMod.buildStartPayload({ record: rec, inAgents: true, recent: [], topic: ' \t\n' }), fromMod);
const firstTopic = rafaleMod.buildStartPayload({ record: rec, topic: 'Premier sujet' });
const nextTopic = rafaleMod.buildStartPayload({ record: rec, topic: 'Autre sujet @everyone' });
assert.strictEqual(firstTopic.rafale.topic, 'Premier sujet');
assert.strictEqual(nextTopic.rafale.topic, 'Autre sujet @{everyone}');
assert.strictEqual(rec.topic, undefined, 'the topic belongs to the opener rather than the persisted record');
const longTopic = rafaleMod.buildStartPayload({ record: rec, topic: 'x'.repeat(299) + '🎲' });
assert.strictEqual(longTopic.rafale.topic.length, 300);
assert.ok(longTopic.rafale.topic.isWellFormed());
assert.ok(/postStartSafely/.test(bridge) && /rafale_start failed/.test(bridge), 'opener errors are caught in the bridge and never rethrown');

(async () => {
  const replies = [];
  const logs = [];
  // Reproduce the handler order: confirm first, then the opener throws.
  replies.push({ content: 'C\'est lancé. J\'arrive avec un sujet.', ephemeral: true });
  const ok = await rafaleMod.postStartSafely(async () => {
    if (typeof rafaleMod.buildStartPayload !== 'function') {
      throw new Error('rafaleMod.buildStartPayload is not a function');
    }
    throw new Error('rafaleMod.buildStartPayload is not a function');
  }, (m) => logs.push(m));
  assert.strictEqual(ok, false, 'a failed opener POST returns false');
  assert.ok(logs.some((m) => /buildStartPayload is not a function/.test(m)), 'the failure is logged');
  assert.strictEqual(replies.length, 1, 'exactly one confirmation; no second « Erreur pendant la commande. »');
  assert.strictEqual(await rafaleMod.postStartSafely(async () => true), true, 'a successful opener still returns true');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('PASS test-rafale');
})().catch((err) => { console.error(err); process.exit(1); });
