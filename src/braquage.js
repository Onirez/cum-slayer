'use strict';
// /braquage membre : tenter de voler des $CUM à un membre. 40 % de réussite : tu lui prends 10 % de son solde (2 000 au plus),
// et il est à l'abri des braquages pendant une heure. Raté : tu lui paies une amende de 10 % de ton solde (1 000 au plus).
// Une tentative par heure et par braqueur. Refusés : soi-même, les bots et les soldes sous 100 (des deux côtés) ; les membres
// protégés (/protection) peuvent être braqués (demandé par le créateur le 22 déc. 2026). Délais dans data/braquage.json.
// Braquer la banque cûm slayer (/braquage sur le bot, demandé par le créateur le 23 déc. 2026) : 10 % de réussite, tu prends
// 5 % de la banque (5 000 au plus) et elle est à l'abri 6 heures ; raté, ton amende (10 % de ton solde, entre 150 et 1 000,
// minimum demandé par le créateur le 23 déc. 2026, au plus ton solde) va à la banque. Même délai d'une heure entre deux
// tentatives que pour un membre.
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
const BANK = 'bank'; // clé de la banque dans les abris
const BANK_SUCCESS = 0.1;
const BANK_SHARE = 0.05;
const BANK_MAX_STEAL = 5000;
const BANK_SHIELD_MS = 6 * 60 * 60_000;
const BANK_MIN_FINE = 150; // sans ce plancher, braquer la banque rapportait en moyenne aux petits soldes

const file = () => process.env.BRAQUAGE_FILE || path.join(config.DATA_DIR, 'braquage.json');
function load() {
  const doc = dataIo.readJson(file(), null) || {};
  return { tries: doc.tries || {}, shield: doc.shield || {} };
}

// targetId = null : la banque cûm slayer.
function rob({ thiefId, targetId, now = Date.now(), rand = Math.random }) {
  if (thiefId === targetId) return { ok: false, reason: 'self' };
  const bank = targetId === null;
  const key = bank ? BANK : targetId;
  const st = load();
  const next = (st.tries[thiefId] || 0) + COOLDOWN_MS;
  if (now < next) return { ok: false, reason: 'cooldown', until: next };
  if (now < (st.shield[key] || 0)) return { ok: false, reason: 'shield', until: st.shield[key] };
  const mine = economy.balance(thiefId);
  const theirs = bank ? economy.bank() : economy.balance(targetId);
  if (mine < MIN_BALANCE) return { ok: false, reason: 'poor' };
  if (theirs < MIN_BALANCE) return { ok: false, reason: 'broke' };
  const success = rand() < (bank ? BANK_SUCCESS : SUCCESS);
  const loot = bank ? Math.min(BANK_MAX_STEAL, Math.floor(theirs * BANK_SHARE)) : Math.min(MAX_STEAL, Math.floor(theirs * SHARE));
  const fine = Math.min(MAX_FINE, Math.floor(mine * SHARE));
  const bankFine = Math.min(mine, Math.max(BANK_MIN_FINE, fine));
  const amount = bank
    ? (success ? economy.fromBank(thiefId, loot) : economy.toBank(thiefId, bankFine))
    : (success ? economy.transfer(targetId, thiefId, loot) : economy.transfer(thiefId, targetId, fine));
  // Seules les entrées encore utiles restent dans le fichier.
  const tries = Object.fromEntries(Object.entries(st.tries).filter(([, t]) => now < t + COOLDOWN_MS));
  const shield = Object.fromEntries(Object.entries(st.shield).filter(([, t]) => now < t));
  tries[thiefId] = now;
  if (success) shield[key] = now + (bank ? BANK_SHIELD_MS : SHIELD_MS);
  dataIo.writeJsonAtomic(file(), { tries, shield }, { space: 1 });
  return { ok: true, success, amount, thief: economy.balance(thiefId), target: bank ? economy.bank() : economy.balance(targetId), bank };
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
  bankWin: ['Le coffre de cûm slayer est ouvert. Profite, ça n\'arrivera pas deux fois.', 'Tu as braqué la banque. Je retiens ton nom.', 'Casse du siècle. Enfin, du serveur.'],
  bankLose: ['Le coffre était piégé. Merci pour le don.', 'Braquer la banque ? Avec ce talent ? Amende encaissée.', 'Alarme, sirènes, menottes. La banque te remercie.'],
  win: ['Cagoule, sac de sport, et hop. Propre.', 'Il ne fallait pas laisser traîner son portefeuille.', 'Un braquage digne d\'un film. Un mauvais film, mais quand même.'],
  lose: ['Attrapé la main dans le sac. Littéralement.', 'Tu as braqué comme tu joues : très mal.', 'La police du serveur te remercie pour ta contribution.'],
};
// Braquage de la banque : public, personne n'est notifié.
function bankResultMessage(thiefId, res, rand = Math.random) {
  const coin = economy.coin();
  const description = res.success
    ? `<@${thiefId}> braque la banque cûm slayer et repart avec ${coin} **${economy.fmt(res.amount)}** ${economy.unit()}. La banque est à l'abri pendant ${BANK_SHIELD_MS / 3_600_000} heures.`
    : `<@${thiefId}> s'est fait attraper dans le coffre et paie une amende de ${coin} **${economy.fmt(res.amount)}** ${economy.unit()} à la banque.`;
  return {
    content: '',
    embeds: [{
      color: res.success ? 0x57f287 : 0xed4245,
      title: res.success ? '🏦 Banque braquée' : '🚨 Braquage de la banque raté',
      description: `${description}\n*${pick(res.success ? PHRASES.bankWin : PHRASES.bankLose, rand)}*\n\nSolde de <@${thiefId}> : ${economy.money(res.thief)} · banque : ${economy.money(res.target)}`,
      footer: { text: `Banque : ${Math.round(BANK_SUCCESS * 100)} % de réussite · une tentative par heure` },
    }],
    components: [],
    allowed_mentions: { parse: [] },
  };
}
// Public : seule la victime est notifiée.
function resultMessage(thiefId, targetId, res, rand = Math.random) {
  const coin = economy.coin();
  const description = res.success
    ? `<@${thiefId}> braque <@${targetId}> et repart avec ${coin} **${economy.fmt(res.amount)}** ${economy.unit()}.`
    : `<@${thiefId}> s'est fait attraper par <@${targetId}> et lui paie une amende de ${coin} **${economy.fmt(res.amount)}** ${economy.unit()}.`;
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
    description: `Braquer un membre (40 % de chances) ou la banque sur le bot (10 %) : vole des ${economy.UNIT}, sinon amende`,
    dm_permission: false,
    options: [{ type: 6, name: 'membre', description: 'Ta victime (le bot : la banque cûm slayer)', required: true }],
  };
}

module.exports = { COMMAND_NAME, SUCCESS, SHARE, MAX_STEAL, MAX_FINE, MIN_BALANCE, COOLDOWN_MS, SHIELD_MS, BANK_SUCCESS, BANK_SHARE, BANK_MAX_STEAL, BANK_SHIELD_MS, BANK_MIN_FINE, rob, status, resultMessage, bankResultMessage, commandPayload };
