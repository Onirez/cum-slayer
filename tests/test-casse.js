'use strict';
// /casse : équipe et rôles, trois étapes (vote, code ou perceuse, fuite), partage, trahison, prison, alarme, classement, et
// le calcul exact des chances : même jouée parfaitement, une équipe ne gagne pas d'argent en moyenne sur la banque.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casse-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.BRAQUAGE_FILE = path.join(tmp, 'braquage.json');
const eco = require('../src/economy');
const { tabs } = require('./v2-view');
let cash = eco.useLocal({ bank: 1_000_000 });
const braquage = require('../src/braquage');
const casse = require('../src/casse');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const [A, B, C, D, E] = ['111111111111111111', '222222222222222222', '333333333333333333', '444444444444444444', '555555555555555555'];
const H = 3_600_000;
const NOW = Date.parse('2026-12-24T12:00:00Z');
const T = (m) => JSON.stringify(m.embeds) + JSON.stringify(m.components);
// Hasard dirigé : la file d'abord, puis 0,99 (pas d'alarme, fuite ratée).
let queue = [];
const reset = (bank = 40_000, balances = 5000) => {
  for (const f of [process.env.ECONOMY_FILE, process.env.BRAQUAGE_FILE]) fs.rmSync(f, { force: true });
  queue = [];
  casse.resetForTests(() => (queue.length ? queue.shift() : 0.99));
  cash = eco.useLocal({ bank, start: balances });
};
const total = () => eco.bank() + [A, B, C, D, E].reduce((t, id) => t + eco.balance(id), 0) + Object.values(eco.load().pending).reduce((t, h) => t + h.amount, 0);
// Départ, sans imprévu (testés à part).
const go = (x, event = null) => { const res = casse.launch(x.id, A, NOW); x.event = event; return res; };
// Équipe prête au départ : coffre (0 = code, 0.9 = perceuse), rôles et mises.
function squad(kind, members, now = NOW) {
  queue.push(kind === 'code' ? 0 : 0.9);
  const [[host, role, stake], ...rest] = members;
  const g = casse.open({ channelId: 'c1', userId: host, role, stake, now }).game;
  for (const [id, r, s] of rest) casse.join(g.id, id, r, s, now);
  return g;
}

// ---- chances : résolution exacte des deux coffres, indices mis en commun ----
// Nombre maximal de secrets trouvés en t essais parmi S, coup optimal à chaque fois. H[g][s] : réponse (0 à HIT) au coup g.
function solver(n, H, HIT) {
  const bits = (m) => { let k = 0; while (m) { m &= m - 1; k++; } return k; };
  const V2 = (S) => { let best = Math.min(2, S.length); const cap = Math.min(S.length, HIT + 1); for (let g = 0; g < n && best < cap; g++) { let m = 0; for (const s of S) m |= 1 << H[g][s]; best = Math.max(best, bits(m)); } return best; };
  return (S, t) => { // t = 3, ou plus avec récursion
    const V = (X, k) => {
      if (k === 2) return V2(X);
      let best = 0;
      for (const g of [...X, ...Array(n).keys()]) {
        if (best >= X.length) break;
        const cls = Array.from({ length: HIT + 1 }, () => []); for (const s of X) cls[H[g][s]].push(s);
        const rest = cls.slice(0, HIT).filter((q) => q.length).sort((x, y) => y.length - x.length);
        const cap = (q) => (k === 3 ? Math.min(q.length, HIT + 1) : q.length);
        let v = cls[HIT].length; let up = v + rest.reduce((u, q) => u + cap(q), 0);
        for (const q of rest) { if (up <= best) break; const w = V(q, k - 1); up -= cap(q) - w; v += w; }
        if (up > best) best = v;
      }
      return best;
    };
    return V(S, t);
  };
}
const cells = [...Array(casse.GRID_W * casse.GRID_H).keys()];
const codes = []; for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let c = 0; c < 10; c++) if (a !== b && b !== c && a !== c) codes.push([a, b, c]);
const SAFE = {
  perceuse: { secrets: cells, solve: solver(cells.length, cells.map((g) => cells.map((s) => (g === s ? 2 : casse.near(g, s) ? 1 : 0))), 2) },
  code: { secrets: codes, solve: solver(codes.length, codes.map((g) => Int8Array.from(codes, (s) => { const h = casse.hintsFor(s, g); return h[0] * 9 + h[1] * 3 + h[2]; })), 26) },
};
const subsets = (k) => [...Array(16).keys()].map((m) => [0, 1, 2, 3].filter((i) => m & (1 << i))).filter((x) => x.length === k);
// Tous les indices possibles d'un secret : make est tiré assez de fois pour les voir tous.
const valuesOf = (clue, secret) => [...new Map(Array.from({ length: 200 }, () => clue.make(secret)).map((v) => [JSON.stringify(v), v])).values()];
let seed = 20261223; // tirages fixes : même résultat à chaque passage
const dice = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
casse.resetForTests(dice);
// Chances exactes sur la grille ; sur le code, estimées sur des tirages au hasard (chaque tirage est résolu exactement).
function chance(kind, k, t, samples) {
  const { secrets, solve } = SAFE[kind]; const clues = casse.CLUES[kind]; const subs = subsets(k);
  if (kind === 'code') {
    let p = 0;
    for (let i = 0; i < samples; i++) {
      const secret = secrets[Math.floor(dice() * secrets.length)]; const said = subs[i % subs.length].map((c) => [clues[c], clues[c].make(secret)]);
      const S = secrets.map((s, j) => (said.every(([c, v]) => c.fits(s, v)) ? j : -1)).filter((j) => j >= 0);
      p += solve(S, t) / S.length;
    }
    return p / samples;
  }
  let p = 0;
  for (const sub of subs) {
    let won = 0; let n = 0; const done = new Set();
    for (const secret of secrets) {
      let combos = [[]];
      for (const c of sub) combos = combos.flatMap((x) => valuesOf(clues[c], secret).map((v) => [...x, v]));
      for (const x of combos) { const key = JSON.stringify(x); if (done.has(key)) continue; done.add(key); const S = secrets.filter((s) => sub.every((c, i) => clues[c].fits(s, x[i]))); won += solve(S, t); n += S.length; }
    }
    p += won / n;
  }
  return p / subs.length;
}
const exact = Object.fromEntries(['perceuse', 'code'].map((kind) => [kind, Object.fromEntries([2, 3].map((t) => [t, Object.fromEntries([2, 3, 4].map((k) => [k, chance(kind, k, t, t === 2 ? 300 : 36)]))]))]));
console.log(`     coffres en jeu parfait, 2 et 3 essais : ${JSON.stringify(exact)}`);
const near2 = (kind, max) => [2, 3].every((t) => [2, 3, 4].every((k) => max(casse.SAFES[kind].best[t][k] - exact[kind][t][k])));
ok(near2('perceuse', (d) => d >= 0 && d < 0.002), 'perceuse : chances d\'un jeu parfait avec les indices, calculées exactement');
ok(near2('code', (d) => Math.abs(d) < 0.08), 'code : chances d\'un jeu parfait avec les indices (tirages résolus exactement)');
ok(Object.values(casse.CLUES).every((l) => l.length === 4) && ['perceuse', 'code'].every((kind) => SAFE[kind].secrets.filter((_, i) => i % 7 === 0).every((s) => casse.CLUES[kind].every((c) => { const v = c.make(s); return c.fits(s, v) && c.text(v).length > 10; }))), 'chaque indice est vrai');
const evenly = (kind) => casse.CLUES[kind].every((c) => new Set(SAFE[kind].secrets.filter((_, i) => i % (kind === 'code' ? 97 : 1) === 0).map((s) => valuesOf(c, s).length)).size === 1);
ok(evenly('perceuse') && evenly('code'), 'chaque indice a toujours le même nombre de tirages possibles (sinon les chances seraient fausses)');

// Rendement moyen maximal d'une équipe : toutes les équipes, les deux coffres, la meilleure route.
reset(1e9);
const roles = Object.keys(casse.ROLES);
let worst = 0; let least = 9; const seenMult = [];
for (const kind of ['code', 'perceuse']) {
  for (let mask = 1; mask < 16; mask++) {
    const rs = roles.filter((_, i) => mask & (1 << i));
    if (rs.length < 2) continue;
    const g = { kind, players: new Map(rs.map((r, i) => [String(i), { id: String(i), role: r, stake: 1000 }])) };
    const { mult } = casse.odds(g, 0);
    // Recalculé à part : meilleure réaction à chaque imprévu, puis meilleure route.
    const entry = 3 / (rs.includes('cerveau') ? 4 : 5); const tries = rs.includes(casse.SAFES[kind].role) ? 4 : 3; const drive = rs.includes('chauffeur') ? 0.1 : 0;
    const back = entry * Object.values(casse.EVENTS).reduce((t, e) => t + Math.max(...e.options.map((o) => {
      const n = tries + (o.tries || 0); const safe = n >= 4 ? 1 : casse.SAFES[kind].best[n][rs.length];
      return (1 - (o.risk || 0)) * safe * Math.max(...Object.values(casse.ROADS).map((r) => (r.chance + drive + (o.road || 0)) * (1 + (mult - 1) * r.keep * (o.loot || 1))));
    })), 0) / Object.keys(casse.EVENTS).length;
    ok(back <= casse.RTP[rs.length] && back > casse.RTP[rs.length] - 0.01, `${kind}, ${rs.join('+')} : ×${mult}, ${(100 * back).toFixed(1)} % des mises au mieux`);
    worst = Math.max(worst, back); least = Math.min(least, mult); seenMult.push(mult);
  }
}
console.log(`     rendement maximal ${worst.toFixed(3)}, mises ×${least} à ×${Math.max(...seenMult)}`);
ok(worst <= 0.921 && least > 2.5, 'la banque garde au moins 8 % des mises, même face à une équipe parfaite ; le gain vaut au moins ×2,5');
ok(casse.odds({ kind: 'code', players: new Map([['1', { role: 'cerveau', stake: 1 }], ['2', { role: 'hacker', stake: 1 }]]) }, 5).chance < casse.odds({ kind: 'code', players: new Map([['1', { role: 'cerveau', stake: 1 }], ['2', { role: 'hacker', stake: 1 }]]) }, 0).chance / 2, 'alarme au maximum : plus de deux fois moins de chances');

// ---- équipe ----
reset();
const before = total();
let g = squad('code', [[A, 'cerveau', 1000]]);
ok(g.state === 'lobby' && g.kind === 'code' && eco.balance(A) === 4000, 'casse ouvert : mise débitée');
ok(casse.open({ channelId: 'c2', userId: B, stake: 500, now: NOW }).reason === 'running', 'une seule équipe à la fois');
ok(casse.launch(g.id, A, NOW).reason === 'alone', 'pas de départ tout seul');
ok(casse.pickRole(g.id, B, 'cerveau', NOW).reason === 'taken' && casse.pickRole(g.id, B, 'hacker', NOW).ask, 'rôle pris refusé, rôle libre : on demande la mise');
ok(casse.join(g.id, B, 'hacker', 299, NOW).reason === 'stake' && casse.join(g.id, B, 'hacker', 5001, NOW).reason === 'stake' && eco.balance(B) === 5000, 'mise hors limites refusée');
cash.credit(E, -4800);
ok(casse.join(g.id, E, 'hacker', 300, NOW).reason === 'funds', 'solde insuffisant refusé');
casse.join(g.id, B, 'hacker', 500, NOW);
ok(casse.pickRole(g.id, B, 'chauffeur', NOW).ok && g.players.get(B).role === 'chauffeur' && eco.balance(B) === 4500, 'changer de rôle sans remiser');
const lob = casse.gameMessage(g);
ok(/Butin/.test(T(lob)) && /Chances/.test(T(lob)) && lob.components[0].components.filter((b) => b.disabled).length === 2 && lob.allowed_mentions.parse.length === 0, 'équipe affichée : butin, chances, rôles pris grisés, sans ping');
ok(casse.launch(g.id, B, NOW).reason === 'not_host' && casse.quit(g.id, C, NOW).reason === 'not_player', 'seul le chef lance');
casse.quit(g.id, B, NOW);
ok(eco.balance(B) === 5000 && g.players.size === 1, 'quitter : mise rendue');
casse.sweep(NOW + casse.LOBBY_MS);
ok(g.state === 'done' && g.result.outcome === 'cancel' && eco.balance(A) === 5000 && /annulé/.test(T(casse.gameMessage(g))) && !eco.jailedUntil(A, NOW), 'seul à la fin du délai : annulé, mise rendue, pas de prison');
g = squad('code', [[A, 'cerveau', 1000], [B, 'hacker', 500]]);
casse.quit(g.id, A, NOW);
ok(g.result.why === 'host' && eco.balance(A) === 5000 && eco.balance(B) === 5000 && Object.keys(eco.load().pending).length === 0 && total() === before - 4800, 'le chef quitte : tout le monde est remboursé');
ok(!braquage.status(A, NOW).next_try, 'casse annulé : la tentative de l\'heure n\'est pas consommée');

// ---- casse réussi, coffre à code ----
reset();
const t0 = total();
g = squad('code', [[A, 'cerveau', 1000], [B, 'hacker', 500], [C, 'chauffeur', 500]]);
queue.push(0, 0.1); // gardes : entrées 0 et 1
go(g);
ok(g.state === 'reperage' && g.pot === 2000 && g.loot === Math.floor(2000 * (g.mult - 1)) && g.spotted === 0 && casse.gameMessage(g).components[0].components[0].disabled, 'départ : le cerveau repère un garde, entrée barrée');
ok(braquage.status(A, NOW).next_try && braquage.status(C, NOW).next_try, 'départ : tentative de l\'heure consommée pour toute l\'équipe');
ok(casse.play(g.id, D, 'door', '2', NOW).reason === 'not_player' && casse.play(g.id, A, 'door', '0', NOW).reason === 'cant', 'spectateur et entrée gardée connue refusés');
casse.play(g.id, A, 'door', '2', NOW); casse.play(g.id, B, 'door', '3', NOW);
ok(g.state === 'reperage' && /Égouts · <@111/.test(T(casse.gameMessage(g))), 'votes affichés, on attend le dernier');
queue.push(0.99); // pas d'alarme (niveau 0)
queue.push(0.35, 0.05, 0.99); // code 3 0 9
queue.push(0, 0, 0, 0.99); // indices : parité (1er chiffre), absents, plus grand
casse.play(g.id, C, 'door', '2', NOW);
ok(g.state === 'coffre' && g.steps[0].ok && g.safe.secret.length === 3 && new Set(g.safe.secret).size === 3 && g.safe.max === 4 && casse.turnOf(g) === B, 'entrée libre à la majorité : coffre, 4 essais, le hacker commence');
const told = [A, B, C].map((id) => casse.clueText(g.id, id));
ok(told.every((x) => /Ton indice/.test(x)) && new Set(told).size === 3 && casse.clueText(g.id, D) === null, 'un indice secret différent chacun, rien pour un spectateur');
ok(/Mon indice/.test(T(casse.gameMessage(g))) && !told.some((x) => T(casse.gameMessage(g)).includes(x.split(' : ')[1].split('.')[0])), 'bouton « Mon indice » ; aucun indice dans le message public');
ok(g.deadline === NOW + casse.TRY_MS + casse.CLUE_MS, 'premier tour plus long, le temps de se parler');
ok(!/309|3 0 9/.test(T(casse.gameMessage(g))), 'le code n\'apparaît nulle part');
const type = (id, digits) => digits.forEach((d) => casse.play(g.id, id, 'digit', String(d), NOW));
ok(casse.play(g.id, A, 'digit', '1', NOW).reason === 'not_turn', 'pas son tour : ignoré');
type(B, [3, 1]); casse.play(g.id, B, 'del', null, NOW);
ok(g.safe.entry.join() === '3' && casse.play(g.id, B, 'digit', '3', NOW).reason === 'cant', 'effacer un chiffre ; deux fois le même refusé');
type(B, [9, 5]);
ok(g.safe.tries[0].hint.join() === '2,1,0' && casse.turnOf(g) === A && /🟩🟨⬛/.test(T(casse.gameMessage(g))), 'indices : bien placé, mal placé, absent ; au suivant');
const pad = casse.gameMessage(g).components.flatMap((r) => r.components);
ok(pad.find((b) => b.label === '3').style === 3 && pad.find((b) => b.label === '9').style === 1 && pad.find((b) => b.label === '5').style === 4, 'clavier coloré selon les indices');
casse.sweep(NOW + casse.TRY_MS);
ok(casse.clueText(g.id, A) === told[0], 'l\'indice ne change pas');
ok(g.safe.tries.length === 2 && g.safe.tries[1].value === null && casse.turnOf(g) === C && /n'a pas joué/.test(T(casse.gameMessage(g))), 'tour non joué : essai perdu, au suivant');
type(C, g.safe.secret);
ok(g.state === 'fuite' && g.steps[1].ok && /45 %/.test(T(casse.gameMessage(g))), 'code trouvé : fuite, chances avec le chauffeur');
casse.play(g.id, A, 'road', 'foncer', NOW); casse.play(g.id, B, 'road', 'lacher', NOW);
queue.push(0.2); // égalité à trois : le chauffeur tranche ; fuite réussie
casse.play(g.id, C, 'road', 'ruelles', NOW);
ok(g.state === 'partage' && g.kept === Math.floor(g.loot * 0.55) && /Petites rues/.test(g.steps[2].text), 'égalité : le chauffeur tranche ; petites rues : 55 % du butin');
casse.play(g.id, A, 'share', null, NOW); casse.play(g.id, B, 'share', null, NOW); casse.play(g.id, C, 'share', null, NOW);
const half = Math.floor(g.kept / 2); const quarter = Math.floor(g.kept / 4);
ok(g.state === 'done' && eco.balance(A) === 5000 + half && eco.balance(B) === 5000 + quarter && eco.balance(C) === 5000 + quarter && total() === t0, 'partage au prorata des mises, mises rendues, aucun argent créé');
ok(eco.bank() === 40_000 - half - 2 * quarter && braquage.alarm(NOW) === 1 && braquage.status(braquage.BANK, NOW).shielded_until === NOW + 2 * H && /prochain possible <t:/.test(casse.openText(NOW)) && /possible maintenant/.test(casse.openText(NOW + 2 * H)), 'la banque paie, à l\'abri 2 h, alarme +1 ; prochain casse annoncé');
ok(/Casse réussi/.test(T(casse.gameMessage(g))) && /et 2 complices \*\*\+/.test(JSON.stringify(eco.bankMessage(NOW).embeds)), 'annonce du casse ; noté dans les derniers braquages');
ok(casse.open({ channelId: 'c1', userId: D, stake: 500, now: NOW }).reason === 'shield' && casse.open({ channelId: 'c1', userId: A, stake: 500, now: NOW }).reason === 'cooldown', 'banque à l\'abri et délai d\'une heure');
braquage.teamEnd([], true, NOW + H);
ok(braquage.alarm(NOW + H) === 2 && braquage.alarm(NOW + 13 * H) === 1, 'deuxième casse réussi : alarme niveau 2');
ok(braquage.alarm(NOW + 25 * H) === 0 && /niveau 1\/5/.test(braquage.alarmText(1)), 'l\'alarme redescend d\'un cran en 12 h');

// ---- perceuse, casse raté ----
reset();
g = squad('perceuse', [[A, 'bras', 1000], [B, 'chauffeur', 1000]]);
queue.push(0, 0.1);
go(g);
queue.push(0.99, 0); // pas d'alarme, point faible en case 0
casse.play(g.id, A, 'door', '4', NOW); casse.play(g.id, B, 'door', '4', NOW);
ok(g.state === 'coffre' && g.safe.secret === 0 && g.safe.max === 4 && casse.gameMessage(g).components.length === 5 && casse.gameMessage(g).components.slice(0, 4).every((r) => r.components.length === 5) && /Mon indice/.test(T(casse.gameMessage(g))), 'perceuse : grille de 20 cases, 4 mèches avec le gros bras');
casse.play(g.id, A, 'drill', '6', NOW);
ok(g.safe.tries[0].hint === true && casse.play(g.id, B, 'drill', '6', NOW).reason === 'cant', 'juste à côté (diagonale) : chaud ; case déjà percée refusée');
casse.play(g.id, B, 'drill', '19', NOW); casse.play(g.id, A, 'drill', '2', NOW);
ok(g.safe.tries[1].hint === false && g.safe.tries[2].hint === false, 'plus loin : froid');
casse.play(g.id, B, 'drill', '4', NOW);
ok(g.state === 'done' && g.result.outcome === 'fail' && eco.balance(A) === 4000 && eco.balance(B) === 4000 && eco.bank() === 42_000, 'plus de mèche : mises à la banque');
ok(eco.jailedUntil(A, NOW) === NOW + 2 * H && !eco.jailedUntil(A, NOW + 2 * H) && braquage.alarm(NOW) === 0 && /Prison/.test(T(casse.gameMessage(g))), 'prison de 2 h ; pas d\'alarme en plus');
ok(casse.open({ channelId: 'c1', userId: A, stake: 500, now: NOW + H }).reason === 'jail' , 'en prison : pas de casse');
const jailedRob = braquage.rob({ thiefId: A, targetId: C, now: NOW + H });
eco.jail(A, Date.now() + H);
const jailed = ['blackjack', 'mines', 'pont'].map((m) => require(`../src/${m}`).start({ userId: A, channelId: 'c1', bet: 100 }).reason);
ok(jailed.every((r) => r === 'jail') && require('../src/crash').open({ channelId: 'c1', userId: A, bet: 100 }).reason === 'jail' && require('../src/mines').start({ userId: A, channelId: 'c1', bet: 0 }).ok, 'en prison : pas de casino, sauf avec une mise de 0');
ok(/Prison/.test(JSON.stringify(tabs(eco, A).components)) && eco.summary(A).jail, 'prison affichée dans le solde');

// Repérage et fuite ratés, aucun vote, alarme.
const quick = (setup) => { reset(); const x = squad('perceuse', [[A, 'cerveau', 1000], [B, 'bras', 1000]]); setup(x); return x; };
g = quick((x) => { queue.push(0, 0.1); go(x); casse.play(x.id, A, 'door', '1', NOW); casse.play(x.id, B, 'door', '1', NOW); });
ok(g.result.outcome === 'fail' && g.result.at === 'reperage' && /garde vous attendait/.test(T(casse.gameMessage(g))), 'entrée gardée : raté');
g = quick((x) => { queue.push(0, 0.1); go(x); casse.sweep(NOW + casse.VOTE_MS); });
ok(g.result.outcome === 'fail' && /Personne n'a choisi/.test(g.steps[0].text), 'aucun vote : raté');
g = quick((x) => { queue.push(0, 0.1); go(x); casse.play(x.id, A, 'door', '3', NOW); casse.sweep(NOW + casse.VOTE_MS); });
ok(g.state === 'coffre', 'fin du délai : les votes exprimés suffisent');
g = quick((x) => {
  fs.writeFileSync(process.env.BRAQUAGE_FILE, JSON.stringify({ alarm: { level: 5, at: NOW } }));
  queue.push(0, 0.1); go(x); queue.push(0.2);
  casse.play(x.id, A, 'door', '3', NOW); casse.play(x.id, B, 'door', '3', NOW);
});
ok(g.alarm === 5 && g.result.outcome === 'fail' && /alarme s'est déclenchée/.test(g.steps[0].text), 'alarme au niveau 5 : 25 % de tout rater à chaque étape');

// ---- imprévus ----
ok(Object.values(casse.EVENTS).every((e) => e.options.length === 2 && ['coffre', 'fuite'].includes(e.at) && casse.ROLES[e.role] && e.options.every((o) => o.ok && Boolean(o.risk) === Boolean(o.ko))), 'imprévus bien formés');
const surprise = (event, { kind = 'code', roll = [] } = {}) => {
  reset();
  const x = squad(kind, [[A, 'cerveau', 1000], [B, 'hacker', 1000]]);
  queue.push(0, 0.1); go(x, event);
  queue.push(0.99, ...roll); casse.play(x.id, A, 'door', '3', NOW); casse.play(x.id, B, 'door', '3', NOW);
  return x;
};
reset(); g = squad('code', [[A, 'cerveau', 1000], [B, 'hacker', 1000]]); queue.push(0, 0.1, 0.2); casse.launch(g.id, A, NOW);
ok(g.event === 'courant' && casse.takeLog(g).some((l) => / event=courant$/.test(l)), 'un imprévu tiré au départ, noté au journal');
g = surprise('chien');
ok(g.state === 'imprevu' && /Chien de garde/.test(T(casse.gameMessage(g))) && casse.gameMessage(g).components[0].components.length === 2 && !/Chien/.test(JSON.stringify(g.steps)), 'imprévu avant le coffre : deux réactions');
ok(casse.play(g.id, D, 'event', '0', NOW).reason === 'not_player' && casse.play(g.id, A, 'event', '2', NOW).reason === 'cant' && casse.play(g.id, A, 'digit', '1', NOW).reason === 'cant', 'spectateur et choix inconnu refusés');
casse.play(g.id, A, 'event', '0', NOW); casse.play(g.id, B, 'event', '0', NOW);
ok(g.state === 'coffre' && g.safe.max === 3 && /Imprévu\*\* · 🐕/.test(T(casse.gameMessage(g))), 'chien amadoué : un essai de moins');
g = surprise('chien'); queue.push(0.1);
casse.play(g.id, A, 'event', '1', NOW); casse.play(g.id, B, 'event', '1', NOW);
ok(g.result.outcome === 'fail' && g.result.at === 'imprevu' && /réveillé tout le quartier/.test(T(casse.gameMessage(g))) && eco.jailedUntil(A, NOW), 'passage en force raté : casse raté');
g = surprise('courant'); casse.sweep(NOW + casse.EVENT_MS);
ok(g.state === 'coffre' && g.deadline === NOW + casse.EVENT_MS + casse.TRY_MS / 2 + casse.CLUE_MS, 'aucun vote : première réaction ; à la lampe, tours de 30 s');
g = surprise('badge'); queue.push(0.5); casse.play(g.id, A, 'event', '1', NOW); casse.play(g.id, B, 'event', '0', NOW);
ok(g.state === 'coffre' && g.safe.max === 5, 'égalité : le spécialiste tranche ; badge utilisé, un essai de plus');
const crackIt = (x) => { queue.push(0.99); g.safe.secret.forEach((d) => casse.play(x.id, casse.turnOf(x), 'digit', String(d), NOW)); };
g = surprise('reserve'); cash.setBank(100_000); ok(g.state === 'coffre', 'imprévu de la fuite : rien avant le coffre'); crackIt(g);
ok(g.state === 'imprevu', 'imprévu avant la fuite');
casse.play(g.id, A, 'event', '1', NOW); casse.play(g.id, B, 'event', '1', NOW);
ok(g.state === 'fuite' && Math.abs(casse.roadChance(g, 'foncer') - 0.25) < 1e-9 && /25 %\*{0,2} · butin/.test(T(casse.gameMessage(g))), 'deuxième coffre : 10 % de chances en moins');
queue.push(0.1); casse.play(g.id, A, 'road', 'foncer', NOW); casse.play(g.id, B, 'road', 'foncer', NOW);
ok(g.kept === Math.floor(g.loot * 1.5), 'deuxième coffre : 50 % de butin en plus');
g = surprise('reserve'); cash.setBank(5000); crackIt(g); casse.play(g.id, A, 'event', '1', NOW); casse.play(g.id, B, 'event', '1', NOW);
queue.push(0.1); casse.play(g.id, A, 'road', 'foncer', NOW); casse.play(g.id, B, 'road', 'foncer', NOW);
ok(g.kept === 500, 'même avec un deuxième coffre, 10 % de la banque au plus');

// ---- trahison ----
const heist = (roll) => {
  reset();
  const x = squad('perceuse', [[A, 'cerveau', 1000], [B, 'bras', 1000], [C, 'chauffeur', 2000]]);
  queue.push(0, 0.1); go(x);
  queue.push(0.99, 0); for (const id of [A, B, C]) casse.play(x.id, id, 'door', '3', NOW);
  queue.push(0.99); casse.play(x.id, B, 'drill', '0', NOW);
  queue.push(0.1, 0.99); for (const id of [A, B, C]) casse.play(x.id, id, 'road', 'foncer', NOW);
  queue.push(roll);
  return x;
};
const pickAll = (x, choices) => choices.forEach((c, i) => casse.play(x.id, [A, B, C][i], c, null, NOW));
g = heist(0.2);
const all0 = total();
casse.play(g.id, B, 'betray', null, NOW);
let sm = T(casse.gameMessage(g));
ok(g.state === 'partage' && /<@222222222222222222>[^\\]*✅ a choisi/.test(sm) && (sm.match(/a choisi/g) || []).length === 1, 'choix secret : on voit qui a choisi, pas quoi, et rien n\'est joué avant la fin');
ok(casse.betrayChance(g, g.players.get(A)) === 0.25 && casse.betrayChance(g, g.players.get(C)) === 0.5 && /🗡️ 25 %/.test(sm) && /🗡️ 50 %/.test(sm), 'chance de trahir : sa part des mises');
casse.play(g.id, A, 'share', null, NOW); casse.play(g.id, C, 'share', null, NOW);
ok(g.result.stolen && eco.balance(B) === 5000 + g.kept && eco.balance(A) === 5000 && eco.balance(C) === 5000 && total() === all0 && !eco.jailedUntil(B, NOW), 'trahison réussie : tout le butin, les autres reprennent leur mise');
g = heist(0.26); pickAll(g, ['share', 'betray', 'share']);
ok(g.result.stolen === false && eco.balance(B) === 4000 && eco.balance(A) === 5000 + Math.floor((g.kept + 1000) / 3) && eco.balance(C) === 5000 + Math.floor(((g.kept + 1000) * 2) / 3) && eco.jailedUntil(B, NOW) === NOW + 4 * H && !eco.jailedUntil(A, NOW), 'trahison ratée : mise et part aux autres, 4 h de prison');
ok(casse.play(g.id, A, 'betray', null, NOW).reason === 'gone' && !/Mises rendues/.test(T(casse.gameMessage(g))), 'le message ne dit pas que toutes les mises sont rendues');
const board = JSON.stringify(braquage.boardMessage().embeds);
ok(board.indexOf(C) < board.indexOf(A) && /1 réussi sur 1/.test(board) && /0 réussi sur 1/.test(board), 'classement des braqueurs : au butin');
g = heist(0); pickAll(g, ['watch', 'betray', 'share']);
const share3 = (n) => ((g.kept + 1000) * n) / 3;
ok(!g.result.stolen && eco.balance(A) === 5000 + Math.floor(share3(1) * 0.9) && eco.balance(C) === 5000 + Math.floor(share3(2)) && eco.jailedUntil(B, NOW) && /quelqu'un surveillait/.test(T(casse.gameMessage(g))), 'surveillé : le traître est pris à coup sûr, surveiller coûte 10 %');
g = heist(0); pickAll(g, ['watch', 'share', 'share']);
ok(eco.balance(A) === 5000 + Math.floor((g.kept / 4) * 0.9) && eco.balance(B) === 5000 + Math.floor(g.kept / 4) && !g.result.jail && total() === all0, 'surveiller pour rien : 10 % de sa part restent à la banque');
g = heist(0); pickAll(g, ['betray', 'betray', 'share']);
ok(!g.result.stolen && eco.balance(A) === 4000 && eco.balance(B) === 4000 && eco.balance(C) === 5000 + g.kept + 2000 && eco.jailedUntil(A, NOW) && eco.jailedUntil(B, NOW) && /ont trahi en même temps/.test(T(casse.gameMessage(g))), 'deux traîtres : pris tous les deux, tout pour l\'autre');
g = heist(0); pickAll(g, ['betray', 'betray', 'betray']);
ok(eco.bank() === 44_000 && total() === all0 && braquage.alarm(NOW) === 0 && !braquage.status(braquage.BANK, NOW).shielded_until && /Tout le monde a trahi/.test(T(casse.gameMessage(g))) && g.result.jail, 'tous traîtres : la banque garde tout, pas d\'alarme');
g = heist(0); casse.play(g.id, A, 'share', null, NOW); casse.sweep(NOW + casse.SHARE_MS);
ok(g.result.outcome === 'win' && !g.result.traitors.length, 'sans choix : on partage');
// Trahir n'est jamais plus rentable que partager, quelle que soit la mise.
ok([[300, 3000], [300, 300], [5000, 300], [300, 5000, 5000, 5000]].every(([mine, ...o]) => { const pot = mine + o.reduce((t, n) => t + n, 0); return [1, 3].every((m) => { const loot = pot * m; return casse.betrayChance({ pot }, { stake: mine }) * (mine + loot) <= mine + (loot * mine) / pot; }); }), 'trahir ne rapporte jamais plus en moyenne que partager');

// ---- titres à débloquer ----
reset();
fs.writeFileSync(process.env.BRAQUAGE_FILE, JSON.stringify({ stats: { [A]: { loot: 0, wins: 9, tries: 9, betrayals: 0, heists: 4 }, [B]: { loot: 0, wins: 4, tries: 9, betrayals: 2, heists: 1 } } }));
const keep = fs.readFileSync(process.env.BRAQUAGE_FILE);
ok(eco.chooseTitle(A, 'perceur').reason === 'locked' && /`\s+4\/5` 🔒 Perceur de coffres/.test(eco.shopMessage(A, braquage.stats()[A]).embeds[0].fields[3].value), 'titre à débloquer : pas à vendre, avancée dans la boutique');
g = heist(0.2); fs.writeFileSync(process.env.BRAQUAGE_FILE, keep);
pickAll(g, ['share', 'betray', 'share']);
ok(g.result.stolen && g.result.unlocked.map((u) => `${u.id}:${u.label}`).sort().join() === `${A}:Perceur de coffres,${B}:Judas` && /débloque le titre \*\*Judas/.test(T(casse.gameMessage(g))), '5e casse réussi : Perceur de coffres ; 3e trahison : Judas');
ok(!eco.unlockTitle(A, 'perceur') && eco.chooseTitle(A, 'perceur').action === 'wear' && /Perceur de coffres/.test(JSON.stringify(tabs(eco, A))) && eco.chooseTitle(C, 'perso', 'jùdas').reason === 'taken', 'accordé une fois, portable, et réservé');

// ---- argent : plafonds et redémarrage ----
reset(4000);
g = squad('code', [[A, 'cerveau', 2000], [B, 'hacker', 2000]]);
ok(/plafond : 10 % du coffre/.test(T(casse.gameMessage(g))), 'butin plafonné affiché');
go(g);
ok(g.loot === 400, 'butin : 10 % du coffre au plus');
ok(eco.open() === 2 && eco.balance(A) === 5000 && eco.balance(B) === 5000, 'redémarrage en plein casse : mises rendues');
reset(1999);
ok(casse.open({ channelId: 'c1', userId: A, stake: 500, now: NOW }).reason === 'bank', 'banque presque vide : pas de casse');
reset();
g = squad('code', [[A, 'cerveau', 500], [B, 'hacker', 500]]);
cash.setBank(100);
go(g);
ok(g.result.outcome === 'cancel' && g.result.why === 'bank' && eco.balance(A) === 5000, 'banque vidée pendant la préparation : annulé, mises rendues');
ok(casse.takeLog(g).some((l) => l.startsWith('done outcome=cancel')) && casse.takeLog(g).length === 0, 'journal des étapes');

// ---- commande, boutons, fenêtre ----
const cmd = casse.commandPayload();
ok(cmd.name === 'casse' && cmd.dm_permission === false && cmd.options[0].min_value === 300 && cmd.options[1].choices.length === 4 && cmd.description.length <= 100 && cmd.options.every((o) => o.description.length <= 100), 'commande /casse');
reset(); g = squad('code', [[A, 'cerveau', 700]]);
ok(casse.stakeModal(g, 'hacker').components[0].components[0].value === '700' && casse.MODAL_RE.test(`cs:mod:${g.id}:hacker`) && casse.parseStake('max', 9000) === 5000, 'fenêtre de mise pré-remplie avec celle du chef');
const ids = [casse.gameMessage(g), casse.gameMessage(heist(0.1))].flatMap((m) => m.components.flatMap((r) => r.components.map((b) => b.custom_id)));
ok(ids.every((id) => casse.BUTTON_RE.test(id)) && new Set(ids).size === ids.length, 'identifiants des boutons reconnus et uniques');

jailedRob.then((res) => {
  ok(res.reason === 'jail', 'en prison : pas de braquage');
  fs.rmSync(tmp, { recursive: true, force: true });
  if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
  console.log('ok casse');
});
