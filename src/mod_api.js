'use strict';

// Socle des outils serveur (mod.js) : appel REST Discord, cache de la guilde, lectures, constantes et journal.
// Extrait de mod.js sans changement de comportement.

const fs = require('fs');
const { sanitizeMassMentions } = require('./lib');

const config = require('./config');
const API = 'https://discord.com/api/v10';
const GUILD_ID = config.GUILD_ID;
const CREATOR_ID = config.CREATOR_ID;
const BOT_ID = config.BOT_APP_ID;
const ADMINISTRATOR = 1n << 3n;
const MAX_MUTATING = 10;
const MAX_ACTIONS = 15;
const TRIGGER_MAX_AGE_MS = 15 * 60 * 1000;
const TRIGGERS_FILE = config.TRIGGERS_FILE;
const CONSUMED_FILE = config.CONSUMED_FILE;
const MOD_LOG = config.MOD_LOG;
const DISCORD_EPOCH = 1420070400000n;

const READ_ACTIONS = new Set([
  'list_members', 'list_roles', 'list_channels', 'member_info', 'list_bans',
  'audit_log', 'list_emojis', 'poll_info', 'poll_voters',
]);
const OPEN_ACTIONS = new Set(['pin', 'unpin', 'create_thread', 'disconnect_voice']);
const ADMIN_ACTIONS = new Set([
  'delete_message', 'bulk_delete', 'timeout', 'remove_timeout', 'kick', 'ban', 'unban',
  'add_role', 'remove_role', 'create_role', 'edit_role', 'delete_role', 'set_nick',
  'create_channel', 'edit_channel', 'delete_channel', 'move_voice',
  'create_invite', 'edit_message', 'send_dm', 'send_message', 'create_emoji', 'delete_emoji',
]);
const PROTECTED_FROM = new Set(['kick', 'ban', 'timeout', 'remove_role', 'disconnect_voice']);

function ts() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function modLog(line) {
  try { fs.appendFileSync(MOD_LOG, `${ts()} ${line}\n`); } catch { /* ignore */ }
}

class ApiError extends Error {
  constructor(status, body) { super(`Discord API error status=${status} body=${body}`); this.status = status; }
}

function isSnowflake(v) { return typeof v === 'string' && /^\d{5,25}$/.test(v); }
function sf(v, field) {
  const s = v == null ? '' : String(v).trim();
  if (!isSnowflake(s)) throw new Error(`${field} must be a Discord ID`);
  return s;
}
function snowflakeTime(id) { return Number((BigInt(id) >> 22n) + DISCORD_EPOCH); }
function clean(text, max) {
  let s = sanitizeMassMentions(String(text ?? '')).replace(/[\r\n]+/g, ' ').trim();
  if (max && s.length > max) s = s.slice(0, max);
  return s;
}

async function api(method, p, { body, reason, dryRun = false, raw = false } = {}) {
  const url = `${API}${p}`;
  const mutating = method !== 'GET';
  if (dryRun && mutating) {
    console.log(`dry-run ${method} ${url}${reason ? ` reason="${reason}"` : ''}`);
    if (body !== undefined) console.log(JSON.stringify(body).slice(0, 500));
    return { dryRun: true, data: null };
  }
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) throw new Error('DISCORD_BOT_TOKEN is not set');
  const headers = { Authorization: `Bot ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(String(reason).slice(0, 400));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 429) {
      const j = await res.json().catch(() => ({}));
      await new Promise((r) => setTimeout(r, Math.min(5000, Math.ceil((j.retry_after || 1) * 1000))));
      continue;
    }
    const text = await res.text();
    if (!res.ok) throw new ApiError(res.status, String(text).replace(/\s+/g, ' ').slice(0, 300));
    if (raw) return { data: text };
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { data };
  }
  throw new ApiError(429, 'rate limited');
}

// ---------- cached guild lookups (per process) ----------
const cache = {};
async function guild() { return (cache.guild ||= (await api('GET', `/guilds/${GUILD_ID}`)).data); }
async function roles() { return (cache.roles ||= (await api('GET', `/guilds/${GUILD_ID}/roles`)).data); }
async function channel(id) {
  cache.ch ||= {};
  if (!cache.ch[id]) cache.ch[id] = (await api('GET', `/channels/${id}`)).data;
  return cache.ch[id];
}
async function member(userId) {
  cache.m ||= {};
  if (cache.m[userId] === undefined) {
    try { cache.m[userId] = (await api('GET', `/guilds/${GUILD_ID}/members/${userId}`)).data; } catch (e) {
      if (e.status === 404) cache.m[userId] = null; else throw e;
    }
  }
  return cache.m[userId];
}

async function guildChannel(id, field = 'channel_id') {
  const cid = sf(id, field);
  const ch = await channel(cid);
  if (!ch || ch.guild_id !== GUILD_ID) throw new Error(`${field} ${cid} is not in the allowed guild`);
  return ch;
}
async function guildMember(id, field = 'user_id') {
  const uid = sf(id, field);
  const m = await member(uid);
  if (!m) throw new Error(`user ${uid} is not a member of the allowed guild`);
  return m;
}
async function guildRole(id) {
  const rid = sf(id, 'role_id');
  const r = (await roles()).find((x) => x.id === rid);
  if (!r) throw new Error(`role ${rid} is not in the allowed guild`);
  return r;
}
async function isProtected(userId) {
  if (userId === CREATOR_ID) return 'creator';
  const g = await guild();
  if (userId === g.owner_id) return 'server owner';
  if (userId === BOT_ID) return 'bot itself';
  return null;
}
function hasAdminBit(perms) {
  try { return (BigInt(String(perms ?? '0')) & ADMINISTRATOR) === ADMINISTRATOR; } catch { return true; }
}
function checkPerms(perms) {
  if (perms === undefined || perms === null) return undefined;
  const s = String(perms);
  if (!/^\d{1,25}$/.test(s)) throw new Error('permissions must be a decimal bitfield string');
  if (hasAdminBit(s)) throw new Error('granting Administrator is forbidden');
  return s;
}
function roleBody(a) {
  const b = {};
  if (a.name !== undefined) {
    b.name = clean(a.name, 100);
    if (/^@?(everyone|here)$/i.test(b.name.replace(/[{}]/g, ''))) throw new Error('forbidden role name');
  }
  if (a.color !== undefined) b.color = typeof a.color === 'string' ? parseInt(a.color.replace('#', ''), 16) : Number(a.color);
  if (a.hoist !== undefined) b.hoist = Boolean(a.hoist);
  if (a.mentionable !== undefined) b.mentionable = Boolean(a.mentionable);
  const perms = checkPerms(a.permissions);
  if (perms !== undefined) b.permissions = perms;
  return b;
}
const CHANNEL_KINDS = { text: 0, voice: 2, category: 4, announcement: 5, stage: 13, forum: 15 };
function channelBody(a, creating) {
  const b = {};
  if (a.name !== undefined) b.name = clean(a.name, 100);
  if (creating && !b.name) throw new Error('name is required');
  if (a.topic !== undefined) b.topic = clean(a.topic, 1024);
  if (a.nsfw !== undefined) b.nsfw = Boolean(a.nsfw);
  if (a.slowmode !== undefined) b.rate_limit_per_user = Math.max(0, Math.min(21600, Number(a.slowmode) || 0));
  if (a.user_limit !== undefined) b.user_limit = Math.max(0, Math.min(99, Number(a.user_limit) || 0));
  if (a.position !== undefined) b.position = Number(a.position) || 0;
  if (creating) {
    const kind = String(a.kind || 'text');
    if (!(kind in CHANNEL_KINDS)) throw new Error(`kind must be one of ${Object.keys(CHANNEL_KINDS).join('/')}`);
    b.type = CHANNEL_KINDS[kind];
  }
  return b;
}

// ---------- compact read formatters ----------
const CH_TYPE = { 0: 'text', 2: 'voice', 4: 'category', 5: 'announcement', 10: 'thread', 11: 'thread', 12: 'private_thread', 13: 'stage', 15: 'forum', 16: 'media' };
function fmtRole(r) {
  return { id: r.id, name: r.name, position: r.position, admin: hasAdminBit(r.permissions), managed: !!r.managed };
}
function fmtMember(m) {
  return {
    id: m.user?.id, username: m.user?.username, name: m.nick || m.user?.global_name || m.user?.username,
    bot: !!m.user?.bot, roles: m.roles, timeout_until: m.communication_disabled_until || null, joined_at: m.joined_at,
  };
}


function classify(type) {
  if (READ_ACTIONS.has(type)) return 'read';
  if (OPEN_ACTIONS.has(type)) return 'open';
  if (ADMIN_ACTIONS.has(type)) return 'admin';
  return null;
}

function readJson(file, fallback) {
  return require('./data_io').readJson(file, fallback);
}

function resetCache() { for (const k of Object.keys(cache)) delete cache[k]; }

const PLANS_FILE = config.PLANS_FILE;
const PLAN_TTL_MS = 10 * 60 * 1000;

module.exports = {
  BOT_ID,
  CHANNEL_KINDS,
  CH_TYPE,
  CONSUMED_FILE,
  CREATOR_ID,
  GUILD_ID,
  MAX_ACTIONS,
  MAX_MUTATING,
  PLANS_FILE,
  PLAN_TTL_MS,
  PROTECTED_FROM,
  READ_ACTIONS,
  TRIGGERS_FILE,
  TRIGGER_MAX_AGE_MS,
  api,
  cache,
  channel,
  channelBody,
  classify,
  clean,
  fmtMember,
  fmtRole,
  guild,
  guildChannel,
  guildMember,
  guildRole,
  hasAdminBit,
  isProtected,
  isSnowflake,
  member,
  modLog,
  readJson,
  resetCache,
  roleBody,
  roles,
  sf,
  snowflakeTime,
  ADMIN_ACTIONS, OPEN_ACTIONS,
};
