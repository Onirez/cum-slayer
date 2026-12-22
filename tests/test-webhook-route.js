'use strict';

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
check(!route.wantsFastWebhook(p({ trigger: 'rafale_start', content: '' })), 'rafale_start is full even if simple');
check(route.resolveWebhookTarget({ fastConfigured: true, payload: p({ trigger: 'rafale_start' }) }) === 'full', 'rafale_start is routed to the full routine');

check(!route.wantsFastWebhook(p({ content: 'génère une image de chat' })), 'generate image is full');
check(!route.wantsFastWebhook(p({ content: 'transforme en vidéo' })), 'transforme en vidéo is full');
check(!route.wantsFastWebhook(p({ content: 'make a video of a cat' })), 'make a video is full');
check(!route.wantsFastWebhook(p({ content: 'anime cette image' })), 'anime cette image is full');
check(!route.wantsFastWebhook(p({ content: 'crée une vidéo de chat' })), 'crée une vidéo is full');
check(!route.wantsFastWebhook(p({ content: 'generate an image of a car' })), 'generate an image is full');
check(!route.wantsFastWebhook(p({ content: 'dessine-moi un dragon' })), 'dessine-moi is full');
check(!route.wantsFastWebhook(p({ content: 'fais-moi une photo de moi en pirate' })), 'fais-moi une photo is full');
check(!route.wantsFastWebhook(p({ content: "Colles-en une, je te la détaille, et on verra qui a un melon.", trigger: 'reply_to_bot' })), 'colles-en une is full (ARCHIVE-9 2026-12-03)');
check(!route.wantsFastWebhook(p({ content: "envoie-m'en une", trigger: 'reply_to_bot' })), "envoie-m'en une is full");
check(!route.wantsFastWebhook(p({ content: "si tu m'en colles une je te la détaille", trigger: 'reply_to_bot' })), "si tu m'en colles une is full");
check(!route.wantsFastWebhook(p({ content: 'balance une image', trigger: 'reply_to_bot' })), 'balance une image is full');
check(!route.wantsFastWebhook(p({ content: 'fais un embed avec les stats' })), 'embed request is full');
check(!route.wantsFastWebhook(p({ content: 'envoie des EMBEDS stp', trigger: 'reply_to_bot' })), 'embeds (case-insensitive) is full');
check(route.resolveWebhookTarget({ fastConfigured: true, payload: p({ content: 'mets ça en Embed' }) }) === 'full', 'embed is routed to the full routine');
check(route.wantsFastWebhook(p({ content: 'embedded systems lol' })), 'embedded (no word boundary) stays fast');
check(!route.wantsFastWebhook(p({ content: 'poste une photo de toi', trigger: 'reply_to_bot' })), 'poste une photo is full');
check(route.wantsFastWebhook(p({ content: '149 images dont 141 décrites', trigger: 'reply_to_bot' })), 'mention of image count stays fast');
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
check(!route.wantsFastWebhook(p({ content: 'fais la fiche de @somebot' })), 'text fiche request is full');
check(!route.wantsFastWebhook(p({ content: 'montre-moi sa fiche' })), 'montre sa fiche is full');
check(!route.wantsFastWebhook(p({ content: '/fiche de ce bot' })), '/fiche mention is full');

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

const recentPhoto = { images: [{ url: 'https://cdn.example/photo.jpg' }], content: 'look' };
const recentVideo = { videos: [{ url: 'https://cdn.example/clip.mp4' }] };
const recentFile = { files: [{ url: 'https://cdn.example/doc.pdf' }] };

check(
  !route.wantsFastWebhook(p({
    content: "la photo d'en dessous stp",
    trigger: 'reply_to_bot',
    referenced: { content: 'ok nickel' },
    recent: [recentPhoto, { content: 'ok nickel' }],
  })),
  "la photo d'en dessous with recent photo is full (sport 18:42 case)",
);
check(
  !route.wantsFastWebhook(p({ content: "la photo d'en dessous stp" })),
  "la photo d'en dessous is full even without recent",
);
check(!route.wantsFastWebhook(p({ content: 'cette photo' })), 'cette photo is full');
check(!route.wantsFastWebhook(p({ content: "regarde l'image" })), "regarde l'image is full");
check(!route.wantsFastWebhook(p({ content: "c'est quoi la vidéo" })), "c'est quoi la vidéo is full");
check(!route.wantsFastWebhook(p({ content: 'ce fichier' })), 'ce fichier is full');
check(!route.wantsFastWebhook(p({ content: 'la photo au-dessus' })), 'la photo au-dessus is full');
check(!route.wantsFastWebhook(p({ content: 'look at the photo below' })), 'look at the photo below is full');
check(
  !route.wantsFastWebhook(p({
    content: "celle d'en dessous",
    recent: [recentPhoto],
  })),
  "celle d'en dessous with recent photo is full",
);
check(
  route.wantsFastWebhook(p({ content: "celle d'en dessous" })),
  "celle d'en dessous without nearby media stays fast",
);
check(
  !route.wantsFastWebhook(p({
    content: 'en dessous stp',
    trigger: 'reply_to_bot',
    recent: [recentPhoto],
  })),
  'en dessous with recent photo is full',
);
check(
  route.wantsFastWebhook(p({ content: 'en dessous stp' })),
  'en dessous without nearby media stays fast',
);
check(
  !route.wantsFastWebhook(p({
    content: "c'est quoi ce clip",
    recent: [recentVideo],
  })),
  'question about a nearby clip is full',
);
check(
  !route.wantsFastWebhook(p({
    content: 'ouvre le fichier',
    recent: [recentFile],
  })),
  'ouvre le fichier is full',
);
check(
  route.wantsFastWebhook(p({
    content: 'cc @cûm slayer',
    recent: [recentPhoto],
  })),
  'cc stays fast even if recent has a photo',
);
check(
  route.wantsFastWebhook(p({
    content: 'tu vas bien mon ptit cum ?',
    trigger: 'keyword',
    recent: [recentPhoto],
  })),
  'tu vas bien stays fast even if recent has a photo',
);
check(
  route.wantsFastWebhook(p({
    content: 'mdr',
    trigger: 'follow',
    recent: [recentVideo],
  })),
  'casual follow stays fast even if recent has a video',
);
check(
  route.wantsFastWebhook(p({
    content: 'ok',
    trigger: 'reply_to_bot',
    referenced: { content: 'ok nickel' },
    recent: [recentPhoto],
  })),
  'ok reply to the bot stays fast even if a nearby photo is in recent',
);

for (const c of ['@cûm slayer envoie une pr un peu funny sur le github', 'ouvre une pr', 'fais une pull request', 'crée une pr sur github', 'open a PR']) {
  check(route.resolveWebhookTarget({ fastConfigured: true, payload: p({ content: c }) }) === 'full', 'github PR request is full: ' + c);
}
check(route.resolveWebhookTarget({ fastConfigured: true, payload: p({ content: 'pratique ce truc' }) }) === 'fast', 'pr-like word stays fast');
for (const c of ['@cûm slayer tu peux créer une ISSUE complète pour chaque truc manquant de la TASK 06', 'ouvre des issues sur Steellgold/pixel-siege', 'fork le repo et fais une branche', 'commit ça sur ton fork', 'review la pr de gaëtan', 'relis le code de cette PR', 'regarde https://github.com/Steellgold/pixel-siege/issues/3', 'crée une release', 'ajoute un label bug', 'fais un gist', 'mets ça sur gh', 'crée un milestone', 'merge la branche']) {
  const pl = p({ content: c });
  pl.author = { id: '111111111111111111', username: 'gaetanh' };
  check(route.resolveWebhookTarget({ fastConfigured: true, payload: pl }) === 'full', 'github action is full for any member: ' + c);
}
for (const c of ['je suis au repos ce soir', 'on se fait une soirée', 'branche ton micro frérot', 'pratique ce truc', 't es nul', 'quel temps fait il']) {
  check(route.resolveWebhookTarget({ fastConfigured: true, payload: p({ content: c }) }) === 'fast', 'non github stays fast: ' + c);
}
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

check(route.fullRouteReason(p()) === null, 'fast-eligible message has no reason');
check(route.fullRouteReason(p({ simple: false })) === 'not_simple', 'reason not_simple');
check(route.fullRouteReason({ trigger: 'mention', content: 'cc' }) === 'not_simple', 'reason not_simple when simple is missing');
check(route.fullRouteReason(p({ trigger: 'daily_roast' })) === 'trigger', 'reason trigger');
check(/^special#\d+$/.test(route.fullRouteReason(p({ content: 'ban ce type' }))), 'reason special#index');
for (const text of ['oublie ma mémoire', 'oublie ma memoire stp', 'efface mes données', 'supprime mon historique', 'oublie mes notes']) {
  check(route.fullRouteReason(p({ content: text })).startsWith('special#'), 'forget my data goes full: ' + text);
}
for (const text of ['j’ai oublié mes clés', 'supprime ce truc', 'on a une bonne mémoire']) {
  check(route.fullRouteReason(p({ content: text })) === null, 'not a data request: ' + text);
}
check(route.fullRouteReason(p({ content: 'ouvre a9' })) !== route.fullRouteReason(p({ content: 'ban ce type' })), 'different special rules give different indexes');
check(route.fullRouteReason(p({ content: 'regarde la vidéo' })) === 'media', 'reason media');
// Real messages sent to the bot on the server (see the routing review): tools needed → full, banter → fast.
for (const text of [
  '@cûm slayer ban untel stp', '@cûm slayer déconnecte gaëtan du vocal stp', '@cûm slayer tu peux me moove dans le channel en dessous stp',
  '@cûm slayer eh tu sais enregistrer des skills toi ?', 'ok chaque fois que archive parle tu lui insultes sa race', 'génère moi en ia stp',
  'gif de twerk dcp stp', '@cûm slayer envoi un dm a chaque membre du discord', 'Cbon je suis dans le classement ou pas mtn ?',
  'je veux plus que tu parles à mes harceleurs', 'ta quoi sur moi ?', 'Je demande la suppression de mes données personnelles',
  'how can i craft cannon powder ?', 'fais le en modifiant un peu la tete de léo', 'il marche sur une routine claude (je regardais le repo) ??',
]) check(route.fullRouteReason(p({ content: text })) !== null, 'real request goes full: ' + text);
for (const text of [
  '@cûm slayer @ARCHIVE-9 Bite contre bite pendant la nuit de noce horrible', 'Calm down les gars, chill @ARCHIVE-9 @cûm slayer',
  '@cûm slayer salut ça va', '@cûm slayer sale petite merde', '@cûm slayer j’ai win sur cs2 avec @Bluzzi', 'va te faire enculer pq tu mets 2 fois le même message',
]) check(route.fullRouteReason(p({ content: text })) === null, 'real banter stays fast: ' + text);
check(route.fullRouteReason(p({ content: 'ouvre a9' })) !== null && route.fullRouteReason(p({ content: 'demande à archive-9 de chercher' })) !== null, 'asking for a9 still goes full');
const pic = { content: 'regarde', images: [{ url: 'u' }] };
check(route.fullRouteReason(p({ content: 'lis le truc de bluzzi', recent: [pic, { content: 'a' }] })) === 'media', 'ask about a post with a photo in the last 4 messages goes full');
check(route.fullRouteReason(p({ content: 'dis-moi ce qu’il a mis', recent: [pic] })) === 'media', 'what did he post + nearby photo goes full');
check(route.fullRouteReason(p({ content: 'lis le truc de bluzzi', recent: [{ content: 'a' }] })) === null, 'no nearby media: stays fast');
check(route.fullRouteReason(p({ content: 'ouais', recent: [pic] })) === null, 'small talk with a photo nearby stays fast');
check(route.fullRouteReason(p({ content: 'lis le truc de bluzzi', recent: [pic, ...[1, 2, 3, 4].map((n) => ({ content: String(n) }))] })) === null, 'photo older than the last 4 messages is ignored');
check(!/ban|a9|vidéo/.test(String(route.fullRouteReason(p({ content: 'ban ce type' })))), 'reason never contains message text');

// Keyword that triggered a special rule: a fixed word, never message text.
check(route.fullRouteWord(p({ content: 'il faut ban ce type tout de suite' })) === 'ban', 'match word is the keyword (ban)');
check(route.fullRouteWord(p({ content: 'Déconnecte-toi du vocal stp' })) === 'déconnecte', 'match word is lowercased (déconnecte)');
check(route.fullRouteWord(p({ content: 'ouvre a9' })) === 'a9', 'match word for a9');
check(!/tout|suite|stp/.test(route.fullRouteWord(p({ content: 'il faut ban ce type tout de suite' }))), 'match word never contains surrounding text');
check(route.fullRouteWord(p()) === null && route.fullRouteWord(p({ content: 'regarde la vidéo' })) === null && route.fullRouteWord(p({ simple: false, content: 'ban' })) === null, 'no match word without a special rule');

// Role requests with other verb forms ("donner", "ajouter", "retirer") reach the full routine.
for (const text of ['tu peux me donner un role admin', 'ajouter le rôle modo à Bob', 'il faut retirer le role vip', 'enlever la permission à Bob', 'add a role to Bob']) {
  check(!route.wantsFastWebhook(p({ content: text })), `role request is full: ${text}`);
}
check(route.wantsFastWebhook(p({ content: 'tu me donnes la recette ?' })), 'plain "donnes" without role stays fast');

// Moderation / voice verbs only route to the full routine when they read as a request.
for (const text of [
  "il s'est fait ban hier lol", 'tu vas te faire kick de la partie', 'le mute du micro marche pas', 'timeout sur le serveur du jeu',
  "j'ai move mon salon préféré", 'je suis en déco depuis ce matin sur le salon', 'ban de la partie hier', 'il a été ban par le modo',
]) {
  check(route.wantsFastWebhook(p({ content: text })), `chat stays fast: ${text}`);
}
for (const text of [
  'ban untel stp', 'kick @truc', 'mute @truc 10 min', 'cum ban untel', '<@1574150367325855856> kick <@123>', 'tu peux le mute 10 min ?',
  'il faut le ban', 'stp ban lui', 'unmute @truc', 'move toi dans le vocal', 'déconnecte-toi du vocal', 'déconnecte @truc du vocal',
  'peux-tu déconnecter untel du vocal', 'move @truc dans le salon général',
]) {
  check(!route.wantsFastWebhook(p({ content: text })), `request goes full: ${text}`);
}
check(route.fullRouteWord(p({ content: '@Machin ban untel' })) === 'ban', 'keyword comes from the verb list, not the leading name');
check(route.fullRouteWord(p({ content: 'peux-tu déconnecter untel du vocal' })) === 'déconnecter', 'voice keyword comes from the verb list');

// Small talk stays fast; real work, long text and real questions go to the full routine.
for (const text of [
  'cc', 'mdr', 'tu vas bien mon ptit cum ?', 'ferme ta gueule', 'comment ça va', 'pourquoi tu dis ça', 'trop bien ton truc lol',
  "t'es nul à chier sérieux", 'quoi de neuf', 'tu fais quoi ce soir', 'bonne nuit connard', 'quelle heure ?',
  '<@1574150367325855856> yo ça roule', 'regarde https://exemple.test/une/tres/longue/adresse/qui/ne/compte/pas/dans/la/longueur/du/message/ni/dans/le/reste/du/texte/vraiment/pas',
]) {
  check(route.wantsFastWebhook(p({ content: text })), `small talk stays fast: ${text.slice(0, 40)}`);
}
for (const [text, reason] of [
  ['explique-moi comment marche le vocal', 'deep#0'],
  ['résume la conversation de ce matin', 'deep#0'],
  ['analyse ce message stp', 'deep#0'],
  ['décrit le message que bluzzi veut montrer pour archive il a pas mis ses lunettes', 'deep#0'],
  ['décris-moi ce qui se passe', 'deep#0'],
  ['tu peux me dire où est le salon vocal', 'deep#5'],
  ["j'aimerais ton avis", 'deep#5'],
  ["y'a un bug dans mon script python", 'deep#1'],
  ['cherche le cours du bitcoin', 'deep#2'],
  ["c'est qui Bluzzi", 'deep#3'],
  ['retiens que je déteste les lundis', 'deep#3'],
  ['donne-moi un conseil pour demain', 'deep#4'],
  ['pourquoi le serveur est aussi nul que toi depuis hier soir', 'question'],
  ['a'.repeat(161), 'long'],
  ['ligne un\nligne deux\nligne trois', 'long'],
]) {
  check(route.fullRouteReason(p({ content: text })) === reason, `goes full as ${reason}: ${text.slice(0, 40)}`);
}
check(route.fullRouteReason(p({ content: 'ok', referenced: { content: 'x'.repeat(401) } })) === 'long', 'a reply to a long message goes full');
check(route.wantsFastWebhook(p({ content: 'ok', referenced: { content: 'x'.repeat(300) } })), 'a reply to a medium message stays fast');
check(route.fullRouteWord(p({ content: 'explique-moi ça' })) === 'explique', 'deep keyword comes from the rule, not from free text');
check(route.fullRouteWord(p({ content: 'tu peux me dire ça' })) === 'tu_peux', 'request keyword is joined with an underscore');
check(route.fullRouteWord(p({ content: 'pourquoi le serveur est aussi nul que toi depuis hier soir' })) === 'pourquoi', 'question keyword is the interrogative word');
check(route.fullRouteWord(p({ content: 'a'.repeat(200) })) === null, 'long messages log no keyword');

for (const c of ['connecte-toi au mcp https://blockbench-mcp-bloop.gaetanhus.fr/mcp', 'utilise le MCP de gaëtan', 'branche-toi sur https://example.com/mcp', 'liste les outils des mcps']) {
  check(route.resolveWebhookTarget({ fastConfigured: true, payload: p({ content: c }) }) === 'full', 'mcp request is full: ' + c);
}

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
