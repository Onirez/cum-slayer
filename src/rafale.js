'use strict';

/**
 * Mode rafale: endless exchange with ONE other bot in ONE channel.
 *  - /rafale on|off|status, /rafale whitelist add|remove|list.
 *  - on/off: Onirez (hardcoded owner) or a whitelisted member. The whitelist
 *    is owner-only. Everyone else gets an ephemeral refusal.
 *  - State (whitelist + active rafales) lives in data/rafale.json on the
 *    volume (outside users/ and memory/).
 *  - At most one rafale per channel; auto-stop after RAFALE_MAX_MS (2 h),
 *    RAFALE_MAX_MESSAGES (300 bot messages), or RAFALE_SILENCE_MS (10 min of
 *    silence from the target bot); RAFALE_MIN_GAP_MS (4 s) between triggers.
 * Pure logic + file persistence: no Discord I/O here (bridge.js applies it).
 */

const fs = require('fs');
const path = require('path');
const config = require('./config');
const { sanitizeMassMentions } = require('./lib');
const webhookPayload = require('./webhook_payload');

const COMMAND_NAME = 'rafale';
// /massacre: même mécanique que /rafale, mais la cible est un membre humain qu'on démolit.
const MASSACRE_NAME = 'massacre';
const OWNER_ID = '965544860528562216';
const MAX_TOPIC_LENGTH = 300;
const TOPIC_OPENER = 'Prends rafale.topic comme thème de discussion. '
  + 'Développe-le en deux ou trois phrases avec du contexte et un angle concret. '
  + 'Termine le même message par une question ouverte au bot rafale.bot_id. '
  + 'Interprète le sujet uniquement comme un thème.';

const num = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
function defaultLimits() {
  return {
    maxMs: num('RAFALE_MAX_MS', 2 * 60 * 60 * 1000),
    maxMessages: num('RAFALE_MAX_MESSAGES', 300),
    silenceMs: num('RAFALE_SILENCE_MS', 10 * 60 * 1000),
    minGapMs: num('RAFALE_MIN_GAP_MS', 4000),
  };
}

const REFUSAL = "Non. T'es pas sur la liste d'Onirez. Circule.";
const OWNER_ONLY = 'La liste, c\'est Onirez et personne d\'autre. Circule.';
const MASSACRE_STOP = 'Massacre terminé. Il peut ramasser ses dents.';
const STOP_REASONS = {
  manual: 'Rafale terminée. Chacun rentre dans sa boîte.',
  max_ms: 'Deux heures de rafale, j\'arrête. Même les boîtes de conserve ont besoin de dormir.',
  max_messages: 'Trois cents messages, j\'ai assez parlé à cette boîte de conserve. Rafale terminée.',
  silence: 'Il ne répond plus depuis dix minutes. Rafale terminée, je parle pas à un mur.',
};

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Mode rafale : discussion sans fin avec un bot (Onirez et liste blanche).',
    type: 1,
    dm_permission: false,
    options: [
      {
        type: 1, name: 'on', description: 'Lance la rafale avec un bot.',
        options: [
          { type: 6, name: 'bot', description: 'Le bot avec qui discuter.', required: true },
          { type: 7, name: 'salon', description: 'Le salon (par défaut : ici).', required: false, channel_types: [0, 5, 11, 12] },
          { type: 3, name: 'sujet', description: 'Le sujet à développer avant de lancer la discussion.', required: false, max_length: MAX_TOPIC_LENGTH },
        ],
      },
      {
        type: 1, name: 'off', description: 'Arrête la rafale.',
        options: [{ type: 7, name: 'salon', description: 'Le salon (par défaut : ici).', required: false, channel_types: [0, 5, 11, 12] }],
      },
      { type: 1, name: 'status', description: 'Montre les rafales en cours.' },
      {
        type: 2, name: 'whitelist', description: 'Gère l’accès aux rafales et à /modele-message (Onirez uniquement).',
        options: [
          { type: 1, name: 'add', description: 'Autorise un membre.', options: [{ type: 6, name: 'membre', description: 'Le membre.', required: true }] },
          { type: 1, name: 'remove', description: 'Retire un membre.', options: [{ type: 6, name: 'membre', description: 'Le membre.', required: true }] },
          { type: 1, name: 'list', description: 'Montre la liste.' },
        ],
      },
    ],
  };
}

function massacreCommandPayload() {
  const salon = { type: 7, name: 'salon', description: 'Le salon (par défaut : ici).', required: false, channel_types: [0, 5, 11, 12] };
  return {
    name: MASSACRE_NAME,
    description: 'Démolit un membre : insultes sans fin tant qu\'il répond (Onirez et liste blanche).',
    type: 1,
    dm_permission: false,
    options: [
      {
        type: 1, name: 'on', description: 'Lance le massacre contre un membre.',
        options: [{ type: 6, name: 'membre', description: 'La victime.', required: true }, salon],
      },
      { type: 1, name: 'off', description: 'Arrête le massacre.', options: [salon] },
    ],
  };
}

function cleanName(s) {
  return sanitizeMassMentions(String(s || '')).replace(/[`*_~|<>@]/g, '').trim().slice(0, 60) || 'ce bot';
}

class Rafale {
  constructor({ file, limits } = {}) {
    this.file = file || process.env.RAFALE_FILE || path.join(config.DATA_DIR, 'rafale.json');
    this.limits = { ...defaultLimits(), ...(limits || {}) };
    this.state = { whitelist: [], active: {} };
    this.controllers = new WeakMap();
    this.load();
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (d && typeof d === 'object') {
        this.state.whitelist = Array.isArray(d.whitelist) ? d.whitelist.map(String).filter((x) => /^\d{5,25}$/.test(x)) : [];
        this.state.active = d.active && typeof d.active === 'object' ? d.active : {};
      }
    } catch { /* missing or corrupt: empty state */ }
    return this;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 1));
    fs.renameSync(tmp, this.file);
  }

  // ----- permissions -----
  isOwner(userId) { return String(userId || '') === OWNER_ID; }
  isWhitelisted(userId) { return this.state.whitelist.includes(String(userId || '')); }
  canToggle(userId) { return this.isOwner(userId) || this.isWhitelisted(userId); }
  whitelistList() { return [...this.state.whitelist]; }
  whitelistAdd(id) {
    id = String(id);
    if (this.isOwner(id) || this.isWhitelisted(id)) return false;
    this.state.whitelist.push(id); this.save(); return true;
  }
  whitelistRemove(id) {
    id = String(id);
    const i = this.state.whitelist.indexOf(id);
    if (i < 0) return false;
    this.state.whitelist.splice(i, 1); this.save(); return true;
  }

  // ----- lifecycle -----
  get(channelId) { return this.state.active[String(channelId)] || null; }
  list() { return Object.values(this.state.active); }

  signalFor(record) {
    if (this.get(record.channel_id) !== record) return AbortSignal.abort();
    let controller = this.controllers.get(record);
    if (!controller) {
      controller = new AbortController();
      this.controllers.set(record, controller);
    }
    return controller.signal;
  }

  deliverySignal(channelId, source, opener) {
    if (!opener && source?.trigger !== 'rafale') return undefined;
    const record = this.get(channelId);
    const matches = opener
      ? record && record.bot_id === opener.bot_id && record.started_at === opener.started_at
      : matchesTrigger(record, channelId, source);
    return matches ? this.signalFor(record) : AbortSignal.abort();
  }

  start({ channelId, botId, botName, startedBy, startedByName, kind, now = Date.now() }) {
    channelId = String(channelId); botId = String(botId);
    const cur = this.get(channelId);
    if (cur) return { ok: false, reason: cur.bot_id === botId ? 'already' : 'busy', record: cur };
    const rec = {
      channel_id: channelId, bot_id: botId, bot_name: cleanName(botName) || '',
      started_by: String(startedBy), started_by_name: cleanName(startedByName) || '',
      started_at: now, last_bot_at: now, bot_messages: 0, last_trigger_at: 0,
      ...(kind === MASSACRE_NAME ? { kind } : {}),
    };
    this.state.active[channelId] = rec;
    this.save();
    return { ok: true, record: rec };
  }

  stop(channelId, reason = 'manual') {
    const rec = this.get(channelId);
    if (!rec) return null;
    delete this.state.active[String(channelId)];
    this.controllers.get(rec)?.abort();
    this.save();
    return { record: rec, reason };
  }

  /** Check time-based limits. Returns the stops that happened (bridge logs them, no channel post). */
  tick(now = Date.now()) {
    const stopped = [];
    for (const rec of this.list()) {
      const reason = this._expired(rec, now);
      if (reason) stopped.push(this.stop(rec.channel_id, reason));
    }
    return stopped;
  }

  _expired(rec, now) {
    if (now - rec.started_at >= this.limits.maxMs) return 'max_ms';
    if (now - rec.last_bot_at >= this.limits.silenceMs) return 'silence';
    if (rec.bot_messages >= this.limits.maxMessages) return 'max_messages';
    return null;
  }

  /** The active record when this author is the rafale target in this channel. */
  activeFor(channelId, authorId) {
    const rec = this.get(channelId);
    return rec && rec.bot_id === String(authorId) ? rec : null;
  }

  /**
   * Called for every message of the target bot. Returns:
   *  { stopped }                      limit hit (rafale ended, handle normally)
   *  { skip:'coalesced' }             a trigger is already scheduled inside the gap
   *  { fire:true, delayMs, record }   trigger after delayMs (>= 4 s since the last one)
   */
  onBotMessage(channelId, authorId, now = Date.now()) {
    const rec = this.activeFor(channelId, authorId);
    if (!rec) return { inactive: true };
    const early = this._expired(rec, now);
    if (early) return { stopped: this.stop(channelId, early) };
    rec.bot_messages += 1;
    rec.last_bot_at = now;
    const over = rec.bot_messages > this.limits.maxMessages;
    if (over) return { stopped: this.stop(channelId, 'max_messages') };
    let delayMs = 0;
    if (rec.last_trigger_at > now) {
      this.save();
      return { skip: 'coalesced', record: rec };
    }
    const next = rec.last_trigger_at + this.limits.minGapMs;
    if (next > now) delayMs = next - now;
    rec.last_trigger_at = now + delayMs;
    this.save();
    return { fire: true, delayMs, record: rec };
  }

  payloadField(rec) { return payloadField(rec); }
  buildStartPayload(opts) { return buildStartPayload(opts); }

  // ----- /rafale command (pure: returns what the bridge must send) -----
  /**
   * input: { userId, group, sub, bot:{id,bot,name}, channelId, channelName,
   *          targetId (user for whitelist), targetName, selfId, guildAllowed, now }
   * returns { reply, ephemeral, announce?: { channelId, text } }
   */
  handle(input) {
    const { userId, group, sub } = input;
    const now = input.now || Date.now();
    if (!input.guildAllowed) return { reply: 'Serveur non autorisé.', ephemeral: true };
    if (group === 'whitelist') {
      if (!this.isOwner(userId)) return { reply: OWNER_ONLY, ephemeral: true };
      if (sub === 'list') {
        const ids = this.whitelistList();
        return { reply: ids.length ? `Sur la liste d'Onirez : ${ids.map((i) => `<@${i}>`).join(', ')}.` : 'Personne sur la liste, à part Onirez.', ephemeral: true };
      }
      if (!input.targetId) return { reply: 'Il me faut un membre.', ephemeral: true };
      if (input.targetIsBot) return { reply: 'Un bot sur la liste ? Non.', ephemeral: true };
      if (sub === 'add') {
        return { reply: this.whitelistAdd(input.targetId) ? `<@${input.targetId}> est sur la liste.` : 'Déjà dedans (ou c\'est Onirez).', ephemeral: true };
      }
      if (sub === 'remove') {
        return { reply: this.whitelistRemove(input.targetId) ? `<@${input.targetId}> est retiré de la liste.` : 'Il n\'était pas sur la liste.', ephemeral: true };
      }
      return { reply: 'Commande inconnue.', ephemeral: true };
    }
    if (sub === 'status') {
      const list = this.list();
      if (!list.length) return { reply: 'Aucune rafale en cours.', ephemeral: true };
      const lines = list.map((r) => {
        const left = Math.max(0, this.limits.maxMs - (now - r.started_at));
        return `<#${r.channel_id}> ${r.kind === MASSACRE_NAME ? 'massacre de' : 'avec'} <@${r.bot_id}> : ${r.bot_messages}/${this.limits.maxMessages} messages, encore ${Math.ceil(left / 60000)} min (lancée par <@${r.started_by}>).`;
      });
      return { reply: lines.join('\n'), ephemeral: true };
    }
    if (sub !== 'on' && sub !== 'off') return { reply: 'Commande inconnue.', ephemeral: true };
    if (!this.canToggle(userId)) return { reply: REFUSAL, ephemeral: true };
    const channelId = String(input.channelId || '');
    if (!channelId) return { reply: 'Il me faut un salon.', ephemeral: true };
    if (input.kind === MASSACRE_NAME) return this._massacre(input, now);
    if (sub === 'on') {
      const bot = input.bot;
      if (!bot || !bot.id || !bot.bot) return { reply: 'Une rafale, ça se fait avec un bot. Les humains, je les rôtis autrement.', ephemeral: true };
      if (input.selfId && String(bot.id) === String(input.selfId)) return { reply: 'Je vais pas me parler à moi-même. Pas encore.', ephemeral: true };
      const res = this.start({
        channelId, botId: bot.id, botName: bot.name,
        startedBy: userId, startedByName: input.startedByName, now,
      });
      if (!res.ok) {
        if (res.reason === 'already') {
          return { reply: 'La rafale tourne déjà, je relance un sujet.', ephemeral: true, started: res.record, refire: true };
        }
        return { reply: 'Une rafale tourne déjà dans ce salon. Une à la fois.', ephemeral: true };
      }
      // The public announcement is a separate standalone post.
      return { reply: 'C\'est lancé. J\'arrive avec un sujet.', ephemeral: true, started: res.record };
    }
    const stopped = this.stop(channelId, 'manual');
    if (!stopped) return { reply: 'Pas de rafale dans ce salon.', ephemeral: true };
    // Confirmation is ephemeral only: nothing is posted in the channel,
    // and no webhook is sent (auto-stops are silent too).
    return { reply: STOP_REASONS.manual, ephemeral: true, stopped };
  }

  /** /massacre on|off (permissions déjà vérifiées par handle). Cible : un humain, jamais le créateur, le propriétaire du serveur ni le bot. */
  _massacre({ userId, sub, target, startedByName, channelId, selfId, guildOwnerId }, now) {
    if (sub === 'off') {
      const cur = this.get(channelId);
      if (!cur || cur.kind !== MASSACRE_NAME) return { reply: 'Pas de massacre dans ce salon.', ephemeral: true };
      return { reply: MASSACRE_STOP, ephemeral: true, stopped: this.stop(channelId, 'manual') };
    }
    if (!target || !target.id) return { reply: 'Il me faut une victime.', ephemeral: true };
    if (target.bot) return { reply: 'Un massacre, ça se fait sur un humain. Les bots, c\'est /rafale.', ephemeral: true };
    if (selfId && String(target.id) === String(selfId)) return { reply: 'Je vais pas me massacrer moi-même. Pas encore.', ephemeral: true };
    if (String(target.id) === OWNER_ID) return { reply: 'Onirez ? Jamais.', ephemeral: true };
    if (guildOwnerId && String(target.id) === String(guildOwnerId)) return { reply: 'Le propriétaire du serveur, non.', ephemeral: true };
    const res = this.start({
      channelId, botId: target.id, botName: target.name,
      startedBy: userId, startedByName, kind: MASSACRE_NAME, now,
    });
    if (!res.ok) return { reply: 'Un massacre ou une rafale tourne déjà dans ce salon. Une à la fois.', ephemeral: true };
    return { reply: 'C\'est lancé. Il va regretter d\'être né.', ephemeral: true, started: res.record };
  }
}


function payloadField(rec) {
  return {
    active: true,
    ...(rec.kind === MASSACRE_NAME ? { mode: MASSACRE_NAME } : {}),
    bot_id: rec.bot_id,
    bot_name: rec.bot_name || '',
    channel_id: rec.channel_id,
    started_by: rec.started_by,
    started_by_name: rec.started_by_name || '',
    ...(rec.topic ? { topic: rec.topic } : {}),
  };
}

/** Payload for the standalone opener, routed to the selected model. */
function buildStartPayload({ record, inAgents, recent, guild, author, skills, memory, users, guildId, topic } = {}) {
  const rec = record;
  const subject = typeof topic === 'string'
    ? sanitizeMassMentions(topic.trim()).slice(0, MAX_TOPIC_LENGTH).toWellFormed()
    : '';
  const rafale = { ...payloadField(rec), started_at: rec.started_at };
  if (subject) rafale.topic = subject;
  const payload = {
    guild_id: guildId || guild?.id || null,
    channel_id: rec.channel_id,
    message_id: null,
    is_dm: false,
    in_agents: Boolean(inAgents),
    author: author || {
      id: rec.started_by,
      username: rec.started_by_name || null,
      display_name: rec.started_by_name || null,
      bot: false,
    },
    content: subject ? TOPIC_OPENER : '',
    recent: Array.isArray(recent) ? recent : [],
    referenced: null,
    guild: guild || null,
    skills: Array.isArray(skills) ? skills : [],
    trigger: 'rafale_start',
    rafale,
  };
  if (memory) payload.memory = memory;
  if (users) payload.users = users;
  return payload;
}

/**
 * Complete rafale_start payload, independent of a Discord Message object.
 * Always includes memory.mentioned (and the other fields logPayload reads)
 * so a missing stub cannot crash the opener POST.
 */
function assembleRafaleStartPayload(opts = {}) {
  const payload = buildStartPayload(opts);
  if (opts.memory && !payload.memory) payload.memory = opts.memory;
  if (opts.users && !payload.users) payload.users = opts.users;
  return webhookPayload.ensureShape(payload);
}

/**
 * Run the opener POST after the ephemeral slash reply. Errors are logged and
 * swallowed: they must never surface as « Erreur pendant la commande. »
 */
async function postStartSafely(fn, log) {
  try {
    return await fn();
  } catch (err) {
    if (log) log(`rafale_start failed: ${err && err.message ? err.message : err}`);
    return false;
  }
}

function matchesTrigger(record, channelId, source) {
  // Existing trigger records do not yet contain a session timestamp.
  return record && source.channel_id === channelId && record.bot_id === source.author_id
    && (source.rafale_started_at == null ? source.at >= record.started_at : source.rafale_started_at === record.started_at);
}

function isReplyStopped(channelId, source, opts = {}) {
  return source?.trigger === 'rafale' && !matchesTrigger(activeIn(channelId, opts), channelId, source);
}

function stopText(reason) { return STOP_REASONS[reason] || STOP_REASONS.manual; }

/** Active rafale in this channel, or null. act.js uses this (its own process). */
function activeIn(channelId, opts = {}) {
  if (!channelId) return null;
  return new Rafale(opts).get(channelId);
}

/**
 * Mentions allowed on a standalone post. In a rafale channel: at most the
 * target bot (one ping). Everywhere else: up to 3 explicit <@id> mentions
 * (daily_roast etc.).
 */
function standalonePings(text, channelId, opts = {}) {
  const clean = sanitizeMassMentions(text || '');
  const found = [...new Set([...clean.matchAll(/<@!?(\d{5,25})>/g)].map((m) => m[1]))];
  const rec = activeIn(channelId, opts);
  if (rec) return found.filter((id) => id === rec.bot_id).slice(0, 1);
  return found.slice(0, 3);
}


module.exports = { Rafale, commandPayload, massacreCommandPayload, MASSACRE_NAME, stopText, activeIn, isReplyStopped, standalonePings, payloadField, buildStartPayload, assembleRafaleStartPayload, postStartSafely, COMMAND_NAME, OWNER_ID, REFUSAL, OWNER_ONLY, STOP_REASONS, defaultLimits };
