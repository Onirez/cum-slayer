'use strict';

// Archive d'import : fichiers et dossiers seulement, pas de chemin absolu ni "..". Auth : 10 échecs par minute et par client.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkArchive, authorize } = require('../src/act_http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'act-import-'));
const src = path.join(dir, 'src');
fs.mkdirSync(src);
fs.writeFileSync(path.join(src, 'a.json'), '{}');
fs.mkdirSync(path.join(src, 'sous'));
fs.writeFileSync(path.join(src, 'sous', 'b.json'), '[]');

function tar(name, args) {
  const out = path.join(dir, name);
  const r = spawnSync('tar', ['--force-local', '-czf', out, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return out;
}

checkArchive(tar('ok.tgz', ['-C', src, '.']));

let linked = true;
try { fs.symlinkSync(path.join(src, 'a.json'), path.join(src, 'lien.json')); } catch { linked = false; } // droits symlink absents sur certains Windows
if (linked) assert.throws(() => checkArchive(tar('lien.tgz', ['-C', src, '.'])), { code: 'BAD_ARCHIVE' });
fs.rmSync(path.join(src, 'lien.json'), { force: true });

assert.throws(() => checkArchive(tar('abs.tgz', ['-P', '-C', src, '--transform', 's,^,/tmp/,', 'a.json'])), { code: 'BAD_ARCHIVE' });
assert.throws(() => checkArchive(tar('dotdot.tgz', ['-C', src, '--transform', 's,^,../,', 'a.json'])), { code: 'BAD_ARCHIVE' });
fs.writeFileSync(path.join(dir, 'pas-un-tar.tgz'), 'xxxxxxxxxxxxxxxxxxxx');
assert.throws(() => checkArchive(path.join(dir, 'pas-un-tar.tgz')), { code: 'BAD_ARCHIVE' });
fs.rmSync(dir, { recursive: true, force: true });

// Limite d'échecs d'auth
process.env.ACT_SHARED_SECRET = 'secret-de-test-pour-la-limite-0123456789';
const call = (ip, token) => authorize({ headers: { 'fly-client-ip': ip, authorization: `Bearer ${token}` }, socket: {} });
const realNow = Date.now;
let now = realNow();
Date.now = () => now;
try {
  assert.equal(call('1.1.1.1', process.env.ACT_SHARED_SECRET), true);
  for (let i = 0; i < 10; i++) assert.equal(call('2.2.2.2', 'mauvais'), false);
  assert.equal(call('2.2.2.2', process.env.ACT_SHARED_SECRET), false, 'client bloqué même avec le bon secret');
  assert.equal(call('3.3.3.3', process.env.ACT_SHARED_SECRET), true, 'les autres clients ne sont pas touchés');
  now += 61_000;
  assert.equal(call('2.2.2.2', process.env.ACT_SHARED_SECRET), true, 'débloqué après la fenêtre');
} finally {
  Date.now = realNow;
}

console.log('ok act import + limite auth');
