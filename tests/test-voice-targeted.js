'use strict';
// Saluts vocaux ciblés par membre, pool dur, Onirez respectueux, anti-répétition.
const os = require('os');
const path = require('path');
process.env.GREET_CUSTOM_FILE = path.join(os.tmpdir(), 'slayer-no-such-greet-custom.json');
const vg = require('../src/voice_greet.js');

let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };

const IDS = {
  Bluzzi: '233351173665456129', Leo: '161097653214511104', Gaetan: '504392983244832780',
  Gislain: '287660180412301323', Porne: '1444427058481467462', sowa: '810596177857871913',
  Moe: '1203788949160595546', Moe2: '1555352254209597616', zeyt: '1477288817353293896',
  swourire: '621795585019871272', A9: '1573860551610863766', Max: '1570496610612412436',
};
const ONIREZ = '965544860528562216';
const day = Date.parse('2026-12-07T13:00:00Z');

for (const [who, id] of Object.entries(IDS)) {
  const list = vg.TARGETED_GREETINGS[id] || [];
  ok(list.length >= 6 && list.length <= 10, `${who} has 6 to 10 targeted lines (${list.length})`);
  ok(new Set(list).size === list.length, `${who} targeted lines are unique`);
  ok(list.every((p) => p.length <= 70), `${who} lines stay short for TTS`);
  ok(list.every((p) => !/[\p{Extended_Pictographic}]/u.test(p) && !/[*_`#]/.test(p)), `${who} lines have no emoji or markdown`);
}
ok(vg.HARD_GREETINGS.length >= 8, 'hard generic pool added');
ok(!vg.TARGETED_GREETINGS[ONIREZ], 'no targeted insults for Onirez');

const banned = ['pédé', 'pede', 'tapette', 'gouine', 'nègre', 'negre', 'triso', 'mongol', 'youpin', 'bougnoule', 'retardé', 'suicide', 'mort', 'décédé', 'crever', 'tuer'];
const allNew = [...vg.HARD_GREETINGS, ...vg.ONIREZ_GREETINGS, ...Object.values(vg.TARGETED_GREETINGS).flat()].join(' ').toLowerCase();
ok(!banned.some((w) => allNew.includes(w)), 'new lines have no slurs on protected traits and nothing about death');
const insult = ['connard', 'merde', 'pute', 'encul', 'déchet', 'lose', 'bouffon'];
ok(!insult.some((w) => vg.ONIREZ_GREETINGS.join(' ').toLowerCase().includes(w)), 'Onirez lines are respectful');

// Targeted lines are used for a known regular (roll 0 => context none by day, targeted chosen)
const always = () => 0;
const leo = vg.pickPhrase('Léo', undefined, { userId: IDS.Leo, now: day, absentMs: 0, random: always });
ok(leo.targeted === true && vg.TARGETED_GREETINGS[IDS.Leo].some((t) => t.replace('{name}', 'Léo') === leo.text), 'Léo gets a targeted line');

// never repeat the same line twice in a row for the same person
let last; let repeats = 0;
let seed = 1;
const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
for (let i = 0; i < 300; i++) {
  const p = vg.pickPhrase('Bluzzi', last, { userId: IDS.Bluzzi, now: day, absentMs: 0, random: rnd });
  if (p.text === last) repeats++;
  last = p.text;
}
ok(repeats === 0, `no immediate repeat over 300 picks (${repeats})`);

// Unknown member: generic + hard, never targeted
const unk = [];
for (let i = 0; i < 200; i++) unk.push(vg.pickPhrase('Bob', undefined, { userId: '999', now: day, absentMs: 0, random: rnd }).text);
const hardTexts = vg.HARD_GREETINGS.map((t) => t.replace('{name}', 'Bob'));
ok(unk.some((t) => hardTexts.includes(t)), 'unknown members can get hard generic lines');

// Onirez never gets an insulting line (generic, night, absence)
const insulting = [...vg.GREETINGS, ...vg.HARD_GREETINGS, ...vg.NIGHT_GREETINGS, ...vg.ABSENCE_GREETINGS].map((t) => t.replace('{name}', 'Onirez'));
const night = Date.parse('2026-12-07T02:00:00Z');
let bad = 0;
for (let i = 0; i < 300; i++) {
  const p = vg.pickPhrase('Onirez', undefined, { userId: ONIREZ, now: i % 2 ? night : day, absentMs: 30 * 86400e3, random: rnd });
  if (insulting.includes(p.text)) bad++;
}
ok(bad === 0, `Onirez never gets an insulting greeting (${bad})`);
const oniClips = vg.greetingTextsForName('Onirez', ONIREZ).map((c) => c.text);
ok(!oniClips.some((t) => insulting.includes(t)), 'Onirez prefetch only has respectful lines');

// prefetch includes targeted lines for the member
const leoClips = vg.greetingTextsForName('Léo', IDS.Leo).map((c) => c.text);
ok(vg.TARGETED_GREETINGS[IDS.Leo].every((t) => leoClips.includes(t.replace('{name}', 'Léo'))), 'targeted lines are prefetched for their member');
const bobClips = vg.greetingTextsForName('Bob', '999').map((c) => c.text);
ok(!bobClips.some((t) => vg.TARGETED_GREETINGS[IDS.Leo].includes(t.replace('{name}', 'Bob'))), 'targeted lines are not prefetched for others');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
