'use strict';

/**
 * Roulette sur le site (demandée par le créateur le 24 déc. 2026) : la même table que /roulette (src/roulette.js), une seule à la
 * fois. Chacun mise d'ici ou depuis le message Discord ; un tour ouvert ici est publié dans le salon du casino.
 *
 * Le numéro n'existe pas tant qu'on peut miser : il est tiré quand la bille part, et n'est envoyé à la page qu'à ce moment-là.
 */

const roulette = require('../src/roulette');
const economy = require('../src/economy');
const { WEB } = require('../src/game_table');

const { fmt } = economy;

const WHY = {
  spot: () => 'Pose ton jeton sur une case du tapis.',
  bet: () => `Mise entre ${roulette.MIN_BET} et ${fmt(roulette.MAX_BET)}.`,
  max: (r) => `${fmt(roulette.MAX_BET)} au plus par tour, toutes tes mises réunies : il te reste ${fmt(r.left)}.`,
  spots: () => `${roulette.MAX_SPOTS} cases différentes au plus par tour.`,
  bank: (r) => `La banque ne pourrait pas payer cette mise${r.room > 0 ? ` : ${fmt(r.room)} au plus sur cette case pour ce tour` : ' : mise moins, ou ailleurs'}.`,
  spinning: () => 'Rien ne va plus : attends que la bille s’arrête.',
  full: () => `La table est pleine (${roulette.MAX_PLAYERS} joueurs).`,
  not_player: () => 'Tu n’as pas de mise à ce tour.',
};
const refused = (res) => (res.ok || !WHY[res.reason] ? res : { ...res, error: WHY[res.reason](res) });

/** face(id), post(jeu, partie) et sync(jeu, partie) : voir site/casino.js. */
function createRoulette({ face, post = () => {}, sync = () => {}, log = () => {} }) {
  let last = null; // dernier tour vu, gardé fini : les pages viennent chercher le résultat

  const viewOf = (g) => ({
    id: g.id, state: g.state, deadline: g.deadline,
    players: [...g.players.values()].map((p) => ({ id: p.id, ...face(p.id), bets: [...p.bets], stake: p.stake, ready: p.ready, payout: p.payout, due: p.due || null,
      ...(p.jackpots?.length ? { jackpots: p.jackpots.map(({ name, amount }) => ({ name, amount })) } : {}) })),
    ...(g.state === 'bets' ? {} : { n: g.n, spinAt: g.spinAt }),
    ...(g.state === 'done' ? { cancelled: Boolean(g.result.cancelled), phrase: g.result.cancelled ? '' : roulette.phrase(g).replace(/'/g, '’') } : {}),
  });

  function state(user, { fresh = false } = {}) {
    const g = roulette.current() || last;
    last = g;
    return { now: Date.now(), game: g && !(fresh && g.state === 'done') ? viewOf(g) : null, past: roulette.past() };
  }

  async function act(user, b) {
    const id = String(b.id);
    let res;
    if (b.action === 'jouer') {
      // mises : [[case, montant], …], posées en une fois.
      const list = Array.isArray(b.mises) ? b.mises.slice(0, roulette.MAX_SPOTS + 1) : [];
      const bets = list.map((m) => (Array.isArray(m) ? [m[0], Number.isInteger(m[1]) ? m[1] : -1] : [null, -1]));
      res = await economy.charge(user.id, 'roulette', () => roulette.place({ channelId: WEB, userId: user.id, bets, web: true }));
      if (res.ok) {
        log(`site /roulette user=${user.id} bets=${bets.map(([k, n]) => `${k}:${n}`).join(',')} id=${res.game.id}`);
        if (res.created) post('roulette', res.game);
      }
    } else if (b.action === 'lancer') res = roulette.ready(id, user.id);
    else if (b.action === 'reprendre') res = roulette.clear(id, user.id);
    else res = { ok: false, reason: 'cant' };
    if (res.ok) sync('roulette', res.game);
    return refused(res);
  }

  return { state, act };
}

const RULES = {
  maxBet: roulette.MAX_BET, maxSpots: roulette.MAX_SPOTS, spin: roulette.SPIN_MS, wheel: roulette.WHEEL,
  spots: Object.fromEntries(roulette.OUTSIDE.map((k) => [k, { name: roulette.SPOTS[k].name, mult: roulette.SPOTS[k].mult, on: roulette.WHEEL.filter(roulette.SPOTS[k].has) }])),
};

module.exports = { createRoulette, RULES };
