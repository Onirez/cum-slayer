'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../src/halloffame');

const BOT = '1574150367325855856';
const U = (n) => `10000000000000000${n}`;
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hof-')), 'halloffame.json');

// laugh detection
for (const t of ['mdr', 'PTDR', 'xptdr frère', 'lol', 'ahahah', 'je suis mort', '💀💀', 'xD']) assert.ok(H.isLaughText(t), t);
for (const t of ['bonjour', 'molotov', 'lolita', 'mdrrr'.slice(0, 0) || 'rien']) assert.ok(!H.isLaughText(t), t);
assert.ok(H.isLaughEmoji('😂') && H.isLaughEmoji({ id: '1', name: 'kekw' }) && !H.isLaughEmoji('👍'));

const hof = H.createHallOfFame({ file, selfId: BOT, saveDelayMs: 0, optedOut: (id) => id === U(9) });
const meta = { id: '900', channelId: '50', channelName: 'général', content: 'Ferme-la, champion.', at: 1, bait: { id: U(1), name: 'Exemple_Kévin', content: 'slayer t nul' } };
hof.noteBotMessage(meta);

// ignored: the bot itself, other bots, opted-out users, duplicate emoji
assert.strictEqual(hof.addReaction({ messageId: '900', userId: BOT, emoji: '😂' }), false);
assert.strictEqual(hof.addReaction({ messageId: '900', userId: U(2), userIsBot: true, emoji: '😂' }), false);
assert.strictEqual(hof.addReaction({ messageId: '900', userId: U(9), emoji: '😂' }), false);
assert.ok(hof.addReaction({ messageId: '900', userId: U(2), emoji: '😂' }));
assert.strictEqual(hof.addReaction({ messageId: '900', userId: U(2), emoji: '😂' }), false);
hof.addReaction({ messageId: '900', userId: U(2), emoji: '💀' }); // same user: still counts once
assert.strictEqual(hof.list().length, 0, 'one person is not enough');
assert.strictEqual(H.MIN_PEOPLE, 2);
assert.strictEqual(H.MIN_SCORE, 4);

hof.addReaction({ messageId: '900', userId: U(3), emoji: '👍' });
let s = H.scoreCandidate(JSON.parse(fs.readFileSync(file, 'utf8')).candidates['900']);
assert.deepStrictEqual([s.score, s.people, s.reactors, s.laughReactors, s.laughReplies, s.qualified], [2 + 1, 2, 2, 1, 0, false], '2 people and score 3 stay out');
assert.strictEqual(hof.list().length, 0, 'score 3 is not enough');

hof.handleMessage({ authorId: U(4), content: 'PTDR il l\'a détruit', channelId: '50', replyToId: '900', replyToAuthorId: BOT });
s = H.scoreCandidate(JSON.parse(fs.readFileSync(file, 'utf8')).candidates['900']);
assert.deepStrictEqual([s.score, s.people, s.reactors, s.laughReactors, s.laughReplies, s.qualified], [2 + 1 + 2, 3, 2, 1, 1, true], '3 people and score 5 now qualify');

hof.handleMessage({ authorId: U(5), content: 'regardez https://discord.com/channels/1/50/900 😂', channelId: '51' });
hof.handleMessage({ authorId: U(1), content: '> Ferme-la, champion.\nok t\'as gagné', channelId: '50' });
const [top] = hof.list();
assert.ok(top && top.qualified, 'qualifies');
assert.strictEqual(top.people, 5);
assert.strictEqual(top.score, 7);
assert.strictEqual(top.victimName, 'Exemple_Kévin');
assert.deepStrictEqual(top.topEmojis[0], { emoji: '😂', count: 1 });
assert.ok(!JSON.stringify(top).includes(U(2)), 'no reactor ids exposed');

// removal lowers the score
hof.removeReaction({ messageId: '900', userId: U(3), emoji: '👍' });
assert.strictEqual(hof.list()[0].score, 6);

// unknown (non-bot) message is never a candidate
assert.strictEqual(hof.addReaction({ messageId: '777', userId: U(2), emoji: '😂' }), false);

// persistence + bound
const again = H.readStore(file);
assert.strictEqual(again.list()[0].id, '900');
const optedOutVoters = new Set([U(2), U(4), U(5)]);
const rescored = H.readStore(file, { optedOut: (id) => optedOutVoters.has(id) });
assert.strictEqual(rescored.list().length, 0, "opt-out removes qualification from past signals");
const [remaining] = rescored.list({ qualifiedOnly: false });
assert.deepStrictEqual([remaining.score, remaining.people, remaining.reactors, remaining.laughReplies, remaining.talkers], [1, 1, 0, 0, 1]);
assert.deepStrictEqual(remaining.topEmojis, []);
assert.strictEqual(H.readStore(file).list()[0].score, 6, "rescoring leaves stored signals intact");
const pin = { id: U(6), authorId: U(7), authorName: 'Alex', content: 'Une blague épinglée', at: 1, pinnedAt: 2, channelName: 'agents' };
hof.replacePinnedJokes(U(8), [pin, pin, { ...pin, id: U(9), authorId: U(9) }]);
assert.strictEqual(hof.list()[0].score, 6, 'pins do not change scored clashes');
assert.deepStrictEqual(H.readStore(file).listPinnedJokes().map((entry) => entry.id), [pin.id]);
assert.strictEqual(H.readStore(file, { optedOut: (id) => id === pin.authorId }).listPinnedJokes().length, 0);
hof.replacePinnedJokes(U(8), []);
assert.strictEqual(H.readStore(file).listPinnedJokes().length, 0, 'unpin removes the Hall entry');
const big = H.createHallOfFame({ file: file + '2', selfId: BOT, saveDelayMs: 0 });
for (let i = 0; i < H.MAX_CANDIDATES + 40; i++) big.addReaction({ messageId: String(1000 + i), userId: U(2), emoji: '😂', message: { ch: '50', content: 'x' } });
assert.ok(big.size <= H.MAX_CANDIDATES, `bounded (${big.size})`);

// threshold boundaries (defaults: 2 people, score 4); pinned jokes are stored separately
const laugh = (u) => [u, [{ k: '😂', laugh: true }]];
assert.strictEqual(H.scoreCandidate({ reactions: Object.fromEntries([laugh('1'), laugh('2')]) }).qualified, true, '2 laugh reactions = 2 people, score 4');
assert.strictEqual(H.scoreCandidate({ reactions: Object.fromEntries([laugh('1')]), laughReplies: { '2': 1 } }).qualified, true, '1 laugh reaction + 1 laugh reply');
assert.strictEqual(H.scoreCandidate({ reactions: Object.fromEntries([laugh('1')]), talks: { '2': 1 } }).qualified, false, '2 people, score 3 is below');
assert.strictEqual(H.scoreCandidate({ reactions: Object.fromEntries([laugh('1'), laugh('2'), laugh('3'), laugh('4'), laugh('5')]) }).people, 5);
assert.strictEqual(H.scoreCandidate({ reactions: Object.fromEntries([laugh('1'), laugh('2'), laugh('3'), laugh('4'), laugh('5')]) }).qualified, true);
assert.strictEqual(H.scoreCandidate({ reactions: { '1': [{ k: '😂', laugh: true }] }, laughReplies: { '1': 1 } }).qualified, false, 'one person never qualifies, even at score 4');
console.log('test-halloffame: ok');
