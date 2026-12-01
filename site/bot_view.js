'use strict';

/**
 * Read-only "admin view" of the website for the bot's routines.
 *
 *   remote-tool.sh site <path>   ->  POST /run {tool:"site", args:[path]}
 *
 * Mirrors the site's GET pages (/, /classement, /membres, /membres/<id>,
 * /hall-of-fame, /guide) plus /aide, /statut and /stats, as compact JSON
 * capped at MAX_CHARS. Sees every channel (owner/admin view) but still hides
 * opted-out members, like the site. GET-only by construction: it calls the
 * site's read-only data layer, never a handler that writes.
 *
 * Exit status (returned to remote-tool.sh):
 *   0 ok · 2 bad/unsupported path · 3 not found · 4 site unavailable · 1 error
 */

const V = require('./views');
const HOF = require('../src/halloffame');

const MAX_CHARS = Number(process.env.SITE_TOOL_MAX_CHARS || 10_000);
const HOST = 'cum-slayer-bridge.fly.dev';
const SELF_ID = '1574150367325855856';

const PATHS = [
  ['/aide', 'cette liste des chemins'],
  ['/', 'accueil : statut, chiffres du serveur, top hall of fame, classement 7 jours'],
  ['/statut', 'bot en ligne ?, version déployée, gateway'],
  ['/stats', 'stats globales : messages, membres, heures/jours de pointe, salons, déclencheurs, qui répond le plus au bot'],
  ['/classement?periode=7j|30j|tout', 'classement des plus bavards sur la période'],
  ['/membres?q=<nom>&tri=activite|messages|clashs|nom&limit=N&offset=N', 'trombinoscope (id, nom, messages, rang, dernière activité, clashs)'],
  ['/membres?type=bots', 'les bots du serveur qui ont une fiche'],
  ['/membres/<id>', "fiche d'un membre : profil, notes mémorisées, derniers messages sauvegardés (?limit=N, max 50)"],
  ['/moi', 'la fiche du bot lui-même'],
  ['/hall-of-fame?limit=N', 'meilleurs clashs du bot (score, victime, extrait, salon, date)'],
  ['/guide', 'texte de la page guide (commandes, fonctionnement)'],
];

const SENSITIVE_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|SESSION|API_KEY|_KEY$|DATABASE_URL|WEBHOOK|COOKIE|PRIVATE)/i;
const PATTERNS = [
  [/https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/gi, '[webhook masqué]'],
  [/\b[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}\b/g, '[token masqué]'],
  [/\bsk-(?:or-)?[A-Za-z0-9_-]{16,}\b/g, '[clé masquée]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [masqué]'],
  [/\bpostgres(?:ql)?:\/\/\S+/gi, '[url db masquée]'],
];

function redact(text, env = process.env) {
  let out = String(text);
  for (const [k, v] of Object.entries(env)) {
    if (!v || String(v).length < 8 || !SENSITIVE_ENV.test(k)) continue;
    out = out.split(String(v)).join('[masqué]');
  }
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Halve the longest array until the JSON fits; flags truncation. */
function fit(obj, max = MAX_CHARS) {
  let s = JSON.stringify(obj);
  if (s.length <= max) return s;
  const copy = JSON.parse(s);
  copy.tronque = true;
  for (let guard = 0; guard < 60 && s.length > max; guard++) {
    let best = null;
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (Array.isArray(v) && v.length > 1 && (!best || v.length > best.arr.length)) best = { arr: v };
        walk(v);
      }
    })(copy);
    if (!best) break;
    best.arr.length = Math.floor(best.arr.length / 2);
    s = JSON.stringify(copy);
  }
  if (s.length > max) s = `${s.slice(0, max - 40)}…[tronqué à ${max} caractères]`;
  return s;
}

function intParam(sp, name, def, max) {
  const n = Number.parseInt(sp.get(name) || '', 10);
  return Math.max(0, Math.min(max, Number.isFinite(n) ? n : def));
}

function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|\/p|\/li|\/h\d|\/tr|\/div)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

function searchKey(v) { return String(v || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(); }

/** Parse "<path>" or "https://cum-slayer-bridge.fly.dev<path>"; other hosts are refused. */
function parsePath(raw) {
  const s = String(raw == null ? '' : raw).trim() || '/aide';
  if (s.length > 512 || /[\x00-\x1f\\]/.test(s)) return null;
  let url;
  try {
    if (/^https?:\/\//i.test(s)) {
      url = new URL(s);
      if (url.hostname !== HOST) return null;
    } else {
      if (!s.startsWith('/') && !/^[\w-]/.test(s)) return null;
      url = new URL(s.startsWith('/') ? s : `/${s}`, `https://${HOST}`);
    }
  } catch { return null; }
  const p = url.pathname.replace(/\/+$/, '') || '/';
  return { p, sp: url.searchParams };
}

function createSiteTool({ site, selfId = SELF_ID, env = process.env } = {}) {
  const all = () => true; // admin view: every channel

  function view(raw) {
    if (!site || !site.data) return { code: 4, body: { ok: false, error: 'site indisponible (SITE=off ou démarrage raté)' } };
    const parsed = parsePath(raw);
    if (!parsed) return { code: 2, body: { ok: false, error: `chemin refusé (seulement des chemins de ${HOST})`, aide: PATHS } };
    let { p } = parsed;
    const { sp } = parsed;
    const D = site.data;
    p = p.replace(/^\/fiches/, '/membres');
    if (p === '/aide' || p === '/help' || p === '/index') {
      return { code: 0, body: { ok: true, site: `https://${HOST}`, vue: 'admin (lecture seule)', chemins: PATHS.map(([path, desc]) => ({ path, desc })) } };
    }
    if (p === '/') {
      const ov = D.overview(all);
      return { code: 0, body: { ok: true, page: '/', statut: publicStatus(D.status()),
        chiffres: { membres: ov.members, messages: ov.messages, messagesLus: ov.messagesRead, notes: ov.notes, messagesDuBot: ov.botMessages, depuis: ov.since, maj: ov.generated },
        hallOfFame: D.hallOfFame(all, 5).map(hofRow), classement7j: lbRows(D.leaderboard('7j', all)).slice(0, 10) } };
    }
    if (p === '/statut') return { code: 0, body: { ok: true, page: p, ...publicStatus(D.status()) } };
    if (p === '/stats') return { code: 0, body: { ok: true, page: p, ...D.overview(all) } };
    if (p === '/classement') {
      const period = ['7j', '30j', 'tout'].includes(sp.get('periode')) ? sp.get('periode') : '7j';
      const lb = D.leaderboard(period, all);
      const { rows, ...meta } = lb;
      return { code: 0, body: { ok: true, page: p, periode: period, ...meta, rows: lbRows(lb) } };
    }
    if (p === '/membres') {
      const q = searchKey(String(sp.get('q') || '').slice(0, 60).trim());
      const sort = String(sp.get('tri') || 'activite');
      const cmp = {
        activite: (a, b) => (b.lastAt || 0) - (a.lastAt || 0),
        messages: (a, b) => b.count - a.count,
        clashs: (a, b) => b.clashes - a.clashes || b.count - a.count,
        nom: (a, b) => String(a.name).localeCompare(String(b.name), 'fr'),
      }[sort] || ((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
      const bots = sp.get('type') === 'bots';
      const list = D.members(all, bots).filter((m) => !q || searchKey(m.name).includes(q)).sort(cmp);
      const offset = intParam(sp, 'offset', 0, 100000);
      const limit = intParam(sp, 'limit', 60, 500);
      return { code: 0, body: { ok: true, page: p, type: bots ? 'bots' : 'membres', total: list.length, offset, tri: sort,
        membres: list.slice(offset, offset + limit).map((m) => ({ id: m.id, nom: m.name, bot: m.bot || undefined, messages: m.count, rang: m.rank, derniere: m.last, clashs: m.clashes })) } };
    }
    const m = p.match(/^\/membres\/(\d{5,30})$/);
    if (p === '/moi' || m) {
      const id = m ? m[1] : selfId;
      const prof = D.publicProfile(id, all);
      if (!prof) return { code: 3, body: { ok: false, error: `membre ${id} introuvable (jamais vu, ou a demandé l'opt-out)` } };
      const mem = D.memoryFor(selfId, id, all) || { notes: [], history: { total: 0, items: [] } };
      const limit = intParam(sp, 'limit', 25, 50);
      const { avatar, ...profile } = prof;
      return { code: 0, body: { ok: true, page: `/membres/${id}`, profil: { ...profile, bestClash: prof.bestClash ? hofRow(prof.bestClash) : null },
        notes: mem.notes, messages: { total: mem.history.total, items: mem.history.items.slice(-limit) } } };
    }
    if (p === '/hall-of-fame') {
      const limit = intParam(sp, 'limit', 25, 100);
      return { code: 0, body: { ok: true, page: p, regles: { minPersonnes: HOF.MIN_PEOPLE, minScore: HOF.MIN_SCORE }, clashs: D.hallOfFame(all, limit).map(hofRow) } };
    }
    if (p === '/guide') {
      const text = htmlToText(V.guide({ user: { id: selfId, name: 'cûm slayer' }, demo: false }));
      const main = text.replace(/^[\s\S]*?(?=Guide|Comment|Mode d)/i, '');
      return { code: 0, body: { ok: true, page: p, texte: (main || text).slice(0, MAX_CHARS - 200) } };
    }
    return { code: 2, body: { ok: false, error: `chemin inconnu: ${p}`, aide: PATHS.map(([path]) => path) } };
  }

  function run(args) {
    const list = Array.isArray(args) ? args.map(String) : [];
    let res;
    try {
      res = view(list[0]);
    } catch (err) {
      res = { code: 1, body: { ok: false, error: `erreur: ${err && err.message ? err.message : err}` } };
    }
    return { status: res.code, stdout: redact(fit(res.body), env), stderr: '' };
  }

  return { run, view };
}

function publicStatus(s) {
  return { enLigne: s.online, version: s.version, versionComplete: s.versionFull, gateway: s.details && s.details.gateway ? s.details.gateway : undefined };
}

function lbRows(lb) {
  return (lb.rows || []).map(({ avatar, ...r }) => r);
}

function hofRow(h) {
  if (!h) return h;
  const { victimAvatar, avatar, ...rest } = h;
  return rest;
}

module.exports = { createSiteTool, redact, fit, parsePath, PATHS, HOST };
