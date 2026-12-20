'use strict';

/**
 * Optional authenticated HTTP surface for the routine (Fly cut-over).
 * Off unless ACT_HTTP is on/1/true. Never logs secrets, tokens, or
 * Authorization headers. Box mode is unchanged when the flag is off.
 *
 *   GET  /health  — no auth (Fly checks)
 *   POST /act     — Bearer ACT_SHARED_SECRET, raw JSON body = act.sh stdin
 *   POST /run     — Bearer, JSON { tool, args?, stdin? } for the other CLIs
 *                   (tool "site" = read-only admin view of the website, in-process)
 *   POST /voice-test — Bearer, plays a short test line in the current voice channel
 *   GET  /prefetch — Bearer, claim queued media URLs for the box-side cache worker
 *   GET  /pg-status — Bearer, row counts / sample ids (no message contents)
 *   POST /import-fly-json — Bearer, gzip tarball of a Fly data export → Postgres
 *   GET  /, /login, /auth/*, /membres… — website (site/server.js) when SITE=on
 */

const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const ALLOWED_TOOLS = Object.freeze({
  act: 'act.sh',
  memory: 'memory.sh',
  user: 'user.sh',
  skills: 'skills.sh',
  context: 'context.sh',
  dm: 'dm.sh',
  react: 'react.sh',
  send: 'send.sh',
  embed: 'embed.sh',
  mod: 'mod.sh',
  reply: 'reply.sh',
  roast_now: 'roast_now.sh',
});

const MAX_BODY = 48 * 1024 * 1024;
const VOICE_SAY_MAX_CHARS = 300; // 4 images × 8 MiB, base64 + JSON
const RUN_TIMEOUT_MS = Number(process.env.ACT_HTTP_TIMEOUT_MS || 90_000);
const config = require('./config');
const DIR = config.SCRIPTS_DIR;
const mediaPrefetch = require('./media_prefetch');
const { toolTarget } = require('./silence');

function flagOn(name, fallback = 'off') {
  return !['0', 'false', 'no', 'off', ''].includes(
    String(process.env[name] ?? fallback).trim().toLowerCase(),
  );
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) {
    const dummy = Buffer.alloc(32);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

// Failed auth attempts per client: after AUTH_MAX_FAILS in AUTH_WINDOW_MS, that client is refused for the rest of the window.
const AUTH_MAX_FAILS = 10;
const AUTH_WINDOW_MS = 60_000;
const authFails = new Map();

function clientKey(req) {
  return String(req.headers['fly-client-ip'] || req.socket?.remoteAddress || '?');
}

function authorize(req) {
  const secret = process.env.ACT_SHARED_SECRET || '';
  if (!secret) return false;
  const key = clientKey(req);
  const now = Date.now();
  const entry = authFails.get(key);
  if (entry && now - entry.since > AUTH_WINDOW_MS) authFails.delete(key);
  const cur = authFails.get(key);
  if (cur && cur.count >= AUTH_MAX_FAILS) return false;
  const hdr = String(req.headers.authorization || '');
  if (timingSafeEqualStr(hdr, `Bearer ${secret}`)) return true;
  if (authFails.size > 1000) authFails.clear();
  if (cur) cur.count++;
  else authFails.set(key, { count: 1, since: now });
  return false;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) {
        reject(Object.assign(new Error('payload too large'), { code: 'TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(data);
}

function text(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(body);
}

// Jobs of the same lane (one per channel) run in order; lanes run in parallel, at most MAX_PARALLEL at once.
// Tools without a channel (memory, user, skills, mod...) share one lane: they write shared data files.
const MAX_PARALLEL = Math.max(1, Number(process.env.ACT_HTTP_PARALLEL || 4));
const lanes = new Map();
const waiting = [];
let running = 0;

async function withSlot(fn) {
  if (running >= MAX_PARALLEL) await new Promise((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function enqueue(fn, lane = 'global') {
  const run = (lanes.get(lane) || Promise.resolve()).then(() => withSlot(fn));
  const tail = run.catch(() => {});
  lanes.set(lane, tail);
  tail.then(() => { if (lanes.get(lane) === tail) lanes.delete(lane); });
  return run;
}

function silencedResult() {
  return { status: 0, timedOut: false, stdout: '', stderr: '', skipped: 'conversation_silenced' };
}

function runQueuedTool(tool, args, stdin, extraEnv, silence, { signal, signalForDelivery } = {}) {
  const channelTarget = toolTarget(tool, args || [], stdin);
  const lane = channelTarget?.channelId || 'global';
  const target = (silence || signalForDelivery) && channelTarget;
  const deliverySignal = target && signalForDelivery?.(target);
  if (signal?.aborted || deliverySignal?.aborted || (target && silence?.blocksDelivery(target.channelId, target.sourceId))) {
    return Promise.resolve(silencedResult());
  }
  const job = target && silence?.watch(target.channelId);
  const signals = [signal, deliverySignal, job?.signal].filter(Boolean);
  const combined = signals.length ? AbortSignal.any(signals) : undefined;
  const queuedAt = performance.now();
  // waitMs = time behind earlier tools in the queue, runMs = the tool itself.
  return enqueue(async () => {
    if (combined?.aborted) return silencedResult();
    const startedAt = performance.now();
    const result = await runTool(tool, args, stdin, extraEnv, combined);
    return Object.assign(result, {
      waitMs: Math.round(startedAt - queuedAt),
      runMs: Math.round(performance.now() - startedAt),
    });
  }, lane).finally(job?.finish);
}

function runTool(tool, args, stdin, extraEnv, signal) {
  const script = ALLOWED_TOOLS[tool];
  if (!script) {
    const err = new Error(`unknown tool: ${tool}`);
    err.code = 'UNKNOWN_TOOL';
    return Promise.reject(err);
  }
  const safeArgs = Array.isArray(args) ? args.map((a) => String(a)) : [];
  return new Promise((resolve) => {
    // Windows cannot exec a .sh by its shebang: dev boxes go through bash (Git Bash).
    const file = path.join(DIR, script);
    const [cmd, cmdArgs] = process.platform === 'win32' ? ['bash', [file.split(path.sep).join('/'), ...safeArgs]] : [file, safeArgs];
    const child = spawn(cmd, cmdArgs, {
      cwd: config.ROOT,
      env: { ...process.env, ...extraEnv },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    const cancel = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', cancel, { once: true });
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    const timer = setTimeout(() => {
      child.killed = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3_000);
    }, RUN_TIMEOUT_MS);
    child.on('close', (status, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) return resolve(silencedResult());
      resolve({
        status: status == null ? 1 : status,
        signal: exitSignal || null,
        timedOut: Boolean(child.killed && status !== 0),
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) return resolve(silencedResult());
      resolve({
        status: 1,
        signal: null,
        timedOut: false,
        stdout: '',
        stderr: e.message || String(e),
      });
    });
    child.stdin.on('error', () => {});
    if (stdin) child.stdin.write(stdin);
    child.stdin.end();
  });
}

const IMPORT_MAX = 20 * 1024 * 1024;
const IMPORT_UNPACKED_MAX = 200 * 1024 * 1024;

// Before extracting: only regular files and directories, no absolute or ".." paths, bounded unpacked size.
function checkArchive(tgz) {
  const bad = () => Object.assign(new Error('invalid archive'), { code: 'BAD_ARCHIVE' });
  const listed = spawnSync('tar', ['--force-local', '-tvzf', tgz], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (listed.status !== 0) throw bad();
  let total = 0;
  for (const line of listed.stdout.split('\n').filter(Boolean)) {
    const m = /^(\S)\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.*)$/.exec(line);
    if (!m || (m[1] !== '-' && m[1] !== 'd')) throw bad();
    if (m[3].startsWith('/') || /(^|\/)\.\.(\/|$)/.test(m[3])) throw bad();
    total += Number(m[2]);
  }
  if (total > IMPORT_UNPACKED_MAX) throw bad();
}

async function importFlyJsonArchive(buf, { verifyOnly = false } = {}) {
  const store = require('./pg_store');
  const migrate = require('../scripts/migrate-fly-json-to-pg.js');
  if (!store.isEnabled()) {
    const r = await store.init();
    if (!r.enabled) {
      const err = new Error('postgres store is not enabled');
      err.code = 'NO_DATABASE';
      throw err;
    }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-import-'));
  try {
    const tgz = path.join(tmp, 'data.tgz');
    const dest = path.join(tmp, 'data');
    fs.writeFileSync(tgz, buf);
    fs.mkdirSync(dest);
    checkArchive(tgz);
    const extracted = spawnSync('tar', [
      '--force-local', '-xzf', tgz, '-C', dest, '--no-same-owner',
      '--exclude=a9.session', '--exclude=*.session', '--exclude=.act_secret',
      '--exclude=.swapfile', '--exclude=tts-cache',
    ], { encoding: 'utf8' });
    if (extracted.status !== 0) {
      const err = new Error('invalid archive');
      err.code = 'BAD_ARCHIVE';
      throw err;
    }
    const scan = migrate.scanDir(dest);
    const files = migrate.fileCounts(scan);
    if (!verifyOnly) await migrate.importScan(scan);
    const db = await store.counts();
    const gaps = migrate.compare(files, db);
    return { ok: gaps.length === 0, files, db, gaps, verifyOnly: Boolean(verifyOnly) };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function requireActAuth(req, res) {
  if (!process.env.ACT_SHARED_SECRET) {
    json(res, 503, { ok: false, error: 'act endpoint not configured' });
    return false;
  }
  if (!authorize(req)) {
    json(res, 401, { ok: false, error: 'unauthorized' });
    return false;
  }
  return true;
}

function start({ log = console.log, getReady = () => true, getHealth = null, onVoiceTest = null, onVoiceSay = null, onToolResult = null, prefetchQueue = null, site = null, silence = null, signalForDelivery = null } = {}) {
  const prefetchQ = prefetchQueue || mediaPrefetch.getQueue();
  if (!flagOn('ACT_HTTP')) return null;
  const siteTool = require('../site/bot_view').createSiteTool({ site });
  const port = Number(process.env.PORT || process.env.ACT_HTTP_PORT || 8080);
  const host = process.env.ACT_HTTP_HOST || '0.0.0.0';
  if (!process.env.ACT_SHARED_SECRET) {
    log('act-http warn: ACT_SHARED_SECRET is not set; /act and /run will return 503');
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        json(res, 200, { ok: true, ready: Boolean(getReady()), ...(getHealth ? getHealth() : {}) });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/prefetch') {
        if (!process.env.ACT_SHARED_SECRET) {
          json(res, 503, { ok: false, error: 'act endpoint not configured' });
          return;
        }
        if (!authorize(req)) {
          json(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }
        const limit = Number(url.searchParams.get('limit') || 2);
        const jobs = prefetchQ.claim(limit);
        if (jobs.length > 0) {
          log(`act-http /prefetch claimed=${jobs.length} remaining=${prefetchQ.size}`);
        }
        json(res, 200, { ok: true, jobs });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/voice-test') {
        if (!process.env.ACT_SHARED_SECRET) {
          json(res, 503, { ok: false, error: 'act endpoint not configured' });
          return;
        }
        if (!authorize(req)) {
          json(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }
        if (typeof onVoiceTest !== 'function') {
          json(res, 503, { ok: false, error: 'voice test not available' });
          return;
        }
        log('act-http /voice-test');
        const result = await onVoiceTest();
        json(res, result && result.ok ? 200 : 500, result && typeof result === 'object' ? result : { ok: false });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/voice-say') {
        if (!process.env.ACT_SHARED_SECRET) {
          json(res, 503, { ok: false, error: 'act endpoint not configured' });
          return;
        }
        if (!authorize(req)) {
          json(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }
        if (typeof onVoiceSay !== 'function') {
          json(res, 503, { ok: false, error: 'voice say not available' });
          return;
        }
        let raw;
        try {
          raw = await readBody(req, 16 * 1024);
        } catch {
          json(res, 413, { ok: false, error: 'payload too large' });
          return;
        }
        let body;
        try { body = JSON.parse(raw.toString('utf8')); } catch { body = null; }
        const text = body && typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
        if (!text) {
          json(res, 400, { ok: false, error: 'text required' });
          return;
        }
        if (text.length > VOICE_SAY_MAX_CHARS) {
          json(res, 400, { ok: false, error: `text too long (max ${VOICE_SAY_MAX_CHARS})` });
          return;
        }
        // Never log the text itself, only its length.
        log(`act-http /voice-say chars=${text.length}`);
        const result = await onVoiceSay(text);
        const okRes = Boolean(result && result.ok);
        if (!okRes) log(`act-http /voice-say failed reason=${(result && result.reason) || 'unknown'}`);
        json(res, okRes ? 200 : (result && result.reason === 'bot-not-in-voice' ? 409 : 500), result && typeof result === 'object' ? result : { ok: false });
        return;
      }
      if (req.method === 'POST' && (url.pathname === '/act' || url.pathname === '/run')) {
        if (!process.env.ACT_SHARED_SECRET) {
          json(res, 503, { ok: false, error: 'act endpoint not configured' });
          return;
        }
        if (!authorize(req)) {
          json(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }
        let raw;
        try {
          raw = await readBody(req, MAX_BODY);
        } catch (e) {
          if (e.code === 'TOO_LARGE') {
            json(res, 413, { ok: false, error: 'payload too large' });
            return;
          }
          throw e;
        }
        const isAct = url.pathname === '/act';
        let tool = 'act';
        let args = [];
        let stdin = '';
        let dryRun = false;
        if (isAct) {
          stdin = raw.toString('utf8');
          const qDry = url.searchParams.get('dry_run') || url.searchParams.get('dry-run');
          if (qDry === '1' || qDry === 'true') dryRun = true;
        } else {
          let body;
          try {
            body = JSON.parse(raw.toString('utf8') || '{}');
          } catch {
            json(res, 400, { ok: false, error: 'invalid JSON' });
            return;
          }
          tool = String(body.tool || '').trim();
          args = Array.isArray(body.args) ? body.args : [];
          stdin = body.stdin == null ? '' : String(body.stdin);
          dryRun = Boolean(body.dry_run || body.dryRun);
        }
        if (!isAct && tool === 'site') {
          // Read-only admin view of the website (site/bot_view.js). No script, no writes.
          log(`act-http /run tool=site args=${args.length}`);
          const r = siteTool.run(args);
          const ok = r.status === 0;
          json(res, ok ? 200 : 500, { ok, status: r.status, timedOut: false, stdout: r.stdout, stderr: r.stderr });
          return;
        }
        if (!ALLOWED_TOOLS[tool]) {
          json(res, 400, { ok: false, error: 'unknown tool' });
          return;
        }
        const extraEnv = {};
        if (dryRun && !args.includes('--dry-run')) {
          if (tool === 'act') extraEnv.DRY_RUN = '1';
          else args = ['--dry-run', ...args];
        }
        log(`act-http ${isAct ? '/act' : '/run'} tool=${tool} dry=${dryRun ? 1 : 0} args=${args.length}`);
        const result = await runQueuedTool(tool, args, stdin, extraEnv, silence, { signalForDelivery });
        if (!result.skipped) {
          // act.js prints reply_latency_ms (message to posted reply) on stdout.
          const latency = /reply_latency_ms=\d+/.exec(result.stdout)?.[0];
          let sourceId = '';
          if (isAct) { try { sourceId = String(JSON.parse(stdin)?.message_id || ''); } catch { /* not JSON */ } }
          log(`act-http ${isAct ? '/act' : '/run'} tool=${tool} done status=${result.status} wait_ms=${result.waitMs} run_ms=${result.runMs}${sourceId ? ` message=${sourceId}` : ''}${latency ? ` ${latency}` : ''}`);
        }
        if (onToolResult && !dryRun && !result.skipped) {
          try { onToolResult({ tool, args, result, stdin }); }
          catch { log('act-http message provenance callback failed'); }
        }
        const payload = {
          ok: result.status === 0 && !result.timedOut,
          status: result.status,
          timedOut: result.timedOut,
          stdout: result.stdout,
          stderr: result.stderr,
          ...(result.skipped ? { skipped: result.skipped } : {}),
        };
        // Preserve CLI stdout for the routine as the main text body too,
        // while keeping a structured trailer the wrappers can parse.
        res.writeHead(payload.ok ? 200 : 500, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(JSON.stringify(payload));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/pg-status') {
        if (!requireActAuth(req, res)) return;
        const store = require('./pg_store');
        if (!store.isEnabled()) {
          json(res, 503, { ok: false, error: 'postgres store is not enabled' });
          return;
        }
        json(res, 200, { ok: true, ...(await store.counts()) });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/import-fly-json') {
        if (!requireActAuth(req, res)) return;
        const store = require('./pg_store');
        if (!process.env.DATABASE_URL && !store.isEnabled()) {
          json(res, 503, { ok: false, error: 'DATABASE_URL is not set' });
          return;
        }
        let buf;
        try {
          buf = await readBody(req, IMPORT_MAX);
        } catch (err) {
          if (err && err.code === 'TOO_LARGE') {
            json(res, 413, { ok: false, error: 'payload too large' });
            return;
          }
          throw err;
        }
        if (!buf || buf.length < 20) {
          json(res, 400, { ok: false, error: 'empty archive' });
          return;
        }
        const verifyOnly = url.searchParams.get('verify') === '1' || url.searchParams.get('verify-only') === '1';
        log(`act-http /import-fly-json bytes=${buf.length} verify=${verifyOnly ? 1 : 0}`);
        try {
          const result = await importFlyJsonArchive(buf, { verifyOnly });
          json(res, result.ok ? 200 : 409, result);
        } catch (err) {
          const store = require('./pg_store');
          const msg = store.redact(err);
          log(`act-http /import-fly-json failed: ${msg}`);
          json(res, err && err.code === 'BAD_ARCHIVE' ? 400 : 500, { ok: false, error: msg });
        }
        return;
      }
      // Website (SITE=on): owns /, /login, /auth/*, /membres, … and returns
      // false for anything else. Isolated so it can never take the bridge down.
      if (site) {
        let handled = false;
        try {
          handled = await site.handle(req, res);
        } catch (err) {
          log(`site error: ${err && err.message ? err.message : err}`);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('erreur interne');
          } else {
            try { res.end(); } catch { /* ignore */ }
          }
          return;
        }
        if (handled) return;
      }
      json(res, 404, { ok: false, error: 'not found' });
    } catch (err) {
      log(`act-http error: ${err && err.message ? err.message : err}`);
      if (!res.headersSent) json(res, 500, { ok: false, error: 'internal error' });
    }
  });

  server.listen(port, host, () => {
    log(`act-http listening on ${host}:${port}`);
  });
  server.on('error', (err) => {
    log(`act-http listen failed: ${err.message}`);
  });
  return server;
}

module.exports = { start, flagOn, authorize, runTool, runQueuedTool, enqueue, checkArchive, ALLOWED_TOOLS, timingSafeEqualStr, MAX_BODY };
