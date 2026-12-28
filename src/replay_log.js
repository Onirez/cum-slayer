'use strict';
// Parties gardées pour /replay (demandé par le créateur le 28 déc. 2026) : une ligne JSON par partie finie, numérotée. Au-delà de
// MAX_BYTES, le fichier passe en « .1 » et remplace le précédent : les plus vieilles parties s'oublient.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const MAX_BYTES = 4 * 1024 * 1024;
const file = () => path.join(path.dirname(process.env.ECONOMY_FILE || path.join(config.DATA_DIR, 'economy.json')), 'replays.jsonl');

function lines(name) {
  try { return fs.readFileSync(name, 'utf8').split('\n').filter(Boolean); } catch { return []; }
}
const parse = (line) => { try { return JSON.parse(line); } catch { return null; } }; // ligne coupée par un arrêt
function lastNumber(f) {
  for (const name of [f, `${f}.1`]) {
    const all = lines(name);
    for (let i = all.length - 1; i >= 0; i--) { const row = parse(all[i]); if (row) return row.n; }
  }
  return 0;
}

let cache = { file: null, n: 0 };
// Renvoie le numéro de la partie, ou null si elle n'a pas pu être écrite (un disque plein ne casse pas le jeu).
function add(record) {
  const f = file();
  if (cache.file !== f || !fs.existsSync(f)) cache = { file: f, n: lastNumber(f) };
  const n = cache.n + 1;
  try {
    if (fs.existsSync(f) && fs.statSync(f).size >= MAX_BYTES) fs.renameSync(f, `${f}.1`);
    fs.appendFileSync(f, `${JSON.stringify({ n, t: Date.now(), ...record })}\n`);
  } catch (err) { console.error(`replay log: ${err.code || err.message}`); return null; }
  cache.n = n;
  return n;
}
function get(n) {
  const f = file();
  const head = `{"n":${n},`;
  for (const name of [f, `${f}.1`]) {
    const line = lines(name).find((l) => l.startsWith(head));
    if (line) return parse(line);
  }
  return null;
}

module.exports = { MAX_BYTES, file, add, get };
