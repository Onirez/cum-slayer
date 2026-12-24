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
const reset = () => { for (const t of [mines, pont, blackjack, crash]) t.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); eco.setBankForTests(BANK); };
reset();
const lines = [];
const person = (id) => (id === HIDDEN ? null : { name: id === A.id ? 'Alice du serveur' : null, avatar: null });
let casino = createCasino({ person, log: (l) => lines.push(l) });
const act = (user, jeu, action, extra = {}) => casino.act(user, { jeu, action, ...extra });
const text = (r) => JSON.stringify(r);

// ---------- mines ----------
let r = act(A, 'mines', 'jouer', { mise: '1k', mines: 3 });
let g = mines.of(A.id);
ok(r.ok && r.game.state === 'playing' && r.game.bet === 1000 && r.me.balance === 0 && g.channelId === 'web', 'mines : « 1k » misés, débités du même solde que Discord');
ok(!('board' in r.game) && !('hit' in r.game), 'mines : la grille n\'est pas envoyée pendant la partie');
const safe = [...Array(20).keys()].filter((n) => !g.board.has(n));
ok(act(B, 'mines', 'case', { id: g.id, n: safe[0] }).ok === false && g.picks.length === 0, 'mines : la partie d\'un autre est refusée');
r = act(A, 'mines', 'case', { id: g.id, n: safe[0] });
ok(r.ok && r.game.picks.length === 1 && r.game.cash === 1140 && r.game.next === mines.multiplier(3, 2) && !('board' in r.game), 'mines : case sûre, gain et case suivante');
ok(!act(A, 'mines', 'case', { id: g.id, n: 99 }).ok && !act(A, 'mines', 'case', { id: g.id, n: '1' }).ok && !act(A, 'mines', 'constructor', { id: g.id }).ok, 'mines : case ou action inconnue refusée');
r = act(A, 'mines', 'jouer', { mise: '0', mines: 3 });
ok(!r.ok && r.game.id === g.id, 'mines : une seule partie à la fois');
r = act(A, 'mines', 'encaisser', { id: g.id });
ok(r.ok && r.game.state === 'done' && r.game.result.net === 140 && r.me.balance === 1140 && r.game.board.length === 3 && r.game.result.phrase, 'mines : encaissé, grille montrée à la fin');
ok(r.me.stats.games === 1 && r.me.stats.net === 140 && eco.bank() === BANK - 140, 'mines : bilan et banque communs');
ok(act(A, 'mines', 'etat').game.result.phrase === r.game.result.phrase, 'phrase de fin tirée une seule fois');
ok(casino.state(A, 'mines', { fresh: true }).game === null, 'page rouverte : une partie finie ne ressort pas');
act(A, 'mines', 'jouer', { mise: '0', mines: 15 });
g = mines.of(A.id);
r = act(A, 'mines', 'case', { id: g.id, n: [...g.board][0] });
ok(r.game.state === 'done' && r.game.result.outcome === 'boom' && r.game.hit === [...g.board][0] && r.me.stats.games === 1, 'mines : partie pour le fun, hors bilan');

// ---------- refus ----------
ok(/reste 1\s140/.test(act(A, 'mines', 'jouer', { mise: '5000', mines: 3 }).error), 'mise au-dessus du solde refusée, solde rappelé');
ok(/Mise entre/.test(act(A, 'pont', 'jouer', { mise: 'abc' }).error) && !act(A, 'pont', 'jouer', { mise: '-5' }).ok && !act(A, 'pont', 'jouer', {}).ok && !act(A, 'pont', 'jouer', { mise: '20000' }).ok, 'mise illisible ou hors limites refusée');
ok(casino.act(A, null) === null && casino.act(A, { jeu: 'loto', action: 'etat' }) === null && casino.act(A, { jeu: 'toString', action: 'etat' }) === null && casino.act(A, { jeu: 'mines' }) === null, 'demande sans sens : rien');
ok(!act(A, 'mines', 'jouer', { mise: '10', mines: 40 }).ok, 'nombre de mines hors limites refusé');
eco.jail(A.id, Date.now() + 3_600_000);
ok(/prison/.test(act(A, 'pont', 'jouer', { mise: '10' }).error) && act(A, 'pont', 'etat').me.jail > Date.now(), 'prison : pas de mise');
reset();

// ---------- parties lancées sur Discord ----------
const dg = pont.start({ userId: A.id, channelId: 'c1', bet: 100 }).game;
r = act(A, 'pont', 'etat');
ok(r.elsewhere === true && r.game === null, 'partie en cours sur Discord : signalée, pas montrée');
ok(/Discord/.test(act(A, 'pont', 'jouer', { mise: '10' }).error) && !act(A, 'pont', 'pas', { id: dg.id, cote: 'L' }).ok && dg.steps.length === 0, 'partie de Discord injouable depuis le site');
reset();

// ---------- pont ----------
r = act(A, 'pont', 'jouer', { mise: '100' });
g = pont.of(A.id);
ok(r.ok && !('solid' in r.game) && !text(r).includes('solid'), 'pont : la vitre qui tient n\'est pas envoyée');
r = act(A, 'pont', 'pas', { id: g.id, cote: 'LR'[g.solid[0]] });
ok(r.game.steps.length === 1 && r.game.cash === 194, 'pont : première rangée à ×1,94');
ok(!act(A, 'pont', 'pas', { id: g.id, cote: 'X' }).ok, 'pont : côté inconnu refusé');
r = act(A, 'pont', 'pas', { id: g.id, cote: 'RL'[g.solid[1]] });
ok(r.game.state === 'done' && r.game.result.outcome === 'fall' && r.game.fell === 1 - g.solid[1] && r.game.solid.length === 10, 'pont : chute, pont dévoilé');

// ---------- blackjack ----------
reset();
for (let i = 0; i < 50; i++) { r = act(B, 'blackjack', 'jouer', { mise: '0' }); if (r.game.state === 'playing') break; }
g = blackjack.of(B.id);
ok(r.game.dealer.cards.length === 1 && r.game.dealer.hidden === 1 && !text(r.game).includes(JSON.stringify(g.dealer[1])), 'blackjack : la carte cachée du croupier n\'est pas envoyée');
r = act(B, 'blackjack', 'rester', { id: g.id });
ok(r.ok && r.game.state === 'dealer' && r.game.dealer.hidden === 1 && !act(B, 'blackjack', 'tirer', { id: g.id }).ok, 'blackjack : on reste, le croupier joue');
for (let t = Date.now(); g.state === 'dealer'; t += 1000) blackjack.sweep(t + 1000);
r = act(B, 'blackjack', 'etat');
ok(r.game.state === 'done' && r.game.dealer.hidden === 0 && r.game.dealer.total >= 17 && r.game.hands[0].outcome, 'blackjack : la page retrouve la fin de partie');

// ---------- quotidien, prêt ----------
reset();
r = act(A, 'mines', 'etat');
ok(r.me.daily === eco.DAILY && r.me.loan === 0, 'quotidien proposé');
r = act(A, 'mines', 'quotidien');
ok(r.ok && r.me.balance === 1500 && r.me.daily === 0 && /Quotidien pris/.test(r.note) && !act(A, 'mines', 'quotidien').ok, 'quotidien pris une seule fois');
ok(!act(A, 'mines', 'pret').ok, 'prêt refusé à qui n\'est pas à sec');
eco.debit(A.id, 1450);
ok(act(A, 'mines', 'etat').me.loan === 300, 'prêt proposé quand on est à sec');
r = act(A, 'mines', 'pret');
ok(r.ok && r.me.balance === 350 && r.me.loan === 0, 'prêt de la banque');

// ---------- trop de clics ----------
let refused = 0;
for (let i = 0; i < 60; i++) if (/Doucement/.test(act(A, 'mines', 'case', { id: 'x', n: 1 }).error)) refused++;
ok(refused > 0 && refused < 60 && act(A, 'mines', 'etat').ok, 'clics en rafale freinés');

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
r = act(A, 'crash', 'jouer', { mise: '50' });
ok(r.ok && !r.elsewhere && r.game.id === shared.id && r.game.players.length === 2 && r.game.players[0].name === undefined && r.game.players[1].name === 'Alice du serveur' && crash.of(A.id) === shared, 'crash : la manche lancée sur Discord se rejoint depuis le site');
crash.resetForTests();
crash.open({ channelId: 'c1', userId: B.id, bet: 0 }); crash.open({ channelId: 'c2', userId: A.id, bet: 0 });
ok(act(A, 'crash', 'etat').elsewhere === true && act(B, 'crash', 'etat').elsewhere === false, 'crash : dans une autre manche sur Discord, signalé');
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
(async () => {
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
  eco.credit('100000000000000011', 40_000); eco.recordCasino('100000000000000011', 'crash', 100, 7950, 79.5);
  eco.credit(HIDDEN, 90_000); eco.recordCasino(HIDDEN, 'mines', 100, 90_100, 900);
  fs.mkdirSync(process.env.USERMEM_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.USERMEM_DIR, '_optout.json'), JSON.stringify({ ids: [HIDDEN] }));
  html = await page('/casino');
  ok(!html.includes('data-jeu=') && ['blackjack', 'roulette', 'mines', 'pont', 'crash', 'poker', 'casse', 'pfc', 'echecs', 'puissance4'].every((g) => html.includes(`href="/casino?jeu=${g}"`)) && html.includes('href="/casino" aria-current="page"') && !/<script(?![^>]*src=)/.test(html), 'accueil : une affiche par jeu');
  const art = await Promise.all([...html.matchAll(/src="(\/static\/casino-[a-z0-9]+\.webp)"/g)].map((m) => fetch(base + m[1])));
  ok(art.length === 10 && art.every((r) => r.status === 200 && r.headers.get('content-type') === 'image/webp'), 'accueil : une illustration servie par jeu');
  ok(/Les plus riches/.test(html) && html.includes(`href="/membres/${HIDDEN}"`) === false && html.includes('href="/membres/100000000000000011"') && html.includes('7 850'.replace(' ', '\u202f')), 'accueil : classements, sans les membres en opt-out');
  // La salle : parties récentes et compteurs, relus par la page.
  eco.recordCasino(HIDDEN, 'mines', 100, 250, 2.5);
  eco.recordCasino('100000000000000011', 'pont', 40, 0, 0);
  const room = await (await post({ jeu: 'blackjack', action: 'salle' })).json();
  ok(room.ok && room.feed.startsWith('<tr') && room.feed.includes('/membres/100000000000000011') && !room.feed.includes(HIDDEN) && !room.mine.includes('/membres/100000000000000011') && room.bank === eco.bank() && room.live.mines === 0, 'parties récentes : tout le monde sauf les membres en opt-out, et les siennes à part');
  ok(html.includes('data-purse=') && html.includes('data-finder') && !html.includes('data-rail="mini"') && (await (await fetch(`${base}/casino`, { headers: { cookie: `${cookie}; cs_rail=mini` } })).text()).includes('<body class="app" data-rail="mini">') && (await (await fetch(`${base}/casino`, { headers: { cookie: `${cookie}; cs_rail="><b>` } })).text()).includes('<body class="app">'), 'ossature : portefeuille, recherche, menu réduit retenu');
  ok((await Promise.all(['icones.svg', 'logo.svg', 'pinceau.svg', 'fonts/marker.woff2', 'deco-tables.webp'].map((f) => fetch(`${base}/static/${f}`)))).every((x) => x.status === 200), 'icônes, logo, police et décors servis');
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
  member = false;
  res = await post({ jeu: 'pont', action: 'etat' });
  ok(res.status === 302 && /erreur=membership/.test(res.headers.get('location')), 'plus membre du Royaume : refusé');
  member = true;
  active = off;
  const cookie2 = (await login(A.id)).headers.get('set-cookie').split(';')[0];
  res = await fetch(`${base}/casino`, { headers: { cookie: cookie2 }, redirect: 'manual' });
  ok(res.status === 404 && !(await (await fetch(`${base}/`, { headers: { cookie: cookie2 } })).text()).includes('href="/casino"'), 'site lancé hors du pont : pas de casino');
  srv.close(); srv.closeAllConnections();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `${fail} échec(s)` : 'ok casino du site');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
