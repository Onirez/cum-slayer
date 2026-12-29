'use strict';
// /slots : taux de retour des trois machines, plafond, argent, refus, messages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slots-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const cash = eco.useLocal({ bank: 1e9 });
const appEmojis = require('../src/app_emojis');
const slots = require('../src/slots');
const math = require('../src/slots_math');

// Hasard à graine : le test donne le même résultat à chaque fois.
let seed = 7;
const rand = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// Les emojis d'application publiés : les messages restent sous la limite de Discord.
appEmojis.set(slots.EMOJI_KEYS.map((name) => ({ name, id: '1234567890123456789' })));
for (const key of slots.EMOJI_KEYS) assert.ok(['png', 'gif'].some((ext) => fs.existsSync(path.join(__dirname, '..', 'assets', 'slot-emojis', `${key}.${ext}`))), `dessin ${key}`);

const N = 300_000;
for (const machine of Object.keys(math.MACHINES)) {
  let sum = 0; let longest = 0; let bonus = 0;
  for (let i = 0; i < N; i++) {
    const round = math.play(machine, rand);
    sum += round.mult;
    assert.ok(round.mult >= 0 && round.mult <= math.MAX_WIN);
    if (round.steps.some((s) => s.type === 'trigger')) bonus++;
    if (i % 100 === 0 || round.mult > 100) {
      const g = { id: 'a1b2c3d4', userId: '111111111111111111', bet: 100, machine, result: { ...round, net: 0, balance: 1000, jackpots: [], due: null, outcome: 'push' } };
      for (const m of [slots.gameMessage(g), slots.spinning(g), ...slots.frames(g).map((s) => slots.frameMessage(g, s))]) {
        longest = Math.max(longest, m.embeds[0].title.length + m.embeds[0].footer.text.length + m.embeds[0].fields.reduce((t, f) => t + f.value.length, 0));
        assert.ok(m.content === '' && /^# /.test(m.embeds[0].fields[0].value), `${machine} : la machine en grand dans le bloc`);
      }
    }
  }
  const rtp = (sum / N) * 100;
  assert.ok(rtp > 92 && rtp < 99.5, `${machine} : rend ${rtp.toFixed(1)} %`);
  assert.ok(bonus > N / 400, `${machine} : le bonus tombe`);
  assert.ok(longest < 4096, `${machine} : message de ${longest} caractères`);
}

// L'argent : mise prise, gain payé par la banque, plafond quand il dépasse ce qu'elle paie par partie.
const A = '111111111111111111'; const B = '222222222222222222';
cash.credit(A, 100_000);
const [a, bank] = [eco.balance(A), eco.bank()];
const flat = (mult) => ({ mult, capped: false, scale: 1, steps: [{ type: 'spin', grid: Array.from({ length: 5 }, () => ['pomme', 'navet', 'metre']), wins: [], mult }] });
const won = slots.start({ userId: A, channelId: 'c', bet: 100, round: flat(3) });
assert.ok(won.ok && won.game.result.payout === 300 && eco.balance(A) === a + 200 && eco.bank() === bank - 200, 'gain payé par la banque');
assert.equal(slots.replay(won.game.id, B).reason, 'not_player');
assert.ok(slots.replay(won.game.id, A, 0).ok, 'rejouer pour le fun');
assert.equal(slots.start({ userId: A, channelId: 'c', bet: 100, machine: 'autre' }).reason, 'machine');
assert.equal(slots.start({ userId: A, channelId: 'c', bet: -1 }).reason, 'bet');
assert.equal(slots.start({ userId: A, channelId: 'c', bet: 10_000, machine: 'tresor' }).ok, true);
assert.equal(slots.parseMachine('trésor'), 'tresor');
assert.equal(slots.parseMachine('minuit'), 'minuit');
assert.equal(slots.parseMachine('zzz'), null);
assert.equal(slots.betModal(won.game.id, A), null, 'partie remplacée');

eco.useLocal({ bank: 10_000 }).credit(B, 5_000);
const max = slots.maxBet();
assert.ok(max > 0 && max < 100, 'banque basse : petite mise');
assert.deepEqual(slots.start({ userId: B, channelId: 'c', bet: max + 1 }), { ok: false, reason: 'bank', max });
const big = slots.start({ userId: B, channelId: 'c', bet: max, round: flat(500) });
assert.ok(big.ok && big.game.result.due === max * 500 && big.game.result.payout < max * 500, 'gain plafonné et affiché');
assert.ok(/🏦/.test(slots.gameMessage(big.game).embeds[0].fields[1].value));

console.log('test-slots ok');
process.exit(0);
