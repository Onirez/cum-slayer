'use strict';
// /braquage membre : tenter de voler des ROY à un membre. L'enjeu est de 10 % du plus petit des deux soldes (1 000 au plus) :
// 40 % de réussite, tu le lui prends et il est à l'abri 24 h ; raté, tu lui en paies la moitié en amende. L'enjeu suit le plus petit
// solde : presque à sec, on ne peut pas vider un riche (demandé par le créateur le 26 déc. 2026, amende réduite à la moitié le même
// soir : à montant égal, braquer faisait perdre en moyenne).
// Une tentative par heure et par braqueur. Refusés : soi-même, les bots et les soldes sous 100 (des deux côtés) ; les membres
// protégés (/protection) peuvent être braqués (demandé par le créateur le 22 déc. 2026). Délais dans data/braquage.json.
// Braquer la banque du Royaume, c'est en équipe : /casse (src/casse.js), que /braquage sur le bot ouvre aussi (demandé par le
// créateur le 23 déc. 2026, à la place du braquage en solo). Ici : son abri, son alarme et le classement des braqueurs.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const crypto = require('crypto');
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const economy = require('./economy');
const onServer = require('./on_server');
const bourse = require('./bourse');

const COMMAND_NAME = 'braquage';
const SUCCESS = 0.4;
const SHARE = 0.1;
const FINE = 0.5; // amende d'un braquage raté, en part de ce qu'il pouvait rapporter
const MAX_STAKE = 1000;
const MIN_BALANCE = 100;
const COOLDOWN_MS = 60 * 60_000; // entre deux tentatives d'un même braqueur
const SHIELD_MS = 24 * 60 * 60_000; // un membre braqué avec succès est tranquille un jour
const BANK = 'bank'; // clé de la banque dans les abris
const BANK_SHIELD_MS = 2 * 60 * 60_000; // ramené de 6 h le 23 déc. 2026 : un casse réussi bloquait tout le serveur
// Alarme (demandée par le créateur le 23 déc. 2026) : +1 à chaque casse réussi, -1 toutes les
// ALARM_DECAY_MS. Chaque niveau ajoute ALARM_RISK de risque d'échec.
const ALARM_MAX = 5;
const ALARM_RISK = 0.05;
const ALARM_DECAY_MS = 12 * 60 * 60_000;

const file = () => process.env.BRAQUAGE_FILE || path.join(config.DATA_DIR, 'braquage.json');
function load() {
  const doc = dataIo.readJson(file(), null) || {};
  return { tries: doc.tries || {}, shield: doc.shield || {}, alarm: doc.alarm || { level: 0, at: 0 }, stats: doc.stats || {} };
}
// Seuls les délais encore utiles restent dans le fichier.
function save(st, now) {
  const tries = Object.fromEntries(Object.entries(st.tries).filter(([, t]) => now < t + COOLDOWN_MS));
  const shield = Object.fromEntries(Object.entries(st.shield).filter(([, t]) => now < t));
  dataIo.writeJsonAtomic(file(), { ...st, tries, shield }, { space: 1 });
}
const levelOf = (st, now) => Math.max(0, st.alarm.level - Math.floor((now - st.alarm.at) / ALARM_DECAY_MS));
const alarm = (now = Date.now()) => levelOf(load(), now);
// Banque braquée : à l'abri BANK_SHIELD_MS, alarme un cran plus haut.
function bankHit(st, now) {
  st.shield[BANK] = now + BANK_SHIELD_MS;
  st.alarm = { level: Math.min(ALARM_MAX, levelOf(st, now) + 1), at: now };
}
// Classement des braqueurs : butin total, braquages réussis et tentés, trahisons réussies.
function note(st, id, { loot = 0, win = 0, betrayal = 0, heist = 0 }) {
  const s = st.stats[id] || (st.stats[id] = { loot: 0, wins: 0, tries: 0, betrayals: 0 });
  s.loot += loot; s.wins += win; s.tries += 1; s.betrayals += betrayal;
  if (heist) s.heists = (s.heists || 0) + heist; // casses réussis (titre à débloquer)
}
// Casse en équipe : le départ consomme la tentative de l'heure de chacun ; la fin met à jour l'alarme et le classement
// (rows = [{ id, loot, win, betrayal, heist }]). Renvoie les statistiques à jour.
function teamStart(ids, now = Date.now()) { const st = load(); for (const id of ids) st.tries[id] = now; save(st, now); }
function teamEnd(rows, success, now = Date.now()) {
  const st = load();
  if (success) bankHit(st, now);
  for (const r of rows) note(st, r.id, r);
  save(st, now);
  return st.stats;
}

async function rob({ thiefId, targetId, now = Date.now(), rand = () => crypto.randomInt(1e9) / 1e9 }) {
  if (thiefId === targetId) return { ok: false, reason: 'self' };
  if (economy.jailedUntil(thiefId, now)) return { ok: false, reason: 'jail' };
  await economy.fresh(thiefId, targetId);
  const st = load();
  // L'abri d'abord : même en attente de sa prochaine tentative, on apprend quand la victime redevient braquable.
  if (now < (st.shield[targetId] || 0)) return { ok: false, reason: 'shield', until: st.shield[targetId] };
  const next = (st.tries[thiefId] || 0) + COOLDOWN_MS;
  if (now < next) return { ok: false, reason: 'cooldown', until: next };
  const mine = economy.balance(thiefId);
  const theirs = economy.balance(targetId);
  if (mine < MIN_BALANCE) return { ok: false, reason: 'poor' };
  if (theirs < MIN_BALANCE) return { ok: false, reason: 'broke' };
  const success = rand() < SUCCESS;
  const prize = Math.min(MAX_STAKE, Math.floor(Math.min(mine, theirs) * SHARE));
  const amount = success ? Math.floor(prize * (1 - economy.perksOf(targetId).shield)) : Math.floor(prize * FINE); // ce qui change de mains ; la couronne de la victime la protège
  // Tentative notée avant le transfert : deux commandes à la suite ne font pas deux braquages.
  st.tries[thiefId] = now; save(st, now);
  bourse.heist('braquage', success, SUCCESS, now); // le cours bouge avec le tirage, avant que quiconque le voie
  const moved = success ? await economy.transfer(targetId, thiefId, amount, 'Braquage réussi') : await economy.transfer(thiefId, targetId, amount, 'Amende d\'un braquage raté');
  const after = load();
  if (!moved.ok) { // ROY dépensés entre-temps, ou refus de la banque : rien ne s'est passé, la tentative est rendue
    delete after.tries[thiefId]; save(after, now);
    return { ok: false, reason: moved.reason === 'funds' ? (success ? 'broke' : 'poor') : moved.reason };
  }
  if (success) after.shield[targetId] = now + SHIELD_MS;
  note(after, thiefId, { loot: success ? amount : 0, win: success ? 1 : 0 });
  save(after, now);
  return { ok: true, success, amount, thief: economy.balance(thiefId), target: economy.balance(targetId) };
}

// Délais en cours d'un membre (jeux par la conversation) : prochaine tentative possible, fin de son abri (null sinon).
function status(id, now = Date.now()) {
  const st = load();
  const next = (st.tries[id] || 0) + COOLDOWN_MS;
  const shield = st.shield[id] || 0;
  return { next_try: now < next ? next : null, shielded_until: now < shield ? shield : null };
}

// ---------- messages ----------
// Temps qu'il reste, à la minute près (Discord arrondit à l'heure) : « 5 h 23 » ou « 12 min ».
function left(ms) {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}
const shieldText = (until, now = Date.now()) => `Cette personne vient de se faire braquer : à l'abri encore **${left(until - now)}**, braquable à <t:${Math.ceil(until / 1000)}:t>.`;
// Sous son /roy solde (demandé par le créateur le 27 déc. 2026) : braquable ou non, et dans combien de temps.
function profileLine(id, now = Date.now()) {
  const { shielded_until: until } = status(id, now);
  if (until) return `🛡️ **Braquage** · à l'abri encore ${left(until - now)} (jusqu'à <t:${Math.ceil(until / 1000)}:t>)`;
  if (economy.closedFor(id)) return null;
  return `🔫 **Braquage** · ${economy.balance(id) < MIN_BALANCE ? 'à sec, rien à voler' : 'braquable maintenant'}`;
}
const pick = (list, rand = Math.random) => list[Math.floor(rand() * list.length)];
const PHRASES = {
  win: ['Cagoule, sac de sport, et hop. Propre.', 'Il ne fallait pas laisser traîner son portefeuille.', 'Un braquage digne d\'un film. Un mauvais film, mais quand même.'],
  lose: ['Attrapé la main dans le sac. Littéralement.', 'Tu as braqué comme tu joues : très mal.', 'La police du serveur te remercie pour ta contribution.'],
};
// Public : seule la victime est notifiée.
function resultMessage(thiefId, targetId, res, rand = Math.random) {
  const coin = economy.coin();
  const description = res.success
    ? `<@${thiefId}> braque <@${targetId}> et repart avec ${coin} **${economy.fmt(res.amount)}** ${economy.UNIT}.`
    : `<@${thiefId}> s'est fait attraper par <@${targetId}> et lui paie une amende de ${coin} **${economy.fmt(res.amount)}** ${economy.UNIT}.`;
  return {
    content: `<@${targetId}>`,
    embeds: [{
      color: res.success ? 0x57f287 : 0xed4245,
      title: res.success ? '🔫 Braquage réussi' : '🚨 Braquage raté',
      description: `${description}\n*${pick(res.success ? PHRASES.win : PHRASES.lose, rand)}*\n\nSoldes : <@${thiefId}> ${economy.money(res.thief)} · <@${targetId}> ${economy.money(res.target)}`,
      footer: { text: `${Math.round(SUCCESS * 100)} % de réussite · raté, tu paies la moitié · une tentative par heure` },
    }],
    components: [],
    allowed_mentions: { parse: [], users: [targetId] },
  };
}

// Niveau d'alarme : dans /roy solde sur le bot et au départ d'un casse.
const alarmText = (level) => `🚨 **Alarme** · niveau ${level}/${ALARM_MAX}${level ? ` · ${Math.round(level * ALARM_RISK * 100)} % de risque en plus` : ', tout est calme'}`;

// Statistiques par membre : { loot, wins, tries, betrayals, heists } (avancée des titres à débloquer).
const stats = () => load().stats;

// /roy braqueurs (demandé par le créateur le 23 déc. 2026) : top 10 au butin, membres encore sur le serveur.
function boardMessage(ownerId = null) {
  const rows = Object.entries(load().stats).filter(([id]) => onServer.here(id)).map(([id, s]) => ({ id, ...s }))
    .sort((a, b) => b.loot - a.loot || b.wins - a.wins || a.tries - b.tries).slice(0, 10);
  const line = (r, i) => `${economy.MEDALS[i] || `\`${String(i + 1).padStart(2, ' ')}.\``} <@${r.id}> · ${economy.money(r.loot)} · ${r.wins}/${r.tries} réussis${r.betrayals ? ` · 🗡️ ${economy.plural(r.betrayals, 'trahison')}` : ''}`;
  return {
    content: '',
    embeds: [{ color: 0xfee75c, title: '🔫 Les meilleurs braqueurs', description: rows.length ? rows.map(line).join('\n') : 'Aucun braquage depuis l\'ouverture du classement. `/braquage` ou `/casse` pour commencer.', footer: { text: 'Butin total de /braquage et /casse, depuis le 23 décembre 2026' } }],
    components: [],
    allowed_mentions: { parse: [] },
    ...(ownerId && { tabs: [economy.boardTabs('braqueurs', ownerId)] }),
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Braquer un membre (40 %) : vole des ${economy.UNIT}, raté tu paies la moitié. Sur le bot : casse`,
    dm_permission: false,
    options: [{ type: 6, name: 'membre', description: 'Ta victime (le bot : casse de la banque en équipe)', required: true }],
  };
}

economy.balanceExtra(profileLine);

module.exports = { COMMAND_NAME, SUCCESS, SHARE, FINE, MAX_STAKE, MIN_BALANCE, COOLDOWN_MS, SHIELD_MS, BANK_SHIELD_MS, BANK, ALARM_MAX, ALARM_RISK, ALARM_DECAY_MS, alarm, alarmText, left, shieldText, profileLine, teamStart, teamEnd, stats, boardMessage, rob, status, resultMessage, commandPayload };
