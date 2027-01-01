'use strict';
// Résumé quotidien des erreurs du journal (demandé par le créateur le 1er janv. 2027) : à partir de 9 h (Paris), les anomalies de la
// veille, regroupées, sans identifiants ni secrets. Rien les jours sans erreur. Jour déjà résumé dans data/error_report.json.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const { redactLine, lineTime } = require('./log_store');
const { parisParts } = require('./paris_time');

const FROM_HOUR = 9;
const TOP = 8;
const BAD_RE = /\b(warn|error|fail|failed|exception|uncaught\w*|unhandled\w*)\b(?!=0\b)/i;
// Refus normaux d'un membre, et paiements du crash : pas des erreurs.
const NORMAL_RE = /click refused|login refused|crash cash|voice-greet prefetch|(result|outcome)=fail/i;

const file = () => path.join(config.DATA_DIR, 'error_report.json');
const dayOf = (t) => { const p = parisParts(new Date(t)); return `${p.year}-${p.month}-${p.day}`; };

// [texte, nombre] du plus fréquent au plus rare, pour les lignes du jour donné.
function group(lines, day) {
  const seen = new Map();
  for (const line of lines) {
    const t = lineTime(line);
    if (!t || dayOf(t) !== day) continue;
    const text = line.slice(line.indexOf(' ') + 1);
    if (!BAD_RE.test(text) || NORMAL_RE.test(text)) continue;
    const key = redactLine(text).replace(/https?:\/\/\S+/g, 'URL').replace(/\b(?=[a-z]*\d)[a-z\d]{6,}\b/gi, 'N').replace(/\d+/g, 'N').replace(/`/g, "'").slice(0, 120);
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  return [...seen].sort((a, b) => b[1] - a[1]);
}

function readLines(dir) {
  return ['previous.log', 'current.log'].flatMap((name) => {
    try { return fs.readFileSync(path.join(dir, name), 'utf8').split('\n'); } catch { return []; }
  });
}

// Le message à poster, ou null (trop tôt, déjà fait, aucune erreur).
function take(now = Date.now(), dir = path.join(config.DATA_DIR, 'logs')) {
  if (Number(parisParts(new Date(now)).hour) < FROM_HOUR) return null;
  const day = dayOf(now - 24 * 60 * 60_000);
  if (dataIo.readJson(file(), {}).day === day) return null;
  dataIo.writeJsonAtomic(file(), { day });
  const found = group(readLines(dir), day);
  if (!found.length) return null;
  const total = found.reduce((t, [, n]) => t + n, 0);
  const [y, m, d] = day.split('-');
  const more = found.length > TOP ? `\n-# et ${found.length - TOP} autres sortes, dans /admin/logs sur le site.` : '';
  return `🩺 **Erreurs du ${d}/${m}/${y}** : ${total}\n\`\`\`\n${found.slice(0, TOP).map(([k, n]) => `${n} × ${k}`).join('\n')}\n\`\`\`${more}`;
}

module.exports = { FROM_HOUR, take, group, file };
