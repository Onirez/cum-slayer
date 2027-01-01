'use strict';
// Mise en ligne en une commande, Windows compris : attend qu'aucune mise ne soit en jeu, déploie, puis vérifie le redémarrage.
// Usage : node scripts/deploy.js [--check | --force]   (--check : dit ce qui est en jeu, sans rien déployer ;
// --force : sans attendre la fin des parties, leurs mises sont rendues)
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const APP = process.env.FLY_APP || 'cum-slayer-bridge';
const ROOT = path.resolve(__dirname, '..');
const WAIT_MS = 15 * 60_000;

function findFly() {
  if (process.env.FLYCTL_BIN) return process.env.FLYCTL_BIN;
  const winget = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  const dir = fs.existsSync(winget) && fs.readdirSync(winget).find((d) => d.startsWith('Fly-io.flyctl'));
  return dir ? path.join(winget, dir, 'flyctl.exe') : 'flyctl';
}
const FLY = findFly();
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Petit script Node exécuté sur la machine.
function remote(code) {
  const b64 = Buffer.from(code).toString('base64');
  return execFileSync(FLY, ['ssh', 'console', '-a', APP, '-C', `sh -c 'cd /app && echo ${b64} | base64 -d | node -'`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120_000 }).trim();
}
const json = (out) => JSON.parse(out.split('\n').pop());

const busy = () => json(remote(`const d=require('/app/data/economy.json');
console.log(JSON.stringify({pending:Object.values(d.pending||{}).map(p=>p.game||'?'),queue:Object.keys(d.queue||{}).length}));`));

if (process.argv.includes('--check')) {
  console.log(busy());
  process.exit(0);
}
if (!process.argv.includes('--force')) {
  const end = Date.now() + WAIT_MS;
  for (let s = busy(); s.pending.length || s.queue; s = busy()) {
    if (Date.now() > end) { console.error('Des parties sont toujours en cours : rien n\'a été déployé. Réessaie, ou --force.'); process.exit(1); }
    console.log(`En attente : ${s.pending.length} mise(s) en jeu (${s.pending.join(', ') || '-'}), ${s.queue} versement(s) en file.`);
    sleep(20_000);
  }
}

const releases = JSON.parse(execFileSync(FLY, ['releases', '-a', APP, '--json'], { encoding: 'utf8' }));
const version = `v${Math.max(...releases.map((r) => Number(r.Version || r.version || 0))) + 1}`;
console.log(`Aucune mise en jeu. Mise en ligne de ${version}…`);
const deploy = spawnSync(FLY, ['deploy', ROOT, '--config', path.join(ROOT, 'deploy', 'fly', 'fly.toml'), '--dockerfile', path.join(ROOT, 'deploy', 'fly', 'Dockerfile'),
  '--ha=false', '--yes', '--remote-only', '--depot=false', '--env', `SITE_BOT_VERSION=${version}`, '-a', APP], { stdio: 'inherit' });
if (deploy.status !== 0) process.exit(deploy.status || 1);

sleep(30_000);
const after = json(remote(`const L=require('fs').readFileSync('/app/data/logs/current.log','utf8').split('\\n');
const i=L.map(l=>l.includes('ready logged in')).lastIndexOf(true);
const bad=i<0?[]:L.slice(i).filter(l=>/uncaught|unhandled|sweep error|boot failed/i.test(l));
console.log(JSON.stringify({ready:i<0?null:L[i].slice(0,19),bad:bad.slice(0,5)}));`));
if (!after.ready || after.bad.length) { console.error('Redémarrage à vérifier :', after); process.exit(1); }
console.log(`${version} en ligne, prêt depuis ${after.ready}, sans erreur.`);
