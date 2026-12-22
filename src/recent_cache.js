'use strict';
// Derniers messages d'un salon pris dans le cache de discord.js plutôt que par l'API : environ 300 ms gagnés à chaque
// déclencheur. Le cache ne sert que s'il est sûr d'être complet, sinon l'appelant repasse par l'API :
// - assez de messages, aucun message partiel (connu seulement par une réaction) ;
// - tous créés depuis la dernière session du gateway (markLive sur shardReady) : ceux-là ont tous été reçus en direct ;
// - tous de moins de MAX_AGE_MS (le balayeur du cache retire ceux de plus de 30 min) ;
// - un cache loin de sa taille maximale (au-delà, discord.js retire les plus anciens).
const MAX_AGE_MS = 25 * 60_000;
const CLOCK_MARGIN_MS = 5_000; // horloge de Discord (identifiants) contre horloge locale
const MAX_CACHED = 180; // limite par salon de discord.js : 200

let liveSince = Infinity;
const markLive = (now = Date.now()) => { liveSince = now; };
const resetForTests = () => { liveSince = Infinity; };

// Les `limit` derniers messages du salon, du plus ancien au plus récent, ou null si le cache ne suffit pas.
function fromCache(channel, limit, now = Date.now()) {
  const cache = channel && channel.messages && channel.messages.cache;
  if (!cache || cache.size < limit || cache.size > MAX_CACHED) return null;
  const latest = [...cache.values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp).slice(0, limit);
  const oldest = latest[latest.length - 1].createdTimestamp;
  if (latest.some((m) => m.partial) || oldest < liveSince + CLOCK_MARGIN_MS || now - oldest > MAX_AGE_MS) return null;
  return latest.reverse();
}

module.exports = { MAX_AGE_MS, markLive, fromCache, resetForTests };
