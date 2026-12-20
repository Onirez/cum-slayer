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
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(raw); } catch (e) {
    // Corrupted: keep the file aside, so the next write does not overwrite it with the fallback.
    const aside = `${file}.corrompu-${Date.now()}`;
    try { fs.renameSync(file, aside); } catch { /* keep going with the fallback */ }
    console.error(`data_io: JSON illisible (${e.message}), mis de côté: ${path.basename(aside)}`);
    return fallback;
  }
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

module.exports = {
  readJson,
  writeJsonAtomic,
  exists,
  unlink,
  readLog,
  writeLog,
  readdir,
};
