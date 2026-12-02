'use strict';

const assert = require('node:assert/strict');
const { AttachmentFlags, ChannelType, MessageType } = require('discord.js');
const { createHofContext } = require('../site/hof-context');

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
  const client = {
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
  };
  const load = createHofContext(client, new Set([guildId]));
  return {
    calls,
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
  const visible = fixture({
    center: message(0, { author: { id: authorId, global_name: 'Affichage' },
      content: `Une mention <@${authorId}>`,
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
    content: `Une mention <@${authorId}>`,
    mentionNames: new Map([[authorId, 'Pseudo serveur']]),
    pin: null,
    at: Date.parse(timestamp),
    photos: [
      { url: photo.url, preview: photo.proxy_url + '&width=540&height=960', width: 900, height: 1600,
        description: photo.description, spoiler: false },
      { url: spoiler.url, preview: null, width: 900, height: 1600, description: photo.description, spoiler: true },
    ],
    hasOtherAttachments: true,
  });
  assert.equal(context.before.at(-1).photos[0].preview, photo.url, 'legacy images can fall back to the original');
  assert.equal(context.before.at(-1).hasOtherAttachments, false);
  assert.deepEqual(context.after[0].pin, { targetId: centerId });
  assert.equal(context.after[0].content, '');
  assert.equal(context.after[1].content, 'Texte masqué');
  assert.deepEqual(context.after[2].pin, { targetId: null }, 'the notice remains visible without a reference to another channel');
  assert.equal(visible.calls.length, 3);

  assert.equal(await fixture({ after: {} }).get(), null);
  console.log('test-hof-context: ok');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
