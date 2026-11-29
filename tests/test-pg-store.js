'use strict';
// Offline tests for the Postgres data layer. Uses PGlite (no network).
// Fixtures are synthetic ids and lorem text — not production data.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log(`PASS ${msg}`); }
  else { fail++; console.log(`FAIL ${msg}`); }
}

async function main() {
  let PGlite;
  try {
    ({ PGlite } = require('@electric-sql/pglite'));
  } catch {
    console.error('SKIP test-pg-store: @electric-sql/pglite is not installed');
    process.exit(0);
  }

  const store = require('../src/pg_store');
  const migrate = require('../scripts/migrate-fly-json-to-pg.js');
  const dataIo = require('../src/data_io');

  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-fix-'));
  process.env.DATA_DIR = fixture;
  const users = path.join(fixture, 'users');
  const memory = path.join(fixture, 'memory');
  fs.mkdirSync(users);
  fs.mkdirSync(memory);

  const U1 = '111111111111111111';
  const U2 = '222222222222222222';
  const logs1 = [
    { m: '1001', t: 100, ch: 'c1', cn: 'blabla', n: 'A', c: 'hello one' },
    { m: '1002', t: 200, ch: 'c1', cn: 'blabla', n: 'A', c: 'hello two', r: '9', ru: U2 },
  ];
  const logs2 = [
    { m: '2001', t: 150, ch: 'c2', cn: 'sport', n: 'B', c: 'yo', b: true },
  ];
  fs.writeFileSync(path.join(users, `${U1}.log.jsonl`), logs1.map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(path.join(users, `${U2}.log.jsonl`), logs2.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const notes1 = { userId: U1, notes: [{ id: 1, text: 'likes racing', at: '2026-01-01T00:00:00.000Z' }], updatedAt: '2026-01-01T00:00:00.000Z' };
  fs.writeFileSync(path.join(users, `${U1}.notes.json`), JSON.stringify(notes1, null, 2));
  fs.writeFileSync(path.join(users, '_throwback.json'), JSON.stringify({ [U1]: 123 }));
  fs.writeFileSync(path.join(memory, `${U1}.json`), JSON.stringify({ userId: U1, memoryText: 'facts about A', updatedAt: '2026-01-02T00:00:00.000Z' }));
  fs.writeFileSync(path.join(fixture, 'skills.json'), JSON.stringify({
    skills: [{ id: 's1', trigger: 'bonjour', rule: 'répondre poliment', createdByUserId: U1, usageCount: 2, createdAt: '2026-01-01T00:00:00.000Z', deletedAt: null }],
  }));
  fs.writeFileSync(path.join(fixture, 'interactions.json'), JSON.stringify({ users: { [U1]: { at: 1 } } }));
  fs.writeFileSync(path.join(fixture, 'lifetime.json'), JSON.stringify({ startedAt: 1, triggers: { mention: 3 }, images: 1, videos: 0, stats: 0, messagesRead: 4, seedIds: ['1001'], recentIds: ['1002'] }));
  fs.writeFileSync(path.join(fixture, 'pending_plans.json'), JSON.stringify({ plans: [{ plan_id: 'abcd1234', status: 'approved', requester_id: U1 }] }));

  const db = new PGlite();
  await store.init({ pglite: db, force: true });
  ok(store.isEnabled(), 'store enabled on PGlite');

  const scan = migrate.scanDir(fixture);
  const files = migrate.fileCounts(scan);
  ok(files.user_log_files === 2, `scan log files (${files.user_log_files})`);
  ok(files.user_messages === 3, `scan messages (${files.user_messages})`);
  ok(files.user_notes_docs === 1, 'scan notes docs');
  ok(files.user_memory === 1, 'scan memory');
  ok(files.kv_keys.includes('skills.json') && files.kv_keys.includes('users/_throwback.json'), 'scan kv keys');

  await migrate.importScan(scan);
  const c1 = await store.counts();
  const gaps1 = migrate.compare(files, c1);
  ok(gaps1.length === 0, `first import matches (${JSON.stringify(gaps1)})`);
  ok(c1.sample_user_ids.includes(U1) && c1.sample_user_ids.includes(U2), 'sample user ids present');

  // Idempotent re-import
  await migrate.importScan(scan);
  const c2 = await store.counts();
  ok(c2.user_messages === 3 && c2.user_log_users === 2, 're-import keeps counts');

  // data_io reads
  ok(JSON.stringify(dataIo.readLog(path.join(users, `${U1}.log.jsonl`)).map((e) => e.m)) === JSON.stringify(['1001', '1002']), 'data_io readLog preserves ids');
  const skills = dataIo.readJson(path.join(fixture, 'skills.json'), { skills: [] });
  ok(skills.skills.length === 1 && skills.skills[0].id === 's1', 'data_io readJson skills');
  const mem = dataIo.readJson(path.join(memory, `${U1}.json`), null);
  ok(mem && mem.memoryText === 'facts about A', 'data_io readJson memory');

  // write through store and re-read
  dataIo.writeJsonAtomic(path.join(fixture, 'skills.json'), { skills: [...skills.skills, { id: 's2', trigger: 'x', rule: 'y' }] });
  await store.flush();
  ok(dataIo.readJson(path.join(fixture, 'skills.json')).skills.length === 2, 'data_io writeJson skills');

  dataIo.writeLog(path.join(users, `${U1}.log.jsonl`), [...logs1, { m: '1003', t: 300, ch: 'c1', cn: 'blabla', n: 'A', c: 'three' }]);
  await store.flush();
  ok(dataIo.readLog(path.join(users, `${U1}.log.jsonl`)).length === 3, 'data_io writeLog append-replace');

  // Inspect persisted rows: the in-memory cache still contains the original input.
  const bulk = Array.from({ length: 502 }, (_, i) => ({ m: String(i), t: i, c: 'original' }));
  const last = { message_id: 501, t: '601', ch: 7, c: 'updated' };
  store.setLog(U1, [...bulk, null, {}, last, { m: '0', c: 'first updated' }]);
  await store.flush();
  const persisted = await db.query('SELECT * FROM user_messages WHERE user_id = $1 ORDER BY ts, message_id', [U1]);
  ok(persisted.rows.length === bulk.length, 'large replacement skips missing ids and drops old rows');
  const first = persisted.rows[0];
  const final = persisted.rows.at(-1);
  ok(first.message_id === '0' && Number(first.ts) === 0 && first.channel_id === null && first.raw.c === 'first updated', 'duplicate across batches takes its final value');
  assert.deepStrictEqual(final.raw, last);
  ok(final.message_id === '501' && Number(final.ts) === 601 && final.channel_id === '7', 'legacy id and repeated key within a batch retain their last values');
  store.setLog(U1, []);
  await store.flush();
  ok((await store.counts()).user_messages === 1, 'empty replacement clears only the specified user');

  // forget-style delete
  dataIo.unlink(path.join(users, `${U2}.log.jsonl`));
  dataIo.unlink(path.join(memory, `${U1}.json`));
  await store.flush();
  ok(!dataIo.exists(path.join(users, `${U2}.log.jsonl`)), 'deleted user log gone');
  ok(!dataIo.exists(path.join(memory, `${U1}.json`)), 'deleted memory gone');
  const names = dataIo.readdir(users);
  ok(names.includes(`${U1}.log.jsonl`) && !names.includes(`${U2}.log.jsonl`), 'readdir users after delete');

  // classify
  ok(store.classify('/app/data/users/1.log.jsonl').type === 'log', 'classify log');
  ok(store.classify('/app/data/tts-cache/x.mp3').type === 'fs', 'classify cache stays fs');
  ok(store.redact(new Error('postgres://u:secret@host/db')).includes('***'), 'redact url in errors');
  ok(!store.redact(new Error('postgres://u:secret@host/db')).includes('secret'), 'redact strips password');

  await store.close();
  fs.rmSync(fixture, { recursive: true, force: true });
}

main().then(() => {
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}).catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
