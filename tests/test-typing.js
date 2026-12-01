'use strict';

/**
 * Typing indicator: a text reply signals typing; react-only and message
 * arrival do not. Offline — no Discord, no network.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const typing = require('../src/typing');
const ACT_SH = path.join(ROOT, 'scripts/act.sh');
const BRIDGE_JS = path.join(ROOT, 'src/bridge.js');

let pass = 0;
let fail = 0;
const ok = (c, m) => {
  if (c) {
    pass++;
    console.log(`PASS ${m}`);
  } else {
    fail++;
    console.log(`FAIL ${m}`);
  }
};

function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`PASS ${name}`);
  } catch (err) {
    fail++;
    console.log(`FAIL ${name}: ${err && err.message ? err.message : err}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`PASS ${name}`);
  } catch (err) {
    fail++;
    console.log(`FAIL ${name}: ${err && err.message ? err.message : err}`);
  }
}

// --- policy ---
ok(typing.shouldSignalTyping({ reply: 'Une autobiographie ?' }) === true, 'non-empty reply sends typing');
ok(typing.shouldSignalTyping({ reply: null, react: '🥱' }) === false, 'react-only sends no typing');
ok(typing.shouldSignalTyping({ reply: null }) === false, 'null/silent act sends no typing');
ok(typing.shouldSignalTyping({ reply: '', react: '👑' }) === false, 'empty reply + react sends no typing');
ok(typing.shouldSignalTyping({ reply: '', hasFiles: true }) === true, 'files-only reply sends typing');
ok(typing.shouldSignalTyping({ reply: 'ok', interactionId: '99' }) === false, 'interaction follow-up sends no typing');
ok(typing.shouldSignalOnArrival() === false, 'arrival/forward must not start typing');
ok(typing.prePostDelayMs({}, { dryRun: true }) === 0, 'dry-run skips the pre-post delay');
ok(typing.prePostDelayMs({}) === typing.DEFAULT_PRE_POST_MS, 'default pre-post delay is ~1.2s');
ok(typing.prePostDelayMs({ TYPING_PRE_POST_MS: '0' }) === 0, 'TYPING_PRE_POST_MS=0 disables the delay');

check('typing path is the Discord typing endpoint', () => {
  assert.strictEqual(typing.typingPath('123'), '/channels/123/typing');
});

// --- signalTyping with a mock request ---
(async () => {
  await checkAsync('signalTyping POSTs /typing then waits when not dry-run', async () => {
    const calls = [];
    let slept = 0;
    const result = await typing.signalTyping('42', {
      dryRun: false,
      delayMs: 15,
      request: async (opts) => { calls.push(opts); return { dryRun: false }; },
      sleep: async (ms) => { slept = ms; },
    });
    assert.strictEqual(result.sent, true);
    assert.strictEqual(result.delayMs, 15);
    assert.strictEqual(slept, 15);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].method, 'POST');
    assert.strictEqual(calls[0].path, '/channels/42/typing');
    assert.strictEqual(calls[0].dryRun, false);
  });

  await checkAsync('signalTyping dry-run does not wait', async () => {
    let slept = 0;
    const result = await typing.signalTyping('42', {
      dryRun: true,
      request: async () => ({ dryRun: true }),
      sleep: async (ms) => { slept = ms; },
    });
    assert.strictEqual(result.sent, true);
    assert.strictEqual(result.delayMs, 0);
    assert.strictEqual(slept, 0);
  });

  await checkAsync('signalTyping with empty channel id is a no-op', async () => {
    let called = false;
    const result = await typing.signalTyping('', {
      request: async () => { called = true; },
    });
    assert.strictEqual(result.sent, false);
    assert.strictEqual(called, false);
  });

  // --- act.sh dry-run: reply vs react-only ---
  function runAct(body) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-typing-'));
    fs.writeFileSync(path.join(dir, 'triggers.json'), JSON.stringify({
      triggers: [{
        message_id: String(body.message_id || 'm1'),
        channel_id: String(body.channel_id || 'c1'),
        guild_id: 'g1',
        author_id: 'u1',
        trigger: 'mention',
        at: Date.now(),
      }],
    }));
    const r = spawnSync('bash', [ACT_SH, '--dry-run'], {
      input: JSON.stringify(body),
      encoding: 'utf8',
      env: {
        ...process.env,
        DATA_DIR: dir,
        ACT_REMOTE_URL: '',
        ACT_SHARED_SECRET: '',
        DISCORD_BOT_TOKEN: 'dummy-not-used',
        TYPING_PRE_POST_MS: '0',
      },
    });
    fs.rmSync(dir, { recursive: true, force: true });
    return {
      status: r.status,
      out: `${r.stdout || ''}\n${r.stderr || ''}`,
    };
  }

  check('act.sh reply dry-run sends typing then posts', () => {
    const r = runAct({
      channel_id: 'c1',
      message_id: 'm1',
      reply: 'Une autobiographie ? Normal.',
      react: null,
    });
    assert.strictEqual(r.status, 0, r.out);
    assert.match(r.out, /dry-run POST https:\/\/discord\.com\/api\/v10\/channels\/c1\/typing/);
    assert.match(r.out, /dry-run POST https:\/\/discord\.com\/api\/v10\/channels\/c1\/messages/);
    const typingAt = r.out.indexOf('/channels/c1/typing');
    const postAt = r.out.indexOf('/channels/c1/messages');
    assert.ok(typingAt >= 0 && postAt > typingAt, 'typing is sent before the message');
  });

  check('act.sh react-only dry-run sends no typing', () => {
    const r = runAct({
      channel_id: 'c1',
      message_id: 'm1',
      reply: null,
      react: '🥱',
    });
    assert.strictEqual(r.status, 0, r.out);
    assert.doesNotMatch(r.out, /\/typing/);
    assert.match(r.out, /\/reactions\//);
  });

  check('act.sh silent dry-run sends no typing', () => {
    const r = runAct({
      channel_id: 'c1',
      message_id: 'm1',
      reply: null,
      react: null,
    });
    assert.strictEqual(r.status, 0, r.out);
    assert.doesNotMatch(r.out, /\/typing/);
  });

  // Arrival / forward / follow: the gateway must not start a typing loop.
  check('bridge no longer sends typing on arrival or during thinking', () => {
    const src = fs.readFileSync(BRIDGE_JS, 'utf8');
    assert.doesNotMatch(src, /\bsendTyping\b/);
    assert.doesNotMatch(src, /\bstartTypingLoop\b/);
    assert.doesNotMatch(src, /\bstopTypingLoop\b/);
    assert.doesNotMatch(src, /\bstopAllTypingLoops\b/);
    assert.doesNotMatch(src, /\bTYPING_INTERVAL_MS\b/);
    assert.doesNotMatch(src, /\btypingLoops\b/);
    assert.doesNotMatch(src, /\/channels\/\$\{[^}]+\/typing/);
    assert.ok(typing.shouldSignalOnArrival() === false);
  });

  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
