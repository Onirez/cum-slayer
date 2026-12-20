'use strict';
// Offline tests: no deletion / opt-out without the creator's click on the confirmation embed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'data-delete-'));
process.env.DATA_DIR = tmp;
process.env.USERMEM_DIR = path.join(tmp, 'users');
process.env.DATA_DELETE_FILE = path.join(tmp, 'data_delete_requests.json');
process.env.MOD_LOG = path.join(tmp, 'mod.log');
delete process.env.DISCORD_BOT_TOKEN;
delete process.env.ACT_REMOTE_URL;
delete process.env.DATABASE_URL;

const root = path.join(__dirname, '..');
const um = require('../src/usermem');
const dd = require('../src/data_delete');
const config = require('../src/config');

let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };

const CREATOR = '965544860528562216';
const GUILD = '1095123126746099834';
const CH = '1571542249051783228';
const U = '111111111111111111'; // target
const V = '222222222222222222'; // another member
const REQ = '333333333333333333'; // requester

const cli = (...a) => {
  const r = spawnSync(process.execPath, [path.join(root, 'src', 'user.js'), ...a], { env: process.env, encoding: 'utf8' });
  let json = null; try { json = JSON.parse(r.stdout); } catch { /* none */ }
  return { code: r.status, json };
};

function seed(id) {
  fs.mkdirSync(process.env.USERMEM_DIR, { recursive: true });
  fs.writeFileSync(um.logPath(id), `${JSON.stringify({ m: '1', t: 1, ch: CH, c: 'salut' })}\n`);
  fs.writeFileSync(um.notesPath(id), JSON.stringify({ userId: id, notes: [{ id: 'n1', by: V, text: 'joue Sett', at: 1 }], updatedAt: 'x' }));
}
const has = (id) => fs.existsSync(um.logPath(id)) || fs.existsSync(um.notesPath(id));

// stubbed REST: records every call, never touches Discord
let calls = [];
let nextId = 5000000000000000;
dd.setRest(async (method, p, body) => {
  calls.push({ method, p, body });
  if (method === 'GET' && p === `/channels/${CH}`) return { ok: true, status: 200, data: { id: CH, guild_id: GUILD } };
  if (method === 'GET' && p === '/channels/444444444444444444') return { ok: true, status: 200, data: { id: '444444444444444444' } }; // DM: no guild
  if (method === 'POST') return { ok: true, status: 200, data: { id: String(nextId++) } };
  if (method === 'PATCH') return { ok: true, status: 200, data: {} };
  return { ok: false, status: 404, data: null };
});
const posts = () => calls.filter((c) => c.method === 'POST');
const patches = () => calls.filter((c) => c.method === 'PATCH');

(async () => {
  seed(U); seed(V);

  // ---- CLI without a channel: refused, nothing erased, nothing stored ----
  let r = cli('forget', U);
  ok(r.code === 3 && r.json && r.json.ok === false && r.json.reason === 'needs_creator_confirm', 'user forget without channel: ok:false needs_creator_confirm');
  ok(has(U) && !fs.existsSync(process.env.DATA_DELETE_FILE), 'user forget without channel deletes nothing and stores no request');
  r = cli('forget', U, 'notes');
  ok(r.json.reason === 'needs_creator_confirm' && fs.existsSync(um.notesPath(U)), 'forget notes without channel: refused');
  r = cli('optout', U);
  um.loadOptoutFresh();
  ok(r.code === 3 && r.json.reason === 'needs_creator_confirm' && !um.isOptedOut(U), 'user optout without channel: refused, not opted out');
  // channel given but no token / no Discord: embed cannot be posted -> still nothing erased
  r = cli('forget', U, 'all', '--channel', CH);
  ok(r.code === 3 && r.json.ok === false && has(U), 'channel given but embed cannot be posted: refused, nothing erased');
  r = cli('forget', U, 'all', '--dry-run');
  ok(r.json.dryRun && r.json.reason === 'needs_creator_confirm' && has(U), 'forget --dry-run: nothing erased');
  r = cli('forget', 'abc');
  ok(r.code === 2, 'invalid id rejected');

  // ---- optin stays free ----
  um.setOptout(V, true);
  r = cli('optin', V);
  um.loadOptoutFresh();
  ok(r.code === 0 && r.json.optedOut === false && !um.isOptedOut(V), 'optin works without any confirmation');
  ok(cli('get', U).json.id === U, 'user get still works');

  // ---- request: embed for the creator, nothing erased ----
  const t0 = 1_800_000_000_000;
  let q = await dd.requestDeletion({ kind: 'forget', userId: U, what: 'all', channelId: CH, requestedBy: REQ, source: 'test', now: t0 });
  ok(q.ok === false && q.reason === 'needs_creator_confirm' && q.pending && q.request_id && q.message_id, 'request returns pending needs_creator_confirm');
  ok(has(U), 'request alone erases nothing');
  const post = posts()[0].body;
  ok(post.content.includes(`<@${CREATOR}>`) && !/@everyone|@here/.test(JSON.stringify(post)), 'message content mentions the creator, never @everyone/@here');
  ok(!post.message_reference, 'no message_reference when the asking message is unknown');
  ok(post.allowed_mentions.parse.length === 0 && post.allowed_mentions.users.length === 1 && post.allowed_mentions.users[0] === CREATOR, 'allowed_mentions: users = [creator] only, parse empty');
  const emb = post.embeds[0];
  ok(emb.title === '🔒 Approbation requise' && /Rien n'est supprimé/.test(emb.description), 'embed title + nothing-deleted line');
  const fv = (n) => (emb.fields.find((f) => f.name === n) || {}).value || '';
  ok(fv('Demandé par') === `<@${REQ}>` && fv('Validation par') === `<@${CREATOR}>` && emb.description.includes(`<@${U}>`), 'embed shows who asked, who validates and who is concerned');
  ok(/historique des messages enregistrés/.test(emb.description) && /notes/.test(emb.description), 'embed lists what would be erased');
  ok(/10 min/.test(emb.footer.text) && /⏳ Expire <t:\d+:R>\s*$/.test(emb.description), 'embed ends with the live countdown, footer states the 10 min expiry');
  ok(/En attente de validation d'Onirez/.test(emb.footer.text), 'footer: pending');
  const btns = post.components[0].components;
  ok(btns.length === 2 && btns[0].label === 'Valider' && btns[1].label === 'Refuser' && btns.every((b) => !b.disabled && /^ddel:(ok|no):[a-f0-9]+$/.test(b.custom_id)), 'Valider / Refuser buttons enabled');
  const id = q.request_id;

  // duplicate ask while pending: no second embed
  const nPosts = posts().length;
  const dup = await dd.requestDeletion({ kind: 'forget', userId: U, what: 'all', channelId: CH, requestedBy: REQ, now: t0 + 1000 });
  ok(dup.duplicate && dup.request_id === id && posts().length === nPosts, 'same pending request is not posted twice');

  // DM / foreign channel refused
  const dm = await dd.requestDeletion({ kind: 'optout', userId: U, channelId: '444444444444444444', now: t0 });
  ok(dm.ok === false && !dm.pending && posts().length === nPosts, 'non-guild channel: refused, no embed');

  // ---- non-creator clicks are ignored ----
  const msgId = q.message_id;
  for (const who of [REQ, U, V]) {
    const x = await dd.handleButton({ requestId: id, decision: 'ok', clickerId: who, messageId: msgId, now: t0 + 2000 });
    ok(!x.ok && x.foreign && /Seul Onirez peut valider/.test(x.ephemeral), `click by ${who === REQ ? 'requester' : who === U ? 'target' : 'other member'}: ephemeral refuse`);
  }
  ok(has(U) && dd.get(id).status === 'pending' && patches().length === 0, 'non-creator clicks erase nothing and leave the request pending');
  const bad = await dd.handleButton({ requestId: id, decision: 'ok', clickerId: CREATOR, messageId: '999', now: t0 + 2500 });
  ok(!bad.ok && has(U), 'creator click on a different message: refused');

  // ---- creator Refuser: nothing erased ----
  const q2 = await dd.requestDeletion({ kind: 'forget', userId: V, what: 'history', channelId: CH, requestedBy: V, now: t0 });
  const no = await dd.handleButton({ requestId: q2.request_id, decision: 'no', clickerId: CREATOR, messageId: q2.message_id, now: t0 + 3000 });
  ok(no.ok && no.request.status === 'refused' && has(V), 'Refuser: nothing erased');
  const lastPatch = patches()[patches().length - 1].body;
  ok(/Refusée/.test(lastPatch.embeds[0].footer.text) && lastPatch.components[0].components.every((b) => b.disabled) && lastPatch.allowed_mentions.parse.length === 0 && !('content' in lastPatch), 'Refuser: footer updated, buttons disabled, no ping, content unchanged');
  const again = await dd.handleButton({ requestId: q2.request_id, decision: 'ok', clickerId: CREATOR, messageId: q2.message_id, now: t0 + 4000 });
  ok(!again.ok && has(V), 'a refused request cannot be validated later');

  // ---- creator Valider: executes the exact request once ----
  const okr = await dd.handleButton({ requestId: id, decision: 'ok', clickerId: CREATOR, messageId: msgId, now: t0 + 5000 });
  ok(okr.ok && okr.request.status === 'done' && !has(U), 'Valider by creator: history + notes of the target erased');
  ok(has(V), 'Valider only touches the requested member');
  const fin = patches()[patches().length - 1].body;
  ok(/Validée et exécutée/.test(fin.embeds[0].footer.text) && fin.components[0].components.every((b) => b.disabled), 'Valider: footer "Validée et exécutée", buttons disabled');
  seed(U);
  const twice = await dd.handleButton({ requestId: id, decision: 'ok', clickerId: CREATOR, messageId: msgId, now: t0 + 6000 });
  ok(!twice.ok && /déjà traitée/.test(twice.ephemeral) && has(U), 'second Valider does not execute again');

  // ---- creator asking for himself still needs the embed ----
  seed(CREATOR);
  const self = await dd.requestDeletion({ kind: 'forget', userId: CREATOR, channelId: CH, requestedBy: CREATOR, now: t0 });
  ok(self.pending && has(CREATOR), 'creator asking to delete his own data: embed, nothing erased yet');
  const selfOk = await dd.handleButton({ requestId: self.request_id, decision: 'ok', clickerId: CREATOR, messageId: self.message_id, now: t0 + 1000 });
  ok(selfOk.ok && !has(CREATOR), 'creator can then click Valider');

  // ---- optout: only after validation ----
  const o = await dd.requestDeletion({ kind: 'optout', userId: V, channelId: CH, requestedBy: V, now: t0 });
  um.loadOptoutFresh();
  ok(o.pending && !um.isOptedOut(V), 'optout request: not opted out yet');
  ok(/ne plus enregistrer/.test(posts()[posts().length - 1].body.embeds[0].description), 'optout embed explains what it does');
  await dd.handleButton({ requestId: o.request_id, decision: 'ok', clickerId: V, messageId: o.message_id, now: t0 + 1000 });
  um.loadOptoutFresh();
  ok(!um.isOptedOut(V), 'optout: a click by the member himself does nothing');
  await dd.handleButton({ requestId: o.request_id, decision: 'ok', clickerId: CREATOR, messageId: o.message_id, now: t0 + 2000 });
  um.loadOptoutFresh();
  ok(um.isOptedOut(V), 'optout: applied after the creator validates');
  um.setOptout(V, false);

  // ---- expiry ----
  seed(U);
  const e = await dd.requestDeletion({ kind: 'forget', userId: U, channelId: CH, requestedBy: U, now: t0 });
  const late = await dd.handleButton({ requestId: e.request_id, decision: 'ok', clickerId: CREATOR, messageId: e.message_id, now: t0 + dd.TTL_MS + 1 });
  ok(!late.ok && /expirée/.test(late.ephemeral) && has(U) && dd.get(e.request_id).status === 'expired', 'creator click after expiry: nothing erased, marked expired');
  const e2 = await dd.requestDeletion({ kind: 'forget', userId: U, what: 'notes', channelId: CH, requestedBy: U, now: t0 });
  const nPatch = patches().length;
  const swept = await dd.sweepExpired({ now: t0 + dd.TTL_MS + 1 });
  ok(swept >= 1 && has(U) && dd.get(e2.request_id).status === 'expired', 'sweep expires overdue requests without erasing');
  const sp = patches()[patches().length - 1].body;
  ok(patches().length > nPatch && /Expirée/.test(sp.embeds[0].footer.text) && sp.components[0].components.every((b) => b.disabled) && !('content' in sp), 'expiry: footer "Expirée", buttons disabled, content unchanged');
  ok(await dd.sweepExpired({ now: t0 + dd.TTL_MS * 5 }) === 0, 'sweep is idempotent');

  // ---- fallback channel from a recent trigger by the target ----
  const ASK = '1578383586464370860';
  fs.writeFileSync(config.TRIGGERS_FILE, JSON.stringify({ triggers: [{ message_id: ASK, channel_id: CH, guild_id: GUILD, author_id: REQ, trigger: 'mention', at: Date.now() }] }));
  const nPosts2 = posts().length;
  const fb = await dd.requestDeletion({ kind: 'optout', userId: V, requestedBy: REQ });
  ok(fb.pending && fb.channel_id === CH && posts().length === nPosts2 + 1, 'no channel but a recent trigger by the asker: embed lands in that channel');
  const fbBody = posts()[posts().length - 1].body;
  ok(fbBody.message_reference && fbBody.message_reference.message_id === ASK && fbBody.message_reference.channel_id === CH && fbBody.message_reference.fail_if_not_exists === false, 'reference set from the recent trigger when --message is missing');
  const qSame = await dd.requestDeletion({ kind: 'forget', userId: '899999999999999998', what: 'notes', channelId: CH, requestedBy: REQ, now: Date.now() });
  const pSame = posts()[posts().length - 1].body;
  ok(qSame.pending && pSame.message_reference && pSame.message_reference.message_id === ASK, 'reference set from the trigger in the known channel when --message is missing');
  const nofb = await dd.requestDeletion({ kind: 'optout', userId: '555555555555555555', requestedBy: '666666666666666666' });
  ok(!nofb.pending && nofb.reason === 'needs_creator_confirm', 'no channel and no recent trigger: refused');

  // trigger in another channel must not be used as the reference for this salon
  const OTHER_CH = '1455708291731820627';
  const ASK2 = '1578383586464370861';
  fs.writeFileSync(config.TRIGGERS_FILE, JSON.stringify({ triggers: [{ message_id: ASK2, channel_id: OTHER_CH, guild_id: GUILD, author_id: REQ, trigger: 'mention', at: Date.now() }] }));
  const qMis = await dd.requestDeletion({ kind: 'forget', userId: '899999999999999999', what: 'notes', channelId: CH, requestedBy: REQ, now: Date.now() });
  const pMis = posts()[posts().length - 1].body;
  ok(qMis.pending && !pMis.message_reference, 'no reference when the only recent trigger is in another channel');

  // ---- reply + explicit --message; still nothing erased ----
  const W = '888888888888888888';
  seed(W);
  const phrase = "C'est transmis, patron : rien n'est supprimé tant que tu valides pas.";
  const qMsg = await dd.requestDeletion({ kind: 'forget', userId: W, what: 'notes', channelId: CH, requestedBy: REQ, sourceMessageId: ASK, reply: phrase, now: t0 });
  ok(qMsg.pending && has(W), 'request with --message/--reply still erases nothing');
  const pMsg = posts()[posts().length - 1].body;
  ok(pMsg.message_reference && pMsg.message_reference.message_id === ASK && pMsg.message_reference.channel_id === CH && pMsg.message_reference.fail_if_not_exists === false, 'reference set from --message / sourceMessageId');
  ok(pMsg.embeds[0].description.startsWith(phrase) && pMsg.content === `<@${CREATOR}> approbation requise`, '--reply opens the embed description, content is only the creator ping');
  ok(pMsg.allowed_mentions.parse.length === 0 && pMsg.allowed_mentions.users[0] === CREATOR, 'allowed_mentions still only the creator');
  ok(pMsg.embeds[0].title === '🔒 Approbation requise' && pMsg.components[0].components.length === 2, 'same embed + buttons travel with the spoken reply');

  const qBad = await dd.requestDeletion({ kind: 'optout', userId: W, channelId: CH, requestedBy: REQ, sourceMessageId: ASK, reply: 'hey @everyone @here <@&123456789012345678> ok', now: t0 });
  const pBad = posts()[posts().length - 1].body;
  ok(qBad.pending && !/@everyone/.test(pBad.embeds[0].description) && !/@here/.test(pBad.embeds[0].description) && !/<@&\d+>/.test(pBad.embeds[0].description) && /hey/.test(pBad.embeds[0].description), 'reply text cannot ping @everyone/@here/@roles');

  const long = 'x'.repeat(3000);
  const qLong = await dd.requestDeletion({ kind: 'forget', userId: W, what: 'history', channelId: CH, requestedBy: REQ, sourceMessageId: ASK, reply: long, now: t0 });
  const pLong = posts()[posts().length - 1].body;
  ok(qLong.pending && pLong.embeds[0].description.length <= 4000 && pLong.embeds[0].description.includes('⏳ Expire'), 'long --reply is capped so the embed stays within limits and keeps the countdown');



  // ---- limits ----
  const many = [];
  for (let i = 0; i < 8; i++) many.push(await dd.requestDeletion({ kind: 'optout', userId: `77777777777777777${i}`, channelId: CH, now: Date.now() }));
  ok(many.filter((m) => m.pending).length <= 5 , 'pending requests are capped');

  // ---- wiring (static) ----
  const bridgeSrc = fs.readFileSync(path.join(root, 'src', 'bridge.js'), 'utf8') + fs.readFileSync(path.join(root, 'src', 'slash_handlers.js'), 'utf8');
  ok(/BUTTON_RE\.exec/.test(bridgeSrc) && /handleDataDeleteButton/.test(bridgeSrc) && /sweepExpired/.test(bridgeSrc), 'bridge handles the buttons and the expiry sweep');
  const userSrc = fs.readFileSync(path.join(root, 'src', 'user.js'), 'utf8');
  ok(!/um\.forget\(rest\[0\], what, \{ dryRun, legacyMemoryDir \}\)/.test(userSrc) && !/setOptout\(rest\[0\], cmd/.test(userSrc) && /setOptout\(rest\[0\], false\)/.test(userSrc), 'user.js never erases / opts out directly; optin only resumes');
  ok(/opt\('--message'\)/.test(userSrc) && /opt\('--reply'\)/.test(userSrc) && /sourceMessageId: srcMsg/.test(userSrc) && /reply(?:,| )/.test(userSrc), 'user.js forwards --message and --reply');
  ok(!/forget|setOptout\(.*true/.test(fs.readFileSync(path.join(root, 'src', 'act.js'), 'utf8')), 'act.js has no forget / opt-out path');

  {
    // Same palette as the plan embeds, countdown only while pending.
    const base = { id: 'abc12345', kind: 'forget', what: 'all', user_id: '111111111111111111', requested_by: '111111111111111111', expires_at: Date.now() + 600000 };
    const color = (status) => dd.buildEmbed({ ...base, status }).color;
    ok(color('pending') === 0x5865F2 && color('done') === 0x57F287 && color('failed') === 0xED4245 && color('expired') === 0x99AAB5 && color('refused') === 0x99AAB5, 'approval embed uses the plan colors per status');
    ok(dd.buildEmbed({ ...base, status: 'pending' }).description.includes('⏳ Expire <t:') && !dd.buildEmbed({ ...base, status: 'expired' }).description.includes('⏳ Expire'), 'the live countdown shows only while pending');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
