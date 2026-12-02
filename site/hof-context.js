'use strict';

const { MessageType, Routes } = require('discord.js');
const { TEXT_TYPES } = require('../src/full_count');
const { canScanGuildHistory } = require('../src/scope');
const { scrub, sensitiveReason } = require('../src/usermem');
const { messageMedia } = require('./context-media');

const ID = /^\d{5,30}$/;
const LIMIT = 5;

function isId(id) { return typeof id === 'string' && ID.test(id); }

function displayText(text, preserveSpacing = false) {
  const clean = String(text ?? '').split(/\r?\n/).map(scrub).join('\n').trim();
  // Discord mentions contain snowflakes, not phone numbers.
  if (sensitiveReason(clean.replace(/<[@#][!&]?\d+>/g, ' '))) return 'Texte masqué';
  // Redact the same tokens while keeping line breaks and indentation for Markdown.
  return preserveSpacing && clean ? String(text).replace(/\S+/g, (word) => scrub(word)) : clean;
}

function toMessage(message, channelId, guildId, optedOut) {
  if (!isId(message?.id) || message.channel_id !== channelId ||
      (message.guild_id && message.guild_id !== guildId) ||
      !isId(message.author?.id) || optedOut(message.author.id)) return null;
  const at = Date.parse(message.timestamp);
  const mentionNames = new Map();
  for (const mention of Array.isArray(message.mentions) ? message.mentions : []) {
    if (!isId(mention?.id) || optedOut(mention.id)) continue;
    const name = displayText(mention.member?.nick || mention.global_name || mention.username);
    if (name) mentionNames.set(mention.id, name);
  }

  let pin = null;
  if (message.type === MessageType.ChannelPinnedMessage) {
    const ref = message.message_reference;
    const sameChannel = isId(ref?.message_id) &&
      (ref.channel_id == null || ref.channel_id === channelId) &&
      (ref.guild_id == null || ref.guild_id === guildId);
    pin = { targetId: sameChannel ? ref.message_id : null };
  }

  const { media, hasOtherAttachments, content } = messageMedia(message);
  return {
    id: message.id,
    authorName: displayText(message.member?.nick || message.author.global_name || message.author.username || 'Membre'),
    content: displayText(content, true),
    mentionNames,
    pin,
    at: Number.isFinite(at) ? at : null,
    media: media.map((item) => ({ ...item, description: displayText(item.description).slice(0, 200) })),
    hasOtherAttachments,
  };
}

function neighbours(messages, channelId, guildId, optedOut, centerId, earlier) {
  const byId = new Map();
  for (const raw of messages) {
    const message = toMessage(raw, channelId, guildId, optedOut);
    if (!message) continue;
    const id = BigInt(message.id);
    if (earlier ? id < centerId : id > centerId) byId.set(id, message);
  }
  const sorted = [...byId.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  return (earlier ? sorted.slice(-LIMIT) : sorted.slice(0, LIMIT)).map(([, message]) => message);
}

function createHofContext(client, allowedGuilds) {
  return async ({ guildId, entry, canRead, optedOut = () => false }) => {
    const channelId = entry?.channelId;
    const messageId = entry?.id;
    if (!isId(channelId) || !isId(messageId) || typeof canRead !== 'function' ||
        !canScanGuildHistory(guildId, allowedGuilds) || !client.isReady()) return null;
    const guild = client.guilds.cache.get(guildId);
    if (!guild?.available) return null;

    try {
      const signal = AbortSignal.timeout(8000);
      // Archived threads may be absent from the gateway cache. Fetch only
      // channel metadata until the viewer's access has been established.
      const channel = guild.channels.cache.get(channelId) ?? await client.rest.get(Routes.channel(channelId), { signal });
      if (channel?.id !== channelId || (channel.guildId ?? channel.guild_id) !== guildId ||
          !TEXT_TYPES.has(channel.type)) return null;
      const metadata = { type: channel.type, parentId: channel.parentId ?? channel.parent_id ?? null };
      if (!canRead(channelId, metadata)) return null;

      const target = await client.rest.get(Routes.channelMessage(channelId, messageId), { signal });
      const center = toMessage(target, channelId, guildId, optedOut);
      if (center?.id !== messageId || !canRead(channelId, metadata)) return null;

      const route = Routes.channelMessages(channelId);
      const [before, after] = await Promise.all(['before', 'after'].map((side) =>
        client.rest.get(route, { query: new URLSearchParams({ [side]: messageId, limit: LIMIT }), signal })));
      if (!Array.isArray(before) || !Array.isArray(after) || !canRead(channelId, metadata)) return null;
      const centerId = BigInt(messageId);
      return {
        before: neighbours(before, channelId, guildId, optedOut, centerId, true),
        center,
        after: neighbours(after, channelId, guildId, optedOut, centerId, false),
      };
    } catch {
      return null;
    }
  };
}

module.exports = { createHofContext };
