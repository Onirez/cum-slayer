'use strict';
// Braquage : réussite (10 % du solde de la victime, 2 000 au plus) et échec (amende de 10 %, 1 000 au plus), une tentative
// par heure, victime à l'abri une heure, refus (soi-même, soldes trop maigres), membres protégés braquables, message qui ne notifie que la victime.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'braquage-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.BRAQUAGE_FILE = path.join(tmp, 'braquage.json');
process.env.PROTECTED_FILE = path.join(tmp, 'protected.json');
const eco = require('../src/economy');
const protege = require('../src/protege');
const braquage = require('../src/braquage');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333'; const P = '444444444444444444';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const H = 60 * 60_000;
const win = () => 0; const lose = () => 0.99;

ok(braquage.rob({ thiefId: A, targetId: A, now: NOW }).reason === 'self', 'pas soi-même');
protege.add(P, A, NOW);
const Q = '555555555555555555';
const rp = braquage.rob({ thiefId: Q, targetId: P, now: NOW, rand: win });
ok(rp.ok && rp.success && eco.balance(P) === 900, 'un membre protégé peut être braqué');

// Réussite : 10 % du solde de la victime.
let r = braquage.rob({ thiefId: A, targetId: B, now: NOW, rand: win });
ok(r.ok && r.success && r.amount === 100 && eco.balance(A) === 1100 && eco.balance(B) === 900, 'réussi : 100 volés sur 1000');
ok(braquage.rob({ thiefId: A, targetId: C, now: NOW + H - 1 }).reason === 'cooldown', 'une tentative par heure');
const sh = braquage.rob({ thiefId: C, targetId: B, now: NOW + 10 * 60_000, rand: win });
ok(sh.reason === 'shield' && sh.until === NOW + H, 'victime à l\'abri une heure');

// Échec : amende de 10 % de son propre solde, versée à la victime.
r = braquage.rob({ thiefId: C, targetId: A, now: NOW, rand: lose });
ok(r.ok && !r.success && r.amount === 100 && eco.balance(C) === 900 && eco.balance(A) === 1200, 'raté : 100 d\'amende versés à la victime');
ok(braquage.rob({ thiefId: B, targetId: A, now: NOW + 5 * 60_000, rand: win }).ok, 'un braquage raté ne protège pas la victime');

// Plafonds : 2 000 volés, 1 000 d'amende au plus.
eco.credit(B, 50_000);
r = braquage.rob({ thiefId: A, targetId: B, now: NOW + H, rand: win });
ok(r.amount === braquage.MAX_STEAL, 'vol plafonné à 2 000');
const [a0, c0] = [eco.balance(A), eco.balance(C)];
r = braquage.rob({ thiefId: A, targetId: C, now: NOW + 2 * H, rand: lose });
ok(r.amount === Math.floor(a0 / 10) && eco.balance(A) === a0 - r.amount && eco.balance(C) === c0 + r.amount, 'amende de 10 % du solde du braqueur');
eco.credit(A, 50_000);
r = braquage.rob({ thiefId: A, targetId: C, now: NOW + 3 * H, rand: lose });
ok(r.amount === braquage.MAX_FINE, 'amende plafonnée à 1 000');

// Soldes trop maigres
eco.debit(C, eco.balance(C) - 50);
ok(braquage.rob({ thiefId: C, targetId: B, now: NOW + 9 * H }).reason === 'poor', 'braqueur sous 100 : refus');
ok(braquage.rob({ thiefId: B, targetId: C, now: NOW + 9 * H }).reason === 'broke', 'victime sous 100 : refus');

// Message : public, seule la victime est notifiée.
const m = braquage.resultMessage(A, B, { success: true, amount: 100, thief: 1100, target: 900 }, () => 0);
ok(m.content === `<@${B}>` && m.allowed_mentions.users.join() === B && m.allowed_mentions.parse.length === 0, 'seule la victime est notifiée');
ok(/Braquage réussi/.test(m.embeds[0].title) && /💧CUM/.test(m.embeds[0].description), 'message de réussite avec la goutte');
ok(/Braquage raté/.test(braquage.resultMessage(A, B, { success: false, amount: 50, thief: 1, target: 2 }).embeds[0].title), 'message d\'échec');
ok(braquage.commandPayload().name === 'braquage' && braquage.commandPayload().options[0].required, 'commande /braquage');
const doc = JSON.parse(fs.readFileSync(process.env.BRAQUAGE_FILE, 'utf8'));
ok(Object.keys(doc.tries).length <= 3, 'seuls les délais encore utiles restent dans le fichier');

// Braquer la banque cûm slayer (targetId null) : 10 % de réussite, 5 % de la banque (5 000 au plus), banque à l'abri 6 h ;
// raté, l'amende (10 % du solde, 150 au moins, au plus le solde) va à la banque.
const BK1 = '666666666666666661'; const BK2 = '666666666666666662'; const BK3 = '666666666666666663';
const LATER = NOW + 10 * H;
eco.setBankForTests(80_000);
ok(braquage.BANK_SUCCESS === 0.1 && braquage.rob({ thiefId: BK1, targetId: null, now: LATER, rand: () => 0.15 }).success === false && eco.balance(BK1) === 850 && eco.bank() === 80_150, 'banque : raté au-delà de 10 %, l\'amende (150 au moins) va à la banque');
const rb = braquage.rob({ thiefId: BK2, targetId: null, now: LATER, rand: () => 0.05 });
ok(rb.ok && rb.success && rb.bank && rb.amount === 4007 && eco.balance(BK2) === 5007 && eco.bank() === 76_143 && rb.target === 76_143, 'banque braquée : 5 % de la banque');
ok(braquage.rob({ thiefId: BK1, targetId: null, now: LATER + 30 * 60_000 }).reason === 'cooldown', 'même délai d\'une heure entre deux tentatives');
const bsh = braquage.rob({ thiefId: BK3, targetId: null, now: LATER + 5 * H, rand: win });
ok(bsh.reason === 'shield' && bsh.until === LATER + 6 * H && braquage.rob({ thiefId: BK3, targetId: null, now: LATER + 6 * H, rand: lose }).ok, 'banque à l\'abri 6 heures après un braquage réussi');
eco.setBankForTests(200_000);
const big = braquage.rob({ thiefId: BK1, targetId: null, now: LATER + 20 * H, rand: win });
ok(big.success && big.amount === 5000 && eco.bank() === 195_000, 'banque braquée : 5 000 au plus');
const BK4 = '666666666666666664'; const BK5 = '666666666666666665';
eco.credit(BK4, 4000); eco.debit(BK5, 880);
ok(braquage.BANK_MIN_FINE === 150 && braquage.rob({ thiefId: BK4, targetId: null, now: LATER + 27 * H, rand: lose }).amount === 500 && braquage.rob({ thiefId: BK5, targetId: null, now: LATER + 27 * H, rand: lose }).amount === 120 && eco.balance(BK5) === 0, 'amende de la banque : 10 % au-delà de 150, au plus le solde');
eco.setBankForTests(50);
ok(braquage.rob({ thiefId: BK2, targetId: null, now: LATER + 30 * H }).reason === 'broke', 'banque presque vide : rien à voler');
const bm = braquage.bankResultMessage(BK2, rb);
ok(/Banque braquée/.test(bm.embeds[0].title) && bm.allowed_mentions.parse.length === 0 && !bm.allowed_mentions.users && !bm.content, 'message du braquage de la banque : public, sans ping');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ok braquage');
