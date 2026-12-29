'use strict';
// Pluie de ROY (/roy pluie, demandée par le créateur le 28 déc. 2026, de quoi dépenser pour les plus riches) : un membre paie, les
// autres ramassent pendant 10 min, la banque garde 20 % et le reste se partage à parts égales. Une seule pluie à la fois. La somme est
// bloquée comme une mise : personne ne ramasse, ou le pont redémarre, elle est rendue. Pas de modèle, pas de Discord ici :
// slash_games.js applique les messages.
const { newId } = require('./game_table');
const economy = require('./economy');
const appEmojis = require('./app_emojis');

const BUTTON_RE = /^pluie:grab:([a-f0-9]{8})$/;
const BANK_CUT = 0.2;
const OPEN_MS = 10 * 60_000;
const FINISHED_MS = 30 * 60_000;

// La pluie animée : une seule scène de pièces qui tombent, découpée en 3 lignes de 5 tuiles (assets/pluie-emojis, pluie_<ligne>
// <colonne>) pour qu'une pièce traverse les trois lignes. Seules dans le texte du message, Discord les affiche en grand. Tant
// qu'elles ne sont pas toutes publiées, une ligne d'emojis dans l'embed.
const SKY = [1, 2, 3].map((row) => [1, 2, 3, 4, 5].map((col) => `pluie_${row}${col}`));
const EMOJI_KEYS = SKY.flat();
function animated() {
  if (!EMOJI_KEYS.every((key) => appEmojis.markup(key, ''))) return '';
  return SKY.map((row) => row.map((key) => appEmojis.markup(key, '')).join('')).join('\n');
}

const rains = new Map();
const keyOf = (g) => `pluie:${g.id}`;
const get = (id) => rains.get(id) || null;
const falling = () => [...rains.values()].find((g) => g.state === 'open') || null;
function resetForTests() { rains.clear(); }
const current = () => [...rains.values()].pop() || null; // la dernière, en cours ou finie
const potOf = (g) => g.amount - Math.ceil(g.amount * BANK_CUT);

function start({ hostId, channelId, amount, now = Date.now() }) {
  if (!economy.RAIN_AMOUNTS.includes(amount)) return { ok: false, reason: 'amount' };
  if (falling()) return { ok: false, reason: 'busy' };
  const closed = economy.closedFor(hostId);
  if (closed) return { ok: false, reason: 'closed', text: closed };
  const g = { id: newId(), hostId, channelId, amount, joiners: [], state: 'open', until: now + OPEN_MS, message: null, result: null };
  const held = economy.hold(hostId, keyOf(g), amount, 'pluie');
  if (!held.ok) return { ok: false, reason: 'funds', need: amount, balance: held.balance };
  rains.set(g.id, g);
  return { ok: true, game: g };
}

function click(id, userId, now = Date.now()) {
  const g = get(id);
  if (!g || g.state !== 'open' || now >= g.until) return { ok: false, reason: 'gone' };
  if (g.hostId === userId) return { ok: false, reason: 'host' };
  if (g.joiners.includes(userId)) return { ok: false, reason: 'already' };
  const closed = economy.closedFor(userId);
  if (closed) return { ok: false, reason: 'closed', text: closed };
  g.joiners.push(userId); g.dirty = true;
  return { ok: true, game: g };
}

// Message jamais affiché : annulée et rendue.
function abort(id, userId) {
  const g = get(id);
  if (!g || g.state !== 'open' || g.hostId !== userId || g.joiners.length) return { ok: false };
  economy.refund(keyOf(g));
  rains.delete(id);
  return { ok: true };
}

function finish(g, now) {
  g.state = 'done'; g.endedAt = now; g.dirty = true;
  const share = g.joiners.length ? Math.floor(potOf(g) / g.joiners.length) : 0;
  if (share) economy.splitHold(keyOf(g), g.joiners, share, 'Pluie de ROY', now); else economy.refund(keyOf(g));
  g.result = { share };
}

// Minuterie : fin de la pluie. Renvoie les pluies dont le message est à mettre à jour.
function sweep(now = Date.now()) {
  const out = [];
  for (const g of [...rains.values()]) {
    if (g.state === 'open' && now >= g.until) finish(g, now);
    if (g.dirty) out.push(g); else if (g.state === 'done' && now - g.endedAt > FINISHED_MS) rains.delete(g.id);
  }
  return out;
}

const list = (ids) => ids.map((id) => `<@${id}>`).join(' ');
function gameMessage(g) {
  const { fmt, coin, UNIT } = economy;
  const sky = `🌧️ ${coin()}　${coin()}　🌧️　${coin()} 🌧️　　${coin()}`;
  const done = g.state === 'done';
  const rain = done ? '' : animated();
  const text = !done
    ? [rain ? null : sky, `## <@${g.hostId}> fait pleuvoir ${fmt(g.amount)} ${UNIT}`, `Clique sur **Ramasser** avant <t:${Math.floor(g.until / 1000)}:R>.`, `**${fmt(potOf(g))}** ${UNIT} à partager à parts égales, la banque garde ${BANK_CUT * 100} %.`, g.joiners.length ? `\n**${g.joiners.length}** sous la pluie : ${list(g.joiners)}` : null]
    : g.result.share
      ? [sky, `## +${fmt(g.result.share)} ${UNIT} chacun`, `La pluie de <@${g.hostId}> (${fmt(g.amount)} ${UNIT}) est ramassée par ${list(g.joiners)}.`]
      : [`Personne n'a ramassé la pluie de <@${g.hostId}> : ses ${fmt(g.amount)} ${UNIT} sont rendus.`];
  return {
    content: rain,
    embeds: [{ color: done ? 0x4f545c : 0x3b9dff, title: '🌧️ Pluie de ROY', description: text.filter(Boolean).join('\n') }],
    components: done ? [] : [{ type: 1, components: [{ type: 2, style: 3, label: 'Ramasser', emoji: { name: '🫳' }, custom_id: `pluie:grab:${g.id}` }] }],
    allowed_mentions: { parse: [] },
  };
}

module.exports = { current, potOf, BUTTON_RE, EMOJI_KEYS, BANK_CUT, OPEN_MS, start, click, abort, sweep, get, resetForTests, gameMessage };
