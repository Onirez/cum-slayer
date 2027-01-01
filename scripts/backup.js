'use strict';
// Copie des données du bot sur ce PC (demandée par le créateur le 1er janv. 2027), en plus des instantanés Fly gardés 5 jours.
// Usage : node backup.js [dossier]   Autonome : peut être copié hors du dépôt. Les 8 dernières copies sont gardées.
// L'archive contient des données de membres : jamais dans le dépôt.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = process.env.FLY_APP || 'cum-slayer-bridge';
const DIR = path.resolve(process.argv[2] || path.join(os.homedir(), 'cum-slayer-sauvegardes'));
const KEEP = 8;

function findFly() {
  if (process.env.FLYCTL_BIN) return process.env.FLYCTL_BIN;
  const winget = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  const dir = fs.existsSync(winget) && fs.readdirSync(winget).find((d) => d.startsWith('Fly-io.flyctl'));
  return dir ? path.join(winget, dir, 'flyctl.exe') : 'flyctl';
}
const fly = (args) => execFileSync(findFly(), [...args, '-a', APP], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 10 * 60_000 });

fs.mkdirSync(DIR, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const out = path.join(DIR, `donnees-${stamp}.tgz`);
const remote = `/tmp/backup-${stamp}.tgz`;
// Sans le fichier d'échange, les voix en cache ni rien qui ressemble à une session. tar renvoie 1 si un fichier bouge pendant la lecture.
const pack = `tar czf ${remote} -C /app/data --exclude=./.swapfile --exclude=./tts-cache --exclude=./lost+found --exclude="*session*" --exclude="*secret*" . ; test $? -le 1`;
try {
  fly(['ssh', 'console', '-C', `sh -c '${pack}'`]);
  fly(['ssh', 'sftp', 'get', remote, out]);
} finally {
  try { fly(['ssh', 'console', '-C', `rm -f ${remote}`]); } catch { /* machine injoignable : /tmp se vide au redémarrage */ }
}
const size = fs.statSync(out).size;
if (size < 100_000) throw new Error(`archive trop petite (${size} octets)`);
const old = fs.readdirSync(DIR).filter((f) => /^donnees-.*\.tgz$/.test(f)).sort().slice(0, -KEEP);
for (const f of old) fs.unlinkSync(path.join(DIR, f));
console.log(`Sauvegarde : ${out} (${(size / 1e6).toFixed(1)} Mo)`);
