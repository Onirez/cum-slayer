'use strict';
// Ligne de log mémoire : format, valeurs en Mo, minuterie non bloquante. Sans vrai processus.
const assert = require('node:assert/strict');
const { startMemoryLogger } = require('../src/mem_log');

const MB = 1048576;
const logs = [];
const m = startMemoryLogger({
  log: (l) => logs.push(l), everyMs: 60_000,
  memoryUsage: () => ({ rss: 102 * MB, heapUsed: 61 * MB, heapTotal: 78 * MB, external: 8 * MB, arrayBuffers: 2 * MB }),
  heapLimit: () => 160 * MB,
  maxRssKb: () => 129 * 1024,
});
assert.equal(m.report(), 'memory rss=102MB rss_peak=129MB heap=61/78MB heap_limit=160MB external=8MB buffers=2MB');
assert.equal(logs.length, 1, 'la ligne est journalisée');
m.stop();

// Avec les vraies valeurs du processus : les champs sont présents et plausibles.
const real = [];
const r = startMemoryLogger({ log: (l) => real.push(l), everyMs: 60_000 });
assert.match(r.report(), /^memory rss=\d+MB rss_peak=\d+MB heap=\d+\/\d+MB heap_limit=\d+MB external=\d+MB buffers=\d+MB$/);
r.stop();
console.log('test-mem-log ok');
