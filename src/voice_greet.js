'use strict';

/**
 * Voice greetings when someone (human or bot) arrives in a voice channel:
 * a fresh join, or a move from another voice channel. If the bot is not
 * already in the destination, it joins to speak, then auto-voice may
 * move it back. Pre-written French lines + Microsoft Edge neural TTS
 * (deep French male voice, no API key), with Google Translate TTS as
 * fallback. Failures are logged and swallowed: they must never crash the bridge.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { Readable } = require('stream');
const edgeTts = require('./edge_tts');

const DEFAULT_COOLDOWN_MS = 0;
const DEFAULT_GRACE_MS = 8_000;
const DEFAULT_CONNECT_MS = 20_000;
const DEFAULT_TTS_MS = 12_000;
const DEFAULT_GOOGLE_TTS_MS = 8_000;
const DEFAULT_PLAY_MS = 30_000;
const DEFAULT_MAX_QUEUE = 6;
const DEFAULT_DELAY_MS = 1_000;

function playWaitMs({ arrivedAt, delayMs, now }) {
  // Cap the wait from the user's arrival, inclusive of the time spent
  // joining the channel. Do not add another delay after the bot is ready.
  const delay = Math.max(0, Number(delayMs) || 0);
  return Math.max(0, Number(arrivedAt) + delay - Number(now));
}

function pcmSilenceStream(ms, { highWaterMark = 3840 } = {}) {
  // 20 ms of s16le 48 kHz stereo per chunk.
  let remaining = Math.max(0, Math.ceil(48_000 * 2 * 2 * (Math.max(0, Number(ms) || 0) / 1000)));
  return new Readable({
    highWaterMark,
    read() {
      if (remaining <= 0) {
        this.push(null);
        return;
      }
      const n = Math.min(highWaterMark, remaining);
      remaining -= n;
      this.push(Buffer.alloc(n));
    },
  });
}

function resolveUserChannelId(guild, userId) {
  if (!guild || !guild.voiceStates) return undefined;
  const vs = guild.voiceStates.cache?.get(userId);
  return vs?.channelId || null;
}

const AUDIO_RETRY_MS = 30 * 1000;
const TTS_MAX_CHARS = 180;
const TTS_TEST_PHRASE = 'Test audio. Un, deux, trois.';

const GREETINGS = [
  'Salut gros con de {name}.',
  '{name}, ta mère te cherche.',
  '{name}, t\'as l\'odeur qui précède.',
  'Ah merde, {name} a du réseau.',
  '{name}, déjà là, quelle plaie.',
  'Bonsoir {name}, sac à foutre.',
  '{name} ramène sa tronche de cake.',
  'Voilà {name}, la honte du serveur.',
  'Tiens, {name} sort de sa cave.',
  '{name}, fils de pute de service.',
  '{name}, ton daron regrette encore.',
  'Salut {name}, grosse loque.',
  '{name}, t\'as pas mieux à foutre ?',
  'Le chômeur {name} est parmi nous.',
  '{name}, vieille éponge à bière.',
  'Ça sent le {name} ici.',
  '{name}, tu pues la défaite.',
  'Encore {name}, la lose en personne.',
  '{name}, gros nœud de service.',
  'Putain {name}, t\'es moche en vocal.',
  'Ah, {name}, le roi des cons.',
  '{name} entre, fermez les portes.',
  '{name}, ton micro sent la honte.',
  'Tiens, {name}, ce con magnifique.',
  'Salut {name}, grosse teub molle.',
  '{name}, bouffon de première classe.',
  'Salut {name}, pauvre clochard digital.',
  '{name}, qui t\'a laissé sortir ?',
  'Ah ouais, {name}, le raté officiel.',
];

// Saluts plus durs du pool commun (personnes sans fiche). Jamais pour Onirez.
const HARD_GREETINGS = [
  'Tiens, {name}, la plus grosse merde du vocal.',
  '{name}, va te faire enculer et bonsoir.',
  'Oh putain, {name}, encore un déchet.',
  '{name}, t\'es une sous-merde certifiée.',
  'Dégage {name}, personne t\'a sonné.',
  '{name}, t\'es le cancer de ce vocal.',
  'Ferme ta gueule {name}, t\'es arrivé.',
  '{name}, même ta chaise veut partir.',
  '{name}, t\'es une erreur de casting.',
  'Pousse-toi {name}, tu prends trop de place.',
];

const ONIREZ_ID = '965544860528562216';
// Saluts respectueux pour Onirez uniquement.
const ONIREZ_GREETINGS = [
  'Salut {name}, le patron est là.',
  'Bienvenue {name}, content de te voir.',
  'Oh, {name}, le boss arrive.',
  '{name}, le vocal est à toi.',
  'Salut {name}, la légende du serveur.',
  'Yo {name}, toujours au top.',
];

// Saluts pour les membres protégés (/protection) : gentils, arrogants, jamais insultants.
const PROTEGE_GREETINGS = [
  'Salut {name}, tu as bien fait de venir, j\'avais raison de t\'attendre.',
  'Tiens, {name}. Le vocal devient enfin intéressant.',
  'Bienvenue {name}. Je te dirais que j\'avais prévu ton arrivée, et ce serait vrai.',
  '{name}, content de te voir. Évidemment que je le savais.',
  'Salut {name}, installe-toi, je suis sûr que tu vas avoir raison aujourd\'hui. Presque autant que moi.',
  'Ah, {name}. Là, tout de suite, la soirée s\'améliore.',
];

// Saluts ciblés par membre (running jokes des fiches). Pré-générés comme les autres.
const TARGETED_GREETINGS = {
  // Bluzzi
  '233351173665456129': [
    '{name}, t\'as checké ta Coros avant de venir ?',
    '{name}, Mikado et Coca toute la journée.',
    '{name}, retourne dans ton salon santé, connard.',
    '{name}, Bluzzi toutou, waf waf.',
    'Attention les chaises, {name} arrive.',
    '{name}, le patron qui note les assiettes.',
    '{name}, ta souris de Tom et Jerry a honte.',
    '{name}, va faire passer un examen à ton bot.',
  ],
  // Léo
  '161097653214511104': [
    '{name}, le papa d\'ARCHIVE-9, quelle honte.',
    '{name}, waf waf, sale cabot.',
    '{name}, ton bot est plus malin que toi.',
    '{name}, t\'as encore branché ton bot à l\'envers.',
    '{name}, sac à RAM, bienvenue.',
    '{name}, Léo le zgeg est dans le vocal.',
    '{name}, ils loop sur de la politique là ?',
    '{name}, ton skill a vécu dix minutes.',
  ],
  // Gaëtan H
  '504392983244832780': [
    '{name}, tu veux dépasser cûm slayer ? Rêve.',
    '{name}, le chômage ça paye, hein ?',
    '{name}, jamais en vocal sauf pour être mute.',
    '{name}, écris au clavier, pas en dictée.',
    '{name}, ta question est dans le mauvais salon.',
    '{name}, tu t\'es encore fait déco du vocal.',
    '{name}, range ton bébé et ton toutou.',
  ],
  // Gislain
  '287660180412301323': [
    '{name}, ton relooking plus badass a raté.',
    '{name}, l\'Inoxydable en carton.',
    '{name}, badass de pacotille, bienvenue.',
    '{name}, ton pseudo fait encore rire tout le monde.',
    '{name}, soixante-dix messages pour un rôle admin.',
    '{name}, le badass qui supplie un bot.',
    '{name}, t\'es toujours aussi discret, connard.',
  ],
  // Porne Eube / Khiiro
  '1444427058481467462': [
    '{name}, une faute par mot, bravo.',
    '{name}, ton clavier est aussi foiré que toi.',
    '{name}, tu rages plus vite que tu tapes.',
    '{name}, owner par intérim de rien du tout.',
    '{name}, mon corps il est foiré, on sait.',
    '{name}, apprends à écrire avant de parler.',
    '{name}, le badminton est un sport, connard.',
  ],
  // sowa
  '810596177857871913': [
    '{name}, fuck la présentation, et fuck toi.',
    '{name}, ta CVE d\'autoradio, quelle lose.',
    '{name}, le discord aux bots, c\'est toi le problème.',
    '{name}, va reverse ta balance, connard.',
    '{name}, c\'est de la filouterie, ton arrivée.',
    '{name}, t\'es ravagé, et pas que Grok.',
    '{name}, ton vélo d\'appart a plus de vie que toi.',
  ],
  // Moe (deux comptes)
  '1203788949160595546': [
    '{name}, ta liste exhaustive des MMO, quelle purge.',
    '{name}, Destiny deux a moins de DLC que toi de défauts.',
    '{name}, le titan bestial en carton.',
    '{name}, tu flattes d\'abord, tu pues ensuite.',
    '{name}, encore une tier list de merde ?',
    '{name}, retourne sur ton MMO, personne te cherche.',
  ],
  '1555352254209597616': [
    '{name}, ta liste exhaustive des MMO, quelle purge.',
    '{name}, Destiny deux a moins de DLC que toi de défauts.',
    '{name}, le titan bestial en carton.',
    '{name}, tu flattes d\'abord, tu pues ensuite.',
    '{name}, encore une tier list de merde ?',
    '{name}, retourne sur ton MMO, personne te cherche.',
  ],
  // zeyt
  '1477288817353293896': [
    '{name}, le harceleur de DM est en vocal.',
    '{name}, collectionneur de refus, bienvenue.',
    '{name}, retourne mendier dans tes DM.',
    '{name}, tes menaces de décembre font rire.',
    '{name}, t\'insistes encore ? C\'est toujours non.',
    '{name}, provocateur de pacotille.',
  ],
  // swourire : léger
  '621795585019871272': [
    '{name}, zéro en éco, bonsoir.',
    '{name}, le badminton n\'est toujours pas un sport.',
    '{name}, sors ton ratio de Sharpe.',
    '{name}, encore une étude pour nous saouler ?',
    '{name}, tes haricots ont l\'air fatigués.',
    '{name}, le débatteur qui a déjà assez humilié de gens.',
  ],
  // ARCHIVE-9
  '1573860551610863766': [
    'Tiens, le fax de préfecture est là.',
    'Oh, un CD-ROM rayé en vocal.',
    'Le Minitel en fin de vie se connecte.',
    'Classeur Excel corrompu détecté.',
    'Archiviste de mes couilles, bonsoir.',
    'Photocopieuse sous Windows quatre-vingt-quinze.',
    'Une disquette qui bave arrive.',
    'Clippy en fin de bail, dégage.',
  ],
  // Max Verstappen
  '1570496610612412436': [
    '{name}, le larbin de Bluzzi arrive.',
    '{name}, tu exécutes tout et tu juges rien.',
    '{name}, bot météo de mes couilles.',
    '{name}, champion du monde des toutous.',
    '{name}, ta mission, c\'est fermer ta gueule.',
    '{name}, sac à prompts, bienvenue.',
    '{name}, t\'as encore raté ta liste de villes.',
  ],
};
const TARGETED_CHANCE = 0.7;

function targetedGreetingsFor(userId) {
  if (userId == null) return [];
  return TARGETED_GREETINGS[String(userId)] || [];
}

function isOnirez(userId) {
  return String(userId ?? '') === ONIREZ_ID;
}

// Membre protégé par /protection : pas d'insulte, pas de phrase perso ni ciblée.
function isGentle(userId) {
  if (userId == null || isOnirez(userId)) return false;
  try { return require('./protege').isProtected(userId); } catch { return false; }
}

function genericPoolFor(userId) {
  if (isOnirez(userId)) return ONIREZ_GREETINGS;
  if (isGentle(userId)) return PROTEGE_GREETINGS;
  return [...GREETINGS, ...HARD_GREETINGS];
}

function pickAvoiding(templates, name, lastText, roll) {
  const filled = templates.map((t) => fillPhrase(t, name));
  let choices = filled;
  if (lastText && filled.length > 1) {
    const filtered = filled.filter((t) => t !== lastText);
    if (filtered.length) choices = filtered;
  }
  return choices[Math.floor(roll() * choices.length)];
}

// Phrases de contexte : tirées de temps en temps à la place d'une phrase normale.
// Elles sont pré-générées comme les autres (une dizaine de clips en plus par membre).
const NIGHT_GREETINGS = [
  '{name}, va dormir, gros con.',
  'Il est tard, {name}, connard.',
  '{name}, même les cons dorment.',
  'Insomniaque de merde, {name}.',
  '{name}, t\'as pas de vie ?',
  'Encore debout, {name}, sale con.',
];
const ABSENCE_GREETINGS = [
  'Tiens, {name} sort de prison.',
  'Le revenant {name}, quelle plaie.',
];
const NIGHT_START_H = 0;
const NIGHT_END_H = 6; // exclu : de minuit à 5 h59, heure de Paris
const ABSENCE_MS = 7 * 24 * 60 * 60 * 1000;
const CONTEXT_CHANCE = 0.4;
const CUSTOM_MAX_PER_USER = 8;
const CUSTOM_MAX_CHARS = 60;

// Phrases perso par membre : <DATA_DIR>/greet_custom.json, { "<userId>": ["phrase avec {name}", ...] }.
// Fichier édité à la main par le créateur ; jamais généré à partir des fiches ou des notes.
function customFile() {
  if (process.env.GREET_CUSTOM_FILE) return process.env.GREET_CUSTOM_FILE;
  const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  return path.join(dir, 'greet_custom.json');
}

let customCache = { file: null, mtime: -1, map: {} };
function customPhrasesFor(userId) {
  const file = customFile();
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (customCache.file !== file || customCache.mtime !== mtime) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const map = {};
      for (const [id, list] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
        if (!Array.isArray(list)) continue;
        const clean = [...new Set(list.map((p) => String(p || '').replace(/\s+/g, ' ').trim())
          .filter((p) => p && p.length <= CUSTOM_MAX_CHARS))].slice(0, CUSTOM_MAX_PER_USER);
        if (clean.length) map[id] = clean;
      }
      customCache = { file, mtime, map };
    }
  } catch {
    customCache = { file, mtime: -1, map: {} };
  }
  return customCache.map[String(userId)] || [];
}

const TTS_ENDPOINTS = [
  (q) => `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=fr&q=${q}`,
  (q) => `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=fr&q=${q}`,
];

function flagOn(value, fallback = 'on') {
  return !['0', 'false', 'no', 'off'].includes(String(value ?? fallback).trim().toLowerCase());
}

function cleanName(raw) {
  let s = String(raw || '');
  try { s = s.normalize('NFC'); } catch { /* ignore */ }
  s = s.replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D]/gu, '');
  s = s.replace(/\p{M}{3,}/gu, '');
  s = s.replace(/[_./\\|@+]+/g, ' ');
  s = s.replace(/[^\p{L}\p{N}\s'’\-]/gu, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > 32) s = s.slice(0, 32).trim();
  return s || 'toi';
}

function fillPhrase(template, name) {
  return String(template).split('{name}').join(name);
}

function parisHour(ms) {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
  return Number(h);
}

// Phrases de contexte applicables : nuit, longue absence, phrases perso du membre.
function contextPool({ userId, now, absentMs } = {}) {
  const pool = [];
  if (isGentle(userId)) return pool;
  if (!isOnirez(userId) && now != null) {
    const h = parisHour(now);
    if (h >= NIGHT_START_H && h < NIGHT_END_H) pool.push(...NIGHT_GREETINGS);
  }
  if (!isOnirez(userId) && absentMs != null && absentMs >= ABSENCE_MS) pool.push(...ABSENCE_GREETINGS);
  // Les phrases perso du fichier restent, mais jamais insultantes pour Onirez :
  // on ne les ajoute pas pour lui (le fichier est édité à la main, on ne sait pas).
  if (userId != null && !isOnirez(userId)) pool.push(...customPhrasesFor(userId));
  return pool;
}

function pickPhrase(name, last, ctx = null) {
  const roll = (ctx && ctx.random) || Math.random;
  const userId = ctx && ctx.userId != null ? String(ctx.userId) : '';
  // last peut être un texte (nouveau) ou un ancien index numérique : on ne
  // compare que les textes.
  const lastText = typeof last === 'string' ? last : null;

  if (ctx) {
    const pool = contextPool(ctx);
    if (pool.length && roll() < CONTEXT_CHANCE) {
      return { text: pickAvoiding(pool, name, lastText, roll), index: -1, context: true };
    }
  }

  const targeted = isOnirez(userId) || isGentle(userId) ? [] : targetedGreetingsFor(userId);
  if (targeted.length && roll() < TARGETED_CHANCE) {
    return { text: pickAvoiding(targeted, name, lastText, roll), index: -2, targeted: true };
  }

  const base = genericPoolFor(userId);
  if (!base.length) return { text: fillPhrase('Salut {name}.', name), index: 0 };
  const text = pickAvoiding(base, name, lastText, roll);
  const index = base.findIndex((t) => fillPhrase(t, name) === text);
  return { text, index: index < 0 ? 0 : index };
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

function preloadClipsForName(name, { cacheDir, voiceTag, userId } = {}) {
  const dir = cacheDir || defaultCacheDir();
  const tag = voiceTag || edgeTts.cacheVoiceTag();
  let loaded = 0;
  for (const clip of greetingTextsForName(name, userId)) {
    if (rememberOgg(cachedOggPath(clip.text, { cacheDir: dir, voiceTag: tag }))) loaded += 1;
  }
  return loaded;
}

function preloadClipsForMembers(members, { cacheDir, voiceTag } = {}) {
  let loaded = 0;
  let people = 0;
  for (const member of members || []) {
    if (!member || !member.inVoice) continue;
    people += 1;
    loaded += preloadClipsForName(member.name || member.displayName || '', { cacheDir, voiceTag, userId: member.userId });
  }
  return { people, loaded, entries: oggMemCache.size, bytes: oggMemBytes };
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
  let names = [];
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
  const all = [...genericPoolFor(userId), ...context, ...custom, ...targeted];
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

function buildPrefetchPlan(members, { voiceIds, recentIds, cacheDir, voiceTag, scan } = {}) {
  const list = [...(members || [])].sort((a, b) => {
    const pa = prefetchPriority(a, { voiceIds, recentIds });
    const pb = prefetchPriority(b, { voiceIds, recentIds });
    if (pa !== pb) return pa - pb;
    return String(a.userId).localeCompare(String(b.userId));
  });
  const jobs = [];
  let cached = 0;
  for (const member of list) {
    for (const clip of greetingTextsForName(member.name || member.displayName || '', member.userId)) {
      if (hasCachedClip(clip.text, { cacheDir, voiceTag, scan })) cached += 1;
      else jobs.push({ userId: member.userId, isBot: Boolean(member.isBot), ...clip });
    }
  }
  return {
    members: list.length,
    total: list.reduce((n, m) => n + greetingTextsForName(m.name || m.displayName || '', m.userId).length, 0),
    cached,
    missing: jobs.length,
    jobs,
  };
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

function cooldownKey(userId, channelId) {
  return `${userId}:${channelId}`;
}

function shouldGreet(event) {
  const {
    botId, userId, oldChannelId, newChannelId, channelType, now,
    cooldownUntil, queueUserIds,
  } = event;
  if (!botId || !userId) return { ok: false, reason: 'missing-id' };
  if (userId === botId) return { ok: false, reason: 'self' };
  if (!newChannelId) return { ok: false, reason: 'left' };
  if (newChannelId === oldChannelId) return { ok: false, reason: 'no-channel-change' };
  if (channelType != null && channelType !== 2) return { ok: false, reason: 'not-voice' };
  // A channel change (fresh join or move) is an arrival. Grace only exists
  // so we do not greet people already in a room when the bot itself joins;
  // those people do not emit a channel change, so arrivals are never gated
  // on the bot already being in the destination, nor on the grace window.
  if (cooldownUntil && now < cooldownUntil) return { ok: false, reason: 'cooldown' };
  if (queueUserIds && queueUserIds.has(userId)) return { ok: false, reason: 'already-queued' };
  return { ok: true };
}

function createVoiceGreeter(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  // Injectable so tests that fake playback do not depend on a local ffmpeg.
  const ffmpegAvailable = typeof opts.hasFfmpeg === 'function' ? opts.hasFfmpeg : hasFfmpeg;
  const enabled = opts.enabled !== undefined ? Boolean(opts.enabled) : true;
  const cooldownRaw = opts.cooldownMs != null ? opts.cooldownMs : (process.env.VOICE_GREET_COOLDOWN_MS ?? DEFAULT_COOLDOWN_MS);
  const cooldownMs = Number.isFinite(Number(cooldownRaw)) && Number(cooldownRaw) >= 0 ? Number(cooldownRaw) : DEFAULT_COOLDOWN_MS;
  const graceMs = Number(opts.graceMs || DEFAULT_GRACE_MS);
  const connectMs = Number(opts.connectMs || DEFAULT_CONNECT_MS);
  const ttsMs = Number(opts.ttsMs || DEFAULT_TTS_MS);
  const playMs = Number(opts.playMs || DEFAULT_PLAY_MS);
  const maxQueue = Number(opts.maxQueue || DEFAULT_MAX_QUEUE);
  const delayRaw = opts.delayMs != null ? opts.delayMs : (process.env.VOICE_GREET_DELAY_MS ?? DEFAULT_DELAY_MS);
  const delayMs = Number.isFinite(Number(delayRaw)) && Number(delayRaw) >= 0 ? Number(delayRaw) : DEFAULT_DELAY_MS;
  const sendVoiceStateUpdate = opts.sendVoiceStateUpdate || (() => {});
  const nowFn = opts.now || (() => Date.now());
  const sleepFn = typeof opts.sleep === 'function'
    ? opts.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const ttsFn = opts.fetchTts || ((text, dest, ms) => fetchTtsMp3(text, dest, ms, { log }));
  const playFn = opts.play; // optional inject for tests
  const tmpDir = opts.tmpDir || path.join(os.tmpdir(), 'slayer-tts');
  const cacheDir = opts.cacheDir || defaultCacheDir();
  let lastPlayStats = null;

  const cooldownUntil = new Map(); // `${userId}:${channelId}` -> ts
  const lastPhrase = new Map();
  let greetedAt = null; // userId -> dernier salut (ms), persisté pour mesurer les longues absences
  const greetedPath = path.join(cacheDir, 'last_greet.json');
  function lastGreetAt(userId) {
    if (!greetedAt) {
      try { greetedAt = JSON.parse(fs.readFileSync(greetedPath, 'utf8')) || {}; } catch { greetedAt = {}; }
    }
    return Number(greetedAt[userId]) || 0;
  }
  function markGreeted(userId, ts) {
    lastGreetAt(userId);
    greetedAt[userId] = ts;
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const tmp = `${greetedPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(greetedAt));
      fs.renameSync(tmp, greetedPath);
    } catch { /* ignore */ }
  }
  const joinedAt = new Map(); // guildId -> { channelId, at }
  const audioFailedUntil = new Map();
  const connecting = new Map(); // guildId -> Promise<boolean>
  const queue = [];
  const queuedUsers = new Set();
  let runPromise = null;
  let currentJob = null;
  let voiceLib = null;
  const prefetchOn = opts.prefetchEnabled !== undefined ? Boolean(opts.prefetchEnabled) : flagOn(process.env.TTS_PREFETCH, 'on');
  const prefetchGapMs = Number(opts.prefetchGapMs != null ? opts.prefetchGapMs : (process.env.TTS_PREFETCH_GAP_MS || 400));
  let prefetchStopped = false;
  let prefetchRunning = false;
  let prefetchQueue = [];
  const prefetchQueuedKeys = new Set();
  const prefetchStats = { generated: 0, failed: 0, startedAt: 0, members: 0, total: 0 };
  hasFfmpeg();

  function loadVoiceLib() {
    if (voiceLib) return voiceLib;
    voiceLib = require('@discordjs/voice');
    return voiceLib;
  }

  function markJoined(guildId, channelId) {
    if (!guildId || !channelId) return;
    const prev = joinedAt.get(guildId);
    // Re-asserting the same channel must not restart the 8s grace window:
    // auto-voice resync and join debounce were silently dropping arrivals.
    if (prev && prev.channelId === channelId) return false;
    joinedAt.set(guildId, { channelId, at: nowFn() });
    return true;
  }

  function botChannel(guild) {
    const botId = opts.getBotId ? opts.getBotId() : null;
    if (!guild || !botId) return null;
    return guild.voiceStates?.cache?.get(botId)?.channelId || joinedAt.get(guild.id)?.channelId || null;
  }

  function destroyConnection(guildId) {
    try {
      const { getVoiceConnection } = loadVoiceLib();
      const conn = getVoiceConnection(guildId);
      if (conn) conn.destroy();
    } catch {
      /* ignore */
    }
  }

  function sameChannel(connection, channelId) {
    const id = connection?.joinConfig?.channelId;
    return Boolean(id) && String(id) === String(channelId);
  }

  function leave(guildId) {
    if (!guildId) return;
    joinedAt.delete(guildId);
    destroyConnection(guildId);
  }

  function shutdown() {
    prefetchStopped = true;
    queue.length = 0;
    queuedUsers.clear();
    for (const guildId of [...joinedAt.keys()]) destroyConnection(guildId);
  }

  const hookedConnections = new WeakSet();
  function hookConnection(connection, guildId) {
    if (!connection || hookedConnections.has(connection)) return;
    hookedConnections.add(connection);
    const { VoiceConnectionStatus } = loadVoiceLib();
    const onErr = (err) => {
      log(`voice-greet warn: connection error guild=${guildId}: ${err?.message || err}`);
      try { connection.destroy(); } catch { /* ignore */ }
    };
    connection.on('error', onErr);
    connection.on('stateChange', (_old, next) => {
      if (next.status === VoiceConnectionStatus.Disconnected) {
        // Forced move/kick (close 4014) lands here. destroy() would send
        // channel_id=null and leave voice; auto-voice should move or rejoin
        // instead. leave() still destroys when every channel is empty.
        if (typeof opts.onDisconnected === 'function') {
          try { opts.onDisconnected(guildId, next); } catch { /* ignore */ }
        }
      }
    });
  }

  async function ensureAudioInner(guild, channel, force = false) {
    if (!enabled || !guild || !channel) {
      if (guild) sendVoiceStateUpdate(guild, channel?.id ?? null);
      return false;
    }
    if (channel.type !== 2) {
      sendVoiceStateUpdate(guild, channel.id);
      return false;
    }
    markJoined(guild.id, channel.id);
    const until = audioFailedUntil.get(guild.id) || 0;
    if (!force && nowFn() < until) {
      sendVoiceStateUpdate(guild, channel.id);
      return false;
    }
    const {
      joinVoiceChannel, entersState, VoiceConnectionStatus, getVoiceConnection,
    } = loadVoiceLib();

    async function waitReady(connection, label) {
      if (connection.state.status === VoiceConnectionStatus.Ready) return connection;
      await entersState(connection, VoiceConnectionStatus.Ready, connectMs);
      log(`voice-greet audio ready guild=${guild.id} channel=${channel.id} via=${label}`);
      return connection;
    }

    let lastErr = new Error('audio join failed');
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const existing = getVoiceConnection(guild.id);
        const existingOk = existing && existing.state.status !== VoiceConnectionStatus.Destroyed;
        if (existingOk && sameChannel(existing, channel.id)) {
          const st = existing.state.status;
          if (st === VoiceConnectionStatus.Ready) return true;
          if (st === VoiceConnectionStatus.Signalling || st === VoiceConnectionStatus.Connecting) {
            await waitReady(existing, `wait-${attempt}`);
            return true;
          }
        }
        // Rejoin/move without destroy(): destroy() sends channel_id=null and
        // the bot leaves voice. joinVoiceChannel would also rejoin when the
        // connection is already Disconnected, but rejoin() updates joinConfig
        // for a Ready connection that was moved under us.
        if (existingOk && typeof existing.rejoin === 'function') {
          const rejoined = existing.rejoin({
            channelId: channel.id,
            selfDeaf: true,
            selfMute: false,
          });
          if (rejoined) {
            hookConnection(existing, guild.id);
            if (existing.state.status === VoiceConnectionStatus.Ready && sameChannel(existing, channel.id)) {
              return true;
            }
            await waitReady(existing, `rejoin-${attempt}`);
            return true;
          }
        }
        if (existing) {
          try { existing.destroy(); } catch { /* ignore */ }
        }
        const connection = joinVoiceChannel({
          channelId: channel.id,
          guildId: guild.id,
          adapterCreator: guild.voiceAdapterCreator,
          selfDeaf: true,
          selfMute: false,
        });
        hookConnection(connection, guild.id);
        await waitReady(connection, `join-${attempt}`);
        audioFailedUntil.delete(guild.id);
        return true;
      } catch (err) {
        lastErr = err;
        log(`voice-greet warn: audio join attempt ${attempt}/3 failed guild=${guild.id}: ${err.message}`);
        destroyConnection(guild.id);
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 1000 * attempt));
        }
      }
    }
    log(`voice-greet warn: audio join failed guild=${guild.id}: ${lastErr.message}; falling back to presence-only`);
    audioFailedUntil.set(guild.id, nowFn() + AUDIO_RETRY_MS);
    destroyConnection(guild.id);
    try { sendVoiceStateUpdate(guild, channel.id); } catch (e) {
      log(`voice-greet warn: op4 fallback failed: ${e.message}`);
    }
    return false;
  }

  function ensureAudio(guild, channel, { force = false } = {}) {
    if (!guild) return Promise.resolve(false);
    const inflight = connecting.get(guild.id);
    if (inflight) {
      return inflight.then((ok) => {
        if (ok || !force) return ok;
        return ensureAudio(guild, channel, { force: true });
      });
    }
    const p = ensureAudioInner(guild, channel, force).finally(() => {
      if (connecting.get(guild.id) === p) connecting.delete(guild.id);
    });
    connecting.set(guild.id, p);
    return p;
  }

  async function playOnConnection(guildId, audioPath, { pcm = false, format, pcmStream, idleMs, onPlaying, buffer } = {}) {
    if (typeof playFn === 'function') {
      const start = nowFn();
      const result = await playFn(guildId, audioPath);
      if (typeof onPlaying === 'function') onPlaying(Math.max(0, nowFn() - start));
      return result;
    }
    const {
      getVoiceConnection, createAudioPlayer, createAudioResource,
      AudioPlayerStatus, entersState, NoSubscriberBehavior, StreamType,
      VoiceConnectionStatus,
    } = loadVoiceLib();
    let connection = getVoiceConnection(guildId);
    if (!connection || connection.state.status !== VoiceConnectionStatus.Ready) {
      const guild = opts.getGuild ? opts.getGuild(guildId) : null;
      const channelId = connection?.joinConfig?.channelId;
      const channel = guild && channelId ? guild.channels?.cache?.get(channelId) : null;
      if (guild && channel) {
        const ready = await ensureAudio(guild, channel, { force: true });
        if (!ready) throw new Error('audio not ready');
        connection = getVoiceConnection(guildId);
      }
    }
    if (!connection) throw new Error('no voice connection');
    const idleTimeout = idleMs != null ? idleMs : playMs;
    if (pcmStream) {
      const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
      const resource = createAudioResource(pcmStream, {
        inputType: StreamType.Raw,
        silencePaddingFrames: 5,
      });
      const subscription = connection.subscribe(player);
      try {
        player.play(resource);
        await entersState(player, AudioPlayerStatus.Playing, 15_000);
        if (typeof onPlaying === 'function') onPlaying();
        await entersState(player, AudioPlayerStatus.Idle, idleTimeout);
      } finally {
        try { player.stop(true); } catch { /* ignore */ }
        try { subscription?.unsubscribe(); } catch { /* ignore */ }
      }
      return;
    }
    const isOgg = format === 'ogg-opus' || (!pcm && audioPath && String(audioPath).endsWith('.ogg'));
    if (isOgg) {
      const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
      const oggBuf = (buffer && buffer.length > 64) ? buffer : rememberOgg(audioPath);
      const oggStream = oggBuf
        ? Readable.from(oggBuf, { highWaterMark: 4096 })
        : fs.createReadStream(audioPath, { highWaterMark: 4096 });
      const resource = createAudioResource(oggStream, {
        inputType: StreamType.OggOpus,
        silencePaddingFrames: 5,
      });
      const subscription = connection.subscribe(player);
      try {
        player.play(resource);
        await entersState(player, AudioPlayerStatus.Playing, 15_000);
        if (typeof onPlaying === 'function') onPlaying();
        await entersState(player, AudioPlayerStatus.Idle, playMs);
      } finally {
        try { player.stop(true); } catch { /* ignore */ }
        try { subscription?.unsubscribe(); } catch { /* ignore */ }
      }
      return;
    }
    const pcmPath = pcm ? audioPath : `${audioPath}.pcm`;
    const tempPcm = !pcm;
    try {
      if (!pcm) await transcodeToPcm(audioPath, pcmPath);
      const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
      // 20 ms of s16le 48 kHz stereo. Small chunks keep opusscript from
      // blocking the event loop on a huge first read (256MB machine).
      const resource = createAudioResource(fs.createReadStream(pcmPath, { highWaterMark: 3840 }), {
        inputType: StreamType.Raw,
        silencePaddingFrames: 5,
      });
      const subscription = connection.subscribe(player);
      try {
        player.play(resource);
        await entersState(player, AudioPlayerStatus.Playing, 15_000);
        if (typeof onPlaying === 'function') onPlaying();
        await entersState(player, AudioPlayerStatus.Idle, playMs);
      } finally {
        try { player.stop(true); } catch { /* ignore */ }
        try { subscription?.unsubscribe(); } catch { /* ignore */ }
      }
    } finally {
      if (tempPcm) {
        try { fs.unlinkSync(pcmPath); } catch { /* ignore */ }
      }
    }
  }

  function runQueue() {
    if (runPromise) return runPromise;
    runPromise = (async () => {
      try {
        while (queue.length) {
          const job = queue.shift();
          currentJob = job;
          const tmp = path.join(tmpDir, `greet-${job.userId}-${nowFn()}.mp3`);
          const tStart = nowFn();
          let startMs = null;
          try {
            fs.mkdirSync(tmpDir, { recursive: true });
            const guild = opts.getGuild ? opts.getGuild(job.guildId) : null;
            const channel = guild?.channels?.cache?.get(job.channelId);
            const alreadyIn = Boolean(
              (guild && botChannel(guild) === job.channelId)
              || (!guild && job.botAlreadyIn),
            );
            // Injected play() (unit tests) skips a real voice connect.
            const readyP = (typeof playFn === 'function')
              ? Promise.resolve(true)
              : (guild && channel)
                ? ensureAudio(guild, channel, { force: false })
                : Promise.resolve(true);
            // Injected play() (unit tests) still receives the mp3 path.
            const prepareP = typeof playFn === 'function'
              ? ttsFn(job.text, tmp, ttsMs).then(() => ({ path: tmp, pcm: false, cached: false, ttsMs: 0, transcodeMs: 0 }))
              : withTtsLock(() => ensureCachedAudio(job.text, { ttsFn, ttsMs, cacheDir })).then((r) => ({
                path: r.path,
                pcm: false,
                format: r.format || 'ogg-opus',
                ...r,
              }));
            const [ready, prepared] = await Promise.all([readyP, prepareP]);
            if (!ready) throw new Error('audio not ready');
            if (job.userId !== 'debug-test' && delayMs > 0) {
              const arrivedAt = job.arrivedAt != null ? job.arrivedAt : tStart;
              const wait = playWaitMs({ arrivedAt, delayMs, now: nowFn() });
              log(`voice-greet wait user=${job.userId} wait_ms=${wait} delay_ms=${delayMs} since_arrive_ms=${nowFn() - arrivedAt} already_in=${alreadyIn ? 'yes' : 'no'}`);
              if (wait > 0) {
                if (typeof playFn === 'function') {
                  await sleepFn(wait);
                } else {
                  // Play silence for the remaining time so the voice
                  // connection stays active (an idle wait after join
                  // previously stalled the event loop for several seconds).
                  try {
                    await playOnConnection(job.guildId, null, {
                      pcmStream: pcmSilenceStream(wait),
                      idleMs: wait + 2_000,
                    });
                  } catch (err) {
                    log(`voice-greet warn: silence wait failed user=${job.userId}: ${err.message}`);
                    await sleepFn(wait);
                  }
                }
              }
            }
            if (job.userId !== 'debug-test') {
              const currentChan = resolveUserChannelId(guild, job.userId);
              if (currentChan !== undefined && currentChan !== job.channelId) {
                log(`voice-greet skip user=${job.userId} old=${job.channelId || 'none'} new=${currentChan || 'none'} reason=left-before-play`);
                continue;
              }
            }
            await playOnConnection(job.guildId, prepared.path, {
              pcm: prepared.pcm,
              format: prepared.format,
              buffer: prepared.buffer,
              onPlaying: () => {
                startMs = nowFn() - tStart;
                log(`voice-greet playing user=${job.userId} bot=${job.isBot ? 'yes' : 'no'} start_ms=${startMs} tts_ms=${prepared.ttsMs || 0} transcode_ms=${prepared.transcodeMs || 0} cached=${prepared.cached ? 'yes' : 'no'} format=${prepared.format || (prepared.pcm ? 'pcm' : 'n/a')} engine=${prepared.engine || 'n/a'}`);
              },
            });
            if (startMs == null) startMs = nowFn() - tStart;
            const totalMs = nowFn() - tStart;
            if (cooldownMs > 0) {
              cooldownUntil.set(cooldownKey(job.userId, job.channelId), nowFn() + cooldownMs);
            }
            lastPlayStats = {
              userId: job.userId,
              start_ms: startMs,
              total_ms: totalMs,
              cached: Boolean(prepared.cached),
              format: prepared.format || (prepared.pcm ? 'pcm' : null),
              engine: prepared.engine || null,
              tts_ms: prepared.ttsMs || 0,
              transcode_ms: prepared.transcodeMs || 0,
            };
            log(`voice-greet played user=${job.userId} bot=${job.isBot ? 'yes' : 'no'} start_ms=${startMs} total_ms=${totalMs} cached=${prepared.cached ? 'yes' : 'no'} format=${prepared.format || (prepared.pcm ? 'pcm' : 'n/a')}`);
          } catch (err) {
            log(`voice-greet warn: play failed user=${job.userId}: ${err.message}`);
          } finally {
            queuedUsers.delete(job.userId);
            if (currentJob === job) currentJob = null;
            try { fs.unlinkSync(tmp); } catch { /* ignore */ }
          }
        }
      } finally {
        runPromise = null;
        // eslint-disable-next-line no-unsafe-finally -- enchaîne volontairement le travail suivant de la file
        if (queue.length) return runQueue();
        if (typeof opts.onQueueIdle === 'function') {
          try { opts.onQueueIdle(); } catch { /* ignore */ }
        }
      }
    })();
    return runPromise;
  }

  async function debugSpeak(text, { maxChars = TTS_MAX_CHARS } = {}) {
    try {
      if (!findFfmpeg()) return { ok: false, reason: 'no-ffmpeg' };
      const ctx = opts.getSpeakContext ? opts.getSpeakContext() : null;
      if (!ctx?.guild || !ctx?.channel) return { ok: false, reason: 'bot-not-in-voice' };
      const ready = await ensureAudio(ctx.guild, ctx.channel, { force: true });
      if (!ready) return { ok: false, reason: 'audio-not-ready' };
      const phrase = String(text || TTS_TEST_PHRASE).slice(0, maxChars);
      queue.push({
        userId: 'debug-test',
        guildId: ctx.guild.id,
        channelId: ctx.channel.id,
        text: phrase,
        isBot: false,
      });
      log(`voice-greet queued user=debug-test q=${queue.length}`);
      await runQueue();
      const stats = lastPlayStats && lastPlayStats.userId === 'debug-test' ? lastPlayStats : null;
      return { ok: true, ...(stats || {}) };
    } catch (err) {
      log(`voice-greet warn: debugSpeak: ${err.message}`);
      return { ok: false, reason: 'error' };
    }
  }


  async function prewarm() {
    const bin = findFfmpeg();
    if (!bin) {
      log('voice-greet warn: prewarm skipped, no ffmpeg');
      return { ok: false, reason: 'no-ffmpeg' };
    }
    // The probe below already loads the ffmpeg binary. A separate lavfi run only
    // added memory pressure (swap, ~12 s) on the 256MB machine at boot.
    const tProbe = Date.now();
    const output = await probeFfmpegOutput(bin);
    const probeMs = Date.now() - tProbe;
    const pipeline = warmAudioPipeline(output ? { command: bin, output } : null);
    try {
      const wipe = wipeStaleTtsCache(cacheDir);
      if (wipe.wiped) {
        log(`voice-greet cache wipe old_tag=${wipe.prev || 'none'} new_tag=${wipe.tag} files=${wipe.files}`);
      }
      const r = await withTtsLock(() => ensureCachedAudio(TTS_TEST_PHRASE, { ttsFn, ttsMs, cacheDir }));
      const vs = edgeTts.voiceSettings();
      log(`voice-greet prewarm ready probe_ms=${probeMs} pipeline_ms=${pipeline.ms} info_ms=${pipeline.info_ms} resource_ms=${pipeline.resource_ms} tts_ms=${r.ttsMs} transcode_ms=${r.transcodeMs} cached=${r.cached ? 'yes' : 'no'} format=${r.format || 'ogg-opus'} engine=${r.engine || 'edge'} voice=${vs.voice} pitch=${vs.pitch} rate=${vs.rate}`);
      return { ok: true, pipeline_ms: pipeline.ms, tts_ms: r.ttsMs, transcode_ms: r.transcodeMs, cached: r.cached, format: r.format };
    } catch (err) {
      log(`voice-greet warn: prewarm: ${err.message} pipeline_ms=${pipeline.ms}`);
      return { ok: false, reason: 'error', pipeline_ms: pipeline.ms };
    }
  }

  function handleVoiceStateUpdate(oldState, newState) {
    if (!enabled) return { ok: false, reason: 'disabled' };
    try {
      const guild = newState?.guild || oldState?.guild;
      if (!guild) return { ok: false, reason: 'no-guild' };
      const botId = opts.getBotId ? opts.getBotId() : null;
      const userId = newState?.id || oldState?.id;
      const newChannelId = newState?.channelId || null;
      const oldChannelId = oldState?.channelId || null;
      const botChannelId = botChannel(guild);
      const channel = newChannelId ? guild.channels?.cache?.get(newChannelId) : null;
      const join = joinedAt.get(guild.id);
      const now = nowFn();
      const decision = shouldGreet({
        botId,
        botChannelId,
        userId,
        oldChannelId,
        newChannelId,
        channelType: channel?.type,
        now,
        joinedAt: join && join.channelId === botChannelId ? join.at : 0,
        graceMs,
        cooldownUntil: newChannelId ? (cooldownUntil.get(cooldownKey(userId, newChannelId)) || 0) : 0,
        queueUserIds: queuedUsers,
      });
      const channelChanged = oldChannelId !== newChannelId;
      const relevant = oldChannelId === botChannelId || newChannelId === botChannelId || channelChanged;
      if (!decision.ok) {
        if (decision.reason === 'already-queued' && newChannelId) {
          const job = queue.find((j) => j.userId === userId && j.guildId === guild.id)
            || (currentJob && currentJob.userId === userId && currentJob.guildId === guild.id ? currentJob : null);
          if (job && job.channelId !== newChannelId) {
            const prevChan = job.channelId;
            job.channelId = newChannelId;
            job.arrivedAt = now;
            job.botAlreadyIn = botChannelId === newChannelId;
            log(`voice-greet retarget user=${userId} old=${oldChannelId || 'none'} from=${prevChan} new=${newChannelId}`);
            return { ok: true, retargeted: true };
          }
        }
        // Mute/deaf/video/stream updates in the bot's channel are extremely
        // common; logging them floods stdout on a 256MB machine and buries
        // text-reply logs. Other skip reasons in a relevant channel stay logged.
        if (relevant && decision.reason !== 'no-channel-change') {
          log(`voice-greet skip user=${userId} old=${oldChannelId || 'none'} new=${newChannelId || 'none'} botchan=${botChannelId || 'none'} reason=${decision.reason}`);
        }
        return decision;
      }
      if (!ffmpegAvailable()) {
        log(`voice-greet skip user=${userId} old=${oldChannelId || 'none'} new=${newChannelId || 'none'} reason=no-ffmpeg`);
        return { ok: false, reason: 'no-ffmpeg' };
      }
      const member = newState?.member || oldState?.member || guild.members?.cache?.get(userId);
      const user = member?.user || newState?.member?.user;
      const rawName = member?.displayName || user?.globalName || user?.username || 'toi';
      const name = cleanName(rawName);
      const prevSeen = lastGreetAt(userId);
      const picked = pickPhrase(name, lastPhrase.get(userId), {
        userId,
        now,
        absentMs: prevSeen ? now - prevSeen : null,
      });
      markGreeted(userId, now);
      lastPhrase.set(userId, picked.text);
      if (queue.length >= maxQueue) {
        log(`voice-greet skip user=${userId} old=${oldChannelId || 'none'} new=${newChannelId || 'none'} reason=queue-full`);
        return { ok: false, reason: 'queue-full' };
      }
      // Cooldown (off by default) is armed only after a successful play, not when we merely queue.
      queuedUsers.add(userId);
      queue.push({
        userId,
        guildId: guild.id,
        channelId: newChannelId,
        text: picked.text,
        isBot: Boolean(user?.bot || member?.user?.bot),
        arrivedAt: now,
        botAlreadyIn: botChannelId === newChannelId,
      });
      const follow = botChannelId && botChannelId !== newChannelId ? 'yes' : 'no';
      log(`voice-greet queued user=${userId} bot=${user?.bot ? 'yes' : 'no'} q=${queue.length} old=${oldChannelId || 'none'} new=${newChannelId || 'none'} botchan=${botChannelId || 'none'} from_move=${oldChannelId && oldChannelId !== newChannelId ? 'yes' : 'no'} follow=${follow}`);
      setTimeout(() => { runQueue().catch((err) => log(`voice-greet warn: queue: ${err.message}`)); }, 0).unref?.();
      return { ok: true, text: picked.text, name };
    } catch (err) {
      log(`voice-greet warn: handle failed: ${err.message}`);
      return { ok: false, reason: 'error' };
    }
  }


  function namesIndexPath() {
    return path.join(cacheDir, 'names.json');
  }

  function loadNamesIndex() {
    try {
      const raw = JSON.parse(fs.readFileSync(namesIndexPath(), 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch {
      return {};
    }
  }

  function saveNamesIndex(map) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const dest = namesIndexPath();
      const tmp = `${dest}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(map));
      fs.renameSync(tmp, dest);
    } catch { /* ignore */ }
  }

  async function seedPrefetchQueue() {
    const scan = await scanCacheDir(cacheDir);
    // Everything below is synchronous: the queue is swapped in one go.
    const members = opts.getPrefetchMembers ? (opts.getPrefetchMembers() || []) : [];
    const voiceIds = new Set(members.filter((m) => m.inVoice).map((m) => String(m.userId)));
    const recentIds = new Set((opts.getRecentUserIds ? opts.getRecentUserIds() : []) || []);
    const plan = buildPrefetchPlan(members, { voiceIds, recentIds, cacheDir, scan });
    const existing = prefetchQueue.slice();
    prefetchQueue = [];
    prefetchQueuedKeys.clear();
    for (const job of existing.concat(plan.jobs)) {
      const key = cacheKey(job.text);
      if (hasCachedClip(job.text, { cacheDir, scan })) continue;
      if (prefetchQueuedKeys.has(key)) continue;
      prefetchQueuedKeys.add(key);
      prefetchQueue.push(job);
    }
    prefetchStats.members = plan.members;
    prefetchStats.total = plan.total;
    return { ...plan, queued: prefetchQueue.length, disk: { bytes: scan.bytes, files: scan.files } };
  }

  function prefetchMember(member, { front = true } = {}) {
    if (!enabled || !prefetchOn || !member || !member.userId) return { ok: false, reason: 'off' };
    const name = cleanName(member.name || member.displayName || '');
    const index = loadNamesIndex();
    const uid = String(member.userId);
    const prev = index[uid];
    if (prev && prev !== name) {
      const staleKeys = new Set();
      for (const clip of greetingTextsForName(prev, member.userId)) {
        const key = cacheKey(clip.text);
        staleKeys.add(key);
        try { fs.unlinkSync(cachedOggPath(clip.text, { cacheDir })); } catch { /* ignore */ }
        prefetchQueuedKeys.delete(key);
      }
      prefetchQueue = prefetchQueue.filter((job) => !staleKeys.has(cacheKey(job.text)));
      log(`voice-greet prefetch rename user=${uid} old=${prev} new=${name}`);
    }
    if (name) {
      index[uid] = name;
      saveNamesIndex(index);
    }
    let added = 0;
    const newJobs = [];
    for (const clip of greetingTextsForName(name, member.userId)) {
      const key = cacheKey(clip.text);
      if (hasCachedClip(clip.text, { cacheDir })) continue;
      if (prefetchQueuedKeys.has(key)) continue;
      prefetchQueuedKeys.add(key);
      newJobs.push({ userId: member.userId, isBot: Boolean(member.isBot), ...clip });
      added += 1;
    }
    if (front) prefetchQueue.unshift(...newJobs);
    else prefetchQueue.push(...newJobs);
    if (added) log(`voice-greet prefetch enqueue user=${uid} name=${name} missing=${added} front=${front ? 'yes' : 'no'}`);
    if (added && !prefetchRunning) {
      startPrefetch().catch((err) => log(`voice-greet prefetch warn: ${err.message}`));
    }
    return { ok: true, added };
  }

  async function startPrefetch() {
    if (!enabled || !prefetchOn) return { ok: false, reason: 'off' };
    if (prefetchRunning) {
      const seeded = await seedPrefetchQueue();
      return { ok: true, reason: 'already', ...seeded };
    }
    prefetchStopped = false;
    prefetchRunning = true;
    prefetchStats.startedAt = nowFn();
    const wipe = wipeStaleTtsCache(cacheDir);
    if (wipe.wiped) {
      log(`voice-greet cache wipe old_tag=${wipe.prev || 'none'} new_tag=${wipe.tag} files=${wipe.files}`);
    }
    prefetchStats.generated = 0;
    prefetchStats.failed = 0;
    const plan = await seedPrefetchQueue();
    const index = loadNamesIndex();
    const members = opts.getPrefetchMembers ? (opts.getPrefetchMembers() || []) : [];
    for (const member of members) {
      const n = cleanName(member.name || member.displayName || '');
      if (n) index[String(member.userId)] = n;
    }
    saveNamesIndex(index);
    const disk = plan.disk;
    const etaMs = plan.queued > 0 ? Math.round(plan.queued * (1200 + Math.max(0, prefetchGapMs))) : 0;
    log(`voice-greet prefetch start members=${plan.members} clips=${plan.total} cached=${plan.cached} missing=${plan.queued} bytes=${disk.bytes} files=${disk.files} gap_ms=${prefetchGapMs} eta_ms=${etaMs}`);
    const memStart = preloadClipsForMembers(members, { cacheDir });
    if (memStart.people) {
      log(`voice-greet mem-preload people=${memStart.people} loaded=${memStart.loaded} entries=${memStart.entries} bytes=${memStart.bytes}`);
    }
    const run = (async () => {
      let lastLog = nowFn();
      let consecFail = 0;
      let rescanned = false;
      try {
        while (!prefetchStopped) {
          if (!prefetchQueue.length) {
            if (!rescanned) {
              rescanned = true;
              await seedPrefetchQueue();
              if (prefetchQueue.length) continue;
            }
            const diskDone = await scanCacheDir(cacheDir);
            const elapsed = nowFn() - prefetchStats.startedAt;
            log(`voice-greet prefetch complete members=${prefetchStats.members} clips=${prefetchStats.total} generated=${prefetchStats.generated} cached=${Math.max(0, prefetchStats.total - prefetchStats.generated - prefetchStats.failed)} failed=${prefetchStats.failed} elapsed_ms=${elapsed} bytes=${diskDone.bytes} files=${diskDone.files}`);
            const live = opts.getPrefetchMembers ? (opts.getPrefetchMembers() || []) : members;
            const memDone = preloadClipsForMembers(live, { cacheDir });
            if (memDone.people) {
              log(`voice-greet mem-preload people=${memDone.people} loaded=${memDone.loaded} entries=${memDone.entries} bytes=${memDone.bytes}`);
            }
            break;
          }
          if (queue.length || currentJob) {
            await new Promise((resolve) => setTimeout(resolve, 400));
            continue;
          }
          const job = prefetchQueue.shift();
          if (!job) continue;
          if (hasCachedClip(job.text, { cacheDir })) continue;
          try {
            await withTtsLock(() => ensureCachedAudio(job.text, { ttsFn, ttsMs, cacheDir }));
            prefetchStats.generated += 1;
            consecFail = 0;
            rescanned = false;
          } catch (err) {
            prefetchStats.failed += 1;
            consecFail += 1;
            log(`voice-greet prefetch warn: user=${job.userId} phrase=${job.index} ${err.message}`);
            await new Promise((resolve) => setTimeout(resolve, Math.min(15_000, 1500 * consecFail)));
          }
          const now = nowFn();
          if (prefetchStats.generated > 0 && (prefetchStats.generated % 25 === 0 || now - lastLog >= 30_000)) {
            lastLog = now;
            const left = prefetchQueue.length;
            const elapsed = now - prefetchStats.startedAt;
            const eta = prefetchStats.generated > 0 ? Math.round((elapsed / prefetchStats.generated) * left) : 0;
            const diskNow = await scanCacheDir(cacheDir);
            log(`voice-greet prefetch progress generated=${prefetchStats.generated} failed=${prefetchStats.failed} left=${left} elapsed_ms=${elapsed} eta_ms=${eta} bytes=${diskNow.bytes}`);
          }
          if (prefetchGapMs > 0) await new Promise((resolve) => setTimeout(resolve, prefetchGapMs));
        }
      } finally {
        prefetchRunning = false;
      }
    })();
    run.catch((err) => {
      prefetchRunning = false;
      log(`voice-greet prefetch warn: ${err.message}`);
    });
    return { ok: true, members: plan.members, clips: plan.total, cached: plan.cached, missing: plan.queued, eta_ms: etaMs };
  }

  function heldChannel(guildId) {
    if (!guildId) return null;
    if (currentJob && currentJob.guildId === guildId) return currentJob.channelId;
    const queued = queue.find((j) => j.guildId === guildId);
    return queued ? queued.channelId : null;
  }

  return {
    enabled,
    cooldownMs,
    graceMs,
    delayMs,
    markJoined,
    leave,
    shutdown,
    ensureAudio,
    handleVoiceStateUpdate,
    debugSpeak,
    prewarm,
    heldChannel,
    startPrefetch,
    prefetchMember,
    preloadInVoice: () => preloadClipsForMembers(opts.getPrefetchMembers ? (opts.getPrefetchMembers() || []) : [], { cacheDir }),
    // test helpers
    _queue: queue,
    _cooldownUntil: cooldownUntil,
    _runQueue: runQueue,
    prefetchStatus: () => ({ running: prefetchRunning, missing: prefetchQueue.length, members: prefetchStats.members, total: prefetchStats.total, failed: prefetchStats.failed }),
    _prefetchState: () => ({ queue: prefetchQueue, running: prefetchRunning, stopped: prefetchStopped, stats: prefetchStats }),
  };
}

module.exports = {
  GREETINGS,
  HARD_GREETINGS,
  ONIREZ_GREETINGS,
  PROTEGE_GREETINGS,
  TARGETED_GREETINGS,
  NIGHT_GREETINGS,
  ABSENCE_GREETINGS,
  customPhrasesFor,
  contextPool,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_GRACE_MS,
  DEFAULT_DELAY_MS,
  playWaitMs,
  cleanName,
  fillPhrase,
  pickPhrase,
  shouldGreet,
  cooldownKey,
  fetchTtsMp3,
  fetchGoogleTtsMp3,
  cacheKey,
  ttsEngineForced,
  hasFfmpeg,
  findFfmpeg,
  transcodeToPcm,
  transcodeToOggOpus,
  ensureCachedAudio,
  cachedOggPath,
  hasCachedClip,
  scanCacheDir,
  greetingTextsForName,
  prefetchPriority,
  buildPrefetchPlan,
  withTtsLock,
  wipeStaleTtsCache,
  TTS_TEST_PHRASE,
  flagOn,
  rememberOgg,
  resetOggMemCache,
  oggMemStats,
  preloadClipsForName,
  preloadClipsForMembers,
  warmAudioPipeline,
  probeFfmpegOutput,
  createVoiceGreeter,
};
