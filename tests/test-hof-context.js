'use strict';

const assert = require('node:assert/strict');
const { AttachmentFlags, ChannelType, MessageFlags, MessageType } = require('discord.js');
const { createHofContext } = require('../site/hof-context');
const { createDiscordAccess } = require('../site/access');
const { EventEmitter } = require('node:events');

const guildId = '100000000000000001';
const channelId = '100000000000000002';
const parentId = '100000000000000003';
const authorId = '100000000000000004';
const optedOutId = '100000000000000005';
const centerId = '200000000000000050';
const entry = { id: centerId, channelId };
const timestamp = '2026-01-02T03:04:05.000Z';

function message(offset, extra = {}) {
  return {
    id: String(BigInt(centerId) + BigInt(offset)),
    channel_id: channelId,
    timestamp,
    author: { id: authorId, username: 'Exemple' },
    content: `Message ${offset}`,
    ...extra,
  };
}

function fixture({ type = ChannelType.GuildText, cached = true, available = true,
  ready = true, center = message(0), before = [], after = [], channelGuild = guildId } = {}) {
  const calls = [];
  const channel = { id: channelId, guildId: channelGuild, type, parentId };
  const guild = { available, channels: { cache: new Map(cached ? [[channelId, channel]] : []) } };
  const client = Object.assign(new EventEmitter(), {
    isReady: () => ready,
    guilds: { cache: new Map([[guildId, guild]]) },
    rest: {
      async get(route, { query } = {}) {
        calls.push({ route, query: query ? Object.fromEntries(query) : undefined });
        if (route === `/channels/${channelId}`) return { id: channelId, guild_id: channelGuild, type, parent_id: parentId };
        if (route === `/channels/${channelId}/messages/${centerId}`) {
          if (center instanceof Error) throw center;
          return center;
        }
        assert.equal(route, `/channels/${channelId}/messages`);
        assert.equal(query.get('limit'), '5');
        const side = query.has('before') ? 'before' : 'after';
        assert.equal(query.get(side), centerId);
        assert.equal(query.size, 2);
        return side === 'before' ? before : after;
      },
    },
  });
  const load = createHofContext(client, new Set([guildId]));
  return {
    calls,
    client,
    get: (options = {}) => load({
      guildId, entry, canRead: () => true, optedOut: (id) => id === optedOutId, ...options,
    }),
  };
}

async function run() {
  const unapproved = fixture();
  assert.equal(await unapproved.get({ guildId: '100000000000000099' }), null);
  assert.equal(await unapproved.get({ canRead: () => false }), null);
  assert.equal(await unapproved.get({ entry: { ...entry, id: 'invalid' } }), null);
  assert.equal(await unapproved.get({ entry: { ...entry, id: Number(centerId) } }), null);
  assert.deepEqual(unapproved.calls, []);

  for (const options of [{ ready: false }, { available: false }, { type: ChannelType.DM },
    { channelGuild: '100000000000000099' }]) {
    const invalid = fixture(options);
    assert.equal(await invalid.get(), null);
    assert.deepEqual(invalid.calls, []);
  }

  const archived = fixture({ type: ChannelType.PublicThread, cached: false });
  let canReadChecks = 0;
  assert.ok(await archived.get({ canRead(id, metadata) {
    canReadChecks++;
    assert.equal(id, channelId);
    assert.deepEqual(metadata, { type: ChannelType.PublicThread, parentId });
    return true;
  } }));
  assert.ok(canReadChecks > 0);
  assert.equal(archived.calls[0].route, `/channels/${channelId}`);
  assert.equal(archived.calls.length, 4);

  const restricted = fixture({ type: ChannelType.PrivateThread, cached: false });
  assert.equal(await restricted.get({ canRead: () => false }), null);
  assert.deepEqual(restricted.calls, [{ route: `/channels/${channelId}`, query: undefined }]);

  const voice = fixture({ type: ChannelType.GuildVoice });
  assert.equal(await voice.get({ canRead(_id, metadata) {
    assert.equal(metadata.type, ChannelType.GuildVoice);
    return false;
  } }), null);
  assert.deepEqual(voice.calls, []);

  for (const center of [new Error('Discord unavailable'), message(1),
    message(0, { channel_id: '100000000000000999' }),
    message(0, { author: { id: optedOutId, username: 'Masqué' } })]) {
    const missing = fixture({ center });
    assert.equal(await missing.get(), null);
    assert.equal(missing.calls.length, 1, 'neighbors must not be fetched without a visible center');
  }

  const changingAccess = fixture();
  let currentAccess = true;
  assert.equal(await changingAccess.get({ canRead: () => {
    const result = currentAccess;
    currentAccess = false;
    return result;
  } }), null);
  assert.equal(changingAccess.calls.length, 1);

  for (const removeMember of [false, true]) {
    const revoked = fixture();
    const client = revoked.client;
    const guild = client.guilds.cache.get(guildId);
    const member = { id: authorId, joinedTimestamp: 10, guild: { id: guildId } };
    guild.members = { cache: new Map([[member.id, member]]), fetch: async () => member };
    let channelReadable = true;
    guild.channels.cache.get(channelId).permissionsFor = () => ({ has: () => channelReadable });
    const canRead = await createDiscordAccess(client, new Set([guildId]))({ id: member.id, iat: 20 }, guildId);
    const originalGet = client.rest.get;
    client.rest.get = async (...args) => {
      const result = await originalGet(...args);
      if (args[0] === `/channels/${channelId}/messages/${centerId}`) {
        if (removeMember) {
          guild.members.cache.delete(member.id);
          client.emit('guildMemberRemove', member);
        } else channelReadable = false;
      }
      return result;
    };
    assert.equal(await revoked.get({ canRead }), null, 'revoked permissions are checked again after Discord fetch');
    assert.equal(revoked.calls.length, 1, 'neighbors are not fetched after permission or membership loss');
  }

  const syntheticCredential = ['a'.repeat(24), 'b'.repeat(6), 'c'.repeat(30)].join('.');
  const photoId = '300000000000000001';
  const photoPath = `/attachments/${channelId}/${photoId}/portrait.png?ex=fake&is=fake&hm=fake`;
  const photo = {
    id: photoId, filename: 'portrait.png', content_type: 'image/png', width: 900, height: 1600,
    description: 'Un portrait de démo',
    url: 'https://cdn.discordapp.com' + photoPath,
    proxy_url: 'https://media.discordapp.net' + photoPath,
  };
  const spoiler = { ...photo, id: '300000000000000002', flags: AttachmentFlags.IsSpoiler,
    url: photo.url.replace(photoId, '300000000000000002'), proxy_url: photo.proxy_url.replace(photoId, '300000000000000002') };
  const pin = { type: MessageType.ChannelPinnedMessage, content: '', message_reference: { message_id: centerId, channel_id: channelId } };
  const formatted = [`Une mention <@${authorId}>`, '', '- Liste', '  - Imbriquée', '',
    '```js', '  const value = "deux  espaces";', '```'].join('\n');
  const visible = fixture({
    center: message(0, { author: { id: authorId, global_name: 'Affichage' },
      content: formatted,
      mentions: [
        { id: authorId, global_name: 'Pseudo', member: { nick: 'Pseudo serveur' } },
        { id: optedOutId, username: 'Masqué' },
      ],
      attachments: [photo, spoiler, { ...photo, filename: 'drawing.svg', content_type: 'image/svg+xml' },
        { ...photo, url: photo.url.replace('cdn.discordapp.com', 'cdn.discordapp.com.example.invalid') },
        { ...photo, url: photo.url.replace(channelId, '100000000000000099') },
      ] }),
    before: [message(-1, { content: '', attachments: [{ ...photo, content_type: undefined, proxy_url: 'https://example.invalid/fixture' }] }),
      message(-5), message(-2), message(-3), message(-4), message(-6), message(-2),
      message(7), message(-7, { channel_id: '100000000000000999' })],
    after: [message(2, { content: syntheticCredential }),
      message(5, { ...pin, message_reference: { message_id: centerId, channel_id: '100000000000000999' } }),
      message(1, pin), message(0),
      message(3, { author: { id: optedOutId }, attachments: [photo] }), message(6, { guild_id: '100000000000000999' }),
      message(4, { id: 'invalid' })],
  });
  const context = await visible.get();
  assert.deepEqual(context.before.map(({ id }) => id), [-5, -4, -3, -2, -1].map((n) => message(n).id));
  assert.deepEqual(context.after.map(({ id }) => id), [1, 2, 5].map((n) => message(n).id));
  assert.deepEqual(context.center, {
    id: centerId,
    authorName: 'Affichage',
    content: formatted,
    mentionNames: new Map([[authorId, 'Pseudo serveur']]),
    pin: null,
    at: Date.parse(timestamp),
    media: [
      { kind: 'photo', video: false, url: photo.url, preview: photo.proxy_url + '&width=540&height=960', width: 900, height: 1600,
        description: photo.description, spoiler: false },
      { kind: 'photo', video: false, url: spoiler.url, preview: null, width: 900, height: 1600, description: photo.description, spoiler: true },
    ],
    hasOtherAttachments: true,
  });
  assert.equal(context.before.at(-1).media[0].preview, photo.url, 'legacy images can fall back to the original');
  assert.equal(context.before.at(-1).hasOtherAttachments, false);
  assert.deepEqual(context.after[0].pin, { targetId: centerId });
  assert.equal(context.after[0].content, '');
  assert.equal(context.after[1].content, 'Texte masqué');
  assert.deepEqual(context.after[2].pin, { targetId: null }, 'the notice remains visible without a reference to another channel');
  assert.equal(visible.calls.length, 3);

  const clip = {
    id: '300000000000000003', filename: 'clip.mp4', content_type: 'video/mp4', width: 1280, height: 720,
    url: `https://cdn.discordapp.com/attachments/${channelId}/300000000000000003/clip.mp4?ex=fake&is=fake&hm=fake`,
    size: 40 * 1024 * 1024, duration_secs: 84.4,
  };
  const clipProxy = clip.url.replace('cdn.discordapp.com', 'media.discordapp.net');
  const clipPreview = clipProxy + '&format=webp&width=960&height=540';
  const clipEmbed = { type: 'video', video: { url: clipProxy + '&animated=true', width: 1280, height: 720 } };
  const gif = { ...photo, id: '300000000000000004', filename: 'loop.gif', content_type: 'image/gif',
    url: `https://cdn.discordapp.com/attachments/${channelId}/300000000000000004/loop.gif` };
  const gifEmbed = {
    type: 'gifv', url: 'https://tenor.com/view/exemple-300000000000000010', title: 'Une danse',
    video: { url: 'https://media.tenor.com/exemple/tenor.mp4',
      proxy_url: 'https://images-ext-1.discordapp.net/external/exemple/https/media.tenor.com/exemple/tenor.mp4', width: 320, height: 240 },
    thumbnail: { url: 'https://media.tenor.com/exemple/tenor.gif' },
  };
  const motion = await fixture({
    center: message(0, { content: '', attachments: [clip, gif],
      embeds: [clipEmbed] }),
    before: [message(-1, { content: gifEmbed.url, embeds: [gifEmbed] }), message(-2, { embeds: [clipEmbed] })],
    after: [
      message(1, { content: 'Voici un GIF', flags: MessageFlags.SuppressEmbeds, embeds: [gifEmbed] }),
      message(2, { content: 'Vidéo externe', embeds: [{ type: 'video', video: { url: 'https://example.invalid/video.mp4' } }] }),
      message(3, { content: `||${gifEmbed.url}||`, embeds: [gifEmbed] }),
      message(4, { content: '', embeds: [{ type: 'image', image: { url: 'https://media1.giphy.com/media/exemple/giphy.gif' } }] }),
      message(5, { attachments: [{ ...clip, flags: AttachmentFlags.IsSpoiler }] }),
    ],
  }).get();
  assert.deepEqual(motion.center.media.map(({ kind, video }) => [kind, video]), [['video', true], ['gif', false]]);
  assert.equal(motion.center.hasOtherAttachments, false);
  assert.equal(motion.center.media[0].url, clip.url, 'playback keeps the original signed file');
  assert.equal(motion.center.media[0].preview, clipPreview, 'a Discord upload gets a resized image with the same signature');
  assert.equal(motion.center.media[0].duration, 84.4, 'video attachments retain their duration in seconds');
  assert.equal(motion.before[0].media[0].preview, clipPreview, 'a proxied video without a thumbnail gets a still frame');
  assert.equal(motion.before[0].media[0].duration, null, 'duration can be absent on a video embed');
  assert.equal(motion.before[1].content, '', 'the GIF replaces a message consisting of its URL');
  assert.deepEqual(motion.before[1].media[0], {
    kind: 'gif', video: true, url: gifEmbed.video.proxy_url, preview: gifEmbed.thumbnail.url,
    width: 320, height: 240, description: gifEmbed.title, spoiler: false,
  });
  assert.deepEqual(motion.after[0].media, [], 'suppressed embeds stay hidden');
  assert.deepEqual(motion.after[1].media, [], 'unknown external origins are rejected');
  assert.equal(motion.after[2].media[0].preview, null, 'GIF spoilers do not preload their thumbnail');
  assert.equal(motion.after[2].media[0].spoiler, true);
  assert.equal(motion.after[3].media[0].kind, 'gif', 'a direct GIF embed remains an image');
  assert.equal(motion.after[3].media[0].video, false);
  assert.equal(motion.after[4].media[0].preview, null, 'video spoilers do not preload their thumbnail');
  assert.equal(motion.after[4].media[0].duration, undefined, 'masked videos omit their duration');

  assert.equal(await fixture({ after: {} }).get(), null);
  console.log('test-hof-context: ok');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
