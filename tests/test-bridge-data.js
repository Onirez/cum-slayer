'use strict';
// Offline tests for the bridge.js helpers that touch data files on every message:
// recordTrigger, readMemoryFile and collectRecentUserIds. bridge.js connects to Discord
// when it is loaded, so the three functions are cut out of its source and run in a vm
// with stubbed globals (no `fs` on purpose: they must go through dataIo, like scope.js).
// No Discord, no network. Fixtures are synthetic ids.

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-data-'));
process.env.DATA_DIR = path.join(tmp, 'data');
delete process.env.DISCORD_BOT_TOKEN;
delete process.env.DATABASE_URL;

const root = path.join(__dirname, '..', 'src');
const dataIo = require(path.join(root, 'data_io.js'));
const store = require(path.join(root, 'pg_store.js'));
const scope = require(path.join(root, 'scope.js'));
const config = require(path.join(root, 'config.js'));

let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const bridgeSrc = fs.readFileSync(path.join(root, 'bridge.js'), 'utf8');
// Text from `start` to the closing brace (column 0) of the function declared at `fn`.
function cut(start, fn) {
  const i = bridgeSrc.indexOf(start);
  const f = bridgeSrc.indexOf(fn, i);
  const end = bridgeSrc.indexOf('\n}\n', f);
  if (i < 0 || f < 0 || end < 0) throw new Error(`bridge.js: cannot find ${fn}`);
  return bridgeSrc.slice(i, end + 3);
}
const CODE = [
  cut('function truncate(', 'function truncate('),
  cut('function readMemoryFile(', 'function readMemoryFile('),
  cut('let triggerList', 'function recordTrigger('),
  cut('let recentUserIdsCache', 'function collectRecentUserIds('),
].join('\n');

function load(dirs, io = dataIo) {
  const state = { logs: [], bumps: 0, interactions: [], now: 1_000_000 };
  const sandbox = {
    path, JSON, Object, Array, Number, String, dataIo: io,
    Date: { now: () => state.now },
    TRIGGERS_FILE: dirs.triggersFile, DATA_DIR: dirs.dataDir, MEMORY_DIR: dirs.memoryDir,
    log: (m) => state.logs.push(String(m)),
    lifetime: { bumpTrigger: () => { state.bumps += 1; } },
    scope: { recordInteraction: (id, kind) => state.interactions.push([id, kind]) },
  };
  vm.createContext(sandbox);
  vm.runInContext(CODE, sandbox);
  return { fn: sandbox, state };
}

let cases = 0;
function dirs() {
  const dataDir = path.join(tmp, `case${cases++}`); // not created: the code creates what it needs
  return { dataDir, triggersFile: path.join(dataDir, 'triggers.json'), memoryDir: path.join(dataDir, 'memory') };
}
const realDirs = () => ({ dataDir: config.DATA_DIR, triggersFile: config.TRIGGERS_FILE, memoryDir: config.MEMORY_DIR });

const KINDS = ['mention', 'name', 'reply_to_bot', 'keyword', 'dm', 'follow', 'rafale'];
const msg = (i) => ({ id: `m${i}`, channelId: `c${i % 5}`, guildId: i % 9 === 0 ? null : 'g1', author: { id: `u${i % 7}` } });
function record(h, from, to) {
  for (let i = from; i <= to; i++) {
    h.state.now = 2_000_000 + i;
    h.fn.recordTrigger(msg(i), KINDS[i % KINDS.length], i % 11 === 0 ? { started_at: 5_000 + i } : undefined);
  }
}
const readTriggers = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).triggers;
const NONE = (id) => ({ userId: id, memoryText: null, updatedAt: null });

async function main() {
  // ---- recordTrigger ----
  {
    const d = dirs(); const h = load(d);
    h.state.now = 1234;
    h.fn.recordTrigger({ id: 'm1', channelId: 'c1', guildId: null, author: { id: 'u1' } }, 'dm');
    ok(fs.readFileSync(d.triggersFile, 'utf8') === '{"triggers":[{"message_id":"m1","channel_id":"c1","guild_id":null,"author_id":"u1","trigger":"dm","at":1234}]}',
      'recordTrigger creates the data dir and writes compact JSON');
    h.fn.recordTrigger({ id: 'm2', channelId: 'c2', guildId: 'g1', author: { id: 'u2' } }, 'rafale', { started_at: 77 });
    const t = readTriggers(d.triggersFile);
    ok(t.length === 2 && t[1].rafale_started_at === 77 && t[1].guild_id === 'g1' && t[0].rafale_started_at === undefined,
      'rafale_started_at is only set for rafale triggers, the guild id is kept');
  }
  {
    const d = dirs(); const h = load(d);
    record(h, 1, 305);
    const t = readTriggers(d.triggersFile);
    ok(t.length === 300 && t[0].message_id === 'm6' && t[299].message_id === 'm305', 'recordTrigger keeps the last 300 triggers, in order');
    ok(h.state.bumps === 305 && h.state.interactions.length === 305 && same(h.state.interactions[0], ['u1', 'trigger:name']),
      'every trigger bumps the lifetime counter and records the interaction');
    ok(h.state.logs.length === 0, 'no warning while recording');
  }
  {
    const d = dirs();
    record(load(d), 1, 5);
    record(load(d), 6, 10); // second vm = restarted bridge
    ok(readTriggers(d.triggersFile).length === 10, 'a restarted bridge reloads the saved triggers and appends to them');
  }
  {
    const d = dirs(); fs.mkdirSync(d.dataDir, { recursive: true });
    fs.writeFileSync(d.triggersFile, '{"triggers": [ not json');
    const h = load(d); record(h, 1, 3);
    ok(readTriggers(d.triggersFile).length === 3 && h.state.logs.length === 0, 'an unreadable triggers file is replaced, not fatal');
  }
  {
    let reads = 0;
    const counting = { ...dataIo, readJson: (...a) => { reads += 1; return dataIo.readJson(...a); } };
    const h = load(dirs(), counting); record(h, 1, 50);
    ok(reads === 1, `recordTrigger reads the triggers file once, not on every trigger (${reads} read)`);
  }
  {
    const h = load(realDirs()); record(h, 1, 12);
    const rec = scope.triggerRecord('m12');
    ok(rec && rec.author_id === 'u5' && rec.channel_id === 'c2' && rec.trigger === KINDS[12 % KINDS.length],
      'scope.triggerRecord finds a trigger written by recordTrigger');
  }

  // ---- readMemoryFile ----
  {
    const d = dirs(); const h = load(d);
    fs.mkdirSync(d.memoryDir, { recursive: true });
    const put = (name, content) => fs.writeFileSync(path.join(d.memoryDir, `${name}.json`), content);
    put('plain', JSON.stringify({ memoryText: 'Aime le foot', updatedAt: 123 }));
    put('long', JSON.stringify({ memoryText: 'x'.repeat(5000), updatedAt: 9 }));
    put('empty', '{}');
    put('blank', JSON.stringify({ memoryText: '', updatedAt: 5 }));
    put('array', '[]');
    put('broken', '{"memoryText": ');
    put('nul', 'null');
    ok(same(h.fn.readMemoryFile('missing'), NONE('missing')), 'readMemoryFile: no memory file gives empty values');
    ok(same(h.fn.readMemoryFile('plain'), { userId: 'plain', memoryText: 'Aime le foot', updatedAt: 123 }), 'readMemoryFile reads the text and the date');
    ok(h.fn.readMemoryFile('long').memoryText.length === 2000, 'readMemoryFile truncates the text to 2000 characters');
    ok(same(h.fn.readMemoryFile('empty'), NONE('empty')) && same(h.fn.readMemoryFile('array'), NONE('array'))
      && same(h.fn.readMemoryFile('blank'), { userId: 'blank', memoryText: null, updatedAt: 5 }), 'valid JSON without text gives an empty text');
    ok(h.state.logs.length === 0, 'no warning for a missing or valid memory file');
    for (const bad of ['broken', 'nul']) {
      h.state.logs.length = 0;
      const r = h.fn.readMemoryFile(bad);
      ok(same(r, NONE(bad)) && h.state.logs.length === 1 && h.state.logs[0].startsWith(`warn: failed to read memory for user ${bad}:`),
        `an unreadable memory file (${bad}) gives empty values and one warning`);
    }
  }

  // ---- collectRecentUserIds ----
  {
    const put = (content) => {
      const d = dirs(); fs.mkdirSync(d.dataDir, { recursive: true });
      if (content !== null) fs.writeFileSync(path.join(d.dataDir, 'interactions.json'), content);
      return d;
    };
    const ids = (content) => JSON.parse(JSON.stringify(load(put(content)).fn.collectRecentUserIds()));
    ok(same(ids(JSON.stringify({ users: { a: { last: 300 }, b: { last: 100 }, c: { ts: 200 }, d: 50, e: { at: 400 } } })), ['e', 'a', 'c', 'b', 'd']),
      'collectRecentUserIds sorts by latest activity (last, ts, at or a plain timestamp)');
    ok(same(ids(JSON.stringify({ x: 5, y: 9 })), ['y', 'x']), 'collectRecentUserIds also reads the flat { id: timestamp } format');
    ok(same(ids(JSON.stringify({ users: {} })), []) && same(ids('{"users": '), []) && same(ids(null), []),
      'an empty, unreadable or missing interactions file gives an empty list');

    const d = put(JSON.stringify({ users: { a: { last: 1 } } }));
    const h = load(d);
    h.state.now = 10_000;
    h.fn.collectRecentUserIds();
    fs.writeFileSync(path.join(d.dataDir, 'interactions.json'), JSON.stringify({ users: { a: { last: 1 }, z: { last: 999 } } }));
    h.state.now = 14_999;
    ok(same(h.fn.collectRecentUserIds(), ['a']), 'collectRecentUserIds keeps its answer for 5 seconds');
    h.state.now = 15_000;
    ok(same(h.fn.collectRecentUserIds(), ['z', 'a']), 'collectRecentUserIds reads the file again after 5 seconds');
    h.fn.collectRecentUserIds().push('x');
    ok(same(h.fn.collectRecentUserIds(), ['z', 'a']), 'the returned list is a copy: the cache cannot be changed from outside');
  }

  // ---- Postgres (PGlite, in memory) ----
  let PGlite = null;
  try { ({ PGlite } = require('@electric-sql/pglite')); } catch { /* optional dev dependency */ }
  if (!PGlite) {
    console.log('SKIP Postgres checks: @electric-sql/pglite is not installed');
  } else {
    await store.init({ pglite: new PGlite(), force: true });
    ok(store.isEnabled(), 'store enabled on PGlite');
    const real = realDirs();
    fs.rmSync(real.triggersFile, { force: true });
    const h = load(real); record(h, 201, 203);
    ok(Boolean(scope.triggerRecord('m203')), 'with Postgres, recordTrigger and scope.js use the same store');
    ok(!fs.existsSync(real.triggersFile), 'with Postgres, recordTrigger does not also write the file');
    store.setJsonForFile(path.join(real.memoryDir, 'pg1.json'), { memoryText: 'from pg', updatedAt: 7 });
    ok(same(h.fn.readMemoryFile('pg1'), { userId: 'pg1', memoryText: 'from pg', updatedAt: 7 }), 'with Postgres, readMemoryFile reads the stored memory');
    ok(same(h.fn.readMemoryFile('nobody'), NONE('nobody')), 'with Postgres, a missing memory gives empty values');
    store.setJsonForFile(path.join(real.dataDir, 'interactions.json'), { users: { p: { last: 2 }, q: { last: 9 } } });
    ok(same(h.fn.collectRecentUserIds(), ['q', 'p']), 'with Postgres, collectRecentUserIds reads the stored interactions');
    ok(h.state.logs.length === 0, 'no warning with Postgres');
    await store.flush();
    await store.close();
  }

  fs.rmSync(tmp, { recursive: true, force: true });
}

main().then(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}).catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
