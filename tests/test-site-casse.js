'use strict';
const { classic } = require('./v2-view');
// Casse du site : la même équipe que /casse, rien de secret envoyé à la page. Et jeux à plusieurs lancés sur le site (casse, crash) :
// publiés dans le salon du casino, avec un message qui suit la partie.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-casse-'));
for (const n of ['ECONOMY', 'BRAQUAGE', 'REWARDS']) process.env[`${n}_FILE`] = path.join(tmp, `${n.toLowerCase()}.json`);
process.env.USERMEM_DIR = path.join(tmp, 'users');
const eco = require('../src/economy');
let cash = null; // caisse en mémoire (src/economy.js, useLocal)
const casse = require('../src/casse');
const crash = require('../src/crash');
const slash = require('../src/slash');
const { createCasino } = require('../site/casino');
const { createGames } = require('../src/slash_games');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const [A, B, C, D] = ['Alice', 'Bob', 'Chloé', 'Dan'].map((name, i) => ({ id: `10000000000000000${i + 1}`, name }));
const lines = [];
const CASINO = '777';
let sent = []; // messages du salon : { id, channelId, body, edits, deleted }
let chatter = false; // quelqu'un a écrit après le dernier message du bot
let slow = false; // Discord met un instant à répondre
const { site: discord } = createGames({ client: { user: { id: '9' } }, log: (l) => lines.push(l), slashAllowed: () => true });
// Comme postCasino (src/bridge.js) : reprend « last » s'il est encore le dernier message du salon.
const send = async (body, last) => {
  if (slow) await wait(3);
  if (last && last === sent.at(-1) && !chatter) return last.edit(body);
  chatter = false;
  const m = { id: String(sent.length + 1), channelId: CASINO, body, edits: [], deleted: false, edit: async (x) => { m.edits.push(classic(x)); return m; }, delete: async () => { m.deleted = true; } };
  sent.push(m);
  return m;
};
const casino = createCasino({ person: (id) => (id === D.id ? null : {}), log: (l) => lines.push(l), discord: { post: (jeu, g) => discord.post(jeu, g, send), sync: discord.sync } });
const act = (user, jeu, action, extra = {}) => casino.act(user, { jeu, action, ...extra });
const heist = (user, action, extra = {}) => act(user, 'casse', action, extra);
const text = (r) => JSON.stringify(r);
const last = (m) => m.edits.at(-1) || m.body;
function reset(rand = () => 0.5) {
  casse.resetForTests(rand); crash.resetForTests(); slash.resetLimitsForTests(); sent = []; chatter = false;
  for (const f of fs.readdirSync(tmp)) if (f.endsWith('.json')) fs.rmSync(path.join(tmp, f));
  cash = eco.useLocal({ bank: 50_000 });
}

(async () => {
  // ---------- équipe ----------
  reset();
  let r = await heist(A, 'etat');
  ok(r.game === null && r.no === null && r.alarm === 0 && r.record === null, 'casse : rien en cours');
  ok(/Mise entre 300/.test((await heist(A, 'jouer', { mise: '50', role: 'hacker' })).error) && /reste 1\s000/.test((await heist(A, 'jouer', { mise: '4000' })).error) && !(await heist(A, 'jouer', { mise: 'abc' })).ok, 'casse : mise trop basse, au-dessus du solde ou illisible refusée');
  r = await heist(A, 'jouer', { mise: '500', role: 'toString' });
  await wait(5);
  const id = r.game.id;
  ok(r.ok && r.game.state === 'lobby' && r.game.inside && r.game.host === A.id && r.game.team[0].role === 'cerveau' && r.me.balance === 500, 'casse : équipe ouverte sur le site, mise débitée, rôle inconnu remplacé');
  ok(sent.length === 1 && /l'équipe/.test(sent[0].body.embeds[0].title) && sent[0].body.components[0].components[1].custom_id === `cs:role:${id}:hacker` && sent[0].body.allowed_mentions.parse.length === 0 && casse.get(id).channelId === CASINO, 'casse : publié dans le salon du casino avec ses boutons, sans ping');
  ok(!(await heist(B, 'role', { id, role: 'hacker' })).ok && !(await heist(B, 'lancer', { id })).ok && /au moins 2/.test((await heist(A, 'lancer', { id })).error), 'casse : rejoindre demande une mise, seul le chef lance, à deux au moins');
  ok(/déjà pris/.test((await heist(B, 'jouer', { mise: '300', role: 'cerveau' })).error), 'casse : rôle déjà pris');
  r = await heist(B, 'jouer', { mise: '300', role: 'hacker' });
  casse.join(id, D.id, 'chauffeur', 300); // rejoint depuis Discord, membre en opt-out
  r = await heist(B, 'role', { id, role: 'bras' });
  await wait(5);
  ok(r.ok && r.game.team.map((p) => p.role).join() === 'cerveau,bras,chauffeur' && r.game.team[2].name === undefined && r.game.loot > 0 && r.game.chance > 0 && /Gros bras/.test(last(sent[0]).embeds[0].description), 'casse : rejoint des deux côtés, rôle changé, message à jour');
  ok((await heist(C, 'etat')).game.inside === false && (await heist(C, 'quitter', { id })).ok === false, 'casse : les autres regardent, sans rien pouvoir faire');

  // ---------- repérage, coffre, fuite, partage ----------
  r = await heist(A, 'lancer', { id });
  const g = casse.get(id);
  const hidden = g.guards.find((d) => d !== g.spotted);
  ok(r.game.state === 'reperage' && r.game.spotted === g.spotted && !text(r.game).includes('guards') && r.game.options.length === 5, 'repérage : seul le garde repéré est montré');
  ok(!(await heist(A, 'porte', { id, n: g.spotted })).ok && !(await heist(A, 'porte', { id, n: '1' })).ok && !(await heist(C, 'porte', { id, n: 0 })).ok && !(await heist(A, 'choix', { id, choix: 'betray' })).ok && !(await heist(A, 'constructor', { id })).ok, 'repérage : porte gardée, valeur ou action inconnue, spectateur refusés');
  const free = [0, 1, 2, 3, 4].find((n) => n !== g.spotted && n !== hidden);
  await heist(A, 'porte', { id, n: free }); casse.play(id, B.id, 'door', free);
  r = await heist(A, 'etat');
  ok(r.game.options[free].join() === `${A.id},${B.id}`, 'repérage : votes des deux côtés');
  casse.play(id, D.id, 'door', free);
  r = await heist(A, 'etat');
  const mine = g.safe.clues.get(A.id);
  ok(r.game.state === 'coffre' && r.game.kind === 'perceuse' && !text(r.game).includes('secret') && r.game.clue === mine.replace(/'/g, '’') && ![B.id, D.id].some((x) => text(r.game).includes(g.safe.clues.get(x).replace(/'/g, '’'))) && (await heist(C, 'etat')).game.clue === null, 'coffre : son indice seulement, jamais le point faible');
  const who = (x) => [A, B, D].find((u) => u.id === x);
  const wrong = casse.turnOf(g) === A.id ? B : A;
  ok(/pas ton tour/.test((await heist(wrong, 'percer', { id, n: 0 })).error) && !(await heist(who(casse.turnOf(g)), 'percer', { id, n: 99 })).ok && !(await heist(who(casse.turnOf(g)), 'chiffre', { id, n: 1 })).ok, 'coffre : chacun son tour, dans la grille');
  const miss = g.safe.secret === 0 ? 19 : 0;
  await heist(who(casse.turnOf(g)), 'percer', { id, n: miss });
  ok((await heist(A, 'etat')).game.tries[0].value === miss, 'coffre : essai montré à toute l\'équipe');
  await heist(who(casse.turnOf(g)), 'percer', { id, n: g.safe.secret });
  r = await heist(A, 'etat');
  ok(r.game.state === 'imprevu' && r.game.name === 'Garde à soudoyer' && r.game.options.length === 2 && r.game.steps.length === 2 && !/[🔍🥊]/u.test(text(r.game)), 'imprévu : proposé avant la fuite, textes sans emoji');
  for (const u of [A, B, D]) await heist(u, 'reaction', { id, n: 0 });
  r = await heist(A, 'etat');
  ok(r.game.state === 'fuite' && r.game.options.find((o) => o.key === 'lacher').chance > 0.7 && !(await heist(A, 'route', { id, route: 'toString' })).ok, 'fuite : routes, chances et butin');
  for (const u of [A, B, D]) await heist(u, 'route', { id, route: 'lacher' });
  await heist(B, 'choix', { id, choix: 'betray' });
  r = await heist(A, 'etat');
  ok(r.game.state === 'partage' && r.game.ready.join() === B.id && r.game.choice === null && !text(r.game.ready).includes('betray') && (await heist(B, 'etat')).game.choice === 'betray', 'partage : on voit qui a choisi, pas quoi');
  await heist(A, 'choix', { id, choix: 'share' });
  r = await heist(D, 'choix', { id, choix: 'watch' });
  await wait(5);
  ok(r.game.state === 'done' && r.game.result.outcome === 'win' && r.game.result.traitors.join() === B.id && r.game.result.rows.find((x) => x.id === B.id).net === -300 && r.record.heists === 1, 'fin : traître surveillé et pris, choix révélés');
  ok(/Casse réussi/.test(last(sent[0]).embeds[0].title) && lines.some((l) => l.startsWith('casse done outcome=win')), 'fin affichée sur Discord et au journal');
  ok(/prochaine tentative/.test((await heist(A, 'etat')).no) && /prison/.test((await heist(B, 'etat')).no) && /sous bonne garde/.test((await heist(C, 'jouer', { mise: '300' })).error), 'ensuite : tentative de l\'heure, prison, coffre sous bonne garde');
  ok(casino.state(A, 'casse', { fresh: true }).game === null && (await heist(A, 'etat')).game === null && (await heist(C, 'etat')).game?.state === 'done', 'page rouverte : le vieux casse ne revient pas');

  // ---------- équipe ouverte sur Discord, annulation ----------
  reset();
  const dg = casse.open({ channelId: 'c1', userId: A.id, stake: 300, role: 'hacker' }).game;
  r = await heist(B, 'jouer', { mise: '300', role: 'cerveau' });
  ok(r.ok && r.game.id === dg.id && dg.players.size === 2 && sent.length === 0, 'casse lancé sur Discord : rejoint depuis le site, pas publié deux fois');
  r = await heist(A, 'quitter', { id: dg.id });
  ok(r.game.state === 'done' && r.game.result.outcome === 'cancel' && r.game.result.why === 'host' && r.me.balance === 1000 && eco.balance(B.id) === 1000, 'chef parti : annulé, mises rendues');

  // ---------- crash lancé sur le site ----------
  reset();
  r = await act(A, 'crash', 'jouer', { mise: '100' });
  await wait(5);
  let round = crash.of(A.id);
  ok(sent.length === 1 && /embarquement/.test(sent[0].body.embeds[0].title) && sent[0].body.components[0].components[0].custom_id === `cr:bet:${round.id}` && round.channelId === CASINO && round.message === sent[0], 'crash : la manche du site est publiée, avec « Miser »');
  ok(crash.join(round.id, B.id, 50).ok && crash.open({ channelId: CASINO, userId: C.id, bet: 0 }).game === round && (await act(A, 'crash', 'etat')).game.players.length === 3, 'crash : on monte à bord depuis le message ou avec /crash dans ce salon');
  round.crash = 3; round.launchAt = 0;
  crash.sweep(); // décollage
  ok((await act(A, 'crash', 'encaisser', { id: round.id, vu: 1 })).ok && crash.cash(round.id, B.id).ok && crash.cash(round.id, C.id).ok && round.state === 'done', 'crash : encaissé des deux côtés');
  round.closed = true;
  await act(A, 'crash', 'jouer', { mise: '100' });
  await wait(5);
  const second = crash.of(A.id);
  ok(second !== round && sent.length === 1 && /embarquement/.test(last(sent[0]).embeds[0].title) && second.message === sent[0] && round.message === null, 'crash : manche suivante dans le même message tant que personne n\'a écrit');
  second.crash = 1; second.launchAt = 0; crash.sweep(); crash.sweep(Date.now() + 60_000); second.closed = true;
  chatter = true;
  await act(A, 'crash', 'jouer', { mise: '100' });
  await wait(5);
  ok(sent.length === 2 && crash.of(A.id).message === sent[1], 'crash : nouveau message si le salon a bougé');
  // Quelqu'un tape /crash dans le salon pendant l'envoi : sa réponse montre déjà la manche.
  crash.resetForTests(); sent = []; slow = true;
  await act(A, 'crash', 'jouer', { mise: '0' });
  round = crash.of(A.id);
  crash.open({ channelId: CASINO, userId: B.id, bet: 0 });
  await wait(20); slow = false;
  ok(round.channelId === CASINO && sent[0].deleted && round.message === null, 'crash : pas deux messages pour une manche');
  // Une autre manche vole déjà dans le salon du casino.
  crash.resetForTests(); sent = [];
  crash.open({ channelId: 'c1', userId: C.id, bet: 0 });
  const other = crash.open({ channelId: CASINO, userId: B.id, bet: 0 }).game;
  crash.of(C.id).state = 'done';
  await act(A, 'crash', 'jouer', { mise: '0' });
  await wait(5);
  ok(crash.of(A.id) !== other && crash.of(A.id).channelId === crash.WEB && sent[0].deleted, 'crash : le salon garde sa manche en cours');
  ok(!lines.some((l) => /post failed/.test(l)), 'aucun envoi raté');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `${fail} échec(s)` : 'ok casse du site');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
