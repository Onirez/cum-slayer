'use strict';
// Cadeau de nouvel an (demandé par le créateur le 31 déc. 2026) : du 1er janv. 2027 à minuit (Paris), pendant 48 h, un bouton dans
// le salon du casino donne 800 ROY, payés par la banque, et un joker de série, une fois par membre déjà là avant minuit. Rien n'est
// créé. État dans data/cadeau.json, gardé au redémarrage.
const path = require('path');
const config = require('./config');
const onServer = require('./on_server');
const dataIo = require('./data_io');
const economy = require('./economy');
const { zonedTimeToUtc } = require('./paris_time');

const AMOUNT = 800;
const OPENS = zonedTimeToUtc(2027, 1, 1, 0);
const CLOSES = zonedTimeToUtc(2027, 1, 3, 0);
const RETRY_MS = 60_000; // message refusé par Discord
const BUTTON_ID = 'cadeau:ouvrir';

const file = () => path.join(path.dirname(process.env.ECONOMY_FILE || path.join(config.DATA_DIR, 'economy.json')), 'cadeau.json');
const load = () => dataIo.readJson(file(), null) || { claimed: [], messageId: null, channelId: null, closed: false };
const save = (s) => dataIo.writeJsonAtomic(file(), s);

function message(claimed, over = false) {
  const { fmt, UNIT } = economy;
  const lines = [
    `## ${fmt(AMOUNT)} ${UNIT} et un joker de série`,
    over ? 'Le cadeau est fermé. Bonne année à tous !' : `Un par personne, à ouvrir avant <t:${Math.floor(CLOSES / 1000)}:f>.`,
    claimed.length ? `\n**${claimed.length}** ${claimed.length > 1 ? 'cadeaux ouverts' : 'cadeau ouvert'} : ${claimed.map((id) => `<@${id}>`).join(' ')}` : null,
  ];
  return {
    content: '',
    embeds: [{ color: over ? 0x4f545c : 0xd9467a, title: '🎁 Bonne année 2027 !', description: lines.filter(Boolean).join('\n'), footer: { text: 'Offert par le casino et la banque du Royaume.' } }],
    components: over ? [] : [{ type: 1, components: [{ type: 2, style: 3, label: 'Ouvrir mon cadeau', emoji: { name: '🎁' }, custom_id: BUTTON_ID }] }],
    allowed_mentions: { parse: [] },
  };
}

// Appelé par le pont : { type: 'open' | 'close', message, … } quand il y a quelque chose à poster ou à modifier, sinon null.
let retryAt = 0;
function tick(now = Date.now()) {
  if (now < OPENS) return null;
  const s = load();
  if (s.closed) return null;
  if (now >= CLOSES) {
    s.closed = true; save(s);
    return s.messageId ? { type: 'close', channelId: s.channelId, messageId: s.messageId, message: message(s.claimed, true) } : null;
  }
  if (s.messageId || now < retryAt) return null;
  retryAt = now + RETRY_MS;
  return { type: 'open', message: message(s.claimed) };
}
function posted(channelId, messageId) {
  save({ ...load(), channelId, messageId });
}

// Clic sur « Ouvrir mon cadeau ». joinedAt : arrivée sur le serveur, donnée par Discord. { ok, message } ou { ok: false, text }.
function claim(userId, joinedAt, now = Date.now()) {
  const s = load();
  if (s.closed || now < OPENS || now >= CLOSES) return { ok: false, text: 'Ce cadeau est fermé.' };
  if (s.claimed.includes(userId)) return { ok: false, text: 'Tu as déjà ouvert ton cadeau.' };
  if (!onServer.home(userId)) return { ok: false, text: economy.AWAY };
  if (!joinedAt || joinedAt >= OPENS) return { ok: false, text: 'Ce cadeau est pour ceux qui étaient déjà là avant minuit le 31 décembre.' };
  const closed = economy.closedFor(userId);
  if (closed) return { ok: false, text: closed };
  if (economy.bank() < AMOUNT) return { ok: false, text: 'La banque ne peut pas payer pour l\'instant : réessaie plus tard.' };
  s.claimed.push(userId); save(s); // noté avant de payer : jamais deux fois
  economy.present(userId, AMOUNT, 'Cadeau de nouvel an');
  return { ok: true, message: message(s.claimed) };
}

function resetForTests() { retryAt = 0; }

module.exports = { AMOUNT, OPENS, CLOSES, BUTTON_ID, message, tick, posted, claim, file, resetForTests };
