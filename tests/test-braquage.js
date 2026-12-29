'use strict';
// Braquage : enjeu de 10 % du plus petit des deux soldes (1 000 au plus), volé ou payé en amende, une tentative
// par heure, victime à l'abri 24 h, refus (soi-même, soldes trop maigres), membres protégés braquables, message qui ne notifie que la victime.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'braquage-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.BRAQUAGE_FILE = path.join(tmp, 'braquage.json');
process.env.PROTECTED_FILE = path.join(tmp, 'protected.json');
const { txt } = require('./v2-view');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const protege = require('../src/protege');
const braquage = require('../src/braquage');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
(async () => {
const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333'; const P = '444444444444444444';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const H = 60 * 60_000;
const win = () => 0; const lose = () => 0.99;

ok((await braquage.rob({ thiefId: A, targetId: A, now: NOW })).reason === 'self', 'pas soi-même');
protege.add(P, A, NOW);
const Q = '555555555555555555';
const rp = await braquage.rob({ thiefId: Q, targetId: P, now: NOW, rand: win });
ok(rp.ok && rp.success && eco.balance(P) === 900, 'un membre protégé peut être braqué');

// Réussite : 10 % du plus petit des deux soldes.
let r = await braquage.rob({ thiefId: A, targetId: B, now: NOW, rand: win });
ok(r.ok && r.success && r.amount === 100 && eco.balance(A) === 1100 && eco.balance(B) === 900, 'réussi : 100 volés sur 1000');
ok((await braquage.rob({ thiefId: A, targetId: C, now: NOW + H - 1 })).reason === 'cooldown', 'une tentative par heure');
ok((await braquage.rob({ thiefId: A, targetId: B, now: NOW + H - 1 })).reason === 'shield', 'victime à l\'abri : son délai passe avant le sien');
const solde = (id, at) => txt(eco.balanceMessage(id, null, at));
ok(solde(B, NOW + 30 * 60_000).includes('à l\'abri encore 23 h 30') && solde(B, NOW + 24 * H).includes('braquable maintenant'), 'solde : temps d\'abri restant, puis braquable');
ok(braquage.left(1) === '1 min' && braquage.left(59 * 60_000) === '59 min' && braquage.left(5 * H + 23 * 60_000) === '5 h 23' && braquage.left(2 * H + 60_000) === '2 h 01' && braquage.shieldText(NOW + 5 * H, NOW).includes('encore **5 h 00**'), 'temps restant à la minute');
const sh = await braquage.rob({ thiefId: C, targetId: B, now: NOW + 10 * 60_000, rand: win });
ok(sh.reason === 'shield' && sh.until === NOW + 24 * H, 'victime à l\'abri 24 h');

// Échec : on paie la moitié de ce qu'on aurait pris.
r = await braquage.rob({ thiefId: C, targetId: A, now: NOW, rand: lose });
ok(r.ok && !r.success && r.amount === 50 && eco.balance(C) === 950 && eco.balance(A) === 1150, 'raté : 50 d\'amende (la moitié des 100 en jeu) versés à la victime');
ok((await braquage.rob({ thiefId: B, targetId: A, now: NOW + 5 * 60_000, rand: win })).ok, 'un braquage raté ne protège pas la victime');

// Plus riche que soi : l'enjeu suit le plus petit solde, la boucle ne rapporte plus.
cash.credit(B, 50_000);
const small = Math.floor(eco.balance(A) / 10);
r = await braquage.rob({ thiefId: A, targetId: B, now: NOW + 25 * H, rand: win });
ok(r.amount === small, 'plus riche : on ne prend que 10 % de son propre solde');
// Plafond, dans les deux sens.
cash.credit(A, 50_000);
r = await braquage.rob({ thiefId: B, targetId: A, now: NOW + 26 * H, rand: win });
ok(r.amount === braquage.MAX_STAKE, 'vol plafonné à 1 000');
const [a0, c0] = [eco.balance(A), eco.balance(C)];
r = await braquage.rob({ thiefId: A, targetId: C, now: NOW + 27 * H, rand: lose });
ok(r.amount === Math.floor(Math.min(braquage.MAX_STAKE, Math.floor(Math.min(a0, c0) / 10)) / 2) && eco.balance(A) === a0 - r.amount && eco.balance(C) === c0 + r.amount, 'amende : la moitié de 10 % du plus petit solde');
cash.credit(C, 50_000);
r = await braquage.rob({ thiefId: A, targetId: C, now: NOW + 28 * H, rand: lose });
ok(r.amount === braquage.MAX_STAKE / 2, 'amende plafonnée à 500');

// Soldes trop maigres
cash.credit(C, -(eco.balance(C) - 50));
ok((await braquage.rob({ thiefId: C, targetId: B, now: NOW + 60 * H })).reason === 'poor', 'braqueur sous 100 : refus');
ok((await braquage.rob({ thiefId: B, targetId: C, now: NOW + 60 * H })).reason === 'broke', 'victime sous 100 : refus');

// Message : public, seule la victime est notifiée.
const m = braquage.resultMessage(A, B, { success: true, amount: 100, thief: 1100, target: 900 }, () => 0);
ok(m.content === `<@${B}>` && m.allowed_mentions.users.join() === B && m.allowed_mentions.parse.length === 0, 'seule la victime est notifiée');
ok(/Braquage réussi/.test(m.embeds[0].title) && / ROY/.test(m.embeds[0].description), 'message de réussite, en ROY');
ok(/Braquage raté/.test(braquage.resultMessage(A, B, { success: false, amount: 50, thief: 1, target: 2 }).embeds[0].title), 'message d\'échec');
ok(braquage.commandPayload().name === 'braquage' && braquage.commandPayload().options[0].required, 'commande /braquage');
const doc = JSON.parse(fs.readFileSync(process.env.BRAQUAGE_FILE, 'utf8'));
ok(Object.keys(doc.tries).length <= 3, 'seuls les délais encore utiles restent dans le fichier');

// Banque : abri de 2 h et alarme après un casse réussi (src/casse.js), classement des braqueurs.
const LATER = NOW + 70 * H;
const [T1, T2] = ['666666666666666661', '666666666666666662'];
braquage.teamStart([T1, T2], LATER);
ok((await braquage.rob({ thiefId: T1, targetId: B, now: LATER + 30 * 60_000 })).reason === 'cooldown', 'un casse compte comme la tentative de l\'heure');
braquage.teamEnd([{ id: T1, loot: 9000, win: 1, betrayal: 1 }, { id: T2 }], true, LATER);
ok(braquage.status(braquage.BANK, LATER).shielded_until === LATER + 2 * H && braquage.alarm(LATER) === 1 && braquage.alarm(LATER + 12 * H) === 0, 'casse réussi : banque à l\'abri 2 h, alarme +1, -1 toutes les 12 h');
for (let i = 0; i < 9; i++) braquage.teamEnd([], true, LATER);
ok(braquage.alarm(LATER) === braquage.ALARM_MAX, 'alarme plafonnée');
const bd = braquage.boardMessage().embeds[0].description;
ok(bd.startsWith(`🥇 <@${T1}> · **${eco.fmt(9000)}**`) && /1 réussi sur 1 · 🗡️ 1 trahison/.test(bd) && bd.includes(`<@${A}>`) && braquage.boardMessage().allowed_mentions.parse.length === 0, 'classement des braqueurs : membres et casses, sans ping');
ok(braquage.commandPayload().description.length <= 100, 'description de la commande sous 100 caractères');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ok braquage');
})().catch((err) => { console.error(err); process.exit(1); });
