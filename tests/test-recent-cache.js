'use strict';
// Derniers messages depuis le cache de discord.js : seulement s'il est sûr d'être complet, sinon null (repli sur l'API).
const assert = require('node:assert/strict');
const rc = require('../src/recent_cache');

const NOW = Date.parse('2026-12-22T12:00:00Z');
const msg = (n, agoMs, extra = {}) => ({ id: String(n), createdTimestamp: NOW - agoMs, partial: false, ...extra });
const channel = (list) => ({ messages: { cache: new Map(list.map((m) => [m.id, m])) } });
const twelve = Array.from({ length: 12 }, (_, i) => msg(i + 1, (12 - i) * 60_000)); // une par minute, la 12e il y a 1 min

rc.resetForTests();
assert.equal(rc.fromCache(channel(twelve), 10, NOW), null, 'avant la première session : jamais le cache');
rc.markLive(NOW - 60 * 60_000);
const got = rc.fromCache(channel(twelve), 10, NOW);
assert.deepEqual(got.map((m) => m.id), ['3', '4', '5', '6', '7', '8', '9', '10', '11', '12'], 'les 10 derniers, du plus ancien au plus récent');
assert.equal(rc.fromCache(channel(twelve.slice(0, 5)), 10, NOW), null, 'pas assez de messages : API');
assert.equal(rc.fromCache(channel([...twelve.slice(0, 11), msg(12, 60_000, { partial: true })]), 10, NOW), null, 'un message partiel : API');
assert.equal(rc.fromCache(channel(Array.from({ length: 12 }, (_, i) => msg(i + 1, (12 - i) * 3 * 60_000))), 10, NOW), null, 'des messages de plus de 25 min dans la fenêtre : API');
rc.markLive(NOW - 5 * 60_000);
assert.equal(rc.fromCache(channel(twelve), 10, NOW), null, 'des messages d\'avant la dernière session (peut-être manqués) : API');
rc.markLive(NOW - 60 * 60_000);
assert.equal(rc.fromCache(channel(Array.from({ length: 190 }, (_, i) => msg(i + 1, (190 - i) * 1000))), 10, NOW), null, 'cache presque plein (discord.js retire les anciens) : API');
assert.equal(rc.fromCache({}, 10, NOW), null, 'salon sans cache : API');
console.log('recent-cache: ok');
