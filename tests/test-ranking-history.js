'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { MessageType } = require('discord.js');
const { createHistoryRanking, discordHistoryApi } = require('../site/history-ranking');
const { createSite } = require('../site/server');
const { listArchived } = require('../src/full_count');

const GUILD = '100000000000000001';
const PUBLIC = '100000000000000002';
const ARCHIVE = '100000000000000003';
const RESTRICTED = '100000000000000004';
const ALICE = '100000000000000005';
const BOB = '100000000000000006';
const DAY = 86_400_000;
const epoch = 1_420_070_400_000;
let now = Date.UTC(2026, 11, 1, 13);
let sequence = 0n;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'site-ranking-'));
const file = path.join(tmp, 'ranking.sqlite');
process.env.USERMEM_DIR = path.join(tmp, 'users');
const messages = new Map([[PUBLIC, []], [ARCHIVE, []], [RESTRICTED, []]]);

function post(channel, author, at, n = 1, type = MessageType.Default) {
  for (let i = 0; i < n; i++) {
    messages.get(channel).push({
      id: ((BigInt(at - epoch) << 22n) + sequence++).toString(),
      timestamp: new Date(at).toISOString(),
      author: { id: author, username: author === ALICE ? 'Alice' : 'Bob', bot: author === BOB },
      content: 'TEST_MESSAGE_TEXT_NEVER_STORED',
      type,
    });
  }
}

post(PUBLIC, ALICE, now - DAY, 405);
post(PUBLIC, ALICE, now - 7 * DAY);
post(PUBLIC, ALICE, now - 30 * DAY);
post(PUBLIC, ALICE, now - 30 * DAY - 1);
post(ARCHIVE, BOB, now - 90 * DAY, 3);
post(ARCHIVE, ALICE, now - DAY, 1, MessageType.ThreadStarterMessage);
post(RESTRICTED, BOB, now - DAY, 4);

let interrupt = true;
let interruptRefresh = false;
let interruptDiscovery = false;
let archivedScans = 0;
const ok = (data) => ({ ok: true, status: 200, data });
async function api(resource) {
  const url = new URL(resource, 'https://discord.test');
  if (url.pathname === '/guilds/' + GUILD + '/channels') {
    if (interruptDiscovery) throw new Error('test discovery interruption');
    return ok([{ id: PUBLIC, type: 0, name: 'public' }, { id: RESTRICTED, type: 0, name: 'restreint' }]);
  }
  if (url.pathname === '/guilds/' + GUILD + '/threads/active') return ok({ threads: [] });
  if (url.pathname.endsWith('/threads/archived/public') && url.pathname.includes(PUBLIC)) {
    return ok({ threads: [{
      id: ARCHIVE, name: 'archives publiques', type: 11, parent_id: PUBLIC,
      thread_metadata: { archived: true, archive_timestamp: '2026-09-10T00:00:00.000Z' },
    }], has_more: false });
  }
  if (url.pathname.includes('/archived/')) return ok({ threads: [], has_more: false });
  const channel = /^\/channels\/(\d+)\/messages$/.exec(url.pathname)?.[1];
  assert.ok(messages.has(channel), 'requested an expected channel');
  if (channel === RESTRICTED && interruptRefresh) throw new Error('test refresh interruption');
  if (channel === ARCHIVE) archivedScans++;
  const before = url.searchParams.get('before');
  if (channel === PUBLIC && before && interrupt) throw new Error('test interruption');
  return ok(messages.get(channel)
    .filter((msg) => !before || BigInt(msg.id) < BigInt(before))
    .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1)
    .slice(0, 100));
}

const canRead = (id, meta) => id === PUBLIC || (meta?.parentId === PUBLIC && meta.type === 11);
const noOptout = new Set();
const open = () => createHistoryRanking({ file, guildId: GUILD, api, now: () => now });
const counts = (ranking, period) => ranking.leaderboard(period, canRead, noOptout).rows.map(({ id, count }) => [id, count]);
const assertUnpublished = (ranking, reason) => {
  for (const period of ['7j', '30j', 'tout']) assert.equal(ranking.leaderboard(period, canRead, noOptout), null, reason);
};

(async () => {
  let index = open();
  assert.equal(index.leaderboard('tout', canRead, noOptout), null);
  await assert.rejects(index.refresh(), /test interruption/);
  assert.equal(index.leaderboard('tout', canRead, noOptout), null, 'unfinished first scan is not presented as complete');
  index.close();

  interrupt = false;
  post(PUBLIC, ALICE, now - 100);
  index = open();
  const first = index.refresh();
  assert.equal(first, index.refresh(), 'only one scan at a time');
  await first;
  assert.deepEqual(counts(index, '7j'), [[ALICE, 407]]);
  assert.deepEqual(counts(index, '30j'), [[ALICE, 408]]);
  assert.deepEqual(counts(index, 'tout'), [[ALICE, 409], [BOB, 3]], 'a restart also catches messages above the pending head');
  assert.equal(index.leaderboard('tout', canRead, noOptout).rows[1].top_channel, '#archives publiques');
  const bot = index.leaderboard('tout', () => true, noOptout).rows.find((a) => a.id === BOB);
  assert.equal(bot.count, 7);
  assert.ok(bot.bot);
  assert.ok(!index.leaderboard('tout', canRead, new Set([ALICE])).rows.some((a) => a.id === ALICE));

  const previousSnapshot = now;
  now += 11 * DAY;
  post(PUBLIC, ALICE, now - 100, 103);
  interruptDiscovery = true;
  await assert.rejects(index.refresh(), /test discovery interruption/);
  assert.deepEqual(counts(index, 'tout'), [[ALICE, 409], [BOB, 3]], 'a failure before indexing preserves the complete view');
  interruptDiscovery = false;

  interruptRefresh = true;
  await assert.rejects(index.refresh(), /test refresh interruption/);
  assertUnpublished(index, 'a completed channel is not published as a completed refresh');
  index.close();
  index = open();
  assertUnpublished(index, 'reopening SQLite preserves the unpublished state');
  index.close();

  // Simulate an interrupted refresh under the old code, which kept the
  // previous date even after changing the totals of completed channels.
  const legacyDb = new DatabaseSync(file);
  legacyDb.exec('PRAGMA user_version = 0');
  legacyDb.prepare('INSERT OR REPLACE INTO sync VALUES (1, ?)').run(previousSnapshot);
  legacyDb.close();
  index = open();
  assertUnpublished(index, 'the legacy date alone does not establish a complete view');

  let scheduledGuild;
  const site = createSite({
    dataDir: tmp,
    env: { DISCORD_CLIENT_ID: 'test', DISCORD_CLIENT_SECRET: 'test', SITE_BASE_URL: 'http://localhost', SITE_GUILD_ID: GUILD, SESSION_SECRET: 'test'.repeat(8) },
    viewerAccess: async () => canRead,
    historyForGuild: (guildId) => { scheduledGuild = guildId; return index; },
  });
  assert.equal(scheduledGuild, GUILD);
  let cookie;
  site.auth.issue({ appendHeader: (_key, value) => { cookie = value.split(';')[0]; } }, { id: ALICE, name: 'Alice' });
  const server = http.createServer((req, res) => site.handle(req, res).catch(() => { res.writeHead(500); res.end(); }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const fallback = await fetch(base + '/classement?periode=tout', { headers: { cookie } }).then((res) => res.text());
    assert.match(fallback, /Historique Discord en cours de synchronisation/);
    assert.doesNotMatch(fallback, /Relevé du/);

    interruptRefresh = false;
    await index.refresh();
    await index.refresh();
    assert.deepEqual(counts(index, '7j'), [[ALICE, 103]]);
    assert.deepEqual(counts(index, '30j'), [[ALICE, 510]]);
    assert.deepEqual(counts(index, 'tout'), [[ALICE, 512], [BOB, 3]], 'resuming reuses prior counts without duplicates');
    assert.equal(archivedScans, 1, 'unchanged archived threads do not need another fetch');
    assert.equal(index.leaderboard('tout', canRead, noOptout).updatedAt, now);

    const monthly = await fetch(base + '/classement?periode=30j', { headers: { cookie } }).then((res) => res.text());
    assert.match(monthly, /Historique Discord/);
    const list = (html) => html.match(/<tbody>[\s\S]*?<\/tbody>/)?.[0];
    assert.match(list(monthly), /Alice.*[\s\S]*>510<\/b>/);
    assert.doesNotMatch(list(monthly), /Bob|restreint/);
    const allTime = await fetch(base + '/classement?periode=tout', { headers: { cookie } }).then((res) => res.text());
    assert.match(list(allTime), /Bob/);
    assert.match(list(allTime), />512<\/b>/);
    assert.doesNotMatch(list(allTime), new RegExp('/membres/' + BOB), 'historical users without a memory do not have a dead profile link');
  } finally {
    server.close();
    index.close();
  }
  assert.ok(!fs.readFileSync(file).includes('TEST_MESSAGE_TEXT_NEVER_STORED'));

  const calls = [];
  const adapter = discordHistoryApi({
    get: async (route, options) => {
      calls.push([route, options.query.get('before')]);
      return [];
    },
  });
  assert.ok((await adapter('/channels/' + PUBLIC + '/messages?before=123')).ok);
  assert.deepEqual(calls, [['/channels/' + PUBLIC + '/messages', '123']]);
  const archivedCalls = [];
  const listed = await listArchived(async (resource) => {
    archivedCalls.push(resource);
    if (archivedCalls.length === 2) return ok({ threads: [], has_more: false });
    return ok({
      threads: [{ id: ARCHIVE, thread_metadata: { archive_timestamp: '2026-09-10T00:00:00.000Z' } }],
      has_more: true,
    });
  }, PUBLIC, 'joined-private');
  assert.equal(listed.threads.length, 1);
  assert.ok(archivedCalls[1].endsWith('before=' + ARCHIVE), 'joined private archives paginate by snowflake');

  // Synchro légère : un salon sans nouveau message n'est pas relu, la liste des fils archivés attend une heure.
  const reads = new Map();
  let archivedLists = 0;
  const lastOf = (ch) => messages.get(ch).reduce((m, msg) => (!m || BigInt(msg.id) > BigInt(m) ? msg.id : m), null);
  async function lightApi(resource) {
    const url = new URL(resource, 'https://discord.test');
    if (url.pathname === '/guilds/' + GUILD + '/channels') return ok([{ id: PUBLIC, type: 0, name: 'public', last_message_id: lastOf(PUBLIC) }]);
    if (url.pathname.includes('/archived/')) archivedLists++;
    if (url.pathname.endsWith('/threads/archived/public')) {
      return ok({ threads: [{
        id: ARCHIVE, name: 'archives publiques', type: 11, parent_id: PUBLIC, last_message_id: lastOf(ARCHIVE),
        thread_metadata: { archived: true, archive_timestamp: '2026-09-10T00:00:00.000Z' },
      }], has_more: false });
    }
    const channel = /^\/channels\/(\d+)\/messages$/.exec(url.pathname)?.[1];
    if (channel) reads.set(channel, (reads.get(channel) || 0) + 1);
    return api(resource);
  }
  const light = createHistoryRanking({ file: path.join(tmp, 'ranking-light.sqlite'), guildId: GUILD, api: lightApi, now: () => now });
  const total = (id) => light.leaderboard('tout', canRead, noOptout).rows.find((r) => r.id === id)?.count;
  await light.refresh();
  const lists = archivedLists;
  const publicReads = reads.get(PUBLIC);
  const aliceTotal = total(ALICE);
  assert.ok(lists > 0 && publicReads > 0 && reads.get(ARCHIVE) === 1 && total(BOB) === 3, 'first sync reads everything');
  now += 10 * 60_000;
  await light.refresh();
  assert.equal(archivedLists, lists, 'within the hour, archived threads are not listed again');
  assert.equal(reads.get(PUBLIC), publicReads, 'a channel without new messages is not read again');
  assert.ok(total(BOB) === 3 && total(ALICE) === aliceTotal, 'archived threads stay in the leaderboard');
  assert.equal(light.leaderboard('tout', canRead, noOptout).updatedAt, now, 'the light sync is published');
  post(PUBLIC, ALICE, now - 100);
  now += 10 * 60_000;
  await light.refresh();
  assert.ok(reads.get(PUBLIC) === publicReads + 1 && total(ALICE) === aliceTotal + 1, 'a new message gets the channel read again');
  now += 60 * 60_000;
  await light.refresh();
  assert.ok(archivedLists > lists && reads.get(ARCHIVE) === 1 && total(BOB) === 3, 'after an hour, archived threads are listed again (without re-reading them)');
  light.close();
  console.log('test-ranking-history: ok');
})().catch((error) => { console.error(error); process.exitCode = 1; });
