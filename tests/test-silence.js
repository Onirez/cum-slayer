'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Rafale } = require('../src/rafale');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { mock } = require('node:test');
const { commandPayload, handleCommand, ConversationSilence, toolTarget, silentActChannel } = require('../src/silence');

const CHANNEL = '111111111111111111';
const OTHER = '222222222222222222';
const CREATOR = 'creator';
const STOP_AT = 1_800_000_000_000;
const snowflake = (ms) => String(BigInt(ms - 1_420_070_400_000) << 22n);
const before = snowflake(STOP_AT - 1);
const after = snowflake(STOP_AT + 1);

async function main() {
  const command = commandPayload();
  assert.equal(command.name, 'silence');
  assert.equal(command.dm_permission, false);
  assert.ok(command.description.length <= 100);

  const stopped = [];
  const options = { guildAllowed: true, creatorId: CREATOR, stop: (id) => stopped.push(id) };
  const slash = (id, guildAllowed = true) => handleCommand({
    user: { id }, channelId: CHANNEL, reply: (payload) => payload,
  }, { ...options, guildAllowed });
  assert.equal((await slash('other')).flags, 64);
  assert.match((await slash(CREATOR, false)).content, /Seul le créateur/);
  assert.deepEqual(stopped, []);
  assert.equal((await slash(CREATOR)).flags, 64);
  assert.deepEqual(stopped, [CHANNEL]);

  assert.deepEqual(toolTarget('reply', ['--dry-run', CHANNEL, before, 'texte']), { channelId: CHANNEL, sourceId: before });
  assert.deepEqual(toolTarget('embed', ['--title', '--channel-id', '--channel-id', CHANNEL]), { channelId: CHANNEL });
  assert.equal(silentActChannel(JSON.stringify({ channel_id: CHANNEL, message_id: before, reply: null, react: null })), CHANNEL);
  assert.equal(silentActChannel(JSON.stringify({ channel_id: CHANNEL })), CHANNEL);
  assert.equal(silentActChannel(JSON.stringify({ channel_id: CHANNEL, reply: 'yo' })), null);
  assert.equal(silentActChannel(JSON.stringify({ channel_id: CHANNEL, reply: null, react: '💀' })), null);
  assert.equal(silentActChannel(JSON.stringify({ channel_id: CHANNEL, reply: null, actions: [{ type: 'pin' }] })), null);
  assert.equal(silentActChannel(JSON.stringify({ channel_id: CHANNEL, interaction_id: '1' })), null);
  assert.equal(silentActChannel('pas du json'), null);
  assert.equal(toolTarget('dm', [CREATOR, 'texte']), null);
  assert.equal(toolTarget('act', [], JSON.stringify({ channel_id: CHANNEL, interaction_id: before })), null);

  const active = Promise.withResolvers();
  const activeRafale = Promise.withResolvers();
  const calls = [];
  const killed = [];
  mock.method(childProcess, 'spawn', (file, args) => {
    calls.push({ file, args });
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = (signal) => {
      killed.push(signal);
      queueMicrotask(() => child.emit('close', null, signal));
      return true;
    };
    if (calls.length === 1) active.resolve();
    else if (calls.length === 4) activeRafale.resolve();
    else queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rafale-queue-'));
  try {
    const { runQueuedTool } = require('../src/act_http');
    const silence = new ConversationSilence();
    const act = (channel, source) => runQueuedTool('act', [], JSON.stringify({
      channel_id: channel, message_id: source, reply: 'texte',
    }), {}, silence);
    const runningReply = act(CHANNEL, before);
    await active.promise;
    const queuedReply = runQueuedTool('reply', [CHANNEL, before, 'texte'], '', {}, silence);
    const queuedStandalone = act(CHANNEL, null);
    const otherChannel = act(OTHER, before);
    silence.stop(CHANNEL, STOP_AT);
    assert.equal(silence.isPaused(CHANNEL), true);
    assert.equal(silence.isPaused(OTHER), false);
    const delayedCallback = act(CHANNEL, before);
    const delayedOpener = act(CHANNEL, null);
    silence.resume(CHANNEL);
    assert.equal(silence.isPaused(CHANNEL), false);
    const staleAfterResume = act(CHANNEL, before);
    const freshReply = act(CHANNEL, after);
    for (const result of await Promise.all([runningReply, queuedReply, queuedStandalone, delayedCallback, delayedOpener, staleAfterResume])) {
      assert.equal(result.skipped, 'conversation_silenced');
    }
    for (const result of await Promise.all([otherChannel, freshReply])) {
      assert.equal(result.status, 0);
      assert.equal(result.skipped, undefined);
      assert.ok(result.waitMs >= 0 && result.runMs >= 0, 'queue wait and run time are measured');
    }
    assert.deepEqual(killed, ['SIGTERM']);
    assert.equal(calls.length, 3);

    const channelSilence = new ConversationSilence();
    const rafale = new Rafale({ file: path.join(dir, 'rafale.json') });
    const opener = { bot_id: '333333333333333333', started_at: STOP_AT };
    const { record } = rafale.start({ channelId: CHANNEL, botId: opener.bot_id, startedBy: CREATOR, now: STOP_AT });
    const source = { channel_id: CHANNEL, trigger: 'rafale', author_id: opener.bot_id, rafale_started_at: STOP_AT };
    const pending = (sourceId, rafaleStart) => runQueuedTool('act', [], JSON.stringify({
      channel_id: CHANNEL, message_id: sourceId, reply: 'test', rafale_start: rafaleStart,
    }), {}, channelSilence, {
      signalForDelivery: (target) => rafale.deliverySignal(target.channelId, target.sourceId === before ? source : null, target.rafaleStart),
    });
    const running = runQueuedTool('act', [], JSON.stringify({ channel_id: CHANNEL, message_id: before }), {}, channelSilence, {
      signal: rafale.signalFor(record),
    });
    await activeRafale.promise;
    const queued = pending(before);
    const queuedOpener = pending(null, opener);
    const ordinary = pending(after);
    rafale.stop(CHANNEL);
    const late = pending(before);
    const lateOpener = pending(null, opener);
    for (const result of await Promise.all([running, queued, queuedOpener, late, lateOpener])) {
      assert.equal(result.skipped, 'conversation_silenced');
    }
    assert.equal((await ordinary).skipped, undefined);
    assert.deepEqual(killed, ['SIGTERM', 'SIGTERM']);
    assert.equal(calls.length, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    mock.restoreAll();
  }
  console.log('silence tests passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
