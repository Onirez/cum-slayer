'use strict';
// /reflexe : un bouton gris « Attends… » ; entre 3 et 10 s plus tard il passe au vert, et le premier qui clique gagne. Cliquer
// avant (le bouton gris, ou le faux signal bleu qui apparaît parfois) élimine de la manche : c'est le bouton cliqué qui compte,
// pas l'heure d'arrivée du clic. Les clics des 1,5 s qui suivent le premier sont classés aussi (temps latence de Discord comprise).
// Ouvert à tout le salon, une manche à la fois par salon. Le gagnant marque 1 point de saison et 30 $CUM (src/party_scores.js),
// seulement s'il y avait au moins 2 joueurs. Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const { newId } = require('./game_table');
const partyScores = require('./party_scores');
const economy = require('./economy');

const COMMAND_NAME = 'reflexe';
const GAME = 'reflexe';
const BUTTON_RE = /^rx:(early|go|again):([a-f0-9]{8})$/;
const MIN_WAIT_MS = 3_000;
const MAX_WAIT_MS = 10_000;
const FAKE_RATE = 0.35;
const WINDOW_MS = 1_500; // clics classés après le premier
const NO_CLICK_MS = 8_000; // personne n'a cliqué : fin
const WIN_JETONS = 30;
const MIN_PLAYERS = 2;
const FINISHED_MS = 30 * 60_000;
const COOLDOWN_MS = 5_000;

const rounds = new Map();
const byChannel = new Map(); // salon -> manche en cours
function resetForTests() { rounds.clear(); byChannel.clear(); }
const get = (id) => rounds.get(id) || null;

function start({ channelId, hostId, now = Date.now(), rand = Math.random }) {
  const cur = get(byChannel.get(channelId));
  if (cur) return { ok: false, reason: 'busy', game: cur };
  const wait = MIN_WAIT_MS + Math.floor(rand() * (MAX_WAIT_MS - MIN_WAIT_MS));
  // Faux signal : au moins 1,5 s après le départ et 1,5 s avant le vrai.
  const fakeAt = wait >= 4_000 && rand() < FAKE_RATE ? now + 1_500 + Math.floor(rand() * (wait - 3_000)) : null;
  const g = { id: newId(), channelId, hostId, state: 'wait', goAt: now + wait, fakeAt, signaledAt: null, windowEnd: null, clicks: [], out: new Set(), message: null, dirty: false, shownAt: 0, result: null };
  rounds.set(g.id, g); byChannel.set(channelId, g.id);
  return { ok: true, game: g };
}
// Rejouer depuis le message de fin : n'importe qui du salon.
function again(id, userId, now = Date.now(), rand = Math.random) {
  const f = get(id);
  if (!f || f.state !== 'done') return { ok: false, reason: 'gone' };
  return start({ channelId: f.channelId, hostId: userId, now, rand });
}

// kind 'early' : bouton gris ou faux signal (éliminé) ; 'go' : bouton vert.
function click(id, userId, kind, now = Date.now()) {
  const g = get(id);
  if (!g || g.state === 'done') return { ok: false, reason: 'gone' };
  if (g.out.has(userId)) return { ok: false, reason: 'out' };
  if (g.clicks.some((c) => c.id === userId)) return { ok: false, reason: 'already' };
  if (kind === 'early') { g.out.add(userId); g.dirty = true; return { ok: true, early: true, game: g }; }
  if (g.state !== 'go') return { ok: false, reason: 'gone' };
  if (g.windowEnd && now > g.windowEnd) return { ok: false, reason: 'late' };
  const ms = now - g.signaledAt;
  g.clicks.push({ id: userId, ms });
  if (g.clicks.length === 1) g.windowEnd = now + WINDOW_MS;
  return { ok: true, place: g.clicks.length, ms, game: g };
}

function finish(g, now) {
  g.state = 'done'; g.endedAt = now; g.dirty = true;
  byChannel.delete(g.channelId);
  const players = new Set([...g.clicks.map((c) => c.id), ...g.out]).size;
  const winner = g.clicks[0] || null;
  const award = winner && players >= MIN_PLAYERS ? partyScores.award(GAME, [{ id: winner.id, points: 1, jetons: WIN_JETONS }], now)[0] : null;
  g.result = { winner, players, award };
  return g;
}

// Minuterie : faux signal, signal, fin. Renvoie les manches dont le message est à mettre à jour.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...rounds.values()]) {
    if (g.state === 'done') { if (now - g.endedAt > FINISHED_MS) rounds.delete(g.id); else if (g.dirty) out.push(g); continue; }
    if (g.state === 'wait' && g.fakeAt && now >= g.fakeAt && now < g.goAt) { g.state = 'fake'; g.dirty = true; }
    if (g.state !== 'go' && now >= g.goAt) { g.state = 'go'; g.signaledAt = now; g.dirty = true; }
    if (g.state === 'go' && now >= (g.windowEnd ?? g.signaledAt + NO_CLICK_MS)) finish(g, now);
    if (g.dirty) out.push(g);
  }
  return out;
}

// ---------- messages ----------
const NO_PING = { parse: [] };
const MEDALS = ['🥇', '🥈', '🥉'];
const secs = (ms) => `${(ms / 1000).toLocaleString('fr-FR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} s`;
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const PHRASES = {
  win: ['Des réflexes de chat. Ou de quelqu\'un qui n\'a rien d\'autre à faire.', 'Rapide comme ta dernière relation.', 'Les autres dorment encore.'],
  none: ['Personne n\'a cliqué. Vous êtes morts ou quoi ?', 'Le bouton était vert, il attend toujours.'],
};
const RULES = 'Clique dès que le bouton passe au **vert** 🟢.\nTrop tôt, ou sur un faux signal : éliminé de la manche.';

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g, rand);
  const out = g.out.size ? `\n\n💀 Trop tôt : ${[...g.out].map((id) => `<@${id}>`).join(', ')}` : '';
  const views = {
    wait: { color: 0x4f545c, title: '⚡ Réflexe · prêts ?', button: { style: 2, label: 'Attends…', emoji: { name: '⏳' }, custom_id: `rx:early:${g.id}` } },
    fake: { color: 0x5865f2, title: '⚡ Réflexe · prêts ?', button: { style: 1, label: 'Presque…', emoji: { name: '🔵' }, custom_id: `rx:early:${g.id}` } },
    go: { color: 0x57f287, title: '⚡ MAINTENANT !', button: { style: 3, label: 'CLIQUE !', emoji: { name: '🟢' }, custom_id: `rx:go:${g.id}` } },
  };
  const v = views[g.state];
  return {
    content: '',
    embeds: [{ color: v.color, title: v.title, description: `${RULES}\n\nLancé par <@${g.hostId}>.${out}` }],
    components: [{ type: 1, components: [{ type: 2, ...v.button }] }],
    allowed_mentions: NO_PING,
  };
}

function resultMessage(g, rand = Math.random) {
  const r = g.result;
  const podium = g.clicks.slice(0, 5).map((c, i) => `${MEDALS[i] || `${i + 1}.`} <@${c.id}> · ${secs(c.ms)}`).join('\n');
  const out = g.out.size ? `💀 Trop tôt : ${[...g.out].map((id) => `<@${id}>`).join(', ')}` : null;
  const prize = !r.winner ? null
    : r.award ? `🏅 <@${r.winner.id}> : +1 point${r.award.jetons ? ` · +${r.award.jetons} ${economy.unit()}` : ` (plafond de ${economy.unit()} du jour atteint)`} · ${r.award.points} point${r.award.points > 1 ? 's' : ''} cette saison`
      : `Partie solo : pas de point ni de ${economy.unit()} (${MIN_PLAYERS} joueurs minimum).`;
  return {
    content: '',
    embeds: [{
      color: r.winner ? 0xfee75c : 0x4f545c,
      title: r.winner ? `⚡ Réflexe · ${secs(r.winner.ms)}` : '⚡ Réflexe · personne',
      description: [podium || null, out, `*${pick(r.winner ? PHRASES.win : PHRASES.none, rand)}*`, prize, partyScores.seasonLine(GAME)].filter(Boolean).join('\n\n'),
      footer: { text: 'Temps mesurés à l\'arrivée du clic, latence de Discord comprise' },
    }],
    components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Rejouer', emoji: { name: '🔁' }, custom_id: `rx:again:${g.id}` }] }],
    allowed_mentions: NO_PING,
  };
}

function commandPayload() {
  return { name: COMMAND_NAME, description: 'Réflexe : le premier qui clique quand le bouton passe au vert gagne', dm_permission: false };
}

module.exports = {
  COMMAND_NAME, GAME, BUTTON_RE, MIN_WAIT_MS, MAX_WAIT_MS, WINDOW_MS, NO_CLICK_MS, WIN_JETONS, MIN_PLAYERS, COOLDOWN_MS,
  secs, start, again, click, sweep, get, resetForTests, gameMessage, resultMessage, commandPayload,
};
