'use strict';

const { snowflakeMs } = require('./lib');
const { isCreator } = require('./restart');

const COMMAND_NAME = 'silence';

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Arrête la conversation du bot dans ce salon (créateur uniquement).',
    type: 1,
    dm_permission: false,
  };
}

async function handleCommand(interaction, { guildAllowed, creatorId, stop }) {
  if (!guildAllowed || !interaction.channelId || !isCreator(interaction.user?.id, creatorId)) {
    return interaction.reply({ content: 'Seul le créateur peut utiliser /silence sur le serveur autorisé.', flags: 64 });
  }
  stop(interaction.channelId);
  return interaction.reply({ content: 'Conversation arrêtée dans ce salon.', flags: 64 });
}

class ConversationSilence {
  constructor() {
    this.stops = new Map();
    this.active = new Map();
  }

  stop(channelId, at = Date.now()) {
    this.stops.set(channelId, { at, paused: true });
    const active = this.active.get(channelId);
    this.active.delete(channelId);
    active?.controller.abort();
  }

  resume(channelId) {
    const stop = this.stops.get(channelId);
    if (stop) stop.paused = false;
  }

  isPaused(channelId) {
    return this.stops.get(channelId)?.paused === true;
  }

  isStale(channelId, messageId) {
    const stop = this.stops.get(channelId);
    if (!stop) return false;
    const at = snowflakeMs(messageId);
    return at !== null && at <= stop.at;
  }

  blocksDelivery(channelId, sourceId) {
    return sourceId ? this.isStale(channelId, sourceId) : this.isPaused(channelId);
  }

  watch(channelId) {
    let active = this.active.get(channelId);
    if (!active) {
      active = { controller: new AbortController(), count: 0 };
      this.active.set(channelId, active);
    }
    active.count++;
    return {
      signal: active.controller.signal,
      finish: () => {
        active.count--;
        if (active.count === 0 && this.active.get(channelId) === active) this.active.delete(channelId);
      },
    };
  }
}

/**
 * Channel of an act whose JSON posts nothing (reply and react both null, no
 * files, no server action): the routine chose to stay silent, so the
 * "is typing" indicator must stop. Returns the channel id or null.
 */
function silentActChannel(stdin) {
  let body;
  try { body = JSON.parse(stdin); } catch { return null; }
  if (!body || !body.channel_id || body.interaction_id) return null;
  const empty = (v) => v === null || v === undefined || v === '';
  const none = (v) => !Array.isArray(v) || v.length === 0;
  if (!empty(body.reply) || !empty(body.react) || !none(body.files) || !none(body.actions)) return null;
  return String(body.channel_id);
}

function toolTarget(tool, args, stdin) {
  if (tool === 'act') {
    let body;
    try { body = JSON.parse(stdin); } catch { return null; }
    // Interaction follow-ups (such as /fiche) have their own delivery path.
    if (!body?.channel_id || body.interaction_id) return null;
    return { channelId: String(body.channel_id), sourceId: body.message_id, ...(body.rafale_start ? { rafaleStart: body.rafale_start } : {}) };
  }
  const toolArgs = args[0] === '--dry-run' ? args.slice(1) : args;
  if (tool === 'reply' || tool === 'react') {
    return { channelId: String(toolArgs[0] || ''), sourceId: toolArgs[1] };
  }
  if (tool === 'send') return { channelId: String(toolArgs[0] || '') };
  if (tool === 'embed') {
    for (let i = 0; i < toolArgs.length; i += 2) {
      if (toolArgs[i] === '--channel-id') return { channelId: String(toolArgs[i + 1] || '') };
    }
  }
  return null;
}

module.exports = { COMMAND_NAME, commandPayload, handleCommand, ConversationSilence, toolTarget, silentActChannel };
