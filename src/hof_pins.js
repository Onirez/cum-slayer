'use strict';

const { MessageType } = require('discord.js');
const { scrub, sensitiveReason } = require('./usermem');

const ID = /^\d{5,30}$/;
const LAUGHTER = new Set(['😂', '🤣', '😆', '😹']);
const RIDDLE = /^(?:blague(?: du jour)?\s*:|devinette\s*:|qu['’]est-ce qui\b|comment appelle-t-on\b|quelle est la différence entre\b|que dit\b)/i;
const KNOCK = /^toc[ -]toc[.!…,:\s]+qui est là\s*$/i;
const WHY = /^pourquoi\b/i;
const BECAUSE = /^parce qu(?:e\b|['’])/i;
const WHY_OTHERWISE = /^parce que sinon\b/i;
const MEDIA_LABEL = 'Blague en image ou pièce jointe. À voir sur Discord.';

function withoutLinks(text) {
  return String(text ?? '')
    .replace(/https?:\/\/[^\s<>]+/gi, '[lien]')
    .replace(/<[@#][!&]?\d+>/g, '[mention]')
    .replace(/<a?:([\w-]+):\d+>/g, ':$1:');
}

function explicitJoke(text) {
  const questionEnd = text.indexOf('?');
  if (questionEnd < 4 || questionEnd > 220) return false;
  const question = scrub(text.slice(0, questionEnd));
  const tail = text.slice(questionEnd + 1);
  const answer = scrub(tail).replace(/^[-—–]\s*/, '');
  if (answer.length < 2 || answer.length > 220) return false;
  return KNOCK.test(question) || RIDDLE.test(question) || (WHY.test(question)
    && (WHY_OTHERWISE.test(answer) || (/^[ \t]*(?:\r?\n|[-—–])/.test(tail) && BECAUSE.test(answer))));
}

function strongLaughter(message) {
  return (message.reactions || []).some((reaction) => {
    if (reaction.emoji?.id || !LAUGHTER.has(reaction.emoji?.name)) return false;
    // One account can react normally and with a super reaction to the same emoji.
    const counts = reaction.count_details;
    const count = counts ? Math.max(counts.normal || 0, counts.burst || 0) : reaction.count;
    return count >= 2;
  });
}

function describe(message, pinnedAt, channel, isOptedOut) {
  if (message.pinned === false || !ID.test(message.author?.id || '') || isOptedOut(message.author.id)) return null;
  if (message.type !== MessageType.Default && message.type !== MessageType.Reply) return null;
  const content = withoutLinks(message.content);
  if (sensitiveReason(content)) return null;
  const clean = scrub(content);
  const media = message.attachments?.length || message.embeds?.length || message.sticker_items?.length;
  const at = Date.parse(message.timestamp);
  if ((!clean || clean === '[lien]') && !media) return null;
  if (!Number.isFinite(at)) throw new Error('invalid Discord message timestamp');
  const name = scrub(withoutLinks(message.author.global_name || message.author.username));
  return {
    entry: { id: message.id, authorId: message.author.id, authorName: name && !sensitiveReason(name) ? name.slice(0, 80) : 'Auteur',
      content: clean && clean !== '[lien]' ? clean.slice(0, 500) : MEDIA_LABEL, at, pinnedAt, channelName: channel.name },
    isJoke: explicitJoke(content),
  };
}

async function scanChannel(rest, channel, isOptedOut, reviewedPins) {
  const entries = [];
  const seen = new Set();
  let before;
  for (;;) {
    const query = new URLSearchParams({ limit: '50' });
    if (before) query.set('before', before);
    const page = await rest.get(`/channels/${channel.id}/messages/pins`, { query });
    if (!Array.isArray(page?.items) || typeof page.has_more !== 'boolean') throw new Error('invalid Discord pin page');
    for (const { message, pinned_at: pinnedAt } of page.items) {
      if (!ID.test(message?.id || '') || message.channel_id !== channel.id || !Number.isFinite(Date.parse(pinnedAt))) {
        throw new Error('invalid Discord pin item');
      }
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      const time = Date.parse(pinnedAt);
      const pin = describe(message, time, channel, isOptedOut);
      if (!pin) continue;
      if (pin.isJoke || reviewedPins.get(message.id) === (message.edited_timestamp || message.timestamp)) {
        entries.push(pin.entry);
        continue;
      }

      // The pins endpoint does not include reactions. Fetch only unresolved candidates.
      let full;
      try {
        full = await rest.get(`/channels/${channel.id}/messages/${message.id}`);
      } catch (error) {
        if (error.code === 10008) continue; // Already deleted since the pin page was read.
        throw error;
      }
      if (full?.id !== message.id || full.channel_id !== channel.id) throw new Error('invalid Discord pin message');
      const current = describe(full, time, channel, isOptedOut);
      if (current && (current.isJoke || strongLaughter(full))) entries.push(current.entry);
    }

    if (!page.has_more) return entries;
    const next = page.items.at(-1)?.pinned_at;
    if (!next || (before && Date.parse(next) >= Date.parse(before))) throw new Error('Discord pin cursor did not advance');
    before = next;
  }
}

/** Snapshot pins in channels the bridge has already verified are in AGENTS. */
async function syncPinnedJokes({ rest, channels, hallOfFame, reviewedPins = new Map(), isOptedOut = () => false, log = () => {} }) {
  for (const channel of channels) {
    if (!ID.test(channel.id || '')) continue;
    try {
      const entries = await scanChannel(rest, channel, isOptedOut, reviewedPins);
      await hallOfFame.replacePinnedJokes(channel.id, entries);
    } catch {
      log(`Hall of Fame pin scan failed for channel ${channel.id}`);
    }
  }
}

module.exports = { syncPinnedJokes };
