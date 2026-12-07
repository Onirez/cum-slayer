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

function createLogStore({ dir, maxBytes = 2 * 1024 * 1024, flushMs = 1000, maxLine = 2000 } = {}) {
  const current = path.join(dir, 'current.log');
  const previous = path.join(dir, 'previous.log');
  let pending = [];
  let partial = '';
  let size = null;
  let flushing = null;
  let timer = null;

  function push(line) {
    const clean = redactLine(line).slice(0, maxLine);
    if (clean) pending.push(clean);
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
    timer = setInterval(() => { flush(); }, flushMs);
    timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    flushSync();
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
    const out = { full: 0, fast: 0, reasons: new Map(), words: new Map() };
    const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
    for await (const line of linesNewestFirst()) {
      if (!line.includes('webhook POST route=')) continue;
      if (since && !(lineTime(line) >= since)) continue;
      const route = /route=(fast|full)/.exec(line);
      if (!route) continue;
      out[route[1]] += 1;
      const reason = /reason=(\S+)/.exec(line);
      const word = /match=(\S+)/.exec(line);
      if (reason) bump(out.reasons, reason[1]);
      if (word) bump(out.words, word[1]);
    }
    const top = (map) => [...map].sort((a, b) => b[1] - a[1]).slice(0, 8);
    return { full: out.full, fast: out.fast, reasons: top(out.reasons), words: top(out.words) };
  }

  return { write, flush, flushSync, start, stop, tail, stats };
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

module.exports = { createLogStore, teeStdio, redactLine, lineTime };
