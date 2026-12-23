'use strict';
// /casse mise role : casse de la banque cûm slayer en équipe de 2 à 4 (demandé par le créateur le 23 déc. 2026), une seule
// équipe à la fois. Chacun prend un rôle avec sa mise, puis trois étapes dans un seul message :
//   1. repérage : l'équipe vote pour une entrée, deux sur cinq sont gardées (le cerveau en repère une) ;
//   2. coffre, chacun son tour : un code à trouver avec des indices (le hacker donne un essai de plus), ou un point faible à
//      percer dans une grille (le gros bras donne une mèche de plus) ;
//   3. fuite : l'équipe vote, plus c'est risqué plus on garde de butin (le chauffeur ajoute des chances).
// À chaque étape, l'alarme de la banque (src/braquage.js) peut tout faire rater. Réussi : chacun reprend sa mise et sa part du
// butin, au prorata des mises, sauf si un membre tente de trahir pour tout garder. Raté : mises perdues et prison.
// Le butin suit les chances de l'équipe (odds) : même jouée parfaitement, une équipe rend en moyenne RTP de ses mises.
// Mises débitées à l'arrivée dans l'équipe (economy.hold), rendues si le pont redémarre. Pas de modèle, pas de Discord ici.
const crypto = require('crypto');
const { newId, createTable } = require('./game_table');
const economy = require('./economy');
const braquage = require('./braquage');

const COMMAND_NAME = 'casse';
const BUTTON_RE = /^cs:(role|go|quit|door|digit|del|drill|road|share|betray):([a-f0-9]{8})(?::([a-z0-9]+))?$/;
const MODAL_RE = /^cs:mod:([a-f0-9]{8}):([a-z]+)$/;
const MIN_STAKE = 300;
const MAX_STAKE = 5000;
const MIN_TEAM = 2;
const MIN_BANK = 2000;
const LOOT_SHARE = 0.25; // butin plafonné à cette part du coffre de la banque
const MAX_MULT = 10;
const RTP = { 2: 0.84, 3: 0.88, 4: 0.92 }; // part des mises rendue en moyenne à une équipe parfaite, selon sa taille
const LOBBY_MS = 3 * 60_000;
const VOTE_MS = 40_000;
const TRY_MS = 60_000;
const SHARE_MS = 25_000;
const JAIL_MS = 2 * 60 * 60_000;
const TRAITOR_JAIL_MS = 4 * 60 * 60_000;
const BETRAY_CHANCE = 0.3;
const COOLDOWN_MS = 3_000;
const DONE_KEEP_MS = 10 * 60_000;

const ROLES = {
  cerveau: { icon: '🧠', name: 'Cerveau', bonus: 'repère un garde' },
  hacker: { icon: '💻', name: 'Hacker', bonus: '+1 essai sur un code' },
  bras: { icon: '💪', name: 'Gros bras', bonus: '+1 mèche à la perceuse' },
  chauffeur: { icon: '🚐', name: 'Chauffeur', bonus: '+10 % à la fuite' },
};
const DOORS = [['🚪', 'Porte de service'], ['🌀', 'Aération'], ['🕳️', 'Égouts'], ['🚗', 'Parking'], ['🏠', 'Toit']];
const GUARDS = 2;
// best : chances d'ouvrir en jouant parfaitement, avec 3 puis 4 essais (calcul exact, revérifié dans tests/test-casse.js).
const SAFES = {
  code: { role: 'hacker', best: { 3: 0.242, 4: 0.816 } }, // 3 chiffres différents de 0 à 9
  perceuse: { role: 'bras', best: { 3: 0.35, 4: 0.75 } }, // grille de 5 × 4
};
const TRIES = 3;
const CODE_LEN = 3;
const GRID_W = 5;
const GRID_H = 4;
const ROADS = {
  foncer: { icon: '🛣️', name: 'Foncer', chance: 0.35, keep: 1 },
  ruelles: { icon: '🏘️', name: 'Petites rues', chance: 0.5, keep: 0.55 },
  lacher: { icon: '💸', name: 'Lâcher des sacs', chance: 0.7, keep: 0.3 },
};
const DRIVER_BONUS = 0.1;

const table = createTable((g) => [...g.players.keys()]);
let rand = () => crypto.randomInt(1e9) / 1e9;
function resetForTests(r = null) { table.reset(); if (r) rand = r; }
const randInt = (n) => Math.floor(rand() * n);
// k nombres différents de 0 à n - 1.
const draw = (n, k) => { const left = [...Array(n).keys()]; return Array.from({ length: k }, () => left.splice(randInt(left.length), 1)[0]); };
const get = (id) => table.get(id);
const current = () => [...table.games.values()].find((g) => g.state !== 'done') || null;
const holdKey = (g, id) => `${g.id}:${id}`;
const team = (g) => [...g.players.values()];
const withRole = (g, role) => team(g).find((p) => p.role === role) || null;
const potOf = (g) => team(g).reduce((t, p) => t + p.stake, 0);
const triesFor = (g) => TRIES + (withRole(g, SAFES[g.kind].role) ? 1 : 0);
const roadChance = (g, key) => ROADS[key].chance + (withRole(g, 'chauffeur') ? DRIVER_BONUS : 0);

// Chances de l'équipe si elle joue parfaitement, et multiplicateur des mises qui en découle : la route la plus rentable rend
// exactement RTP. L'alarme baisse les chances sans augmenter le butin.
function odds(g, alarm = braquage.alarm()) {
  const scouted = withRole(g, 'cerveau') ? 1 : 0;
  const inside = ((DOORS.length - GUARDS) / (DOORS.length - scouted)) * SAFES[g.kind].best[triesFor(g)];
  const target = RTP[Math.max(MIN_TEAM, g.players.size)] / inside;
  const mult = Math.min(MAX_MULT, ...Object.keys(ROADS).map((k) => 1 + (target / roadChance(g, k) - 1) / ROADS[k].keep));
  const chance = inside * roadChance(g, 'foncer') * (1 - braquage.ALARM_RISK * alarm) ** 3;
  return { chance, mult: Math.floor(mult * 100) / 100 };
}
const lootFor = (g, mult) => Math.min(Math.floor(potOf(g) * (mult - 1)), Math.floor(economy.bank() * LOOT_SHARE));

// ---------- équipe ----------
// Refus d'un membre avant de prendre un rôle, ou null.
function refusal(userId, now) {
  const jail = economy.jailedUntil(userId, now);
  if (jail) return { ok: false, reason: 'jail', until: jail };
  const { next_try: next } = braquage.status(userId, now);
  if (next) return { ok: false, reason: 'cooldown', until: next };
  const { shielded_until: shield } = braquage.status(braquage.BANK, now);
  if (shield) return { ok: false, reason: 'shield', until: shield };
  return economy.bank() < MIN_BANK ? { ok: false, reason: 'bank' } : null;
}
function enter(g, userId, role, stake) {
  if (!Number.isInteger(stake) || stake < MIN_STAKE || stake > MAX_STAKE) return { ok: false, reason: 'stake' };
  const held = economy.hold(userId, holdKey(g, userId), stake);
  if (!held.ok) return { ok: false, reason: 'funds', balance: held.balance };
  g.players.set(userId, { id: userId, role, stake });
  g.dirty = true;
  return { ok: true, game: g };
}
function open({ channelId, userId, stake, role = 'cerveau', now = Date.now() }) {
  const cur = current();
  if (cur) return { ok: false, reason: 'running', game: cur };
  const no = refusal(userId, now);
  if (no) return no;
  if (!ROLES[role]) return { ok: false, reason: 'role' };
  const kinds = Object.keys(SAFES);
  const g = { id: newId(), channelId, hostId: userId, kind: kinds[randInt(kinds.length)], state: 'lobby', players: new Map(), deadline: now + LOBBY_MS, votes: new Map(), steps: [], log: [], message: null, dirty: false, result: null };
  const res = enter(g, userId, role, stake);
  if (!res.ok) return res;
  g.dirty = false;
  return { ok: true, game: table.add(g) };
}
// Clic sur un rôle : déjà dans l'équipe, on change de rôle ; sinon, 'stake' = demander la mise.
function pickRole(id, userId, role, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'lobby') return { ok: false, reason: 'gone' };
  const taken = withRole(g, role);
  if (taken) return taken.id === userId ? { ok: true, game: g } : { ok: false, reason: 'taken' };
  const me = g.players.get(userId);
  if (me) { me.role = role; g.dirty = true; return { ok: true, game: g }; }
  return refusal(userId, now) || { ok: true, game: g, ask: true };
}
function join(id, userId, role, stake, now = Date.now()) {
  const g = get(id);
  const res = pickRole(id, userId, role, now);
  return res.ok && res.ask ? enter(g, userId, role, stake) : res;
}
function refund(g, p) { economy.credit(p.id, p.stake); economy.release(holdKey(g, p.id)); }
function cancel(g, why, now) {
  for (const p of team(g)) refund(g, p);
  finish(g, { outcome: 'cancel', why }, now);
  return { ok: true, game: g };
}
// Quitter l'équipe avant le départ ; si c'est celui qui a lancé le casse, il est annulé.
function quit(id, userId, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'lobby') return { ok: false, reason: 'gone' };
  const p = g.players.get(userId);
  if (!p) return { ok: false, reason: 'not_player' };
  if (userId === g.hostId) return cancel(g, 'host', now);
  refund(g, p); g.players.delete(userId); g.dirty = true;
  return { ok: true, game: g };
}
function launch(id, userId, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'lobby') return { ok: false, reason: 'gone' };
  if (userId !== g.hostId) return { ok: false, reason: 'not_host' };
  if (g.players.size < MIN_TEAM) return { ok: false, reason: 'alone' };
  start(g, now);
  return { ok: true, game: g };
}

// ---------- étapes ----------
function start(g, now) {
  // Banque vidée au casino pendant que l'équipe se formait.
  if (economy.bank() < MIN_BANK) { cancel(g, 'bank', now); return; }
  g.alarm = braquage.alarm(now);
  const o = odds(g, g.alarm);
  g.pot = potOf(g); g.mult = o.mult; g.loot = lootFor(g, o.mult);
  braquage.teamStart([...g.players.keys()], now);
  // Les spécialistes d'abord, puis l'ordre d'arrivée : chacun joue au coffre à son tour.
  const expert = withRole(g, SAFES[g.kind].role);
  g.order = [...(expert ? [expert.id] : []), ...team(g).filter((p) => p !== expert).map((p) => p.id)];
  g.guards = draw(DOORS.length, GUARDS);
  g.spotted = withRole(g, 'cerveau') ? g.guards[0] : null;
  g.log.push(`start players=${g.players.size} roles=${team(g).map((p) => p.role).join('+')} safe=${g.kind} pot=${g.pot} mult=${g.mult} loot=${g.loot} alarm=${g.alarm}`);
  phase(g, 'reperage', VOTE_MS, now);
}
function phase(g, state, ms, now) { g.state = state; g.deadline = now + ms; g.votes.clear(); g.dirty = true; }
// L'alarme peut se déclencher après une étape réussie.
function alarmRings(g) { return rand() < braquage.ALARM_RISK * g.alarm; }
// Fin d'une étape : text = ce qui s'est passé, gardé dans le message.
function stepDone(g, name, success, text, now) {
  const rung = success && alarmRings(g);
  g.steps.push({ name, ok: success && !rung, text: rung ? `${text} Mais l'alarme s'est déclenchée.` : text });
  g.log.push(`step=${name} result=${rung ? 'alarm' : success ? 'ok' : 'fail'}`);
  if (success && !rung) return true;
  lose(g, name, now);
  return false;
}

// Vote de l'équipe (repérage, fuite) : tranché quand tout le monde a voté, ou à la fin du délai. Égalité : le spécialiste, sinon
// le hasard. Aucun vote : l'équipe ne bouge pas, c'est raté.
function winnerOf(g, role) {
  const count = new Map();
  for (const v of g.votes.values()) count.set(v, (count.get(v) || 0) + 1);
  if (!count.size) return null;
  const top = Math.max(...count.values());
  const tied = [...count.keys()].filter((k) => count.get(k) === top);
  const chief = withRole(g, role);
  const his = chief && g.votes.get(chief.id);
  return tied.length > 1 && tied.includes(his) ? his : tied[tied.length > 1 ? randInt(tied.length) : 0];
}
function vote(g, userId, choice, now) {
  g.votes.set(userId, choice); g.dirty = true;
  if (g.votes.size === g.players.size) resolveVote(g, now);
}
function resolveVote(g, now) {
  if (g.state === 'reperage') {
    const d = winnerOf(g, 'cerveau');
    if (d === null) { stepDone(g, 'reperage', false, 'Personne n\'a choisi d\'entrée : la patrouille vous a cueillis.', now); return; }
    const guarded = g.guards.includes(d);
    const door = `${DOORS[d][0]} ${DOORS[d][1]}`;
    if (!stepDone(g, 'reperage', !guarded, guarded ? `${door} : un garde vous attendait.` : `${door} : la voie était libre.`, now)) return;
    openSafe(g, now);
    return;
  }
  const k = winnerOf(g, 'chauffeur');
  if (k === null) { stepDone(g, 'fuite', false, 'Personne n\'a pris le volant : la police a encerclé le camion.', now); return; }
  const road = ROADS[k];
  const escaped = rand() < roadChance(g, k);
  if (!stepDone(g, 'fuite', escaped, escaped ? `${road.icon} ${road.name} : la police est semée.` : `${road.icon} ${road.name} : barrage de police au bout de la rue.`, now)) return;
  g.kept = Math.floor(g.loot * road.keep);
  phase(g, 'partage', SHARE_MS, now);
}

function openSafe(g, now) {
  const secret = g.kind === 'code' ? draw(10, CODE_LEN) : randInt(GRID_W * GRID_H);
  g.safe = { secret, max: triesFor(g), tries: [], entry: [] };
  phase(g, 'coffre', TRY_MS, now);
}
const turnOf = (g) => g.order[g.safe.tries.length % g.order.length];
// Indices d'un code : 2 = bien placé, 1 = présent mais mal placé, 0 = absent.
const hintsFor = (secret, guess) => guess.map((d, i) => (d === secret[i] ? 2 : secret.includes(d) ? 1 : 0));
const near = (a, b) => Math.max(Math.abs((a % GRID_W) - (b % GRID_W)), Math.abs(Math.floor(a / GRID_W) - Math.floor(b / GRID_W))) === 1;
// attempt : un code complet, une case percée, ou null (tour laissé passer).
function attempt(g, value, now) {
  const s = g.safe;
  const code = g.kind === 'code';
  const opened = value !== null && (code ? value.join('') === s.secret.join('') : value === s.secret);
  s.tries.push({ by: turnOf(g), value, hint: value === null ? null : code ? hintsFor(s.secret, value) : near(value, s.secret) });
  s.entry = []; g.dirty = true; g.deadline = now + TRY_MS;
  if (opened) {
    if (stepDone(g, 'coffre', true, code ? `Le code était ${s.secret.join(' ')}, coffre ouvert.` : 'Point faible percé, coffre ouvert.', now)) phase(g, 'fuite', VOTE_MS, now);
  } else if (s.tries.length >= s.max) {
    stepDone(g, 'coffre', false, code ? `Plus d'essai : le code était ${s.secret.join(' ')}.` : 'Plus de mèche : le coffre a tenu.', now);
  }
}

// Un clic pendant le casse. Refusé en silence si ce n'est pas un membre de l'équipe, ou pas son tour.
function play(id, userId, action, arg = null, now = Date.now()) {
  const g = get(id);
  if (!g || g.state === 'done' || g.state === 'lobby') return { ok: false, reason: 'gone' };
  if (!g.players.has(userId)) return { ok: false, reason: 'not_player' };
  const n = Number(arg);
  if (action === 'door' && g.state === 'reperage') {
    if (!DOORS[n] || n === g.spotted) return { ok: false, reason: 'cant' };
    vote(g, userId, n, now);
  } else if (action === 'road' && g.state === 'fuite') {
    if (!ROADS[arg]) return { ok: false, reason: 'cant' };
    vote(g, userId, arg, now);
  } else if (g.state === 'coffre' && ['digit', 'del', 'drill'].includes(action)) {
    const s = g.safe;
    if (turnOf(g) !== userId) return { ok: false, reason: 'not_turn' };
    if (action === 'drill') {
      if (g.kind !== 'perceuse' || !(n >= 0 && n < GRID_W * GRID_H) || s.tries.some((t) => t.value === n)) return { ok: false, reason: 'cant' };
      attempt(g, n, now);
    } else if (g.kind !== 'code') return { ok: false, reason: 'cant' };
    else if (action === 'del') { s.entry.pop(); g.dirty = true; } else {
      if (!(n >= 0 && n <= 9) || s.entry.includes(n)) return { ok: false, reason: 'cant' };
      s.entry.push(n); g.dirty = true;
      if (s.entry.length === CODE_LEN) attempt(g, s.entry, now);
    }
  } else if (g.state === 'partage' && action === 'share') {
    g.votes.set(userId, 'share'); g.dirty = true;
    if (g.votes.size === g.players.size) win(g, null, now);
  } else if (g.state === 'partage' && action === 'betray') win(g, userId, now);
  else return { ok: false, reason: 'cant' };
  return { ok: true, game: g };
}

// ---------- fin ----------
function finish(g, result, now) { g.state = 'done'; g.endedAt = now; g.result = result; g.dirty = true; g.log.push(`done outcome=${result.outcome}${result.why ? ` why=${result.why}` : ''}`); }
function lose(g, at, now) {
  for (const p of team(g)) { economy.settle(p.id, holdKey(g, p.id), 0); economy.jail(p.id, now + JAIL_MS); }
  economy.noteTeamHeist(g.hostId, g.players.size, false, g.pot, now);
  braquage.teamEnd(team(g).map((p) => ({ id: p.id })), false, now);
  finish(g, { outcome: 'fail', at, rows: team(g).map((p) => ({ id: p.id, net: -p.stake })), jail: now + JAIL_MS }, now);
}
// Partage au prorata des mises. traitor : il tente de tout prendre ; réussi, les autres ne reprennent que leur mise ; raté, il
// perd sa mise et sa part au profit des autres et va en prison plus longtemps.
function win(g, traitor, now) {
  const loot = g.kept;
  const stolen = traitor ? rand() < BETRAY_CHANCE : null;
  const due = team(g).map((p) => {
    if (!traitor) return { p, amount: p.stake + Math.floor((loot * p.stake) / g.pot) };
    if (stolen) return { p, amount: p.stake + (p.id === traitor ? loot : 0) };
    const lost = g.players.get(traitor).stake;
    return { p, amount: p.id === traitor ? 0 : p.stake + Math.floor(((loot + lost) * p.stake) / (g.pot - lost)) };
  });
  // Ceux qui rendent de l'argent à la banque d'abord : elle a de quoi payer les autres.
  const rows = [...due].sort((a, b) => (a.amount - a.p.stake) - (b.amount - b.p.stake))
    .map(({ p, amount }) => ({ id: p.id, net: economy.settle(p.id, holdKey(g, p.id), amount).payout - p.stake }));
  if (traitor && !stolen) economy.jail(traitor, now + TRAITOR_JAIL_MS);
  const gained = rows.reduce((t, r) => t + r.net, 0);
  economy.noteTeamHeist(g.hostId, g.players.size, true, gained, now);
  braquage.teamEnd(rows.map((r) => ({ id: r.id, loot: Math.max(0, r.net), win: r.id === traitor && !stolen ? 0 : 1, betrayal: r.id === traitor && stolen ? 1 : 0 })), true, now);
  finish(g, { outcome: 'win', loot, gained, rows: rows.sort((a, b) => b.net - a.net), traitor, stolen, jail: traitor && !stolen ? now + TRAITOR_JAIL_MS : null }, now);
}

// Minuterie : délais dépassés. Renvoie les casses dont le message est à mettre à jour.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...table.games.values()]) {
    if (g.state === 'done') { if (now - g.endedAt > DONE_KEEP_MS) table.games.delete(g.id); else if (g.dirty) out.push(g); continue; }
    if (now >= g.deadline) {
      if (g.state === 'lobby') { if (g.players.size >= MIN_TEAM) start(g, now); else cancel(g, 'alone', now); }
      else if (g.state === 'coffre') attempt(g, null, now);
      else if (g.state === 'partage') win(g, null, now);
      else resolveVote(g, now);
    }
    if (g.dirty) out.push(g);
  }
  return out;
}
const takeLog = (g) => g.log.splice(0);

// ---------- messages ----------
const NO_PING = { parse: [] };
const fmt = economy.fmt;
const pct = (x) => `${Math.round(x * 100)} %`;
const until = (ms) => `<t:${Math.ceil(ms / 1000)}:R>`;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const row = (...components) => ({ type: 1, components });
const btn = (style, label, emoji, custom_id, disabled = false) => ({ type: 2, style, ...(label ? { label } : {}), ...(emoji ? { emoji: { name: emoji } } : {}), custom_id, disabled });
const embed = (color, title, lines, components, footer = null) => ({
  content: '',
  embeds: [{ color, title, description: lines.filter((l) => l !== null).join('\n'), ...(footer ? { footer: { text: footer } } : {}) }],
  components, allowed_mentions: NO_PING,
});
const STEP_NAME = { reperage: 'Repérage', coffre: 'Coffre', fuite: 'Fuite' };
const history = (g) => g.steps.map((s) => `${s.ok ? '✅' : '❌'} **${STEP_NAME[s.name]}** · ${s.text}`);
const voters = (g, key) => { const ids = [...g.votes].filter(([, v]) => v === key).map(([id]) => `<@${id}>`); return ids.length ? ` · ${ids.join(' ')}` : ''; };
const PHRASES = {
  win: ['Du travail propre. La banque porte plainte, évidemment.', 'Le coffre est vide et moi aussi.', 'Vous avez braqué MA banque. Je m\'en souviendrai.'],
  fail: ['Le casse du siècle, version bêta.', 'Même les pigeons du casino font mieux.', 'La banque vous remercie pour ce don généreux.'],
  stolen: ['L\'amitié, c\'est surfait.', 'On appelle ça un partage inéquitable.'],
  caught: ['Trahir, d\'accord. Mais trahir mal, c\'est honteux.', 'Attrapé la main dans le sac des autres.'],
};

function gameMessage(g) {
  return { lobby: lobbyMessage, reperage: doorMessage, coffre: safeMessage, fuite: roadMessage, partage: shareMessage, done: doneMessage }[g.state](g);
}
function lobbyMessage(g) {
  const alarm = braquage.alarm();
  const o = odds(g, alarm);
  const roles = Object.entries(ROLES).map(([k, r]) => {
    const p = withRole(g, k);
    return `${r.icon} **${r.name}** · ${p ? `<@${p.id}> · ${fmt(p.stake)}` : `*libre*, ${r.bonus}`}`;
  });
  const alone = g.players.size < MIN_TEAM;
  return embed(0x5865f2, '🏦 Casse de la banque · l\'équipe', [
    `Départ ${until(g.deadline)} · 2 à 4 complices, chacun son rôle et sa mise.`, '',
    ...roles, '',
    `${g.kind === 'code' ? '🔐 **Coffre à code**' : '🛠️ **Coffre à percer**'} · ${triesFor(g)} ${g.kind === 'code' ? 'essais' : 'mèches'}${withRole(g, SAFES[g.kind].role) ? '' : `, ${triesFor(g) + 1} avec un ${ROLES[SAFES[g.kind].role].name.toLowerCase()}`}`,
    alone ? '💰 **Butin** · affiché dès que vous êtes deux' : `💰 **Butin** · ${economy.money(lootFor(g, o.mult))}${lootFor(g, o.mult) < Math.floor(potOf(g) * (o.mult - 1)) ? ` (plafond : ${pct(LOOT_SHARE)} du coffre)` : ''}`,
    alone ? null : `🎯 **Chances** · ${pct(o.chance)} si vous jouez parfaitement`,
    braquage.alarmText(alarm),
  ], [
    row(...Object.entries(ROLES).map(([k, r]) => btn(withRole(g, k) ? 2 : 1, r.name, r.icon, `cs:role:${g.id}:${k}`, Boolean(withRole(g, k))))),
    row(btn(3, 'Lancer le casse', '🚀', `cs:go:${g.id}`, alone), btn(2, 'Quitter', '🚪', `cs:quit:${g.id}`)),
  ], `Raté : mise perdue et ${JAIL_MS / 3_600_000} h de prison · réussi : ta mise et ta part du butin`);
}
function doorMessage(g) {
  const chief = withRole(g, 'cerveau');
  return embed(0xf5b400, '🔍 Étape 1/3 · Repérage', [
    `${DOORS.length} entrées, ${GUARDS} gardes. Votez pour la vôtre, fin du vote ${until(g.deadline)}.`,
    chief ? `🧠 <@${chief.id}> a repéré un garde : ${DOORS[g.spotted][0]} ${DOORS[g.spotted][1]}.` : null, '',
    ...DOORS.map(([icon, name], i) => `${icon} ${i === g.spotted ? `~~${name}~~ · 👮` : `${name}${voters(g, i)}`}`),
  ], [row(...DOORS.map(([icon, name], i) => btn(i === g.spotted ? 4 : 2, name, icon, `cs:door:${g.id}:${i}`, i === g.spotted)))], `Butin visé : ${fmt(g.loot)} ${economy.UNIT}`);
}
const HINT = ['⬛', '🟨', '🟩'];
function safeMessage(g) {
  const s = g.safe;
  const left = `${g.kind === 'code' ? 'Essai' : 'Mèche'} ${s.tries.length + 1}/${s.max} · à <@${turnOf(g)}> de jouer, fin du tour ${until(g.deadline)}`;
  if (g.kind === 'code') {
    // Ce qu'on sait de chaque chiffre colore le clavier : vert bien placé, bleu présent, rouge absent.
    const known = new Map();
    for (const t of s.tries) if (t.value) t.value.forEach((d, i) => known.set(d, Math.max(known.get(d) ?? 0, t.hint[i])));
    const key = (d) => btn(known.has(d) ? [4, 1, 3][known.get(d)] : 2, String(d), null, `cs:digit:${g.id}:${d}`, s.entry.includes(d));
    return embed(0xf5b400, '🔐 Étape 2/3 · Le code du coffre', [
      ...history(g), '',
      '3 chiffres, tous différents.', '🟩 bien placé · 🟨 présent, mal placé · ⬛ absent', '',
      ...s.tries.map((t) => (t.value ? `\`${t.value.join(' ')}\` ${t.hint.map((h) => HINT[h]).join('')}` : `\`- - -\` <@${t.by}> n'a pas joué`)),
      `\`${Array.from({ length: CODE_LEN }, (_, i) => s.entry[i] ?? '_').join(' ')}\` ⬅️`, '', left,
    ], [row(...[1, 2, 3, 4, 5].map(key)), row(...[6, 7, 8, 9, 0].map(key)), row(btn(2, 'Effacer', '↩️', `cs:del:${g.id}`, !s.entry.length))]);
  }
  const at = new Map(s.tries.filter((t) => t.value !== null).map((t) => [t.value, t.hint]));
  return embed(0xf5b400, '🛠️ Étape 2/3 · La perceuse', [
    ...history(g), '',
    'Le point faible du coffre est sous une case. Perce-la.', '🔥 il est juste à côté (diagonales comprises) · 🧊 il est plus loin', '',
    ...s.tries.filter((t) => t.value === null).map((t) => `⏱️ <@${t.by}> n'a pas joué, une mèche perdue.`), left,
  ], Array.from({ length: GRID_H }, (_, y) => row(...Array.from({ length: GRID_W }, (__, x) => {
    const i = y * GRID_W + x;
    return at.has(i) ? btn(at.get(i) ? 4 : 1, null, at.get(i) ? '🔥' : '🧊', `cs:drill:${g.id}:${i}`, true) : btn(2, null, '▫️', `cs:drill:${g.id}:${i}`);
  }))));
}
function roadMessage(g) {
  return embed(0xf5b400, '🚐 Étape 3/3 · La fuite', [
    ...history(g), '',
    `Votez pour la route, fin du vote ${until(g.deadline)}.${withRole(g, 'chauffeur') ? ` 🚐 Chauffeur : +${pct(DRIVER_BONUS)} partout.` : ''}`, '',
    ...Object.entries(ROADS).map(([k, r]) => `${r.icon} **${r.name}** · ${pct(roadChance(g, k))} · butin ${fmt(Math.floor(g.loot * r.keep))}${voters(g, k)}`),
  ], [row(...Object.entries(ROADS).map(([k, r]) => btn(2, r.name, r.icon, `cs:road:${g.id}:${k}`)))]);
}
function shareMessage(g) {
  return embed(0x57f287, '💰 Le butin est sur la table', [
    ...history(g), '',
    `${economy.money(g.kept)} à partager selon les mises :`,
    ...team(g).map((p) => `${ROLES[p.role].icon} <@${p.id}> · **+${fmt(Math.floor((g.kept * p.stake) / g.pot))}**${g.votes.has(p.id) ? ' · 🤝' : ''}`), '',
    `🗡️ Trahir : ${pct(BETRAY_CHANCE)} de tout rafler. Raté, tu perds ta mise et ta part, et tu prends ${TRAITOR_JAIL_MS / 3_600_000} h de prison.`,
    `Partage automatique ${until(g.deadline)}.`,
  ], [row(btn(3, 'Partager', '🤝', `cs:share:${g.id}`), btn(4, 'Trahir', '🗡️', `cs:betray:${g.id}`))]);
}
function doneMessage(g) {
  const r = g.result;
  if (r.outcome === 'cancel') return embed(0x4f545c, '🏦 Casse annulé', [{ host: `<@${g.hostId}> a annulé le casse.`, alone: 'Personne n\'a rejoint l\'équipe à temps.', bank: 'Il ne reste presque rien dans le coffre.' }[r.why], 'Mises rendues.'], []);
  const list = r.rows.map((x) => `${ROLES[g.players.get(x.id).role].icon} <@${x.id}> · **${signed(x.net)}**`);
  if (r.outcome === 'fail') {
    return embed(0xed4245, '🚔 Casse raté', [...history(g), '', `*${pick(PHRASES.fail)}*`, '', ...list, '', `Prison pour toute l'équipe, sortie ${until(r.jail)} : ni casino, ni braquage.`], []);
  }
  const plot = !r.traitor ? null : r.stolen
    ? `🗡️ <@${r.traitor}> a trahi l'équipe et part avec tout le butin. *${pick(PHRASES.stolen)}*`
    : `🗡️ <@${r.traitor}> a voulu trahir et s'est fait prendre : sa mise et sa part vont aux autres. Sortie de prison ${until(r.jail)}. *${pick(PHRASES.caught)}*`;
  return embed(0x57f287, `🏦 Casse réussi · ${economy.coin()} ${fmt(r.loot)}`, [
    ...history(g), '', plot || `*${pick(PHRASES.win)}*`, '', ...list, '',
    `${r.traitor && !r.stolen ? '' : 'Mises rendues. '}La banque est à l'abri ${braquage.BANK_SHIELD_MS / 3_600_000} h et son alarme monte d'un cran.`,
  ], []);
}

// Fenêtre de mise (custom_id cs:mod:<id>:<rôle>), pré-remplie avec la mise de celui qui a lancé le casse.
function stakeModal(g, role) {
  return {
    custom_id: `cs:mod:${g.id}:${role}`,
    title: `Casse · ${ROLES[role].name}`,
    components: [row({ type: 4, custom_id: 'bet', style: 1, required: true, min_length: 1, max_length: 12, label: `Ta mise (${fmt(MIN_STAKE)} à ${fmt(MAX_STAKE)}, ou « max »)`, value: String(g.players.get(g.hostId).stake) })],
  };
}
const parseStake = (text, balance = 0) => economy.parseBet(text, balance, MAX_STAKE);

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Casse de la banque en équipe (2 à 4) : repérage, coffre, fuite, et peut-être une trahison',
    dm_permission: false,
    options: [
      { type: 4, name: 'mise', description: `Ta mise en ${economy.UNIT} (${fmt(MIN_STAKE)} à ${fmt(MAX_STAKE)}), perdue si ça rate`, required: true, min_value: MIN_STAKE, max_value: MAX_STAKE },
      { type: 3, name: 'role', description: 'Ton rôle (par défaut, cerveau)', required: false, choices: Object.entries(ROLES).map(([value, r]) => ({ name: `${r.icon} ${r.name} : ${r.bonus}`, value })) },
    ],
  };
}

module.exports = {
  COMMAND_NAME, BUTTON_RE, MODAL_RE, MIN_STAKE, MAX_STAKE, MIN_TEAM, MIN_BANK, LOOT_SHARE, MAX_MULT, RTP, ROLES, DOORS, GUARDS, SAFES, TRIES, CODE_LEN, GRID_W, GRID_H, ROADS,
  DRIVER_BONUS, LOBBY_MS, VOTE_MS, TRY_MS, SHARE_MS, JAIL_MS, TRAITOR_JAIL_MS, BETRAY_CHANCE, COOLDOWN_MS, odds, roadChance, hintsFor, near, turnOf,
  open, pickRole, join, quit, launch, play, sweep, takeLog, get, current, resetForTests, gameMessage, stakeModal, parseStake, commandPayload,
};
