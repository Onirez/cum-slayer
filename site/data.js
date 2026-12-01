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
 *  - public profiles carry counts/channels only, never message text or notes;
 *  - privateMemory(viewerId, userId) refuses unless viewerId === userId.
 */

const fs = require('fs');
const path = require('path');

const CACHE_MS = Number(process.env.SITE_CACHE_MS || 60_000);

function createData({ dataDir, selfId = '1574150367325855856', health = null, version = null, demo = false } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  process.env.USERMEM_DIR = process.env.USERMEM_DIR || path.join(dataDir, 'users');
  const usermem = require('../src/usermem');
  const { computeStats } = require('../src/stats_compute');

  let statsCache = { at: 0, v: null };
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
      version: version || process.env.SITE_BOT_VERSION || (process.env.FLY_IMAGE_REF || '').split(':').pop() || 'inconnue',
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

  function members() {
    const s = stats();
    return s.talkers.filter((t) => !t.bot && visible(t.id))
      .map((t, i) => ({ id: t.id, name: t.name, count: t.count, rank: i + 1 }));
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
    return {
      id: row.id, name: row.name, rank: row.rank, of: list.length, count: row.count,
      first: st.first || null, last: st.last || null, topChannels: st.top_channels || [],
      repliesToBot: rep ? rep.count : 0, clashesInHall: hof.length,
    };
  }

  /** Full memory of a member. Only the member themself may read it. */
  function privateMemory(viewerId, userId) {
    if (!viewerId || String(viewerId) !== String(userId)) {
      const err = new Error('forbidden: private memory is only visible to its owner');
      err.code = 'FORBIDDEN';
      throw err;
    }
    if (usermem.isOptedOut(userId)) return { optedOut: true, notes: [], history: { total: 0, items: [] } };
    return {
      optedOut: false,
      notes: usermem.readNotes(userId).notes.map((n) => ({ id: n.id, text: n.text, at: n.at })),
      history: usermem.history(userId, { limit: 25 }),
    };
  }

  function hallOfFame() {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(dataDir, 'site', 'halloffame.json'), 'utf8'));
      return (doc.items || []).filter((h) => !h.victimId || visible(h.victimId)).sort((a, b) => (b.votes || 0) - (a.votes || 0));
    } catch { return []; }
  }

  return { status, overview, leaderboard, members, publicProfile, privateMemory, hallOfFame, demo };
}

function summarize(entries, fmt) {
  if (!entries.length) return {};
  const byCh = new Map();
  for (const e of entries) { const k = e.cn ? `#${e.cn}` : e.ch; byCh.set(k, (byCh.get(k) || 0) + 1); }
  const top = [...byCh.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
  return { first: fmt(entries[0].t), last: fmt(entries[entries.length - 1].t), top_channels: top };
}

function safe(fn) { try { return fn(); } catch { return null; } }

module.exports = { createData };
