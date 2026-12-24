'use strict';
// Puissance 4 : règles (4 alignés dans les 4 sens, plateau plein), tour de jeu, défi, IA, classement Elo, messages et emojis.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-'));
process.env.DATA_DIR = path.dirname(path.join(tmp, 'p4.json'));
process.env.P4_FILE = path.join(tmp, 'p4.json');
const p4 = require('../src/puissance4');
require('../src/economy').useLocal({ bank: 1_000_000 });
const ai = require('../src/puissance4_ai');
const am = require('../src/app_emojis');
const duel = require('../src/duel');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const T = (m) => JSON.stringify(m);
const A = '111111111111111111';
const B = '222222222222222222';
const C = '333333333333333333';
const D = '444444444444444444';

const duo = (a, b, rand = () => 0.1) => {
  const g = p4.challenge({ channelId: '1', a, b }).game;
  p4.accept(g.id, b, Date.now(), rand);
  return g;
};
const seq = (g, who, cols) => { let r; for (let i = 0; i < cols.length; i++) r = p4.play(g.id, who[i % 2], cols[i]); return r; };

// ---- défi ----
const c = p4.challenge({ channelId: '1', a: A, b: B });
ok(c.ok && c.game.state === 'challenge' && T(p4.gameMessage(c.game)).includes('p4:acc:') && p4.gameMessage(c.game).allowed_mentions.users.join() === B, 'défi : Accepter / Refuser, ping du défié seulement');
ok(p4.challenge({ channelId: '1', a: A, b: C }).reason === 'busy' && p4.busy(B), 'un seul défi ou partie par joueur');
ok(p4.accept(c.game.id, A).reason === 'not_target', 'seul le défié accepte');
const g = p4.accept(c.game.id, B, Date.now(), () => 0.9).game;
ok(g.state === 'playing' && g.p1 === B && g.p2 === A, 'acceptation : premier joueur tiré au sort');
ok(p4.play(g.id, A, 3).reason === 'not_turn' && p4.play(g.id, C, 3).reason === 'not_player', 'ordre de jeu respecté, un tiers ne joue pas');
ok(p4.play(g.id, B, 9).reason === 'full' && p4.play(g.id, B, -1).reason === 'full', 'colonne inexistante refusée');

// ---- victoire horizontale (rouge B : colonnes 0 1 2 3, jaune A : 0 1 2) ----
seq(g, [B, A], [0, 0, 1, 1, 2, 2, 3]);
ok(g.state === 'done' && g.result.kind === 'align' && g.result.winner === 1 && g.win.length >= 4, 'quatre alignés à l\'horizontale');
let m = p4.gameMessage(g);
ok(T(m).includes('Quatre alignés') && m.components.length === 0 && T(m).includes('Victoire des'), 'fin : message de victoire, plus de boutons');
ok(g.rating && g.rating.ranked && g.rating.gain > 0 && T(m).includes('🔺') && T(m).includes('Elo'), 'classement : Elo affiché pour les deux joueurs');
ok(!p4.busy(A) && !p4.busy(B), 'joueurs libérés');

// ---- verticale, diagonales ----
const v = duo(A, B); // A rouge
seq(v, [A, B], [0, 1, 0, 1, 0, 1, 0]);
ok(v.result && v.result.kind === 'align' && v.result.winner === 1, 'quatre alignés à la verticale');
const d1 = duo(C, D);
seq(d1, [C, D], [0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3]);
ok(d1.result && d1.result.kind === 'align' && d1.result.winner === 1, 'quatre alignés en diagonale montante');
const d2 = duo('555555555555555551', '555555555555555552');
seq(d2, ['555555555555555551', '555555555555555552'], [3, 2, 2, 1, 1, 0, 1, 0, 0, 6, 0]);
ok(d2.result && d2.result.kind === 'align' && d2.result.winner === 1, 'quatre alignés en diagonale descendante');

// ---- plus de quatre alignés : bonus d'Elo et de ROY pour le vainqueur ----
const long = [[5, [0, 0, 1, 1, 3, 3, 4, 4, 2], 'Cinq'], [6, [0, 0, 1, 1, 3, 3, 4, 4, 5, 5, 2], 'Six'], [7, [0, 0, 1, 1, 2, 2, 4, 4, 5, 5, 6, 6, 3], 'Sept']];
for (const [n, cols, word] of long) {
  const [W, L] = [`12121212121212121${n}`, `13131313131313131${n}`];
  const x = duo(W, L);
  seq(x, [W, L], cols);
  const e = 5 * (n - 4); const roy = 50 * (n - 4); const t = T(p4.gameMessage(x));
  ok(x.win.length === n && x.rating.gain === 24 + e && x.rating.general.gain === 24 + e && x.rating.winner.elo === 24 + e && x.rating.loss === 0, `${n} alignés : +${e} Elo de bonus, dans le jeu et le général`);
  ok(x.rating.rewards.w.amount === 100 + roy && x.rating.rewards.l.amount === 20 && x.rating.bonus.roy === roy, `${n} alignés : +${roy} ROY de bonus, rien de plus pour le perdant`);
  ok(t.includes(`${word} alignés !`) && t.includes(`bonus de **+${e} Elo** et **+${roy}**`) && !t.includes('Quatre'), `${n} alignés : le message le dit`);
}
ok(!g.rating.bonus && !T(p4.gameMessage(g)).includes('bonus') && g.rating.gain === 24, 'quatre alignés : pas de bonus');

// ---- plateau plein ----
const full = duo('666666666666666661', '666666666666666662');
// remplissage par blocs de colonnes
const pattern = [0, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0, 2, 3, 2, 3, 2, 3, 3, 2, 3, 2, 3, 2, 4, 5, 4, 5, 4, 5, 5, 4, 5, 4, 5, 4, 6, 6, 6, 6, 6, 6];
const who2 = ['666666666666666661', '666666666666666662'];
for (let i = 0; i < pattern.length && full.state === 'playing'; i++) p4.play(full.id, who2[i % 2], pattern[i]);
ok(full.state === 'done' && (full.result.kind === 'plein' || full.result.kind === 'align'), 'partie terminée à la fin du remplissage');

// ---- messages ----
am.set([]);
const pl = duo('777777777777777771', '777777777777777772');
m = p4.gameMessage(pl);
ok(m.components.length === 2 && m.components[0].components.length === 5 && m.components[1].components.length === 3, 'boutons : 7 colonnes + abandonner');
ok(m.components.every((r) => r.components.every((b) => p4.BUTTON_RE.test(b.custom_id))), 'identifiants conformes');
ok(m.components[0].components[0].emoji.name === '🔴' && !m.components[0].components[0].emoji.id, 'bouton : disque du joueur au trait (repli Unicode)');
ok(m.embeds[0].description.split('\n').length >= 9 && T(m).includes('1️⃣') && T(m).includes('⚫'), 'plateau : en-tête de colonnes et 6 rangées (repli)');
am.set([{ id: '123456789012345678', name: 'p4_r' }, { id: '223456789012345678', name: 'p4_e' }, { id: '323456789012345678', name: 'p4_n1' }, { id: '423456789012345678', name: 'p4_dr' }, { id: '523456789012345678', name: 'p4_dy' }]);
p4.play(pl.id, '777777777777777771', 3);
const mm = T(p4.gameMessage(pl));
ok(mm.includes('<:p4_e:223456789012345678>') && mm.includes('<:p4_n1:323456789012345678>') && mm.includes('<:p4_dr:423456789012345678>'), 'emojis d\'application : cases, numéros, disques');
ok(p4.gameMessage(pl).components[0].components[0].emoji.id === '523456789012345678', 'bouton : emoji d\'application (disque du joueur au trait)');
am.set([]);
for (let i = 0; i < 6; i++) p4.play(pl.id, i % 2 === 0 ? '777777777777777772' : '777777777777777771', 0);
ok(p4.gameMessage(pl).components[0].components[0].disabled === true, 'colonne pleine : bouton grisé');
const dir = path.join(__dirname, '..', 'assets', 'p4-emojis');
ok(p4.EMOJI_KEYS.length === 16 && p4.EMOJI_KEYS.every((k) => /^[a-z0-9_]{2,32}$/.test(k) && fs.existsSync(path.join(dir, `${k}.png`))), '16 images présentes');
p4.resign(pl.id, '777777777777777771');
ok(pl.result.kind === 'abandon' && pl.rating.ranked, 'abandon d\'une partie avancée : classé');
const quick = duo('101010101010101011', '101010101010101012');
p4.play(quick.id, '101010101010101011', 3);
p4.resign(quick.id, '101010101010101012');
ok(quick.rating.short && T(p4.gameMessage(quick)).includes('ne compte pas'), 'abandon éclair : pas classé');

// ---- délais ----
const e = p4.challenge({ channelId: '2', a: '888888888888888881', b: '888888888888888882' }).game;
ok(p4.sweep(Date.now() + p4.CHALLENGE_MS + 1).includes(e) && e.result.kind === 'expire', 'défi expiré');
const t = duo('999999999999999991', '999999999999999992');
ok(p4.sweep(Date.now() + 1000).length === 0 && p4.sweep(Date.now() + p4.MOVE_MS + 1000).includes(t) && t.result.kind === 'temps' && t.result.winner === 2, 'temps écoulé : le joueur au trait perd');
ok(p4.sweep(Date.now() + 11 * 60_000 + p4.MOVE_MS).length === 0 && !p4.get(t.id), 'parties terminées oubliées plus tard');

// ---- IA : une seule édition par tour ----
p4.resetForTests();
const r = p4.startAI({ channelId: '3', userId: A, level: 'facile', color: 'w' });
const a = r.game;
ok(r.ok && a.moves.length === 0 && T(p4.gameMessage(a)).includes('IA Facile') && T(p4.gameMessage(a)).includes('À toi de jouer'), 'IA : partie lancée, à toi de jouer');
p4.play(a.id, A, 3);
ok(a.moves.length === 2 && a.moves[0] === 3 && T(p4.gameMessage(a)).includes('IA : colonne'), 'IA : répond aussitôt, les deux coups affichés');
ok(!p4.gameMessage(a).embeds[0].footer.text.includes('undefined') && p4.startAI({ channelId: '3', userId: A }).reason === 'busy', 'IA : une partie à la fois');
const second = p4.startAI({ channelId: '3', userId: B, level: 'moyen', color: 'b' }).game;
ok(second.moves.length === 1 && second.turn === 2 && second.p2 === B, 'IA : ouvre quand elle commence');
p4.resign(a.id, A);
ok(T(p4.gameMessage(a)).includes('non classée'), 'IA : jamais classée');
for (const lv of ['facile', 'moyen', 'difficile']) {
  const g3 = p4.startAI({ channelId: '4', userId: `${lv.length}0000000000000000`.slice(0, 18).padEnd(18, '1'), level: lv }).game;
  let n = 0;
  while (g3.state === 'playing' && n < 60) { const free = [0, 1, 2, 3, 4, 5, 6].filter((x) => ai.freeRow(g3.board, x) >= 0); p4.play(g3.id, g3.p1, free[Math.floor(Math.random() * free.length)]); n++; }
  ok(g3.state === 'done', `IA ${lv} : une partie complète sans blocage`);
}

// ---- moteur ----
const lines = ai.newBoard(); for (const [cc, rr] of [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2], [3, 3], [3, 4]]) lines[rr * 7 + cc] = 1;
ok(ai.lineAt(lines, 3, 0, 1).length === 5 && ai.lineAt(lines, 0, 0, 1).length === 4 && ai.lineAt(ai.newBoard(), 0, 0, 1) === null, 'moteur : deux alignements d\'un coup, le plus long compte');
const mk = (rows) => { const b = ai.newBoard(); rows.forEach((s, i) => [...s].forEach((ch, col) => { b[(rows.length - 1 - i) * 7 + col] = ch === '.' ? 0 : Number(ch); })); return b; };
ok(ai.bestMove(mk(['111....']), 1, 'difficile') === 3 || ai.bestMove(mk(['111....']), 1, 'moyen') === 3, 'moteur : joue le coup gagnant');
ok(ai.bestMove(mk(['2.2....', '1.1....'].slice(1)), 1, 'moyen') >= 0, 'moteur : coup valide');
ok(ai.bestMove(mk(['222....']), 1, 'moyen') === 3, 'moteur : bloque l\'alignement adverse');
ok(ai.bestMove(ai.newBoard(), 1, 'difficile') === 3, 'moteur : ouvre au centre à haut niveau');
const t0 = Date.now(); ai.bestMove(ai.newBoard(), 1, 'difficile'); ok(Date.now() - t0 < 1000, 'moteur : réponse rapide');

// ---- classement (fichier à part) ----
const doc = duel.load(process.env.P4_FILE);
ok(doc.players[B] && doc.players[A] && doc.players[B].wins === 1, 'scores enregistrés dans le fichier du puissance 4');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('puissance4: ok');
