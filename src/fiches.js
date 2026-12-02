'use strict';

/**
 * Read-only store for the member "fiches" (personality, interests, running
 * jokes, relationships, anecdotes, roast angle), one JSON file per member in
 * <DATA_DIR>/fiches/<userId>.json. It is a separate data source: it never
 * touches data/users or data/memory, and the bot never writes it.
 *
 * Public-safety rules live here, not in the callers. The site and /fiche are
 * visible to the whole guild, so anything that came from a restricted channel
 * (marked "(salon privé)" or prive: true) or that looks like a phone number,
 * an IP or an e-mail address is dropped on read, even if a file contains it.
 */

const fs = require('fs');
const path = require('path');
let DATA_DIR;
try { DATA_DIR = require('./config').DATA_DIR; } catch { DATA_DIR = path.join(__dirname, 'data'); }

const ID_RE = /^\d{5,30}$/;
const PRIVATE_RE = /\(salon privé\)|\[privé\]/i;
const SENSITIVE_RES = [
  /(?<!\d)(?:\+?\d{1,3}[ .-]?)?(?:\d{2}[ .-]?){4}\d{2}(?!\d)/, // phone-like
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/, // IPv4
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // e-mail
];

function fichesDir(dir) {
  return dir || process.env.FICHES_DIR || path.join(DATA_DIR, 'fiches');
}

function clean(value, max) {
  let s = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').trim();
  if (s.length > max) s = `${s.slice(0, max - 1).trimEnd()}…`;
  return s;
}

function isPublic(entry) {
  if (entry && typeof entry === 'object' && entry.prive) return false;
  const text = typeof entry === 'string' ? entry : `${entry?.date || ''} ${entry?.texte || ''}`;
  if (!text.trim() || PRIVATE_RE.test(text)) return false;
  return !SENSITIVE_RES.some((re) => re.test(text));
}

function list(items, { max = 12, len = 400 } = {}) {
  return (Array.isArray(items) ? items : []).filter(isPublic).slice(0, max).map((x) => clean(x, len)).filter(Boolean);
}

/** Validate and filter a raw fiche document. Returns null when nothing public is left. */
function sanitize(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const anecdotes = (Array.isArray(doc.anecdotes) ? doc.anecdotes : [])
    .filter((a) => a && typeof a === 'object' && isPublic(a))
    .slice(0, 8)
    .map((a) => ({ date: clean(a.date, 40), texte: clean(a.texte, 500) }))
    .filter((a) => a.texte);
  const out = {
    nom: clean(doc.nom, 80),
    perso: isPublic(doc.perso) ? clean(doc.perso, 700) : '',
    interets: list(doc.interets),
    blagues: list(doc.blagues),
    relations: list(doc.relations),
    bot: isPublic(doc.bot) ? clean(doc.bot, 500) : '',
    anecdotes,
    roast: isPublic(doc.roast) ? clean(doc.roast, 300) : '',
    peu: Boolean(doc.peu),
  };
  const any = out.perso || out.interets.length || out.blagues.length || out.relations.length || out.anecdotes.length || out.roast;
  return any ? out : null;
}

/** Fiche for one member id, or null when absent, unreadable or fully private. */
function get(userId, { dir } = {}) {
  const id = String(userId || '');
  if (!ID_RE.test(id)) return null;
  try {
    return sanitize(JSON.parse(fs.readFileSync(path.join(fichesDir(dir), `${id}.json`), 'utf8')));
  } catch {
    return null;
  }
}

/** Cut at a word boundary and add an ellipsis. */
function truncate(text, max) {
  const s = String(text || '').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, Math.max(0, max - 1));
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.(«-]+$/, '')}…`;
}

/** Bullet list that never exceeds `max` characters: whole items, a lone first item is truncated. */
function bullets(items, max) {
  const lines = [];
  for (const item of items) {
    const line = `• ${item}`;
    if ([...lines, line].join('\n').length <= max) lines.push(line);
    else {
      if (!lines.length) lines.push(truncate(line, max));
      break;
    }
  }
  return lines.join('\n');
}

const EMBED_COLOR = 0xe91e63;
// Discord limits: title 256, description 4096, 25 fields, name 256, value 1024, footer 2048, total 6000.
function embed(fiche, name) {
  const f = sanitize(fiche);
  if (!f) return null;
  const fields = [];
  const add = (label, value) => { if (value) fields.push({ name: truncate(label, 256), value: truncate(value, 1024) }); };
  add('Centres d\'intérêt', bullets(f.interets.slice(0, 6), 1024));
  add('Running jokes', bullets(f.blagues.slice(0, 5), 1024));
  add('Relations', bullets(f.relations.slice(0, 5), 1024));
  add('Avec cûm slayer', f.bot);
  add('Anecdotes', bullets(f.anecdotes.slice(0, 4).map((a) => (a.date ? `**${a.date}** : ${a.texte}` : a.texte)), 1024));
  add('Angle de roast', f.roast ? `> ${f.roast}` : '');
  const out = {
    title: truncate(`Fiche de ${name || f.nom || 'membre'}`, 256),
    description: truncate(f.perso, 1500) || undefined,
    color: EMBED_COLOR,
    fields,
    footer: { text: f.peu ? 'Peu de données : fiche courte.' : 'Fiche tirée des messages publics du Royaume.' },
  };
  // Hard guard on the 6000-character total: drop the last fields until it fits.
  const size = () => out.title.length + (out.description || '').length + out.footer.text.length
    + out.fields.reduce((n, x) => n + x.name.length + x.value.length, 0);
  while (size() > 5800 && out.fields.length) out.fields.pop();
  return out;
}

module.exports = { get, sanitize, embed, truncate, bullets, fichesDir, isPublic };
