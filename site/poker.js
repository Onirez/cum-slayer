'use strict';

/**
 * Poker sur le site (demandé par le créateur le 24 déc. 2026) : la même table que /poker (src/poker.js), une seule à la fois. Chacun
 * joue d'ici ou depuis le message Discord ; une table ouverte ici est publiée dans le salon du casino.
 *
 * La page ne reçoit que les cartes de son joueur et celles du milieu. Celles des autres n'arrivent qu'à l'abattage, ou quand tout le
 * monde est à tapis, comme dans le salon.
 */

const poker = require('../src/poker');
const economy = require('../src/economy');
const slash = require('../src/slash');
const { WEB } = require('../src/game_table');

const KEEP_MS = 60_000; // une table fermée reste affichée ce temps-là
const { fmt } = economy;

const WHY = {
  cave: () => `Cave entre ${poker.MIN_CAVE} et ${fmt(poker.MAX_CAVE)}.`,
  full: () => `La table est complète (${poker.SEATS} joueurs).`,
  seated: () => 'Tu es déjà à table.',
  jail: () => 'Tu es en prison : pas de poker avant ta sortie.',
  not_player: () => 'Tu n’es pas à cette table.',
  no_raise: () => 'Tu ne peux pas relancer là : suis, ou couche-toi.',
  raise: (r) => `Relance entre ${fmt(r.min)} et ${fmt(r.max)}.`,
  not_turn: () => 'Ce n’est plus ton tour.',
  wait: () => 'Doucement, laisse le temps de battre les cartes.',
};
const refused = (res) => (res.ok || !WHY[res.reason] ? res : { ...res, error: WHY[res.reason](res) });
const ACTIONS = { coucher: 'fold', suivre: 'call', relancer: 'raise', tapis: 'allin' };
const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);

/** face(id), post(jeu, partie) et sync(jeu, partie) : voir site/casino.js. */
function createPoker({ face, post = () => {}, sync = () => {}, log = () => {} }) {
  let last = null; // dernière table vue, gardée fermée un moment

  function viewOf(g, id) {
    const playing = poker.playing(g);
    const mine = poker.seatOf(g, id);
    const said = /^<@(\d+)> (.+)$/.exec(g.lastAction || '');
    const turn = g.state === 'play' ? g.turn : null;
    const mark = (seat, i) => (playing && seat === i ? true : undefined);
    return {
      id: g.id, state: g.state, deadline: g.deadline, cave: g.cave, small: g.small, big: g.big, hands: g.hands,
      board: g.board, pot: playing ? poker.potOf(g) : 0, turn,
      seats: g.seats.map((p, i) => p && {
        id: p.id, ...face(p.id), stack: p.stack, bet: p.bet, folded: p.folded, leaving: p.leaving, playing: Boolean(playing && p.cards),
        dealer: mark(g.button, i), small: mark(g.smallSeat, i), big: mark(g.bigSeat, i),
        cards: p.cards && playing && (p === mine || (g.state === 'run' && !p.folded)) ? p.cards : null,
      }),
      hand: mine && playing && mine.cards && !mine.folded ? poker.best([...mine.cards, ...g.board]).name.replace(/'/g, '’') : null,
      moves: mine && turn === mine.seat ? { ...poker.options(g, mine), toMatch: g.toMatch } : null,
      said: said ? { id: said[1], ...face(said[1]), text: said[2].replace(/'/g, '’') } : null,
      last: g.last && !playing ? {
        pot: g.last.pot, showdown: g.last.showdown,
        rows: g.last.rows.map((r) => ({ id: r.id, ...face(r.id), net: r.net, won: r.won, cards: r.cards, best: r.best, name: r.name && r.name.replace(/'/g, '’') })),
      } : null,
    };
  }

  function state(user, { fresh = false } = {}) {
    const now = Date.now();
    const g = poker.current() || last;
    last = g && g.state === 'done' && now - g.endedAt > KEEP_MS ? null : g;
    return { now, game: last && !(last.state === 'done' && fresh) ? viewOf(last, user.id) : null };
  }

  // S'asseoir, ou reprendre une cave : au montant de la table ouverte, sinon à celui qu'on choisit.
  async function sit(user, b) {
    const cur = poker.current();
    if (!cur && !slash.checkCooldown(poker.COMMAND_NAME, user.id, poker.COOLDOWN_MS).ok) return { ok: false, reason: 'wait' };
    const cave = cur ? null : economy.parseBet(b.mise, economy.balance(user.id), poker.MAX_CAVE) ?? -1;
    const res = await economy.charge(user.id, 'poker', () => poker.sit({ channelId: WEB, userId: user.id, cave }));
    if (!res.ok) return res;
    log(`site /poker user=${user.id} cave=${res.game.cave} id=${res.game.id}${res.created ? ' new' : ''}`);
    if (res.created) { slash.markCooldown(poker.COMMAND_NAME, user.id); post('poker', res.game); }
    return res;
  }
  async function act(user, b) {
    const id = String(b.id);
    const res = b.action === 'jouer' ? await sit(user, b)
      : b.action === 'quitter' ? poker.quit(id, user.id)
        : own(ACTIONS, b.action) ? poker.act(id, user.id, ACTIONS[b.action], Number.isInteger(b.montant) ? b.montant : null) : { ok: false, reason: 'cant' };
    if (res.ok) sync('poker', res.game);
    return refused(res);
  }

  return { state, act };
}

const RULES = { minCave: poker.MIN_CAVE, maxCave: poker.MAX_CAVE, cave: poker.DEFAULT_CAVE, seats: poker.SEATS, fee: Math.round(poker.FEE * 100), turn: poker.TURN_MS };

module.exports = { createPoker, RULES };
