'use strict';

/**
 * Choose the full routine webhook vs the short fast-path webhook.
 * Never logs URLs or secrets. If the fast webhook is unset, callers must
 * fall back to the existing full webhook so the bot keeps answering.
 */

const FULL_TRIGGERS = new Set(['daily_roast', 'slash_fiche', 'rafale_start']);

// Moderation and voice verbs ("ban", "kick", "move"...) are also plain words
// ("il s'est fait ban", "j'ai move mon salon"). They only count as a request
// when the verb opens the message (after the bot's name or a mention), targets
// a mention, or follows a request phrase ("tu peux", "il faut", "stp"...).
// The payload content carries resolved names ("@cûm slayer ban untel"), possibly several in a row.
const ADDRESS = String.raw`(?:(?:<@!?\d+>|@c[uû]m(?:\s+slayer)?|@\S+|c[uû]m(?:\s+slayer)?|slayer)[\s,:;!-]*)*`;
const REQUEST = String.raw`(?:tu\s+peux|peux[- ]tu|pouvez[- ]vous|vous\s+pouvez|pourrais[- ]tu|il\s+(?:faut|faudrait)|je\s+(?:veux|voudrais)|on\s+(?:doit|devrait)|j['’]aimerais|vas[- ]y|please|stp|s['’]il\s+(?:te|vous)\s+pla[iî]t)`;
const MENTION = String.raw`(?:<@!?\d+>|@\w)`;
function directed(verb, { tail = '', notBefore = '' } = {}) {
  return new RegExp(String.raw`(?:^\s*${ADDRESS}\b${verb}\b${notBefore}${tail}|\b${verb}\b[\s\S]{0,30}${MENTION}${tail}|\b${REQUEST}\b[\s\S]{0,30}\b${verb}\b${tail})`, 'iu');
}
const MOD_VERB = String.raw`(?:kick(?:er)?|ban(?:nir|nis)?|timeout|mute|unmute|expulse(?:r)?|exclure|deban)`;
const VOICE_VERB = String.raw`(?:d[eé]connect(?:e|er)|d[eé]co|disconnect|moo?ve)`;
// "ban du serveur", "mute du micro", "timeout sur le jeu" at the start are nouns, not orders.
const NOT_A_NOUN_USE = String.raw`(?!\s+(?:sur|du|de|des|d['’]|dans|pour|au|aux)\b)`;
const MOD_RE = directed(MOD_VERB, { notBefore: NOT_A_NOUN_USE });
const VOICE_RE = directed(VOICE_VERB, { tail: String.raw`[\s\S]{0,36}\b(?:vocal|voice|salon|channel|chan)\b` });
// The logged keyword comes from these fixed verb lists, never from message text.
const KEYWORD_RE = new Map([
  [MOD_RE, new RegExp(String.raw`\b${MOD_VERB}\b`, 'iu')],
  [VOICE_RE, new RegExp(String.raw`\b${VOICE_VERB}\b`, 'iu')],
]);

// Conservative: a hit routes to the full routine. Casual chat like "cc"
// or "tu vas bien" must not match. False positives only cost the usual
// think time; a missed special request would hit a prompt with no tools.
const SPECIAL_RE = [
  // Image generation
  /\b(g[eé]n[eè]r(?:e|er|es|erai|erais)?|generate|cr[eé]e(?:r|s)?|create|fais[- ]moi|fait[- ]moi|dessine(?:[- ]moi)?|draw(?:\s+me)?)\b[\s\S]{0,48}\b(image|photo|illustration|visuel|dessin|picture|pic|gif)\b/iu,
  /\b(image|photo|illustration|visuel|dessin|picture|pic|gif)\b[\s\S]{0,48}\b(g[eé]n[eè]r|generate|cr[eé]e|create)\w*/iu,
  /\b(generateimage|dall-?e|midjourney|stable[\s-]?diffusion|flux\.?schnell)\b/iu,
  /\b(dessine(?:[- ]moi)?|draw(?:\s+me)?)\b/iu,
  // Send / post / stick an image, including anaphoric "colles-en une"
  /\b(?:colles?|envoies?|envoie[- ]moi|postes?|balances?|montres?(?:[- ]moi)?|send(?:\s+me)?|show(?:\s+me)?)\s*(?:[- ]m['’]?en|[- ]en)\s+une\b/iu,
  /\b(?:m['’]?en|t['’]?en)\s+(?:colles?|envoies?|postes?|balances?)\s+une\b/iu,
  /\b(?:colles?|envoies?|envoie[- ]moi|postes?|balances?|montres?(?:[- ]moi)?|send(?:\s+me)?|show(?:\s+me)?|attache|joins?)\b[\s\S]{0,40}\b(?:une?\s+|la\s+|cette\s+|cet\s+|l['’])?(?:image|photo|illustration|visuel|dessin|picture|pics?|gif)s?\b/iu,
  // Discord embed requests (fast path cannot send embeds)
  /\bembeds?\b/iu,
  // a9 / ARCHIVE-9
  /(^|[^\p{L}\p{N}_@])a9(?![\p{L}\p{N}_])/iu,
  /(?<![@\p{L}\p{N}_])archive[\s-]?9\b/iu,
  // Send a file
  /\b(envoie[- ]moi|envoie|envoi|send(?:\s+me)?|attache|joins?)\b[\s\S]{0,48}\b(fichier|file|pdf|zip|document)\b/iu,
  /\b(fichier|file|pdf|zip|document)\b[\s\S]{0,40}\b(envoie|envoi|send|attache|join)\w*/iu,
  /\bfile\.sh\b/i,
  // Server / moderation actions
  MOD_RE,
  /\b(cr[eé]e(?:r|s)?|supprime(?:r|s)?|delete|create|renomm(?:e|er)|rename|archive)\b[\s\S]{0,36}\b(salon|channel|r[oô]le|role|cat[eé]gorie|category|emoji|webhook)\b/iu,
  /\b(ajout(?:e|er|es)|donn(?:e|er|es)|retir(?:e|er|es)|enl[eè]v(?:e|er|es)|remov(?:e|es)|adds?)\b[\s\S]{0,36}\b(r[oô]le|role|permission)\b/iu,
  /\b(purge|clear\s+messages|supprime[\s\S]{0,24}messages)\b/iu,
  VOICE_RE,
  // Memory-tool requests the short prompt cannot fulfill
  /\b(oublie[- ]moi|efface ce que tu sais|opt[\s-]?out|opt[\s-]?in)\b/iu,
  // Text requests for a /fiche-style portrait (full prompt only)
  /\b(?:fais|faites|faire|montre(?:[- ]moi)?|envoie)\b[\s\S]{0,32}\b(?:la |sa |son |ta |ma )?fiche\b/iu,
  /\bla fiche (?:de|d['’])\b/iu,
  /(?:^|[^\p{L}\p{N}_])\/fiche\b/iu,
  // Forget / erase my data (needs user.sh and the approval embed, never the short prompt)
  /\b(?:oubli\w*|efface\w*|effacement|supprim\w*|suppression|vire\w*|retire\w*|reset\w*|r[eé]initialis\w*)\b[\s\S]{0,30}\b(?:m[eé]moire|donn[eé]es|historique|notes?|fiche|souvenirs?|rgpd)\b/iu,
  // Skills and standing orders (skill_create / memory need the full routine)
  /\b(?:enregistr\w*|cr[eé]e\w*|ajout\w*|apprend\w*|retiens?)\b[\s\S]{0,30}\b(?:skills?|r[eè]gles?)\b/iu,
  /\b(?:tu\s+sais|sais[- ]tu)\s+(?:enregistrer|retenir|m[eé]moriser)\b/iu,
  /\b(?:chaque\s+fois\s+que|[àa]\s+partir\s+de\s+maintenant|d[eé]sormais|dor[eé]navant)\b/iu,
  // Image / media creation without the usual noun, and DMs to send
  /\bg[eé]n[eè]r(?:e|er|ez)\b/iu,
  /\b(?:fais|faites|fait)(?:[- ]moi|[- ]nous)?\s+(?:un|une)\s+(?:portrait|dessin|image|photo|avatar|logo|montage|meme|vid[eé]o|gif|ascii)\b/iu,
  // External MCP servers (connect, list tools, call tools) need the full routine
  /\bmcps?\b|\/mcp\b/iu,
  // Any GitHub action (issues, PRs, forks, commits, reviews, releases...) needs the full routine, for any member
  /\b(?:git\s?hub|gh|issues?|forks?|forker|fork[eé]\w*|commits?|commiter|commit[eé]\w*|gists?|milestones?)\b|github\.com\//iu,
  /\b(?:ouvr\w*|fai[st]\w*|cr[eé]\w*|envoi\w*|balanc\w*|pouss\w*|ajout\w*|ferm\w*|[eé]dit\w*|commente\w*|open|make|create|send|submit|add|close|push)\b[\s\S]{0,25}\b(?:une|un|des|ta|ma|la|le|les|the|a|an)?\s*(?:pr|prs|tickets?|branche?s?|repos?|d[eé]p[oô]ts?|depots?|releases?|labels?|reviews?)\b/iu,
  /\b(?:review\w*|reli[rs]e?|merge\w*|diff)\b[\s\S]{0,25}\b(?:pr|prs|code|diff|commits?|branche?s?|repos?|d[eé]p[oô]ts?|depots?)\b/iu,
  /\b(?:pr|prs|tickets?|branche?s?|repos?|d[eé]p[oô]ts?|depots?|releases?|labels?|reviews?|merge|diff)\b[\s\S]{0,40}\b(?:git(?:hub|lab)?)\b/iu,
  // GitHub pull requests: "ouvre une pr", "fais une pull request", "crée une pr sur github"
  /\b(?:pull[\s-]?requests?|merge[\s-]?requests?)\b/iu,
  /\b(?:pr|prs)\b[\s\S]{0,40}\bgit(?:hub|lab)?\b|\bgit(?:hub|lab)?\b[\s\S]{0,40}\b(?:pr|prs)\b/iu,
  /\b(?:ouvr\w*|fai[st]\w*|cr[eé]\w*|envoi\w*|balanc\w*|pouss\w*|open|make|create|send|submit)\b[\s\S]{0,20}\b(?:une|un|des|ta|ma|a|an)?\s*pr\b/iu,
  // Video generation / animation: "transforme en vidéo", "make a video"
  /\b(?:transform\w*|convert\w*|turn)\b[\s\S]{0,40}\b(?:en|into|in)\s+(?:une?\s+|a\s+)?(?:vid[eé]o|gif|clip|animation)s?\b/iu,
  /\b(?:make|create|generate|render)\b[\s\S]{0,12}\b(?:a\s+)?(?:video|clip|animation)s?\b/iu,
  /\b(?:envoi\w*|envoie\w*|[eé]cris|balance|poste)\b[\s\S]{0,24}\b(?:dm|mp|messages?\s+priv[eé]s?|en\s+priv[eé])\b/iu,
  // "déconnecte <name>" with no vocal/salon word
  directed(String.raw`d[eé]connect(?:e|er)`),
  // "gif de twerk", "vidéo de ..." opening a message is a creation request; "en IA" asks for generation
  new RegExp(String.raw`^\s*${ADDRESS}\b(?:gif|vid[eé]o|image|photo|dessin)\s+(?:de|d['’]|du)\b`, 'iu'),
  /\b(?:re)?fais(?:-le)?\b[\s\S]{0,40}\b(?:t[eê]te|visage|portrait)\b/iu,
  /\b(?:en|par|avec)\s+(?:l['’])?ia\b/iu,
];

// Pointing at a nearby photo/video/file (often in `recent`, not on the
// current or referenced message). The fast prompt has no img.sh / vid.sh / file.sh.
const MEDIA_NOUN = String.raw`photos?|images?|imgs?|pic(?:ture)?s?|vid[eé]os?|vids?|gifs?|fichiers?|files?|documents?|clips?|pi[eè]ces?(?:[\s-]jointes?)?|attachments?`;
const MEDIA_NOUN_RE = new RegExp(String.raw`\b(?:${MEDIA_NOUN})\b`, 'iu');
const MEDIA_DEIXIS_RE = new RegExp(
  String.raw`(?:\b(?:cette|cet|ce|ces|la|le|les|une|un|the|this|that|these|those)\s+|\bl['’])(?:${MEDIA_NOUN})\b`,
  'iu',
);
const MEDIA_POSITION_RE = /(?:\b(?:d['’])?en[\s-]?dessous\b|\b(?:d['’])?au[\s-]?dessus\b|\bbelow\b|\babove\b|\bunderneath\b)/iu;
const MEDIA_LOOK_RE = new RegExp(
  String.raw`\b(?:regarde[sz]?|look(?:\s+at)?|ouvre|open|analyse[sz]?|analyze|vois|voir|montre(?:[- ]moi)?|show(?:\s+me)?)\b[\s\S]{0,40}\b(?:la\s+|le\s+|les\s+|l['’]|cette\s+|cet\s+|ce\s+|the\s+|this\s+|that\s+)?(?:${MEDIA_NOUN})\b`,
  'iu',
);
const MEDIA_WHAT_RE = new RegExp(
  String.raw`\b(?:c['’]est quoi|cest quoi|kesk[iy]|what(?:['’]s|s| is))\b[\s\S]{0,40}\b(?:la\s+|le\s+|les\s+|l['’]|cette\s+|cet\s+|ce\s+|the\s+|this\s+|that\s+)?(?:${MEDIA_NOUN})\b`,
  'iu',
);
// Asking about what someone posted without naming the media ("décrit le message de X",
// "lis ça", "que dit…"): full route when a photo/video/file is among the last 4 messages.
const MEDIA_REQUEST_RE = /\b(?:d[eé]cri\w*|lis|lit|lire|transcri\w*|traduis|messages?|avis|pens\w*\s+quoi|ressembl\w+|que\s+(?:dit|montre|veut)|ce\s+qu['’](?:il|elle|ils)\s+(?:dit|montre|veut|a\s+(?:mis|post[eé]))|qu['’]est[- ]ce\s+qu['’](?:il|elle|ils)|c['’]est\s+quoi\s+(?:ça|ca))\b/iu;
const MEDIA_POINTING_RE = /\b(?:celle(?:-l[aà])?|celui(?:-l[aà])?|celles(?:-l[aà])?|ceux(?:-l[aà])?|that one|this one)\b/iu;

function hasAny(arr) {
  return Array.isArray(arr) && arr.length > 0;
}

function entryHasMedia(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return hasAny(entry.images)
    || hasAny(entry.videos)
    || hasAny(entry.files)
    || hasAny(entry.links)
    || hasAny(entry.attachments_summary);
}

function hasNearbyMedia(payload, last = Infinity) {
  if (!payload || !Array.isArray(payload.recent)) return false;
  return payload.recent.slice(-last).some(entryHasMedia);
}

function collectText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const parts = [];
  if (payload.content) parts.push(String(payload.content));
  if (payload.referenced && payload.referenced.content) {
    parts.push(String(payload.referenced.content));
  }
  return parts.join('\n');
}

function refersToNearbyMedia(payload) {
  const text = collectText(payload);
  if (!text) return false;
  if (MEDIA_DEIXIS_RE.test(text) || MEDIA_LOOK_RE.test(text) || MEDIA_WHAT_RE.test(text)) {
    return true;
  }
  if (MEDIA_NOUN_RE.test(text) && MEDIA_POSITION_RE.test(text)) return true;
  if (hasNearbyMedia(payload, 4) && MEDIA_REQUEST_RE.test(text)) return true;
  // Spatial or pronominal pointing ("celle d'en dessous", "en dessous stp")
  // only when recent already exposes a photo/video/file/link.
  if (hasNearbyMedia(payload) && (MEDIA_POSITION_RE.test(text) || MEDIA_POINTING_RE.test(text))) {
    return true;
  }
  return false;
}

// First SPECIAL_RE that matches: { index, word } or null. `word` is the first
// word of the match; every rule starts with a fixed keyword, so it is never
// free message text (e.g. "ban", "move", "a9").
function specialRequestMatch(payload) {
  const text = collectText(payload);
  if (!text) return null;
  for (let index = 0; index < SPECIAL_RE.length; index += 1) {
    const m = SPECIAL_RE[index].exec(text);
    if (m) {
      const keyword = KEYWORD_RE.get(SPECIAL_RE[index]);
      const token = (keyword && keyword.exec(m[0])) || /[\p{L}\p{N}]+/u.exec(m[0]);
      return { index, word: token ? token[0].toLowerCase().slice(0, 16) : '' };
    }
  }
  return null;
}

// "Fast" fits small talk only. These signs mean the message wants real work or
// care (analysis, code, look-ups, memory, advice, polite requests, long or
// real questions), so it goes to the full routine. Each rule is checked on the
// message text; the logged word comes from the fixed alternations, never from
// free text.
const DEEP_RE = [
  // Analysis and long-form work
  /\b(explique[rz]?|expliquer|d[eé]cri(?:s|t|re|vez)|analyse[rz]?|analyser|r[eé]sume[rz]?|r[eé]sumer|compare[rz]?|comparer|traduis|traduire|d[eé]taille[rz]?|d[eé]taillons|d[eé]veloppe[rz]?|argumente[rz]?|justifie[rz]?|d[eé]montre[rz]?|prouve[rz]?|r[eé]dige[rz]?)\b/iu,
  // Code and tech help
  /\b(code|script|fonction|bug|erreur|stack\s?trace|regex|sql|json|python|javascript|typescript|nodejs|npm|docker|github|api|compile[rz]?|d[eé]ploie[rz]?|prompt|repo|openrouter|deepseek|grok|claude|chatgpt|llm)\b/iu,
  // Look-ups and current facts
  /\b(cherche|recherche|google|wikip[eé]dia|actualit[eé]s?|news|m[eé]t[eé]o|cours\s+(?:du|de|d['’])|combien\s+(?:co[uû]te|vaut)|prix\s+(?:du|de|d['’])|classement|leaderboard|stats?|statistiques?|(?:heures?|temps)\s+(?:de\s+)?vocal)\b/iu,
  // Who is who and memory requests
  /\b(c['’]est\s+qui|qui\s+est|que\s+sais[- ]tu|(?:t['’]as|ta|tu\s+as)\s+quoi\s+sur|tu\s+(?:sais|connais)\s+quoi|souviens|rappelle[- ]toi|retiens|note\s+que|n['’]oublie\s+pas)\b/iu,
  // Advice and help
  /\b(conseils?|recommande|sugg[eè]re|aide[- ]moi|aider|besoin\s+d['’]aide|tuto(?:riel)?)\b/iu,
  // Polite requests ("tu peux...", "j'aimerais...")
  /\b(tu\s+peux|peux[- ]tu|pouvez[- ]vous|pourrais[- ]tu|j['’]aimerais|je\s+voudrais|can\s+you|could\s+you|how\s+(?:can|do|to)|je\s+veux\s+(?:plus\s+)?que\s+tu|ne\s+(?:parle|r[eé]ponds)s?\s+plus)\b/iu,
];
const QUESTION_WORD_RE = /\b(pourquoi|comment|combien|quand|quel(?:le)?s?|qu['’]est[- ]ce|lequel|laquelle|o[uù]\s+(?:est|sont|se|je|on))\b/iu;
const LONG_CHARS = 160;
const LONG_LINES = 3;
const QUESTION_MIN_WORDS = 7;
const LONG_REFERENCED_CHARS = 400;

// Message text without mentions, links or custom emoji, as a person would read it.
function ownText(payload) {
  return String((payload && payload.content) || '')
    .replace(/<@[!&]?\d+>|<#\d+>|<a?:\w+:\d+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

// { reason, word } when the message is too much for the fast prompt, else null.
function deepMatch(payload) {
  const text = ownText(payload);
  if (!text) return null;
  for (let index = 0; index < DEEP_RE.length; index += 1) {
    const m = DEEP_RE[index].exec(text);
    if (m) return { reason: `deep#${index}`, word: m[0].toLowerCase().replace(/\s+/g, '_').slice(0, 16) };
  }
  const refLen = String((payload.referenced && payload.referenced.content) || '').length;
  if (text.length > LONG_CHARS || text.split('\n').filter(Boolean).length >= LONG_LINES || refLen > LONG_REFERENCED_CHARS) {
    return { reason: 'long', word: '' };
  }
  const words = text.split(/\s+/).filter(Boolean).length;
  const asked = QUESTION_WORD_RE.exec(text);
  if (asked && words >= QUESTION_MIN_WORDS) return { reason: 'question', word: asked[0].toLowerCase().replace(/\s+/g, '_').slice(0, 16) };
  return null;
}

// Position of the first SPECIAL_RE that matches, or -1.
function specialRequestIndex(payload) {
  const found = specialRequestMatch(payload);
  return found ? found.index : -1;
}

/**
 * Why a message goes to the full routine: 'not_simple', 'trigger',
 * 'special#<index in SPECIAL_RE>', 'media', 'deep#<index in DEEP_RE>', 'long'
 * or 'question'. null means the fast path fits.
 * Never contains message text.
 */
function fullRouteReason(payload) {
  if (!payload || payload.simple !== true) return 'not_simple';
  if (FULL_TRIGGERS.has(payload.trigger)) return 'trigger';
  const special = specialRequestIndex(payload);
  if (special !== -1) return `special#${special}`;
  if (refersToNearbyMedia(payload)) return 'media';
  const deep = deepMatch(payload);
  if (deep) return deep.reason;
  return null;
}

// Keyword that sent a message to the full routine through SPECIAL_RE or DEEP_RE, else null.
function fullRouteWord(payload) {
  const reason = fullRouteReason(payload);
  if (!reason) return null;
  if (reason.startsWith('special#')) {
    const found = specialRequestMatch(payload);
    return found && found.word ? found.word : null;
  }
  if (reason.startsWith('deep#') || reason === 'question') {
    const found = deepMatch(payload);
    return found && found.word ? found.word : null;
  }
  return null;
}

function wantsFastWebhook(payload) {
  return fullRouteReason(payload) === null;
}

/**
 * @param {{ fastConfigured: boolean, payload: object }} opts
 * @returns {'fast'|'full'}
 */
function resolveWebhookTarget({ fastConfigured, payload } = {}) {
  if (fastConfigured && wantsFastWebhook(payload)) return 'fast';
  return 'full';
}

// Messages asking to erase one's own data: the code starts the approval embed, never the model alone.
const FORGET_RES = [
  /\b(oublie[- ]moi|efface ce que tu sais|opt[\s-]?out)\b/iu,
  /\b(?:oubli\w*|efface\w*|effacement|supprim\w*|suppression|vire\w*|retire\w*|reset\w*|r[eé]initialis\w*)\b[\s\S]{0,30}\b(?:m[eé]moire|donn[eé]es|historique|notes?|fiche|souvenirs?|rgpd)\b/iu,
];
function forgetRequest(text) {
  const value = String(text || '');
  if (!FORGET_RES.some((re) => re.test(value))) return null;
  return /opt[\s-]?out/i.test(value) ? 'optout' : 'forget';
}

// True when the text is a directed moderation order (ban, kick, timeout...).
function modRequest(text) { return MOD_RE.test(String(text || '')); }

module.exports = {
  modRequest,
  forgetRequest,
  FULL_TRIGGERS,
  collectText,
  fullRouteReason,
  fullRouteWord,
  specialRequestMatch,
  hasNearbyMedia,
  refersToNearbyMedia,
  wantsFastWebhook,
  resolveWebhookTarget,
};
