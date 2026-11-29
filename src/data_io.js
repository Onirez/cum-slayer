/**
 * File I/O for canonical bot data. When the Postgres store is enabled
 * (DATABASE_URL set and init() succeeded), reads and writes go there.
 * Otherwise the existing on-disk JSON / JSONL files are used (Fly volume).
 * Non-canonical paths (TTS cache, swap, session files) always use the filesystem.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const store = require('./pg_store');

function readJson(file, fallback) {
  if (store.isEnabled() && store.isCanonical(file)) {
    return store.getJsonForFile(file, fallback);
  }
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, value, { space = 1 } = {}) {
  if (store.isEnabled() && store.setJsonForFile(file, value)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const body = JSON.stringify(value, null, space);
  const suffix = space === 2 && !body.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(tmp, body + suffix);
  fs.renameSync(tmp, file);
}

function exists(file) {
  if (store.isEnabled() && store.isCanonical(file)) return store.existsFile(file);
  try { return fs.existsSync(file); } catch { return false; }
}

function unlink(file) {
  if (store.isEnabled() && store.isCanonical(file)) {
    store.deleteFile(file);
    return;
  }
  try { fs.unlinkSync(file); } catch { /* absent */ }
}

function readLog(file) {
  if (store.isEnabled()) {
    const c = store.classify(file);
    if (c.type === 'log') {
      const rows = store.getLog(c.userId);
      return rows || [];
    }
  }
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip broken line */ }
  }
  return out;
}

function writeLog(file, entries) {
  if (store.isEnabled()) {
    const c = store.classify(file);
    if (c.type === 'log') {
      store.setLog(c.userId, entries);
      return;
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const body = (entries || []).map((e) => JSON.stringify(e)).join('\n');
  fs.writeFileSync(tmp, body ? `${body}\n` : '');
  fs.renameSync(tmp, file);
}

function readdir(dir) {
  if (store.isEnabled()) {
    const names = store.readdirVirtual(dir);
    if (names) return names;
  }
  return fs.readdirSync(dir);
}

function writeText(file, text, opts) {
  // Canonical text docs are not used; heartbeat stays on the volume.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (opts) fs.writeFileSync(file, text, opts);
  else fs.writeFileSync(file, text);
}

module.exports = {
  readJson,
  writeJsonAtomic,
  exists,
  unlink,
  readLog,
  writeLog,
  readdir,
  writeText,
};
