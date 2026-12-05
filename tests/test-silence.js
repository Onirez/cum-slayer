'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { mock } = require('node:test');
const { commandPayload, handleCommand, ConversationSilence, toolTarget } = require('../src/silence');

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
  assert.equal(toolTarget('dm', [CREATOR, 'texte']), null);
  assert.equal(toolTarget('act', [], JSON.stringify({ channel_id: CHANNEL, interaction_id: before })), null);

  const active = Promise.withResolvers();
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
    else queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });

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
    }
    assert.deepEqual(killed, ['SIGTERM']);
    assert.equal(calls.length, 3);
  } finally {
    mock.restoreAll();
  }
  console.log('silence tests passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
