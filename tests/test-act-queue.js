'use strict';

// File d'outils : même salon dans l'ordre, salons différents en parallèle (4 max), un échec ne bloque pas la suite.
// JSON corrompu : mis de côté au lieu d'être écrasé.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { enqueue } = require('../src/act_http');
const dataIo = require('../src/data_io');

(async () => {
  const log = [];
  let running = 0;
  let peak = 0;
  const job = (name, ms, fail) => async () => {
    running++; peak = Math.max(peak, running);
    log.push(`start ${name}`);
    await sleep(ms);
    running--;
    log.push(`end ${name}`);
    if (fail) throw new Error('boom');
    return name;
  };

  // même salon : dans l'ordre, même si le premier échoue
  const a1 = enqueue(job('a1', 30, true), 'A');
  const a2 = enqueue(job('a2', 5), 'A');
  await assert.rejects(a1, /boom/);
  assert.equal(await a2, 'a2');
  assert.ok(log.indexOf('end a1') < log.indexOf('start a2'), 'a2 attend a1');

  // salons différents : en parallèle, plafond de 4
  log.length = 0; peak = 0;
  const all = await Promise.all(['b', 'c', 'd', 'e', 'f', 'g'].map((l) => enqueue(job(l, 40), l)));
  assert.deepEqual(all, ['b', 'c', 'd', 'e', 'f', 'g']);
  assert.equal(peak, 4, 'au plus 4 outils en même temps');

  // file commune : en série
  log.length = 0; peak = 0;
  await Promise.all([enqueue(job('g1', 20)), enqueue(job('g2', 20)), enqueue(job('g3', 20))]);
  assert.equal(peak, 1, 'sans salon : un seul à la fois');

  // JSON corrompu mis de côté
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'act-queue-'));
  const f = path.join(dir, 'x.json');
  fs.writeFileSync(f, '{"a": 1');
  const quiet = console.error; console.error = () => {};
  const v = dataIo.readJson(f, { vide: true });
  console.error = quiet;
  assert.deepEqual(v, { vide: true });
  assert.ok(!fs.existsSync(f), 'le fichier corrompu est déplacé');
  const aside = fs.readdirSync(dir).filter((n) => n.startsWith('x.json.corrompu-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), '{"a": 1');
  assert.deepEqual(dataIo.readJson(path.join(dir, 'absent.json'), 7), 7);
  fs.writeFileSync(f, '{"ok":true}');
  assert.deepEqual(dataIo.readJson(f, null), { ok: true });
  fs.rmSync(dir, { recursive: true, force: true });

  console.log('ok act queue + readJson corrompu');
})().catch((e) => { console.error(e); process.exit(1); });
