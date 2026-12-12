'use strict';

/**
 * Sondages natifs Discord (message.poll) et réactions d'un message, en lecture seule.
 * Fonctions pures, sans I/O. Accepte un Message discord.js (Poll, Collection) ou le JSON brut de l'API.
 *
 * LIMITE DISCORD : « Apps are not allowed to vote on polls » (docs.discord.com/developers/resources/poll).
 * Il n'existe aucun endpoint de vote pour un bot : cûm peut LIRE un sondage natif (question, options,
 * votes, votants), jamais y voter. Pour un sondage à réactions, il vote en réagissant (react).
 */

const QUESTION_MAX = 300;
const ANSWER_MAX = 55;
const ANSWERS_MAX = 10;
const REACTIONS_MAX = 12;

function clip(value, max) {
  const s = String(value ?? '').replace(/@(everyone|here)/giu, '@{$1}').replace(/\s+/gu, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1))}…`;
}

function list(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection.filter(Boolean);
  if (typeof collection.values === 'function') return [...collection.values()].filter(Boolean);
  if (typeof collection === 'object') return Object.values(collection).filter(Boolean);
  return [];
}

function emojiLabel(e) {
  if (!e || typeof e !== 'object') return null;
  if (e.id && e.name) return `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;
  return e.name || null;
}

function toMs(value) {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(n) ? n : null;
}

/** Poll d'un message → forme compacte, ou null s'il n'y en a pas. */
function collectPoll(message, { now = Date.now() } = {}) {
  const raw = message && message.poll;
  if (!raw || typeof raw !== 'object') return null;
  const counts = new Map();
  const results = raw.results && typeof raw.results === 'object' ? raw.results : null;
  if (results) for (const c of list(results.answer_counts)) counts.set(Number(c.id), Number(c.count) || 0);
  const resultsKnown = results !== null || list(raw.answers).some((a) => typeof a.voteCount === 'number');
  const answers = list(raw.answers).slice(0, ANSWERS_MAX).map((a) => {
    const id = Number(a.id ?? a.answer_id);
    const media = a.poll_media || {};
    const text = a.text ?? media.text ?? '';
    const emoji = emojiLabel(a.emoji ?? media.emoji);
    let votes = null;
    if (typeof a.voteCount === 'number') votes = a.voteCount;
    else if (counts.has(id)) votes = counts.get(id);
    else if (resultsKnown) votes = 0; // Discord omits answers that have no vote
    const out = { id, text: clip(text, ANSWER_MAX) };
    if (emoji) out.emoji = emoji;
    out.votes = votes;
    return out;
  });
  const expiryMs = toMs(raw.expiresTimestamp ?? raw.expiry);
  const finalized = Boolean(raw.resultsFinalized ?? (results && results.is_finalized));
  const known = answers.filter((a) => a.votes !== null);
  const poll = {
    question: clip(raw.question && raw.question.text, QUESTION_MAX),
    answers,
    total_votes: known.length ? known.reduce((n, a) => n + a.votes, 0) : null,
    allow_multiselect: Boolean(raw.allowMultiselect ?? raw.allow_multiselect),
    expiry: expiryMs ? new Date(expiryMs).toISOString() : null,
    ended: finalized || (expiryMs !== null && expiryMs <= now),
    finalized,
  };
  return poll;
}

function withPoll(target, message) {
  if (!target) return target;
  const poll = collectPoll(message);
  if (poll) target.poll = poll;
  else delete target.poll;
  return target;
}

/** Une ligne lisible : « [sondage ouvert : Q — 1) A (3) ; 2) B (0)] ». */
function describePoll(poll) {
  if (!poll) return '';
  const opts = poll.answers.map((a) => `${a.id}) ${a.emoji ? `${a.emoji} ` : ''}${a.text}${a.votes === null ? '' : ` (${a.votes})`}`).join(' ; ');
  return `[sondage ${poll.ended ? 'terminé' : 'ouvert'} : ${poll.question} — ${opts}]`;
}

/** Réactions d'un message (utile pour un sondage à réactions). */
function collectReactions(message) {
  const raw = message && message.reactions;
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : list(raw.cache);
  return items.slice(0, REACTIONS_MAX).map((r) => ({
    emoji: emojiLabel(r.emoji),
    count: Number(r.count) || 0,
    me: Boolean(r.me),
  })).filter((r) => r.emoji);
}

function withReactions(target, message) {
  if (!target) return target;
  const list2 = collectReactions(message);
  if (list2.length) target.reactions = list2;
  else delete target.reactions;
  return target;
}

module.exports = { collectPoll, withPoll, describePoll, collectReactions, withReactions, emojiLabel, clip };
