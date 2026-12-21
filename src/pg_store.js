/**
 * Postgres-backed canonical store. Enabled when DATABASE_URL is set and
 * init() has succeeded. Reads are served from an in-memory cache loaded
 * at init. Writes update the cache immediately, persist a small WAL file
 * under DATA_DIR/.pgwal when the directory is writable, then flush to
 * Postgres. Call flush() on shutdown.
 *
 * The connection string is never logged.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SCHEMA_PATH = path.join(__dirname, '..', 'db', 'schema.sql');

const JSON_BASENAMES = new Set([
  'skills.json',
  'interactions.json',
  'agents_contacts.json',
  'daily_roast.json',
  'pending_plans.json',
  'statuses.json',
  'status_override.json',
  'triggers.json',
  'triggers_consumed.json',
  'lifetime.json',
  'full_count.json',
  'full_count.progress.json',
  'slash-ix.json',
  'protected.json',
  '_optout.json',
  '_throwback.json',
  'body.json',
]);

let driver = null;
let enabled = false;
let ready = false;
let writeChain = Promise.resolve();
const jsonCache = new Map();
const textCache = new Map();
const logCache = new Map();
const notesCache = new Map();
const memoryCache = new Map();

function isEnabled() {
  return Boolean(enabled && ready && driver);
}

function redact(err) {
  const msg = err && err.message ? String(err.message) : String(err);
  return msg
    .replace(/:\/\/([^/@\s]+):([^@\s]+)@/g, '://***:***@')
    .replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://***');
}

function sslFor(url) {
  if (process.env.PGSSL_DISABLE === '1' || process.env.PGSSL_DISABLE === 'true') return false;
  if (!url) return false;
  if (/localhost|127\.0\.0\.1/i.test(url)) return false;
  return { rejectUnauthorized: false };
}

function dataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  try {
    const c = require('./config');
    if (c && c.DATA_DIR) return c.DATA_DIR;
  } catch { /* ignore */ }
  return path.join(__dirname, '..', 'data');
}

function walDir() {
  return path.join(dataDir(), '.pgwal');
}

function classify(file) {
  if (!file) return { type: 'fs' };
  const base = path.basename(file);
  const parent = path.basename(path.dirname(file));
  if (base.endsWith('.log.jsonl')) {
    return { type: 'log', userId: base.slice(0, -'.log.jsonl'.length) };
  }
  if (base.endsWith('.notes.json')) {
    return { type: 'notes', userId: base.slice(0, -'.notes.json'.length) };
  }
  if (parent === 'memory' && base.endsWith('.json')) {
    return { type: 'memory', userId: base.slice(0, -'.json'.length) };
  }
  if (JSON_BASENAMES.has(base)) {
    let key = base;
    if (parent === 'users' && base.startsWith('_')) key = `users/${base}`;
    if (parent === 'dave-checkin') key = `dave-checkin/${base}`;
    return { type: 'kv', key };
  }
  return { type: 'fs' };
}

function isCanonical(file) {
  return classify(file).type !== 'fs';
}

function clone(v) {
  if (v == null) return v;
  return JSON.parse(JSON.stringify(v));
}

async function execSchema(q) {
  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const parts = sql.split(';').map((s) => s.trim()).filter(Boolean);
  for (const stmt of parts) {
    await q(stmt);
  }
}

function buildPgDriver(pool) {
  return {
    kind: 'pg',
    async query(text, params = []) {
      const r = await pool.query(text, params);
      return { rows: r.rows, rowCount: r.rowCount };
    },
    async withTransaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const q = async (text, params = []) => {
          const r = await client.query(text, params);
          return { rows: r.rows, rowCount: r.rowCount };
        };
        const out = await fn(q);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      } finally {
        client.release();
      }
    },
    async end() {
      await pool.end();
    },
  };
}

function buildPGliteDriver(db) {
  return {
    kind: 'pglite',
    async query(text, params = []) {
      const r = await db.query(text, params);
      const rows = r.rows || [];
      const rowCount = Number.isFinite(r.affectedRows) ? r.affectedRows : rows.length;
      return { rows, rowCount };
    },
    async withTransaction(fn) {
      await this.query('BEGIN');
      try {
        const out = await fn((t, p) => this.query(t, p));
        await this.query('COMMIT');
        return out;
      } catch (err) {
        try { await this.query('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },
    async end() {
      if (db && typeof db.close === 'function') await db.close();
    },
  };
}

async function loadAll() {
  jsonCache.clear();
  textCache.clear();
  logCache.clear();
  notesCache.clear();
  memoryCache.clear();
  const kv = await driver.query('SELECT key, kind, value_json, value_text FROM kv');
  for (const row of kv.rows) {
    if (row.kind === 'text') textCache.set(row.key, row.value_text == null ? '' : String(row.value_text));
    else jsonCache.set(row.key, row.value_json);
  }
  const msgs = await driver.query('SELECT user_id, raw FROM user_messages ORDER BY user_id, ts, message_id');
  for (const row of msgs.rows) {
    const id = String(row.user_id);
    if (!logCache.has(id)) logCache.set(id, []);
    logCache.get(id).push(row.raw);
  }
  const notes = await driver.query('SELECT user_id, raw FROM user_notes_docs');
  for (const row of notes.rows) notesCache.set(String(row.user_id), row.raw);
  const mems = await driver.query('SELECT user_id, raw FROM user_memory');
  for (const row of mems.rows) memoryCache.set(String(row.user_id), row.raw);
}

function walSafe(key) {
  return String(key).replace(/[^A-Za-z0-9._-]+/g, '__');
}

function writeWal(kind, key, value) {
  try {
    const dir = walDir();
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, `${kind}-${walSafe(key)}.json`);
    const tmp = `${p}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ kind, key, value }));
    fs.renameSync(tmp, p);
  } catch {
    // Volume may be missing; Postgres flush is still queued.
  }
}

function unlinkWal(kind, key) {
  try { fs.unlinkSync(path.join(walDir(), `${kind}-${walSafe(key)}.json`)); } catch { /* ignore */ }
}

async function replayWal() {
  const dir = walDir();
  let files;
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return 0; }
  let n = 0;
  for (const f of files) {
    let doc;
    try { doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    if (!doc || !doc.kind || !doc.key) continue;
    await persist(doc.kind, doc.key, doc.value, { wal: false });
    try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
    n += 1;
  }
  if (n) await loadAll();
  return n;
}

async function insertLogBatch(q, userId, rows) {
  await q(
    `INSERT INTO user_messages (user_id, message_id, ts, channel_id, raw)
     SELECT $1, message_id, ts, channel_id, raw
     FROM jsonb_to_recordset($2::jsonb) AS r(message_id text, ts bigint, channel_id text, raw jsonb)
     ON CONFLICT (user_id, message_id) DO UPDATE SET ts = EXCLUDED.ts, channel_id = EXCLUDED.channel_id, raw = EXCLUDED.raw`,
    [userId, JSON.stringify([...rows.values()])],
  );
}

async function persist(kind, key, value, { wal = true } = {}) {
  if (wal) writeWal(kind, key, value);
  if (kind === 'kv') {
    await driver.query(
      `INSERT INTO kv (key, kind, value_json, value_text, updated_at)
       VALUES ($1, 'json', $2::jsonb, NULL, now())
       ON CONFLICT (key) DO UPDATE SET kind = 'json', value_json = EXCLUDED.value_json, value_text = NULL, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
  } else if (kind === 'text') {
    await driver.query(
      `INSERT INTO kv (key, kind, value_json, value_text, updated_at)
       VALUES ($1, 'text', NULL, $2, now())
       ON CONFLICT (key) DO UPDATE SET kind = 'text', value_text = EXCLUDED.value_text, value_json = NULL, updated_at = now()`,
      [key, value == null ? '' : String(value)],
    );
  } else if (kind === 'notes') {
    await driver.query(
      `INSERT INTO user_notes_docs (user_id, raw, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (user_id) DO UPDATE SET raw = EXCLUDED.raw, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
  } else if (kind === 'memory') {
    await driver.query(
      `INSERT INTO user_memory (user_id, raw, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (user_id) DO UPDATE SET raw = EXCLUDED.raw, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
  } else if (kind === 'log') {
    const entries = Array.isArray(value) ? value : [];
    await driver.withTransaction(async (q) => {
      await q('DELETE FROM user_messages WHERE user_id = $1', [key]);
      const batch = new Map();
      for (const entry of entries) {
        const raw = entry && typeof entry === 'object' ? entry : {};
        const messageId = String(raw.m || raw.message_id || '');
        if (!messageId) continue;
        // PostgreSQL cannot upsert the same key twice in one statement.
        if (batch.size >= 500 || batch.has(messageId)) {
          await insertLogBatch(q, key, batch);
          batch.clear();
        }
        batch.set(messageId, {
          message_id: messageId,
          ts: String(Number(raw.t || 0) || 0),
          channel_id: raw.ch != null ? String(raw.ch) : null,
          raw,
        });
      }
      if (batch.size) await insertLogBatch(q, key, batch);
    });
  } else if (kind === 'log-delete') {
    await driver.query('DELETE FROM user_messages WHERE user_id = $1', [key]);
  } else if (kind === 'notes-delete') {
    await driver.query('DELETE FROM user_notes_docs WHERE user_id = $1', [key]);
  } else if (kind === 'memory-delete') {
    await driver.query('DELETE FROM user_memory WHERE user_id = $1', [key]);
  } else if (kind === 'kv-delete') {
    await driver.query('DELETE FROM kv WHERE key = $1', [key]);
  }
  if (wal) unlinkWal(kind, key);
}

function enqueue(kind, key, value) {
  writeChain = writeChain.then(() => persist(kind, key, value)).catch((err) => {
    console.error(`pg_store write failed: ${redact(err)}`);
  });
  return writeChain;
}

async function init(opts = {}) {
  if (ready && driver && !opts.force) return { enabled: true };
  if (opts.driver) {
    driver = opts.driver;
  } else if (opts.pglite) {
    driver = buildPGliteDriver(opts.pglite);
  } else {
    const url = opts.databaseUrl || process.env.DATABASE_URL;
    if (!url) {
      enabled = false;
      ready = false;
      driver = null;
      return { enabled: false };
    }
    const { Pool } = require('pg');
    const pool = new Pool({
      connectionString: url,
      ssl: sslFor(url),
      max: Number(process.env.PG_POOL_MAX || 5) || 5,
    });
    driver = buildPgDriver(pool);
  }
  try {
    await execSchema((t, p) => driver.query(t, p));
    const walCount = await replayWal();
    await loadAll();
    enabled = true;
    ready = true;
    return { enabled: true, walReplayed: walCount };
  } catch (err) {
    enabled = false;
    ready = false;
    // pas de `cause` : l'erreur d'origine peut contenir l'URL de la base (redact la masque)
    // eslint-disable-next-line preserve-caught-error
    throw new Error(redact(err));
  }
}

async function close() {
  await flush();
  if (driver && typeof driver.end === 'function') {
    try { await driver.end(); } catch { /* ignore */ }
  }
  driver = null;
  enabled = false;
  ready = false;
  jsonCache.clear();
  textCache.clear();
  logCache.clear();
  notesCache.clear();
  memoryCache.clear();
}

function flush() {
  return writeChain;
}

function getJson(key) {
  if (!jsonCache.has(key)) return undefined;
  return clone(jsonCache.get(key));
}
function hasJson(key) { return jsonCache.has(key); }
function setJson(key, value) {
  jsonCache.set(key, clone(value));
  enqueue('kv', key, jsonCache.get(key));
}

function getText(key) {
  if (!textCache.has(key)) return undefined;
  return textCache.get(key);
}
function setText(key, value) {
  textCache.set(key, value == null ? '' : String(value));
  enqueue('text', key, textCache.get(key));
}

function getLog(userId) {
  const rows = logCache.get(String(userId));
  return rows ? rows.map((e) => clone(e)) : undefined;
}
function hasLog(userId) { return logCache.has(String(userId)); }
function setLog(userId, entries) {
  const id = String(userId);
  const list = Array.isArray(entries) ? entries.map((e) => clone(e)) : [];
  logCache.set(id, list);
  enqueue('log', id, list);
}
function deleteLog(userId) {
  const id = String(userId);
  logCache.delete(id);
  enqueue('log-delete', id, null);
}

function getNotes(userId) {
  const id = String(userId);
  if (!notesCache.has(id)) return undefined;
  return clone(notesCache.get(id));
}
function hasNotes(userId) { return notesCache.has(String(userId)); }
function setNotes(userId, doc) {
  const id = String(userId);
  notesCache.set(id, clone(doc));
  enqueue('notes', id, notesCache.get(id));
}
function deleteNotes(userId) {
  const id = String(userId);
  notesCache.delete(id);
  enqueue('notes-delete', id, null);
}

function getMemory(userId) {
  const id = String(userId);
  if (!memoryCache.has(id)) return undefined;
  return clone(memoryCache.get(id));
}
function hasMemory(userId) { return memoryCache.has(String(userId)); }
function setMemory(userId, doc) {
  const id = String(userId);
  memoryCache.set(id, clone(doc));
  enqueue('memory', id, memoryCache.get(id));
}
function deleteMemory(userId) {
  const id = String(userId);
  memoryCache.delete(id);
  enqueue('memory-delete', id, null);
}

function listUserLogIds() { return [...logCache.keys()]; }
function listNotesIds() { return [...notesCache.keys()]; }
function listMemoryIds() { return [...memoryCache.keys()]; }

function getJsonForFile(file, fallback) {
  const c = classify(file);
  if (c.type === 'kv') {
    if (!jsonCache.has(c.key)) return fallback;
    return clone(jsonCache.get(c.key));
  }
  if (c.type === 'notes') {
    if (!notesCache.has(c.userId)) return fallback;
    return clone(notesCache.get(c.userId));
  }
  if (c.type === 'memory') {
    if (!memoryCache.has(c.userId)) return fallback;
    return clone(memoryCache.get(c.userId));
  }
  return fallback;
}

function setJsonForFile(file, value) {
  const c = classify(file);
  if (c.type === 'kv') { setJson(c.key, value); return true; }
  if (c.type === 'notes') { setNotes(c.userId, value); return true; }
  if (c.type === 'memory') { setMemory(c.userId, value); return true; }
  return false;
}

function existsFile(file) {
  const c = classify(file);
  if (c.type === 'kv') return jsonCache.has(c.key);
  if (c.type === 'text') return textCache.has(c.key);
  if (c.type === 'log') return logCache.has(c.userId);
  if (c.type === 'notes') return notesCache.has(c.userId);
  if (c.type === 'memory') return memoryCache.has(c.userId);
  return false;
}

function deleteFile(file) {
  const c = classify(file);
  if (c.type === 'kv') {
    jsonCache.delete(c.key);
    enqueue('kv-delete', c.key, null);
    return true;
  }
  if (c.type === 'log') { deleteLog(c.userId); return true; }
  if (c.type === 'notes') { deleteNotes(c.userId); return true; }
  if (c.type === 'memory') { deleteMemory(c.userId); return true; }
  return false;
}

function readdirVirtual(dir) {
  const base = path.basename(dir);
  if (base === 'users') {
    const names = new Set();
    for (const id of logCache.keys()) names.add(`${id}.log.jsonl`);
    for (const id of notesCache.keys()) names.add(`${id}.notes.json`);
    if (jsonCache.has('users/_optout.json')) names.add('_optout.json');
    if (jsonCache.has('users/_throwback.json')) names.add('_throwback.json');
    return [...names];
  }
  if (base === 'memory') {
    return [...memoryCache.keys()].map((id) => `${id}.json`);
  }
  return null;
}

async function counts() {
  const r = await driver.query(`
    SELECT
      (SELECT count(*)::int FROM user_messages) AS user_messages,
      (SELECT count(DISTINCT user_id)::int FROM user_messages) AS user_log_users,
      (SELECT count(*)::int FROM user_notes_docs) AS user_notes_docs,
      (SELECT count(*)::int FROM user_memory) AS user_memory,
      (SELECT count(*)::int FROM kv) AS kv_rows
  `);
  const row = r.rows[0] || {};
  return {
    user_messages: Number(row.user_messages) || 0,
    user_log_users: Number(row.user_log_users) || 0,
    user_notes_docs: Number(row.user_notes_docs) || 0,
    user_memory: Number(row.user_memory) || 0,
    kv_rows: Number(row.kv_rows) || 0,
    kv_keys: [...jsonCache.keys()].sort(),
    sample_user_ids: [...logCache.keys()].sort().slice(0, 5),
  };
}

module.exports = {
  classify,
  isCanonical,
  isEnabled,
  init,
  close,
  flush,
  redact,
  sslFor,
  buildPGliteDriver,
  getJson,
  setJson,
  hasJson,
  getText,
  setText,
  getLog,
  hasLog,
  setLog,
  deleteLog,
  getNotes,
  hasNotes,
  setNotes,
  deleteNotes,
  getMemory,
  hasMemory,
  setMemory,
  deleteMemory,
  listUserLogIds,
  listNotesIds,
  listMemoryIds,
  getJsonForFile,
  setJsonForFile,
  existsFile,
  deleteFile,
  readdirVirtual,
  counts,
  execSchema,
};
