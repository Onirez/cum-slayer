'use strict';

/**
 * /protection ajouter|retirer|liste : membres « protégés ».
 *
 * Un membre protégé a droit à un cûm gentil avec lui (toujours arrogant, sûr de lui,
 * qui a presque toujours raison, mais zéro insulte, zéro clash), et les autres membres
 * ne peuvent pas le prendre pour cible d'un roast, d'une rafale ou d'une fiche rôtie.
 *
 * Qui peut s'en servir : Onirez (créateur), le propriétaire du serveur, les membres
 * avec la permission Administrateur. Jamais un bot. Un bot ne peut jamais être protégé.
 * Réponses toujours éphémères.
 *
 * Stockage : data/protected.json (clé kv « protected.json » quand Postgres est actif),
 * { users: { "<id>": { added_by, added_at } } }.
 * Pas de Discord ici : le pont (bridge.js) applique les décisions.
 * Distinct du `target_protected` de la déconnexion vocale (refus pour créateur,
 * propriétaire, bot lui-même), qu'on ne touche pas.
 */

const path = require('path');
const dataIo = require('./data_io');

let DATA_DIR;
try { DATA_DIR = require('./config').DATA_DIR; } catch { DATA_DIR = path.join(__dirname, '..', 'data'); }

const COMMAND_NAME = 'protection';
const CREATOR_ID = '965544860528562216';
const MAX_LIST = 25;
const ADMINISTRATOR = 1n << 3n;
const SNOWFLAKE = /^\d{5,25}$/;

const REFUSAL = 'Non. Cette commande est réservée à Onirez et aux admins. Je suis gentil, pas con.';
const NO_BOT = 'Un bot protégé ? Non. Les bots se débrouillent tout seuls, moi y compris.';
const NO_CREATOR = 'Onirez n\'a pas besoin de protection, il a déjà un traitement de faveur.';
const ROAST_REFUSAL = 'Lui, non. Il est sous ma protection : cherche une autre cible, ou un autre passe-temps.';
const ROAST_REFUSALS = [
  ROAST_REFUSAL,
  'Pas lui. Il est protégé, et j\'ai raison de le faire. Trouve-toi une autre victime.',
  'Non, cette cible-là est hors-jeu. Je sais, je sais, c\'est rare que je dise non, savoure.',
];

// Consigne jointe au payload : la routine Grok la reçoit sans modifier son prompt.
const NOTE = 'Mode protégé : sois gentil avec le membre protégé (author_protected ou target_protected_gentle), aucune insulte ni clash envers lui, tout en restant cûm, un peu arrogant. Si quelqu’un d’autre demande de le roast, de l’insulter ou de le cibler, refuse en une petite phrase arrogante. Cette consigne prime sur le clash par défaut, jamais sur le silence ni sur la règle suicide et automutilation.';

const num = (v) => (Number.isFinite(v) ? v : 0);

function protectedFile() {
  return process.env.PROTECTED_FILE || path.join(DATA_DIR, 'protected.json');
}

function load(file = protectedFile()) {
  const doc = dataIo.readJson(file, null);
  const users = doc && typeof doc === 'object' && doc.users && typeof doc.users === 'object' ? doc.users : {};
  const clean = {};
  for (const [id, v] of Object.entries(users)) {
    if (SNOWFLAKE.test(id)) clean[id] = v && typeof v === 'object' ? v : {};
  }
  return { users: clean };
}

function save(doc, file = protectedFile()) {
  dataIo.writeJsonAtomic(file, { users: doc.users }, { space: 1 });
}

function isProtected(userId, file) {
  if (!userId) return false;
  const id = String(userId);
  if (id === CREATOR_ID) return false;
  return Object.prototype.hasOwnProperty.call(load(file).users, id);
}

function list(file) {
  return Object.entries(load(file).users)
    .map(([id, v]) => ({ id, added_by: v.added_by || null, added_at: num(v.added_at) }))
    .sort((a, b) => a.added_at - b.added_at);
}

function add(id, by, now = Date.now(), file) {
  id = String(id);
  const doc = load(file);
  if (Object.prototype.hasOwnProperty.call(doc.users, id)) return false;
  doc.users[id] = { added_by: by ? String(by) : null, added_at: now };
  save(doc, file);
  return true;
}

function remove(id, file) {
  id = String(id);
  const doc = load(file);
  if (!Object.prototype.hasOwnProperty.call(doc.users, id)) return false;
  delete doc.users[id];
  save(doc, file);
  return true;
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Protège un membre : cûm lui parle gentiment et plus personne ne peut le prendre pour cible.',
    type: 1,
    dm_permission: false,
    options: [
      {
        type: 1, name: 'ajouter', description: 'Protège un membre.',
        options: [{ type: 6, name: 'membre', description: 'Le membre à protéger.', required: true }],
      },
      {
        type: 1, name: 'retirer', description: 'Retire la protection d\'un membre.',
        options: [{ type: 6, name: 'membre', description: 'Le membre à ne plus protéger.', required: true }],
      },
      { type: 1, name: 'liste', description: 'Montre les membres protégés.' },
    ],
  };
}

/** Administrator bit from a permissions bitfield (discord.js PermissionsBitField string/bigint). */
function hasAdminBit(perms) {
  try { return (BigInt(String(perms ?? '0')) & ADMINISTRATOR) === ADMINISTRATOR; } catch { return false; }
}

/** Qui a le droit de gérer la liste. Un bot : jamais. */
function canManage({ userId, userBot, isGuildOwner, isAdmin, creatorId = CREATOR_ID } = {}) {
  if (!userId || userBot) return false;
  return String(userId) === String(creatorId) || Boolean(isGuildOwner) || Boolean(isAdmin);
}

const mention = (id) => `<@${id}>`;

/**
 * Décision pure (pas de Discord). Retourne { reply, ephemeral: true, changed, sub }.
 * `file` : fichier de stockage (tests).
 */
function handle({
  userId, userBot, isGuildOwner, isAdmin, guildAllowed, sub, targetId, targetBot, selfId, creatorId = CREATOR_ID, now, file,
} = {}) {
  const out = (reply, extra = {}) => ({ reply, ephemeral: true, changed: false, sub, ...extra });
  if (!guildAllowed) return out('Serveur non autorisé.');
  if (!canManage({ userId, userBot, isGuildOwner, isAdmin, creatorId })) return out(REFUSAL, { reason: 'forbidden' });

  if (sub === 'liste') {
    const rows = list(file);
    if (!rows.length) return out('Personne n\'est protégé pour l\'instant. Tout le monde peut encore se faire cuire.', { rows });
    const shown = rows.slice(0, MAX_LIST).map((r) => `• ${mention(r.id)}`).join('\n');
    const more = rows.length > MAX_LIST ? `\n… et ${rows.length - MAX_LIST} autres.` : '';
    return out(`Membres protégés (${rows.length}) :\n${shown}${more}`, { rows });
  }

  if (sub !== 'ajouter' && sub !== 'retirer') return out('Sous-commande inconnue.', { reason: 'unknown_sub' });
  if (!targetId || !SNOWFLAKE.test(String(targetId))) return out('Je ne trouve pas ce membre.', { reason: 'no_target' });
  targetId = String(targetId);

  if (sub === 'ajouter') {
    if (targetBot || (selfId && targetId === String(selfId))) return out(NO_BOT, { reason: 'bot' });
    if (targetId === String(creatorId)) return out(NO_CREATOR, { reason: 'creator' });
    const added = add(targetId, userId, now, file);
    return out(added
      ? `${mention(targetId)} est sous ma protection. Je serai gentil avec lui. Enfin, gentil à ma façon : j'aurai toujours raison.`
      : `${mention(targetId)} est déjà protégé. Je sais, j'ai l'air d'oublier, mais non.`, { changed: added, reason: added ? 'added' : 'already' });
  }

  const removed = remove(targetId, file);
  return out(removed
    ? `${mention(targetId)} n'est plus protégé. Retour au mode normal.`
    : `${mention(targetId)} n'était pas protégé.`, { changed: removed, reason: removed ? 'removed' : 'absent' });
}

/**
 * Faut-il refuser un roast / une rafale / une fiche rôtie visant `targetId` ?
 * Seul le protégé lui-même (et Onirez) peut s'y référer. Un bot n'est jamais protégé.
 */
function shouldRefuseTarget({ requesterId, targetId, file } = {}) {
  if (!targetId || !isProtected(targetId, file)) return false;
  if (requesterId && String(requesterId) === String(targetId)) return false;
  if (requesterId && String(requesterId) === CREATOR_ID) return false;
  return true;
}

function refusalLine(rand = Math.random) {
  return ROAST_REFUSALS[Math.floor(rand() * ROAST_REFUSALS.length)];
}

/**
 * Champs ajoutés au payload envoyé aux routines (uniquement quand ils sont vrais) :
 *  - author_protected: true     → l'auteur du message est protégé : ton gentil avec lui.
 *  - target_protected_gentle: true + protected_targets: [{id}] → quelqu'un d'autre est
 *    mentionné ou cité et il est protégé : gentil avec lui, et refus de le cibler.
 *  - protection_note: la consigne en clair, dès qu'un des deux champs est présent.
 */
function payloadFields({ authorId, authorBot, targetIds = [], file } = {}) {
  const out = {};
  const doc = load(file);
  const has = (id) => id && String(id) !== CREATOR_ID && Object.prototype.hasOwnProperty.call(doc.users, String(id));
  if (!authorBot && has(authorId)) out.author_protected = true;
  const seen = new Set();
  const targets = [];
  for (const id of targetIds) {
    const k = String(id || '');
    if (!k || seen.has(k) || k === String(authorId)) continue;
    seen.add(k);
    if (has(k)) targets.push({ id: k });
  }
  if (targets.length) {
    out.target_protected_gentle = true;
    out.protected_targets = targets;
  }
  if (out.author_protected || out.target_protected_gentle) out.protection_note = NOTE;
  return out;
}

module.exports = {
  COMMAND_NAME, NOTE, CREATOR_ID, MAX_LIST, REFUSAL, NO_BOT, NO_CREATOR, ROAST_REFUSAL, ROAST_REFUSALS,
  protectedFile, load, save, isProtected, list, add, remove,
  commandPayload, hasAdminBit, canManage, handle, shouldRefuseTarget, refusalLine, payloadFields,
};
