'use strict';

/**
 * Shadow (dry-run) OpenRouter test. For each payload the bridge posts to the
 * Grok Bot routine webhook, optionally fire a parallel OpenRouter call with the
 * SAME routine prompt and the SAME payload, and only write the answer to a
 * JSONL file. Never posts to Discord, never delays or breaks the webhook POST.
 * Never logs the API key.
 */

const fs = require('fs');
const path = require('path');
const CREATOR_ID = require('./config').CREATOR_ID;

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash';
// Cheapest endpoint for the model (OpenRouter provider slug). Empty = sort by price.
const DEFAULT_PROVIDER = 'baidu';
const SKIP_TRIGGERS = new Set(['daily_roast', 'slash_fiche']);
const TIMEOUT_MS = 30000;
const MAX_LINES = 2000;
const MAX_INFLIGHT = 3;
const PREAMBLE = "Note technique (test à blanc) : pas d'outils disponibles. Réponds uniquement par le JSON act.sh que tu aurais envoyé (un seul objet JSON, sans heredoc ni texte autour). Voici le payload du pont :\n\n";

const promptCache = {};
let inflight = 0;
let lineCount = null;

function enabled(env = process.env) {
  if (!env.OPENROUTER_API_KEY) return false;
  return String(env.SHADOW_OPENROUTER || 'off').toLowerCase() === 'on';
}

function loadPrompt(route, dir = path.join(__dirname, 'shadow')) {
  const name = route === 'fast' ? 'prompt-fast.md' : 'prompt-full.md';
  const key = path.join(dir, name);
  if (!(key in promptCache)) promptCache[key] = fs.readFileSync(key, 'utf8');
  return promptCache[key];
}

function shouldShadow(payload, botId) {
  if (!payload || typeof payload !== 'object') return false;
  if (SKIP_TRIGGERS.has(payload.trigger)) return false;
  if (!payload.message_id || !payload.channel_id) return false;
  const aid = payload.author && payload.author.id;
  if (botId && aid && String(aid) === String(botId)) return false;
  return true;
}

// Extract the act.sh JSON from a model answer (plain JSON, fenced, heredoc, ...).
function parseAct(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const tries = [text.trim()];
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) tries.push(fence[1].trim());
  const heredoc = text.match(/<<\s*'?JSON'?\s*\n([\s\S]*?)\n\s*JSON\b/);
  if (heredoc) tries.push(heredoc[1].trim());
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1));
  for (const t of tries) {
    try {
      const obj = JSON.parse(t);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch { /* next */ }
  }
  return null;
}

function countLines(file) {
  try {
    const buf = fs.readFileSync(file, 'utf8');
    return buf ? buf.split('\n').filter(Boolean).length : 0;
  } catch { return 0; }
}

function appendLine(file, obj, maxLines = MAX_LINES) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (lineCount == null) lineCount = countLines(file);
  fs.appendFileSync(file, JSON.stringify(obj) + '\n');
  lineCount += 1;
  if (lineCount > maxLines + 200) {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-maxLines);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, lines.join('\n') + '\n');
    fs.renameSync(tmp, file);
    lineCount = lines.length;
  }
}

function providerRouting(slug) {
  const list = String(slug == null ? DEFAULT_PROVIDER : slug).split(',').map((x) => x.trim()).filter(Boolean);
  // Pinned provider first, then the cheapest others if it is down.
  if (!list.length) return { sort: 'price', allow_fallbacks: true };
  return { order: list, allow_fallbacks: true, sort: 'price' };
}

// Shadow-only wrapper (technical framing, calibration, examples). Never
// touches the routine prompt itself. shadow/wrapper.json if present.
let wrapperCache;
function loadWrapper(dir = path.join(__dirname, 'shadow')) {
  if (wrapperCache !== undefined && dir === path.join(__dirname, 'shadow')) return wrapperCache;
  let w = null;
  try { w = JSON.parse(fs.readFileSync(path.join(dir, 'wrapper.json'), 'utf8')); } catch { w = null; }
  if (dir === path.join(__dirname, 'shadow')) wrapperCache = w;
  return w;
}

// Shadow-only hints computed from the payload (no new data, just counted).
const SELF_ID = process.env.BOT_APP_ID || '1574150367325855856';
const ALIAS_RE = /c[uû]m|slayer/i;
// Deterministic silence: in real logs, a `follow` message that @mentions
// someone else (not the bot) never got a reply. Skip the model call.
function gateSilent(payload) {
  const p = payload || {};
  if (p.trigger !== 'follow') return false;
  const others = ((p.mentions && p.mentions.users) || []).filter((u) => u && u.id !== SELF_ID);
  return others.length > 0 && !ALIAS_RE.test(String(p.content || '').replace(/@\S+/g, ''));
}

function computeHints(payload) {
  const p = payload || {};
  const recent = (Array.isArray(p.recent) ? p.recent : []).filter((r) => r && r.message_id !== p.message_id);
  const prev = recent[recent.length - 1];
  let sinceMine = null;
  for (let i = recent.length - 1, k = 0; i >= 0; i--, k++) { if (recent[i].author_id === SELF_ID) { sinceMine = k; break; } }
  const others = ((p.mentions && p.mentions.users) || []).filter((u) => u && u.id !== SELF_ID).map((u) => u.name);
  const atOthers = others.length > 0 && !ALIAS_RE.test(String(p.content || '').replace(/@\S+/g, ''));
  const lines = [];
  lines.push(`- message précédent dans le salon : ${prev ? (prev.author_id === SELF_ID ? 'le tien' : `de ${prev.author}`) : 'aucun'}`);
  lines.push(`- messages des autres depuis ta dernière réplique : ${sinceMine == null ? 'tu n\'as pas parlé dans recent' : sinceMine}`);
  if (others.length) lines.push(`- le message @mentionne : ${others.join(', ')}${atOthers ? ' (il s\'adresse à eux, pas à toi)' : ''}`);
  if (p.author && p.author.bot) {
    const mine = recent.filter((r) => r.author_id === SELF_ID).length;
    const theirs = recent.filter((r) => r.author_id === p.author.id).length;
    lines.push(`- échange avec un bot : tu as déjà posté ${mine} message(s) dans recent, ce bot ${theirs + 1} (en comptant celui-ci)`);
  }
  if (p.author && p.author.id === CREATOR_ID) lines.push('- l\'auteur est ton créateur (chef/patron)');
  return `Indices (comptés par le pont, à titre d'aide) :\n${lines.join('\n')}\n\n`;
}

function buildRequest(payload, route, opts = {}) {
  const w = opts.wrapper !== undefined ? (opts.wrapper || {}) : (loadWrapper(opts.promptDir) || {});
  const messages = [{ role: 'system', content: loadPrompt(route, opts.promptDir) }];
  if (w.addendum) messages.push({ role: 'system', content: w.addendum });
  for (const ex of Array.isArray(w.fewshot) ? w.fewshot : []) {
    if (ex && ex.user && ex.assistant) {
      messages.push({ role: 'user', content: ex.user });
      messages.push({ role: 'assistant', content: ex.assistant });
    }
  }
  messages.push({ role: 'user', content: (w.hints ? computeHints(payload) : '') + (w.preamble != null ? w.preamble : PREAMBLE) + JSON.stringify(payload) });
  return {
    model: opts.model || DEFAULT_MODEL,
    messages,
    reasoning: { enabled: false },
    usage: { include: true },
    provider: providerRouting(opts.provider),
    max_tokens: w.max_tokens || 1500,
    temperature: w.temperature != null ? w.temperature : 0.9,
  };
}

async function runShadow({ payload, route, file, env = process.env, fetchImpl = fetch, log = () => {}, model, wrapper } = {}) {
  const started = Date.now();
  const p = payload || {};
  const entry = {
    ts: new Date(started).toISOString(),
    trigger: p.trigger || null,
    routine: route,
    model: model || env.SHADOW_OPENROUTER_MODEL || DEFAULT_MODEL,
    channel_id: p.channel_id || null,
    message_id: p.message_id || null,
    author_id: (p.author && p.author.id) || null,
    author_name: (p.author && (p.author.display_name || p.author.username)) || null,
    content: typeof p.content === 'string' ? p.content : null,
  };
  const w0 = wrapper !== undefined ? (wrapper || {}) : (loadWrapper() || {});
  if (w0.gate && gateSilent(p)) {
    Object.assign(entry, { latency_ms: 0, status: null, gated: true, parsed: true, raw: null, reply: null, react: null, tokens_in: 0, tokens_out: 0, cost: 0, wrapper: w0.name || 'v0' });
    if (file) try { appendLine(file, entry); } catch (err) { log(`shadow-openrouter write failed: ${err.message}`); }
    log(`shadow-openrouter route=${route} message=${entry.message_id} gated=silence`);
    return entry;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const body = buildRequest(p, route, { model: entry.model, provider: env.SHADOW_OPENROUTER_PROVIDER, wrapper });
    entry.wrapper = (wrapper !== undefined ? wrapper && wrapper.name : (loadWrapper() || {}).name) || 'v0';
    entry.provider_requested = body.provider.order ? body.provider.order.join(',') : 'sort:price';
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'X-Title': 'cum-slayer-shadow',
      },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    const text = await res.text();
    entry.latency_ms = Date.now() - started;
    entry.status = res.status;
    let data = null;
    try { data = JSON.parse(text); } catch { /* keep raw */ }
    if (!res.ok || !data) {
      entry.error = `http ${res.status}: ${String((data && data.error && data.error.message) || text).slice(0, 300)}`;
    } else {
      const choice = data.choices && data.choices[0];
      const raw = (choice && choice.message && choice.message.content) || '';
      entry.provider = data.provider || null;
      entry.finish_reason = (choice && choice.finish_reason) || null;
      entry.raw = raw;
      const act = parseAct(raw);
      entry.parsed = Boolean(act);
      entry.reply = act ? (act.reply ?? null) : null;
      entry.react = act ? (act.react ?? null) : null;
      const u = data.usage || {};
      entry.tokens_in = u.prompt_tokens ?? null;
      entry.tokens_out = u.completion_tokens ?? null;
      entry.cached_tokens = (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) ?? null;
      entry.cost = u.cost ?? null;
    }
  } catch (err) {
    entry.latency_ms = Date.now() - started;
    entry.error = `${err.name}: ${err.message}`;
  } finally {
    clearTimeout(timer);
  }
  if (file) try { appendLine(file, entry); } catch (err) { log(`shadow-openrouter write failed: ${err.message}`); }
  log(`shadow-openrouter route=${route} message=${entry.message_id} status=${entry.status ?? '-'} latency_ms=${entry.latency_ms} tokens=${entry.tokens_in ?? '-'}/${entry.tokens_out ?? '-'} cost=${entry.cost ?? '-'}${entry.error ? ` error=${entry.error.slice(0, 120)}` : ''}`);
  return entry;
}

/**
 * Fire-and-forget. Returns immediately; never throws.
 */
function maybeShadow({ payload, route, botId, dataDir, log = () => {} }) {
  try {
    if (!enabled()) return false;
    if (!shouldShadow(payload, botId)) return false;
    if (inflight >= MAX_INFLIGHT) {
      log(`shadow-openrouter skip message=${payload.message_id} reason=inflight>=${MAX_INFLIGHT}`);
      return false;
    }
    // Snapshot now: later mutations of the payload must not leak in.
    const snap = JSON.parse(JSON.stringify(payload));
    const file = path.join(dataDir, 'shadow-openrouter.jsonl');
    inflight += 1;
    setImmediate(() => {
      runShadow({ payload: snap, route, file, log })
        .catch((err) => log(`shadow-openrouter error: ${err.message}`))
        .finally(() => { inflight -= 1; });
    });
    return true;
  } catch (err) {
    try { log(`shadow-openrouter error: ${err.message}`); } catch { /* ignore */ }
    return false;
  }
}

module.exports = { gateSilent, computeHints, loadWrapper, providerRouting, DEFAULT_PROVIDER, enabled, shouldShadow, parseAct, buildRequest, runShadow, maybeShadow, appendLine, loadPrompt, DEFAULT_MODEL, PREAMBLE };
