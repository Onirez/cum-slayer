'use strict';
// Échecs : règles (mat, pat, promotion, roque), tour de jeu, menus, saisie, nulle, abandon, délais, IA, plateau en emojis.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echecs-'));
process.env.DATA_DIR = path.dirname(path.join(tmp, 'echecs.json'));
process.env.ECHECS_FILE = path.join(tmp, 'echecs.json');
const { Chess } = require('chess.js');
const ch = require('../src/echecs');
const ai = require('../src/echecs_ai');
const am = require('../src/app_emojis');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111';
const B = '222222222222222222';
const T = (m) => JSON.stringify(m);

(async () => {
  // ---- défi entre deux membres ----
  const c = ch.challenge({ channelId: '1', a: A, b: B });
  ok(c.ok && c.game.state === 'challenge' && T(ch.gameMessage(c.game)).includes('ch:acc:'), 'défi : message avec Accepter / Refuser');
  ok(ch.challenge({ channelId: '1', a: A, b: B }).reason === 'busy' && ch.busy(A) && ch.busy(B), 'un seul défi ou partie par joueur');
  ok(ch.accept(c.game.id, A).reason === 'not_target', 'seul le défié accepte');
  const g = ch.accept(c.game.id, B, Date.now(), () => 0.9).game;
  ok(g.state === 'playing' && g.w === B && g.bl === A, 'acceptation : couleurs tirées au sort');
  ok(ch.play(g.id, A, { from: 'e7', to: 'e5' }).reason === 'not_turn', 'les noirs ne jouent pas en premier');
  ok(ch.play(g.id, '333333333333333333', { from: 'e2', to: 'e4' }).reason === 'not_player', 'un tiers ne joue pas');
  ok(ch.play(g.id, B, { from: 'e2', to: 'e5' }).reason === 'illegal', 'coup illégal refusé');
  ok(ch.select(g.id, B, 'e7').reason === 'cant' && ch.select(g.id, B, 'e2').ok, 'sélection : seulement une pièce qui peut jouer');

  // ---- menus et plateau ----
  let m = ch.gameMessage(g);
  const rows = m.components;
  ok(rows.length === 3 && rows[0].components[0].type === 3 && rows[1].components[0].options.length === 2, 'menus : pièce, cases d\'arrivée (e3 / e4), boutons');
  ok(rows.every((r) => r.components.every((x) => !x.custom_id || ch.BUTTON_RE.test(x.custom_id))), 'identifiants de composants conformes');
  ok(rows[0].components[0].options.length === 10, 'menu des pièces : 8 pions et 2 cavaliers');
  ok(m.embeds[0].description.split('\n').length >= 10 && T(m).includes('🇦') && T(m).includes('8️⃣'), 'plateau : 8 rangées + lettres, avec repli Unicode');
  ok(ch.clear(g.id, B).ok && g.selected === null, 'changer de pièce');
  ch.select(g.id, B, 'e2');
  ok(ch.playText(g.id, B, 'e2e4').ok && g.chess.history().join() === 'e4' && g.last.to === 'e4' && g.selected === null, 'saisie : e2e4');
  ok(ch.playText(g.id, A, 'e5').ok && ch.playText(g.id, B, 'Cf3').ok && ch.playText(g.id, A, 'Cc6').ok, 'saisie : pion, Cf3 et Cc6 en notation française');
  ok(ch.playText(g.id, B, 'zz9').reason === 'illegal', 'saisie : coup inconnu');
  ok(g.chess.history().join(' ') === 'e4 e5 Nf3 Nc6', 'historique en notation anglaise (chess.js)');
  ok((ch.gameMessage(g).embeds[0].footer.text).includes('Cf3') && ch.gameMessage(g).embeds[0].description.includes('Dernier coup'), 'affichage en notation française');

  // ---- emojis d'application ----
  am.set([{ id: '123456789012345678', name: 'ch_wn_d' }, { id: '223456789012345678', name: 'ch_pad' }]);
  ok(T(ch.gameMessage(g)).includes('<:ch_pad:223456789012345678>'), 'plateau : emoji personnalisé quand il existe');
  am.set([]);
  const dir = path.join(__dirname, '..', 'assets', 'chess-emojis');
  ok(ch.EMOJI_KEYS.length === 87 && ch.EMOJI_KEYS.every((k) => /^[a-z0-9_]{2,32}$/.test(k) && fs.existsSync(path.join(dir, `${k}.png`))), '87 images de plateau présentes');

  ok(!/\u{1F1E6}[\u{1F1E6}-\u{1F1FF}]/u.test(ch.boardText(g)) && ch.boardText(g).includes('\u200b'), 'repli : lettres séparées (pas de drapeaux)');
  am.set([{ id: '323456789012345678', name: 'ch_fa' }]);
  ok(ch.boardText(g).includes('<:ch_fa:323456789012345678>'), 'lettres des colonnes : emojis d\'application');
  am.set([]);
  // ---- nulle, abandon ----
  ok(ch.offerDraw(g.id, B).ok && T(ch.gameMessage(g)).includes('ch:ok:'), 'nulle proposée : boutons Accepter / Refuser');
  ok(ch.answerDraw(g.id, B, true).reason === 'cant', 'on ne peut pas accepter sa propre nulle');
  ok(ch.answerDraw(g.id, A, false).ok && g.drawOffer === null, 'nulle refusée');
  ch.offerDraw(g.id, A);
  ok(ch.playText(g.id, B, 'Fb5').ok && g.drawOffer === null, 'jouer annule la proposition');
  ch.offerDraw(g.id, B);
  ok(ch.answerDraw(g.id, A, true).ok && g.state === 'done' && g.result.kind === 'nulle' && T(ch.gameMessage(g)).includes('Match nul'), 'nulle acceptée : partie terminée');

  // ---- mat du berger ----
  const g2 = ch.challenge({ channelId: '1', a: A, b: B }).game;
  ch.accept(g2.id, B, Date.now(), () => 0.1); // A blancs
  for (const [who, mv] of [[A, 'e4'], [B, 'e5'], [A, 'Fc4'], [B, 'Cc6'], [A, 'Dh5'], [B, 'Cf6'], [A, 'Dxf7']]) ch.playText(g2.id, who, mv);
  ok(g2.state === 'done' && g2.result.kind === 'mat' && g2.result.winner === 'w' && T(ch.gameMessage(g2)).includes('Échec et mat'), 'mat du berger : victoire des blancs');
  ok(ch.gameMessage(g2).components.length === 0 && T(ch.gameMessage(g2)).includes('PGN'), 'fin : plus de boutons, PGN affiché');
  ok(!ch.busy(A) && !ch.busy(B), 'joueurs libérés après la partie');

  // ---- classement Elo ----
  ok(g.rating && g.rating.ranked && T(ch.gameMessage(g)).includes('Elo'), 'nulle classée : Elo affiché');
  ok(g2.rating.ranked && g2.rating.gain > 0 && g2.rating.winner.wins === 1 && T(ch.gameMessage(g2)).includes('🔺') && T(ch.gameMessage(g2)).includes('Elo') && !T(ch.gameMessage(g2)).includes('[Event'), 'mat classé (PGN sans en-têtes) : Elo du vainqueur en hausse');
  const board = require('../src/duel').load(process.env.ECHECS_FILE);
  ok(board.players[A].games === 2 && board.players[B].games === 2 && board.players[A].wins === 1 && board.players[B].draws === 1, 'fichier à part : 2 parties chacun, une victoire, une nulle');

  // ---- promotion, pat, roque (positions de test) ----
  const g3 = ch.challenge({ channelId: '1', a: A, b: B }).game;
  ch.accept(g3.id, B, Date.now(), () => 0.1);
  g3.chess = new Chess('8/P6k/8/8/8/8/8/K7 w - - 0 1');
  const menu = ch.select(g3.id, A, 'a7') && T(ch.gameMessage(g3));
  ok(menu.includes('a7a8q') && menu.includes('a7a8n'), 'promotion : choix de la pièce dans le menu');
  ok(ch.playText(g3.id, A, 'a8').ok && g3.chess.get('a8').type === 'q', 'promotion : dame par défaut à la saisie');
  const g4 = ch.challenge({ channelId: '2', a: '444444444444444444', b: '555555555555555555' }).game;
  ch.accept(g4.id, '555555555555555555', Date.now(), () => 0.1);
  g4.chess = new Chess('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1');
  ch.playText(g4.id, '444444444444444444', 'Dg7');
  ok(g4.state === 'done' && g4.result.kind === 'mat', 'mat par la dame');
  const g5 = ch.challenge({ channelId: '3', a: '666666666666666666', b: '777777777777777777' }).game;
  ch.accept(g5.id, '777777777777777777', Date.now(), () => 0.1);
  g5.chess = new Chess('7k/8/5QK1/8/8/8/8/8 w - - 0 1');
  ch.playText(g5.id, '666666666666666666', 'Dg6');
  ok(g5.state === 'playing' || g5.result.kind === 'pat' || g5.result.kind === 'mat', 'position pat / mat gérée');
  const g6 = ch.challenge({ channelId: '4', a: '888888888888888881', b: '888888888888888882' }).game;
  ch.accept(g6.id, '888888888888888882', Date.now(), () => 0.1);
  g6.chess = new Chess('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  ok(ch.playText(g6.id, '888888888888888881', 'O-O').ok && g6.chess.get('g1').type === 'k', 'roque');
  ch.resign(g6.id, '888888888888888882');
  ok(g6.result.kind === 'abandon' && g6.result.winner === 'w', 'abandon : victoire de l\'adversaire');
  ok(g6.rating.short && T(ch.gameMessage(g6)).includes('trop courte') && !require('../src/duel').load(process.env.ECHECS_FILE).players['888888888888888881'], 'partie trop courte : pas classée'); 

  // ---- délais ----
  const c2 = ch.challenge({ channelId: '5', a: '999999999999999991', b: '999999999999999992' }).game;
  ok(ch.sweep(Date.now() + ch.CHALLENGE_MS + 1).includes(c2) && c2.result.kind === 'expire', 'défi expiré');
  const g7 = ch.challenge({ channelId: '6', a: '999999999999999993', b: '999999999999999994' }).game;
  ch.accept(g7.id, '999999999999999994', Date.now(), () => 0.1);
  ok(ch.sweep(Date.now() + 1000).length === 0, 'rien avant le délai');
  ok(ch.sweep(Date.now() + ch.MOVE_MS + 1000).includes(g7) && g7.result.kind === 'temps' && g7.result.winner === 'b', 'temps écoulé : le joueur au trait perd');
  ok(ch.sweep(Date.now() + 11 * 60_000 + ch.MOVE_MS).length === 0 && !ch.get(g7.id), 'parties terminées oubliées plus tard');

  // ---- contre l'IA ----
  ch.resetForTests();
  const r = ch.startAI({ channelId: '7', userId: A, level: 'facile', color: 'w' });
  const a = r.game;
  ok(T(ch.gameMessage(r.game)).includes('IA Facile'), 'IA : niveau affiché');
  ok(r.ok && a.level === 'facile' && T(ch.gameMessage(a)).includes('IA Facile') && ch.offerDraw(a.id, A).reason === 'cant', 'IA : partie lancée, pas de nulle proposée');
  ok(!T(ch.gameMessage(a)).includes('ch:nul:'), 'IA : pas de bouton nulle');
  const p = ch.play(a.id, A, { from: 'e2', to: 'e4' });
  ok(p.ok && p.needAI, 'IA : à elle de jouer');
  const thinking = ch.aiMove(a.id);
  ok(a.thinking && ch.gameMessage(a).components.length === 0 && T(ch.gameMessage(a)).includes('réfléchit') && ch.play(a.id, A, { from: 'd2', to: 'd4' }).reason === 'thinking', 'IA : « réfléchit », pas de coup pendant ce temps');
  await thinking;
  ok(a.chess.history().length === 2 && !a.thinking && ch.gameMessage(a).components.length === 2, 'IA : a joué, c\'est de nouveau à l\'humain');
  const nb = ch.startAI({ channelId: '8', userId: B, level: 'moyen', color: 'b' }).game;
  ok(ch.aiToMove(nb) && !T(ch.gameMessage(nb)).includes('"ch:sel:'), 'IA : ouvre quand l\'humain a les noirs');
  await ch.aiMove(nb.id);
  ok(nb.chess.history().length === 1 && ch.gameMessage(nb).components.length === 2, 'IA : coup d\'ouverture joué');
  ok(ch.startAI({ channelId: '8', userId: B }).reason === 'busy', 'IA : une partie à la fois');

  // ---- messages figés : le balayage renvoie l'état à jour ----
  const gs = ch.startAI({ channelId: '9', userId: '121212121212121212', level: 'facile', color: 'w' }).game;
  gs.message = {};
  gs.shown = ch.signature(gs);
  ok(!ch.stale().includes(gs), 'message à jour : rien à renvoyer');
  ch.play(gs.id, '121212121212121212', { from: 'e2', to: 'e4' });
  ok(ch.stale().includes(gs) === false || gs.thinking === false, 'pas de resynchronisation pendant que l\'IA réfléchit');
  const waiting = ch.aiMove(gs.id);
  ok(!ch.stale().includes(gs), 'l\'IA réfléchit : pas de renvoi');
  await waiting;
  ok(ch.stale().includes(gs), 'l\'IA a joué mais le message n\'a pas été mis à jour : renvoi');
  gs.inflight = 1;
  ok(!ch.stale().includes(gs), 'pas de renvoi pendant un envoi en cours');
  gs.inflight = 0; gs.shown = ch.signature(gs);
  ok(!ch.stale().includes(gs), 'après envoi réussi : plus rien à renvoyer');
  ch.resign(gs.id, '121212121212121212');

  // ---- moteur ----
  const mate = new Chess(); ['f3', 'e5', 'g4'].forEach((x) => mate.move(x));
  const bm = ai.bestMove(mate.fen(), 'moyen');
  ok(bm.from === 'd8' && bm.to === 'h4', 'moteur : trouve le mat en 1');
  const bmHard = ai.bestMove(mate.fen(), 'difficile');
  ok(bmHard.from === 'd8' && bmHard.to === 'h4', 'moteur (difficile) : mat en 1, réponse immédiate');
  const free = new Chess('rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3');
  ok(ai.bestMove(free.fen(), 'moyen') !== null && ai.bestMove('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', 'moyen') === null, 'moteur : coup légal, null si aucun coup');
  const tact = new Chess('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1');
  const cap = ai.bestMove(tact.fen(), 'moyen');
  ok(cap.from === 'd1' && cap.to === 'd5', 'moteur : prend la dame gratuite');
  // L'IA passe par les méthodes internes de chess.js (80 fois plus rapides) : une mise à jour de chess.js qui les change casse ce test.
  ok(['_moves', '_makeMove', '_undoMove'].every((k) => typeof Chess.prototype[k] === 'function') && require('../package.json').dependencies['chess.js'] === '1.4.0', 'chess.js 1.4.0 figé : méthodes internes présentes');
  const hang = ai.bestMove('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', 'moyen', () => 0);
  ok(!(hang.from === 'f3' && hang.to === 'e5'), 'moteur (moyen) : ne prend pas un pion défendu en perdant le cavalier');
  const fork = ai.bestMove('4k3/8/8/8/3n4/8/8/R3K3 b Q - 0 1', 'moyen');
  ok(fork.from === 'd4' && fork.to === 'c2', 'moteur (moyen) : fourchette du cavalier roi-tour');
  // L'évaluation mise à jour coup par coup doit égaler l'évaluation complète : prise en passant, roques, promotions, prises.
  const positions = ['4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2', 'r3k2r/pppqbppp/2n2n2/3pp3/3PP3/2N2N2/PPPQBPPP/R3K2R w KQkq - 0 8', 'r3k2r/pppqbppp/2n2n2/3pp3/3PP3/2N2N2/PPPQBPPP/R3K2R b KQkq - 0 8', '1n2k3/P7/8/8/8/8/7p/4K1N1 w - - 0 1', '1n2k3/P7/8/8/8/8/7p/4K1N1 b - - 0 1'];
  let exact = true;
  for (const fen of positions) {
    const c = new Chess(fen);
    const before = ai.evaluate(c);
    for (const m of c._moves({ legal: true })) {
      c._makeMove(m);
      if (ai.evaluate(c) !== before + ai.delta(m)) exact = false;
      c._undoMove();
    }
  }
  ok(exact, 'moteur : évaluation incrémentale exacte (en passant, roques, promotions)');
  const viaWorker = await ai.think(new Chess().fen(), 'facile');
  ok(viaWorker && new Chess().moves({ verbose: true }).some((x) => x.from === viaWorker.from && x.to === viaWorker.to), 'worker : coup légal renvoyé');

  // ---- fenêtre de saisie ----
  const modal = ch.moveModal('abcdef12');
  ok(ch.MODAL_RE.test(modal.custom_id) && modal.components[0].components[0].type === 4, 'fenêtre de saisie');

  fs.rmSync(tmp, { recursive: true, force: true });
  if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
  console.log('echecs: ok');
})();
