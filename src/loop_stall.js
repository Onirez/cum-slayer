'use strict';

/**
 * Logs event-loop stalls (synchronous work that blocks Discord, /health and
 * every reply). The delay histogram keeps the worst gap since the last report,
 * so a stall is seen even when the timer that reports it was itself delayed.
 */

const { monitorEventLoopDelay } = require('perf_hooks');

const RESOLUTION_MS = 20;

function startLoopStallLogger({
  log, thresholdMs = 250, everyMs = 1_000, histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS }),
}) {
  histogram.enable();

  function report() {
    // Each sample is the time between two checks: the resolution plus the stall.
    const stallMs = Math.max(0, Math.round(histogram.max / 1e6 - RESOLUTION_MS));
    histogram.reset();
    if (stallMs >= thresholdMs) log(`event-loop stall ${stallMs}ms`);
    return stallMs;
  }

  const timer = setInterval(report, everyMs);
  timer.unref();
  return { report, stop() { clearInterval(timer); histogram.disable(); } };
}

module.exports = { startLoopStallLogger };
