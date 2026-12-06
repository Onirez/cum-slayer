'use strict';

const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { startLoopStallLogger } = require('../src/loop_stall');

function fakeHistogram(maxNs) {
  return {
    max: maxNs,
    enabled: false,
    resets: 0,
    enable() { this.enabled = true; },
    disable() { this.enabled = false; },
    reset() { this.resets++; this.max = 0; },
  };
}

function start(maxNs, options = {}) {
  const logs = [];
  const histogram = fakeHistogram(maxNs);
  const stalls = startLoopStallLogger({ log: (line) => logs.push(line), everyMs: 60_000, histogram, ...options });
  return { logs, histogram, stalls };
}

async function main() {
  // A stall at or above the threshold is logged without the 20 ms sampling interval, then the worst value resets.
  const long = start(1_270_000_000);
  assert.equal(long.histogram.enabled, true);
  assert.equal(long.stalls.report(), 1250);
  assert.deepEqual(long.logs, ['event-loop stall 1250ms']);
  assert.equal(long.histogram.resets, 1);
  assert.equal(long.stalls.report(), 0);
  assert.equal(long.logs.length, 1);
  long.stalls.stop();
  assert.equal(long.histogram.enabled, false);

  // Normal loop jitter and an empty histogram stay silent.
  const jitter = start(40_000_000);
  assert.equal(jitter.stalls.report(), 20);
  assert.deepEqual(jitter.logs, []);
  const empty = start(0);
  assert.equal(empty.stalls.report(), 0);
  assert.deepEqual(empty.logs, []);

  // The threshold is configurable and inclusive.
  const strict = start(120_000_000, { thresholdMs: 100 });
  assert.equal(strict.stalls.report(), 100);
  assert.deepEqual(strict.logs, ['event-loop stall 100ms']);
  for (const { stalls } of [long, jitter, empty, strict]) stalls.stop();

  // Real histogram: a synchronous block is measured.
  const logs = [];
  const real = startLoopStallLogger({ log: (line) => logs.push(line), thresholdMs: 200, everyMs: 60_000 });
  await sleep(50);
  for (const end = performance.now() + 300; performance.now() < end;);
  await sleep(50);
  const stallMs = real.report();
  real.stop();
  assert.ok(stallMs >= 250, `stall of ${stallMs}ms should include the 300 ms block`);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^event-loop stall \d+ms$/);

  console.log('loop stall tests passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
