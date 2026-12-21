'use strict';
// Journal des redémarrages : comptage par fenêtre, boucle, fichier corrompu.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHealthLog, LOOP_BOOTS_PER_HOUR, MAX_EVENTS } = require('../src/health_log');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`PASS ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}: ${err.message}`); }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-health-'));
const file = path.join(dir, 'sub', 'health_events.json');
let t = Date.parse('2026-12-07T12:00:00Z');
const h = createHealthLog({ file, now: () => t });

check('empty journal gives an empty summary', () => {
  const s = h.summary();
  assert.deepStrictEqual([s.boots1h, s.boots24h, s.loop, s.lastProblem], [0, 0, false, null]);
});

check('counts boots per window and keeps the last problem', () => {
  h.record('boot');
  t += 10 * 60_000; h.record('watchdog', 'no gateway ack\nfor 90s');
  t += 10 * 60_000; h.record('boot');
  const s = h.summary();
  assert.strictEqual(s.boots1h, 2);
  assert.strictEqual(s.lastProblem.kind, 'watchdog');
  assert.ok(!s.lastProblem.reason.includes('\n'));
  t += 2 * 3600_000;
  const later = h.summary();
  assert.strictEqual(later.boots1h, 0);
  assert.strictEqual(later.boots24h, 2);
});

check('deploy boots alone never make a loop', () => {
  for (let i = 0; i < LOOP_BOOTS_PER_HOUR + 2; i++) { t += 1000; h.record('boot'); }
  assert.strictEqual(h.summary().loop, false);
  t += 2 * 3600_000;
});

check('a requested stop is neither a problem nor part of a loop', () => {
  const f2 = path.join(dir, 'stop', 'h.json');
  let t2 = Date.parse('2026-12-07T12:00:00Z');
  const h2 = createHealthLog({ file: f2, now: () => t2 });
  for (let i = 0; i < LOOP_BOOTS_PER_HOUR + 2; i++) { t2 += 1000; h2.record('stop', 'SIGINT'); t2 += 1000; h2.record('boot'); }
  const s = h2.summary();
  assert.strictEqual(s.lastProblem, null, 'stop is not an incident');
  assert.strictEqual(s.loop, false);
  assert.deepStrictEqual(h2.read().find((e) => e.kind === 'stop').reason, 'SIGINT', 'the cause is kept');
  assert.strictEqual(s.lastStop.reason, 'SIGINT', 'lastStop exposes the latest stop cause');
});

check('a restart loop is flagged only at the threshold, with a recent incident', () => {
  t += 1000; h.record('watchdog', 'status=0');
  for (let i = 0; i < LOOP_BOOTS_PER_HOUR - 1; i++) { t += 1000; h.record('boot'); }
  assert.strictEqual(h.summary().loop, false);
  t += 1000; h.record('boot');
  assert.strictEqual(h.summary().loop, true);
});

check('journal is bounded and survives a corrupt file', () => {
  for (let i = 0; i < MAX_EVENTS + 20; i++) { t += 1; h.record('boot'); }
  assert.strictEqual(h.read().length, MAX_EVENTS);
  fs.writeFileSync(file, '{not json');
  assert.deepStrictEqual(h.read(), []);
  h.record('crash', 'boom');
  assert.strictEqual(h.summary().lastProblem.kind, 'crash');
});

try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
if (failed) { console.log(`${failed} test(s) failed`); process.exit(1); }
console.log('All health-log tests passed');
