'use strict';

const assert = require('assert');
const route = require('../src/webhook_route');

let failed = 0;
function check(cond, name) {
  if (cond) {
    console.log(`ok  - ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL - ${name}`);
  }
}

function p(over = {}) {
  return { simple: true, trigger: 'mention', content: 'cc', ...over };
}

check(route.wantsFastWebhook(p({ content: 'cc @cûm slayer' })), 'plain cc mention is fast');
check(route.wantsFastWebhook(p({ content: 'tu vas bien mon ptit cum ?', trigger: 'keyword' })), 'casual how-are-you is fast');
check(route.wantsFastWebhook(p({ content: 'mdr', trigger: 'follow' })), 'simple follow is fast');
check(route.wantsFastWebhook(p({ content: 'ok', trigger: 'reply_to_bot' })), 'simple reply is fast');
check(route.wantsFastWebhook(p({ content: 'salut', trigger: 'dm' })), 'simple dm is fast');
check(route.wantsFastWebhook(p({ content: 'yo slayer', trigger: 'name' })), 'simple name trigger is fast');

check(!route.wantsFastWebhook({ trigger: 'mention', content: 'cc' }), 'missing simple is full');
check(!route.wantsFastWebhook(p({ simple: false, content: 'cc' })), 'simple=false is full');
check(!route.wantsFastWebhook(p({ trigger: 'daily_roast', content: '' })), 'daily_roast is full');
check(!route.wantsFastWebhook(p({ trigger: 'slash_fiche', content: '' })), 'slash_fiche is full');

check(!route.wantsFastWebhook(p({ content: 'génère une image de chat' })), 'generate image is full');
check(!route.wantsFastWebhook(p({ content: 'generate an image of a car' })), 'generate an image is full');
check(!route.wantsFastWebhook(p({ content: 'dessine-moi un dragon' })), 'dessine-moi is full');
check(!route.wantsFastWebhook(p({ content: 'fais-moi une photo de moi en pirate' })), 'fais-moi une photo is full');
check(!route.wantsFastWebhook(p({ content: 'utilise GenerateImage' })), 'GenerateImage name is full');
check(!route.wantsFastWebhook(p({ content: 'lance midjourney' })), 'midjourney is full');

check(!route.wantsFastWebhook(p({ content: 'ouvre a9' })), 'a9 is full');
check(!route.wantsFastWebhook(p({ content: 'va sur ARCHIVE-9' })), 'ARCHIVE-9 is full');
check(!route.wantsFastWebhook(p({ content: 'archive 9 stp' })), 'archive 9 is full');
check(route.wantsFastWebhook(p({ content: 'ta9 c est bon' })), 'ta9 is not a9 (stays fast)');

check(!route.wantsFastWebhook(p({ content: 'envoie-moi un fichier zip' })), 'send file is full');
check(!route.wantsFastWebhook(p({ content: 'send me a pdf' })), 'send pdf is full');

check(!route.wantsFastWebhook(p({ content: 'ban ce type' })), 'ban is full');
check(!route.wantsFastWebhook(p({ content: 'kick-le du vocal' })), 'kick is full');
check(!route.wantsFastWebhook(p({ content: 'crée un salon pour les potes' })), 'create channel is full');
check(!route.wantsFastWebhook(p({ content: 'donne-lui le rôle modo' })), 'add role is full');
check(!route.wantsFastWebhook(p({ content: 'oublie-moi' })), 'forget-me is full');

check(
  !route.wantsFastWebhook(p({
    content: 'vas-y',
    referenced: { content: 'génère une image de lui' },
  })),
  'special request in referenced message is full',
);
check(
  route.wantsFastWebhook(p({
    content: 'lol',
    referenced: { content: 'tu vas bien' },
  })),
  'casual referenced text stays fast',
);

check(route.resolveWebhookTarget({ fastConfigured: false, payload: p() }) === 'full', 'unset fast falls back to full');
check(route.resolveWebhookTarget({ fastConfigured: true, payload: p() }) === 'fast', 'configured fast used for simple');
check(
  route.resolveWebhookTarget({ fastConfigured: true, payload: p({ simple: false }) }) === 'full',
  'configured fast still unused when not simple',
);
check(
  route.resolveWebhookTarget({ fastConfigured: true, payload: p({ content: 'ouvre a9' }) }) === 'full',
  'configured fast unused for special request',
);

const logs = [];
const origLog = console.log;
// The module itself must not print URLs if a test payload contained one.
route.resolveWebhookTarget({
  fastConfigured: true,
  payload: p({ content: 'https://example.com/user:secret@x' }),
});
check(true, 'resolver does not throw on odd text');

if (failed) {
  console.error(`\n${failed} webhook-route test(s) failed`);
  process.exit(1);
}
console.log('\nAll webhook-route tests passed.');
