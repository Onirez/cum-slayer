'use strict';
// Offline tests for /stats registration, /fiche, and interaction follow-up. No Discord, no Fly.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slash-'));
process.env.USERMEM_DIR = path.join(tmp, 'users');
process.env.SLASH_IX_FILE = path.join(tmp, 'slash-ix.json');
delete process.env.ACT_REMOTE_URL;

const root = path.join(__dirname, '..');
const um = fs.existsSync(path.join(root, 'usermem.js')) ? require('../usermem') : require('../src/usermem');
const slash = fs.existsSync(path.join(root, 'slash.js')) ? require('../slash') : require('../src/slash');
const actJs = fs.existsSync(path.join(root, 'act.js')) ? path.join(root, 'act.js') : path.join(root, 'src', 'act.js');

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };

const A = '111111111111111111';
const B = '222222222222222222';
const C = '333333333333333333';
const BOT = '444444444444444444';
const OUT = '555555555555555555';
const SELF = '1574150367325855856';
const now = 1_700_000_000_000;

function add(id, { t, ch, cn, c, n, b } = {}) {
  const e = um.makeEntry({
    messageId: `${id}-${t}`,
    channelId: ch,
    channelName: cn,
    timestamp: t,
    content: c || 'hello',
    name: n,
    bot: Boolean(b),
  });
  fs.mkdirSync(um.usersDir(), { recursive: true });
  fs.appendFileSync(um.logPath(id), `${JSON.stringify(e)}\n`);
}

// --- command payloads ---
ok(um.KEEP === 400, 'default usermem cap is 400 messages per user');
const statsCmd = slash.statsPayload();
ok(statsCmd.name === 'stats' && statsCmd.type === 1 && statsCmd.dm_permission === false, '/stats is a guild chat-input command');
ok(!statsCmd.default_member_permissions, '/stats is visible to everyone');
ok(!statsCmd.options || statsCmd.options.length === 0, '/stats has no options');
ok(typeof slash.classementPayload !== 'function' && typeof slash.buildClassementEmbed !== 'function', '/classement helpers are gone');
ok(slash.RETIRED_COMMANDS.includes('classement'), 'classement is listed as a retired command to unregister');

const ficheCmd = slash.fichePayload();
ok(ficheCmd.name === 'fiche' && ficheCmd.type === 1 && ficheCmd.dm_permission === false, '/fiche is a guild chat-input command');
ok(!ficheCmd.default_member_permissions, '/fiche is visible to everyone');
const membreOpt = (ficheCmd.options || []).find((o) => o.name === 'membre');
ok(membreOpt && membreOpt.type === 6 && membreOpt.required === true, 'membre is a required user option');

// --- leaderboard ---
add(A, { t: now - 2 * 3600 * 1000, ch: '10', cn: 'blabla', c: 'yo', n: 'Alice' });
add(A, { t: now - 3 * 3600 * 1000, ch: '10', cn: 'blabla', c: 'encore', n: 'Alice' });
add(A, { t: now - 4 * 3600 * 1000, ch: '20', cn: 'agent-3', c: 'tech', n: 'Alice' });
add(B, { t: now - 1 * 3600 * 1000, ch: '10', cn: 'blabla', c: 'salut', n: 'Bob' });
add(C, { t: now - 20 * 24 * 3600 * 1000, ch: '10', cn: 'blabla', c: 'vieux', n: 'Carole' }); // 20 days ago
add(BOT, { t: now - 1000, ch: '10', cn: 'blabla', c: 'beep', n: 'NotAHuman', b: true });
add(OUT, { t: now - 1000, ch: '10', cn: 'blabla', c: 'secret', n: 'Opted' });
add(SELF, { t: now - 1000, ch: '10', cn: 'blabla', c: 'moi', n: 'cûm slayer' });
um.setOptout(OUT, true);

const week = um.leaderboard({ period: '7j', now, selfId: SELF });
ok(week.period === '7j' && week.rows.length === 4, '7j leaderboard has Alice, Bob, the other bot, and cûm slayer (opt-out and old message excluded)');
ok(week.rows[0].id === A && week.rows[0].count === 3 && week.rows[0].name === 'Alice' && !week.rows[0].bot, 'Alice is first with 3 messages');
ok(week.rows[0].top_channel === '#blabla', 'top channel is the one with the most messages');
ok(week.rows[1].id === B && week.rows[1].count === 1 && !week.rows[1].bot, 'Bob is second (same count as the bots, name sorts first)');
const selfRow = week.rows.find((r) => r.id === SELF);
ok(selfRow && selfRow.bot === true && selfRow.count === 1 && selfRow.name === 'cûm slayer', 'the bot itself is included and marked as a bot');
ok(week.rows.some((r) => r.id === BOT && r.bot === true && r.count === 1 && r.name === 'NotAHuman'), 'other bots are still included and flagged');
ok(!week.rows.some((r) => r.id === OUT || r.id === C), 'skips opted-out and out-of-window users');

const month = um.leaderboard({ period: '30j', now, selfId: SELF });
ok(month.rows.length === 5 && month.rows.some((r) => r.id === C && r.count === 1), '30j includes Carole\'s 20-day-old message');

const all = um.leaderboard({ period: 'tout', now, selfId: SELF });
ok(all.rows.length === 5 && all.rows.some((r) => r.id === BOT && r.bot) && all.rows.some((r) => r.id === SELF && r.bot), 'tout includes the same people as 30j here, including this bot');

const chOnly = um.leaderboard({ period: '7j', channelId: '20', now, selfId: SELF });
ok(chOnly.rows.length === 1 && chOnly.rows[0].id === A && chOnly.rows[0].count === 1, 'salon filter counts only that channel');

const empty = um.leaderboard({ period: '7j', channelId: '999', now, selfId: SELF });
ok(empty.rows.length === 0, 'unknown salon yields an empty board');

// cap at 10
for (let i = 0; i < 12; i++) {
  const id = `81${String(i).padStart(16, '0')}`;
  add(id, { t: now - 1000, ch: '10', cn: 'blabla', c: 'x', n: `U${i}` });
}
const top = um.leaderboard({ period: '7j', now, selfId: SELF, limit: 10 });
ok(top.rows.length === 10, 'leaderboard is capped at 10');

// --- cooldowns ---
slash.resetLimitsForTests();
ok(slash.checkCooldown('stats', A, slash.STATS_COOLDOWN_MS, now).ok, 'first /stats is allowed');
slash.markCooldown('stats', A, now);
ok(!slash.checkCooldown('stats', A, slash.STATS_COOLDOWN_MS, now + 1_000).ok, 'same user is on a 30 s stats cooldown');
ok(slash.checkCooldown('stats', B, slash.STATS_COOLDOWN_MS, now + 1_000).ok, 'another user is not blocked by the first cooldown');
ok(slash.checkCooldown('stats', A, slash.STATS_COOLDOWN_MS, now + slash.STATS_COOLDOWN_MS).ok, 'stats allowed again after 30 s');

ok(slash.checkCooldown('fiche', A, slash.FICHE_COOLDOWN_MS, now).ok, 'first /fiche is allowed');
slash.markCooldown('fiche', A, now);
ok(!slash.checkCooldown('fiche', A, slash.FICHE_COOLDOWN_MS, now + 59_000).ok, 'same user is on a 60 s fiche cooldown');
ok(slash.checkCooldown('fiche', A, slash.FICHE_COOLDOWN_MS, now + slash.FICHE_COOLDOWN_MS).ok, 'fiche allowed again after 60 s');

ok(slash.checkFicheHourly(now).ok, 'hourly fiche cap starts empty');
for (let i = 0; i < slash.FICHE_HOURLY_MAX; i++) slash.markFicheHourly(now + i);
ok(!slash.checkFicheHourly(now + 1_000).ok, '21st AI fiche in an hour is refused');
ok(slash.checkFicheHourly(now + slash.FICHE_HOURLY_MS + 2_000).ok, 'hourly cap rolls off after an hour');

// --- decideFiche ---
const ctxA = um.contextFor(A, { limit: 15, role: 'target' });
ok(ctxA.notes && ctxA.recent.length && ctxA.stats, 'target context has notes/stats/recent shape');
const dOk = slash.decideFiche({ target: { id: A, bot: false, username: 'alice' }, selfId: SELF, isOptedOut: (id) => um.isOptedOut(id), context: (id) => um.contextFor(id, { limit: 15, role: 'target' }) });
ok(dOk.ok && dOk.reason === 'ok', '/fiche proceeds when the target has public data');

const dOut = slash.decideFiche({ target: { id: OUT, bot: false }, selfId: SELF, isOptedOut: (id) => um.isOptedOut(id), context: (id) => um.contextFor(id) });
ok(!dOut.ok && dOut.reason === 'optout' && dOut.reply === slash.NO_DATA_REPLY, 'opted-out target is refused locally with the insignifiant line');

const ghost = '999999999999999999';
const dNone = slash.decideFiche({ target: { id: ghost, bot: false }, selfId: SELF, isOptedOut: () => false, context: () => ({ notes: [], recent: [], stats: null }) });
ok(!dNone.ok && dNone.reason === 'no_data' && dNone.reply === slash.NO_DATA_REPLY, 'target with no data is refused locally, no AI');

const dBot = slash.decideFiche({ target: { id: BOT, bot: true, username: 'rob' }, selfId: SELF, isOptedOut: () => false, context: () => ({ notes: ['x'], recent: ['y'], stats: { logged: 1 } }) });
ok(dBot.ok && dBot.reason === 'ok', 'bot target with public data proceeds to the AI fiche');

const dSelf = slash.decideFiche({ target: { id: SELF, bot: false }, selfId: SELF, isOptedOut: () => false, context: () => ({ notes: ['x'], recent: ['y'], stats: { logged: 1 } }) });
ok(dSelf.ok && dSelf.reason === 'ok', 'the bot itself can be portraitured');

const emptyBot = slash.decideFiche({ target: { id: BOT, bot: true, username: 'quietbot' }, selfId: SELF, isOptedOut: () => false, context: () => ({ notes: [], recent: [], stats: null }) });
ok(emptyBot.ok && emptyBot.reason === 'ok', 'bot with no usermem still proceeds from guild/user identity');
const emptySelf = slash.decideFiche({ target: { id: SELF, bot: true, username: 'cum slayer' }, selfId: SELF, isOptedOut: () => false, context: () => ({ notes: [], recent: [], stats: null }) });
ok(emptySelf.ok && emptySelf.reason === 'ok', 'self with only light/no logs still proceeds');

// --- payload: no token, expected fields ---
const SECRET = 'super-secret-interaction-token-do-not-leak';
const payload = slash.buildFichePayload({
  guildId: '1095123126746099834',
  channelId: '1574094942085586995',
  inAgents: true,
  requester: { id: B, username: 'bob', display_name: 'Bob', bot: false },
  target: { id: A, username: 'alice', display_name: 'Alice', bot: false },
  targetContext: ctxA,
  interactionId: '123456789012345678',
});
ok(payload.trigger === 'slash_fiche', 'payload trigger is slash_fiche');
ok(payload.author.id === B && payload.target.id === A, 'author is the requester, target is the subject');
ok(payload.users.author.id === A && payload.users.target.id === A, 'users.author and users.target are the subject\'s usermem block');
ok(Array.isArray(payload.users.author.notes) && Array.isArray(payload.users.author.recent) && payload.users.author.stats, 'target block has notes, stats, recent');
ok(payload.interaction && payload.interaction.id === '123456789012345678' && payload.interaction.command === 'fiche' && payload.interaction.token_held === true, 'interaction info is present without the token');
ok(!Object.prototype.hasOwnProperty.call(payload.interaction, 'token'), 'interaction.token is not a payload field');
ok(!slash.payloadContainsSecret(payload, SECRET), 'payload builder does not include a held token');
ok(payload.message_id === null, 'slash_fiche has no target message_id');
ok(payload.target.bot === false && !payload.target.member, 'human payload has no member snapshot unless provided');

const member = {
  id: BOT,
  displayName: 'NotAHuman',
  nickname: 'rob',
  joinedTimestamp: Date.parse('2024-02-01T12:00:00Z'),
  guild: { id: '1095123126746099834' },
  roles: { cache: new Map([
    ['1095123126746099834', { id: '1095123126746099834', name: 'everyone', position: 0 }],
    ['2', { id: '2', name: 'Bots', position: 3 }],
    ['3', { id: '3', name: 'Music', position: 2 }],
  ]) },
  presence: { status: 'online' },
  user: { id: BOT, username: 'NotAHuman', bot: true, createdTimestamp: Date.parse('2023-06-01T00:00:00Z') },
};
const info = slash.ficheMemberInfo(member, member.user);
ok(info && info.bot === true && info.username === 'NotAHuman' && info.joined_at === '2024-02-01T12:00:00.000Z', 'ficheMemberInfo keeps join date and bot flag');
ok(info.roles.map((r) => r.name).join(',') === 'Bots,Music', '@everyone is stripped and roles are ordered by position');
ok(info.status === 'online' && info.nickname === 'rob', 'presence and nickname are kept');

const botPayload = slash.buildFichePayload({
  guildId: '1095123126746099834',
  channelId: '1574094942085586995',
  inAgents: true,
  requester: { id: B, username: 'bob', display_name: 'Bob', bot: false },
  target: { id: BOT, username: 'NotAHuman', display_name: 'NotAHuman', bot: true },
  targetContext: { id: BOT, role: 'target', name: 'NotAHuman', notes: [], stats: null, recent: [] },
  interactionId: '123456789012345678',
  member: info,
});
ok(botPayload.target.bot === true && botPayload.target.member.joined_at === info.joined_at, 'bot fiche payload includes member snapshot');
ok(botPayload.users.author.member && botPayload.users.target.member.roles[0].name === 'Bots', 'users.author/target carry the same member snapshot');
ok(/membre OU un bot/.test(botPayload.users.usage), 'usage hint allows bot targets');

ok(/notes, messages publics/i.test(payload.users.usage) && /sans inventer/i.test(payload.users.usage), 'usage hint stays on public notes, messages, and member info, without inventing');

// --- pending store: tokens on disk, never in logs ---
const saved = slash.savePending({
  id: '123456789012345678',
  applicationId: '1574150367325855856',
  token: SECRET,
  channelId: '1574094942085586995',
  guildId: '1095123126746099834',
  userId: B,
  now,
});
ok(saved.id === '123456789012345678', 'pending interaction is stored by id');
const rec = slash.getPending('123456789012345678', now + 1000);
ok(rec && rec.token === SECRET && rec.application_id === '1574150367325855856', 'getPending returns the stored token to the bridge (not to the routine)');
ok(!slash.getPending('nope', now), 'unknown id is not found');
ok(!slash.getPending('123456789012345678', now + 15 * 60 * 1000), 'expired interactions are purged');

slash.savePending({
  id: '111',
  applicationId: '1574150367325855856',
  token: SECRET,
  channelId: '1',
  userId: B,
  now,
});
ok(slash.deletePending('111') && !slash.getPending('111', now + 1), 'deletePending removes the record after a successful follow-up');

// File mode should be 0600 when written
slash.savePending({
  id: '222',
  applicationId: '1574150367325855856',
  token: SECRET,
  channelId: '1',
  userId: B,
  now,
});
const mode = fs.statSync(process.env.SLASH_IX_FILE).mode & 0o777;
ok(mode === 0o600, `slash-ix file is mode 0600 (got ${mode.toString(8)})`);

// --- act.sh follow-up dry-run must not print the token ---
slash.savePending({
  id: '999888777666555444',
  applicationId: '1574150367325855856',
  token: SECRET,
  channelId: '1574094942085586995',
  userId: B,
  now: Date.now(),
});
const ran = spawnSync(process.execPath, [actJs, '--dry-run'], {
  encoding: 'utf8',
  env: { ...process.env, DRY_RUN: '1' },
  input: JSON.stringify({
    channel_id: '1574094942085586995',
    message_id: null,
    interaction_id: '999888777666555444',
    reply: 'Portrait de test, zéro ping.',
    react: null,
    memory_append: [],
    skill_create: null,
  }),
});
const out = `${ran.stdout || ''}${ran.stderr || ''}`;
ok(ran.status === 0, `act.js --dry-run with interaction_id exits 0 (status=${ran.status}, err=${(ran.stderr || '').slice(0, 200)})`);
ok(/dry-run PATCH \/webhooks/.test(out) && /interaction-token/.test(out), 'dry-run describes a webhook edit without the raw token path');
ok(!out.includes(SECRET), 'act.js output never prints the interaction token');
ok(/Portrait de test/.test(out), 'dry-run still shows the fiche text');

// missing / expired interaction_id
const missing = spawnSync(process.execPath, [actJs, '--dry-run'], {
  encoding: 'utf8',
  env: { ...process.env, DRY_RUN: '1' },
  input: JSON.stringify({ interaction_id: '000', reply: 'nope', channel_id: '1', message_id: null }),
});
ok(missing.status !== 0 && /unknown or expired/i.test(`${missing.stderr || ''}${missing.stdout || ''}`), 'unknown interaction_id is refused');

// --- /memoire: self-service view and forget (own data only) ---
const memoireCmd = slash.memoirePayload();
ok(memoireCmd.name === 'memoire' && memoireCmd.type === 1 && memoireCmd.dm_permission === false, '/memoire is a guild chat-input command');
ok(!memoireCmd.default_member_permissions, '/memoire is visible to everyone');
const memoireSubs = memoireCmd.options || [];
ok(memoireSubs.length === 2 && memoireSubs.every((o) => o.type === 1), '/memoire has voir and effacer subcommands');
const effacerSub = memoireSubs.find((o) => o.name === 'effacer');
const effacerOpt = effacerSub && effacerSub.options.find((o) => o.name === 'quoi');
ok(effacerOpt && effacerOpt.required === false && effacerOpt.choices.length === 3, 'effacer has an optional quoi choice of 3 values');

ok(slash.memoireWhat() === 'tout', 'memoireWhat defaults to tout');
ok(slash.memoireWhat('historique') === 'history', 'historique maps to usermem history');
ok(slash.memoireWhat('NOTES') === 'notes', 'quoi is case-insensitive');
ok(slash.memoireWhat('les deux') === null, 'unknown quoi is refused');

slash.resetLimitsForTests();
ok(slash.checkCooldown('memoire', A, slash.MEMOIRE_COOLDOWN_MS, now).ok, 'first /memoire is allowed');
slash.markCooldown('memoire', A, now);
ok(!slash.checkCooldown('memoire', A, slash.MEMOIRE_COOLDOWN_MS, now + 5_000).ok, 'same user is on a 10 s memoire cooldown');
ok(slash.checkCooldown('memoire', B, slash.MEMOIRE_COOLDOWN_MS, now + 5_000).ok, 'another user is not blocked by the memoire cooldown');
ok(slash.checkCooldown('memoire', A, slash.MEMOIRE_COOLDOWN_MS, now + slash.MEMOIRE_COOLDOWN_MS).ok, 'memoire allowed again after 10 s');

const emptyView = slash.memoireViewReply({ notes: [], logged: 0 });
ok(/aucune/i.test(emptyView), 'empty view says there are no notes');
ok(emptyView.includes('0 message(s)'), 'view shows the log count');
ok(emptyView.length <= 2000, 'view fits in one message');
const view = slash.memoireViewReply({
  notes: [
    { id: 1, text: 'ancienne', at: '2026-01-02T10:00:00.000Z' },
    { id: 2, text: 'récente @everyone', at: '2026-11-30T21:00:00.000Z' },
  ],
  logged: 12,
});
ok(view.indexOf('#2') < view.indexOf('#1'), 'view lists the newest note first');
ok(!/@everyone/.test(view) && /@\{everyone\}/.test(view), 'view neutralizes mass mentions in note text');
ok(view.includes('2026-11-30'), 'view shows the note date');
const bigNotes = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, text: `note ${i}`, at: '2026-01-01T00:00:00.000Z' }));
const bigView = slash.memoireViewReply({ notes: bigNotes, logged: 1 });
ok(/note\(s\) plus ancienne/.test(bigView), 'view caps the notes body and counts the rest');
ok(bigView.length <= 2000, 'capped view still fits in one message');

ok(/rien à effacer/i.test(slash.memoireForgetReply({ what: 'tout', deleted: [] })), 'forget reply handles nothing to delete');
ok(/Effacé : tout/.test(slash.memoireForgetReply({ what: 'tout', deleted: ['x.notes.json'] })), 'forget reply names what was deleted');
ok(/tes notes/.test(slash.memoireForgetReply({ what: 'notes', deleted: ['x.notes.json'] })), 'notes label');
ok(/historique/.test(slash.memoireForgetReply({ what: 'history', deleted: ['x.log.jsonl'] })), 'history label');

// followUpFiche dry-run redacts
const fu = awaitOrNot();
async function awaitOrNot() { return true; }

(async () => {
  const logs = [];
  const origLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  await slash.followUpFiche({ applicationId: 'app', token: SECRET, content: 'Salut', dryRun: true });
  console.log = origLog;
  const printed = logs.join('\n');
  ok(/dry-run PATCH/.test(printed) && !printed.includes(SECRET), 'followUpFiche dry-run does not print the token');

  // usermem is not written by slash helpers (no recordMessage call path)
  const before = um.readLog(A).length;
  ok(before > 0, 'precondition: Alice already has log lines');
  // decide/build do not append
  um.leaderboard({ period: '7j', now, selfId: SELF });
  slash.buildFichePayload({
    guildId: '1', channelId: '2', inAgents: false,
    requester: { id: B, username: 'b', display_name: 'b', bot: false },
    target: { id: A, username: 'a', display_name: 'a', bot: false },
    targetContext: ctxA,
    interactionId: '3',
  });
  ok(um.readLog(A).length === before, 'slash helpers do not append a usermem log line for the interaction');

  // /memoire effacer: usermem.forget deletes only the caller's own data
  const F = '666666666666666666';
  add(F, { t: now - 1000, ch: '10', cn: 'blabla', c: 'ma propre trace', n: 'Fred' });
  um.addNote(F, F, 'note personnelle de test');
  ok(um.readNotes(F).notes.length === 1 && um.readLog(F).length === 1, 'precondition: Fred has a note and a log line');
  const fNotes = await um.forget(F, 'notes');
  ok(fNotes.deleted.length === 1 && um.readNotes(F).notes.length === 0 && um.readLog(F).length === 1, 'forget notes removes only the notes file');
  ok(/Effacé : tes notes/.test(slash.memoireForgetReply({ what: 'notes', deleted: fNotes.deleted })), 'notes deletion gets the notes reply');
  const fHistory = await um.forget(F, 'history');
  ok(fHistory.deleted.length === 1 && um.readLog(F).length === 0, 'forget history removes only the log file');
  const fAll = await um.forget(F, 'tout');
  ok(fAll.deleted.length === 0, 'forget tout on an empty account has nothing left to delete');
  ok(/rien à effacer/i.test(slash.memoireForgetReply({ what: 'tout', deleted: fAll.deleted })), 'empty forget gets the nothing reply');

  // Discord rejects any description over 100 chars (Invalid Form Body).
  const restartMod = require('../src/restart');
  const walkDesc = (p, where, out) => {
    if (p.description != null) out.push([where, p.description.length]);
    for (const o of p.options || []) walkDesc(o, `${where}/${o.name}`, out);
    return out;
  };
  for (const p of [restartMod.commandPayload(), slash.statsPayload(), slash.fichePayload(), slash.memoirePayload()]) {
    for (const [where, len] of walkDesc(p, p.name, [])) ok(len >= 1 && len <= 100, `/${where} description is 1..100 chars (got ${len})`);
  }

  // One rejected payload must not stop the others from registering.
  {
    const calls = [];
    const fakeCmds = {
      fetch: async () => new Map(),
      create: async (data) => { calls.push(data.name); if (data.name === 'bad') throw new Error('Invalid Form Body'); return { id: data.name }; },
      edit: async () => ({}),
    };
    const res = await slash.registerGuildCommands({ applicationCommands: fakeCmds, guildIds: ['1'], commands: [{ name: 'bad' }, { name: 'good' }], log: () => {} });
    ok(calls.join(',') === 'bad,good' && res.find((r) => r.name === 'good').action === 'created' && res.find((r) => r.name === 'bad').action === 'failed', 'registration continues after one failed command');
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
