'use strict';
// Site mockup: privacy rules + OAuth callback (mocked Discord), fake data only.
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { PermissionFlagsBits, ChannelType } = require('discord.js');
const { build, BOT_ID, EXAMPLE_BOT_ID, NOTES_BOT_ID } = require('../site/demo/make-demo-data');

const demo = build(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-site-test-')));
const demoFiche = (extra = {}) => JSON.stringify({
  nom: 'Démo', perso: 'Fiche de démo <b>sûre</b>.', interets: ['Jeux de démo', 'Intérêt réservé (salon privé)'],
  blagues: ['Blague de démo'], relations: ['Complice de Exemple_Léa'], bot: 'Roast de démo.',
  anecdotes: [{ date: '~3 mars', texte: 'Anecdote publique de démo.' }, { date: '~4 mars', texte: 'Anecdote réservée de démo (salon privé)' }],
  roast: 'Angle de roast de démo.', ...extra,
});
fs.mkdirSync(path.join(demo.dir, 'fiches'), { recursive: true });
fs.writeFileSync(path.join(demo.dir, 'fiches', '100000000000000001.json'), demoFiche());
fs.writeFileSync(path.join(demo.dir, 'fiches', '100000000000000007.json'), demoFiche());

process.env.USERMEM_DIR = path.join(demo.dir, 'users');
const sharedChannel = '100000000000000901';
const restrictedChannel = '100000000000000904';
const mixedTalker = '100000000000000082';
const restrictedTalker = '100000000000000083';
function writeRankingFixture(id, channels) {
  const entries = channels.map((ch, i) => ({ m: String(i + 1), ch, t: Date.now(), n: id,
    cn: ch === sharedChannel ? 'partage' : 'restreint' }));
  fs.writeFileSync(path.join(process.env.USERMEM_DIR, id + '.log.jsonl'), entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
}
writeRankingFixture(mixedTalker, [restrictedChannel, sharedChannel, restrictedChannel, restrictedChannel]);
writeRankingFixture(restrictedTalker, [restrictedChannel]);
const { createSite } = require('../site/server');
const { createAuth } = require('../site/auth');
const { createDiscordAccess } = require('../site/access');
const dataIo = require('../src/data_io');

async function checkDiscordAccess() {
  const member = { id: '100000000000000001', joinedTimestamp: 10, guild: { id: 'guild' } };
  const memberCache = new Map([[member.id, member]]);
  const client = new EventEmitter();
  client.isReady = () => true;
  let fetches = 0;
  let banned = false;
  const channels = new Map([
    ['public', { permissionsFor: () => ({ has: () => true }) }],
    ['restricted', { permissionsFor: () => ({ has: () => false }) }],
    ['thread', { type: ChannelType.PrivateThread, permissionsFor: () => ({ has: (bits) => bits !== PermissionFlagsBits.ManageThreads }) }],
    ['forum', { id: 'forum', permissionsFor: () => ({ has: (bits) => bits !== PermissionFlagsBits.ManageThreads }) }],
    ['voice', { id: 'voice', type: ChannelType.GuildVoice, permissionsFor: () => ({ has: (bits) => bits !== PermissionFlagsBits.Connect }) }],
  ]);
  const guild = { available: true, channels: { cache: channels }, members: {
    cache: memberCache,
    fetch: async () => {
      fetches++;
      if (banned) throw Object.assign(new Error('unknown member'), { code: 10007 });
      return member;
    },
  } };
  client.guilds = { cache: new Map([['guild', guild]]) };
  const access = createDiscordAccess(client, new Set(['guild']));
  const user = { id: member.id, iat: 20 };
  const [canRead] = await Promise.all([access(user, 'guild'), access(user, 'guild')]);
  assert.strictEqual(fetches, 1, 'overlapping membership checks are deduplicated');
  assert.ok(canRead('public'));
  for (const id of ['restricted', 'thread', 'missing']) assert.strictEqual(canRead(id), false);
  assert.ok(canRead('archive', { parentId: 'forum', type: ChannelType.PublicThread }));
  assert.ok(!canRead('archive-private', { parentId: 'forum', type: ChannelType.PrivateThread }));
  assert.ok(!canRead('archive-restricted', { parentId: 'restricted', type: ChannelType.PublicThread }));
  assert.ok(!canRead('voice', { type: ChannelType.GuildVoice }), 'historical voice chat requires Connect');
  banned = true;
  client.emit('guildMemberRemove', member);
  assert.strictEqual(await access(user, 'guild'), null, 'departure invalidates cached membership immediately');
  banned = false;
  member.joinedTimestamp = 30;
  client.emit('guildMemberRemove', member);
  assert.strictEqual(await access(user, 'guild'), null, 'pre-departure cookie cannot be reused after rejoining');
  assert.ok(await access({ ...user, iat: 40 }, 'guild'));
}

(async () => {
  // 1) data layer privacy
  let membership = true;
  let canRead = () => true;
  let contextCalls = 0;
  const mentioned = { id: '100000000000000005', name: 'Inès <QA> & Co' };
  const hiddenId = '100000000000000007';
  const mention = `<@${mentioned.id}>`;
  const mentionLink = `<a class="user-mention" href="/membres/${mentioned.id}">@Inès &lt;QA&gt; &amp; Co</a>`;
  const pinText = 'Une blague épinglée de démo';
  const pinBold = `<strong>${pinText}</strong>`;
  const pinMarkup = `${pinBold} avec ${mentionLink} et Membre.`;
  const pin = { id: '400000000000000100', authorId: '100000000000000002', authorName: 'Exemple_Auteur',
    reply: `**${pinText}** avec ${mention} et <@${hiddenId}>.`,
    channelId: '100000000000000910', channelName: 'agent-1', at: 1, pinnedAt: 2 };
  const photoPath = `/attachments/${pin.channelId}/400000000000000101/photo.jpg`;
  const photoPreview = 'https://media.discordapp.net' + photoPath;
  const spoilerUrl = 'https://cdn.discordapp.com' + photoPath.replace('photo.jpg', 'SPOILER_photo.jpg');
  const clipUrl = 'https://cdn.discordapp.com' + photoPath.replace('photo.jpg', 'clip.mp4');
  const clipPreview = clipUrl.replace('cdn.discordapp.com', 'media.discordapp.net') + '?format=webp';
  const gifUrl = 'https://media.tenor.com/exemple/tenor.mp4';
  const untracked = { id: '100000000000000099', name: 'Exemple_Nouveau' };
  const site = createSite({
    dataDir: demo.dir, demoMembers: [...demo.members, untracked], env: { SITE_DEMO: '1' },
    viewerAccess: async () => membership ? canRead : null,
    memberInfo: (id) => id === mentioned.id ? mentioned : null,
    contextFor: async ({ entry, optedOut }) => {
      contextCalls++;
      assert.strictEqual(entry.channelId, pin.channelId);
      assert.ok(!optedOut(pin.authorId));
      const sample = (name, i) => ({ content: `${name} ${i + 1}`, authorName: 'Démo', at: 1 });
      const before = Array.from({ length: 5 }, (_, i) => sample('Avant', i));
      before[0].content = '';
      before[0].media = [
        { kind: 'photo', url: 'https://cdn.discordapp.com' + photoPath, preview: photoPreview, width: 1200, height: 800, description: 'Photo <démo>' },
        { kind: 'photo', url: spoilerUrl, preview: null, spoiler: true },
        { kind: 'video', video: true, url: clipUrl, preview: clipPreview, duration: 84.4 },
        { kind: 'video', video: true, url: clipUrl, preview: null, spoiler: true, duration: 42.8 },
      ];
      before[1].content = [
        '# Journal', '-# Sous-texte', '', '***Important***, __souligné__, ~~barré~~ et `**code brut**`.',
        '', '- Parent', '  - Enfant', '', '1. Première étape', '', '> Citation **lisible**',
        '', '```js', '  const fragment = "<exemple>";', '```',
        '', 'Un ||**spoiler** [Détail](https://example.org/details)|| et [Guide](https://example.org/guide).',
        '[Lien bloqué](javascript:alert(1)) ![Illustration](https://example.org/pixel.png)',
      ].join('\n');
      before[2].content = '>>> Première ligne\nDeuxième **ligne**\n\n- Élément cité';
      before[4].id = '400000000000000090';
      const after = Array.from({ length: 5 }, (_, i) => sample('Après', i));
      after[0].media = [{ kind: 'video', video: true, url: clipUrl, preview: clipPreview }];
      after[4].hasOtherAttachments = true;
      after[4].media = [{ kind: 'gif', video: true, url: gifUrl, preview: 'https://media.tenor.com/exemple/tenor.gif' }];
      const pinNotice = (targetId) => ({ authorName: 'Démo', at: 1, content: '', pin: { targetId } });
      after[1] = pinNotice(entry.id);
      after[2] = pinNotice(before[4].id);
      after[3] = pinNotice('400000000000000999');
      return {
        before,
        center: { content: `<script>exemple</script> <@!${mentioned.id}> et <@${untracked.id}> puis <@${hiddenId}>.`,
          mentionNames: new Map([[untracked.id, 'Invité Discord'], [hiddenId, 'Identité masquée']]),
          authorName: 'Démo', at: 1 },
        after,
      };
    },
  });
  const D = site.data;
  const hofFile = path.join(demo.dir, 'halloffame.json');
  const hofDoc = JSON.parse(fs.readFileSync(hofFile, 'utf8'));
  const hofLib = require('../src/halloffame');
  const top = hofLib.readStore(hofFile).list()[0];
  hofDoc.candidates[top.id].c += ` ${mention}`;
  for (let i = 0; i < 50; i++) {
    const id = String(400000000000000000n + BigInt(i));
    hofDoc.candidates[id] = { ...hofDoc.candidates[top.id], m: id, t: 1 };
  }
  const voteA = '100000000000000081';
  const voteB = '100000000000000084';
  const voteClash = '400000000000000051';
  hofDoc.candidates[voteClash] = { m: voteClash, ch: sharedChannel, c: 'Clash de test des votes', t: 1,
    reactions: { [voteA]: [{ k: '😂', laugh: true }], [voteB]: [{ k: '🤣', laugh: true }] } };
  const olderPin = { ...pin, id: top.id, reply: 'Ancienne épingle de démo', pinnedAt: 1 };
  hofDoc.pinned = { [olderPin.id]: olderPin, [pin.id]: pin };
  fs.writeFileSync(hofFile, JSON.stringify(hofDoc));
  assert.strictEqual(D.hallOfFame().length, 50, 'the page is capped at 50');
  {
    const usermem = require('../src/usermem');
    const currentClash = () => D.hallOfFame(() => true, hofLib.MAX_CANDIDATES).find((row) => row.id === voteClash);
    assert.strictEqual(currentClash()?.score, 4);
    usermem.setOptout(voteA, true);
    assert.strictEqual(currentClash(), undefined, 'an opt-out invalidates the warm Hall of Fame ranking');
    usermem.setOptout(voteA, false);
    assert.strictEqual(currentClash()?.score, 4, 'opt-in restores eligible stored votes');
  }
  assert.ok(D.publicProfile(top.victimId).clashesInHall > 50, 'the profile includes qualified retained clashes beyond the top 50');
  assert.throws(() => D.memoryFor(null, '100000000000000001'), /forbidden/, 'memory needs a logged-in viewer');
  assert.ok(D.memoryFor('100000000000000002', '100000000000000001').notes.length > 0, 'member can read another member memory');
  assert.ok(D.memoryFor('100000000000000001', '100000000000000001').history.total > 0, 'member reads own memory');
  assert.strictEqual(D.memoryFor('100000000000000001', '100000000000000007'), null, 'opted-out memory never returned');
  assert.strictEqual(D.publicProfile('100000000000000007'), null, 'opted-out member hidden');
  assert.ok(!D.members().some((m) => m.id === '100000000000000007'));
  assert.ok(!JSON.stringify(D.publicProfile('100000000000000002')).includes('One Piece'), 'public profile has no notes');
  assert.ok(D.publicProfile(BOT_ID).bot, 'the bridge bot has a profile');
  assert.ok(!D.members().some((m) => m.bot), 'the human directory is unchanged');
  assert.ok(D.members(undefined, true).some((m) => m.id === NOTES_BOT_ID && m.rank === null), 'a known bot with only notes has a profile');
  assert.strictEqual(D.overview().members, D.members().length, 'the home member count still counts humans only');

  // 2) HTTP: login wall, channel filtering and revocation.
  const srv = http.createServer((q, r) => site.handle(q, r).then((h) => { if (!h) { r.writeHead(404); r.end(); } }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let res = await fetch(`${base}/classement`, { redirect: 'manual' });
  assert.strictEqual(res.status, 302); assert.strictEqual(res.headers.get('location'), '/login?retour=%2Fclassement');
  const destination = '/classement?periode=30j';
  const demoLogin = (id, retour) => fetch(`${base}/auth/demo`, { method: 'POST', body: new URLSearchParams({ id, retour }), redirect: 'manual' });
  res = await demoLogin('100000000000000001', destination);
  assert.strictEqual(res.headers.get('location'), destination);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  for (const unsafe of ['//example.org/', '/\\example.org/', '/auth/login', 'https://example.org/']) {
    assert.strictEqual((await demoLogin('100000000000000001', unsafe)).headers.get('location'), '/');
  }
  // Déjà connecté : la page de connexion (ouverte depuis le navigateur intégré de Discord) renvoie à la page demandée.
  res = await fetch(`${base}/login?retour=${encodeURIComponent(destination)}`, { headers: { cookie }, redirect: 'manual' });
  assert.deepStrictEqual([res.status, res.headers.get('location')], [302, destination]);
  assert.strictEqual((await fetch(`${base}/login?erreur=membership`, { headers: { cookie }, redirect: 'manual' })).status, 200);
  const get = (p) => fetch(base + p, { headers: { cookie }, redirect: 'manual' }).then((x) => x.text());
  const botPath = `/membres/${EXAMPLE_BOT_ID}`;
  const botDirectory = await get('/membres?type=bots&q=Automate&tri=nom');
  assert.ok(botDirectory.includes(`${botPath}?type=bots&amp;q=Automate&amp;tri=nom`) && !botDirectory.includes('Exemple_Léa'));
  const botProfile = await get(`${botPath}?type=bots&q=Automate&tri=nom`);
  assert.ok(botProfile.includes('Rappel de démo pour le tournoi.') && botProfile.includes('Texte non conservé'));
  assert.ok(botProfile.includes('href="/membres?type=bots&amp;q=Automate&amp;tri=nom"'), 'bot profile preserves its directory filter');
  assert.ok((await get(`/membres/${NOTES_BOT_ID}`)).includes('Note de démo pour le bot des calendriers.'));
  const monthlyRanking = await get('/classement?periode=30j');
  assert.ok(monthlyRanking.includes(`href="${botPath}">Exemple_Automate</a>`));
  const activity = (page) => page.match(/<section class="ranking-activity"[\s\S]*?<\/section>/)?.[0];
  const monthlyActivity = activity(monthlyRanking);
  assert.ok(monthlyActivity.includes('Voir les valeurs par heure') && monthlyActivity.includes('Voir les valeurs par jour'));
  assert.ok(monthlyActivity.includes('Mention du bot (@)') && monthlyActivity.includes(' fois</dd>'));
  assert.strictEqual(monthlyActivity, activity(await get('/classement?periode=tout')), 'activity metrics use the same source across leaderboard periods');
  res = await fetch(base + botPath, { redirect: 'manual' });
  assert.strictEqual(res.status, 302, 'bot profiles require login');
  assert.strictEqual(res.headers.get('location'), `/login?retour=%2Fmembres%2F${EXAMPLE_BOT_ID}`);
  canRead = (id) => id === '100000000000000901';
  const filteredBotProfile = await get(botPath);
  assert.ok(filteredBotProfile.includes('Rappel de démo pour le tournoi.') && !filteredBotProfile.includes('Message de démo du salon restreint.'));
  canRead = () => true;
  const usermem = require('../src/usermem');
  usermem.setOptout(EXAMPLE_BOT_ID, true);
  assert.ok(!(await get('/membres?type=bots')).includes('Exemple_Automate'));
  res = await fetch(base + botPath, { headers: { cookie }, redirect: 'manual' });
  assert.strictEqual(res.status, 404, 'opt-out hides an already cached bot profile');
  usermem.setOptout(EXAMPLE_BOT_ID, false);
  // Fiches (data/fiches): shown on the member page, public-safe only, never for opted-out members.
  const withFiche = await get('/membres/100000000000000001');
  assert.ok(withFiche.includes('class="fiche fiche-board"') && withFiche.includes('Anecdote publique de démo.') && withFiche.includes('Angle de roast de démo.'));
  assert.ok(withFiche.includes('Jeux de démo') && withFiche.includes('Blague de démo') && withFiche.includes('Roast de démo.'));
  assert.ok(withFiche.includes('Fiche de démo &lt;b&gt;sûre&lt;/b&gt;.'), 'fiche text is escaped');
  assert.ok(withFiche.includes('fiche-timeline') && withFiche.includes('fiche-roast-quote') && withFiche.includes('stat-tiles'), 'redesigned fiche sections are present');
  assert.ok(withFiche.includes('href="/membres/100000000000000002">Exemple_Léa</a>'), 'relations link to the other member page');
  assert.ok(withFiche.includes('Capitaine'), 'role badge is shown when known');
  assert.ok(!withFiche.includes('réservé') && !withFiche.includes('salon privé'), 'fiche never shows restricted-channel items');
  assert.ok(!(await get('/membres/100000000000000002')).includes('class="fiche fiche-board"'), 'no fiche file, no fiche board');
  const directory = await get('/membres');
  assert.ok(directory.includes('fiche-badge') && directory.includes('Exemple_Kévin'), 'member list badges members who have a fiche');
  assert.ok(!directory.split('Exemple_Léa')[1].split('</a>')[0].includes('fiche-badge'), 'members without a fiche have no badge');
  res = await fetch(`${base}/membres/100000000000000007`, { headers: { cookie }, redirect: 'manual' });
  assert.strictEqual(res.status, 404, 'an opted-out member has no fiche page');
  assert.ok((await get('/membres/100000000000000001')).includes('Valorant'));
  const other = await get('/membres/100000000000000002');
  assert.ok(other.includes('One Piece') && !other.includes('fouineur'), 'member sees another member memory');
  res = await fetch(`${base}/membres/100000000000000002`, { redirect: 'manual' });
  assert.strictEqual(res.status, 302, 'unauthenticated card refused');
  assert.strictEqual(res.headers.get('location'), '/login?retour=%2Fmembres%2F100000000000000002');
  assert.ok(!(await res.text()).includes('One Piece'));
  res = await fetch(`${base}/membres/100000000000000007`, { headers: { cookie }, redirect: 'manual' });
  assert.strictEqual(res.status, 404, 'opted-out member card hidden');
  res = await fetch(`${base}/`, { headers: { cookie: `${cookie.split('.')[0]}.forged` }, redirect: 'manual' });
  assert.strictEqual(res.status, 302, 'forged cookie rejected');
  for (const p of ['/', '/classement?periode=30j', '/membres', '/membres?tri=clashs&q=a', '/hall-of-fame', '/guide']) assert.ok((await get(p)).includes('cûm slayer'));
  assert.strictEqual(await site.handle({ url: '/act', method: 'POST', headers: {} }, {}), false, 'bridge paths not owned');
  const dir = await get('/membres');
  assert.ok(dir.includes('/static/demo-avatar/100000000000000002.svg') && !dir.includes('Exemple_Discret'), 'directory: avatars, no opt-outs');
  assert.ok(dir.includes('href="/membres?type=bots"'), 'the bot directory is accessible from the member directory');
  assert.ok(!dir.includes('One Piece') && !dir.includes('Valorant'), 'directory has no notes');
  assert.ok((await get('/membres?q=l%C3%A9a')).includes('Exemple_Léa'));
  assert.ok((await get('/membres?q=Lea&tri=constructor')).includes('Exemple_Léa'));
  const search = await get('/membres?q=Lea&tri=nom');
  assert.ok(search.includes('/membres/100000000000000002?q=Lea&amp;tri=nom'));
  const fromSearch = await get('/membres/100000000000000002?q=Lea&tri=nom');
  assert.ok(fromSearch.includes('href="/membres?q=Lea&amp;tri=nom"') && fromSearch.includes('Retour aux résultats'));
  const untrackedLogin = await demoLogin(untracked.id, '/moi');
  res = await fetch(`${base}/moi`, { headers: { cookie: untrackedLogin.headers.get('set-cookie').split(';')[0] } });
  assert.ok((await res.text()).includes('Aucune fiche disponible'));
  const hofPage = await get('/hall-of-fame');
  assert.ok(hofPage.includes('pts') && hofPage.includes(top.victimName));
  assert.ok(!hofPage.includes('3/10'), 'unqualified clash not shown');
  assert.ok(hofPage.includes('Blagues épinglées') && hofPage.includes(pinMarkup));
  const pinPath = '/hall-of-fame/' + pin.id;
  const home = await get('/');
  assert.ok(home.includes('Meilleur clash du moment') && home.includes(mentionLink)
    && home.includes(`href="/hall-of-fame/${top.id}"`) && !home.includes(pinText), 'the featured clash takes priority');
  canRead = (id) => id === pin.channelId;
  const pinnedHome = await get('/');
  assert.ok(pinnedHome.includes('Blague épinglée à la une') && pinnedHome.includes(pinMarkup)
    && pinnedHome.includes(`href="${pinPath}"`) && !pinnedHome.includes(olderPin.reply) && !pinnedHome.includes('class="votes"'),
    'the latest readable pin fills the card when no scored clash is visible');
  canRead = () => true;
  assert.ok((await get(`/membres/${mentioned.id}`)).includes('Ce que je sais sur Inès &lt;QA&gt; &amp; Co'), 'the mention opens the memory profile');
  assert.strictEqual(hofPage.split(`href="/hall-of-fame/${top.id}"`).length, 2, 'a scored pin appears once');
  assert.ok(hofPage.includes(`id="clash-${pin.id}"`) && hofPage.includes(`href="${pinPath}"`), 'the pin has a stable return anchor');
  res = await fetch(base + pinPath, { redirect: 'manual' });
  assert.strictEqual(res.headers.get('location'), '/login?retour=' + encodeURIComponent(pinPath));
  assert.strictEqual(contextCalls, 0, 'anonymous requests do not read Discord history');
  res = await fetch(base + pinPath, { headers: { cookie }, redirect: 'manual' });
  assert.match(res.headers.get('content-security-policy'), /img-src [^;]*https:\/\/media\.discordapp\.net/);
  assert.match(res.headers.get('content-security-policy'), /media-src [^;]*https:\/\/media\.tenor\.com/);
  const context = await res.text();
  assert.ok(context.includes('Avant le message') && context.includes('Après le message') && context.includes('Avant 5') && context.includes('Après 5'));
  assert.ok(context.includes('A épinglé <a href="#message">un message</a>.') && !context.includes('Texte indisponible'),
    'a pin notification links to the featured message when it matches');
  const neighborAnchor = 'context-message-400000000000000090';
  assert.ok(context.includes(`A épinglé <a href="#${neighborAnchor}">un message</a>.`) && context.includes(`id="${neighborAnchor}" tabindex="-1"`),
    'the notice can link to another visible message in the excerpt');
  assert.ok(context.includes('A épinglé un message.') && !context.includes('400000000000000999'),
    'a message outside the visible excerpt is not linked');
  assert.ok(context.includes(`<img src="${photoPreview}" alt="Photo &lt;démo&gt;" loading="lazy"`)
    && context.includes('<dialog class="context-media-viewer"') && context.includes('Pièce jointe sur Discord'),
    'photos render in the thread with a viewer while other attachments keep a Discord notice');
  assert.ok(context.includes(`href="${spoilerUrl}"`) && context.includes('Afficher la photo masquée') && !context.includes(`src="${spoilerUrl}"`),
    'the spoiler is revealed only by opening it');
  assert.ok(context.includes('Lire la vidéo') && context.includes('data-media-title="GIF"')
    && context.includes('data-media-video data-media-loop') && context.includes('<video controls playsinline'),
    'video files and GIF previews open the same native player with appropriate controls');
  assert.ok(context.includes(`<img src="${clipPreview}" alt="Vidéo" loading="lazy"`), 'the video thumbnail is visible before playback');
  assert.ok(context.includes('<span class="context-media-duration" data-seconds="84.4" aria-hidden="true" hidden>')
    && context.includes('<span class="context-media-duration" aria-hidden="true" hidden>')
    && context.split('class="context-media-duration"').length === 3, 'only visible videos get a duration label, with or without metadata');
  assert.ok(!context.includes(`src="${clipUrl}"`) && !context.includes(`src="${gifUrl}"`),
    'the initial markup leaves the player source empty');
  assert.ok(context.includes('&lt;script&gt;exemple&lt;/script&gt;') && !context.includes('<script>exemple</script>'));
  assert.ok(context.includes('<h1>Journal</h1>') && context.includes('<p class="md-subtext">Sous-texte</p>'));
  assert.ok(context.includes('<em><strong>Important</strong></em>, <u>souligné</u>, <s>barré</s> et <code>**code brut**</code>'));
  assert.ok(context.includes('<li>Parent\n<ul>\n<li>Enfant</li>') && context.includes('<ol>\n<li>Première étape</li>'));
  assert.ok(context.includes('<blockquote>\n<p>Citation <strong>lisible</strong></p>')
    && context.includes('<blockquote>\n<p>Première ligne<br>\nDeuxième <strong>ligne</strong></p>\n<ul>\n<li>Élément cité</li>'));
  assert.ok(context.includes('<pre><code class="language-js">  const fragment = &quot;&lt;exemple&gt;&quot;;'));
  assert.ok(context.includes('data-md-spoiler aria-expanded="false">Afficher le spoiler</button><span hidden><strong>spoiler</strong>'));
  assert.ok(context.includes('<a href="https://example.org/guide" target="_blank" rel="noopener noreferrer">Guide</a>'));
  assert.ok(!context.includes('href="javascript:') && !context.includes('src="https://example.org/pixel.png'),
    'message text cannot add executable links or load remote images outside the media renderer');
  assert.ok(context.includes(`${mentionLink} et @Invité Discord puis Membre.`), 'legacy mentions link to a profile and handle missing or hidden profiles');
  assert.ok(!context.includes(hiddenId) && !context.includes('Identité masquée') && !context.includes(`/membres/${untracked.id}`));
  assert.ok(!hofPage.includes(`&lt;@${mentioned.id}&gt;`) && !context.includes(`&lt;@!${mentioned.id}&gt;`), 'raw mention IDs are not printed as text');
  assert.ok(context.includes(`href="/hall-of-fame#clash-${pin.id}"`), 'the back link returns to the pin');
  for (const jump of ['avant', 'message', 'apres']) {
    assert.ok(context.includes(`href="#${jump}"`) && context.includes(`id="${jump}" tabindex="-1"`), 'each context jump has a focusable target');
  }
  assert.ok(context.indexOf('Avant 5') < context.indexOf('id="message"') && context.indexOf('id="message"') < context.indexOf('Après 1'),
    'the featured message appears between the two chronological groups');
  assert.strictEqual(contextCalls, 1);
  usermem.setOptout(mentioned.id, true);
  assert.ok((await get('/hall-of-fame')).includes(`${pinBold} avec Membre et Membre.`), 'a recently hidden mention stops linking');
  usermem.setOptout(mentioned.id, false);
  canRead = () => false;
  assert.strictEqual((await fetch(base + pinPath, { headers: { cookie } })).status, 404);
  assert.ok(!(await get('/hall-of-fame')).includes(pinText));
  const hiddenHome = await get('/');
  assert.ok(hiddenHome.includes('Aucun clash en vedette') && !hiddenHome.includes(pinText) && !hiddenHome.includes(pinPath),
    'the home page does not reveal a pin from a restricted channel');
  canRead = (id) => id === pin.channelId;
  usermem.setOptout(pin.authorId, true);
  assert.strictEqual((await fetch(base + pinPath, { headers: { cookie } })).status, 404);
  assert.ok(!(await get('/')).includes(pinText), 'the home page hides the pin when its author opts out');
  usermem.setOptout(pin.authorId, false);
  canRead = () => true;
  assert.strictEqual(contextCalls, 1, 'hidden entries do not read Discord history');
  const originalReadLog = dataIo.readLog;
  let reads = 0;
  dataIo.readLog = (...args) => { reads++; return originalReadLog(...args); };
  await get('/membres');
  assert.strictEqual(reads, 0, 'warm directory reuses timestamps from stats');
  await get('/membres/100000000000000002');
  assert.strictEqual(reads, 2, 'warm profile only reads the target log');
  reads = 0;
  await get(destination);
  assert.strictEqual(reads, 0, 'warm leaderboard is cached by period');
  const mixed = D.leaderboard('30j', (id) => id === sharedChannel);
  const mixedRow = mixed.rows.find((row) => row.id === mixedTalker);
  assert.strictEqual(mixedRow?.count, 1, 'inaccessible messages do not contribute to count or rank');
  assert.strictEqual(mixedRow?.top_channel, '#partage', 'favorite channel is selected from readable messages');
  assert.ok(!mixed.rows.some((row) => row.id === restrictedTalker), 'authors with no readable messages are absent');
  const unrestricted = D.leaderboard('30j', () => true);
  assert.strictEqual(unrestricted.rows.find((row) => row.id === mixedTalker)?.count, 4, 'viewer filtering does not change the cached aggregates');
  assert.strictEqual(reads, 0, 'viewers with different permissions reuse the same period scan');
  dataIo.readLog = originalReadLog;
  canRead = () => false;
  const deniedProfile = await get('/membres/100000000000000002');
  assert.ok(deniedProfile.includes('One Piece'), 'shared note remains visible');
  assert.ok(deniedProfile.includes('Aucun message gardé.'), 'saved channel messages hidden');
  assert.strictEqual(D.overview(canRead).topChannels.length, 0);
  assert.deepStrictEqual(D.leaderboard('30j', canRead).rows, [], 'no readable channels means an empty memory ranking');
  assert.strictEqual(D.hallOfFame(canRead).length, 0, 'cached clash filtered by viewer');
  canRead = () => true;
  membership = false;
  res = await fetch(`${base}/membres/100000000000000002`, { headers: { cookie }, redirect: 'manual' });
  assert.strictEqual(res.status, 302);
  assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
  assert.ok(!(await res.text()).includes('One Piece'));
  membership = true;
  res = await fetch(`${base}/fiches/100000000000000002`, { headers: { cookie }, redirect: 'manual' });
  assert.strictEqual(res.headers.get('location'), '/membres/100000000000000002');
  srv.close();

  // 3) OAuth callback with mocked Discord: anyone signs in, the pages decide what they see
  const env = { DISCORD_CLIENT_ID: 'x', DISCORD_CLIENT_SECRET: 'y', SITE_BASE_URL: 'https://example.test', SESSION_SECRET: 'z'.repeat(32) };
  const auth = createAuth(env);
  assert.ok(auth.oauthReady && !auth.demo);
  const mk = (guilds) => async (url) => ({ ok: true, json: async () => (url.endsWith('/token') ? { access_token: 't' } : url.endsWith('/guilds') ? guilds : { id: '100000000000000009', username: 'test' }) });
  const req = { headers: { cookie: `cs_oauth_state=abc.${Buffer.from(destination).toString('base64url')}` } };
  const u = new URL('https://example.test/auth/callback?code=c&state=abc');
  assert.ok((await auth.callback(req, u, mk([{ id: '1' }]))).ok, 'casino ouvert à tous : tout compte Discord se connecte, les pages filtrent ensuite');
  const oauth = await auth.callback(req, u, mk([{ id: '1095123126746099834' }]));
  assert.ok(oauth.ok);
  assert.strictEqual(oauth.returnTo, destination);
  assert.strictEqual((await auth.callback({ headers: { cookie: 'cs_oauth_state=zzz' } }, u, mk([]))).reason, 'state');
  assert.ok(!createAuth({}).configured, 'no creds + no SITE_DEMO = login disabled');
  await checkDiscordAccess();
  console.log('test-site: ok');
})().catch((e) => { console.error(e); process.exit(1); });
{
  const { shortVersion } = require('../site/data');
  const a = require('assert');
  a.strictEqual(shortVersion('deployment-01M8RM0NNCER4QXRRVRQHBSPZT'), 'build hbspzt');
  a.strictEqual(shortVersion('v65'), 'v65');
  a.ok(shortVersion('x'.repeat(40)).length <= 14);
}
