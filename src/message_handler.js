'use strict';
// Gestionnaire `messageCreate` du pont : filtres, déclencheurs (mention, surnom, réponse, rafale, DM), limites, puis envoi
// à la routine. Extrait de bridge.js sans changement de comportement ; le pont fournit ses outils dans `deps`.
const mediaPrefetch = require('./media_prefetch');
const scope = require('./scope');
const roast = require('./roast');
const userMem = require('./usermem');
const economy = require('./economy');
const bourse = require('./bourse');
const images = require('./images');
const lifetime = require('./lifetime');
const rafaleMod = require('./rafale');
const webhookPayload = require('./webhook_payload');
const protegeMod = require('./protege');
const ignoredChannels = require('./ignored_channels');
const onServer = require('./on_server');
const config = require('./config');

function createMessageHandler(deps) {
  const {
    client, log, debug, allowedGuilds, silence, rafaleState, botLoopGuard, botClashCap, followSessions,
    modelSwitch, modelProvenance, USERMEM_ENABLED, ALLOW_DMS, CREATOR_USER_ID, stopTypingLoop, startTypingLoop,
    channelInAgents, webhookConfigured, postWebhook, recordTrigger, isSlashResponse, tryReminder,
    maybeScheduleFollow, markTriggered, isReplyToBot, isBotMentioned, hasKeyword, hasBotAlias,
    hasExplicitMentionToken, getMessageConversation, compactMentions, compactGuildInfo, checkRateLimits,
    authorName, voiceContextOf, protegeFieldsFor, gamesFieldFor, loadUserContext, loadPrefetchedMemory, loadActiveSkills,
    logPayload, shrinkPayload, getHallOfFame,
  } = deps;

  client.on('messageCreate', async (message) => {
    // Salons ignorés (#class) : aucune réponse, la routine n'est jamais réveillée.
    if (ignoredChannels.isIgnoredChannel(message.channelId, message.channel?.parentId)) return;
    try {
      if (client.user && message.author.id === client.user.id) {
        if (!message.guildId || allowedGuilds.has(message.guildId)) modelProvenance.observe(message.id, message.channelId);
        stopTypingLoop(message.channelId);
        // Daily roast pool: humans the bot replied to in an AGENTS channel.
        const ru = message.mentions?.repliedUser;
        if (ru && !ru.bot && message.guildId && channelInAgents(message.guild, message.channelId)) {
          try { roast.recordContact(ru.id, message.channelId); } catch (err) { log(`warn: recordContact failed: ${err.message}`); }
        }
        // Light count of our own guild messages for /stats. Never trigger
        // on ourselves (return below): no webhook, no throwback, no self-reply.
        if (message.guildId && USERMEM_ENABLED && allowedGuilds.has(message.guildId) && !message.system) {
          userMem.recordMessage(message, { selfId: client.user.id }).catch((err) => log(`warn: usermem self append failed: ${err.message}`));
          try { lifetime.noteGuildMessage(message.id); } catch (err) { log(`warn: lifetime message count failed: ${err.message}`); }
        }
        if (getHallOfFame() && message.guildId && allowedGuilds.has(message.guildId) && !message.system && !isSlashResponse(message)) {
          try {
            const refId = message.reference?.messageId;
            const ref = refId ? message.channel?.messages?.cache?.get(refId) : null;
            getHallOfFame().noteBotMessage({
              id: message.id, channelId: message.channelId, channelName: message.channel?.name,
              content: message.content, at: message.createdTimestamp,
              bait: ru ? { id: ru.id, name: ref?.member?.displayName || ru.globalName || ru.username, content: ref?.content || '' } : null,
            });
          } catch (err) { log(`warn: hall of fame noteBotMessage failed: ${err.message}`); }
        }
        // Conversation follow: open/refresh a short window in this guild
        // channel. Slash responses (/stats, /fiche, /restart) do not start one.
        if (
          followSessions.enabled
          && message.guildId
          && allowedGuilds.has(message.guildId)
          && !message.system
          && !isSlashResponse(message)
          && !silence.isPaused(message.channelId)
          && !silence.isStale(message.channelId, message.reference?.messageId || message.id)
        ) {
          followSessions.noteBotReply(message.channelId);
        }
        return;
      }
      // Never react to our own output: own user id (above), or anything sent
      // through our application (interaction responses / app webhooks).
      if (client.user && (message.applicationId === client.user.id || message.webhookId === client.user.id)) return;
      if (message.system) return;
      const authorIsBot = Boolean(message.author?.bot);
      // Creator exception (AGENTS.md): other bots trigger with the same rules as
      // humans, capped by the anti-loop guard (consecutive bot replies).
      // A human message in the channel resets the streak.
      if (!authorIsBot) { botLoopGuard.noteHuman(message.channelId); botClashCap.noteHuman(message.channelId); }

      const isDm = !message.guildId;
      if (getHallOfFame() && !isDm && allowedGuilds.has(message.guildId)) {
        try {
          getHallOfFame().handleMessage({
            authorId: message.author?.id, authorIsBot, content: message.content, channelId: message.channelId,
            replyToId: message.reference?.messageId || null, replyToAuthorId: message.mentions?.repliedUser?.id || null,
          });
        } catch (err) { log(`warn: hall of fame handleMessage failed: ${err.message}`); }
      }

      if (isDm) {
        if (!ALLOW_DMS) return;
        // Channel + Message partials are required: Discord does not send
        // uncached DM channels in the READY payload.
        if (message.channel?.partial) {
          try {
            await message.channel.fetch();
          } catch (err) {
            log(`warn: failed to fetch DM channel ${message.channelId}: ${err.message}`);
            return;
          }
        }
        if (message.partial) {
          try {
            await message.fetch();
          } catch (err) {
            log(`warn: failed to fetch DM message ${message.id}: ${err.message}`);
            return;
          }
        }
        // Casino ouvert à tous les serveurs (29 déc. 2026) : l'IA, elle, reste à la maison, DM compris.
        const open = client.guilds?.cache?.some((g) => !allowedGuilds.has(g.id) && !config.CASINO_GUILDS.includes(g.id));
        if (open && !onServer.home(message.author.id)) { log(`skip outsider dm from=${message.author.id}`); return; }
        // Anyone who DMs the bot has initiated contact. Record that before
        // the webhook so the reply in this same DM is allowed. Never open a
        // DM that the user did not start.
        try { scope.recordInteraction(message.author.id, 'dm'); } catch (err) {
          log(`warn: failed to record DM interaction: ${err.message}`);
        }
      } else if (!allowedGuilds.has(message.guildId)) {
        return;
      }

      // Per-user memory: log every guild message (never DMs). Fire-and-forget.
      if (!isDm && USERMEM_ENABLED) {
        userMem.recordMessage(message, { selfId: client.user?.id }).catch((err) => log(`warn: usermem append failed: ${err.message}`));
      }
      if (!isDm) {
        try { lifetime.noteGuildMessage(message.id); } catch (err) { log(`warn: lifetime message count failed: ${err.message}`); }
      }
      // ROY en parlant (src/economy.js), payés par la banque : membres humains, un gain par minute au plus, plafonné par jour.
      if (!isDm && !authorIsBot && !message.webhookId) {
        bourse.pulse(); // le marché s'anime avec le serveur (src/bourse.js)
        try { economy.talk(message.author.id); } catch (err) { log(`warn: economy talk failed: ${err.message}`); }
      }
      // All-time media counters (guild only, cheap: no download).
      if (!isDm && (message.attachments?.size || message.embeds?.length)) {
        try {
          const imgN = images.collectImages(message).length;
          const vidN = images.collectVideos(message).length;
          if (imgN || vidN) lifetime.bumpMedia({ images: imgN, videos: vidN });
        } catch (err) {
          log(`warn: lifetime media bump failed: ${err.message}`);
        }
      }

      if (silence.isStale(message.channelId, message.id) || (authorIsBot && silence.isPaused(message.channelId))) return;

      // Rafale: while active for (channel, this bot), every message from that bot
      // triggers the routine (no mention needed, bot-loop cap bypassed), with a
      // minimum gap between triggers. Limits (2 h / 300 msgs / 10 min silence)
      // end it silently (log only: no channel message, no stop webhook).
      // /massacre: same mechanics, the target is a human (the record only matches its own target id).
      let rafaleRec = null;
      if (!isDm) {
        const rf = rafaleState.onBotMessage(message.channelId, message.author.id);
        if (rf.stopped) {
          log(`rafale auto-stop channel=${message.channelId} bot=${message.author.id} reason=${rf.stopped.reason} messages=${rf.stopped.record.bot_messages}`);
          return;
        } else if (rf.skip) {
          log(`skip rafale trigger channel=${message.channelId} bot=${message.author.id} message=${message.id} reason=${rf.skip} (one already scheduled within ${rafaleState.limits.minGapMs}ms)`);
          return;
        } else if (rf.fire) {
          if (rf.delayMs > 0) await new Promise((r) => setTimeout(r, rf.delayMs));
          rafaleRec = rafaleState.get(message.channelId);
          if (rafaleRec !== rf.record) return; // stopped or restarted while waiting
          // La cible d'un massacre devenue protégée entre-temps : on arrête net.
          if (rafaleRec.kind === rafaleMod.MASSACRE_NAME
            && protegeMod.shouldRefuseTarget({ requesterId: rafaleRec.started_by, targetId: rafaleRec.bot_id })) {
            rafaleState.stop(message.channelId, 'manual');
            log(`massacre auto-stop channel=${message.channelId} target=${message.author.id} reason=protected`);
            return;
          }
        }
      }

      // Once the consecutive bot-reply cap is hit, ignore bot authors silently
      // (no webhook, no reaction) until a human posts or the idle timer elapses.
      if (authorIsBot && !rafaleRec && botLoopGuard.isCapped(message.channelId)) {
        log(`skip bot-loop trigger=capped bot=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} reason=max ${botLoopGuard.max} consecutive bot replies`);
        return;
      }

      // Discord Agent Rules (AGENTS.md), deterministic:
      //  - inside the AGENTS category: every trigger;
      //  - elsewhere in the guild: an explicit @mention token in the content, or a
      //    reply to one of the bot's own messages (creator-approved exception).
      const inAgents = !isDm && channelInAgents(message.guild, message.channelId);
      const botRoleIds = [];
      const botRole = message.guild?.members?.me?.roles?.botRole;
      if (botRole) botRoleIds.push(botRole.id);
      for (const role of message.mentions.roles.values()) if (role.tags?.botId === client.user?.id) botRoleIds.push(role.id);
      const explicitMention = !isDm && hasExplicitMentionToken(message, botRoleIds);
      const mentioned = isBotMentioned(message, client);
      const named = hasBotAlias(message.content || '');
      const replyToBot = await isReplyToBot(message, client);
      if (rafaleRec && rafaleState.get(message.channelId) !== rafaleRec) return;
      if (silence.isStale(message.channelId, message.id) || (authorIsBot && silence.isPaused(message.channelId))) return;
      const keyword = hasKeyword(message.content || '');

      // Pre-filter (before any webhook): a bot message is forwarded only when it
      // mentions us, replies to us or names us (cum/cûm/slayer); else it is dropped.
      // Then the clash cap: 5 forwarded bot messages in a row, no human
      // in between => drop until a human speaks. Rafale bypasses both.
      if (authorIsBot && !rafaleRec && !isDm) {
        if (!scope.botAddressedToUs({ mentioned, explicitMention, replyToBot, content: message.content })) {
          debug(`drop bot reason=not_addressed_to_cum bot=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} named=${named} keyword=${keyword}`);
          return;
        }
        if (botClashCap.isCapped(message.channelId)) {
          debug(`drop bot reason=clash_cap(${botClashCap.max}) bot=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id}`);
          return;
        }
      }

      const decision = rafaleRec
        ? { trigger: 'rafale', skipped: null }
        : scope.decideTrigger({
          isDm, inAgents, explicitMention, mentioned, named, replyToBot, keyword,
        });
      const trigger = decision.trigger;
      if (!trigger) {
        const followed = maybeScheduleFollow(message, { authorIsBot, isDm });
        if (!followed && decision.skipped) {
          log(`skip out-of-scope trigger=${decision.skipped} user=${message.author.id} channel=${message.channelId} message=${message.id} reason=outside AGENTS without explicit @mention`);
        }
        return;
      }
      if (!authorIsBot && !isDm) followSessions.noteRealTrigger(message.channelId);

      if (authorIsBot && !rafaleRec) {
        const g = botLoopGuard.check(message.channelId, message.author.id);
        if (!g.ok) {
          log(`skip bot-loop trigger=${trigger} bot=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} reason=${g.reason}`);
          return;
        }
      }

      // Rafale has its own spacing (RAFALE_MIN_GAP_MS), not the per-user cooldown.
      const limit = rafaleRec ? { ok: true } : checkRateLimits(message.author.id);
      if (!limit.ok) {
        log(
          `skip trigger=${trigger} user=${message.author.id} channel=${message.channelId} message=${message.id} reason=${limit.reason}`,
        );
        return;
      }

      markTriggered(message.author.id);
      if (authorIsBot && !rafaleRec) { botLoopGuard.record(message.channelId, message.author.id); botClashCap.record(message.channelId); }
      log(
        `trigger=${trigger} user=${message.author.id} username=${message.author.username} channel=${message.channelId} message=${message.id} guild=${message.guildId || 'dm'} is_dm=${isDm} in_agents=${inAgents} author_bot=${authorIsBot}`,
      );

      if (!rafaleRec && await tryReminder(message)) {
        if (!authorIsBot) silence.resume(message.channelId);
        recordTrigger(message, trigger);
        return;
      }

      if (!webhookConfigured() && !modelSwitch.isActive()) {
        recordTrigger(message, trigger, rafaleRec);
        if (inAgents && !authorIsBot && message.author.id !== CREATOR_USER_ID) {
          try { roast.recordContact(message.author.id, message.channelId); } catch (err) { log(`warn: recordContact failed: ${err.message}`); }
        }
        log('skip webhook POST: ROUTINE_WEBHOOK_URL and/or ROUTINE_WEBHOOK_KEY missing');
        return;
      }

      // Typing first, then disk I/O and fetches, so the indicator appears immediately.
      if (!authorIsBot) silence.resume(message.channelId);
      startTypingLoop(message.channel, rafaleRec && rafaleState.signalFor(rafaleRec));
      recordTrigger(message, trigger, rafaleRec);
      if (inAgents && !authorIsBot && message.author.id !== CREATOR_USER_ID) {
        try { roast.recordContact(message.author.id, message.channelId); } catch (err) { log(`warn: recordContact failed: ${err.message}`); }
      }

      const startedAt = Date.now();
      const { content, referenced, recent, conversation } = await getMessageConversation(message);
      const fetchedAt = Date.now();
      // Photos only when the message is aimed at the bot (mention, alias, reply,
      // or DM). Never for other bots, never for ambient keyword triggers.
      const includeImages = images.shouldAttachImages({
        authorIsBot, mentioned, named, replyToBot, isDm,
      });
      // Referenced media (images/videos) stays available so a reply to an
      // earlier video can be analysed even if the current message has no media.
      const payload = {
        ...protegeFieldsFor(message, referenced),
        ...(rafaleRec ? {} : gamesFieldFor(message)),
        guild_id: message.guildId || null,
        channel_id: message.channelId,
        message_id: message.id,
        is_dm: isDm,
        in_agents: inAgents,
        author: {
          id: message.author.id,
          username: message.author.username,
          display_name: authorName(message),
          bot: authorIsBot,
          avatar_url: message.author.displayAvatarURL({ size: 1024, extension: 'png' }) || null,
        },
        content,
        recent,
        referenced,
        mentions: compactMentions(message, client.user?.id),
        guild: compactGuildInfo(message.guildId || [...allowedGuilds][0]),
        voice_ctx: voiceContextOf(message.guildId, message.author.id),
        memory: loadPrefetchedMemory(message, client.user?.id),
        users: loadUserContext(message, client.user?.id, referenced, trigger),
        skills: loadActiveSkills(),
        trigger,
      };
      if (rafaleRec) payload.rafale = rafaleState.payloadField(rafaleRec);
      // files + attachments_summary always (humans and bots). images/videos
      // stay gated on shouldAttachImages for the triggering message.
      images.withMedia(payload, message, includeImages);
      shrinkPayload(payload);
      mediaPrefetch.applyPayloadFlags(payload);
      const outgoing = rafaleRec ? webhookPayload.finalizeRafaleOutgoing(payload) : payload;
      logPayload(outgoing, startedAt, fetchedAt);

      // No routine accepted the message: nothing will be posted, stop "is typing".
      if (!(await postWebhook(outgoing, conversation, rafaleRec))) stopTypingLoop(message.channelId);
    } catch (err) {
      stopTypingLoop(message.channelId);
      log(`messageCreate handler error: ${err.message}`);
    }
  });
}

module.exports = { createMessageHandler };
