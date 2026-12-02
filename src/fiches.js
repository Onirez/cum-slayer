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
    isBot: doc.isBot === true,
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

const BRAND_COLOR = 0xff91c6;
const LIMITS = { title: 256, description: 4096, fields: 25, fieldName: 256, fieldValue: 1024, footer: 2048, author: 256, total: 6000 };

function siteBaseUrl() {
  return String(process.env.SITE_BASE_URL || 'https://cum-slayer-bridge.fly.dev').replace(/\/$/, '');
}

function memberUrl(id) {
  return ID_RE.test(String(id || '')) ? `${siteBaseUrl()}/membres/${id}` : '';
}

function roleColor(color) {
  const n = Number(color);
  return Number.isFinite(n) && n > 0 ? (n & 0xffffff) : BRAND_COLOR;
}

function formatParisDate(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function embedSize(e) {
  return (e.title || '').length + (e.description || '').length
    + (e.footer && e.footer.text ? e.footer.text.length : 0)
    + (e.author && e.author.name ? e.author.name.length : 0)
    + (e.fields || []).reduce((n, f) => n + f.name.length + f.value.length, 0);
}

function httpsUrl(url) {
  return typeof url === 'string' && /^https:\/\/\S{1,500}$/.test(url) ? url : null;
}

function linkButton(url, label = 'Voir sur le site') {
  const href = httpsUrl(url);
  if (!href) return null;
  return { type: 1, components: [{ type: 2, style: 5, label: truncate(label, 80), url: href }] };
}

function addField(fields, name, value, inline = false) {
  const n = truncate(name, LIMITS.fieldName);
  const v = truncate(value, LIMITS.fieldValue);
  if (!n || !v || fields.length >= LIMITS.fields) return;
  fields.push(inline ? { name: n, value: v, inline: true } : { name: n, value: v });
}

/**
 * Polished Discord embed for a stored fiche. The description is a short
 * summary (personnalité / style), or `opts.portrait` when one is provided.
 * A custom portrait that does not fit is returned as `overflow`.
 * Returns { embed, overflow, components }.
 */
function compose(fiche, name, opts = {}) {
  const f = sanitize(fiche);
  if (!f) return null;
  const display = truncate(name || f.nom || 'membre', 80);
  const url = httpsUrl(opts.url) || httpsUrl(memberUrl(opts.memberId));
  const avatar = httpsUrl(opts.avatarUrl);
  const updated = opts.updatedAt || f.updatedAt;
  const fields = [];
  const st = opts.stats && typeof opts.stats === 'object' ? opts.stats : {};
  if (st.logged != null && st.logged !== '') addField(fields, 'Messages', String(st.logged), true);
  if (st.rank) addField(fields, 'Rang', `#${st.rank}`, true);
  if (st.first) addField(fields, 'Premier vu', String(st.first), true);
  if (st.last) addField(fields, 'Dernier vu', String(st.last), true);
  if (Array.isArray(st.top_channels) && st.top_channels.length) {
    addField(fields, 'Salons favoris', st.top_channels.slice(0, 3).join(' · '), true);
  }
  const summary = truncate(String(opts.portrait || f.perso || '').trim(), 4096);
  // Personnalité goes in the description; keep the field only when a custom portrait is used.
  if (opts.portrait && f.perso) addField(fields, 'Personnalité / style', f.perso);
  addField(fields, 'Intérêts', bullets(f.interets.slice(0, 8), LIMITS.fieldValue));
  addField(fields, 'Running jokes et surnoms', bullets(f.blagues.slice(0, 6), LIMITS.fieldValue));
  addField(fields, 'Relations', bullets(f.relations.slice(0, 6), LIMITS.fieldValue));
  addField(fields, 'Rapport avec cûm slayer', f.bot);
  addField(fields, 'Anecdotes', bullets(f.anecdotes.slice(0, 6).map((a) => (a.date ? `**${a.date}** — ${a.texte}` : a.texte)), LIMITS.fieldValue));
  addField(fields, 'Angle de roast', f.roast ? `> ${f.roast}` : '');

  const dateLabel = formatParisDate(updated);
  const footerParts = [];
  if (url) footerParts.push(url.replace(/^https:\/\//, ''));
  if (dateLabel) footerParts.push(dateLabel);
  const isBot = Boolean(opts.bot || f.isBot);
  if (isBot) footerParts.push('Bot');
  if (f.peu) footerParts.push('Peu de données');
  if (!footerParts.length) footerParts.push('Fiche tirée des messages publics du Royaume.');

  const embed = {
    title: truncate(`Fiche de ${display}`, LIMITS.title),
    color: roleColor(opts.color),
    fields,
    footer: { text: truncate(footerParts.join(' · '), LIMITS.footer) },
    timestamp: (updated && !Number.isNaN(new Date(updated).getTime())) ? new Date(updated).toISOString() : new Date().toISOString(),
  };
  if (url) embed.url = url;
  if (display) {
    const authorName = isBot ? `${display} · Bot` : display;
    embed.author = { name: truncate(authorName, LIMITS.author), ...(avatar ? { icon_url: avatar } : {}), ...(url ? { url } : {}) };
  }
  if (avatar) embed.thumbnail = { url: avatar };

  let overflow = '';
  const reserved = embedSize(embed);
  const budget = Math.min(LIMITS.description, Math.max(0, LIMITS.total - 80 - reserved));
  if (summary) {
    if (summary.length <= budget) {
      embed.description = summary;
    } else if (budget >= 200) {
      embed.description = truncate(summary, budget);
    } else if (opts.portrait) {
      overflow = summary.slice(0, 2000);
    } else {
      embed.description = truncate(summary, Math.max(budget, 80));
    }
  }
  while (embedSize(embed) > LIMITS.total - 20 && embed.fields.length) {
    const roast = embed.fields[embed.fields.length - 1];
    const dropAt = embed.fields.length > 1 ? embed.fields.length - 2 : embed.fields.length - 1;
    if (embed.fields[dropAt] === roast && embed.fields.length === 1) break;
    embed.fields.splice(dropAt, 1);
  }
  if (embedSize(embed) > LIMITS.total - 20 && embed.description) {
    const room = Math.max(0, LIMITS.total - 20 - (embedSize(embed) - embed.description.length));
    if (room >= 80) embed.description = truncate(embed.description, room);
    else { overflow = overflow || embed.description.slice(0, 2000); delete embed.description; }
  }

  const components = [];
  const btn = linkButton(url);
  if (btn) components.push(btn);
  return { embed, overflow: overflow || '', components };
}

/** Back-compat: the Discord embed object only. */
function embed(fiche, name, opts = {}) {
  const built = compose(fiche, name, opts);
  return built ? built.embed : null;
}

function listIds({ dir } = {}) {
  try {
    return fs.readdirSync(fichesDir(dir))
      .map((file) => /^(\d{5,30})\.json$/.exec(file)?.[1])
      .filter(Boolean);
  } catch {
    return [];
  }
}

// Attach mtime so callers can show an update date.
const _get = get;
function getWithDate(userId, opts) {
  const out = _get(userId, opts);
  if (!out) return out;
  const id = String(userId || '');
  try { out.updatedAt = fs.statSync(path.join(fichesDir(opts && opts.dir), `${id}.json`)).mtime.toISOString(); } catch { /* optional */ }
  return out;
}

module.exports = {
  get: getWithDate, sanitize, embed, compose, truncate, bullets, fichesDir, isPublic,
  listIds, siteBaseUrl, memberUrl, roleColor, formatParisDate, linkButton, BRAND_COLOR, LIMITS,
};
