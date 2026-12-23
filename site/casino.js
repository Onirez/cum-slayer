'use strict';

/**
 * Casino du site : blackjack, mines, pont et crash joués dans le navigateur.
 *
 * Mêmes moteurs que sur Discord (src/), donc mêmes règles, mêmes $CUM, même banque et mêmes bilans : ce module ne fait que
 * traduire. Le site tourne dans le pont, les parties en mémoire et la minuterie (src/slash_games.js) sont donc communes, et on
 * n'a qu'une partie par jeu à la fois, Discord et site confondus.
 *
 * La page n'envoie que des intentions (« cette case », « j'encaisse »). Elle ne reçoit jamais ce que le joueur ne doit pas
 * savoir : les mines, la vitre qui tient, la carte cachée du croupier, le point de crash.
 */

const economy = require('../src/economy');
const blackjack = require('../src/blackjack');
const mines = require('../src/mines');
const pont = require('../src/pont');
const crash = require('../src/crash');

const { WEB } = crash;
const ENGINES = { blackjack, mines, pont, crash };
const STREAMS_MAX = 60;
const STREAM_MS = 5 * 60_000; // au-delà, la page se reconnecte entre deux manches : la session et l'appartenance sont revérifiées
const BEAT_MS = 20_000; // le proxy coupe une connexion muette au bout d'une minute
const BURST_MS = 5_000;
const BURST = 40;

const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);
const int = (v) => (Number.isInteger(v) ? v : -1);

const WHY = {
  gone: 'Cette partie est terminée.',
  cant: 'Action impossible maintenant.',
  dealer: 'Le croupier joue, patience.',
  bet: `Mise entre ${blackjack.MIN_BET} et ${economy.fmt(blackjack.MAX_BET)}.`,
  mines: `Entre ${mines.MIN_MINES} et ${mines.MAX_MINES} mines.`,
  auto: `Encaissement auto entre ×1,01 et ×${crash.MAX_MULT}, ou vide.`,
  jail: 'Tu es en prison après un casse raté : joue pour le fun avec une mise de 0, ou demande à un pote de payer ta caution (/cum caution sur Discord).',
  bank: 'La banque n\'a pas de quoi payer cette mise : mise moins, ou joue pour le fun avec 0.',
  busy: 'Tu as déjà une partie de ce jeu en cours sur Discord : finis-la là-bas.',
  joined: 'Tu es déjà à bord.',
  flying: 'La manche est en vol : attends la prochaine.',
  full: 'La fusée est pleine : attends la prochaine manche.',
  boarding: 'Pas encore décollé.',
  already: 'Déjà encaissé.',
  crashed: 'Trop tard, ça a crashé.',
  owed: 'Tu dois déjà un prêt à la banque.',
  rich: 'La banque ne prête qu\'à ceux qui sont à sec.',
  daily: 'Prends d\'abord ton quotidien.',
  taken: 'Quotidien déjà pris aujourd\'hui.',
  fast: 'Doucement, tu cliques trop vite.',
};
const why = (res) => (res.reason === 'funds' ? `Pas assez de 💧CUM : il te reste ${economy.fmt(res.balance)}.` : WHY[res.reason] || WHY.cant);

// Phrase de fin tirée une fois par partie : la page relit l'état plusieurs fois.
const said = (jeu, g) => { if (!g.said) g.said = ENGINES[jeu].phrase(g); return g.said; };
// Ce que la page a le droit de voir d'une partie. Le reste n'arrive qu'à la fin (state « done »).
const done = (g) => g.state === 'done';
const VIEWS = {
  mines: (g) => ({
    mines: g.mines, picks: g.picks, cash: mines.cashValue(g), deadline: g.deadline,
    mult: g.picks.length ? mines.multiplier(g.mines, g.picks.length) : 1,
    next: g.picks.length < mines.CELLS - g.mines ? mines.multiplier(g.mines, g.picks.length + 1) : null,
    ...(done(g) ? { board: [...g.board], hit: g.result.hit } : {}),
  }),
  pont: (g) => ({
    steps: g.steps, cash: pont.cashValue(g), deadline: g.deadline,
    mult: g.steps.length ? pont.multiplier(g.steps.length) : 1,
    ...(done(g) ? { solid: g.solid, fell: g.result.fell } : {}),
  }),
  blackjack: (g) => {
    const shown = done(g) || g.revealed ? g.dealer : g.dealer.slice(0, 1);
    const hand = (cards) => ({ cards, total: blackjack.total(cards), soft: blackjack.isSoft(cards) });
    const playing = g.state === 'playing';
    return {
      dealer: { ...hand(shown), hidden: g.dealer.length - shown.length },
      hands: g.hands.map((h, i) => ({ ...hand(h.cards), bet: h.bet, ...(done(g) ? { outcome: g.result.hands[i].outcome, net: g.result.hands[i].net } : {}) })),
      active: g.active, total: blackjack.totalBet(g), deadline: g.deadline, left: g.deck.length,
      canDouble: playing && blackjack.canDouble(g), canSplit: playing && blackjack.canSplit(g),
    };
  },
};
function viewOf(jeu, g) {
  if (!g) return null;
  const r = g.result;
  return {
    id: g.id, state: g.state, bet: g.bet ?? g.baseBet, ...VIEWS[jeu](g),
    ...(done(g) ? { result: { outcome: r.outcome, net: r.net, mult: r.mult ?? null, timeout: r.timeout, due: r.due, payout: r.payout, phrase: said(jeu, g) } } : {}),
  };
}

const MOVES = {
  mines: { case: (id, user, b) => mines.reveal(id, user, int(b.n)), encaisser: (id, user) => mines.cashOut(id, user) },
  pont: { pas: (id, user, b) => pont.step(id, user, b.cote === 'L' ? 'L' : b.cote === 'R' ? 'R' : ''), encaisser: (id, user) => pont.cashOut(id, user) },
  blackjack: {
    tirer: (id, user) => blackjack.hit(id, user), rester: (id, user) => blackjack.stand(id, user),
    doubler: (id, user) => blackjack.double(id, user), separer: (id, user) => blackjack.split(id, user),
  },
  crash: { encaisser: (id, user, b) => crash.cashWeb(id, user, b.vu) },
};

function createCasino({ nameOf = () => null, log = () => {} } = {}) {
  const seats = new Map(); // `${jeu}:${membre}` -> sa dernière partie sur le site (gardée finie : la page vient chercher le résultat)
  const faces = new Map(); // membre -> { name, avatar } pour la liste des passagers du crash
  const bursts = new Map(); // membre -> { at, n }
  const streams = new Set();
  let round = null; // dernière manche de crash du site

  // ---------- crash : une manche commune, poussée à toutes les pages ouvertes ----------
  function roundView() {
    const g = round;
    if (!g) return { now: Date.now(), game: null };
    return { now: Date.now(), game: {
      id: g.id, state: g.state, launchAt: g.launchAt, flyAt: g.flyAt,
      players: [...g.players.values()].map((p) => ({
        id: p.id, ...faces.get(p.id), bet: p.bet, auto: p.auto, limit: p.limit, cashed: p.cashed, payout: p.payout, due: p.due || null,
      })),
      ...(done(g) ? { result: { crash: g.result.crash, early: g.result.early, phrase: said('crash', g) } } : {}),
    } };
  }
  let queued = false;
  crash.watch((g) => {
    round = g;
    if (queued) return;
    queued = true;
    setImmediate(() => { // plusieurs changements d'un coup (fin de manche) : un seul envoi
      queued = false;
      const data = `data: ${JSON.stringify(roundView())}\n\n`;
      for (const s of streams) s.write(data);
    });
  });
  function stream(res, headers) {
    if (streams.size >= STREAMS_MAX) { res.writeHead(503, headers); res.end(); return; }
    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    const since = Date.now();
    streams.add(res);
    const beat = setInterval(() => {
      if (Date.now() - since > STREAM_MS && !(round && !done(round))) res.end(); else res.write(':\n\n');
    }, BEAT_MS);
    beat.unref();
    res.on('close', () => { clearInterval(beat); streams.delete(res); });
    res.write(`retry: 1000\ndata: ${JSON.stringify(roundView())}\n\n`);
  }

  // ---------- parties et porte-monnaie ----------
  function wallet(id, jeu, now = Date.now()) {
    const s = economy.summary(id, now);
    const c = economy.casinoOf(id)[jeu];
    return {
      balance: s.balance, bank: economy.bank(), streak: s.streak,
      daily: s.daily_available ? economy.DAILY + Math.min(economy.STREAK_MAX, economy.STREAK_STEP * s.streak) - (s.loan || 0) : 0,
      dailyAt: economy.nextDailyAt(now), loan: economy.loanButtons(id, null, now).length ? economy.LOAN : 0, loanDue: economy.LOAN_DUE,
      jail: economy.jailedUntil(id, now) || null,
      stats: c ? { games: c.games, net: c.net, best: c.best, mult: c.mult || null } : null,
    };
  }
  // fresh : page qu'on ouvre, on ne ressort pas une partie déjà finie. elsewhere : ce jeu est occupé par une partie sur Discord.
  function state(user, jeu, { fresh = false } = {}) {
    const live = ENGINES[jeu].of(user.id);
    const elsewhere = Boolean(live && live.channelId !== WEB);
    if (jeu === 'crash') return { me: wallet(user.id, jeu), elsewhere, ...roundView() };
    const g = live && !elsewhere ? live : seats.get(`${jeu}:${user.id}`);
    return { me: wallet(user.id, jeu), elsewhere, now: Date.now(), game: g && !(fresh && done(g)) ? viewOf(jeu, g) : null };
  }

  function play(user, jeu, b) {
    const bet = economy.parseBet(b.mise, economy.balance(user.id), blackjack.MAX_BET) ?? -1;
    const base = { userId: user.id, channelId: WEB, bet };
    const res = jeu === 'crash' ? crash.open({ ...base, auto: crash.parseAuto(b.auto) })
      : ENGINES[jeu].start(jeu === 'mines' ? { ...base, mines: int(b.mines) } : base);
    if (res.ok) {
      if (jeu !== 'crash') seats.set(`${jeu}:${user.id}`, res.game);
      log(`site /${jeu} user=${user.id} bet=${bet} id=${res.game.id}`);
    }
    return res;
  }
  function move(user, jeu, b) {
    if (!own(MOVES[jeu], b.action)) return { ok: false, reason: 'cant' };
    const g = ENGINES[jeu].get(String(b.id));
    // Le moteur vérifie que c'est bien sa partie ; une partie lancée sur Discord se joue sur Discord.
    if (!g || g.channelId !== WEB) return { ok: false, reason: 'gone' };
    const res = MOVES[jeu][b.action](g.id, user.id, b);
    if (res.ok && jeu !== 'crash' && done(g)) log(`site ${jeu} done id=${g.id} outcome=${g.result.outcome} net=${g.result.net}`);
    return res;
  }
  function claim(user) {
    const res = economy.claimDaily(user.id);
    if (!res.ok) return { ok: false, reason: 'taken' };
    log(`site quotidien user=${user.id} amount=${res.amount} repaid=${res.repaid}`);
    return { ok: true, note: `Quotidien pris : +${economy.fmt(res.amount)}${res.repaid ? `, dont ${economy.fmt(res.repaid)} repris par la banque pour ton prêt` : ''}. Série de ${economy.plural(res.streak, 'jour')}.` };
  }
  function borrow(user) {
    const res = economy.borrow(user.id);
    if (!res.ok) return res;
    log(`site pret user=${user.id}`);
    return { ok: true, note: `La banque te prête ${economy.fmt(economy.LOAN)}. Elle reprendra ${economy.fmt(economy.LOAN_DUE)} sur ton prochain quotidien.` };
  }

  function tooFast(id, now = Date.now()) {
    const b = bursts.get(id);
    if (!b || now - b.at > BURST_MS) { bursts.set(id, { at: now, n: 1 }); return false; }
    b.n += 1;
    return b.n > BURST;
  }

  /** Une demande de la page ({ jeu, action, … }). Renvoie null si elle n'a pas de sens. */
  function act(user, b) {
    if (!b || typeof b !== 'object' || !own(ENGINES, b.jeu) || typeof b.action !== 'string') return null;
    faces.set(user.id, { name: nameOf(user.id) || user.name, avatar: user.avatar || null });
    let res;
    if (b.action === 'etat') res = { ok: true };
    else if (!(b.jeu === 'crash' && b.action === 'encaisser') && tooFast(user.id)) res = { ok: false, reason: 'fast' };
    else if (b.action === 'jouer') res = play(user, b.jeu, b);
    else if (b.action === 'quotidien') res = claim(user);
    else if (b.action === 'pret') res = borrow(user);
    else res = move(user, b.jeu, b);
    return { ok: res.ok, ...(res.ok ? {} : { error: why(res) }), ...(res.note ? { note: res.note } : {}), ...state(user, b.jeu) };
  }

  return { act, state, stream };
}

const RULES = {
  minBet: blackjack.MIN_BET, maxBet: blackjack.MAX_BET,
  mines: { cells: mines.CELLS, min: mines.MIN_MINES, max: mines.MAX_MINES, start: mines.DEFAULT_MINES, first: Array.from({ length: mines.MAX_MINES }, (_, i) => mines.multiplier(i + 1, 1)) },
  pont: { mults: Array.from({ length: pont.STEPS }, (_, i) => pont.multiplier(i + 1)) },
};

module.exports = { createCasino, GAMES: Object.keys(ENGINES), RULES };
