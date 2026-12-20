'use strict';
// Quota d'images de l'agent : plafond global par jour, plafond par personne (créateur exempté), changement de jour.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createImageQuota } = require('../src/openrouter_agent');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'img-quota-'));
const file = path.join(dir, 'images.json');
const CREATOR = '100000000000000001';
const A = '100000000000000002';
const B = '100000000000000003';
let now = Date.parse('2026-12-20T12:00:00+01:00');
const q = createImageQuota({ file, perDay: 6, perUser: 2, exemptIds: [CREATOR], now: () => now });

assert.strictEqual(q.take(A), true);
assert.strictEqual(q.take(A), true);
assert.strictEqual(q.take(A), 'user', 'A atteint sa limite par personne');
assert.strictEqual(q.take(B), true, 'B n\'est pas bloqué par A');
assert.strictEqual(q.take(CREATOR), true);
assert.strictEqual(q.take(CREATOR), true);
assert.strictEqual(q.take(CREATOR), true, 'le créateur n\'a pas de limite par personne');
assert.strictEqual(q.take(B), 'global', '6 images consommées : le plafond du jour bloque tout le monde');
assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).used, 6, 'un refus ne consomme rien');

now += 24 * 3600_000;
assert.strictEqual(q.take(A), true, 'le lendemain, les compteurs repartent à zéro');

// Sans id ni limite par personne : comportement d'avant (global seulement).
const f2 = path.join(dir, 'old.json');
const old = createImageQuota({ file: f2, perDay: 1, now: () => now });
assert.strictEqual(old.take(), true);
assert.strictEqual(old.take(), 'global');
// 0 = illimité
assert.strictEqual(createImageQuota({ file: path.join(dir, 'n.json'), perDay: 0, perUser: 0 }).take(A), true);
console.log('test-image-quota ok');
