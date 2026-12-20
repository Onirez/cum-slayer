'use strict';

// Une ligne de log toutes les 10 minutes avec la mémoire du processus, pour voir la vraie courbe sur la machine de 256 Mo
// (RSS, tas utilisé / alloué, plafond du tas, pic de RSS depuis le démarrage).
const v8 = require('v8');

const MB = 1048576;
const mb = (n) => Math.round(n / MB);

function startMemoryLogger({
  log, everyMs = 10 * 60_000,
  memoryUsage = () => process.memoryUsage(),
  heapLimit = () => v8.getHeapStatistics().heap_size_limit,
  maxRssKb = () => process.resourceUsage().maxRSS,
}) {
  function report() {
    const m = memoryUsage();
    const line = `memory rss=${mb(m.rss)}MB rss_peak=${mb(maxRssKb() * 1024)}MB heap=${mb(m.heapUsed)}/${mb(m.heapTotal)}MB heap_limit=${mb(heapLimit())}MB external=${mb(m.external)}MB buffers=${mb(m.arrayBuffers)}MB`;
    log(line);
    return line;
  }
  const timer = setInterval(report, everyMs);
  timer.unref();
  return { report, stop() { clearInterval(timer); } };
}

module.exports = { startMemoryLogger };
