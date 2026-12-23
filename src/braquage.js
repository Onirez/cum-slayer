'use strict';
// /braquage membre : tenter de voler des $CUM à un membre. 40 % de réussite : tu lui prends 10 % de son solde (2 000 au plus),
// et il est à l'abri des braquages pendant une heure. Raté : tu lui paies une amende de 10 % de ton solde (1 000 au plus).
// Une tentative par heure et par braqueur. Refusés : soi-même, les bots et les soldes sous 100 (des deux côtés) ; les membres
// protégés (/protection) peuvent être braqués (demandé par le créateur le 22 déc. 2026). Délais dans data/braquage.json.
// Pas de modèle, pas de Discord ici : slash_games.js applique les messages.
const path = require('path');
const config = require('./config');
const dataIo = require('./data_io');
const economy = require('./economy');

const COMMAND_NAME = 'braquage';
const SUCCESS = 0.4;
const SHARE = 0.1;
const MAX_STEAL = 2000;
const MAX_FINE = 1000;
const MIN_BALANCE = 100;
const COOLDOWN_MS = 60 * 60_000; // entre deux tentatives d'un même braqueur
const SHIELD_MS = 60 * 60_000; // un membre braqué avec succès est tranquille une heure

const file = () => process.env.BRAQUAGE_FILE || path.join(config.DATA_DIR, 'braquage.json');
function load() {
  const doc = dataIo.readJson(file(), null) || {};
  return { tries: doc.tries || {}, shield: doc.shield || {} };
}

function rob({ thiefId, targetId, now = Date.now(), rand = Math.random }) {
  if (thiefId === targetId) return { ok: false, reason: 'self' };
  const st = load();
  const next = (st.tries[thiefId] || 0) + COOLDOWN_MS;
  if (now < next) return { ok: false, reason: 'cooldown', until: next };
  if (now < (st.shield[targetId] || 0)) return { ok: false, reason: 'shield', until: st.shield[targetId] };
  const mine = economy.balance(thiefId);
  const theirs = economy.balance(targetId);
  if (mine < MIN_BALANCE) return { ok: false, reason: 'poor' };
  if (theirs < MIN_BALANCE) return { ok: false, reason: 'broke' };
  const success = rand() < SUCCESS;
  const amount = success
    ? economy.transfer(targetId, thiefId, Math.min(MAX_STEAL, Math.floor(theirs * SHARE)))
    : economy.transfer(thiefId, targetId, Math.min(MAX_FINE, Math.floor(mine * SHARE)));
  // Seules les entrées encore utiles restent dans le fichier.
  const tries = Object.fromEntries(Object.entries(st.tries).filter(([, t]) => now < t + COOLDOWN_MS));
  const shield = Object.fromEntries(Object.entries(st.shield).filter(([, t]) => now < t));
  tries[thiefId] = now;
  if (success) shield[targetId] = now + SHIELD_MS;
  dataIo.writeJsonAtomic(file(), { tries, shield }, { space: 1 });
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
      footer: { text: `${Math.round(SUCCESS * 100)} % de réussite · une tentative par heure` },
    }],
    components: [],
    allowed_mentions: { parse: [], users: [targetId] },
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: `Braquer un membre : 40 % de chances de lui voler des ${economy.UNIT}, sinon tu paies l'amende`,
    dm_permission: false,
    options: [{ type: 6, name: 'membre', description: 'Ta victime', required: true }],
  };
}

module.exports = { COMMAND_NAME, SUCCESS, SHARE, MAX_STEAL, MAX_FINE, MIN_BALANCE, COOLDOWN_MS, SHIELD_MS, rob, status, resultMessage, commandPayload };
