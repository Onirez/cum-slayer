'use strict';

// Chien de garde : écrit le fichier de vie quand tout va bien, puis force un redémarrage (cleanup, destroy, exit 1)
// après WATCHDOG_FAILS_TO_EXIT contrôles malsains d'affilée.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-'));
process.env.DATA_DIR = dir;
process.env.WATCHDOG_INTERVAL_MS = '20';
process.env.WATCHDOG_STARTUP_GRACE_MS = '0';
process.env.WATCHDOG_FAILS_TO_EXIT = '2';
const { startWatchdog } = require('../src/watchdog');

(async () => {
  const client = Object.assign(new EventEmitter(), {
    ws: { status: 0, ping: 40, shards: new Map([[0, { status: 0, lastPingTimestamp: Date.now() }]]) },
    isReady: () => true,
    destroyed: 0,
    destroy() { this.destroyed++; return Promise.resolve(); },
  });
  const logs = [];
  const recorded = [];
  let cleaned = 0;
  const exits = [];
  const realExit = process.exit;
  process.exit = (code) => { exits.push(code); };

  try {
    const { processStartedAt } = startWatchdog({
      client,
      log: (m) => logs.push(m),
      healthLog: { record: (kind, why) => recorded.push([kind, why]) },
      cleanup: () => { cleaned++; },
    });
    assert.ok(Number.isFinite(processStartedAt));

    client.emit('raw');
    await sleep(80);
    const beat = fs.readFileSync(path.join(dir, 'heartbeat'), 'utf8');
    assert.match(beat, /ready=1 gw=ok/, beat);
    assert.equal(exits.length, 0, 'pas de redémarrage quand tout va bien');

    client.ws.status = 2; // gateway coupée
    await sleep(150);
    assert.ok(logs.some((l) => l.startsWith('watchdog unhealthy (1/2)')), logs.join('\n'));
    assert.ok(logs.some((l) => l.startsWith('watchdog: forcing restart')), logs.join('\n'));
    assert.equal(recorded[0][0], 'watchdog');
    assert.equal(cleaned, 1, 'cleanup appelé une seule fois');
    assert.equal(client.destroyed, 1);
    assert.deepEqual(exits.slice(0, 1), [1]);
    assert.match(fs.readFileSync(path.join(dir, 'heartbeat'), 'utf8'), /gw=bad/);
  } finally {
    process.exit = realExit;
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('ok watchdog');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
