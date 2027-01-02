'use strict';
// Lance toute la chaîne `test:chain` de package.json sans s'arrêter au premier échec, puis résume.
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const chain = require('../package.json').scripts['test:chain'].split(' && ');
const failed = [];
for (const cmd of chain) {
  const started = Date.now();
  // Jamais la vraie caisse des ROY, même si sa clé est dans l'environnement.
  const r = spawnSync(cmd, { cwd: root, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ROY_API_KEY: '', ARENA_ROY_API_KEY: '' } });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (r.status === 0) {
    console.log(`ok    ${cmd} (${secs} s)`);
    continue;
  }
  failed.push(cmd);
  console.log(`FAIL  ${cmd} (${secs} s, code ${r.status})`);
  const lines = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n');
  const show = (list) => console.log(list.map((l) => `      ${l}`).join('\n'));
  // Les points en échec d'abord : ils peuvent être bien avant les dernières lignes.
  const missed = lines.slice(0, -40).filter((l) => /^FAIL\b/.test(l));
  if (missed.length) show([...missed, '[…]']);
  show(lines.slice(-40));
}
console.log(`\n${chain.length - failed.length}/${chain.length} suites ok`);
if (failed.length) {
  console.log(`Échecs :\n${failed.map((c) => `  - ${c}`).join('\n')}`);
  process.exit(1);
}
