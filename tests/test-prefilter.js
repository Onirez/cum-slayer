'use strict';
// Offline tests for the routine pre-filter: bot messages not addressed to cûm,
// the bot clash cap, and follow messages aimed at someone else. No Discord.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const scope = require(path.join(root, 'src', 'scope.js'));
const follow = require(path.join(root, 'src', 'follow.js'));
const bridgeSrc = fs.readFileSync(path.join(root, 'src', 'bridge.js'), 'utf8') + fs.readFileSync(path.join(root, 'src', 'message_handler.js'), 'utf8');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };

const CUM = '1574150367325855856';
const A9 = '1573860551610863766';
const LEO = '777777777777777777';
const CH = '1571542249051783228';
const CH2 = '222222222222222222';

// Rule 1: bot addressed to cûm only by mention or reply
ok(scope.botAddressedToUs({ mentioned: true }), 'bot mention is forwarded');
ok(scope.botAddressedToUs({ explicitMention: true }), 'bot explicit @ token is forwarded');
ok(scope.botAddressedToUs({ replyToBot: true }), 'bot reply to a cûm message is forwarded');
ok(!scope.botAddressedToUs({}), 'bot without mention/reply is dropped');
ok(!scope.botAddressedToUs({ content: "@Léo t'as raison, vas-y" }), 'bot talking to Léo without naming cûm is dropped');
ok(!scope.botAddressedToUs({ content: 'je lis un document et un cumulus' }), '"document"/"cumulus" do not count as naming cûm (word boundary)');
for (const c of ['cum', 'CUM', 'cûm', 'Cûm', 'slayer', 'SLAYER', 'cum slayer', 'cûm slayer', 'Cûm Slayer', 'hé cûm, tu dors ?', 'tais-toi, slayer.']) {
  ok(scope.botAddressedToUs({ content: c }), `bot message naming cûm passes: "${c}"`);
}
ok(scope.namesCum('ARCHIVE-9 répond à Léo en citant « cûm slayer »'), 'ARCHIVE-9 citing "cûm slayer" now passes the filter (t336)');
ok(scope.botAddressedToUs({ content: `<@${CUM}> yo` }) === false && scope.botAddressedToUs({ explicitMention: true, content: `<@${CUM}> yo` }), 'raw mention token passes through explicitMention');

// Rule 3: clash cap
const cap = new scope.BotClashCap({ max: 5 });
ok(cap.max === 5, 'clash cap defaults to 5');
ok(!cap.isCapped(CH), 'not capped at start');
for (let i = 0; i < 4; i++) cap.record(CH);
ok(!cap.isCapped(CH), 'not capped after 4 forwarded bot messages');
cap.record(CH);
ok(cap.isCapped(CH), 'capped after 5 consecutive forwarded bot messages');
ok(!cap.isCapped(CH2), 'cap is per channel');
cap.noteHuman(CH2);
ok(cap.isCapped(CH), 'a human in another channel does not reset it');
cap.noteHuman(CH);
ok(!cap.isCapped(CH) && cap.count(CH) === 0, 'a human message in the channel resets the streak');
cap.record(CH);
ok(cap.count(CH) === 1, 'streak restarts at 1 after a human');
ok(new scope.BotClashCap().max === 5, 'constructor default is 5');

// Rule 5: follow messages aimed at someone else
ok(follow.addressedElsewhere({ content: `<@${A9}> nique les arabes hein ?`, botId: CUM }) === 'mentions_other_user', 'Léo pinging @ARCHIVE-9 is not a follow of cûm');
ok(follow.addressedElsewhere({ content: `<@!${A9}> vive israel`, botId: CUM }) === 'mentions_other_user', 'nickname-style ping of another user is not a follow');
ok(follow.addressedElsewhere({ content: 'ptdr', botId: CUM, replyToMessageId: '123' }) === 'reply_to_other', 'a reply to another message is not a follow');
ok(follow.addressedElsewhere({ content: 'ptdr trop fort', botId: CUM }) === null, 'plain continuation without ping/reply still follows');
ok(follow.addressedElsewhere({ content: `<@${CUM}> et toi ?`, botId: CUM }) === null, 'ping of cûm itself is not "elsewhere"');
ok(follow.addressedElsewhere({ content: '<@&123456789012345678> hello', botId: CUM }) === null, 'role ping does not count as elsewhere');
ok(follow.addressedElsewhere({}) === null, 'empty input is safe');

// Bridge wiring (before any webhook dispatch, rafale/humans untouched)
const filterAt = bridgeSrc.indexOf('scope.botAddressedToUs');
const decideAt = bridgeSrc.indexOf('scope.decideTrigger');
const postAt = bridgeSrc.indexOf('await postWebhook(outgoing, conversation, rafaleRec)');
ok(filterAt > 0 && filterAt < decideAt && decideAt < postAt, 'bot filter runs before the trigger decision and any webhook post');
const blk = bridgeSrc.slice(filterAt - 120, filterAt + 900);
ok(/content: message\.content/.test(blk), 'bridge passes the content so names count for bots');
ok(/authorIsBot && !rafaleRec && !isDm/.test(blk), 'filter only touches bot authors, never rafale, never DMs');
ok(/reason=not_addressed_to_cum/.test(blk) && /reason=clash_cap/.test(blk), 'drops are logged with a short reason');
ok(/botClashCap\.noteHuman\(message\.channelId\)/.test(bridgeSrc) && /!authorIsBot\) \{ botLoopGuard\.noteHuman/.test(bridgeSrc), 'any human message resets the clash cap');
ok(/BotClashCap\(\{ max: 5 \}\)/.test(bridgeSrc), 'bridge wires the cap at 5');
ok(/botClashCap\.record\(message\.channelId\)/.test(bridgeSrc), 'only forwarded bot messages are counted');
ok(/followMod\.addressedElsewhere/.test(bridgeSrc) && /drop follow reason=/.test(bridgeSrc), 'follow path drops messages aimed at others, with a reason');
ok(!/react\(/.test(blk), 'dropped bot messages get no reaction');

if (fail) { console.log(`${fail} failed`); process.exit(1); }
console.log('all prefilter tests passed');
