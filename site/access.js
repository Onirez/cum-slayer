'use strict';

const { ChannelType, PermissionFlagsBits } = require('discord.js');

const CHECK_MS = 60_000;
const THREAD_TYPES = new Set([ChannelType.AnnouncementThread, ChannelType.PublicThread, ChannelType.PrivateThread]);

/** Recheck membership via REST and read channel permissions from the live guild. */
function createDiscordAccess(client, allowedGuilds) {
  const checks = new Map();
  const keyFor = (guildId, userId) => `${guildId}:${userId}`;
  client.on('guildMemberRemove', (member) => checks.delete(keyFor(member.guild.id, member.id)));

  return async (user, guildId) => {
    const guild = client.guilds.cache.get(guildId);
    if (!allowedGuilds.has(guildId) || !client.isReady() || !guild?.available) {
      throw new Error('membership unavailable');
    }

    const now = Date.now();
    const key = keyFor(guildId, user.id);
    let check = checks.get(key);
    if (!check || check.until <= now) {
      for (const [k, item] of checks) if (item.until <= now) checks.delete(k);
      check = {
        until: now + CHECK_MS,
        result: guild.members.fetch({ user: user.id, force: true }).catch((err) => {
          if (err.code === 10007) return null; // Unknown Member
          throw err;
        }),
      };
      checks.set(key, check);
    }
    try {
      if (!(await check.result) || checks.get(key) !== check) return null;
    } catch (err) {
      if (checks.get(key) === check) checks.delete(key);
      throw err;
    }
    if (!client.isReady() || !guild.available) throw new Error('membership unavailable');
    const member = guild.members.cache.get(user.id);
    // A cookie issued before the latest join must be renewed, even after a rejoin.
    if (!member || !Number.isFinite(member.joinedTimestamp) || member.joinedTimestamp > user.iat) return null;
    const decisions = new Map();
    return (id, historical = null) => {
      const channel = guild.channels.cache.get(id);
      // Discord sends only active threads over the gateway. A discovered archived
      // thread inherits the live parent permissions, with the usual private-thread guard.
      const parent = !channel && THREAD_TYPES.has(historical?.type) ? guild.channels.cache.get(historical.parentId) : null;
      const source = channel || parent;
      if (!source) return false;
      const type = channel?.type ?? historical?.type;
      const key = `${source.id || id}:${type}:${Boolean(historical)}`;
      if (decisions.has(key)) return decisions.get(key);
      const permissions = source.permissionsFor?.(member);
      const allowed = Boolean(permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])
        && (type !== ChannelType.PrivateThread || permissions.has(PermissionFlagsBits.ManageThreads))
        && (!historical || type !== ChannelType.GuildVoice || permissions.has(PermissionFlagsBits.Connect)));
      decisions.set(key, allowed);
      return allowed;
    };
  };
}

module.exports = { createDiscordAccess };
