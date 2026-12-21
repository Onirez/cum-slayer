'use strict';

/**
 * Deterministic enforcement of the server's Discord Agent Rules (see AGENTS.md).
 *  - AGENTS category scope (channel, thread parent, or the category itself).
 *  - Explicit @ mention detection (content token, not a reply ping).
 *  - Trigger decision (pure function, unit-testable).
 *  - DM rule: anyone who DMs the bot is recorded as having interacted;
 *    unsolicited DMs (bot writes first) are still refused.
 *  - Unsolicited-message guard for the side scripts (send/embed/reply).
 * DISCORD_BOT_TOKEN is read from the environment only and never logged.
 */

const fs = require('fs');
const path = require('path');

const config = require('./config');
const dataIo = require('./data_io');
const pgStore = require('./pg_store');
const AGENTS_CATEGORY_ID = config.AGENTS_CATEGORY_ID;
const BOT_ID = config.BOT_APP_ID;
const TRIGGERS_FILE = config.TRIGGERS_FILE;
const INTERACTIONS_FILE = config.INTERACTIONS_FILE;
const THREAD_TYPES = new Set([10, 11, 12]);
const DM_TYPES = new Set([1, 3]);
const SOLICITED_WINDOW_MS = 15 * 60 * 1000;

function canScanGuildHistory(guildId, allowedGuilds) {
  return /^\d{5,30}$/.test(String(guildId)) && allowedGuilds.has(String(guildId));
}

function readJson(file, fallback) {
  return dataIo.readJson(file, fallback);
}

function writeJsonAtomic(file, value) {
  dataIo.writeJsonAtomic(file, value, { space: 1 });
}

/** Simple cross-process lock (O_EXCL lock file, stale after 10 s).
 *  When Postgres is the canonical store, callers already serialize in-process. */
function withLock(file, fn) {
  if (pgStore.isEnabled()) return fn();
  const lock = `${file}.lock`;
  const start = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      fs.closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 10_000) { fs.unlinkSync(lock); continue; }
      } catch { /* raced */ }
      if (Date.now() - start > 5_000) throw new Error(`lock timeout on ${path.basename(file)}`, { cause: e });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch { /* ignore */ } }
}

/**
 * Pure scope check. `lookup(id)` returns { id, type, parent_id } or null.
 * In AGENTS = the category itself, a channel whose parent is the category,
 * or a thread whose parent channel is in the category.
 */
function isInAgents(channelId, lookup) {
  if (!channelId) return false;
  if (channelId === AGENTS_CATEGORY_ID) return true;
  const ch = lookup(channelId);
  if (!ch) return false;
  if (ch.parent_id === AGENTS_CATEGORY_ID) return true;
  if (THREAD_TYPES.has(ch.type) && ch.parent_id) {
    if (ch.parent_id === AGENTS_CATEGORY_ID) return true;
    const parent = lookup(ch.parent_id);
    return Boolean(parent && parent.parent_id === AGENTS_CATEGORY_ID);
  }
  return false;
}

/** Explicit @ mention = the mention token is literally in the content. */
function hasExplicitMention(content, botId = BOT_ID, botRoleIds = []) {
  const s = String(content || '');
  if (new RegExp(`<@!?${botId}>`).test(s)) return true;
  for (const rid of botRoleIds) if (rid && s.includes(`<@&${rid}>`)) return true;
  return false;
}

/**
 * Pure trigger decision.
 * flags: { isDm, inAgents, explicitMention, mentioned, named, replyToBot, keyword }
 * Other bots follow the SAME rules as humans (creator exception, AGENTS.md);
 * the bot's own messages are filtered before this in bridge.js and bot loops
 * are capped by BotLoopGuard.
 * Returns { trigger|null, skipped|null } where skipped names the trigger a
 * message would have had in AGENTS but which is out of scope here.
 */
function decideTrigger(f) {
  if (f.isDm) return { trigger: 'dm', skipped: null };
  if (f.inAgents) {
    if (f.mentioned || f.explicitMention) return { trigger: 'mention', skipped: null };
    if (f.named) return { trigger: 'name', skipped: null };
    if (f.replyToBot) return { trigger: 'reply_to_bot', skipped: null };
    if (f.keyword) return { trigger: 'keyword', skipped: null };
    return { trigger: null, skipped: null };
  }
  if (f.explicitMention) return { trigger: 'mention', skipped: null };
  // Creator-approved exception (AGENTS.md): replies to the bot's own messages
  // trigger in every channel. Names/aliases/keyword stay AGENTS-only.
  if (f.replyToBot) return { trigger: 'reply_to_bot', skipped: null };
  const skipped = f.mentioned ? 'mention(no @ token)' : f.named ? 'name' : f.keyword ? 'keyword' : null;
  return { trigger: null, skipped };
}

// ---------- anti-loop guard for bot authors ----------
/**
 * Deterministic cap on bot-to-bot conversations, per channel:
 *  - at most `max` consecutive replies by this bot to bot authors;
 *  - a human (non-bot) message in the channel resets the streak to 0;
 *  - the streak also resets after `idleMs` with no bot-triggered reply
 *    (ignored bot messages while capped do not extend the timer);
 *  - at least `authorCooldownMs` between two triggers from the same bot.
 * Humans are never checked against this guard.
 */
class BotLoopGuard {
  constructor({ maxPerWindow = 5, idleMs, windowMs, authorCooldownMs = 5_000 } = {}) {
    this.max = Math.max(1, Number(maxPerWindow) || 5);
    this.idleMs = Math.max(0, Number(idleMs ?? windowMs ?? 20_000) || 20_000);
    this.cooldown = Math.max(0, Number(authorCooldownMs) || 0);
    this.channels = new Map(); // channelId -> { count, lastReplyAt }
    this.lastByAuthor = new Map(); // botAuthorId -> ts
  }
  _state(channelId, now = Date.now()) {
    const id = String(channelId);
    const st = this.channels.get(id);
    if (!st) return { id, count: 0, lastReplyAt: 0 };
    if (this.idleMs && st.lastReplyAt && now - st.lastReplyAt >= this.idleMs) {
      this.channels.delete(id);
      return { id, count: 0, lastReplyAt: 0 };
    }
    return { id, count: st.count, lastReplyAt: st.lastReplyAt };
  }
  noteHuman(channelId) { this.channels.delete(String(channelId)); }
  isCapped(channelId, now = Date.now()) {
    return this._state(channelId, now).count >= this.max;
  }
  check(channelId, authorId, now = Date.now()) {
    const last = this.lastByAuthor.get(String(authorId)) || 0;
    if (this.cooldown && now - last < this.cooldown) {
      return { ok: false, reason: `bot author cooldown (${this.cooldown}ms)` };
    }
    const st = this._state(channelId, now);
    if (st.count >= this.max) {
      const mins = Math.round(this.idleMs / 60000);
      return { ok: false, reason: `max ${this.max} consecutive bot replies in this channel until a human posts or ${mins} min idle` };
    }
    return { ok: true };
  }
  record(channelId, authorId, now = Date.now()) {
    const st = this._state(channelId, now);
    const next = { count: st.count + 1, lastReplyAt: now };
    this.channels.set(st.id, next);
    this.lastByAuthor.set(String(authorId), now);
    return next;
  }
}

// ---------- bot pre-filter (saves routine runs) ----------
/**
 * Word-boundary match of the names that always address us, for humans and
 * bots alike: cum, cûm, slayer (so "cum slayer" / "cûm slayer" too), case
 * insensitive, accents optional. "document" does not match.
 */
function namesCum(content) {
  const text = String(content || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return /(?<![\p{L}\p{N}_])(?:cum|slayer)(?![\p{L}\p{N}_])/u.test(text);
}

/**
 * A bot message is forwarded when it is addressed to us: a real mention
 * (user or bot role), a reply to one of our messages, or one of our names
 * (see namesCum). Anything else (e.g. a bot answering someone else) is dropped.
 * Humans are never filtered by this.
 */
function botAddressedToUs({ mentioned, explicitMention, replyToBot, content } = {}) {
  return Boolean(mentioned || explicitMention || replyToBot || namesCum(content));
}

/**
 * Per-channel clash cap: after `max` consecutive forwarded bot messages
 * addressed to us with no human message in between, further bot messages in
 * that channel are dropped until a human speaks. In-memory, human reset only.
 * Rafale bypasses this (the caller never consults it while rafale is active).
 */
class BotClashCap {
  constructor({ max = 5 } = {}) {
    this.max = Math.max(1, Number(max) || 5);
    this.counts = new Map(); // channelId -> consecutive forwarded bot messages
  }
  noteHuman(channelId) { this.counts.delete(String(channelId)); }
  count(channelId) { return this.counts.get(String(channelId)) || 0; }
  isCapped(channelId) { return this.count(channelId) >= this.max; }
  record(channelId) {
    const id = String(channelId);
    const next = this.count(id) + 1;
    this.counts.set(id, next);
    return next;
  }
}

// ---------- DM rule: prior interaction ----------
function loadInteractions() {
  const doc = readJson(INTERACTIONS_FILE, null);
  if (doc && doc.users && typeof doc.users === 'object') return doc;
  // Seed from the trigger history (those users already triggered the bot).
  const seeded = { users: {} };
  for (const t of readJson(TRIGGERS_FILE, { triggers: [] }).triggers || []) {
    if (t && t.author_id) seeded.users[t.author_id] = { first: t.at || Date.now(), last: t.at || Date.now(), kind: `trigger:${t.trigger}` };
  }
  return seeded;
}

function hasInteracted(userId) {
  if (!userId) return false;
  return Boolean(loadInteractions().users[String(userId)]);
}

function recordInteraction(userId, kind) {
  if (!userId || String(userId) === BOT_ID) return;
  withLock(INTERACTIONS_FILE, () => {
    const doc = loadInteractions();
    const id = String(userId);
    const now = Date.now();
    const prev = doc.users[id];
    doc.users[id] = { first: prev?.first || now, last: now, kind: kind || prev?.kind || 'interaction' };
    writeJsonAtomic(INTERACTIONS_FILE, doc);
  });
}

// ---------- REST helpers for side scripts ----------
async function restGetChannel(id) {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) throw new Error('DISCORD_BOT_TOKEN is not set');
  const res = await fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(id)}`, { headers: { Authorization: `Bot ${token}` } });
  if (!res.ok) return null;
  return res.json();
}

async function restInAgents(channelId) {
  const cache = new Map();
  const first = await restGetChannel(channelId);
  if (first) cache.set(first.id, first);
  if (first && THREAD_TYPES.has(first.type) && first.parent_id) {
    const parent = await restGetChannel(first.parent_id);
    if (parent) cache.set(parent.id, parent);
  }
  return { inAgents: isInAgents(String(channelId), (id) => cache.get(id) || null), channel: first };
}

function recentTriggerIn(channelId, maxAgeMs = SOLICITED_WINDOW_MS) {
  const now = Date.now();
  return (readJson(TRIGGERS_FILE, { triggers: [] }).triggers || [])
    .some((t) => t.channel_id === String(channelId) && now - (t.at || 0) <= maxAgeMs);
}

function triggerRecord(messageId) {
  return (readJson(TRIGGERS_FILE, { triggers: [] }).triggers || []).find((t) => t.message_id === String(messageId)) || null;
}

function triggerForChannel(channelId, messageId) {
  const record = triggerRecord(messageId);
  if (!record?.channel_id) return null;
  if (record.channel_id !== String(channelId)) {
    throw new Error('refused: trigger message belongs to another channel (Discord Agent Rules)');
  }
  return record;
}

/**
 * Side-script guard: posting in a channel is allowed in AGENTS, in a DM, or
 * where the bot was solicited (a recorded trigger in the last 15 minutes).
 */

/** Recipient of a DM / group-DM channel, if Discord included one. */
function dmRecipientId(channel) {
  if (!channel || typeof channel !== 'object') return null;
  const rec = Array.isArray(channel.recipients) && channel.recipients[0];
  if (rec && rec.id) return String(rec.id);
  if (channel.recipient && channel.recipient.id) return String(channel.recipient.id);
  if (channel.recipient_id) return String(channel.recipient_id);
  return null;
}

function anyTriggerInChannel(channelId) {
  const id = String(channelId || '');
  if (!id) return false;
  return (readJson(TRIGGERS_FILE, { triggers: [] }).triggers || [])
    .some((t) => t && t.channel_id === id);
}

/**
 * May we post in this DM? Yes if the user already DMed / triggered / was
 * replied to, or if this channel has a recorded trigger (they wrote first).
 * Never used to open a new unsolicited DM.
 */
function dmReplyAllowed(channel, channelId, deps = {}) {
  const recent = deps.recentTriggerIn || recentTriggerIn;
  const has = deps.hasInteracted || hasInteracted;
  const any = deps.anyTriggerInChannel || anyTriggerInChannel;
  const id = String(channelId || (channel && channel.id) || '');
  if (id && recent(id)) return 'recent-trigger';
  const uid = dmRecipientId(channel);
  if (uid && has(uid)) return 'dm-interacted';
  if (id && any(id)) return 'dm-channel-trigger';
  return null;
}

async function assertMaySpeakIn(channelId, deps = {}) {
  const recent = deps.recentTriggerIn || recentTriggerIn;
  if (recent(channelId)) return 'recent-trigger';
  const lookup = deps.restInAgents || restInAgents;
  const { inAgents, channel } = await lookup(channelId);
  if (inAgents) return 'agents';
  if (channel && DM_TYPES.has(channel.type)) {
    const why = dmReplyAllowed(channel, channelId, deps);
    if (why) return why;
    throw new Error('refused: no prior interaction with this DM user (Discord Agent Rules)');
  }
  throw new Error('refused: outside the AGENTS category the bot only speaks where it was @mentioned (Discord Agent Rules)');
}

module.exports = {
  AGENTS_CATEGORY_ID, BOT_ID, INTERACTIONS_FILE, THREAD_TYPES, DM_TYPES,
  readJson, writeJsonAtomic, withLock,
  isInAgents, hasExplicitMention, decideTrigger, BotLoopGuard, BotClashCap, botAddressedToUs, namesCum, canScanGuildHistory,
  loadInteractions, hasInteracted, recordInteraction,
  restInAgents, recentTriggerIn, triggerRecord, triggerForChannel, assertMaySpeakIn,
  dmRecipientId, dmReplyAllowed, anyTriggerInChannel,
};
