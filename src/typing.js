'use strict';

/**
 * Typing indicator policy: show « en train d'écrire » only immediately
 * before a text (or file) reply is posted. Never on message arrival,
 * never for a reaction-only or silent act.
 */

const { discordRequest } = require('./lib');

const DEFAULT_PRE_POST_MS = 1_200;

function prePostDelayMs(env = process.env, { dryRun } = {}) {
  if (dryRun) return 0;
  const raw = env.TYPING_PRE_POST_MS;
  if (raw === undefined || raw === '') return DEFAULT_PRE_POST_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_PRE_POST_MS;
  return Math.min(n, 5_000);
}

/** True only when act is about to post a channel message (text and/or files). */
function shouldSignalTyping({ reply = null, hasFiles = false, interactionId = '' } = {}) {
  if (interactionId) return false;
  const text = reply == null ? '' : String(reply);
  return text !== '' || Boolean(hasFiles);
}

/** Inbound / forward / follow-schedule paths must never start typing. */
function shouldSignalOnArrival() {
  return false;
}

function typingPath(channelId) {
  return `/channels/${encodeURIComponent(String(channelId))}/typing`;
}

async function signalTyping(channelId, {
  dryRun = false,
  request = discordRequest,
  delayMs,
  sleep,
  env = process.env,
} = {}) {
  if (!channelId) return { sent: false, delayMs: 0 };
  await request({
    method: 'POST',
    path: typingPath(channelId),
    dryRun,
  });
  const wait = delayMs != null ? Number(delayMs) : prePostDelayMs(env, { dryRun });
  const ms = Number.isFinite(wait) && wait > 0 ? wait : 0;
  if (ms) {
    const pause = sleep || ((n) => new Promise((resolve) => setTimeout(resolve, n)));
    await pause(ms);
  }
  return { sent: true, delayMs: ms };
}

module.exports = {
  DEFAULT_PRE_POST_MS,
  prePostDelayMs,
  shouldSignalTyping,
  shouldSignalOnArrival,
  typingPath,
  signalTyping,
};
