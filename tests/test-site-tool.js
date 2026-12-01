'use strict';
// Offline tests for the bot's read-only admin view of the site (site/bot_view.js)
// and its wiring on POST /run {tool:"site"}. Fake demo data only.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { build } = require('../site/demo/make-demo-data');

const demo = build(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-sitetool-test-')));
process.env.USERMEM_DIR = path.join(demo.dir, 'users');
process.env.ACT_HTTP = 'on';
process.env.ACT_SHARED_SECRET = 'test-secret-for-site-tool-unit';
process.env.ACT_HTTP_HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.FAKE_DISCORD_TOKEN = 'MTU3NDE1MDM2NzMyNTg1NTg1Ng.FAKEAA.fake-token-value-for-tests-only-123';
const { createSite } = require('../site/server');
const { createSiteTool, redact, fit, parsePath } = require('../site/bot_view');
const { start } = require('../src/act_http');

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log(`PASS ${m}`); };

const site = createSite({ dataDir: demo.dir, demoMembers: demo.members, env: { SITE_DEMO: '1' } });
const tool = createSiteTool({ site });
const run = (p) => { const r = tool.run([p]); return { ...r, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() }; };

// Paths
ok(parsePath('/membres?q=a').p === '/membres', 'parse relative path');
ok(parsePath('https://cum-slayer-bridge.fly.dev/hall-of-fame').p === '/hall-of-fame', 'parse full URL on our host');
ok(parsePath('https://evil.example.com/') === null, 'other hosts refused');
ok(parsePath('/x\x00y') === null, 'control chars refused');

const help = run('/aide');
ok(help.status === 0 && help.json.chemins.length >= 8, '/aide lists paths');
ok(run('').status === 0 && run('').json.chemins, 'empty path = help');

const home = run('/');
ok(home.status === 0 && home.json.chiffres.membres > 0 && Array.isArray(home.json.classement7j), '/ has real numbers');
ok(run('/statut').json.version, '/statut has a version');
ok(run('/stats').json.messages > 0, '/stats has messages');
ok(run('/classement?periode=tout').json.rows.length > 0, '/classement rows');

const members = run('/membres?tri=messages');
ok(members.status === 0 && members.json.total > 0 && members.json.membres[0].id, '/membres list');
ok(!members.stdout.includes('100000000000000007'), 'opted-out member never listed');
const id = members.json.membres[0].id;
const fiche = run(`/membres/${id}`);
ok(fiche.status === 0 && fiche.json.profil.id === id && Array.isArray(fiche.json.notes) && fiche.json.messages.total >= 0, '/membres/<id> profile + memory');
ok(run(`/fiches/${id}`).json.profil.id === id, '/fiches alias');
ok(run('/membres/100000000000000007').status === 3, 'opted-out member is not found (3)');
ok(run('/membres/123456789012345678').status === 3, 'unknown member is 3');
ok(Array.isArray(run('/hall-of-fame').json.clashs), '/hall-of-fame');
ok(run('/guide').json.texte.length > 50, '/guide text');
ok(run('/login').status === 2 && run('/auth/callback').status === 2, 'auth/login paths not served (2)');
ok(run('https://evil.example.com/').status === 2, 'foreign URL is 2');
ok(createSiteTool({ site: null }).run(['/']).status === 4, 'no site = 4');

// Size cap and redaction
const big = { a: Array.from({ length: 5000 }, (_, i) => ({ i, t: 'x'.repeat(20) })) };
const fitted = fit(big, 10000);
ok(fitted.length <= 10000 && JSON.parse(fitted).tronque === true, 'fit caps to 10k and flags truncation');
for (const p of ['/', '/membres?limit=500', '/stats', '/hall-of-fame?limit=100', `/membres/${id}?limit=50`]) {
  ok(run(p).stdout.length <= 10000, `output capped: ${p}`);
}
const leaked = redact(`a ${process.env.FAKE_DISCORD_TOKEN} b https://discord.com/api/webhooks/1/abc c sk-or-v1-0123456789abcdef0123 Bearer abcdefghijk postgres://u:p@h/db`);
ok(!leaked.includes('fake-token-value') && !leaked.includes('webhooks/1') && !leaked.includes('sk-or-v1') && !leaked.includes('abcdefghijk') && !leaked.includes('u:p@h'), 'redaction');
ok(!run('/').stdout.includes(process.env.ACT_SHARED_SECRET), 'no shared secret in output');

// HTTP wiring
(async () => {
  const server = start({ log: () => {}, getReady: () => true, site });
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  const call = (body, auth = `Bearer ${process.env.ACT_SHARED_SECRET}`) => new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, method: 'POST', path: '/run', headers: { 'content-type': 'application/json', authorization: auth } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
    });
    r.on('error', reject); r.end(JSON.stringify(body));
  });
  const a = await call({ tool: 'site', args: ['/membres'] });
  ok(a.status === 200 && a.json.status === 0 && JSON.parse(a.json.stdout).total > 0, 'POST /run tool=site works');
  const b = await call({ tool: 'site', args: ['/membres/123456789012345678'] });
  ok(b.json.status === 3, 'POST /run tool=site not found -> status 3');
  const c = await call({ tool: 'site', args: ['/'] }, 'Bearer nope');
  ok(c.status === 401, 'tool=site requires the bearer');
  server.close();
  console.log(`\n${pass} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
