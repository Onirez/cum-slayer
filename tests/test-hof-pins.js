'use strict';

const assert = require('node:assert/strict');
const { MessageType } = require('discord.js');
const { syncPinnedJokes } = require('../src/hof_pins');

const id = (n) => String(100000000000000000n + BigInt(n));
const pinsChannel = { id: id(1), name: 'agent-1' };
const blockedChannel = { id: id(2), name: 'agent-2' };
const emptyChannel = { id: id(3), name: 'agent-3' };
const failedDetailChannel = { id: id(4), name: 'agent-4' };
const stalledChannel = { id: id(5), name: 'agent-5' };
const timestamp = '2026-10-10T18:00:00.000Z';
const firstPageEnd = '2026-11-11T18:00:00.000Z';
const lastPageEnd = '2026-11-10T18:00:00.000Z';

function message(n, content, fields = {}) {
  return {
    id: id(n), channel_id: pinsChannel.id, author: { id: id(99), global_name: 'Alice', username: 'alice' },
    type: MessageType.Default, timestamp, pinned: true, content, ...fields,
  };
}
const pin = (msg, at = firstPageEnd) => ({ message: msg, pinned_at: at });
const laugh = (name, count, countDetails) => ({ emoji: { name, id: null }, count, count_details: countDetails });

async function main() {
  const riddle = message(11, 'Qu’est-ce qui est jaune et qui attend ? Jonathan !');
  const knock = message(12, 'Toc toc ! Qui est là ? Paul. Paul qui ? Pokémon.');
  const why = message(13, 'Pourquoi les plongeurs plongent-ils en arrière ? Parce que sinon ils tombent dans le bateau.');
  const announcement = message(14, 'Pourquoi les tests sont en panne ? Parce que le service est indisponible.');
  const funny = message(15, 'Regardez ce dessin <@100000000000000081> https://example.invalid/item');
  const skull = message(16, 'Annonce importante');
  const optedOut = message(17, 'Blague : que dit un chat ? Miaou.', { author: { id: id(98), username: 'absent' } });
  const sensitive = message(18, 'Blague : que dit un chat ? Écrivez à contact@example.invalid.');
  const system = message(19, riddle.content, { type: MessageType.ChannelPinnedMessage });
  const mediaOnly = message(20, '', { attachments: [{}] });
  const removed = message(21, 'Un message effacé entre deux lectures');
  const unpinned = message(22, 'A été désépinglé pendant le relevé');
  const sameUser = message(23, 'Une personne utilise deux modes de réaction.');
  const blank = message(24, '');
  const lateRiddle = message(25, 'Comment appelle-t-on un chien qui fait de la magie ? Un labracadabrador.', { type: MessageType.Reply });
  const reviewed = message(26, 'Une chute repérée à la lecture des épingles.');
  const edited = message(27, 'Le message a changé depuis le relevé.', { edited_timestamp: firstPageEnd });
  const entries = [
    riddle, knock, why, announcement, funny, skull, optedOut, sensitive, system, mediaOnly, removed, unpinned, sameUser, blank, reviewed, edited,
  ].map((msg) => pin(msg));
  const pages = new Map([
    [`/channels/${pinsChannel.id}/messages/pins`, (before) => before
      ? { items: [pin(funny, lastPageEnd), pin(lateRiddle, lastPageEnd)], has_more: false }
      : { items: entries, has_more: true }],
    [`/channels/${blockedChannel.id}/messages/pins`, (before) => {
      if (before) throw Object.assign(new Error('secret marker'), { status: 403 });
      return { items: [pin({ ...riddle, channel_id: blockedChannel.id })], has_more: true };
    }],
    [`/channels/${emptyChannel.id}/messages/pins`, () => ({ items: [], has_more: false })],
    [`/channels/${failedDetailChannel.id}/messages/pins`, () => ({
      items: [pin({ ...announcement, channel_id: failedDetailChannel.id })], has_more: false,
    })],
    [`/channels/${stalledChannel.id}/messages/pins`, () => ({ items: [], has_more: true })],
  ]);
  const details = new Map([
    [announcement.id, { ...announcement, reactions: [laugh('👍', 5), laugh('😂', 1)] }],
    [funny.id, { ...funny, reactions: [laugh('😂', 2)] }],
    [skull.id, { ...skull, reactions: [laugh('💀', 6), laugh('😭', 5)] }],
    [mediaOnly.id, { ...mediaOnly, reactions: [laugh('🤣', 3)] }],
    [unpinned.id, { ...unpinned, pinned: false, reactions: [laugh('🤣', 5)] }],
    [sameUser.id, { ...sameUser, reactions: [laugh('🤣', 2, { normal: 1, burst: 1 })] }],
    [edited.id, edited],
  ]);

  const requests = [];
  const logs = [];
  const replacements = [];
  const hallOfFame = { replacePinnedJokes: (channelId, jokes) => { replacements.push({ channelId, jokes }); } };
  const rest = {
    async get(route, options) {
      requests.push({ route, query: options?.query });
      if (pages.has(route)) {
        assert.equal(options.query.get('limit'), '50');
        return pages.get(route)(options.query.get('before'));
      }
      const messageId = route.split('/').at(-1);
      if (route.startsWith(`/channels/${failedDetailChannel.id}/`)) throw new Error('connection lost');
      if (messageId === removed.id) throw Object.assign(new Error('Unknown Message'), { code: 10008, status: 404 });
      if (details.has(messageId)) return details.get(messageId);
      throw new Error(`Unexpected fake REST request: ${route}`);
    },
  };
  await syncPinnedJokes({
    rest, channels: [pinsChannel, blockedChannel, emptyChannel, failedDetailChannel, stalledChannel],
    reviewedPins: new Map([[reviewed.id, timestamp], [edited.id, timestamp], [optedOut.id, timestamp]]),
    hallOfFame, isOptedOut: (author) => author === optedOut.author.id, log: (event) => logs.push(event),
  });

  assert.deepEqual(replacements.map((row) => row.channelId), [pinsChannel.id, emptyChannel.id]);
  assert.deepEqual(replacements[1].jokes, []);
  const jokes = replacements[0].jokes;
  assert.deepEqual(jokes.map((row) => row.id), [riddle.id, knock.id, why.id, funny.id, mediaOnly.id, reviewed.id, lateRiddle.id]);
  assert.deepEqual(jokes.at(0), {
    id: riddle.id, authorId: id(99), authorName: 'Alice', content: riddle.content,
    at: Date.parse(timestamp), pinnedAt: Date.parse(firstPageEnd), channelName: pinsChannel.name,
  });
  assert.match(jokes.find((row) => row.id === funny.id).content, /\[mention\] \[lien\]$/);
  assert.match(jokes.find((row) => row.id === mediaOnly.id).content, /À voir sur Discord/);
  const pinsRequests = requests.filter((request) => request.route === `/channels/${pinsChannel.id}/messages/pins`);
  assert.deepEqual(pinsRequests.map((request) => request.query.get('before')), [null, firstPageEnd]);
  for (const msg of [riddle, knock, why, optedOut, sensitive, system, blank, reviewed, lateRiddle]) {
    assert.ok(!requests.some(({ route }) => route.endsWith(`/${msg.id}`)));
  }
  assert.equal(requests.filter(({ route }) => route.endsWith(`/${funny.id}`)).length, 1, 'a pin repeated across pages is reviewed once');
  assert.equal(logs.length, 3);
  assert.ok(logs.every((line) => !line.includes('secret marker') && !line.includes('connection lost')));
}

main().then(() => console.log('test-hof-pins: ok')).catch((error) => { console.error(error); process.exitCode = 1; });
