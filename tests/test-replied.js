'use strict';
// One text reply per source message: persistence, TTL, release, act.js refusal,
// and the bridge's one-POST-per-message guard. Offline, no Discord.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replied-'));
const file = path.join(dir, 'replied.json');
const replied = require('../src/replied');

const SRC = '1577821602018500759';
const T0 = 1_800_000_000_000;

assert.deepStrictEqual(replied.claimReply(SRC, { file, now: T0 }), { ok: true }, 'first claim wins');
const dup = replied.claimReply(SRC, { file, now: T0 + 20_000 });
assert.strictEqual(dup.ok, false, 'second text reply to the same source id is refused');
assert.strictEqual(dup.at, T0);
assert.strictEqual(replied.claimReply('1577821693731410197', { file, now: T0 + 21_000 }).ok, true, 'a different source message is not affected');
assert.strictEqual(replied.hasReplied(SRC, { file, now: T0 + 30_000 }), true);
assert.strictEqual(replied.hasReplied('999', { file, now: T0 + 30_000 }), false);

// Survives a restart (state is on disk, not in memory).
assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8'))[SRC].at, T0, 'claim persisted in the data file');

// A failed POST releases the claim so a retry is still possible.
replied.releaseReply(SRC, { file });
assert.strictEqual(replied.claimReply(SRC, { file, now: T0 + 40_000 }).ok, true, 'released claim can be taken again');

// TTL: old entries expire.
assert.strictEqual(replied.claimReply(SRC, { file, now: T0 + 40_000 + replied.TTL_MS + 1 }).ok, true, 'claim expires after the TTL');

// No id => nothing to dedupe (standalone messages).
assert.deepStrictEqual(replied.claimReply('', { file }), { ok: true });

// act.js: a non-dry reply to an already answered message is refused locally,
// before any Discord call (no token needed), exit 0, reaction dropped.
const seeded = path.join(dir, 'seeded.json');
fs.writeFileSync(seeded, JSON.stringify({ [SRC]: { at: Date.now() } }));
const run = (body) => spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'act.js')], {
  input: JSON.stringify(body),
  encoding: 'utf8',
  env: { PATH: process.env.PATH, REPLIED_FILE: seeded, DATA_DIR: dir, DISCORD_BOT_TOKEN: '' },
});
const r1 = run({ channel_id: '1455708291731820627', message_id: SRC, reply: 'deuxième réponse', react: '😂' });
assert.strictEqual(r1.status, 0, `duplicate reply exits 0 (stderr=${r1.stderr.slice(0, 120)})`);
assert.ok(/skipped duplicate reply/.test(r1.stdout), 'duplicate is logged');
const res1 = JSON.parse(r1.stdout.trim().split('\n').pop());
assert.strictEqual(res1.results.skipped, 'duplicate_reply');
assert.strictEqual(res1.results.reply, null);
assert.strictEqual(res1.results.react, null, 'reaction is dropped when a reply already exists');
assert.ok(!/posted reply|reacted/.test(r1.stdout), 'nothing posted');
const r2 = run({ channel_id: '1455708291731820627', message_id: SRC, react: '👍' });
assert.strictEqual(r2.status, 0);
assert.ok(/skipped reaction/.test(r2.stdout), 'reaction-only act after a posted reply is refused');
// dry-run never claims.
const dry = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'act.js'), '--dry-run'], {
  input: JSON.stringify({ channel_id: '1455708291731820627', message_id: '1577829999999999999', reply: 'x' }),
  encoding: 'utf8',
  env: { PATH: process.env.PATH, REPLIED_FILE: seeded, DATA_DIR: dir },
});
assert.ok(!JSON.parse(fs.readFileSync(seeded, 'utf8'))['1577829999999999999'], 'dry-run does not record a claim');

// The same source id may only authorize a Discord send in its recorded channel.
const recorded = '1577830000000000001';
const legacy = '1577830000000000002';
const sourceChannel = '1455700000000000001';
const otherChannel = '1455700000000000002';
fs.writeFileSync(path.join(dir, 'triggers.json'), JSON.stringify({ triggers: [
  { message_id: recorded, channel_id: sourceChannel, at: Date.now() - 60 * 60 * 1000 },
  { message_id: legacy, at: Date.now() },
  { message_id: '1577830000000000003', channel_id: otherChannel, at: Date.now() },
] }));
const outboundEnv = { PATH: process.env.PATH, DATA_DIR: dir, DISCORD_BOT_TOKEN: '' };
const invoke = (tool, args, options = {}) => spawnSync(process.execPath,
  [path.join(__dirname, '..', 'src', `${tool}.js`), ...args], { encoding: 'utf8', env: outboundEnv, ...options });
const guard = (channel, message) => invoke('guard', ['speak', channel, message]);
const react = (channel) => invoke('react', [], { env: {
  ...outboundEnv, DRY_RUN: '1', TARGET_CHANNEL_ID: channel, TARGET_MESSAGE_ID: recorded, TARGET_EMOJI: '👍',
} });
const actReply = (channel, dryRun = true) => invoke('act', dryRun ? ['--dry-run'] : [], {
  input: JSON.stringify({ channel_id: channel, message_id: recorded, reply: 'test reply', react: '👍' }),
});
for (const result of [guard(sourceChannel, recorded), react(sourceChannel), actReply(sourceChannel)]) {
  assert.strictEqual(result.status, 0, `same-channel reference is allowed: ${result.stderr}`);
}
assert.strictEqual(guard(otherChannel, legacy).status, 0, 'legacy record uses normal permissions in a solicited channel');
assert.strictEqual(guard(sourceChannel, legacy).status, 3, 'a legacy record without a channel is not authorization by itself');
for (const result of [guard(otherChannel, recorded), react(otherChannel), actReply(otherChannel), actReply(otherChannel, false)]) {
  assert.strictEqual(result.status, 3, 'a trigger recorded for another channel is refused even in a solicited channel');
  assert.match(result.stderr, /trigger message belongs to another channel/);
  assert.doesNotMatch(result.stdout, /dry-run (POST|PUT)|posted reply|reacted/);
}
assert.ok(!fs.existsSync(path.join(dir, 'replied.json.lock')), 'invalid destination holds no reply lock');
assert.ok(!JSON.parse(fs.readFileSync(file, 'utf8'))[recorded], 'invalid destination does not claim the source message');

// An interaction follow-up cannot carry a channel message source or reaction.
const interaction = '1577830000000000004';
fs.writeFileSync(path.join(dir, 'slash-ix.json'), JSON.stringify({ pending: {
  [interaction]: { application_id: '1577830000000000005', token: 'test-only', expires_at: Date.now() + 60_000 },
} }));
const followUp = { interaction_id: interaction, channel_id: otherChannel, reply: 'test follow-up' };
const follow = (body) => invoke('act', ['--dry-run'], { input: JSON.stringify({ ...followUp, ...body }) });
const validFollow = follow({ message_id: null, react: null });
assert.strictEqual(validFollow.status, 0, validFollow.stderr);
assert.match(validFollow.stdout, /dry-run PATCH/);
for (const mixed of [{ message_id: recorded }, { react: '👍' }, { message_id: recorded, react: '👍' }]) {
  const refused = follow(mixed);
  assert.strictEqual(refused.status, 2, 'interaction data cannot authorize a channel reaction or source');
  assert.match(refused.stderr, /not supported on interaction follow-ups/);
  assert.doesNotMatch(refused.stdout, /dry-run (PATCH|POST|PUT)/);
}

// Bridge guard: one webhook POST per source message id.
const once = new replied.WebhookOnce({ ttlMs: 1000 });
assert.strictEqual(once.claim('m1', 0), true);
assert.strictEqual(once.claim('m1', 500), false, 'same message never POSTed twice (normal + fast)');
assert.strictEqual(once.claim('m2', 500), true);
once.release('m1');
assert.strictEqual(once.claim('m1', 600), true, 'failed POST can be retried');
assert.strictEqual(once.claim('m1', 5000), true, 'expires');
assert.strictEqual(once.claim('', 0), true);

const bridge = fs.readFileSync(path.join(__dirname, '..', 'src', 'bridge.js'), 'utf8');
assert.ok(/webhookOnce\.claim\(sourceId\)/.test(bridge), 'postWebhook claims the source id');
const act = fs.readFileSync(path.join(__dirname, '..', 'src', 'act.js'), 'utf8');
assert.ok(act.indexOf('replied.claimReply(messageId)') < act.indexOf('scope.assertMaySpeakIn'), 'act claims before posting');

fs.rmSync(dir, { recursive: true, force: true });
console.log('PASS test-replied');
