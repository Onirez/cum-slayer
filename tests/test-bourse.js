'use strict';
// Bourse : aucune façon de gagner à coup sûr (chaque mouvement nul en moyenne), rien ne crée de ROY, limites, ordres automatiques,
// nouvelles du serveur, page du site.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bourse-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.BRAQUAGE_FILE = path.join(tmp, 'braquage.json');
const { txt, tabs } = require('./v2-view');
const eco = require('../src/economy');
eco.useLocal({ bank: 1_000_000, start: 50_000 });
const bourse = require('../src/bourse');
const braquage = require('../src/braquage');
const { createBourse, thin, POINTS } = require('../site/bourse');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222';
const NOW = Date.parse('2026-12-27T12:00:00Z');
const near = (a, b, d = 1e-9) => Math.abs(a - b) <= d;
const money = () => eco.balance(A) + eco.balance(B) + eco.bank();
// Tirages pseudo-aléatoires reproductibles.
const seeded = (s) => () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const fresh = (rand) => { fs.rmSync(path.join(tmp, 'bourse.json'), { force: true }); bourse.resetForTests(rand); };

(async () => {
  // ---------- achat et vente ----------
  fresh();
  const total = money();
  const b = bourse.buy(A, 1000, {}, NOW);
  ok(b.ok && near(b.units, 0.99) && eco.balance(A) === 49_000 && money() === total, 'achat : 1 % de frais, les ROY vont à la banque');
  const s = bourse.sell(A, 1, NOW);
  ok(s.ok && s.payout === 980 && s.gain === -20 && money() === total && bourse.position(A).units === 0, 'revente au même cours : seuls les frais sont perdus, rien créé');
  ok(bourse.position(A).realized === -20, 'gain encaissé noté');
  bourse.buy(A, 1000, {}, NOW);
  ok(bourse.sell(A, 0.5, NOW).payout === 490 && near(bourse.position(A).units, 0.495) && bourse.position(A).cost === 500, 'vente de la moitié');
  ok(bourse.sell(B, 1, NOW).reason === 'empty' && bourse.sell(A, 2, NOW).reason === 'part', 'vente refusée sans position ou part invalide');

  // ---------- limites ----------
  fresh();
  ok(bourse.buy(A, 5, {}, NOW).reason === 'amount' && bourse.buy(A, 10_001, {}, NOW).reason === 'amount' && bourse.buy(A, 10.5, {}, NOW).reason === 'amount', 'montant hors limites');
  bourse.buy(A, 10_000, {}, NOW); bourse.buy(A, 10_000, {}, NOW);
  ok(bourse.buy(A, 1000, {}, NOW).reason === 'cap', 'un membre ne détient pas plus de 20 000');
  eco.useLocal({ bank: 0, start: 50_000 }).setBank(1000);
  fresh();
  const full = bourse.buy(A, 500, {}, NOW);
  ok(full.reason === 'market' && full.max === 100, 'le marché ne dépasse pas 10 % de la banque');
  eco.useLocal({ bank: 1_000_000, start: 50_000 });
  eco.jail(B, NOW + 3_600_000);
  ok(bourse.buy(B, 100, {}, NOW).reason === 'jail', 'pas d\'achat en prison');

  // ---------- ordres automatiques ----------
  fresh();
  bourse.buy(A, 1000, { take: 10, stop: 5 }, NOW);
  bourse.move(0.05, null, NOW + 1);
  ok(bourse.position(A).units > 0, 'ordres : rien sous la cible');
  bourse.move(0.06, null, NOW + 2);
  ok(bourse.position(A).units === 0 && bourse.position(A).realized > 0, 'vente automatique à la hausse');
  bourse.buy(A, 1000, { stop: 5 }, NOW);
  bourse.move(-0.06, null, NOW + 3);
  ok(bourse.position(A).units === 0, 'stop à la baisse');
  ok(bourse.setOrders(A, 10, 0).reason === 'empty' && bourse.buy(A, 100, { take: -3 }, NOW).reason === 'order', 'ordres refusés');
  eco.useLocal({ bank: 100_000, start: 50_000 });
  fresh();
  bourse.buy(A, 10_000, {}, NOW);
  const max = eco.maxWin();
  bourse.move(2, null, NOW + 4);
  ok(bourse.position(A).units === 0 && max < 30_000, 'position trop grosse pour la banque : vendue d\'office');
  eco.useLocal({ bank: 1_000_000, start: 50_000 });

  // ---------- short ----------
  fresh();
  const before = money();
  const sh = bourse.buy(A, 1000, { short: true }, NOW);
  ok(sh.ok && sh.short && near(sh.units, 0.99) && bourse.position(A).short.value === 990 && bourse.position(A).units === 0 && money() === before, 'short : 1 % de frais, la mise va à la banque');
  bourse.move(-0.1, null, NOW + 1);
  ok(bourse.position(A).short.value === 1089 && bourse.position(A).short.latent === 78, 'short : le cours baisse, il gagne');
  const cover = bourse.sell(A, 1, NOW + 1, null, true);
  ok(cover.ok && cover.payout === 1078 && cover.gain === 78 && money() === before && bourse.position(A).short.units === 0, 'short fermé : payé par la banque, rien créé');
  ok(bourse.sell(A, 1, NOW + 1, null, true).reason === 'empty', 'short : rien à fermer');
  // Long et short de même mise : ensemble, ils valent la même chose quel que soit le cours.
  fresh();
  bourse.buy(A, 1000, {}, NOW); bourse.buy(A, 1000, { short: true }, NOW);
  bourse.move(0.37, null, NOW + 1);
  ok(Math.abs(bourse.position(A).value + bourse.position(A).short.value - 1980) <= 1, 'short : l\'exact opposé du long');
  fresh();
  bourse.buy(A, 1000, { short: true }, NOW);
  bourse.move(0.5, null, NOW + 1); bourse.move(0.19, null, NOW + 2);
  ok(bourse.position(A).short.units > 0, 'short : ouvert sous 1,8 fois l\'entrée');
  bourse.move(0.02, null, NOW + 3);
  ok(bourse.position(A).short.units === 0 && bourse.position(A).realized > -1000 && bourse.position(A).realized < -750, 'short : fermé d\'office à 1,8 fois, jamais plus que la mise');
  fresh();
  bourse.buy(A, 1000, { short: true, take: 10, stop: 5 }, NOW);
  bourse.move(-0.11, null, NOW + 1);
  ok(bourse.position(A).short.units === 0 && bourse.position(A).realized > 0, 'short : gain automatique à la baisse');
  bourse.buy(A, 1000, { short: true, stop: 5 }, NOW);
  bourse.move(0.06, null, NOW + 2);
  ok(bourse.position(A).short.units === 0, 'short : stop à la hausse');
  ok(bourse.buy(A, 100, { short: true, stop: 80 }, NOW).reason === 'order' && bourse.setOrders(A, 5, 0, true).reason === 'empty', 'short : ordres refusés');
  fresh();
  bourse.buy(A, 10_000, {}, NOW); bourse.buy(A, 10_000, { short: true }, NOW);
  ok(bourse.buy(A, 1000, { short: true }, NOW).reason === 'cap', 'long et short : 20 000 à eux deux');

  // ---------- nouvelles du marché ----------
  fresh();
  for (let i = 0; i < 2; i++) bourse.move(0.012, '🔫 Un braqueur se fait prendre', NOW + i);
  for (let i = 0; i < 4; i++) bourse.move(-0.03 - i / 100, `Nouvelle ${i}`, NOW + 10 + i);
  bourse.move(0.012, '🔫 Un braqueur se fait prendre', NOW + 20); bourse.move(0.012, '🔫 Un braqueur se fait prendre', NOW + 21);
  const newsText = () => bourse.newsMessage().embeds[0].description;
  const lines = newsText().split('\n');
  ok(lines.length === 8 && lines[0].includes('braqueur') && lines[1].includes('braqueur') && lines[2].includes('Nouvelle 3') && lines[5].includes('Nouvelle 0') && !newsText().includes('×') && !newsText().includes('<t:'), 'nouvelles : dans l\'ordre, une ligne chacune, sans regroupement');
  for (let i = 0; i < 20; i++) bourse.move(i % 2 ? 0.01 : -0.01, `Suite ${i}`, NOW + 40 + i);
  ok(newsText().split('\n').length === bourse.NEWS_SHOWN && newsText().includes('Suite 19') && !newsText().includes('Suite 11'), 'huit nouvelles au plus : les nouvelles chassent les anciennes');
  const first = bourse.newsPage(1); const lastPage = bourse.newsPage(99);
  ok(first.pages === 4 && first.total === 28 && first.rows.length === 8 && first.rows[0].text === 'Suite 19' && lastPage.page === 4 && lastPage.rows.length === 4 && bourse.newsPage('x').page === 1, 'historique des nouvelles en pages');
  const asked = await createBourse({ face: () => ({}) }).act({ id: A }, { action: 'nouvelles', page: 2 });
  ok(asked.ok && asked.extra.older.page === 2 && asked.extra.older.rows[0].text === 'Suite 11', 'site : une page plus ancienne sur demande');

  // ---------- baromètre ----------
  fresh();
  const baro = () => ({ value: bourse.topMessage().embeds[0].description });
  ok(bourse.sentiment().part === null && baro().value.includes('Baromètre') && baro().value.includes('Personne') && baro().value.split('⬛').length === 11, 'baromètre vide');
  bourse.buy(A, 3000, {}, NOW);
  ok(bourse.sentiment().part === 100 && baro().value.split('🟩').length === 11, 'que des longs');
  bourse.buy(A, 1000, { short: true }, NOW);
  ok(bourse.sentiment().part === 75 && bourse.sentiment().longs === 1 && bourse.sentiment().shorts === 1 && baro().value.includes('Long 75 %') && baro().value.includes('25 % Short')
    && baro().value.split('🟩').length === 9 && baro().value.split('🟥').length === 3, 'baromètre : 75 / 25');
  fresh();
  bourse.buy(A, 10_000, {}, NOW); bourse.buy(A, 10, { short: true }, NOW);
  ok(bourse.sentiment().part === 99 && baro().value.includes('🟥'), 'le petit côté reste visible');

  // ---------- équité ----------
  // Casse et braquage : la moyenne du mouvement, pesée par les chances du coup, vaut zéro.
  for (const [kind, p] of [['braquage', 0.4], ['casse', 0.21], ['casse', 0.7]]) {
    fresh();
    bourse.heist(kind, true, p, NOW); const win = bourse.quote(NOW).news[0].pct;
    bourse.heist(kind, false, p, NOW); const lose = bourse.quote(NOW).news[0].pct;
    ok(win < 0 && lose > 0 && near(p * win + (1 - p) * lose, 0), `${kind} à ${p} : réussi fait baisser, raté monter, nul en moyenne`);
  }
  // Temps, activité et secousses : sur beaucoup de tirages, le cours ne penche d'aucun côté.
  fresh(seeded(7));
  let sum = 0; let n = 0; let t = NOW; let last = bourse.quote(t).price;
  for (let i = 0; i < 20_000; i++) {
    t += bourse.TICK_MS; if (i % 3 === 0) bourse.pulse(5, t);
    if (i % 50 === 0) bourse.casino({ net: 6000, jackpot: i % 100 === 0 }, t);
    bourse.sweep(t);
    const p = bourse.quote(t).price; sum += p / last - 1; last = p; n += 1;
  }
  ok(Math.abs(sum / n) < 0.0002, `aucune dérive (${(sum / n * 100).toFixed(4)} % par minute en moyenne)`);
  ok(bourse.quote(t).news.length === 5 && bourse.series('30j', t).length > 100 && bourse.series('1h', t).length <= 100, 'nouvelles et historique gardés');
  // Acheter quand l'activité monte et revendre après : on perd les frais en moyenne.
  let traded = 0;
  for (let i = 0; i < 300; i++) {
    fresh(seeded(1000 + i));
    for (let k = 0; k < 50; k++) bourse.pulse(5, NOW);
    bourse.buy(A, 1000, {}, NOW);
    for (let m = 1; m <= 15; m++) bourse.sweep(NOW + m * bourse.TICK_MS);
    traded += bourse.sell(A, 1, NOW + 15 * bourse.TICK_MS).gain;
  }
  ok(traded / 300 < 0, `spammer avant d'acheter ne rapporte pas (${Math.round(traded / 300)} ROY en moyenne)`);
  ok(bourse.heat(NOW + 16 * 60_000) === 0, 'l\'activité retombe');

  // Un braquage bouge le cours, avec ses chances.
  fresh();
  await braquage.rob({ thiefId: A, targetId: B, now: NOW, rand: () => 0 });
  ok(near(bourse.quote(NOW).news[0].pct, -0.018), 'braquage réussi : -1,8 %');

  // Cours devenu minuscule : regroupé, la valeur détenue ne change pas.
  fresh();
  bourse.buy(A, 1000, {}, NOW);
  bourse.move(-0.999, null, NOW + 1);
  ok(bourse.position(A).value === 0 && near(bourse.quote(NOW).price, 100, 1e-6), 'regroupement du cours');

  // ---------- victoires et défaites au casino ----------
  const flowMove = (game, bet, net) => { fresh(() => 0.5); bourse.sweep(NOW); const before = bourse.quote(NOW).price; bourse.casino({ game, bet, net }, NOW); bourse.sweep(NOW + bourse.TICK_MS); return bourse.quote(NOW).price / before - 1; };
  eco.useLocal({ bank: 100_000, start: 50_000 });
  const idle = flowMove('poker', 1000, -1000);
  const won = flowMove('roulette', 700, 700 * 35) - idle; const lost = flowMove('roulette', 700, -700) - idle;
  ok(won < 0 && lost > 0, 'les joueurs gagnent : le cours baisse ; ils perdent : il monte');
  ok(Math.abs(won / 37 + (36 * lost) / 37) < 1e-6, 'roulette : nul en moyenne');
  ok(Math.abs(flowMove('mines', 10_000, 15_000) - idle) <= bourse.SWING_MAX + 1e-9 && Math.abs(flowMove('crash', 10_000, 990_000) - idle + bourse.SWING_MAX) < 1e-3, 'jamais plus de 1 % par minute');
  ok(bourse.SWING_MAX < 2 * bourse.FEE, 'sous les frais d\'un aller-retour : connaître un résultat d\'avance ne rapporte rien');
  eco.useLocal({ bank: 1_000_000, start: 50_000 });

  // ---------- depuis le début ----------
  fresh();
  const D = 86_400_000;
  bourse.buy(A, 1000, {}, NOW);
  bourse.move(0.5, 'hausse', NOW + D);
  bourse.move(-0.6, 'baisse', NOW + 40 * D);
  bourse.sell(A, 1, NOW + 40 * D);
  const l = bourse.lifetime(NOW + 40 * D);
  ok(l.high === 1500 && near(l.low, 600, 1e-6) && near(l.change, -0.4, 1e-9) && l.up === 0.5 && l.down === -0.6, 'records et variation depuis l\'ouverture');
  ok(l.buys === 1 && l.sells === 1 && l.bought === 1000 && l.sold === 588 && l.fees === 16 && l.traders === 1 && l.holders === 0, 'volumes, frais et traders');
  const all = bourse.series('tout', NOW + 40 * D);
  ok(all[0].balance === 1000 && all[0].t < NOW + 10 * D && bourse.series('30j', NOW + 40 * D).every((p) => p.t >= NOW + 10 * D) && all.every((p, i) => !i || p.t >= all[i - 1].t), 'courbe complète, dans l\'ordre, au-delà des 30 jours');
  bourse.resetForTests();
  ok(bourse.lifetime(NOW + 40 * D).high === 1500, 'gardé au redémarrage');
  ok(bourse.lifeMessage(NOW + 40 * D).tabs[0].components.find((c) => c.style === 1).custom_id === 'bourse:life' && createBourse({ face: () => ({}) }).state({ id: A }).market.series.tout.length >= 2, 'vue Discord et site');

  // ---------- alerte ----------
  fresh();
  const alerts = []; bourse.onAlert((m) => alerts.push(m));
  bourse.move(0.03, null, NOW); bourse.move(0.03, null, NOW + 60_000);
  ok(alerts.length === 0, 'sous 7 % en une heure : silence');
  bourse.move(0.03, null, NOW + 120_000);
  ok(alerts.length === 1 && alerts[0].embeds[0].title.includes('envole') && alerts[0].allowed_mentions.parse.length === 0 && alerts[0].components[0].components.length === 4, 'hausse forte : une alerte sans ping');
  bourse.move(0.1, null, NOW + 180_000);
  ok(alerts.length === 1, 'une alerte par heure au plus');
  bourse.move(-0.3, 'chute', NOW + 2 * 3_600_000);
  ok(alerts.length === 2 && alerts[1].embeds[0].title.includes('effondre') && alerts[1].embeds[0].description.includes('chute'), 'chute forte : alerte avec la nouvelle');
  bourse.onAlert(null);

  // ---------- messages et site ----------
  fresh();
  ok(bourse.marketMessage(NOW).components[0].components.length === 5 && bourse.walletMessage(A).components[0].components.map((c) => c.custom_id).join() === 'bourse:buy,bourse:short,bourse:refresh' && bourse.topMessage().components.length === 1
    && [bourse.marketMessage(NOW), bourse.newsMessage(), bourse.topMessage(), bourse.lifeMessage(NOW)].every((m) => m.tabs[0].components.map((c) => c.custom_id).join() === 'bourse:market,bourse:news,bourse:top,bourse:life' && [...m.tabs, ...m.components].flatMap((r) => r.components).every((c) => bourse.BUTTON_RE.test(c.custom_id))), 'messages Discord, en onglets');
  bourse.buy(A, 100, {}, NOW);
  const w = bourse.walletMessage(A, { name: 'Bob', note: 'fait' });
  ok(w.embeds[0].title.includes('Bob') && w.embeds[0].description.startsWith('fait') && w.components[0].components.every((c) => bourse.BUTTON_RE.test(c.custom_id)) && w.components[0].components.map((c) => c.custom_id).join() === `bourse:part:${A},bourse:orders:${A}`, 'portefeuille : au nom de son membre, ventes réservées à lui');
  ok(bourse.parsePart('tout') === 1 && bourse.parsePart('50 %') === 0.5 && Number.isNaN(bourse.parsePart('')) && bourse.parsePct('2,5') === 2.5 && bourse.parsePct('') === null, 'saisies');
  const room = createBourse({ face: () => ({ name: 'X' }) });
  const user = { id: A, name: 'Moi' };
  const bought = await room.act(user, { action: 'acheter', mise: '2k', take: '10', stop: '' });
  const view = room.state(user);
  ok(bought.ok && !bought.note.includes('*') && view.position.units > 0 && view.position.take && view.market.series['24h'].length >= 2 && view.top[0].name === 'Moi', 'site : achat et vue');
  ok((await room.act(user, { action: 'vendre', part: 1 })).ok && (await room.act(user, { action: 'vendre', part: 1 })).error.includes('pas de CûmCoin'), 'site : vente puis refus');
  const shorted = await room.act(user, { action: 'acheter', sens: 'short', mise: '100' });
  const both = bourse.walletMessage(A);
  ok(shorted.ok && shorted.note.includes('Short') && room.state(user).position.short.units > 0 && both.components.flatMap((r) => r.components).every((c) => bourse.BUTTON_RE.test(c.custom_id))
    && bourse.topMessage().embeds[0].fields[0].value.includes('découvert'), 'site et Discord : short affiché');
  const whole = room.state(user).position.short.units;
  ok((await room.act(user, { action: 'vendre', sens: 'short', part: 0.3 })).ok && near(room.state(user).position.short.units, whole * 0.7, 1e-12), 'site : short fermé en partie');
  ok((await room.act(user, { action: 'vendre', sens: 'short', part: 2 })).reason === 'part' && (await room.act(user, { action: 'vendre', sens: 'short', part: 1 })).ok, 'site : part hors limites refusée, short fermé');
  // Fermer les deux d'un coup : chacun sa part, rien si une saisie est fausse.
  fresh();
  ok(bourse.closeKind(A) === null, 'rien à fermer');
  bourse.buy(A, 1000, {}, NOW);
  ok(bourse.closeKind(A) === 'sell', 'fermer : long seul');
  bourse.buy(A, 1000, { short: true }, NOW);
  ok(bourse.closeKind(A) === 'close' && bourse.closeBoth(A, '50', 'abc', NOW).reason === 'part' && bourse.closeBoth(A, '', '', NOW).reason === 'part' && near(bourse.position(A).units, 0.99), 'fermer les deux : saisie fausse, rien ne bouge');
  ok(bourse.closeBoth(A, '50', '', NOW).ok && near(bourse.position(A).units, 0.495) && near(bourse.position(A).short.units, 0.99), 'case vide : on garde');
  ok(bourse.closeBoth(A, 'tout', '25', NOW).ok && bourse.position(A).units === 0 && near(bourse.position(A).short.units, 0.7425) && bourse.closeKind(A) === 'cover', 'fermer les deux d\'un coup');
  bourse.buy(A, 100, {}, NOW);
  const rows = bourse.walletMessage(A).components.map((r) => r.components.map((c) => c.label).join());
  ok(rows.join(' / ') === 'Fermer,Auto long,Auto short / Long,Short,Retour' && bourse.modal('sell').components[0].components[0].value === '100', 'portefeuille : six boutons au plus, « tout » déjà rempli');
  bourse.sell(A, 1, NOW);
  const modals = ['buy', 'short', 'sell', 'cover', 'close', 'orders', 'sorders'].map(bourse.modal);
  ok(modals.every((m) => bourse.MODAL_RE.test(m.custom_id) && m.title.length <= 45 && m.components.every((r) => r.components[0].label.length <= 45)), 'fenêtres dans les limites de Discord');
  bourse.sell(A, 1, NOW, null, true);
  ok(txt(tabs(eco, A)).includes('Bourse') === false, 'rien sous /roy solde sans position');
  bourse.buy(A, 100, {}, NOW);
  ok(txt(tabs(eco, A)).includes('Bourse'), 'position affichée sous /roy solde');

  const long = Array.from({ length: 1440 }, (_, i) => ({ t: i * 60_000, balance: i === 704 ? 2000 : i === 911 ? 10 : 1000 + (i % 7) }));
  const lean = thin(long);
  ok(lean.length <= POINTS + 4 && lean.some((p) => p.balance === 2000) && lean.some((p) => p.balance === 10) && lean[0] === long[0] && lean.at(-1) === long.at(-1)
    && lean.every((p, i) => !i || p.t > lean[i - 1].t), 'site : la courbe allégée garde les pics');

  // Les images doivent partir avec le déploiement : .dockerignore n'envoie que les dossiers d'assets listés.
  const sent = fs.readFileSync(path.join(__dirname, '..', '.dockerignore'), 'utf8').split(/\r?\n/);
  ok(['', '/*.png', '/*.svg'].every((end) => sent.includes(`!assets/bourse-emojis${end}`)), 'images du baromètre envoyées au serveur');

  console.log(fail ? `${fail} échec(s)` : 'OK');
  process.exit(fail ? 1 : 0);
})();
