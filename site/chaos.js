'use strict';

/**
 * Chaos sur le site (demandé par le créateur le 25 déc. 2026) : la même table que /chaos (src/chaos.js), une seule à la fois. Chacun
 * joue d'ici ou depuis le message Discord ; une table ouverte ici est publiée dans le salon du casino.
 *
 * La page ne reçoit que les cartes de son joueur : des autres, seulement leur nombre. La pioche ne part jamais.
 */

const chaos = require('../src/chaos');
const economy = require('../src/economy');
const slash = require('../src/slash');
const { WEB } = require('../src/game_table');

const KEEP_MS = 60_000; // une table finie reste affichée ce temps-là
const { fmt } = economy;

const WHY = {
  stake: () => `Mise de ${chaos.MIN_BET} à ${fmt(chaos.MAX_BET)}, ou 0 pour le fun.`,
  full: () => `La table est complète (${chaos.SEATS} joueurs).`,
  seated: () => 'Tu es déjà à table.',
  started: () => 'La partie a commencé : attends la suivante.',
  jail: () => 'Tu es en prison : seulement les parties pour le fun.',
  not_host: () => 'Seul celui qui a ouvert la table peut lancer.',
  alone: () => 'Il faut être au moins deux.',
  not_player: () => 'Tu ne joues pas cette partie.',
  not_turn: () => 'Ce n’est pas ton tour.',
  card: () => 'Tu ne peux pas poser cette carte.',
  target: () => 'Choisis avec qui échanger.',
  family: () => 'Choisis une couleur.',
  wait: () => 'Doucement, laisse le temps de mélanger.',
  early: () => 'Trop tôt ! « Dernière ! » est bloqué 5 s.',
  locked: () => '« Dernière ! » est encore bloqué quelques secondes.',
};
const refused = (res) => (res.ok || !WHY[res.reason] ? res : { ...res, error: WHY[res.reason](res) });

/** face(id), post(jeu, partie) et sync(jeu, partie) : voir site/casino.js. */
function createChaos({ face, post = () => {}, sync = () => {}, log = () => {} }) {
  let last = null; // dernière table vue, gardée finie un moment
  const named = (id) => ({ id, ...face(id) });

  function viewOf(g, id) {
    const playing = g.state === 'play';
    const me = chaos.seatOf(g, id);
    const said = String(g.lastAction || '').replace(/<@(\d+)>/g, (_, who) => face(who).name || 'Quelqu’un').replace(/\*\*/g, '').replace(/'/g, '’');
    return {
      id: g.id, state: g.state, deadline: g.deadline, stake: g.stake, pot: chaos.potOf(g), dir: g.dir, said,
      top: g.pile[g.pile.length - 1] || null, drop: g.dropped || [], family: g.family, pending: g.pending, host: g.seats[0]?.id || null,
      seats: g.seats.map((p, i) => ({ ...named(p.id), cards: p.hand.length, turn: playing && g.turn === i })),
      hand: me && playing ? [...me.hand].sort((a, b) => chaos.CARD_KEYS.indexOf(a) - chaos.CARD_KEYS.indexOf(b)) : null,
      can: me && playing ? chaos.choices(g, id) : [],
      drawn: me && playing && g.seats[g.turn] === me ? g.drawn : null,
      shout: g.shout ? named(g.shout.id) : null,
      locked: g.locked?.[id] || 0,
      result: g.result && { ...g.result, winner: g.result.winner && named(g.result.winner), left: g.result.left.map((x) => ({ ...named(x.id), cards: x.cards })) },
    };
  }

  function state(user, { fresh = false } = {}) {
    const now = Date.now();
    const g = chaos.current() || last;
    last = g && g.state === 'done' && (!g.result || now - g.endedAt > KEEP_MS) ? null : g;
    return { now, game: last && !(last.state === 'done' && fresh) ? viewOf(last, user.id) : null };
  }

  // Ouvrir ou rejoindre : la mise de la table ouverte, sinon celle qu'on choisit.
  async function sit(user, b) {
    const cur = chaos.current();
    if (!cur && !slash.checkCooldown(chaos.COMMAND_NAME, user.id, chaos.COOLDOWN_MS).ok) return { ok: false, reason: 'wait' };
    const stake = cur ? null : economy.parseBet(b.mise, economy.balance(user.id), chaos.MAX_BET) ?? -1;
    const res = await economy.charge(user.id, 'chaos', () => chaos.join({ channelId: WEB, userId: user.id, stake }));
    if (!res.ok) return res;
    log(`site /chaos user=${user.id} stake=${res.game.stake} id=${res.game.id}${res.created ? ' new' : ''}`);
    if (res.created) { slash.markCooldown(chaos.COMMAND_NAME, user.id); post('chaos', res.game); }
    return res;
  }
  async function act(user, b) {
    const id = String(b.id);
    const card = chaos.CARD_KEYS.includes(b.carte) ? b.carte : null;
    const run = {
      jouer: () => sit(user, b),
      lancer: () => chaos.start(id, user.id),
      quitter: () => chaos.quit(id, user.id),
      poser: () => (card ? chaos.play(id, user.id, card, { pick: typeof b.choix === 'string' ? b.choix : null, all: b.tous === true }) : { ok: false, reason: 'card' }),
      piocher: () => chaos.draw(id, user.id),
      passer: () => chaos.pass(id, user.id),
      crier: () => chaos.shout(id, user.id),
    };
    const res = Object.hasOwn(run, b.action) ? await run[b.action]() : { ok: false, reason: 'cant' };
    if (res.ok) sync('chaos', res.game);
    return refused(res);
  }

  // Sa table en cours, pour l’accueil de L’Arène.
  function live(id) {
    const g = chaos.current();
    if (!g || !chaos.seatOf(g, id)) return [];
    const turn = g.state === 'play' ? g.seats[g.turn].id : null;
    const text = !turn ? 'La table attend des joueurs' : turn === id ? 'À toi de jouer' : `Au tour de ${face(turn).name || 'Quelqu’un'}`;
    return [{ jeu: 'chaos', title: `table à ${g.seats.length}`, text, mine: turn === id, stake: g.stake }];
  }

  return { state, act, live };
}

const RULES = { minBet: chaos.MIN_BET, maxBet: chaos.MAX_BET, bet: chaos.DEFAULT_BET, seats: chaos.SEATS, fee: Math.round(economy.DUEL_FEE * 100), turn: chaos.TURN_MS };

module.exports = { createChaos, RULES };
