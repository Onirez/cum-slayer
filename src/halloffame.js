'use strict';

/**
 * Hall of Fame : cûm slayer fills it himself from how members react to HIS
 * messages. Reviewed AGENTS pins are stored separately from this scoring.
 *
 * Signals, all deduped per distinct human user (bots and the bot itself ignored):
 *   - reaction on a bot message           1 pt, 2 pts if it is a laughing emoji
 *   - laughing reply to a bot message      2 pts  (mdr, ptdr, xptdr, lol, 💀, 😂…)
 *   - other reply / quote / message link   1 pt   ("talking about it")
 * A user counts ONCE per signal family, with their best value:
 *   score = Σ_reactors (laugh ? 2 : 1) + 2·laughRepliers + 1·talkers
 *   people = |reactors ∪ laughRepliers ∪ talkers|
 *   qualified ⇔ people ≥ MIN_PEOPLE (2) AND score ≥ MIN_SCORE (4)
 * The person the bot was answering ("victime") counts like anyone else: if
 * they laugh at their own roast, that's a point.
 *
 * Store: <DATA_DIR>/halloffame.json  { version, candidates: { <botMsgId>: … } }
 * Bounded: MAX_CANDIDATES (300), MAX_USERS_PER_SIGNAL (60); unqualified
 * candidates older than STALE_MS (14 d) are pruned first, then the lowest scores.
 * Bot message text is capped at 500 chars, bait text at 300.
 */

const path = require('path');
const dataIo = require('./data_io');

const MIN_PEOPLE = Number(process.env.HOF_MIN_PEOPLE || 2);
const MIN_SCORE = Number(process.env.HOF_MIN_SCORE || 4);
const MAX_CANDIDATES = Number(process.env.HOF_MAX_CANDIDATES || 300);
const MAX_PINNED_JOKES = 300;
const MAX_USERS_PER_SIGNAL = 60;
const STALE_MS = 14 * 24 * 3600 * 1000;
const RECENT_BOT_MSGS = 100; // in-memory ring for "> quote" detection
const ID_RE = /^\d{5,30}$/;

const LAUGH_EMOJIS = new Set(['😂', '🤣', '💀', '☠️', '☠', '😭', '😹', '😆', '😅', '😄', '😁', '🫠', '🙃']);
const LAUGH_CUSTOM_RE = /(lol|lmao|kek|mdr|ptdr|laugh|rire|dead|skull|cry|xd|haha|omegalul)/i;
const LAUGH_TEXT_RE = /(^|[^a-zà-ÿ])(x*p*tdr+|mdr+|lol+|lmao+|mort de rire|jpp+|ahah[ah]*|haha[ha]*|hihi[hi]*|xd+|ptn je meurs|je suis mort|jsuis mort)(?![a-zà-ÿ])|😂|🤣|💀|☠️|😭|😹/i;
const LINK_RE = /discord(?:app)?\.com\/channels\/\d+\/\d+\/(\d+)/g;

function isLaughEmoji(emoji) {
  if (!emoji) return false;
  const name = typeof emoji === 'string' ? emoji : (emoji.name || '');
  return LAUGH_EMOJIS.has(name) || ((typeof emoji === 'object' && emoji.id) ? LAUGH_CUSTOM_RE.test(name) : false);
}
function isLaughText(text) { return LAUGH_TEXT_RE.test(String(text || '')); }
function emojiKey(emoji) {
  if (typeof emoji === 'string') return emoji;
  return emoji && emoji.id ? `:${emoji.name || 'custom'}:` : (emoji && emoji.name) || '?';
}
function cut(s, n) { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; }

/** Pure scoring of one candidate. */
function scoreCandidate(c, optedOut = () => false) {
  const reactors = Object.entries(c.reactions || {}).filter(([u, list]) => !optedOut(u) && list?.length);
  const laughReactors = reactors.filter(([, list]) => list.some((e) => e.laugh)).length;
  const laughRepliers = Object.keys(c.laughReplies || {}).filter((u) => !optedOut(u));
  const talkers = Object.keys(c.talks || {}).filter((u) => !optedOut(u) && !(c.laughReplies || {})[u]);
  const people = new Set([...reactors.map(([u]) => u), ...laughRepliers, ...talkers]);
  const score = reactors.reduce((s, [, list]) => s + (list.some((e) => e.laugh) ? 2 : 1), 0)
    + 2 * laughRepliers.length + talkers.length;
  const emojiCount = new Map();
  for (const [, list] of reactors) for (const e of list) emojiCount.set(e.k, (emojiCount.get(e.k) || 0) + 1);
  const topEmojis = [...emojiCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([emoji, count]) => ({ emoji, count }));
  const qualified = people.size >= MIN_PEOPLE && score >= MIN_SCORE;
  const reasons = [];
  const pl = (n, one, many) => `${n} ${n > 1 ? many : one}`;
  if (reactors.length) reasons.push(`${pl(reactors.length, 'personne a réagi', 'personnes ont réagi')}${laughReactors ? `, dont ${laughReactors} ${laughReactors > 1 ? 'mortes' : 'morte'} de rire` : ''}`);
  if (laughRepliers.length) reasons.push(pl(laughRepliers.length, 'réponse qui rigole', 'réponses qui rigolent'));
  if (talkers.length) reasons.push(`${pl(talkers.length, 'personne en a parlé ou l\'a cité', 'personnes en ont parlé ou l\'ont cité')}`);
  return { score, people: people.size, reactors: reactors.length, laughReactors, laughReplies: laughRepliers.length, talkers: talkers.length, topEmojis, qualified, reasons };
}

function createHallOfFame({ file, selfId, now = () => Date.now(), optedOut = () => false, saveDelayMs = 2000 } = {}) {
  if (!file) {
    let dir;
    try { dir = require('./config').DATA_DIR; } catch { dir = path.join(__dirname, '..', 'data'); }
    file = path.join(dir, 'halloffame.json');
  }
  const self = String(selfId || process.env.BOT_APP_ID || '1574150367325855856');
  let doc = dataIo.readJson(file, null);
  if (!doc || typeof doc !== 'object' || !doc.candidates) doc = { version: 1, candidates: {} };
  const recent = []; // [{ id, ch, content }]
  let timer = null;

  function human(userId, isBot) {
    return ID_RE.test(String(userId || '')) && !isBot && String(userId) !== self && !optedOut(String(userId));
  }

  function candidate(messageId, meta = null) {
    const id = String(messageId);
    let c = doc.candidates[id];
    if (!c) {
      const r = recent.find((x) => x.id === id);
      const m = meta || r;
      if (!m) return null; // unknown message: caller must give metadata (bot-authored only)
      c = doc.candidates[id] = { m: id, ch: String(m.ch || m.channelId || ''), reactions: {}, laughReplies: {}, talks: {} };
      applyMeta(c, m);
    } else if (meta) applyMeta(c, meta);
    c.u = now();
    return c;
  }
  function applyMeta(c, m) {
    if (m.cn || m.channelName) c.cn = cut(m.cn || m.channelName, 40);
    if (m.content != null) c.c = cut(m.content, 500);
    if (m.at || m.t) c.t = Number(m.at || m.t);
    if (m.bait) c.bait = { id: m.bait.id ? String(m.bait.id) : null, name: cut(m.bait.name, 40), c: cut(m.bait.content, 300) };
  }

  /** Call on every message the bot itself posts in the guild. */
  function noteBotMessage(meta) {
    recent.push({ id: String(meta.id), ch: String(meta.channelId), content: String(meta.content || ''), cn: meta.channelName, at: meta.at, bait: meta.bait });
    if (recent.length > RECENT_BOT_MSGS) recent.shift();
    if (doc.candidates[String(meta.id)]) { candidate(meta.id, { ...meta, ch: meta.channelId }); save(); }
  }

  function addReaction({ messageId, userId, userIsBot = false, emoji, message = null }) {
    if (!human(userId, userIsBot)) return false;
    const c = candidate(messageId, message);
    if (!c) return false;
    const u = String(userId);
    const list = c.reactions[u] || [];
    const k = emojiKey(emoji);
    if (list.some((e) => e.k === k)) return false;
    if (!c.reactions[u] && Object.keys(c.reactions).length >= MAX_USERS_PER_SIGNAL) return false;
    list.push({ k, laugh: isLaughEmoji(emoji) });
    c.reactions[u] = list.slice(0, 5);
    save();
    return true;
  }

  function removeReaction({ messageId, userId, emoji }) {
    const c = doc.candidates[String(messageId)];
    if (!c || !c.reactions[String(userId)]) return false;
    const k = emojiKey(emoji);
    c.reactions[String(userId)] = c.reactions[String(userId)].filter((e) => e.k !== k);
    if (!c.reactions[String(userId)].length) delete c.reactions[String(userId)];
    save();
    return true;
  }

  function addTo(map, u) {
    if (map[u]) return false;
    if (Object.keys(map).length >= MAX_USERS_PER_SIGNAL) return false;
    map[u] = 1;
    return true;
  }

  /**
   * Call on every human guild message. msg = { authorId, authorIsBot, content,
   * channelId, replyToId, replyToAuthorId, replyToMessage? }.
   * Detects: reply to a bot message (laughing or not), discord message links to
   * a bot message, and "> quote" of a recent bot message in the same channel.
   */
  function handleMessage(msg) {
    if (!human(msg.authorId, msg.authorIsBot)) return [];
    const u = String(msg.authorId);
    const text = String(msg.content || '');
    const hits = [];
    if (msg.replyToId && String(msg.replyToAuthorId) === self) {
      const c = candidate(msg.replyToId, msg.replyToMessage || null);
      if (c && (isLaughText(text) ? addTo(c.laughReplies, u) : addTo(c.talks, u))) hits.push({ id: c.m, kind: isLaughText(text) ? 'laugh_reply' : 'reply' });
    }
    for (const m of text.matchAll(LINK_RE)) {
      const c = candidate(m[1]);
      if (c && addTo(c.talks, u)) hits.push({ id: c.m, kind: 'link' });
    }
    const q = text.split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2).trim()).find((l) => l.length >= 12);
    if (q) {
      const r = [...recent].reverse().find((x) => x.ch === String(msg.channelId) && x.content.toLowerCase().includes(q.toLowerCase()));
      const c = r && candidate(r.id);
      if (c && addTo(c.talks, u)) hits.push({ id: c.m, kind: 'quote' });
    }
    if (hits.length) save();
    return hits;
  }

  function prune() {
    const ids = Object.keys(doc.candidates);
    if (ids.length <= MAX_CANDIDATES) return;
    const t = now();
    const scored = ids.map((id) => ({ id, s: scoreCandidate(doc.candidates[id]), u: doc.candidates[id].u || 0 }));
    for (const x of scored) if (!x.s.qualified && t - x.u > STALE_MS) delete doc.candidates[x.id];
    const left = scored.filter((x) => doc.candidates[x.id]).sort((a, b) => (Number(b.s.qualified) - Number(a.s.qualified)) || b.s.score - a.s.score || b.u - a.u);
    for (const x of left.slice(MAX_CANDIDATES)) delete doc.candidates[x.id];
  }

  /** One successful channel scan replaces its previous snapshot. */
  function replacePinnedJokes(channelId, entries) {
    if (!ID_RE.test(channelId)) return;
    const pinned = doc.pinned || {};
    const next = Object.fromEntries(Object.entries(pinned).filter(([, p]) => p.channelId !== channelId));
    for (const entry of entries) {
      if (!ID_RE.test(entry.id) || !ID_RE.test(entry.authorId) || optedOut(entry.authorId)) continue;
      const reply = cut(entry.content, 500);
      if (reply) next[entry.id] = {
        id: entry.id, channelId, channelName: cut(entry.channelName, 40),
        authorId: entry.authorId, authorName: cut(entry.authorName, 80),
        reply, at: entry.at, pinnedAt: entry.pinnedAt,
      };
    }
    const kept = Object.values(next).sort((a, b) => b.pinnedAt - a.pinnedAt).slice(0, MAX_PINNED_JOKES);
    const snapshot = Object.fromEntries(kept.map((entry) => [entry.id, entry]));
    if (JSON.stringify(pinned) === JSON.stringify(snapshot)) return;
    doc.pinned = snapshot;
    save();
  }

  function listPinnedJokes() {
    return Object.values(doc.pinned || {}).filter((entry) => !optedOut(entry.authorId))
      .sort((a, b) => b.pinnedAt - a.pinnedAt);
  }

  function save() {
    if (saveDelayMs <= 0) return flush();
    if (timer) return undefined;
    timer = setTimeout(flush, saveDelayMs);
    if (timer.unref) timer.unref();
    return undefined;
  }
  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    prune();
    doc.updatedAt = new Date(now()).toISOString();
    dataIo.writeJsonAtomic(file, doc);
  }

  /** Ranked entries for the site. Never exposes who reacted, only counts. */
  function list({ qualifiedOnly = true, limit = 50 } = {}) {
    return Object.values(doc.candidates)
      .map((c) => ({ c, s: scoreCandidate(c, optedOut) }))
      .filter((x) => x.c.c && (!qualifiedOnly || x.s.qualified))
      .filter((x) => !(x.c.bait && x.c.bait.id && optedOut(x.c.bait.id)))
      .sort((a, b) => b.s.score - a.s.score || (b.c.t || 0) - (a.c.t || 0))
      .slice(0, limit)
      .map(({ c, s }) => ({
        id: c.m, channelId: c.ch, channelName: c.cn || null, at: c.t || null, reply: c.c,
        victimId: c.bait ? c.bait.id : null, victimName: c.bait ? c.bait.name : null, bait: c.bait ? c.bait.c : null,
        ...s,
      }));
  }

  return {
    noteBotMessage, addReaction, removeReaction, handleMessage, list, replacePinnedJokes, listPinnedJokes, flush, file,
    get size() { return Object.keys(doc.candidates).length; },
  };
}

/** Read-only view of a store file (for the site). */
function readStore(file, { optedOut = () => false } = {}) {
  return createHallOfFame({ file, optedOut, saveDelayMs: 0 });
}

module.exports = { createHallOfFame, readStore, scoreCandidate, isLaughEmoji, isLaughText, MIN_PEOPLE, MIN_SCORE, MAX_CANDIDATES };
