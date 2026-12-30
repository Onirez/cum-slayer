'use strict';
// Dice : tirage et seuil, rendu de 97 % à toute chance, mise et gain, refus (banque, solde), réglages sans miser, « Lancer » et messages.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dice-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const eco = require('../src/economy');
const dice = require('../src/dice');
const appEmojis = require('../src/app_emojis');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222';
const BANK = 1e7;
const reset = (bank = BANK, have = 10_000) => { dice.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); eco.useLocal({ bank, players: { [A]: have } }); };
const start = (extra) => dice.start({ userId: A, channelId: 'c1', bet: 100, ...extra });

// Chaque côté gagne sur exactement autant de tirages que la chance annoncée, et aucune chance ne rend plus de 97 %.
for (const chance of [dice.MIN_CHANCE, 970, dice.DEFAULT_CHANCE, 6666, dice.MAX_CHANCE]) {
  const count = (over) => Array.from({ length: dice.SIDES }, (_, roll) => dice.wins(roll, chance, over)).filter(Boolean).length;
  const rtp = (chance / dice.SIDES) * dice.multiplier(chance) * 100;
  ok(count(true) === chance && count(false) === chance && rtp <= eco.RETURNS.dice + 1e-9 && rtp > eco.RETURNS.dice - 0.05, `chance ${chance / 100} % : autant de tirages gagnants des deux côtés, rend ${rtp.toFixed(2)} %`);
}

reset();
let r = start({ roll: 8930 });
ok(r.ok && r.game.result.win && r.game.result.payout === 200 && eco.balance(A) === 10_100 && eco.bank() === BANK - 101, '×2 gagné, payé par la banque (1 ROY mis de côté pour le jackpot)');
r = start({ roll: dice.target(dice.DEFAULT_CHANCE, true) });
ok(!r.game.result.win && r.game.result.net === -100 && eco.balance(A) === 10_000, 'pile sur le seuil : perdu');
ok(eco.casinoOf(A).dice.games === 2 && dice.historyOf(A).map((h) => h.win).join() === 'true,false', 'bilan et derniers tirages notés');
ok(start({ bet: -1 }).reason === 'bet' && start({ chance: 99 }).reason === 'chance' && start({ chance: 9501 }).reason === 'chance' && start({ bet: 10_000, userId: B }).reason === 'funds', 'mise, chance et solde vérifiés');

reset(10_000);
const most = dice.maxBet(100);
r = start({ bet: most + 1, chance: 100 });
ok(r.reason === 'bank' && r.max === most && most * (dice.multiplier(100) - 1) <= eco.maxWin() && eco.balance(A) === 10_000, 'mise que la banque ne pourrait pas payer : refusée avec le maximum');

reset();
const g = start({ roll: 8930 }).game;
ok(dice.adjust(g.id, B, { bet: 5 }).reason === 'not_player' && dice.replay(g.id, B).reason === 'not_player', 'seul le joueur règle et relance');
dice.adjust(g.id, A, { bet: 50, over: false, chance: 1940 });
ok(eco.balance(A) === 10_100 && g.bet === 50 && g.result.bet === 100 && g.result.over, 'un réglage ne mise rien et ne change pas le tirage affiché');
const again = dice.replay(g.id, A);
ok(again.ok && again.game.result.bet === 50 && again.game.result.chance === 1940 && !again.game.result.over && !dice.get(g.id), '« Lancer » joue les réglages et remplace la partie');

ok(dice.parseChance('48,5 %') === 4850 && dice.parseChance('0.5') === null && dice.parseChance('96') === null && dice.parseSide('En dessous') === false && dice.parseSide('au-dessus') === true && dice.parseSide('?') === null, 'saisie de la chance et du côté');

// Messages : sans emojis publiés, une barre en texte ; avec, trois rangées, et le dé du bon côté du seuil.
reset();
const text = (m) => m.embeds[0].description;
const played = start({ roll: 8930 }).game;
ok(text(dice.gameMessage(played)).includes('🟩') && text(dice.gameMessage(played)).includes('89,30'.slice(0, 2)), 'sans emojis : barre en texte');
ok(dice.EMOJI_KEYS.every((k) => ['png', 'gif'].some((ext) => fs.existsSync(path.join(__dirname, '..', 'assets', 'dice-emojis', `${k}.${ext}`)))), 'un fichier par emoji');
appEmojis.set(dice.EMOJI_KEYS.map((name, i) => ({ id: String(1000 + i), name })));
const rows = text(dice.gameMessage(played)).split('\n').filter((l) => l.startsWith('<:dice_'));
ok(rows.length === 3 && rows.every((l) => l.split('<').length - 1 === 12) && rows[0].includes('dice_w'), 'avec emojis : dé, barre et échelle sur douze cases');
for (const [roll, over] of [[5151, true], [5149, true], [4849, false], [4851, false], [0, true], [9999, false]]) {
  const win = dice.wins(roll, 4850, over);
  const row = dice.markerKeys(roll, win, 4850, over);
  const i = row.findIndex((k) => /^dice_[wl]\d$/.test(k));
  const centre = i * 8 + Number(row[i].at(-1)) + 0.5;
  const cut = dice.target(4850, over) / 125;
  ok(row.length === 10 && (centre > cut) === (over === win), `tirage ${roll} ${over ? 'au-dessus' : 'en dessous'} : le dé est du bon côté`);
}
const buttons = dice.gameMessage(played).components.flatMap((c) => c.components);
ok(new Set(buttons.map((b) => b.custom_id || b.url)).size === buttons.length && buttons.filter((b) => dice.BUTTON_RE.test(b.custom_id)).length === 6, 'boutons et menu aux identifiants distincts');
ok(dice.settingsModal(played.id, B) === null && dice.settingsModal(played.id, A).components.length === 3, 'fenêtre des réglages réservée au joueur');

process.exit(fail ? 1 : 0);
