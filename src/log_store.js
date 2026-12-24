'use strict';

/**
 * Keeps the bridge's stdout/stderr lines on the volume so the admin page can
 * read them (Fly only keeps ~100 lines). Two files, current + previous, each
 * capped at maxBytes, so the disk use stays under 2 x maxBytes.
 * Secrets are masked before anything is written.
 */

const fs = require('fs');
const path = require('path');

const SECRET_PATTERNS = [
  [/https?:\/\/[^\s"']*\/api\/(?:v\d+\/)?webhooks\/[^\s"']+/gi, '[webhook]'],
  [/[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,}/g, '[token]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [masqué]'],
  [/\broy_[\w-]{16,}/g, '[clé ROY]'],
  [/\b((?:api[_-]?)?key|token|secret|password|passwd|authorization)(["']?\s*[=:]\s*["']?)[^\s"',;&]+/gi, '$1$2[masqué]'],
];

function redactLine(line) {
  let out = String(line);
  for (const [re, to] of SECRET_PATTERNS) out = out.replace(re, to);
  return out;
}

// Epoch ms of a log line starting with an ISO timestamp, else NaN.
function lineTime(line) {
  return Date.parse(String(line).slice(0, 29));
}

// A reply slower than this counts as "slow" (stats, history and the admin page).
const SLOW_REPLY_MS = 120_000;
const HISTORY_KEEP_MS = 14 * 24 * 3_600_000;
const ERROR_RE = /\b(error|fail|failed|refused|exception)\b(?!=0\b)/i;

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function parisDay(ms) {
  return new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
}

function createLogStore({ dir, maxBytes = 2 * 1024 * 1024, flushMs = 1000, maxLine = 2000, historyFile = null, historyFlushMs = 60_000 } = {}) {
  const current = path.join(dir, 'current.log');
  const previous = path.join(dir, 'previous.log');
  let pending = [];
  let partial = '';
  let size = null;
  let flushing = null;
  let timer = null;

  // Hourly counters kept on disk for 14 days (the log files only cover a few hours).
  let hours = {};
  let historyDirty = false;
  let historySavedAt = 0;
  if (historyFile) {
    try { hours = JSON.parse(fs.readFileSync(historyFile, 'utf8')).hours || {}; } catch { hours = {}; }
  }
  function bump(kind) {
    const key = new Date().toISOString().slice(0, 13);
    const bucket = hours[key] || (hours[key] = {});
    bucket[kind] = (bucket[kind] || 0) + 1;
    historyDirty = true;
  }
  function track(line) {
    const route = /webhook POST route=(fast|full)/.exec(line);
    if (route) bump(route[1]);
    const auto = /model-switch auto route=(openrouter|grok|agent)/.exec(line);
    if (auto) bump(auto[1]);
    const lat = /reply_latency_ms=(\d+)/.exec(line);
    if (lat && Number(lat[1]) >= SLOW_REPLY_MS) bump('slow');
    if (ERROR_RE.test(line)) bump('errors');
  }
  function saveHistory() {
    if (!historyFile || !historyDirty) return;
    const cutoff = Date.now() - HISTORY_KEEP_MS;
    for (const key of Object.keys(hours)) if (Date.parse(`${key}:00:00Z`) < cutoff) delete hours[key];
    historyDirty = false;
    const text = JSON.stringify({ hours });
    try {
      fs.mkdirSync(path.dirname(historyFile), { recursive: true });
      fs.writeFileSync(`${historyFile}.tmp`, text);
      fs.renameSync(`${historyFile}.tmp`, historyFile);
    } catch { /* logging must never break the bridge */ }
    historySavedAt = Date.now();
  }
  // Last 7 Paris days, oldest first (today included, even when empty).
  function history({ days = 7 } = {}) {
    const byDay = new Map();
    for (let i = days - 1; i >= 0; i -= 1) byDay.set(parisDay(Date.now() - i * 86_400_000), { fast: 0, full: 0, openrouter: 0, grok: 0, slow: 0, errors: 0 });
    for (const [key, bucket] of Object.entries(hours)) {
      const day = byDay.get(parisDay(Date.parse(`${key}:30:00Z`)));
      if (!day) continue;
      for (const [k, n] of Object.entries(bucket)) if (k in day) day[k] += n;
    }
    return [...byDay].map(([day, v]) => ({ day, ...v }));
  }

  function push(line) {
    const clean = redactLine(line).slice(0, maxLine);
    if (clean) { pending.push(clean); if (historyFile) track(clean); }
  }

  // Takes raw stream chunks and cuts them into lines.
  function write(chunk) {
    partial += String(chunk);
    const parts = partial.split(/\r?\n/);
    partial = parts.pop();
    if (partial.length > maxLine * 4) { push(partial); partial = ''; }
    for (const part of parts) push(part);
  }

  async function flush() {
    if (flushing) return flushing;
    if (!pending.length) return undefined;
    const text = `${pending.join('\n')}\n`;
    pending = [];
    flushing = (async () => {
      try {
        await fs.promises.mkdir(dir, { recursive: true });
        if (size === null) {
          try { size = (await fs.promises.stat(current)).size; } catch { size = 0; }
        }
        if (size >= maxBytes) {
          await fs.promises.rename(current, previous).catch(() => {});
          size = 0;
        }
        await fs.promises.appendFile(current, text);
        size += Buffer.byteLength(text);
      } catch { /* logging must never break the bridge */ }
      flushing = null;
    })();
    return flushing;
  }

  // Last shutdown flush: synchronous because the process is about to exit.
  function flushSync() {
    if (!pending.length) return;
    const text = `${pending.join('\n')}\n`;
    pending = [];
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(current, text);
    } catch { /* ignore */ }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { flush(); if (historyDirty && Date.now() - historySavedAt >= historyFlushMs) saveHistory(); }, flushMs);
    timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    flushSync();
    saveHistory();
  }

  // Lines are newest-last in each file; files are read newest first.
  async function* linesNewestFirst() {
    await flush();
    for (const file of [current, previous]) {
      let text;
      try { text = await fs.promises.readFile(file, 'utf8'); } catch { continue; }
      const lines = text.split('\n');
      for (let i = lines.length - 1; i >= 0; i -= 1) if (lines[i]) yield lines[i];
    }
  }

  // Newest first. `q` is case-insensitive; "a|b" keeps lines holding a or b.
  // `since` (epoch ms) drops older lines, and lines without a timestamp.
  async function tail({ limit = 300, q = '', since = 0 } = {}) {
    const terms = String(q || '').toLowerCase().split('|').map((t) => t.trim()).filter(Boolean);
    const out = [];
    for await (const line of linesNewestFirst()) {
      if (out.length >= limit) break;
      if (since && !(lineTime(line) >= since)) continue;
      if (terms.length) {
        const low = line.toLowerCase();
        if (!terms.some((t) => low.includes(t))) continue;
      }
      out.push(line);
    }
    return out;
  }

  // Routing summary from the `webhook POST` lines: counts by route, reason and match word.
  async function stats({ since = 0 } = {}) {
    const out = { full: 0, fast: 0, reasons: new Map(), words: new Map(), auto: { openrouter: 0, grok: 0, agent: 0 }, lastChange: null, slow: 0 };
    const messages = new Map(); // message id -> { path, lat }
    const entry = (id) => messages.get(id) || messages.set(id, { path: null, lat: null, cost: null }).get(id);
    const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
    for await (const line of linesNewestFirst()) {
      if (since && !(lineTime(line) >= since)) continue;
      if (line.includes('model-change ')) {
        const c = /model-change from=(\S+) to=(\S+) persist=(\S+)/.exec(line);
        if (c && !out.lastChange) out.lastChange = { from: c[1], to: c[2], persist: c[3], t: lineTime(line) };
        continue;
      }
      const auto = /model-switch auto route=(openrouter|grok|agent)/.exec(line);
      if (auto) { out.auto[auto[1]] += 1; continue; }
      if (line.includes('model-switch sent')) {
        const cost = /\bcost=(\d+(?:\.\d+)?)/.exec(line);
        const cid = /\bmessage=(\d+)/.exec(line);
        if (cost && cid) { const e = entry(cid[1]); e.cost = Number(cost[1]); e.costPath = line.includes(' agent=1') ? 'agent' : 'openrouter'; }
      }
      const lat = /reply_latency_ms=(\d+)/.exec(line);
      if (lat) {
        const ms = Number(lat[1]);
        if (ms >= SLOW_REPLY_MS) out.slow += 1;
        const id = /\bmessage=(\d+)/.exec(line);
        if (id) {
          const e = entry(id[1]);
          if (line.includes('model-switch sent')) { e.path = line.includes(' agent=1') ? 'agent' : 'openrouter'; e.lat = ms; } else if (e.lat === null) e.lat = ms;
          continue;
        }
      }
      if (!line.includes('webhook POST route=')) continue;
      const wid = /\bmessage=(\d+)/.exec(line);
      const wroute = /route=(fast|full)/.exec(line);
      if (wid && wroute) { const e = entry(wid[1]); if (e.path === null) e.path = wroute[1]; }
      const route = /route=(fast|full)/.exec(line);
      if (!route) continue;
      out[route[1]] += 1;
      const reason = /reason=(\S+)/.exec(line);
      const word = /match=(\S+)/.exec(line);
      if (reason) bump(out.reasons, reason[1]);
      if (word) bump(out.words, word[1]);
    }
    const top = (map) => [...map].sort((a, b) => b[1] - a[1]).slice(0, 8);
    const byPath = { fast: [], full: [], openrouter: [], agent: [] };
    for (const e of messages.values()) if (e.path && e.lat !== null) byPath[e.path].push(e.lat);
    const costs = { agent: [], openrouter: [] };
    for (const e of messages.values()) if (e.cost !== null) costs[e.costPath].push(e.cost);
    const cost = {};
    for (const [name, list] of Object.entries(costs)) {
      if (!list.length) continue;
      const total = list.reduce((a, b) => a + b, 0);
      cost[name] = { n: list.length, total, avg: total / list.length };
    }
    const latency = {};
    for (const [name, list] of Object.entries(byPath)) {
      if (!list.length) continue;
      const sorted = list.sort((a, b) => a - b);
      latency[name] = { n: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95) };
    }
    return { full: out.full, fast: out.fast, reasons: top(out.reasons), words: top(out.words), auto: out.auto, lastChange: out.lastChange, slow: out.slow, latency, cost, history: historyFile ? history() : null };
  }

  return { write, flush, flushSync, start, stop, tail, stats, history };
}

// Copies everything written to stdout/stderr into the store; output still goes through.
function teeStdio(store, streams = [process.stdout, process.stderr]) {
  const restores = [];
  for (const stream of streams) {
    const original = stream.write;
    stream.write = function teedWrite(chunk, ...rest) {
      try { if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) store.write(chunk); } catch { /* ignore */ }
      return original.call(this, chunk, ...rest);
    };
    restores.push(() => { stream.write = original; });
  }
  return () => restores.forEach((fn) => fn());
}

module.exports = {
  SLOW_REPLY_MS, createLogStore, teeStdio, redactLine, lineTime };
