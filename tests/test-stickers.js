'use strict';
// Stickers / custom emojis: raw shapes observed from Glitch in #agent-1 (Dec 2026).
const assert = require('assert');
const images = require('../src/images');
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; } catch (e) { fail++; console.error('FAIL', name, e.message); } }

const rip = { content: '<:glitch_poing:1583992478305095751>', attachments: [], embeds: [],
  sticker_items: [{ id: '1584195735631569066', name: 'TOMBSTONE', format_type: 1 }] };
const doigt = { content: '<a:glitch_jitter:1584018603219619900> Arrête', embeds: [],
  sticker_items: [{ id: '1584194999170629663', name: 'DOIGT', format_type: 1 }] };

t('emoji + sticker is never blank', () => {
  assert.strictEqual(images.annotateEmptyContent(rip.content, rip), ':glitch_poing: [sticker: TOMBSTONE]');
});
t('animated emoji + text + sticker', () => {
  assert.strictEqual(images.annotateEmptyContent(doigt.content, doigt), ':glitch_jitter: Arrête [sticker: DOIGT]');
});
t('sticker only', () => {
  const m = { content: '', sticker_items: [{ id: '1', name: 'RIP', format_type: 4 }] };
  assert.ok(images.annotateEmptyContent('', m).includes('sticker: RIP'));
});
t('discord.js Collection stickers', () => {
  const m = { content: 'yo', stickers: new Map([['9', { id: '9', name: 'X', format: 2 }]]) };
  assert.strictEqual(images.annotateEmptyContent('yo', m), 'yo [sticker: X]');
});
t('sticker URL exposed in images', () => {
  const list = images.collectImages(rip);
  assert.ok(list.some((i) => i.url === 'https://media.discordapp.net/stickers/1584195735631569066.png'));
  const gif = images.collectImages({ sticker_items: [{ id: '5', name: 'g', format_type: 4 }] });
  assert.ok(gif[0].url.endsWith('/5.gif'));
});
t('lottie sticker has no URL', () => {
  assert.strictEqual(images.stickerUrl({ id: '7', format_type: 3 }), null);
});
t('plain text unchanged', () => {
  assert.strictEqual(images.annotateEmptyContent('salut', { content: 'salut' }), 'salut');
});
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
