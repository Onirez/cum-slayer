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
 *  - notes are shared with logged-in Royaume members (owner decision, 2026-12-01);
 *  - fiches (data/fiches, read-only) are filtered by src/fiches.js: no restricted-channel material;
 *  - messages, clash excerpts and channel names require channel access.
 */

const fs = require('fs');
const path = require('path');
const dataIo = require('../src/data_io');
const { BOT_APP_ID } = require('../src/config');
const fiches = require('../src/fiches');
const onServer = require('../src/on_server');

const CACHE_MS = Number(process.env.SITE_CACHE_MS || 60_000);

function createData({ dataDir, selfId = BOT_APP_ID, health = null, version = null, demo = false, memberInfo = null, memberIds = null, historyRanking = null } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  process.env.USERMEM_DIR = process.env.USERMEM_DIR || path.join(dataDir, 'users');
  const usermem = require('../src/usermem');
  const { computeStats } = require('../src/stats_compute');

  const hofLib = require('../src/halloffame');
  const defaultCanRead = () => demo;
  const rankings = new Map();
  let statsCache = { at: 0, v: null };
  let hofCache = { at: 0, v: null };
  let dirCache = { at: 0, v: null };
  let ficheCache = { at: 0, v: null };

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
  function infoFor(id) {
    return (typeof memberInfo === 'function' ? safe(() => memberInfo(id)) : null) || directory()[id] || {};
  }
  function avatarUrl(id) {
    const info = infoFor(id);
    if (info.demo) return `/static/demo-avatar/${id}.svg`;
    const ext = (h) => (String(h).startsWith('a_') ? 'gif' : 'png');
    if (info.guildAvatar && info.guildId) return `https://cdn.discordapp.com/guilds/${info.guildId}/users/${id}/avatars/${info.guildAvatar}.${ext(info.guildAvatar)}?size=128`;
    if (info.avatar) return `https://cdn.discordapp.com/avatars/${id}/${info.avatar}.${ext(info.avatar)}?size=128`;
    let idx = 0;
    try { idx = Number((BigInt(id) >> 22n) % 6n); } catch { /* keep 0 */ }
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
  }
  function dirName(id, fallback) {
    return infoFor(id).name || fallback;
  }
  function addBotsWithOnlyNotes(talkers, usersDir) {
    const logged = new Set(talkers.map((t) => t.id));
    const files = safe(() => dataIo.readdir(usersDir)) || [];
    for (const file of files) {
      const id = /^(\d{5,30})\.notes\.json$/.exec(file)?.[1];
      if (!id || logged.has(id)) continue;
      const info = infoFor(id);
      if ((info.bot || id === selfId) && usermem.readNotes(id).notes.length) {
        talkers.push({ id, name: info.name || id, bot: true, count: 0, lastAt: 0 });
      }
    }
  }
  function stats() {
    if (Date.now() - statsCache.at < CACHE_MS && statsCache.v) return statsCache.v;
    const lifetime = dataIo.readJson(process.env.LIFETIME_FILE || path.join(dataDir, 'lifetime.json'), null);
    const usersDir = usermem.usersDir();
    const s = computeStats({ dataDir, usersDir, selfId, lifetime });
    for (const t of s.talkers) t.bot ||= infoFor(t.id).bot === true;
    addBotsWithOnlyNotes(s.talkers, usersDir);
    statsCache = { at: Date.now(), v: s };
    return s;
  }

  function visible(id, optout) {
    return /^\d{5,30}$/.test(String(id)) && !optout.has(String(id));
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

  function memoryRanking(period, optout) {
    const window = usermem.PERIOD_MS[period];
    const since = window == null ? null : Date.now() - window;
    const files = safe(() => dataIo.readdir(usermem.usersDir())) || [];
    const rows = [];
    for (const file of files) {
      const id = /^(\d{5,30})\.log\.jsonl$/.exec(file)?.[1];
      if (!id || optout.has(id)) continue;
      const all = usermem.readLog(id);
      const channels = new Map();
      let name = null;
      for (const entry of all) {
        if (!entry?.ch || (since != null && !(Number(entry.t) >= since))) continue;
        const channel = channels.get(entry.ch);
        if (channel) channel.count++;
        else channels.set(entry.ch, { count: 1, label: entry.cn ? '#' + entry.cn : entry.ch });
        if (entry.n) name = entry.n;
      }
      if (!channels.size) continue;
      rows.push({ id, name: name || all.findLast((e) => e?.n)?.n || null,
        bot: id === String(selfId) || all.some((entry) => entry?.b), channels });
    }
    return { period, since, channel_id: null, rows };
  }

  function leaderboard(period = '7j', canRead = defaultCanRead) {
    const key = Object.hasOwn(usermem.PERIOD_MS, period) ? period : '7j';
    const optout = usermem.loadOptoutFresh();
    const history = historyRanking && safe(() => historyRanking.leaderboard(key, canRead, optout));
    if (history) {
      const profiles = new Set(stats().talkers.map((t) => t.id));
      return {
        ...history,
        source: 'discord',
        rows: history.rows.map((row) => ({
          ...row, name: dirName(row.id, row.name), hasProfile: profiles.has(row.id),
        })),
      };
    }
    const optoutKey = JSON.stringify([...optout].sort());
    let cached = rankings.get(key);
    if (!cached || Date.now() - cached.at >= CACHE_MS || cached.optoutKey !== optoutKey) {
      cached = { at: Date.now(), optoutKey, value: memoryRanking(key, optout) };
      rankings.set(key, cached);
    }
    const { rows, ...meta } = cached.value;
    const readable = new Map();
    const sorted = [];
    // Cache aggregates rather than results. Permissions vary by viewer and
    // must apply before counting, finding the top channel, or ranking.
    for (const { id, name, bot, channels } of rows) {
      let count = 0;
      let top = null;
      for (const [channelId, channel] of channels) {
        if (!readable.has(channelId)) readable.set(channelId, canRead(channelId));
        if (!readable.get(channelId)) continue;
        count += channel.count;
        if (!top || channel.count > top.count) top = channel;
      }
      if (count) sorted.push({ id, name, bot: Boolean(bot || infoFor(id).bot), count, top_channel: top.label });
    }
    sorted.sort((a, b) => b.count - a.count || String(a.name || a.id).localeCompare(String(b.name || b.id)));
    return { ...meta, pendingHistory: Boolean(historyRanking), rows: sorted.slice(0, 25) };
  }

  function overview(canRead = defaultCanRead) {
    const s = stats();
    const optout = usermem.loadOptoutFresh();
    return {
      members: s.talkers.filter((t) => !t.bot && visible(t.id, optout)).length,
      messages: s.messages,
      messagesRead: s.messagesRead,
      notes: s.notes,
      peakHour: s.peakHour,
      hours: s.hours,
      dows: s.dows,
      dowNames: s.dowNames,
      topChannels: s.channels.filter((c) => canRead(c.id)).slice(0, 5),
      botMessages: s.self.messages,
      triggers: s.triggers.list,
      repliesToBot: s.repliesToBot.people.filter((p) => visible(p.id, optout)).slice(0, 5),
      since: s.oldestLabel,
      generated: s.generatedLabel,
    };
  }

  function memberRows() {
    const optout = usermem.loadOptoutFresh();
    return stats().talkers.filter((t) => visible(t.id, optout));
  }

  /** Resolve mentions from the same directory and profile rows as /membres. */
  function mentionLookup() {
    let optout;
    let profiles;
    return (id, fallback) => {
      optout ??= usermem.loadOptoutFresh();
      if (!visible(id, optout)) return null;
      profiles ??= new Map(stats().talkers.map((row) => [row.id, row]));
      const profile = profiles.get(id);
      const name = [dirName(id), profile?.name, fallback].find((value) => typeof value === 'string' && value.trim() && value !== id);
      return name ? { name, hasProfile: Boolean(profile) } : null;
    };
  }

  /** Name and avatar of one member (casino pages), or null once opted out. */
  function person(id) {
    if (!visible(id, usermem.loadOptoutFresh())) return null;
    return { name: dirName(id, null), avatar: avatarUrl(id) };
  }

  /** Humans one can challenge from the casino pages: the talkers, most active first, then the members who never wrote, by name. */
  function players() {
    const person = (id, fallback) => ({ id, name: dirName(id, fallback), avatar: avatarUrl(id) });
    const talkers = memberRows().filter((t) => !t.bot && onServer.here(t.id)).map((t) => person(t.id, t.name));
    const known = new Set(stats().talkers.map((t) => t.id));
    const optout = usermem.loadOptoutFresh();
    const silent = (memberIds?.() || []).filter((id) => !known.has(id) && visible(id, optout) && !infoFor(id).bot && dirName(id, null))
      .map((id) => person(id)).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    return [...talkers, ...silent];
  }

  /** Reuse the ranking and timestamps from the cached stats scan. */
  function members(canRead = defaultCanRead, bots = false) {
    const counts = new Map();
    for (const h of hallOfFame(canRead, hofLib.MAX_CANDIDATES)) {
      if (h.victimId) counts.set(h.victimId, (counts.get(h.victimId) || 0) + 1);
    }
    const withFiche = ficheIds();
    return memberRows().filter((t) => t.bot === bots).map((t, i) => ({
      id: t.id, name: dirName(t.id, t.name), bot: t.bot, count: t.count, rank: t.bot && !t.count ? null : i + 1, lastAt: t.lastAt,
      last: t.lastAt ? usermem.fmtTime(t.lastAt) : null, avatar: avatarUrl(t.id),
      clashes: counts.get(t.id) || 0,
      hasFiche: withFiche.has(t.id),
    }));
  }

  /** Public profile: safe for any logged-in member to see. No text, no notes. */
  function publicProfile(id, canRead = defaultCanRead) {
    const rows = memberRows();
    const row = rows.find((m) => m.id === String(id));
    if (!row) return null;
    const group = rows.filter((m) => m.bot === row.bot && (!m.bot || m.count > 0));
    const entries = usermem.readLog(id).filter((e) => canRead(e.ch));
    const st = summarize(entries, usermem.fmtTime);
    const s = stats();
    const rep = s.repliesToBot.people.find((p) => String(p.id) === String(id));
    const hof = hallOfFame(canRead, hofLib.MAX_CANDIDATES).filter((h) => h.victimId === row.id);
    const best = hof[0] || null;
    const info = infoFor(row.id);
    return {
      id: row.id, name: dirName(row.id, row.name), avatar: avatarUrl(row.id), bot: row.bot,
      rank: row.bot && !row.count ? null : group.indexOf(row) + 1,
      of: group.length, count: row.count,
      first: st.first || null, last: st.last || null, topChannels: st.top_channels || [],
      repliesToBot: rep ? rep.count : 0, clashesInHall: hof.length, bestClash: best,
      role: info.role || null, roleColor: info.roleColor || null,
      hasFiche: ficheIds().has(row.id),
    };
  }

  /**
   * Shared notes and the subset of saved messages the viewer can read.
   */
  function memoryFor(viewerId, userId, canRead = defaultCanRead) {
    if (!viewerId || !/^\d{5,30}$/.test(String(viewerId))) {
      const err = new Error('forbidden: login required');
      err.code = 'FORBIDDEN';
      throw err;
    }
    if (!visible(userId, usermem.loadOptoutFresh())) return null;
    return {
      optedOut: false,
      notes: usermem.readNotes(userId).notes.map((n) => ({ id: n.id, text: n.text, at: n.at })),
      history: usermem.history(userId, { limit: 25, canRead }),
    };
  }

  /**
   * Narrative fiche (<dataDir>/fiches/<id>.json), already filtered by src/fiches.js:
   * nothing from restricted channels, no phone / IP / e-mail. Null when absent.
   */
  function ficheIds() {
    if (Date.now() - ficheCache.at < CACHE_MS && ficheCache.v) return ficheCache.v;
    ficheCache = { at: Date.now(), v: new Set(fiches.listIds({ dir: path.join(dataDir, 'fiches') })) };
    return ficheCache.v;
  }

  function ficheFor(userId) {
    if (!visible(userId, usermem.loadOptoutFresh())) return null;
    return fiches.get(userId, { dir: path.join(dataDir, 'fiches') });
  }

  function hofEntries(optout) {
    const optoutKey = JSON.stringify([...optout].sort());
    if (!hofCache.v || Date.now() - hofCache.at >= CACHE_MS || hofCache.optoutKey !== optoutKey) {
      const file = process.env.HOF_FILE || path.join(dataDir, 'halloffame.json');
      const store = hofLib.readStore(file, { optedOut: (id) => optout.has(id) });
      hofCache = { at: Date.now(), optoutKey, v: {
        scored: store.list({ qualifiedOnly: true, limit: hofLib.MAX_CANDIDATES }),
        pinned: store.listPinnedJokes(),
      } };
    }
    return hofCache.v;
  }

  /** Qualified entries from the bot-filled store. Counts only, never who reacted. */
  function hallOfFame(canRead = defaultCanRead, limit = 50) {
    const optout = usermem.loadOptoutFresh();
    return hofEntries(optout).scored.filter((h) => canRead(h.channelId) && (!h.victimId || visible(h.victimId, optout))).slice(0, limit).map((h) => ({
      ...h, victimName: h.victimId ? dirName(h.victimId, h.victimName) : h.victimName,
      victimAvatar: h.victimId ? avatarUrl(h.victimId) : null,
      atLabel: h.at ? usermem.fmtTime(h.at) : null,
    }));
  }

  function pinnedJokes(canRead = defaultCanRead) {
    const optout = usermem.loadOptoutFresh();
    return hofEntries(optout).pinned.filter((h) => canRead(h.channelId) && visible(h.authorId, optout)).map((h) => ({
      ...h, authorName: dirName(h.authorId, h.authorName), atLabel: h.at ? usermem.fmtTime(h.at) : null,
    }));
  }

  return { status, overview, leaderboard, members, person, players, publicProfile, memoryFor, ficheFor, mentionLookup, hallOfFame, pinnedJokes, demo };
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
