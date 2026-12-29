'use strict';
// Socle des jeux en mémoire (/pfc, blackjack, échecs, puissance 4) : identifiants de partie et table des parties.
// Pour les jeux à deux avec défi (échecs, puissance 4) : défi accepter / refuser, délais et messages de défi.
// Chaque jeu garde ses règles et son affichage. Mise en ROY facultative entre les deux joueurs (src/duel_stakes.js) : le jeu
// règle la mise dans son finish (stakes.settle).
const crypto = require('crypto');
const stakes = require('./duel_stakes');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const newId = () => crypto.randomBytes(4).toString('hex'); // au hasard : l'identifiant d'une autre partie ne se devine pas
const WEB = 'web'; // « salon » d'une partie jouée sur le site (site/casino.js), sans message sur Discord
const DONE_KEEP_MS = 10 * 60_000; // une partie finie reste en mémoire 10 min (clics tardifs sur le message)

// seats(g) : ids des joueurs de la partie (pour « déjà une partie en cours »).
function createTable(seats) {
  const games = new Map();
  return {
    games,
    get: (id) => games.get(id) || null,
    add(g) { games.set(g.id, g); return g; },
    reset() { games.clear(); },
    busy: (userId) => [...games.values()].some((g) => g.state !== 'done' && seats(g).includes(userId)),
    // Partie en cours d'un joueur (le site la reprend après un rechargement de page).
    of: (userId) => [...games.values()].find((g) => g.state !== 'done' && seats(g).includes(userId)) || null,
    // Joueurs en partie, Discord et site confondus (compteurs du casino du site).
    live: () => new Set([...games.values()].filter((g) => !['done', 'challenge', 'pending'].includes(g.state)).flatMap(seats).filter(Boolean)).size,
  };
}

// Jeux à deux avec défi. o = { table, make(fields), seat(g, flip) (place les joueurs à l'acceptation),
// finish(g, kind, winner), toMove(g) (camp au trait), other(camp), wait(g) (délai suspendu), challengeMs, moveMs }.
function duelFlow(o) {
  // stake : mise de chaque joueur (0 = sans mise), débitée tout de suite au défieur.
  function challenge({ channelId, a, b, now = Date.now(), stake = 0 }) {
    if (o.table.busy(a) || o.table.busy(b)) return { ok: false, reason: 'busy' };
    const g = o.make({ channelId, state: 'challenge', a, b, deadline: now + o.challengeMs });
    const st = stakes.open(g, stake);
    if (!st.ok) return st;
    return { ok: true, game: o.table.add(g) };
  }
  // Le défié accepte : qui commence est tiré au sort.
  function accept(id, userId, now = Date.now(), rand = () => crypto.randomInt(2) / 2) {
    const g = o.table.get(id);
    if (!g || g.state !== 'challenge') return { ok: false, reason: 'gone' };
    if (g.b !== userId) return { ok: false, reason: 'not_target' };
    const st = stakes.join(g);
    if (!st.ok) return st;
    o.seat(g, rand() < 0.5);
    g.state = 'playing'; g.deadline = now + o.moveMs;
    return { ok: true, game: g };
  }
  // Le défié refuse, ou le défieur annule.
  function refuse(id, userId) {
    const g = o.table.get(id);
    if (!g || g.state !== 'challenge') return { ok: false, reason: 'gone' };
    if (g.b !== userId && g.a !== userId) return { ok: false, reason: 'not_target' };
    o.finish(g, g.a === userId ? 'annule' : 'refus', null);
    return { ok: true, game: g };
  }
  // Délais : défi non répondu (expiré), tour non joué (le joueur au trait perd). Les parties finies sortent de la mémoire plus tard.
  function sweep(now = Date.now()) {
    const out = [];
    for (const g of [...o.table.games.values()]) {
      if (g.state === 'done') { if (now - g.endedAt > DONE_KEEP_MS) o.table.games.delete(g.id); continue; }
      if ((o.wait && o.wait(g)) || now < g.deadline) continue;
      if (g.state === 'challenge') o.finish(g, 'expire', null); else o.finish(g, 'temps', o.other(o.toMove(g)));
      out.push(g);
    }
    return out;
  }
  return { challenge, accept, refuse, sweep };
}

// ---------- messages de défi (pierre-feuille-ciseaux, échecs, puissance 4) ----------
const mention = (id) => `<@${id}>`;
const NO_PING = { parse: [] };
const ASK_COLOR = 0x5865f2;
const GREY = 0x4f545c;

// Défi : les deux joueurs face à face, seul le défié est notifié. prefix = préfixe des custom_id (« duel », « ch », « p4 »),
// text = la règle en une ligne, site = sa page.
function challengeMessage(g, { prefix, title, text, site }) {
  return {
    content: mention(g.b),
    embeds: [{
      color: ASK_COLOR,
      title,
      description: [
        `## ${mention(g.a)} ${appEmojis.markup('duel_vs', '🆚')} ${mention(g.b)}`,
        text,
        g.stake ? stakes.line(g) : null,
        `-# Au défié d'accepter · réponse <t:${Math.floor(g.deadline / 1000)}:R>`,
      ].filter(Boolean).join('\n'),
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: 'Accepter', emoji: { name: '✅' }, custom_id: `${prefix}:acc:${g.id}` },
      { type: 2, style: 4, label: 'Refuser', emoji: { name: '✖️' }, custom_id: `${prefix}:ref:${g.id}` },
      ...economy.siteButtons(site),
    ] }],
    allowed_mentions: { parse: [], users: [g.b] },
  };
}
// Défi terminé sans partie (expiré, refusé, annulé) ; null si une partie a été jouée.
function challengeEnd(g, title) {
  const text = {
    expire: `⏱️ ${mention(g.b)} n'a pas répondu : défi expiré.`,
    refus: `✖️ ${mention(g.b)} refuse le défi de ${mention(g.a)}.`,
    annule: `✖️ ${mention(g.a)} annule son défi.`,
  }[g.result.kind];
  if (!text) return null;
  const back = stakes.result(g, mention);
  return { content: '', embeds: [{ color: GREY, title, description: back ? `${text}\n${back}` : text }], components: [], allowed_mentions: NO_PING };
}

module.exports = { WEB, newId, createTable, duelFlow, challengeMessage, challengeEnd, DONE_KEEP_MS };
