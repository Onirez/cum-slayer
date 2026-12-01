'use strict';

/**
 * Data-access layer for the site. Read-only: it never writes member data.
 *
 * It reuses the bridge's own modules (usermem, stats_compute) so the site
 * reads exactly the structures the bot writes (data/users/*.log.jsonl,
 * *.notes.json, _optout.json, triggers.json). In demo mode USERMEM_DIR /
 * DATA_DIR point at a throwaway folder of FAKE example data.
 *
 * Privacy rules enforced here (not in the views):
 *  - opted-out members (_optout.json) never appear anywhere;
 *  - directory rows / profiles carry counts and channels only;
 *  - memoryFor(viewerId, userId): full memory (notes + saved messages) of any
 *    member, for any logged-in Royaume member (owner decision, 2026-12-01).
 *    Refused without a viewer; opted-out members are never returned.
 */

const fs = require('fs');
const path = require('path');

const CACHE_MS = Number(process.env.SITE_CACHE_MS || 60_000);

function createData({ dataDir, selfId = '1574150367325855856', health = null, version = null, demo = false, memberInfo = null } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  process.env.USERMEM_DIR = process.env.USERMEM_DIR || path.join(dataDir, 'users');
  const usermem = require('../src/usermem');
  const { computeStats } = require('../src/stats_compute');

  const hofLib = require('../src/halloffame');
  let statsCache = { at: 0, v: null };
  let hofCache = { at: 0, v: null };
  let dirCache = { at: 0, v: null };

  // Display names + avatar hashes. Mounted in the bridge: pass memberInfo(id)
  // (from the guild member cache). Standalone: read <dataDir>/site/members.json,
  // written by the bridge's SITE_MEMBERS_EXPORT hook.
  function directory() {
    if (Date.now() - dirCache.at < CACHE_MS && dirCache.v) return dirCache.v;
    let doc = null;
    try { doc = JSON.parse(fs.readFileSync(path.join(dataDir, 'site', 'members.json'), 'utf8')); } catch { /* optional */ }
    dirCache = { at: Date.now(), v: (doc && doc.members) || {} };
    return dirCache.v;
  }
  function avatarUrl(id) {
    const info = (typeof memberInfo === 'function' ? safe(() => memberInfo(id)) : null) || directory()[id] || {};
    if (info.demo) return `/static/demo-avatar/${id}.svg`;
    const ext = (h) => (String(h).startsWith('a_') ? 'gif' : 'png');
    if (info.guildAvatar && info.guildId) return `https://cdn.discordapp.com/guilds/${info.guildId}/users/${id}/avatars/${info.guildAvatar}.${ext(info.guildAvatar)}?size=128`;
    if (info.avatar) return `https://cdn.discordapp.com/avatars/${id}/${info.avatar}.${ext(info.avatar)}?size=128`;
    let idx = 0;
    try { idx = Number((BigInt(id) >> 22n) % 6n); } catch { /* keep 0 */ }
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
  }
  function dirName(id, fallback) {
    const info = (typeof memberInfo === 'function' ? safe(() => memberInfo(id)) : null) || directory()[id];
    return (info && info.name) || fallback;
  }
  function stats() {
    if (Date.now() - statsCache.at < CACHE_MS && statsCache.v) return statsCache.v;
    let lifetime = null;
    try { lifetime = JSON.parse(fs.readFileSync(path.join(dataDir, 'lifetime.json'), 'utf8')); } catch { /* optional */ }
    const s = computeStats({ dataDir, usersDir: usermem.usersDir(), selfId, lifetime });
    const optout = usermem.loadOptoutFresh();
    s.talkers = s.talkers.filter((t) => !optout.has(String(t.id)));
    s.repliesToBot.people = (s.repliesToBot.people || []).filter((p) => !optout.has(String(p.id)));
    statsCache = { at: Date.now(), v: s };
    return s;
  }

  function visible(id) {
    return /^\d{5,30}$/.test(String(id)) && !usermem.isOptedOut(id);
  }

  function status() {
    const h = typeof health === 'function' ? safe(health) : null;
    return {
      online: h ? Boolean(h.ready ?? h.ok) : demo,
      version: shortVersion(version || process.env.SITE_BOT_VERSION || (process.env.FLY_IMAGE_REF || '').split(':').pop() || 'inconnue'),
      versionFull: version || process.env.SITE_BOT_VERSION || (process.env.FLY_IMAGE_REF || '').split(':').pop() || 'inconnue',
      demo,
      details: h || null,
    };
  }

  function leaderboard(period = '7j') {
    return usermem.leaderboard({ period, limit: 25, selfId });
  }

  function overview() {
    const s = stats();
    return {
      members: s.talkers.filter((t) => !t.bot).length,
      messages: s.messages,
      messagesRead: s.messagesRead,
      notes: s.notes,
      peakHour: s.peakHour,
      hours: s.hours,
      dows: s.dows,
      dowNames: s.dowNames,
      topChannels: (s.topChannels || s.channels || []).slice(0, 5).map((c) => ({ name: c.name, count: c.count })),
      botMessages: s.self.messages,
      triggers: s.triggers.list,
      repliesToBot: s.repliesToBot.people.slice(0, 5).map((p) => ({ id: p.id, name: p.name, count: p.count })),
      since: s.oldestLabel,
      generated: s.generatedLabel,
    };
  }

  /** Public directory rows: everyone tracked (minus bots and opt-outs). No text, no notes. */
  function members() {
    const s = stats();
    const hof = hallOfFame();
    return s.talkers.filter((t) => !t.bot && visible(t.id))
      .map((t, i) => {
        const log = usermem.readLog(t.id);
        const last = log.length ? log[log.length - 1].t : 0;
        const rep = s.repliesToBot.people.find((p) => String(p.id) === String(t.id));
        return {
          id: t.id, name: dirName(t.id, t.name), count: t.count, rank: i + 1, lastAt: last,
          last: last ? usermem.fmtTime(last) : null, avatar: avatarUrl(t.id),
          clashes: hof.filter((h) => String(h.victimId) === String(t.id)).length,
          repliesToBot: rep ? rep.count : 0,
        };
      });
  }

  /** Public profile: safe for any logged-in member to see. No text, no notes. */
  function publicProfile(id) {
    if (!visible(id)) return null;
    const list = members();
    const row = list.find((m) => m.id === String(id));
    if (!row) return null;
    const entries = usermem.readLog(id);
    const st = summarize(entries, usermem.fmtTime);
    const s = stats();
    const rep = s.repliesToBot.people.find((p) => String(p.id) === String(id));
    const hof = hallOfFame().filter((h) => String(h.victimId) === String(id));
    const best = hof[0] || null;
    return {
      id: row.id, name: row.name, avatar: row.avatar, rank: row.rank, of: list.length, count: row.count,
      first: st.first || null, last: st.last || null, topChannels: st.top_channels || [],
      repliesToBot: rep ? rep.count : 0, clashesInHall: hof.length, bestClash: best,
    };
  }

  /**
   * Full memory of a member, visible to every logged-in member of Le Royaume
   * (the session is only issued after the guild-membership check). Requires a
   * viewer; opted-out or unknown members return null.
   */
  function memoryFor(viewerId, userId) {
    if (!viewerId || !/^\d{5,30}$/.test(String(viewerId))) {
      const err = new Error('forbidden: login required');
      err.code = 'FORBIDDEN';
      throw err;
    }
    if (!visible(userId)) return null;
    return {
      optedOut: false,
      notes: usermem.readNotes(userId).notes.map((n) => ({ id: n.id, text: n.text, at: n.at })),
      history: usermem.history(userId, { limit: 25 }),
    };
  }

  /** Qualified entries from the bot-filled store (src/halloffame.js). Counts only, never who reacted. */
  function hallOfFame() {
    if (Date.now() - hofCache.at < CACHE_MS && hofCache.v) return hofCache.v;
    const store = hofLib.readStore(process.env.HOF_FILE || path.join(dataDir, 'halloffame.json'), { optedOut: (id) => usermem.isOptedOut(id) });
    const items = store.list({ qualifiedOnly: true, limit: 50 }).map((h) => ({
      ...h, victimName: h.victimId ? dirName(h.victimId, h.victimName) : h.victimName,
      victimAvatar: h.victimId ? avatarUrl(h.victimId) : null,
      atLabel: h.at ? usermem.fmtTime(h.at) : null,
    }));
    hofCache = { at: Date.now(), v: items };
    return items;
  }

  return { status, overview, leaderboard, members, publicProfile, memoryFor, hallOfFame, demo };
}

/** "deployment-01M8RM0NNCER4QXRRVRQHBSPZT" -> "build 8hspzt"; "v65" stays "v65". */
function shortVersion(v) {
  const t = String(v || '').trim();
  const m = t.match(/^deployment-([A-Za-z0-9]+)$/);
  if (m) return `build ${m[1].slice(-6).toLowerCase()}`;
  return t.length > 14 ? `${t.slice(0, 13)}…` : t;
}

function summarize(entries, fmt) {
  if (!entries.length) return {};
  const byCh = new Map();
  for (const e of entries) { const k = e.cn ? `#${e.cn}` : e.ch; byCh.set(k, (byCh.get(k) || 0) + 1); }
  const top = [...byCh.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
  return { first: fmt(entries[0].t), last: fmt(entries[entries.length - 1].t), top_channels: top };
}

function safe(fn) { try { return fn(); } catch { return null; } }

module.exports = { createData, shortVersion };
