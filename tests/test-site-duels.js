'use strict';
const { classic } = require('./v2-view');
// Échecs, puissance 4 et pierre-feuille-ciseaux du site : mêmes parties que /duel (récompenses, mises, délais), jouables depuis le site ou Discord, message Discord
// tenu à jour, et rien qu'un joueur ne puisse faire à la place de l'autre.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-duels-'));
for (const n of ['ECONOMY', 'REWARDS']) process.env[`${n}_FILE`] = path.join(tmp, `${n.toLowerCase()}.json`);
process.env.USERMEM_DIR = path.join(tmp, 'users');
const eco = require('../src/economy');
eco.useLocal({ bank: 1_000_000 });
const duel = require('../src/duel');
const echecs = require('../src/echecs');
const puissance4 = require('../src/puissance4');
const slash = require('../src/slash');
const usermem = require('../src/usermem');
const { createCasino } = require('../site/casino');
const { createGames } = require('../src/slash_games');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const A = { id: '100000000000000001', name: 'Alice' }; const B = { id: '100000000000000002', name: 'Bob' }; const C = { id: '100000000000000003', name: 'Chloé' };
const people = [A, B, C];
const lines = [];
const sent = []; // messages Discord : { body, edits }
const { site: discord } = createGames({ client: { user: { id: '9' } }, log: (l) => lines.push(l), slashAllowed: () => true });
const send = async (body) => { const m = { id: String(sent.length + 1), body, edits: [], edit: async (x) => { m.edits.push(classic(x)); return m; } }; sent.push(m); return m; };
const open = () => createCasino({
  person: (id) => (usermem.loadOptoutFresh().has(id) ? null : { name: people.find((p) => p.id === id)?.name || null, avatar: null }),
  players: () => people, discord: { post: (jeu, g) => discord.post(jeu, g, send), sync: discord.sync }, log: (l) => lines.push(l),
});
let casino = open();
const act = (user, jeu, action, extra = {}) => casino.act(user, { jeu, action, ...extra });
const reset = () => { duel.resetForTests(); echecs.resetForTests(); puissance4.resetForTests(); slash.resetLimitsForTests(); sent.length = 0; for (const f of fs.readdirSync(tmp)) if (f.endsWith('.json')) fs.rmSync(path.join(tmp, f)); eco.useLocal({ bank: 1_000_000 }); };

(async () => {
  // ---------- défi avec mise ----------
  let r = await act(A, 'echecs', 'membres');
  ok(r.membres.length === 2 && !r.membres.some((p) => p.id === A.id), 'adversaires : les autres membres, pas soi');
  ok(!(await act(A, 'echecs', 'jouer', { contre: '42', mise: '0' })).ok && !(await act(A, 'echecs', 'jouer', { contre: A.id })).ok && !(await act(A, 'echecs', 'jouer', {})).ok, 'défi : inconnu, soi-même ou personne refusés');
  ok(/Mise entre 10/.test((await act(A, 'echecs', 'jouer', { contre: B.id, mise: '5' })).error) && /reste 1\s000/.test((await act(A, 'echecs', 'jouer', { contre: B.id, mise: '5000' })).error) && !(await act(A, 'echecs', 'jouer', { contre: B.id, mise: 'abc' })).ok, 'défi : mise trop basse, au-dessus du solde ou illisible refusée');
  r = await act(A, 'echecs', 'jouer', { contre: B.id, mise: '200' });
  await wait(5);
  ok(r.ok && r.game.state === 'challenge' && r.game.me === 0 && r.game.stake === 200 && r.me.balance === 800 && r.game.fen === undefined, 'défi lancé, mise débitée');
  ok(sent.length === 1 && sent[0].body.content === `<@${B.id}>` && sent[0].body.allowed_mentions.users.join() === B.id && sent[0].body.components[0].components[0].custom_id === `ch:acc:${r.game.id}`, 'défi affiché sur Discord : notifie seulement le défié, avec ses boutons');
  const id = r.game.id;
  ok(/15 secondes/.test((await act(A, 'echecs', 'jouer', { contre: C.id })).error) && /déjà une partie/.test((await act(C, 'echecs', 'jouer', { contre: B.id })).error), 'un défi toutes les 15 s, une partie à la fois');
  ok(!(await act(C, 'echecs', 'accepter', { id })).ok && !(await act(A, 'echecs', 'accepter', { id })).ok, 'seul le défié accepte');
  r = await act(B, 'echecs', 'etat');
  ok(r.game.state === 'challenge' && r.game.me === 1 && r.game.players[0].name === 'Alice', 'le défié voit le défi sur le site');
  r = await act(B, 'echecs', 'accepter', { id });
  await wait(5);
  ok(r.ok && r.game.state === 'playing' && r.me.balance === 800 && r.game.fen.startsWith('rnbqkbnr') && sent[0].edits.length === 1, 'accepté sur le site : mise débitée, message Discord mis à jour');

  // ---------- défi sans annonce ----------
  slash.resetLimitsForTests();
  const posted = sent.length;
  const hush = await act(C, 'puissance4', 'jouer', { contre: A.id, mise: '0', salon: 'non' });
  await wait(5);
  const alerts = casino.challenges(A);
  ok(alerts.length === 1 && alerts[0].jeu === 'puissance4' && alerts[0].from === 'Chloé' && !casino.challenges(C).length, 'bandeau : le défié le voit, pas le défieur');
  ok(hush.ok && hush.game.quiet && sent.length === posted && (await act(A, 'puissance4', 'etat')).game.state === 'challenge', 'défi sans annonce : rien sur Discord, le défié le voit sur le site');
  r = await act(A, 'puissance4', 'accepter', { id: hush.game.id });
  await wait(5);
  ok(r.ok && r.game.state === 'playing' && sent.length === posted, 'accepté et joué sans rien publier');
  ok(!casino.challenges(A).length, 'bandeau retiré une fois le défi accepté');
  await act(A, 'puissance4', 'abandonner', { id: hush.game.id });

  // ---------- une partie des deux côtés ----------
  const g = echecs.get(id);
  const [W, N] = g.w === A.id ? [A, B] : [B, A];
  r = await act(W, 'echecs', 'etat');
  ok(r.game.me === 0 && r.game.turn === 0 && r.game.moves.e2.join() === 'e3,e4' && (await act(N, 'echecs', 'etat')).game.moves === null && (await act(C, 'echecs', 'etat')).game === null, 'coups possibles donnés au joueur au trait seulement, partie invisible aux autres');
  ok(/pas ton tour/.test((await act(N, 'echecs', 'coup', { id, de: 'e7', vers: 'e5' })).error) && /pas permis/.test((await act(W, 'echecs', 'coup', { id, de: 'e2', vers: 'e5' })).error) && !(await act(C, 'echecs', 'coup', { id, de: 'e2', vers: 'e4' })).ok && !(await act(W, 'echecs', 'coup', { id })).ok, 'coup hors tour, interdit, d\'un autre ou vide refusé');
  await act(W, 'echecs', 'coup', { id, de: 'f2', vers: 'f3' });
  echecs.play(id, N.id, { from: 'e7', to: 'e5' }); // joué depuis Discord
  r = await act(W, 'echecs', 'etat');
  ok(r.game.log.join() === 'f3,e5' && r.game.last.to === 'e5' && r.game.turn === 0, 'coup joué sur Discord visible sur le site');
  r = await act(N, 'echecs', 'nulle', { id });
  ok(r.ok && r.game.offer === 1 && !(await act(N, 'echecs', 'repondre', { id, oui: true })).ok, 'nulle proposée, pas acceptable par soi-même');
  r = await act(W, 'echecs', 'repondre', { id, oui: false });
  ok(r.ok && r.game.offer === null && r.game.state === 'playing', 'nulle refusée, on continue');
  await act(W, 'echecs', 'coup', { id, de: 'g2', vers: 'g4' });
  r = await act(N, 'echecs', 'coup', { id, de: 'd8', vers: 'h4' });
  await wait(5);
  ok(r.game.state === 'done' && r.game.check && r.game.result.outcome === 'win' && r.game.result.why === 'Échec et mat' && r.game.result.net === 180 && r.game.result.roy === 100, 'mat : gagné, mises moins 5 % et récompense');
  ok(r.me.balance === 800 + 380 + 100 && !r.rank, 'solde à jour, le même que /duel');
  r = await act(W, 'echecs', 'etat');
  ok(r.game.result.outcome === 'lose' && r.game.result.net === -200 && r.me.balance === 820 && casino.state(W, 'echecs', { fresh: true }).game === null, 'l\'autre apprend sa défaite ; page rouverte : plus de partie');
  ok(/Échec et mat/.test(sent[0].edits.at(-1).embeds[0].description) && lines.filter((l) => l.startsWith('site echecs done')).length === 1, 'fin affichée sur Discord, une ligne au journal');

  // ---------- refus, retrait, délai ----------
  reset();
  r = await act(A, 'puissance4', 'jouer', { contre: B.id, mise: '1k' });
  ok(r.ok && r.me.balance === 0, 'puissance 4 : « 1k » misés');
  await act(B, 'puissance4', 'refuser', { id: r.game.id });
  r = await act(A, 'puissance4', 'etat');
  ok(r.game.state === 'done' && r.game.result.outcome === 'void' && /Bob refuse ton défi. Ta mise est rendue/.test(r.game.result.why) && r.me.balance === 1000 && r.game.turn === undefined, 'défi refusé : mise rendue');
  slash.resetLimitsForTests();
  r = await act(A, 'puissance4', 'jouer', { contre: B.id });
  ok((await act(A, 'puissance4', 'refuser', { id: r.game.id })).game.result.why === 'Défi retiré.', 'défi retiré par qui l\'a lancé');
  slash.resetLimitsForTests();
  await act(A, 'puissance4', 'jouer', { contre: B.id });
  puissance4.sweep(Date.now() + puissance4.CHALLENGE_MS + 1);
  ok(/n’a pas répondu/.test((await act(A, 'puissance4', 'etat')).game.result.why), 'défi sans réponse : expiré');

  // ---------- puissance 4 ----------
  slash.resetLimitsForTests();
  r = await act(A, 'puissance4', 'jouer', { contre: B.id });
  await wait(5);
  await act(B, 'puissance4', 'accepter', { id: r.game.id });
  const p = puissance4.get(r.game.id);
  const [R, J] = p.p1 === A.id ? [A, B] : [B, A];
  ok(!(await act(R, 'puissance4', 'coup', { id: p.id, colonne: 9 })).ok && !(await act(R, 'puissance4', 'coup', { id: p.id, colonne: '3' })).ok && !(await act(R, 'puissance4', 'nulle', { id: p.id })).ok && !(await act(R, 'puissance4', 'toString', { id: p.id })).ok, 'puissance 4 : colonne ou action inconnue refusée');
  for (const [who, colonne] of [[R, 0], [J, 1], [R, 0], [J, 1], [R, 0], [J, 1]]) await act(who, 'puissance4', 'coup', { id: p.id, colonne });
  r = await act(R, 'puissance4', 'coup', { id: p.id, colonne: 0 });
  await wait(5);
  ok(r.game.state === 'done' && r.game.win.length === 4 && r.game.win.includes(21) && r.game.result.why === 'Quatre alignés' && r.game.moves.length === 7, 'puissance 4 : quatre alignés');
  ok(/Quatre alignés/.test(JSON.stringify(sent.at(-1).edits.at(-1))), 'puissance 4 : fin affichée sur Discord');
  slash.resetLimitsForTests();
  r = await act(A, 'puissance4', 'jouer', { contre: B.id });
  await wait(5);
  await act(B, 'puissance4', 'accepter', { id: r.game.id });
  const p6 = puissance4.get(r.game.id);
  const [R6, J6] = p6.p1 === A.id ? [A, B] : [B, A];
  for (const [i, colonne] of [0, 0, 1, 1, 3, 3, 4, 4, 5, 5].entries()) await act(i % 2 ? J6 : R6, 'puissance4', 'coup', { id: p6.id, colonne });
  const w6 = (await act(R6, 'puissance4', 'coup', { id: p6.id, colonne: 2 })).game;
  const l6 = (await act(J6, 'puissance4', 'etat')).game;
  ok(w6.win.length === 6 && w6.result.why === 'Six alignés' && w6.result.note === 'Bonus : +100 ROY.' && w6.result.roy === 200 && l6.result.why === 'Six alignés' && !l6.result.note, 'puissance 4 : six alignés, bonus annoncé au vainqueur');

  // ---------- pierre-feuille-ciseaux ----------
  reset();
  casino = open(); // compteur de clics remis à zéro
  const names = { [A.id]: 'Alice', [B.id]: 'Bob' };
  ok(!(await act(A, 'pfc', 'jouer', { contre: 'ia' })).ok && sent.length === 0, 'pierre-feuille-ciseaux : pas contre l\'IA');
  r = await act(A, 'pfc', 'jouer', { contre: B.id, mise: '100' });
  await wait(5);
  let d = r.game.id;
  ok(r.ok && r.game.state === 'challenge' && r.me.balance === 900 && sent[0].body.allowed_mentions.users.join() === B.id && sent[0].body.components[0].components[0].custom_id === `duel:acc:${d}` && /20 secondes/.test((await act(A, 'pfc', 'jouer', { contre: C.id })).error), 'pfc : défi avec mise, affiché sur Discord');
  ok(!(await act(B, 'pfc', 'coup', { id: d, coup: 'p' })).ok && (await act(B, 'pfc', 'accepter', { id: d })).game.round === 1, 'pfc : accepté par le défié');
  r = await act(A, 'pfc', 'coup', { id: d, coup: 'p' });
  const hisView = await act(B, 'pfc', 'etat');
  ok(r.game.pick === 'p' && r.game.played.join() === 'true,false' && hisView.game.pick === null && hisView.game.played.join() === 'true,false' && !JSON.stringify(hisView.game).includes('"p"'), 'pfc : le coup de l\'autre reste caché');
  ok(/déjà joué/.test((await act(A, 'pfc', 'coup', { id: d, coup: 'f' })).error) && /pas permis/.test((await act(B, 'pfc', 'coup', { id: d, coup: 'toString' })).error) && !(await act(C, 'pfc', 'coup', { id: d, coup: 'p' })).ok && !(await act(A, 'pfc', 'abandonner', { id: d })).ok, 'pfc : deuxième coup, coup inconnu, tiers et abandon refusés');
  r = await act(B, 'pfc', 'coup', { id: d, coup: 'c' });
  await wait(5);
  ok(r.game.score.join() === '1,0' && r.game.round === 2 && r.game.history[0].picks.join() === 'p,c' && r.game.history[0].winner === 0 && r.game.played.join() === 'false,false', 'pfc : manche dévoilée, la suivante commence');
  ok(/Manche 2/.test(sent[0].edits.at(-1).embeds[0].title) && /Dernière manche/.test(sent[0].edits.at(-1).embeds[0].description), 'pfc : le message Discord suit');
  duel.move(d, B.id, 'f'); // joué depuis Discord
  r = await act(A, 'pfc', 'coup', { id: d, coup: 'c' });
  await wait(5);
  ok(r.game.state === 'done' && r.game.result.outcome === 'win' && r.game.result.why === '2 manches à 0' && r.game.result.net === 90 && r.game.result.roy === 100, 'pfc : gagné, mise et récompense');
  ok((await act(B, 'pfc', 'etat')).game.result.outcome === 'lose' && /remporte le duel/.test(sent[0].edits.at(-1).embeds[0].title) && sent[0].edits.at(-1).components[0].components[0].custom_id === `duel:again:${d}`, 'pfc : fin affichée des deux côtés');
  ok(casino.state(A, 'pfc', { fresh: true }).game === null && (await act(A, 'pfc', 'etat')).game === null, 'pfc : page rouverte, le vieux résultat ne revient pas');
  slash.resetLimitsForTests();
  d = (await act(A, 'pfc', 'jouer', { contre: B.id, mise: '100' })).game.id;
  await wait(5);
  r = await act(A, 'pfc', 'refuser', { id: d });
  await wait(5);
  ok(r.game.result.outcome === 'void' && /Défi retiré/.test(r.game.result.why) && /mise est rendue/.test(r.game.result.why) && sent[1].edits.at(-1).embeds[0].title === '✖️ Défi retiré', 'pfc : défi retiré, mise rendue');
  slash.resetLimitsForTests();
  d = (await act(A, 'pfc', 'jouer', { contre: B.id })).game.id;
  await act(B, 'pfc', 'accepter', { id: d });
  duel.sweep(Date.now() + 200_000);
  ok((await act(A, 'pfc', 'etat')).game.result.why === 'Personne n’a joué, duel annulé.', 'pfc : personne n\'a joué');
  slash.resetLimitsForTests();
  d = (await act(A, 'pfc', 'jouer', { contre: B.id })).game.id;
  await act(B, 'pfc', 'accepter', { id: d });
  await act(B, 'pfc', 'coup', { id: d, coup: 'p' });
  duel.sweep(Date.now() + 200_000);
  ok((await act(B, 'pfc', 'etat')).game.result.why === `Temps écoulé pour ${names[A.id]}` && (await act(A, 'pfc', 'etat')).game.result.outcome === 'lose', 'pfc : forfait de qui n\'a pas joué');

  // ---------- contre l'IA ----------
  reset();
  r = await act(A, 'puissance4', 'jouer', { contre: 'ia', niveau: 'facile', couleur: 'b' });
  ok(r.ok && r.game.moves.length === 1 && r.game.me === 1 && r.game.players[0].ai && r.game.level === 'facile' && sent.length === 0, 'IA au puissance 4 : elle ouvre, rien sur Discord');
  r = await act(A, 'puissance4', 'abandonner', { id: r.game.id });
  ok(r.game.result.outcome === 'lose' && /pas de récompense/.test(r.game.result.note) && !r.game.result.roy, 'IA : abandon, sans récompense');
  r = await act(A, 'echecs', 'jouer', { contre: 'ia', niveau: 'nimporte', couleur: 'w' });
  r = await act(A, 'echecs', 'coup', { id: r.game.id, de: 'e2', vers: 'e4' });
  ok(r.game.thinking && r.game.level === 'moyen' && r.game.moves === null, 'IA aux échecs : elle réfléchit, niveau inconnu remplacé');
  for (let i = 0; i < 100 && (await act(A, 'echecs', 'etat')).game.thinking; i++) await wait(100);
  r = await act(A, 'echecs', 'etat');
  ok(r.game.log.length === 2 && r.game.turn === 0 && r.game.moves, 'IA aux échecs : elle a répondu');

  // ---------- vie privée ----------
  reset();
  fs.mkdirSync(process.env.USERMEM_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.USERMEM_DIR, '_optout.json'), JSON.stringify({ ids: [C.id] }));
  echecs.challenge({ channelId: 'c1', a: C.id, b: A.id }); // défi lancé sur Discord par un membre en opt-out
  r = await act(A, 'echecs', 'etat');
  ok(r.game.state === 'challenge' && !JSON.stringify(r).includes('Chloé'), 'membre en opt-out : jamais nommé sur le site');

  // ---------- liste des adversaires : aussi les membres qui n'ont jamais écrit ----------
  const { createData } = require('../site/data');
  const guild = { '700000000000000001': { name: 'Zoé' }, '700000000000000002': { name: 'Abel' }, '700000000000000003': { name: 'Robot', bot: true }, [C.id]: { name: 'Chloé' } };
  const people2 = createData({ dataDir: tmp, memberInfo: (id) => guild[id] || null, memberIds: () => Object.keys(guild) }).players();
  ok(people2.map((p) => p.name).join() === 'Abel,Zoé', 'adversaires : les membres sans message aussi, sans les bots ni les opt-out');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `${fail} échec(s)` : 'ok échecs, puissance 4 et pierre-feuille-ciseaux du site');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
