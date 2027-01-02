'use strict';
// L'Arène du Royaume (src/arena.js) : rien ne change sans jeton, les commandes et les pages se partagent avec ARENA_SPLIT=on.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-arene-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.USERMEM_DIR = path.join(tmp, 'users');
delete process.env.ARENA_BOT_TOKEN;
delete process.env.ARENA_SPLIT;
process.env.SITE = 'on';
const eco = require('../src/economy');
const appEmojis = require('../src/app_emojis');
const arena = require('../src/arena');
const { createSite } = require('../site/server');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = { id: '100000000000000001', name: 'Alice' };

(async () => {
  eco.useLocal({ bank: 1e6 });
  ok(arena.commandNames().join() === 'pfc,echecs,puissance4,chaos,reflexe,qui-a-dit', 'commandes de L’Arène : duels et jeux de société');
  ok(arena.commandsFor('123456789012345678').map((c) => c.name).join() === 'pfc,echecs,puissance4,chaos' && arena.commandsFor(require('../src/config').ALLOWED_GUILDS[0]).length === 6, 'hors du Royaume : ni /reflexe ni /qui-a-dit');
  ok(!arena.split() && (await arena.createArena({ games: {}, log: () => {} }).start()) === false, 'sans jeton : L’Arène ne démarre pas');
  process.env.ARENA_SPLIT = 'on';
  ok(!arena.split(), 'ARENA_SPLIT sans jeton : le casino garde tout');
  ok(eco.siteButtons('echecs')[0].url.endsWith('/casino?jeu=echecs'), 'bouton du site : le casino tant que rien n’est séparé');

  appEmojis.set([{ name: 'p4_red', id: '111111111111111111' }, { name: 'seul_au_casino', id: '222222222222222222' }]);
  const body = { content: '<:p4_red:111111111111111111> <:seul_au_casino:222222222222222222> <@999999999999999999>', components: [{ components: [{ emoji: { id: '111111111111111111' } }] }] };
  const shown = arena.swapIds(body, new Map([['p4_red', '333333333333333333']]));
  ok(shown.content === '<:p4_red:333333333333333333> <:seul_au_casino:222222222222222222> <@999999999999999999>' && shown.components[0].components[0].emoji.id === '333333333333333333' && body.content.includes('111111111111111111'), 'emojis : ceux de L’Arène à l’envoi, le reste intact');

  const fs2 = require('fs');
  ok(['echecs', 'puissance4', 'pfc', 'chaos'].every((g) => fs2.existsSync(path.join(__dirname, '..', 'site', 'public', `arene-${g}.webp`))), 'une affiche de L’Arène par jeu');
  ok(arena.swapIds({ accent_color: 0x5865f2, color: 0xed4245 }, new Map()).accent_color === 0xff7a2f && arena.swapIds({ color: 0xed4245 }, new Map()).color === 0xed4245, 'couleurs : braise à la place du bleu, le rouge d’une défaite reste');

  const site = createSite({ dataDir: tmp, casino: true, env: { SITE_DEMO: '1' }, demoMembers: [A], viewerAccess: async () => () => true });
  const srv = http.createServer((q, s) => site.handle(q, s).then((h) => { if (!h) { s.writeHead(404); s.end(); } }));
  await new Promise((done) => srv.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const res = await fetch(`${base}/auth/demo`, { method: 'POST', body: new URLSearchParams({ id: A.id, retour: '/arene?jeu=chaos' }), redirect: 'manual' });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const get = async (p) => { const r = await fetch(base + p, { headers: { cookie }, redirect: 'manual' }); return { status: r.status, to: r.headers.get('location'), html: await r.text() }; };

  delete process.env.ARENA_SPLIT;
  ok((await get('/arene?jeu=chaos')).to === '/casino?jeu=chaos' && (await get('/casino?jeu=chaos')).status === 200, 'site réuni : /arene renvoie au casino');
  process.env.ARENA_BOT_TOKEN = 'jeton-de-test';
  process.env.ARENA_SPLIT = 'on';
  ok(arena.split() && eco.siteButtons('echecs')[0].url.endsWith('/arene?jeu=echecs') && eco.siteButtons('mines')[0].url.endsWith('/casino?jeu=mines'), 'séparé : chaque bouton mène du bon côté');
  ok((await get('/casino?jeu=chaos')).to === '/arene?jeu=chaos' && (await get('/arene?jeu=mines')).to === '/casino?jeu=mines', 'séparé : chaque jeu n’a qu’une adresse');
  const home = (await get('/arene')).html;
  const casino = (await get('/casino')).html;
  ok(home.includes('data-area="arene"') && home.includes('href="/arene?jeu=echecs"') && !home.includes('jeu=mines'), 'accueil de L’Arène : ses jeux seulement');
  ok(casino.includes('data-area="casino"') && casino.includes('href="/arene"') && !casino.includes('jeu=echecs') && casino.includes('jeu=poker'), 'casino séparé : plus de duels, le poker reste');
  ok((await get('/arene?jeu=puissance4')).html.includes('data-jeu="puissance4"'), 'la partie se joue sur la page de L’Arène');
  ok(home.includes('/static/arene-chaos.webp') && (await get('/static/arene-chaos.webp')).status === 200 && (await get('/static/arene/dos.svg')).status === 200, 'affiches et dos de L’Arène servis');
  // Une partie contre l’IA apparaît dans « Tes parties en cours ».
  const api = async (body) => (await fetch(`${base}/casino/api`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  await api({ jeu: 'puissance4', action: 'jouer', contre: 'ia', niveau: 'facile', couleur: 'w' });
  const { parties } = await api({ action: 'defis' });
  ok(home.includes('data-parties') && parties.length === 1 && parties[0].jeu === 'puissance4' && parties[0].title === 'contre l’IA', 'l’accueil montre la partie en cours');

  ok((await get('/static/arene/r5.svg')).html.includes('#e8591c'), 'cartes du Chaos aux couleurs de L’Arène');
  const chaosArena = require('child_process').execFileSync(process.execPath, ['-e', "process.stdout.write(require('./src/chaos').label('r5'))"], { cwd: path.join(__dirname, '..'), env: { ...process.env, ARENA_BOT_TOKEN: 'jeton-de-test', ARENA_SPLIT: 'on' } }).toString();
  ok(chaosArena === 'Braise 5' && require('../src/chaos').label('r5') === 'Rose 5', 'noms des couleurs : ceux de L’Arène une fois séparée');

  const royal = /href="\/(?:royaume|classement|membres|hall-of-fame|guide|moi)(?:["?\/])/;
  const pont = (await get('/casino?jeu=pont')).html;
  ok(![casino, pont, home, (await get('/arene?jeu=echecs')).html].some((h) => royal.test(h)), 'casino et Arène : ni classements textuels, ni fiches, ni pages du Royaume');
  const realm = (await get('/royaume')).html;
  ok(realm.includes('data-area="royaume"') && realm.includes('href="/classement"') && realm.includes('href="/membres"') && !realm.includes('jeu=mines'), 'Le Royaume : classements et fiches, sans les jeux');
  const hubPage = (await get('/')).html;
  ok(['/casino', '/arene', '/royaume'].every((h) => hubPage.includes(`class="hub-door" href="${h}"`)), 'accueil : trois choix');
  delete process.env.ARENA_SPLIT;
  ok((await get('/royaume')).to === '/' && (await get('/')).html.includes('data-shell') && (await get('/casino')).html.includes('href="/classement"'), 'site réuni : rien ne change');
  process.env.ARENA_SPLIT = 'on';

  ok((await get('/arene')).html.includes('class="logo" href="/arene"') && (await get('/casino')).html.includes('class="logo" href="/casino"'), 'le logo reste dans sa maison');
  // Les ROY des jeux de L'Arène partent avec sa clé, ceux du casino avec la sienne.
  const vrai = global.fetch; const cles = [];
  Object.assign(process.env, { ROY_API_KEY: 'cle-casino', ARENA_ROY_API_KEY: 'cle-arene' });
  global.fetch = async (url, o) => { cles.push(o.headers.Authorization); return { status: 200, json: async () => ({ status: 'duplicate' }) }; };
  const roy = require('../src/roy');
  for (const label of ['Mise en duel', 'Gain au Chaos', 'Partie entre membres, bonus', 'Jeu à plusieurs', 'Mise au blackjack', 'Gain au poker']) await roy.payout('t', { id: '1', amount: 1, label });
  global.fetch = vrai; process.env.ROY_API_KEY = ''; process.env.ARENA_ROY_API_KEY = '';
  ok(cles.join() === ['arene', 'arene', 'arene', 'arene', 'casino', 'casino'].map((k) => `Bearer cle-${k}`).join(), 'chaque mouvement part avec la clé de sa maison');

  srv.closeAllConnections?.();
  srv.close();
  if (fail) process.exit(1);
  process.exit(0);
})();
