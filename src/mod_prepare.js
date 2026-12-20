'use strict';

// Contrôle des permissions de mod.js : `prepare` vérifie une action modificatrice sans l'exécuter, `validateBatch` un lot
// entier. Extrait de mod.js sans changement de comportement.

const { BOT_ID, CHANNEL_KINDS, CREATOR_ID, GUILD_ID, MAX_MUTATING, PROTECTED_FROM, api, channel, channelBody, classify, clean, guild, guildChannel, guildMember, guildRole, hasAdminBit, isProtected, member, roleBody, roles, sf } = require('./mod_api');

// ---------- Discord Agent Rules: permission check + plan + confirmation ----------
// See AGENTS.md. Every mutating action is validated, shown as a plan of REST
// requests, and only executed by bridge.js after the requester clicks Confirmer.
const { P, basePermissions, channelPermissions, highestPosition, missing, big } = require('./perms');
const scope = require('./scope');


async function nameOfUser(uid) {
  return `<@${uid}>`;
}
// Real mentions (user / channel / role) so Discord renders names in the plan embed.
function chName(ch) { return ch ? `<#${ch.id}>` : '#?'; }
function chPlain(ch) { return ch ? `#${ch.name || ch.id}` : '#?'; }

/** Overwrite source for permission computation: threads use their parent. */
async function permChannel(ch) {
  if (ch && scope.THREAD_TYPES.has(ch.type) && ch.parent_id) return channel(ch.parent_id);
  return ch;
}

async function ensureBelow(kind, targetPos, requester, botMember, g, rs) {
  const rPos = highestPosition(requester, g, rs);
  const bPos = highestPosition(botMember, g, rs);
  if (!(targetPos < rPos)) throw new Error(`refused: ${kind} is not below the requester's highest role`);
  if (!(targetPos < bPos)) throw new Error(`refused: ${kind} is not below the bot's highest role`);
}

/**
 * Validate one mutating action for `requesterId` without executing it.
 * Returns { need, permCh, requests:[{method, route, human}] }.
 * Throws "refused: ..." on any failed check.
 */
async function prepare(type, a, requesterId) {
  const g = await guild();
  const rs = await roles();
  const requester = await member(requesterId);
  if (!requester) throw new Error('refused: requester is not a member of the guild');
  const botMember = await member(BOT_ID);
  const G = GUILD_ID;
  const days = (secs) => `${Math.round((secs / 86400) * 10) / 10} j`;
  let need = []; let permCh = null; const requests = []; const later = [];
  const req = (method, route, human) => requests.push({ method, route, human });

  if (PROTECTED_FROM.has(type) && a.user_id && a.user_id !== '@me') {
    const who = await isProtected(String(a.user_id));
    if (who) throw new Error(`refused: target is the ${who}`);
  }
  const memberHierarchy = async (m) => {
    if (m.user.id === g.owner_id) throw new Error('refused: target is the server owner');
    await ensureBelow('target member', highestPosition(m, g, rs), requester, botMember, g, rs);
  };

  switch (type) {
    case 'pin': case 'unpin': {
      const ch = await guildChannel(a.channel_id); const mid = sf(a.message_id, 'message_id');
      need = [[P.PIN_MESSAGES, P.MANAGE_MESSAGES]]; permCh = ch;
      req(type === 'pin' ? 'PUT' : 'DELETE', `/channels/${ch.id}/messages/pins/${mid}`, `${type === 'pin' ? 'épingler' : 'désépingler'} le message ${mid} dans ${chName(ch)}`);
      break;
    }
    case 'create_thread': {
      const ch = await guildChannel(a.channel_id); const name = clean(a.name, 100);
      if (!name) throw new Error('name is required');
      need = [[a.private && !a.message_id ? P.CREATE_PRIVATE_THREADS : P.CREATE_PUBLIC_THREADS]]; permCh = ch;
      if (a.message_id) req('POST', `/channels/${ch.id}/messages/${sf(a.message_id, 'message_id')}/threads`, `créer le fil « ${name} » sur un message de ${chName(ch)}`);
      else req('POST', `/channels/${ch.id}/threads`, `créer le fil ${a.private ? 'privé' : 'public'} « ${name} » dans ${chName(ch)}`);
      break;
    }
    case 'delete_message': {
      const ch = await guildChannel(a.channel_id); const mid = sf(a.message_id, 'message_id');
      need = [[P.MANAGE_MESSAGES]]; permCh = ch;
      req('DELETE', `/channels/${ch.id}/messages/${mid}`, `supprimer le message ${mid} dans ${chName(ch)}`);
      break;
    }
    case 'bulk_delete': {
      const ch = await guildChannel(a.channel_id);
      const count = Math.max(1, Math.min(100, Number(a.count) || 0));
      const who = a.user_id ? ` de ${await nameOfUser(sf(a.user_id, 'user_id'))}` : '';
      need = [[P.MANAGE_MESSAGES], [P.READ_MESSAGE_HISTORY]]; permCh = ch;
      req('GET', `/channels/${ch.id}/messages?limit=${a.user_id ? 100 : count}`, 'lister les messages récents (lecture)');
      req('POST', `/channels/${ch.id}/messages/bulk-delete`, `supprimer jusqu'à ${count} messages${who} dans ${chName(ch)} (non épinglés, < 14 j)`);
      break;
    }
    case 'edit_message': {
      const ch = await guildChannel(a.channel_id); const mid = sf(a.message_id, 'message_id');
      const m = (await api('GET', `/channels/${ch.id}/messages/${mid}`)).data;
      if (m.author?.id !== BOT_ID) throw new Error('can only edit messages sent by the bot');
      if (!String(a.content ?? '').trim()) throw new Error('content is required');
      need = [[P.MANAGE_MESSAGES]]; permCh = ch;
      req('PATCH', `/channels/${ch.id}/messages/${mid}`, `modifier le message du bot ${mid} dans ${chName(ch)}`);
      break;
    }
    case 'send_message': {
      const ch = await guildChannel(a.channel_id);
      const text = clean(a.text, 60);
      if (!text) throw new Error('text is required');
      need = [[P.VIEW_CHANNEL], [scope.THREAD_TYPES.has(ch.type) ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES]]; permCh = ch;
      req('POST', `/channels/${ch.id}/messages`, `envoyer « ${text}${String(a.text).length > 60 ? '…' : ''} » dans ${chName(ch)}`);
      break;
    }
    case 'send_dm': {
      const m = await guildMember(a.user_id);
      if (!scope.hasInteracted(m.user.id)) throw new Error('refused: no prior interaction with this user (DM rule)');
      if (!String(a.text ?? '').trim()) throw new Error('text is required');
      need = [];
      req('POST', '/users/@me/channels', `ouvrir le DM avec ${await nameOfUser(m.user.id)}`);
      req('POST', '/channels/{dm}/messages', `envoyer « ${clean(a.text, 60)} » en DM`);
      break;
    }
    case 'timeout': case 'remove_timeout': {
      const m = await guildMember(a.user_id); later.push(() => memberHierarchy(m));
      need = [[P.MODERATE_MEMBERS]];
      const secs = Math.max(1, Math.min(28 * 24 * 3600, Number(a.duration_seconds) || 600));
      req('PATCH', `/guilds/${G}/members/${m.user.id}`, type === 'timeout' ? `timeout ${await nameOfUser(m.user.id)} pendant ${secs >= 3600 ? `${Math.round(secs / 360) / 10} h` : `${Math.round(secs / 6) / 10} min`}` : `retirer le timeout de ${await nameOfUser(m.user.id)}`);
      break;
    }
    case 'kick': {
      const m = await guildMember(a.user_id); later.push(() => memberHierarchy(m));
      need = [[P.KICK_MEMBERS]];
      req('DELETE', `/guilds/${G}/members/${m.user.id}`, `kick ${await nameOfUser(m.user.id)}`);
      break;
    }
    case 'ban': {
      const uid = sf(a.user_id, 'user_id');
      const m = await member(uid); if (m) later.push(() => memberHierarchy(m));
      const del = Math.max(0, Math.min(604800, Number(a.delete_message_seconds) || 0));
      need = [[P.BAN_MEMBERS]];
      req('PUT', `/guilds/${G}/bans/${uid}`, `ban ${await nameOfUser(uid)}${del ? `, supprimer ${days(del)} de messages` : ''}`);
      break;
    }
    case 'unban': {
      const uid = sf(a.user_id, 'user_id'); need = [[P.BAN_MEMBERS]];
      req('DELETE', `/guilds/${G}/bans/${uid}`, `déban user ${uid}`);
      break;
    }
    case 'add_role': case 'remove_role': {
      const m = await guildMember(a.user_id); const r = await guildRole(a.role_id);
      if (r.id === GUILD_ID || r.managed) throw new Error('cannot assign/remove @everyone or managed roles');
      if (type === 'add_role' && hasAdminBit(r.permissions)) throw new Error('granting an Administrator role is forbidden');
      later.push(() => ensureBelow(`role @${r.name}`, r.position, requester, botMember, g, rs));
      need = [[P.MANAGE_ROLES]];
      req(type === 'add_role' ? 'PUT' : 'DELETE', `/guilds/${G}/members/${m.user.id}/roles/${r.id}`, `${type === 'add_role' ? 'donner' : 'retirer'} le rôle <@&${r.id}> ${type === 'add_role' ? 'à' : 'de'} ${await nameOfUser(m.user.id)}`);
      break;
    }
    case 'create_role': case 'edit_role': {
      const b = roleBody(a);
      let r = null;
      if (type === 'edit_role') {
        r = await guildRole(a.role_id);
        if (r.managed) throw new Error('cannot edit managed roles');
        if (Object.keys(b).length === 0) throw new Error('nothing to edit');
        later.push(() => ensureBelow(`role @${r.name}`, r.position, requester, botMember, g, rs));
      } else if (!b.name) throw new Error('name is required');
      if (b.permissions !== undefined) {
        const have = basePermissions(requester, g, rs);
        const want = big(b.permissions);
        if ((want & have) !== want) throw new Error('refused: role permissions exceed the requester\'s own permissions');
      }
      need = [[P.MANAGE_ROLES]];
      if (r) req('PATCH', `/guilds/${G}/roles/${r.id}`, `modifier le rôle @${r.name} (${Object.keys(b).join(', ')})`);
      else req('POST', `/guilds/${G}/roles`, `créer le rôle @${b.name}${b.permissions ? ` (permissions ${b.permissions})` : ' (sans permissions)'}`);
      break;
    }
    case 'delete_role': {
      const r = await guildRole(a.role_id);
      if (r.id === GUILD_ID || r.managed) throw new Error('cannot delete @everyone or managed roles');
      for (const pid of [CREATOR_ID, g.owner_id]) {
        const pm = await member(pid);
        if (pm && pm.roles.includes(r.id)) throw new Error('role is held by the creator/owner; refusing');
      }
      later.push(() => ensureBelow(`role @${r.name}`, r.position, requester, botMember, g, rs));
      need = [[P.MANAGE_ROLES]];
      req('DELETE', `/guilds/${G}/roles/${r.id}`, `supprimer le rôle @${r.name}`);
      break;
    }
    case 'set_nick': {
      const nick = a.nick == null || a.nick === '' ? null : clean(a.nick, 32);
      need = [[P.MANAGE_NICKNAMES]];
      if (a.user_id === '@me' || a.user_id === BOT_ID) {
        req('PATCH', `/guilds/${G}/members/@me`, `renommer le bot en « ${nick ?? '(reset)'} »`);
      } else {
        const m = await guildMember(a.user_id); later.push(() => memberHierarchy(m));
        req('PATCH', `/guilds/${G}/members/${m.user.id}`, `renommer ${await nameOfUser(m.user.id)} en « ${nick ?? '(reset)'} »`);
      }
      break;
    }
    case 'create_channel': {
      const b = channelBody(a, true);
      let parent = null;
      if (a.parent_id) parent = await guildChannel(a.parent_id, 'parent_id');
      need = [[P.MANAGE_CHANNELS]]; permCh = parent;
      req('POST', `/guilds/${G}/channels`, `créer le salon ${Object.keys(CHANNEL_KINDS).find((k) => CHANNEL_KINDS[k] === b.type)} « ${b.name} »${parent ? ` dans ${parent.name}` : ''}`);
      break;
    }
    case 'edit_channel': {
      const ch = await guildChannel(a.channel_id);
      const b = channelBody(a, false);
      if (a.parent_id) await guildChannel(a.parent_id, 'parent_id');
      if (Object.keys(b).length === 0 && a.parent_id === undefined) throw new Error('nothing to edit');
      need = [[P.MANAGE_CHANNELS]]; permCh = ch;
      req('PATCH', `/channels/${ch.id}`, `modifier ${chName(ch)} (${[...Object.keys(b), ...(a.parent_id !== undefined ? ['parent_id'] : [])].join(', ')})`);
      break;
    }
    case 'delete_channel': {
      const ch = await guildChannel(a.channel_id);
      if ([g.system_channel_id, g.rules_channel_id, g.public_updates_channel_id].includes(ch.id)) throw new Error('refusing to delete the system/rules/updates channel');
      need = [[P.MANAGE_CHANNELS]]; permCh = ch;
      req('DELETE', `/channels/${ch.id}`, `supprimer le salon ${chName(ch)}`);
      break;
    }
    case 'move_voice': {
      const m = await guildMember(a.user_id); const ch = await guildChannel(a.channel_id);
      if (![2, 13].includes(ch.type)) throw new Error('channel_id must be a voice/stage channel');
      need = [[P.MOVE_MEMBERS]]; permCh = ch;
      req('PATCH', `/guilds/${G}/members/${m.user.id}`, `déplacer ${await nameOfUser(m.user.id)} vers ${chName(ch)}`);
      break;
    }
    case 'disconnect_voice': {
      const m = await guildMember(a.user_id);
      let voiceState;
      try {
        voiceState = (await api('GET', `/guilds/${G}/voice-states/${m.user.id}`)).data;
      } catch (e) {
        if (e.status !== 404) throw e;
      }
      if (!voiceState?.channel_id) throw new Error('refused: target is not in voice');
      const ch = await guildChannel(voiceState.channel_id);
      if (![2, 13].includes(ch.type)) throw new Error('refused: target is not in a voice or stage channel');
      need = [[P.MOVE_MEMBERS]]; permCh = ch;
      req('PATCH', `/guilds/${G}/members/${m.user.id}`, `déconnecter ${await nameOfUser(m.user.id)} de ${chName(ch)}`);
      break;
    }
    case 'create_invite': {
      const ch = await guildChannel(a.channel_id); need = [[P.CREATE_INSTANT_INVITE]]; permCh = ch;
      req('POST', `/channels/${ch.id}/invites`, `créer une invitation pour ${chName(ch)} (durée ${Number(a.max_age ?? 86400)} s, max ${Number(a.max_uses ?? 0) || '∞'} utilisations)`);
      break;
    }
    case 'create_emoji': {
      const name = String(a.name || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32);
      if (name.length < 2) throw new Error('name must be 2-32 chars [A-Za-z0-9_]');
      const u = new URL(String(a.url || ''));
      if (!['https:', 'http:'].includes(u.protocol)) throw new Error('url must be http(s)');
      need = [[P.MANAGE_GUILD_EXPRESSIONS, P.CREATE_GUILD_EXPRESSIONS]];
      req('POST', `/guilds/${G}/emojis`, `créer l'émoji :${name}: depuis ${u.hostname}`);
      break;
    }
    case 'delete_emoji': {
      const eid = sf(a.emoji_id, 'emoji_id'); need = [[P.MANAGE_GUILD_EXPRESSIONS]];
      req('DELETE', `/guilds/${G}/emojis/${eid}`, `supprimer l'émoji ${eid}`);
      break;
    }
    default: throw new Error('unknown mutating action type');
  }

  // Deterministic permission check for the requester (owner/Administrator = all).
  const src = permCh ? await permChannel(permCh) : null;
  const perms = src ? channelPermissions(requester, g, rs, src) : basePermissions(requester, g, rs);
  const lack = missing(perms, need);
  if (lack.length) throw new Error(`refused: requester lacks ${lack.join(', ')}${permCh ? ` in ${chPlain(permCh)}` : ''}`);
  // Hierarchy checks (role/member must be below the requester and the bot).
  for (const check of later) await check();
  return { need, permCh: permCh?.id || null, requests };
}

/** Validate a whole mutating batch. Any failure refuses the whole plan. */
async function validateBatch(actions, requesterId, isCreator) {
  const list = actions.slice(0, MAX_MUTATING);
  if (actions.length > MAX_MUTATING) throw new Error(`refused: max ${MAX_MUTATING} mutating actions per plan`);
  const steps = [];
  for (const [i, a] of list.entries()) {
    const type = String(a?.type || '');
    const kind = classify(type);
    try {
      if (!kind || kind === 'read') throw new Error('not a mutating action');
      if (kind === 'admin' && !isCreator) throw new Error('refused: admin actions are reserved to the creator');
      steps.push({ index: i, type, args: a, ...(await prepare(type, a || {}, requesterId)) });
    } catch (e) {
      const err = new Error(`action#${i} ${type}: ${e && e.message ? e.message : e}`);
      err.index = i;
      throw err;
    }
  }
  return steps;
}


module.exports = { prepare, validateBatch };
