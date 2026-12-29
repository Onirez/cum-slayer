'use strict';
// /duel : ROY au vainqueur et au perdant, plafond par duo, déroulé d'une partie en salon, délais.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duel-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
require('../src/economy').useLocal({ bank: 1_000_000 });
const duel = require('../src/duel');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const T = (m) => `${m.content}\n${JSON.stringify(m.embeds)}`;
const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const play = (g, ma, mb, now = NOW) => { duel.move(g.id, g.a, ma, now); return duel.move(g.id, g.b, mb, now); };
function start(a, b, now = NOW) {
  const c = duel.challenge({ channelId: '5', a, b, now });
  duel.accept(c.game.id, b, now);
  return c.game;
}

// Une partie : A gagne 2-0
let g = start(A, B);
ok(duel.busy(A) && duel.busy(B), 'les deux joueurs sont occupés');
ok(duel.challenge({ channelId: '5', a: A, b: C, now: NOW }).reason === 'busy', 'pas deux duels en même temps');
ok(duel.challenge({ channelId: '5', a: C, b: C, now: NOW }).reason === 'self', 'pas de duel contre soi-même');
ok(duel.move(g.id, C, 'p', NOW).reason === 'not_player', "un tiers ne peut pas jouer");
ok(duel.move(g.id, A, 'x', NOW).reason === 'bad_move', 'coup invalide refusé');
ok(duel.move(g.id, A, 'p', NOW).status === 'waiting', 'premier coup : attente');
ok(duel.move(g.id, A, 'f', NOW).reason === 'already', 'on ne rejoue pas dans la même manche');
let r = duel.move(g.id, B, 'c', NOW);
ok(r.status === 'round' && r.roundWinner === A && g.score[A] === 1, 'pierre bat ciseaux : manche à A');
r = play(g, 'f', 'p');
ok(r.status === 'done' && r.winner === A && r.loser === B, 'A gagne 2-0');
ok(r.result.paid && r.result.rewards.w.amount === 100 && r.result.rewards.l.amount === 20, 'récompense : 100 au vainqueur, 20 au perdant');
ok(!duel.busy(A) && !duel.busy(B), 'joueurs libérés');
const msg = duel.afterMove(r);
ok(T(msg).includes('+100') && !/Elo/.test(T(msg)) && msg.embeds.length === 1 && msg.content === '' && msg.allowed_mentions.parse.length === 0, 'message final : embed avec le gain, sans ping');
const againId = msg.components[0].components[0].custom_id;
ok(againId === `duel:again:${g.id}` && duel.BUTTON_RE.test(againId), 'message final : bouton Rejouer');
// Rejouer : un des deux joueurs redéfie l'autre (qui doit accepter), une seule fois, pendant 30 min.
ok(duel.rematch(g.id, C, NOW).reason === 'not_player' && duel.rematch(g.id, A, NOW + 31 * 60_000).reason === 'gone', 'rejouer : seulement les joueurs, et pas après 30 min');
const re = duel.rematch(g.id, B, NOW);
ok(re.ok && re.game.a === B && re.game.b === A && re.game.state === 'pending' && duel.rematch(g.id, A, NOW).reason === 'gone', 'rejouer : nouveau défi de B à A, une seule fois');
duel.refuse(re.game.id, A);

// Égalité : on rejoue, puis B gagne 2-1
g = start(B, A);
ok(play(g, 'p', 'p').status === 'tie' && g.rounds === 2, 'égalité : la manche est rejouée');
play(g, 'p', 'c'); // B gagne
play(g, 'c', 'p'); // A gagne (A est g.b)
r = play(g, 'f', 'p');
ok(r.status === 'done' && r.winner === B, 'B gagne 2-1 après égalité');

// Plafond par duo : 7 duels récompensés par jour (2 déjà joués par A et B plus haut)
const cap = require('../src/ranked').PAIR_PER_DAY;
for (let i = 2; i < cap; i++) {
  g = start(A, B); play(g, 'p', 'c'); r = play(g, 'p', 'c');
  ok(r.result.paid, `le duel n°${i + 1} du jour est encore récompensé`);
}
g = start(A, B); play(g, 'p', 'c'); r = play(g, 'p', 'c');
ok(r.status === 'done' && r.result.paid === false && T(duel.afterMove(r)).includes('pas de récompense'), `le duel n°${cap + 1} du jour entre le même duo ne rapporte rien`);

// Trop de manches nulles
g = start(A, C);
let last; for (let i = 0; i < duel.MAX_ROUNDS; i++) last = play(g, 'p', 'p');
ok(last.status === 'draw' && !duel.busy(A), 'trop de nulles : duel annulé');
ok(duel.afterMove(last).components[0].components[0].custom_id === `duel:again:${g.id}`, 'duel annulé : bouton Rejouer');

// Défi : refus et expiration
const c = duel.challenge({ channelId: '5', a: A, b: C, now: NOW });
ok(duel.accept(c.game.id, A, NOW).reason === 'not_target', "seul le défié peut accepter");
ok(duel.refuse(c.game.id, C).ok && !duel.busy(A), 'refus : libère les joueurs');
const cx = duel.challenge({ channelId: '5', a: A, b: C, now: NOW });
const cancel = duel.refuse(cx.game.id, A);
ok(cancel.ok && cancel.cancelled && !duel.busy(C) && T(duel.declinedMessage(cx.game, Math.random, true)).includes('retire son défi'), 'le défieur peut retirer son défi');
ok(duel.refuse(duel.challenge({ channelId: '5', a: A, b: C, now: NOW }).game.id, '777777777777777777').reason === 'not_target' && duel.refuse([...'x'].join(), C).reason === 'gone', 'un tiers ne peut ni refuser ni annuler');
duel.resetForTests();
duel.challenge({ channelId: '5', a: A, b: C, now: NOW });
ok(duel.sweep(NOW + 1000).length === 0, 'défi encore valide');
let s = duel.sweep(NOW + 121_000);
ok(s.length === 1 && s[0].kind === 'expired' && !duel.busy(A), 'défi sans réponse : expire');
ok(T(duel.sweepMessage(s[0])).includes(`<@${C}>`) && duel.sweepMessage(s[0]).content === '', 'message de défi expiré');

// Délai de manche : forfait, ou annulation si personne ne joue
g = start(A, C);
duel.move(g.id, A, 'p', NOW);
s = duel.sweep(NOW + 91_000);
ok(s.length === 1 && s[0].kind === 'forfeit' && s[0].winner === A && s[0].result.paid, "un seul a joué : l'autre perd par forfait");
start(A, C);
s = duel.sweep(NOW + 91_000);
ok(s.length === 1 && s[0].kind === 'cancelled', 'personne ne joue : annulé');

const ch = duel.challengeMessage(duel.challenge({ channelId: '5', a: C, b: B, now: NOW + 1e9 }).game);
ok(ch.embeds.length === 1 && ch.embeds[0].description.includes(`<@${B}>`) && ch.content.includes(`<@${B}>`), 'le défi est un embed et mentionne le défié');
ok(/premier à \*\*2\*\* manches/.test(ch.embeds[0].description) && ch.embeds[0].description.startsWith(`## <@${C}>`) && ch.embeds[0].description.includes('<t:') && ch.components[0].components.length === 2, 'défi : face à face, règle, délai + boutons Accepter/Refuser');
ok(ch.allowed_mentions.users.length === 1 && ch.allowed_mentions.users[0] === B, 'seul le défié est notifié');
const chId = ch.components[0].components[0].custom_id.split(':')[2];
duel.accept(chId, B, NOW + 1e9);
const rm = duel.roundMessage(duel.get(chId));
ok(rm.content === '' && rm.embeds[0].title.includes('Manche 1') && rm.components[0].components.length === 3, 'après acceptation : le ping est retiré, manche 1 avec trois coups');
ok(T(rm).includes('pas encore joué') && !T(rm).includes('a joué'), 'statut des joueurs : personne n\'a joué');
duel.sweep(NOW + 2e9);

// Noms en gras, historique des manches visible, une seule mention (le défi)
const gn = duel.challenge({ channelId: '5', a: A, b: B, names: { [A]: 'Alice', [B]: 'Bob' }, now: NOW + 3e9 }).game;
duel.accept(gn.id, B, NOW + 3e9);
let rn = play(gn, 'p', 'c', NOW + 3e9);
let txt = T(duel.afterMove(rn));
ok(txt.includes('Dernière manche') && txt.includes('Alice') && txt.includes('Bob') && !txt.includes('<@'), 'manche 1 : historique, noms, aucune mention');
rn = play(gn, 'f', 'p', NOW + 3e9);
txt = T(duel.afterMove(rn));
ok(rn.status === 'done' && txt.includes('remporte le duel') && txt.includes('`1`') && txt.includes('`2`') && !txt.includes('<@'), 'fin : les deux manches sont listées, aucune mention');
duel.sweep(NOW + 4e9);

// La note de la manche précédente reste affichée quand un joueur joue (mise à jour « a joué »)
const gt = duel.challenge({ channelId: '5', a: A, b: C, names: { [A]: 'Alice', [C]: 'Carl' }, now: NOW + 7e9 }).game;
duel.accept(gt.id, C, NOW + 7e9);
const tie = play(gt, 'p', 'p', NOW + 7e9);
const tieMsg = T(duel.afterMove(tie));
duel.move(gt.id, A, 'p', NOW + 7e9);
const waitMsg = T(duel.roundMessage(gt));
ok(tieMsg.includes('Égalité') || tieMsg.includes('refais') || tieMsg.includes('originalité'), 'note de la manche nulle affichée');
ok(waitMsg.includes('a joué') && waitMsg.includes('Dernière manche') && /> \S/.test(JSON.parse(JSON.stringify(duel.roundMessage(gt))).embeds[0].description.split('\n').filter((l) => l.startsWith('>')).pop() || ''), 'la note reste après « a joué »');
duel.sweep(NOW + 8e9);

// Boutons et commande
const gs = duel.challenge({ channelId: '5', a: A, b: C, now: NOW + 5e9 }).game;
duel.accept(gs.id, C, NOW + 5e9); duel.move(gs.id, A, 'p', NOW + 5e9);
const st = T(duel.roundMessage(gs));
ok(st.includes('a joué') && st.includes('pas encore joué') && st.includes('on attend') && !st.includes('Pierre'), "un seul a joué : statut visible, coup secret");
duel.sweep(NOW + 6e9);
g = start(A, C);
const ids = [...duel.roundMessage(g).components[0].components.map((x) => x.custom_id), ...duel.challengeMessage(g).components[0].components.map((x) => x.custom_id)];
ok(ids.length === 5 && ids.every((x) => duel.BUTTON_RE.test(x)), 'identifiants de boutons conformes');
const cmd = duel.commandPayload();
ok(cmd.name === 'pfc' && cmd.dm_permission === false && cmd.options.map((o) => o.name).join() === 'membre,mise' && cmd.options[0].required && cmd.options[1].min_value === 10 && cmd.options[1].description.length <= 100, 'commande de salon uniquement (pas de DM)');
const solo = require('../src/echecs').commandPayload();
ok(solo.name === 'echecs' && !solo.options[0].required && require('../src/puissance4').commandPayload().name === 'puissance4', '/echecs et /puissance4 : membre facultatif (vide = IA)');
const panel = duel.aiPanel('echecs', C, 'difficile', 'b');
const chosen = panel.components.flatMap((r) => r.components);
ok(chosen.filter((x) => x.custom_id).every((x) => duel.AI_RE.test(x.custom_id)) && new Set(chosen.map((x) => x.custom_id || x.url)).size === chosen.length && chosen.filter((x) => x.style === 1).map((x) => x.label).join() === 'Difficile,Noirs', 'panneau IA : identifiants uniques, choix marqués');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('duel: ok');
