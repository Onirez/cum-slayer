'use strict';

const { AttachmentFlags, EmbedFlags, MessageFlags } = require('discord.js');
const { normalizeVideoType } = require('../src/images');

const PHOTO_TYPES = new Set(['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']);
const PHOTO_EXT = /\.(?:avif|gif|jpe?g|png|webp)$/i;
const GIF_EXT = /\.gif$/i;
const UPLOAD_HOST = 'cdn.discordapp.com';
const PROXY_HOST = 'media.discordapp.net';
const DISCORD_PROXIES = new Set([PROXY_HOST, 'images-ext-1.discordapp.net', 'images-ext-2.discordapp.net']);
const GIF_HOSTS = new Set(['media.tenor.com', 'media1.tenor.com', 'media.giphy.com', 'i.giphy.com',
  ...Array.from({ length: 5 }, (_, i) => `media${i}.giphy.com`)]);
const MEDIA_HOSTS = new Set([UPLOAD_HOST, ...DISCORD_PROXIES, ...GIF_HOSTS]);
const MEDIA_ORIGINS = [...MEDIA_HOSTS].map((host) => 'https://' + host).join(' ');
const THUMBNAIL_SIZE = 960;
const HIDDEN_EMBED_FLAGS = EmbedFlags.ContainsExplicitContent | EmbedFlags.ContainsGoreContent | EmbedFlags.ContainsSelfHarmContent;
const HIDDEN_ATTACHMENT_FLAGS = AttachmentFlags.IsSpoiler | AttachmentFlags.ContainsExplicitContent |
  AttachmentFlags.ContainsGoreContent | AttachmentFlags.ContainsSelfHarmContent;

function mediaUrl(value) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  return url?.protocol === 'https:' && !url.port && !url.username && !url.password && MEDIA_HOSTS.has(url.hostname) ? url : null;
}

function attachmentUrl(value, host, prefix) {
  const url = mediaUrl(value);
  return url?.hostname === host && url.pathname.startsWith(prefix) && url.pathname.length > prefix.length ? url : null;
}

function dimensions({ width, height }) {
  return Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0
    ? { width, height } : { width: null, height: null };
}

function contentType(value) {
  return String(value ?? '').split(';', 1)[0].trim().toLowerCase();
}

function durationSeconds(file) {
  const seconds = file.duration_secs ?? file.duration;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function discordPreview(source, { width, height }, video) {
  const preview = new URL(source);
  if (video && preview.hostname === UPLOAD_HOST) preview.hostname = PROXY_HOST;
  if (!DISCORD_PROXIES.has(preview.hostname)) return video ? null : preview.href;
  if (video) {
    // The media proxy serves a still frame while preserving the attachment signature.
    preview.searchParams.set('format', 'webp');
    preview.searchParams.delete('animated');
  }
  const longest = Math.max(width, height);
  if (video || longest > THUMBNAIL_SIZE) {
    const scale = longest > THUMBNAIL_SIZE ? THUMBNAIL_SIZE / longest : 1;
    const fit = (length) => String(Math.max(1, Math.round((length || THUMBNAIL_SIZE) * scale)));
    preview.searchParams.set('width', fit(width));
    preview.searchParams.set('height', fit(height));
  }
  return preview.href;
}

function attachedMedia(attachment, channelId) {
  if (typeof attachment?.id !== 'string' || !/^\d{5,30}$/.test(attachment.id) ||
      attachment.ephemeral || typeof attachment.filename !== 'string') return null;
  const size = dimensions(attachment);
  const type = contentType(attachment.content_type);
  const image = type ? PHOTO_TYPES.has(type) : size.width && PHOTO_EXT.test(attachment.filename);
  const video = !image && (!type || type === 'application/octet-stream' || type.startsWith('video/'))
    && Boolean(normalizeVideoType(type, attachment.filename, attachment.url));
  if (!image && !video) return null;

  const prefix = `/attachments/${channelId}/${attachment.id}/`;
  const original = attachmentUrl(attachment.url, UPLOAD_HOST, prefix);
  if (!original) return null;
  const proxy = attachmentUrl(attachment.proxy_url, PROXY_HOST, prefix);

  const spoiler = attachment.filename.startsWith('SPOILER_') || Boolean(attachment.flags & HIDDEN_ATTACHMENT_FLAGS);
  const gif = type === 'image/gif' || GIF_EXT.test(attachment.filename) || Boolean(attachment.flags & AttachmentFlags.IsAnimated);
  return {
    kind: video ? 'video' : gif ? 'gif' : 'photo',
    video,
    url: original.href,
    preview: spoiler ? null : discordPreview(proxy || original, size, video),
    ...(video && !spoiler ? { duration: durationSeconds(attachment) } : {}),
    ...size,
    description: attachment.description,
    spoiler,
  };
}

function embedFile(source, channelId, accepts) {
  for (const value of [source?.proxy_url, source?.url]) {
    const url = mediaUrl(value);
    if (!url || !accepts(url.pathname)) continue;
    if (GIF_HOSTS.has(url.hostname) || (DISCORD_PROXIES.has(url.hostname) && url.pathname.startsWith('/external/'))
        || url.pathname.startsWith(`/attachments/${channelId}/`)) return url;
  }
  return null;
}

function embeddedMedia(embed, channelId, spoilerLink) {
  const kind = embed?.type;
  if (kind !== 'video' && kind !== 'gifv' && kind !== 'image') return null;
  const videoType = contentType(embed.video?.content_type);
  const video = kind !== 'image' && (!videoType || videoType.startsWith('video/'))
    ? embedFile(embed.video, channelId, (path) => normalizeVideoType(videoType, null, path)) : null;
  const image = embed.image || embed.thumbnail;
  const imageType = contentType(image?.content_type);
  const source = video || (kind !== 'video' && embedFile(image, channelId, (path) => imageType ? imageType === 'image/gif' : GIF_EXT.test(path)));
  if (!source) return null;

  const spoiler = spoilerLink || Boolean(embed.flags & HIDDEN_EMBED_FLAGS);
  const size = dimensions(video ? embed.video : image);
  let preview = null;
  if (!spoiler) {
    preview = video
      ? embedFile(image, channelId, (path) => imageType ? PHOTO_TYPES.has(imageType) : PHOTO_EXT.test(path))?.href
        || discordPreview(video, size, true)
      : source.href;
  }
  return {
    kind: kind === 'video' ? 'video' : 'gif',
    video: Boolean(video),
    url: source.href,
    preview,
    ...(kind === 'video' && !spoiler ? { duration: durationSeconds(embed.video) } : {}),
    ...size,
    description: (video ? embed.video.description : image.description) || embed.title,
    spoiler,
  };
}

function mediaKey(value) {
  const url = new URL(value);
  // Discord may include the same signed attachment in both arrays.
  return !GIF_HOSTS.has(url.hostname) && url.pathname.startsWith('/attachments/') ? url.pathname : url.href;
}

function messageMedia(message) {
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  const media = attachments.map((attachment) => attachedMedia(attachment, message.channel_id)).filter(Boolean);
  const hasOtherAttachments = attachments.length > media.length;
  let content = String(message.content ?? '');
  if (!(message.flags & MessageFlags.SuppressEmbeds) && Array.isArray(message.embeds)) {
    const seen = new Set(media.map((item) => mediaKey(item.url)));
    const text = content.trim();
    for (const embed of message.embeds) {
      const spoiler = typeof embed?.url === 'string' && text === `||${embed.url}||`;
      const item = embeddedMedia(embed, message.channel_id, spoiler);
      if (!item) continue;
      const key = mediaKey(item.url);
      if (!seen.has(key)) {
        media.push(item);
        seen.add(key);
      }
      if (text === embed.url || text === `<${embed.url}>` || spoiler) content = '';
    }
  }
  return { media, hasOtherAttachments, content };
}

module.exports = { MEDIA_ORIGINS, messageMedia };
