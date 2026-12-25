'use strict';
// Calculs de la page des stats du casino (/admin/casino) à partir du journal des parties (src/casino_log.js) et, pour « Tout »,
// des bilans gardés depuis le début (data/economy.json), plus anciens que le journal. Aucun accès disque ni Discord ici.

const DAY_MS = 86_400_000;
const BETS = [['1 à 49', 50], ['50 à 99', 100], ['100 à 249', 250], ['250 à 499', 500], ['500 à 999', 1000], ['1 000 à 4 999', 5000], ['5 000 et plus', Infinity]];
const WEEKDAYS = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
const TOP = 10;
const DAYS_SHOWN = 30;
const LAST = 40;

const paris = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' });
const EN = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
function when(t) {
  const p = Object.fromEntries(paris.formatToParts(t).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), weekday: EN[p.weekday] };
}

// Une case de totaux. seen : parties dont l'issue est comptée (les bilans d'avant ce compteur en ont moins que games).
const zero = () => ({ games: 0, bet: 0, net: 0, seen: 0, wins: 0, won: 0, lost: 0, best: 0, worst: 0, maxBet: 0, mult: 0, jackpots: 0, jackpot: 0, last: 0 });
function addEntry(s, e) {
  const net = e.p - e.b;
  s.games += 1; s.seen += 1; s.bet += e.b; s.net += net;
  if (net > 0) { s.wins += 1; s.won += net; } else s.lost -= net;
  s.best = Math.max(s.best, net); s.worst = Math.min(s.worst, net); s.maxBet = Math.max(s.maxBet, e.b); s.mult = Math.max(s.mult, e.m || 0);
  if (e.j) { s.jackpots += 1; s.jackpot += e.j; }
  s.last = Math.max(s.last, e.t);
}
function addTotals(s, t) {
  for (const k of ['games', 'bet', 'net', 'seen', 'wins', 'won', 'lost']) s[k] += t[k] || 0;
  s.best = Math.max(s.best, t.best || 0); s.mult = Math.max(s.mult, t.mult || 0);
}
// Ratios lisibles : part des parties gagnées, part des mises rendue au joueur, mise moyenne, gain de la banque.
const done = (s) => ({ ...s, bank: -s.net || 0, rate: s.seen ? s.wins / s.seen : null, rtp: s.bet ? (s.bet + s.net) / s.bet : null, avg: s.games ? Math.round(s.bet / s.games) : 0 });

// entries : le journal ; bilans : { id: { jeu: totaux } } ou null ; since : début de la période (0 : tout) ; player : un seul membre ;
// game : un seul jeu. Les totaux viennent des bilans quand on demande tout (jeux qu'ils couvrent), sinon du journal.
// Dons entre membres sur la période : total, qui a le plus donné et reçu, de qui à qui. player : ce qu'il a donné ou reçu.
function giftStats(gifts, since, player) {
  const list = gifts.filter((g) => g.t >= since && (!player || g.from === player || g.to === player));
  const group = (key) => {
    const map = new Map();
    for (const g of list) {
      const k = key(g);
      const row = map.get(k) || { from: g.from, to: g.to, total: 0, count: 0, max: 0, last: 0 };
      row.total += g.n; row.count += 1; row.max = Math.max(row.max, g.n); row.last = Math.max(row.last, g.t);
      map.set(k, row);
    }
    return [...map.values()].sort((a, b) => b.total - a.total || b.count - a.count);
  };
  const total = list.reduce((t, g) => t + g.n, 0);
  return {
    total, count: list.length, avg: list.length ? Math.round(total / list.length) : 0, biggest: list.reduce((m, g) => Math.max(m, g.n), 0),
    given: list.filter((g) => g.from === player).reduce((t, g) => t + g.n, 0), received: list.filter((g) => g.to === player).reduce((t, g) => t + g.n, 0),
    givers: group((g) => g.from), receivers: group((g) => g.to), pairs: group((g) => `${g.from} ${g.to}`),
    last: list.slice(-LAST).reverse(), since: gifts.length ? gifts[0].t : null,
  };
}

function compute({ entries = [], gifts = [], bilans = null, since = 0, player = null, game = null, now = Date.now() }) {
  const keep = (e) => (!player || e.id === player) && (!game || e.g === game);
  const period = entries.filter((e) => e.t >= since && keep(e));
  const useBilans = !since && bilans;
  const covered = new Set(); // jeux comptés par les bilans : le journal ne les recompte pas
  const cells = new Map(); // « membre jeu » -> totaux
  const cell = (id, g) => { const k = `${id} ${g}`; if (!cells.has(k)) cells.set(k, { id, g, s: zero() }); return cells.get(k).s; };
  if (useBilans) {
    for (const [id, games] of Object.entries(bilans)) for (const [g, t] of Object.entries(games)) {
      covered.add(g);
      if (keep({ id, g })) addTotals(cell(id, g), t);
    }
  }
  for (const e of period) {
    const s = cell(e.id, e.g);
    if (!covered.has(e.g)) { addEntry(s, e); continue; }
    // Déjà dans le bilan : le journal n'ajoute que ce que le bilan ne garde pas.
    s.worst = Math.min(s.worst, e.p - e.b); s.maxBet = Math.max(s.maxBet, e.b); s.last = Math.max(s.last, e.t);
    if (e.j) { s.jackpots += 1; s.jackpot += e.j; }
  }

  const total = zero(); const games = new Map(); const players = new Map();
  const merge = (into, s) => {
    addTotals(into, s);
    into.worst = Math.min(into.worst, s.worst); into.maxBet = Math.max(into.maxBet, s.maxBet); into.last = Math.max(into.last, s.last);
    into.jackpots += s.jackpots; into.jackpot += s.jackpot;
  };
  for (const { id, g, s } of cells.values()) {
    if (!s.games) continue;
    merge(total, s);
    if (!games.has(g)) games.set(g, { s: zero(), players: new Set() });
    merge(games.get(g).s, s); games.get(g).players.add(id);
    if (!players.has(id)) players.set(id, { s: zero(), games: new Map() });
    merge(players.get(id).s, s); players.get(id).games.set(g, s.games);
  }

  // Ce qui demande des dates et l'ordre des parties : toujours le journal.
  const hours = Array.from({ length: 24 }, () => ({ games: 0, bet: 0, bank: 0 }));
  const weekdays = WEEKDAYS.map((label) => ({ label, games: 0, bet: 0, bank: 0 }));
  const bets = BETS.map(([label]) => ({ label, games: 0, bet: 0, bank: 0 }));
  const days = new Map();
  const runs = new Map(); // membre -> série en cours et records
  const put = (row, e) => { row.games += 1; row.bet += e.b; row.bank += e.b - e.p; };
  for (const e of period) {
    const w = when(e.t);
    put(hours[w.hour], e); put(weekdays[w.weekday], e); put(bets[BETS.findIndex(([, under]) => e.b < under)], e);
    if (!days.has(w.day)) days.set(w.day, { day: w.day, games: 0, bet: 0, bank: 0, players: new Set() });
    put(days.get(w.day), e); days.get(w.day).players.add(e.id);
    const r = runs.get(e.id) || { run: 0, win: 0, loss: 0 };
    r.run = e.p > e.b ? Math.max(1, r.run + 1) : e.p < e.b ? Math.min(-1, r.run - 1) : 0;
    r.win = Math.max(r.win, r.run); r.loss = Math.max(r.loss, -r.run);
    runs.set(e.id, r);
  }
  const lastDays = [];
  const from = Math.max(since || 0, entries.length ? entries[0].t : now, now - (DAYS_SHOWN - 1) * DAY_MS);
  const today = when(now).day;
  for (let t = Date.parse(`${when(from).day}T12:00:00Z`); ; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    const d = days.get(day);
    lastDays.push(d ? { ...d, players: d.players.size } : { day, games: 0, bet: 0, bank: 0, players: 0 });
    if (day >= today) break;
  }

  const best = (list) => [...list.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const singles = (score, filter) => period.filter(filter).sort((a, b) => score(b) - score(a) || b.t - a.t).slice(0, TOP);
  return {
    total: { ...done(total), players: players.size },
    games: [...games].map(([g, x]) => ({ game: g, players: x.players.size, ...done(x.s) })).sort((a, b) => b.bet - a.bet),
    players: [...players].map(([id, x]) => ({ id, favorite: best(x.games), winRun: runs.get(id)?.win || 0, lossRun: runs.get(id)?.loss || 0, run: runs.get(id)?.run || 0, ...done(x.s) })).sort((a, b) => b.bet - a.bet),
    days: lastDays, hours, weekdays, bets,
    records: {
      wins: singles((e) => e.p - e.b, (e) => e.p > e.b),
      losses: singles((e) => e.b - e.p, (e) => e.p < e.b),
      stakes: singles((e) => e.b, () => true),
      mults: singles((e) => e.m, (e) => e.m > 0 && e.p > 0),
    },
    last: period.slice(-LAST).reverse(),
    journal: { games: period.length, since: entries.length ? entries[0].t : null },
    gifts: giftStats(gifts, since, player),
  };
}

module.exports = { compute, when, BETS };
