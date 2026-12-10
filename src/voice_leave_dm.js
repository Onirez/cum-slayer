'use strict';

/**
 * On a real voice leave (not a channel switch) in Le Royaume, roll 1/50
 * and maybe DM the human « Reviens fdp ». Pure decision helpers plus a
 * thin send wrapper; discord.js is optional so tests stay offline.
 */

const crypto = require('crypto');
const config = require('./config');

const MESSAGE = 'Reviens fdp';
const ODDS = 50;

function defaultRandom() {
  return crypto.randomInt(ODDS);
}

function channelIdOf(state) {
  return state?.channelId || null;
}

function isLeave(oldState, newState) {
  return Boolean(channelIdOf(oldState)) && channelIdOf(newState) == null;
}

function isChannelSwitch(oldState, newState) {
  const oldChannelId = channelIdOf(oldState);
  const newChannelId = channelIdOf(newState);
  return Boolean(oldChannelId && newChannelId && oldChannelId !== newChannelId);
}

function memberUser(oldState, newState) {
  const member = newState?.member || oldState?.member || null;
  return member?.user || newState?.member?.user || oldState?.member?.user || null;
}

function stillInGuild(oldState, newState, userId, opts = {}) {
  if (typeof opts.inGuild === 'function') return Boolean(opts.inGuild(userId));
  if (newState?.member) return true;
  const guild = newState?.guild || oldState?.guild;
  if (guild?.members?.cache && typeof guild.members.cache.has === 'function') {
    return Boolean(guild.members.cache.has(userId));
  }
  return false;
}

function rollHits(roll) {
  if (typeof roll !== 'number' || !Number.isFinite(roll)) return false;
  if (Number.isInteger(roll)) return roll === 0;
  return roll < 1 / ODDS;
}

/**
 * Decide whether this voiceStateUpdate should trigger the DM.
 * `opts.random` may return an integer in [0, ODDS) (hit on 0, like
 * crypto.randomInt) or a float in [0, 1) (hit when < 1/ODDS).
 */
function decide(oldState, newState, opts = {}) {
  const guildId = newState?.guild?.id || oldState?.guild?.id || null;
  const expectedGuildId = opts.guildId || config.GUILD_ID;
  if (!guildId || String(guildId) !== String(expectedGuildId)) {
    return { ok: false, reason: 'wrong-guild' };
  }
  if (isChannelSwitch(oldState, newState)) {
    return { ok: false, reason: 'channel-switch' };
  }
  if (!isLeave(oldState, newState)) {
    return { ok: false, reason: 'not-leave' };
  }

  const userId = newState?.id || oldState?.id || null;
  if (!userId) return { ok: false, reason: 'no-user' };

  const botId = opts.botId || null;
  if (botId && String(userId) === String(botId)) {
    return { ok: false, reason: 'self' };
  }

  const user = memberUser(oldState, newState);
  if (user?.bot) return { ok: false, reason: 'bot' };

  if (!stillInGuild(oldState, newState, userId, opts)) {
    return { ok: false, reason: 'left-guild' };
  }

  // Membre protégé (/protection) : pas de « Reviens fdp ».
  try { if (require('./protege').isProtected(userId)) return { ok: false, reason: 'protected' }; } catch { /* liste illisible : on ne bloque pas */ }

  const random = typeof opts.random === 'function' ? opts.random : defaultRandom;
  if (!rollHits(random())) return { ok: false, reason: 'miss' };
  return { ok: true, userId: String(userId), message: MESSAGE };
}

function isClosedDmError(err) {
  if (!err) return false;
  const code = err.code ?? err.rawError?.code ?? err.status;
  if (code === 50007 || code === 50001 || code === 50013) return true;
  const msg = String(err.message || err);
  return /cannot send messages to this user/i.test(msg)
    || /missing access/i.test(msg)
    || /missing permissions/i.test(msg);
}

async function resolveUser(oldState, newState, opts = {}) {
  const user = memberUser(oldState, newState);
  if (user && typeof user.send === 'function') return user;
  const userId = newState?.id || oldState?.id;
  if (opts.client?.users?.fetch && userId) {
    return opts.client.users.fetch(userId);
  }
  return user || null;
}

/**
 * Apply the leave-DM policy. On a closed DM / missing access, fail
 * silently (no throw, no channel fallback, no message-content log).
 */
async function handleVoiceStateUpdate(oldState, newState, opts = {}) {
  const decision = decide(oldState, newState, opts);
  if (!decision.ok) return decision;
  try {
    if (typeof opts.send === 'function') {
      await opts.send(decision.userId, decision.message);
    } else {
      const user = await resolveUser(oldState, newState, opts);
      if (!user || typeof user.send !== 'function') {
        return { ok: false, reason: 'no-user', silent: true };
      }
      await user.send(decision.message);
    }
    return { ok: true, sent: true, userId: decision.userId };
  } catch (err) {
    if (isClosedDmError(err)) {
      return { ok: false, reason: 'dm-closed', silent: true };
    }
    return { ok: false, reason: 'send-failed', silent: true };
  }
}

module.exports = {
  MESSAGE,
  ODDS,
  isLeave,
  isChannelSwitch,
  decide,
  isClosedDmError,
  handleVoiceStateUpdate,
};
