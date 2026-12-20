'use strict';

// Actions Discord de mod.js : le tableau `handlers`, la vérification du demandeur (`verifyRequester`) et les lectures
// immédiates (`runActions`). Extrait de mod.js sans changement de comportement.

const { BOT_ID, CH_TYPE, CONSUMED_FILE, CREATOR_ID, GUILD_ID, MAX_ACTIONS, TRIGGERS_FILE, TRIGGER_MAX_AGE_MS, api, cache, channel, channelBody, classify, clean, fmtMember, fmtRole, guild, guildChannel, guildMember, guildRole, hasAdminBit, isSnowflake, member, readJson, roleBody, roles, sf, snowflakeTime } = require('./mod_api');
const { sanitizeMassMentions, splitContent, allowedMentions } = require('./lib');

// ---------- actions ----------
const handlers = {
  async list_roles() {
    const rs = (await roles()).slice().sort((a, b) => b.position - a.position);
    return rs.map(fmtRole);
  },
  async list_channels() {
    const chs = (await api('GET', `/guilds/${GUILD_ID}/channels`)).data;
    return chs.sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((c) => ({
      id: c.id, name: c.name, type: CH_TYPE[c.type] || String(c.type), parent_id: c.parent_id || null, nsfw: !!c.nsfw,
    }));
  },
  async list_members(a) {
    const limit = Math.max(1, Math.min(1000, Number(a.limit) || 100));
    let ms;
    if (a.query) {
      ms = (await api('GET', `/guilds/${GUILD_ID}/members/search?query=${encodeURIComponent(String(a.query).slice(0, 100))}&limit=${Math.min(limit, 1000)}`)).data;
    } else {
      ms = (await api('GET', `/guilds/${GUILD_ID}/members?limit=${limit}`)).data;
    }
    return ms.map(fmtMember);
  },
  async member_info(a) { return fmtMember(await guildMember(a.user_id)); },
  async list_bans(a) {
    const limit = Math.max(1, Math.min(1000, Number(a.limit) || 100));
    const bans = (await api('GET', `/guilds/${GUILD_ID}/bans?limit=${limit}`)).data;
    return bans.map((b) => ({ id: b.user?.id, username: b.user?.username, reason: b.reason }));
  },
  async audit_log(a) {
    const q = new URLSearchParams({ limit: String(Math.max(1, Math.min(50, Number(a.limit) || 10))) });
    if (a.action_type !== undefined) q.set('action_type', String(Number(a.action_type)));
    if (a.user_id) q.set('user_id', sf(a.user_id, 'user_id'));
    const log = (await api('GET', `/guilds/${GUILD_ID}/audit-logs?${q}`)).data;
    return (log.audit_log_entries || []).map((e) => ({
      id: e.id, action_type: e.action_type, user_id: e.user_id, target_id: e.target_id, reason: e.reason || null,
      at: new Date(snowflakeTime(e.id)).toISOString(),
    }));
  },
  // Sondage natif (lecture seule). Discord interdit aux apps de voter : aucun handler de vote.
  async poll_info(a) {
    const ch = await guildChannel(a.channel_id);
    const mid = sf(a.message_id, 'message_id');
    const m = (await api('GET', `/channels/${ch.id}/messages/${mid}`)).data;
    const poll = require('./poll');
    const info = poll.collectPoll(m);
    if (!info) throw new Error('this message has no native poll');
    return { message_id: m.id, channel_id: ch.id, author_id: m.author?.id || null, poll: info, reactions: poll.collectReactions(m) };
  },
  async poll_voters(a) {
    const ch = await guildChannel(a.channel_id);
    const mid = sf(a.message_id, 'message_id');
    const aid = Number(a.answer_id);
    if (!Number.isInteger(aid) || aid < 1 || aid > 10) throw new Error('answer_id must be 1-10');
    const limit = Math.max(1, Math.min(100, Number(a.limit) || 25));
    const r = (await api('GET', `/channels/${ch.id}/polls/${mid}/answers/${aid}?limit=${limit}`)).data;
    const users = Array.isArray(r && r.users) ? r.users : [];
    return { message_id: mid, answer_id: aid, count: users.length, users: users.map((u) => ({ id: u.id, name: u.global_name || u.username || u.id })) };
  },
  async list_emojis() {
    const es = (await api('GET', `/guilds/${GUILD_ID}/emojis`)).data;
    return es.map((e) => ({ id: e.id, name: e.name, animated: !!e.animated, tag: `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` }));
  },

  async pin(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const mid = sf(a.message_id, 'message_id');
    try { await api('PUT', `/channels/${ch.id}/messages/pins/${mid}`, { reason: ctx.reason, dryRun: ctx.dryRun }); } catch (e) {
      if (e.status !== 404) throw e;
      await api('PUT', `/channels/${ch.id}/pins/${mid}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    }
    return { pinned: mid };
  },
  async unpin(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const mid = sf(a.message_id, 'message_id');
    try { await api('DELETE', `/channels/${ch.id}/messages/pins/${mid}`, { reason: ctx.reason, dryRun: ctx.dryRun }); } catch (e) {
      if (e.status !== 404) throw e;
      await api('DELETE', `/channels/${ch.id}/pins/${mid}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    }
    return { unpinned: mid };
  },
  async create_thread(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const name = clean(a.name, 100);
    if (!name) throw new Error('name is required');
    const minutes = [60, 1440, 4320, 10080].includes(Number(a.auto_archive_minutes)) ? Number(a.auto_archive_minutes) : 1440;
    let r;
    if (a.message_id) {
      r = await api('POST', `/channels/${ch.id}/messages/${sf(a.message_id, 'message_id')}/threads`, { body: { name, auto_archive_duration: minutes }, reason: ctx.reason, dryRun: ctx.dryRun });
    } else {
      r = await api('POST', `/channels/${ch.id}/threads`, { body: { name, auto_archive_duration: minutes, type: a.private ? 12 : 11 }, reason: ctx.reason, dryRun: ctx.dryRun });
    }
    return { thread_id: r.data?.id || null };
  },

  async delete_message(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const mid = sf(a.message_id, 'message_id');
    await api('DELETE', `/channels/${ch.id}/messages/${mid}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    return { deleted: mid };
  },
  async bulk_delete(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const count = Math.max(1, Math.min(100, Number(a.count) || 0));
    const userFilter = a.user_id ? sf(a.user_id, 'user_id') : null;
    const msgs = (await api('GET', `/channels/${ch.id}/messages?limit=${userFilter ? 100 : count}`)).data;
    const cutoff = Date.now() - 14 * 24 * 3600 * 1000 + 60_000;
    let ids = msgs.filter((m) => !m.pinned && (!userFilter || m.author?.id === userFilter)).map((m) => m.id);
    ids = ids.slice(0, count).filter((id) => snowflakeTime(id) > cutoff);
    if (ids.length === 0) return { deleted: 0 };
    if (ids.length === 1) await api('DELETE', `/channels/${ch.id}/messages/${ids[0]}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    else await api('POST', `/channels/${ch.id}/messages/bulk-delete`, { body: { messages: ids }, reason: ctx.reason, dryRun: ctx.dryRun });
    return { deleted: ids.length };
  },
  async edit_message(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const mid = sf(a.message_id, 'message_id');
    const m = (await api('GET', `/channels/${ch.id}/messages/${mid}`)).data;
    if (m.author?.id !== BOT_ID) throw new Error('can only edit messages sent by the bot');
    const content = sanitizeMassMentions(String(a.content ?? '')).slice(0, 2000);
    if (!content.trim()) throw new Error('content is required');
    await api('PATCH', `/channels/${ch.id}/messages/${mid}`, { body: { content, allowed_mentions: allowedMentions() }, dryRun: ctx.dryRun });
    return { edited: mid };
  },
  async send_message(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const ids = [];
    for (const chunk of splitContent(sanitizeMassMentions(a.text))) {
      if (!chunk.trim()) continue;
      const r = await api('POST', `/channels/${ch.id}/messages`, { body: { content: chunk, allowed_mentions: allowedMentions() }, dryRun: ctx.dryRun });
      if (r.data?.id) ids.push(r.data.id);
    }
    return { sent: ids };
  },
  async send_dm(a, ctx) {
    const m = await guildMember(a.user_id);
    if (!require('./scope').hasInteracted(m.user.id)) throw new Error('refused: no prior interaction with this user (DM rule)');
    const text = sanitizeMassMentions(a.text);
    if (!text.trim()) throw new Error('text is required');
    const dm = await api('POST', '/users/@me/channels', { body: { recipient_id: m.user.id }, dryRun: ctx.dryRun });
    const cid = dm.data?.id || 'DRY_RUN_DM';
    for (const chunk of splitContent(text)) {
      if (chunk.trim()) await api('POST', `/channels/${cid}/messages`, { body: { content: chunk, allowed_mentions: allowedMentions() }, dryRun: ctx.dryRun });
    }
    return { dm: m.user.id };
  },

  async timeout(a, ctx) {
    const m = await guildMember(a.user_id);
    const secs = Math.max(1, Math.min(28 * 24 * 3600, Number(a.duration_seconds) || 600));
    const until = new Date(Date.now() + secs * 1000).toISOString();
    await api('PATCH', `/guilds/${GUILD_ID}/members/${m.user.id}`, { body: { communication_disabled_until: until }, reason: ctx.reason, dryRun: ctx.dryRun });
    return { timeout: m.user.id, until };
  },
  async remove_timeout(a, ctx) {
    const m = await guildMember(a.user_id);
    await api('PATCH', `/guilds/${GUILD_ID}/members/${m.user.id}`, { body: { communication_disabled_until: null }, reason: ctx.reason, dryRun: ctx.dryRun });
    return { untimeout: m.user.id };
  },
  async kick(a, ctx) {
    const m = await guildMember(a.user_id);
    await api('DELETE', `/guilds/${GUILD_ID}/members/${m.user.id}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    return { kicked: m.user.id };
  },
  async ban(a, ctx) {
    const uid = sf(a.user_id, 'user_id');
    const del = Math.max(0, Math.min(604800, Number(a.delete_message_seconds) || 0));
    await api('PUT', `/guilds/${GUILD_ID}/bans/${uid}`, { body: { delete_message_seconds: del }, reason: ctx.reason, dryRun: ctx.dryRun });
    return { banned: uid };
  },
  async unban(a, ctx) {
    const uid = sf(a.user_id, 'user_id');
    await api('DELETE', `/guilds/${GUILD_ID}/bans/${uid}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    return { unbanned: uid };
  },
  async add_role(a, ctx) {
    const m = await guildMember(a.user_id);
    const r = await guildRole(a.role_id);
    if (r.id === GUILD_ID || r.managed) throw new Error('cannot assign @everyone or managed roles');
    if (hasAdminBit(r.permissions)) throw new Error('granting an Administrator role is forbidden');
    await api('PUT', `/guilds/${GUILD_ID}/members/${m.user.id}/roles/${r.id}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    return { added: r.id, to: m.user.id };
  },
  async remove_role(a, ctx) {
    const m = await guildMember(a.user_id);
    const r = await guildRole(a.role_id);
    await api('DELETE', `/guilds/${GUILD_ID}/members/${m.user.id}/roles/${r.id}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    return { removed: r.id, from: m.user.id };
  },
  async create_role(a, ctx) {
    const b = roleBody(a);
    if (!b.name) throw new Error('name is required');
    if (b.permissions === undefined) b.permissions = '0';
    const r = await api('POST', `/guilds/${GUILD_ID}/roles`, { body: b, reason: ctx.reason, dryRun: ctx.dryRun });
    cache.roles = undefined;
    return { role_id: r.data?.id || null };
  },
  async edit_role(a, ctx) {
    const r = await guildRole(a.role_id);
    if (r.managed) throw new Error('cannot edit managed roles');
    const b = roleBody(a);
    if (Object.keys(b).length === 0) throw new Error('nothing to edit');
    await api('PATCH', `/guilds/${GUILD_ID}/roles/${r.id}`, { body: b, reason: ctx.reason, dryRun: ctx.dryRun });
    return { edited: r.id };
  },
  async delete_role(a, ctx) {
    const r = await guildRole(a.role_id);
    if (r.id === GUILD_ID || r.managed) throw new Error('cannot delete @everyone or managed roles');
    for (const pid of [CREATOR_ID, (await guild()).owner_id]) {
      const pm = await member(pid);
      if (pm && pm.roles.includes(r.id)) throw new Error('role is held by the creator/owner; refusing');
    }
    await api('DELETE', `/guilds/${GUILD_ID}/roles/${r.id}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    return { deleted_role: r.id };
  },
  async set_nick(a, ctx) {
    const nick = a.nick == null || a.nick === '' ? null : clean(a.nick, 32);
    if (a.user_id === '@me' || a.user_id === BOT_ID) {
      await api('PATCH', `/guilds/${GUILD_ID}/members/@me`, { body: { nick }, reason: ctx.reason, dryRun: ctx.dryRun });
      return { nick_self: nick };
    }
    const m = await guildMember(a.user_id);
    await api('PATCH', `/guilds/${GUILD_ID}/members/${m.user.id}`, { body: { nick }, reason: ctx.reason, dryRun: ctx.dryRun });
    return { nick: nick, user: m.user.id };
  },
  async create_channel(a, ctx) {
    const b = channelBody(a, true);
    if (a.parent_id) b.parent_id = (await guildChannel(a.parent_id, 'parent_id')).id;
    const r = await api('POST', `/guilds/${GUILD_ID}/channels`, { body: b, reason: ctx.reason, dryRun: ctx.dryRun });
    return { channel_id: r.data?.id || null };
  },
  async edit_channel(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const b = channelBody(a, false);
    if (a.parent_id !== undefined) b.parent_id = a.parent_id ? (await guildChannel(a.parent_id, 'parent_id')).id : null;
    if (Object.keys(b).length === 0) throw new Error('nothing to edit');
    await api('PATCH', `/channels/${ch.id}`, { body: b, reason: ctx.reason, dryRun: ctx.dryRun });
    return { edited_channel: ch.id };
  },
  async delete_channel(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const g = await guild();
    if ([g.system_channel_id, g.rules_channel_id, g.public_updates_channel_id].includes(ch.id)) {
      throw new Error('refusing to delete the system/rules/updates channel');
    }
    await api('DELETE', `/channels/${ch.id}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    return { deleted_channel: ch.id };
  },
  async move_voice(a, ctx) {
    const m = await guildMember(a.user_id);
    const ch = await guildChannel(a.channel_id);
    if (![2, 13].includes(ch.type)) throw new Error('channel_id must be a voice/stage channel');
    await api('PATCH', `/guilds/${GUILD_ID}/members/${m.user.id}`, { body: { channel_id: ch.id }, reason: ctx.reason, dryRun: ctx.dryRun });
    return { moved: m.user.id, to: ch.id };
  },
  async disconnect_voice(a, ctx) {
    const m = await guildMember(a.user_id);
    await api('PATCH', `/guilds/${GUILD_ID}/members/${m.user.id}`, { body: { channel_id: null }, reason: ctx.reason, dryRun: ctx.dryRun });
    return { disconnected: m.user.id };
  },
  async create_invite(a, ctx) {
    const ch = await guildChannel(a.channel_id);
    const body = {
      max_age: Math.max(0, Math.min(604800, Number(a.max_age ?? 86400))),
      max_uses: Math.max(0, Math.min(100, Number(a.max_uses ?? 0))),
      temporary: Boolean(a.temporary),
      unique: true,
    };
    const r = await api('POST', `/channels/${ch.id}/invites`, { body, reason: ctx.reason, dryRun: ctx.dryRun });
    const url = r.data?.code ? `https://discord.gg/${r.data.code}` : null;
    return { invite: url };
  },
  async create_emoji(a, ctx) {
    const name = String(a.name || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32);
    if (name.length < 2) throw new Error('name must be 2-32 chars [A-Za-z0-9_]');
    const u = new URL(String(a.url || ''));
    if (!['https:', 'http:'].includes(u.protocol)) throw new Error('url must be http(s)');
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[)/i.test(u.hostname)) throw new Error('private url refused');
    let image = 'data:image/png;base64,DRYRUN';
    if (!ctx.dryRun) {
      const res = await fetch(u, { redirect: 'follow' });
      if (!res.ok) throw new Error(`image download failed status=${res.status}`);
      const type = (res.headers.get('content-type') || '').split(';')[0];
      if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) throw new Error(`unsupported image type ${type}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 256 * 1024) throw new Error('image larger than 256 KB');
      image = `data:${type};base64,${buf.toString('base64')}`;
    } else {
      console.log(`dry-run GET ${u.href} (emoji image)`);
    }
    const r = await api('POST', `/guilds/${GUILD_ID}/emojis`, { body: { name, image }, reason: ctx.reason, dryRun: ctx.dryRun });
    return { emoji: r.data ? `<${r.data.animated ? 'a' : ''}:${r.data.name}:${r.data.id}>` : null };
  },
  async delete_emoji(a, ctx) {
    const eid = sf(a.emoji_id, 'emoji_id');
    await api('DELETE', `/guilds/${GUILD_ID}/emojis/${eid}`, { reason: ctx.reason, dryRun: ctx.dryRun });
    return { deleted_emoji: eid };
  },
};



/**
 * Establish who really sent the trigger message.
 * Returns { realAuthor, isCreator, reason } where reason is set when admin
 * actions must be refused.
 */
async function verifyRequester({ channelId, messageId, claimedAuthor, dryRun }) {
  // refuse: blocks every mutating action. isCreator gates admin actions.
  const out = { realAuthor: null, isCreator: false, refuse: null, guildOk: false };
  if (!isSnowflake(channelId) || !isSnowflake(messageId)) { out.refuse = 'missing channel_id/message_id'; return out; }
  let msg;
  try { msg = (await api('GET', `/channels/${channelId}/messages/${messageId}`)).data; } catch (e) {
    out.refuse = `cannot fetch trigger message (${e.status || e.message})`; return out;
  }
  out.realAuthor = msg.author?.id || null;
  // Bots and webhooks can never request Discord actions (AGENTS.md).
  if (msg.author?.bot || msg.webhook_id) { out.refuse = 'bot/webhook authors cannot request Discord actions'; return out; }
  let ch;
  try { ch = await channel(channelId); } catch { ch = null; }
  const isDmChannel = ch && (ch.type === 1 || ch.type === 3);
  out.guildOk = Boolean(ch && (ch.guild_id === GUILD_ID || isDmChannel));
  if (!out.guildOk) { out.refuse = 'trigger is not in the allowed guild'; return out; }
  if (!claimedAuthor) { out.refuse = 'author_id missing in act.sh JSON'; return out; }
  if (String(claimedAuthor) !== out.realAuthor) { out.refuse = `author_id mismatch (claimed ${claimedAuthor}, real ${out.realAuthor})`; return out; }
  out.isCreator = out.realAuthor === CREATOR_ID;
  const maxAge = dryRun && process.env.ACT_MAX_AGE_MS ? Number(process.env.ACT_MAX_AGE_MS) : TRIGGER_MAX_AGE_MS;
  if (Date.now() - snowflakeTime(messageId) > maxAge) { out.refuse = 'trigger message too old'; return out; }
  const triggers = readJson(TRIGGERS_FILE, { triggers: [] }).triggers || [];
  const rec = triggers.find((t) => t.message_id === messageId);
  if (!rec || rec.author_id !== out.realAuthor) { out.refuse = 'message is not a recorded bridge trigger'; return out; }
  const consumed = readJson(CONSUMED_FILE, { ids: [] }).ids || [];
  if (consumed.includes(messageId) && !dryRun) { out.refuse = 'trigger already used for a plan'; return out; }
  return out;
}

// ---------- read helpers (executed immediately, no plan) ----------
async function runActions({ actions, dryRun }) {
  const results = [];
  if (!Array.isArray(actions) || actions.length === 0) return results;
  for (const a of actions.slice(0, MAX_ACTIONS)) {
    const type = String(a?.type || '');
    try {
      if (classify(type) !== 'read') throw new Error('mutating actions go through a confirmed plan (createPlan)');
      results.push({ type, ok: true, result: await handlers[type](a || {}, { dryRun }) });
    } catch (e) {
      results.push({ type, ok: false, error: e && e.message ? e.message : String(e) });
    }
  }
  return results;
}


module.exports = { handlers, verifyRequester, runActions };
