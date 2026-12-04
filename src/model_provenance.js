'use strict';

const { ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { isCreator } = require('./restart');

const COMMAND_NAME = 'modele-message';
const SNOWFLAKE = /^\d{17,20}$/;
const MESSAGE_PATH = /^\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})$/;
const DISCORD_HOST = /^(?:(?:canary|ptb)\.)?discord(?:app)?\.com$/;
const READ_HISTORY = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Vérifier en privé le modèle utilisé pour un message du bot',
    dm_permission: false,
    options: [{
      name: 'message',
      description: 'Lien Discord du message ou son ID dans le salon actuel',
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
  if (!match || match[1] !== guildId) return null;
  return { channelId: match[2], messageId: match[3] };
}

function postedIds(result) {
  if (!result || result.status !== 0 || result.timedOut || typeof result.stdout !== 'string') return [];
  try {
    const report = JSON.parse(result.stdout.trimEnd().split('\n').at(-1));
    const ids = report?.results?.reply;
    return report?.ok === true && report.dryRun === false && Array.isArray(ids)
      ? ids.filter((id) => typeof id === 'string' && SNOWFLAKE.test(id))
      : [];
  } catch {
    return [];
  }
}

function createModelProvenance({ creatorId, maxEntries = 1000 }) {
  const replies = new Map();

  function record({ channelId, requestedModel, model, provider, result }) {
    // Keep only bot reply IDs and safe metadata from the completion envelope.
    const cleanModel = (value) => typeof value === 'string' && /^[\w./:~-]{1,120}$/.test(value) ? value : null;
    const cleanProvider = typeof provider === 'string' && /^[\p{L}\p{N} ()+_.\/-]{1,100}$/u.test(provider) ? provider : null;
    for (const id of postedIds(result)) {
      if (replies.has(id)) continue;
      replies.set(id, { channelId, requestedModel: cleanModel(requestedModel), model: cleanModel(model), provider: cleanProvider });
      if (replies.size > maxEntries) replies.delete(replies.keys().next().value);
    }
  }

  async function handleCommand(interaction, guildAllowed) {
    const respond = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!guildAllowed || !interaction.guild || !isCreator(interaction.user?.id, creatorId)) {
      return respond('Seul le créateur peut vérifier la provenance des messages sur ce serveur.');
    }
    const target = messageTarget(interaction.options.getString('message', true), interaction.guildId, interaction.channelId);
    if (!target) return respond('Colle un lien de message de ce serveur ou un ID du salon actuel.');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const finish = (content) => interaction.editReply({ content, allowedMentions: { parse: [] } });
    const unavailable = 'Ce message est introuvable ou inaccessible.';
    let message;
    try {
      const channel = await interaction.guild.channels.fetch(target.channelId, { force: true });
      const permissions = channel?.permissionsFor?.(interaction.user.id);
      if (channel?.guildId !== interaction.guildId || !channel.messages || !permissions?.has(READ_HISTORY)) {
        return finish(unavailable);
      }
      if (channel.type === ChannelType.PrivateThread && target.channelId !== interaction.channelId
        && !permissions.has(PermissionFlagsBits.ManageThreads)) {
        const member = await channel.members.fetch({ member: interaction.user.id, force: true, cache: false });
        if (!member) return finish(unavailable);
      }
      message = await channel.messages.fetch({ message: target.messageId, force: true, cache: false });
    } catch {
      return finish(unavailable);
    }

    if (!interaction.client.user || message.author?.id !== interaction.client.user.id) return finish('Ce message vient d’un autre auteur.');
    const origin = replies.get(message.id);
    if (!origin || origin.channelId !== target.channelId) return finish('Provenance inconnue pour ce message.');

    const lines = ['**Source** OpenRouter'];
    lines.push(`**Modèle indiqué par OpenRouter** ${origin.model ? `\`${origin.model}\`` : 'Indisponible'}`);
    if (origin.requestedModel && origin.requestedModel !== origin.model) lines.push(`**Modèle demandé** \`${origin.requestedModel}\``);
    if (origin.provider) lines.push(`**Fournisseur** \`${origin.provider}\``);
    if (message.editedTimestamp) lines.push('La provenance concerne la version envoyée à l’origine.');
    return finish(lines.join('\n'));
  }

  return { record, handleCommand };
}

module.exports = { COMMAND_NAME, commandPayload, createModelProvenance };
