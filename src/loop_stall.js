'use strict';

/**
 * Logs event-loop stalls (synchronous work that blocks Discord, /health and
 * every reply). The delay histogram keeps the worst gap since the last report,
 * so a stall is seen even when the timer that reports it was itself delayed.
 */

const { monitorEventLoopDelay, PerformanceObserver } = require('perf_hooks');

const RESOLUTION_MS = 20;

// Sums garbage-collection pauses; returns { take(), stop() }.
function observeGc() {
  let gcMs = 0;
  let observer = null;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) gcMs += entry.duration;
    });
    observer.observe({ entryTypes: ['gc'] });
  } catch { observer = null; }
  return {
    take() { const ms = Math.round(gcMs); gcMs = 0; return ms; },
    stop() { if (observer) observer.disconnect(); },
  };
}

function startLoopStallLogger({
  log, gc = observeGc(), thresholdMs = 250, everyMs = 1_000, histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS }),
}) {
  histogram.enable();

  function report() {
    // Each sample is the time between two checks: the resolution plus the stall.
    const stallMs = Math.max(0, Math.round(histogram.max / 1e6 - RESOLUTION_MS));
    histogram.reset();
    // Tells a GC pause apart from other blocking work.
    const gcMs = gc.take();
    if (stallMs >= thresholdMs) log(`event-loop stall ${stallMs}ms gc_ms=${gcMs}`);
    return stallMs;
  }

  const timer = setInterval(report, everyMs);
  timer.unref();
  return { report, stop() { clearInterval(timer); histogram.disable(); gc.stop(); } };
}

module.exports = { startLoopStallLogger };
