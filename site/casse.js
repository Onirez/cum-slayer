'use strict';

/**
 * Casse de la banque sur le site (demandé par le créateur le 24 déc. 2026) : la même équipe que /casse (src/casse.js), une seule à la
 * fois. Chacun la rejoint et y joue d'ici ou depuis le message Discord ; une équipe ouverte ici est publiée dans le salon du casino.
 *
 * Le serveur décide de tout. La page ne reçoit jamais ce que l'équipe ne sait pas : portes gardées, code ou point faible, indices des
 * autres, choix du partage avant la fin.
 */

const braquage = require('../src/braquage');
const casse = require('../src/casse');
const economy = require('../src/economy');
const { WEB } = require('../src/game_table');
const slash = require('../src/slash');

const KEEP_MS = 10 * 60_000; // un casse fini reste affiché ce temps-là
const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);
const int = (v) => (Number.isInteger(v) ? v : -1);
const { fmt } = economy;
// Textes du moteur, écrits pour Discord : sans leurs emojis (la page a ses dessins), apostrophes comme sur le site.
const plain = (text) => text.replace(/\p{Extended_Pictographic}\ufe0f?\s?/gu, '').replace(/'/g, '’').trim();
const inTime = (until, now = Date.now()) => { const min = Math.max(1, Math.ceil((until - now) / 60_000)); return min < 60 ? `dans ${min} min` : `dans ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60}` : ''}`; };

const WHY = {
  jail: (r) => `Tu es en prison, sortie ${inTime(r.until)}.`,
  cooldown: (r) => `Tu sors d’un braquage, prochaine tentative ${inTime(r.until)}.`,
  shield: (r) => `La banque vient de se faire braquer, coffre sous bonne garde : retente ${inTime(r.until)}.`,
  bank: () => `La banque a moins de ${fmt(casse.MIN_BANK)} : le coffre ne vaut pas le déplacement.`,
  stake: () => `Mise entre ${fmt(casse.MIN_STAKE)} et ${fmt(casse.MAX_STAKE)}.`,
  taken: () => 'Ce rôle est déjà pris.',
  alone: () => `Il faut être au moins ${casse.MIN_TEAM}.`,
  not_host: () => 'Seul celui qui a monté le casse peut le lancer.',
  not_player: () => 'Tu ne fais pas partie de cette équipe.',
  not_turn: () => 'Ce n’est pas ton tour.',
  running: () => 'Une équipe est déjà dans la banque : attends qu’elle ait fini.',
  gone: () => 'Ce casse est déjà parti, ou terminé.',
  wait: () => 'Doucement, un casse, ça se prépare.',
};
const refused = (res) => (res.ok || !WHY[res.reason] ? res : { ...res, error: WHY[res.reason](res) });

// Ce que chaque étape montre, en plus de l'équipe et de ce qui s'est passé avant.
const STAGES = {
  lobby: (g) => {
    const o = casse.odds(g);
    return { chance: o.chance, loot: casse.lootFor(g, o.mult), tries: casse.triesFor(g) };
  },
  reperage: (g, id, votes) => ({ loot: g.loot, spotted: g.spotted, options: casse.DOORS.map((_, i) => votes(i)) }),
  imprevu: (g, id, votes) => {
    const e = casse.EVENTS[g.event];
    return { event: g.event, name: plain(e.name), text: plain(e.text), options: e.options.map((o, i) => ({ name: plain(o.name), effect: plain(o.effect), votes: votes(i) })) };
  },
  coffre: (g, id) => {
    const s = g.safe;
    return { max: s.max, tries: s.tries, entry: s.entry, turn: casse.turnOf(g), clue: s.clues.has(id) ? plain(s.clues.get(id)) : null };
  },
  fuite: (g, id, votes) => ({ options: Object.keys(casse.ROADS).map((k) => ({ key: k, chance: casse.roadChance(g, k), loot: casse.keptBy(g, k), votes: votes(k) })) }),
  partage: (g, id) => ({
    loot: g.kept, ready: [...g.votes.keys()], choice: g.votes.get(id) || null,
    parts: Object.fromEntries([...g.players.values()].map((p) => [p.id, { part: Math.floor((g.kept * p.stake) / g.pot), betray: casse.betrayChance(g, p) }])),
  }),
  done: (g) => {
    const r = g.result;
    return { result: {
      outcome: r.outcome, why: r.why || null, jail: r.jail || null, loot: r.loot || 0, gained: r.gained || 0, stolen: Boolean(r.stolen), watched: Boolean(r.watched),
      traitors: r.traitors || [], rows: r.rows || [], unlocked: (r.unlocked || []).map((u) => ({ id: u.id, label: u.label })), shield: braquage.BANK_SHIELD_MS / 3_600_000,
    } };
  },
};

/** face(id), post(jeu, partie) et sync(jeu, partie) : voir site/casino.js. */
function createCasse({ face, post = () => {}, sync = () => {}, log = () => {} }) {
  let last = null; // dernière équipe vue, gardée finie : les pages viennent chercher le résultat
  const closed = new Map(); // membre -> casse fini qu'il a déjà quitté des yeux (page rouverte)

  function current(now = Date.now()) {
    const g = casse.current();
    if (g) last = g;
    else if (last?.state === 'done' && now - last.endedAt > KEEP_MS) { last = null; closed.clear(); }
    return g || last;
  }

  function viewOf(g, id) {
    const votes = (choice) => [...g.votes].filter(([, v]) => v === choice).map(([who]) => who);
    return {
      id: g.id, state: g.state, kind: g.kind, deadline: g.deadline, host: g.hostId, inside: g.players.has(id),
      team: [...g.players.values()].map((p) => ({ id: p.id, ...face(p.id), role: p.role, stake: p.stake })),
      steps: g.steps.map((s) => ({ name: s.name, ok: s.ok, text: plain(s.text) })),
      ...STAGES[g.state](g, id, votes),
    };
  }

  function state(user, { fresh = false } = {}) {
    const now = Date.now();
    let g = current(now);
    if (fresh && g?.state === 'done') closed.set(user.id, g.id);
    if (g?.state === 'done' && closed.get(user.id) === g.id) g = null;
    const no = g && g.state !== 'done' && g.players.has(user.id) ? null : casse.refusal(user.id, now);
    const s = braquage.stats()[user.id];
    return {
      now, game: g ? viewOf(g, user.id) : null, alarm: braquage.alarm(now), no: no ? refused(no).error : economy.closedFor(user.id),
      record: s ? { heists: s.heists || 0, betrayals: s.betrayals || 0, loot: s.loot || 0 } : null,
    };
  }

  async function join(user, b) {
    const stake = economy.parseBet(b.mise, economy.balance(user.id), casse.MAX_STAKE) ?? -1;
    const role = own(casse.ROLES, b.role) ? b.role : 'cerveau';
    const cur = casse.current();
    if (cur && cur.state !== 'lobby') return { ok: false, reason: 'running' };
    if (cur) {
      const res = await economy.charge(user.id, 'casse', () => casse.join(cur.id, user.id, role, stake));
      if (res.ok) log(`site casse join user=${user.id} role=${role} stake=${stake} id=${cur.id}`);
      return res;
    }
    if (!slash.checkCooldown(casse.COMMAND_NAME, user.id, casse.COOLDOWN_MS).ok) return { ok: false, reason: 'wait' };
    const res = await economy.charge(user.id, 'casse', () => casse.open({ channelId: WEB, userId: user.id, stake, role }));
    if (!res.ok) return res;
    slash.markCooldown(casse.COMMAND_NAME, user.id);
    log(`site /casse user=${user.id} stake=${stake} role=${role} safe=${res.game.kind} id=${res.game.id}`);
    post('casse', res.game);
    return res;
  }
  // Coups pendant le casse : l'action du moteur et son argument.
  const PLAYS = {
    porte: (b) => ['door', int(b.n)], reaction: (b) => ['event', int(b.n)], chiffre: (b) => ['digit', int(b.n)], effacer: () => ['del'],
    percer: (b) => ['drill', int(b.n)], route: (b) => ['road', own(casse.ROADS, b.route) ? b.route : ''], choix: (b) => [own(casse.CHOICES, b.choix) ? b.choix : ''],
  };
  async function act(user, b) {
    if (b.action === 'jouer') { const res = await join(user, b); if (res.ok) sync('casse', res.game); return refused(res); }
    const id = String(b.id);
    let res;
    if (b.action === 'role') res = own(casse.ROLES, b.role) ? casse.pickRole(id, user.id, b.role) : { ok: false, reason: 'cant' };
    else if (b.action === 'quitter') res = casse.quit(id, user.id);
    else if (b.action === 'lancer') res = casse.launch(id, user.id);
    else res = own(PLAYS, b.action) ? casse.play(id, user.id, ...PLAYS[b.action](b)) : { ok: false, reason: 'cant' };
    if (res.ok && res.ask) return { ok: false, reason: 'cant' }; // pas encore dans l'équipe : il faut une mise (jouer)
    if (res.ok) sync('casse', res.game);
    return refused(res);
  }

  return { state, act };
}

const RULES = {
  minStake: casse.MIN_STAKE, maxStake: casse.MAX_STAKE, minTeam: casse.MIN_TEAM, codeLen: casse.CODE_LEN, grid: [casse.GRID_W, casse.GRID_H],
  jail: casse.JAIL_MS / 3_600_000, traitorJail: casse.TRAITOR_JAIL_MS / 3_600_000, watchFee: Math.round(casse.WATCH_FEE * 100),
  roles: Object.entries(casse.ROLES).map(([key, r]) => ({ key, name: r.name, bonus: plain(r.bonus) })),
  doors: casse.DOORS.map(([, name]) => plain(name)), roads: Object.fromEntries(Object.entries(casse.ROADS).map(([k, r]) => [k, plain(r.name)])),
};

module.exports = { createCasse, RULES };
