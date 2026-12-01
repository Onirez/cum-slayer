'use strict';
// Site mockup: privacy rules + OAuth callback (mocked Discord), fake data only.
const assert = require('assert');
const http = require('http');
const { build } = require('../site/demo/make-demo-data');

const demo = build(require('path').join(require('os').tmpdir(), 'cs-site-test'));
process.env.USERMEM_DIR = require('path').join(demo.dir, 'users');
const { createSite } = require('../site/server');
const { createAuth } = require('../site/auth');

(async () => {
  // 1) data layer privacy
  const site = createSite({ dataDir: demo.dir, demoMembers: demo.members, env: { SITE_DEMO: '1' } });
  const D = site.data;
  assert.throws(() => D.memoryFor(null, '100000000000000001'), /forbidden/, 'memory needs a logged-in viewer');
  assert.ok(D.memoryFor('100000000000000002', '100000000000000001').notes.length > 0, 'member can read another member memory');
  assert.ok(D.memoryFor('100000000000000001', '100000000000000001').history.total > 0, 'member reads own memory');
  assert.strictEqual(D.memoryFor('100000000000000001', '100000000000000007'), null, 'opted-out memory never returned');
  assert.strictEqual(D.publicProfile('100000000000000007'), null, 'opted-out member hidden');
  assert.ok(!D.members().some((m) => m.id === '100000000000000007'));
  assert.ok(!JSON.stringify(D.publicProfile('100000000000000002')).includes('One Piece'), 'public profile has no notes');

  // 2) HTTP: login wall, demo login, other member's notes never rendered
  const srv = http.createServer((q, r) => site.handle(q, r).then((h) => { if (!h) { r.writeHead(404); r.end(); } }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let res = await fetch(`${base}/classement`, { redirect: 'manual' });
  assert.strictEqual(res.status, 302); assert.strictEqual(res.headers.get('location'), '/login');
  res = await fetch(`${base}/auth/demo`, { method: 'POST', body: 'id=100000000000000001', headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const get = (p) => fetch(base + p, { headers: { cookie }, redirect: 'manual' }).then((x) => x.text());
  assert.ok((await get('/membres/100000000000000001')).includes('Valorant'));
  const other = await get('/membres/100000000000000002');
  assert.ok(other.includes('One Piece') && !other.includes('fouineur'), 'member sees another member memory');
  res = await fetch(`${base}/membres/100000000000000002`, { redirect: 'manual' });
  assert.strictEqual(res.status, 302, 'unauthenticated card refused'); assert.strictEqual(res.headers.get('location'), '/login');
  assert.ok(!(await res.text()).includes('One Piece'));
  res = await fetch(`${base}/membres/100000000000000007`, { headers: { cookie }, redirect: 'manual' });
  assert.strictEqual(res.status, 404, 'opted-out member card hidden');
  res = await fetch(`${base}/`, { headers: { cookie: `${cookie.split('.')[0]}.forged` }, redirect: 'manual' });
  assert.strictEqual(res.status, 302, 'forged cookie rejected');
  for (const p of ['/', '/classement?periode=30j', '/membres', '/membres?tri=clashs&q=a', '/hall-of-fame', '/guide']) assert.ok((await get(p)).includes('cûm slayer'));
  assert.strictEqual(await site.handle({ url: '/act', method: 'POST', headers: {} }, {}), false, 'bridge paths not owned');
  const dir = await get('/membres');
  assert.ok(dir.includes('/static/demo-avatar/100000000000000002.svg') && !dir.includes('Exemple_Discret'), 'directory: avatars, no opt-outs');
  assert.ok(!dir.includes('One Piece') && !dir.includes('Valorant'), 'directory has no notes');
  assert.ok((await get('/membres?q=l%C3%A9a')).includes('Exemple_Léa'));
  const hofPage = await get('/hall-of-fame');
  assert.ok(hofPage.includes('pts') && hofPage.includes('Exemple_Kévin'));
  assert.ok(!hofPage.includes('3/10'), 'unqualified clash not shown');
  res = await fetch(`${base}/fiches/100000000000000002`, { headers: { cookie }, redirect: 'manual' });
  assert.strictEqual(res.headers.get('location'), '/membres/100000000000000002');
  srv.close();

  // 3) OAuth callback with mocked Discord: member vs non-member
  const env = { DISCORD_CLIENT_ID: 'x', DISCORD_CLIENT_SECRET: 'y', SITE_BASE_URL: 'https://example.test', SESSION_SECRET: 'z'.repeat(32) };
  const auth = createAuth(env);
  assert.ok(auth.oauthReady && !auth.demo);
  const mk = (guilds) => async (url) => ({ ok: true, json: async () => (url.endsWith('/token') ? { access_token: 't' } : url.endsWith('/guilds') ? guilds : { id: '100000000000000009', username: 'test' }) });
  const req = { headers: { cookie: 'cs_oauth_state=abc' } };
  const u = new URL('https://example.test/auth/callback?code=c&state=abc');
  assert.deepStrictEqual((await auth.callback(req, u, mk([{ id: '1' }]))).reason, 'not_member');
  assert.ok((await auth.callback(req, u, mk([{ id: '1095123126746099834' }]))).ok);
  assert.strictEqual((await auth.callback({ headers: { cookie: 'cs_oauth_state=zzz' } }, u, mk([]))).reason, 'state');
  assert.ok(!createAuth({}).configured, 'no creds + no SITE_DEMO = login disabled');
  console.log('test-site: ok');
})().catch((e) => { console.error(e); process.exit(1); });
{
  const { shortVersion } = require('../site/data');
  const a = require('assert');
  a.strictEqual(shortVersion('deployment-01M8RM0NNCER4QXRRVRQHBSPZT'), 'build hbspzt');
  a.strictEqual(shortVersion('v65'), 'v65');
  a.ok(shortVersion('x'.repeat(40)).length <= 14);
}
