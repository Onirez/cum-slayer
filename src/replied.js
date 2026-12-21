'use strict';

/**
 * One text reply per Discord source message.
 * act.js (a separate process per call) claims a source message id before it
 * posts; a second claim for the same id is refused for REPLIED_TTL_MS.
 * State lives in data/replied.json (volume, outside users/ and memory/).
 * The claim is written before the Discord POST so in-flight replies count;
 * release() frees it when the POST failed so a retry stays possible.
 */

const fs = require('fs');
const path = require('path');
const config = require('./config');

const TTL_MS = Number(process.env.REPLIED_TTL_MS || 6 * 60 * 60 * 1000);
const MAX_ENTRIES = 2000;

function fileFor(file) {
  return file || process.env.REPLIED_FILE || path.join(config.DATA_DIR, 'replied.json');
}

function withLock(file, fn) {
  const lock = `${file}.lock`;
  const start = Date.now();
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10_000) { fs.unlinkSync(lock); continue; } } catch { /* raced */ }
      if (Date.now() - start > 5_000) throw new Error('replied lock timeout', { cause: e });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch { /* ignore */ } }
}

function load(file, now) {
  let data = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
  } catch { /* missing or corrupt: start empty */ }
  for (const [id, rec] of Object.entries(data)) {
    if (!rec || typeof rec.at !== 'number' || now - rec.at > TTL_MS) delete data[id];
  }
  return data;
}

function save(file, data) {
  const ids = Object.keys(data);
  if (ids.length > MAX_ENTRIES) {
    ids.sort((a, b) => data[a].at - data[b].at).slice(0, ids.length - MAX_ENTRIES).forEach((id) => delete data[id]);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

/** Claim the single text reply for a source message. { ok:true } or { ok:false, at }. */
function claimReply(messageId, { now = Date.now(), file } = {}) {
  const id = String(messageId || '');
  if (!id) return { ok: true };
  const f = fileFor(file);
  return withLock(f, () => {
    const data = load(f, now);
    if (data[id]) return { ok: false, at: data[id].at };
    data[id] = { at: now };
    save(f, data);
    return { ok: true };
  });
}

/** Free a claim after a failed POST. */
function releaseReply(messageId, { file } = {}) {
  const id = String(messageId || '');
  if (!id) return;
  const f = fileFor(file);
  withLock(f, () => {
    const data = load(f, Date.now());
    if (data[id]) { delete data[id]; save(f, data); }
  });
}

/** True when a text reply was already claimed/posted for this source message. */
function hasReplied(messageId, { now = Date.now(), file } = {}) {
  const f = fileFor(file);
  return Boolean(load(f, now)[String(messageId || '')]);
}

/**
 * In-memory guard for the bridge: one webhook POST per source message id,
 * so a replayed gateway event can never reach a routine twice.
 */
class WebhookOnce {
  constructor({ ttlMs = 10 * 60 * 1000, max = 500 } = {}) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.seen = new Map();
  }
  claim(messageId, now = Date.now()) {
    const id = String(messageId || '');
    if (!id) return true;
    for (const [k, t] of this.seen) {
      if (now - t > this.ttlMs || this.seen.size > this.max) this.seen.delete(k); else break;
    }
    if (this.seen.has(id)) return false;
    this.seen.set(id, now);
    return true;
  }
  release(messageId) { this.seen.delete(String(messageId || '')); }
}

module.exports = { claimReply, releaseReply, hasReplied, WebhookOnce, TTL_MS };
