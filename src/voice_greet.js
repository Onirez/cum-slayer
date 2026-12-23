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
const { Readable } = require('stream');
const edgeTts = require('./edge_tts');
const {
  GREETINGS, HARD_GREETINGS, ONIREZ_GREETINGS, PROTEGE_GREETINGS, TARGETED_GREETINGS, NIGHT_GREETINGS, ABSENCE_GREETINGS, customPhrasesFor, contextPool, cleanName, fillPhrase, pickPhrase,
} = require('./voice_phrases');
const {
  DEFAULT_TTS_MS, TTS_MAX_CHARS, fetchTtsMp3, fetchGoogleTtsMp3, defaultCacheDir, flagOn, hasFfmpeg, findFfmpeg, rememberOgg, resetOggMemCache, oggMemStats, transcodeToPcm, transcodeToOggOpus, withTtsLock, ensureCachedAudio, probeFfmpegOutput, warmAudioPipeline, wipeStaleTtsCache, scanCacheDir, buildPrefetchPlan, buildPrefetchPlanAsync, pruneOrphanClips, preloadVoiceModules, prefetchPriority, cacheKey, hasCachedClip, greetingTextsForName, cachedOggPath, preloadClipsForMembers, ttsEngineForced,
} = require('./voice_audio');

const DEFAULT_COOLDOWN_MS = 0;
const DEFAULT_GRACE_MS = 8_000;
const DEFAULT_CONNECT_MS = 20_000;
const DEFAULT_PLAY_MS = 30_000;
const DEFAULT_MAX_QUEUE = 6;
const DEFAULT_DELAY_MS = 1_000;
// Saluts à répétition (demandé par le créateur le 23 déc. 2026, après un bot qui changeait de salon toutes les 3 s) : après
// REPEAT_MAX saluts à la même personne en REPEAT_WINDOW_MS, plus aucun tant qu'elle n'est pas restée REPEAT_CALM_MS sans bouger.
const REPEAT_MAX = 5;
const REPEAT_WINDOW_MS = 5 * 60_000;
const REPEAT_CALM_MS = 10 * 60_000;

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
const TTS_TEST_PHRASE = 'Test audio. Un, deux, trois.';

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
  const repeats = new Map(); // userId -> { greets: [ts], muted, last (dernière arrivée une fois muted) }
  function repeating(userId, arrived, now) {
    const r = repeats.get(userId);
    if (!r) return false;
    if (r.muted && now - r.last >= REPEAT_CALM_MS) { repeats.delete(userId); return false; }
    if (!r.muted) {
      r.greets = r.greets.filter((t) => now - t < REPEAT_WINDOW_MS);
      if (!arrived || r.greets.length < REPEAT_MAX) return false;
      r.muted = true;
      log(`voice-greet muted user=${userId} greets=${REPEAT_MAX} until_calm_ms=${REPEAT_CALM_MS}`);
    }
    if (arrived) r.last = now;
    return true;
  }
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
  let planNames = null; // fichiers des phrases du dernier plan, gardés par pruneOrphans()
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
    if (!queue.length) return Promise.resolve(); // file vide : runPromise resterait posé, et plus aucun salut ne partirait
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
      // Une seule ligne au journal quand la personne passe en silence, rien pour ses allées et venues suivantes.
      if (userId !== botId && repeating(userId, Boolean(newChannelId) && newChannelId !== oldChannelId, now)) return { ok: false, reason: 'repeat' };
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
      if (!repeats.has(userId)) repeats.set(userId, { greets: [], muted: false, last: now });
      repeats.get(userId).greets.push(now);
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
    const members = opts.getPrefetchMembers ? (opts.getPrefetchMembers() || []) : [];
    const voiceIds = new Set(members.filter((m) => m.inVoice).map((m) => String(m.userId)));
    const recentIds = new Set((opts.getRecentUserIds ? opts.getRecentUserIds() : []) || []);
    const plan = await buildPrefetchPlanAsync(members, { voiceIds, recentIds, cacheDir, scan });
    // Everything below is synchronous: the queue is swapped in one go (jobs added meanwhile are kept).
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
    planNames = plan.names;
    return { ...plan, queued: prefetchQueue.length, disk: { bytes: scan.bytes, files: scan.files } };
  }

  // Seulement si la liste des membres est complète (sinon les clips des absents de la liste seraient effacés).
  async function pruneOrphans() {
    if (!planNames || !(opts.isMemberListComplete && opts.isMemberListComplete())) return;
    const keep = new Set(planNames);
    keep.add(path.basename(cachedOggPath(TTS_TEST_PHRASE, { cacheDir })));
    const r = await pruneOrphanClips(cacheDir, keep, opts.pruneMinAgeMs != null ? { minAgeMs: opts.pruneMinAgeMs } : {});
    if (r.files) log(`voice-greet prune orphan clips files=${r.files} bytes=${r.bytes} kept=${keep.size}`);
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
      // La file vient d'être remplie : on ne la recalcule qu'après avoir généré quelque chose.
      let rescanned = true;
      let diskDone = disk;
      try {
        while (!prefetchStopped) {
          if (!prefetchQueue.length) {
            if (!rescanned) {
              rescanned = true;
              diskDone = (await seedPrefetchQueue()).disk;
              if (prefetchQueue.length) continue;
            }
            const elapsed = nowFn() - prefetchStats.startedAt;
            log(`voice-greet prefetch complete members=${prefetchStats.members} clips=${prefetchStats.total} generated=${prefetchStats.generated} cached=${Math.max(0, prefetchStats.total - prefetchStats.generated - prefetchStats.failed)} failed=${prefetchStats.failed} elapsed_ms=${elapsed} bytes=${diskDone.bytes} files=${diskDone.files}`);
            // Nouveaux clips sur le disque : on recharge la mémoire (rien de neuf : elle est déjà prête depuis le départ).
            if (prefetchStats.generated > 0) {
              const live = opts.getPrefetchMembers ? (opts.getPrefetchMembers() || []) : members;
              const memDone = preloadClipsForMembers(live, { cacheDir });
              if (memDone.people) {
                log(`voice-greet mem-preload people=${memDone.people} loaded=${memDone.loaded} entries=${memDone.entries} bytes=${memDone.bytes}`);
              }
            }
            await pruneOrphans().catch((err) => log(`voice-greet prune warn: ${err.message}`));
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
  REPEAT_MAX,
  REPEAT_WINDOW_MS,
  REPEAT_CALM_MS,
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
  buildPrefetchPlanAsync,
  pruneOrphanClips,
  preloadVoiceModules,
  withTtsLock,
  wipeStaleTtsCache,
  TTS_TEST_PHRASE,
  flagOn,
  rememberOgg,
  resetOggMemCache,
  oggMemStats,
  preloadClipsForMembers,
  warmAudioPipeline,
  probeFfmpegOutput,
  createVoiceGreeter,
};

