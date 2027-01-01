'use strict';
const { classic } = require('./v2-view');
// /chaos : règles (familles, symboles, cartes d'action, cumul, « Dernière ! », pioche), mises et pot, délais, puis une partie
// par les boutons Discord.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chaos-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.USERMEM_DIR = path.join(tmp, 'users');
const eco = require('../src/economy');
const chaos = require('../src/chaos');
const { createSlash } = require('../src/slash_handlers');

const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333';
const NOW = Date.parse('2026-12-25T12:00:00Z');

function reset() { chaos.resetForTests(); fs.rmSync(process.env.ECONOMY_FILE, { force: true }); eco.useLocal({ bank: 100_000 }); }
// Table lancée, mains et dessus imposés.
function table(hands, { top = 'j5', stake = 0, ids = [A, B, C].slice(0, hands.length) } = {}) {
  reset();
  const g = chaos.join({ channelId: 'c', userId: ids[0], stake, now: NOW }).game;
  for (const id of ids.slice(1)) chaos.join({ channelId: 'c', userId: id, now: NOW });
  chaos.start(g.id, ids[0], NOW);
  g.seats.forEach((p, i) => { p.hand = [...hands[i]]; });
  g.lastAction = null; // la carte de départ, tirée au hasard, ne doit pas passer pour une carte d'une main
  g.pile = [top]; g.family = chaos.familyOf(top); g.deck = ['r1', 'r2', 'r3', 'r4', 'r6', 'r7', 'r8', 'r9'];
  return g;
}
const hand = (g, i) => g.seats[i].hand.join();

// ---------- paquet ----------
const deck = chaos.newDeck();
assert.equal(deck.length, 106);
assert.deepEqual([...new Set(deck)].sort(), [...chaos.CARD_KEYS].sort());
for (const key of chaos.EMOJI_KEYS) assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'chaos-emojis', `${key}.png`)) && /^[a-z0-9_]{2,32}$/.test(key), `image ${key}`);

// Les images partent avec le déploiement (png pour les emojis, svg pour le site).
const ignore = fs.readFileSync(path.join(__dirname, '..', '.dockerignore'), 'utf8');
for (const ext of ['png', 'svg']) assert.ok(ignore.includes(`!assets/chaos-emojis/*.${ext}`), `.dockerignore laisse passer les ${ext} de Chaos`);

// Discord refuse toute la commande au-delà de 100 caractères par description.
const cmdDef = chaos.commandPayload();
for (const x of [cmdDef, ...cmdDef.options]) assert.ok(x.description.length <= 100, `description de ${x.name} trop longue`);

// ---------- table ----------
reset();
let r = chaos.join({ channelId: 'c', userId: A, stake: 200, now: NOW });
assert.ok(r.ok && r.created && eco.balance(A) === 800);
assert.equal(chaos.join({ channelId: 'c', userId: A }).reason, 'seated');
assert.equal(chaos.join({ channelId: 'c', userId: B, stake: 300 }).reason, 'other_stake');
assert.equal(chaos.join({ channelId: 'c', userId: B, stake: 5 }).reason, 'stake');
assert.equal(chaos.start(r.game.id, A).reason, 'alone');
assert.ok(chaos.join({ channelId: 'c', userId: B }).ok && eco.balance(B) === 800);
assert.equal(chaos.start(r.game.id, B).reason, 'not_host');
assert.ok(chaos.start(r.game.id, A, NOW).ok);
assert.ok(r.game.seats.every((p) => p.hand.length === 7) && chaos.isNumber(r.game.pile[0]));
assert.equal(chaos.join({ channelId: 'c', userId: C }).reason, 'started');
// Quitter avant la donne rend la mise ; une table seule se ferme au bout du délai.
reset();
r = chaos.join({ channelId: 'c', userId: A, stake: 100, now: NOW });
chaos.sweep(NOW + chaos.LOBBY_MS);
assert.ok(r.game.state === 'done' && !r.game.result && eco.balance(A) === 1000);

// ---------- poser ----------
let g = table([['j2', 'b5', 'r1', 'joker', 'v9'], ['j1', 'j3']]);
assert.deepEqual(chaos.choices(g, A), ['j2', 'b5', 'joker']);
assert.deepEqual(chaos.choices(g, B), []);
assert.equal(chaos.play(g.id, B, 'j1').reason, 'not_turn');
assert.equal(chaos.play(g.id, A, 'r1').reason, 'card');
assert.equal(chaos.play(g.id, A, 'joker').reason, 'family');
assert.ok(chaos.play(g.id, A, 'joker', { pick: 'v' }).ok && g.family === 'v' && g.turn === 1);
assert.ok(chaos.draw(g.id, B).ok, 'rien à poser : on pioche');

// Plusieurs chiffres identiques d'un coup : la carte cliquée reste au-dessus.
g = table([['j5', 'b5', 'r5', 'v1'], ['j1', 'j3']]);
chaos.play(g.id, A, 'b5', { all: true });
assert.ok(hand(g, 0) === 'v1' && g.pile.at(-1) === 'b5' && g.family === 'b' && g.shout.id === A);

// Gel : le suivant passe. Retour : le sens change (à deux, on rejoue).
g = table([['jgel', 'j1'], ['j2', 'j3'], ['j4', 'j6']]);
chaos.play(g.id, A, 'jgel');
assert.equal(g.turn, 2);
g = table([['jret', 'j1'], ['j2', 'j3'], ['j4', 'j6']]);
chaos.play(g.id, A, 'jret');
assert.ok(g.turn === 2 && g.dir === -1);
g = table([['jret', 'j1'], ['j2', 'j3']]);
chaos.play(g.id, A, 'jret');
assert.equal(g.turn, 0);

// Gifle et Bombe se cumulent ; pas de Gifle sur une Bombe ; sinon on encaisse tout.
g = table([['jgif', 'j1'], ['bgif', 'j3'], ['bombe', 'rgif', 'j6']]);
chaos.play(g.id, A, 'jgif');
assert.deepEqual(chaos.choices(g, B), ['bgif']);
chaos.play(g.id, B, 'bgif');
chaos.play(g.id, C, 'bombe', { pick: 'r' });
assert.ok(g.pending === 8 && g.turn === 0 && chaos.choices(g, A).length === 0);
chaos.draw(g.id, A);
assert.ok(g.seats[0].hand.length === 9 && g.pending === 0 && g.turn === 1);
g = table([['bombe', 'j1'], ['bgif', 'j3']]);
chaos.play(g.id, A, 'bombe', { pick: 'b' });
assert.deepEqual(chaos.choices(g, B), []);

// Troc : les mains changent de place.
g = table([['troc', 'j1', 'j2', 'j3'], ['b9']]);
assert.equal(chaos.play(g.id, A, 'troc').reason, 'target');
chaos.play(g.id, A, 'troc', { pick: B });
assert.ok(hand(g, 0) === 'b9' && hand(g, 1) === 'j1,j2,j3' && g.family === 'j' && g.shout.id === A);

// Piocher une carte jouable : on la pose ou on la garde, rien d'autre.
g = table([['b1', 'b2'], ['j1', 'j3']]);
g.deck = ['j9'];
chaos.draw(g.id, A);
assert.ok(g.turn === 0 && g.drawn === 'j9');
assert.deepEqual(chaos.choices(g, A), ['j9']);
assert.equal(chaos.draw(g.id, A).reason, 'drawn');
chaos.pass(g.id, A);
assert.ok(g.turn === 1 && g.drawn === null);
// Pioche vide : la défausse est rebattue, sauf le dessus.
g = table([['b1'], ['j1', 'j3']]);
g.deck = []; g.pile = ['v2', 'v3', 'j5'];
chaos.draw(g.id, A);
assert.ok(g.seats[0].hand.length === 2 && g.pile.join() === 'j5');

// « Dernière ! » : le joueur se protège, un autre le contre, un spectateur ne fait rien.
g = table([['j2', 'b9'], ['j1', 'j3']]);
chaos.play(g.id, A, 'j2');
assert.equal(chaos.shout(g.id, C).reason, 'not_player');
chaos.shout(g.id, A);
assert.ok(g.seats[0].hand.length === 1 && !g.shout);
g = table([['j2', 'b9'], ['j1', 'j3']]);
chaos.play(g.id, A, 'j2');
chaos.shout(g.id, B);
assert.ok(g.seats[0].hand.length === 3 && !g.shout);

// Trop tôt : bloqué 5 s, même si l'occasion arrive ; un clic juste après qu'elle est passée n'est pas puni.
g = table([['j2', 'b9'], ['j1', 'j3']]);
assert.equal(chaos.shout(g.id, B, NOW).reason, 'early');
chaos.play(g.id, A, 'j2', {}, NOW + 1000);
assert.equal(chaos.shout(g.id, B, NOW + 2000).reason, 'locked');
assert.ok(chaos.shout(g.id, A, NOW + 2000).ok);
assert.equal(chaos.shout(g.id, A, NOW + 3000).reason, 'late');
assert.ok(chaos.shout(g.id, B, NOW + 6000).reason === 'early' && g.seats[0].hand.length === 1);

// ---------- fin, pot et banque ----------
g = table([['j2'], ['b1', 'b3'], ['b4']], { stake: 100 });
const bank = eco.bank();
chaos.play(g.id, A, 'j2');
assert.ok(g.state === 'done' && g.result.winner === A && g.result.pot === 285 && g.result.fee === 15);
assert.deepEqual([eco.balance(A), eco.balance(B), eco.bank() - bank], [1185, 900, 15]); // la banque ne garde que la commission
assert.deepEqual([eco.casinoOf(A).chaos.net, eco.casinoOf(B).chaos.net], [185, -100]);
// Abandon en pleine partie : la mise reste dans le pot.
g = table([['j2', 'j3'], ['b1', 'b3'], ['b4']], { stake: 100 });
chaos.quit(g.id, A);
assert.ok(g.state === 'play' && g.seats.length === 2 && g.seats[g.turn].id === B && eco.balance(A) === 900);
chaos.quit(g.id, C);
assert.ok(g.state === 'done' && g.result.winner === B && g.result.why === 'alone' && eco.balance(B) === 1185);
const total = g.result.pot + (g.result.reward.rewards?.[B] || 0);
assert.ok(JSON.stringify(chaos.gameMessage(g)).replace(/\u202f/g, ' ').includes(`# +${total} ROY`), 'fin : pot et récompense réunis en gros');
// Tours laissés passer : pioche automatique, puis exclusion au troisième.
g = table([['b1', 'b2'], ['b3', 'b4']], { stake: 100 });
let at;
for (let i = 0; i < 8 && g.state === 'play'; i++) { at = g.deadline; chaos.sweep(at); }
assert.ok(g.state === 'done' && g.result.why === 'alone', 'un joueur absent finit par sortir');

// ---------- récompense de la banque, comme aux duels, même sans mise ----------
const full = () => { const t = table([['j2', 'j4', 'b9'], ['j1', 'j3', 'b8'], ['v4', 'v6']]); fs.rmSync(path.join(tmp, 'rewards.json'), { force: true }); return t; };
const finishOne = (t) => { for (const [id, c] of [[A, 'j2'], [B, 'j1'], [C, null], [A, 'j4'], [B, 'j3']]) { if (c) chaos.play(t.id, id, c); else chaos.draw(t.id, id); } t.seats[0].hand = ['j7']; t.turn = 0; chaos.play(t.id, A, 'j7'); };
g = full();
eco.useLocal({ bank: 200_000 }); // sous 100 000, les récompenses baissent en proportion
finishOne(g);
assert.deepEqual(g.result.reward, { paid: true, rewards: { [A]: 100, [B]: 20, [C]: 20 } });
assert.deepEqual([eco.balance(A), eco.balance(B), eco.balance(C)], [1100, 1020, 1020]);
const shown = JSON.stringify(chaos.gameMessage(g)).replace(/\u202f/g, ' ');
assert.ok(shown.includes(`<@${A}> gagne`) && shown.includes('# +100 ROY') && shown.includes(`<@${B}> **+20** ROY de récompense`), shown);
// Une partie finie au premier coup, ou avec des joueurs qui n'ont rien joué : rien.
g = table([['j2'], ['b1', 'b3']]);
chaos.play(g.id, A, 'j2');
assert.deepEqual([g.result.reward, eco.balance(A), eco.balance(B)], [{ short: true }, 1000, 1000]);
g = table([['b1', 'b2'], ['b3', 'b4']]);
for (let i = 0; i < 8 && g.state === 'play'; i++) chaos.sweep(g.deadline);
assert.deepEqual(g.result.reward, { short: true }, 'les tours passés au délai ne comptent pas');

// ---------- messages : la main n'est montrée qu'à son joueur ----------
g = table([['j2', 'joker'], ['b1', 'b3']]);
const pub = JSON.stringify(chaos.gameMessage(g));
assert.ok(!pub.includes('Or 2') && !pub.includes('Turquoise 1') && pub.includes('cx:hand:') && !pub.includes('cx:play:'));
assert.ok(chaos.handMessage(g.id, C) === null);
const mine = chaos.handMessage(g.id, A);
assert.ok(mine.components.flatMap((x) => x.components).every((b) => chaos.BUTTON_RE.test(b.custom_id)));
assert.deepEqual(chaos.handMessage(g.id, B).components.flatMap((x) => x.components).map((b) => b.custom_id), [`cx:shout:${g.id}`], 'hors de son tour : seulement « Dernière ! »');
assert.deepEqual(chaos.quitMessage(g).components[0].components.map((b) => b.custom_id), [`cx:leave:${g.id}`, `cx:stay:${g.id}`]);
assert.ok(chaos.handMessage(g.id, A, { ask: 'joker' }).components[0].components.length === 4);

// ---------- par les boutons Discord ----------
(async () => {
  // ---------- sur le site : la même table, sans les cartes des autres ----------
  reset();
  const { createCasino } = require('../site/casino');
  const posted = []; const synced = [];
  const casino = createCasino({ discord: { post: (jeu) => posted.push(jeu), sync: (jeu) => synced.push(jeu) } });
  const alice = { id: A, name: 'Alice' }; const bob = { id: B, name: 'Bob' };
  const act = (user, action, more = {}) => casino.act(user, { jeu: 'chaos', action, ...more });
  let s = await act(alice, 'jouer', { mise: '100' });
  assert.ok(s.ok && s.game.state === 'wait' && posted.join() === 'chaos' && s.me.balance === 900, 'table ouverte sur le site, publiée sur Discord');
  const id = s.game.id;
  await act(bob, 'jouer');
  s = await act(alice, 'lancer', { id });
  assert.ok(s.game.state === 'play' && s.game.hand.length === 7 && s.game.seats.every((p) => p.cards === 7 && !p.hand) && !('deck' in s.game));
  const table = chaos.get(id);
  table.seats[0].hand = ['j2', 'j3']; table.seats[1].hand = ['r9', 'r9']; table.pile = ['j5']; table.family = 'j';
  s = await act(bob, 'etat');
  assert.ok(s.game.hand.join() === 'r9,r9' && !JSON.stringify({ ...s.game, drop: null }).includes('j3'), 'chacun ne reçoit que sa main');
  assert.equal((await act(bob, 'poser', { id, carte: 'r9' })).error, 'Ce n’est pas ton tour.');
  assert.ok(!(await act(alice, 'poser', { id, carte: 'constructor' })).ok && !(await act(alice, 'toString', { id })).ok);
  s = await act(alice, 'poser', { id, carte: 'j2' });
  assert.ok(s.ok && s.game.shout.id === A && synced.includes('chaos'));
  s = await act(bob, 'crier', { id });
  assert.ok(s.ok && s.game.hand.length === 2 && table.seats[0].hand.length === 3, 'contré : +2');

  reset();
  require('../src/slash').resetLimitsForTests();
  const client = new EventEmitter();
  client.user = { id: '999' };
  const noop = () => {};
  createSlash({
    client, log: noop, allowedGuilds: new Set(['1']), rafaleState: {}, webhookConfigured: () => false, postWebhook: noop,
    modelSwitch: { isActive: () => false }, channelInAgents: () => false, USERMEM_AUTHOR_LIMIT: 1, USERMEM_OTHER_LIMIT: 1, USERMEM_HINT: '',
    USERMEM_ENABLED: false, RECENT_LIMIT: 1, toRecentItem: noop, stopConversation: noop, startTypingLoop: noop, silence: {}, shrinkPayload: (p) => p,
    readActiveSkills: () => [], modelProvenance: {}, logPayload: noop, localTs: () => '', loadActiveSkills: () => [], compactGuildInfo: () => ({}),
  });
  const wait = () => new Promise((res) => setTimeout(res, 30));
  const out = []; const edits = [];
  const message = { id: 'm0', edit: async (o) => { edits.push(classic(o)); }, delete: async () => {}, flags: { has: () => false } };
  const guild = { members: { cache: new Map() }, channels: { cache: new Map() }, roles: { everyone: {} } };
  const base = (user) => ({
    user: { id: user }, guildId: '1', guild, channelId: 'j1', message, createdTimestamp: Date.now(),
    reply: async (x) => { out.push({ reply: classic(x) }); }, update: async (x) => { out.push({ update: classic(x) }); }, deferUpdate: async () => {}, editReply: async (x) => { edits.push(classic(x)); },
    fetchReply: async () => message, followUp: async () => message,
    isChatInputCommand: () => false, isButton: () => false, isStringSelectMenu: () => false, isModalSubmit: () => false,
  });
  const cmd = (user, mise) => ({ ...base(user), isChatInputCommand: () => true, commandName: 'chaos', options: { getInteger: () => mise, getString: () => null, getUser: () => null, getNumber: () => null, getMember: () => null } });
  const press = async (user, customId, ephemeral = false) => { client.emit('interactionCreate', { ...base(user), isButton: () => true, customId, message: ephemeral ? { id: 'e', flags: { has: () => true } } : message }); await wait(); return out.at(-1); };

  client.emit('interactionCreate', cmd(A, 100));
  await wait();
  const live = chaos.current();
  assert.ok(live && out.at(-1).reply.embeds[0].title.includes('Chaos'), '/chaos ouvre la table');
  await press(B, `cx:join:${live.id}`);
  await press(A, `cx:start:${live.id}`);
  assert.ok(live.state === 'play' && eco.balance(B) === 900);
  live.seats[0].hand = ['joker', 'j2']; live.pile = ['j5']; live.family = 'j';
  let seen = await press(A, `cx:hand:${live.id}`);
  assert.ok(seen.reply.flags === 64 && seen.reply.components.length, 'la main est privée');
  seen = await press(A, `cx:play:${live.id}:joker`, true);
  assert.ok(seen.update.content.includes('quelle couleur') && live.seats[0].hand.length === 2, 'joker : on choisit d\'abord');
  await press(A, `cx:play:${live.id}:joker:b`, true);
  assert.ok(live.family === 'b' && live.turn === 1 && live.seats[0].hand.join() === 'j2');
  await press(A, `cx:shout:${live.id}`);
  assert.ok(!live.shout && live.seats[0].hand.length === 1);
  // Abandonner en partie demande une confirmation privée ; « Continuer » ne change rien.
  let asked = await press(B, `cx:quit:${live.id}`);
  assert.ok(asked.reply.flags === 64 && asked.reply.content.includes('Abandonner') && live.seats.length === 2, 'rien avant la confirmation');
  await press(B, `cx:stay:${live.id}`, true);
  assert.ok(live.seats.length === 2);
  await press(B, `cx:leave:${live.id}`, true);
  assert.ok(live.state === 'done' && live.result.winner === A, 'confirmé : abandon');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('chaos: ok');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
