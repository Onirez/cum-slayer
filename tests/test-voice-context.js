'use strict';
// Contexte vocal pour « déplace-moi dans le vocal en dessous » : ordre d'affichage, voisins, cas limites.
const assert = require('assert');
const { voiceContextFor, orderedVoiceChannels } = require('../src/voice_context');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`PASS ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}: ${err.message}`); }
}

// Serveur factice : un vocal hors catégorie, deux catégories (positions 5 et 2) avec des vocaux, une scène, un salon texte.
const channels = [
  { id: 'catB', name: 'Jeux', type: 4, rawPosition: 5 },
  { id: 'catA', name: 'Général', type: 4, rawPosition: 2 },
  { id: 'txt', name: 'blabla', type: 0, parentId: 'catA', rawPosition: 0 },
  { id: 'a2', name: 'Vocal 2', type: 2, parentId: 'catA', rawPosition: 4 },
  { id: 'a1', name: 'Vocal 1', type: 2, parentId: 'catA', rawPosition: 3 },
  { id: 'b1', name: 'Jeu 1', type: 2, parentId: 'catB', rawPosition: 6 },
  { id: 'st', name: 'Scène', type: 13, parentId: 'catB', rawPosition: 7 },
  { id: 'top', name: 'Accueil', type: 2, rawPosition: 1 },
];

check('voice channels follow the sidebar order, not the raw position', () => {
  assert.deepStrictEqual(orderedVoiceChannels(channels).map((c) => c.id), ['top', 'a1', 'a2', 'b1', 'st']);
});

check('gives the channel below and above the author', () => {
  const ctx = voiceContextFor({ channels, voiceStates: [{ id: 'u1', channelId: 'a1' }], userId: 'u1' });
  assert.strictEqual(ctx.in_voice, true);
  assert.deepStrictEqual(ctx.channel, { id: 'a1', name: 'Vocal 1' });
  assert.deepStrictEqual(ctx.below, { id: 'a2', name: 'Vocal 2' });
  assert.deepStrictEqual(ctx.above, { id: 'top', name: 'Accueil' });
});

check('below crosses into the next category', () => {
  const ctx = voiceContextFor({ channels, voiceStates: [{ id: 'u1', channelId: 'a2' }], userId: 'u1' });
  assert.strictEqual(ctx.below.id, 'b1');
});

check('no channel below the last one, none above the first', () => {
  assert.strictEqual(voiceContextFor({ channels, voiceStates: [{ id: 'u1', channelId: 'st' }], userId: 'u1' }).below, null);
  assert.strictEqual(voiceContextFor({ channels, voiceStates: [{ id: 'u1', channelId: 'top' }], userId: 'u1' }).above, null);
});

check('author not in voice: no position, still the order and the hint', () => {
  const ctx = voiceContextFor({ channels, voiceStates: [{ id: 'u2', channelId: 'a1' }, { id: 'u1', channelId: null }], userId: 'u1' });
  assert.strictEqual(ctx.in_voice, false);
  assert.ok(!('channel' in ctx) && ctx.order.length === 5 && /move_voice/.test(ctx.hint));
});

check('long names are cut and the order list is bounded', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `v${i}`, name: 'x'.repeat(60), type: 2, rawPosition: i }));
  const ctx = voiceContextFor({ channels: many, voiceStates: [], userId: 'u' });
  assert.strictEqual(ctx.order.length, 30);
  assert.ok(ctx.order[0].name.length <= 32);
});

check('missing inputs do not throw', () => {
  assert.strictEqual(voiceContextFor().in_voice, false);
  assert.strictEqual(voiceContextFor({ channels: [], voiceStates: [{ id: 'u', channelId: 'ghost' }], userId: 'u' }).channel, undefined);
});

if (failed) { console.log(`${failed} test(s) failed`); process.exit(1); }
console.log('All voice-context tests passed');
