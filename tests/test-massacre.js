'use strict';
// /massacre: même état que /rafale, cible humaine ou bot, refus ciblés, payload. Offline, sans Discord.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Rafale, massacreCommandPayload, payloadField, buildStartPayload, MASSACRE_NAME, OWNER_ID, REFUSAL } = require('../src/rafale');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'massacre-'));
const file = path.join(dir, 'rafale.json');
const T0 = 1_800_000_000_000;
const CH = '1455708291731820627';
const SELF = '1574150367325855856';
const LEO = '161097653214511104';
const VICTIME = '100000000000000009';
const BOT = '1573860551610863766';
const PROPRIO = '100000000000000321';

const r = new Rafale({ file });
const on = (userId, target, extra = {}) => r.handle({
  userId, kind: MASSACRE_NAME, sub: 'on', target, startedByName: 'Léo', channelId: CH, selfId: SELF, guildAllowed: true, now: T0, ...extra,
});
const humain = { id: VICTIME, bot: false, name: 'Victime' };

// commande
const cmd = massacreCommandPayload();
assert.strictEqual(cmd.name, 'massacre');
assert.deepStrictEqual(cmd.options.map((o) => o.name), ['on', 'off']);
assert.strictEqual(cmd.options[0].options[0].name, 'membre');

// permissions : mêmes que /rafale
assert.strictEqual(on(VICTIME, humain).reply, REFUSAL, 'hors liste : refusé');
assert.strictEqual(r.list().length, 0);

// cibles interdites (un bot est une cible valide, voir plus bas)
assert.ok(/moi-même/.test(on(OWNER_ID, { id: SELF, bot: false, name: 'cum' }).reply), 'le bot lui-même refusé');
assert.ok(/Jamais/.test(on(OWNER_ID, { id: OWNER_ID, bot: false, name: 'Onirez' }).reply), 'le créateur refusé');
assert.ok(/propriétaire/.test(on(OWNER_ID, { id: PROPRIO, bot: false, name: 'Proprio' }, { guildOwnerId: PROPRIO }).reply), 'le propriétaire refusé');
assert.ok(/victime/.test(on(OWNER_ID, null).reply), 'sans cible refusé');
assert.strictEqual(r.list().length, 0, 'aucun refus ne crée de session');

// lancement par la liste blanche
r.whitelistAdd(LEO);
const res = on(LEO, humain);
assert.ok(res.started && res.ephemeral, 'lancé, confirmation éphémère');
assert.strictEqual(res.started.kind, MASSACRE_NAME);
assert.strictEqual(res.started.bot_id, VICTIME);
assert.strictEqual(payloadField(res.started).mode, 'massacre', 'le payload porte le mode');
assert.strictEqual(buildStartPayload({ record: res.started }).rafale.mode, 'massacre');
assert.ok(new Rafale({ file }).get(CH).kind === 'massacre', 'persisté sur disque');
assert.ok(/Une à la fois/.test(on(OWNER_ID, { id: '100000000000000555', bot: false, name: 'Autre' }).reply), 'un seul par salon');

// déclenchement : seulement la cible, sans mention
assert.strictEqual(r.onBotMessage(CH, LEO, T0 + 1000).inactive, true, 'un autre humain ne déclenche rien');
const m = r.onBotMessage(CH, VICTIME, T0 + 1000);
assert.ok(m.fire && m.delayMs === 0, 'la cible déclenche tout de suite');

// status lisible
assert.ok(/massacre de <@100000000000000009>/.test(r.handle({ userId: LEO, sub: 'status', guildAllowed: true }).reply));

// un bot peut être la cible : ses messages déclenchent comme ceux d'un humain
const rb = new Rafale({ file: path.join(dir, 'bot.json') });
const resBot = rb.handle({ userId: OWNER_ID, kind: MASSACRE_NAME, sub: 'on', target: { id: BOT, bot: true, name: 'A9' }, channelId: CH, selfId: SELF, guildAllowed: true, now: T0 });
assert.ok(resBot.started && resBot.started.kind === MASSACRE_NAME, 'massacre sur un bot accepté');
assert.ok(rb.onBotMessage(CH, BOT, T0 + 1000).fire, 'un message du bot cible déclenche');

// off : ne touche qu'un massacre
assert.ok(/ramasser/.test(on(LEO, humain, { sub: 'off' }).reply), 'off arrête le massacre');
assert.strictEqual(r.get(CH), null);
assert.ok(/Pas de massacre/.test(on(LEO, humain, { sub: 'off' }).reply), 'off sans massacre');
r.start({ channelId: CH, botId: BOT, botName: 'A9', startedBy: LEO, now: T0 });
assert.ok(/Pas de massacre/.test(on(LEO, humain, { sub: 'off' }).reply), 'off massacre ne coupe pas une rafale de bot');
assert.ok(r.get(CH), 'la rafale de bot tourne toujours');

// un record de rafale classique n'a pas de mode
assert.strictEqual(payloadField(r.get(CH)).mode, undefined);

console.log('test-massacre ok');
