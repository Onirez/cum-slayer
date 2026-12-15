'use strict';

/**
 * Discord gateway bridge: forwards triggers to an AI routine webhook.
 * Secrets (DISCORD_BOT_TOKEN, ROUTINE_WEBHOOK_URL, ROUTINE_WEBHOOK_KEY, optional ROUTINE_WEBHOOK_FAST_URL / ROUTINE_WEBHOOK_FAST_KEY) are
 * read from the environment only and must never be logged or written to disk.
 */

const { Client, GatewayIntentBits, Partials, ActivityType, PermissionFlagsBits } = require('discord.js');
const { snowflakeMs } = require('./lib');
const mediaPrefetch = require('./media_prefetch');
const webhookRoute = require('./webhook_route');
const shadowOpenRouter = require('./shadow_openrouter');
const modelSwitchMod = require('./model_switch');
const { loadSwitchConversation } = require('./switch_context');
const modelProvenanceMod = require('./model_provenance');
// Voice presence used to be raw gateway op 4 only (no @discordjs/voice),
// because a TLS hang on the dev box plus the library's retry loop were
// suspected in a past freeze. Greetings now use @discordjs/voice, with a
// short connect timeout and a silent op-4 fallback if audio cannot start.
const fs = require('fs');
const path = require('path');
// Discord Agent Rules (AGENTS.md): scope, explicit mentions, DM interactions.
const scope = require('./scope');
const { AGENTS_CATEGORY_ID } = scope;
const roast = require('./roast');
const userMem = require('./usermem');
const dataDelete = require('./data_delete');
// Hall of Fame (site): scored from members' reactions/replies to the bot's messages. Off by default.
const HALL_OF_FAME = ['1', 'on', 'true'].includes(String(process.env.HALL_OF_FAME || 'off').toLowerCase());
const SITE_MEMBERS_EXPORT = ['1', 'on', 'true'].includes(String(process.env.SITE_MEMBERS_EXPORT || 'off').toLowerCase());
const images = require('./images');
const restart = require('./restart');
const silenceMod = require('./silence');
const slash = require('./slash');
const lifetime = require('./lifetime');
const statsRender = require('./stats_render');
const followMod = require('./follow');
const repliedMod = require('./replied');
const rafaleMod = require('./rafale');
const webhookPayload = require('./webhook_payload');
const rafaleState = new rafaleMod.Rafale();
const voiceGreet = require('./voice_greet');
const voiceLeaveDm = require('./voice_leave_dm');
const autoVoicePolicy = require('./auto_voice_policy');
const config = require('./config');
const dataIo = require('./data_io');
const pgStore = require('./pg_store');
const loopStall = require('./loop_stall');
const voiceContext = require('./voice_context');
const protegeMod = require('./protege');
const rappelMod = require('./rappel');
const annivMod = require('./anniv');
const { PRESENCE_TZ, parisDateKey, zonedTimeToUtc, parisDayNumber, msUntilNextParisMidnight, seededShuffle, pickOnlineStatus } = require('./paris_time');
const CREATOR_USER_ID = config.CREATOR_ID;
const followSessions = new followMod.FollowSessions({
  enabled: config.FOLLOW,
  windowMs: config.FOLLOW_WINDOW_MS,
  maxPerWindow: config.FOLLOW_MAX_PER_WINDOW,
  debounceMs: config.FOLLOW_DEBOUNCE_MS,
  hourlyMax: config.FOLLOW_HOURLY_MAX,
  hourlyMs: config.FOLLOW_HOURLY_MS,
});

const DATA_DIR = config.DATA_DIR;
// Admin logs page: keep stdout/stderr lines on the volume, secrets masked (LOG_STORE=off disables).
const logStore = String(process.env.LOG_STORE || 'on').trim().toLowerCase() === 'off'
  ? null
  : require('./log_store').createLogStore({ dir: path.join(DATA_DIR, 'logs'), historyFile: path.join(DATA_DIR, 'log_history.json') });
if (logStore) {
  logStore.start();
  require('./log_store').teeStdio(logStore);
  // process.exit (watchdog, crash) : sans ça les dernières lignes, dont la raison, sont perdues.
  process.on('exit', () => logStore.stop());
}
const healthLog = require('./health_log').createHealthLog({ file: path.join(DATA_DIR, 'health_events.json') });
const MEMORY_DIR = config.MEMORY_DIR;
const SKILLS_FILE = config.SKILLS_FILE;
const TRIGGERS_FILE = config.TRIGGERS_FILE;
const STATUSES_FILE = config.STATUSES_FILE;
const STATUS_OVERRIDE_FILE = config.STATUS_OVERRIDE_FILE;
const GATEWAY_OFF = /^(0|false|no|off)$/i.test(String(process.env.DISCORD_GATEWAY || '').trim());
const PRESENCE_SEED = 0xC0451A11;
const PRESENCE_TYPES = new Set(['Playing', 'Listening', 'Watching', 'Competing', 'Custom']);
const PRESENCE_LABELS = {
  Playing: 'Joue à',
  Listening: 'Écoute',
  Watching: 'Regarde',
  Competing: 'Participe à',
  Custom: 'Statut',
};
const GUILD_INFO_TTL_MS = 5 * 60 * 1000;
const TYPING_INTERVAL_MS = 8_000;
const TYPING_MAX_MS = 180_000;
const RECENT_LIMIT = 10;
const CONTENT_TRUNCATE = 1_500;
const PAYLOAD_MAX_CHARS = 80_000;
const USERMEM_ENABLED = !['0', 'false', 'no', 'off'].includes(
  String(process.env.USERMEM ?? 'on').trim().toLowerCase(),
);
const USERMEM_AUTHOR_LIMIT = Number(process.env.USERMEM_AUTHOR_LIMIT || 15);
const USERMEM_OTHER_LIMIT = Number(process.env.USERMEM_OTHER_LIMIT || 6);
const USERMEM_THROWBACK = !['0', 'false', 'no', 'off'].includes(
  String(process.env.USERMEM_THROWBACK ?? 'on').trim().toLowerCase(),
);
const THROWBACK_HINT = 'Vieux message de cette personne, remonté au hasard (rare). Tu PEUX t\'en servir pour un callback ou une pique si ça colle naturellement à la conversation ; sinon ignore-le complètement.';
const USERMEM_HINT = 'Contexte de fond. À utiliser rarement : seulement si ça rend la réponse plus juste (callback précis, comprendre de quoi la personne parle). Ne jamais réciter ni lister ce qui est su.';

const USER_COOLDOWN_MS = config.USER_COOLDOWN_MS;
const GLOBAL_WINDOW_MS = config.GLOBAL_WINDOW_MS;
const GLOBAL_MAX = config.GLOBAL_MAX;
const WEBHOOK_TIMEOUT_MS = config.WEBHOOK_TIMEOUT_MS;
const BOT_APP_ID = config.BOT_APP_ID;
const ALLOW_DMS = config.ALLOW_DMS;
const AUTO_VOICE = config.AUTO_VOICE;
const AUTO_VOICE_DEBOUNCE_MS = config.AUTO_VOICE_DEBOUNCE_MS;
const AUTO_VOICE_RESYNC_MS = config.AUTO_VOICE_RESYNC_MS;
const AUTO_VOICE_RETURN_MS = config.AUTO_VOICE_RETURN_MS;
const AUTO_VOICE_LEAVE_RETURN_MS = config.AUTO_VOICE_LEAVE_RETURN_MS;
const VOICE_GREET = config.VOICE_GREET;
const VOICE_GREET_COOLDOWN_MS = config.VOICE_GREET_COOLDOWN_MS;
const VOICE_GREET_GRACE_MS = config.VOICE_GREET_GRACE_MS;
const VOICE_GREET_DELAY_MS = config.VOICE_GREET_DELAY_MS;
const VOICE_CHANNEL_TYPE = 2;
const STAGE_CHANNEL_TYPE = 13;
const VOICE_TYPES = new Set([VOICE_CHANNEL_TYPE, STAGE_CHANNEL_TYPE]);

/** Is this guild channel (or thread) inside the AGENTS category? */
function channelInAgents(guild, channelId) {
  if (!guild || !channelId) return false;
  return scope.isInAgents(String(channelId), (id) => {
    const c = guild.channels.cache.get(id);
    return c ? { id: c.id, type: c.type, parent_id: c.parentId || null } : null;
  });
}

const allowedGuilds = new Set(config.ALLOWED_GUILDS);
let hallOfFame = null;
let hallStore = null;
function getHallStore() {
  hallStore ??= require('./halloffame').createHallOfFame({
    file: process.env.HOF_FILE, selfId: config.BOT_APP_ID, optedOut: (id) => userMem.isOptedOut(id),
  });
  return hallStore;
}

const botAliases = config.BOT_ALIASES.slice();

const userCooldowns = new Map(); // userId -> last trigger ts
let lastRestartAt = 0;
const botLoopGuard = new scope.BotLoopGuard({
  maxPerWindow: config.BOT_LOOP_MAX,
  idleMs: config.BOT_LOOP_IDLE_MS,
  authorCooldownMs: config.BOT_AUTHOR_COOLDOWN_MS,
});
// Pre-filter: after N forwarded bot messages addressed to us with no human in
// between, drop further bot messages in that channel until a human speaks.
const botClashCap = new scope.BotClashCap({ max: 5 });
const globalHits = []; // timestamps of recent triggers
const typingLoops = new Map(); // channelId -> { interval, timeout }
const silence = new silenceMod.ConversationSilence();

function truncate(text, max) {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max) : s;
}

function stopTypingLoop(channelId) {
  const loop = typingLoops.get(channelId);
  if (!loop) return;
  clearInterval(loop.interval);
  clearTimeout(loop.timeout);
  typingLoops.delete(channelId);
  loop.signal?.removeEventListener('abort', loop.cancel);
}

function startTypingLoop(channel, signal) {
  if (signal?.aborted) return;
  const channelId = channel.id;
  stopTypingLoop(channelId);
  const ping = () => {
    channel.sendTyping().catch((err) => {
      log(`warn: sendTyping failed in channel ${channelId}: ${err.message}`);
    });
  };
  ping();
  const interval = setInterval(ping, TYPING_INTERVAL_MS);
  if (typeof interval.unref === 'function') interval.unref();
  const timeout = setTimeout(() => stopTypingLoop(channelId), TYPING_MAX_MS);
  if (typeof timeout.unref === 'function') timeout.unref();
  const cancel = () => stopTypingLoop(channelId);
  typingLoops.set(channelId, { interval, timeout, signal, cancel });
  signal?.addEventListener('abort', cancel, { once: true });
}

function stopAllTypingLoops() {
  for (const channelId of [...typingLoops.keys()]) stopTypingLoop(channelId);
}

function stopConversation(channelId) {
  silence.stop(channelId);
  stopTypingLoop(channelId);
  followSessions.closeChannel(channelId);
  rafaleState.stop(channelId);
}

function readMemoryFile(userId) {
  const file = path.join(MEMORY_DIR, `${userId}.json`);
  try {
    if (!dataIo.exists(file)) {
      return { userId, memoryText: null, updatedAt: null };
    }
    const mem = dataIo.readJson(file, null);
    if (mem === null) throw new Error('unreadable memory file');
    return {
      userId,
      memoryText: mem.memoryText ? truncate(mem.memoryText, 2000) : null,
      updatedAt: mem.updatedAt || null,
    };
  } catch (err) {
    log(`warn: failed to read memory for user ${userId}: ${err.message}`);
    return { userId, memoryText: null, updatedAt: null };
  }
}

function loadActiveSkills() {
  return protegeMod.withoutProtectedSkills(readActiveSkills());
}

function readActiveSkills() {
  try {
    if (!dataIo.exists(SKILLS_FILE)) return [];
    const doc = dataIo.readJson(SKILLS_FILE, { skills: [] });
    const skills = Array.isArray(doc.skills) ? doc.skills : [];
    return skills
      .filter((s) => s && !s.deletedAt)
      .map((s) => ({
        id: s.id,
        trigger: truncate(s.trigger || '', 120),
        rule: truncate(s.rule || '', 600),
      }));
  } catch (err) {
    log(`warn: failed to read skills.json: ${err.message}`);
    return [];
  }
}

function collectMentionedUserIds(message, botId) {
  const ids = new Set();
  for (const id of message.mentions.users.keys()) ids.add(id);
  const raw = message.content || '';
  for (const match of raw.matchAll(/<@!?(\d{5,30})>/g)) ids.add(match[1]);
  if (botId) ids.delete(botId);
  ids.delete(message.author.id);
  return [...ids];
}

function loadPrefetchedMemory(message, botId) {
  const mentioned = collectMentionedUserIds(message, botId).map(readMemoryFile);
  return {
    author: readMemoryFile(message.author.id),
    mentioned,
  };
}

/** Per-user context (background) for the author + mentioned/replied users. */
function loadUserContext(message, botId, referenced, trigger) {
  if (!USERMEM_ENABLED || !message.guildId) return null;
  try {
    const author = userMem.contextFor(message.author.id, { limit: USERMEM_AUTHOR_LIMIT, excludeId: message.id, max: 220, role: 'author' });
    if (USERMEM_THROWBACK && trigger && trigger !== 'daily_roast' && trigger !== 'follow') {
      const tb = userMem.maybeThrowback(message.author.id);
      if (tb) {
        author.throwback = { ...tb, hint: THROWBACK_HINT };
        log(`throwback user=${message.author.id} from=${tb.t}`);
      }
    }
    const others = [];
    const seen = new Set([message.author.id, botId].filter(Boolean));
    const add = (id, role) => {
      if (!id || seen.has(id) || others.length >= 3 || !/^\d{5,30}$/.test(id)) return;
      seen.add(id);
      const ctx = userMem.contextFor(id, { limit: USERMEM_OTHER_LIMIT, max: 160, role });
      if (ctx.notes.length || ctx.recent.length) others.push(ctx);
    };
    add(referenced?.author_id, 'replied_to');
    for (const id of collectMentionedUserIds(message, botId)) add(id, 'mentioned');
    return { usage: USERMEM_HINT, author, others };
  } catch (err) {
    log(`warn: user context failed: ${err.message}`);
    return null;
  }
}

/** Champs « protégé » du payload (author_protected / target_protected_gentle), voir src/protege.js. */
function protegeFieldsFor(message, referenced) {
  try {
    const members = client.guilds.cache.get(message.guildId || [...allowedGuilds][0])?.members.cache;
    const namesOf = (id) => {
      const m = members?.get(id);
      return m ? [m.displayName, m.user.username, m.user.globalName] : [];
    };
    return protegeMod.payloadFields({
      authorId: message.author?.id,
      targetIds: [
        ...collectMentionedUserIds(message, client.user?.id),
        referenced?.author_id,
        ...protegeMod.namedTargets(message.content, namesOf),
      ],
    });
  } catch (err) {
    log(`warn: protege fields failed: ${err.message}`);
    return {};
  }
}

function shrinkPayload(payload) {
  return webhookPayload.shrinkPayload(payload);
}

// ---- compact guild info for targeting (cached) ----
const CH_KIND = { 0: 'text', 2: 'voice', 4: 'category', 5: 'announcement', 13: 'stage', 15: 'forum', 16: 'media' };
const guildInfoCache = new Map(); // guildId -> { at, info }

function compactGuildInfo(guildId) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;
  const cached = guildInfoCache.get(guildId);
  let base;
  if (cached && Date.now() - cached.at < GUILD_INFO_TTL_MS) {
    base = cached.info;
  } else {
    const roles = [...guild.roles.cache.values()]
      .filter((r) => r.id !== guild.id && !r.managed)
      .sort((a, b) => b.position - a.position)
      .slice(0, 60)
      .map((r) => (r.permissions.has('Administrator') ? { id: r.id, name: truncate(r.name, 40), admin: true } : { id: r.id, name: truncate(r.name, 40) }));
    const channels = [...guild.channels.cache.values()]
      .filter((c) => c.type in CH_KIND)
      .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
      .slice(0, 80)
      .map((c) => (channelInAgents(guild, c.id) ? { id: c.id, name: truncate(c.name, 40), t: CH_KIND[c.type], agents: true } : { id: c.id, name: truncate(c.name, 40), t: CH_KIND[c.type] }));
    base = { id: guild.id, owner_id: guild.ownerId, roles, channels };
    guildInfoCache.set(guildId, { at: Date.now(), info: base });
  }
  const voice = [...guild.voiceStates.cache.values()]
    .filter((v) => v.channelId)
    .slice(0, 40)
    .map((v) => ({ user_id: v.id, channel_id: v.channelId }));
  const members = [...guild.members.cache.values()]
    .filter((m) => !m.user.bot)
    .slice(0, 150)
    .map((m) => {
      const o = { id: m.id, name: truncate(m.displayName || m.user.username, 32) };
      if (m.user.username && m.user.username !== o.name) o.u = truncate(m.user.username, 32);
      const st = m.presence?.status;
      if (st && st !== 'offline') o.s = st;
      return o;
    });
  return { ...base, voice, members };
}

// Où est l'auteur en vocal, et quels vocaux sont juste au-dessus et en dessous (voir voice_context.js).
function voiceContextOf(guildId, userId) {
  try {
    const guild = guildId ? client.guilds.cache.get(guildId) : null;
    if (!guild) return null;
    return voiceContext.voiceContextFor({
      channels: [...guild.channels.cache.values()],
      voiceStates: [...guild.voiceStates.cache.values()].map((v) => ({ id: v.id, channelId: v.channelId })),
      userId,
    });
  } catch {
    return null;
  }
}

function compactMentions(message, botId) {
  const users = [];
  for (const [id, u] of message.mentions.users) {
    if (id === botId) continue;
    users.push({ id, name: truncate(message.guild?.members?.cache.get(id)?.displayName || u.globalName || u.username || id, 40) });
  }
  const roles = [...message.mentions.roles.values()].map((r) => ({ id: r.id, name: truncate(r.name, 40) }));
  const channels = [...message.mentions.channels.values()].map((c) => ({ id: c.id, name: truncate(c.name || '', 40) }));
  return { users, roles, channels };
}

let triggerList = null;

function recordTrigger(message, trigger, rafaleRec) {
  try {
    // Only the bridge writes triggers.json: load it once, then keep it in memory.
    if (!triggerList) {
      const doc = dataIo.readJson(TRIGGERS_FILE, { triggers: [] });
      triggerList = Array.isArray(doc && doc.triggers) ? doc.triggers : [];
    }
    const list = triggerList;
    list.push({
      message_id: message.id,
      channel_id: message.channelId,
      guild_id: message.guildId || null,
      author_id: message.author.id,
      trigger,
      ...(rafaleRec ? { rafale_started_at: rafaleRec.started_at } : {}),
      at: Date.now(),
    });
    if (list.length > 300) list.splice(0, list.length - 300);
    dataIo.writeJsonAtomic(TRIGGERS_FILE, { triggers: list }, { space: 0 });
  } catch (err) {
    log(`warn: failed to record trigger: ${err.message}`);
  }
  try {
    lifetime.bumpTrigger(trigger);
  } catch (err) {
    log(`warn: failed to bump lifetime trigger: ${err.message}`);
  }
  try {
    scope.recordInteraction(message.author.id, `trigger:${trigger}`);
  } catch (err) {
    log(`warn: failed to record interaction: ${err.message}`);
  }
}

function localTs() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const offMin = -d.getTimezoneOffset();
  const sign = offMin >= 0 ? '+' : '-';
  const abs = Math.abs(offMin);
  const tz = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${ms}${tz}`;
}

function log(message) {
  // Supervisor redirects stdout/stderr to bridge.log; do not also append here.
  console.log(`${localTs()} ${message}`);
}

// Pre-filter drops: one short line each. Printed unless LOG_LEVEL is
// info/warn/error, so they can be silenced without a deploy.
function debug(message) {
  const lvl = String(process.env.LOG_LEVEL || 'debug').toLowerCase();
  if (lvl === 'info' || lvl === 'warn' || lvl === 'error') return;
  console.log(`${localTs()} [debug] ${message}`);
}

function logPayload(payload, startedAt, fetchedAt) {
  const created = snowflakeMs(payload && payload.message_id);
  const lag = created != null ? Math.max(0, startedAt - created) : null;
  log(`${webhookPayload.summarizePayload(payload, { startedAt, lagMs: lag, fetchedAt })}${payload && payload.message_id ? ` message=${payload.message_id}` : ''}`);
}


function webhookConfigured() {
  return Boolean(config.ROUTINE_WEBHOOK_URL && config.ROUTINE_WEBHOOK_KEY);
}

function resolveContent(message) {
  let content = message.content || '';
  for (const [id, user] of message.mentions.users) {
    const name = user.globalName || user.username || id;
    content = content.replace(new RegExp(`<@!?${id}>`, 'g'), `@${name}`);
  }
  for (const [id, role] of message.mentions.roles) {
    const name = role.name || id;
    content = content.replace(new RegExp(`<@&${id}>`, 'g'), `@${name}`);
  }
  for (const [id, channel] of message.mentions.channels) {
    const name = channel.name || id;
    content = content.replace(new RegExp(`<#${id}>`, 'g'), `#${name}`);
  }
  // A video/image-only message has empty text; annotate so it is not "blank".
  return images.annotateEmptyContent(content, message);
}

function authorName(message) {
  return (
    message.member?.displayName ||
    message.author.globalName ||
    message.author.username ||
    'unknown'
  );
}

function fold(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

function stripCodeBlocks(content) {
  return String(content || '').replace(/```[\s\S]*?```|`[^`\n]*`/gu, '');
}

function hasKeyword(content) {
  if (!content) return false;
  const normalized = fold(content);
  return /c[uû]m/i.test(content) || /cum/i.test(normalized);
}

function hasBotAlias(content) {
  const text = fold(stripCodeBlocks(content));
  if (!text || botAliases.length === 0) return false;
  for (const alias of botAliases) {
    const escaped = fold(alias).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    if (!escaped) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'u');
    if (pattern.test(text)) return true;
  }
  return false;
}

function isBotMentioned(message, client) {
  if (!client.user) return false;
  if (message.mentions.users.has(client.user.id)) return true;
  const botRole = message.guild?.members?.me?.roles?.botRole;
  if (botRole && message.mentions.roles.has(botRole.id)) return true;
  for (const role of message.mentions.roles.values()) {
    if (role.tags?.botId === client.user.id) return true;
  }
  return false;
}

function hasExplicitMentionToken(message, botRoleIds) {
  if (!client.user) return false;
  return scope.hasExplicitMention(message.content || '', client.user.id, botRoleIds);
}

async function isReplyToBot(message, client) {
  if (!client.user) return false;
  if (message.mentions.repliedUser?.id === client.user.id) return true;
  const refId = message.reference?.messageId;
  if (!refId) return false;
  try {
    const ref = await message.channel.messages.fetch(refId);
    return ref.author?.id === client.user.id;
  } catch {
    return false;
  }
}

function checkRateLimits(userId) {
  const now = Date.now();
  const last = userCooldowns.get(userId) || 0;
  if (now - last < USER_COOLDOWN_MS) {
    return { ok: false, reason: `user cooldown (${USER_COOLDOWN_MS}ms)` };
  }
  while (globalHits.length && now - globalHits[0] > GLOBAL_WINDOW_MS) {
    globalHits.shift();
  }
  if (globalHits.length >= GLOBAL_MAX) {
    return {
      ok: false,
      reason: `global rate limit (${GLOBAL_MAX} per ${GLOBAL_WINDOW_MS}ms)`,
    };
  }
  return { ok: true };
}

function markTriggered(userId) {
  const now = Date.now();
  userCooldowns.set(userId, now);
  globalHits.push(now);
  if (userCooldowns.size > 2000) {
    for (const [id, ts] of userCooldowns) {
      if (now - ts > USER_COOLDOWN_MS * 2) userCooldowns.delete(id);
    }
  }
}

function toRecentItem(m) {
  // Include message_id and media URLs so the routine can analyse a
  // video/image posted earlier in the channel, not only the current
  // or replied-to message.
  const item = {
    author: authorName(m),
    author_id: m.author?.id || null,
    message_id: m.id || null,
    content: truncate(resolveContent(m), CONTENT_TRUNCATE),
  };
  return images.withMedia(item, m, true);
}

async function recentMessages(message, limit = RECENT_LIMIT) {
  try {
    const fetched = await message.channel.messages.fetch({ limit });
    return [...fetched.values()]
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map(toRecentItem);
  } catch (err) {
    log(`warn: failed to fetch recent messages in channel ${message.channelId}: ${err.message}`);
    return [toRecentItem(message)];
  }
}

async function getReferenced(message) {
  const refId = message.reference?.messageId;
  if (!refId) return null;
  try {
    const ref = await message.channel.messages.fetch(refId);
    const out = {
      message_id: ref.id,
      author_id: ref.author?.id || null,
      author: authorName(ref),
      avatar_url: ref.author ? (ref.author.displayAvatarURL({ size: 1024, extension: 'png' }) || null) : null,
      content: truncate(resolveContent(ref), CONTENT_TRUNCATE),
    };
    return images.withMedia(out, ref, true);
  } catch {
    const user = message.mentions.repliedUser;
    return {
      message_id: refId,
      author_id: user?.id || null,
      author: user ? (user.globalName || user.username || null) : null,
      avatar_url: user && typeof user.displayAvatarURL === 'function' ? (user.displayAvatarURL({ size: 1024, extension: 'png' }) || null) : null,
      content: null,
    };
  }
}

async function getMessageConversation(message) {
  const content = truncate(resolveContent(message), 2000);
  if (!modelSwitch.isActive()) {
    const [referenced, recent] = await Promise.all([getReferenced(message), recentMessages(message)]);
    return { content, referenced, recent };
  }

  const history = await loadSwitchConversation(message, log);
  const toItem = (entry) => ({ ...toRecentItem(entry), author_bot: Boolean(entry.author?.bot) });
  const conversation = {
    content,
    botId: client.user?.id,
    recent: history.recent.map(toItem),
    referenced: history.referenced ? toItem(history.referenced) : null,
    replyChain: history.replyChain.map(toItem),
  };
  // The webhook size limiter edits its payload in place. Keep the separately
  // selected OpenRouter context intact for its first attempt and any fallbacks.
  return {
    content,
    referenced: structuredClone(conversation.referenced),
    recent: structuredClone(conversation.recent.slice(-RECENT_LIMIT)),
    conversation,
  };
}

const webhookOnce = new repliedMod.WebhookOnce();
const modelProvenance = modelProvenanceMod.createModelProvenance({
  creatorId: CREATOR_USER_ID,
  isWhitelisted: (userId) => rafaleState.isWhitelisted(userId),
  file: path.join(DATA_DIR, 'model-provenance.sqlite'),
  log,
});
const openRouterAgent = require('./openrouter_agent').createAgent({
  apiKey: process.env.OPENROUTER_API_KEY?.trim(),
  runTool: (tool, args, stdin, signal) => require('./act_http').runQueuedTool(tool, args, stdin, { ACT_REMOTE_URL: '' }, silence, { signal }),
  imageQuota: require('./openrouter_agent').createImageQuota({ file: path.join(DATA_DIR, 'agent_images.json'), perDay: config.AGENT_IMAGES_PER_DAY }),
  debug: config.AGENT_DEBUG,
  log,
});
const modelSwitch = modelSwitchMod.createModelSwitch({
  apiKey: process.env.OPENROUTER_API_KEY?.trim(),
  agent: openRouterAgent,
  creatorId: CREATOR_USER_ID,
  sendAct: (action, signal) => require('./act_http').runQueuedTool('act', [], JSON.stringify(action), { ACT_REMOTE_URL: '' }, silence, { signal }),
  stateFile: path.join(DATA_DIR, 'model_switch.json'),
  recordReply: modelProvenance.record,
  log,
});

async function postWebhook(payload, conversation, rafaleRec) {
  const rafaleSignal = rafaleRec && rafaleState.signalFor(rafaleRec);
  if (rafaleSignal?.aborted) return false;
  // Claim the source before choosing OpenRouter or a Grok webhook.
  const sourceId = payload && payload.message_id && !payload.interaction_id ? String(payload.message_id) : '';
  const channelId = payload?.interaction_id ? null : payload?.channel_id;
  if (channelId && silence.blocksDelivery(channelId, sourceId)) return false;
  if (sourceId && !webhookOnce.claim(sourceId)) {
    log(`skip webhook POST: message=${sourceId} already sent to a routine`);
    return true;
  }
  const job = channelId ? silence.watch(channelId) : null;
  const signal = rafaleSignal && job ? AbortSignal.any([rafaleSignal, job.signal]) : rafaleSignal || job?.signal;
  try {
    const ok = (await modelSwitch.tryReply(payload, signal, conversation)) ?? await postWebhookOnce(payload, signal);
    if (sourceId && !ok) webhookOnce.release(sourceId);
    return ok;
  } finally {
    job?.finish();
  }
}

async function postWebhookOnce(payload, signal) {
  if (signal?.aborted) return false;
  const fullUrl = config.ROUTINE_WEBHOOK_URL;
  const fullKey = config.ROUTINE_WEBHOOK_KEY;
  const fastUrl = config.ROUTINE_WEBHOOK_FAST_URL;
  const fastKey = config.ROUTINE_WEBHOOK_FAST_KEY;
  const fastConfigured = config.routineWebhookFastConfigured();
  const route = webhookRoute.resolveWebhookTarget({ fastConfigured, payload });
  // Why a message left the fast path (never message text); see fullRouteReason.
  const word = route === 'fast' || !fastConfigured ? null : webhookRoute.fullRouteWord(payload);
  const reason = route === 'fast' ? '' : ` reason=${fastConfigured ? webhookRoute.fullRouteReason(payload) : 'fast_unset'}${word ? ` match=${word}` : ''}`;
  const url = route === 'fast' ? fastUrl : fullUrl;
  const key = route === 'fast' ? fastKey : fullKey;
  if (!url || !key) {
    log(`skip webhook POST: route=${route} not configured`);
    return false;
  }
  // Shadow test (SHADOW_OPENROUTER=on): parallel OpenRouter call, logged to
  // data/shadow-openrouter.jsonl only. Fire-and-forget, never posts.
  try {
    let botId = null;
    try { botId = client.user?.id || null; } catch { botId = null; }
    shadowOpenRouter.maybeShadow({ payload, route, botId, dataDir: DATA_DIR, log });
  } catch { /* never affects the webhook */ }
  const messageBit = payload && payload.message_id ? ` message=${payload.message_id}` : '';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), WEBHOOK_TIMEOUT_MS);
  const started = Date.now();
  modelProvenance.noteRoutine(payload, route);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: signal ? AbortSignal.any([signal, ac.signal]) : ac.signal,
    });
    const text = await res.text().catch(() => '');
    const snippet = text.replace(/\s+/g, ' ').slice(0, 200);
    log(`webhook POST route=${route}${reason} status=${res.status} duration_ms=${Date.now() - started}${messageBit} body=${snippet || '(empty)'}`);
    return res.ok;
  } catch (err) {
    if (signal?.aborted) return false;
    log(`webhook POST route=${route}${reason} failed: ${err.name}: ${err.message} duration_ms=${Date.now() - started}${messageBit}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

if (!process.env.DISCORD_BOT_TOKEN && !GATEWAY_OFF) {
  log('error: DISCORD_BOT_TOKEN is not set; exiting');
  process.exit(1);
}
if (GATEWAY_OFF) {
  log('DISCORD_GATEWAY=off: HTTP-only mode, Discord gateway will not connect');
}

if (!webhookConfigured()) {
  log('warn: Grok routine is not configured; OpenRouter can be selected with /switch.');
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
    ...(HALL_OF_FAME ? [GatewayIntentBits.GuildMessageReactions] : []),
  ],
  partials: [Partials.Channel, Partials.Message, ...(HALL_OF_FAME ? [Partials.Reaction, Partials.User] : [])],
  // Bound message cache growth on the 256MB machine; 30 min is plenty for recent[].
  sweepers: {
    messages: { interval: 300, lifetime: 1800 },
  },
});

let autoVoiceTimer = null;
let autoVoiceInterval = null;
const autoVoiceSyncing = new Set();
const autoVoiceAsserted = new Map(); // guildId -> channelId asserted by this process

function sendVoiceStateUpdate(guild, channelId) {
  if (!guild.shard) {
    throw new Error(`no shard for guild ${guild.id}`);
  }
  return guild.shard.send({
    op: 4,
    d: {
      guild_id: guild.id,
      channel_id: channelId,
      self_mute: false, // mic unmuted (approved by the creator, AGENTS.md exceptions)
      self_deaf: true,
    },
  });
}

function memberSpeakName(member) {
  return member?.displayName || member?.user?.globalName || member?.user?.username || 'toi';
}

function collectPrefetchMembers() {
  const out = [];
  for (const guildId of allowedGuilds) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    for (const member of guild.members.cache.values()) {
      out.push({
        guildId,
        userId: member.id,
        name: memberSpeakName(member),
        isBot: Boolean(member.user?.bot),
        inVoice: Boolean(guild.voiceStates.cache.get(member.id)?.channelId),
      });
    }
  }
  return out;
}

let recentUserIdsCache = { at: 0, ids: [] };

function collectRecentUserIds() {
  // interactions.json is also written by CLI processes: short TTL, not forever.
  if (Date.now() - recentUserIdsCache.at < 5000) return recentUserIdsCache.ids.slice();
  const ids = [];
  try {
    const raw = dataIo.readJson(path.join(DATA_DIR, 'interactions.json'), null) || {};
    const users = (raw && raw.users && typeof raw.users === 'object') ? raw.users : raw;
    const entries = Object.entries(users || {}).map(([id, v]) => ({
      id,
      last: Number(v && typeof v === 'object' ? (v.last || v.ts || v.at || 0) : v) || 0,
    }));
    entries.sort((a, b) => b.last - a.last);
    for (const e of entries) {
      if (e.id && e.id !== 'users') ids.push(e.id);
    }
  } catch { /* ignore */ }
  recentUserIdsCache = { at: Date.now(), ids };
  return ids.slice();
}

const voiceGreeter = voiceGreet.createVoiceGreeter({
  enabled: VOICE_GREET,
  cooldownMs: VOICE_GREET_COOLDOWN_MS,
  graceMs: VOICE_GREET_GRACE_MS,
  delayMs: VOICE_GREET_DELAY_MS,
  log,
  getBotId: () => client.user?.id || null,
  getGuild: (id) => client.guilds.cache.get(id) || null,
  getSpeakContext: () => {
    const botId = client.user?.id;
    if (!botId) return null;
    for (const guild of client.guilds.cache.values()) {
      const chId = guild.voiceStates.cache.get(botId)?.channelId;
      if (!chId) continue;
      const channel = guild.channels.cache.get(chId);
      if (channel) return { guild, channel };
    }
    return null;
  },
  sendVoiceStateUpdate,
  onQueueIdle: () => {
    if (!AUTO_VOICE) return;
    let scheduled = false;
    for (const guildId of allowedGuilds) {
      const guild = client.guilds.cache.get(guildId);
      if (guild && handleUserLeftVoice(guild, 'greet-idle')) scheduled = true;
    }
    if (!scheduled) scheduleAutoVoice('greet-idle');
  },
  onDisconnected: (guildId) => {
    if (!AUTO_VOICE) return;
    const guild = client.guilds.cache.get(guildId);
    if (guild) handleBotVoiceDisplacement(guild, botVoiceChannelId(guild), 'disconnected');
  },
  getPrefetchMembers: collectPrefetchMembers,
  getRecentUserIds: collectRecentUserIds,
});

function botVoiceChannelId(guild) {
  const botId = client.user?.id;
  if (!botId) return null;
  return (
    guild.voiceStates.cache.get(botId)?.channelId ||
    null
  );
}

function humanCountsByChannel(guild) {
  const botId = client.user?.id;
  const afkId = guild.afkChannelId || null;
  const counts = new Map();
  for (const vs of guild.voiceStates.cache.values()) {
    if (!vs.channelId) continue;
    if (afkId && vs.channelId === afkId) continue;
    if (botId && vs.id === botId) continue;
    const member = vs.member || guild.members.cache.get(vs.id);
    const user = member?.user || client.users.cache.get(vs.id);
    if (user?.bot) continue;
    const channel = guild.channels.cache.get(vs.channelId);
    if (!channel || !VOICE_TYPES.has(channel.type)) continue;
    // Creator-approved exception (AGENTS.md): every voice/stage channel counts.
    counts.set(vs.channelId, (counts.get(vs.channelId) || 0) + 1);
  }
  return { counts, afkId };
}

function formatVoiceCounts(guild, counts) {
  const parts = [];
  for (const [id, n] of counts) {
    const name = guild.channels.cache.get(id)?.name || 'unknown';
    parts.push(`${name}(${id}):${n}`);
  }
  return parts.join(',') || '(none)';
}

function pickTargetChannel(guild) {
  const { counts, afkId } = humanCountsByChannel(guild);
  const currentRaw = botVoiceChannelId(guild);
  const currentId = currentRaw && currentRaw !== afkId ? currentRaw : null;
  const currentCount = currentId ? counts.get(currentId) || 0 : 0;

  let bestCount = 0;
  for (const n of counts.values()) {
    if (n > bestCount) bestCount = n;
  }

  if (bestCount === 0) {
    return { targetId: null, targetCount: 0, currentId, currentCount, counts, afkId };
  }

  // Hysteresis: only move if another channel has strictly more humans.
  if (currentId && currentCount > 0 && currentCount === bestCount) {
    return { targetId: currentId, targetCount: currentCount, currentId, currentCount, counts, afkId };
  }

  let chosen = null;
  for (const [channelId, n] of counts) {
    if (n !== bestCount) continue;
    if (!chosen || channelId < chosen) chosen = channelId;
  }
  return { targetId: chosen, targetCount: bestCount, currentId, currentCount, counts, afkId };
}

const autoVoiceLastSent = new Map(); // guildId -> { channelId, at }

function joinOrMoveVoice(guild, channel) {
  autoVoiceLastSent.set(guild.id, { channelId: channel.id, at: Date.now() });
  if (VOICE_GREET) {
    voiceGreeter.markJoined(guild.id, channel.id);
    Promise.resolve(voiceGreeter.ensureAudio(guild, channel)).catch((err) => {
      log(`voice-greet warn: ensureAudio: ${err.message}`);
      try { sendVoiceStateUpdate(guild, channel.id); } catch (e) {
        log(`auto-voice warn: op4 fallback failed: ${e.message}`);
      }
    });
    return;
  }
  sendVoiceStateUpdate(guild, channel.id);
}

const voiceLeaveFallbackAt = new Map(); // guildId -> ts of last REST fallback

function leaveVoice(guild) {
  autoVoiceAsserted.delete(guild.id);
  try { voiceGreeter.leave(guild.id); } catch (err) {
    log(`voice-greet warn: leave: ${err.message}`);
  }
  try {
    sendVoiceStateUpdate(guild, null);
    autoVoiceLastSent.set(guild.id, { channelId: null, at: Date.now() });
  } catch (err) {
    log(`auto-voice warn: leave op4 failed guild=${guild.id}: ${err.message}`);
  }
  // A voice state left over from a previous gateway session ignores op 4 from
  // this one. When auto-voice decides to leave (nobody left in voice), fall
  // back to disconnecting the bot itself over REST (self only).
  const last = voiceLeaveFallbackAt.get(guild.id) || 0;
  if (Date.now() - last < 60_000) return;
  voiceLeaveFallbackAt.set(guild.id, Date.now());
  setTimeout(async () => {
    try {
      const headers = { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` };
      const st = await fetch(`https://discord.com/api/v10/guilds/${guild.id}/voice-states/@me`, { headers });
      if (st.status !== 200) return;
      const vs = await st.json().catch(() => null);
      if (!vs?.channel_id) return;
      const target = guild.channels.cache.get(vs.channel_id);
      if (target && autoVoiceAsserted.get(guild.id) === vs.channel_id) return;
      const res = await fetch(`https://discord.com/api/v10/guilds/${guild.id}/members/${client.user.id}`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json', 'X-Audit-Log-Reason': encodeURIComponent('cûm slayer: quitte le vocal hors AGENTS (règles agents)') },
        body: JSON.stringify({ channel_id: null }),
      });
      log(`auto-voice self-disconnect REST guild=${guild.id} from=${vs.channel_id} status=${res.status}`);
    } catch (err) {
      log(`auto-voice warn: self-disconnect fallback failed guild=${guild.id}: ${err.message}`);
    }
  }, 8_000);
}

function syncAutoVoiceGuild(guild, reason) {
  if (autoVoiceSyncing.has(guild.id)) {
    scheduleAutoVoice(`${reason}-retry`);
    return;
  }
  autoVoiceSyncing.add(guild.id);
  try {
    const pick = pickTargetChannel(guild);
    const { targetId, targetCount, currentId, counts, afkId } = pick;
    const inChannel = currentId;

    if (reason === 'ready' || reason === 'shardReady') {
      log(
        `auto-voice snapshot guild=${guild.id} bot_in=${inChannel || 'none'} target=${targetId || 'none'} counts=${formatVoiceCounts(guild, counts)} afk=${afkId || 'none'} reason=${reason}`,
      );
    }

    const held = typeof voiceGreeter.heldChannel === 'function' ? voiceGreeter.heldChannel(guild.id) : null;
    if (held && (targetId !== held || inChannel !== held)) {
      log(`auto-voice hold guild=${guild.id} stay=${held} target=${targetId || 'none'} in=${inChannel || 'none'} reason=voice-greet`);
      return;
    }

    if (!targetId) {
      if (inChannel || autoVoiceAsserted.has(guild.id)) {
        log(
          `auto-voice leave guild=${guild.id} from=${inChannel || 'unknown'} reason=${reason} counts=${formatVoiceCounts(guild, counts)}`,
        );
        leaveVoice(guild);
      }
      return;
    }

    const vs = guild.voiceStates.cache.get(client.user?.id);
    const gatewayThere = vs?.channelId === targetId;
    const alreadyAsserted = autoVoiceAsserted.get(guild.id) === targetId;
    // Stay without a new handshake only if THIS process already asserted the
    // state. After a restart the cache can still show the old voice state,
    // and skipping the join would leave the bot silent once that expires.
    if (gatewayThere && alreadyAsserted) {
      if (VOICE_GREET) {
        const ch = guild.channels.cache.get(targetId);
        if (ch) {
          Promise.resolve(voiceGreeter.ensureAudio(guild, ch)).catch((err) => {
            log(`voice-greet warn: re-ensureAudio: ${err.message}`);
          });
        }
      } else if (vs && (vs.selfMute === true || vs.selfDeaf === false)) {
        log(`auto-voice re-assert mute state (mic on, deaf)  guild=${guild.id} channel=${targetId} reason=${reason}`);
        try { sendVoiceStateUpdate(guild, targetId); } catch (err) {
          log(`auto-voice warn: remute failed: ${err.message}`);
        }
      }
      return;
    }

    const last = autoVoiceLastSent.get(guild.id);
    if (!gatewayThere && last && last.channelId === targetId && Date.now() - last.at < 15_000) {
      return; // op 4 just sent, wait for the gateway VOICE_STATE_UPDATE
    }

    const channel = guild.channels.cache.get(targetId);
    if (!channel || !VOICE_TYPES.has(channel.type)) {
      log(`auto-voice skip guild=${guild.id} target=${targetId} reason=missing-or-not-voice`);
      return;
    }
    if (channel.joinable === false) {
      log(`auto-voice skip guild=${guild.id} channel=${channel.name}(${channel.id}) reason=not-joinable`);
      return;
    }

    if (inChannel && inChannel !== targetId) {
      log(
        `auto-voice move guild=${guild.id} from=${inChannel} to=${channel.name}(${channel.id}) humans=${targetCount} reason=${reason} counts=${formatVoiceCounts(guild, counts)}`,
      );
    } else if (inChannel) {
      log(
        `auto-voice re-assert guild=${guild.id} channel=${channel.name}(${channel.id}) humans=${targetCount} reason=${reason} counts=${formatVoiceCounts(guild, counts)}`,
      );
    } else {
      log(
        `auto-voice join guild=${guild.id} channel=${channel.name}(${channel.id}) humans=${targetCount} reason=${reason} counts=${formatVoiceCounts(guild, counts)}`,
      );
    }
    joinOrMoveVoice(guild, channel);
    autoVoiceAsserted.set(guild.id, targetId);
  } finally {
    autoVoiceSyncing.delete(guild.id);
  }
}

function syncAutoVoice(reason) {
  if (!AUTO_VOICE) return;
  if (!client.user) return;
  for (const guildId of allowedGuilds) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    try {
      syncAutoVoiceGuild(guild, reason);
    } catch (err) {
      log(`auto-voice error guild=${guild.id} reason=${reason}: ${err.message}`);
    }
  }
}

const autoVoiceReturnTimers = new Map(); // guildId -> timer

function isBotInitiatedVoiceChange(guild, newChannelId) {
  if (autoVoicePolicy.isRecentBotVoiceCommand(autoVoiceLastSent.get(guild.id), newChannelId, Date.now())) {
    return true;
  }
  if (newChannelId && autoVoiceAsserted.get(guild.id) === newChannelId) return true;
  const held = typeof voiceGreeter.heldChannel === 'function' ? voiceGreeter.heldChannel(guild.id) : null;
  return Boolean(held && held === newChannelId);
}

function scheduleAutoVoiceReturn(guild, reason, delayMs = AUTO_VOICE_RETURN_MS) {
  const prev = autoVoiceReturnTimers.get(guild.id);
  if (prev) clearTimeout(prev);
  const wait = Number.isFinite(Number(delayMs)) ? Number(delayMs) : AUTO_VOICE_RETURN_MS;
  const timer = setTimeout(() => {
    autoVoiceReturnTimers.delete(guild.id);
    try {
      syncAutoVoiceGuild(guild, reason);
    } catch (err) {
      log(`auto-voice return error guild=${guild.id} reason=${reason}: ${err.message}`);
    }
  }, wait);
  if (typeof timer.unref === 'function') timer.unref();
  autoVoiceReturnTimers.set(guild.id, timer);
}

function handleBotVoiceDisplacement(guild, destChannelId, source) {
  if (!guild || !AUTO_VOICE) return false;
  const initiatedByBot = isBotInitiatedVoiceChange(guild, destChannelId);
  const pick = pickTargetChannel(guild);
  const destHumans = destChannelId ? (pick.counts.get(destChannelId) || 0) : 0;
  const decision = autoVoicePolicy.decideForcedBotVoice({
    initiatedByBot,
    destChannelId,
    destHumans,
    targetId: pick.targetId,
    targetHumans: pick.targetCount,
  });
  if (decision.action !== 'return') return false;
  const from = destChannelId || 'none';
  log(
    `auto-voice return scheduled guild=${guild.id} from=${from} to=${decision.targetId} humans=${pick.targetCount} reason=${decision.reason} source=${source} in_ms=${AUTO_VOICE_RETURN_MS} counts=${formatVoiceCounts(guild, pick.counts)}`,
  );
  scheduleAutoVoiceReturn(guild, decision.reason);
  return true;
}

function handleUserLeftVoice(guild, source) {
  if (!guild || !AUTO_VOICE) return false;
  const pick = pickTargetChannel(guild);
  const held = typeof voiceGreeter.heldChannel === 'function' ? voiceGreeter.heldChannel(guild.id) : null;
  const decision = autoVoicePolicy.decideAfterUserLeave({
    botChannelId: pick.currentId,
    currentHumans: pick.currentCount,
    targetId: pick.targetId,
    targetHumans: pick.targetCount,
    greetHoldChannelId: held,
    trigger: source === 'greet-idle' ? 'idle' : 'leave',
  });
  if (decision.action === 'hold') {
    log(
      `auto-voice return held guild=${guild.id} stay=${held} target=${decision.targetId || pick.targetId || 'none'} reason=${decision.reason} source=${source} counts=${formatVoiceCounts(guild, pick.counts)}`,
    );
    return false;
  }
  if (decision.action !== 'return') return false;
  const from = pick.currentId || 'none';
  log(
    `auto-voice return scheduled guild=${guild.id} from=${from} to=${decision.targetId} humans=${pick.targetCount} reason=${decision.reason} source=${source} in_ms=${AUTO_VOICE_LEAVE_RETURN_MS} counts=${formatVoiceCounts(guild, pick.counts)}`,
  );
  scheduleAutoVoiceReturn(guild, decision.reason, AUTO_VOICE_LEAVE_RETURN_MS);
  return true;
}

function scheduleAutoVoice(reason) {
  if (!AUTO_VOICE) return;
  if (autoVoiceTimer) clearTimeout(autoVoiceTimer);
  autoVoiceTimer = setTimeout(() => {
    autoVoiceTimer = null;
    try {
      syncAutoVoice(reason);
    } catch (err) {
      log(`auto-voice sync error: ${err.message}`);
    }
  }, AUTO_VOICE_DEBOUNCE_MS);
  if (typeof autoVoiceTimer.unref === 'function') autoVoiceTimer.unref();
}

function startAutoVoiceResync() {
  if (!AUTO_VOICE) return;
  if (autoVoiceInterval) clearInterval(autoVoiceInterval);
  autoVoiceInterval = setInterval(() => {
    try {
      syncAutoVoice('resync');
    } catch (err) {
      log(`auto-voice resync error: ${err.message}`);
    }
  }, AUTO_VOICE_RESYNC_MS);
}

function stopAutoVoice() {
  if (autoVoiceTimer) {
    clearTimeout(autoVoiceTimer);
    autoVoiceTimer = null;
  }
  if (autoVoiceInterval) {
    clearInterval(autoVoiceInterval);
    autoVoiceInterval = null;
  }
  for (const timer of autoVoiceReturnTimers.values()) clearTimeout(timer);
  autoVoiceReturnTimers.clear();
}


// ---- daily presence (Europe/Paris midnight, deterministic cycle) ----
let presenceTimer = null;

function loadStatusList() {
  try {
    if (!dataIo.exists(STATUSES_FILE)) {
      log('warn: statuses.json missing');
      return [];
    }
    const doc = dataIo.readJson(STATUSES_FILE, { statuses: [] });
    const list = Array.isArray(doc.statuses) ? doc.statuses : [];
    return list
      .filter((s) => {
        if (!s || !PRESENCE_TYPES.has(s.type)) return false;
        const text = String(s.text || '').trim();
        return text.length > 0 && text.length <= 120;
      })
      .map((s) => ({ type: s.type, text: String(s.text).trim() }));
  } catch (err) {
    log(`warn: failed to read statuses.json: ${err.message}`);
    return [];
  }
}

function loadStatusOverride() {
  try {
    if (!dataIo.exists(STATUS_OVERRIDE_FILE)) return null;
    const doc = dataIo.readJson(STATUS_OVERRIDE_FILE, null);
    if (!doc || !String(doc.text || '').trim()) return null;
    const text = String(doc.text).trim().slice(0, 120);
    const type = PRESENCE_TYPES.has(doc.type) ? doc.type : 'Custom';
    if (doc.until) {
      const until = Date.parse(doc.until);
      if (!Number.isFinite(until)) {
        log(`warn: status_override.json has invalid until=${doc.until}`);
        return null;
      }
      if (until <= Date.now()) return null;
    }
    return { type, text, until: doc.until || null, override: true };
  } catch (err) {
    log(`warn: failed to read status_override.json: ${err.message}`);
    return null;
  }
}

function pickDailyEntry(now = new Date()) {
  const override = loadStatusOverride();
  if (override) return { ...override, index: null, total: null, date: parisDateKey(now) };
  const list = loadStatusList();
  if (!list.length) return null;
  const cycle = seededShuffle(list, PRESENCE_SEED);
  const dayNum = parisDayNumber(now);
  const index = ((dayNum % cycle.length) + cycle.length) % cycle.length;
  return { ...cycle[index], index, total: cycle.length, date: parisDateKey(now), override: false };
}

function toActivity(entry) {
  const type = ActivityType[entry.type] ?? ActivityType.Custom;
  if (type === ActivityType.Custom) {
    return { name: 'Custom Status', type, state: entry.text };
  }
  return { name: entry.text, type };
}

function describeActivity(activity) {
  if (!activity) return 'none';
  const typeName = ActivityType[activity.type] || String(activity.type);
  const text = activity.type === ActivityType.Custom ? (activity.state || activity.name) : activity.name;
  return `${typeName}:${text}`;
}

function applyDailyPresence(reason) {
  if (!client.user) return;
  const picked = pickDailyEntry();
  if (!picked) {
    log(`presence skip reason=${reason}: no statuses`);
    return;
  }
  const status = pickOnlineStatus(parisDayNumber());
  const activity = toActivity(picked);
  try {
    client.user.setPresence({ activities: [activity], status });
    const gw = client.user.presence?.activities?.[0];
    const label = PRESENCE_LABELS[picked.type] || picked.type;
    const src = picked.override
      ? `override until=${picked.until || 'until-removed'}`
      : `day=${picked.date} index=${picked.index + 1}/${picked.total}`;
    log(
      `presence set reason=${reason} ${src} status=${status} type=${picked.type} label="${label}" text=${JSON.stringify(picked.text)} gateway=${describeActivity(gw)}`,
    );
  } catch (err) {
    log(`presence error reason=${reason}: ${err.message}`);
  }
}

function armPresenceMidnight() {
  if (presenceTimer) clearTimeout(presenceTimer);
  const delay = msUntilNextParisMidnight();
  const when = new Date(Date.now() + delay);
  presenceTimer = setTimeout(() => {
    try {
      applyDailyPresence('midnight');
    } catch (err) {
      log(`presence midnight error: ${err.message}`);
    }
    armPresenceMidnight();
  }, delay);
  if (typeof presenceTimer.unref === 'function') presenceTimer.unref();
  log(`presence armed next_midnight=${parisDateKey(when)}T00:00:00 ${PRESENCE_TZ} in=${Math.round(delay / 1000)}s`);
}

function stopPresenceRotation() {
  if (presenceTimer) {
    clearTimeout(presenceTimer);
    presenceTimer = null;
  }
}

function agentsChannelSummary(c) {
  const out = [];
  for (const gid of allowedGuilds) {
    const g = c.guilds.cache.get(gid);
    if (!g) continue;
    for (const ch of g.channels.cache.values()) {
      if (ch.id === AGENTS_CATEGORY_ID || channelInAgents(g, ch.id)) out.push(`${ch.name}(${ch.id})`);
    }
  }
  return out.join(', ') || 'none';
}

// Un seul fetch complet des membres par démarrage (Discord limite fortement le doublon), partagé entre onReady et l'export du site.
let membersFetch = null;
function fetchAllMembers(c) {
  membersFetch ??= Promise.all([...c.guilds.cache.values()].map((g) =>
    g.members.fetch({ withPresences: true })
      .then((m) => {
        log(`members fetched guild=${g.id} n=${m.size}`);
        return m;
      })
      .catch((e) => {
        log(`members fetch failed guild=${g.id}: ${e.message}`);
      }),
  ));
  return membersFetch;
}

function onReady(c) {
  if (client._bridgeReadyLogged) return;
  client._bridgeReadyLogged = true;
  const membersReady = fetchAllMembers(c);
  const user = c.user;
  const guildList = [...c.guilds.cache.values()]
    .map((g) => `${g.name}(${g.id})`)
    .join(', ') || '(none)';
  log(
    `ready logged in as ${user.tag} id=${user.id} app=${BOT_APP_ID} guilds=[${guildList}] allowed=[${[...allowedGuilds].join(',')}] dms=${ALLOW_DMS ? 'on' : 'off'} agents_category=${AGENTS_CATEGORY_ID} agents_channels=[${agentsChannelSummary(c)}] plans=buttons daily_roast=${ROAST_ENABLED ? 'on' : 'off'} aliases=[${botAliases.join(', ')}] webhook=${webhookConfigured() ? 'configured' : 'missing'} webhook_fast=${config.routineWebhookFastConfigured() ? 'configured' : 'unset'} shadow_openrouter=${shadowOpenRouter.enabled() ? 'on' : 'off'} voice=${AUTO_VOICE ? 'on' : 'off'} greet=${VOICE_GREET ? 'on' : 'off'}`,
  );
  startAutoVoiceResync();
  try {
    syncAutoVoice('ready');
  } catch (err) {
    log(`auto-voice ready error: ${err.message}`);
  }
  if (VOICE_GREET) {
    Promise.resolve(voiceGreeter.prewarm())
      .catch((err) => {
        log(`voice-greet warn: prewarm: ${err.message}`);
      })
      .then(() => membersReady)
      .then(() => voiceGreeter.startPrefetch())
      .catch((err) => {
        log(`voice-greet warn: prefetch: ${err.message}`);
      });
  }
  try {
    applyDailyPresence('ready');
  } catch (err) {
    log(`presence ready error: ${err.message}`);
  }
  armPresenceMidnight();
  startDailyRoast();
  registerSlashCommands(c);
}

async function registerSlashCommands(c) {
  try {
    await slash.registerGuildCommands({
      applicationCommands: c.application.commands,
      guildIds: [...allowedGuilds],
      commands: [
        restart.commandPayload(), slash.statsPayload(), slash.fichePayload(),
        rafaleMod.commandPayload(), modelSwitchMod.commandPayload(),
        modelProvenanceMod.commandPayload(), silenceMod.commandPayload(),
        protegeMod.commandPayload(),
      ],
      log,
    });
  } catch (err) {
    log(`slash command registration failed: ${err.message}`);
  }
  try {
    await slash.removeGuildCommands({
      applicationCommands: c.application.commands,
      guildIds: [...allowedGuilds],
      names: slash.RETIRED_COMMANDS,
      log,
    });
  } catch (err) {
    log(`slash retired command cleanup failed: ${err.message}`);
  }
  try {
    const seeded = lifetime.ensureSeeded();
    log(`lifetime messages-read seeded=${Boolean(seeded.messagesReadSeededAt)} total=${seeded.messagesRead} seed=${seeded.messagesReadSeedCount}`);
  } catch (err) {
    log(`lifetime seed failed: ${err.message}`);
  }
}

client.once('clientReady', onReady);

// ---- Hall of Fame: reactions on the bot's own guild messages ----
async function hofReaction(reaction, user, added) {
  if (!hallOfFame) return;
  try {
    if (reaction.partial) await reaction.fetch();
    const msg = reaction.message?.partial ? await reaction.message.fetch() : reaction.message;
    if (!msg || !msg.guildId || !allowedGuilds.has(msg.guildId) || msg.author?.id !== client.user?.id) return;
    if (user.id === client.user?.id) return; // the bot reacting to itself
    const emoji = { id: reaction.emoji.id || null, name: reaction.emoji.name };
    if (added) {
      hallOfFame.addReaction({ messageId: msg.id, userId: user.id, userIsBot: Boolean(user.bot), emoji,
        message: { ch: msg.channelId, cn: msg.channel?.name, content: msg.content, t: msg.createdTimestamp } });
    } else {
      hallOfFame.removeReaction({ messageId: msg.id, userId: user.id, emoji });
    }
  } catch (err) { log(`warn: hall of fame reaction failed: ${err.message}`); }
}
client.on('messageReactionAdd', (r, u) => hofReaction(r, u, true));
client.on('messageReactionRemove', (r, u) => hofReaction(r, u, false));

// ---- Site: public member directory export (display name + avatar hash only, no memory) ----
function exportSiteMembers() {
  if (!SITE_MEMBERS_EXPORT) return;
  try {
    const out = {};
    for (const gid of allowedGuilds) {
      const g = client.guilds.cache.get(gid);
      if (!g) continue;
      for (const [, m] of g.members.cache) {
        if (m.user.bot) continue;
        const top = m.roles?.hoist || (m.roles?.highest && m.roles.highest.id !== gid ? m.roles.highest : null);
        out[m.id] = {
          name: m.displayName, avatar: m.user.avatar || null, guildAvatar: m.avatar || null, guildId: gid,
          role: (top && top.name) || null, roleColor: m.displayColor || null,
        };
      }
    }
    require('./data_io').writeJsonAtomic(require('path').join(config.DATA_DIR, 'site', 'members.json'),
      { updatedAt: new Date().toISOString(), members: out });
  } catch (err) { log(`warn: site members export failed: ${err.message}`); }
}
client.once('clientReady', async () => {
  if (!SITE_MEMBERS_EXPORT) return;
  // GUILD_MEMBERS (privileged, already enabled for this bot) allows one full fetch.
  await fetchAllMembers(client);
  exportSiteMembers();
  setInterval(exportSiteMembers, 6 * 3600 * 1000).unref();
});
client.on('error', (err) => {
  log(`client error: ${err.message}`);
});

client.on('shardError', (err) => {
  log(`shard error: ${err.message}`);
});

client.on('shardReady', (id) => {
  log(`shard ready id=${id}`);
  autoVoiceAsserted.clear();
  startAutoVoiceResync();
  try {
    syncAutoVoice('shardReady');
  } catch (err) {
    log(`auto-voice shardReady error: ${err.message}`);
  }
  try {
    applyDailyPresence('shardReady');
  } catch (err) {
    log(`presence shardReady error: ${err.message}`);
  }
});

client.on('shardResume', (id) => {
  log(`shard resume id=${id}`);
  autoVoiceAsserted.clear();
  try {
    syncAutoVoice('shardResume');
  } catch (err) {
    log(`auto-voice shardResume error: ${err.message}`);
  }
  try {
    applyDailyPresence('shardResume');
  } catch (err) {
    log(`presence shardResume error: ${err.message}`);
  }
});

client.on('voiceStateUpdate', (oldState, newState) => {
  const guildId = newState.guild?.id || oldState.guild?.id;
  if (!guildId || !allowedGuilds.has(guildId)) return;
  if (AUTO_VOICE) {
    const botId = client.user?.id;
    const memberId = newState.id || oldState.id;
    const guild = newState.guild || oldState.guild;
    const channelChanged = (oldState.channelId || null) !== (newState.channelId || null);
    if (botId && memberId === botId && channelChanged) {
      if (guild) handleBotVoiceDisplacement(guild, newState.channelId || null, 'voiceStateUpdate');
    }
    // Mute/deaf/video/stream updates are not a reason to resync auto-voice.
    if (channelChanged) scheduleAutoVoice('voiceStateUpdate');
  }
  if (VOICE_GREET) {
    try { voiceGreeter.handleVoiceStateUpdate(oldState, newState); } catch (err) {
      log(`voice-greet warn: ${err.message}`);
    }
  }
  if (AUTO_VOICE) {
    const botId = client.user?.id;
    const memberId = newState.id || oldState.id;
    const guild = newState.guild || oldState.guild;
    const oldChannelId = oldState.channelId || null;
    const newChannelId = newState.channelId || null;
    if (guild && botId && memberId && memberId !== botId && oldChannelId && oldChannelId !== newChannelId) {
      if (oldChannelId === botVoiceChannelId(guild)) {
        handleUserLeftVoice(guild, 'voiceStateUpdate');
      }
    }
  }
  if (ALLOW_DMS) {
    try {
      const leaveDm = voiceLeaveDm.handleVoiceStateUpdate(oldState, newState, {
        botId: client.user?.id,
      });
      Promise.resolve(leaveDm).then((result) => {
        if (result && result.sent) log(`voice-leave-dm sent user=${result.userId}`);
      }).catch(() => {});
    } catch {
      // Closed DMs and unexpected send errors are swallowed in the module.
    }
  }
});

client.on('guildMemberAdd', (member) => {
  const guildId = member?.guild?.id;
  if (!VOICE_GREET || !guildId || !allowedGuilds.has(guildId)) return;
  try {
    voiceGreeter.prefetchMember({
      userId: member.id,
      name: memberSpeakName(member),
      isBot: Boolean(member.user?.bot),
      inVoice: Boolean(member.guild.voiceStates.cache.get(member.id)?.channelId),
    }, { front: true });
  } catch (err) {
    log(`voice-greet warn: prefetch join: ${err.message}`);
  }
});

client.on('guildMemberUpdate', (oldMember, newMember) => {
  const guildId = newMember?.guild?.id || oldMember?.guild?.id;
  if (!VOICE_GREET || !guildId || !allowedGuilds.has(guildId)) return;
  const oldName = voiceGreet.cleanName(memberSpeakName(oldMember));
  const newName = voiceGreet.cleanName(memberSpeakName(newMember));
  if (oldName === newName) return;
  try {
    voiceGreeter.prefetchMember({
      userId: newMember.id,
      name: memberSpeakName(newMember),
      isBot: Boolean(newMember.user?.bot),
      inVoice: Boolean(newMember.guild?.voiceStates?.cache?.get(newMember.id)?.channelId),
    }, { front: true });
  } catch (err) {
    log(`voice-greet warn: prefetch rename: ${err.message}`);
  }
});


/** Slash/command responses (/stats, /fiche, /restart) should not open a follow window. */
function isSlashResponse(message) {
  return Boolean(message.interaction || message.interactionMetadata);
}

/** Rappels et anniversaires : traités par le code, sans modèle. Vrai si le message a été pris. */
async function tryReminder(message) {
  // Un bot ne peut que donner un anniversaire, et seulement s'il est dans ANNIV_BOT_IDS.
  const isBot = Boolean(message.author.bot);
  if (isBot && !config.ANNIV_BOT_IDS.includes(message.author.id)) return false;
  const ids = { content: message.content, userId: message.author.id, channelId: message.channelId, messageId: message.id };
  const reminder = isBot ? null : rappelMod.handle({ ...ids, botId: client.user?.id });
  const answer = reminder || annivMod.handle({ ...ids, botIds: message.mentions.users.filter((u) => u.bot).map((u) => u.id) });
  if (!answer) return false;
  log(`${reminder ? 'rappel' : 'anniv'} user=${message.author.id} channel=${message.channelId} message=${message.id}`);
  await message.reply({ content: answer, allowedMentions: { parse: [], repliedUser: false } })
    .catch((err) => log(`rappel warn: reply failed: ${err.message}`));
  return true;
}

async function sendDueReminders() {
  if (!client.isReady()) return;
  for (const r of rappelMod.takeDue()) {
    try {
      const channel = await client.channels.fetch(r.channel_id);
      await channel.send(rappelMod.delivery(r));
      log(`rappel sent user=${r.user_id} channel=${r.channel_id}`);
    } catch (err) {
      log(`rappel warn: send failed channel=${r.channel_id}: ${err.message}`);
    }
  }
}
setInterval(() => { sendDueReminders().catch((err) => log(`rappel warn: ${err.message}`)); }, 10_000).unref();

async function sendBirthdayWishes() {
  if (!client.isReady()) return;
  for (const a of annivMod.takeDue()) {
    try {
      const guild = client.guilds.cache.get([...allowedGuilds][0]);
      if (!(await guild.members.fetch(a.userId).catch(() => null))) continue; // parti du serveur
      // Message spontané : salons AGENTS uniquement.
      const channelId = channelInAgents(guild, a.channelId) ? a.channelId : config.FALLBACK_CHANNEL_ID;
      const channel = await client.channels.fetch(channelId);
      await channel.send(annivMod.wish(a.userId));
      log(`anniv sent user=${a.userId} channel=${channelId}`);
    } catch (err) {
      log(`anniv warn: send failed user=${a.userId}: ${err.message}`);
    }
  }
}
setInterval(() => { sendBirthdayWishes().catch((err) => log(`anniv warn: ${err.message}`)); }, 60_000).unref();

async function fireFollow(message) {
  try {
    if (silence.isStale(message.channelId, message.id)) return;
    if (await tryReminder(message)) return;
    if (!webhookConfigured() && !modelSwitch.isActive()) {
      log('skip webhook POST: ROUTINE_WEBHOOK_URL and/or ROUTINE_WEBHOOK_KEY missing');
      return;
    }
    const isDm = !message.guildId;
    const inAgents = !isDm && channelInAgents(message.guild, message.channelId);
    const authorIsBot = Boolean(message.author?.bot);
    const trigger = 'follow';
    recordTrigger(message, trigger);
    log(
      `trigger=${trigger} user=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} guild=${message.guildId || 'dm'} is_dm=${isDm} in_agents=${inAgents} author_bot=${authorIsBot}`,
    );
    const startedAt = Date.now();
    const { content, referenced, recent, conversation } = await getMessageConversation(message);
    const fetchedAt = Date.now();
    const includeImages = images.shouldAttachImages({ authorIsBot, follow: true });
    // Referenced media (images/videos) stays available so a reply to an
    // earlier video can be analysed even if the current message has no media.
    const payload = {
      ...protegeFieldsFor(message, referenced),
      guild_id: message.guildId || null,
      channel_id: message.channelId,
      message_id: message.id,
      is_dm: isDm,
      in_agents: inAgents,
      author: {
        id: message.author.id,
        username: message.author.username,
        display_name: authorName(message),
        bot: authorIsBot,
        avatar_url: message.author.displayAvatarURL({ size: 1024, extension: 'png' }) || null,
      },
      content,
      recent,
      referenced,
      mentions: compactMentions(message, client.user?.id),
      guild: compactGuildInfo(message.guildId || [...allowedGuilds][0]),
      voice_ctx: voiceContextOf(message.guildId, message.author.id),
      memory: loadPrefetchedMemory(message, client.user?.id),
      users: loadUserContext(message, client.user?.id, referenced, trigger),
      skills: loadActiveSkills(),
      trigger,
    };
    // files + attachments_summary always (humans and bots). images/videos
    // stay gated on shouldAttachImages for the triggering message.
    images.withMedia(payload, message, includeImages);
    shrinkPayload(payload);
    mediaPrefetch.applyPayloadFlags(payload);
    logPayload(payload, startedAt, fetchedAt);
    await postWebhook(payload, conversation);
  } catch (err) {
    log(`follow handler error: ${err.message}`);
  }
}

function maybeScheduleFollow(message, { authorIsBot, isDm }) {
  if (!followSessions.enabled) return false;
  if (isDm || authorIsBot) return false;
  // A human talking to someone else (ping of another user, reply to another
  // message) is not continuing our conversation: do not wake the routine.
  const elsewhere = followMod.addressedElsewhere({
    content: message.content,
    botId: client.user?.id,
    replyToMessageId: message.reference?.messageId,
  });
  if (elsewhere) {
    debug(`drop follow reason=${elsewhere} user=${message.author.id} channel=${message.channelId} message=${message.id}`);
    return false;
  }
  if (USERMEM_ENABLED && typeof userMem.isOptedOut === 'function' && userMem.isOptedOut(message.author.id)) {
    if (followSessions.isOpen(message.channelId)) {
      log(`skip follow user=${message.author.id} channel=${message.channelId} message=${message.id} reason=opt-out`);
    }
    return false;
  }
  const decision = followSessions.schedule({
    channelId: message.channelId,
    userId: message.author.id,
    message,
    onFire: (msg) => fireFollow(msg),
    onSkip: (reason, msg) => {
      log(`skip follow user=${msg.author.id} channel=${msg.channelId} message=${msg.id} reason=${reason}`);
    },
  });
  if (!decision.scheduled) {
    if (decision.reason && decision.reason !== 'no_window' && decision.reason !== 'disabled') {
      log(`skip follow user=${message.author.id} channel=${message.channelId} message=${message.id} reason=${decision.reason}`);
    }
    return false;
  }
  // Typing starts at schedule time so the 2s debounce still feels responsive.
  if (message.channel) startTypingLoop(message.channel);
  log(`follow scheduled user=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} debounce_ms=${followSessions.debounceMs}`);
  return true;
}

client.on('messageCreate', async (message) => {
  try {
    if (client.user && message.author.id === client.user.id) {
      if (!message.guildId || allowedGuilds.has(message.guildId)) modelProvenance.observe(message.id, message.channelId);
      stopTypingLoop(message.channelId);
      // Daily roast pool: humans the bot replied to in an AGENTS channel.
      const ru = message.mentions?.repliedUser;
      if (ru && !ru.bot && message.guildId && channelInAgents(message.guild, message.channelId)) {
        try { roast.recordContact(ru.id, message.channelId); } catch (err) { log(`warn: recordContact failed: ${err.message}`); }
      }
      // Light count of our own guild messages for /stats. Never trigger
      // on ourselves (return below): no webhook, no throwback, no self-reply.
      if (message.guildId && USERMEM_ENABLED && allowedGuilds.has(message.guildId) && !message.system) {
        userMem.recordMessage(message, { selfId: client.user.id }).catch((err) => log(`warn: usermem self append failed: ${err.message}`));
        try { lifetime.noteGuildMessage(message.id); } catch (err) { log(`warn: lifetime message count failed: ${err.message}`); }
      }
      if (hallOfFame && message.guildId && allowedGuilds.has(message.guildId) && !message.system && !isSlashResponse(message)) {
        try {
          const refId = message.reference?.messageId;
          const ref = refId ? message.channel?.messages?.cache?.get(refId) : null;
          hallOfFame.noteBotMessage({
            id: message.id, channelId: message.channelId, channelName: message.channel?.name,
            content: message.content, at: message.createdTimestamp,
            bait: ru ? { id: ru.id, name: ref?.member?.displayName || ru.globalName || ru.username, content: ref?.content || '' } : null,
          });
        } catch (err) { log(`warn: hall of fame noteBotMessage failed: ${err.message}`); }
      }
      // Conversation follow: open/refresh a short window in this guild
      // channel. Slash responses (/stats, /fiche, /restart) do not start one.
      if (
        followSessions.enabled
        && message.guildId
        && allowedGuilds.has(message.guildId)
        && !message.system
        && !isSlashResponse(message)
        && !silence.isPaused(message.channelId)
        && !silence.isStale(message.channelId, message.reference?.messageId || message.id)
      ) {
        followSessions.noteBotReply(message.channelId);
      }
      return;
    }
    // Never react to our own output: own user id (above), or anything sent
    // through our application (interaction responses / app webhooks).
    if (client.user && (message.applicationId === client.user.id || message.webhookId === client.user.id)) return;
    if (message.system) return;
    const authorIsBot = Boolean(message.author?.bot);
    // Creator exception (AGENTS.md): other bots trigger with the same rules as
    // humans, capped by the anti-loop guard (consecutive bot replies).
    // A human message in the channel resets the streak.
    if (!authorIsBot) { botLoopGuard.noteHuman(message.channelId); botClashCap.noteHuman(message.channelId); }

    const isDm = !message.guildId;
    if (hallOfFame && !isDm && allowedGuilds.has(message.guildId)) {
      try {
        hallOfFame.handleMessage({
          authorId: message.author?.id, authorIsBot, content: message.content, channelId: message.channelId,
          replyToId: message.reference?.messageId || null, replyToAuthorId: message.mentions?.repliedUser?.id || null,
        });
      } catch (err) { log(`warn: hall of fame handleMessage failed: ${err.message}`); }
    }

    if (isDm) {
      if (!ALLOW_DMS) return;
      // Channel + Message partials are required: Discord does not send
      // uncached DM channels in the READY payload.
      if (message.channel?.partial) {
        try {
          await message.channel.fetch();
        } catch (err) {
          log(`warn: failed to fetch DM channel ${message.channelId}: ${err.message}`);
          return;
        }
      }
      if (message.partial) {
        try {
          await message.fetch();
        } catch (err) {
          log(`warn: failed to fetch DM message ${message.id}: ${err.message}`);
          return;
        }
      }
      // Anyone who DMs the bot has initiated contact. Record that before
      // the webhook so the reply in this same DM is allowed. Never open a
      // DM that the user did not start.
      try { scope.recordInteraction(message.author.id, 'dm'); } catch (err) {
        log(`warn: failed to record DM interaction: ${err.message}`);
      }
    } else if (!allowedGuilds.has(message.guildId)) {
      return;
    }

    // Per-user memory: log every guild message (never DMs). Fire-and-forget.
    if (!isDm && USERMEM_ENABLED) {
      userMem.recordMessage(message, { selfId: client.user?.id }).catch((err) => log(`warn: usermem append failed: ${err.message}`));
    }
    if (!isDm) {
      try { lifetime.noteGuildMessage(message.id); } catch (err) { log(`warn: lifetime message count failed: ${err.message}`); }
    }
    // All-time media counters (guild only, cheap: no download).
    if (!isDm && (message.attachments?.size || message.embeds?.length)) {
      try {
        const imgN = images.collectImages(message).length;
        const vidN = images.collectVideos(message).length;
        if (imgN || vidN) lifetime.bumpMedia({ images: imgN, videos: vidN });
      } catch (err) {
        log(`warn: lifetime media bump failed: ${err.message}`);
      }
    }

    if (silence.isStale(message.channelId, message.id) || (authorIsBot && silence.isPaused(message.channelId))) return;

    // Rafale: while active for (channel, this bot), every message from that bot
    // triggers the routine (no mention needed, bot-loop cap bypassed), with a
    // minimum gap between triggers. Limits (2 h / 300 msgs / 10 min silence)
    // end it silently (log only: no channel message, no stop webhook).
    let rafaleRec = null;
    if (authorIsBot && !isDm) {
      const rf = rafaleState.onBotMessage(message.channelId, message.author.id);
      if (rf.stopped) {
        log(`rafale auto-stop channel=${message.channelId} bot=${message.author.id} reason=${rf.stopped.reason} messages=${rf.stopped.record.bot_messages}`);
        return;
      } else if (rf.skip) {
        log(`skip rafale trigger channel=${message.channelId} bot=${message.author.id} message=${message.id} reason=${rf.skip} (one already scheduled within ${rafaleState.limits.minGapMs}ms)`);
        return;
      } else if (rf.fire) {
        if (rf.delayMs > 0) await new Promise((r) => setTimeout(r, rf.delayMs));
        rafaleRec = rafaleState.get(message.channelId);
        if (rafaleRec !== rf.record) return; // stopped or restarted while waiting
      }
    }

    // Once the consecutive bot-reply cap is hit, ignore bot authors silently
    // (no webhook, no reaction) until a human posts or the idle timer elapses.
    if (authorIsBot && !rafaleRec && botLoopGuard.isCapped(message.channelId)) {
      log(`skip bot-loop trigger=capped bot=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} reason=max ${botLoopGuard.max} consecutive bot replies`);
      return;
    }

    // Discord Agent Rules (AGENTS.md), deterministic:
    //  - inside the AGENTS category: every trigger;
    //  - elsewhere in the guild: an explicit @mention token in the content, or a
    //    reply to one of the bot's own messages (creator-approved exception).
    const inAgents = !isDm && channelInAgents(message.guild, message.channelId);
    const botRoleIds = [];
    const botRole = message.guild?.members?.me?.roles?.botRole;
    if (botRole) botRoleIds.push(botRole.id);
    for (const role of message.mentions.roles.values()) if (role.tags?.botId === client.user?.id) botRoleIds.push(role.id);
    const explicitMention = !isDm && hasExplicitMentionToken(message, botRoleIds);
    const mentioned = isBotMentioned(message, client);
    const named = hasBotAlias(message.content || '');
    const replyToBot = await isReplyToBot(message, client);
    if (rafaleRec && rafaleState.get(message.channelId) !== rafaleRec) return;
    if (silence.isStale(message.channelId, message.id) || (authorIsBot && silence.isPaused(message.channelId))) return;
    const keyword = hasKeyword(message.content || '');

    // Pre-filter (before any webhook): a bot message is forwarded only when it
    // mentions us, replies to us or names us (cum/cûm/slayer); else it is dropped.
    // Then the clash cap: 5 forwarded bot messages in a row, no human
    // in between => drop until a human speaks. Rafale bypasses both.
    if (authorIsBot && !rafaleRec && !isDm) {
      if (!scope.botAddressedToUs({ mentioned, explicitMention, replyToBot, content: message.content })) {
        debug(`drop bot reason=not_addressed_to_cum bot=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} named=${named} keyword=${keyword}`);
        return;
      }
      if (botClashCap.isCapped(message.channelId)) {
        debug(`drop bot reason=clash_cap(${botClashCap.max}) bot=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id}`);
        return;
      }
    }

    const decision = rafaleRec
      ? { trigger: 'rafale', skipped: null }
      : scope.decideTrigger({
        isDm, inAgents, explicitMention, mentioned, named, replyToBot, keyword,
      });
    const trigger = decision.trigger;
    if (!trigger) {
      const followed = maybeScheduleFollow(message, { authorIsBot, isDm });
      if (!followed && decision.skipped) {
        log(`skip out-of-scope trigger=${decision.skipped} user=${message.author.id} channel=${message.channelId} message=${message.id} reason=outside AGENTS without explicit @mention`);
      }
      return;
    }
    if (!authorIsBot && !isDm) followSessions.noteRealTrigger(message.channelId);

    if (authorIsBot && !rafaleRec) {
      const g = botLoopGuard.check(message.channelId, message.author.id);
      if (!g.ok) {
        log(`skip bot-loop trigger=${trigger} bot=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} reason=${g.reason}`);
        return;
      }
    }

    // Rafale has its own spacing (RAFALE_MIN_GAP_MS), not the per-user cooldown.
    const limit = rafaleRec ? { ok: true } : checkRateLimits(message.author.id);
    if (!limit.ok) {
      log(
        `skip trigger=${trigger} user=${message.author.id} channel=${message.channelId} message=${message.id} reason=${limit.reason}`,
      );
      return;
    }

    markTriggered(message.author.id);
    if (authorIsBot && !rafaleRec) { botLoopGuard.record(message.channelId, message.author.id); botClashCap.record(message.channelId); }
    log(
      `trigger=${trigger} user=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} guild=${message.guildId || 'dm'} is_dm=${isDm} in_agents=${inAgents} author_bot=${authorIsBot}`,
    );

    if (!rafaleRec && await tryReminder(message)) {
      if (!authorIsBot) silence.resume(message.channelId);
      recordTrigger(message, trigger);
      return;
    }

    if (!webhookConfigured() && !modelSwitch.isActive()) {
      recordTrigger(message, trigger, rafaleRec);
      if (inAgents && !authorIsBot && message.author.id !== CREATOR_USER_ID) {
        try { roast.recordContact(message.author.id, message.channelId); } catch (err) { log(`warn: recordContact failed: ${err.message}`); }
      }
      log('skip webhook POST: ROUTINE_WEBHOOK_URL and/or ROUTINE_WEBHOOK_KEY missing');
      return;
    }

    // Typing first, then disk I/O and fetches, so the indicator appears immediately.
    if (!authorIsBot) silence.resume(message.channelId);
    startTypingLoop(message.channel, rafaleRec && rafaleState.signalFor(rafaleRec));
    recordTrigger(message, trigger, rafaleRec);
    if (inAgents && !authorIsBot && message.author.id !== CREATOR_USER_ID) {
      try { roast.recordContact(message.author.id, message.channelId); } catch (err) { log(`warn: recordContact failed: ${err.message}`); }
    }

    const startedAt = Date.now();
    const { content, referenced, recent, conversation } = await getMessageConversation(message);
    const fetchedAt = Date.now();
    // Photos only when the message is aimed at the bot (mention, alias, reply,
    // or DM). Never for other bots, never for ambient keyword triggers.
    const includeImages = images.shouldAttachImages({
      authorIsBot, mentioned, named, replyToBot, isDm,
    });
    // Referenced media (images/videos) stays available so a reply to an
    // earlier video can be analysed even if the current message has no media.
    const payload = {
      ...protegeFieldsFor(message, referenced),
      guild_id: message.guildId || null,
      channel_id: message.channelId,
      message_id: message.id,
      is_dm: isDm,
      in_agents: inAgents,
      author: {
        id: message.author.id,
        username: message.author.username,
        display_name: authorName(message),
        bot: authorIsBot,
        avatar_url: message.author.displayAvatarURL({ size: 1024, extension: 'png' }) || null,
      },
      content,
      recent,
      referenced,
      mentions: compactMentions(message, client.user?.id),
      guild: compactGuildInfo(message.guildId || [...allowedGuilds][0]),
      voice_ctx: voiceContextOf(message.guildId, message.author.id),
      memory: loadPrefetchedMemory(message, client.user?.id),
      users: loadUserContext(message, client.user?.id, referenced, trigger),
      skills: loadActiveSkills(),
      trigger,
    };
    if (rafaleRec) payload.rafale = rafaleState.payloadField(rafaleRec);
    // files + attachments_summary always (humans and bots). images/videos
    // stay gated on shouldAttachImages for the triggering message.
    images.withMedia(payload, message, includeImages);
    shrinkPayload(payload);
    mediaPrefetch.applyPayloadFlags(payload);
    const outgoing = rafaleRec ? webhookPayload.finalizeRafaleOutgoing(payload) : payload;
    logPayload(outgoing, startedAt, fetchedAt);

    // No routine accepted the message: nothing will be posted, stop "is typing".
    if (!(await postWebhook(outgoing, conversation, rafaleRec))) stopTypingLoop(message.channelId);
  } catch (err) {
    stopTypingLoop(message.channelId);
    log(`messageCreate handler error: ${err.message}`);
  }
});


// ---- daily roast (once per Paris day, random time 18:00-22:00, AGENTS only) ----
const ROAST_ENABLED = config.DAILY_ROAST;
const ROAST_START_H = 18;
const ROAST_END_H = 22;
let roastTimer = null;
let roastBusy = false;

function roastWindow(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return { start: zonedTimeToUtc(y, m, d, ROAST_START_H, 0, 0), end: zonedTimeToUtc(y, m, d, ROAST_END_H, 0, 0) };
}

async function dailyRoastTick() {
  if (!ROAST_ENABLED || roastBusy || !client.isReady()) return;
  roastBusy = true;
  try {
    const today = parisDateKey();
    let st = roast.loadRoastState();
    if (st.date !== today) {
      const w = roastWindow(today);
      const at = w.start + Math.floor(Math.random() * (w.end - w.start));
      st = { ...st, date: today, scheduled_at: at, window_end: w.end, status: 'scheduled' };
      roast.saveRoastState(st);
      log(`daily-roast scheduled date=${today} at=${new Date(at).toLocaleTimeString('fr-FR', { timeZone: PRESENCE_TZ })} Europe/Paris`);
    }
    if (st.status !== 'scheduled' || Date.now() < st.scheduled_at) return;
    if (Date.now() > st.window_end) {
      roast.saveRoastState({ ...st, status: 'skipped_missed_window' });
      log(`daily-roast skipped date=${today} reason=bridge down past the ${ROAST_END_H}:00 window`);
      return;
    }
    // Claim before firing so a crash/restart can never double-fire.
    roast.saveRoastState({ ...st, status: 'firing', fired_at: Date.now() });
    if (!webhookConfigured()) throw new Error('webhook not configured');
    const guildInfo = compactGuildInfo([...allowedGuilds][0]);
    const payload = await roast.buildRoastPayload({ guildInfo });
    if (!payload) {
      roast.saveRoastState({ ...roast.loadRoastState(), status: 'skipped_no_target' });
      log(`daily-roast skipped date=${today} reason=no eligible target`);
      return;
    }
    const ok = await postWebhook(shrinkPayload(payload));
    const cur = roast.loadRoastState();
    roast.saveRoastState({ ...cur, status: ok ? 'done' : 'failed', done_date: ok ? today : cur.done_date, target_id: payload.target.id, channel_id: payload.channel_id });
    if (ok) roast.recordRoast({ date: today, user_id: payload.target.id, channel_id: payload.channel_id, at: Date.now() });
    log(`daily-roast ${ok ? 'fired' : 'FAILED'} date=${today} target=${payload.target.id} (${payload.target.username}) channel=${payload.channel_id} target_messages=${payload.target_messages.length}`);
  } catch (err) {
    try { roast.saveRoastState({ ...roast.loadRoastState(), status: 'failed', error: err.message }); } catch { /* ignore */ }
    log(`daily-roast error: ${err.message}`);
  } finally {
    roastBusy = false;
  }
}

function startDailyRoast() {
  if (!ROAST_ENABLED || roastTimer) return;
  roast.seedContacts()
    .then((r) => { if (r.seeded) log(`daily-roast contacts seeded n=${Object.keys(r.users).length}`); })
    .catch((err) => log(`daily-roast seed failed: ${err.message}`));
  roastTimer = setInterval(() => { dailyRoastTick(); }, 60_000);
  setTimeout(() => { dailyRoastTick(); }, 15_000);
}

// ---- plan confirmation buttons (Discord Agent Rules, deterministic) ----
// The AI never executes mutating actions: act.sh posts a plan with
// Confirmer/Annuler buttons; only here, on a click by the original requester,
// does the bridge re-verify permissions and execute exactly the stored plan.
const PLAN_BUTTON_RE = /^plan:(confirm|cancel):([a-f0-9]{6,16})$/;
let modLib = null;
function mod() {
  if (!modLib) modLib = require('./mod');
  return modLib;
}

function slashAuthor(interaction) {
  return {
    id: interaction.user.id,
    username: interaction.user.username,
    display_name: interaction.member?.displayName || interaction.user.globalName || interaction.user.username,
    bot: Boolean(interaction.user.bot),
  };
}

function slashAllowed(interaction) {
  if (!interaction.guildId) return false;
  return allowedGuilds.has(interaction.guildId);
}

let statsRendering = false;

async function handleStatsCommand(interaction) {
  if (!slashAllowed(interaction)) {
    await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
    return;
  }
  const userId = interaction.user.id;
  const now = Date.now();
  const cd = slash.checkCooldown(slash.STATS, userId, slash.STATS_COOLDOWN_MS, now);
  if (!cd.ok) {
    await interaction.reply({ content: slash.COOLDOWN_STATS, flags: 64 }).catch(() => {});
    return;
  }
  // One render at a time on the 256 MB machine: refuse instead of queueing.
  if (statsRendering) {
    await interaction.reply({ content: slash.STATS_BUSY, flags: 64 }).catch(() => {});
    return;
  }
  slash.markCooldown(slash.STATS, userId, now);
  statsRendering = true;
  const t0 = Date.now();
  try {
    await interaction.deferReply();
    try { lifetime.bumpStats(); } catch (err) { log(`warn: lifetime stats bump failed: ${err.message}`); }
    const out = await statsRender.renderFresh({ selfId: client.user?.id, now: Date.now() });
    const rss = (process.memoryUsage.rss() / 1048576).toFixed(1);
    log(`slash /stats user=${userId} bytes=${out.bytes} ms=${Date.now() - t0} messages=${out.stats.messages} rss_mb=${rss}`);
    await interaction.editReply({
      files: [{ attachment: out.buffer, name: 'cum-slayer-stats.png' }],
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    log(`slash /stats failed: ${err.message}`);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.deleteReply().catch(() => {});
        await interaction.followUp({ content: slash.STATS_ERROR, flags: 64 });
      } else {
        await interaction.reply({ content: slash.STATS_ERROR, flags: 64 });
      }
    } catch { /* ignore */ }
  } finally {
    statsRendering = false;
  }
}

// ---- /rafale: endless exchange with one bot (see src/rafale.js) ----
async function rafaleAnnounce(channelId, text) {
  try {
    const ch = client.channels.cache.get(channelId) || await client.channels.fetch(channelId);
    if (ch && typeof ch.send === 'function') await ch.send({ content: text, allowedMentions: { parse: [] } });
  } catch (err) {
    log(`rafale announce failed channel=${channelId}: ${err.message}`);
  }
}

async function recentInChannel(channel, limit = RECENT_LIMIT) {
  if (!channel || typeof channel.messages?.fetch !== "function") return [];
  try {
    const fetched = await channel.messages.fetch({ limit });
    return [...fetched.values()]
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map(toRecentItem);
  } catch (err) {
    log(`warn: failed to fetch recent messages for rafale_start in ${channel.id}: ${err.message}`);
    return [];
  }
}

async function fireRafaleStart(options) {
  try {
    return await fireRafaleStartOnce(options);
  } catch (err) {
    log(`rafale_start failed: ${err.message}`);
    return false;
  }
}

async function fireRafaleStartOnce({ record, guild, channel, requester, member, topic }) {
  if (rafaleState.get(record.channel_id) !== record) return false;
  if (!modelSwitch.isActive() && !webhookConfigured()) {
    log("skip rafale_start: no response provider configured");
    return false;
  }
  const startedAt = Date.now();
  if (channel) startTypingLoop(channel);
  const inAgents = Boolean(guild && channelInAgents(guild, record.channel_id));
  const recent = await recentInChannel(channel);
  const fetchedAt = Date.now();
  if (rafaleState.get(record.channel_id) !== record) return false;
  const display = member?.displayName || requester?.globalName || requester?.username || record.started_by_name || null;
  let users;
  if (USERMEM_ENABLED && requester?.id) {
    try {
      const author = userMem.contextFor(requester.id, { limit: USERMEM_AUTHOR_LIMIT, max: 220, role: "author" });
      const others = [];
      if (record.bot_id) {
        const botCtx = userMem.contextFor(record.bot_id, { limit: USERMEM_OTHER_LIMIT, max: 160, role: "rafale_bot" });
        if (botCtx.notes.length || botCtx.recent.length) others.push(botCtx);
      }
      users = { usage: USERMEM_HINT, author, others };
    } catch (err) {
      log(`warn: rafale_start user context failed: ${err.message}`);
    }
  }
  const payload = rafaleMod.assembleRafaleStartPayload({
    record,
    topic,
    inAgents,
    recent,
    guild: compactGuildInfo(guild?.id || [...allowedGuilds][0]),
    guildId: guild?.id || null,
    author: requester ? {
      id: requester.id,
      username: requester.username,
      display_name: display,
      bot: Boolean(requester.bot),
    } : undefined,
    skills: loadActiveSkills(),
    users,
  });
  Object.assign(payload, protegeMod.payloadFields({ authorId: requester?.id, targetIds: [record.bot_id] }));
  record.topic = payload.rafale?.topic;
  const outgoing = webhookPayload.prepareOutgoing(payload, {
    applyFlags: (p) => mediaPrefetch.applyPayloadFlags(p),
  });
  log(`trigger=rafale_start channel=${record.channel_id} bot=${record.bot_id} started_by=${record.started_by} in_agents=${inAgents}`);
  logPayload(outgoing, startedAt, fetchedAt);
  return postWebhook(outgoing, undefined, record);
}

async function handleProtegeCommand(interaction) {
  const sub = interaction.options.getSubcommand(false);
  const targetUser = sub === 'ajouter' || sub === 'retirer' ? interaction.options.getUser('membre') : null;
  const res = protegeMod.handle({
    userId: interaction.user.id,
    userBot: Boolean(interaction.user.bot),
    isGuildOwner: Boolean(interaction.guild && interaction.guild.ownerId === interaction.user.id),
    isAdmin: Boolean(interaction.memberPermissions?.has?.('Administrator')),
    guildAllowed: slashAllowed(interaction),
    sub,
    targetId: targetUser?.id || null,
    selfId: client.user?.id,
    creatorId: CREATOR_USER_ID,
    duree: sub === 'ajouter' ? interaction.options.getString('duree') : null,
    surnoms: sub === 'ajouter' ? interaction.options.getString('surnoms') : null,
    skills: sub === 'liste' ? readActiveSkills() : [],
  });
  log(`slash /protection ${sub} user=${interaction.user.id} target=${targetUser?.id || '-'} result=${res.reason || 'ok'} changed=${res.changed ? 'yes' : 'no'}`);
  await interaction.reply({
    content: res.reply,
    allowedMentions: { parse: [] },
    flags: 64,
  }).catch((err) => log(`slash /protection reply failed: ${err.message}`));
}

async function handleRafaleCommand(interaction) {
  const group = interaction.options.getSubcommandGroup(false) || null;
  const sub = interaction.options.getSubcommand(false);
  const botUser = sub === "on" ? interaction.options.getUser("bot") : null;
  const topic = sub === "on" ? interaction.options.getString("sujet") : null;
  const targetUser = group === "whitelist" ? interaction.options.getUser("membre") : null;
  const chosen = (sub === "on" || sub === "off") ? interaction.options.getChannel("salon") : null;
  const channelId = chosen?.id || interaction.channelId;
  const channelGuild = chosen?.guildId || interaction.guildId;
  // Un membre protégé n'est jamais la cible d'une rafale lancée par quelqu'un d'autre.
  if (sub === 'on' && botUser && protegeMod.shouldRefuseTarget({ requesterId: interaction.user.id, targetId: botUser.id })) {
    log(`slash /rafale refused: protected target=${botUser.id} user=${interaction.user.id}`);
    await interaction.reply({ content: protegeMod.refusalLine(), allowedMentions: { parse: [] }, flags: 64 }).catch(() => {});
    return;
  }
  const res = rafaleState.handle({
    userId: interaction.user.id,
    group,
    sub,
    bot: botUser ? { id: botUser.id, bot: Boolean(botUser.bot), name: botUser.globalName || botUser.username } : null,
    startedByName: interaction.member?.displayName || interaction.user.globalName || interaction.user.username,
    targetId: targetUser?.id || null,
    targetIsBot: Boolean(targetUser?.bot),
    channelId,
    selfId: client.user?.id,
    guildAllowed: slashAllowed(interaction) && allowedGuilds.has(channelGuild),
  });
  log(`slash /rafale ${group ? group + " " : ""}${sub} user=${interaction.user.id} channel=${channelId} started=${res.started ? "yes" : "no"}`);
  if (res.started) {
    silence.resume(channelId);
    const here = channelId === interaction.channelId;
    const reply = here ? res.reply : `C'est lancé dans <#${channelId}>. J'arrive avec un sujet.`;
    await interaction.reply({ content: reply, flags: 64, allowedMentions: { parse: [] } }).catch((err) => log(`slash /rafale reply failed: ${err.message}`));
    const ch = chosen || interaction.channel;
    const guild = (ch && ch.guild) || interaction.guild;
    const ok = await rafaleMod.postStartSafely(
      () => fireRafaleStart({ record: res.started, guild, channel: ch, requester: interaction.user, member: interaction.member, topic }),
      log,
    );
    log(`slash /rafale start ${ok ? "handled" : "failed"} channel=${channelId} bot=${res.started.bot_id}`);
    return;
  }
  const here = channelId === interaction.channelId;
  if (res.announce && !here) {
    await interaction.reply({ content: `Fait, dans <#${channelId}>.`, flags: 64 }).catch(() => {});
    await rafaleAnnounce(channelId, res.announce.text);
    return;
  }
  await interaction.reply({
    content: res.reply,
    allowedMentions: { parse: [] },
    ...(res.ephemeral ? { flags: 64 } : {}),
  }).catch((err) => log(`slash /rafale reply failed: ${err.message}`));
}

async function rafaleTick() {
  try {
    for (const st of rafaleState.tick()) {
      log(`rafale auto-stop channel=${st.record.channel_id} bot=${st.record.bot_id} reason=${st.reason} messages=${st.record.bot_messages}`);
    }
  } catch (err) {
    log(`rafale tick error: ${err.message}`);
  }
}
setInterval(rafaleTick, 30_000).unref();

async function handleFicheCommand(interaction) {
  if (!slashAllowed(interaction)) {
    await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
    return;
  }
  const userId = interaction.user.id;
  const now = Date.now();
  const targetUser = interaction.options.getUser('membre');
  const targetMember = interaction.options.getMember('membre');
  // Fiche / portrait rôti : refusé sur un membre protégé, sauf par lui-même ou Onirez.
  if (targetUser && protegeMod.shouldRefuseTarget({ requesterId: userId, targetId: targetUser.id })) {
    log(`slash /fiche refused: protected target=${targetUser.id} user=${userId}`);
    await interaction.reply({ content: protegeMod.refusalLine(), allowedMentions: { parse: [] }, flags: 64 }).catch(() => {});
    return;
  }
  const memberInfo = slash.ficheMemberInfo(targetMember, targetUser);
  const target = targetUser ? {
    id: targetUser.id,
    username: targetUser.username,
    display_name: targetMember?.displayName || targetUser.globalName || targetUser.username,
    bot: Boolean(targetUser.bot),
  } : null;
  const context = (target && !userMem.isOptedOut(target.id))
    ? userMem.contextFor(target.id, { limit: USERMEM_AUTHOR_LIMIT, max: 220, role: 'target' })
    : undefined;
  let rank = null;
  if (target && slash.storedFicheReply(target.id, target.display_name)) {
    try {
      const board = userMem.leaderboard({ period: 'tout', limit: 200, selfId: client.user?.id });
      const idx = (board.rows || []).findIndex((r) => r.id === target.id);
      if (idx >= 0) rank = idx + 1;
    } catch { /* rank is optional */ }
  }
  const plan = slash.planFicheCommand({
    target,
    selfId: client.user?.id,
    isOptedOut: (id) => userMem.isOptedOut(id),
    stored: (id, name, opts) => slash.storedFicheReply(id, name, opts),
    member: memberInfo,
    context,
    rank,
    cooldown: slash.checkCooldown(slash.FICHE, userId, slash.FICHE_COOLDOWN_MS, now),
    hourly: slash.checkFicheHourly(now),
    webhookConfigured: webhookConfigured(),
  });
  // Instant stored fiche: no AI, no defer, no quota.
  if (plan.mode === 'stored') {
    log(`slash /fiche stored user=${userId} target=${target.id} bot=${target.bot ? 'yes' : 'no'}`);
    await interaction.reply(plan.reply).catch((err) => log(`slash /fiche stored reply failed: ${err.message}`));
    return;
  }
  if (plan.mode === 'local') {
    log(`slash /fiche local user=${userId} target=${target && target.id} reason=${plan.reason}`);
    await interaction.reply(plan.reply).catch(() => {});
    return;
  }

  // AI portrait path for members (and bots) without a stored fiche.
  // plan.pending is fully built by the planner — never reads a `present`
  // variable from the stored-fiche branch (v94 regression: "present is not defined").
  slash.markCooldown(slash.FICHE, userId, now);
  await interaction.deferReply();
  slash.markFicheHourly(now);
  const applicationId = interaction.applicationId || client.application?.id || BOT_APP_ID;
  slash.savePending({
    id: interaction.id,
    applicationId,
    token: interaction.token,
    channelId: interaction.channelId,
    guildId: interaction.guildId,
    userId,
    targetId: plan.pending.targetId,
    targetName: plan.pending.targetName,
    targetAvatar: plan.pending.targetAvatar,
    targetColor: plan.pending.targetColor,
    targetStats: plan.pending.targetStats,
    now,
  });
  const inAgents = channelInAgents(interaction.guild, interaction.channelId);
  const payload = slash.buildFichePayload({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    inAgents,
    requester: slashAuthor(interaction),
    target,
    targetContext: plan.context,
    interactionId: interaction.id,
    member: memberInfo,
  });
  if (slash.payloadContainsSecret(payload, interaction.token)) {
    log('slash /fiche aborted: payload would have included the interaction token');
    try {
      await slash.followUpFiche({ applicationId, token: interaction.token, content: 'J\'ai merdé, réessaie.' });
    } catch (err) {
      log(`slash /fiche token-guard follow-up failed: ${err.message}`);
    }
    slash.deletePending(interaction.id);
    return;
  }
  log(`slash /fiche user=${userId} target=${target.id} bot=${target.bot ? 'yes' : 'no'} interaction=${interaction.id} in_agents=${inAgents}`);
  const ok = await postWebhook(shrinkPayload(payload) || payload);
  if (!ok) {
    log(`slash /fiche webhook failed interaction=${interaction.id}`);
    try {
      await slash.followUpFiche({ applicationId, token: interaction.token, content: 'J\'ai merdé, réessaie.' });
    } catch (err) {
      log(`slash /fiche failure follow-up failed: ${err.message}`);
    }
    slash.deletePending(interaction.id);
  }
}

async function handleRestartCommand(interaction) {
  const userId = interaction.user?.id;
  const decision = restart.decideRestart({
    userId,
    creatorId: CREATOR_USER_ID,
    now: Date.now(),
    lastAt: lastRestartAt,
  });
  // Never trust a username: only interaction.user.id is checked.
  if (!decision.ok) {
    log(`slash /restart refused user=${userId} reason=${decision.reason}`);
    await interaction.reply({ content: decision.reply, flags: 64 }).catch(() => {});
    return;
  }
  lastRestartAt = Date.now();
  await interaction.reply({ content: decision.reply, flags: 64 }).catch((err) => {
    log(`slash /restart reply failed: ${err.message}`);
  });
  setTimeout(() => process.exit(1), 3000).unref();
  await restart.performRestart({
    userId,
    log,
    destroy: () => client.destroy(),
    exit: (code) => process.exit(code),
  });
}

// ---- data-protection confirmation (src/data_delete.js) ----
// forget / optout never run on a chat ask or a routine call: they post an embed
// that mentions the creator. Only a click by the creator executes the request.
async function handleDataDeleteButton(interaction, decision, requestId) {
  const clicker = interaction.user.id;
  if (interaction.guildId && !allowedGuilds.has(interaction.guildId)) {
    await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
    return;
  }
  if (clicker !== config.CREATOR_ID) {
    log(`data-delete click refused request=${requestId} clicker=${clicker} reason=not creator`);
    dataDelete.handleButton({ requestId, decision, clickerId: clicker, messageId: interaction.message?.id }).catch(() => {});
    await interaction.reply({ content: 'Seul Onirez peut valider ou refuser cette demande.', flags: 64 }).catch(() => {});
    return;
  }
  await interaction.deferUpdate();
  log(`data-delete click request=${requestId} decision=${decision} clicker=${clicker}`);
  const res = await dataDelete.handleButton({ requestId, decision, clickerId: clicker, messageId: interaction.message?.id });
  if (!res.ok && res.ephemeral) await interaction.followUp({ content: res.ephemeral, flags: 64 }).catch(() => {});
  log(`data-delete result request=${requestId} decision=${decision} status=${res.request?.status || 'n/a'} ok=${res.ok}`);
}

setInterval(() => {
  dataDelete.sweepExpired().catch((err) => log(`data-delete sweep error: ${err.message}`));
}, 30_000).unref();
setTimeout(() => { dataDelete.sweepExpired().catch(() => {}); }, 10_000).unref();
// Same for action plans: grey out the embed and disable the buttons when the countdown ends.
setInterval(() => {
  require('./mod').sweepExpiredPlans().catch((err) => log(`plan sweep error: ${err.message}`));
}, 30_000).unref();

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      const name = interaction.commandName;
      if (name === restart.COMMAND_NAME) {
        await handleRestartCommand(interaction);
        return;
      }
      if (name === silenceMod.COMMAND_NAME) {
        await silenceMod.handleCommand(interaction, { guildAllowed: slashAllowed(interaction), creatorId: CREATOR_USER_ID, stop: stopConversation });
        return;
      }
      if (name === protegeMod.COMMAND_NAME) {
        await handleProtegeCommand(interaction);
        return;
      }
      if (name === slash.STATS) {
        await handleStatsCommand(interaction);
        return;
      }
      if (name === slash.FICHE) {
        await handleFicheCommand(interaction);
        return;
      }
      if (name === rafaleMod.COMMAND_NAME) {
        await handleRafaleCommand(interaction);
        return;
      }
      if (name === modelSwitchMod.COMMAND_NAME) {
        await modelSwitch.handleCommand(interaction, slashAllowed(interaction));
        return;
      }
      if (name === modelProvenanceMod.COMMAND_NAME) {
        await modelProvenance.handleCommand(interaction, slashAllowed(interaction));
        return;
      }
    }
    if (!interaction.isButton()) return;
    const dd = dataDelete.BUTTON_RE.exec(interaction.customId || '');
    if (dd) {
      await handleDataDeleteButton(interaction, dd[1], dd[2]);
      return;
    }
    const m = PLAN_BUTTON_RE.exec(interaction.customId || '');
    if (!m) return;
    const [, decision, planId] = m;
    const clicker = interaction.user.id;
    const inAllowed = interaction.guildId ? allowedGuilds.has(interaction.guildId) : true;
    if (!inAllowed) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const plan = mod().getPlan(planId);
    if (!plan) {
      await interaction.reply({ content: 'Plan introuvable.', flags: 64 }).catch(() => {});
      return;
    }
    if (plan.requester_id !== clicker) {
      log(`plan click refused plan=${planId} clicker=${clicker} reason=not requester`);
      try { fs.appendFileSync(config.MOD_LOG, `${localTs().slice(0, 19)} plan click refused ${planId} clicker=${clicker} action=${decision} not the requester\n`); } catch { /* journal facultatif */ }
      await interaction.reply({ content: 'Pas touche : seul le demandeur de ce plan peut le confirmer ou l\'annuler.', flags: 64 }).catch(() => {});
      return;
    }
    await interaction.deferUpdate();
    log(`plan click plan=${planId} decision=${decision} clicker=${clicker}`);
    const res = decision === 'confirm'
      ? await mod().executePlan(planId, clicker, interaction.message?.id)
      : await mod().cancelPlan(planId, clicker, interaction.message?.id);
    if (!res.ok && res.ephemeral) {
      await interaction.followUp({ content: res.ephemeral, flags: 64 }).catch(() => {});
    }
    log(`plan result plan=${planId} decision=${decision} status=${res.plan?.status || 'n/a'} ok=${res.ok}`);
  } catch (err) {
    log(`interactionCreate error: ${err.message}`);
    try {
      const msg = interaction.isChatInputCommand?.() ? 'Erreur pendant la commande.' : 'Erreur pendant le traitement du plan.';
      if (interaction.deferred || interaction.replied) await interaction.followUp({ content: msg, flags: 64 });
      else await interaction.reply({ content: msg, flags: 64 });
    } catch { /* ignore */ }
  }
});

// ---- health watchdog (in-process) + heartbeat file for the external one ----
// After a box suspend/VM fork the websocket is dead: a wall-clock jump forces a
// restart at once. Gateway problems must last WATCHDOG_FAILS_TO_EXIT ticks
// (30 s), because a normal Discord reconnect takes about a second. A frozen box
// itself cannot be prevented in-process: nothing runs until it thaws.
const HEARTBEAT_FILE = path.join(DATA_DIR, 'heartbeat');
const WATCHDOG_INTERVAL_MS = Number(process.env.WATCHDOG_INTERVAL_MS || 5_000);
const WATCHDOG_ACTIVITY_MAX_MS = Number(process.env.WATCHDOG_ACTIVITY_MAX_MS || 90_000);
const WATCHDOG_CLOCK_JUMP_MS = Number(process.env.WATCHDOG_CLOCK_JUMP_MS || 30_000);
const WATCHDOG_PING_MAX_MS = 15_000;
const WATCHDOG_STARTUP_GRACE_MS = Number(process.env.WATCHDOG_STARTUP_GRACE_MS || 120_000);
const WATCHDOG_FAILS_TO_EXIT = Number(process.env.WATCHDOG_FAILS_TO_EXIT || 6);
const WATCHDOG_BADPING_TO_EXIT = 4;
const processStartedAt = Date.now();
let lastDispatchAt = 0;
let lastHeartbeatAckAt = 0;
let lastWatchdogTickAt = Date.now();
let watchdogFails = 0;
let watchdogBadPing = 0;
let watchdogRestarting = false;

client.on('raw', () => { lastDispatchAt = Date.now(); });
client.on('debug', (msg) => {
  const m = String(msg);
  if (/heartbeat acknowledged/i.test(m)) lastHeartbeatAckAt = Date.now();
  if (/zombie|resuming session|close code|invalid session|reconnect/i.test(m)) {
    log(`gateway debug: ${m.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
});
client.on('shardDisconnect', (ev, id) => log(`shard disconnect id=${id} code=${ev?.code}`));
client.on('shardReconnecting', (id) => log(`shard reconnecting id=${id}`));
client.on('invalidated', () => { log('session invalidated, exiting for restart'); process.exit(1); });

function writeHeartbeat(h, gw) {
  try {
    const ready = client.isReady() ? 1 : 0;
    const ping = Number.isFinite(h.ping) ? h.ping : -1;
    fs.writeFileSync(
      HEARTBEAT_FILE,
      `${new Date().toISOString()} ping=${ping} idle_ms=${h.idle} pid=${process.pid} ready=${ready} gw=${gw}\n`,
    );
  } catch (err) {
    log(`watchdog warn: heartbeat write failed: ${err.message}`);
  }
}

function forceRestart(reason) {
  if (watchdogRestarting) return;
  watchdogRestarting = true;
  log(`watchdog: forcing restart (${reason})`);
  healthLog.record('watchdog', reason);
  try { stopAllTypingLoops(); } catch { /* ignore */ }
  try { stopAutoVoice(); } catch { /* ignore */ }
  try { voiceGreeter.shutdown(); } catch { /* ignore */ }
  try { stopPresenceRotation(); } catch { /* ignore */ }
  const exitNow = () => process.exit(1);
  try {
    const destroyed = client.destroy();
    if (destroyed && typeof destroyed.then === 'function') {
      destroyed.catch((err) => log(`watchdog: destroy failed: ${err.message}`)).finally(exitNow);
    } else {
      exitNow();
    }
  } catch (err) {
    log(`watchdog: destroy failed: ${err.message}`);
    exitNow();
  }
  setTimeout(exitNow, 3000).unref();
}

function gatewayHealth() {
  const now = Date.now();
  const shards = [...client.ws.shards.values()];
  for (const sh of shards) {
    if (sh.lastPingTimestamp > lastHeartbeatAckAt) lastHeartbeatAckAt = sh.lastPingTimestamp;
  }
  const problems = [];
  const allReady = shards.length > 0 && shards.every((sh) => sh.status === 0);
  if (client.ws.status !== 0 || !allReady) {
    problems.push(`status=${client.ws.status} shards=${shards.map((sh) => sh.status).join(',') || 'none'}`);
  }
  const lastActivity = Math.max(lastDispatchAt, lastHeartbeatAckAt);
  const idle = lastActivity ? now - lastActivity : now - processStartedAt;
  if (idle > WATCHDOG_ACTIVITY_MAX_MS) problems.push(`no gateway ack/dispatch for ${Math.round(idle / 1000)}s`);
  const ping = client.ws.ping;
  // -1/NaN = no sample yet (Discord heartbeat interval is often ~41s). Only a
  // real high ping is a ping failure; silence is caught by idle/status.
  const pingBad = Number.isFinite(ping) && ping >= 0 && ping >= WATCHDOG_PING_MAX_MS;
  return { problems, ping, pingBad, idle };
}

function watchdogTick() {
  const now = Date.now();
  const drifted = now - lastWatchdogTickAt;
  lastWatchdogTickAt = now;
  // setInterval uses a monotonic clock; after a VM suspend/fork, wall time
  // jumps while the timer may only fire once the box thaws. The websocket
  // is already dead in that case, so reconnect immediately.
  if (drifted > WATCHDOG_CLOCK_JUMP_MS) {
    writeHeartbeat({ ping: client.ws?.ping, idle: drifted }, 'bad');
    log(`watchdog clock jump: ${Math.round(drifted / 1000)}s elapsed (expected ${Math.round(WATCHDOG_INTERVAL_MS / 1000)}s)`);
    forceRestart(`wall-clock jump of ${Math.round(drifted / 1000)}s`);
    return;
  }
  if (now - processStartedAt < WATCHDOG_STARTUP_GRACE_MS && !client.isReady()) return;
  let h;
  try {
    h = gatewayHealth();
  } catch (err) {
    h = { problems: [`health check threw: ${err.message}`], ping: NaN, pingBad: true, idle: -1 };
  }
  watchdogBadPing = h.pingBad ? watchdogBadPing + 1 : 0;
  if (watchdogBadPing >= WATCHDOG_BADPING_TO_EXIT) h.problems.push(`ping=${h.ping} bad for ${watchdogBadPing} checks`);
  if (h.problems.length) {
    watchdogFails += 1;
    writeHeartbeat(h, 'bad');
    log(`watchdog unhealthy (${watchdogFails}/${WATCHDOG_FAILS_TO_EXIT}): ${h.problems.join('; ')}`);
    if (watchdogFails >= WATCHDOG_FAILS_TO_EXIT) {
      forceRestart(h.problems.join('; '));
    }
    return;
  }
  watchdogFails = 0;
  writeHeartbeat(h, 'ok');
}
setInterval(watchdogTick, WATCHDOG_INTERVAL_MS);
loopStall.startLoopStallLogger({ log });

process.on('unhandledRejection', (err) => {
  const msg = err && err.stack ? err.stack : String(err);
  log(`unhandledRejection (exiting for restart): ${msg}`);
  healthLog.record('crash', `unhandledRejection: ${msg}`);
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  const msg = err && err.stack ? err.stack : String(err);
  log(`uncaughtException (exiting for restart): ${msg}`);
  healthLog.record('crash', `uncaughtException: ${msg}`);
  process.exit(1);
});

async function flushStores() {
  try { hallStore?.flush(); } catch { /* ignore */ }
  try { lifetime.flush(); } catch { /* ignore */ }
  try { await userMem.flush(); } catch { /* ignore */ }
  try { if (pgStore.isEnabled()) await pgStore.flush(); } catch { /* ignore */ }
}

function isPinnedChannel(guildId, channelId) {
  if (!client.isReady() || !scope.canScanGuildHistory(guildId, allowedGuilds)) return false;
  const guild = client.guilds.cache.get(guildId);
  const channel = guild?.channels.cache.get(channelId);
  return Boolean(guild?.available && guild.members.me && channel?.messages && !channel.isVoiceBased()
    && channelInAgents(guild, channelId)
    && channel.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]));
}

function startPinnedJokes(guildId) {
  const { syncPinnedJokes } = require('./hof_pins');
  const store = getHallStore();
  async function tick() {
    let delay = 30_000;
    try {
      const guild = client.guilds.cache.get(guildId);
      if (!client.isReady() || !guild?.available || !guild.members.me) return;
      delay = 10 * 60_000;
      const channels = [...guild.channels.cache.values()].filter((ch) => isPinnedChannel(guildId, ch.id));
      const optout = userMem.loadOptoutFresh();
      const reviewed = dataIo.readJson(path.join(DATA_DIR, 'site', 'hof-reviewed-pins.json'), {});
      const reviewedPins = new Map(Object.entries(reviewed || {}));
      await syncPinnedJokes({ rest: client.rest, channels, hallOfFame: store, reviewedPins, isOptedOut: (id) => optout.has(id), log });
    } catch {
      log('Hall of Fame pin scan unavailable');
    } finally {
      setTimeout(tick, delay).unref();
    }
  }
  setTimeout(tick, 25_000).unref();
}

// Website (site/), mounted on the act-http server. Off unless SITE=on.
// Any failure here only disables the site; the bridge keeps running.
// État affiché sur /admin/logs : passerelle, cache audio des saluts, redémarrages récents.
// Noms lisibles pour les identifiants du journal, pris dans les caches de discord.js (aucun appel API).
function readNames(ids) {
  const out = {};
  for (const id of ids) {
    const user = client.users.cache.get(id);
    const name = user?.globalName || user?.username || client.channels.cache.get(id)?.name
      || client.guilds.cache.map((g) => g.roles.cache.get(id)?.name || g.members.cache.get(id)?.displayName).find(Boolean);
    if (name) out[id] = String(name).slice(0, 60);
  }
  return out;
}

function readHealth() {
  let voice = null;
  try { voice = voiceGreeter.prefetchStatus(); } catch { /* ignore */ }
  const ping = client.ws?.ping;
  return {
    gateway: {
      ready: client.isReady(),
      ping: Number.isFinite(ping) && ping >= 0 ? Math.round(ping) : null,
      uptimeS: Math.round((Date.now() - processStartedAt) / 1000),
    },
    voice,
    restarts: healthLog.summary(),
  };
}

function createSiteSafe() {
  if (!['1', 'on', 'true'].includes(String(process.env.SITE || 'off').trim().toLowerCase())) return null;
  try {
    const { createDiscordAccess } = require('../site/access');
    const { createHofContext } = require('../site/hof-context');
    const site = require('../site/server').createSite({
      dataDir: config.DATA_DIR,
      viewerAccess: createDiscordAccess(client, allowedGuilds),
      contextFor: createHofContext(client, allowedGuilds),
      isPinnedChannel,
      adminIds: [config.CREATOR_ID],
      readLogs: logStore ? (query) => logStore.tail(query) : null,
      readNames,
      readStats: logStore ? async (query) => ({ ...(await logStore.stats(query)), model: modelSwitch.current() }) : null,
      readHealth,
      historyForGuild: (guildId) => {
        if (GATEWAY_OFF || !scope.canScanGuildHistory(guildId, allowedGuilds)) return null;
        try {
          const { createHistoryRanking, discordHistoryApi } = require('../site/history-ranking');
          const history = createHistoryRanking({
            file: path.join(config.DATA_DIR, 'site', `ranking-${guildId}.sqlite`),
            guildId,
            api: discordHistoryApi(client.rest),
            log,
          });
          history.start(() => client.isReady() && client.guilds.cache.get(guildId)?.available);
          return history;
        } catch {
          log('site ranking history index unavailable');
          return null;
        }
      },
      log,
      health: () => ({ ready: GATEWAY_OFF || client.isReady(), gateway: GATEWAY_OFF ? 'off' : 'on' }),
      version: process.env.SITE_BOT_VERSION || null,
      memberInfo: (id) => {
        for (const gid of allowedGuilds) {
          const m = client.guilds.cache.get(gid)?.members?.cache?.get(String(id));
          if (m) {
            const top = m.roles?.hoist || (m.roles?.highest && m.roles.highest.id !== gid ? m.roles.highest : null);
            return {
              name: m.displayName, bot: m.user?.bot === true,
              avatar: m.user?.avatar || null, guildAvatar: m.avatar || null, guildId: gid,
              role: (top && top.name) || null, roleColor: m.displayColor || null,
            };
          }
        }
        return null;
      },
    });
    if (!GATEWAY_OFF && site.auth.configured && !site.auth.demo && scope.canScanGuildHistory(site.auth.guildId, allowedGuilds)) {
      startPinnedJokes(site.auth.guildId);
    }
    log(`site on (oauth=${site.auth.oauthReady ? 'on' : 'off'}, login=${site.auth.configured ? 'on' : 'off'}, demo=${site.auth.demo ? 'on' : 'off'})`);
    return site;
  } catch (err) {
    log(`site failed to start: ${err.message}`);
    return null;
  }
}

function startActHttp() {
  if (['0', 'false', 'no', 'off', ''].includes(String(process.env.ACT_HTTP ?? 'off').trim().toLowerCase())) return;
  try {
    require('./act_http').start({
      log,
      getReady: () => GATEWAY_OFF || client.isReady(),
      getHealth: () => ({
        gateway: GATEWAY_OFF ? 'off' : 'on',
        postgres: pgStore.isEnabled() ? 'on' : 'off',
      }),
      onVoiceTest: () => voiceGreeter.debugSpeak('Test audio. Un, deux, trois.'),
      onVoiceSay: (text) => voiceGreeter.debugSpeak(text, { maxChars: 300 }),
      onToolResult: (packet) => {
        modelProvenance.recordTool(packet);
        if (packet.tool === 'act' && packet.result.status === 0) {
          const quiet = silenceMod.silentActChannel(packet.stdin);
          if (quiet) stopTypingLoop(quiet);
        }
      },
      silence,
      signalForDelivery: ({ channelId, sourceId, rafaleStart }) =>
        rafaleState.deliverySignal(channelId, sourceId && scope.triggerRecord(sourceId), rafaleStart),
      site: createSiteSafe(),
    });
  } catch (err) {
    log(`act-http failed to start: ${err.message}`);
  }
}

async function shutdown(signal) {
  log(`received ${signal}, shutting down`);
  try { await flushStores(); } catch { /* ignore */ }
  stopAllTypingLoops();
  stopAutoVoice();
  try { voiceGreeter.shutdown(); } catch { /* ignore */ }
  stopPresenceRotation();
  try { client.destroy(); } catch { /* ignore */ }
  try { modelProvenance.close(); } catch { /* ignore */ }
  try { if (logStore) logStore.stop(); } catch { /* ignore */ }
  process.exit(0);
}

process.on('SIGINT', () => { shutdown('SIGINT'); });
process.on('SIGTERM', () => { shutdown('SIGTERM'); });

async function boot() {
  healthLog.record('boot');
  const hs = healthLog.summary();
  if (hs.loop) log(`warn: health alert ${hs.boots1h} démarrages en 1 h, dernier problème: ${hs.lastProblem ? `${hs.lastProblem.kind} ${hs.lastProblem.reason}` : 'inconnu'}`);
  try {
    const r = await pgStore.init();
    if (r.enabled) log('postgres store ready');
  } catch (err) {
    log(`postgres init failed: ${err.message}`);
    if (process.env.DATABASE_URL) process.exit(1);
  }
  if (HALL_OF_FAME) hallOfFame = getHallStore();
  startActHttp();
  if (GATEWAY_OFF) {
    log('gateway off; HTTP health is up, Discord gateway stays disconnected');
    return;
  }
  client.login(process.env.DISCORD_BOT_TOKEN).catch((err) => {
    log(`login failed: ${err.message}`);
    process.exit(1);
  });
}

boot().catch((err) => {
  log(`boot failed: ${err.message}`);
  process.exit(1);
});
