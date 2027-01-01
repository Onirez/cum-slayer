'use strict';
// Airdrop du Royaume (demandé par le créateur le 27 déc. 2026) : tous les 2 ou 3 jours, à une heure au hasard entre 17 h et 23 h
// (Paris), la banque lâche 10 % de ce que le casino lui a fait gagner depuis le précédent, entre ceux qui ont joué et cliquent
// « Attraper » à temps. Rien n'est créé : la banque paie. État dans data/airdrop.json, gardé au redémarrage.
const crypto = require('crypto');
const path = require('path');
const config = require('./config');
const onServer = require('./on_server');
const dataIo = require('./data_io');
const economy = require('./economy');
const casinoLog = require('./casino_log');
const { parisParts, zonedTimeToUtc } = require('./paris_time');

const SHARE = 0.10;
const MIN_POT = 500; // seul cas où la banque peut donner plus que sa part
const MAX_POT = 5000;
const MAX_EACH = 1500;
const MIN_BET = 500; // misés sur la fenêtre pour y avoir droit
const BET_WINDOW_MS = 3 * 24 * 60 * 60_000;
const OPEN_MS = 10 * 60_000;
const FROM_HOUR = 17;
const TO_HOUR = 23;
const RETRY_MS = 10 * 60_000; // message refusé par Discord
const BUTTON_RE = /^airdrop:grab:([a-z0-9]+)$/;

const file = () => path.join(path.dirname(process.env.ECONOMY_FILE || path.join(config.DATA_DIR, 'economy.json')), 'airdrop.json');
const save = (s) => dataIo.writeJsonAtomic(file(), s);

// Une heure au hasard de la plage, `days` jours après celui de `now`.
function draw(now, days) {
  const p = parisParts(new Date(now));
  const day = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) + days));
  const start = zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), FROM_HOUR);
  return start + crypto.randomInt((TO_HOUR - FROM_HOUR) * 3_600_000);
}
function load(now) {
  const s = dataIo.readJson(file(), null);
  if (s) return s;
  const first = { since: now - 2 * 24 * 60 * 60_000, next: draw(now, 1), open: null };
  save(first);
  return first;
}

// Le journal des parties est relu au plus toutes les 30 s pour l'affichage (le site relit le porte-monnaie sans arrêt).
let cache = { at: 0, rows: [] };
function rows(now, exact) {
  if (exact || Math.abs(now - cache.at) > 30_000) cache = { at: now, rows: casinoLog.read() };
  return cache.rows;
}
const potOf = (s, now, exact) => {
  const gain = rows(now, exact).reduce((t, r) => (r.t > s.since ? t + r.b - r.p : t), 0);
  return Math.min(MAX_POT, Math.max(MIN_POT, Math.floor(gain * SHARE)));
};
const wagered = (id, now, exact) => rows(now, exact).reduce((t, r) => (r.id === id && r.t > now - BET_WINDOW_MS ? t + r.b : t), 0);

// Où on en est (demandé par le créateur le 1er janv. 2027) : le jour du cycle, jamais l'heure, qui reste une surprise.
// « 3/3 » : c'est pour ce soir. null pendant un largage.
const dayNumber = (t) => { const p = parisParts(new Date(t)); return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86_400_000; };
function cycle(s, now) {
  if (s.open) return null;
  const total = Math.max(1, dayNumber(s.next) - dayNumber(s.since));
  return { day: Math.min(total, Math.max(1, dayNumber(now) - dayNumber(s.since))), total };
}
const progress = (now = Date.now()) => cycle(load(now), now);
const gauge = (c) => `${'▰'.repeat(c.day)}${'▱'.repeat(c.total - c.day)} Jour ${c.day}/${c.total}${c.day === c.total ? ' · ce soir !' : ''}`;
// Fin de la plage du soir du largage : compter les mises depuis là ne dit rien de l'heure tirée, et « tu y as droit » tient.
function latest(next) {
  const p = parisParts(new Date(next));
  return zonedTimeToUtc(Number(p.year), Number(p.month), Number(p.day), TO_HOUR);
}

// Pour /roy solde et le site : cagnotte à venir (ou en cours), le jour du cycle, et ce qu'il reste à miser au membre pour y avoir
// droit au moment du largage : les mises de plus de 3 jours à ce moment-là ne comptent plus.
function view(id, now = Date.now()) {
  const s = load(now);
  return { pot: s.open ? s.open.pot : potOf(s, now), open: !!(s.open && now < s.open.until), cycle: cycle(s, now), missing: Math.max(0, MIN_BET - wagered(id, s.open ? now : Math.max(now, latest(s.next)))) };
}
function line(id, now = Date.now()) {
  if (economy.closedFor(id) || !onServer.home(id)) return null;
  const v = view(id, now);
  return `🪂 **Airdrop** · ${economy.fmt(v.pot)} ${economy.UNIT} · ${v.cycle ? gauge(v.cycle) : 'en cours, fonce !'}\n-# ${v.missing ? `Mise encore ${economy.fmt(v.missing)} ${economy.UNIT} pour y avoir droit` : '✅ Tu y as droit'}`;
}
economy.balanceExtra(line);

const embed = (color, description) => ({ color, title: '🪂 Airdrop du Royaume', description, footer: { text: 'La banque partage 10 % de ce que le casino lui a fait gagner.' } });
const list = (ids) => ids.map((id) => `<@${id}>`).join(' ');
function openMessage(o) {
  const { fmt, UNIT } = economy;
  return {
    content: '',
    embeds: [embed(0xd9467a, [
      `## ${fmt(o.pot)} ${UNIT} à partager`,
      `Clique sur **Attraper** avant <t:${Math.floor(o.until / 1000)}:R>.`,
      `Parts égales, **${fmt(MAX_EACH)}** ${UNIT} au plus chacun. Pour ceux qui ont misé **${fmt(MIN_BET)} ${UNIT}** ou plus au casino ces 3 derniers jours.`,
      o.joiners.length ? `\n**${o.joiners.length}** sur le coup : ${list(o.joiners)}` : null,
    ].filter(Boolean).join('\n'))],
    components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Attraper', emoji: { name: '🪂' }, custom_id: `airdrop:grab:${o.id}` }] }],
    allowed_mentions: { parse: [] },
  };
}
function closedMessage(o, share) {
  const { fmt, UNIT } = economy;
  const text = share
    ? `**+${fmt(share)} ${UNIT}** chacun (cagnotte de ${fmt(o.pot)} ${UNIT}).\n${list(o.joiners)}`
    : `Personne n'a attrapé les ${fmt(o.pot)} ${UNIT} : ils restent à la banque.`;
  return { content: '', embeds: [embed(0x4f545c, `${text}\n\nProchain largage : surprise.`)], components: [], allowed_mentions: { parse: [] } };
}

// Appelé par le pont : { type: 'open' | 'close', drop, message } quand il y a quelque chose à poster ou à modifier, sinon null.
function tick(now = Date.now()) {
  const s = load(now);
  if (s.open) return now < s.open.until ? null : close(s);
  if (now < s.next) return null;
  const hour = Number(parisParts(new Date(now)).hour);
  if (hour < FROM_HOUR || hour >= TO_HOUR) { // heure passée pendant un arrêt : au prochain soir
    s.next = draw(now, hour < FROM_HOUR ? 0 : 1); save(s);
    return null;
  }
  const pot = Math.min(potOf(s, now, true), economy.bank());
  if (pot <= 0) return null; // banque vide ou pas encore lue
  s.open = { id: now.toString(36), pot, at: now, until: now + OPEN_MS, joiners: [] };
  save(s);
  return { type: 'open', drop: s.open, message: openMessage(s.open) };
}
function close(s) {
  const o = s.open;
  const n = o.joiners.length;
  const share = n ? Math.min(MAX_EACH, Math.floor(Math.min(o.pot, economy.bank()) / n)) : 0;
  s.since = o.at;
  s.next = draw(o.at, crypto.randomInt(2, 4));
  s.open = null;
  save(s); // fermé avant de payer : jamais deux fois
  if (share) economy.grant(o.joiners, share, 'Airdrop');
  return { type: 'close', drop: { ...o, share }, message: closedMessage(o, share) };
}
function posted(dropId, channelId, messageId, now = Date.now()) {
  const s = load(now);
  if (!s.open || s.open.id !== dropId) return;
  Object.assign(s.open, { channelId, messageId }); save(s);
}
// Message jamais affiché : largage annulé, on réessaie un peu plus tard.
function failed(dropId, now = Date.now()) {
  const s = load(now);
  if (!s.open || s.open.id !== dropId) return;
  s.open = null; s.next = now + RETRY_MS; save(s);
}

// Clic sur « Attraper ». { ok, message } ou { ok: false, text } (refus, montré en privé).
function grab(dropId, userId, now = Date.now()) {
  const s = load(now);
  const o = s.open;
  if (!o || o.id !== dropId || now >= o.until) return { ok: false, text: 'Trop tard, cet airdrop est fermé.' };
  if (o.joiners.includes(userId)) return { ok: false, text: 'Tu es déjà sur le coup, ta part arrive à la fermeture.' };
  if (!onServer.home(userId)) return { ok: false, text: economy.AWAY };
  const closed = economy.closedFor(userId);
  if (closed) return { ok: false, text: closed };
  const missing = MIN_BET - wagered(userId, now, true);
  if (missing > 0) return { ok: false, text: `Il faut avoir misé ${economy.fmt(MIN_BET)} ${economy.UNIT} au casino ces 3 derniers jours : il t'en manque ${economy.fmt(missing)} ${economy.UNIT}. Joue, et attrape le prochain.` };
  o.joiners.push(userId); save(s);
  return { ok: true, message: openMessage(o) };
}

function resetForTests() { cache = { at: 0, rows: [] }; }

module.exports = { SHARE, MIN_POT, MAX_POT, MAX_EACH, MIN_BET, OPEN_MS, FROM_HOUR, TO_HOUR, BUTTON_RE, draw, progress, gauge, view, line, tick, posted, failed, grab, file, resetForTests };
