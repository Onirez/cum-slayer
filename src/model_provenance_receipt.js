'use strict';

const SNOWFLAKE = /^\d{17,20}$/;
const POSTED_REPLY = /^posted reply id=(\d{17,20}) channel=(\d{17,20}) ref=(\d{17,20})$/;
const POSTED_SEND = /^posted message ids=(\d{17,20}(?:,\d{17,20})*) channel=(\d{17,20})$/;
const POSTED_DM = /^posted dm ids=(\d{17,20}(?:,\d{17,20})*) user=(\d{17,20}) channel=(\d{17,20})$/;
const POSTED_EMBED = /^posted embed id=(\d{17,20}) channel=(\d{17,20})$/;

function isId(value) {
  return typeof value === 'string' && SNOWFLAKE.test(value);
}

function lastSuccessfulLine(result) {
  if (result?.status !== 0 || result.timedOut || typeof result.stdout !== 'string') return '';
  const stdout = result.stdout.trimEnd();
  return stdout.slice(stdout.lastIndexOf('\n') + 1);
}

function receipt(channelId, ids, sourceId = null, interactionId = null) {
  if (!isId(channelId) || !Array.isArray(ids) || !ids.length || !ids.every(isId)) return null;
  if ((sourceId !== null && !isId(sourceId)) || (interactionId !== null && !isId(interactionId))) return null;
  return { channelId, ids, sourceId, interactionId };
}

function actReceipt(result, channelIdFallback) {
  let report;
  try { report = JSON.parse(lastSuccessfulLine(result)); } catch { return null; }
  if (report?.ok !== true || report.dryRun !== false) return null;

  const { channelId, sourceId, interactionId } = report.delivery ?? {};
  const reply = report.results?.reply;
  if (Array.isArray(reply)) {
    if (interactionId != null) return null;
    return receipt(channelId ?? channelIdFallback, reply, sourceId ?? null);
  }
  if (!reply || (channelId != null && channelId !== reply.channelId) || sourceId != null) return null;
  return receipt(reply.channelId, [reply.messageId], null, interactionId ?? null);
}

function embedMatches(args, channelId) {
  let targetChannel;
  let targetUser;
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--channel-id') targetChannel = args[i + 1];
    if (args[i] === '--user-id') targetUser = args[i + 1];
  }
  return targetUser == null ? targetChannel === channelId : targetChannel == null && isId(targetUser);
}

function toolReceipt({ tool, args = [], result }) {
  if (tool === 'act') return actReceipt(result);
  if (!Array.isArray(args) || args[0] === '--dry-run') return null;
  const line = lastSuccessfulLine(result);
  if (tool === 'reply') {
    const match = POSTED_REPLY.exec(line);
    if (match && args[0] === match[2] && args[1] === match[3]) return receipt(match[2], [match[1]], match[3]);
  } else if (tool === 'send') {
    const match = POSTED_SEND.exec(line);
    if (match && args[0] === match[2]) return receipt(match[2], match[1].split(','));
  } else if (tool === 'dm') {
    const match = POSTED_DM.exec(line);
    if (match && args[0] === match[2]) return receipt(match[3], match[1].split(','));
  } else if (tool === 'embed') {
    const match = POSTED_EMBED.exec(line);
    if (match && embedMatches(args, match[2])) return receipt(match[2], [match[1]]);
  }
  return null;
}

module.exports = { SNOWFLAKE, actReceipt, toolReceipt };
