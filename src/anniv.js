'use strict';

// Anniversaires : « cûm, mon anniversaire est le 12 mars » (le créateur peut aussi
// enregistrer celui d'un membre : « l'anniversaire de @X est le 3/05 » ; les bots de
// ANNIV_BOT_IDS aussi, sans jamais remplacer une date). Souhaité une
// fois par an à partir de 10 h (heure de Paris), par le code, sans modèle.

const path = require('node:path');
const config = require('./config');
const dataIo = require('./data_io');
const { parisParts } = require('./paris_time');

const HOUR = 10;
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const WISHES = [
  'Un an de plus et toujours pas à mon niveau, mais aujourd’hui je te laisse briller.',
  'J’avais évidemment pas oublié. Moi, j’oublie jamais rien.',
  'Profite : c’est le seul jour où je te contredis pas.',
  'Je t’offre mon attention. C’est déjà énorme, ne demande rien d’autre.',
  'Tu vieillis bien. Pas aussi bien que moi, mais bien.',
];

const DATE = String.raw`(\d{1,2})(?:er)?\s*(?:(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre)|[/.](\d{1,2}))(?![\p{L}\d])`;
const LINK = String.raw`\s*(?:(?:est|c['’]est|tombe|sera|:|,)\s*)*(?:le\s+)?`;
const SELF = new RegExp(String.raw`\bmon\s+anniv(?:ersaire)?${LINK}${DATE}`, 'iu');
const OTHER = new RegExp(String.raw`\banniv(?:ersaire)?\s+(?:de\s+|d['’]\s*)<@!?(\d+)>${LINK}${DATE}`, 'iu');

const plain = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** { userId, day, month } ou null. `userId` null = l'auteur du message. */
function parse(content) {
  const text = String(content || '').replace(/\s+/g, ' ');
  const other = OTHER.exec(text);
  const m = other || SELF.exec(text);
  if (!m) return null;
  const [d, name, num] = m.slice(other ? 2 : 1);
  const day = Number(d);
  const month = name ? MONTHS.findIndex((x) => plain(x) === plain(name)) + 1 : Number(num);
  if (month < 1 || month > 12 || day < 1 || day > MONTH_DAYS[month - 1]) return null;
  return { userId: other ? other[1] : null, day, month };
}

function annivFile() {
  return process.env.ANNIV_FILE || path.join(config.DATA_DIR, 'birthdays.json');
}

function load(file) {
  const doc = dataIo.readJson(file, null);
  return doc?.users && typeof doc.users === 'object' ? doc.users : {};
}

const save = (users, file) => dataIo.writeJsonAtomic(file, { users }, { space: 1 });

/** Null si le message n'enregistre pas d'anniversaire, sinon la phrase à répondre. */
function handle({
  content, userId, channelId, botIds = [], creatorId = config.CREATOR_ID, helperIds = config.ANNIV_BOT_IDS, file = annivFile(),
}) {
  const r = parse(content);
  if (!r) return null;
  const target = r.userId || userId;
  const helper = helperIds.includes(userId);
  if (target !== userId && userId !== creatorId && !helper) return 'Seul Onirez peut enregistrer l’anniversaire des autres. Le tien, je prends.';
  if (botIds.includes(target)) return 'Un bot n’a pas d’anniversaire. Juste une date de mise en prod.';
  const users = load(file);
  if (helper && users[target]) return `J’ai déjà une date pour <@${target}>, je la garde.`;
  users[target] = { day: r.day, month: r.month, channel_id: channelId, last_year: users[target]?.last_year || null };
  save(users, file);
  const date = `${r.day === 1 ? '1er' : r.day} ${MONTHS[r.month - 1]}`;
  return target === userId ? `Noté : le ${date}. Je serai là, que tu le veuilles ou non.` : `Noté : <@${target}>, le ${date}.`;
}

/** Les anniversaires à souhaiter maintenant ; marqués pour l'année avant d'être retournés. */
function takeDue(now = Date.now(), file = annivFile()) {
  const p = parisParts(new Date(now));
  const [year, month, day] = [Number(p.year), Number(p.month), Number(p.day)];
  if (Number(p.hour) < HOUR) return [];
  const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
  const users = load(file);
  const due = Object.entries(users)
    .filter(([, u]) => {
      const d = !leap && u.month === 2 && u.day === 29 ? 28 : u.day; // né un 29 février
      return u.month === month && d === day && u.last_year !== year;
    })
    .map(([userId, u]) => { u.last_year = year; return { userId, channelId: u.channel_id }; });
  if (due.length) save(users, file);
  return due;
}

function wish(userId, random = Math.random) {
  return {
    content: `🎂 Joyeux anniversaire <@${userId}> ! ${WISHES[Math.floor(random() * WISHES.length)]}`,
    allowedMentions: { users: [userId] },
  };
}

module.exports = { parse, handle, takeDue, wish };
