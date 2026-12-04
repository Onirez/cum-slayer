'use strict';

const { ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { isCreator } = require('./restart');
const { snowflakeMs } = require('./lib');
const { createModelProvenanceStore } = require('./model_provenance_store');
const { SNOWFLAKE, actReceipt, toolReceipt } = require('./model_provenance_receipt');

const COMMAND_NAME = 'modele-message';
const MESSAGE_PATH = /^\/channels\/(\d{17,20}|@me)\/(\d{17,20})\/(\d{17,20})$/;
const DISCORD_HOST = /^(?:(?:canary|ptb)\.)?discord(?:app)?\.com$/;
const READ_HISTORY = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
const ROUTINE_TTL_MS = 15 * 60 * 1000;

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Vérifier en privé le modèle utilisé pour un message du bot',
    dm_permission: false,
    options: [{
      name: 'message',
      description: 'Lien Discord du message ou ID dans le salon actuel',
      type: 3,
      required: true,
    }],
  };
}

function messageTarget(value, guildId, channelId) {
  const text = value.trim().replace(/^<(.+)>$/, '$1');
  if (SNOWFLAKE.test(text)) return { channelId, messageId: text };
  const url = URL.parse(text);
  if (!url || url.protocol !== 'https:' || !DISCORD_HOST.test(url.hostname)
    || url.username || url.password || url.port) return null;
  const match = MESSAGE_PATH.exec(url.pathname);
  if (!match || (match[1] !== guildId && match[1] !== '@me')) return null;
  return { channelId: match[2], messageId: match[3], dm: match[1] === '@me' };
}

function routineKey(channelId, sourceId, interactionId) {
  if (interactionId) return `interaction:${interactionId}`;
  if (sourceId) return `reply:${channelId}:${sourceId}`;
  return `standalone:${channelId}`;
}

function createModelProvenance({ creatorId, isWhitelisted = () => false, file, log = () => {} }) {
  const pendingRoutine = new Map();
  let store;
  const getStore = () => (store ??= createModelProvenanceStore({ file }));

  function save(channelId, ids, details) {
    try {
      for (const id of ids) getStore().save(id, { channelId, createdAt: snowflakeMs(id), ...details });
    } catch {
      log('model-provenance storage write failed');
    }
  }

  function record({ channelId, requestedModel, model, provider, usage, result }) {
    const receipt = actReceipt(result, channelId);
    if (!receipt || receipt.channelId !== channelId) return;
    const cleanModel = (value) => typeof value === 'string' && /^[\w./:~-]{1,120}$/.test(value) ? value : null;
    const cleanProvider = typeof provider === 'string' && /^[\p{L}\p{N} ()+_.\/-]{1,100}$/u.test(provider) ? provider : null;
    const tokens = (n) => Number.isSafeInteger(n) && n >= 0 ? n : null;
    save(channelId, receipt.ids, {
      source: 'openrouter', requestedModel: cleanModel(requestedModel), model: cleanModel(model), provider: cleanProvider,
      inputTokens: tokens(usage?.prompt_tokens), outputTokens: tokens(usage?.completion_tokens),
    });
  }

  function observe(messageId, channelId) {
    if (SNOWFLAKE.test(messageId) && SNOWFLAKE.test(channelId)) save(channelId, [messageId], { source: 'discord' });
  }

  function noteRoutine(payload, route) {
    const now = Date.now();
    for (const [key, record] of pendingRoutine) {
      if (record.until > now && pendingRoutine.size < 1000) break;
      pendingRoutine.delete(key);
    }
    const key = routineKey(payload.channel_id, payload.message_id, payload.interaction_id);
    pendingRoutine.set(key, { channelId: payload.channel_id, route, until: now + ROUTINE_TTL_MS });
  }

  function recordTool(packet) {
    const receipt = toolReceipt(packet);
    if (!receipt) return;
    const { channelId, ids, sourceId, interactionId } = receipt;
    const route = pendingRoutine.get(routineKey(channelId, sourceId, interactionId));
    const fromGrok = route?.channelId === channelId && route.until >= Date.now();
    save(channelId, ids, fromGrok
      ? { source: 'grok', model: 'Grok', route: route.route }
      : { source: 'tool', route: packet.tool });
  }

  async function handleCommand(interaction, guildAllowed) {
    const respond = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!guildAllowed || !interaction.guild) return respond('Serveur non autorisé.');
    const userId = interaction.user?.id;
    if (!isCreator(userId, creatorId) && !isWhitelisted(userId)) {
      return respond('Cette commande est réservée au créateur et aux membres de la liste blanche.');
    }
    const target = messageTarget(interaction.options.getString('message', true), interaction.guildId, interaction.channelId);
    if (!target) return respond('Colle un lien Discord de ce serveur ou de ton DM avec le bot, ou utilise un ID du salon actuel.');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const finish = (content) => interaction.editReply({ content, allowedMentions: { parse: [] } });
    const unavailable = 'Ce message est introuvable ou inaccessible.';
    let message;
    try {
      const channel = target.dm
        ? await interaction.client.channels.fetch(target.channelId, { force: true })
        : await interaction.guild.channels.fetch(target.channelId, { force: true });
      if (!channel?.messages) return finish(unavailable);
      if (target.dm) {
        if (channel.type !== ChannelType.DM || channel.recipient?.id !== interaction.user.id) return finish(unavailable);
      } else {
        const permissions = channel.permissionsFor?.(interaction.user.id);
        if (channel.guildId !== interaction.guildId || !permissions?.has(READ_HISTORY)) return finish(unavailable);
        if (channel.type === ChannelType.PrivateThread && target.channelId !== interaction.channelId
          && !permissions.has(PermissionFlagsBits.ManageThreads)) {
          const member = await channel.members.fetch({ member: interaction.user.id, force: true, cache: false });
          if (!member) return finish(unavailable);
        }
      }
      message = await channel.messages.fetch({ message: target.messageId, force: true, cache: false });
    } catch {
      return finish(unavailable);
    }

    if (!interaction.client.user || message.author?.id !== interaction.client.user.id) return finish('Ce message vient d’un autre auteur.');
    let origin;
    try {
      origin = getStore().get(message.id);
    } catch {
      return finish('Le journal de provenance est temporairement indisponible.');
    }
    if (!origin || origin.channelId !== target.channelId) return finish('Ce message est antérieur à la collecte ou a été envoyé pendant une indisponibilité du journal.');

    const lines = [`**Message** \`${message.id}\` · <t:${Math.floor(origin.createdAt / 1000)}:F>`];
    if (origin.source === 'openrouter') {
      lines.push('**Source** OpenRouter');
      lines.push(`**Modèle indiqué par OpenRouter** ${origin.model ? `\`${origin.model}\`` : 'Indisponible'}`);
      if (origin.requestedModel && origin.requestedModel !== origin.model) lines.push(`**Modèle demandé** \`${origin.requestedModel}\``);
      if (origin.provider) lines.push(`**Fournisseur** \`${origin.provider}\``);
      if (origin.inputTokens != null && origin.outputTokens != null) {
        lines.push(`**Tokens** ${origin.inputTokens} en entrée · ${origin.outputTokens} en sortie`);
      }
    } else if (origin.source === 'grok') {
      lines.push('**Modèle** Grok');
      lines.push(`**Source** Routine Grok ${origin.route === 'fast' ? 'rapide' : 'complète'}`);
    } else {
      lines.push(origin.source === 'tool' ? `**Source** Outil Discord \`${origin.route}\`` : '**Source** Envoi du bot observé sur Discord');
      lines.push('**Détail du modèle** Indisponible sur ce parcours');
    }
    if (message.editedTimestamp && origin.source === 'openrouter') lines.push('La provenance concerne la version envoyée à l’origine.');
    return finish(lines.join('\n'));
  }

  return { record, observe, noteRoutine, recordTool, handleCommand, close: () => store?.close() };
}

module.exports = { COMMAND_NAME, commandPayload, createModelProvenance };
