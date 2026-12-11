'use strict';

/**
 * Shape, trim and log-safe summary of routine webhook payloads.
 * Independent of Discord Message objects. Used by the bridge so tests can
 * run the same path without starting a Client.
 */

const PAYLOAD_MAX_CHARS = 80_000;

const PRIORITY_KEYS = [
  'protection_note', 'trigger', 'rafale',
  'message_id', 'channel_id', 'guild_id', 'is_dm', 'in_agents',
  'author', 'content', 'recent', 'referenced', 'mentions',
  'memory', 'users', 'skills', 'guild',
];

function truncate(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

function isRafalePayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  return payload.trigger === 'rafale' || payload.trigger === 'rafale_start' || Boolean(payload.rafale);
}

function ensureShape(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  if (!Array.isArray(payload.recent)) payload.recent = [];
  if (!Array.isArray(payload.skills)) payload.skills = [];
  if (!payload.mentions || typeof payload.mentions !== 'object') {
    payload.mentions = { users: [], roles: [], channels: [] };
  }
  if (!payload.memory || typeof payload.memory !== 'object') {
    payload.memory = { author: null, mentioned: [] };
  }
  if (!Array.isArray(payload.memory.mentioned)) payload.memory.mentioned = [];
  if (payload.users && typeof payload.users === 'object') {
    if (!payload.users.author || typeof payload.users.author !== 'object') payload.users.author = { recent: [] };
    if (!Array.isArray(payload.users.author.recent)) payload.users.author.recent = [];
    if (!Array.isArray(payload.users.others)) payload.users.others = [];
  }
  return payload;
}

/** Drop bulky guild/user history so a truncated routine view still sees trigger + rafale. */
function trimRafaleBulk(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  if (payload.guild && typeof payload.guild === 'object') {
    const g = { ...payload.guild };
    if (Array.isArray(g.members)) g.members = g.members.slice(0, 0);
    if (Array.isArray(g.voice)) g.voice = g.voice.slice(0, 8);
    if (Array.isArray(g.channels)) g.channels = g.channels.slice(0, 20);
    if (Array.isArray(g.roles)) g.roles = g.roles.slice(0, 15);
    payload.guild = g;
  }
  if (payload.users && typeof payload.users === 'object') {
    if (payload.users.author && Array.isArray(payload.users.author.recent)) {
      payload.users.author.recent = payload.users.author.recent.slice(-6);
    }
    if (Array.isArray(payload.users.others)) {
      payload.users.others = payload.users.others.slice(0, 1).map((o) => (
        o && Array.isArray(o.recent) ? { ...o, recent: o.recent.slice(-4) } : o
      ));
    }
  }
  return payload;
}

/** Put trigger and rafale first so a truncated JSON view still shows them. */
function withPriorityKeys(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const out = {};
  for (const k of PRIORITY_KEYS) {
    if (k in payload) out[k] = payload[k];
  }
  for (const k of Object.keys(payload)) {
    if (!(k in out)) out[k] = payload[k];
  }
  return out;
}

function finalizeRafaleOutgoing(payload) {
  ensureShape(payload);
  if (isRafalePayload(payload)) trimRafaleBulk(payload);
  return withPriorityKeys(payload);
}

/**
 * Same fields logPayload prints. Must never throw on a partial payload
 * (v101: payload.memory was undefined → reading .mentioned crashed
 * after the trigger line, so the webhook was never POSTed).
 */
// fetchedAt (ms) = when the Discord history fetch ended: build_ms splits into fetch_ms (network) and sync_ms (loaders + payload).
function summarizePayload(payload, { startedAt, now = Date.now(), lagMs = null, fetchedAt = null } = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const bytes = JSON.stringify(p).length;
  const recent = Array.isArray(p.recent) ? p.recent.length : 0;
  const skills = Array.isArray(p.skills) ? p.skills.length : 0;
  const mentioned = Array.isArray(p.memory && p.memory.mentioned) ? p.memory.mentioned.length : 0;
  let userCtx = 'off';
  if (p.users && p.users.author) {
    const ar = Array.isArray(p.users.author.recent) ? p.users.author.recent.length : 0;
    const ot = Array.isArray(p.users.others) ? p.users.others.length : 0;
    userCtx = `${ar}+${ot}`;
  }
  const buildMs = startedAt != null ? Math.max(0, now - startedAt) : 0;
  const splitBit = fetchedAt != null && startedAt != null
    ? ` fetch_ms=${Math.max(0, fetchedAt - startedAt)} sync_ms=${Math.max(0, now - fetchedAt)}` : '';
  const lagBit = lagMs != null ? ` bridge_lag_ms=${lagMs}` : '';
  return `payload bytes=${bytes} recent=${recent} skills=${skills} mentioned_memories=${mentioned} user_ctx=${userCtx} images=${(p.images || []).length}+${(p.referenced && p.referenced.images || []).length} videos=${(p.videos || []).length}+${(p.referenced && p.referenced.videos || []).length} files=${(p.files || []).length}+${(p.referenced && p.referenced.files || []).length} links=${(p.links || []).length}+${(p.referenced && p.referenced.links || []).length} attachments_summary=${(p.attachments_summary || []).length} embeds=${(p.embeds || []).length}+${(p.referenced && p.referenced.embeds || []).length} guild_roles=${p.guild?.roles?.length ?? 0} guild_channels=${p.guild?.channels?.length ?? 0} simple=${p.simple ? 'yes' : 'no'} prefetch=${p.media_prefetch ? 'queued' : 'no'} build_ms=${buildMs}${splitBit}${lagBit}`;
}

function shrinkPayload(payload, maxChars = PAYLOAD_MAX_CHARS) {
  if (!payload || typeof payload !== 'object') return payload;
  let json = JSON.stringify(payload);
  if (json.length <= maxChars) return payload;
  if (payload.users) {
    payload.users.others = (payload.users.others || []).slice(0, 1);
    if (payload.users.author?.recent) payload.users.author.recent = payload.users.author.recent.slice(-8);
  }
  if (Array.isArray(payload.recent)) {
    for (const item of payload.recent) {
      if (item && item.content) item.content = truncate(item.content, 400);
    }
  }
  // Embeds: first shorten descriptions/fields, then drop them from the oldest recent entries.
  const shrinkEmbeds = (item, descMax) => {
    if (!item || !Array.isArray(item.embeds)) return;
    for (const e of item.embeds) {
      if (!e) continue;
      if (e.description) e.description = truncate(e.description, descMax);
      if (Array.isArray(e.fields)) {
        e.fields = e.fields.slice(0, 4).map((f) => ({ ...f, value: truncate(f.value, 120) }));
      }
    }
  };
  for (const item of payload.recent || []) shrinkEmbeds(item, 300);
  shrinkEmbeds(payload.referenced, 400);
  shrinkEmbeds(payload, 600);
  if (payload.content) payload.content = truncate(payload.content, 800);
  if (payload.referenced && payload.referenced.content) {
    payload.referenced.content = truncate(payload.referenced.content, 400);
  }
  json = JSON.stringify(payload);
  if (json.length > maxChars && payload.memory && Array.isArray(payload.memory.mentioned)) {
    payload.memory.mentioned = payload.memory.mentioned.slice(0, 3);
  }
  json = JSON.stringify(payload);
  if (json.length > maxChars && Array.isArray(payload.recent) && payload.recent.length > 6) {
    payload.recent = payload.recent.slice(-6);
  }
  json = JSON.stringify(payload);
  if (json.length > maxChars && Array.isArray(payload.recent)) {
    // Last resort: older recent entries keep their (annotated) content but lose embeds.
    for (const item of payload.recent.slice(0, -2)) {
      if (item) delete item.embeds;
    }
  }
  return payload;
}

/**
 * The exact outgoing path the bridge uses for rafale / rafale_start
 * after optional I/O (recent, guild, users): shrink, flags, shape, trim, key order.
 */
function prepareOutgoing(payload, { applyFlags } = {}) {
  ensureShape(payload);
  shrinkPayload(payload);
  if (typeof applyFlags === 'function') applyFlags(payload);
  return finalizeRafaleOutgoing(payload);
}

module.exports = {
  PAYLOAD_MAX_CHARS,
  PRIORITY_KEYS,
  truncate,
  isRafalePayload,
  ensureShape,
  trimRafaleBulk,
  withPriorityKeys,
  finalizeRafaleOutgoing,
  summarizePayload,
  shrinkPayload,
  prepareOutgoing,
};
