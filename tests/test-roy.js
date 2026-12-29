'use strict';
// ROY : l'API est la seule caisse. Avec un faux serveur (tests/fake-roy.js) : chaque réponse de l'API, une mise prélevée avant la partie, un gain versé
// une seule fois, et rien de perdu ni de créé quand l'API coupe, répond trop tard ou que le pont redémarre. Et la sortie des $CUM (export).
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roy-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.BRAQUAGE_FILE = path.join(tmp, 'braquage.json');
delete process.env.ROY_API_KEY;
process.env.ROY_TRY_MS = '1000'; // plus court que la panne 'slow' de tests/fake-roy.js
const fake = require('./fake-roy');
const { txt } = require('./v2-view');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const [A, B, C, X] = ['1', '2', '3', '9'].map((n) => n.repeat(18)); // X : inconnu de l'API
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const read = (name) => JSON.parse(fs.readFileSync(path.join(tmp, name), 'utf8'));
const logs = [];
let eco; let mines; let roy; let braquage; let jackpots;
const gross = () => eco.bank() + Math.floor(eco.load().jackpot / 100); // banque, jackpot mis de côté compris
// Le pont redémarre : tout ce qui est en mémoire disparaît, les fichiers restent. L'ancien est vraiment mort : ses réponses en route
// n'arrivent jamais et il n'envoie plus rien (sans ça, deux ponts écrivent le même fichier, ce qui n'arrive pas en vrai).
let life = 0; const realFetch = global.fetch; const never = () => new Promise(() => {});
global.fetch = async (...args) => { const born = life; try { return await realFetch(...args); } finally { if (born !== life) await never(); } };
function boot() {
  life++;
  if (roy) Object.assign(roy, { payment: never, payout: never, transfer: never, gift: never, player: never, players: never, bank: never, join: never });
  for (const k of Object.keys(require.cache)) if (/[\\/]src[\\/]/.test(k)) delete require.cache[k];
  eco = require('../src/economy'); mines = require('../src/mines'); roy = require('../src/roy'); braquage = require('../src/braquage'); jackpots = require('../src/jackpots');
  roy.setLog((l) => logs.push(l)); jackpots.setDraw(() => Infinity); // pas de jackpot par hasard (le test du jackpot le force)
}
const files = () => fs.readdirSync(tmp).forEach((f) => fs.rmSync(path.join(tmp, f)));
const play = (id, bet) => eco.charge(id, 'mines', () => mines.start({ userId: id, channelId: 'c', bet, mines: 3 }));
const queue = () => Object.values(eco.load().queue);
// La file se vide : chaque mouvement noté finit chez l'API.
async function drain() { for (let i = 0; i < 40 && queue().length; i++) { await wait(5); await eco.flush(); } }
const win = (g) => { for (let n = 0; n < mines.CELLS; n++) if (!g.board.has(n)) { mines.reveal(g.id, g.userId, n); break; } return mines.cashOut(g.id, g.userId); };
const lose = (g) => mines.reveal(g.id, g.userId, [...g.board][0]);

(async () => {
  // ---------- fin des $CUM ----------
  const old = { players: { [A]: { balance: 900, daily: '2026-12-23', streak: 4, title: 'baron', titles: ['baron'] }, [B]: { balance: 50, daily: null, loan: 330 } }, bank: 43_143, pending: { k1: { id: A, amount: 100 }, k2: { id: C, amount: 25 } }, heists: [], recent: [] };
  fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify(old));
  boot();
  ok(eco.open() === 0 && Object.keys(eco.load().pending).length === 0, 'premier démarrage : plus de mise en $CUM en cours');
  const out = read('cum-export.json');
  ok(out.currency === 'CUM' && out.bank === 43_143 && JSON.stringify(out.players) === JSON.stringify([{ discordID: A, balance: 1000 }, { discordID: B, balance: 50 }, { discordID: C, balance: 25 }]), 'export : banque et solde de chacun, mises en cours rendues');
  const now = read('economy.json');
  ok(JSON.stringify(read('economy-cum.json')) === JSON.stringify(old) && !('bank' in now) && !('balance' in now.players[A]) && now.players[A].streak === 4 && now.players[A].title === 'baron' && now.players[B].loan === 330, 'ancien fichier gardé ; série, titres et prêts conservés, soldes et banque retirés');
  fs.rmSync(path.join(tmp, 'cum-export.json')); eco.reward(A, 10, 'x'); boot(); eco.load();
  ok(!fs.existsSync(path.join(tmp, 'cum-export.json')), 'export fait une seule fois');

  // ---------- sans clé : casino fermé, parties pour le fun ----------
  let r = await play(A, 100);
  ok(!r.ok && r.reason === 'api' && /passe aux ROY/.test(eco.moneyWhy(r)) && queue().length === 0, 'sans clé : mise refusée, rien de noté');
  r = await play(A, 0);
  ok(r.ok && eco.reward(A, 100, 'Victoire') === 0 && eco.claimDaily(A).reason === 'api' && /passe aux ROY/.test(txt(eco.balanceMessage(A))), 'sans clé : on joue à 0, pas de récompense, le solde dit pourquoi');
  const said = [eco.balanceMessage(A), eco.leaderboardMessage(), eco.bankMessage(), eco.shopMessage(A)].map((m) => (m.flags ? txt(m) : m.embeds[0].description));
  ok(said.every((t) => /passe aux ROY/.test(t) && !/\*\*0\*\*/.test(t)) && !JSON.stringify(eco.balanceMessage(A)).includes('cum:quotidien'), 'sans clé : aucun « 0 ROY » affiché, pas de bouton du quotidien');

  // ---------- réponses de l'API ----------
  files();
  const api = await fake.start({ bank: 200_000, players: { [A]: 1000, [B]: 5000, [C]: 0 } });
  process.env.ROY_API_URL = `${api.url}/`; process.env.ROY_API_KEY = 'mauvaise';
  boot();
  ok((await roy.bank()).reason === 'api' && api.calls === 1 && logs.at(-1).includes('http_401') && !logs.join().includes('mauvaise'), 'clé refusée : pas d\'insistance, clé jamais journalisée');
  process.env.ROY_API_KEY = api.key;
  const T = '00000000-0000-4000-8000-000000000001';
  r = await roy.payment(T, { id: A, amount: 100, label: 'Mise' });
  ok(r.ok && r.balance === 900 && r.bank === 200_100 && (await roy.payment(T, { id: A, amount: 100, label: 'Mise' })).duplicate && api.players.get(A) === 900, 'même numéro : appliqué une seule fois');
  ok((await roy.payment(T.replace(/1$/, '2'), { id: A, amount: 5000, label: 'Mise' })).balance === 900 && (await roy.payment(T.replace(/1$/, '3'), { id: X, amount: 1, label: 'Mise' })).reason === 'account' && (await roy.payout(T.replace(/1$/, '4'), { id: A, amount: 1e9, label: 'Gain' })).reason === 'bank' && (await roy.payout(T.replace(/1$/, '5'), { id: A, amount: 1.5, label: 'Gain' })).reason === 'refused', 'refus de l\'API : fonds, compte, banque, demande invalide');
  ok((await roy.players()).players.length === 3 && (await roy.player(X)).reason === 'account' && (await roy.transfer(T.replace(/1$/, '6'), { id: B, to: A, amount: 100, label: 'Don' })).toBalance === 1000, 'soldes et transfert');
  const view = await eco.bankView();
  ok(/En caisse/.test(view.embeds[0].description) && /Chez les joueurs\*\* · 700/.test(view.embeds[0].description) && view.points.at(-1).balance === api.bank && view.embeds[0].image.url === 'attachment://banque.png', '/roy banque : chiffres de l\'API et courbe des soldes notés');
  api.fail = ['lost'];
  ok((await roy.payment(T.replace(/1$/, '7'), { id: B, amount: 10, label: 'Mise' })).duplicate && api.players.get(B) === 4890, 'réponse perdue : redemandé avec le même numéro, payé une seule fois');
  api.fail = ['slow', 'slow'];
  ok((await roy.payout(T.replace(/1$/, '8'), { id: B, amount: 10, label: 'Gain' })).reason === 'api' && logs.some((l) => /reason=timeout/.test(l)) && !logs.some((l) => l.includes(B) || l.includes(api.key)), 'réponse trop lente : on n\'attend pas, ni membre ni clé au journal');

  // ---------- une partie ----------
  await eco.refresh();
  const total = api.total();
  ok(eco.balance(A) === 1000 && eco.balance(X) === 0 && eco.hasAccount(A) && !eco.hasAccount(X) && eco.bank() === api.bank, 'soldes et banque lus chez l\'API');
  api.moves.length = 0;
  r = await play(A, 100);
  ok(r.ok && api.players.get(A) === 900 && eco.balance(A) === 900 && api.moves[0].reason === 'Mise aux mines' && eco.bank() === api.bank - 100 && queue().length === 0, 'mise prélevée avant la partie, pas encore à la banque');
  let g = r.game; win(g);
  const due = g.result.payout;
  ok(due > 100 && eco.balance(A) === 900 + due && gross() === api.bank - due, 'gain compté tout de suite, versé juste après');
  await drain();
  ok(api.players.get(A) === 900 + due && api.moves.length === 2 && api.moves[1].reason === 'Gain aux mines' && gross() === api.bank && api.total() === total, 'gain versé une seule fois');
  r = await play(X, 100);
  ok(r.reason === 'account' && /pas encore de compte ROY/.test(eco.moneyWhy(r)) && !mines.busy(X) && queue().length === 0, 'membre sans compte ROY : refusé, avec la marche à suivre');
  r = await play(B, 9000);
  ok(r.reason === 'funds' && r.balance === 4900 && api.players.get(B) === 4900 && queue().length === 0, 'solde insuffisant : refusé, rien de noté');
  api.players.set(B, 100); // dépensés dans un autre jeu du Royaume, on ne le sait pas encore
  r = await play(B, 500);
  ok(r.reason === 'funds' && r.balance === 100 && eco.balance(B) === 100, 'ROY dépensés ailleurs : refusé, solde remis à jour');
  api.players.set(B, 4900); await eco.refresh(B);
  r = await Promise.all([play(B, 100), play(B, 100)]);
  ok(r[0].ok && r[1].reason === 'busy' && api.players.get(B) === 4800, 'deux clics en même temps : une seule partie, payée une fois');
  lose(r[0].game); await drain();
  // Une partie devenue impossible pendant le paiement : l'argent revient.
  let asked = 0;
  r = await eco.charge(B, 'mines', () => (asked++ ? { ok: false, reason: 'busy' } : { ok: false, reason: 'funds', need: 50 }));
  await drain();
  ok(r.reason === 'busy' && api.players.get(B) === 4800 && api.moves.at(-1).reason === 'Mise aux mines, rendue', 'partie devenue impossible après le paiement : mise rendue');

  // Prélèvement déjà rendu par un autre pont (deux en marche sur le même fichier) : pas rendu deux fois.
  asked = 0; api.moves.length = 0;
  r = await eco.charge(B, 'mines', () => {
    if (asked++) { const d = eco.load(); d.queue = {}; fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify(d)); }
    return { ok: false, reason: 'funds', need: 50 };
  });
  await wait(20); await drain();
  ok(!r.ok && api.moves.map((m) => m.reason).join() === 'Mise aux mines', 'prélèvement déjà rendu ailleurs : pas rendu une deuxième fois');
  api.players.set(B, 4800); api.bank -= 50; await eco.refresh();

  // ---------- pannes ----------
  for (const [name, faults, paid] of [['coupé avant', ['drop', 'drop'], 0], ['réponse perdue', ['lost', 'lost'], 1], ['erreur du serveur', [500, 503], 0]]) {
    const before = api.players.get(B); const n = api.moves.length;
    api.fail = [...faults];
    r = await play(B, 200);
    ok(r.reason === 'api' && /ne répond pas/.test(eco.moneyWhy(r)) && !mines.busy(B) && queue().length === 1 && api.moves.length === n + paid, `${name} : partie refusée, prélèvement à vérifier noté`);
    await drain();
    ok(queue().length === 0 && api.players.get(B) === before && api.total() === total, `${name} : tout est rendu dès que l'API répond`);
  }
  r = await play(A, 100); g = r.game; api.down = true; win(g); await wait(20);
  const owed = g.result.payout; const had = api.players.get(A);
  ok(queue().length === 1 && eco.balance(A) === had + owed, 'API coupée en fin de partie : gain noté, déjà dans le solde');
  await eco.flush();
  boot(); await eco.refresh();
  ok(queue().length === 1 && !eco.load().pending[g.id], 'redémarrage : le gain attend toujours');
  api.down = false; api.fail = ['lost']; await eco.refresh(); await drain();
  ok(api.players.get(A) === had + owed && api.total() === total && eco.balance(A) === api.players.get(A), 'API revenue : gain versé une seule fois, même si sa réponse se perd');
  // Redémarrage en pleine partie, et prélèvement parti juste avant de s'éteindre.
  const [a0, b0] = [api.players.get(A), api.players.get(B)];
  await play(A, 150);
  const doc = eco.load(); doc.queue[T.replace(/1$/, 'a')] = { kind: 'payment', id: B, amount: 70, label: 'Mise au crash', at: Date.now() }; fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify(doc));
  boot();
  ok(api.players.get(A) === a0 - 150 && eco.open() === 1, 'redémarrage en pleine partie');
  await wait(30); await drain();
  ok(api.players.get(A) === a0 && api.players.get(B) === b0 && api.total() === total, 'mises rendues, prélèvement resté sans réponse compris');

  // ---------- don, braquage, récompenses ----------
  await eco.refresh();
  r = await eco.give(A, B, 40);
  ok(r.ok && api.players.get(A) === a0 - 40 && api.players.get(B) === b0 + 40 && r.to === b0 + 40 && (await eco.give(A, X, 5)).reason === 'noaccount' && (await eco.give(C, A, 5)).reason === 'funds', 'don : un don chez l\'API ; refusé vers un membre sans compte ou au-delà du solde');
  ok(api.moves.at(-1).path === 'gifts', 'don : par la route des dons');
  api.down = true;
  r = await eco.give(B, A, 40);
  ok(r.ok && r.later && /partira dès/.test(eco.giveMessage(B, A, r).embeds[0].description), 'don pendant une panne : il partira plus tard');
  api.down = false; await drain();
  ok(api.players.get(A) === a0 && api.players.get(B) === b0, 'don arrivé');
  api.change(B, 40); await wait(30); await eco.refresh(B); // solde vidé ailleurs, annoncé par le flux comme avec la vraie API
  ok((await braquage.rob({ thiefId: A, targetId: B, rand: () => 0 })).reason === 'broke' && !braquage.status(A).next_try, 'braquage : soldes relus avant, tentative gardée si c\'est refusé');
  api.change(B, b0); await wait(30); await eco.refresh(B);
  r = await braquage.rob({ thiefId: A, targetId: B, rand: () => 0 });
  ok(r.success && r.amount === Math.min(braquage.MAX_STAKE, Math.floor(Math.min(a0, b0) / 10)) && api.players.get(A) === a0 + r.amount && /Braquage/.test(api.moves.at(-1).reason), `braquage : un transfert entre les deux membres ${JSON.stringify([r, a0, b0, api.players.get(A), eco.balance(A), eco.balance(B)])}`);
  const bank0 = api.bank; const c0 = api.players.get(C);
  r = eco.claimDaily(C); await drain();
  ok(r.amount === 500 && api.players.get(C) === c0 + 500 && api.bank === bank0 - 500 && api.total() === total && eco.claimDaily(X).reason === 'account', 'quotidien : payé par la banque ; pas sans compte ROY');

  // ---------- jackpot ----------
  const jack = eco.load(); jack.jackpot = 99_900; jackpots.setDraw(() => 0); fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify(jack));
  const a1 = api.players.get(A); api.moves.length = 0;
  r = await play(A, 100); api.fail = ['lost']; lose(r.game); await drain();
  ok(api.players.get(A) === a1 - 100 + 1000 && api.moves.map((m) => m.reason).join() === 'Mise aux mines,Jackpot aux mines' && api.total() === total, 'jackpot : versé une seule fois par la banque, même si la réponse se perd');

  // ---------- API lente : la partie démarre sans attendre ----------
  await drain(); mines.resetForTests(); boot(); await eco.refresh();
  api.players.set(A, 1000); api.players.set(B, 1000); await eco.refresh();
  let sum0 = api.total(); api.moves.length = 0;
  api.fail = ['late'];
  let at = Date.now(); r = await play(A, 100);
  ok(r.ok && Date.now() - at < 550 && eco.balance(A) === 900 && queue().length === 1, 'API lente : partie lancée avant sa réponse, mise déjà retirée du solde affiché');
  win(r.game); await wait(20);
  ok(api.moves.length === 1 && queue().length === 2, 'mise pas encore confirmée : le gain attend');
  const gain = r.game.result.payout; await wait(700); await drain();
  ok(api.players.get(A) === 900 + gain && api.moves.map((m) => m.reason).join() === 'Mise aux mines,Gain aux mines' && api.total() === sum0 && eco.balance(A) === 900 + gain, 'mise confirmée : le gain part, rien de créé');
  for (const end of ['en cours', 'gagnée']) {
    await eco.refresh(); api.moves.length = 0; api.players.set(B, 10); sum0 = api.total(); // dépensés ailleurs, le bot ne le sait pas encore
    api.fail = ['late'];
    r = await play(B, 100);
    ok(r.ok, `solde dépensé ailleurs : partie lancée sur le solde connu (${end})`);
    if (end === 'gagnée') win(r.game);
    await wait(700); await drain();
    ok(!mines.busy(B) && queue().length === 0 && !Object.keys(eco.load().pending).length && api.moves.length === 0 && api.total() === sum0 && eco.balance(B) === 10, `mise refusée après coup : partie annulée, aucun gain (${end})`);
    api.players.set(B, 1000); await eco.refresh();
  }
  // Doubler pendant que la mise attend : le bot attend d'abord la première, puis prélève la seconde.
  const blackjack = require('../src/blackjack');
  const card = (rank) => ({ r: rank, s: '♠' });
  api.players.set(A, 1000); await eco.refresh(); api.moves.length = 0; api.fail = ['late'];
  const deck = ['10', '9', '9', '5', '6', '7'].map(card);
  r = await eco.charge(A, 'blackjack', () => blackjack.start({ userId: A, channelId: 'c', bet: 100, deck: [...deck].reverse() }));
  ok(r.ok && r.game.state === 'playing', 'blackjack : partie lancée sans attendre');
  r = await eco.charge(A, 'blackjack', () => blackjack.double(r.game.id, A));
  ok(r.ok && api.moves.filter((m) => m.path === 'bank/payments').length === 2 && r.game.hands[0].bet === 200, 'double pendant l\'attente : les deux mises prélevées, dans l\'ordre');
  await wait(20); await drain(); blackjack.resetForTests();
  api.fail = ['late']; sum0 = api.total();
  r = await play(A, 100); boot(); eco.open(); await wait(700); await eco.refresh(); await drain();
  ok(api.total() === sum0 && queue().length === 0 && !Object.keys(eco.load().pending).length, 'redémarrage avant la confirmation : mise payée puis rendue');

  api.bank += total - api.total(); // les soldes forcés ci-dessus changeaient le total
  await eco.refresh();

  // ---------- au hasard : pannes et redémarrages, aucun ROY créé ni perdu ----------
  await drain(); files(); mines.resetForTests(); boot(); await eco.refresh();
  let seed = 11; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const start = Object.fromEntries([A, B, C].map((id) => [id, api.players.get(id)]));
  const FAULTS = ['late', 'late', 'late', 'lost', 'drop', 500];
  let games = 0; let cuts = 0;
  for (let i = 0; i < 260; i++) {
    const id = [A, B, C][Math.floor(rnd() * 3)];
    while (rnd() < 0.35) { api.fail.push(FAULTS[Math.floor(rnd() * FAULTS.length)]); cuts++; }
    const cur = mines.of(id);
    if (cur) { if (rnd() < 0.5) win(cur); else lose(cur); games++; } else await play(id, 1 + Math.floor(rnd() * 60));
    if (rnd() < 0.04) { await wait(3); boot(); eco.open(); await eco.refresh(); }
  }
  api.fail = []; boot(); eco.open(); await wait(20); await drain(); await eco.refresh();
  const net = (id) => (eco.casinoOf(id).mines || { net: 0 }).net;
  ok(api.total() === total && queue().length === 0 && [A, B, C].every((id) => api.players.get(id) === start[id] + net(id) && eco.balance(id) === api.players.get(id)), `au hasard (${games} parties, ${cuts} pannes) : chaque solde suit exactement les parties jouées`);
  ok(!fs.readFileSync(process.env.ECONOMY_FILE, 'utf8').includes(api.key) && !logs.some((l) => l.includes(api.key)), 'la clé n\'est ni dans le fichier ni au journal');

  // ---------- flux des soldes et ouverture de compte ----------
  files(); boot(); eco.open(); await wait(100);
  api.asked.length = 0;
  api.change(A, 4321); await wait(30);
  ok(eco.balance(A) === 4321 && api.asked.length === 0, 'solde changé par un autre site : reçu en direct, sans rien demander');
  await eco.fresh(A, null);
  ok(api.asked.length === 0, 'flux ouvert : pas de relecture avant d\'afficher');
  const D = '4'.repeat(18); api.members.add(D);
  await eco.fresh(D);
  ok(eco.hasAccount(D) && api.asked.join() === 'GET players/:id,POST players', 'membre qui n\'a jamais joué : son compte est ouvert');
  const E = '5'.repeat(18); api.members.add(E); api.players.set(B, 1000);
  r = await eco.charge(E, 'mines', () => mines.start({ userId: E, channelId: 'c', bet: 10, mines: 3 }));
  ok(api.players.has(E) && r.reason === 'funds', 'première mise sans compte : ouvert avant de refuser');
  for (const s of api.streams) s.destroy();
  await wait(30); api.asked.length = 0; await eco.fresh(A);
  ok(api.asked.join() === 'GET players/:id', 'flux coupé : on relit de nouveau avant d\'afficher');
  await wait(1300); api.asked.length = 0; await eco.fresh(A);
  ok(api.streams.size >= 1 && api.asked.length === 0, 'flux rouvert tout seul');

  // ---------- courbe et dons du Royaume ----------
  api.players.set(A, 500); api.players.set(B, 500); await eco.refresh();
  const h = await eco.history(A);
  ok(h.ok && h.days.length === 2 && h.days[1].balance === 500 && (await eco.history(X)).reason === 'account', 'historique du solde lu chez l\'API');
  const chart = require('../src/balance_chart');
  ok(chart.png(h.points).subarray(1, 4).toString() === 'PNG' && chart.png([h.points[0]]).length > 1000 && !chart.svg([h.points[0]]).includes('NaN'), 'courbe en image, même avec un seul point');
  eco.open(); await wait(100);
  for (const n of [900, 120, 640]) { api.change(A, n); await wait(20); }
  const all = await eco.history(A);
  ok(all.points.filter((p) => p.step).map((p) => p.balance).join().includes('900,120,640') && all.changes >= 4 && all.points[0].balance === 10 && !all.points[0].step, 'courbe : chaque changement de solde, après les jours d\'avant');
  api.change(A, 500); await wait(20); await eco.refresh();
  const log = require('../src/casino_log');
  const before = log.readGifts().length;
  await eco.give(A, B, 7); // d'ici : noté tout de suite, avec son numéro
  api.gifts.unshift({ giftID: 'ailleurs', amount: 33, createdAt: new Date().toISOString(), from: { discordID: B }, to: { discordID: C } });
  await eco.syncGifts(Date.now() + 120_000); await eco.syncGifts(Date.now() + 240_000);
  const fresh = log.readGifts().slice(before).map((g) => `${g.n}`).sort();
  ok(log.readGifts().filter((g) => g.id === 'ailleurs').length === 1 && fresh.filter((n) => n === '7').length === 1, 'dons des autres sites ajoutés une fois, ceux d\'ici pas en double');

  api.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
  console.log('ok roy');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
