'use strict';
// Qui a dit ça ? : choix des citations (opt-out, protégés, messages courts, liens, mentions, récents, sensibles, salons privés
// exclus), manches, bonne et mauvaise réponse, l'auteur ne répond pas, délais, points et ROY, partie solo, rejouer.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quiadit-'));
process.env.USERMEM_DIR = path.join(tmp, 'users');
process.env.PROTECTED_FILE = path.join(tmp, 'protected.json');
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.PARTY_SCORES_FILE = path.join(tmp, 'party.json');
const usermem = require('../src/usermem');
const protege = require('../src/protege');
const eco = require('../src/economy');
let cash = eco.useLocal({ bank: 1_000_000 });
const quiadit = require('../src/quiadit');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const NOW = Date.parse('2026-12-22T12:00:00Z');
const DAY = 24 * 3600 * 1000;
const id = (n) => String(n).repeat(18);
const [A, B, C, D, P, O, N] = [1, 2, 3, 4, 5, 6, 7].map(id);
const SAY = 'franchement ce serveur part complètement en vrille ce soir';
fs.mkdirSync(process.env.USERMEM_DIR, { recursive: true });
let seq = 0;
function log(user, entries) {
  fs.writeFileSync(usermem.logPath(user), entries.map((e) => JSON.stringify({ m: String(++seq), t: NOW - 3 * DAY, ch: 'pub', ...e })).join('\n') + '\n');
}
for (const u of [A, B, C, D]) log(u, [{ c: `${SAY} dit ${u.slice(0, 1)}` }]);
log(P, [{ c: `${SAY} protégé` }]);
log(O, [{ c: `${SAY} opt-out` }]);
protege.add(P, A, NOW);
usermem.setOptout(O, true);
const canQuote = (ch) => ch === 'pub';
const members = [A, B, C, D, P, O, N].map((u) => ({ id: u, name: `Membre ${u.slice(0, 1)}` }));

// Messages citables
const e = (c, extra = {}) => ({ c, t: NOW - 3 * DAY, ch: 'pub', ...extra });
ok(quiadit.quotable(e(SAY), canQuote, NOW), 'message ordinaire citable');
ok(!quiadit.quotable(e('mdr ok'), canQuote, NOW), 'message trop court exclu');
ok(!quiadit.quotable(e(`${SAY} https://exemple.fr`), canQuote, NOW), 'lien exclu');
ok(!quiadit.quotable(e(`${SAY} <@123456789012345678>`), canQuote, NOW) && !quiadit.quotable(e(`${SAY} @everyone`), canQuote, NOW), 'mention exclue');
ok(!quiadit.quotable(e(`@cûm slayer ${SAY}`), canQuote, NOW) && !quiadit.quotable(e(`${SAY} @Gaëtan`), canQuote, NOW), 'mention gardée en mémoire sous la forme « @nom » exclue');
ok(!quiadit.quotable(e(SAY, { t: NOW - 3600_000 }), canQuote, NOW), 'message de moins d\'un jour exclu');
ok(!quiadit.quotable(e(`${SAY} mon mot de passe est poulet`), canQuote, NOW), 'donnée sensible exclue');
ok(!quiadit.quotable(e(`${SAY} [2 pièce(s) jointe(s)]`), canQuote, NOW), 'pièce jointe exclue');
ok(!quiadit.quotable(e(SAY, { ch: 'prive' }), canQuote, NOW), 'salon que @everyone ne lit pas exclu');
ok(!quiadit.quotable(e(SAY, { b: true }), canQuote, NOW) && !quiadit.quotable(e('x'.repeat(300)), canQuote, NOW), 'bot et pavé exclus');

// Membres citables : mémoire de messages, ni protégé, ni opt-out, noms uniques.
const el = quiadit.eligible(members).map((m) => m.id);
ok(el.join() === [A, B, C, D].join(), 'protégé, opt-out et membre sans mémoire exclus');
ok(quiadit.eligible([{ id: A, name: 'Pareil' }, { id: B, name: 'pareil' }]).length === 1, 'deux membres au même nom : un seul');

// Lancement
ok(quiadit.start({ channelId: 'c1', hostId: A, members: members.slice(0, 1), canQuote, now: NOW }).reason === 'few', 'moins de 2 membres citables : refus');
ok(quiadit.start({ channelId: 'c1', hostId: A, members, canQuote: () => false, now: NOW }).reason === 'empty', 'aucune citation : refus');
let g = quiadit.start({ channelId: 'c1', hostId: A, members, rounds: 3, canQuote, now: NOW }).game;
ok(g && g.rounds.length === 3 && new Set(g.rounds.map((r) => r.authorId)).size === 3, '3 manches, 3 auteurs différents');
ok(g.rounds.every((r) => [A, B, C, D].includes(r.authorId) && r.choices.length === 4 && r.choices.some((c) => c.id === r.authorId) && new Set(r.choices.map((c) => c.id)).size === 4), '4 noms dont l\'auteur, jamais un protégé ni un opt-out');
ok(g.rounds.every((r) => r.quote.endsWith(`dit ${r.authorId.slice(0, 1)}`)), 'la citation vient bien de son auteur');
ok(quiadit.start({ channelId: 'c1', hostId: B, members, canQuote, now: NOW }).reason === 'busy', 'une partie à la fois par salon');
const big = quiadit.start({ channelId: 'c9', hostId: B, members, rounds: 10, canQuote, now: NOW }).game;
ok(big.rounds.length === 4, 'pas plus de manches que de citations');

// Réponses
let r0 = g.rounds[0];
const right = r0.choices.findIndex((c) => c.id === r0.authorId);
const wrong = r0.choices.findIndex((c) => c.id !== r0.authorId);
const outsider = [A, B, C, D].find((u) => u !== r0.authorId);
const other = [A, B, C, D].find((u) => u !== r0.authorId && u !== outsider);
ok(quiadit.answer(g.id, r0.authorId, 0, right, NOW).reason === 'self', 'l\'auteur ne peut pas répondre');
ok(quiadit.answer(g.id, outsider, 1, right, NOW).reason === 'late', 'bouton d\'une autre manche refusé');
let res = quiadit.answer(g.id, outsider, 0, wrong, NOW);
ok(res.ok && !res.correct && g.dirty && quiadit.answer(g.id, outsider, 0, right, NOW).reason === 'once', 'mauvaise réponse : plus de réponse pour cette manche, message à mettre à jour');
ok(new RegExp(`❌ Raté : <@${outsider}>`).test(quiadit.gameMessage(g).embeds[0].description), 'les ratés s\'affichent dans le message');
let m = quiadit.gameMessage(g);
ok(m.embeds[0].description.startsWith(`> ${r0.quote}`) && m.components[0].components.every((b, k) => b.custom_id === `qd:a:${g.id}:0:${k}` && !b.disabled), 'manche : citation et 4 boutons');
res = quiadit.answer(g.id, other, 0, right, NOW + 2000);
ok(res.correct && g.state === 'reveal' && g.scores.get(other) === 1 && r0.winner === other, 'bonne réponse : manche gagnée');
m = quiadit.gameMessage(g, () => 0);
ok(new RegExp(`<@${other}> a trouvé`).test(m.embeds[0].description) && m.components[0].components[right].style === 3 && m.components[0].components.every((b) => b.disabled), 'réponse dévoilée, bon nom en vert');
ok(quiadit.answer(g.id, outsider, 0, right, NOW + 2100).reason === 'late', 'manche déjà gagnée');

// Délais : manche suivante, manche sans gagnant, fin.
g.dirty = false;
quiadit.sweep(NOW + 2000 + quiadit.REVEAL_MS);
ok(g.index === 1 && g.state === 'playing', 'manche suivante après 4 s');
const t1 = NOW + 2000 + quiadit.REVEAL_MS;
quiadit.sweep(t1 + quiadit.ROUND_MS);
ok(g.state === 'reveal' && g.rounds[1].winner === null && /Personne n'a trouvé/.test(quiadit.gameMessage(g).embeds[0].description), 'manche sans gagnant : réponse dévoilée');
const t2 = t1 + quiadit.ROUND_MS + quiadit.REVEAL_MS;
quiadit.sweep(t2);
const r2 = g.rounds[2];
quiadit.answer(g.id, [A, B, C, D].find((u) => u !== r2.authorId), 2, r2.choices.findIndex((c) => c.id === r2.authorId), t2 + 1000);
quiadit.sweep(t2 + 1000 + quiadit.REVEAL_MS);
ok(g.state === 'done' && g.result.counted && g.result.players >= 2, 'fin de partie après la dernière manche');
const total = [...g.result.awards.values()].reduce((s, a) => s + a.roy, 0);
ok(total === 2 * quiadit.WIN_ROY && g.result.ranking.reduce((s, p) => s + p.points, 0) === 2, '20 ROY et 1 point par manche gagnée');
m = quiadit.resultMessage(g);
ok(/résultats/.test(m.embeds[0].title) && /🏅 Classement : /.test(m.embeds[0].description) && m.components[0].components[0].custom_id === `qd:again:${g.id}` && m.allowed_mentions.parse.length === 0, 'résultats, classement, rejouer, aucun ping');

// Rejouer, partie solo
const again = quiadit.again(g.id, B, { members, canQuote, now: NOW + DAY });
ok(again.ok && again.game.channelId === 'c1' && again.game.rounds.length === 3, 'rejouer : même salon, même nombre de manches');
const s = again.game;
const balance = eco.balance(B);
for (let i = 0; i < s.rounds.length; i++) {
  const r = s.rounds[i];
  const solo = r.authorId === B ? null : r.choices.findIndex((c) => c.id === r.authorId);
  if (solo !== null) quiadit.answer(s.id, B, i, solo, NOW + DAY);
  quiadit.sweep(s.deadline); quiadit.sweep(s.deadline);
}
ok(s.state === 'done' && !s.result.counted && eco.balance(B) === balance && /Partie solo/.test(quiadit.resultMessage(s).embeds[0].description), 'partie solo : ni point ni ROY');
ok(quiadit.commandPayload().name === 'qui-a-dit' && quiadit.commandPayload().options[0].max_value === quiadit.MAX_ROUNDS, 'commande /qui-a-dit');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('ok qui-a-dit');
