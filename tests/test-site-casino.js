'use strict';
// Casino du site : mêmes moteurs que Discord, rien de caché dans ce que la page reçoit, une demande = un membre connecté depuis
// une page du site, crash payé au multiplicateur affiché sans jamais avantager un robot.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-casino-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.USERMEM_DIR = path.join(tmp, 'users');
const eco = require('../src/economy');
const jackpotRules = require('../src/jackpots');
const gross = () => eco.bank() + Math.floor(eco.load().jackpot / 100); // banque, jackpot mis de côté compris
let cash = null; // caisse en mémoire (src/economy.js, useLocal)
const mines = require('../src/mines');
const pont = require('../src/pont');
const blackjack = require('../src/blackjack');
const crash = require('../src/crash');
const { createCasino } = require('../site/casino');
const { createSite } = require('../site/server');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = { id: '100000000000000001', name: 'Alice' }; const B = { id: '100000000000000002', name: 'Bob' };
const HIDDEN = '100000000000000003'; // membre en opt-out
const BANK = 1e7;
const reset = () => { for (const t of [mines, pont, blackjack, crash]) t.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); cash = eco.useLocal({ bank: BANK }); };
reset();
const lines = [];
const person = (id) => (id === HIDDEN ? null : { name: id === A.id ? 'Alice du serveur' : null, avatar: null });
let casino = createCasino({ person, log: (l) => lines.push(l) });
const act = (user, jeu, action, extra = {}) => casino.act(user, { jeu, action, ...extra });
const text = (r) => JSON.stringify(r);

(async () => {
// ---------- mise max affichée ----------
const eco0 = require('../src/economy'); const [bj, mi, ca] = ['blackjack', 'mines', 'cascade'].map((k) => casino.state(A, k).me.most);
ok(bj === blackjack.maxStake() && eco0.maxWin() >= Math.floor(bj * 1.5) && (bj === blackjack.MAX_BET || eco0.maxWin() < Math.floor((bj + 1) * 1.5)) && mi[3] === mines.maxStake(3) && ca.moyen > 0 && casino.state(A, 'crash').me.most === null, 'mise max : celle que la banque accepte, par jeu');

// ---------- mines ----------
let r = await act(A, 'mines', 'jouer', { mise: '1k', mines: 3 });
let g = mines.of(A.id);
ok(r.ok && r.game.state === 'playing' && r.game.bet === 1000 && r.me.balance === 0 && g.channelId === 'web', 'mines : « 1k » misés, débités du même solde que Discord');
ok(!('board' in r.game) && !('hit' in r.game), 'mines : la grille n\'est pas envoyée pendant la partie');
const safe = [...Array(20).keys()].filter((n) => !g.board.has(n));
ok((await act(B, 'mines', 'case', { id: g.id, n: safe[0] })).ok === false && g.picks.length === 0, 'mines : la partie d\'un autre est refusée');
r = await act(A, 'mines', 'case', { id: g.id, n: safe[0] });
ok(r.ok && r.game.picks.length === 1 && r.game.cash === 1140 && r.game.next === mines.multiplier(3, 2) && !('board' in r.game), 'mines : case sûre, gain et case suivante');
ok(!(await act(A, 'mines', 'case', { id: g.id, n: 99 })).ok && !(await act(A, 'mines', 'case', { id: g.id, n: '1' })).ok && !(await act(A, 'mines', 'constructor', { id: g.id })).ok, 'mines : case ou action inconnue refusée');
r = await act(A, 'mines', 'jouer', { mise: '0', mines: 3 });
ok(!r.ok && r.game.id === g.id, 'mines : une seule partie à la fois');
r = await act(A, 'mines', 'encaisser', { id: g.id });
ok(r.ok && r.game.state === 'done' && r.game.result.net === 140 && r.me.balance === 1140 && r.game.board.length === 3 && r.game.result.phrase, 'mines : encaissé, grille montrée à la fin');
ok(r.me.stats.games === 1 && r.me.stats.net === 140 && gross() === BANK - 140, 'mines : bilan et banque communs');
ok((await act(A, 'mines', 'etat')).game.result.phrase === r.game.result.phrase, 'phrase de fin tirée une seule fois');
ok(casino.state(A, 'mines', { fresh: true }).game === null, 'page rouverte : une partie finie ne ressort pas');
await act(A, 'mines', 'jouer', { mise: '0', mines: 15 });
g = mines.of(A.id);
r = await act(A, 'mines', 'case', { id: g.id, n: [...g.board][0] });
ok(r.game.state === 'done' && r.game.result.outcome === 'boom' && r.game.hit === [...g.board][0] && r.me.stats.games === 1, 'mines : partie pour le fun, hors bilan');

// ---------- cascade ----------
r = await act(B, 'cascade', 'etat');
ok(r.ok && r.game === null && !r.elsewhere, 'cascade : page ouverte, rien en cours');
cash.credit(B.id, 500 - eco.balance(B.id));
r = await act(B, 'cascade', 'jouer', { mise: '100', risque: 'eleve' });
ok(r.ok && r.game.state === 'done' && r.game.path.length === 12 && r.game.slot === r.game.path.reduce((a, b) => a + b, 0) && r.game.risk === 'eleve' && r.me.balance === 400 + r.game.result.payout && r.game.result.phrase, 'cascade : réglée d\'un coup, chemin, case et solde');
ok(!(await act(B, 'cascade', 'jouer', { mise: '1', risque: 'constructor' })).ok && !(await act(B, 'cascade', 'encaisser', { id: r.game.id })).ok, 'cascade : risque ou action inconnue refusée');
cash.setBank(25_000);
ok(/pas plus de 23/.test((await act(B, 'cascade', 'jouer', { mise: '100', risque: 'eleve' })).error), 'cascade : mise que la banque ne suit pas, maximum donné');
cash.setBank(BANK); cash.credit(B.id, 1000 - eco.balance(B.id));

// ---------- refus ----------
ok(/reste 1\s140/.test((await act(A, 'mines', 'jouer', { mise: '5000', mines: 3 })).error), 'mise au-dessus du solde refusée, solde rappelé');
ok(/Mise entre/.test((await act(A, 'pont', 'jouer', { mise: 'abc' })).error) && !(await act(A, 'pont', 'jouer', { mise: '-5' })).ok && !(await act(A, 'pont', 'jouer', {})).ok && !(await act(A, 'pont', 'jouer', { mise: '20000' })).ok, 'mise illisible ou hors limites refusée');
ok((await casino.act(A, null)) === null && (await casino.act(A, { jeu: 'loto', action: 'etat' })) === null && (await casino.act(A, { jeu: 'toString', action: 'etat' })) === null && (await casino.act(A, { jeu: 'mines' })) === null, 'demande sans sens : rien');
ok(!(await act(A, 'mines', 'jouer', { mise: '10', mines: 40 })).ok, 'nombre de mines hors limites refusé');
eco.jail(A.id, Date.now() + 3_600_000);
ok(/prison/.test((await act(A, 'pont', 'jouer', { mise: '10' })).error) && (await act(A, 'pont', 'etat')).me.jail > Date.now(), 'prison : pas de mise');
reset();

// ---------- jackpots ----------
const fill = (fed, wins = []) => fs.writeFileSync(process.env.ECONOMY_FILE, JSON.stringify({ ...eco.load(), jackpot: fed, jackpotWins: wins }));
fill(99_900);
r = await act(A, 'mines', 'jouer', { mise: '100', mines: 3 });
ok(r.me.jackpots.jackpot === 999 && !text(r.game).includes('jackpot'), 'jackpots : montants à jour, rien d\'annoncé pendant la partie');
g = mines.of(A.id);
jackpotRules.setDraw(() => 0);
r = await act(A, 'mines', 'case', { id: g.id, n: [...g.board][0] });
jackpotRules.setDraw(() => Infinity);
ok(r.game.result.net === -100 && text(r.game.result.jackpots) === '[{"name":"Jackpot","amount":1000}]' && r.me.balance === 1900 && r.me.jackpots.jackpot === 0, 'jackpots : gagné avec une partie perdue, solde et compteur à jour');
cash.setBank(0);
ok(text(casino.state(A, 'mines').me.jackpots) === '{}' && text(casino.salle(A).jackpots) === '{}', 'jackpots : aucun montant quand la banque est vide');
reset();

// ---------- parties lancées sur Discord ----------
const dg = pont.start({ userId: A.id, channelId: 'c1', bet: 100 }).game;
r = await act(A, 'pont', 'etat');
ok(r.elsewhere === true && r.game === null, 'partie en cours sur Discord : signalée, pas montrée');
ok(/Discord/.test((await act(A, 'pont', 'jouer', { mise: '10' })).error) && !(await act(A, 'pont', 'pas', { id: dg.id, cote: 'L' })).ok && dg.steps.length === 0, 'partie de Discord injouable depuis le site');
reset();

// ---------- pont ----------
r = await act(A, 'pont', 'jouer', { mise: '100' });
g = pont.of(A.id);
ok(r.ok && !('solid' in r.game) && !text(r).includes('solid'), 'pont : la vitre qui tient n\'est pas envoyée');
r = await act(A, 'pont', 'pas', { id: g.id, cote: 'LR'[g.solid[0]] });
ok(r.game.steps.length === 1 && r.game.cash === 194, 'pont : première rangée à ×1,94');
ok(!(await act(A, 'pont', 'pas', { id: g.id, cote: 'X' })).ok, 'pont : côté inconnu refusé');
r = await act(A, 'pont', 'pas', { id: g.id, cote: 'RL'[g.solid[1]] });
ok(r.game.state === 'done' && r.game.result.outcome === 'fall' && r.game.fell === 1 - g.solid[1] && r.game.solid.length === 10, 'pont : chute, pont dévoilé');

// ---------- blackjack ----------
reset();
for (let i = 0; i < 50; i++) { r = await act(B, 'blackjack', 'jouer', { mise: '0' }); if (r.game.state === 'playing') break; }
g = blackjack.of(B.id);
// Une seule carte du croupier envoyée, la première (avec 4 paquets, la cachée peut avoir un double visible ailleurs).
ok(JSON.stringify(r.game.dealer.cards) === JSON.stringify([g.dealer[0]]) && r.game.dealer.hidden === 1, 'blackjack : la carte cachée du croupier n\'est pas envoyée');
r = await act(B, 'blackjack', 'rester', { id: g.id });
ok(r.ok && r.game.state === 'dealer' && r.game.dealer.hidden === 1 && !(await act(B, 'blackjack', 'tirer', { id: g.id })).ok, 'blackjack : on reste, le croupier joue');
for (let t = Date.now(); g.state === 'dealer'; t += 1000) blackjack.sweep(t + 1000);
r = await act(B, 'blackjack', 'etat');
ok(r.game.state === 'done' && r.game.dealer.hidden === 0 && r.game.dealer.total >= 17 && r.game.hands[0].outcome, 'blackjack : la page retrouve la fin de partie');

// ---------- quotidien, prêt ----------
reset();
r = await act(A, 'mines', 'etat');
ok(r.me.daily === eco.DAILY && r.me.loan === 0, 'quotidien proposé');
r = await act(A, 'mines', 'quotidien');
ok(r.ok && r.me.balance === 1500 && r.me.daily === null && /Quotidien pris/.test(r.note) && !(await act(A, 'mines', 'quotidien')).ok, 'quotidien pris une seule fois');
ok(!(await act(A, 'mines', 'pret')).ok, 'prêt refusé à qui n\'est pas à sec');
cash.credit(A.id, -1450);
ok((await act(A, 'mines', 'etat')).me.loan === 300, 'prêt proposé quand on est à sec');
r = await act(A, 'mines', 'pret');
ok(r.ok && r.me.balance === 350 && r.me.loan === 0, 'prêt de la banque');

// ---------- trop de clics ----------
let refused = 0;
for (let i = 0; i < 60; i++) if (/Doucement/.test((await act(A, 'mines', 'case', { id: 'x', n: 1 })).error)) refused++;
ok(refused > 0 && refused < 60 && (await act(A, 'mines', 'etat')).ok, 'clics en rafale freinés');

// ---------- crash ----------
reset();
casino = createCasino({ person });
const T = 1_700_000_000_000;
const flight = (point, bets = [[A.id, 100]]) => {
  crash.resetForTests();
  for (const [id, bet, auto = null] of bets) crash.open({ channelId: crash.WEB, userId: id, bet, auto, now: T, crash: point });
  const round = crash.of(bets[0][0]);
  crash.sweep(T + crash.BOARD_MS);
  return { round, fly: round.flyAt, end: round.flyAt + crash.msFor(point) };
};
let f = flight(3);
let c = crash.cashWeb(f.round.id, A.id, 2, f.fly + 7100);
ok(c.ok && c.player.cashed === 2, 'crash : payé au multiplicateur affiché, pas à celui de l\'arrivée du clic');
f = flight(3);
ok(crash.cashWeb(f.round.id, A.id, 2.9, f.fly + 7000).player.cashed === 2, 'crash : annoncer plus que le vol ne rapporte rien');
f = flight(3);
ok(crash.cashWeb(f.round.id, A.id, NaN, f.fly + 7000).player.cashed === crash.multAt(7000 - crash.WEB_SEEN_MS), 'crash : multiplicateur absent ou trop vieux, celui d\'il y a 0,4 s');
f = flight(3);
crash.sweep(f.end + 50);
ok(f.round.state === 'flying', 'crash : pas annoncé pendant que des clics sont en route');
c = crash.cashWeb(f.round.id, A.id, 2.99, f.end + 100);
ok(c.ok && c.player.cashed === 2.99, 'crash : clic parti avant le crash payé');
f = flight(3);
ok(crash.cashWeb(f.round.id, A.id, 3.02, f.end + 150).player.cashed === 3, 'crash : clic juste après, payé au point de crash');
f = flight(3);
ok(crash.cashWeb(f.round.id, A.id, 2.5, f.end + crash.WEB_LATE_MS).reason === 'crashed' && f.round.state === 'done' && f.round.players.get(A.id).cashed === null, 'crash : une fois annoncé, plus aucun clic');
f = flight(1.02);
ok(crash.cashWeb(f.round.id, A.id, 1, f.end + 10).reason === 'crashed', 'crash au décollage : aucun délai');
f = flight(3, [[A.id, 100, 1.5], [B.id, 100]]);
crash.sweep(f.fly + crash.msFor(1.5) + 1);
ok(f.round.players.get(A.id).cashed === 1.5 && crash.cashWeb(f.round.id, A.id, 1.6, f.fly + 5000).reason === 'already', 'crash : encaissement auto exact');
crash.sweep(f.end + crash.WEB_LATE_MS);
ok(f.round.state === 'done' && f.round.closed && eco.casinoOf(B.id).crash.games === 1 && f.round.players.get(B.id).cashed === null, 'crash : fin de manche, bilan noté tout de suite');
f.round.logged = true;
ok(crash.sweep(f.end + 60_000).length === 0, 'crash : manche du site finie, plus rien à redessiner sur Discord');
f = flight(3);
ok(crash.cash(f.round.id, 'x').reason === 'not_player' && crash.cashWeb(f.round.id, B.id, 2, f.fly + 7000).reason === 'gone', 'crash : il faut être à bord');
// Manche commune avec Discord : même objet, passagers des deux côtés, membres en opt-out sans nom.
crash.resetForTests();
const shared = crash.open({ channelId: 'c1', userId: HIDDEN, bet: 0 }).game;
r = await act(A, 'crash', 'jouer', { mise: '50' });
ok(r.ok && !r.elsewhere && r.game.id === shared.id && r.game.players.length === 2 && r.game.players[0].name === undefined && r.game.players[1].name === 'Alice du serveur' && crash.of(A.id) === shared, 'crash : la manche lancée sur Discord se rejoint depuis le site');
crash.resetForTests();
crash.open({ channelId: 'c1', userId: B.id, bet: 0 }); crash.open({ channelId: 'c2', userId: A.id, bet: 0 });
ok((await act(A, 'crash', 'etat')).elsewhere === true && (await act(B, 'crash', 'etat')).elsewhere === false, 'crash : dans une autre manche sur Discord, signalé');
crash.resetForTests();
// Rendu : même un robot qui annonce le maximum au bon moment ne gagne rien sur la durée.
const N = 400_000;
let worst = 0;
for (const at of [150, 300, 700, 2000, 7000]) {
  let paid = 0;
  for (let i = 0; i < N; i++) {
    const p = crash.crashPoint(() => (i + 0.5) / N);
    if (at < crash.msFor(p) + (p >= 1.05 ? crash.WEB_LATE_MS : 0)) paid += Math.min(p, crash.multAt(at));
  }
  worst = Math.max(worst, paid / N);
}
ok(worst < 0.995, `crash : rendu au plus ${(100 * worst).toFixed(1)} % quelle que soit la stratégie`);
crash.resetForTests();

// ---------- HTTP ----------
  reset();
  let member = true;
  const site = createSite({ dataDir: tmp, casino: true, env: { SITE_DEMO: '1' }, demoMembers: [A, B], viewerAccess: async () => (member ? () => true : null) });
  const off = createSite({ dataDir: tmp, env: { SITE_DEMO: '1' }, demoMembers: [A, B] });
  let active = site;
  const srv = http.createServer((q, s) => active.handle(q, s).then((h) => { if (!h) { s.writeHead(404); s.end(); } }));
  await new Promise((done) => srv.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async (id) => (await fetch(`${base}/auth/demo`, { method: 'POST', body: new URLSearchParams({ id, retour: '/casino?jeu=pont' }), redirect: 'manual' }));
  let res = await fetch(`${base}/casino?jeu=pont`, { redirect: 'manual' });
  ok(res.status === 302 && res.headers.get('location') === '/login?retour=%2Fcasino%3Fjeu%3Dpont', 'page réservée aux membres connectés, avec retour');
  res = await fetch(`${base}/?redirect=casino`, { redirect: 'manual' });
  ok(res.status === 302 && res.headers.get('location') === '/casino' && (await fetch(`${base}/casino`, { redirect: 'manual' })).headers.get('location') === '/login?retour=%2Fcasino', 'lien de Royaume Games : le casino, après la connexion');
  ok((await fetch(`${base}/?redirect=https://exemple.org`, { redirect: 'manual' })).headers.get('location') === '/login?retour=%2F%3Fredirect%3Dhttps%3A%2F%2Fexemple.org', 'autre redirection demandée : ignorée');
  res = await login(A.id);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  ok(res.headers.get('location') === '/casino?jeu=pont', 'retour au jeu après la connexion');
  const page = async (p) => (await fetch(base + p, { headers: { cookie } })).text();
  const post = (body, headers = {}) => fetch(`${base}/casino/api`, { method: 'POST', redirect: 'manual', headers: { cookie, 'Content-Type': 'application/json', Origin: base, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  let html = await page('/casino?jeu=pont');
  ok(html.includes('data-jeu="pont"') && html.includes('href="/casino" aria-current="page"') && !/<script(?![^>]*src=)/.test(html), 'page du pont, onglet du menu, aucun script en ligne');
  html = await page('/casino?jeu=boutique');
  ok(html.includes('data-jeu="boutique"') && html.includes('boutique.js') && !/<script(?![^>]*src=)/.test(html), 'page de la boutique, aucun script en ligne');
  html = await page('/casino?jeu=pont');
  cash.credit('100000000000000011', 40_000); eco.recordCasino('100000000000000011', 'crash', 100, 7950, 79.5);
  cash.credit(HIDDEN, 90_000); eco.recordCasino(HIDDEN, 'mines', 100, 90_100, 900);
  fs.mkdirSync(process.env.USERMEM_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.USERMEM_DIR, '_optout.json'), JSON.stringify({ ids: [HIDDEN] }));
  html = await page('/casino');
  ok(!html.includes('data-jeu=') && ['blackjack', 'roulette', 'mines', 'cascade', 'pont', 'crash', 'poker', 'chaos', 'casse', 'pfc', 'echecs', 'puissance4', 'bourse', 'hilo', 'baccarat', 'slots', 'dice', 'poulet'].every((g) => html.includes(`href="/casino?jeu=${g}"`)) && html.includes('href="/casino" aria-current="page"') && !/<script(?![^>]*src=)/.test(html), 'accueil : une affiche par jeu');
  const art = await Promise.all([...html.matchAll(/src="(\/static\/casino-[a-z0-9]+\.webp\?v=[0-9a-f]{10})"/g)].map((m) => fetch(base + m[1])));
  ok(art.length === 18 && art.every((r) => r.status === 200 && r.headers.get('content-type') === 'image/webp'), 'accueil : une illustration servie par jeu');
  ok(/Les plus riches/.test(html) && html.includes(`href="/membres/${HIDDEN}"`) === false && html.includes('href="/membres/100000000000000011"') && html.includes('7 850'.replace(' ', '\u202f')), 'accueil : classements, sans les membres en opt-out');
  eco.recordCasino(B.id, 'mines', 100, 400, 4);
  // Sans aucun message sur le serveur : pas de fiche, mais sa page montre son casino.
  res = await fetch(`${base}/membres/${B.id}`, { headers: { cookie } });
  const bare = await res.text();
  ok(res.status === 200 && bare.includes('id="casino"') && /<h1>(Bob|Quelqu’un)<\/h1>/.test(bare) && !bare.includes('id="activite"') && (await fetch(`${base}/membres/123456789012345678`, { headers: { cookie } })).status === 404, 'membre jamais vu dans les salons : ses stats de casino, pas de 404');
  // Jackpots : le bandeau de l'accueil, les compteurs des trois jeux concernés.
  const digits = (h, key) => [...new RegExp(`data-jackpot="${key}".*?</p>`, 's').exec(h)[0].matchAll(/<i>(\d)<\/i>/g)].map((m) => m[1]).join('');
  fill(550_000, [{ id: HIDDEN, amount: 612, game: 'pont', at: Date.now() - 3 * 3_600_000 }]);
  html = await page('/casino');
  ok(digits(html, 'jackpot') === '5500' && html.includes('quelqu’un, <b>+612</b> au pont, il y a 3 h') && !html.includes(HIDDEN) && html.split('class="cs-tag"').length === 7 && (await fetch(`${base}/static/deco-jackpot.webp`)).status === 200, 'accueil : montant du jackpot, dernier gagnant sans nommer un membre en opt-out');
  fill(0, [{ id: '100000000000000011', amount: 4200, game: 'roulette', at: Date.now() }]);
  ok(/<a href="\/membres\/100000000000000011">.*<b>\+4\u202f200<\/b> à la roulette, à l’instant/.test(await page('/casino')), 'accueil : dernier gagnant');
  const inGame = await Promise.all(['mines', 'pont', 'roulette', 'blackjack', 'crash', 'poker'].map((k) => page(`/casino?jeu=${k}`)));
  ok(inGame.map((h) => h.includes('data-jackpot="jackpot"') && h.includes('tomber le jackpot')).join() === 'true,true,false,true,false,false', 'jackpot : compteur sur les jeux concernés seulement');
  cash.setBank(0);
  ok(/class="jk" data-jackpots[^>]* hidden/.test(await page('/casino')), 'accueil : bandeau caché quand la banque est vide');
  cash.setBank(BANK);
  fill(99_900); jackpotRules.setDraw(() => 0); eco.recordCasino(A.id, 'pont', 100, 0, 0); jackpotRules.setDraw(() => Infinity);
  cash.credit(A.id, -1000);
  const seen = await (await post({ jeu: 'blackjack', action: 'salle' })).json();
  ok(seen.jackpots.jackpot === 0 && seen.mine.split('<b class="jk-word">Jackpot</b>').length === 2, 'parties récentes : « Jackpot » à la place du multiplicateur, compteurs relus par la page');
  html = await page('/casino');
  // La salle : parties récentes et compteurs, relus par la page.
  eco.recordCasino(HIDDEN, 'mines', 100, 250, 2.5);
  eco.recordCasino('100000000000000011', 'pont', 40, 0, 0);
  const room = await (await post({ jeu: 'blackjack', action: 'salle' })).json();
  ok(room.ok && room.feed.startsWith('<tr') && room.feed.includes('/membres/100000000000000011') && !room.feed.includes(HIDDEN) && !room.mine.includes('/membres/100000000000000011') && room.bank === eco.bank() && room.live.mines === 0, 'parties récentes : tout le monde sauf les membres en opt-out, et les siennes à part');
  ok(html.includes('data-purse=') && html.includes('data-finder') && !html.includes('data-rail="mini"') && (await (await fetch(`${base}/casino`, { headers: { cookie: `${cookie}; cs_rail=mini` } })).text()).includes('<body class="app" data-rail="mini">') && (await (await fetch(`${base}/casino`, { headers: { cookie: `${cookie}; cs_rail="><b>` } })).text()).includes('<body class="app">'), 'ossature : portefeuille, recherche, menu réduit retenu');
  ok((await Promise.all(['icones.svg', 'logo.svg', 'fond.svg', 'fonts/jakarta-variable.woff2', 'deco-tables.webp'].map((f) => fetch(`${base}/static/${f}`)))).every((x) => x.status === 200), 'icônes, logo, police et décors servis');
  const cache = async (f) => (await fetch(`${base}/static/${f}`)).headers.get('cache-control');
  ok(/immutable/.test(await cache('casino.js?v=1')) && /stale-while-revalidate/.test(await cache('roy.png')), 'le navigateur garde les fichiers');
  const shut = require('../site/shell').layout({ title: 'x', body: '', user: { ...A, casino: true, wallet: { balance: 0, bank: null, streak: 0, daily: null, closed: 'Pas de compte\u00a0: va sur https://exemple.fr, puis réessaie.' } } });
  ok(!/data-balance>0</.test(shut) && shut.includes('data-balance>—<') && shut.includes('<a href="https://exemple.fr">exemple.<wbr>fr</a>, puis'), 'sans compte ROY : pas de « 0 », la raison et un lien');
  html = await page('/casino?jeu=echecs');
  ok(html.includes('data-duel') && html.includes('name="niveau"') && !/<script(?![^>]*src=)/.test(html) && (await fetch(`${base}/static/duels.js`)).status === 200 && (await fetch(`${base}/static/echecs.webp`)).status === 200, 'page des échecs : réglages, script et pièces servis');
  html = await page('/casino?jeu=pfc');
  ok(html.includes('data-duel') && html.includes('name="contre" value="membre"') && !html.includes('name="niveau"') && (await fetch(`${base}/static/mains.webp`)).status === 200, 'page de pierre-feuille-ciseaux : contre un membre seulement');
  html = await page('/casino?jeu=casse');
  ok(html.includes('data-room') && html.includes('value="300"') && !/<script(?![^>]*src=)/.test(html) && (await Promise.all(['casse.js', 'casse.webp', 'coffre.webp'].map((f) => fetch(`${base}/static/${f}`)))).every((x) => x.status === 200), 'page du casse : script et dessins servis');
  for (const [jeu, files] of [['roulette', ['roulette.js', 'cuvette.webp', 'plateau.webp', 'jetons.webp']], ['poker', ['poker.js', 'jetons.webp']]]) {
    html = await page(`/casino?jeu=${jeu}`);
    ok(html.includes(`data-jeu="${jeu}" data-room`) && !/<script(?![^>]*src=)/.test(html) && (await Promise.all(files.map((f) => fetch(`${base}/static/${f}`)))).every((x) => x.status === 200), `page ${jeu} : script et dessins servis`);
  }
  html = await page('/casino?jeu=%22%3E%3Cb%3E');
  ok(html.includes('cs-posters') && !html.includes('"><b>"'), 'jeu inconnu : l\'accueil');
  ok((await page('/classement')).includes('href="/casino"'), 'Casino dans le menu des autres pages');
  res = await post({ jeu: 'pont', action: 'jouer', mise: '100' });
  let d = await res.json();
  ok(res.status === 200 && d.ok && d.game.state === 'playing' && d.me.balance === 900 && res.headers.get('cache-control') === 'no-store', 'une partie jouée par la page');
  html = await page('/casino?jeu=pont');
  ok(html.includes(d.game.id) && !html.includes('solid'), 'page rechargée : la partie en cours reprend, sans la solution');
  ok((await post({ jeu: 'pont', action: 'etat' }, { Origin: 'https://exemple.org' })).status === 403, 'demande venue d\'un autre site refusée');
  ok((await post({ jeu: 'pont', action: 'etat' }, { 'Content-Type': 'text/plain' })).status === 403, 'formulaire déguisé refusé');
  ok((await post('{')).status === 400 && (await post({ jeu: 'loto', action: 'jouer' })).status === 400, 'demande illisible refusée');
  ok((await fetch(`${base}/casino/api`, { headers: { cookie } })).status === 405, 'lecture simple refusée');
  ok((await post({ jeu: 'pont', action: 'etat' }, { cookie: '' })).status === 302, 'sans session : connexion');
  // Flux du crash : l'état à la connexion, puis chaque changement, sans le point de crash.
  const ctl = new AbortController();
  res = await fetch(`${base}/casino/flux`, { headers: { cookie }, signal: ctl.signal });
  ok(res.status === 200 && res.headers.get('content-type').startsWith('text/event-stream'), 'flux du crash ouvert');
  const reader = res.body.getReader();
  let buffer = '';
  const next = async () => {
    for (;;) {
      const m = /data: (.*)\n\n/.exec(buffer);
      if (m) { buffer = buffer.slice(m.index + m[0].length); return JSON.parse(m[1]); }
      buffer += Buffer.from((await reader.read()).value).toString('utf8');
    }
  };
  d = await next();
  ok(crash.isViewing(A.id) && d.game === null && Math.abs(d.now - Date.now()) < 5000, 'flux : personne à bord, heure du serveur');
  await post({ jeu: 'crash', action: 'jouer', mise: '50', auto: '' });
  d = await next();
  const live = crash.of(A.id);
  live.crash = 7.77; live.launchAt = Date.now();
  ok(d.game.state === 'boarding' && d.game.players[0].name === 'Alice' && d.game.players[0].bet === 50, 'flux : embarquement poussé à tous');
  crash.sweep();
  d = await next();
  ok(d.game.state === 'flying' && d.game.flyAt === live.flyAt && !JSON.stringify(d).includes('7.77') && !('result' in d.game) && !JSON.stringify(d).includes('crashAt'), 'flux : décollage, le point de crash reste secret');
  d = await (await post({ jeu: 'crash', action: 'encaisser', id: live.id, vu: 1 })).json();
  ok(d.ok && d.game.state === 'done' && d.game.result.crash === 7.77 && d.me.balance === 900, 'crash : encaissé par la page');
  ok((await next()).game.state === 'done', 'flux : fin de manche');
  ctl.abort();
  await new Promise((done) => setTimeout(done, 50));
  ok(!crash.isViewing(A.id), 'flux fermé : plus compté comme présent sur le site');
  const tabs = new AbortController();
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await fetch(`${base}/casino/flux`, { headers: { cookie }, signal: tabs.signal })).status);
  ok(codes.join() === '200,200,200,200,503', 'flux : quatre onglets par personne au plus');
  tabs.abort();
  await new Promise((done) => setTimeout(done, 50));
  // Dons depuis le portefeuille : annoncés dans le salon seulement si la page le demande.
  const said = [];
  const bank = createCasino({ person, players: () => [{ id: B.id, name: 'Bob' }, { id: A.id, name: 'Alice' }], discord: { say: async (m) => { said.push(m); } } });
  cash.credit(A.id, 1000 - eco.balance(A.id)); cash.credit(B.id, 1000 - eco.balance(B.id));
  const gift = (montant, salon, membre = B.id) => bank.act(A, { jeu: 'blackjack', action: 'don', membre, montant, salon });
  d = await bank.act(A, { jeu: 'blackjack', action: 'donnables' });
  ok(d.membres.length === 1 && d.membres[0].id === B.id, 'dons : la liste, sans soi-même');
  d = await gift('100', 'non');
  ok(d.ok && d.me.balance === 900 && eco.balance(B.id) === 1100 && said.length === 0 && /Rien n’est affiché/.test(d.note), 'don sans annonce : transféré, aucun message');
  d = await gift('200', 'oui');
  ok(d.ok && eco.balance(B.id) === 1300 && said.length === 1 && said[0].allowed_mentions.users.join() === B.id && /Annoncé/.test(d.note), 'don annoncé : un message qui ne notifie que qui reçoit');
  d = await gift('1', 'oui');
  ok(!d.ok && eco.balance(B.id) === 1300 && said.length === 1, 'don : pas deux annonces de suite');
  d = await gift('max', 'non');
  ok(d.ok && eco.balance(A.id) === 0 && eco.balance(B.id) === 2000, 'don : « max » donne tout le solde');
  ok(!(await gift('50', 'non')).ok && !(await gift('abc', 'non')).ok && !(await gift('0', 'non')).ok && !(await gift('1', 'non', A.id)).ok && !(await gift('1', 'non', HIDDEN)).ok && eco.balance(B.id) === 2000, 'don refusé : solde, montant, soi-même, hors liste');
  // Fiche d'un membre : son casino, jamais celui d'un membre en opt-out (sauf pour lui-même), sans compte ouvert au passage.
  eco.recordCasino(B.id, 'mines', 100, 400, 4);
  const rec = bank.record(A, B.id);
  ok(rec.balance === eco.balance(B.id) && rec.games.some((x) => x.k === 'mines' && x.games >= 1 && x.best >= 300) && rec.of >= 2 && rec.place >= 1, 'fiche : solde, place et jeux du membre');
  ok(bank.record(A, HIDDEN) === null && bank.record({ id: HIDDEN }, HIDDEN) !== null, 'fiche : rien sur un membre en opt-out, sauf pour lui');
  const view = require('../site/views').memberPage({ user: { id: A.id, name: 'Alice' }, p: { id: B.id, name: 'Bob', bot: false, rank: 1, of: 2, count: 3, repliesToBot: 0, clashesInHall: 0, topChannels: [] }, mem: null, record: rec });
  ok(view.includes('id="casino"') && view.includes('Mines') && view.includes('Salons favoris') && view.includes('Rang aux messages') && view.includes('href="#casino"') && !view.includes('id="messages"'), 'fiche : activité et casino à l’écran');
  member = false;
  res = await post({ jeu: 'pont', action: 'etat' });
  ok(res.status === 302 && /erreur=membership/.test(res.headers.get('location')), 'plus membre du Royaume : refusé');
  // Serveur du casino seul (ROY Community) : le casino, et rien du Royaume.
  active = createSite({ dataDir: tmp, casino: true, env: { SITE_DEMO: '1' }, demoMembers: [A, B], viewerAccess: async () => null, guestAccess: async () => () => false });
  const guest = (await login(A.id)).headers.get('set-cookie').split(';')[0];
  const as = (p) => fetch(base + p, { headers: { cookie: guest }, redirect: 'manual' });
  const lobby = await as('/casino');
  const shown = await lobby.text();
  ok(lobby.status === 200 && !/href="\/(?:membres|hall-of-fame|classement|guide|moi)?"/.test(shown), 'invité : le casino, sans aucun lien vers le Royaume');
  for (const p of ['/', '/membres', `/membres/${B.id}`, '/hall-of-fame', '/classement', '/moi', '/guide', '/admin/logs']) {
    const r = await as(p);
    ok(r.status === 302 && r.headers.get('location') === '/casino', `invité : ${p} renvoie au casino`);
  }
  // Casino ouvert à tous : un inconnu (d'aucun de nos serveurs) joue, sans un nom ni un classement de la maison, et rien de ce
  // qu'il fait n'est publié.
  const onServer = require('../src/on_server');
  const OUTSIDER = '100000000000000031';
  onServer.setHome((id) => id !== OUTSIDER);
  active = createSite({ dataDir: tmp, casino: true, env: { SITE_DEMO: '1' }, demoMembers: [A, B, { id: OUTSIDER, name: 'Zed' }], viewerAccess: async () => null, guestAccess: async () => null });
  const zed = (await login(OUTSIDER)).headers.get('set-cookie').split(';')[0];
  const foreign = await fetch(`${base}/casino`, { headers: { cookie: zed }, redirect: 'manual' });
  const outsiderHtml = await foreign.text();
  ok(foreign.status === 200 && !outsiderHtml.includes('Alice') && !outsiderHtml.includes('>Bob<'), 'inconnu : le casino, sans un nom de la maison');
  ok((await fetch(`${base}/membres`, { headers: { cookie: zed }, redirect: 'manual' })).headers.get('location') === '/casino', 'inconnu : aucune page du Royaume');
  {
    const said = [];
    const bank = createCasino({ person, players: () => [{ id: A.id, name: 'Alice' }], discord: { post: (jeu) => said.push(jeu), say: async () => { said.push('say'); } } });
    const stranger = { id: OUTSIDER, name: 'Zed', outsider: true };
    const list = await bank.act(stranger, { jeu: 'pont', action: 'donnables' });
    const gift = await bank.act(stranger, { jeu: 'pont', action: 'don', a: A.id, montant: 10, annonce: true });
    const boards = bank.lobby(stranger).boards;
    ok(list.membres.length === 0 && !gift.ok && Object.values(boards).every((b) => b.list.every((r) => r.id === OUTSIDER)) && bank.salle(stranger).feed.every((r) => r.id === OUTSIDER || !r.name), 'inconnu : personne à choisir, ni classements ni noms');
    cash.setBank(1e6); cash.credit(OUTSIDER, 5000 - eco.balance(OUTSIDER));
    const launched = await bank.act(stranger, { jeu: 'crash', action: 'jouer', mise: 100 });
    ok(launched.ok && said.length === 0 && !bank.wallet(OUTSIDER).away && bank.wallet(OUTSIDER).daily > 0, 'inconnu : sa manche n\'est pas publiée ; son premier quotidien l\'attend');
    eco.claimDaily(OUTSIDER);
    ok(bank.wallet(OUTSIDER).away && bank.wallet(OUTSIDER).daily === null, 'inconnu : après le premier, plus de quotidien');
    require('../src/crash').resetForTests();
  }
  onServer.setHome(null);
  active = site;
  member = true;
  active = off;
  const cookie2 = (await login(A.id)).headers.get('set-cookie').split(';')[0];
  res = await fetch(`${base}/casino`, { headers: { cookie: cookie2 }, redirect: 'manual' });
  ok(res.status === 404 && !(await (await fetch(`${base}/`, { headers: { cookie: cookie2 } })).text()).includes('href="/casino"'), 'site lancé hors du pont : pas de casino');
  // Boutique : mêmes prix et refus que /roy ; la pluie est publiée sur Discord et ramassée d'ici.
  const posted = [];
  const heard = [];
  const store = createCasino({ person, discord: { post: (jeu, g) => posted.push([jeu, g.amount]), say: async (m) => { heard.push(m); } } });
  const [rich, other] = [{ id: '100000000000000021', name: 'Riche' }, { id: '100000000000000022', name: 'Autre' }];
  cash.setBank(1e6); cash.credit(rich.id, 30_000 - eco.balance(rich.id)); cash.credit(other.id, 100 - eco.balance(other.id));
  const shopping = (user, action, extra) => store.act(user, { jeu: 'boutique', action, ...extra });
  let s = await shopping(rich, 'couronne');
  ok(s.ok && s.shop.crown.level === 2 && s.shop.crown.price === 11_000 && s.me.balance === 22_000, 'boutique : couronne verte achetée, rang suivant proposé');
  ok(heard.length === 1 && heard[0].embeds[0].description.includes(`<@${rich.id}>`) && heard[0].allowed_mentions.parse.length === 0, 'boutique : la couronne est annoncée sur Discord, sans ping');
  ok((await shopping(other, 'couronne')).ok === false && eco.crownsOf(other.id) === 1, 'boutique : sans les ROY, rien');
  ok(heard.length === 1, 'boutique : un achat refusé n\'est pas annoncé');
  s = await shopping(rich, 'titre', { titre: 'fauche' });
  ok(s.ok && s.shop.titles.find((t) => t.key === 'fauche').worn && s.me.balance === 21_500 && (await shopping(rich, 'titre', { titre: 'judas' })).ok === false, 'boutique : titre acheté et porté, titre à débloquer refusé');
  s = await shopping(rich, 'pluie', { montant: 5000 });
  ok(s.ok && s.game.state === 'open' && s.game.mine && s.game.pot === 4000 && posted.length === 1 && posted[0][0] === 'pluie', 'boutique : pluie lancée et publiée sur Discord');
  ok((await shopping(rich, 'ramasser', { id: s.game.id })).ok === false && (await shopping(other, 'ramasser', { id: s.game.id })).game.in, 'boutique : les autres ramassent, pas celui qui paie');
  ok((await shopping(other, 'pluie', { montant: 7 })).ok === false && (await shopping(rich, 'donner')).ok === false, 'boutique : montant ou action inconnue refusée');
  require('../src/pluie').resetForTests();

  srv.close(); srv.closeAllConnections();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `${fail} échec(s)` : 'ok casino du site');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
