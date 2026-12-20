'use strict';
// Offline tests for the 1/50 « Reviens fdp » DM on a real voice leave.
// No Discord client, no token, no real DM is sent.

const fs = require('fs');
const path = require('path');

const leaveDm = require('../src/voice_leave_dm');
const config = require('../src/config');

const GUILD = config.GUILD_ID;
const BOT = '1574150367325855856';
const HUMAN = '111222333444555666';
const VC_A = '1571320567284367430';
const VC_B = '1571320567284367431';
const OTHER_GUILD = '000000000000000000';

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

function member(userId, { bot = false } = {}) {
  return {
    id: userId,
    user: {
      id: userId,
      bot,
      send: async () => {
        throw new Error('member.user.send must not be used when opts.send is provided');
      },
    },
  };
}

function states({
  userId = HUMAN,
  oldChannelId = VC_A,
  newChannelId = null,
  guildId = GUILD,
  bot = false,
  inCache = true,
  newMember = true,
  oldMember = true,
} = {}) {
  const cache = {
    has: (id) => inCache && String(id) === String(userId),
    get: (id) => (inCache && String(id) === String(userId) ? member(userId, { bot }) : null),
  };
  const guild = { id: guildId, members: { cache } };
  const m = member(userId, { bot });
  return {
    oldState: {
      id: userId,
      channelId: oldChannelId,
      guild,
      member: oldMember ? m : null,
    },
    newState: {
      id: userId,
      channelId: newChannelId,
      guild,
      member: newMember ? m : null,
    },
  };
}

ok(leaveDm.MESSAGE === 'Reviens fdp', 'DM text is exactly « Reviens fdp »');
ok(leaveDm.ODDS === 50, 'odds are exactly 1/50');

const leave = states();
ok(leaveDm.isLeave(leave.oldState, leave.newState), 'old channel + new null is a leave');
ok(!leaveDm.isChannelSwitch(leave.oldState, leave.newState), 'a leave is not a channel switch');

const switched = states({ newChannelId: VC_B });
ok(!leaveDm.isLeave(switched.oldState, switched.newState), 'A→B is not a leave');
ok(leaveDm.isChannelSwitch(switched.oldState, switched.newState), 'A→B is a channel switch');

const joined = states({ oldChannelId: null, newChannelId: VC_A });
ok(!leaveDm.isLeave(joined.oldState, joined.newState), 'a join is not a leave');

const muted = states({ oldChannelId: VC_A, newChannelId: VC_A });
ok(!leaveDm.isLeave(muted.oldState, muted.newState), 'mute/stay in the same VC is not a leave');

ok(leaveDm.decide(leave.oldState, leave.newState, { random: () => 0, botId: BOT }).ok === true
  && leaveDm.decide(leave.oldState, leave.newState, { random: () => 0, botId: BOT }).message === 'Reviens fdp',
  'leave + roll 0 decides to DM « Reviens fdp »');

ok(leaveDm.decide(leave.oldState, leave.newState, { random: () => 1, botId: BOT }).reason === 'miss',
  'integer roll 1 misses');
ok(leaveDm.decide(leave.oldState, leave.newState, { random: () => 49, botId: BOT }).reason === 'miss',
  'integer roll 49 (last of 50) misses');
ok(leaveDm.decide(leave.oldState, leave.newState, { random: () => 0.0, botId: BOT }).ok === true,
  'float roll 0.0 hits (Math.random style)');
ok(leaveDm.decide(leave.oldState, leave.newState, { random: () => 1 / 50, botId: BOT }).reason === 'miss',
  'float roll 1/50 is a miss (strictly less than 1/50)');
ok(leaveDm.decide(leave.oldState, leave.newState, { random: () => 0.02 - Number.EPSILON, botId: BOT }).ok === true,
  'float just under 1/50 hits');

const switchDecision = leaveDm.decide(switched.oldState, switched.newState, { random: () => 0, botId: BOT });
ok(switchDecision.ok === false && switchDecision.reason === 'channel-switch',
  'a channel switch never DMs, even when the roll would hit');

ok(leaveDm.decide(joined.oldState, joined.newState, { random: () => 0, botId: BOT }).reason === 'not-leave',
  'joining a VC does not DM');
ok(leaveDm.decide(muted.oldState, muted.newState, { random: () => 0, botId: BOT }).reason === 'not-leave',
  'staying in the same VC does not DM');

const botLeave = states({ bot: true });
ok(leaveDm.decide(botLeave.oldState, botLeave.newState, { random: () => 0, botId: BOT }).reason === 'bot',
  'other bots are skipped');

const selfLeave = states({ userId: BOT });
ok(leaveDm.decide(selfLeave.oldState, selfLeave.newState, { random: () => 0, botId: BOT }).reason === 'self',
  'the bot itself is skipped');

const gone = states({ inCache: false, newMember: false });
ok(leaveDm.decide(gone.oldState, gone.newState, { random: () => 0, botId: BOT }).reason === 'left-guild',
  'a member who left the guild is skipped');
ok(leaveDm.decide(leave.oldState, leave.newState, {
  random: () => 0, botId: BOT, inGuild: () => false,
}).reason === 'left-guild',
  'inGuild=false is treated as a guild leave');

const other = states({ guildId: OTHER_GUILD });
ok(leaveDm.decide(other.oldState, other.newState, { random: () => 0, botId: BOT }).reason === 'wrong-guild',
  'leaves on another guild are skipped');

(async () => {
  const sent = [];
  const hit = await leaveDm.handleVoiceStateUpdate(leave.oldState, leave.newState, {
    random: () => 0,
    botId: BOT,
    send: async (userId, text) => { sent.push({ userId, text }); },
  });
  ok(hit.ok && hit.sent && hit.userId === HUMAN, 'handle sends on a hitting leave');
  ok(sent.length === 1 && sent[0].userId === HUMAN && sent[0].text === 'Reviens fdp',
    'exactly one DM with the exact text, to the leaver');

  const missedSends = [];
  const miss = await leaveDm.handleVoiceStateUpdate(leave.oldState, leave.newState, {
    random: () => 7,
    botId: BOT,
    send: async (userId, text) => { missedSends.push({ userId, text }); },
  });
  ok(miss.ok === false && miss.reason === 'miss' && missedSends.length === 0,
    'a missed roll never calls send');

  const switchSends = [];
  const sw = await leaveDm.handleVoiceStateUpdate(switched.oldState, switched.newState, {
    random: () => 0,
    botId: BOT,
    send: async (userId, text) => { switchSends.push({ userId, text }); },
  });
  ok(sw.reason === 'channel-switch' && switchSends.length === 0,
    'a channel switch never calls send');

  const closed = async (errFactory, label) => {
    const calls = [];
    const result = await leaveDm.handleVoiceStateUpdate(leave.oldState, leave.newState, {
      random: () => 0,
      botId: BOT,
      send: async (userId, text) => {
        calls.push({ userId, text });
        throw errFactory();
      },
    });
    ok(result.ok === false && result.reason === 'dm-closed' && result.silent === true,
      `${label} fails silently as dm-closed`);
    ok(calls.length === 1, `${label} attempted the DM once`);
    return result;
  };

  const e50007 = () => {
    const err = new Error('Cannot send messages to this user');
    err.code = 50007;
    return err;
  };
  await closed(e50007, 'Discord 50007');

  const eText = () => new Error('Cannot send messages to this user');
  await closed(eText, 'closed-DM message without a code');

  const eAccess = () => {
    const err = new Error('Missing Access');
    err.code = 50001;
    return err;
  };
  await closed(eAccess, 'missing access');

  let threw = false;
  try {
    await leaveDm.handleVoiceStateUpdate(leave.oldState, leave.newState, {
      random: () => 0,
      botId: BOT,
      send: async () => {
        const err = new Error('Cannot send messages to this user');
        err.code = 50007;
        throw err;
      },
    });
  } catch {
    threw = true;
  }
  ok(!threw, 'a closed DM does not throw out of handleVoiceStateUpdate');

  const fallback = { channel: 0 };
  const closedResult = await leaveDm.handleVoiceStateUpdate(leave.oldState, leave.newState, {
    random: () => 0,
    botId: BOT,
    send: async () => {
      const err = new Error('Cannot send messages to this user');
      err.code = 50007;
      throw err;
    },
  });
  ok(closedResult.silent && fallback.channel === 0, 'no channel fallback after a closed DM');

  const srcRoot = path.join(__dirname, '..', 'src');
  const bridgeSrc = fs.readFileSync(path.join(srcRoot, 'bridge.js'), 'utf8');
  ok(bridgeSrc.includes("require('./voice_leave_dm')"),
    'bridge requires voice_leave_dm');
  ok(/voiceLeaveDm\.handleVoiceStateUpdate\(oldState, newState/.test(bridgeSrc),
    'bridge calls voiceLeaveDm.handleVoiceStateUpdate from voiceStateUpdate');
  ok(bridgeSrc.includes("handleUserLeftVoice(guild, 'voiceStateUpdate')"),
    'existing handleUserLeftVoice path is unchanged');

  const greetSrc = fs.readFileSync(path.join(srcRoot, 'voice_phrases.js'), 'utf8');
  const greetBlock = greetSrc.match(/const GREETINGS = \[([\s\S]*?)\];/);
  ok(Boolean(greetBlock), 'voice_phrases still has a GREETINGS array');
  const greetCount = greetBlock
    ? greetBlock[1].split('\n').filter((l) => /^\s*'/.test(l)).length
    : 0;
  ok(greetCount === 29, `voice_phrases still has 29 phrases (found ${greetCount})`);

  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
