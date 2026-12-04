'use strict';

/**
 * Data-protection gate: NOTHING recorded about a member is erased, and nobody
 * is opted out, unless the creator (CREATOR_ID, @Onirez) clicks "Valider" on a
 * confirmation embed that mentions him. Friends server: nobody really wants
 * their data deleted, so a chat ask or a routine call is only a *request*.
 *
 * Flow
 *   user.sh forget|optout  ->  requestDeletion()   stores a pending request,
 *       posts a public embed (content mentions the creator only) with
 *       Valider / Refuser buttons. Never deletes. optin is not gated.
 *   bridge interactionCreate  ->  handleButton()   only the creator may click.
 *       Valider runs the exact stored forget/optout once; Refuser or expiry
 *       (10 min) deletes nothing. The embed footer reflects the state.
 *   bridge timer  ->  sweepExpired()               expires + disables buttons.
 *
 * The request is a small JSON file (no message contents). The Discord token is
 * read from the environment only and is never logged. No second gateway
 * client: plain REST. Journal lines go to MOD_LOG.
 */

const fs = require('fs');
const path = require('path');
const config = require('./config');
const scope = require('./scope');
const { sanitizeMassMentions, MAX_CONTENT } = require('./lib');

const CREATOR_ID = config.CREATOR_ID;
const GUILD_ID = config.GUILD_ID;
const TTL_MS = 10 * 60 * 1000;
const TTL_LABEL = '10 min';
const MAX_PENDING = 5;
const TRIGGER_MAX_AGE_MS = 15 * 60 * 1000;
const NEEDS = 'needs_creator_confirm';
const BUTTON_RE = /^ddel:(ok|no):([a-f0-9]{8,16})$/;
const WHAT = ['all', 'notes', 'history'];
const API = 'https://discord.com/api/v10';

const STATUS_FOOTER = {
  pending: `En attente de validation d'Onirez · expire dans ${TTL_LABEL}`,
  executing: 'Validée · exécution en cours…',
  done: 'Validée et exécutée',
  refused: "Refusée · rien n'a été supprimé",
  expired: "Expirée · rien n'a été supprimé",
  failed: "Validée mais l'exécution a échoué · vérifier les journaux",
};
const STATUS_COLOR = { pending: 0xf0a020, executing: 0xf0a020, done: 0x2ecc71, refused: 0x95a5a6, expired: 0x95a5a6, failed: 0xe74c3c };

function file() { return process.env.DATA_DELETE_FILE || path.join(config.DATA_DIR, 'data_delete_requests.json'); }
function um() { return require('./usermem'); }

// ---- journal (no secrets, no message contents) ----
function ts() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function journal(line) {
  try { fs.appendFileSync(config.MOD_LOG, `${ts()} data-delete ${line}\n`); } catch { /* ignore */ }
  try { console.error(`data-delete ${line}`); } catch { /* ignore */ }
}

// ---- Discord REST (token from env only; injectable for tests) ----
let restImpl = null;
function setRest(fn) { restImpl = fn; }
async function rest(method, p, body) {
  if (restImpl) return restImpl(method, p, body);
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) return { ok: false, status: 0, data: null };
  try {
    const res = await fetch(`${API}${p}`, {
      method,
      headers: { Authorization: `Bot ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const t = await res.text();
    let data = null;
    try { data = t ? JSON.parse(t) : null; } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

// ---- storage ----
function load() { const d = scope.readJson(file(), { requests: [] }); return d && Array.isArray(d.requests) ? d : { requests: [] }; }
function save(doc) {
  const keep = doc.requests
    .filter((r) => r.status === 'pending' || r.status === 'executing' || Date.now() - (r.created_at || 0) < 7 * 24 * 3600 * 1000)
    .slice(-100);
  scope.writeJsonAtomic(file(), { requests: keep });
}
function update(id, fn) {
  return scope.withLock(file(), () => {
    const doc = load();
    const r = doc.requests.find((x) => x.id === id);
    const out = fn(r);
    save(doc);
    return out;
  });
}
function get(id) { return load().requests.find((x) => x.id === id) || null; }
function newId() { return require('crypto').randomBytes(5).toString('hex'); }

// ---- copy ----
function erasedLines(r) {
  if (r.kind === 'optout') return ['• ne plus enregistrer ses messages (opt-out)'];
  const lines = [];
  if (r.what === 'all' || r.what === 'history') lines.push('• l\'historique des messages enregistrés');
  if (r.what === 'all' || r.what === 'notes') lines.push('• les notes');
  if (r.what === 'all') lines.push('• la fiche mémoire héritée');
  return lines;
}

function buildEmbed(r) {
  const c = `<@${CREATOR_ID}>`;
  const pending = r.status === 'pending';
  const fields = [
    { name: 'Demandé par', value: r.requested_by ? `<@${r.requested_by}>` : 'non précisé', inline: true },
    { name: 'Membre concerné', value: `<@${r.user_id}>`, inline: true },
    { name: 'Ce qui serait effacé', value: erasedLines(r).join('\n') },
  ];
  if (pending) {
    fields.push({ name: 'Validation', value: `Seul ${c} peut valider ou refuser. Expire <t:${Math.floor(r.expires_at / 1000)}:R> (${TTL_LABEL}).` });
  } else if (r.status === 'done' && r.decided_by) {
    fields.push({ name: 'Validation', value: `Validée par <@${r.decided_by}>.` });
  } else if (r.status === 'refused' && r.decided_by) {
    fields.push({ name: 'Validation', value: `Refusée par <@${r.decided_by}>.` });
  }
  return {
    title: '🔒 Approbation requise',
    description: `${c}, une demande de suppression de données est en attente.\n**Rien n'est supprimé tant qu'Onirez n'a pas cliqué sur Valider.**`,
    color: STATUS_COLOR[r.status] || STATUS_COLOR.pending,
    fields,
    footer: { text: `${STATUS_FOOTER[r.status] || r.status} · ${r.id}` },
  };
}

function buildComponents(r) {
  const off = r.status !== 'pending';
  return [{ type: 1, components: [
    { type: 2, style: 3, label: 'Valider', custom_id: `ddel:ok:${r.id}`, disabled: off },
    { type: 2, style: 4, label: 'Refuser', custom_id: `ddel:no:${r.id}`, disabled: off },
  ] }];
}

/** Body of the public message. The only allowed ping is the creator. */
function buildMessage(r, replyText) {
  const body = {
    content: messageContent(replyText),
    embeds: [buildEmbed(r)],
    components: buildComponents(r),
    allowed_mentions: { parse: [], users: [CREATOR_ID] },
  };
  if (r.source_message_id) {
    body.message_reference = {
      message_id: r.source_message_id,
      channel_id: r.channel_id,
      fail_if_not_exists: false,
    };
  }
  return body;
}

async function editMessage(r) {
  if (!r.message_id || !r.channel_id) return;
  const res = await rest('PATCH', `/channels/${r.channel_id}/messages/${r.message_id}`, {
    embeds: [buildEmbed(r)], components: buildComponents(r), allowed_mentions: { parse: [] },
  });
  if (!res.ok) journal(`embed edit failed id=${r.id} status=${res.status}`);
}

// ---- request (never deletes) ----
const SNOWFLAKE = /^\d{5,30}$/;
function isId(v) { return SNOWFLAKE.test(String(v || '')); }

/** Recent recorded trigger of --by, then the target. Prefer the known channel. */
function fallbackTrigger(ids, now, channelId) {
  const triggers = (scope.readJson(config.TRIGGERS_FILE, { triggers: [] }).triggers || []);
  const find = (who, inChannel) => [...triggers].reverse().find((t) =>
    t && String(t.author_id) === String(who) && t.guild_id === GUILD_ID
    && now - (t.at || 0) <= TRIGGER_MAX_AGE_MS
    && isId(t.message_id) && isId(t.channel_id)
    && (!inChannel || String(t.channel_id) === String(inChannel))
  );
  for (const who of ids.filter(Boolean)) {
    const hit = (channelId && find(who, channelId)) || (!channelId && find(who, null));
    if (hit) return hit;
  }
  // Channel already known but no trigger in it: do not pick a message from another salon.
  if (!channelId) {
    for (const who of ids.filter(Boolean)) {
      const hit = find(who, null);
      if (hit) return hit;
    }
  }
  return null;
}
function fallbackChannel(ids, now, channelId) {
  const hit = fallbackTrigger(ids, now, channelId);
  return hit ? String(hit.channel_id) : null;
}

const PING_LINE = `<@${CREATOR_ID}> approbation requise`;
/** Neutralize @everyone / @here / role mentions in the spoken reply. */
function sanitizeReply(text) {
  return sanitizeMassMentions(String(text || '')).replace(/<@&\d+>/g, '@{rôle}').trim();
}

/** Spoken reply (optional) + the creator ping. Total content ≤ 2000. */
function messageContent(replyText) {
  const ping = PING_LINE;
  const text = sanitizeReply(replyText);
  if (!text) return ping;
  const sep = '\n\n';
  const budget = MAX_CONTENT - sep.length - ping.length;
  const body = budget <= 0 ? '' : (text.length > budget ? `${text.slice(0, Math.max(0, budget - 1))}…` : text);
  if (!body) return ping.slice(0, MAX_CONTENT);
  return `${body}${sep}${ping}`;
}

/**
 * Turn a forget/optout call into a pending request + public embed.
 * Always returns { ok:false, reason:'needs_creator_confirm', ... }: the data is
 * never touched here. `pending:true` means an embed is waiting for the creator.
 */
async function requestDeletion({ kind, userId, what = 'all', channelId = null, requestedBy = null, sourceMessageId = null, reply = null, source = 'cli', dryRun = false, now = Date.now() } = {}) {
  if (kind !== 'forget' && kind !== 'optout') throw new Error('kind must be forget or optout');
  const target = um().assertId(userId);
  if (kind === 'forget' && !WHAT.includes(what)) throw new Error('what must be all|notes|history');
  const by = requestedBy && isId(requestedBy) ? String(requestedBy) : null;
  const base = { reason: NEEDS, kind, userId: target, ...(kind === 'forget' ? { what } : {}) };

  if (dryRun) return { ok: false, ...base, dryRun: true, detail: 'dry-run: no request stored, no embed posted' };

  let chan = isId(channelId) ? String(channelId) : null;
  const trig = fallbackTrigger([by, target], now, chan);
  if (!chan) chan = trig ? String(trig.channel_id) : null;
  if (!chan) {
    journal(`refused kind=${kind} target=${target} by=${by || '-'} source=${source} no channel`);
    return { ok: false, ...base, detail: 'no guild channel to post the confirmation embed; nothing erased' };
  }
  const ch = await rest('GET', `/channels/${chan}`);
  if (!ch.ok || !ch.data || ch.data.guild_id !== GUILD_ID) {
    journal(`refused kind=${kind} target=${target} by=${by || '-'} source=${source} channel=${chan} not a guild channel`);
    return { ok: false, ...base, detail: 'channel is not a channel of the server; nothing erased' };
  }
  let src = isId(sourceMessageId) ? String(sourceMessageId) : null;
  if (!src && trig && String(trig.channel_id) === String(chan)) src = String(trig.message_id);

  const created = scope.withLock(file(), () => {
    const doc = load();
    const live = doc.requests.filter((r) => r.status === 'pending' && r.expires_at > now);
    const same = live.find((r) => r.kind === kind && r.user_id === target && (r.what || null) === (kind === 'forget' ? what : null) && r.channel_id === chan);
    if (same) return { dup: same };
    if (live.length >= MAX_PENDING) return { full: true };
    const r = {
      id: newId(), kind, user_id: target, what: kind === 'forget' ? what : null, channel_id: chan,
      requested_by: by, source_message_id: src,
      source, created_at: now, expires_at: now + TTL_MS, status: 'pending', message_id: null,
    };
    doc.requests.push(r);
    save(doc);
    return { r };
  });
  if (created.full) {
    journal(`refused kind=${kind} target=${target} too many pending requests`);
    return { ok: false, ...base, detail: 'too many pending confirmations; nothing erased' };
  }
  if (created.dup) {
    journal(`duplicate kind=${kind} target=${target} id=${created.dup.id}`);
    return { ok: false, ...base, pending: true, duplicate: true, request_id: created.dup.id, channel_id: created.dup.channel_id, message_id: created.dup.message_id, expires_at: new Date(created.dup.expires_at).toISOString(), detail: 'a confirmation is already waiting for Onirez; nothing erased' };
  }
  const r = created.r;
  const posted = await rest('POST', `/channels/${chan}/messages`, buildMessage(r, reply));
  if (!posted.ok || !posted.data || !posted.data.id) {
    update(r.id, (x) => { if (x) x.status = 'failed'; });
    journal(`embed post failed id=${r.id} status=${posted.status}`);
    return { ok: false, ...base, detail: 'confirmation embed could not be posted; nothing erased' };
  }
  update(r.id, (x) => { if (x) x.message_id = String(posted.data.id); });
  journal(`created id=${r.id} kind=${kind}${kind === 'forget' ? ` what=${what}` : ''} target=${target} by=${by || '-'} channel=${chan} ref=${src || '-'} source=${source} expires=${new Date(r.expires_at).toISOString()}`);
  return { ok: false, ...base, pending: true, request_id: r.id, channel_id: chan, message_id: String(posted.data.id), expires_at: new Date(r.expires_at).toISOString(), detail: 'confirmation embed posted for Onirez; nothing erased until he validates' };
}

// ---- execution (creator click only) ----
async function execute(r) {
  if (r.kind === 'forget') return um().forget(r.user_id, r.what || 'all', { legacyMemoryDir: config.MEMORY_DIR });
  um().setOptout(r.user_id, true);
  return { userId: r.user_id, optedOut: true };
}

/**
 * Button click (from the bridge). clickerId is the real Discord user of the
 * interaction. Returns { ok, ephemeral?, foreign?, request? }.
 */
async function handleButton({ requestId, decision, clickerId, messageId, now = Date.now() }) {
  const r0 = get(requestId);
  if (!r0) return { ok: false, ephemeral: 'Demande introuvable (expirée ou déjà purgée). Rien n\'a été supprimé.' };
  if (String(clickerId) !== CREATOR_ID) {
    journal(`click refused id=${requestId} clicker=${clickerId} not the creator`);
    return { ok: false, foreign: true, ephemeral: 'Seul Onirez peut valider ou refuser cette demande.' };
  }
  if (messageId && r0.message_id && r0.message_id !== String(messageId)) {
    return { ok: false, ephemeral: 'Ce bouton ne correspond pas à cette demande.' };
  }
  const claim = update(requestId, (r) => {
    if (!r) return { ok: false, ephemeral: 'Demande introuvable.' };
    if (r.status !== 'pending') return { ok: false, ephemeral: `Demande déjà traitée (${r.status}).` };
    if (now > r.expires_at) { r.status = 'expired'; return { ok: false, expired: true, ephemeral: `Demande expirée (${TTL_LABEL}). Rien n'a été supprimé : à redemander.`, request: { ...r } }; }
    r.status = decision === 'ok' ? 'executing' : 'refused';
    r.decided_by = String(clickerId);
    r.decided_at = now;
    return { ok: true, request: JSON.parse(JSON.stringify(r)) };
  });
  if (!claim.ok) {
    if (claim.expired) { journal(`expired on click id=${requestId}`); await editMessage(claim.request); }
    else journal(`click ignored id=${requestId} ${claim.ephemeral}`);
    return claim;
  }
  if (decision !== 'ok') {
    journal(`refused id=${requestId} by=${clickerId}; nothing erased`);
    await editMessage(claim.request);
    return claim;
  }
  journal(`validated id=${requestId} by=${clickerId} executing kind=${claim.request.kind} target=${claim.request.user_id}`);
  let result = null;
  let error = null;
  try { result = await execute(claim.request); } catch (e) { error = e && e.message ? e.message : String(e); }
  const final = update(requestId, (r) => {
    if (!r) return null;
    r.status = error ? 'failed' : 'done';
    r.executed_at = Date.now();
    if (error) r.error = String(error).slice(0, 200);
    else r.result = result && result.deleted ? { deleted: result.deleted } : (result || null);
    return JSON.parse(JSON.stringify(r));
  }) || claim.request;
  journal(`${error ? 'failed' : 'executed'} id=${requestId} kind=${final.kind} target=${final.user_id}${error ? ` error=${final.error}` : ''}`);
  await editMessage(final);
  return error ? { ok: false, ephemeral: `Échec de l'exécution : ${final.error}`, request: final } : { ok: true, request: final };
}

/** Expire overdue pending requests and disable their buttons. */
async function sweepExpired({ now = Date.now() } = {}) {
  const expired = scope.withLock(file(), () => {
    const doc = load();
    const out = [];
    for (const r of doc.requests) {
      if (r.status === 'pending' && now > r.expires_at) { r.status = 'expired'; out.push({ ...r }); }
    }
    if (out.length) save(doc);
    return out;
  });
  for (const r of expired) { journal(`expired id=${r.id} kind=${r.kind} target=${r.user_id}; nothing erased`); await editMessage(r); }
  return expired.length;
}

module.exports = {
  NEEDS, CREATOR_ID, TTL_MS, BUTTON_RE, STATUS_FOOTER,
  requestDeletion, handleButton, sweepExpired,
  buildEmbed, buildComponents, buildMessage, messageContent, get, load, setRest, file,
};
