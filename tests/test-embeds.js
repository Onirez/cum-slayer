'use strict';
// Offline tests: embeds are visible in the routine payload (text, images, annotation).
const assert = require('assert');
const { Embed } = require('discord.js');
const images = require('../src/images');
const mediaPrefetch = require('../src/media_prefetch');
const webhookPayload = require('../src/webhook_payload');

let pass = 0;
const ok = (c, m) => { assert.ok(c, `FAIL ${m}`); pass++; console.log(`PASS ${m}`); };

// Real shape of Max's bot messages (anonymized ids): rich, title + description + footer.
const MAX_EMBED = {
  type: 'rich',
  title: 'Approbation requise',
  description: 'Supprimer le salon <#111>.\nRaison : demande de test\n\n- 👤 Demande de <@222>\n- ⏳ Expire <t:1796380935:R>',
  footer: { text: 'Demande expirée' },
  content_scan_version: 0,
};

// --- collectEmbeds (API shape) ---
const maxMsg = { content: '', embeds: [MAX_EMBED], attachments: [] };
const list = images.collectEmbeds(maxMsg);
ok(list.length === 1 && list[0].type === 'rich', 'API embed → compact entry');
ok(list[0].title === 'Approbation requise' && list[0].description.includes('Supprimer le salon'), 'title and description kept');
ok(list[0].footer.text === 'Demande expirée' && !('content_scan_version' in list[0]), 'footer kept, unknown keys dropped');
ok(!('image' in list[0]) && !('fields' in list[0]), 'absent parts are omitted');

// --- discord.js Embed class ---
const djs = new Embed({
  type: 'rich', title: 'T', description: 'D', url: 'https://example.com/x',
  author: { name: 'Auteur' }, footer: { text: 'Pied' }, timestamp: '2026-12-04T10:41:15.831Z', color: 0x5865f2,
  fields: [{ name: 'a', value: 'b', inline: true }, { name: 'c', value: 'd' }],
  image: { url: 'https://cdn.discordapp.com/e/i.png', proxy_url: 'https://media.discordapp.net/e/i.png', width: 10, height: 20 },
  thumbnail: { url: 'https://cdn.discordapp.com/e/t.png', proxy_url: 'https://media.discordapp.net/e/t.png' },
});
const [d] = images.collectEmbeds({ embeds: [djs] });
ok(d.title === 'T' && d.author.name === 'Auteur' && d.url === 'https://example.com/x', 'discord.js Embed: title, author, url');
ok(d.fields.length === 2 && d.fields[0].inline === true && d.fields[1].inline === false, 'fields keep name/value/inline');
ok(d.timestamp === '2026-12-04T10:41:15.831Z' && d.color === 0x5865f2, 'timestamp and color');
ok(d.image.url.endsWith('i.png') && d.image.proxy_url.includes('media.discordapp.net') && d.thumbnail.url.endsWith('t.png'), 'image and thumbnail urls + proxy_url');

// --- sanitize + truncation + caps ---
const [s] = images.collectEmbeds({ embeds: [{ type: 'rich', title: '@everyone ici', description: 'x'.repeat(5000) + ' @here', fields: Array.from({ length: 20 }, (_, i) => ({ name: `n${i}`, value: 'v'.repeat(900) })) }] });
ok(!/@everyone|@here/.test(JSON.stringify(s)) && s.title.startsWith('@{everyone}'), '@everyone/@here neutralized');
ok(s.description.length <= 1200, 'description truncated');
ok(s.fields.length === 8 && s.fields[0].value.length <= 300, 'fields capped and truncated');
ok(images.collectEmbeds({ embeds: Array.from({ length: 9 }, () => MAX_EMBED) }).length === images.EMBED_MAX_COUNT, 'embed count capped');
ok(images.collectEmbeds({ embeds: [{ type: 'link' }, null] }).length === 0, 'empty embeds ignored');
const [link] = images.collectEmbeds({ embeds: [{ type: 'article', title: 'Titre', description: 'y'.repeat(2000), url: 'https://example.com/a' }] });
ok(link.description.length <= 400, 'link-preview descriptions are shorter');

// --- annotateEmptyContent ---
const ann = images.annotateEmptyContent('', maxMsg);
ok(ann.startsWith('[embed: Approbation requise — Supprimer le salon') && !ann.includes('\n'), 'empty content → readable one-line embed label');
ok(ann.endsWith('— Demande expirée]'), 'footer (state) is part of the label');
ok(images.annotateEmptyContent('', { embeds: [{ type: 'rich' }] }) === '[embed]', '[embed] stays the last resort');
ok(images.annotateEmptyContent('salut', maxMsg) === 'salut', 'real content is untouched');
ok(images.annotateEmptyContent('', { embeds: [{ type: 'rich', fields: [{ name: 'Score', value: '12' }] }] }).includes('Score: 12'), 'fields-only embed is labelled');
ok(images.annotateEmptyContent('', { embeds: [djs] }).includes('[image: i.png]') , 'embed text + embed image both annotated');

// --- withMedia: embeds on target / referenced / recent shape, images for rich embeds even for bots ---
const botRich = { content: '', embeds: [djs], attachments: [{ url: 'https://cdn.discordapp.com/a/photo.png', name: 'photo.png', contentType: 'image/png', size: 5 }] };
const botTarget = images.withMedia({}, botRich, false);
ok(botTarget.embeds.length === 1 && botTarget.embeds[0].image, 'bot target: embeds present');
ok(botTarget.images && botTarget.images.length === 2 && botTarget.images.every((i) => /\/e\/(i|t)\.png/.test(i.url)), 'bot target: rich embed image + thumbnail forwarded, plain attachment photo is not');
ok(botTarget.files.length === 1, 'bot target: files still listed');
const botPhoto = images.withMedia({}, { embeds: [], attachments: botRich.attachments }, false);
ok(!botPhoto.images && !botPhoto.embeds, 'bot posting a plain photo: not auto-forwarded as images');
const linkPreview = { embeds: [{ type: 'image', url: 'https://example.com/p.png', thumbnail: { url: 'https://example.com/p.png' } }] };
ok(!images.withMedia({}, linkPreview, false).images, 'link-preview picture not forwarded when not aimed at the bot');
ok(images.withMedia({}, linkPreview, true).images.length === 1, 'link-preview picture forwarded when aimed at the bot');
const textOnly = images.withMedia({ content: 'x' }, maxMsg, false);
ok(textOnly.embeds[0].title === 'Approbation requise' && !textOnly.images, 'text embed: no images');
const withText = images.withMedia({ content: 'x' }, { embeds: [] }, true);
ok(!('embeds' in withText), 'no embed → no embeds key');

// --- simple flag ---
ok(mediaPrefetch.isSimple({ content: 'x', embeds: images.collectEmbeds(maxMsg) }) === true, 'text-only embed stays simple');
ok(mediaPrefetch.isSimple({ content: 'x', embeds: images.collectEmbeds({ embeds: [djs] }) }) === false, 'embed with image is not simple');
ok(mediaPrefetch.isSimple({ content: 'x', referenced: { embeds: [{ type: 'rich', thumbnail: { url: 'https://a/b.png' } }] } }) === false, 'referenced embed with image is not simple');
const flagged = mediaPrefetch.applyPayloadFlags(images.withMedia({ content: '' }, botRich, false), new mediaPrefetch.PrefetchQueue());
ok(flagged.simple === false && flagged.media_prefetch === true, 'embed image message is queued for prefetch');

// --- payload size: embeds shrink under the cap ---
const big = { content: 'x', recent: Array.from({ length: 10 }, (_, i) => ({ message_id: String(i), content: 'c', embeds: images.collectEmbeds({ embeds: Array.from({ length: 4 }, () => ({ type: 'rich', title: 't', description: 'd'.repeat(1200), fields: Array.from({ length: 8 }, () => ({ name: 'n', value: 'v'.repeat(300) })) })) }) })) };
const before = JSON.stringify(big).length;
webhookPayload.shrinkPayload(big, 30_000);
ok(before > 30_000 && JSON.stringify(big).length <= 30_000, 'shrinkPayload brings an embed-heavy payload under the cap');
ok(big.recent[big.recent.length - 1].embeds && big.recent[big.recent.length - 1].embeds.length > 0, 'newest recent entries keep their embeds');
ok(/embeds=1\+0/.test(webhookPayload.summarizePayload({ embeds: [{}] })), 'payload log shows embed counts');
ok(/ build_ms=30 fetch_ms=20 sync_ms=10 bridge_lag_ms=5$/.test(webhookPayload.summarizePayload({}, { startedAt: 1000, fetchedAt: 1020, now: 1030, lagMs: 5 })), 'payload log splits build_ms into fetch_ms and sync_ms');
ok(!/fetch_ms|sync_ms/.test(webhookPayload.summarizePayload({}, { startedAt: 1000, now: 1030 })), 'payload log has no split without fetchedAt');
ok(/ build_ms=0 fetch_ms=0 sync_ms=0$/.test(webhookPayload.summarizePayload({}, { startedAt: 1000, fetchedAt: 990, now: 990 })), 'payload log split never goes negative');

console.log(`\n${pass} passed`);
