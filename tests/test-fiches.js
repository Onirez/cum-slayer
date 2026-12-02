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
const e = fiches.embed(fiches.get('100000000000000005', { dir }), 'N'.repeat(400));
assert.ok(e.title.length <= 256 && e.title.endsWith('…'));
assert.ok(e.description.length <= 4096);
assert.ok(e.fields.length <= 25);
let total = e.title.length + e.description.length + e.footer.text.length;
for (const f of e.fields) {
  assert.ok(f.name.length <= 256 && f.value.length <= 1024, `field ${f.name} within limits`);
  assert.ok(f.value.length > 0);
  total += f.name.length + f.value.length;
}
assert.ok(total <= 6000, `embed total ${total} <= 6000`);
assert.strictEqual(fiches.truncate('un deux trois quatre cinq six', 15), 'un deux trois…');
assert.strictEqual(fiches.truncate('court', 15), 'court');
assert.strictEqual(fiches.embed(null, 'x'), null);

// /fiche stored reply: public-safe embed, no mentions, null without a fiche.
const reply = slash.storedFicheReply(ID, 'Exemple', { dir });
assert.deepStrictEqual(reply.allowedMentions.parse, []);
const text = JSON.stringify(reply.embeds[0]);
assert.ok(text.includes('Valorant') && text.includes('encore un tour') && text.includes('photo de son chat'));
assert.ok(!/salon privé|réservé|06 12|192\.168|example\.org/.test(text), 'no private or sensitive text in the embed');
assert.strictEqual(slash.storedFicheReply('100000000000000002', 'Rien', { dir }), null);

// Portrait first, fiche as a complementary embed. No fiche => portrait only.
const both = slash.ficheFollowUpBody({ content: 'Portrait rôti de test.', targetId: ID, displayName: 'Exemple', dir });
assert.strictEqual(both.content, 'Portrait rôti de test.');
assert.strictEqual(both.embeds.length, 1);
assert.ok(both.embeds[0].title.includes('Exemple'));
assert.ok(!/salon privé|06 12|192\.168|example\.org/.test(JSON.stringify(both)));
const portraitOnly = slash.ficheFollowUpBody({ content: 'Bio d\'un bot.', targetId: '100000000000000002', displayName: 'Bot', dir });
assert.strictEqual(portraitOnly.content, 'Bio d\'un bot.');
assert.ok(!portraitOnly.embeds, 'no fiche, no embed');
const failed = slash.ficheFollowUpBody({ targetId: ID, displayName: 'Exemple', dir, fallback: slash.FICHE_FAILED });
assert.strictEqual(failed.content, slash.FICHE_FAILED);
assert.ok(failed.embeds && failed.embeds[0].title.includes('Exemple'), 'AI failure still shows the fiche');
assert.strictEqual(slash.ficheFollowUpBody({ targetId: '100000000000000002', dir }), null, 'no portrait and no fiche yields nothing');

// followUpFiche dry-run: portrait text + fiche embed, token redacted.
{
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  slash.followUpFiche({ applicationId: 'app', token: 'SECRET-TOKEN', content: both.content, embeds: both.embeds, dryRun: true }).then(() => {
    console.log = orig;
    const printed = logs.join('\n');
    assert.ok(/Portrait rôti de test/.test(printed) && /Valorant/.test(printed), 'dry-run shows portrait then fiche');
    assert.ok(!printed.includes('SECRET-TOKEN'), 'dry-run redacts the token');
    console.log('PASS test-fiches');
  }).catch((err) => { console.log = orig; console.error(err); process.exit(1); });
}
