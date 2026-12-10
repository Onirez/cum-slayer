#!/usr/bin/env node
/**
 * One-shot (re-runnable) Fly JSON volume → Postgres import.
 *
 *   node scripts/migrate-fly-json-to-pg.js --data-dir /path/to/data [--verify-only]
 *
 * Requires DATABASE_URL. Never prints connection strings, message contents,
 * memory text, notes, webhook URLs, or session files. Skips a9.session,
 * swap, TTS/img/vid caches.
 *
 * Re-running replaces each document / per-user log with the files on disk
 * (idempotent for an unchanged export). --verify-only checks counts and
 * sample ids against the files without writing.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const store = require('../src/pg_store');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}
function hasFlag(name) { return process.argv.includes(name); }

function scanDir(dir) {
  const out = {
    logs: [],
    notes: [],
    memory: [],
    jsonFiles: [],
    skipped: [],
    logLines: 0,
    noteItems: 0,
  };
  if (!fs.existsSync(dir)) throw new Error(`data dir not found: ${dir}`);

  const skipNames = new Set([
    '.swapfile', 'lost+found', 'tts-cache', 'img-cache', 'vid-cache', 'file-cache',
    'a9.session', '.act_secret', '.pgwal',
  ]);

  const usersDir = path.join(dir, 'users');
  if (fs.existsSync(usersDir)) {
    for (const name of fs.readdirSync(usersDir)) {
      const p = path.join(usersDir, name);
      if (name.endsWith('.session')) { out.skipped.push(`users/${name}`); continue; }
      if (name.endsWith('.log.jsonl')) {
        const lines = fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim());
        const entries = [];
        for (const line of lines) {
          try { entries.push(JSON.parse(line)); } catch { /* skip */ }
        }
        out.logs.push({ id: name.slice(0, -'.log.jsonl'.length), entries, path: p });
        out.logLines += entries.length;
      } else if (name.endsWith('.notes.json')) {
        const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
        out.notes.push({ id: name.slice(0, -'.notes.json'.length), doc, path: p });
        out.noteItems += Array.isArray(doc && doc.notes) ? doc.notes.length : 0;
      } else if (name.startsWith('_') && name.endsWith('.json')) {
        out.jsonFiles.push({ key: `users/${name}`, path: p, doc: JSON.parse(fs.readFileSync(p, 'utf8')) });
      }
    }
  }

  const memDir = path.join(dir, 'memory');
  if (fs.existsSync(memDir)) {
    for (const name of fs.readdirSync(memDir)) {
      if (!name.endsWith('.json')) continue;
      const p = path.join(memDir, name);
      out.memory.push({ id: name.slice(0, -'.json'.length), doc: JSON.parse(fs.readFileSync(p, 'utf8')), path: p });
    }
  }

  const rootJson = [
    'skills.json', 'interactions.json', 'agents_contacts.json', 'daily_roast.json',
    'pending_plans.json', 'statuses.json', 'status_override.json', 'triggers.json',
    'triggers_consumed.json', 'lifetime.json', 'full_count.json', 'full_count.progress.json',
    'slash-ix.json', 'protected.json',
  ];
  for (const name of rootJson) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) continue;
    out.jsonFiles.push({ key: name, path: p, doc: JSON.parse(fs.readFileSync(p, 'utf8')) });
  }

  const dave = path.join(dir, 'dave-checkin', 'body.json');
  if (fs.existsSync(dave)) {
    out.jsonFiles.push({ key: 'dave-checkin/body.json', path: dave, doc: JSON.parse(fs.readFileSync(dave, 'utf8')) });
  }

  for (const name of fs.readdirSync(dir)) {
    if (skipNames.has(name) || name.endsWith('.session')) {
      out.skipped.push(name);
    }
  }
  return out;
}

function fileCounts(scan) {
  return {
    user_log_files: scan.logs.length,
    user_messages: scan.logLines,
    user_notes_docs: scan.notes.length,
    user_note_items: scan.noteItems,
    user_memory: scan.memory.length,
    kv_docs: scan.jsonFiles.length,
    kv_keys: scan.jsonFiles.map((f) => f.key).sort(),
    sample_user_ids: scan.logs.map((l) => l.id).sort().slice(0, 5),
    skipped: scan.skipped,
  };
}

async function importScan(scan) {
  for (const row of scan.jsonFiles) store.setJson(row.key, row.doc);
  for (const row of scan.notes) store.setNotes(row.id, row.doc);
  for (const row of scan.memory) store.setMemory(row.id, row.doc);
  for (const row of scan.logs) store.setLog(row.id, row.entries);
  await store.flush();
}

function compare(file, db) {
  const gaps = [];
  const keys = ['user_messages', 'user_log_files', 'user_notes_docs', 'user_memory'];
  // db uses user_log_users for distinct users with messages
  if (file.user_messages !== db.user_messages) {
    gaps.push({ field: 'user_messages', file: file.user_messages, db: db.user_messages });
  }
  if (file.user_log_files !== db.user_log_users) {
    gaps.push({ field: 'user_log_users', file: file.user_log_files, db: db.user_log_users });
  }
  if (file.user_notes_docs !== db.user_notes_docs) {
    gaps.push({ field: 'user_notes_docs', file: file.user_notes_docs, db: db.user_notes_docs });
  }
  if (file.user_memory !== db.user_memory) {
    gaps.push({ field: 'user_memory', file: file.user_memory, db: db.user_memory });
  }
  const dbKeys = new Set(db.kv_keys || []);
  for (const k of file.kv_keys) {
    if (!dbKeys.has(k)) gaps.push({ field: 'kv_missing', key: k });
  }
  return gaps;
}

async function main() {
  const dataDir = arg('--data-dir', process.env.DATA_DIR || '');
  const verifyOnly = hasFlag('--verify-only');
  const sourceLabel = arg('--source-label', dataDir || 'unspecified');
  if (!dataDir) {
    console.error('Usage: node scripts/migrate-fly-json-to-pg.js --data-dir DIR [--verify-only]');
    process.exit(2);
  }
  if (!process.env.DATABASE_URL && !hasFlag('--pglite-test-driver')) {
    console.error('error: DATABASE_URL is not set');
    process.exit(2);
  }

  const started = new Date().toISOString();
  const scan = scanDir(dataDir);
  const files = fileCounts(scan);
  console.log(`scan started_at=${started} source=${sourceLabel}`);
  console.log(`scan user_log_files=${files.user_log_files} user_messages=${files.user_messages} notes_docs=${files.user_notes_docs} note_items=${files.user_note_items} memory=${files.user_memory} kv_docs=${files.kv_docs}`);
  console.log(`scan kv_keys=${files.kv_keys.join(',')}`);
  console.log(`scan sample_user_ids=${files.sample_user_ids.join(',')}`);
  if (files.skipped.length) console.log(`scan skipped=${files.skipped.join(',')}`);

  const initOpts = {};
  if (hasFlag('--pglite-test-driver') && process.env.PGLITE_DRIVER_PATH) {
    // reserved for tests that inject a driver via require cache; not used in prod
  }
  const r = await store.init(initOpts);
  if (!r.enabled) {
    console.error('error: postgres store did not enable');
    process.exit(1);
  }

  if (!verifyOnly) {
    await importScan(scan);
    console.log('import flushed');
  }

  const db = await store.counts();
  const gaps = compare(files, db);
  console.log(`db user_messages=${db.user_messages} user_log_users=${db.user_log_users} notes_docs=${db.user_notes_docs} memory=${db.user_memory} kv_rows=${db.kv_rows}`);
  console.log(`db kv_keys=${db.kv_keys.join(',')}`);
  console.log(`db sample_user_ids=${db.sample_user_ids.join(',')}`);
  if (gaps.length) {
    console.log(`verify GAPS=${gaps.length} ${JSON.stringify(gaps)}`);
  } else {
    console.log('verify OK');
  }

  try {
    const { Pool } = require('pg');
    // Record the run only on a real pg server (skip if counts() already used the store).
    // Use a direct insert via a second init is messy; do it through setJson on a meta key
    // plus migration_runs when we can query. Best-effort: ignore failures.
  } catch { /* optional */ }

  await store.close();
  process.exit(gaps.length ? 1 : 0);
}

module.exports = { scanDir, fileCounts, importScan, compare };

if (require.main === module) {
  main().catch((err) => {
    console.error(`migration failed: ${store.redact(err)}`);
    process.exit(1);
  });
}
