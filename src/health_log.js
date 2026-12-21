'use strict';

// Journal des démarrages et redémarrages du pont (fichier JSON sur le volume), pour
// repérer une boucle de redémarrages sans fouiller les logs. Affiché sur /admin/logs.

const fs = require('fs');
const path = require('path');

const MAX_EVENTS = 120; // un arrêt + un démarrage par cycle : le double d'avant pour garder la même profondeur
const HOUR_MS = 3_600_000;
const LOOP_BOOTS_PER_HOUR = 4; // un déploiement = 1 démarrage ; 4 en 1 h avec un incident (watchdog, crash) = boucle

function createHealthLog({ file, now = () => Date.now() } = {}) {
  function read() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(raw) ? raw.filter((e) => e && Number.isFinite(e.t) && typeof e.kind === 'string') : [];
    } catch {
      return [];
    }
  }

  // kind: 'boot' | 'stop' (arrêt demandé : signal, /restart) | 'watchdog' | 'crash'. Synchrone : appelé juste avant un process.exit.
  function record(kind, reason = '') {
    try {
      const events = read();
      events.push({ t: now(), kind, reason: String(reason || '').replace(/\s+/g, ' ').slice(0, 160) });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(events.slice(-MAX_EVENTS)));
      fs.renameSync(tmp, file);
    } catch { /* ignore */ }
  }

  function summary() {
    const t = now();
    const events = read();
    const boots = (ms) => events.filter((e) => e.kind === 'boot' && t - e.t < ms).length;
    // Un arrêt demandé (déploiement, /restart) n'est pas un incident : il ne compte ni comme problème ni dans une boucle.
    const problems = events.filter((e) => e.kind !== 'boot' && e.kind !== 'stop');
    const lastProblem = problems.length ? problems[problems.length - 1] : null;
    const stops = events.filter((e) => e.kind === 'stop');
    const boots1h = boots(HOUR_MS);
    return {
      lastStop: stops.length ? stops[stops.length - 1] : null,
      boots1h,
      boots24h: boots(24 * HOUR_MS),
      lastProblem,
      loop: boots1h >= LOOP_BOOTS_PER_HOUR && problems.some((e) => t - e.t < HOUR_MS),
    };
  }

  return { record, summary, read };
}

module.exports = { createHealthLog, LOOP_BOOTS_PER_HOUR, MAX_EVENTS };
