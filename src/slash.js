'use strict';

/**
 * Guild slash commands other than /restart: /stats (local PNG, no AI),
 * /fiche (AI portrait via the routine webhook), and /memoire (self-service
 * view of one's own usermem notes + history, with local forget). /classement
 * was retired and is unregistered at startup (RETIRED_COMMANDS).
 *
 * Interaction tokens are stored on disk so act.sh can follow up a deferred
 * /fiche. The token is never logged, never put in a webhook payload, and
 * never returned to the routine.
 */

const fs = require('fs');
const path = require('path');
const { sanitizeMassMentions, allowedMentions } = require('./lib');
const dataIo = require('./data_io');
const pgStore = require('./pg_store');

let DATA_DIR;
try { DATA_DIR = require('./config').DATA_DIR; } catch { DATA_DIR = path.join(__dirname, 'data'); }

const STATS = 'stats';
const FICHE = 'fiche';
const RETIRED_COMMANDS = ['classement'];
const STATS_COOLDOWN_MS = 30_000;
const FICHE_COOLDOWN_MS = 60_000;
const FICHE_HOURLY_MAX = 20;
const FICHE_HOURLY_MS = 60 * 60 * 1000;
const INTERACTION_TTL_MS = 14 * 60 * 1000; // Discord tokens last 15 min; drop a bit early
const FICHE_HINT = 'Portrait rôti et court, style trash, pour un membre OU un bot (y compris cûm slayer). Uniquement à partir des notes, messages publics, et de target.member (pseudo, date d\'arrivée, rôles, statut) s\'il est fourni. Si les logs sont minces, écris quand même une fiche avec ce que tu as, sans inventer, sans en faire une fiche technique. Interdit : vrai nom, adresse, école, boulot, santé, ou toute donnée sensible. Ne récite pas les logs, transforme-les en fiche. author = la personne qui a demandé, target / users.author = la cible.';

const NO_DATA_REPLY = 'Rien sur lui, il est trop insignifiant.';
const BOT_REPLY = "Je fais pas la bio d'un bot, ça m'intéresse pas.";
const COOLDOWN_STATS = 'Doucement, les stats vont pas s\'évaporer. Réessaie dans 30 secondes.';
const STATS_BUSY = 'Je suis déjà en train de dessiner des stats, réessaie dans un instant.';
const STATS_ERROR = 'J\'ai raté le dessin des stats. Réessaie plus tard.';
const COOLDOWN_FICHE = 'Doucement, une fiche à la fois.';
const HOURLY_FICHE = "J'ai déjà fait mon quota de biographies. Réessaie plus tard.";
const MEMOIRE = 'memoire';
const MEMOIRE_COOLDOWN_MS = 10_000;
const COOLDOWN_MEMOIRE = 'La mémoire ne bouge pas si vite. Réessaie dans quelques secondes.';
const MEMOIRE_NOTHING = 'Il n\'y avait rien à effacer.';

const cooldowns = new Map(); // `${command}:${userId}` -> ts
const ficheHourly = []; // timestamps of AI-bound /fiche

function ixPath() {
  return process.env.SLASH_IX_FILE || path.join(DATA_DIR, 'slash-ix.json');
}

function statsPayload() {
  return {
    name: STATS,
    description: 'Infographie des stats du serveur, calculée en direct (local, sans IA).',
    type: 1,
    dm_permission: false,
  };
}

function fichePayload() {
  return {
    name: FICHE,
    description: 'Portrait rôti d\'un membre ou d\'un bot, d\'après sa mémoire publique et sa fiche serveur (IA).',
    type: 1,
    dm_permission: false,
    options: [
      {
        type: 6, // USER
        name: 'membre',
        description: 'Le membre ou le bot à portraiturer.',
        required: true,
      },
    ],
  };
}

function memoirePayload() {
  return {
    name: MEMOIRE,
    description: 'Ta mémoire : ce que le bot garde sur toi, et l\'effacement.',
    type: 1,
    dm_permission: false,
    options: [
      {
        type: 1, // SUBCOMMAND
        name: 'voir',
        description: 'Voir tes notes et ton historique.',
      },
      {
        type: 1, // SUBCOMMAND
        name: 'effacer',
        description: 'Effacer tes données personnelles.',
        options: [
          {
            type: 3, // STRING
            name: 'quoi',
            description: 'Ce que tu veux effacer (par défaut : tout).',
            required: false,
            choices: [
              { name: 'Tout', value: 'tout' },
              { name: 'Les notes', value: 'notes' },
              { name: 'L\'historique des messages', value: 'historique' },
            ],
          },
        ],
      },
    ],
  };
}

/** Map the /memoire effacer `quoi` choice to usermem.forget's `what`. */
function memoireWhat(value) {
  const v = String(value || 'tout').trim().toLowerCase();
  if (v === 'tout') return 'tout';
  if (v === 'notes') return 'notes';
  if (v === 'historique') return 'history';
  return null;
}

/** Ephemeral /memoire voir reply: opt-out state, log count, then the notes. */
function memoireViewReply({ notes = [], logged = 0, optedOut = false } = {}) {
  const lines = [];
  lines.push(optedOut ? "Opt-out actif : plus rien n'est enregistré sur toi." : 'Opt-out : inactif.');
  lines.push(`Historique : ${Math.max(0, Number(logged) || 0)} message(s) gardé(s).`);
  const list = (Array.isArray(notes) ? notes : []).slice().reverse(); // newest first
  if (!list.length) {
    lines.push('Notes sur toi : aucune.');
    return lines.join('\n');
  }
  let body = 'Notes sur toi :';
  let shown = 0;
  for (const n of list) {
    const date = n && n.at ? String(n.at).slice(0, 10) : null;
    const text = sanitizeMassMentions(String((n && n.text) || ''));
    const line = `\n- #${n && n.id != null ? n.id : '?'} « ${text} »${date ? ` (${date})` : ''}`;
    if (body.length + line.length > 1800) break;
    body += line;
    shown += 1;
  }
  lines.push(body);
  const rest = list.length - shown;
  if (rest > 0) lines.push(`… et ${rest} note(s) plus ancienne(s).`);
  return lines.join('\n');
}

/** Ephemeral /memoire effacer reply from usermem.forget's result. */
function memoireForgetReply({ what, deleted = [] } = {}) {
  if (!Array.isArray(deleted) || !deleted.length) return MEMOIRE_NOTHING;
  const labels = {
    tout: 'tout : notes, historique et ancienne mémoire',
    notes: 'tes notes',
    history: 'ton historique de messages',
  };
  return `Effacé : ${labels[what] || what} (${deleted.length} fichier(s)).`;
}

function checkCooldown(command, userId, ms, now = Date.now()) {
  const key = `${command}:${userId}`;
  const last = cooldowns.get(key) || 0;
  if (last && now - last < ms) {
    return { ok: false, reason: 'cooldown', remaining_ms: ms - (now - last) };
  }
  return { ok: true };
}

function markCooldown(command, userId, now = Date.now()) {
  cooldowns.set(command + ':' + userId, now);
}

function checkFicheHourly(now = Date.now()) {
  while (ficheHourly.length && now - ficheHourly[0] > FICHE_HOURLY_MS) ficheHourly.shift();
  if (ficheHourly.length >= FICHE_HOURLY_MAX) {
    return { ok: false, reason: 'hourly_cap', count: ficheHourly.length };
  }
  return { ok: true, count: ficheHourly.length };
}

function markFicheHourly(now = Date.now()) {
  while (ficheHourly.length && now - ficheHourly[0] > FICHE_HOURLY_MS) ficheHourly.shift();
  ficheHourly.push(now);
}

function resetLimitsForTests() {
  cooldowns.clear();
  ficheHourly.length = 0;
}

function isBotTarget(target, selfId) {
  if (!target) return false;
  if (target.bot) return true;
  return Boolean(selfId && String(target.id) === String(selfId));
}

function hasFicheLogs(ctx) {
  const notes = (ctx && ctx.notes) || [];
  const recent = (ctx && ctx.recent) || [];
  const logged = ctx && ctx.stats && ctx.stats.logged;
  return Boolean(notes.length || recent.length || logged);
}

function decideFiche({ target, selfId, isOptedOut, context } = {}) {
  if (!target || !target.id) {
    return { ok: false, reason: 'no_target', reply: NO_DATA_REPLY, ephemeral: false };
  }
  if (typeof isOptedOut === 'function' && isOptedOut(target.id)) {
    return { ok: false, reason: 'optout', reply: NO_DATA_REPLY, ephemeral: false };
  }
  const ctx = typeof context === 'function' ? context(target.id) : context;
  // Humans with no public logs stay on the local "insignifiant" line.
  // Bots (including this one) can still get a roast card from guild/user info.
  if (!hasFicheLogs(ctx) && !isBotTarget(target, selfId)) {
    return { ok: false, reason: 'no_data', reply: NO_DATA_REPLY, ephemeral: false };
  }
  return { ok: true, reason: 'ok', context: ctx };
}

function isoFrom(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === 'string' && value.trim()) {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  return null;
}

/** Snapshot of a Discord user/member for a /fiche payload. No tokens. */
function ficheMemberInfo(member, user) {
  const u = user || (member && member.user) || null;
  if (!u && !member) return null;
  const id = (u && u.id) || (member && member.id);
  if (!id) return null;
  const rolesCache = member && member.roles && member.roles.cache;
  const guildId = member && member.guild && member.guild.id;
  const roles = rolesCache
    ? [...rolesCache.values()]
      .filter((r) => r && r.id && (!guildId || String(r.id) !== String(guildId)))
      .sort((a, b) => (b.position || 0) - (a.position || 0))
      .slice(0, 20)
      .map((r) => ({ id: String(r.id), name: String(r.name || r.id).slice(0, 40) }))
    : [];
  let avatar_url = null;
  try {
    if (u && typeof u.displayAvatarURL === 'function') {
      avatar_url = u.displayAvatarURL({ size: 256, extension: 'png' }) || null;
    }
  } catch { /* ignore */ }
  const status = member && member.presence && member.presence.status;
  return {
    id: String(id),
    username: (u && u.username) || null,
    display_name: (member && member.displayName) || (u && (u.globalName || u.username)) || null,
    bot: Boolean((u && u.bot) || (member && member.user && member.user.bot)),
    created_at: isoFrom((u && u.createdAt) || (u && u.createdTimestamp)),
    joined_at: isoFrom((member && member.joinedAt) || (member && member.joinedTimestamp)),
    avatar_url,
    nickname: (member && member.nickname) || null,
    roles,
    status: status && status !== 'offline' ? status : null,
  };
}

function buildFichePayload({
  guildId,
  channelId,
  inAgents,
  requester,
  target,
  targetContext,
  interactionId,
  member,
} = {}) {
  const ctx = targetContext || { id: target && target.id, role: 'target', name: null, notes: [], stats: null, recent: [] };
  const memberInfo = member || target && target.member || null;
  const subject = { ...ctx, role: 'target' };
  if (memberInfo) subject.member = memberInfo;
  return {
    guild_id: guildId || null,
    channel_id: channelId,
    message_id: null,
    is_dm: false,
    in_agents: Boolean(inAgents),
    author: requester,
    target: {
      id: target.id,
      username: target.username || null,
      display_name: target.display_name || target.globalName || target.username || null,
      bot: Boolean(target.bot),
      member: memberInfo || undefined,
    },
    content: `Fiche demandée pour ${target.display_name || target.username || target.id} (${target.id}).`,
    users: {
      usage: FICHE_HINT,
      author: subject,
      target: subject,
      others: [],
    },
    interaction: {
      id: String(interactionId),
      command: FICHE,
      token_held: true,
    },
    trigger: 'slash_fiche',
    skills: [],
  };
}

function payloadContainsSecret(payload, token) {
  if (!token) return false;
  return JSON.stringify(payload).includes(token);
}

function loadIx() {
  const doc = dataIo.readJson(ixPath(), null);
  return doc && typeof doc === 'object' && doc.pending && typeof doc.pending === 'object' ? doc.pending : {};
}

function writeIx(pending) {
  const file = ixPath();
  dataIo.writeJsonAtomic(file, { pending }, { space: 0 });
  if (!pgStore.isEnabled()) {
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  }
}

function purgePending(now = Date.now()) {
  const pending = loadIx();
  let changed = false;
  for (const [id, rec] of Object.entries(pending)) {
    if (!rec || !rec.expires_at || rec.expires_at <= now) {
      delete pending[id];
      changed = true;
    }
  }
  if (changed) writeIx(pending);
  return pending;
}

function savePending({ id, applicationId, token, channelId, guildId, userId, now = Date.now() }) {
  if (!id || !applicationId || !token) throw new Error('pending interaction needs id, applicationId, token');
  const pending = purgePending(now);
  pending[String(id)] = {
    application_id: String(applicationId),
    token: String(token),
    channel_id: channelId ? String(channelId) : null,
    guild_id: guildId ? String(guildId) : null,
    user_id: userId ? String(userId) : null,
    expires_at: now + INTERACTION_TTL_MS,
  };
  writeIx(pending);
  return { id: String(id), expires_at: pending[String(id)].expires_at };
}

function getPending(id, now = Date.now()) {
  const pending = purgePending(now);
  const rec = pending[String(id)];
  if (!rec) return null;
  if (rec.expires_at <= now) {
    delete pending[String(id)];
    writeIx(pending);
    return null;
  }
  return rec;
}

function deletePending(id) {
  const pending = loadIx();
  if (!pending[String(id)]) return false;
  delete pending[String(id)];
  writeIx(pending);
  return true;
}

function redactToken(text, token) {
  let s = String(text ?? '');
  if (token) s = s.split(token).join('[interaction-token]');
  return s;
}

async function followUpFiche({ applicationId, token, content, dryRun = false } = {}) {
  const text = sanitizeMassMentions(String(content ?? '')).slice(0, 2000);
  if (!text) throw new Error('empty reply');
  if (!applicationId || !token) throw new Error('missing application id or interaction token');
  const body = { content: text, allowed_mentions: allowedMentions() };
  if (dryRun) {
    console.log('dry-run PATCH /webhooks/{application_id}/[interaction-token]/messages/@original');
    console.log(JSON.stringify(body));
    return { ok: true, dryRun: true };
  }
  const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(applicationId)}/${token}/messages/@original`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    const snippet = redactToken(raw.replace(/\s+/g, ' ').slice(0, 200), token);
    const err = new Error(`interaction follow-up failed (${res.status})`);
    err.status = res.status;
    err.snippet = snippet;
    throw err;
  }
  return { ok: true, dryRun: false };
}

async function registerGuildCommands({ applicationCommands, guildIds, commands, log } = {}) {
  if (!applicationCommands || typeof applicationCommands.fetch !== 'function') {
    throw new Error('applicationCommands is required');
  }
  const payloads = Array.isArray(commands) ? commands : [];
  const ids = [...new Set((guildIds || []).map(String).filter(Boolean))];
  const results = [];
  for (const guildId of ids) {
    const existing = await applicationCommands.fetch({ guildId });
    const list = existing && typeof existing.values === 'function' ? [...existing.values()] : [];
    for (const data of payloads) {
      if (!data || !data.name) continue;
      // One bad payload (e.g. a description over 100 chars) must not block
      // the commands after it: log and continue.
      try {
        const found = list.find((c) => c && c.name === data.name);
        if (found) {
          await applicationCommands.edit(found.id, data, guildId);
          if (log) log(`slash /${data.name} registered guild=${guildId} (updated)`);
          results.push({ guildId, name: data.name, action: 'updated', id: found.id });
        } else {
          const created = await applicationCommands.create(data, guildId);
          if (log) log(`slash /${data.name} registered guild=${guildId}`);
          results.push({ guildId, name: data.name, action: 'created', id: created && created.id });
        }
      } catch (err) {
        if (log) log(`slash /${data.name} registration failed guild=${guildId}: ${err && err.message ? err.message.split('\n')[0] : err}`);
        results.push({ guildId, name: data.name, action: 'failed', error: err && err.message });
      }
    }
  }
  return results;
}

/** Delete retired guild commands (e.g. /classement) if they are still registered. */
async function removeGuildCommands({ applicationCommands, guildIds, names, log } = {}) {
  if (!applicationCommands || typeof applicationCommands.fetch !== 'function') {
    throw new Error('applicationCommands is required');
  }
  const wanted = new Set((names || []).map(String));
  const ids = [...new Set((guildIds || []).map(String).filter(Boolean))];
  const results = [];
  for (const guildId of ids) {
    const existing = await applicationCommands.fetch({ guildId });
    const list = existing && typeof existing.values === 'function' ? [...existing.values()] : [];
    for (const cmd of list) {
      if (!cmd || !wanted.has(cmd.name)) continue;
      await applicationCommands.delete(cmd.id, guildId);
      if (log) log(`slash /${cmd.name} unregistered guild=${guildId}`);
      results.push({ guildId, name: cmd.name, action: 'deleted', id: cmd.id });
    }
  }
  return results;
}

module.exports = {
  STATS,
  RETIRED_COMMANDS,
  FICHE,
  MEMOIRE,
  STATS_COOLDOWN_MS,
  FICHE_COOLDOWN_MS,
  FICHE_HOURLY_MAX,
  FICHE_HOURLY_MS,
  MEMOIRE_COOLDOWN_MS,
  FICHE_HINT,
  NO_DATA_REPLY,
  BOT_REPLY,
  COOLDOWN_STATS,
  STATS_BUSY,
  STATS_ERROR,
  COOLDOWN_FICHE,
  HOURLY_FICHE,
  COOLDOWN_MEMOIRE,
  MEMOIRE_NOTHING,
  statsPayload,
  fichePayload,
  memoirePayload,
  memoireWhat,
  memoireViewReply,
  memoireForgetReply,
  checkCooldown,
  markCooldown,
  checkFicheHourly,
  markFicheHourly,
  resetLimitsForTests,
  decideFiche,
  isBotTarget,
  ficheMemberInfo,
  buildFichePayload,
  payloadContainsSecret,
  savePending,
  getPending,
  deletePending,
  purgePending,
  followUpFiche,
  redactToken,
  registerGuildCommands,
  removeGuildCommands,
};
