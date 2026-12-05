'use strict';
// Offline tests: mod.js voiceDisconnect (fetch mocké, aucun appel Discord).
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-disc-'));
process.env.DATA_DIR = tmp;
process.env.MOD_LOG = path.join(tmp, 'mod.log');
process.env.DISCORD_BOT_TOKEN = 'test-token-not-real';
delete process.env.ACT_REMOTE_URL;

const config = require('../src/config');
const mod = require('../src/mod');

let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };

const G = config.GUILD_ID;
const CREATOR = config.CREATOR_ID;
const BOT = config.BOT_APP_ID;
const HUMAN = '111111111111111111';
const BOTUSER = '222222222222222222';
const TARGET = '333333333333333333';
const OWNER = '444444444444444444';
const MOVER = '666666666666666666';
const ADMIN = '777777777777777777';
const DENIED = '888888888888888888';
const VC = '555555555555555555';
const R_MOVE = '910000000000000001';
const R_ADMIN = '910000000000000002';
const MEMBERS = {
  [HUMAN]: { roles: [] }, [CREATOR]: { roles: [] }, [TARGET]: { roles: [] }, [OWNER]: { roles: [] },
  [MOVER]: { roles: [R_MOVE] }, [ADMIN]: { roles: [R_ADMIN] }, [DENIED]: { roles: [R_MOVE] },
};

let inVoice = true;
let patchStatus = 200;
let calls = [];
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
global.fetch = async (url, init = {}) => {
  const method = init.method || 'GET';
  const u = String(url).replace('https://discord.com/api/v10', '');
  calls.push(`${method} ${u}`);
  if (u === `/guilds/${G}`) return json(200, { id: G, owner_id: OWNER });
  if (u === `/guilds/${G}/roles`) return json(200, [
    { id: G, permissions: '1024', position: 0 },
    { id: R_MOVE, permissions: String(1 << 24), position: 1 },
    { id: R_ADMIN, permissions: '8', position: 2 },
  ]);
  if (u === `/channels/${VC}`) return json(200, { id: VC, guild_id: G, type: 2, permission_overwrites: [{ id: DENIED, type: 1, allow: '0', deny: String(1 << 24) }] });
  let m = u.match(new RegExp(`^/guilds/${G}/members/(\\d+)$`));
  if (m && method === 'GET') {
    if (MEMBERS[m[1]]) return json(200, { user: { id: m[1], bot: false }, roles: MEMBERS[m[1]].roles });
    if (m[1] === BOTUSER) return json(200, { user: { id: m[1], bot: true }, roles: [] });
    return json(404, { message: 'Unknown Member' });
  }
  m = u.match(new RegExp(`^/guilds/${G}/voice-states/(\\d+)$`));
  if (m) return inVoice ? json(200, { user_id: m[1], channel_id: VC }) : json(404, { message: 'Unknown Voice State', code: 10065 });
  if (method === 'PATCH' && u === `/guilds/${G}/members/${TARGET}`) {
    return patchStatus === 200 ? json(200, {}) : json(patchStatus, { message: 'Missing Permissions', code: 50013 });
  }
  return json(500, { message: `unexpected ${method} ${u}` });
};
const patched = () => calls.filter((c) => c.startsWith('PATCH')).length;
const reset = () => { calls = []; mod.resetCache && mod.resetCache(); };

(async () => {
  let r = await mod.voiceDisconnect({ userId: TARGET, by: BOTUSER });
  ok(!r.ok && r.reason === 'bot_requester' && patched() === 0, 'un bot ne peut jamais déclencher');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET, by: BOT });
  ok(!r.ok && r.reason === 'bot_requester' && patched() === 0, 'le bot lui-même ne peut pas déclencher');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET, by: '999999999999999999' });
  ok(!r.ok && r.reason === 'requester_not_member' && patched() === 0, 'demandeur inconnu refusé');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET });
  ok(!r.ok && r.reason === 'invalid_requester' && patched() === 0, '--by manquant refusé');
  reset();
  r = await mod.voiceDisconnect({ userId: BOT, by: MOVER });
  ok(!r.ok && r.reason === 'target_is_bot' && patched() === 0, 'le bot ne peut pas être ciblé');
  reset();
  r = await mod.voiceDisconnect({ userId: CREATOR, by: MOVER });
  ok(!r.ok && r.reason === 'target_protected' && patched() === 0, 'créateur protégé contre un autre humain');
  reset();
  r = await mod.voiceDisconnect({ userId: OWNER, by: MOVER });
  ok(!r.ok && r.reason === 'target_protected' && patched() === 0, 'propriétaire du serveur protégé');
  reset();
  inVoice = false;
  r = await mod.voiceDisconnect({ userId: TARGET, by: MOVER });
  ok(!r.ok && r.reason === 'not_in_voice' && patched() === 0, 'cible hors vocal : rien ne part');
  reset();
  inVoice = true; patchStatus = 403;
  r = await mod.voiceDisconnect({ userId: TARGET, by: MOVER });
  ok(!r.ok && r.reason === 'missing_permission_move_members', '403 -> missing_permission_move_members');
  reset();
  patchStatus = 200;
  r = await mod.voiceDisconnect({ userId: TARGET, by: MOVER });
  ok(r.ok && r.disconnected === TARGET && patched() === 1, 'membre avec Déplacer des membres : déconnexion');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET, by: HUMAN });
  ok(!r.ok && r.reason === 'requester_lacks_move_members' && patched() === 0, 'humain sans permission : refusé');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET, by: DENIED });
  ok(!r.ok && r.reason === 'requester_lacks_move_members' && patched() === 0, 'permission refusée par overwrite du salon vocal : refusé');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET, by: ADMIN });
  ok(r.ok && patched() === 1, 'Administrateur : déconnexion');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET, by: OWNER });
  ok(r.ok && patched() === 1, 'propriétaire du serveur : déconnexion');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET, by: CREATOR });
  ok(r.ok && patched() === 1, 'créateur : déconnexion');
  reset();
  r = await mod.voiceDisconnect({ userId: TARGET, by: MOVER, dryRun: true });
  ok(r.ok && patched() === 0, 'dry-run : pas de PATCH');

  const log = fs.readFileSync(process.env.MOD_LOG, 'utf8');
  ok(/voice_disconnect by=\d+ target=\d+ .*reason=bot_requester/.test(log) && !log.includes('test-token'), 'journal mod.log sans jeton');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
