'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const root = fs.existsSync(path.join(__dirname, '..', 'voice_greet.js'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'src');
process.env.GREET_CUSTOM_FILE = path.join(os.tmpdir(), 'slayer-no-such-greet-custom.json');
const vg = require(path.join(root, 'voice_greet.js'));
const PER = vg.GREETINGS.length + vg.HARD_GREETINGS.length + vg.NIGHT_GREETINGS.length + vg.ABSENCE_GREETINGS.length; // clips par membre

let passed = 0;
let failed = 0;
function ok(cond, msg) {
  if (cond) {
    passed += 1;
    console.log(`PASS ${msg}`);
  } else {
    failed += 1;
    console.log(`FAIL ${msg}`);
  }
}

ok(vg.GREETINGS.length === 29, `29 phrases (${vg.GREETINGS.length})`);
ok(vg.GREETINGS.every((p) => p.includes('{name}')), 'every phrase has {name}');
ok(vg.GREETINGS.every((p) => p.length <= 40), 'phrases stay very short for fast TTS');
ok(new Set(vg.GREETINGS).size === vg.GREETINGS.length, 'phrases are unique');
ok(vg.GREETINGS.includes('Salut gros con de {name}.'), 'keeps the signature phrase');
ok(vg.GREETINGS.every((p) => {
  const words = p.replaceAll('{name}', '').split(/[^A-Za-zÀ-ÿ']+/).filter(Boolean);
  return words.length >= 2 && words.length <= 5;
}), 'each phrase is 2 to 5 words plus the name');

const banned = [
  'pédé', 'pede', 'tapette', 'gouine', 'pd ', 'nègre', 'negre',
  'triso', 'mongol', 'youpin', 'bougnoule', 'retardé', 'retard',
];
const blob = vg.GREETINGS.join(' ').toLowerCase();
ok(!banned.some((w) => blob.includes(w)), 'phrases have no slurs on protected traits');

// --- phrases de contexte : nuit, longue absence, phrases perso ---
{
  const ctxAll = [...vg.NIGHT_GREETINGS, ...vg.ABSENCE_GREETINGS];
  ok(ctxAll.every((p) => p.includes('{name}') && p.length <= 40), 'context phrases have {name} and stay short');
  ok(ctxAll.every((p) => {
    const words = p.replaceAll('{name}', '').split(/[^A-Za-zÀ-ÿ']+/).filter(Boolean);
    return words.length >= 2 && words.length <= 5;
  }), 'context phrases are 2 to 5 words plus the name');
  ok(!banned.some((w) => ctxAll.join(' ').toLowerCase().includes(w)), 'context phrases have no slurs on protected traits');
  ok(new Set([...vg.GREETINGS, ...ctxAll]).size === vg.GREETINGS.length + ctxAll.length, 'context phrases do not duplicate normal ones');

  const day = Date.parse('2026-12-07T13:00:00Z'); // 14 h à Paris
  const night = Date.parse('2026-12-07T02:00:00Z'); // 3 h à Paris
  const DAY7 = 7 * 24 * 3600 * 1000;
  ok(vg.contextPool({ userId: 'x', now: day, absentMs: 1000 }).length === 0, 'no context by day for a recent visitor');
  ok(vg.contextPool({ userId: 'x', now: night, absentMs: null }).length === vg.NIGHT_GREETINGS.length, 'night phrases at 3 am Paris time');
  ok(vg.contextPool({ userId: 'x', now: day, absentMs: DAY7 }).length === vg.ABSENCE_GREETINGS.length, 'absence phrases after 7 days');
  ok(vg.contextPool({ userId: 'x', now: day, absentMs: DAY7 - 1 }).length === 0, 'no absence phrase just under 7 days');

  const always = () => 0; // tirage sous le seuil : la phrase de contexte est choisie
  const never = () => 0.99;
  const withCtx = vg.pickPhrase('Bob', undefined, { userId: 'x', now: night, absentMs: null, random: always });
  ok(withCtx.context === true && withCtx.index === -1 && vg.NIGHT_GREETINGS.some((t) => t.replace('{name}', 'Bob') === withCtx.text), 'context phrase picked when the roll succeeds');
  const without = vg.pickPhrase('Bob', undefined, { userId: 'x', now: night, absentMs: null, random: never });
  ok(!without.context && without.index >= 0, 'normal phrase when the roll fails');
  ok(!vg.pickPhrase('Bob', undefined, { userId: 'x', now: day, absentMs: 0, random: always }).context, 'normal phrase when no context applies');

  const customPath = path.join(os.tmpdir(), `slayer-greet-custom-${process.pid}.json`);
  fs.writeFileSync(customPath, JSON.stringify({
    42: ['{name}, le roi des tocards.', '  ', 'x'.repeat(200), '{name}, le roi des tocards.', 7],
    43: 'pas une liste',
  }));
  process.env.GREET_CUSTOM_FILE = customPath;
  ok(JSON.stringify(vg.customPhrasesFor('42')) === JSON.stringify(['{name}, le roi des tocards.', '7']) || vg.customPhrasesFor('42').length === 2, 'custom phrases are cleaned, deduplicated and size-limited');
  ok(vg.customPhrasesFor('43').length === 0 && vg.customPhrasesFor('999').length === 0, 'invalid or missing custom entries are ignored');
  ok(vg.greetingTextsForName('Bob', '42').length === PER + 2 && vg.greetingTextsForName('Bob', '999').length === PER, 'custom phrases are prefetched only for their member');
  process.env.GREET_CUSTOM_FILE = path.join(os.tmpdir(), 'slayer-no-such-greet-custom.json');
  ok(vg.customPhrasesFor('42').length === 0, 'missing custom file means no custom phrases');
  try { fs.unlinkSync(customPath); } catch { /* ignore */ }
}

ok(vg.cleanName('Onirez') === 'Onirez', 'keeps a simple name');
ok(vg.cleanName('  Jean-Pierre  ') === 'Jean-Pierre', 'trims and keeps hyphen');
ok(vg.cleanName('xX_Dark_Xx') === 'xX Dark Xx', 'underscores become spaces');
ok(vg.cleanName('🔥Baptiste🔥') === 'Baptiste', 'strips emoji');
ok(vg.cleanName('😎😎😎') === 'toi', 'emoji-only name becomes toi');
ok(vg.cleanName('') === 'toi', 'empty name becomes toi');
ok(vg.cleanName('Raphaël le fêtard !!!') === 'Raphaël le fêtard', 'keeps accents, drops bangs');
ok(vg.cleanName('a'.repeat(80)).length === 32, 'caps length at 32');

ok(vg.fillPhrase('Salut gros con de {name}.', 'Bluzzi') === 'Salut gros con de Bluzzi.', 'fills the name');

const picked = vg.pickPhrase('Max', -1);
ok(picked.text.includes('Max') && !picked.text.includes('{name}'), 'pickPhrase interpolates');

const base = {
  botId: 'bot1',
  botChannelId: 'vc1',
  userId: 'user1',
  oldChannelId: null,
  newChannelId: 'vc1',
  channelType: 2,
  now: 1_000_000,
  joinedAt: 0,
  graceMs: 8_000,
  delayMs: 0,
  cooldownUntil: 0,
};
ok(vg.shouldGreet(base).ok, 'greets a user who just joined the bot channel');
ok(vg.shouldGreet({ ...base, userId: 'bot1' }).reason === 'self', 'does not greet itself');
ok(vg.shouldGreet({ ...base, botChannelId: null }).ok, 'greets even if the bot is not yet in voice');
ok(vg.shouldGreet({ ...base, oldChannelId: 'vc1', newChannelId: 'vc2' }).ok, 'greets a move to a different channel than the bot');
ok(vg.shouldGreet({ ...base, oldChannelId: 'vc-other' }).ok, 'greets a move from another voice channel');
ok(vg.shouldGreet({ ...base, oldChannelId: 'vc1' }).reason === 'no-channel-change', 'skips mute/deaf toggles');
ok(vg.shouldGreet({ ...base, channelType: 13 }).reason === 'not-voice', 'skips stage channels');
ok(vg.shouldGreet({ ...base, joinedAt: 999_000, graceMs: 8_000 }).ok, 'an arrival is not blocked by bot-join grace');
ok(vg.DEFAULT_COOLDOWN_MS === 0, 'cooldown is off by default');
ok(vg.shouldGreet({ ...base, cooldownUntil: 2_000_000 }).reason === 'cooldown', 'still honors a cooldown when one is configured');
ok(vg.shouldGreet({ ...base, queueUserIds: new Set(['user1']) }).reason === 'already-queued', 'does not double-queue');
// bots ARE greeted
ok(vg.shouldGreet({ ...base, userId: 'otherbot' }).ok, 'greets other bots (no bot-user skip in shouldGreet)');
ok(vg.cooldownKey('u1', 'vc2') === 'u1:vc2', 'cooldown key is per user per channel when enabled');

ok(typeof vg.findFfmpeg === 'function', 'findFfmpeg is exported');
ok(vg.hasFfmpeg() === Boolean(vg.findFfmpeg()), 'hasFfmpeg is existsSync, not a short spawn');

const edge = require(path.join(root, 'edge_tts.js'));
ok(edge.DEFAULT_VOICE === 'fr-FR-HenriNeural', 'default voice is Henri (monolingual French male)');
ok(edge.DEFAULT_LANG === 'fr-FR', 'default TTS language is forced French');
ok(edge.buildSsml('Salut gros con de Dave Ops.', edge.voiceSettings()).includes('xml:lang="fr-FR"'), 'speak element forces fr-FR');
ok(edge.buildSsml('Salut gros con de Dave Ops.', edge.voiceSettings()).includes('<voice name="fr-FR-HenriNeural" xml:lang="fr-FR">'), 'voice element also forces fr-FR');
ok(!edge.buildSsml('Salut gros con de Dave Ops.', edge.voiceSettings()).includes('<lang '), 'does not use <lang> which Edge Read Aloud rejects');
ok(edge.cacheVoiceTag().includes('lang-fr-FR'), 'cache key includes the forced language');
ok(
  edge.cacheVoiceTag()
    !== `edge:${edge.DEFAULT_VOICE}:${edge.DEFAULT_PITCH}:${edge.DEFAULT_RATE}`,
  'new cache keys do not reuse clips synthesized without the lang wrap',
);
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slayer-wipe-'));
  fs.writeFileSync(path.join(tmp, 'old.ogg'), Buffer.alloc(128));
  fs.writeFileSync(path.join(tmp, 'old.mp3'), Buffer.alloc(128));
  const first = vg.wipeStaleTtsCache(tmp, 'tag-v2');
  ok(first.wiped && first.files === 2 && !fs.existsSync(path.join(tmp, 'old.ogg')), 'wipes old clips when the voice tag changes');
  const second = vg.wipeStaleTtsCache(tmp, 'tag-v2');
  ok(!second.wiped && second.files === 0, 'does not wipe again when the voice tag is unchanged');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}

ok(edge.DEFAULT_PITCH === '+0%', 'default pitch is left natural');
ok(edge.DEFAULT_RATE === '+0%', 'default rate is left natural');
ok(
  edge.secMsGecFromUnixSeconds(1791888000) === '492D7694A183A45E-56E821F95D4579C5B7C7E33DC7303FF379EC36D510213555BBBB9EB17EF15876',
  'Sec-MS-GEC v2 matches the known test vector',
);
ok(edge.escapeSsml(`<a & '"`) === '&lt;a &amp; &apos;&quot;', 'SSML special chars are escaped');
ok(vg.cacheKey('Salut {name}.', 'edge:fr-FR-HenriNeural:-15%:+10%')
  !== vg.cacheKey('Salut {name}.', 'edge:fr-FR-RemyMultilingualNeural:-15%:+10%'),
  'cache key changes with the voice');
ok(vg.cacheKey('Salut {name}.', edge.cacheVoiceTag())
  !== crypto.createHash('sha1').update('s16le-48k-2:Salut {name}.').digest('hex'),
  'new cache keys do not reuse old Google-only audio');

ok(vg.cacheKey('Salut {name}.', edge.cacheVoiceTag()).length === 40, 'cache key is a sha1 hex');
ok(
  vg.buildPrefetchPlan([], {}).total === 0 && vg.buildPrefetchPlan([], {}).missing === 0,
  'empty prefetch plan is empty',
);
{
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'slayer-prefetch-plan-'));
  const plan = vg.buildPrefetchPlan([
    { userId: 'b1', name: 'Botty', isBot: true, inVoice: false },
    { userId: 'r1', name: 'Recent', isBot: false, inVoice: false },
    { userId: 'v1', name: 'Vocal', isBot: false, inVoice: true },
  ], { voiceIds: new Set(['v1']), recentIds: new Set(['r1']), cacheDir: tmpCache });
  ok(plan.members === 3 && plan.total === 3 * PER && plan.missing === 3 * PER && plan.cached === 0, 'plan covers every greeting for every member');
  ok(plan.jobs[0].userId === 'v1' && plan.jobs[PER - 1].userId === 'v1', 'voice members are generated first');
  ok(plan.jobs[PER].userId === 'r1' && plan.jobs[2 * PER - 1].userId === 'r1', 'recent members come next');
  ok(plan.jobs[2 * PER].userId === 'b1', 'bots are generated last');
  const clips = vg.greetingTextsForName('Vocal');
  ok(clips.length === PER && clips[0].text.includes('Vocal'), 'greetingTextsForName fills every phrase');
  fs.writeFileSync(vg.cachedOggPath(plan.jobs[0].text, { cacheDir: tmpCache }), Buffer.alloc(128));
  const plan2 = vg.buildPrefetchPlan([
    { userId: 'v1', name: 'Vocal', isBot: false, inVoice: true },
  ], { voiceIds: new Set(['v1']), cacheDir: tmpCache });
  ok(plan2.cached === 1 && plan2.missing === PER - 1, 'already-cached ogg clips are skipped');
  try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch { /* ignore */ }
}



ok(vg.DEFAULT_DELAY_MS === 1000, 'default greet delay is 1 second');
ok(vg.playWaitMs({ arrivedAt: 0, delayMs: 1000, now: 0 }) === 1000, 'waits 1s after arrival when the bot is already in the channel');
ok(vg.playWaitMs({ arrivedAt: 0, delayMs: 1000, now: 1000 }) === 0, 'does not wait again if a second already passed since arrival');
ok(vg.playWaitMs({ arrivedAt: 0, delayMs: 1000, now: 200 }) === 800, 'bot join time counts toward the 1s cap instead of stacking');
ok(vg.playWaitMs({ arrivedAt: 0, delayMs: 1000, now: 2500 }) === 0, 'plays immediately if joining already took longer than the delay');
ok(vg.playWaitMs({ arrivedAt: 0, delayMs: 0, now: 0 }) === 0, 'delay can be disabled with 0');

// greeter wiring with fake TTS/play
const plays = [];
const greeter = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: () => 5_000_000,
  getBotId: () => 'bot1',
  log: () => {},
  fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3fake')); return dest; },
  play: async (guildId, file) => { plays.push({ guildId, file, exists: fs.existsSync(file) }); },
});

function member(id, name, bot = false, channelId = 'vc1', botChannelId = 'vc1') {
  return {
    guild: {
      id: 'g1',
      voiceStates: { cache: { get: (uid) => (uid === 'bot1' && botChannelId ? { channelId: botChannelId } : null) } },
      channels: { cache: { get: (idc) => (idc === 'vc1' || idc === 'vc2' ? { id: idc, type: 2 } : null) } },
      members: { cache: { get: () => null } },
    },
    id,
    channelId,
    member: { displayName: name, user: { bot, username: name } },
  };
}

greeter.markJoined('g1', 'vc1');
// grace: just joined
const tooSoon = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: () => 5_000_000,
  getBotId: () => 'bot1',
  log: () => {},
  fetchTts: async (text, dest) => dest,
  play: async () => {},
});
tooSoon.markJoined('g1', 'vc1');
const graceRes = tooSoon.handleVoiceStateUpdate({ channelId: null }, member('u2', 'Bluzzi'));
ok(graceRes.ok && graceRes.name === 'Bluzzi', 'a real arrival is greeted even if the bot just joined');

// after grace window
const later = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: (() => { let t = 20_000_000; return () => t; })(),
  getBotId: () => 'bot1',
  log: () => {},
  fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3xxxx')); return dest; },
  play: async (guildId, file) => { plays.push({ guildId, file, exists: fs.existsSync(file) }); },
});
later.markJoined('g1', 'vc1');
// rewind joinedAt into the past
later.markJoined('g1', 'vc1');
// hack: markJoined uses now() which is 20_000_000, grace 8s — still in grace!
// use a greeter whose join was earlier
const seq = { t: 1_000 };
const g2 = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: () => seq.t,
  getBotId: () => 'bot1',
  log: () => {},
  fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3xxxx')); return dest; },
  play: async (guildId, file) => { plays.push({ name: 'play', guildId, exists: fs.existsSync(file) }); },
});
seq.t = 1_000;
g2.markJoined('g1', 'vc1');
seq.t = 20_000; // 19s later, grace over
const r1 = g2.handleVoiceStateUpdate({ channelId: null }, member('u3', 'Onirez'));
ok(r1.ok && r1.name === 'Onirez' && r1.text.includes('Onirez'), 'queues a human after grace');
const r1b = g2.handleVoiceStateUpdate({ channelId: null }, member('u3', 'Onirez'));
ok(r1b.reason === 'cooldown' || r1b.reason === 'already-queued', 'same user is on cooldown or still queued');
const rBot = g2.handleVoiceStateUpdate({ channelId: null }, member('u4', 'Max Verstappen', true));
ok(rBot.ok && rBot.name === 'Max Verstappen', 'queues a bot joiner too');
const rSelf = g2.handleVoiceStateUpdate({ channelId: null }, member('bot1', 'cûm slayer', true));
ok(rSelf.reason === 'self', 'still refuses to greet itself');

// markJoined on the same channel must not restart grace (the Léo bug)
const graceClock = { t: 1_000 };
const noReset = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: () => graceClock.t,
  getBotId: () => 'bot1',
  log: () => {},
  fetchTts: async (text, dest) => dest,
  play: async () => {},
});
graceClock.t = 1_000;
noReset.markJoined('g1', 'vc1');
graceClock.t = 10_000; // grace would be over unless a later markJoined reset it
noReset.markJoined('g1', 'vc1');
graceClock.t = 11_000;
const afterReassert = noReset.handleVoiceStateUpdate({ channelId: null }, member('u-grace', 'Leo'));
ok(afterReassert.ok, 're-asserting the same channel does not restart grace');

// skip reasons are logged for events in the bot channel
const skips = [];
const logClock = { t: 1_000 };
const logger = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: () => logClock.t,
  getBotId: () => 'bot1',
  log: (m) => skips.push(m),
  fetchTts: async (text, dest) => dest,
  play: async () => {},
});
logClock.t = 1_000;
logger.markJoined('g1', 'vc1');
logClock.t = 20_000;
const muteSkip = logger.handleVoiceStateUpdate(
  { ...member('u-mute', 'Muted'), channelId: 'vc1' },
  member('u-mute', 'Muted'),
);
ok(muteSkip.reason === 'no-channel-change', 'mute is not an arrival');
ok(!skips.some((m) => /reason=no-channel-change/.test(m)), 'does not log mute/deaf toggles (log spam)');

const moveRes = logger.handleVoiceStateUpdate(
  { ...member('u-move', 'Leo'), channelId: 'vc-other' },
  member('u-move', 'Leo'),
);
ok(moveRes.ok && moveRes.name === 'Leo', 'handle greets a move from another channel');
ok(skips.some((m) => /queued user=u-move/.test(m) && /from_move=yes/.test(m)), 'logs move arrivals as queued from_move');

const hopLogs = [];
const hopper = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: () => 20_000,
  getBotId: () => 'bot1',
  log: (m) => hopLogs.push(m),
  fetchTts: async (text, dest) => dest,
  play: async () => {},
});
hopper.markJoined('g1', 'vc1');
const hopRes = hopper.handleVoiceStateUpdate(
  { ...member('u-hop', 'Leo'), channelId: 'vc1' },
  member('u-hop', 'Leo', false, 'vc2'),
);
ok(hopRes.ok && hopRes.name === 'Leo', 'greets a move out of the bot channel into another');
ok(hopper._queue.some((j) => j.userId === 'u-hop' && j.channelId === 'vc2'), 'queued job targets the destination channel');
ok(hopLogs.some((m) => /queued user=u-hop/.test(m) && /from_move=yes/.test(m) && /follow=yes/.test(m)), 'logs a follow move to the destination');
ok(hopper.heldChannel('g1') === 'vc2', 'holds auto-voice on the destination while the greet is queued');

const noBotLogs = [];
const lonely = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: () => 20_000,
  getBotId: () => 'bot1',
  log: (m) => noBotLogs.push(m),
  fetchTts: async (text, dest) => dest,
  play: async () => {},
});
const joinEmpty = lonely.handleVoiceStateUpdate(
  { ...member('u-empty', 'Sam', false, null, null), channelId: null },
  member('u-empty', 'Sam', false, 'vc2', null),
);
ok(joinEmpty.ok && joinEmpty.name === 'Sam', 'greets a join even if the bot is not in any voice channel');
ok(lonely._queue.some((j) => j.userId === 'u-empty' && j.channelId === 'vc2'), 'empty-join job targets the destination');
ok(noBotLogs.some((m) => /queued user=u-empty/.test(m) && /botchan=none/.test(m)), 'logs a join when the bot is not in voice');

const retarget = hopper.handleVoiceStateUpdate(
  { ...member('u-hop', 'Leo', false, 'vc2'), channelId: 'vc2' },
  member('u-hop', 'Leo', false, 'vc1'),
);
ok(retarget.ok && retarget.retargeted, 'retargets a still-queued greet when the same user moves again');
ok(hopper._queue.filter((j) => j.userId === 'u-hop').length === 1, 'does not enqueue a second job for the same user');
ok(hopper._queue.some((j) => j.userId === 'u-hop' && j.channelId === 'vc1'), 'retargeted job follows the latest destination');
ok(hopLogs.some((m) => /retarget user=u-hop/.test(m) && /new=vc1/.test(m)), 'logs the retarget');

// failed play must not arm the cooldown
const failClock = { t: 20_000 };
const failPlays = [];
const flaky = vg.createVoiceGreeter({
  hasFfmpeg: () => true,
  enabled: true,
  cooldownMs: 10 * 60 * 1000,
  graceMs: 8_000,
  delayMs: 0,
  now: () => failClock.t,
  getBotId: () => 'bot1',
  log: () => {},
  fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3xxxx')); return dest; },
  play: async () => {
    failPlays.push(failClock.t);
    if (failPlays.length === 1) throw new Error('boom');
  },
});
failClock.t = 1_000;
flaky.markJoined('g1', 'vc1');
failClock.t = 20_000;
const firstTry = flaky.handleVoiceStateUpdate({ channelId: null }, member('u-fail', 'Baptiste'));
ok(firstTry.ok, 'queues first attempt');

g2._runQueue().then(async () => {
  ok(plays.length === 2, `played both queued greetings (${plays.length})`);
  ok(plays.every((p) => p.exists), 'mp3 was on disk while playing');
  await flaky._runQueue();
  failClock.t = 21_000;
  const retry = flaky.handleVoiceStateUpdate({ channelId: 'vc-other' }, member('u-fail', 'Baptiste'));
  ok(retry.ok, 'no cooldown after a greet that was not played');
  await flaky._runQueue();
  ok(failPlays.length === 2, 'retried play after previous failure');

  const cdClock = { t: 20_000 };
  const cdPlays = [];
  const idle = [];
  const cdg = vg.createVoiceGreeter({
    hasFfmpeg: () => true,
    enabled: true,
    cooldownMs: 10 * 60 * 1000,
    graceMs: 8_000,
  delayMs: 0,
    now: () => cdClock.t,
    getBotId: () => 'bot1',
    log: () => {},
    fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3xxxx')); return dest; },
    play: async () => { cdPlays.push(cdClock.t); },
    onQueueIdle: () => idle.push(cdClock.t),
  });
  cdClock.t = 1_000;
  cdg.markJoined('g1', 'vc1');
  cdClock.t = 20_000;
  ok(cdg.handleVoiceStateUpdate({ channelId: null }, member('u-cd', 'Sam')).ok, 'queues first join in vc1');
  await cdg._runQueue();
  ok(cdPlays.length === 1, 'played the first vc1 greet');
  ok(idle.length === 1, 'notifies auto-voice when the greet queue is idle');
  const sameChan = cdg.handleVoiceStateUpdate({ channelId: null }, member('u-cd', 'Sam'));
  ok(sameChan.reason === 'cooldown', 'when a cooldown is configured, same user in the same channel stays on it');
  const otherChan = cdg.handleVoiceStateUpdate(
    { ...member('u-cd', 'Sam'), channelId: 'vc1' },
    member('u-cd', 'Sam', false, 'vc2'),
  );
  ok(otherChan.ok, 'same user moving to a new channel is greeted despite the other channel cooldown');
  await cdg._runQueue();
  ok(cdPlays.length === 2, 'played the greet in the new channel');
  const back = cdg.handleVoiceStateUpdate(
    { ...member('u-cd', 'Sam', false, 'vc2'), channelId: 'vc2' },
    member('u-cd', 'Sam', false, 'vc1'),
  );
  ok(back.reason === 'cooldown', 'when a cooldown is configured, returning too soon stays on it');
  ok(cdg.heldChannel('g1') == null, 'hold is released after the queue drains');

  const noCdClock = { t: 20_000 };
  const noCdPlays = [];
  const noCd = vg.createVoiceGreeter({
    hasFfmpeg: () => true,
    enabled: true,
    cooldownMs: 0,
    graceMs: 8_000,
    delayMs: 0,
    now: () => noCdClock.t,
    getBotId: () => 'bot1',
    log: () => {},
    fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3xxxx')); return dest; },
    play: async () => { noCdPlays.push(noCdClock.t); },
  });
  noCdClock.t = 1_000;
  noCd.markJoined('g1', 'vc1');
  noCdClock.t = 20_000;
  ok(noCd.handleVoiceStateUpdate({ channelId: null }, member('u-nocd', 'Sam')).ok, 'queues a join with cooldown disabled');
  await noCd._runQueue();
  ok(noCdPlays.length === 1, 'played the first greet with cooldown disabled');
  const rejoin = noCd.handleVoiceStateUpdate({ channelId: null }, member('u-nocd', 'Sam'));
  ok(rejoin.ok, 'same user can be greeted again on a later join when cooldown is 0');
  await noCd._runQueue();
  ok(noCdPlays.length === 2, 'played the second join in the same channel');
  const moved = noCd.handleVoiceStateUpdate(
    { ...member('u-nocd', 'Sam'), channelId: 'vc1' },
    member('u-nocd', 'Sam', false, 'vc2'),
  );
  ok(moved.ok, 'a move is greeted when cooldown is 0');
  const movedAgain = noCd.handleVoiceStateUpdate(
    { ...member('u-nocd', 'Sam', false, 'vc2'), channelId: 'vc2' },
    member('u-nocd', 'Sam', false, 'vc1'),
  );
  ok(movedAgain.retargeted, 'a second move while queued retargets instead of stacking a duplicate');
  ok(noCd._queue.length === 1 && noCd._queue[0].channelId === 'vc1', 'pending greet follows the newest channel');
  await noCd._runQueue();
  ok(noCdPlays.length === 3, 'played the retargeted greet once');

  // Saluts à répétition : 5 en 5 min pour la même personne, puis silence jusqu'à 10 min sans bouger.
  const rpClock = { t: 1_000_000 }; const rpLogs = []; let rpPlays = 0;
  const rp = vg.createVoiceGreeter({
    hasFfmpeg: () => true, enabled: true, cooldownMs: 0, delayMs: 0, now: () => rpClock.t, getBotId: () => 'bot1', log: (l) => rpLogs.push(l),
    fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3xxxx')); return dest; }, play: async () => { rpPlays++; },
  });
  const arrive = async (id, ms) => { rpClock.t += ms; const r = rp.handleVoiceStateUpdate({ channelId: null }, member(id, 'Cheval', true)); await rp._runQueue(); return r; };
  for (let i = 0; i < vg.REPEAT_MAX; i++) ok((await arrive('u-rp', 10_000)).ok, `repeat: greet ${i + 1} is played`);
  ok((await arrive('u-rp', 10_000)).reason === 'repeat' && rpPlays === vg.REPEAT_MAX, 'repeat: the next arrival within 5 min is silent');
  const quiet = rpLogs.length;
  for (let i = 0; i < 200; i++) await arrive('u-rp', 4_000);
  ok(rpPlays === vg.REPEAT_MAX && rpLogs.length === quiet && rpLogs.filter((l) => l.includes('voice-greet muted')).length === 1, 'repeat: as long as they keep moving, no greet and no log line');
  ok(rp.handleVoiceStateUpdate({ ...member('u-rp', 'Cheval', true), channelId: 'vc1' }, { ...member('u-rp', 'Cheval', true), channelId: null }).reason === 'repeat' && rpLogs.length === quiet, 'repeat: leaving is not logged either');
  ok((await arrive('u-other', 0)).ok, 'repeat: someone else is still greeted');
  ok((await arrive('u-rp', vg.REPEAT_CALM_MS - 1)).reason === 'repeat', 'repeat: still silent before 10 calm minutes');
  ok((await arrive('u-rp', vg.REPEAT_CALM_MS)).ok, 'repeat: greeted again after 10 calm minutes');
  for (let i = 0; i < 12; i++) ok((await arrive('u-slow', 70_000)).ok, 'repeat: spaced arrivals are all greeted');

  // leftover tmp files should be deleted

  const delayClock = { t: 20_000 };
  const delayPlays = [];
  const delaySleeps = [];
  const delayLogs = [];
  const delayG = vg.createVoiceGreeter({
    hasFfmpeg: () => true,
    enabled: true,
    cooldownMs: 10 * 60 * 1000,
    graceMs: 8_000,
    delayMs: 1000,
    now: () => delayClock.t,
    sleep: async (ms) => { delaySleeps.push(ms); delayClock.t += ms; },
    getBotId: () => 'bot1',
    log: (m) => delayLogs.push(m),
    fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3xxxx')); return dest; },
    play: async () => { delayPlays.push(delayClock.t); },
  });
  delayG.markJoined('g1', 'vc1');
  delayClock.t = 20_000;
  ok(delayG.handleVoiceStateUpdate({ channelId: null }, member('u-wait', 'Sam')).ok, 'queues a greet that should wait 1s');
  await delayG._runQueue();
  ok(delaySleeps[0] === 1000, `waited 1s after arrival when the bot was already in the channel (${delaySleeps[0]})`);
  ok(delayPlays[0] === 21_000, `playback started after the 1s delay (${delayPlays[0]})`);

  const joinClock = { t: 40_000 };
  const joinSleeps = [];
  const joinPlays = [];
  const joinG = vg.createVoiceGreeter({
    hasFfmpeg: () => true,
    enabled: true,
    cooldownMs: 10 * 60 * 1000,
    graceMs: 8_000,
    delayMs: 1000,
    now: () => joinClock.t,
    sleep: async (ms) => { joinSleeps.push(ms); joinClock.t += ms; },
    getBotId: () => 'bot1',
    log: () => {},
    fetchTts: async (text, dest) => {
      joinClock.t += 600; // bot join / prepare already used 600ms of the 1s cap
      fs.writeFileSync(dest, Buffer.from('ID3xxxx'));
      return dest;
    },
    play: async () => { joinPlays.push(joinClock.t); },
  });
  ok(joinG.handleVoiceStateUpdate({ channelId: null }, member('u-join', 'Sam', false, 'vc1', null)).ok, 'queues a greet when the bot must join');
  await joinG._runQueue();
  ok(joinSleeps[0] === 400, `remaining wait after a 600ms join is 400ms, not another 1s (${joinSleeps[0]})`);
  ok(joinPlays[0] === 41_000, `playback starts 1s after arrival when the join overlaps the delay (${joinPlays[0]})`);

  const leaveClock = { t: 60_000 };
  let leaveChan = 'vc1';
  const leavePlays = [];
  const leaveLogs = [];
  const leaveG = vg.createVoiceGreeter({
    hasFfmpeg: () => true,
    enabled: true,
    cooldownMs: 10 * 60 * 1000,
    graceMs: 8_000,
    delayMs: 1000,
    now: () => leaveClock.t,
    sleep: async (ms) => { leaveChan = null; leaveClock.t += ms; },
    getBotId: () => 'bot1',
    getGuild: () => ({
      id: 'g1',
      voiceStates: {
        cache: {
          get: (uid) => {
            if (uid === 'bot1') return { channelId: 'vc1' };
            if (uid === 'u-leave') return leaveChan ? { channelId: leaveChan } : null;
            return null;
          },
        },
      },
      channels: { cache: { get: (idc) => (idc === 'vc1' ? { id: idc, type: 2 } : null) } },
    }),
    log: (m) => leaveLogs.push(m),
    fetchTts: async (text, dest) => { fs.writeFileSync(dest, Buffer.from('ID3xxxx')); return dest; },
    play: async () => { leavePlays.push(leaveClock.t); },
  });
  leaveG.markJoined('g1', 'vc1');
  ok(leaveG.handleVoiceStateUpdate({ channelId: null }, member('u-leave', 'Sam')).ok, 'queues a greet that will leave during the delay');
  await leaveG._runQueue();
  ok(leavePlays.length === 0, 'does not play if the user left during the delay');
  ok(leaveLogs.some((m) => m.includes('reason=left-before-play')), 'logs left-before-play when the user is gone after the delay');
  const leftAgain = leaveG.handleVoiceStateUpdate({ channelId: null }, member('u-leave', 'Sam'));
  ok(leftAgain.ok, 'no cooldown is armed when playback was skipped because the user left');


  if (vg.hasFfmpeg()) {
    const os = require('os');
    const { spawn } = require('child_process');
    const preDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slayer-ogg-'));
    const srcMp3 = path.join(preDir, 'src.mp3');
    await new Promise((resolve, reject) => {
      const child = spawn(vg.findFfmpeg(), [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'sine=frequency=220:duration=0.4',
        '-q:a', '9', srcMp3,
      ], { stdio: 'ignore' });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`src mp3 failed code=${code}`))));
    });
    const r = await vg.ensureCachedAudio('Salut test prefetch.', {
      cacheDir: preDir,
      ttsFn: async (_text, dest) => { fs.copyFileSync(srcMp3, dest); return dest; },
    });
    ok(r.format === 'ogg-opus' && r.path.endsWith('.ogg') && fs.existsSync(r.path) && !r.cached, 'builds a compact ogg clip');
    const r2 = await vg.ensureCachedAudio('Salut test prefetch.', {
      cacheDir: preDir,
      ttsFn: async () => { throw new Error('should not call tts when cached'); },
    });
    ok(r2.cached && r2.path === r.path && r2.ttsMs === 0 && r2.transcodeMs === 0, 'second call uses the cached ogg without transcode');
    ok(!fs.existsSync(r.path.slice(0, -4) + '.mp3'), 'mp3 is deleted after the ogg transcode');
    ok(!fs.existsSync(r.path.slice(0, -4) + '.pcm'), 'pcm is not kept on disk');

    const memberDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slayer-prefetch-'));
    const prefetchMembers = [{ userId: 'u1', name: 'Testeur', isBot: false, inVoice: true }];
    const gPre = vg.createVoiceGreeter({
      enabled: true,
      prefetchEnabled: true,
      prefetchGapMs: 20,
      delayMs: 0,
      cacheDir: memberDir,
      log: () => {},
      fetchTts: async (_text, dest) => { fs.copyFileSync(srcMp3, dest); return dest; },
      play: async () => {},
      getPrefetchMembers: () => prefetchMembers,
      getRecentUserIds: () => [],
    });
    const started = await gPre.startPrefetch();
    ok(started.ok && started.members === 1 && started.clips === PER, 'prefetch starts for every greeting of a member');
    const deadline = Date.now() + 40_000;
    while (gPre._prefetchState().running && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    const oggs = fs.readdirSync(memberDir).filter((f) => f.endsWith('.ogg'));
    ok(oggs.length === PER, `generated ${PER} ogg clips (${oggs.length})`);
    ok(!gPre._prefetchState().running, 'prefetch stops when the queue is empty');
    const names = JSON.parse(fs.readFileSync(path.join(memberDir, 'names.json'), 'utf8'));
    ok(names.u1 === vg.cleanName('Testeur'), 'names index is persisted on disk');

    prefetchMembers[0] = { userId: 'u1', name: 'Nouveau', isBot: false, inVoice: true };
    gPre.prefetchMember({ userId: 'u1', name: 'Nouveau', isBot: false }, { front: true });
    const deadline2 = Date.now() + 40_000;
    while (gPre._prefetchState().running && Date.now() < deadline2) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    const oggs2 = fs.readdirSync(memberDir).filter((f) => f.endsWith('.ogg'));
    ok(oggs2.length === PER, `rename replaces old clips instead of stacking them (${oggs2.length})`);
    const firstOld = vg.cachedOggPath(vg.greetingTextsForName('Testeur')[0].text, { cacheDir: memberDir });
    const firstNew = vg.cachedOggPath(vg.greetingTextsForName('Nouveau')[0].text, { cacheDir: memberDir });
    ok(!fs.existsSync(firstOld) && fs.existsSync(firstNew), 'old-name audio is deleted after a display-name change');
    gPre.shutdown();
    try { fs.rmSync(preDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(memberDir, { recursive: true, force: true }); } catch { /* ignore */ }
  } else {
    ok(true, 'skip ogg transcode tests (no ffmpeg)');
  }

  // In-memory ogg preload and audio-pipeline warm-up (first play must not
  // block the event loop on prism-media's spawnSync `ffmpeg -h`).
  vg.resetOggMemCache();
  const memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-oggmem-'));
  const tiny = path.join(memDir, 'tiny.ogg');
  const aPath = path.join(memDir, 'a.ogg');
  const bPath = path.join(memDir, 'b.ogg');
  fs.writeFileSync(tiny, Buffer.alloc(32, 1));
  fs.writeFileSync(aPath, Buffer.alloc(128, 2));
  fs.writeFileSync(bPath, Buffer.alloc(128, 3));
  ok(vg.rememberOgg(tiny) == null, 'skips ogg files smaller than 64 bytes');
  ok(vg.rememberOgg(aPath).length === 128, 'loads a cached ogg into memory');
  ok(vg.oggMemStats().entries === 1 && vg.oggMemStats().bytes === 128, 'mem cache accounts for the loaded clip');
  const prevMax = process.env.TTS_MEM_CACHE_MAX;
  process.env.TTS_MEM_CACHE_MAX = '1';
  vg.rememberOgg(bPath);
  ok(vg.oggMemStats().entries === 1 && vg.oggMemStats().bytes === 128, 'evicts the oldest clip when over the entry bound');
  if (prevMax == null) delete process.env.TTS_MEM_CACHE_MAX;
  else process.env.TTS_MEM_CACHE_MAX = prevMax;
  vg.resetOggMemCache();
  const aliceClips = vg.greetingTextsForName('AliceMem');
  const bobClips = vg.greetingTextsForName('BobMem');
  for (const clip of aliceClips) {
    fs.writeFileSync(vg.cachedOggPath(clip.text, { cacheDir: memDir }), Buffer.alloc(200, 7));
  }
  for (const clip of bobClips) {
    fs.writeFileSync(vg.cachedOggPath(clip.text, { cacheDir: memDir }), Buffer.alloc(200, 8));
  }
  const pre = vg.preloadClipsForMembers([
    { userId: '1', name: 'AliceMem', inVoice: true },
    { userId: '2', name: 'BobMem', inVoice: false },
  ], { cacheDir: memDir });
  ok(pre.people === 1 && pre.loaded === PER, 'preloads every clip of members currently in voice, not the others');
  ok(pre.entries === PER && pre.bytes === PER * 200, 'in-voice preload stays within the memory bound');
  // Plus de clips que de place : lecture arrêtée au plafond (64), à tour de rôle entre les gens en vocal.
  vg.resetOggMemCache();
  const crowd = ['Un', 'Deux', 'Trois'].map((n, i) => ({ userId: String(10 + i), name: `Foule${n}`, inVoice: true }));
  const crowdClips = crowd.map((m) => vg.greetingTextsForName(m.name, m.userId));
  for (const list of crowdClips) for (const clip of list) fs.writeFileSync(vg.cachedOggPath(clip.text, { cacheDir: memDir }), Buffer.alloc(200, 9));
  const realRead = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = (...a) => { reads += 1; return realRead(...a); };
  let full;
  try { full = vg.preloadClipsForMembers(crowd, { cacheDir: memDir }); } finally { fs.readFileSync = realRead; }
  ok(3 * PER > 64 && full.loaded === 64 && full.entries === 64 && reads === 64, `preload stops at the memory cap instead of reading clips it would evict (${reads} reads)`);
  for (const list of crowdClips) for (const clip of list) fs.unlinkSync(vg.cachedOggPath(clip.text, { cacheDir: memDir }));
  ok(crowdClips.every((list) => vg.rememberOgg(vg.cachedOggPath(list[0].text, { cacheDir: memDir }))), 'preload takes clips from everyone in voice, in turn');
  const hit = await vg.ensureCachedAudio(aliceClips[0].text, {
    cacheDir: memDir,
    ttsFn: async () => { throw new Error('should be a cache hit'); },
  });
  ok(hit.cached === true && hit.buffer && hit.buffer.length === 200, 'cache hit returns the in-memory ogg buffer');
  const warm = vg.warmAudioPipeline();
  ok(typeof warm.ms === 'number' && warm.ms >= 0, 'warmAudioPipeline returns a timing');
  ok(typeof warm.info_ms === 'number' && typeof warm.resource_ms === 'number', 'warmAudioPipeline reports info and resource steps');
  const probed = await vg.probeFfmpegOutput(process.execPath);
  ok(typeof probed === 'string' && probed.length > 0, 'probeFfmpegOutput reads the command output');
  ok(await vg.probeFfmpegOutput('/no/such/ffmpeg-binary') === null, 'probeFfmpegOutput returns null when the binary is missing');
  // With the probe output, prism's getInfo answers from it and never spawnSyncs (that froze the event loop ~5 s at boot).
  const childProcess = require('child_process');
  const prismMod = require('prism-media');
  const realSpawnSync = childProcess.spawnSync;
  const realGetInfo = prismMod.FFmpeg.getInfo;
  let syncSpawns = 0;
  childProcess.spawnSync = (...args) => { syncSpawns++; return realSpawnSync(...args); };
  try {
    vg.warmAudioPipeline({ command: '/usr/bin/ffmpeg', output: 'ffmpeg version 6.1 Copyright (c) 2000 --enable-libopus' });
    const info = prismMod.FFmpeg.getInfo();
    ok(info.command === '/usr/bin/ffmpeg' && info.output.includes('--enable-libopus') && info.version === '6.1', 'prism getInfo returns the probed ffmpeg info');
    ok(syncSpawns === 0, 'warmAudioPipeline with the probe output never spawns synchronously');
  } finally {
    childProcess.spawnSync = realSpawnSync;
    prismMod.FFmpeg.getInfo = realGetInfo;
  }
  vg.resetOggMemCache();

  // Async cache scan: same answers as the sync check, without stat calls on the event loop.
  const scanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-scan-'));
  const bigText = 'Salut scan.';
  const tinyText = 'Salut mini.';
  fs.writeFileSync(vg.cachedOggPath(bigText, { cacheDir: scanDir }), Buffer.alloc(128));
  fs.writeFileSync(vg.cachedOggPath(tinyText, { cacheDir: scanDir }), Buffer.alloc(10));
  fs.writeFileSync(path.join(scanDir, 'names.json'), '{}');
  const scan = await vg.scanCacheDir(scanDir);
  ok(scan.files === 2 && scan.bytes === 138 && scan.ok.size === 1, 'scanCacheDir counts clips and bytes, ignores other files');
  ok(vg.hasCachedClip(bigText, { cacheDir: scanDir, scan }) === true, 'hasCachedClip uses the scan for a playable clip');
  ok(vg.hasCachedClip(tinyText, { cacheDir: scanDir, scan }) === false, 'hasCachedClip with a scan rejects a clip of 64 bytes or less');
  ok((await vg.scanCacheDir(path.join(scanDir, 'missing'))).files === 0, 'scanCacheDir on a missing dir is empty');
  const planScan = vg.buildPrefetchPlan([{ userId: 's1', name: 'Scan', isBot: false }], { cacheDir: scanDir, scan });
  ok(planScan.total === PER && planScan.missing === PER, 'buildPrefetchPlan accepts a scan');
  ok(planScan.names.size === PER && planScan.names.has(path.basename(vg.cachedOggPath(planScan.jobs[0].text, { cacheDir: scanDir }))), 'buildPrefetchPlan lists the clip files of the plan');
  // Plan par paquets : identique au calcul d'un bloc, et la boucle d'événements reprend la main entre deux paquets.
  const many = Array.from({ length: 12 }, (_, i) => ({ userId: `p${i}`, name: `Paquet${i}`, isBot: i % 3 === 0 }));
  const planOpts = { cacheDir: scanDir, scan, voiceIds: new Set(['p7']), recentIds: new Set(['p2']) };
  let ticks = 0;
  let planDone = false;
  const spin = () => { ticks += 1; if (!planDone) setImmediate(spin); };
  setImmediate(spin);
  const planAsync = await vg.buildPrefetchPlanAsync(many, planOpts);
  planDone = true;
  const planSync = vg.buildPrefetchPlan(many, planOpts);
  ok(JSON.stringify({ ...planAsync, names: [...planAsync.names] }) === JSON.stringify({ ...planSync, names: [...planSync.names] }), 'buildPrefetchPlanAsync gives the same plan (order, counts, files)');
  ok(ticks >= 2 && planAsync.jobs[0].userId === 'p7', `buildPrefetchPlanAsync yields between batches (${ticks} ticks), in-voice member first`);
  try { fs.rmSync(scanDir, { recursive: true, force: true }); } catch { /* ignore */ }

  // Orphan clips: deleted only when old, outside the plan, and only with a complete member list.
  const pruneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-prune-'));
  fs.writeFileSync(path.join(pruneDir, 'voice-tag.txt'), require('../src/edge_tts').cacheVoiceTag());
  const old = new Date(Date.now() - 2 * 3_600_000);
  const putClip = (text, when = old) => {
    const p = vg.cachedOggPath(text, { cacheDir: pruneDir });
    fs.writeFileSync(p, Buffer.alloc(200, 1));
    fs.utimesSync(p, when, when);
    return p;
  };
  const kept = vg.greetingTextsForName('Garde', 'g1').map((c) => putClip(c.text));
  const testClip = putClip(vg.TTS_TEST_PHRASE);
  const orphan = putClip('Phrase retirée du pool.');
  const fresh = putClip('Phrase toute neuve.', new Date());
  const staleMp3 = path.join(pruneDir, 'abc.mp3');
  fs.writeFileSync(staleMp3, Buffer.alloc(100));
  fs.utimesSync(staleMp3, old, old);
  const runPrune = async (complete) => {
    const g = vg.createVoiceGreeter({
      enabled: true, prefetchEnabled: true, prefetchGapMs: 0, delayMs: 0, cacheDir: pruneDir, log: () => {},
      fetchTts: async () => { throw new Error('nothing to generate'); }, play: async () => {},
      getPrefetchMembers: () => [{ userId: 'g1', name: 'Garde', isBot: false, inVoice: false }],
      getRecentUserIds: () => [], isMemberListComplete: () => complete,
    });
    await g.startPrefetch();
    const end = Date.now() + 10_000;
    while (g._prefetchState().running && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
    g.shutdown();
  };
  await runPrune(false);
  ok(fs.existsSync(orphan) && fs.existsSync(staleMp3), 'prune: nothing deleted while the member list is incomplete');
  await runPrune(true);
  ok(!fs.existsSync(orphan) && !fs.existsSync(staleMp3), 'prune: old orphan clip and leftover mp3 deleted');
  ok(kept.every((p) => fs.existsSync(p)) && fs.existsSync(testClip), 'prune: clips of the plan and the prewarm phrase kept');
  ok(fs.existsSync(fresh), 'prune: a clip created or played within the hour is kept');
  ok(fs.existsSync(path.join(pruneDir, 'voice-tag.txt')) && fs.existsSync(path.join(pruneDir, 'names.json')), 'prune: other cache files untouched');
  ok((await vg.pruneOrphanClips(path.join(pruneDir, 'missing'), new Set())).files === 0, 'pruneOrphanClips on a missing dir does nothing');
  try { fs.rmSync(pruneDir, { recursive: true, force: true }); } catch { /* ignore */ }
  // Préparation avant la connexion (processus à part, ffmpeg simulé) : jamais de `ffmpeg -h` synchrone, ressources prêtes.
  const preload = require('child_process').spawnSync(process.execPath, ['-e', `
    const cp = require('child_process'); let n = 0; const real = cp.spawnSync; cp.spawnSync = (...a) => { n++; return real(...a); };
    const ms = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'voice_audio'))}).preloadVoiceModules();
    const prism = require('prism-media'); const v = require('@discordjs/voice'); const { Readable } = require('stream');
    const ogg = v.createAudioResource(Readable.from([Buffer.alloc(64)]), { inputType: v.StreamType.OggOpus });
    const raw = v.createAudioResource(Readable.from([Buffer.alloc(3840)]), { inputType: v.StreamType.Raw });
    console.log(JSON.stringify({ ms, n, command: prism.FFmpeg.getInfo().command, ogg: ogg.edges.map((e) => e.type), raw: raw.edges.map((e) => e.type) }));
    process.exit(0);
  `], { env: { ...process.env, FFMPEG_PATH: process.execPath }, encoding: 'utf8' });
  const pre2 = JSON.parse(preload.stdout.trim().split('\n').pop() || '{}');
  ok(typeof pre2.ms === 'number' && pre2.n === 0 && pre2.command === process.execPath, 'preloadVoiceModules prepares the audio graph without a synchronous ffmpeg spawn');
  ok(JSON.stringify(pre2.ogg) === '["ogg/opus demuxer"]' && JSON.stringify(pre2.raw) === '["opus encoder"]', 'after the preload, ogg clips are demuxed and raw PCM is encoded, as before');
  try { fs.rmSync(memDir, { recursive: true, force: true }); } catch { /* ignore */ }

  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}).catch((err) => {
  console.log('FAIL queue runner', err);
  process.exit(1);
});
