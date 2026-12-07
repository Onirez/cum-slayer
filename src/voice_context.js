'use strict';

// Aide pour « déplace-moi dans le vocal en dessous » : le payload dit dans quel vocal
// est l'auteur et quels vocaux sont juste au-dessus et en dessous, dans l'ordre de la
// liste des salons du serveur (catégories dans l'ordre, salons dans l'ordre).

const VOICE_TYPES = new Set([2, 13]); // vocal, scène
const MAX_ORDER = 30;
const HINT = '« en dessous », « le suivant » = below ; « au-dessus », « le précédent » = above. Déplacer = action move_voice {user_id, channel_id}.';

function trim(name) {
  const s = String(name || '');
  return s.length > 32 ? `${s.slice(0, 31)}…` : s;
}

const slim = (c) => (c ? { id: c.id, name: trim(c.name) } : null);

// Vocaux et scènes dans l'ordre d'affichage : hors catégorie d'abord, puis catégorie par catégorie.
function orderedVoiceChannels(channels) {
  const all = [...channels];
  const byId = new Map(all.map((c) => [c.id, c]));
  const pos = (c) => Number(c.rawPosition ?? c.position ?? 0);
  const categoryPos = (c) => {
    const parent = c.parentId ? byId.get(c.parentId) : null;
    return parent ? pos(parent) : -1;
  };
  return all
    .filter((c) => VOICE_TYPES.has(c.type))
    .sort((a, b) => (categoryPos(a) - categoryPos(b)) || (pos(a) - pos(b)) || String(a.id).localeCompare(String(b.id)));
}

// channels : liste de salons {id,name,type,parentId,rawPosition} ; voiceStates : liste {id,channelId}.
function voiceContextFor({ channels, voiceStates, userId } = {}) {
  const order = orderedVoiceChannels(channels || []);
  const mine = (voiceStates || []).find((v) => String(v.id) === String(userId));
  const ctx = { in_voice: Boolean(mine && mine.channelId), hint: HINT, order: order.slice(0, MAX_ORDER).map(slim) };
  if (!ctx.in_voice) return ctx;
  const i = order.findIndex((c) => c.id === mine.channelId);
  if (i === -1) return ctx;
  ctx.channel = slim(order[i]);
  ctx.below = slim(order[i + 1]);
  ctx.above = slim(order[i - 1]);
  return ctx;
}

module.exports = { voiceContextFor, orderedVoiceChannels, HINT };
