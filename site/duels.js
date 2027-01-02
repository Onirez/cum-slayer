'use strict';

/**
 * Échecs, puissance 4 et pierre-feuille-ciseaux du casino du site (demandés par le créateur le 24 déc. 2026).
 *
 * Mêmes moteurs que /duel (src/echecs.js, src/puissance4.js, src/duel.js), donc mêmes récompenses, mêmes mises et mêmes délais. Une partie est un seul
 * objet en mémoire : chacun la joue depuis le site ou depuis son message Discord, comme il veut. Un défi lancé ici s'affiche dans
 * le salon du casino (post), sauf choix contraire sur la page, et il y notifie le défié comme /pfc ; un coup joué ici met ce message à jour (sync).
 *
 * La page n'envoie que des intentions. Le serveur vérifie tout, ne donne les coups possibles qu'au joueur au trait, et ne montre le
 * coup de l'autre à pierre-feuille-ciseaux qu'une fois la manche finie.
 */

const duel = require('../src/duel');
const ranked = require('../src/ranked');
const echecs = require('../src/echecs');
const economy = require('../src/economy');
const { WEB } = require('../src/game_table');
const puissance4 = require('../src/puissance4');
const slash = require('../src/slash');
const stakes = require('../src/duel_stakes');

const ENGINES = { pfc: duel, echecs, puissance4 };
const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);

const WHY = {
  engaged: 'Toi ou ton adversaire avez déjà une partie de ce jeu en cours, ici ou sur Discord.',
  who: 'Choisis un adversaire dans la liste.',
  stake: `Mise entre ${stakes.MIN} et ${economy.fmt(stakes.MAX)}, ou 0 pour jouer sans mise.`,
  not_target: 'Ce défi n’est pas pour toi.',
  not_player: 'Tu ne joues pas cette partie.',
  not_turn: 'Ce n’est pas ton tour.',
  thinking: 'L’IA réfléchit, patience.',
  illegal: 'Ce coup n’est pas permis.',
  column: 'Cette colonne est pleine.',
  played: 'Tu as déjà joué cette manche.',
};
const ENDS = {
  mat: 'Échec et mat', pat: 'Pat', materiel: 'Plus assez de pièces pour mater', repetition: 'Trois fois la même position',
  cinquante: 'Cinquante coups sans prise', nulle: 'Nulle d’un commun accord', plein: 'Plateau plein',
};

/**
 * face(id) : { name, avatar } d'un membre (sans nom s'il est en opt-out) ; players() : membres qu'on peut défier.
 * post(jeu, partie) et sync(jeu, partie) : messages Discord (src/slash_games.js), absents en démo.
 */
function createDuels({ face, players = () => [], post = () => {}, sync = () => {}, log = () => {} }) {
  const seats = new Map(); // `${jeu}:${membre}` -> sa dernière partie (gardée finie : la page vient chercher le résultat)
  const has = (jeu) => own(ENGINES, jeu);

  // Camps d'une partie : [premier, second] (blancs et noirs, ou rouges et jaunes) ; null = l'IA. Un défi n'en a pas encore.
  const sides = (jeu, g) => (jeu === 'pfc' ? (g.rounds ? [g.a, g.b] : null) : g.w || g.bl || g.p1 || g.p2 ? (jeu === 'echecs' ? [g.w, g.bl] : [g.p1, g.p2]) : null);
  const turnOf = (jeu, g) => (jeu === 'pfc' ? null : jeu === 'echecs' ? (g.chess.turn() === 'w' ? 0 : 1) : g.turn - 1);
  const sideOf = (jeu, winner, pair) => (winner === null ? null : jeu === 'pfc' ? pair.indexOf(winner) : jeu === 'echecs' ? (winner === 'w' ? 0 : 1) : winner - 1);
  const levelName = (jeu, g) => ENGINES[jeu].LEVELS[g.level].label;
  const nameOf = (id) => face(id).name || 'Ton adversaire';

  // Fin de partie vue par ce joueur : ce qui s'est passé, ses ROY.
  function resultOf(jeu, g, id, me) {
    const { kind } = g.result;
    if (!sides(jeu, g)) {
      const mine = g.a === id;
      const other = nameOf(mine ? g.b : g.a);
      const text = { refus: mine ? `${other} refuse ton défi.` : 'Défi refusé.', annule: mine ? 'Défi retiré.' : `${other} retire son défi.`, expire: mine ? `${other} n’a pas répondu.` : 'Trop tard, le défi a expiré.' }[kind];
      return { outcome: 'void', why: `${text}${g.stake && mine ? ' Ta mise est rendue.' : ''}` };
    }
    const off = { nulles: 'Trop de manches nulles, duel annulé.', vide: 'Personne n’a joué, duel annulé.' }[kind];
    if (off) return { outcome: 'void', why: `${off}${g.stake ? ' Mises rendues.' : ''}` };
    const winner = sideOf(jeu, g.result.winner, sides(jeu, g));
    const outcome = winner === null ? 'draw' : winner === me ? 'win' : 'lose';
    const loser = winner === null || g.level ? null : nameOf(sides(jeu, g)[1 - winner]);
    const why = kind === 'abandon' ? (outcome === 'win' ? `${loser} abandonne` : 'Tu abandonnes')
      : kind === 'temps' ? (outcome === 'win' ? `Temps écoulé pour ${loser}` : 'Ton temps est écoulé') : kind === 'align' ? puissance4.alignText(g) : kind === 'manches' ? `${duel.WIN_ROUNDS} manches à ${g.score[sides(jeu, g)[1 - winner]]}` : ENDS[kind];
    const r = { outcome, why, winner, net: 0, roy: 0, note: '' };
    const s = g.stake?.done;
    if (s) r.net = !s.winner ? 0 : s.winner === id ? s.pot - g.stake.amount : -g.stake.amount;
    if (g.level) r.note = 'Partie contre l’IA : pas de récompense.';
    else if (g.reward?.short) r.note = 'Partie trop courte : pas de récompense.';
    else if (g.reward && !g.reward.paid) r.note = `Déjà ${ranked.PAIR_PER_DAY} parties récompensées ensemble aujourd’hui : pas de récompense.`;
    else if (g.reward) {
      const first = winner === null ? me === 0 : winner === me; // en cas de nulle, le premier camp est noté « winner » (src/ranked.js)
      r.roy = g.reward.rewards[first ? 'w' : 'l'].amount;
      if (outcome === 'win' && g.reward.bonus) r.note = `Bonus : +${g.reward.bonus} ROY.`;
    }
    return r;
  }

  const VIEWS = {
    echecs: (g, mine) => {
      const by = mine ? echecs.movesByFrom(g) : null;
      return {
        fen: g.chess.fen().split(' ')[0], last: g.last, check: g.chess.isCheck(), log: g.log.map((m) => echecs.frSan(m.san)), thinking: g.thinking,
        offer: g.drawOffer === null ? null : g.drawOffer === 'w' ? 0 : 1,
        moves: by ? Object.fromEntries([...by].map(([from, list]) => [from, [...new Set(list.map((m) => m.to))]])) : null,
      };
    },
    // Coups de la manche en cours : le sien, et si l'autre a joué.
    pfc: (g, mine, me) => {
      const pair = sides('pfc', g);
      return {
        score: pair.map((p) => g.score[p]), round: g.rounds, played: pair.map((p) => Boolean(g.moves[p])), pick: g.moves[pair[me]] || null,
        history: g.history.map((h) => ({ picks: pair.map((p) => h[p]), winner: h.w ? pair.indexOf(h.w) : null })),
      };
    },
    puissance4: (g) => ({ moves: g.moves, win: g.win ? g.win.map(([c, r]) => r * 7 + c) : null }),
  };
  function viewOf(jeu, g, id) {
    if (!g) return null;
    const pair = sides(jeu, g);
    const me = pair ? pair.indexOf(id) : g.a === id ? 0 : 1;
    const base = {
      id: g.id, state: g.state === 'pending' ? 'challenge' : g.state, me, deadline: g.deadline, stake: g.stake?.amount || 0, level: g.level, quiet: Boolean(g.quiet),
      players: (pair || [g.a, g.b]).map((p) => (p ? { id: p, ...face(p) } : { ai: true, name: 'L’IA', level: levelName(jeu, g).toLowerCase() })),
      ...(g.state === 'done' ? { result: resultOf(jeu, g, id, me) } : {}),
    };
    if (!pair) return base;
    const turn = turnOf(jeu, g);
    return { ...base, turn, ...VIEWS[jeu](g, g.state === 'playing' && !g.thinking && turn === me, me) };
  }

  function state(user, jeu, { fresh = false } = {}) {
    const key = `${jeu}:${user.id}`;
    const live = ENGINES[jeu].of(user.id);
    if (live) seats.set(key, live);
    const g = live || seats.get(key) || null;
    if (fresh && g?.state === 'done') seats.delete(key);
    return { now: Date.now(), game: g && !(fresh && g.state === 'done') ? viewOf(jeu, g, user.id) : null };
  }

  // Après une action : l'IA répond si c'est à elle, et le message Discord de la partie suit.
  function settle(jeu, g, res) {
    if (jeu === 'echecs' && echecs.aiToMove(g)) {
      echecs.aiMove(g.id).then(() => { sync(jeu, g); ended(jeu, g); }).catch((err) => log(`site echecs ai failed id=${g.id}: ${err.message}`));
    }
    sync(jeu, g, res);
    ended(jeu, g);
  }
  function ended(jeu, g) {
    if (g.state !== 'done' || g.noted) return;
    g.noted = true;
    log(`site ${jeu} done id=${g.id} result=${g.result.kind}`);
  }

  async function play(user, jeu, b) {
    const engine = ENGINES[jeu];
    const cd = slash.checkCooldown(engine.COMMAND_NAME, user.id, engine.COOLDOWN_MS); // le même délai que sur Discord
    if (!cd.ok) return { ok: false, error: `Doucement, un défi toutes les ${engine.COOLDOWN_MS / 1000} secondes.` };
    let res;
    let what;
    if (b.contre === 'ia' && engine.startAI) {
      res = engine.startAI({ channelId: WEB, userId: user.id, level: own(engine.LEVELS, b.niveau) ? b.niveau : 'moyen', color: ['w', 'b', 'r'].includes(b.couleur) ? b.couleur : 'w' });
      what = `ia=${res.game?.level}`;
    } else {
      const target = players().find((p) => p.id === b.contre && p.id !== user.id);
      if (!target) return { ok: false, reason: 'who' };
      const stake = b.mise ? economy.parseBet(b.mise, economy.balance(user.id), stakes.MAX) ?? -1 : 0;
      res = await economy.charge(user.id, 'duel', () => engine.challenge({ channelId: WEB, a: user.id, b: target.id, stake }));
      // Sans annonce (choix sur la page) : aucun message Discord, ni notification ; le défi ne se voit que sur le site.
      if (res.ok && b.salon === 'non') res.game.quiet = true;
      what = `target=${target.id}${stake ? ` stake=${stake}` : ''}${b.salon === 'non' ? ' quiet' : ''}`;
    }
    if (!res.ok) return res.reason === 'busy' ? { ok: false, reason: 'engaged' } : res;
    slash.markCooldown(engine.COMMAND_NAME, user.id);
    log(`site /${jeu} user=${user.id} ${what} id=${res.game.id}`);
    if (b.contre === 'ia') settle(jeu, res.game); else if (!res.game.quiet) post(jeu, res.game);
    return res;
  }

  const MOVES = {
    accepter: (jeu, id, user) => economy.charge(user, 'duel', () => ENGINES[jeu].accept(id, user)),
    refuser: (jeu, id, user) => ENGINES[jeu].refuse(id, user),
    abandonner: (jeu, id, user) => ENGINES[jeu].resign?.(id, user) || { ok: false, reason: 'cant' },
    nulle: (jeu, id, user) => (jeu === 'echecs' ? echecs.offerDraw(id, user) : { ok: false, reason: 'cant' }),
    repondre: (jeu, id, user, b) => (jeu === 'echecs' ? echecs.answerDraw(id, user, b.oui === true) : { ok: false, reason: 'cant' }),
    coup: (jeu, id, user, b) => {
      if (jeu === 'pfc') {
        const res = duel.move(id, user, own(duel.MOVES, b.coup) ? b.coup : '');
        return res.ok ? res : { ok: false, reason: { already: 'played', bad_move: 'illegal' }[res.reason] || res.reason };
      }
      if (jeu === 'echecs') return echecs.play(id, user, { from: String(b.de), to: String(b.vers), promotion: ['q', 'r', 'b', 'n'].includes(b.promotion) ? b.promotion : undefined });
      const res = puissance4.play(id, user, b.colonne);
      return res.reason === 'full' ? { ok: false, reason: 'column' } : res;
    },
  };
  async function act(user, jeu, b) {
    if (b.action === 'jouer') return play(user, jeu, b);
    if (b.action === 'membres') return { ok: true, extra: { membres: players().filter((p) => p.id !== user.id) } };
    if (!own(MOVES, b.action)) return { ok: false, reason: 'cant' };
    const res = await MOVES[b.action](jeu, String(b.id), user.id, b);
    if (res.ok) settle(jeu, res.game, res);
    return res;
  }

  // Défis qui attendent sa réponse, lancés d'ici ou de Discord : le bandeau de toutes les pages (public/site.js).
  function pending(id) {
    return Object.entries(ENGINES).map(([jeu, engine]) => [jeu, engine.of(id)])
      .filter(([jeu, g]) => g && g.b === id && !sides(jeu, g))
      .map(([jeu, g]) => ({ jeu, id: g.id, from: face(g.a).name || 'Un membre', stake: g.stake?.amount || 0 }));
  }

  // Ses parties en cours, défis envoyés ou reçus compris : l’accueil de L’Arène.
  function live(id) {
    return Object.entries(ENGINES).map(([jeu, engine]) => [jeu, engine.of(id)])
      .filter(([, g]) => g && g.state !== 'done')
      .map(([jeu, g]) => {
        const pair = sides(jeu, g);
        const other = g.level ? 'l’IA' : nameOf(g.a === id ? g.b : g.a);
        let text;
        if (!pair) text = g.a === id ? `Défi envoyé, ${other} n’a pas encore répondu` : `${other} te défie`;
        else if (jeu === 'pfc') text = g.moves[id] ? `En attente de ${other}` : 'À toi de jouer';
        else text = g.thinking ? 'L’IA réfléchit' : pair[turnOf(jeu, g)] === id ? 'À toi de jouer' : `Au tour de ${other}`;
        return { jeu, title: `contre ${other}`, text, mine: text === 'À toi de jouer' || (!pair && g.b === id), stake: g.stake?.amount || 0 };
      });
  }

  return { has, state, act, pending, live };
}

const RULES = { minStake: stakes.MIN, maxStake: stakes.MAX, fee: Math.round(economy.DUEL_FEE * 100) };

module.exports = { createDuels, GAMES: Object.keys(ENGINES), RULES, WHY };
