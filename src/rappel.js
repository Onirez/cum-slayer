'use strict';

// Rappels : « cûm, rappelle-moi dans 2 h de lancer la game » / « rappelle-moi demain à 18h30 ».
// Pour quelqu'un d'autre : « rappelle à @X de se lever dans 6h » (le rappel ping @X et cite le demandeur).
// Tout est fait par le code (aucun modèle), stocké sur le volume, envoyé dans le salon d'origine.

const path = require('node:path');
const config = require('./config');
const dataIo = require('./data_io');
const { parisDateKey, zonedTimeToUtc } = require('./paris_time');

const MAX_PER_USER = 10;
const MAX_DELAY_MS = 30 * 86_400_000;
const MIN_DELAY_MS = 10_000;
const MAX_TEXT = 200;
const MAX_PER_TARGET = 10;

const ASK = /\brap{1,2}el{1,2}e?s?[- ]moi\b/i;
// « rappel(le) à @X », « rappelle @X », « rappel pour @X » (mention utilisateur seulement, jamais @everyone ni rôle).
const ASK_OTHER = /\brap{1,2}el{1,2}e?s?(?:\s+(?:à|a|pour))?\s*<@!?(\d{5,25})>/i;
const IN = /\bdans\s+(\d{1,4}|une?)\s*(secondes?|sec|s|minutes?|mins?|mn|heures?|h|jours?|j)(?:\s*(\d{1,2})(?:\s*(?:minutes?|mins?|mn))?)?(?![\p{L}\d])/iu;
const AT = /(?<![\p{L}\d])(demain\s+)?(?:à|a)\s+(\d{1,2})\s*(?:h|:|heures?)\s*(\d{2})?(?![\p{L}\d])(\s+demain)?/iu;
// « rappelle-moi ce qu'on disait… » est une question, pas un rappel.
const QUESTION = /^(ce\s|ce qu|quoi|qui\s|comment|pourquoi|où|quand|quel)/i;

function unitMs(unit) {
  const u = unit.toLowerCase();
  if (u.startsWith('s')) return 1000;
  if (u.startsWith('m')) return 60_000;
  return u.startsWith('h') ? 3_600_000 : 86_400_000;
}

function atTime(m, now) {
  const hour = Number(m[2]);
  const minute = Number(m[3] || 0);
  if (hour > 23 || minute > 59) return null;
  const tomorrow = Boolean(m[1] || m[4]);
  const day = (ms) => {
    const [y, mo, d] = parisDateKey(new Date(ms)).split('-').map(Number);
    return zonedTimeToUtc(y, mo, d, hour, minute);
  };
  const today = day(now);
  // +24 h depuis midi : toujours le lendemain, même au changement d'heure.
  const [y, mo, d] = parisDateKey(new Date(now)).split('-').map(Number);
  const next = day(zonedTimeToUtc(y, mo, d, 12) + 86_400_000);
  return tomorrow || today <= now ? next : today;
}

/** { at, text } si le message demande un rappel daté, sinon null (le message suit son chemin normal). */
function parse(content, now = Date.now(), opts = {}) {
  let target = null;
  const otherM = ASK_OTHER.exec(String(content || ''));
  if (otherM && otherM[1] !== opts.botId) target = otherM[1];
  const raw = (target ? String(content).replace(otherM[0], ' rappelle-moi ') : String(content || ''))
    .replace(/<@[!&]?\d+>/g, ' ')
    .replace(/^\s*(?:c[ûu]m(?:\s+slayer)?|slayer)\b[\s,:!]*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!ASK.test(raw)) return null;
  const inM = IN.exec(raw);
  const atM = inM ? null : AT.exec(raw);
  let at = null;
  if (inM) {
    const n = /^une?$/i.test(inM[1]) ? 1 : Number(inM[1]);
    const ms = unitMs(inM[2]);
    at = now + n * ms + Number(inM[3] || 0) * (ms === 3_600_000 ? 60_000 : 0);
  } else if (atM) {
    at = atTime(atM, now);
  }
  if (!at) return null;
  const text = raw
    .replace((inM || atM)[0], ' ')
    .replace(ASK, ' ')
    .replace(/\b(stp|svp|s'il te pla[iî]t)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:.!?-]+|[\s,:.!?-]+$/g, '')
    .replace(/^(?:de\s+|d['’]|que\s+|qu['’]|pour\s+)/i, '')
    .slice(0, MAX_TEXT);
  return QUESTION.test(text) ? null : { at, text, target };
}

function rappelFile() {
  return process.env.RAPPELS_FILE || path.join(config.DATA_DIR, 'reminders.json');
}

function load(file) {
  const doc = dataIo.readJson(file, null);
  return Array.isArray(doc?.reminders) ? doc.reminders : [];
}

const save = (reminders, file) => dataIo.writeJsonAtomic(file, { reminders }, { space: 1 });

/**
 * Traite un message adressé au bot. Retourne null si ce n'est pas un rappel,
 * sinon la phrase à répondre (rappel enregistré ou refusé).
 */
function handle({ content, userId, channelId, messageId, botId, now = Date.now(), file = rappelFile() }) {
  const r = parse(content, now, { botId });
  if (!r) return null;
  if (r.at - now < MIN_DELAY_MS) return 'Trop court : compte jusqu’à dix, tu y arriveras.';
  if (r.at - now > MAX_DELAY_MS) return 'Plus de 30 jours ? Non. Note-le quelque part comme un adulte.';
  const all = load(file);
  const forOther = Boolean(r.target) && r.target !== userId;
  if (all.filter((x) => (x.by || x.user_id) === userId).length >= MAX_PER_USER) return `Tu as déjà ${MAX_PER_USER} rappels en attente. Je ne suis pas ta secrétaire.`;
  if (forOther && all.filter((x) => x.user_id === r.target).length >= MAX_PER_TARGET) return 'Il a déjà assez de rappels en attente, laisse-le respirer.';
  const entry = { user_id: forOther ? r.target : userId, channel_id: channelId, message_id: messageId, at: r.at, text: r.text };
  if (forOther) entry.by = userId;
  all.push(entry);
  save(all, file);
  const s = Math.floor(r.at / 1000);
  return forOther
    ? `Noté, je ping <@${r.target}> <t:${s}:R> (<t:${s}:f>).`
    : `Noté. Je te ping <t:${s}:R> (<t:${s}:f>).`;
}

/** Retire et retourne les rappels arrivés à échéance. */
function takeDue(now = Date.now(), file = rappelFile()) {
  const all = load(file);
  const due = all.filter((x) => x.at <= now);
  if (due.length) save(all.filter((x) => !(x.at <= now)), file);
  return due;
}

/** Message à envoyer : seule la personne rappelée est pingée (jamais le demandeur, ni @everyone). */
function delivery(r) {
  const from = r.by && r.by !== r.user_id ? ` (demandé par <@${r.by}>)` : '';
  return {
    content: `<@${r.user_id}> ⏰ Rappel${from}${r.text ? ` : ${r.text}` : ' !'}`,
    allowedMentions: { users: [r.user_id], repliedUser: false },
    ...(r.message_id ? { reply: { messageReference: r.message_id, failIfNotExists: false } } : {}),
  };
}

module.exports = { parse, handle, takeDue, delivery, MAX_PER_USER, MAX_PER_TARGET };
