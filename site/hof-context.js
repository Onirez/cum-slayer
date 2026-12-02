'use strict';

const { AttachmentFlags, MessageType, Routes } = require('discord.js');
const { TEXT_TYPES } = require('../src/full_count');
const { canScanGuildHistory } = require('../src/scope');
const { scrub, sensitiveReason } = require('../src/usermem');

const ID = /^\d{5,30}$/;
const LIMIT = 5;
const PHOTO_TYPES = new Set(['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']);
const PHOTO_EXT = /\.(?:avif|gif|jpe?g|png|webp)$/i;
const THUMBNAIL_SIZE = 960;
const HIDDEN_PHOTO_FLAGS = AttachmentFlags.IsSpoiler | AttachmentFlags.ContainsExplicitContent |
  AttachmentFlags.ContainsGoreContent | AttachmentFlags.ContainsSelfHarmContent;

function isId(id) { return typeof id === 'string' && ID.test(id); }

function displayText(text) {
  const clean = String(text ?? '').split(/\r?\n/).map(scrub).join('\n').trim();
  // Discord mentions contain snowflakes, not phone numbers.
  return sensitiveReason(clean.replace(/<[@#][!&]?\d+>/g, ' ')) ? 'Texte masqué' : clean;
}

function attachmentUrl(value, domain, prefix) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  return url?.origin === `https://${domain}` && !url.username && !url.password &&
    url.pathname.startsWith(prefix) && url.pathname.length > prefix.length ? url : null;
}

function photoFor(attachment, channelId) {
  if (!isId(attachment?.id) || attachment.ephemeral || typeof attachment.filename !== 'string') return null;
  const { width, height } = attachment;
  const sized = Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0;
  const type = String(attachment.content_type ?? '').split(';', 1)[0].trim().toLowerCase();
  if (type ? !PHOTO_TYPES.has(type) : !sized || !PHOTO_EXT.test(attachment.filename)) return null;

  const prefix = `/attachments/${channelId}/${attachment.id}/`;
  const original = attachmentUrl(attachment.url, 'cdn.discordapp.com', prefix);
  if (!original) return null;

  const spoiler = attachment.filename.startsWith('SPOILER_') || Boolean(attachment.flags & HIDDEN_PHOTO_FLAGS);
  const preview = spoiler ? null : attachmentUrl(attachment.proxy_url, 'media.discordapp.net', prefix);
  if (preview && sized && Math.max(width, height) > THUMBNAIL_SIZE) {
    const scale = THUMBNAIL_SIZE / Math.max(width, height);
    preview.searchParams.set('width', String(Math.max(1, Math.round(width * scale))));
    preview.searchParams.set('height', String(Math.max(1, Math.round(height * scale))));
  }
  return {
    url: original.href,
    preview: spoiler ? null : preview?.href || original.href,
    width: sized ? width : null,
    height: sized ? height : null,
    description: displayText(attachment.description).slice(0, 200),
    spoiler,
  };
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

  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  const photos = attachments.map((attachment) => photoFor(attachment, channelId)).filter(Boolean);
  return {
    id: message.id,
    authorName: displayText(message.member?.nick || message.author.global_name || message.author.username || 'Membre'),
    content: displayText(message.content),
    mentionNames,
    pin,
    at: Number.isFinite(at) ? at : null,
    photos,
    hasOtherAttachments: attachments.length > photos.length,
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
