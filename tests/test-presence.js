'use strict';

// Statut du jour : appliqué avec un faux client, minuteur de minuit armé puis coupé.
const assert = require('node:assert/strict');
const { createPresence } = require('../src/presence');

const logs = [];
const calls = [];
const client = { user: { setPresence(p) { calls.push(p); }, presence: { activities: [] } } };
const presence = createPresence({ client, log: (m) => logs.push(m) });

presence.apply('test');
assert.equal(calls.length, 1, 'un statut est posé');
assert.equal(calls[0].activities.length, 1);
assert.ok(typeof calls[0].status === 'string' && calls[0].status.length > 0);
assert.ok(logs.some((l) => l.startsWith('presence set reason=test')), logs.join('\n'));

presence.arm();
assert.ok(logs.some((l) => l.startsWith('presence armed')), 'minuit armé');
presence.stop();
presence.stop();

createPresence({ client: { user: null }, log: (m) => logs.push(m) }).apply('sans-user');
assert.equal(calls.length, 1, 'rien sans client.user');

console.log('ok presence');
