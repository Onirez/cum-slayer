'use strict';

/**
 * Baccarat sur le site (demandé par le créateur le 27 déc. 2026) : la même table que /baccarat (src/baccarat.js), une seule à la
 * fois. Chacun mise d'ici ou depuis le message Discord ; un tour ouvert ici est publié dans le salon du casino.
 *
 * Les cartes n'existent pas tant qu'on peut miser, et la page ne reçoit que celles déjà retournées.
 */

const baccarat = require('../src/baccarat');
const economy = require('../src/economy');
const { WEB } = require('../src/game_table');

const { fmt } = economy;

const WHY = {
  spot: () => 'Mise sur le joueur, la banque ou l’égalité.',
  bet: () => `Mise entre ${baccarat.MIN_BET} et ${fmt(baccarat.MAX_BET)}.`,
  max: (r) => `${fmt(baccarat.MAX_BET)} au plus par tour, toutes tes mises réunies : il te reste ${fmt(r.left)}.`,
  bank: (r) => `La banque ne pourrait pas payer cette mise${r.room > 0 ? ` : ${fmt(r.room)} au plus sur ce camp pour ce tour` : ' : mise moins, ou ailleurs'}.`,
  dealing: () => 'Les cartes sortent : attends la fin du coup.',
  full: () => `La table est pleine (${baccarat.MAX_PLAYERS} joueurs).`,
  not_player: () => 'Tu n’as pas de mise à ce tour.',
};
const refused = (res) => (res.ok || !WHY[res.reason] ? res : { ...res, error: WHY[res.reason](res) });

/** face(id), post(jeu, partie) et sync(jeu, partie) : voir site/casino.js. */
function createBaccarat({ face, post = () => {}, sync = () => {}, log = () => {} }) {
  let last = null; // dernier tour vu, gardé fini : les pages viennent chercher le résultat

  const viewOf = (g) => ({
    id: g.id, state: g.state, deadline: g.deadline,
    players: [...g.players.values()].map((p) => ({ id: p.id, ...face(p.id), bets: [...p.bets], stake: p.stake, ready: p.ready, payout: p.payout, due: p.due || null })),
    ...(g.state === 'bets' ? {} : { joueur: baccarat.hand(g, 'joueur'), banque: baccarat.hand(g, 'banque') }),
    ...(g.state === 'done' ? { cancelled: Boolean(g.result.cancelled), winner: g.result.winner || null, phrase: g.result.cancelled ? '' : baccarat.phrase(g).replace(/'/g, '’') } : {}),
  });

  function state(user, { fresh = false } = {}) {
    const g = baccarat.current() || last;
    last = g;
    return { now: Date.now(), game: g && !(fresh && g.state === 'done') ? viewOf(g) : null, past: baccarat.past() };
  }

  async function act(user, b) {
    const id = String(b.id);
    let res;
    if (b.action === 'jouer') {
      // mises : [[camp, montant], …], posées en une fois.
      const list = Array.isArray(b.mises) ? b.mises.slice(0, baccarat.OUTCOMES.length) : [];
      const bets = list.map((m) => (Array.isArray(m) ? [m[0], Number.isInteger(m[1]) ? m[1] : -1] : [null, -1]));
      res = await economy.charge(user.id, 'baccarat', () => baccarat.place({ channelId: WEB, userId: user.id, bets, web: true }));
      if (res.ok) {
        log(`site /baccarat user=${user.id} bets=${bets.map(([k, n]) => `${k}:${n}`).join(',')} id=${res.game.id}`);
        if (res.created) post('baccarat', res.game);
      }
    } else if (b.action === 'lancer') res = baccarat.ready(id, user.id);
    else if (b.action === 'reprendre') res = baccarat.clear(id, user.id);
    else res = { ok: false, reason: 'cant' };
    if (res.ok) sync('baccarat', res.game);
    return refused(res);
  }

  return { state, act };
}

const RULES = {
  maxBet: baccarat.MAX_BET,
  spots: Object.fromEntries(baccarat.OUTCOMES.map((k) => [k, { name: baccarat.SPOTS[k].name, mult: baccarat.SPOTS[k].mult }])),
};

module.exports = { createBaccarat, RULES };
