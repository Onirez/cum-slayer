'use strict';
// Offline moderation checks. All Discord requests are intercepted.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const tempRoot = fs.realpathSync(os.tmpdir());
const tmp = fs.mkdtempSync(path.join(tempRoot, 'moderation-plan-'));
process.env.DATA_DIR = tmp;
process.env.MOD_LOG = path.join(tmp, 'mod.log');
process.env.PLANS_FILE = path.join(tmp, 'pending_plans.json');
process.env.DISCORD_BOT_TOKEN = 'test-token-not-real';
process.env.GUILD_ID = '700000000000000001';
process.env.BOT_APP_ID = '700000000000000002';
process.env.CREATOR_ID = '700000000000000003';
delete process.env.ACT_REMOTE_URL;

const config = require('../src/config');
const mod = require('../src/mod');

const G = config.GUILD_ID;
const CREATOR = config.CREATOR_ID;
const BOT = config.BOT_APP_ID;
const HUMAN = '111111111111111111';
const BOTUSER = '222222222222222222';
const TARGET = '333333333333333333';
const OWNER = '444444444444444444';
const MOVER = '666666666666666666';
const VC = '555555555555555555';
const CHAT = '999999999999999999';
const R_MOVE = '910000000000000001';
const R_ADMIN = '910000000000000002';
const MOVE = String(1 << 24);
const members = {
  [HUMAN]: { roles: [] }, [CREATOR]: { roles: [R_ADMIN] }, [TARGET]: { roles: [] }, [OWNER]: { roles: [] },
  [MOVER]: { roles: [R_MOVE] }, [BOT]: { roles: [R_ADMIN], bot: true }, [BOTUSER]: { roles: [R_MOVE], bot: true },
};

let inVoice = true;
let blocked = false;
let seq = 0n;
const triggers = [];
const posts = [];
const patches = [];
const edits = [];
const snowflake = () => String(((BigInt(Date.now()) - 1420070400000n) << 22n) | ++seq);
const json = (status, body) => new Response(JSON.stringify(body), { status });
const endpoint = '/guilds/' + G;
const messageRoute = '/channels/' + CHAT + '/messages';
global.fetch = async (url, init) => {
  const request = new URL(url);
  assert.equal(request.hostname, 'discord.com');
  const route = request.pathname.slice('/api/v10'.length);
  const { method } = init;
  if (method === 'POST' && route === messageRoute) {
    const msg = { id: snowflake(), ...JSON.parse(init.body) };
    posts.push(msg);
    return json(200, { id: msg.id });
  }
  if (method === 'PATCH' && route === endpoint + '/members/' + TARGET) {
    patches.push(JSON.parse(init.body));
    return json(200, {});
  }
  if (method === 'PATCH' && route.startsWith(messageRoute + '/')) {
    edits.push(JSON.parse(init.body));
    return json(200, {});
  }
  assert.equal(method, 'GET', 'unexpected mutation');
  if (route === endpoint) return json(200, { id: G, owner_id: OWNER });
  if (route === endpoint + '/roles') return json(200, [
    { id: G, permissions: '1024', position: 0 },
    { id: R_MOVE, permissions: MOVE, position: 1 },
    { id: R_ADMIN, permissions: '8', position: 2 },
  ]);
  if (route === '/channels/' + CHAT) {
    const name = 'canal-' + 'long-'.repeat(18);
    return json(200, { id: CHAT, guild_id: G, type: 0, name, permission_overwrites: [] });
  }
  if (route === '/channels/' + VC) return json(200, {
    id: VC, guild_id: G, type: 2, name: 'vocal',
    permission_overwrites: blocked ? [{ id: MOVER, type: 1, allow: '0', deny: MOVE }] : [],
  });
  const id = route.split('/').at(-1);
  if (route.startsWith(endpoint + '/members/') && members[id]) {
    const { roles, bot = false } = members[id];
    return json(200, { user: { id, bot }, roles });
  }
  if (route.startsWith(endpoint + '/voice-states/')) {
    return inVoice ? json(200, { user_id: id, channel_id: VC }) : json(404, { code: 10065 });
  }
  if (route.startsWith(messageRoute + '/')) {
    const rec = triggers.find((trigger) => trigger.message_id === id);
    if (rec) return json(200, { author: { id: rec.author_id, bot: Boolean(members[rec.author_id]?.bot) } });
  }
  throw new Error('unexpected mock route ' + route);
};

function trigger(authorId) {
  const messageId = snowflake();
  triggers.push({ message_id: messageId, channel_id: CHAT, author_id: authorId });
  fs.writeFileSync(config.TRIGGERS_FILE, JSON.stringify({ triggers }));
  return messageId;
}

const disconnect = (id = TARGET) => ({ type: 'disconnect_voice', user_id: id });
const propose = (author, actions, messageId = trigger(author), claimedAuthor = author) =>
  mod.createPlan({ actions, channelId: CHAT, messageId, claimedAuthor });

async function main() {
  const legacy = spawnSync(process.execPath, [path.join(__dirname, '../src/mod.js'), 'voice_disconnect', TARGET, '--by', MOVER], {
    encoding: 'utf8',
    env: { ...process.env, DISCORD_BOT_TOKEN: '' },
  });
  assert.equal(legacy.status, 2);
  assert.match(legacy.stderr, /disconnect_voice via act\.sh/);

  await assert.rejects(() => mod.prepare('disconnect_voice', disconnect(), HUMAN), /lacks MOVE_MEMBERS/);
  const allowed = await mod.prepare('disconnect_voice', disconnect(), OWNER);
  assert.equal(allowed.permCh, VC);
  assert.match((await propose(BOTUSER, [disconnect()])).error, /bot\/webhook authors/);
  assert.match((await propose(HUMAN, [disconnect()], trigger(HUMAN), MOVER)).error, /author_id mismatch/);

  for (const id of [CREATOR, OWNER, BOT]) {
    assert.match((await propose(MOVER, [disconnect(id)])).error, /refused: target is the/);
  }
  inVoice = false;
  assert.match((await propose(MOVER, [disconnect()])).error, /not in voice/);
  inVoice = true;
  blocked = true;
  assert.match((await propose(MOVER, [disconnect()])).error, /lacks MOVE_MEMBERS/);
  blocked = false;
  assert.equal(posts.length, 0);
  assert.equal(patches.length, 0);

  const plan = await propose(MOVER, [disconnect()]);
  assert.equal(plan.ok, true);
  assert.match(posts[0].embeds[0].description, new RegExp(`<#${VC}>`));
  assert.match(posts[0].embeds[0].description, new RegExp(`<@${TARGET}>`));
  assert.equal(posts[0].embeds[0].fields[0].value, `<@${MOVER}>`);
  assert.equal(patches.length, 0);
  assert.equal((await mod.executePlan(plan.plan_id, HUMAN, plan.plan_message_id)).ok, false);
  blocked = true;
  const refused = await mod.executePlan(plan.plan_id, MOVER, plan.plan_message_id);
  assert.equal(refused.plan.status, 'refused');
  assert.match(refused.ephemeral, /lacks MOVE_MEMBERS/);
  assert.equal(patches.length, 0);
  blocked = false;

  const source = trigger(MOVER);
  const concurrent = await Promise.all([propose(MOVER, [disconnect()], source), propose(MOVER, [disconnect()], source)]);
  const pending = concurrent.filter((p) => p.ok);
  assert.equal(pending.length, 1, 'one source message creates at most one plan');
  assert.equal(posts.length, 2);
  assert.equal(patches.length, 0);
  const confirmed = pending[0];
  const result = await mod.executePlan(confirmed.plan_id, MOVER, confirmed.plan_message_id);
  assert.equal(result.plan.status, 'done');
  assert.deepEqual(patches, [{ channel_id: null }]);
  assert.equal((await mod.executePlan(confirmed.plan_id, MOVER, confirmed.plan_message_id)).ok, false);
  assert.equal(patches.length, 1);

  // Countdown over: the sweep expires the pending plan and disables its buttons.
  const stale = await propose(MOVER, [disconnect()]);
  assert.equal(stale.ok, true);
  const staleDoc = JSON.parse(fs.readFileSync(config.PLANS_FILE, 'utf8'));
  staleDoc.plans.find((p) => p.plan_id === stale.plan_id).expires_at = Date.now() - 1000;
  fs.writeFileSync(config.PLANS_FILE, JSON.stringify(staleDoc));
  const editsBefore = edits.length;
  assert.equal(await mod.sweepExpiredPlans(), 1);
  assert.equal(mod.getPlan(stale.plan_id).status, 'expired');
  assert.equal(edits.length, editsBefore + 1);
  assert.ok(edits.at(-1).components[0].components.every((button) => button.disabled));
  assert.equal(edits.at(-1).embeds[0].fields.find((f) => f.name === 'Statut').value, '⌛ Expiré');
  assert.equal(await mod.sweepExpiredPlans(), 0);
  assert.equal((await mod.executePlan(stale.plan_id, MOVER, stale.plan_message_id)).ok, false);
  assert.equal(patches.length, 1, 'an expired plan never executes');
  posts.length = 2;

  const bulky = Array.from({ length: 10 }, () => ({ type: 'bulk_delete', channel_id: CHAT, count: 100 }));
  const oversized = await propose(CREATOR, bulky);
  assert.equal(oversized.ok, false);
  assert.match(oversized.error, /dépasse la taille/);
  assert.equal(posts.length, 2, 'oversized previews must never be posted');

  const legacyPlan = {
    ...mod.getPlan(confirmed.plan_id), plan_id: 'abcdef00', status: 'pending', results: null,
    steps: Array.from({ length: 10 }, () => ({ requests: [{ method: 'PATCH', route: endpoint, human: 'x'.repeat(220) }] })),
  };
  const doc = JSON.parse(fs.readFileSync(config.PLANS_FILE, 'utf8'));
  doc.plans.push(legacyPlan);
  fs.writeFileSync(config.PLANS_FILE, JSON.stringify(doc));
  const tooLong = await mod.executePlan(legacyPlan.plan_id, MOVER, legacyPlan.plan_message_id);
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.plan.status, 'refused');
  assert.equal(patches.length, 1, 'old plans with hidden actions must never execute');
  assert.ok(edits.at(-1).components[0].components.every((button) => button.disabled));
  assert.ok(!fs.readFileSync(process.env.MOD_LOG, 'utf8').includes('test-token-not-real'));
  console.log('moderation confirmation tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
}).finally(() => {
  assert.equal(path.dirname(fs.realpathSync(tmp)), tempRoot);
  for (const file of fs.readdirSync(tmp)) fs.unlinkSync(path.join(tmp, file));
  fs.rmdirSync(tmp);
});
