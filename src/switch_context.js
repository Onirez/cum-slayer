'use strict';

const HISTORY_LIMIT = 24;
const MAX_QUOTED_MESSAGES = 3;

function compareIds(a, b) {
  return a.length - b.length || a.localeCompare(b);
}

async function loadSwitchConversation(message, log = () => {}) {
  const { channel, channelId } = message;
  const isLocalMessage = (entry) => entry?.id && entry.channelId === channelId && !entry.system;
  let recent = [];
  try {
    const fetched = await channel.messages.fetch({ limit: HISTORY_LIMIT, before: message.id, cache: false });
    recent = [...fetched.values()]
      .filter((entry) => isLocalMessage(entry) && compareIds(entry.id, message.id) < 0)
      .sort((a, b) => compareIds(a.id, b.id))
      .slice(-HISTORY_LIMIT);
  } catch (err) {
    log(`warn: failed to fetch switch history in channel ${channelId}: ${err.message}`);
  }

  const byId = new Map(recent.map((entry) => [entry.id, entry]));
  const quoted = [];
  let current = message;
  while (quoted.length < MAX_QUOTED_MESSAGES) {
    const ref = current.reference;
    if (!ref?.messageId || (ref.channelId && ref.channelId !== channelId) || compareIds(ref.messageId, current.id) >= 0) break;
    try {
      const earlier = byId.get(ref.messageId) ?? await channel.messages.fetch({ message: ref.messageId, cache: false });
      if (!isLocalMessage(earlier) || earlier.id !== ref.messageId) break;
      quoted.unshift(earlier);
      current = earlier;
    } catch { break; }
  }

  return { recent, referenced: quoted.at(-1) ?? null, replyChain: quoted.slice(0, -1) };
}

module.exports = { loadSwitchConversation };
