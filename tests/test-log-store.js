'use strict';
// Log store (volume file, secrets masked) and the creator-only /admin/logs page. Fake data only.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createLogStore, teeStdio, redactLine } = require('../src/log_store');
const { createSite } = require('../site/server');
const { build } = require('../site/demo/make-demo-data');

let pass = 0;
const ok = (c, m) => { assert.ok(c, `FAIL ${m}`); pass++; console.log(`PASS ${m}`); };

async function main() {
  // --- redaction ---
  const fakeToken = `${'A'.repeat(24)}.${'b'.repeat(6)}.${'c'.repeat(30)}`;
  ok(!redactLine(`token ${fakeToken} ok`).includes(fakeToken), 'discord-style token masked');
  ok(redactLine('POST https://discord.com/api/webhooks/123/abcDEF_ghi ok') === 'POST [webhook] ok', 'webhook url masked');
  ok(redactLine('Authorization: Bearer abc.def-123').includes('[masqué]') && !redactLine('Authorization: Bearer abc.def-123').includes('abc.def'), 'bearer masked');
  ok(redactLine('api_key=hunter2 secret: s3cr3t').split('hunter2').length === 1 && !redactLine('secret: s3cr3t').includes('s3cr3t'), 'key/secret values masked');
  ok(redactLine('webhook POST route=full reason=special#12 match=ban status=200') === 'webhook POST route=full reason=special#12 match=ban status=200', 'normal log line untouched');

  // --- store: write, tail order and filter ---
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-logs-'));
  const store = createLogStore({ dir, maxBytes: 400, flushMs: 60_000 });
  store.write('première ligne\nwebhook POST route=fast\nsecret=abc123\npartial');
  store.write(' fin\r\nevent-loop stall 900ms gc_ms=0\n');
  const all = await store.tail({ limit: 10 });
  ok(all[0] === 'event-loop stall 900ms gc_ms=0' && all[all.length - 1] === 'première ligne', 'tail returns newest first');
  ok(all.includes('partial fin'), 'a line split across two writes is rejoined');
  ok(!all.some((l) => l.includes('abc123')), 'secret never reaches the file');
  ok((await store.tail({ limit: 10, q: 'WEBHOOK' })).length === 1, 'filter is case-insensitive');
  ok((await store.tail({ limit: 10, q: 'stall|première' })).length === 2, 'a|b keeps lines with either term');
  ok((await store.tail({ limit: 2 })).length === 2, 'limit is respected');

  // --- period filter and routing stats ---
  const stamp = (agoMs) => new Date(Date.now() - agoMs).toISOString().replace('Z', '+00:00');
  const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-logs-stats-'));
  const sstore = createLogStore({ dir: sdir, flushMs: 60_000 });
  sstore.write([
    `${stamp(5 * 3_600_000)} webhook POST route=full reason=special#12 match=ban status=200`,
    `${stamp(120_000)} webhook POST route=full reason=special#12 match=ban status=200`,
    `${stamp(60_000)} webhook POST route=full reason=special#16 match=move status=200`,
    `${stamp(30_000)} webhook POST route=fast status=200`,
    `${stamp(20_000)} webhook POST route=full reason=not_simple status=200`,
    'ligne sans horodatage',
  ].join('\n') + '\n');
  ok((await sstore.tail({ limit: 10, since: Date.now() - 3_600_000 })).length === 4, 'since keeps only recent timestamped lines');
  ok((await sstore.tail({ limit: 10 })).length === 6, 'without since every line is returned');
  const all5 = await sstore.stats({});
  ok(all5.full === 4 && all5.fast === 1, 'stats count routes');
  // --- model changes and auto routing ---
  const mstore = createLogStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'cs-logs-model-')), flushMs: 60_000 });
  mstore.write([
    stamp(7_200_000) + ' model-change from=grok to=auto persist=temporary source=switch',
    stamp(600_000) + ' model-change from=auto to=deepseek/deepseek-v4.1-flash-1017 persist=durable source=switch',
    stamp(300_000) + ' model-switch auto route=openrouter reason=simple trigger=mention',
    stamp(200_000) + ' model-switch auto route=grok reason=deep#0 trigger=mention',
    stamp(100_000) + ' model-switch auto route=openrouter reason=bot trigger=mention',
  ].join('\n') + '\n');
  const ms = await mstore.stats({});
  ok(ms.lastChange && ms.lastChange.from === 'auto' && ms.lastChange.to.startsWith('deepseek/') && ms.lastChange.persist === 'durable', 'stats expose the latest model change');
  ok(ms.auto.openrouter === 2 && ms.auto.grok === 1, 'stats count auto routes');
  ok((await mstore.stats({ since: Date.now() - 3_600_000 })).lastChange.persist === 'durable' && (await sstore.stats({})).lastChange === null, 'stats: no change when none logged');
  const V0 = require('../site/views');
  const pillPage = V0.logFeed({ lines: [stamp(1000) + ' model-change from=grok to=auto persist=durable source=switch', stamp(900) + ' [debug] drop follow reason=x'], stats: { ...ms, full: 1, fast: 2, reasons: [], words: [], model: { model: 'auto', persisted: 'grok' } }, health: null, q: '' });
  ok(pillPage.rows.includes('lv-model') && !pillPage.rows.includes('MODÈLE') && pillPage.rows.includes('lv-debug'), 'model-change rows get a subtle tint (no badge), debug rows dimmed');
  ok(/pill model[^>]*>modèle <b>Auto<\/b>/.test(pillPage.stats) && pillPage.stats.includes('changé il y a') && pillPage.stats.includes('au redémarrage : <b>Grok</b>') && pillPage.stats.includes('OpenRouter ×2'), 'routing card shows the active model, recent change, boot model and auto counts');
  ok(all5.words[0][0] === 'ban' && all5.words[0][1] === 2 && all5.words[1][0] === 'move', 'stats rank match words');
  ok(all5.reasons.some(([r, n]) => r === 'special#12' && n === 2) && all5.reasons.some(([r]) => r === 'not_simple'), 'stats count reasons');
  const recent5 = await sstore.stats({ since: Date.now() - 3_600_000 });
  ok(recent5.full === 3 && recent5.words[0][1] === 1, 'stats honour the period');
  sstore.stop();

  // --- rotation keeps two files, drops the oldest ---
  for (let i = 0; i < 40; i += 1) { store.write(`ligne de rotation numéro ${i} avec du remplissage${'\n'}`); await store.flush(); }
  ok(fs.existsSync(path.join(dir, 'previous.log')), 'file rotates when it reaches maxBytes');
  const sizes = fs.readdirSync(dir).map((f) => fs.statSync(path.join(dir, f)).size);
  ok(sizes.every((s) => s < 400 + 200), 'each file stays near maxBytes');
  const recent = await store.tail({ limit: 3 });
  ok(recent[0].endsWith('numéro 39 avec du remplissage'), 'tail still reads the newest lines after rotation');
  store.write(`dernière avant arrêt${'\n'}`);
  store.stop();
  ok((await store.tail({ limit: 1 }))[0] === 'dernière avant arrêt', 'stop() flushes pending lines');

  // --- tee copies stdout/stderr and still passes output through ---
  const seen = [];
  const fakeStream = { write(chunk) { seen.push(String(chunk)); return true; } };
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-logs-tee-'));
  const teeStore = createLogStore({ dir: tdir, flushMs: 60_000 });
  const untee = teeStdio(teeStore, [fakeStream]);
  fakeStream.write('vu par le tee\n');
  untee();
  fakeStream.write('après restauration\n');
  ok(seen.length === 2, 'tee passes output through');
  const teed = await teeStore.tail({ limit: 5 });
  ok(teed.length === 1 && teed[0] === 'vu par le tee', 'tee copies only while installed');

  // --- /admin/logs: creator only, escaped, filtered ---
  const demo = build(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-admin-site-')));
  const logStore = createLogStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'cs-admin-logs-')), flushMs: 60_000 });
  logStore.write('webhook POST route=full reason=special#12 match=ban status=200\nevent-loop stall 700ms gc_ms=0\n<script>alert(1)</script> error boom\n');
  process.env.ECONOMY_FILE = path.join(demo.dir, 'economy.json'); // le journal des dons s'écrit à côté, pas dans data/
  const creatorId = '100000000000000001';
  const otherId = '100000000000000002';
  const env = { DISCORD_CLIENT_ID: 'x', DISCORD_CLIENT_SECRET: 'y', SITE_BASE_URL: 'https://example.test', SESSION_SECRET: 'z'.repeat(32) };
  let health = {
    gateway: { ready: true, ping: 42, uptimeS: 3700 },
    voice: { running: false, missing: 0, members: 5, total: 260, failed: 0 },
    restarts: { boots1h: 1, boots24h: 3, loop: false, lastProblem: null },
  };
  const site = createSite({
    dataDir: demo.dir, env, viewerAccess: async () => () => true,
    adminIds: [creatorId], readLogs: (query) => logStore.tail(query), readStats: (query) => logStore.stats(query),
    readHealth: () => health,
  });
  const cookieFor = (id) => {
    let value = '';
    site.auth.issue({ appendHeader: (_name, v) => { value = v; } }, { id, name: `Membre ${id}` });
    return value.split(';')[0];
  };
  const server = http.createServer(async (req, res) => {
    if (!(await site.handle(req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p, id) => fetch(base + p, { headers: id ? { cookie: cookieFor(id) } : {}, redirect: 'manual' });
  try {
    ok((await get('/admin/logs')).status === 302, 'logs page needs a session');
    ok((await get('/admin/logs', otherId)).status === 404, 'a normal member gets 404 on /admin/logs');
    ok((await get('/admin', otherId)).status === 404, 'a normal member gets 404 on /admin');
    const adminRes = await get('/admin/logs', creatorId);
    const page = await adminRes.text();
    ok(adminRes.status === 200 && page.includes('<span class="k">match=</span>ban'), 'creator sees the logs');
    ok(!page.includes('<script>alert(1)</script>') && page.includes('&lt;script&gt;'), 'log lines are HTML-escaped');
    ok(page.includes('href="/admin/logs"') || page.includes('href="/admin/logs?'), 'creator has the Logs link in the nav');
    ok(!(await (await get('/', otherId)).text()).includes('/admin/logs'), 'normal members do not see the Logs link');
    const filtered = await (await get('/admin/logs?q=stall&n=100', creatorId)).text();
    ok(filtered.includes('event-loop <mark>stall</mark> 700ms') && !filtered.includes('<span class="k">match=</span>ban'), 'q filters the lines');
    ok(page.includes('class="logs-stats"') && page.includes('<b>1</b> complet') && page.includes('ban ×1'), 'page shows the routing summary');
    ok(page.includes('logs-health"') && page.includes('passerelle <b>ok</b> (42 ms)') && page.includes('cache <b>complet</b>') && page.includes('1 h 1 min'), 'page shows a healthy status line');
    ok(!page.includes('logs-health bad'), 'healthy status is not flagged');
    health = {
      gateway: { ready: false, ping: null, uptimeS: 30 },
      voice: { running: true, missing: 12, members: 5, total: 260, failed: 2 },
      restarts: { boots1h: 5, boots24h: 9, loop: true, lastProblem: { t: Date.parse('2026-12-07T10:00:00Z'), kind: 'watchdog', reason: 'x' } },
    };
    const badPage = await (await get('/admin/logs', creatorId)).text();
    ok(badPage.includes('logs-health bad') && badPage.includes('redémarrages en boucle') && badPage.includes('passerelle <b>coupée</b>') && badPage.includes('<b>12</b> clips à générer') && badPage.includes('dernier incident watchdog'), 'page flags a restart loop, a closed gateway and missing clips');
    ok(!page.includes('http-equiv="refresh"') && page.includes('data-live-toggle') && !page.includes('Auto ⟳'), 'live mode replaces the page refresh');
    const live = await (await get('/admin/logs?t=1h&q=stall', creatorId)).text();
    ok(live.includes('data-feed="/admin/logs/feed?q=stall&amp;n=300&amp;t=1h"'), 'the log box points at the feed with the same filters');
    ok(live.includes('<option value="1h" selected>'), 'period select shows the current choice');
    const feedRes = await get('/admin/logs/feed?q=stall&n=100', creatorId);
    const feed = await feedRes.json();
    ok(feedRes.status === 200 && /json/.test(feedRes.headers.get('content-type')) && feed.rows.includes('event-loop <mark>stall</mark> 700ms') && !feed.rows.includes('special#12'), 'feed returns the filtered lines as JSON');
    ok(!feed.rows.includes('<script>alert(1)') && feed.count.includes('ligne') && feed.stats.includes('complet') && feed.health.includes('passerelle'), 'feed rows are escaped and carry the counters');
    ok((await get('/admin/logs/feed', otherId)).status === 404 && (await get('/admin/logs/feed')).status === 302, 'the feed is creator-only');
    logStore.write('webhook POST route=fast reason=trigger status=200\n');
    const later = await (await get('/admin/logs/feed?q=route=fast', creatorId)).json();
    ok(later.rows.includes('<mark>route=fast</mark>') && later.rows.includes('<span class="k">reason=</span>trigger'), 'a line written after the page was served shows up in the feed');
    const oldOnly = await (await get('/admin/logs?t=1h', creatorId)).text();
    ok(oldOnly.includes('id="logbox"') && oldOnly.includes('<b>0</b> complet') && (await (await get('/admin/logs/feed?t=1h', creatorId)).json()).rows === '', 'a period with no timestamped lines is empty');
    ok(page.includes('<div class="pm">') && page.includes('<div class="pd">') && page.includes('class="lg-more"') && page.includes('data-q="event-loop stall"'), 'cards split essentials from details and chips carry their filter');
    const V = require('../site/views');
    const sample = V.logFeed({ lines: ['2026-12-07T02:37:27.355+01:00 warn: a.b <b>x</b> route=fast', 'sans date error boom'], q: 'a.b|<b>', stats: null, health: null });
    ok(sample.rows.includes('<i class="t" title="2026-12-07 02:37:27">02:37:27</i>') && sample.rows.includes('class="l lv-warn"') && sample.rows.includes('class="l lv-bad"'), 'rows split the time and flag warn/error lines');
    ok(sample.rows.includes('<mark>a.b</mark>') && sample.rows.includes('<mark>&lt;b&gt;</mark>') && !sample.rows.includes('<b>x'), 'filter terms are highlighted and escaped');
    ok(sample.rows.includes('<span class="k">route=</span>fast') && sample.rows.includes('<span class="l lv-bad"><span class="m">'), 'keys are dimmed and lines without a date still render');
    const statsRes = await get('/admin/casino?periode=7j&jeu=mines', creatorId);
    const statsHtml = await statsRes.text();
    ok(statsRes.status === 200 && statsHtml.includes('Stats du casino'), 'creator sees the casino stats');
    const rev = /data-rev="([^"]+)"/.exec(statsHtml)[1];
    const same = `/admin/casino?v=${encodeURIComponent(rev)}`;
    ok((await get(same, creatorId)).status === 204 && (await get(same, otherId)).status === 404, 'an unchanged stats page answers 204, to admins only');
    require('../src/casino_log').addGift({ from: otherId, to: creatorId, amount: 5 });
    ok((await get(same, creatorId)).status === 200, 'a new gift makes the open stats page reload');
    ok((await get('/admin/casino', otherId)).status === 404 && (await get('/admin/casino')).status === 302, 'casino stats are admin-only');
    const redirect = await get('/admin', creatorId);
    ok(redirect.status === 302 && redirect.headers.get('location') === '/admin/logs', '/admin redirects to the logs');
    const bad = await (await get(`/admin/logs?n=999999&q=${'x'.repeat(500)}`, creatorId)).text();
    ok(bad.includes('300 lignes') && bad.includes('id="logbox"') && !/<span class="l[ "]/.test(bad), 'odd n falls back to 300 and q is capped');
  } finally {
    server.close();
  }

  // --- latency per path, slow replies, hourly history ---
  {
    const hdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-hist-'));
    const historyFile = path.join(hdir, 'log_history.json');
    const hs = createLogStore({ dir: hdir, historyFile });
    const lines = [
      'webhook POST route=fast status=200 duration_ms=300 message=111111111111111111',
      'act-http /act tool=x done status=0 message=111111111111111111 reply_latency_ms=4000',
      'webhook POST route=full status=200 duration_ms=900 message=222222222222222222',
      'act-http /act tool=x done status=0 message=222222222222222222 reply_latency_ms=130000',
      'model-switch sent model=deepseek/x trigger=mention status=0 tokens=900/80 cost=0.000400 message=333333333333333333 reply_latency_ms=2000',
      'model-switch sent model=qwen/x agent=1 trigger=mention status=0 tokens=3000/200 cost=0.001200 message=444444444444444444 reply_latency_ms=9000',
      'model-switch sent model=qwen/x agent=1 trigger=mention status=0 tokens=3000/200 cost=0.000800 message=555555555555555555 reply_latency_ms=7000',
    ];
    for (const l of lines) hs.write(l + '\n');
    await hs.flush();
    const st = await hs.stats({});
    ok(st.latency.fast.p50 === 4000 && st.latency.full.p95 === 130000 && st.latency.openrouter.n === 1, 'latency p50/p95 are computed per path through message ids');
    ok(Math.abs(st.cost.openrouter.avg - 0.0004) < 1e-9 && st.cost.agent.n === 2 && Math.abs(st.cost.agent.avg - 0.001) < 1e-9 && Math.abs(st.cost.agent.total - 0.002) < 1e-9, 'real cost is averaged per path from the sent lines');
    ok(st.slow === 1, 'replies of 120 s or more are counted as slow');
    const today = st.history[st.history.length - 1];
    ok(st.history.length === 7 && today.fast === 1 && today.full === 1 && today.slow === 1, 'hourly counters feed the 7-day history');
    hs.stop();
    const saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    ok(Object.keys(saved.hours).length === 1, 'history is saved on stop');
    const again = createLogStore({ dir: hdir, historyFile });
    ok(again.history().at(-1).full === 1, 'history survives a restart');
    again.stop();
  }

  // --- views: trace link, grouping, names, slow row ---
  {
    const V = require('../site/views');
    const id = '123456789012345678';
    const user = '987654321098765432';
    const feed = V.logFeed({
      lines: [
        '2026-12-08T10:00:03Z act-http /act done message=' + id + ' reply_latency_ms=130000 user=' + user,
        '2026-12-08T10:00:02Z same',
        '2026-12-08T10:00:01Z same',
        '2026-12-08T10:00:00Z webhook POST route=full status=200 duration_ms=900 message=' + id,
      ],
      q: '', stats: { full: 0, fast: 0, words: [], reasons: [], slow: 2 }, health: { gateway: { ready: true }, restarts: {} }, names: { [user]: 'Bob' },
    });
    ok(feed.rows.includes('class="lg-id" href="#" data-q="' + id + '"'), 'message ids are links that filter their trace');
    ok(feed.rows.includes('<b class="rep"') && feed.rows.includes('×2'), 'identical consecutive lines are grouped with a count');
    ok(feed.rows.includes('class="nm" title="Bob"'), 'known identifiers show their name on hover');
    ok(feed.rows.includes('class="l lv-warn"') && feed.health.includes('2</b> réponses lentes'), 'slow replies are flagged in the row and in the health card');
    const trace = V.logFeed({ lines: ['2026-12-08T10:00:00Z webhook POST route=full status=200 duration_ms=900 message=' + id, 'x act done message=' + id + ' reply_latency_ms=130000'], q: id, stats: null, health: null }).trace;
    ok(trace.includes('route <b>complète</b>') && trace.includes('webhook <b>0.9 s</b>') && trace.includes('· lente'), 'trace banner summarises route, webhook duration and latency');
  }

  // A site without a log store says so instead of failing.
  const noStore = createSite({ dataDir: demo.dir, env, viewerAccess: async () => () => true, adminIds: [creatorId] });
  const cookie = (() => { let v = ''; noStore.auth.issue({ appendHeader: (_n, x) => { v = x; } }, { id: creatorId, name: 'C' }); return v.split(';')[0]; })();
  const server2 = http.createServer(async (req, res) => { if (!(await noStore.handle(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve));
  try {
    const t = await (await fetch(`http://127.0.0.1:${server2.address().port}/admin/logs`, { headers: { cookie } })).text();
    ok(t.includes('pas conservés'), 'no log store: clear message');
  } finally {
    server2.close();
  }

  console.log(`\n${pass} passed`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
