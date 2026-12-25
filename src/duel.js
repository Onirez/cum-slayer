'use strict';
// /duel : pierre-feuille-ciseaux entre deux membres, directement dans le salon (boutons secrets, jamais en DM),
// classé à l'Elo. Une partie : premier à 2 manches. Les parties en cours vivent en mémoire ; les scores
// sont dans data/duel.json. Mise en ROY facultative entre les deux joueurs (src/duel_stakes.js). Pas de modèle, pas de
// Discord ici : slash_handlers.js applique les messages.
const path = require('path');
const dataIo = require('./data_io');
const phrases = require('./duel_phrases');
const config = require('./config');
const appEmojis = require('./app_emojis');
const economy = require('./economy');
const onServer = require('./on_server');
const { newId, createTable } = require('./game_table');
const stakes = require('./duel_stakes');
const { LEVELS: AI_LEVELS } = require('./echecs_ai'); // les niveaux de l'IA (facile, moyen, difficile) sont communs aux jeux

const COMMAND_NAME = 'duel';
const BUTTON_RE = /^duel:(acc|ref|mv|again):([a-f0-9]{8})(?::([pfc]))?$/;

const ELO_START = 0;
const K = 32;
const K_PLACEMENT = 48;
const PLACEMENT_GAMES = 10;
const WIN_ROUNDS = 2;
const MAX_ROUNDS = 6; // manches nulles comprises
const PAIR_RANKED_PER_DAY = 7;
const CHALLENGE_MS = 120_000;
const ROUND_MS = 90_000;
const COOLDOWN_MS = 20_000;
const REMATCH_MS = 30 * 60_000; // « Rejouer » sur un duel fini
const TOP = 10;

const MOVES = {
  p: { label: 'Pierre', key: 'duel_pierre', beats: 'c' },
  f: { label: 'Feuille', key: 'duel_feuille', beats: 'p' },
  c: { label: 'Ciseaux', key: 'duel_ciseaux', beats: 'f' },
};
const RANKS = [
  { name: 'Diamant', min: 800, key: 'rang_diamant' },
  { name: 'Platine', min: 500, key: 'rang_platine' },
  { name: 'Or', min: 250, key: 'rang_or' },
  { name: 'Argent', min: 100, key: 'rang_argent' },
  { name: 'Bronze', min: 0, key: 'rang_bronze' },
];
const CHAMPION = { name: 'Champion', key: 'rang_champion' };

// ---------- emojis d'application ----------
// Les images sont dans assets/duel-emojis/<clé>.png et publiées une fois sur l'application avec scripts/duel_emojis.js.
// Le pont charge la liste au démarrage (setEmojis) ; sans emoji d'application, on retombe sur les emojis standard.
const FALLBACK = {
  duel_pierre: '🪨', duel_feuille: '📄', duel_ciseaux: '✂️',
  rang_bronze: '🥉', rang_argent: '🥈', rang_or: '🥇', rang_platine: '🔷', rang_diamant: '💎', rang_champion: '👑',
  bar_plein: '🟨', bar_vide: '⬜', duel_epees: '⚔️', duel_vs: '🆚', elo_hausse: '🔺', elo_baisse: '🔻',
};
const EMOJI_KEYS = Object.keys(FALLBACK);
const setEmojis = appEmojis.set;
const emoji = (key) => appEmojis.markup(key, FALLBACK[key]);
const buttonEmoji = (key) => appEmojis.button(key, FALLBACK[key]);

function duelFile() { return process.env.DUEL_FILE || path.join(config.DATA_DIR, 'duel.json'); }

// ---------- Elo ----------
function expected(ra, rb) { return 1 / (1 + 10 ** ((rb - ra) / 400)); }
function kFor(player) { return (player.games || 0) < PLACEMENT_GAMES ? K_PLACEMENT : K; }
function eloChange(player, opponent, score) {
  return Math.round(kFor(player) * (score - expected(player.elo, opponent.elo)));
}
function rankFor(elo, position = null) {
  if (position !== null && position <= 3 && elo >= RANKS[0].min) return CHAMPION;
  return RANKS.find((r) => elo >= r.min) || RANKS[RANKS.length - 1];
}

// ---------- scores ----------
function load(file = duelFile()) {
  const doc = dataIo.readJson(file, null);
  return {
    players: doc && typeof doc.players === 'object' && doc.players ? doc.players : {},
    pairs: doc && typeof doc.pairs === 'object' && doc.pairs ? doc.pairs : {},
  };
}
function save(doc, file = duelFile()) { dataIo.writeJsonAtomic(file, doc, { space: 1 }); }
const fresh = () => ({ elo: ELO_START, wins: 0, losses: 0, draws: 0, games: 0, streak: 0 });
const day = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

// Classement : seulement les membres encore sur le serveur (src/on_server.js).
function ladder(doc = load()) {
  return Object.entries(doc.players)
    .filter(([id]) => onServer.here(id))
    .map(([id, p]) => ({ id, ...p }))
    .sort((a, b) => b.elo - a.elo || b.wins - a.wins || a.id.localeCompare(b.id));
}
function position(doc, id) { return ladder(doc).findIndex((p) => p.id === id) + 1 || null; }

// Applique le résultat d'un duel (ou d'une partie d'échecs : autre fichier, nulle possible). Au-delà de PAIR_RANKED_PER_DAY
// parties par jour pour le même duo, elle ne compte plus. En cas de nulle, « winner » et « loser » ne sont que les deux joueurs.
// bonus : Elo en plus pour le vainqueur, sans rien retirer au perdant.
function recordResult(winnerId, loserId, now = Date.now(), file = duelFile(), draw = false, cap = PAIR_RANKED_PER_DAY, bonus = 0) {
  const doc = load(file);
  const key = [winnerId, loserId].sort().join(':');
  const d = day(now);
  const pair = doc.pairs[key] && doc.pairs[key].day === d ? doc.pairs[key] : { day: d, n: 0 };
  if (pair.n >= cap) return { ranked: false };
  for (const k of Object.keys(doc.pairs)) if (doc.pairs[k].day !== d) delete doc.pairs[k]; // seuls les compteurs du jour servent
  pair.n += 1;
  doc.pairs[key] = pair;
  const w = doc.players[winnerId] || fresh();
  const l = doc.players[loserId] || fresh();
  const before = { w: rankFor(w.elo, position(doc, winnerId)), l: rankFor(l.elo, position(doc, loserId)) };
  const eloBefore = { w: w.elo, l: l.elo };
  const gain = eloChange(w, l, draw ? 0.5 : 1) + bonus;
  const loss = eloChange(l, w, draw ? 0.5 : 0);
  const lossApplied = l.elo - Math.max(0, l.elo + loss);
  w.elo = Math.max(0, w.elo + gain); w.games += 1;
  l.elo = Math.max(0, l.elo + loss); l.games += 1;
  if (draw) { w.draws = (w.draws || 0) + 1; l.draws = (l.draws || 0) + 1; w.streak = 0; l.streak = 0; }
  else { w.wins += 1; w.streak = Math.max(0, w.streak) + 1; l.losses += 1; l.streak = 0; }
  doc.players[winnerId] = w; doc.players[loserId] = l;
  save(doc, file);
  const after = { w: rankFor(w.elo, position(doc, winnerId)), l: rankFor(l.elo, position(doc, loserId)) };
  return { ranked: true, gain, loss: lossApplied, winner: w, loser: l, before, after, eloBefore };
}

// Lignes ajoutées par src/ranked.js : Elo général et ROY gagnés (r.general, r.rewards), avec le nom de chaque joueur.
function bonusText(r, wId, lId, name = mention) {
  const out = [];
  const sign = (n) => (n > 0 ? `+${n}` : n < 0 ? `${n}` : '±0');
  if (r.general) out.push(`🌐 Elo général : ${name(wId)} **${sign(r.general.gain)}** · ${name(lId)} **${sign(-r.general.loss)}**`);
  if (r.rewards) {
    out.push(`${economy.coin()} ${economy.UNIT} : ${name(wId)} **+${r.rewards.w.amount}** · ${name(lId)} **+${r.rewards.l.amount}**`);
    for (const [id, x] of [[wId, r.rewards.w], [lId, r.rewards.l]]) if (x.bonus) out.push(`🎉 ${name(id)} atteint ${x.rank} : **+${x.bonus}** ${economy.UNIT} de bonus`);
  }
  return out.join('\n');
}

// Duel amical (demandé par le créateur le 25 déc. 2026) : la mise se joue, pas l'Elo ni les récompenses du classement.
const FRIENDLY_END = '_🤝 Duel amical : l\'Elo ne bouge pas._';
const FRIENDLY_LINE = '🤝 **Amical** : sans Elo';

// Texte de fin d'une partie classée (échecs, puissance 4…) : variation d'Elo, rang et progression des deux joueurs.
// r = résultat de recordResult ou { short: true } ; wId / lId = joueurs (vainqueur / perdant, ou les deux en cas de nulle).
function ratingText(r, wId, lId, shortReason = 'Partie trop courte') {
  if (r.friendly) return FRIENDLY_END;
  if (r.short) return `_${shortReason} : elle ne compte pas pour le classement._`;
  if (!r.ranked) return `_Ce duo a déjà fait ${PAIR_RANKED_PER_DAY} parties classées aujourd'hui : celle-ci ne compte pas._`;
  const sign = (n) => (n > 0 ? `+${n}` : n < 0 ? `${n}` : '±0');
  const line = (id, p, d, before, after) => `${d > 0 ? '🔺' : d < 0 ? '🔻' : '➖'} ${mention(id)} **${sign(d)}**\n**${eloText(p)}** · ${tag(after)}${after.name !== before.name ? ` (était ${tag(before)})` : ''}\n${rankBar(p.elo)}`;
  return [line(wId, r.winner, r.gain, r.before.w, r.after.w), line(lId, r.loser, -r.loss, r.before.l, r.after.l), bonusText(r, wId, lId)].filter(Boolean).join('\n\n');
}

// ---------- parties en cours (mémoire) ----------
const table = createTable((g) => [g.a, g.b]); // id -> partie (src/game_table.js)
const games = table.games;
const { get, busy, of, live } = table;
const finished = new Map(); // id -> duel joué jusqu'au bout (pour « Rejouer »)
const resetForTests = () => { table.reset(); finished.clear(); };
// Fin d'un duel : sorti de la table, mais l'objet garde son résultat (le site le montre, site/duels.js). kind : manches, temps
// (forfait), nulles, vide (personne n'a joué), refus, annule, expire.
function close(g, kind, winner = null) { games.delete(g.id); g.state = 'done'; g.result = { kind, winner }; }
const ended = (g, now) => finished.set(g.id, { a: g.a, b: g.b, names: g.names, channelId: g.channelId, stake: g.stake ? g.stake.amount : 0, friendly: g.friendly, endedAt: now });

// stake : mise de chaque joueur en ROY (0 = sans mise), débitée tout de suite au défieur.
function challenge({ channelId, a, b, names = null, now = Date.now(), stake = 0, friendly = false }) {
  if (a === b) return { ok: false, reason: 'self' };
  if (busy(a) || busy(b)) return { ok: false, reason: 'busy' };
  const g = { id: newId(), channelId, a, b, state: 'pending', score: { [a]: 0, [b]: 0 }, rounds: 0, moves: {}, history: [], names, friendly, deadline: now + CHALLENGE_MS, message: null };
  const st = stakes.open(g, stake);
  if (!st.ok) return st;
  games.set(g.id, g);
  return { ok: true, game: g };
}

function accept(id, userId, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'pending') return { ok: false, reason: 'gone' };
  if (userId !== g.b) return { ok: false, reason: 'not_target' };
  const st = stakes.join(g);
  if (!st.ok) return st;
  g.state = 'playing'; g.rounds = 1; g.moves = {}; g.deadline = now + ROUND_MS;
  return { ok: true, game: g };
}
// « Rejouer » : l'un des deux joueurs d'un duel fini défie l'autre à nouveau (il doit encore accepter).
function rematch(id, userId, now = Date.now()) {
  const f = finished.get(id);
  if (!f || now - f.endedAt > REMATCH_MS) return { ok: false, reason: 'gone' };
  if (userId !== f.a && userId !== f.b) return { ok: false, reason: 'not_player' };
  const res = challenge({ channelId: f.channelId, a: userId, b: userId === f.a ? f.b : f.a, names: f.names, now, stake: f.stake, friendly: f.friendly });
  if (res.ok) finished.delete(id);
  return res;
}

// Le défié refuse, ou le défieur retire son défi (cancelled).
function refuse(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'pending') return { ok: false, reason: 'gone' };
  if (userId !== g.b && userId !== g.a) return { ok: false, reason: 'not_target' };
  close(g, userId === g.a ? 'annule' : 'refus');
  stakes.settle(g);
  return { ok: true, game: g, cancelled: userId === g.a };
}

// Un coup. status : 'waiting' (l'autre n'a pas joué), 'tie' / 'round' (manche suivante), 'done' (duel fini).
function move(id, userId, m, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'playing') return { ok: false, reason: 'gone' };
  if (userId !== g.a && userId !== g.b) return { ok: false, reason: 'not_player' };
  if (!MOVES[m]) return { ok: false, reason: 'bad_move' };
  if (g.moves[userId]) return { ok: false, reason: 'already' };
  g.moves[userId] = m;
  if (!g.moves[g.a] || !g.moves[g.b]) return { ok: true, status: 'waiting', game: g };
  const ma = g.moves[g.a]; const mb = g.moves[g.b];
  g.moves = {};
  let roundWinner = null;
  if (ma !== mb) roundWinner = MOVES[ma].beats === mb ? g.a : g.b;
  g.history.push({ [g.a]: ma, [g.b]: mb, w: roundWinner });
  if (roundWinner) g.score[roundWinner] += 1;
  const winner = [g.a, g.b].find((u) => g.score[u] >= WIN_ROUNDS) || null;
  if (winner) return { ok: true, status: 'done', game: g, roundWinner, winner, loser: winner === g.a ? g.b : g.a, ...finish(g, winner, now) };
  if (g.rounds >= MAX_ROUNDS) { close(g, 'nulles'); ended(g, now); stakes.settle(g); return { ok: true, status: 'draw', game: g, roundWinner }; }
  g.rounds += 1; g.deadline = now + ROUND_MS;
  return { ok: true, status: roundWinner ? 'round' : 'tie', game: g, roundWinner };
}
function finish(g, winner, now, kind = 'manches') {
  close(g, kind, winner);
  ended(g, now);
  const loser = winner === g.a ? g.b : g.a;
  stakes.settle(g, winner);
  g.rating = g.friendly ? { ranked: false, friendly: true } : require('./ranked').record('duel', winner, loser, { now }); // chargé ici : ranked.js s'appuie sur ce fichier
  return { result: g.rating };
}

// Parties dont le délai est dépassé. Un seul coup joué = forfait de l'autre ; aucun = annulé ; défi sans réponse = expiré.
function sweep(now = Date.now()) {
  const out = [];
  for (const [id, f] of finished) if (now - f.endedAt > REMATCH_MS) finished.delete(id);
  for (const g of [...games.values()]) {
    if (now < g.deadline) continue;
    if (g.state === 'pending') { close(g, 'expire'); stakes.settle(g); out.push({ game: g, kind: 'expired' }); continue; }
    const played = [g.a, g.b].filter((u) => g.moves[u]);
    if (played.length === 1) {
      const winner = played[0];
      out.push({ game: g, kind: 'forfeit', winner, loser: winner === g.a ? g.b : g.a, result: finish(g, winner, now, 'temps').result });
    } else { close(g, 'vide'); stakes.settle(g); out.push({ game: g, kind: 'cancelled' }); }
  }
  return out;
}

// ---------- messages (embeds) ----------
const mention = (id) => `<@${id}>`;
const eloText = (p) => `${p.elo} Elo`;
const tag = (r) => `${emoji(r.key)} ${r.name}`;
const NO_PING = { parse: [] };
const COLOR = { challenge: 0xed4245, round: 0x5865f2, waiting: 0xfaa61a, win: 0x57f287, grey: 0x4f545c, gold: 0xfee75c };
// Dans le duel on écrit les noms en gras (une seule mention par message, celle du défi) ; repli sur la mention.
const who = (g, id) => (g.names && g.names[id] ? `**${g.names[id]}**` : mention(id));
const plain = (g, id) => (g.names && g.names[id]) || mention(id);
const unix = (ms) => Math.floor(ms / 1000);
const MEDALS = ['🥇', '🥈', '🥉'];

// Barre de progression vers le rang suivant. Carrés emoji : plein et vide ont exactement la même largeur
// (les caractères ▰/▱ n'en ont pas, la barre changeait de taille selon le remplissage).
function rankBar(elo) {
  const i = RANKS.findIndex((r) => elo >= r.min);
  if (i <= 0) return `${emoji('bar_plein').repeat(10)}\nrang max`;
  const lo = RANKS[i].min; const hi = RANKS[i - 1].min;
  const filled = Math.max(0, Math.min(10, Math.floor(((elo - lo) / (hi - lo)) * 10)));
  return `${emoji('bar_plein').repeat(filled)}${emoji('bar_vide').repeat(10 - filled)}\n${elo}/${hi} → ${tag(RANKS[i - 1])}`;
}

// Blocs séparés par une ligne vide (les champs d'embed étaient trop serrés).
const blocks = (...parts) => parts.filter(Boolean).join('\n\n');
const msg = (embed, components = [], allowed = NO_PING) => ({ content: '', embeds: [embed], components, allowed_mentions: allowed });

const againButton = (g) => [{ type: 1, components: [{ type: 2, style: 1, label: 'Rejouer', emoji: { name: '🔁' }, custom_id: `duel:again:${g.id}` }, ...economy.siteButtons('pfc')] }];

function moveButtons(g, off = false) {
  return [{ type: 1, components: [...Object.entries(MOVES).map(([k, v]) => ({
    type: 2, style: 2, label: v.label, emoji: buttonEmoji(v.key), custom_id: `duel:mv:${g.id}:${k}`, disabled: off,
  })), ...economy.siteButtons('pfc')] }];
}

// Défi : la mention du défié est dans le contenu (c'est elle qui le notifie), l'embed attend sa réponse.
function challengeMessage(g) {
  return {
    content: `${mention(g.b)}, on te défie !`,
    embeds: [{
      color: COLOR.challenge,
      title: '⚔️ Défi de duel',
      description: blocks(
        `${who(g, g.a)} défie ${who(g, g.b)} au **pierre-feuille-ciseaux**.`,
        `🎯 Premier à **${WIN_ROUNDS}** manches\n${g.friendly ? FRIENDLY_LINE : '📈 Points **Elo** en jeu (classé)'}${g.stake ? `\n${stakes.line(g)}` : ''}\n⏱️ Réponse <t:${unix(g.deadline)}:R>`,
        `_${plain(g, g.b)}, accepte ou dégonfle-toi avec les boutons._`,
      ),
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: 'Accepter', emoji: buttonEmoji('duel_epees'), custom_id: `duel:acc:${g.id}` },
      { type: 2, style: 4, label: 'Refuser', emoji: { name: '🏳️' }, custom_id: `duel:ref:${g.id}` },
      ...economy.siteButtons('pfc'),
    ] }],
    allowed_mentions: { users: [g.b] },
  };
}

// Manches jouées, une par ligne.
function historyBlock(g, title, list = g.history) {
  if (!list.length) return '';
  const from = g.history.length - list.length;
  return `**${title}**\n${list.map((h, i) => `\`${from + i + 1}\` ${emoji(MOVES[h[g.a]].key)} ${plain(g, g.a)} ${emoji('duel_vs')} ${plain(g, g.b)} ${emoji(MOVES[h[g.b]].key)} → ${h.w ? `**${plain(g, h.w)}**` : 'égalité'}`).join('\n')}`;
}
const scoreBoard = (g) => `**${plain(g, g.a)}**  \`${g.score[g.a]}\` – \`${g.score[g.b]}\`  **${plain(g, g.b)}**`;
const status = (g, id) => (g.moves[id] ? `✅ **${plain(g, id)}** a joué` : `⏳ **${plain(g, id)}** n'a pas encore joué`);

// Une manche en cours. note = ce qui vient de se passer à la manche précédente (coups révélés + commentaire).
function roundMessage(g, note = g.lastNote || '') {
  g.lastNote = note; // la mise à jour « a joué » réaffiche la même note
  const played = [g.a, g.b].filter((id) => g.moves[id]);
  const waiting = [g.a, g.b].find((id) => !g.moves[id]);
  const title = played.length === 1 ? `⚔️ Manche ${g.rounds} · on attend ${plain(g, waiting)}` : `⚔️ Manche ${g.rounds} · à vous de jouer`;
  const last = g.history[g.history.length - 1];
  const lastBlock = last ? `**Dernière manche**\n> ${emoji(MOVES[last[g.a]].key)} ${plain(g, g.a)} ${emoji('duel_vs')} ${plain(g, g.b)} ${emoji(MOVES[last[g.b]].key)}\n> ${note}` : '';
  return msg({
    color: played.length === 1 ? COLOR.waiting : COLOR.round,
    title,
    description: blocks(
      scoreBoard(g),
      lastBlock,
      `${status(g, g.a)}\n${status(g, g.b)}`,
      historyBlock(g, 'Manches précédentes', g.history.slice(0, -1)),
      `Choisis ton coup avec les boutons, **personne ne le voit**.\n⏱️ Fin de la manche <t:${unix(g.deadline)}:R>`,
    ),
    footer: { text: `Premier à ${WIN_ROUNDS} manches · égalité = on rejoue${g.stake ? ` · mise ${economy.fmt(g.stake.amount)} ${economy.UNIT} chacun` : ''}` },
  }, moveButtons(g));
}

function afterMove(res, rand = Math.random) {
  const g = res.game;
  if (res.status === 'tie') return roundMessage(g, `🤝 ${phrases.pick(phrases.TIE, rand)}`);
  if (res.status === 'round') {
    const w = res.roundWinner; const l = w === g.a ? g.b : g.a;
    return roundMessage(g, `🔥 ${phrases.fill(phrases.pick(phrases.ROUND_WIN, rand), { w: who(g, w), l: who(g, l) })}`);
  }
  if (res.status === 'draw') {
    return msg({ color: COLOR.grey, title: '🤝 Duel annulé', description: blocks('Trop de manches nulles. Aucun point en jeu.', stakes.result(g, (id) => who(g, id)), historyBlock(g, 'Manches jouées')) }, againButton(g));
  }
  return doneMessage(g, res, phrases.MATCH_WIN, rand);
}

function doneMessage(g, res, pool, rand = Math.random) {
  const vars = { w: who(g, res.winner), l: who(g, res.loser) };
  const r = res.result;
  const parts = [scoreBoard(g), phrases.fill(phrases.pick(pool, rand), vars), stakes.result(g, (id) => who(g, id)), historyBlock(g, 'Manches jouées')];
  if (r && r.ranked) {
    const line = (icon, id, p, d, before, after) => `${icon} **${plain(g, id)}** ${d}\n**${eloText(p)}** · ${tag(after)}${after.name !== before.name ? ` (était ${tag(before)})` : ''}\n${rankBar(p.elo)}`;
    parts.push(line(emoji('elo_hausse'), res.winner, r.winner, `**+${r.gain}**`, r.before.w, r.after.w));
    parts.push(line(r.loss ? emoji('elo_baisse') : '➖', res.loser, r.loser, r.loss ? `**-${r.loss}**` : '**±0**', r.before.l, r.after.l));
    const ups = [];
    if (r.after.w.name !== r.before.w.name) ups.push(`🎉 ${who(g, res.winner)} passe ${tag(r.after.w)} !`);
    if (r.after.l.name !== r.before.l.name) ups.push(`🔻 ${who(g, res.loser)} tombe ${tag(r.after.l)}.`);
    parts.push(ups.join('\n'));
    parts.push(bonusText(r, res.winner, res.loser, (id) => `**${plain(g, id)}**`));
  } else if (r && r.friendly) parts.push(FRIENDLY_END);
  else if (r) parts.push(`_Ce duo a déjà fait ${PAIR_RANKED_PER_DAY} duels classés aujourd'hui : celui-ci ne compte pas._`);
  return msg({ color: COLOR.win, title: `🏁 ${plain(g, res.winner)} remporte le duel`, description: blocks(...parts) }, againButton(g));
}

function sweepMessage(item, rand = Math.random) {
  const g = item.game;
  const vars = { t: who(g, g.b), c: who(g, g.a) };
  const back = stakes.result(g, (id) => who(g, id));
  if (item.kind === 'expired') return msg({ color: COLOR.grey, title: '⌛ Défi expiré', description: blocks(phrases.fill(phrases.pick(phrases.EXPIRED, rand), vars), back) });
  if (item.kind === 'cancelled') return msg({ color: COLOR.grey, title: '⌛ Duel annulé', description: blocks(phrases.NO_FIGHT, back) });
  return doneMessage(g, item, phrases.FORFEIT, rand);
}
function declinedMessage(g, rand = Math.random, cancelled = false) {
  const back = stakes.result(g, (id) => who(g, id));
  if (cancelled) return msg({ color: COLOR.grey, title: '✖️ Défi retiré', description: blocks(`${who(g, g.a)} retire son défi. ${who(g, g.b)} peut souffler.`, back) });
  return msg({ color: COLOR.grey, title: '🏳️ Défi refusé', description: blocks(phrases.fill(phrases.pick(phrases.DECLINED, rand), { t: who(g, g.b), c: who(g, g.a) }), back) });
}

function leaderboardMessage(doc = load(), { title = '🏆 Classement des duels', empty = 'Aucun duel classé pour le moment. `/duel` pour ouvrir le bal.', footer = `Top ${TOP} · Elo de départ ${ELO_START}`, draws = false, viewerId = null } = {}) {
  const all = ladder(doc);
  const rows = all.slice(0, TOP);
  const mine = viewerId ? all.findIndex((p) => p.id === viewerId) : -1;
  const line = (p, i) => `${MEDALS[i] || `\`${String(i + 1).padStart(2, ' ')}.\``} ${tag(rankFor(p.elo, i + 1))} ${mention(p.id)}\n┗ **${eloText(p)}** · ${p.wins}V/${draws ? `${p.draws || 0}N/` : ''}${p.losses}D`;
  const description = rows.length
    ? rows.map(line).join('\n\n') + (mine >= TOP ? `\n\n━━━━━━━━━━\n${line(all[mine], mine)} (toi)` : '')
    : empty;
  return msg({ color: COLOR.gold, title, description, footer: { text: footer } });
}

// Jeux proposés par /duel : « pfc » est joué ici (src/duel.js), les autres dans leur module (src/echecs.js, src/puissance4.js).
const GAMES = [{ value: 'pfc', label: '✊ Pierre-feuille-ciseaux' }, { value: 'echecs', label: '♟️ Échecs' }, { value: 'puissance4', label: '🔴 Puissance 4' }];

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Défie un membre (ou l\'IA du bot) à un jeu classé à l\'Elo',
    dm_permission: false,
    options: [
      { type: 6, name: 'membre', description: 'Ton adversaire (échecs, puissance 4 : vide = l\'IA du bot, non classée)', required: false },
      { type: 3, name: 'jeu', description: 'Le jeu (par défaut : pierre-feuille-ciseaux)', required: false, choices: GAMES.map((g) => ({ name: g.label, value: g.value })) },
      { type: 3, name: 'niveau', description: 'Contre l\'IA : son niveau (par défaut : moyen)', required: false, choices: Object.entries(AI_LEVELS).map(([value, l]) => ({ name: l.label, value })) },
      { type: 3, name: 'couleur', description: 'Contre l\'IA : qui commence (par défaut : toi)', required: false, choices: [{ name: 'Je commence (blancs / rouge)', value: 'w' }, { name: 'L\'IA commence (noirs / jaune)', value: 'b' }, { name: 'Au hasard', value: 'r' }] },
      { type: 5, name: 'amical', description: 'Contre un membre : sans Elo ni récompense du classement, seule la mise se joue', required: false },
      { type: 4, name: 'mise', description: `Contre un membre : ta mise en ${economy.UNIT}, il mise pareil, le gagnant empoche tout (${stakes.MIN} à ${economy.fmt(stakes.MAX)})`, required: false, min_value: stakes.MIN, max_value: stakes.MAX },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, COOLDOWN_MS, ELO_START, K, K_PLACEMENT, PLACEMENT_GAMES, PAIR_RANKED_PER_DAY, MAX_ROUNDS, MOVES, RANKS,
  EMOJI_KEYS, setEmojis, emoji, expected, eloChange, rankFor, load, save, ladder, recordResult,
  WIN_ROUNDS, challenge, rematch, get, accept, refuse, move, sweep, busy, of, live, resetForTests,
  file: duelFile, ratingText, tag, rankBar, position, challengeMessage, roundMessage, afterMove, sweepMessage, declinedMessage, leaderboardMessage, commandPayload, moveButtons,
};
