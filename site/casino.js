'use strict';

/**
 * Casino du site : blackjack, mines, pont, plus haut ou plus bas et crash joués dans le navigateur (échecs, puissance 4 et pierre-feuille-ciseaux :
 * site/duels.js ; casse : site/casse.js ; roulette : site/roulette.js ; baccarat : site/baccarat.js ; poker : site/poker.js ; chaos : site/chaos.js).
 *
 * Mêmes moteurs que sur Discord (src/), donc mêmes règles, mêmes ROY, même banque et mêmes bilans : ce module ne fait que
 * traduire. Le site tourne dans le pont, les parties en mémoire et la minuterie (src/slash_games.js) sont donc communes, et on
 * n'a qu'une partie par jeu à la fois, Discord et site confondus. Au crash, la manche est la même que sur Discord.
 *
 * Une mise est prélevée par l'API des ROY avant la partie (charge, src/economy.js) : ces actions-là attendent sa réponse.
 *
 * La page n'envoie que des intentions (« cette case », « j'encaisse »). Elle ne reçoit jamais ce que le joueur ne doit pas
 * savoir : les mines, la vitre qui tient, la carte cachée du croupier, le point de crash.
 */

const { AsyncLocalStorage } = require('async_hooks');
const onServer = require('../src/on_server');
const economy = require('../src/economy');
const airdrop = require('../src/airdrop');
const blackjack = require('../src/blackjack');
const mines = require('../src/mines');
const cascade = require('../src/cascade');
const pont = require('../src/pont');
const poulet = require('../src/poulet');
const hilo = require('../src/hilo');
const baccarat = require('../src/baccarat');
const crash = require('../src/crash');
const pfc = require('../src/duel');
const echecs = require('../src/echecs');
const puissance4 = require('../src/puissance4');
const roulette = require('../src/roulette');
const poker = require('../src/poker');
const chaos = require('../src/chaos');
const pluie = require('../src/pluie');
const casse = require('../src/casse');
const braquage = require('../src/braquage');
const usermem = require('../src/usermem');
const duels = require('./duels');
const heist = require('./casse');
const wheel = require('./roulette');
const punto = require('./baccarat');
const cards = require('./poker');
const shed = require('./chaos');
const market = require('./bourse');
const shop = require('./boutique');
const slots = require('../src/slots');
const dice = require('../src/dice');

const { WEB } = crash;
const ENGINES = { blackjack, mines, cascade, dice, slots, pont, poulet, hilo, crash };
// Une seule table chacun, commune à Discord et au site.
const ROOMS = { casse: heist.createCasse, roulette: wheel.createRoulette, baccarat: punto.createBaccarat, poker: cards.createPoker, chaos: shed.createChaos, bourse: market.createBourse, boutique: shop.createBoutique };
const GAMES = [...Object.keys(ENGINES), ...Object.keys(ROOMS), ...duels.GAMES];
const BOARD = 10; // lignes de chaque classement de l'accueil
const FEED = 12; // lignes du tableau des parties
const STREAMS_MAX = 60;
const STREAMS_EACH = 4; // onglets d’une même personne : elle ne prend pas les places des autres
const STREAM_MS = 5 * 60_000; // au-delà, la page se reconnecte entre deux manches : la session et l'appartenance sont revérifiées
const BEAT_MS = 20_000; // le proxy coupe une connexion muette au bout d'une minute
const BURST_MS = 5_000;
const BURST = 40;
const GIFT_ANNOUNCE_MS = 15_000; // entre deux dons annoncés d'une même personne (chaque annonce notifie)

const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);
const int = (v) => (Number.isInteger(v) ? v : -1);

const WHY = {
  gone: 'Cette partie est terminée.',
  cant: 'Action impossible maintenant.',
  dealer: 'Le croupier joue, patience.',
  bet: `Mise entre ${blackjack.MIN_BET} et ${economy.fmt(blackjack.MAX_BET)}.`,
  mines: `Entre ${mines.MIN_MINES} et ${mines.MAX_MINES} mines.`,
  auto: `Encaissement auto entre ×1,01 et ×${crash.MAX_MULT}, ou vide.`,
  jail: 'Tu es en prison après un casse raté : joue pour le fun avec une mise de 0, ou demande à un pote de payer ta caution (/roy caution sur Discord).',
  get bank() { return `La banque ne paie pas plus de ${economy.sharePct()} % de ce qu'elle a sur une partie : mise moins, ou joue pour le fun avec 0.`; },
  busy: 'Tu as déjà une partie de ce jeu en cours dans un salon de Discord : finis-la là-bas.',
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
  ...duels.WHY,
};
const why = (res) => res.error || economy.moneyWhy(res) || (res.reason === 'funds' ? `Pas assez de ROY : il te reste ${economy.fmt(res.balance)}.` : WHY[res.reason] || WHY.cant);

// Phrase de fin tirée une fois par partie : la page relit l'état plusieurs fois.
const said = (jeu, g) => { if (!g.said) g.said = ENGINES[jeu].phrase(g); return g.said; };
// Ce que la page a le droit de voir d'une partie. Le reste n'arrive qu'à la fin (state « done »).
const done = (g) => g.state === 'done';
const VIEWS = {
  dice: (g) => ({ roll: g.result.roll, chance: g.result.chance, over: g.result.over }), // réglée d'un coup : rien à cacher
  cascade: (g) => ({ risk: g.risk, path: g.result.path, slot: g.result.slot }), // réglée d'un coup : rien à cacher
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
  poulet: (g) => ({
    level: g.level, steps: g.steps, cash: poulet.cashValue(g), deadline: g.deadline,
    mult: g.steps ? poulet.multiplier(g.level, g.steps) : 1,
    next: g.steps < poulet.LEVELS[g.level].lanes ? poulet.multiplier(g.level, g.steps + 1) : null,
    ...(done(g) ? { hit: g.hit } : {}), // la voie du camion n'arrive qu'à la fin
  }),
  hilo: (g) => ({
    cards: g.cards, picks: g.picks.length, cash: hilo.cashValue(g), deadline: g.deadline, mult: hilo.multiplier(g),
    sides: Object.fromEntries(['up', 'down'].map((s) => [s, { label: hilo.choice(hilo.current(g), s), mult: hilo.multiplier(g, s), wins: hilo.wins(hilo.current(g), s) }])),
  }),
  // Tour déjà réglé : la page reçoit ses étapes et les montre.
  slots: (g) => ({ machine: g.machine, steps: g.result.steps, scale: g.result.scale }),
  blackjack: (g) => {
    const shown = done(g) || g.revealed ? g.dealer : g.dealer.slice(0, 1);
    const hand = (cards) => ({ cards, total: blackjack.total(cards), soft: blackjack.isSoft(cards) });
    const playing = g.state === 'playing';
    return {
      dealer: { ...hand(shown), hidden: g.dealer.length - shown.length },
      hands: g.hands.map((h, i) => ({ ...hand(h.cards), bet: h.bet, ...(done(g) ? { outcome: g.result.hands[i].outcome, net: g.result.hands[i].net } : {}) })),
      active: g.active, total: blackjack.totalBet(g), deadline: g.deadline,
      canDouble: playing && blackjack.canDouble(g), canSplit: playing && blackjack.canSplit(g),
    };
  },
};
// Jackpots tombés avec une partie, pour la page ; rien le plus souvent.
const wonView = (won) => (won?.length ? { jackpots: won.map(({ name, amount }) => ({ name, amount })) } : {});
function viewOf(jeu, g) {
  if (!g) return null;
  const r = g.result;
  return {
    id: g.id, state: g.state, bet: g.bet ?? g.baseBet, ...VIEWS[jeu](g),
    ...(done(g) ? { result: { no: r.no || null, outcome: r.outcome, net: r.net, mult: r.mult ?? null, timeout: r.timeout, due: r.due, payout: r.payout, phrase: said(jeu, g), ...wonView(r.jackpots) } } : {}),
  };
}

const MOVES = {
  cascade: {}, // une mise, une bille : rien d'autre à faire
  dice: {},
  slots: {},
  mines: { case: (id, user, b) => mines.reveal(id, user, int(b.n)), encaisser: (id, user) => mines.cashOut(id, user) },
  pont: { pas: (id, user, b) => pont.step(id, user, b.cote === 'L' ? 'L' : b.cote === 'R' ? 'R' : ''), encaisser: (id, user) => pont.cashOut(id, user) },
  poulet: { avancer: (id, user, b) => poulet.step(id, user, Number.isInteger(b.de) ? b.de : null), encaisser: (id, user) => poulet.cashOut(id, user) },
  hilo: { choisir: (id, user, b) => hilo.guess(id, user, String(b.cote)), encaisser: (id, user) => hilo.cashOut(id, user) },
  blackjack: {
    tirer: (id, user) => blackjack.hit(id, user), rester: (id, user) => blackjack.stand(id, user),
    doubler: (id, user) => blackjack.double(id, user), separer: (id, user) => blackjack.split(id, user),
  },
  crash: { encaisser: (id, user, b) => crash.cashWeb(id, user, b.vu) },
};

/**
 * person(id) : { name, avatar } d'un membre, ou null s'il est en opt-out (affiché sans nom) ; players() : membres qu'on peut défier (site/data.js).
 * discord : messages des jeux à plusieurs lancés ici, défis, crash, casse, roulette et poker { post(jeu, partie), sync(jeu, partie, coup) }
 * (src/slash_games.js), absent en démo ; say(message) : un message dans le salon du casino (don annoncé).
 */
function createCasino({ person = () => ({}), players: everyone = () => [], discord: hooks = {}, log = () => {} } = {}) {
  // Un visiteur d'un autre serveur (user.outsider, casino ouvert à tous le 29 déc. 2026) : pendant sa demande, les membres de la
  // maison n'ont ni nom ni avatar, il ne peut en choisir aucun, et rien de ce qu'il fait n'est publié sur Discord.
  const visitor = new AsyncLocalStorage();
  const seenBy = (user, fn) => (user.outsider ? visitor.run(user.id, fn) : fn());
  const hidden_ = (id) => { const v = visitor.getStore(); return Boolean(v) && v !== id && onServer.home(id); };
  const players = () => (visitor.getStore() ? [] : everyone());
  const quiet = (name) => hooks[name] && ((...args) => (visitor.getStore() ? (name === 'say' ? Promise.resolve() : undefined) : hooks[name](...args)));
  const discord = { post: quiet('post'), sync: hooks.sync, say: quiet('say') };
  const seats = new Map(); // `${jeu}:${membre}` -> sa dernière partie sur le site (gardée finie : la page vient chercher le résultat)
  const sessions = new Map(); // membre venu sur le site -> { name, avatar } de sa session, à défaut de la liste du serveur
  const bursts = new Map(); // membre -> { at, n }
  const streams = new Map(); // page ouverte sur le crash -> son visiteur
  const announced = new Map(); // membre -> son dernier don annoncé
  let round = null; // dernière manche de crash montrée ici
  const face = (id) => {
    const p = hidden_(id) ? null : person(id);
    if (!p) return {};
    const s = sessions.get(id) || {};
    return { name: p.name || s.name || null, avatar: p.avatar || s.avatar || null, crown: economy.crownsOf(id) };
  };
  const versusGames = duels.createDuels({ face, players, log, ...discord });
  const rooms = Object.fromEntries(Object.entries(ROOMS).map(([jeu, create]) => [jeu, create({ face, log, ...discord })]));

  // ---------- crash : une manche commune avec Discord, poussée à toutes les pages ouvertes ----------
  function roundView() {
    const g = round;
    if (!g) return { now: Date.now(), past: crash.history(), game: null };
    return { now: Date.now(), past: crash.history(), game: {
      id: g.id, state: g.state, launchAt: g.launchAt, flyAt: g.flyAt,
      players: [...g.players.values()].map((p) => ({
        id: p.id, ...face(p.id), bet: p.bet, auto: p.auto, limit: p.limit, cashed: p.cashed, payout: p.payout, due: p.due || null,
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
      for (const [s, user] of streams) s.write(user.outsider ? `data: ${JSON.stringify(seenBy(user, roundView))}\n\n` : data);
    });
  });
  function stream(user, res, headers) {
    if (streams.size >= STREAMS_MAX || [...streams.values()].filter((u) => u.id === user.id).length >= STREAMS_EACH) { res.writeHead(503, headers); res.end(); return; }
    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    const since = Date.now();
    streams.set(res, user);
    crash.viewing(user.id, true); // il verra le crash ici : il ne peut plus encaisser sur Discord après l'annonce (src/crash.js)
    const beat = setInterval(() => {
      if (Date.now() - since > STREAM_MS && !(round && !done(round))) res.end(); else res.write(':\n\n');
    }, BEAT_MS);
    beat.unref();
    res.on('close', () => { clearInterval(beat); streams.delete(res); crash.viewing(user.id, false); });
    res.write(`retry: 1000\ndata: ${JSON.stringify(seenBy(user, roundView))}\n\n`);
  }

  // ---------- parties et porte-monnaie ----------
  const pots = () => Object.fromEntries(economy.jackpotsNow().map((j) => [j.key, j.amount])); // { mega, petit } ; vide : pas de jackpot
  // Plus grosse mise que la banque accepte au jeu ouvert, affichée sous le champ : un nombre, ou un par nombre de mines ou par risque.
  const most = {
    blackjack: () => blackjack.maxStake(), pont: () => pont.maxStake(), poulet: () => Object.fromEntries(Object.keys(poulet.LEVELS).map((k) => [k, poulet.maxStake(k)])), hilo: () => hilo.maxStake(),
    mines: () => Object.fromEntries(Array.from({ length: mines.MAX_MINES - mines.MIN_MINES + 1 }, (_, i) => [mines.MIN_MINES + i, mines.maxStake(mines.MIN_MINES + i)])),
    slots: () => slots.maxBet(),
    dice: () => economy.maxWin(), // la page en tire la mise max selon la chance réglée
    cascade: () => Object.fromEntries(Object.keys(cascade.RISKS).map((risk) => [risk, cascade.maxBet(risk)])),
  };
  function wallet(id, jeu, now = Date.now()) {
    const s = economy.summary(id, now);
    const c = economy.casinoOf(id)[jeu];
    const closed = economy.closedFor(id); // pas de quoi miser pour l'instant (pas de compte ROY…) : la page dit pourquoi
    return {
      balance: s.balance, bank: economy.bank() || (closed ? null : 0), streak: s.streak, closed, daily: closed ? null : economy.dailyOffer(id, now), dailyAt: economy.nextDailyAt(now), loan: economy.loanButtons(id, null, now).length ? economy.LOAN : 0, loanDue: economy.LOAN_DUE,
      jail: economy.jailedUntil(id, now) || null, crown: { level: economy.crownsOf(id), max: economy.CROWNS.length }, jackpots: pots(), airdrop: closed || !onServer.home(id) ? null : airdrop.view(id, now), away: !economy.mayDaily(id), invite: economy.INVITE,
      most: economy.bank() && own(most, jeu) ? most[jeu]() : null,
      ...(jeu === 'dice' ? { history: dice.historyOf(id) } : {}),
      stats: c ? { games: c.games, net: c.net, best: c.best, mult: c.mult || null } : null,
    };
  }
  // fresh : page qu'on ouvre, on ne ressort pas une partie déjà finie. elsewhere : ce jeu est occupé par une partie sur Discord.
  function state(user, jeu, { fresh = false } = {}) {
    if (own(rooms, jeu)) return { me: wallet(user.id, jeu), ...rooms[jeu].state(user, { fresh }) };
    if (versusGames.has(jeu)) return { me: wallet(user.id, jeu), ...versusGames.state(user, jeu, { fresh }) };
    const live = ENGINES[jeu].of?.(user.id); // Cascade : jamais de partie en cours
    const elsewhere = Boolean(live && (jeu === 'crash' ? !live.web : live.channelId !== WEB));
    if (jeu === 'crash') return { me: wallet(user.id, jeu), elsewhere, ...roundView() };
    const g = live && !elsewhere ? live : seats.get(`${jeu}:${user.id}`);
    return { me: wallet(user.id, jeu), elsewhere, now: Date.now(), game: g && !(fresh && done(g)) ? viewOf(jeu, g) : null };
  }

  async function play(user, jeu, b) {
    const bet = economy.parseBet(b.mise, economy.balance(user.id), blackjack.MAX_BET) ?? -1;
    const base = { userId: user.id, channelId: WEB, bet };
    const res = await economy.charge(user.id, jeu, () => (jeu === 'crash' ? crash.open({ ...base, auto: crash.parseAuto(b.auto) })
      : ENGINES[jeu].start(jeu === 'mines' ? { ...base, mines: int(b.mines) } : jeu === 'cascade' ? { ...base, risk: String(b.risque) } : jeu === 'dice' ? { ...base, chance: int(b.chance), over: String(b.dessus) !== '0' } : jeu === 'slots' ? { ...base, machine: String(b.machine) } : jeu === 'poulet' ? { ...base, level: String(b.risque) } : base)));
    if (res.reason === 'bank' && res.max > 0 && jeu === 'slots') return { ...res, error: `La banque ne suit pas plus de ${economy.fmt(res.max)} de mise aux machines à sous en ce moment : mise moins, ou joue avec 0.` };
    if (res.reason === 'bank' && res.max > 0 && jeu === 'dice') return { ...res, error: `À cette chance, la banque ne suit pas plus de ${economy.fmt(res.max)} de mise en ce moment : mise moins, augmente ta chance, ou joue avec 0.` };
    if (res.reason === 'chance') return { ...res, error: 'Chance entre 1 et 95 %.' };
    if (res.reason === 'level') return { ...res, error: 'Choisis une difficulté.' };
    if (res.reason === 'machine') return { ...res, error: 'Choisis une machine.' };
    if (res.reason === 'bank' && res.max > 0) return { ...res, error: `À ce risque, la banque ne suit pas plus de ${economy.fmt(res.max)} de mise en ce moment : mise moins, baisse le risque, ou joue avec 0.` };
    if (res.ok) {
      if (jeu !== 'crash') seats.set(`${jeu}:${user.id}`, res.game);
      else if (res.created) discord.post?.('crash', res.game); // publiée dans le salon du casino : on y monte aussi à bord
      log(`site /${jeu} user=${user.id} bet=${bet} id=${res.game.id}`);
    }
    return res;
  }
  async function move(user, jeu, b) {
    if (!own(MOVES[jeu], b.action)) return { ok: false, reason: 'cant' };
    const g = ENGINES[jeu].get(String(b.id));
    // Le moteur vérifie que c'est bien sa partie ; une partie lancée sur Discord se joue sur Discord (sauf la manche de crash).
    if (!g || (jeu !== 'crash' && g.channelId !== WEB)) return { ok: false, reason: 'gone' };
    const run = () => MOVES[jeu][b.action](g.id, user.id, b);
    const res = ['doubler', 'separer'].includes(b.action) ? await economy.charge(user.id, jeu, run) : run(); // ces deux-là remisent
    if (res.ok && jeu !== 'crash' && done(g)) log(`site ${jeu} done id=${g.id} outcome=${g.result.outcome} net=${g.result.net}`);
    return res;
  }
  async function claim(user) {
    await economy.fresh(user.id);
    const res = economy.claimDaily(user.id);
    if (!res.ok) return { ok: false, reason: res.reason || 'taken' };
    log(`site quotidien user=${user.id} amount=${res.amount} repaid=${res.repaid}`);
    return { ok: true, note: `Quotidien pris : +${economy.fmt(res.amount)}${res.repaid ? `, dont ${economy.fmt(res.repaid)} repris par la banque pour ton prêt` : ''}. Série de ${economy.plural(res.streak, 'jour')}.` };
  }
  // Courbe du solde, dans le portefeuille.
  async function curve(user) {
    const res = await economy.history(user.id);
    return res.ok ? { ok: true, extra: { history: res.points } } : res;
  }
  async function borrow(user) {
    await economy.fresh(user.id);
    const res = economy.borrow(user.id);
    if (!res.ok) return res;
    log(`site pret user=${user.id}`);
    return { ok: true, note: `La banque te prête ${economy.fmt(economy.LOAN)}. Elle reprendra ${economy.fmt(economy.LOAN_DUE)} sur ton prochain quotidien.` };
  }

  // Don à un membre, comme /roy donner ; le message dans le salon (qui notifie qui reçoit) seulement si la page le demande.
  async function donate(user, b) {
    const to = String(b.membre);
    const target = players().find((p) => p.id === to && p.id !== user.id);
    if (!target) return { ok: false, error: 'Choisis un membre dans la liste.' };
    const announce = b.salon !== 'non';
    if (announce && Date.now() - (announced.get(user.id) || 0) < GIFT_ANNOUNCE_MS) return { ok: false, error: 'Attends quelques secondes avant d’annoncer un autre don, ou envoie-le sans annonce.' };
    await economy.fresh(user.id, to);
    const have = economy.balance(user.id);
    const res = await economy.give(user.id, to, economy.parseBet(b.montant, have, have) ?? 0);
    if (!res.ok) {
      const error = { amount: 'Montant invalide.', noaccount: 'Cette personne n’a pas encore de compte ROY.' }[res.reason];
      return error ? { ...res, error } : res;
    }
    log(`site don user=${user.id} target=${to} amount=${res.amount} announce=${announce}`);
    let said = announce ? '' : ' Rien n’est affiché sur Discord.';
    if (announce && discord.say) {
      announced.set(user.id, Date.now());
      said = await discord.say(economy.giveMessage(user.id, to, res)).then(() => ' Annoncé sur Discord.', (err) => {
        log(`site don announce failed: ${err.message}`);
        return ' L’annonce sur Discord n’est pas partie.';
      });
    }
    return { ok: true, note: `${economy.fmt(res.amount)} donnés à ${target.name}.${res.later ? ' La banque ne répond pas : le don partira dès qu’elle répondra.' : ''}${said}` };
  }

  function tooFast(id, now = Date.now()) {
    const b = bursts.get(id);
    if (!b || now - b.at > BURST_MS) { bursts.set(id, { at: now, n: 1 }); return false; }
    b.n += 1;
    return b.n > BURST;
  }

  /** Une demande de la page ({ jeu, action, … }). Renvoie null si elle n'a pas de sens. */
  async function act(user, b) {
    if (!b || typeof b !== 'object' || !GAMES.includes(b.jeu) || typeof b.action !== 'string') return null;
    sessions.set(user.id, { name: user.name, avatar: user.avatar || null });
    let res;
    const neuf = b.action === 'etat' && b.neuf === true; // page tout juste affichée : comme à son ouverture, solde relu
    if (neuf) await economy.fresh(user.id);
    if (b.action === 'etat') res = { ok: true };
    else if (!(b.jeu === 'crash' && b.action === 'encaisser') && tooFast(user.id)) res = { ok: false, reason: 'fast' };
    else if (b.action === 'quotidien') res = await claim(user);
    else if (b.action === 'pret') res = await borrow(user);
    else if (b.action === 'courbe') res = await curve(user);
    else if (b.action === 'donnables') res = { ok: true, extra: { membres: players().filter((p) => p.id !== user.id).map(({ id, name }) => ({ id, name })) } };
    else if (b.action === 'don') res = await donate(user, b);
    else if (own(rooms, b.jeu)) res = await rooms[b.jeu].act(user, b);
    else if (versusGames.has(b.jeu)) res = await versusGames.act(user, b.jeu, b);
    else if (b.action === 'jouer') res = await play(user, b.jeu, b);
    else res = await move(user, b.jeu, b);
    return { ok: res.ok, ...(res.ok ? {} : { error: why(res) }), ...(res.note ? { note: res.note } : {}), ...res.extra, ...state(user, b.jeu, { fresh: neuf }) };
  }

  // Accueil : porte-monnaie et classements (les mêmes que /roy classement et /roy casino), sans les membres en opt-out.
  // Chaque ligne : { id, name, avatar, v: valeur, k: jeu } ; mine : sa propre ligne, avec sa place, s'il n'est pas dans le haut.
  function lobby(user) {
    const boards = economy.casinoBoards();
    const hidden = usermem.loadOptoutFresh();
    const table = (all, value, kind = () => null) => {
      const rows = all.filter((r) => r.id === user.id || (!user.outsider && !hidden.has(r.id))); // classements : ceux de la maison
      const line = (r, i) => ({ id: r.id, ...face(r.id), place: i + 1, v: value(r), k: kind(r) });
      const me = rows.findIndex((r) => r.id === user.id);
      return { list: rows.slice(0, BOARD).map(line), mine: me >= BOARD ? line(rows[me], me) : null };
    };
    const w = economy.jackpotWins()[0];
    return {
      me: wallet(user.id, GAMES[0]),
      last: w ? { ...w, ...face(w.id), ...(w.id === user.id ? { name: user.name } : hidden.has(w.id) ? { id: null } : {}) } : null,
      boards: {
        rich: table(economy.ladder(), (r) => r.balance),
        net: table(boards.net, (r) => r.net),
        best: table(boards.best, (r) => r.best.v, (r) => r.best.k),
      },
    };
  }

  // Tableau des parties et compteurs « en jeu » (Discord et site confondus), sur l'accueil et sous chaque jeu.
  function salle(user) {
    const hidden = usermem.loadOptoutFresh();
    const all = economy.recentGames();
    const line = (r) => ({ ...r, ...face(r.id), ...(r.id === user.id ? { name: user.name } : {}) });
    const cards = poker.current(); const wheelRound = roulette.current(); const dealRound = baccarat.current(); const crew = casse.current(); const mess = chaos.current();
    return {
      feed: all.filter((r) => r.id === user.id || !hidden.has(r.id)).slice(0, FEED).map(line),
      mine: all.filter((r) => r.id === user.id).slice(0, FEED).map(line),
      bank: economy.bank(), jackpots: pots(),
      live: {
        ...Object.fromEntries(Object.entries({ blackjack, mines, pont, poulet, hilo, pfc, echecs, puissance4 }).map(([k, m]) => [k, m.live()])),
        crash: round && !done(round) ? round.players.size : 0, roulette: wheelRound ? wheelRound.players.size : 0, baccarat: dealRound ? dealRound.players.size : 0,
        poker: cards ? poker.seated(cards).length : 0, chaos: mess ? mess.seats.length : 0, casse: crew ? crew.players.size : 0, boutique: pluie.current()?.state === 'open' ? 1 : 0,
      },
    };
  }

  // Casino d'un membre, sur sa fiche : les chiffres de /roy solde et /roy stats. null s'il est en opt-out (sauf pour lui-même).
  // Aucune demande à l'API : regarder une fiche n'ouvre pas de compte.
  function record(user, id) {
    const hidden = usermem.loadOptoutFresh();
    if (id !== user.id && hidden.has(id)) return null;
    const rich = economy.ladder().filter((r) => r.id === user.id || !hidden.has(r.id));
    const place = rich.findIndex((r) => r.id === id);
    const s = economy.summary(id);
    return {
      balance: place < 0 ? null : rich[place].balance, place: place + 1, of: rich.length, streak: s.streak, title: s.title || null, crown: { level: s.crowns || 1, name: economy.crownName(s.crowns || 1), max: economy.CROWNS.length }, jail: s.jail || null,
      games: Object.entries(economy.casinoOf(id)).filter(([, c]) => c.games).map(([k, c]) => ({ k, ...c })).sort((a, b) => b.games - a.games),
      heists: braquage.stats()[id] || null,
    };
  }

  return {
    record, stream, wallet, fresh: economy.fresh,
    act: (user, b) => seenBy(user, () => act(user, b)),
    state: (user, jeu, opts) => seenBy(user, () => state(user, jeu, opts)),
    lobby: (user) => seenBy(user, () => lobby(user)),
    salle: (user) => seenBy(user, () => salle(user)),
    challenges: (user) => seenBy(user, () => versusGames.pending(user.id)),
    live: (user) => seenBy(user, () => [...versusGames.live(user.id), ...rooms.chaos.live(user.id)]),
  };
}

// Ce que la page montre de chaque machine : son nom, ses gains (déjà réglés) et ses bonus.
const SLOT_PAGE = {
  cochons: { art: 'slot-cochons', hook: 'Casques, maisons et grand méchant loup', counts: ['3', '4', '5'], notes: ['Gains par chemin (243) : un symbole doit se suivre depuis le rouleau de gauche ; la porte remplace tous les symboles.', '6 casques : 5 tours gratuits. Chaque casque pose une maison de paille ou la fait monter (bois, brique, villa) ; 3 casques sur un tour en ajoutent un. Puis le loup souffle et chaque maison paie, jusqu’à la villa à ×500.', '3 scies (rouleaux 1, 3 et 5) : la roue, avec des multiplicateurs, MINI ×25, MINEUR ×50, MAJEUR ×100, GRAND ×500, ou des maisons offertes.'] },
  minuit: { art: 'slot-minuit', hook: 'La hotte à cinq paliers', counts: ['3', '4', '5'], notes: ['Gains par chemin (243) : l’étoile remplace tous les symboles.', '3 cadeaux : la hotte s’ouvre pour 3 tours. Un cadeau s’ajoute au butin et remet les tours à 3. Tous les 3 cadeaux, un palier de plus : le butin est multiplié par ×1, ×2, ×3, ×5 puis ×10.'] },
  tresor: { art: 'slot-tresor', hook: 'Les symboles tombent, les orbes multiplient', counts: ['8-9', '10-11', '12+'], notes: ['8 symboles identiques n’importe où : ils paient, disparaissent et d’autres tombent.', 'Les orbes (×2 à ×100) s’additionnent et multiplient le gain du tour.', '4 sceaux : 7 tours gratuits, où les multiplicateurs s’ajoutent d’un tour à l’autre ; 3 sceaux en ajoutent 3.'] },
};
const slotRules = () => ({
  max: slots.MAX_WIN,
  machines: Object.fromEntries(Object.entries(slots.MACHINES).map(([k, m]) => [k, {
    label: m.label, ...SLOT_PAGE[k], reels: m.rules.reels, rows: m.rules.rows, show: m.rules.symbols.map(([sym]) => sym).filter((sym) => sym !== 'scie'),
    pays: Object.entries(m.rules.pays).map(([sym, list]) => [sym, list.map((v) => Math.round(v * m.SCALE * 100) / 100)]),
  }])),
});

const RULES = {
  get slots() { return slotRules(); },
  minBet: blackjack.MIN_BET, maxBet: blackjack.MAX_BET,
  cascade: { rows: cascade.ROWS, risk: cascade.DEFAULT_RISK, slots: Object.fromEntries(Object.keys(cascade.RISKS).map((k) => [k, cascade.slots(k)])), labels: Object.fromEntries(Object.entries(cascade.RISKS).map(([k, r]) => [k, r.label])) },
  dice: { min: dice.MIN_CHANCE, max: dice.MAX_CHANCE, preset: dice.DEFAULT_CHANCE },
  mines: { cells: mines.CELLS, min: mines.MIN_MINES, max: mines.MAX_MINES, start: mines.DEFAULT_MINES, first: Array.from({ length: mines.MAX_MINES }, (_, i) => mines.multiplier(i + 1, 1)) },
  poulet: { preset: poulet.DEFAULT_LEVEL, levels: Object.fromEntries(Object.entries(poulet.LEVELS).map(([k, l]) => [k, { label: l.label, chance: Math.round((l.safe / poulet.DRAW) * 100), mults: Array.from({ length: l.lanes }, (_, i) => poulet.multiplier(k, i + 1)) }])) },
  pont: { mults: Array.from({ length: pont.STEPS }, (_, i) => pont.multiplier(i + 1)) },
  duel: duels.RULES,
  casse: heist.RULES,
  roulette: wheel.RULES,
  baccarat: punto.RULES,
  poker: cards.RULES,
  chaos: shed.RULES,
  bourse: market.RULES,
};

module.exports = { createCasino, GAMES, RULES };
