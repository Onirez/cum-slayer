'use strict';
// After a box suspend/VM fork the websocket is dead: a wall-clock jump forces a
// restart at once. Gateway problems must last WATCHDOG_FAILS_TO_EXIT ticks
// (30 s), because a normal Discord reconnect takes about a second. A frozen box
// itself cannot be prevented in-process: nothing runs until it thaws.
// Extrait de bridge.js sans changement de comportement.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const HEARTBEAT_FILE = path.join(config.DATA_DIR, 'heartbeat');
const WATCHDOG_INTERVAL_MS = Number(process.env.WATCHDOG_INTERVAL_MS || 5_000);
const WATCHDOG_ACTIVITY_MAX_MS = Number(process.env.WATCHDOG_ACTIVITY_MAX_MS || 90_000);
const WATCHDOG_CLOCK_JUMP_MS = Number(process.env.WATCHDOG_CLOCK_JUMP_MS || 30_000);
const WATCHDOG_PING_MAX_MS = 15_000;
const WATCHDOG_STARTUP_GRACE_MS = Number(process.env.WATCHDOG_STARTUP_GRACE_MS || 120_000);
const WATCHDOG_FAILS_TO_EXIT = Number(process.env.WATCHDOG_FAILS_TO_EXIT || 6);
const WATCHDOG_BADPING_TO_EXIT = 4;

// cleanup() coupe les boucles du bridge (typing, vocal, saluts, statut) avant de quitter.
function startWatchdog({ client, log, healthLog, cleanup }) {
  const processStartedAt = Date.now();
  let lastDispatchAt = 0;
  let lastHeartbeatAckAt = 0;
  let lastWatchdogTickAt = Date.now();
  let watchdogFails = 0;
  let watchdogBadPing = 0;
  let watchdogRestarting = false;

  client.on('raw', () => { lastDispatchAt = Date.now(); });
  client.on('debug', (msg) => {
    const m = String(msg);
    if (/heartbeat acknowledged/i.test(m)) lastHeartbeatAckAt = Date.now();
    if (/zombie|resuming session|close code|invalid session|reconnect/i.test(m)) {
      log(`gateway debug: ${m.replace(/\s+/g, ' ').slice(0, 300)}`);
    }
  });
  client.on('shardDisconnect', (ev, id) => log(`shard disconnect id=${id} code=${ev?.code}`));
  client.on('shardReconnecting', (id) => log(`shard reconnecting id=${id}`));
  client.on('invalidated', () => {
    log('session invalidated, exiting for restart');
    healthLog.record('crash', 'session invalidated');
    process.exit(1);
  });

  function writeHeartbeat(h, gw) {
    try {
      const ready = client.isReady() ? 1 : 0;
      const ping = Number.isFinite(h.ping) ? h.ping : -1;
      fs.writeFileSync(
        HEARTBEAT_FILE,
        `${new Date().toISOString()} ping=${ping} idle_ms=${h.idle} pid=${process.pid} ready=${ready} gw=${gw}\n`,
      );
    } catch (err) {
      log(`watchdog warn: heartbeat write failed: ${err.message}`);
    }
  }

  function forceRestart(reason) {
    if (watchdogRestarting) return;
    watchdogRestarting = true;
    log(`watchdog: forcing restart (${reason})`);
    healthLog.record('watchdog', reason);
    try { cleanup(); } catch { /* ignore */ }
    const exitNow = () => process.exit(1);
    try {
      const destroyed = client.destroy();
      if (destroyed && typeof destroyed.then === 'function') {
        destroyed.catch((err) => log(`watchdog: destroy failed: ${err.message}`)).finally(exitNow);
      } else {
        exitNow();
      }
    } catch (err) {
      log(`watchdog: destroy failed: ${err.message}`);
      exitNow();
    }
    setTimeout(exitNow, 3000).unref();
  }

  function gatewayHealth() {
    const now = Date.now();
    const shards = [...client.ws.shards.values()];
    for (const sh of shards) {
      if (sh.lastPingTimestamp > lastHeartbeatAckAt) lastHeartbeatAckAt = sh.lastPingTimestamp;
    }
    const problems = [];
    const allReady = shards.length > 0 && shards.every((sh) => sh.status === 0);
    if (client.ws.status !== 0 || !allReady) {
      problems.push(`status=${client.ws.status} shards=${shards.map((sh) => sh.status).join(',') || 'none'}`);
    }
    const lastActivity = Math.max(lastDispatchAt, lastHeartbeatAckAt);
    const idle = lastActivity ? now - lastActivity : now - processStartedAt;
    if (idle > WATCHDOG_ACTIVITY_MAX_MS) problems.push(`no gateway ack/dispatch for ${Math.round(idle / 1000)}s`);
    const ping = client.ws.ping;
    // -1/NaN = no sample yet (Discord heartbeat interval is often ~41s). Only a
    // real high ping is a ping failure; silence is caught by idle/status.
    const pingBad = Number.isFinite(ping) && ping >= 0 && ping >= WATCHDOG_PING_MAX_MS;
    return { problems, ping, pingBad, idle };
  }

  function watchdogTick() {
    const now = Date.now();
    const drifted = now - lastWatchdogTickAt;
    lastWatchdogTickAt = now;
    // setInterval uses a monotonic clock; after a VM suspend/fork, wall time
    // jumps while the timer may only fire once the box thaws. The websocket
    // is already dead in that case, so reconnect immediately.
    if (drifted > WATCHDOG_CLOCK_JUMP_MS) {
      writeHeartbeat({ ping: client.ws?.ping, idle: drifted }, 'bad');
      log(`watchdog clock jump: ${Math.round(drifted / 1000)}s elapsed (expected ${Math.round(WATCHDOG_INTERVAL_MS / 1000)}s)`);
      forceRestart(`wall-clock jump of ${Math.round(drifted / 1000)}s`);
      return;
    }
    if (now - processStartedAt < WATCHDOG_STARTUP_GRACE_MS && !client.isReady()) return;
    let h;
    try {
      h = gatewayHealth();
    } catch (err) {
      h = { problems: [`health check threw: ${err.message}`], ping: NaN, pingBad: true, idle: -1 };
    }
    watchdogBadPing = h.pingBad ? watchdogBadPing + 1 : 0;
    if (watchdogBadPing >= WATCHDOG_BADPING_TO_EXIT) h.problems.push(`ping=${h.ping} bad for ${watchdogBadPing} checks`);
    if (h.problems.length) {
      watchdogFails += 1;
      writeHeartbeat(h, 'bad');
      log(`watchdog unhealthy (${watchdogFails}/${WATCHDOG_FAILS_TO_EXIT}): ${h.problems.join('; ')}`);
      if (watchdogFails >= WATCHDOG_FAILS_TO_EXIT) {
        forceRestart(h.problems.join('; '));
      }
      return;
    }
    watchdogFails = 0;
    writeHeartbeat(h, 'ok');
  }
  setInterval(watchdogTick, WATCHDOG_INTERVAL_MS);
  return { processStartedAt };
}

module.exports = { startWatchdog };
