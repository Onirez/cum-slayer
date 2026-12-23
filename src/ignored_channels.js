'use strict';
// Salons où cûm slayer ne répond jamais (ni mention, ni réponse, ni mot-clé, ni rafale, ni follow).
// IGNORED_CHANNEL_IDS (liste séparée par des virgules) remplace la valeur par défaut (#class du Royaume).
const DEFAULT_IGNORED = ['1585266254061633608'];

function parseList(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_IGNORED.slice();
  return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
}

const IGNORED = new Set(parseList(process.env.IGNORED_CHANNEL_IDS));

// Vrai si le salon (ou le salon parent d'un fil) est ignoré.
function isIgnoredChannel(channelId, parentId, set = IGNORED) {
  return (!!channelId && set.has(String(channelId))) || (!!parentId && set.has(String(parentId)));
}

module.exports = { isIgnoredChannel, parseList, DEFAULT_IGNORED, IGNORED };
