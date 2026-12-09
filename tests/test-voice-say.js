'use strict';
// Offline tests for POST /voice-say (authenticated arbitrary TTS in the current voice channel).
process.env.ACT_HTTP = 'on';
process.env.ACT_SHARED_SECRET = 'test-secret-for-voice-say-unit';
process.env.ACT_HTTP_HOST = '127.0.0.1';
process.env.PORT = '0';
delete process.env.ACT_REMOTE_URL;

const http = require('http');
const { start } = require('../src/act_http');

let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };

function req(port, { method, path, headers, body }) {
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch { /* ignore */ }
        resolve({ status: res.statusCode, raw, json });
      });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

(async () => {
  const logs = [];
  const spoken = [];
  let mode = 'ok';
  const server = start({
    log: (line) => logs.push(line),
    getReady: () => true,
    onVoiceSay: async (text) => {
      spoken.push(text);
      if (mode === 'not-in-voice') return { ok: false, reason: 'bot-not-in-voice' };
      return { ok: true };
    },
  });
  await new Promise((resolve) => server.on('listening', resolve));
  const port = server.address().port;
  const auth = { 'content-type': 'application/json', authorization: 'Bearer test-secret-for-voice-say-unit' };

  let r = await req(port, { method: 'POST', path: '/voice-say', headers: { 'content-type': 'application/json' }, body: '{"text":"salut"}' });
  ok(r.status === 401, 'no bearer is 401');

  r = await req(port, { method: 'POST', path: '/voice-say', headers: auth, body: '{}' });
  ok(r.status === 400, 'missing text is 400');

  r = await req(port, { method: 'POST', path: '/voice-say', headers: auth, body: JSON.stringify({ text: 'x'.repeat(301) }) });
  ok(r.status === 400 && spoken.length === 0, 'text over 300 chars is refused');

  r = await req(port, { method: 'POST', path: '/voice-say', headers: auth, body: JSON.stringify({ text: 'Waf waf Léo, sale cabot.' }) });
  ok(r.status === 200 && r.json.ok === true && spoken.length === 1 && spoken[0] === 'Waf waf Léo, sale cabot.', 'valid text is spoken once');
  ok(logs.some((l) => /act-http \/voice-say chars=24/.test(l)), 'log records the length');
  ok(!logs.some((l) => l.includes('cabot')), 'log never contains the spoken text');

  mode = 'not-in-voice';
  r = await req(port, { method: 'POST', path: '/voice-say', headers: auth, body: JSON.stringify({ text: 'coucou' }) });
  ok(r.status === 409 && r.json.reason === 'bot-not-in-voice', 'bot not in voice returns 409');

  server.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
