'use strict';

/** Offline tests for shadow_openrouter.js (no network, fake fetch). */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const sh = require('../src/shadow_openrouter');
const SHADOW_DIR = path.join(__dirname, '..', 'src', 'shadow');
if (!fs.existsSync(path.join(SHADOW_DIR, 'prompt-full.md'))) {
  console.log('SKIP test-shadow-openrouter: src/shadow prompts are not versioned (deploy checkout only)');
  process.exit(0);
}

(async () => {
  // enabled()
  assert.strictEqual(sh.enabled({ SHADOW_OPENROUTER: 'on' }), false, 'off without key');
  assert.strictEqual(sh.enabled({ OPENROUTER_API_KEY: 'x' }), false, 'default off');
  assert.strictEqual(sh.enabled({ OPENROUTER_API_KEY: 'x', SHADOW_OPENROUTER: 'on' }), true);

  // shouldShadow()
  const base = { channel_id: '1', message_id: '2', author: { id: '3' }, trigger: 'mention' };
  assert.ok(sh.shouldShadow(base, '9'));
  assert.ok(!sh.shouldShadow({ ...base, trigger: 'daily_roast' }, '9'));
  assert.ok(!sh.shouldShadow({ ...base, trigger: 'slash_fiche' }, '9'));
  assert.ok(!sh.shouldShadow({ ...base, author: { id: '9' } }, '9'), 'skip self');

  // parseAct()
  assert.strictEqual(sh.parseAct('{"reply":"a","react":"😂"}').react, '😂');
  assert.strictEqual(sh.parseAct('```json\n{"reply":"b","react":null}\n```').reply, 'b');
  assert.strictEqual(sh.parseAct("act.sh << 'JSON'\n{\"reply\":\"c\"}\nJSON").reply, 'c');
  assert.strictEqual(sh.parseAct('pas de json'), null);

  // buildRequest(): full prompt, unchanged, payload intact
  const req = sh.buildRequest(base, 'full', { wrapper: null });
  assert.strictEqual(req.messages[0].content, fs.readFileSync(path.join(SHADOW_DIR, 'prompt-full.md'), 'utf8'));
  assert.ok(req.messages[1].content.endsWith(JSON.stringify(base)));
  assert.deepStrictEqual(req.reasoning, { enabled: false });
  assert.strictEqual(sh.buildRequest(base, 'fast', { wrapper: null }).messages[0].content.length < req.messages[0].content.length, true);

  // provider routing
  assert.deepStrictEqual(sh.buildRequest(base, 'fast').provider.order, ['baidu']);
  assert.deepStrictEqual(sh.buildRequest(base, 'fast', { provider: 'wafer, alibaba' }).provider.order, ['wafer', 'alibaba']);
  assert.strictEqual(sh.buildRequest(base, 'fast', { provider: '' }).provider.sort, 'price');
  assert.strictEqual(sh.buildRequest(base, 'fast').provider.allow_fallbacks, true);

  // shipped wrapper: routine prompt unchanged as first system message, addendum separate
  const w = sh.loadWrapper();
  assert.ok(w && w.addendum && w.hints && w.gate, 'wrapper.json shipped');
  const rq = sh.buildRequest(base, 'fast');
  assert.strictEqual(rq.messages[0].content, fs.readFileSync(path.join(SHADOW_DIR, 'prompt-fast.md'), 'utf8'));
  assert.strictEqual(rq.messages[1].content, w.addendum);
  assert.ok(rq.messages[rq.messages.length - 1].content.startsWith('Indices'));
  // gate: follow + @someone else -> silent without a call
  const fol = { ...base, trigger: 'follow', content: '@ARCHIVE-9 cc', mentions: { users: [{ id: '5', name: 'ARCHIVE-9' }] } };
  assert.ok(sh.gateSilent(fol));
  assert.ok(!sh.gateSilent({ ...fol, content: '@ARCHIVE-9 et toi cum slayer ?' }));
  assert.ok(!sh.gateSilent({ ...fol, trigger: 'mention' }));
  let called = false;
  const g = await sh.runShadow({ payload: fol, route: 'fast', file: null, env: { OPENROUTER_API_KEY: 'k' }, fetchImpl: async () => { called = true; throw new Error('x'); } });
  assert.ok(g.gated && g.reply === null && !called);

  // runShadow() writes JSONL with parsed fields, never throws
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-'));
  const file = path.join(dir, 'shadow-openrouter.jsonl');
  const fakeOk = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({
    provider: 'X', choices: [{ message: { content: '{"reply":"t nul","react":"🙄"}' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.0001 },
  }) });
  const e1 = await sh.runShadow({ payload: { ...base, content: 'yo' }, route: 'fast', file, env: { OPENROUTER_API_KEY: 'k' }, fetchImpl: fakeOk });
  assert.strictEqual(e1.reply, 't nul');
  assert.strictEqual(e1.react, '🙄');
  assert.strictEqual(e1.cost, 0.0001);
  const fakeErr = async () => { throw new Error('boom'); };
  const e2 = await sh.runShadow({ payload: base, route: 'full', file, env: { OPENROUTER_API_KEY: 'k' }, fetchImpl: fakeErr });
  assert.ok(e2.error.includes('boom'));
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0].routine, 'fast');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('"k"'), 'key never written');

  // maybeShadow(): disabled -> false, no throw
  delete process.env.SHADOW_OPENROUTER;
  assert.strictEqual(sh.maybeShadow({ payload: base, route: 'fast', botId: '9', dataDir: dir }), false);
  assert.strictEqual(sh.maybeShadow({ payload: null, route: 'fast', dataDir: dir }), false);

  console.log('test-shadow-openrouter: all passed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
