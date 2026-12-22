'use strict';

// Audio des saluts vocaux : ffmpeg, cache OGG/Opus (disque et mémoire), TTS Edge et Google, préchauffage des clips.
// Extrait de voice_greet.js sans changement de comportement.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { Readable } = require('stream');
const edgeTts = require('./edge_tts');
const {
  ABSENCE_GREETINGS, NIGHT_GREETINGS, cleanName, customPhrasesFor, fillPhrase, genericPoolFor, isGentle, isOnirez,
  targetedGreetingsFor,
} = require('./voice_phrases');

const DEFAULT_TTS_MS = 12_000;
const DEFAULT_GOOGLE_TTS_MS = 8_000;
const TTS_MAX_CHARS = 180;

const TTS_ENDPOINTS = [
  (q) => `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=fr&q=${q}`,
  (q) => `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=fr&q=${q}`,
];

function flagOn(value, fallback = 'on') {
  return !['0', 'false', 'no', 'off'].includes(String(value ?? fallback).trim().toLowerCase());
}

const FFMPEG_CANDIDATES = [
  process.env.FFMPEG_PATH,
  '/usr/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
];

function findFfmpeg() {
  for (const candidate of FFMPEG_CANDIDATES) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  try {
    const fromStatic = require('ffmpeg-static');
    if (fromStatic && fs.existsSync(fromStatic)) return fromStatic;
  } catch {
    /* optional */
  }
  return null;
}

function hasFfmpeg() {
  // Do not spawn `ffmpeg -version`: on the 256MB Fly machine that call
  // often hits a 4s spawnSync timeout (ETIMEDOUT) even when the binary
  // is present, and a cached false would skip every greeting.
  const bin = findFfmpeg();
  if (bin && process.env.FFMPEG_PATH !== bin) process.env.FFMPEG_PATH = bin;
  return Boolean(bin);
}

const DEFAULT_OGG_MEM_MAX = 64;
const DEFAULT_OGG_MEM_BYTES = 1_048_576;
const OGG_MEM_MAX_FILE = 64 * 1024;

const oggMemCache = new Map();
let oggMemBytes = 0;

function oggMemLimit() {
  const n = Number(process.env.TTS_MEM_CACHE_MAX);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_OGG_MEM_MAX;
}

function oggMemByteLimit() {
  const n = Number(process.env.TTS_MEM_CACHE_BYTES);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_OGG_MEM_BYTES;
}

function evictOggMem(incoming = 0) {
  const maxN = oggMemLimit();
  const maxB = oggMemByteLimit();
  while (oggMemCache.size && (maxN <= 0 || oggMemCache.size >= maxN || oggMemBytes + incoming > maxB)) {
    const first = oggMemCache.keys().next().value;
    const old = oggMemCache.get(first);
    oggMemCache.delete(first);
    oggMemBytes = Math.max(0, oggMemBytes - (old ? old.length : 0));
    if (maxN <= 0 && !oggMemCache.size) break;
  }
}

function rememberOgg(filePath) {
  const p = String(filePath || '');
  if (!p) return null;
  if (oggMemCache.has(p)) {
    const buf = oggMemCache.get(p);
    oggMemCache.delete(p);
    oggMemCache.set(p, buf);
    return buf;
  }
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size < 64 || st.size > OGG_MEM_MAX_FILE) return null;
    const buf = fs.readFileSync(p);
    if (buf.length > oggMemByteLimit() || oggMemLimit() <= 0) return buf;
    evictOggMem(buf.length);
    oggMemCache.set(p, buf);
    oggMemBytes += buf.length;
    return buf;
  } catch {
    return null;
  }
}

function resetOggMemCache() {
  oggMemCache.clear();
  oggMemBytes = 0;
}

function oggMemStats() {
  return { entries: oggMemCache.size, bytes: oggMemBytes };
}

// Clips des gens en vocal mis en mémoire, pris à tour de rôle (un clip de chacun, puis le suivant…). Les lectures sont
// synchrones : on s'arrête quand le cache mémoire est plein, au lieu de lire des fichiers aussitôt évincés.
function preloadClipsForMembers(members, { cacheDir, voiceTag } = {}) {
  const dir = cacheDir || defaultCacheDir();
  const tag = voiceTag || edgeTts.cacheVoiceTag();
  const lists = (members || []).filter((m) => m && m.inVoice)
    .map((m) => greetingTextsForName(m.name || m.displayName || '', m.userId));
  const maxN = oggMemLimit();
  const maxB = oggMemByteLimit();
  let loaded = 0;
  let bytes = 0;
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest && loaded < maxN && bytes < maxB; i += 1) {
    for (const list of lists) {
      if (i >= list.length || loaded >= maxN || bytes >= maxB) continue;
      const buf = rememberOgg(cachedOggPath(list[i].text, { cacheDir: dir, voiceTag: tag }));
      if (buf) { loaded += 1; bytes += buf.length; }
    }
  }
  return { people: lists.length, loaded, entries: oggMemCache.size, bytes: oggMemBytes };
}

// `ffmpeg -h` output, read without blocking. prism-media's FFmpeg.getInfo()
// runs the same command with spawnSync, which froze the event loop for ~5 s
// at boot on the 256MB Fly machine. null if it fails or times out.
function probeFfmpegOutput(bin, timeoutMs = 20_000) {
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    const child = spawn(bin, ['-h'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve(null);
    }, timeoutMs);
    child.on('close', () => {
      clearTimeout(timer);
      resolve(Buffer.concat([...out, ...err]).toString());
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

let originalGetInfo = null;

// Hands prism-media the result of probeFfmpegOutput so getInfo() never spawns
// synchronously. Same shape as prism's own cache; force=true still probes.
function installFfmpegInfo(prism, { command, output }) {
  originalGetInfo ??= prism.FFmpeg.getInfo;
  const info = { command, output };
  Object.defineProperty(info, 'version', {
    get() { return /version (.+) Copyright/mi.exec(output)?.[1]; },
    enumerable: true,
  });
  prism.FFmpeg.getInfo = (force = false) => (force ? originalGetInfo.call(prism.FFmpeg, true) : info);
}

function warmAudioPipeline(ffmpegInfo = null) {
  // First createAudioResource in @discordjs/voice calls initializeNodes(),
  // which reads `ffmpeg -h` through prism-media's FFmpeg.getInfo(). Without
  // ffmpegInfo that is a spawnSync (several seconds of frozen event loop on
  // the 256MB Fly machine); prewarm passes the output it read asynchronously.
  const t0 = Date.now();
  hasFfmpeg();
  let infoMs = 0;
  let resourceMs = 0;
  try {
    const prism = require('prism-media');
    const tInfo = Date.now();
    if (ffmpegInfo) {
      installFfmpegInfo(prism, ffmpegInfo);
    } else if (prism.FFmpeg && typeof prism.FFmpeg.getInfo === 'function') {
      prism.FFmpeg.getInfo();
    }
    infoMs = Date.now() - tInfo;
  } catch {
    /* getInfo may throw if ffmpeg is missing */
  }
  try {
    const voice = require('@discordjs/voice');
    const tRes = Date.now();
    const player = voice.createAudioPlayer();
    const silence = Buffer.alloc(3840);
    voice.createAudioResource(Readable.from([silence]), {
      inputType: voice.StreamType.Raw,
      silencePaddingFrames: 0,
    });
    try { player.stop(true); } catch { /* ignore */ }
    resourceMs = Date.now() - tRes;
  } catch {
    /* optional in unit tests without the full voice graph */
  }
  return { ms: Date.now() - t0, info_ms: infoMs, resource_ms: resourceMs };
}

function transcodeToPcm(mp3Path, pcmPath, timeoutMs = 20_000) {
  const bin = findFfmpeg();
  if (!bin) return Promise.reject(new Error('ffmpeg not found'));
  return new Promise((resolve, reject) => {
    const args = [
      '-hide_banner', '-loglevel', 'error', '-threads', '1', '-y',
      '-i', mp3Path,
      '-f', 's16le', '-ar', '48000', '-ac', '2',
      pcmPath,
    ];
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error('ffmpeg transcode timeout'));
    }, timeoutMs);
    child.stderr.on('data', (d) => {
      err += d;
      if (err.length > 2000) err = err.slice(-2000);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        if (code === 0 && fs.existsSync(pcmPath) && fs.statSync(pcmPath).size > 0) {
          resolve(pcmPath);
          return;
        }
      } catch { /* fall through */ }
      reject(new Error(`ffmpeg transcode exit ${code}${err ? `: ${err.trim().slice(0, 180)}` : ''}`));
    });
  });
}


function cacheKey(text, tag = edgeTts.cacheVoiceTag()) {
  return crypto.createHash('sha1').update(`ogg-opus-48k:${tag}:${String(text)}`).digest('hex');
}

function defaultCacheDir() {
  if (process.env.TTS_CACHE_DIR) return process.env.TTS_CACHE_DIR;
  if (process.env.DATA_DIR) return path.join(process.env.DATA_DIR, 'tts-cache');
  if (fs.existsSync('/app/data')) return path.join('/app/data', 'tts-cache');
  return path.join(os.tmpdir(), 'slayer-tts-cache');
}

function wipeStaleTtsCache(dir, tag = edgeTts.cacheVoiceTag()) {
  const marker = path.join(dir, 'voice-tag.txt');
  let prev = null;
  try { prev = fs.readFileSync(marker, 'utf8').trim(); } catch { /* missing */ }
  if (prev === tag) return { wiped: false, prev, tag, files: 0 };
  let files = 0;
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.ogg') && !name.endsWith('.mp3') && !name.endsWith('.pcm')) continue;
      try { fs.unlinkSync(path.join(dir, name)); files += 1; } catch { /* ignore */ }
    }
    fs.writeFileSync(marker, String(tag));
  } catch { /* ignore */ }
  return { wiped: true, prev, tag, files };
}

function transcodeToOggOpus(srcPath, oggPath, timeoutMs = 20_000) {
  const bin = findFfmpeg();
  if (!bin) return Promise.reject(new Error('ffmpeg not found'));
  return new Promise((resolve, reject) => {
    const args = [
      '-hide_banner', '-loglevel', 'error', '-threads', '1', '-y',
      '-i', srcPath,
      '-c:a', 'libopus', '-b:a', '24k', '-ar', '48000', '-ac', '2',
      '-application', 'voip', '-frame_duration', '20', '-vbr', 'on',
      oggPath,
    ];
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error('ffmpeg ogg timeout'));
    }, timeoutMs);
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && fs.existsSync(oggPath) && fs.statSync(oggPath).size > 64) resolve(oggPath);
      else reject(new Error(`ffmpeg ogg failed code=${code} ${stderr.trim()}`.trim()));
    });
  });
}

function cachedOggPath(text, { cacheDir, voiceTag } = {}) {
  const dir = cacheDir || defaultCacheDir();
  const clipped = String(text).slice(0, TTS_MAX_CHARS);
  const key = cacheKey(clipped, voiceTag || edgeTts.cacheVoiceTag());
  return path.join(dir, `${key}.ogg`);
}

// Async listing of the cache dir: total size plus the set of clip names big
// enough to play. Keeps the ~3000 stat calls off the event loop at boot.
async function scanCacheDir(dir) {
  const out = { bytes: 0, files: 0, ok: new Set() };
  let names;
  try { names = await fs.promises.readdir(dir); } catch { return out; }
  const wanted = names.filter((n) => n.endsWith('.ogg') || n.endsWith('.mp3') || n.endsWith('.pcm'));
  for (let i = 0; i < wanted.length; i += 64) {
    await Promise.all(wanted.slice(i, i + 64).map(async (name) => {
      try {
        const { size } = await fs.promises.stat(path.join(dir, name));
        out.bytes += size;
        out.files += 1;
        if (size > 64) out.ok.add(name);
      } catch { /* ignore */ }
    }));
  }
  return out;
}

function hasCachedClip(text, opts = {}) {
  const pth = cachedOggPath(text, opts);
  if (opts.scan) return opts.scan.ok.has(path.basename(pth));
  try {
    return fs.existsSync(pth) && fs.statSync(pth).size > 64;
  } catch {
    return false;
  }
}

function greetingTextsForName(name, userId) {
  const n = cleanName(name);
  const gentle = isGentle(userId);
  const custom = userId != null && !isOnirez(userId) && !gentle ? customPhrasesFor(userId) : [];
  const targeted = isOnirez(userId) || gentle ? [] : targetedGreetingsFor(userId);
  const context = isOnirez(userId) || gentle ? [] : [...NIGHT_GREETINGS, ...ABSENCE_GREETINGS];
  const all = [...genericPoolFor(userId, gentle), ...context, ...custom, ...targeted];
  const seen = new Set();
  const out = [];
  for (const tmpl of all) {
    const text = fillPhrase(tmpl, n);
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ index: out.length, name: n, text });
  }
  return out;
}

function prefetchPriority(member, { voiceIds, recentIds } = {}) {
  const id = String(member.userId);
  if (voiceIds && voiceIds.has(id)) return 0;
  if (recentIds && recentIds.has(id)) return 1;
  if (!member.isBot) return 2;
  return 3;
}

function sortForPrefetch(members, { voiceIds, recentIds } = {}) {
  return [...(members || [])].sort((a, b) => {
    const pa = prefetchPriority(a, { voiceIds, recentIds });
    const pb = prefetchPriority(b, { voiceIds, recentIds });
    if (pa !== pb) return pa - pb;
    return String(a.userId).localeCompare(String(b.userId));
  });
}

// `names` : fichiers .ogg de toutes les phrases du plan, déjà en cache ou non.
const emptyPlan = (members) => ({ members, total: 0, cached: 0, missing: 0, jobs: [], names: new Set() });

function addMemberToPlan(plan, member, { cacheDir, voiceTag, scan } = {}) {
  const clips = greetingTextsForName(member.name || member.displayName || '', member.userId);
  plan.total += clips.length;
  for (const clip of clips) {
    const file = cachedOggPath(clip.text, { cacheDir, voiceTag });
    plan.names.add(path.basename(file));
    const ok = scan ? scan.ok.has(path.basename(file)) : hasCachedClip(clip.text, { cacheDir, voiceTag });
    if (ok) {
      plan.cached += 1;
    } else {
      plan.jobs.push({ userId: member.userId, isBot: Boolean(member.isBot), ...clip });
      plan.missing += 1;
    }
  }
}

function buildPrefetchPlan(members, opts = {}) {
  const list = sortForPrefetch(members, opts);
  const plan = emptyPlan(list.length);
  for (const member of list) addMemberToPlan(plan, member, opts);
  return plan;
}

// Même plan, calculé par paquets de membres en rendant la main entre deux : ~3 500 phrases et autant de sha1, jusqu'à
// ~0,8 s d'un bloc au démarrage sur la VM.
async function buildPrefetchPlanAsync(members, opts = {}, { chunk = 4 } = {}) {
  const list = sortForPrefetch(members, opts);
  const plan = emptyPlan(list.length);
  for (let i = 0; i < list.length; i += 1) {
    addMemberToPlan(plan, list[i], opts);
    if ((i + 1) % chunk === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  return plan;
}

// Clips qui ne servent plus (phrase retirée, membre parti, ancien nom) : supprimés s'ils n'ont été ni créés
// ni joués depuis `minAgeMs` (un clip joué est « touché »). Un clip supprimé se régénère au besoin.
async function pruneOrphanClips(dir, keep, { minAgeMs = 3_600_000, now = Date.now() } = {}) {
  const out = { files: 0, bytes: 0 };
  let names;
  try { names = await fs.promises.readdir(dir); } catch { return out; }
  for (const name of names) {
    if (!/\.(?:ogg|mp3|pcm)$/.test(name) || keep.has(name)) continue;
    const file = path.join(dir, name);
    try {
      const st = await fs.promises.stat(file);
      if (now - st.mtimeMs < minAgeMs) continue;
      await fs.promises.unlink(file);
      out.files += 1;
      out.bytes += st.size;
    } catch { /* déjà supprimé */ }
  }
  return out;
}

// Avant la connexion à Discord, pour ne pas geler le pont une fois en ligne : prism-media et @discordjs/voice (jusqu'à
// 1,5 s sur la VM au démarrage), puis la première ressource audio, dont l'encodeur Opus instancie le WebAssembly
// d'opusscript (~0,7 s). L'info ffmpeg est minimale (pas encore de sonde) : prism ne lance pas `ffmpeg -h` en synchrone,
// et seule l'optimisation ffmpeg des entrées « arbitraires » est coupée, que les saluts n'utilisent pas (ogg-opus et PCM
// brut). Le préchauffage installe ensuite la vraie info. Ne lance ni ffmpeg ni lecture.
function preloadVoiceModules() {
  const t0 = Date.now();
  try {
    require('prism-media');
    require('@discordjs/voice');
  } catch { /* chargés plus tard, au premier salut */ }
  const bin = findFfmpeg();
  if (bin) warmAudioPipeline({ command: bin, output: '' });
  return Date.now() - t0;
}

let ttsChain = Promise.resolve();
function withTtsLock(fn) {
  const run = ttsChain.then(() => fn(), () => fn());
  ttsChain = run.then(() => undefined, () => undefined);
  return run;
}

async function ensureCachedAudio(text, { ttsFn = fetchTtsMp3, ttsMs = DEFAULT_TTS_MS, cacheDir, voiceTag } = {}) {
  const dir = cacheDir || defaultCacheDir();
  fs.mkdirSync(dir, { recursive: true });
  const clipped = String(text).slice(0, TTS_MAX_CHARS);
  const tag = voiceTag || edgeTts.cacheVoiceTag();
  const key = cacheKey(clipped, tag);
  const oggPath = path.join(dir, `${key}.ogg`);
  const mp3Path = path.join(dir, `${key}.mp3`);
  const pcmPath = path.join(dir, `${key}.pcm`);
  if (fs.existsSync(oggPath) && fs.statSync(oggPath).size > 64) {
    try { fs.utimesSync(oggPath, new Date(), new Date()); } catch { /* ignore */ }
    return { path: oggPath, format: 'ogg-opus', cached: true, ttsMs: 0, transcodeMs: 0, engine: tag.split(':')[0], buffer: rememberOgg(oggPath) || undefined };
  }
  const t0 = Date.now();
  let engine = tag.split(':')[0] || 'edge';
  if (!(fs.existsSync(mp3Path) && fs.statSync(mp3Path).size > 64)) {
    const result = await ttsFn(clipped, mp3Path, ttsMs);
    if (result && typeof result === 'object' && result.engine) engine = result.engine;
  }
  const ttsElapsed = Date.now() - t0;
  const t1 = Date.now();
  await transcodeToOggOpus(mp3Path, oggPath);
  try { fs.unlinkSync(mp3Path); } catch { /* ignore */ }
  try { fs.unlinkSync(pcmPath); } catch { /* ignore */ }
  return {
    path: oggPath,
    format: 'ogg-opus',
    cached: false,
    ttsMs: ttsElapsed,
    transcodeMs: Date.now() - t1,
    engine,
    buffer: rememberOgg(oggPath) || undefined,
  };
}

async function fetchGoogleTtsMp3(text, dest, timeoutMs = DEFAULT_GOOGLE_TTS_MS) {
  const clipped = String(text).slice(0, TTS_MAX_CHARS);
  const q = encodeURIComponent(clipped);
  let lastErr = new Error('no tts endpoint');
  for (const makeUrl of TTS_ENDPOINTS) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(makeUrl(q), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; cum-slayer-bridge/voice-greet)',
          Accept: 'audio/mpeg,audio/*,*/*',
        },
        signal: ac.signal,
      });
      if (!res.ok) {
        lastErr = new Error(`tts http ${res.status}`);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 64 || (buf[0] !== 0xff && buf.slice(0, 3).toString() !== 'ID3')) {
        lastErr = new Error('tts response is not mp3');
        continue;
      }
      fs.writeFileSync(dest, buf);
      return dest;
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function ttsEngineForced() {
  const raw = String(process.env.TTS_ENGINE || 'edge').trim().toLowerCase();
  if (['google', 'gtts', 'translate'].includes(raw)) return 'google';
  if (['0', 'false', 'off', 'no'].includes(raw)) return 'google';
  return 'edge';
}

async function fetchTtsMp3(text, dest, timeoutMs = DEFAULT_TTS_MS, { log } = {}) {
  const clipped = String(text).slice(0, TTS_MAX_CHARS);
  const preferGoogle = ttsEngineForced() === 'google';
  if (!preferGoogle) {
    try {
      await edgeTts.fetchEdgeTtsMp3(clipped, dest, timeoutMs);
      return { dest, engine: 'edge' };
    } catch (err) {
      if (typeof log === 'function') {
        log(`voice-greet warn: edge tts failed (${err.message}); falling back to google`);
      }
    }
  }
  await fetchGoogleTtsMp3(clipped, dest, Math.min(timeoutMs, DEFAULT_GOOGLE_TTS_MS));
  return { dest, engine: 'google' };
}

module.exports = {
  DEFAULT_TTS_MS,
  DEFAULT_GOOGLE_TTS_MS,
  TTS_MAX_CHARS,
  fetchTtsMp3,
  fetchGoogleTtsMp3,
  defaultCacheDir,
  flagOn,
  hasFfmpeg,
  findFfmpeg,
  rememberOgg,
  resetOggMemCache,
  oggMemStats,
  transcodeToPcm,
  transcodeToOggOpus,
  withTtsLock,
  ensureCachedAudio,
  probeFfmpegOutput,
  warmAudioPipeline,
  wipeStaleTtsCache,
  scanCacheDir,
  buildPrefetchPlan,
  buildPrefetchPlanAsync,
  pruneOrphanClips,
  preloadVoiceModules,
  prefetchPriority,
  cacheKey,
  hasCachedClip,
  greetingTextsForName,
  cachedOggPath,
  preloadClipsForMembers,
  ttsEngineForced,
};
