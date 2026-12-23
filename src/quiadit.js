'use strict';
// /qui-a-dit manches:<1-10> : le bot cite un vrai message du serveur, tiré de la mémoire par membre (src/usermem.js), et le salon
// devine l'auteur parmi 4 noms (boutons). Le premier qui trouve gagne la manche ; une seule réponse par manche et par personne ;
// l'auteur de la citation ne peut pas répondre. 20 s par manche, puis la réponse reste affichée 4 s. Aucune réponse privée aux
// clics : les ratés s'affichent dans le message de la partie, les clics refusés sont ignorés.
// Citations possibles : membres encore sur le serveur, humains, ni en opt-out ni protégés (/protection) ; messages d'au moins
// 4 mots et 20 lettres, vieux d'au moins un jour, sans lien, mention (y compris « @nom », la forme gardée en mémoire), pièce jointe, bloc de code ni donnée sensible, venant d'un
// salon que @everyone peut lire (le pont fournit canQuote : pas de NSFW, pas de fil privé). Les autres noms proposés viennent
// des mêmes membres. 1 point de saison et 20 $CUM par manche gagnée (src/party_scores.js), s'il y a eu au moins 2 joueurs.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const dataIo = require('./data_io');
const usermem = require('./usermem');
const protege = require('./protege');
const { newId } = require('./game_table');
const partyScores = require('./party_scores');
const economy = require('./economy');

const COMMAND_NAME = 'qui-a-dit';
const GAME = 'quiadit';
const BUTTON_RE = /^qd:(a|again):([a-f0-9]{8})(?::(\d{1,2}):(\d))?$/;
const DEFAULT_ROUNDS = 5;
const MAX_ROUNDS = 10;
const ROUND_MS = 20_000;
const REVEAL_MS = 4_000;
const CHOICES = 4;
const MIN_AGE_MS = 24 * 3600 * 1000;
const MAX_QUOTE = 280;
const WIN_JETONS = 20;
const MIN_PLAYERS = 2;
const FINISHED_MS = 30 * 60_000;
const COOLDOWN_MS = 10_000;

const games = new Map();
const byChannel = new Map();
function resetForTests() { games.clear(); byChannel.clear(); }
const get = (id) => games.get(id) || null;

function shuffle(list, rand = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Membres qu'on peut citer : ceux qui ont une mémoire de messages, ni en opt-out ni protégés. members : [{ id, name }] (humains
// présents sur le serveur, sans le bot, fournis par le pont).
function eligible(members) {
  let files;
  try { files = dataIo.readdir(usermem.usersDir()); } catch { return []; }
  const logged = new Set(files.map((f) => /^(\d{5,30})\.log\.jsonl$/.exec(f)?.[1]).filter(Boolean));
  const seen = new Set();
  return members.filter((m) => {
    const key = String(m.name).toLowerCase();
    if (!logged.has(m.id) || seen.has(key) || usermem.isOptedOut(m.id) || protege.isProtected(m.id)) return false;
    seen.add(key); // deux membres au même nom : un seul, sinon les boutons seraient ambigus
    return true;
  });
}

const BAD = /https?:\/\/|<[@#][!&]?\d+>|@\S|\[\d+ pièce\(s\) jointe\(s\)\]|\[embed|\[token masqué\]|```/i;
function quotable(e, canQuote, now = Date.now()) {
  const c = typeof e.c === 'string' ? e.c.trim() : '';
  return Boolean(c) && !e.b && c.length <= MAX_QUOTE && now - Number(e.t) >= MIN_AGE_MS && !BAD.test(c)
    && usermem.substantive(c) && !usermem.sensitiveReason(c) && canQuote(String(e.ch));
}

// Manches : un auteur différent à chaque fois tant que possible, puis d'autres messages des mêmes auteurs.
function buildRounds(authors, count, canQuote, now, rand) {
  const quotes = new Map(); // auteur -> messages citables restants (lus une fois)
  const out = [];
  for (let pass = 0; pass < 2 && out.length < count; pass++) {
    for (const a of shuffle(authors, rand)) {
      if (out.length >= count) break;
      if (!quotes.has(a.id)) quotes.set(a.id, shuffle(usermem.readLog(a.id).filter((e) => quotable(e, canQuote, now)), rand));
      const e = quotes.get(a.id).pop();
      if (!e) continue;
      const decoys = shuffle(authors.filter((o) => o.id !== a.id), rand).slice(0, CHOICES - 1);
      out.push({ authorId: a.id, quote: e.c.trim(), t: Number(e.t), choices: shuffle([a, ...decoys], rand), winner: null, wrong: new Set() });
    }
  }
  return shuffle(out, rand);
}

function start({ channelId, hostId, members, rounds = DEFAULT_ROUNDS, canQuote, now = Date.now(), rand = Math.random }) {
  const cur = get(byChannel.get(channelId));
  if (cur) return { ok: false, reason: 'busy', game: cur };
  const authors = eligible(members);
  if (authors.length < 2) return { ok: false, reason: 'few' };
  const list = buildRounds(authors, Math.max(1, Math.min(MAX_ROUNDS, rounds)), canQuote, now, rand);
  if (!list.length) return { ok: false, reason: 'empty' };
  const g = { id: newId(), channelId, hostId, wanted: rounds, rounds: list, index: 0, state: 'playing', deadline: now + ROUND_MS, scores: new Map(), players: new Set(), message: null, dirty: false, shownAt: 0, result: null };
  games.set(g.id, g); byChannel.set(channelId, g.id);
  return { ok: true, game: g };
}
function again(id, userId, opts) {
  const f = get(id);
  if (!f || f.state !== 'done') return { ok: false, reason: 'gone' };
  return start({ ...opts, channelId: f.channelId, hostId: userId, rounds: f.wanted });
}

function answer(id, userId, round, choice, now = Date.now()) {
  const g = get(id);
  if (!g || g.state === 'done') return { ok: false, reason: 'gone' };
  if (round !== g.index || g.state !== 'playing') return { ok: false, reason: 'late' };
  const r = g.rounds[g.index];
  if (userId === r.authorId) return { ok: false, reason: 'self' };
  if (r.wrong.has(userId)) return { ok: false, reason: 'once' };
  const c = r.choices[choice];
  if (!c) return { ok: false, reason: 'late' };
  g.players.add(userId);
  if (c.id !== r.authorId) { r.wrong.add(userId); g.dirty = true; return { ok: true, correct: false, game: g }; }
  r.winner = userId;
  g.scores.set(userId, (g.scores.get(userId) || 0) + 1);
  g.state = 'reveal'; g.deadline = now + REVEAL_MS; g.dirty = true;
  return { ok: true, correct: true, game: g };
}

function finish(g, now) {
  g.state = 'done'; g.endedAt = now; g.dirty = true;
  byChannel.delete(g.channelId);
  const ranking = [...g.scores].map(([id, points]) => ({ id, points })).sort((a, b) => b.points - a.points || a.id.localeCompare(b.id));
  const counted = g.players.size >= MIN_PLAYERS && ranking.length > 0;
  const awards = counted ? partyScores.award(GAME, ranking.map((r) => ({ id: r.id, points: r.points, jetons: r.points * WIN_JETONS })), now) : [];
  g.result = { ranking, players: g.players.size, counted, awards: new Map(awards.map((a) => [a.id, a])) };
  return g;
}

// Minuterie : fin de manche (personne n'a trouvé), manche suivante, fin. Renvoie les parties dont le message est à mettre à jour.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...games.values()]) {
    if (g.state === 'done') { if (now - g.endedAt > FINISHED_MS) games.delete(g.id); else if (g.dirty) out.push(g); continue; }
    if (now >= g.deadline) {
      if (g.state === 'playing') { g.state = 'reveal'; g.deadline = now + REVEAL_MS; } else if (g.index + 1 < g.rounds.length) { g.index += 1; g.state = 'playing'; g.deadline = now + ROUND_MS; } else finish(g, now);
      g.dirty = true;
    }
    if (g.dirty) out.push(g);
  }
  return out;
}

// ---------- messages ----------
const NO_PING = { parse: [] };
const MEDALS = ['🥇', '🥈', '🥉'];
const clean = (s) => String(s).replace(/[*_`~|>\\]/g, '');
const quoteBlock = (text) => text.split('\n').map((l) => `> ${l}`).join('\n');
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const scoresLine = (g) => (g.scores.size ? `Scores : ${[...g.scores].sort((a, b) => b[1] - a[1]).map(([id, n]) => `<@${id}> ${n}`).join(' · ')}` : null);
const PHRASES = {
  found: ['Bien vu. Tu passes trop de temps ici.', 'Trouvé. Ce serveur n\'a plus de secrets pour toi.', 'Évidemment. Qui d\'autre écrirait ça ?'],
  none: ['Personne ? Vous ne vous lisez même pas entre vous.', 'Raté pour tout le monde. Bel esprit d\'équipe.'],
};

function buttons(g, r, reveal) {
  return [{ type: 1, components: r.choices.map((c, k) => ({
    type: 2,
    style: reveal && c.id === r.authorId ? 3 : 2,
    label: String(c.name).slice(0, 80) || 'membre',
    custom_id: `qd:a:${g.id}:${g.index}:${k}`,
    disabled: reveal,
  })) }];
}

function gameMessage(g, rand = Math.random) {
  if (g.state === 'done') return resultMessage(g);
  const r = g.rounds[g.index];
  const reveal = g.state === 'reveal';
  const author = r.choices.find((c) => c.id === r.authorId);
  const last = g.index + 1 >= g.rounds.length;
  const lines = [
    quoteBlock(r.quote),
    `📅 <t:${Math.floor(r.t / 1000)}:D>`,
    reveal
      ? `${r.winner ? `✅ <@${r.winner}> a trouvé` : '⏱️ Personne n\'a trouvé'} : c'était **${clean(author.name)}** (<@${r.authorId}>).${r.wrong.size ? ` ❌ ${r.wrong.size} mauvaise${r.wrong.size > 1 ? 's' : ''} réponse${r.wrong.size > 1 ? 's' : ''}.` : ''}\n*${pick(r.winner ? PHRASES.found : PHRASES.none, rand)}*\n${last ? 'Résultats' : 'Manche suivante'} <t:${Math.ceil(g.deadline / 1000)}:R>`
      : `Le premier qui trouve gagne la manche · une seule réponse par personne · l'auteur ne joue pas.${r.wrong.size ? `\n❌ Raté : ${[...r.wrong].map((id) => `<@${id}>`).join(', ')}` : ''}\n⏱️ Fin de la manche <t:${Math.ceil(g.deadline / 1000)}:R>`,
    scoresLine(g),
  ];
  return {
    content: '',
    embeds: [{ color: reveal ? (r.winner ? 0x57f287 : 0x4f545c) : 0x5865f2, title: `🕵️ Qui a dit ça ? · manche ${g.index + 1}/${g.rounds.length}`, description: lines.filter(Boolean).join('\n\n') }],
    components: buttons(g, r, reveal),
    allowed_mentions: NO_PING,
  };
}

function resultMessage(g) {
  const r = g.result;
  const rows = r.ranking.slice(0, 10).map((p, i) => {
    const a = r.awards.get(p.id);
    return `${MEDALS[i] || `${i + 1}.`} <@${p.id}> · **${p.points}** manche${p.points > 1 ? 's' : ''}${a ? (a.jetons ? ` · +${a.jetons} ${economy.unit()}` : ` · plafond de ${economy.unit()} du jour atteint`) : ''}`;
  });
  const solo = !r.counted && r.ranking.length ? `Partie solo : pas de point ni de ${economy.unit()} (${MIN_PLAYERS} joueurs minimum).` : null;
  return {
    content: '',
    embeds: [{
      color: 0xfee75c,
      title: '🕵️ Qui a dit ça ? · résultats',
      description: [rows.join('\n') || 'Personne n\'a trouvé une seule citation. Vous ne vous connaissez pas du tout.', solo, partyScores.seasonLine(GAME)].filter(Boolean).join('\n\n'),
      footer: { text: `${g.rounds.length} manche${g.rounds.length > 1 ? 's' : ''} · ${WIN_JETONS} ${economy.UNIT} par manche gagnée` },
    }],
    components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Rejouer', emoji: { name: '🔁' }, custom_id: `qd:again:${g.id}` }] }],
    allowed_mentions: NO_PING,
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Qui a dit ça ? Le bot cite un vrai message du serveur, trouve l\'auteur',
    dm_permission: false,
    options: [{ type: 4, name: 'manches', description: `Nombre de manches (1 à ${MAX_ROUNDS}, ${DEFAULT_ROUNDS} par défaut)`, required: false, min_value: 1, max_value: MAX_ROUNDS }],
  };
}

module.exports = {
  COMMAND_NAME, GAME, BUTTON_RE, DEFAULT_ROUNDS, MAX_ROUNDS, ROUND_MS, REVEAL_MS, MIN_AGE_MS, WIN_JETONS, MIN_PLAYERS, COOLDOWN_MS,
  eligible, quotable, start, again, answer, sweep, get, resetForTests, gameMessage, resultMessage, commandPayload,
};
