'use strict';

/**
 * Choose the full routine webhook vs the short fast-path webhook.
 * Never logs URLs or secrets. If the fast webhook is unset, callers must
 * fall back to the existing full webhook so the bot keeps answering.
 */

const FULL_TRIGGERS = new Set(['daily_roast', 'slash_fiche']);

// Conservative: a hit routes to the full routine. Casual chat like "cc"
// or "tu vas bien" must not match. False positives only cost the usual
// think time; a missed special request would hit a prompt with no tools.
const SPECIAL_RE = [
  // Image generation
  /\b(g[eé]n[eè]r(?:e|er|es|erai|erais)?|generate|cr[eé]e(?:r|s)?|create|fais[- ]moi|fait[- ]moi|dessine(?:[- ]moi)?|draw(?:\s+me)?)\b[\s\S]{0,48}\b(image|photo|illustration|visuel|dessin|picture|pic|gif)\b/iu,
  /\b(image|photo|illustration|visuel|dessin|picture|pic|gif)\b[\s\S]{0,48}\b(g[eé]n[eè]r|generate|cr[eé]e|create)\w*/iu,
  /\b(generateimage|dall-?e|midjourney|stable[\s-]?diffusion|flux\.?schnell)\b/iu,
  /\b(dessine(?:[- ]moi)?|draw(?:\s+me)?)\b/iu,
  // a9 / ARCHIVE-9
  /(^|[^\p{L}\p{N}_])a9(?![\p{L}\p{N}_])/iu,
  /\barchive[\s-]?9\b/iu,
  // Send a file
  /\b(envoie[- ]moi|envoie|envoi|send(?:\s+me)?|attache|joins?)\b[\s\S]{0,48}\b(fichier|file|pdf|zip|document)\b/iu,
  /\b(fichier|file|pdf|zip|document)\b[\s\S]{0,40}\b(envoie|envoi|send|attache|join)\w*/iu,
  /\bfile\.sh\b/i,
  // Server / moderation actions
  /\b(kick(?:er)?|ban(?:nir|nis)?|timeout|mute|unmute|expulse(?:r)?|exclure|deban)\b/iu,
  /\b(cr[eé]e(?:r|s)?|supprime(?:r|s)?|delete|create|renomm(?:e|er)|rename|archive)\b[\s\S]{0,36}\b(salon|channel|r[oô]le|role|cat[eé]gorie|category|emoji|webhook)\b/iu,
  /\b(ajoute|donne|retire|enl[eè]ve|remove|add)\b[\s\S]{0,36}\b(r[oô]le|role|permission)\b/iu,
  /\b(purge|clear\s+messages|supprime[\s\S]{0,24}messages)\b/iu,
  /\b(d[eé]connecte|d[eé]co|disconnect|move)\b[\s\S]{0,36}\b(vocal|voice|salon)\b/iu,
  // Memory-tool requests the short prompt cannot fulfill
  /\b(oublie[- ]moi|efface ce que tu sais|opt[\s-]?out|opt[\s-]?in)\b/iu,
];

function collectText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const parts = [];
  if (payload.content) parts.push(String(payload.content));
  if (payload.referenced && payload.referenced.content) {
    parts.push(String(payload.referenced.content));
  }
  return parts.join('\n');
}

function isSpecialRequest(payload) {
  const text = collectText(payload);
  if (!text) return false;
  for (const re of SPECIAL_RE) {
    if (re.test(text)) return true;
  }
  return false;
}

function wantsFastWebhook(payload) {
  if (!payload || payload.simple !== true) return false;
  if (FULL_TRIGGERS.has(payload.trigger)) return false;
  if (isSpecialRequest(payload)) return false;
  return true;
}

/**
 * @param {{ fastConfigured: boolean, payload: object }} opts
 * @returns {'fast'|'full'}
 */
function resolveWebhookTarget({ fastConfigured, payload } = {}) {
  if (fastConfigured && wantsFastWebhook(payload)) return 'fast';
  return 'full';
}

module.exports = {
  FULL_TRIGGERS,
  collectText,
  isSpecialRequest,
  wantsFastWebhook,
  resolveWebhookTarget,
};
