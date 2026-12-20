'use strict';

// Voix automatique : le bot rejoint le salon vocal le plus rempli du serveur, le quitte quand plus aucun humain n'y est,
// et y revient s'il en est déplacé (exceptions du créateur, AGENTS.md). Extrait de bridge.js.
// `getGreeter()` donne le saluteur vocal (créé après, qui appelle lui aussi ce module).

const autoVoicePolicy = require('./auto_voice_policy');

const VOICE_CHANNEL_TYPE = 2;
const STAGE_CHANNEL_TYPE = 13;
const VOICE_TYPES = new Set([VOICE_CHANNEL_TYPE, STAGE_CHANNEL_TYPE]);

function createAutoVoice({
  client, log, allowedGuilds, getGreeter,
  AUTO_VOICE, AUTO_VOICE_DEBOUNCE_MS, AUTO_VOICE_RESYNC_MS, AUTO_VOICE_RETURN_MS, AUTO_VOICE_LEAVE_RETURN_MS, VOICE_GREET,
}) {
  let autoVoiceTimer = null;
  let autoVoiceInterval = null;
  const autoVoiceSyncing = new Set();
  const autoVoiceAsserted = new Map(); // guildId -> channelId asserted by this process

  function sendVoiceStateUpdate(guild, channelId) {
    if (!guild.shard) {
      throw new Error(`no shard for guild ${guild.id}`);
    }
    return guild.shard.send({
      op: 4,
      d: {
        guild_id: guild.id,
        channel_id: channelId,
        self_mute: false, // mic unmuted (approved by the creator, AGENTS.md exceptions)
        self_deaf: true,
      },
    });
  }

  function botVoiceChannelId(guild) {
    const botId = client.user?.id;
    if (!botId) return null;
    return (
      guild.voiceStates.cache.get(botId)?.channelId ||
      null
    );
  }

  function humanCountsByChannel(guild) {
    const botId = client.user?.id;
    const afkId = guild.afkChannelId || null;
    const counts = new Map();
    for (const vs of guild.voiceStates.cache.values()) {
      if (!vs.channelId) continue;
      if (afkId && vs.channelId === afkId) continue;
      if (botId && vs.id === botId) continue;
      const member = vs.member || guild.members.cache.get(vs.id);
      const user = member?.user || client.users.cache.get(vs.id);
      if (user?.bot) continue;
      const channel = guild.channels.cache.get(vs.channelId);
      if (!channel || !VOICE_TYPES.has(channel.type)) continue;
      // Creator-approved exception (AGENTS.md): every voice/stage channel counts.
      counts.set(vs.channelId, (counts.get(vs.channelId) || 0) + 1);
    }
    return { counts, afkId };
  }

  function formatVoiceCounts(guild, counts) {
    const parts = [];
    for (const [id, n] of counts) {
      const name = guild.channels.cache.get(id)?.name || 'unknown';
      parts.push(`${name}(${id}):${n}`);
    }
    return parts.join(',') || '(none)';
  }

  function pickTargetChannel(guild) {
    const { counts, afkId } = humanCountsByChannel(guild);
    const currentRaw = botVoiceChannelId(guild);
    const currentId = currentRaw && currentRaw !== afkId ? currentRaw : null;
    const currentCount = currentId ? counts.get(currentId) || 0 : 0;

    let bestCount = 0;
    for (const n of counts.values()) {
      if (n > bestCount) bestCount = n;
    }

    if (bestCount === 0) {
      return { targetId: null, targetCount: 0, currentId, currentCount, counts, afkId };
    }

    // Hysteresis: only move if another channel has strictly more humans.
    if (currentId && currentCount > 0 && currentCount === bestCount) {
      return { targetId: currentId, targetCount: currentCount, currentId, currentCount, counts, afkId };
    }

    let chosen = null;
    for (const [channelId, n] of counts) {
      if (n !== bestCount) continue;
      if (!chosen || channelId < chosen) chosen = channelId;
    }
    return { targetId: chosen, targetCount: bestCount, currentId, currentCount, counts, afkId };
  }

  const autoVoiceLastSent = new Map(); // guildId -> { channelId, at }

  function joinOrMoveVoice(guild, channel) {
    autoVoiceLastSent.set(guild.id, { channelId: channel.id, at: Date.now() });
    if (VOICE_GREET) {
      getGreeter().markJoined(guild.id, channel.id);
      Promise.resolve(getGreeter().ensureAudio(guild, channel)).catch((err) => {
        log(`voice-greet warn: ensureAudio: ${err.message}`);
        try { sendVoiceStateUpdate(guild, channel.id); } catch (e) {
          log(`auto-voice warn: op4 fallback failed: ${e.message}`);
        }
      });
      return;
    }
    sendVoiceStateUpdate(guild, channel.id);
  }

  const voiceLeaveFallbackAt = new Map(); // guildId -> ts of last REST fallback

  function leaveVoice(guild) {
    autoVoiceAsserted.delete(guild.id);
    try { getGreeter().leave(guild.id); } catch (err) {
      log(`voice-greet warn: leave: ${err.message}`);
    }
    try {
      sendVoiceStateUpdate(guild, null);
      autoVoiceLastSent.set(guild.id, { channelId: null, at: Date.now() });
    } catch (err) {
      log(`auto-voice warn: leave op4 failed guild=${guild.id}: ${err.message}`);
    }
    // A voice state left over from a previous gateway session ignores op 4 from
    // this one. When auto-voice decides to leave (nobody left in voice), fall
    // back to disconnecting the bot itself over REST (self only).
    const last = voiceLeaveFallbackAt.get(guild.id) || 0;
    if (Date.now() - last < 60_000) return;
    voiceLeaveFallbackAt.set(guild.id, Date.now());
    setTimeout(async () => {
      try {
        const headers = { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` };
        const st = await fetch(`https://discord.com/api/v10/guilds/${guild.id}/voice-states/@me`, { headers });
        if (st.status !== 200) return;
        const vs = await st.json().catch(() => null);
        if (!vs?.channel_id) return;
        const target = guild.channels.cache.get(vs.channel_id);
        if (target && autoVoiceAsserted.get(guild.id) === vs.channel_id) return;
        const res = await fetch(`https://discord.com/api/v10/guilds/${guild.id}/members/${client.user.id}`, {
          method: 'PATCH',
          headers: { ...headers, 'Content-Type': 'application/json', 'X-Audit-Log-Reason': encodeURIComponent('cûm slayer: quitte le vocal hors AGENTS (règles agents)') },
          body: JSON.stringify({ channel_id: null }),
        });
        log(`auto-voice self-disconnect REST guild=${guild.id} from=${vs.channel_id} status=${res.status}`);
      } catch (err) {
        log(`auto-voice warn: self-disconnect fallback failed guild=${guild.id}: ${err.message}`);
      }
    }, 8_000);
  }

  function syncAutoVoiceGuild(guild, reason) {
    if (autoVoiceSyncing.has(guild.id)) {
      scheduleAutoVoice(`${reason}-retry`);
      return;
    }
    autoVoiceSyncing.add(guild.id);
    try {
      const pick = pickTargetChannel(guild);
      const { targetId, targetCount, currentId, counts, afkId } = pick;
      const inChannel = currentId;

      if (reason === 'ready' || reason === 'shardReady') {
        log(
          `auto-voice snapshot guild=${guild.id} bot_in=${inChannel || 'none'} target=${targetId || 'none'} counts=${formatVoiceCounts(guild, counts)} afk=${afkId || 'none'} reason=${reason}`,
        );
      }

      const held = typeof getGreeter().heldChannel === 'function' ? getGreeter().heldChannel(guild.id) : null;
      if (held && (targetId !== held || inChannel !== held)) {
        log(`auto-voice hold guild=${guild.id} stay=${held} target=${targetId || 'none'} in=${inChannel || 'none'} reason=voice-greet`);
        return;
      }

      if (!targetId) {
        if (inChannel || autoVoiceAsserted.has(guild.id)) {
          log(
            `auto-voice leave guild=${guild.id} from=${inChannel || 'unknown'} reason=${reason} counts=${formatVoiceCounts(guild, counts)}`,
          );
          leaveVoice(guild);
        }
        return;
      }

      const vs = guild.voiceStates.cache.get(client.user?.id);
      const gatewayThere = vs?.channelId === targetId;
      const alreadyAsserted = autoVoiceAsserted.get(guild.id) === targetId;
      // Stay without a new handshake only if THIS process already asserted the
      // state. After a restart the cache can still show the old voice state,
      // and skipping the join would leave the bot silent once that expires.
      if (gatewayThere && alreadyAsserted) {
        if (VOICE_GREET) {
          const ch = guild.channels.cache.get(targetId);
          if (ch) {
            Promise.resolve(getGreeter().ensureAudio(guild, ch)).catch((err) => {
              log(`voice-greet warn: re-ensureAudio: ${err.message}`);
            });
          }
        } else if (vs && (vs.selfMute === true || vs.selfDeaf === false)) {
          log(`auto-voice re-assert mute state (mic on, deaf)  guild=${guild.id} channel=${targetId} reason=${reason}`);
          try { sendVoiceStateUpdate(guild, targetId); } catch (err) {
            log(`auto-voice warn: remute failed: ${err.message}`);
          }
        }
        return;
      }

      const last = autoVoiceLastSent.get(guild.id);
      if (!gatewayThere && last && last.channelId === targetId && Date.now() - last.at < 15_000) {
        return; // op 4 just sent, wait for the gateway VOICE_STATE_UPDATE
      }

      const channel = guild.channels.cache.get(targetId);
      if (!channel || !VOICE_TYPES.has(channel.type)) {
        log(`auto-voice skip guild=${guild.id} target=${targetId} reason=missing-or-not-voice`);
        return;
      }
      if (channel.joinable === false) {
        log(`auto-voice skip guild=${guild.id} channel=${channel.name}(${channel.id}) reason=not-joinable`);
        return;
      }

      if (inChannel && inChannel !== targetId) {
        log(
          `auto-voice move guild=${guild.id} from=${inChannel} to=${channel.name}(${channel.id}) humans=${targetCount} reason=${reason} counts=${formatVoiceCounts(guild, counts)}`,
        );
      } else if (inChannel) {
        log(
          `auto-voice re-assert guild=${guild.id} channel=${channel.name}(${channel.id}) humans=${targetCount} reason=${reason} counts=${formatVoiceCounts(guild, counts)}`,
        );
      } else {
        log(
          `auto-voice join guild=${guild.id} channel=${channel.name}(${channel.id}) humans=${targetCount} reason=${reason} counts=${formatVoiceCounts(guild, counts)}`,
        );
      }
      joinOrMoveVoice(guild, channel);
      autoVoiceAsserted.set(guild.id, targetId);
    } finally {
      autoVoiceSyncing.delete(guild.id);
    }
  }

  function syncAutoVoice(reason) {
    if (!AUTO_VOICE) return;
    if (!client.user) return;
    for (const guildId of allowedGuilds) {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) continue;
      try {
        syncAutoVoiceGuild(guild, reason);
      } catch (err) {
        log(`auto-voice error guild=${guild.id} reason=${reason}: ${err.message}`);
      }
    }
  }

  const autoVoiceReturnTimers = new Map(); // guildId -> timer

  function isBotInitiatedVoiceChange(guild, newChannelId) {
    if (autoVoicePolicy.isRecentBotVoiceCommand(autoVoiceLastSent.get(guild.id), newChannelId, Date.now())) {
      return true;
    }
    if (newChannelId && autoVoiceAsserted.get(guild.id) === newChannelId) return true;
    const held = typeof getGreeter().heldChannel === 'function' ? getGreeter().heldChannel(guild.id) : null;
    return Boolean(held && held === newChannelId);
  }

  function scheduleAutoVoiceReturn(guild, reason, delayMs = AUTO_VOICE_RETURN_MS) {
    const prev = autoVoiceReturnTimers.get(guild.id);
    if (prev) clearTimeout(prev);
    const wait = Number.isFinite(Number(delayMs)) ? Number(delayMs) : AUTO_VOICE_RETURN_MS;
    const timer = setTimeout(() => {
      autoVoiceReturnTimers.delete(guild.id);
      try {
        syncAutoVoiceGuild(guild, reason);
      } catch (err) {
        log(`auto-voice return error guild=${guild.id} reason=${reason}: ${err.message}`);
      }
    }, wait);
    if (typeof timer.unref === 'function') timer.unref();
    autoVoiceReturnTimers.set(guild.id, timer);
  }

  function handleBotVoiceDisplacement(guild, destChannelId, source) {
    if (!guild || !AUTO_VOICE) return false;
    const initiatedByBot = isBotInitiatedVoiceChange(guild, destChannelId);
    const pick = pickTargetChannel(guild);
    const destHumans = destChannelId ? (pick.counts.get(destChannelId) || 0) : 0;
    const decision = autoVoicePolicy.decideForcedBotVoice({
      initiatedByBot,
      destChannelId,
      destHumans,
      targetId: pick.targetId,
      targetHumans: pick.targetCount,
    });
    if (decision.action !== 'return') return false;
    const from = destChannelId || 'none';
    log(
      `auto-voice return scheduled guild=${guild.id} from=${from} to=${decision.targetId} humans=${pick.targetCount} reason=${decision.reason} source=${source} in_ms=${AUTO_VOICE_RETURN_MS} counts=${formatVoiceCounts(guild, pick.counts)}`,
    );
    scheduleAutoVoiceReturn(guild, decision.reason);
    return true;
  }

  function handleUserLeftVoice(guild, source) {
    if (!guild || !AUTO_VOICE) return false;
    const pick = pickTargetChannel(guild);
    const held = typeof getGreeter().heldChannel === 'function' ? getGreeter().heldChannel(guild.id) : null;
    const decision = autoVoicePolicy.decideAfterUserLeave({
      botChannelId: pick.currentId,
      currentHumans: pick.currentCount,
      targetId: pick.targetId,
      targetHumans: pick.targetCount,
      greetHoldChannelId: held,
      trigger: source === 'greet-idle' ? 'idle' : 'leave',
    });
    if (decision.action === 'hold') {
      log(
        `auto-voice return held guild=${guild.id} stay=${held} target=${decision.targetId || pick.targetId || 'none'} reason=${decision.reason} source=${source} counts=${formatVoiceCounts(guild, pick.counts)}`,
      );
      return false;
    }
    if (decision.action !== 'return') return false;
    const from = pick.currentId || 'none';
    log(
      `auto-voice return scheduled guild=${guild.id} from=${from} to=${decision.targetId} humans=${pick.targetCount} reason=${decision.reason} source=${source} in_ms=${AUTO_VOICE_LEAVE_RETURN_MS} counts=${formatVoiceCounts(guild, pick.counts)}`,
    );
    scheduleAutoVoiceReturn(guild, decision.reason, AUTO_VOICE_LEAVE_RETURN_MS);
    return true;
  }

  function scheduleAutoVoice(reason) {
    if (!AUTO_VOICE) return;
    if (autoVoiceTimer) clearTimeout(autoVoiceTimer);
    autoVoiceTimer = setTimeout(() => {
      autoVoiceTimer = null;
      try {
        syncAutoVoice(reason);
      } catch (err) {
        log(`auto-voice sync error: ${err.message}`);
      }
    }, AUTO_VOICE_DEBOUNCE_MS);
    if (typeof autoVoiceTimer.unref === 'function') autoVoiceTimer.unref();
  }

  function startAutoVoiceResync() {
    if (!AUTO_VOICE) return;
    if (autoVoiceInterval) clearInterval(autoVoiceInterval);
    autoVoiceInterval = setInterval(() => {
      try {
        syncAutoVoice('resync');
      } catch (err) {
        log(`auto-voice resync error: ${err.message}`);
      }
    }, AUTO_VOICE_RESYNC_MS);
  }

  function stopAutoVoice() {
    if (autoVoiceTimer) {
      clearTimeout(autoVoiceTimer);
      autoVoiceTimer = null;
    }
    if (autoVoiceInterval) {
      clearInterval(autoVoiceInterval);
      autoVoiceInterval = null;
    }
    for (const timer of autoVoiceReturnTimers.values()) clearTimeout(timer);
    autoVoiceReturnTimers.clear();
  }

  return {
    sendVoiceStateUpdate, botVoiceChannelId, syncAutoVoice, scheduleAutoVoice, startAutoVoiceResync, stopAutoVoice,
    handleBotVoiceDisplacement, handleUserLeftVoice, clearAsserted: () => autoVoiceAsserted.clear(),
  };
}

module.exports = { createAutoVoice };
