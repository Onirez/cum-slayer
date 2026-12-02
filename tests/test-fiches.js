'use strict';
// Offline tests for src/fiches.js (read-only fiche store) and the /fiche stored reply.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiches-'));
const fiches = require('../src/fiches');
const slash = require('../src/slash');

const ID = '100000000000000001';
const write = (id, doc) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(doc));

const full = {
  nom: 'Exemple',
  perso: 'Bavard et têtu.',
  interets: ['Valorant', 'Cuisine (salon privé)', 'Appelle le 06 12 34 56 78'],
  blagues: ['« Encore un tour »', 'Un secret [privé]'],
  relations: ['Taquine Léa', 'Serveur 192.168.0.12'],
  bot: 'Roast du jour le 3 déc.',
  anecdotes: [
    { date: '~3 mars', texte: 'Poste une photo de son chat.' },
    { date: '~4 mars', texte: 'Un message du salon réservé (salon privé)' },
    { date: '~5 mars', texte: 'Autre message réservé', prive: true },
    { date: '~6 mars', texte: 'Écrit à jean@example.org' },
  ],
  roast: 'Il dit « encore un tour » à 3 h du matin.',
};
write(ID, full);

const got = fiches.get(ID, { dir });
assert.deepStrictEqual(got.interets, ['Valorant'], 'private and sensitive interests are dropped');
assert.deepStrictEqual(got.blagues, ['« Encore un tour »']);
assert.deepStrictEqual(got.relations, ['Taquine Léa']);
assert.deepStrictEqual(got.anecdotes.map((a) => a.texte), ['Poste une photo de son chat.'], 'only public anecdotes remain');
assert.ok(got.perso && got.roast && got.bot);

// Robustness: missing, malformed, bad id, fully private.
assert.strictEqual(fiches.get('100000000000000002', { dir }), null);
assert.strictEqual(fiches.get('../etc/passwd', { dir }), null);
fs.writeFileSync(path.join(dir, '100000000000000003.json'), '{broken');
assert.strictEqual(fiches.get('100000000000000003', { dir }), null);
write('100000000000000004', { perso: 'Texte (salon privé)', anecdotes: [{ texte: 'x (salon privé)' }] });
assert.strictEqual(fiches.get('100000000000000004', { dir }), null, 'a fiche with nothing public is hidden');

// Embed within Discord limits, with clean truncation.
const long = 'mot '.repeat(400).trim();
const big = {
  perso: long,
  interets: Array.from({ length: 30 }, (_, i) => `Intérêt numéro ${i} ${long}`),
  blagues: Array.from({ length: 30 }, () => long),
  relations: Array.from({ length: 30 }, () => long),
  bot: long,
  anecdotes: Array.from({ length: 30 }, (_, i) => ({ date: `~${i} mars`, texte: long })),
  roast: long,
};
write('100000000000000005', big);
const e = fiches.embed(fiches.get('100000000000000005', { dir }), 'N'.repeat(400), { portrait: long });
assert.ok(e.title.length <= 256 && e.title.endsWith('…'));
assert.ok(!e.description || e.description.length <= 4096);
assert.ok(e.fields.length <= 25);
let total = e.title.length + (e.description || '').length + e.footer.text.length + (e.author && e.author.name ? e.author.name.length : 0);
for (const f of e.fields) {
  assert.ok(f.name.length <= 256 && f.value.length <= 1024, `field ${f.name} within limits`);
  assert.ok(f.value.length > 0);
  total += f.name.length + f.value.length;
}
assert.ok(total <= 6000, `embed total ${total} <= 6000`);
assert.ok(e.fields.some((f) => f.name === 'Angle de roast'), 'roast field is kept when possible');
assert.strictEqual(fiches.truncate('un deux trois quatre cinq six', 15), 'un deux trois…');
assert.strictEqual(fiches.truncate('court', 15), 'court');
assert.strictEqual(fiches.embed(null, 'x'), null);

// Polished embed: author, thumbnail, role color, inline stats, site footer, button.
const avatar = 'https://cdn.discordapp.com/embed/avatars/0.png';
const polished = fiches.compose(got, 'Exemple', {
  portrait: 'Portrait rôti de test.',
  avatarUrl: avatar,
  color: 0x3498db,
  stats: { logged: 42, rank: 3, first: '1 nov. 2026', last: '2 déc. 2026', top_channels: ['#tech', '#blabla'] },
  memberId: ID,
  updatedAt: '2026-12-02T12:00:00.000Z',
});
assert.strictEqual(polished.embed.author.name, 'Exemple');
assert.strictEqual(polished.embed.author.icon_url, avatar);
assert.strictEqual(polished.embed.thumbnail.url, avatar);
assert.strictEqual(polished.embed.color, 0x3498db);
assert.strictEqual(polished.embed.description, 'Portrait rôti de test.');
assert.ok(polished.embed.fields.some((f) => f.name === 'Messages' && f.value === '42' && f.inline));
assert.ok(polished.embed.fields.some((f) => f.name === 'Personnalité / style' && f.value.includes('Bavard')));
assert.ok(polished.embed.url.includes(ID));
assert.ok(polished.embed.footer.text.includes(ID));
assert.ok(polished.embed.timestamp);
assert.ok(polished.components[0].components[0].style === 5 && polished.components[0].components[0].url.includes(ID));
assert.ok(!polished.overflow);

const overflowed = fiches.compose(got, 'Exemple', { portrait: 'mot '.repeat(2000), memberId: ID });
assert.ok(overflowed.embed, 'still returns an embed when the portrait is huge');
assert.ok((overflowed.overflow || overflowed.embed.description).length > 0);

// /fiche stored reply: personnalité in the description, no AI portrait, no mentions.
const reply = slash.storedFicheReply(ID, 'Exemple', { dir });
assert.deepStrictEqual(reply.allowedMentions.parse, []);
assert.strictEqual(reply.embeds[0].description, 'Bavard et têtu.');
assert.ok(!reply.embeds[0].fields.some((f) => f.name.startsWith('Personnalité')), 'personnalité is not repeated as a field');
const text = JSON.stringify(reply.embeds[0]);
assert.ok(text.includes('Valorant') && text.includes('encore un tour') && text.includes('photo de son chat'));
assert.ok(!/salon privé|réservé|06 12|192\.168|example\.org/.test(text), 'no private or sensitive text in the embed');
assert.strictEqual(slash.storedFicheReply('100000000000000002', 'Rien', { dir }), null);

// Instant fiche body ignores a leftover AI portrait. No fiche => portrait only (plain text).
const both = slash.ficheFollowUpBody({ content: 'Portrait rôti de test.', targetId: ID, displayName: 'Exemple', dir });
assert.strictEqual(both.embeds[0].description, 'Bavard et têtu.');
assert.ok(!both.content, 'stored fiche is embed-only, no AI text');
assert.ok(both.embeds[0].title.includes('Exemple'));
assert.ok(both.components && both.components[0].components[0].label.includes('Voir sur le site'));
assert.ok(!/salon privé|06 12|192\.168|example\.org/.test(JSON.stringify(both)));
const portraitOnly = slash.ficheFollowUpBody({ content: 'Bio d\'un bot.', targetId: '100000000000000002', displayName: 'Bot', dir });
assert.strictEqual(portraitOnly.content, 'Bio d\'un bot.');
assert.ok(!portraitOnly.embeds, 'no fiche, no embed');
const failed = slash.ficheFollowUpBody({ targetId: ID, displayName: 'Exemple', dir, fallback: slash.FICHE_FAILED });
assert.strictEqual(failed.content, slash.FICHE_FAILED);
assert.ok(failed.embeds && failed.embeds[0].title.includes('Exemple') && failed.embeds[0].description === 'Bavard et têtu.');
assert.strictEqual(slash.ficheFollowUpBody({ targetId: '100000000000000002', dir }), null, 'no portrait and no fiche yields nothing');

// Bot fiche: same embed with a « Bot » badge, personnalité in the description.
const BOT = '1573860551610863766';
write(BOT, {
  nom: 'ARCHIVE-9', isBot: true,
  perso: 'Bot de Léo : il voit tout et archive.',
  interets: ['Archivage'],
  blagues: ['« ARCHIVE-404 »'],
  relations: ['Bot de Léo'],
  bot: "Ce n'est pas un membre humain : c'est le bot archiviste de Léo.",
  roast: "L'archiviste qui voit tout.",
});
const botEmbed = fiches.compose(fiches.get(BOT, { dir }), 'ARCHIVE-9', { bot: true, memberId: BOT });
assert.ok(botEmbed.embed.author.name.endsWith('· Bot') || botEmbed.embed.author.name.includes('Bot'), 'author line has a Bot badge');
assert.ok(botEmbed.embed.footer.text.includes('Bot'));
assert.strictEqual(botEmbed.embed.description, 'Bot de Léo : il voit tout et archive.');
assert.ok(botEmbed.embed.fields.some((f) => f.name === 'Rapport avec cûm slayer'));
assert.ok(!slash.storedFicheReply(ID, 'Exemple', { dir }).embeds[0].author.name.includes('Bot'), 'a human fiche is not labelled Bot');

const storedBot = slash.planFicheCommand({
  target: { id: BOT, display_name: 'ARCHIVE-9', bot: true },
  isOptedOut: () => false,
  stored: (id, name, opts) => slash.storedFicheReply(id, name, { ...opts, dir }),
  cooldown: { ok: false },
  hourly: { ok: false },
  webhookConfigured: false,
});
assert.strictEqual(storedBot.mode, 'stored', '/fiche on a bot with a fiche is instant, even if cooldown/hourly would block the AI path');
assert.ok(storedBot.reply.embeds[0].author.name.includes('Bot'));
assert.ok(!storedBot.reply.content);

// Member without a fiche: AI path, pending is fully built (v94 regression: present is not defined).
const aiMember = slash.planFicheCommand({
  target: { id: ID, display_name: 'Exemple', bot: false },
  selfId: '1574150367325855856',
  isOptedOut: () => false,
  stored: () => null,
  member: { avatar_url: 'https://cdn.discordapp.com/embed/avatars/0.png', color: 0x3498db },
  context: { notes: ['x'], recent: ['y'], stats: { logged: 12, first: '1 nov.', last: '2 déc.', top_channels: ['#tech'] } },
  rank: 4,
  cooldown: { ok: true },
  hourly: { ok: true },
  webhookConfigured: true,
});
assert.strictEqual(aiMember.mode, 'ai', 'a member without a stored fiche stays on the AI portrait path');
assert.strictEqual(aiMember.pending.targetId, ID);
assert.strictEqual(aiMember.pending.targetName, 'Exemple');
assert.strictEqual(aiMember.pending.targetAvatar, 'https://cdn.discordapp.com/embed/avatars/0.png');
assert.strictEqual(aiMember.pending.targetColor, 0x3498db);
assert.strictEqual(aiMember.pending.targetStats.logged, 12);
assert.strictEqual(aiMember.pending.targetStats.rank, 4);
assert.ok(aiMember.pending);

// Bot without a stored fiche: also AI, even with empty logs (isBotTarget).
const QUIET = '100000000000000080';
const aiBot = slash.planFicheCommand({
  target: { id: QUIET, display_name: 'QuietBot', bot: true },
  selfId: '1574150367325855856',
  isOptedOut: () => false,
  stored: () => null,
  member: { avatar_url: 'https://cdn.discordapp.com/embed/avatars/1.png' },
  context: { notes: [], recent: [], stats: null },
  cooldown: { ok: true },
  hourly: { ok: true },
  webhookConfigured: true,
});
assert.strictEqual(aiBot.mode, 'ai', 'a bot without a fiche still gets the AI portrait path');
assert.strictEqual(aiBot.pending.targetId, QUIET);
assert.strictEqual(aiBot.pending.targetAvatar, 'https://cdn.discordapp.com/embed/avatars/1.png');
assert.ok('targetAvatar' in aiBot.pending && 'targetColor' in aiBot.pending && 'targetStats' in aiBot.pending);


// followUpFiche dry-run: stored fiche embed, token redacted.
{
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  slash.followUpFiche({ applicationId: 'app', token: 'SECRET-TOKEN', content: both.content, embeds: both.embeds, components: both.components, dryRun: true }).then(() => {
    console.log = orig;
    const printed = logs.join('\n');
    assert.ok(/Bavard et têtu/.test(printed) && /Valorant/.test(printed), 'dry-run shows the stored fiche');
    assert.ok(!/Portrait rôti de test/.test(printed), 'dry-run does not include an AI portrait');
    assert.ok(/Voir sur le site/.test(printed), 'dry-run includes the site link button');
    assert.ok(!printed.includes('SECRET-TOKEN'), 'dry-run redacts the token');
    console.log('PASS test-fiches');
  }).catch((err) => { console.log = orig; console.error(err); process.exit(1); });
}
