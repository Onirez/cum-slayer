'use strict';

/**
 * Central configuration. Identity IDs have documented defaults for the
 * production guild (Le Royaume) and can be overridden with environment
 * variables. Secrets are never stored here: they come from the environment
 * only (see .env.example).
 */

const fs = require('fs');
const path = require('path');
const autoVoicePolicy = require('./auto_voice_policy');

const ROOT = path.join(__dirname, '..');

function env(name, fallback = '') {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return v;
}

function firstEnv(names, fallback = '') {
  for (const name of names) {
    const v = process.env[name];
    if (v !== undefined && v !== '') return v;
  }
  return fallback;
}

function envList(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback.slice();
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

function flagOn(name, fallback = 'on') {
  return !['0', 'false', 'no', 'off', ''].includes(
    String(process.env[name] ?? fallback).trim().toLowerCase(),
  );
}

function optionalFile(filePath) {
  if (!filePath) return '';
  try { return fs.readFileSync(filePath, 'utf8').trim(); } catch { return ''; }
}

const DATA_DIR = env('DATA_DIR', path.join(ROOT, 'data'));

const config = {
  ROOT,
  SRC_DIR: path.join(ROOT, 'src'),
  SCRIPTS_DIR: path.join(ROOT, 'scripts'),
  DATA_DIR,
  MEMORY_DIR: env('MEMORY_DIR', path.join(DATA_DIR, 'memory')),
  SKILLS_FILE: env('SKILLS_FILE', path.join(DATA_DIR, 'skills.json')),
  TRIGGERS_FILE: path.join(DATA_DIR, 'triggers.json'),
  INTERACTIONS_FILE: path.join(DATA_DIR, 'interactions.json'),
  CONTACTS_FILE: env('ROAST_CONTACTS_FILE', path.join(DATA_DIR, 'agents_contacts.json')),
  ROAST_STATE_FILE: env('ROAST_STATE_FILE', path.join(DATA_DIR, 'daily_roast.json')),
  PLANS_FILE: env('PLANS_FILE', path.join(DATA_DIR, 'pending_plans.json')),
  STATUSES_FILE: path.join(DATA_DIR, 'statuses.json'),
  STATUS_OVERRIDE_FILE: path.join(DATA_DIR, 'status_override.json'),
  CONSUMED_FILE: path.join(DATA_DIR, 'triggers_consumed.json'),
  HEARTBEAT_FILE: path.join(DATA_DIR, 'heartbeat'),
  MOD_LOG: env('MOD_LOG', path.join(DATA_DIR, 'mod.log')),

  // Identity — defaults are the production bot / guild, overridable via env.
  BOT_APP_ID: env('BOT_APP_ID', '1574150367325855856'),
  CREATOR_ID: env('CREATOR_ID', '965544860528562216'),
  // Bots autorisés à donner des anniversaires manquants (ARCHIVE-9).
  // Admins du site en plus du créateur (page des logs), demandé par le créateur le 25 déc. 2026.
  SITE_ADMIN_IDS: env('SITE_ADMIN_IDS', '233351173665456129').split(',').map((s) => s.trim()).filter(Boolean),
  ANNIV_BOT_IDS: env('ANNIV_BOT_IDS', '1573860551610863766').split(',').map((s) => s.trim()).filter(Boolean),
  GUILD_ID: firstEnv(['GUILD_ID', 'MOD_GUILD_ID'], '1095123126746099834'),
  AGENTS_CATEGORY_ID: env('AGENTS_CATEGORY_ID', '1574094410830844105'),
  FALLBACK_CHANNEL_ID: firstEnv(['FALLBACK_CHANNEL_ID', 'ROAST_CHANNEL_ID'], '1571542249051783228'),
  // Salon du casino (🎰┃casino-cum, dans AGENTS) : rapport de la banque à minuit.
  CASINO_CHANNEL_ID: env('CASINO_CHANNEL_ID', '1584972239554478100'),
  // Salon de l'équipe qui reçoit le résumé quotidien des erreurs (src/error_report.js) ; vide : pas de résumé.
  ERROR_REPORT_CHANNEL_ID: env('ERROR_REPORT_CHANNEL_ID', ''),
  // API des ROY, la monnaie du Royaume (src/roy.js). Sans clé, pas de mises ni de récompenses.
  royApiUrl: () => (process.env.ROY_API_URL || 'https://roy.leroyaume.fun').replace(/\/+$/, ''),
  royApiKey: () => (process.env.ROY_API_KEY || '').trim(),
  arenaRoyKey: () => (process.env.ARENA_ROY_API_KEY || '').trim(),
  // Site web (site/) : adresse publique, et s'il est servi par le pont (sinon aucun lien vers lui dans les messages).
  // L'Arène du Royaume (src/arena.js) : second bot pour les jeux de duel et de société.
  arenaToken: () => String(process.env.ARENA_BOT_TOKEN || ''),
  arenaSplit: () => process.env.ARENA_SPLIT === 'on',
  arenaChannelId: () => String(process.env.ARENA_CHANNEL_ID || ''),
  siteBaseUrl: () => String(process.env.SITE_BASE_URL || 'https://cum-slayer-bridge.fly.dev').replace(/\/$/, ''),
  siteOn: () => ['1', 'on', 'true'].includes(String(process.env.SITE || 'off').trim().toLowerCase()),
  ALLOWED_GUILDS: envList('ALLOWED_GUILDS', ['1095123126746099834']),
  // Serveurs amis (ROY Community, demandé par le créateur le 29 déc. 2026) : avec ALLOWED_GUILDS, « la maison » qui touche
  // les ROY gratuits et voit les noms. Le casino est ouvert à tous les serveurs ; le reste du bot reste au Royaume.
  CASINO_GUILDS: envList('CASINO_GUILDS', ['1587412031756304457']),
  // Invitation sans fin vers ROY Community, proposée à qui demande son quotidien sans être de la maison (demandé par le créateur
  // le 29 déc. 2026, pour faire grandir ce serveur).
  CASINO_INVITE: process.env.CASINO_INVITE || 'https://discord.gg/ZJ4EpWqeTe',
  BOT_ALIASES: envList('BOT_ALIASES', ['cûm slayer', 'cum slayer', 'slayer']),

  // Documented example channel IDs for the production guild (used by tests).
  CHANNELS: {
    agent1: env('CHANNEL_AGENT_1', '1571542249051783228'),
    agent2: env('CHANNEL_AGENT_2', '1455708291731820627'),
    agent3: env('CHANNEL_AGENT_3', '1574094942085586995'),
    rules: env('CHANNEL_RULES', '1574166939389919392'),
    general: env('CHANNEL_GENERAL', '1455535721850077244'),
    voice: env('CHANNEL_VOICE', '1571320567284367430'),
  },

  ALLOW_DMS: flagOn('ALLOW_DMS', '1'),
  AUTO_VOICE: flagOn('AUTO_VOICE', 'on'),
  DAILY_ROAST: flagOn('DAILY_ROAST', 'on'),

  USER_COOLDOWN_MS: Number(process.env.USER_COOLDOWN_MS || 10_000),
  GLOBAL_WINDOW_MS: Number(process.env.GLOBAL_WINDOW_MS || 10 * 60 * 1000),
  GLOBAL_MAX: Number(process.env.GLOBAL_MAX || 40),
  WEBHOOK_TIMEOUT_MS: Number(process.env.WEBHOOK_TIMEOUT_MS || 15_000),
  BOT_LOOP_MAX: Number(process.env.BOT_LOOP_MAX || 5),
  BOT_LOOP_IDLE_MS: Number(process.env.BOT_LOOP_IDLE_MS || process.env.BOT_LOOP_WINDOW_MS || 20_000),
  BOT_AUTHOR_COOLDOWN_MS: Number(process.env.BOT_AUTHOR_COOLDOWN_MS || 5_000),
  AGENT_IMAGES_PER_DAY: Number(process.env.AGENT_IMAGES_PER_DAY || 10),
  AGENT_IMAGES_PER_USER_PER_DAY: Number(process.env.AGENT_IMAGES_PER_USER_PER_DAY || 3),
  AGENT_DEBUG: flagOn('AGENT_DEBUG', 'off'),
  FOLLOW: flagOn('FOLLOW', 'on'),
  FOLLOW_WINDOW_MS: Number(process.env.FOLLOW_WINDOW_MS || 120_000),
  FOLLOW_MAX_PER_WINDOW: Number(process.env.FOLLOW_MAX_PER_WINDOW || 3),
  FOLLOW_DEBOUNCE_MS: Number(process.env.FOLLOW_DEBOUNCE_MS || 2_000),
  FOLLOW_HOURLY_MAX: Number(process.env.FOLLOW_HOURLY_MAX || 30),
  FOLLOW_HOURLY_MS: Number(process.env.FOLLOW_HOURLY_MS || 3_600_000),
  AUTO_VOICE_DEBOUNCE_MS: Number(process.env.AUTO_VOICE_DEBOUNCE_MS || 5_000),
  AUTO_VOICE_RESYNC_MS: Number(process.env.AUTO_VOICE_RESYNC_MS || 60_000),
  AUTO_VOICE_RETURN_MS: autoVoicePolicy.parseReturnMs(process.env.AUTO_VOICE_RETURN_MS),
  AUTO_VOICE_LEAVE_RETURN_MS: autoVoicePolicy.parseReturnMs(
    process.env.AUTO_VOICE_LEAVE_RETURN_MS,
    autoVoicePolicy.DEFAULT_LEAVE_RETURN_MS,
  ),
  VOICE_GREET: flagOn('VOICE_GREET', 'on'),
  VOICE_GREET_COOLDOWN_MS: Number(process.env.VOICE_GREET_COOLDOWN_MS ?? 0),
  VOICE_GREET_GRACE_MS: Number(process.env.VOICE_GREET_GRACE_MS || 8_000),
  VOICE_GREET_DELAY_MS: Number(process.env.VOICE_GREET_DELAY_MS ?? 1_000),

  flagOn,
  env,
};

function routineWebhookUrl() {
  return firstEnv(['ROUTINE_WEBHOOK_URL', 'GROK_WEBHOOK_URL'], '')
    || optionalFile(process.env.ROUTINE_WEBHOOK_URL_FILE);
}

function routineWebhookKey() {
  return firstEnv(['ROUTINE_WEBHOOK_KEY', 'GROK_WEBHOOK_KEY'], '');
}

function routineWebhookFastUrl() {
  return firstEnv(['ROUTINE_WEBHOOK_FAST_URL', 'GROK_WEBHOOK_FAST_URL'], '')
    || optionalFile(process.env.ROUTINE_WEBHOOK_FAST_URL_FILE);
}

function routineWebhookFastKey() {
  return firstEnv(['ROUTINE_WEBHOOK_FAST_KEY', 'GROK_WEBHOOK_FAST_KEY'], '')
    || routineWebhookKey();
}

function routineWebhookFastConfigured() {
  return Boolean(routineWebhookFastUrl() && routineWebhookFastKey());
}

config.routineWebhookUrl = routineWebhookUrl;
config.routineWebhookKey = routineWebhookKey;
config.routineWebhookFastUrl = routineWebhookFastUrl;
config.routineWebhookFastKey = routineWebhookFastKey;
config.routineWebhookFastConfigured = routineWebhookFastConfigured;
Object.defineProperty(config, 'ROUTINE_WEBHOOK_URL', { get: routineWebhookUrl, enumerable: true });
Object.defineProperty(config, 'ROUTINE_WEBHOOK_KEY', { get: routineWebhookKey, enumerable: true });
Object.defineProperty(config, 'ROUTINE_WEBHOOK_FAST_URL', { get: routineWebhookFastUrl, enumerable: true });
Object.defineProperty(config, 'ROUTINE_WEBHOOK_FAST_KEY', { get: routineWebhookFastKey, enumerable: true });

module.exports = config;
