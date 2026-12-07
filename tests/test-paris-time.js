'use strict';

const assert = require('assert');
const pt = require('../src/paris_time');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`PASS ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}: ${err.message}`); }
}

check('parisDateKey follows Paris time, not UTC', () => {
  assert.strictEqual(pt.parisDateKey(new Date('2026-07-01T22:30:00Z')), '2026-07-02'); // été, UTC+2
  assert.strictEqual(pt.parisDateKey(new Date('2026-12-01T22:30:00Z')), '2026-12-01'); // hiver, UTC+1
});

check('zonedTimeToUtc handles summer and winter offsets', () => {
  assert.strictEqual(new Date(pt.zonedTimeToUtc(2026, 7, 1, 18, 0, 0)).toISOString(), '2026-07-01T16:00:00.000Z');
  assert.strictEqual(new Date(pt.zonedTimeToUtc(2026, 12, 1, 18, 0, 0)).toISOString(), '2026-12-01T17:00:00.000Z');
});

check('msUntilNextParisMidnight is exact and crosses DST days', () => {
  const now = Date.parse('2026-12-01T22:30:00Z'); // 23:30 à Paris
  assert.strictEqual(pt.msUntilNextParisMidnight(now), 30 * 60 * 1000);
  const spring = Date.parse('2026-03-28T23:30:00Z'); // 00:30 le 29 mars, nuit du passage à l'heure d'été
  const left = pt.msUntilNextParisMidnight(spring);
  assert.ok(left > 22 * 3600 * 1000 && left < 24 * 3600 * 1000, String(left));
  assert.ok(pt.msUntilNextParisMidnight(Date.now()) >= 1000);
});

check('parisDayNumber changes at Paris midnight', () => {
  const a = pt.parisDayNumber(new Date('2026-12-01T22:59:00Z'));
  const b = pt.parisDayNumber(new Date('2026-12-01T23:01:00Z'));
  assert.strictEqual(b, a + 1);
});

check('seededShuffle is deterministic and keeps all items', () => {
  const items = Array.from({ length: 20 }, (_, i) => i);
  const x = pt.seededShuffle(items, 42);
  assert.deepStrictEqual(x, pt.seededShuffle(items, 42));
  assert.notDeepStrictEqual(x, pt.seededShuffle(items, 43));
  assert.deepStrictEqual(x.slice().sort((p, q) => p - q), items);
  assert.deepStrictEqual(items, Array.from({ length: 20 }, (_, i) => i));
});

check('pickOnlineStatus is mostly online with some idle and dnd', () => {
  const counts = { online: 0, idle: 0, dnd: 0 };
  for (let d = 0; d < 1000; d++) counts[pt.pickOnlineStatus(d)]++;
  assert.ok(counts.online > 600 && counts.idle > 0 && counts.dnd > 0, JSON.stringify(counts));
  assert.strictEqual(pt.pickOnlineStatus(123), pt.pickOnlineStatus(123));
});

if (failed) { console.log(`${failed} test(s) failed`); process.exit(1); }
console.log('All paris-time tests passed');
