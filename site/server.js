'use strict';

/**
 * cûm slayer website.
 *
 *  - createSite(opts).handle(req, res) -> Promise<boolean>
 *      mountable inside src/act_http.js (returns false for paths it doesn't own,
 *      e.g. /health, /act, /run, so the bridge keeps handling them);
 *  - `node site/server.js` runs it standalone (PORT, default 8090).
 *
 * Owned paths: /, /login, /logout, /auth/*, /moi, /casino[/api|/flux], /classement, /membres[/id] (/fiches redirects),
 * /hall-of-fame, /guide, /admin[/logs] (admins only), /static/*. Every page except /login, /auth/*, /static/*
 * requires a Discord session.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { createAuth } = require('./auth');
const { MEDIA_ORIGINS } = require('./context-media');
const { createData } = require('./data');
const V = require('./views');
const Stats = require('./stats-views');
const onServer = require('../src/on_server');
const economy = require('../src/economy');
const casinoStats = require('../src/casino_stats');
const casinoLog = require('../src/casino_log');
const arena = require('../src/arena');
const { createCasino, GAMES, RULES } = require('./casino');
const HOF = require('../src/halloffame');

// Demo-only placeholder avatar (no real Discord pictures in the mockup).
function demoAvatarSvg(id, name) {
  const colors = ['#ff8fc8', '#ffe228', '#7dff8a', '#8fd3ff', '#c792ff', '#ffb36b'];
  const n = Number(BigInt(id) % 997n);
  const bg = colors[n % colors.length];
  const ch = String(name || '?').replace(/^Exemple_/, '').slice(0, 1).toUpperCase().replace(/[<&>"']/g, '?');
  const eyes = n % 3 === 0
    ? '<rect x="30" y="44" width="68" height="14" rx="4" fill="#120612"/>'
    : '<circle cx="46" cy="50" r="6" fill="#120612"/><circle cx="82" cy="50" r="6" fill="#120612"/>';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="${bg}"/>${eyes}<path d="M40 80 Q64 ${96 + (n % 10)} 88 80" stroke="#120612" stroke-width="6" fill="none" stroke-linecap="round"/><text x="64" y="122" font-family="sans-serif" font-size="22" font-weight="700" text-anchor="middle" fill="#120612">${ch}</text></svg>`;
}

const ROOT = path.join(__dirname, '..');
const STATIC = {
  '/static/style.css': [path.join(__dirname, 'public', 'style.css'), 'text/css; charset=utf-8'],
  '/static/sounds.js': [path.join(__dirname, 'public', 'sounds.js'), 'text/javascript; charset=utf-8'],
  '/static/casino.js': [path.join(__dirname, 'public', 'casino.js'), 'text/javascript; charset=utf-8'],
  '/static/duels.js': [path.join(__dirname, 'public', 'duels.js'), 'text/javascript; charset=utf-8'],
  '/static/casse.js': [path.join(__dirname, 'public', 'casse.js'), 'text/javascript; charset=utf-8'],
  '/static/roulette.js': [path.join(__dirname, 'public', 'roulette.js'), 'text/javascript; charset=utf-8'],
  '/static/baccarat.js': [path.join(__dirname, 'public', 'baccarat.js'), 'text/javascript; charset=utf-8'],
  '/static/poker.js': [path.join(__dirname, 'public', 'poker.js'), 'text/javascript; charset=utf-8'],
  '/static/chaos.js': [path.join(__dirname, 'public', 'chaos.js'), 'text/javascript; charset=utf-8'],
  ...Object.fromEntries(require('../src/chaos').EMOJI_KEYS.map((k) => [`/static/chaos/${k.slice(3)}.svg`, [path.join(__dirname, '..', 'assets', 'chaos-emojis', `${k}.svg`), 'image/svg+xml']])),
  // Les mêmes en PNG, pour la carte affichée dans le message Discord.
  ...Object.fromEntries(require('../src/chaos').EMOJI_KEYS.map((k) => [`/static/chaos/${k.slice(3)}.png`, [path.join(__dirname, '..', 'assets', 'chaos-emojis', `${k}.png`), 'image/png']])),
  ...Object.fromEntries(['long', 'short'].map((n) => [`/static/bourse/${n}.svg`, [path.join(__dirname, '..', 'assets', 'bourse-emojis', `bo_${n}.svg`), 'image/svg+xml']])),
  '/static/poulet.js': [path.join(__dirname, 'public', 'poulet.js'), 'text/javascript; charset=utf-8'],
  '/static/slotfx.js': [path.join(__dirname, 'public', 'slotfx.js'), 'text/javascript; charset=utf-8'],
  '/static/slots.js': [path.join(__dirname, 'public', 'slots.js'), 'text/javascript; charset=utf-8'],
  ...Object.fromEntries(require('../src/slots').EMOJI_KEYS.filter((k) => !k.startsWith('sl_tourne')).map((k) => [`/static/slots/${k.slice(3)}.svg`, [path.join(__dirname, '..', 'assets', 'slot-emojis', `${k}.svg`), 'image/svg+xml']])),
  ...Object.fromEntries(['cochons', 'minuit', 'tresor'].map((k) => [`/static/slot-${k}.webp`, [path.join(__dirname, 'public', `slot-${k}.webp`), 'image/webp']])),
  '/static/boutique.js': [path.join(__dirname, 'public', 'boutique.js'), 'text/javascript; charset=utf-8'],
  ...Object.fromEntries(require('../src/pluie').EMOJI_KEYS.map((k) => [`/static/pluie-${k.slice(6)}.gif`, [path.join(__dirname, '..', 'assets', 'pluie-emojis', `${k}.gif`), 'image/gif']])),
  '/static/bourse.js': [path.join(__dirname, 'public', 'bourse.js'), 'text/javascript; charset=utf-8'],
  '/static/icones.svg': [path.join(__dirname, 'public', 'icones.svg'), 'image/svg+xml'],
  '/static/logo.svg': [path.join(__dirname, 'public', 'logo.svg'), 'image/svg+xml'],
  '/static/fond.svg': [path.join(__dirname, 'public', 'fond.svg'), 'image/svg+xml'],
  ...Object.fromEntries(['echecs', 'mains', 'mascotte-cascade', 'mascotte-bourse', 'casse', 'coffre', 'cuvette', 'plateau', 'jetons', ...['salut', 'quotidien', 'banque', 'tables', 'podium', 'foule', 'gloire', 'jackpot'].map((n) => `deco-${n}`)].map((n) => [`/static/${n}.webp`, [path.join(__dirname, 'public', `${n}.webp`), 'image/webp']])),
  '/static/cum.png': [path.join(ROOT, 'assets', 'cards', 'cum.png'), 'image/png'],
  '/static/roy.png': [path.join(ROOT, 'assets', 'cards', 'roy.png'), 'image/png'],
  ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/static/crown-${i + 1}.png`, [path.join(ROOT, 'assets', 'crown-emojis', `crown_${i + 1}.png`), 'image/png']])),
  '/static/site.js': [path.join(__dirname, 'public', 'site.js'), 'text/javascript; charset=utf-8'],
  '/static/avatar.jpg': [path.join(ROOT, 'assets', 'avatar.jpg'), 'image/jpeg'],
  '/static/banner.png': [path.join(ROOT, 'assets', 'banner_v3.png'), 'image/png'],
  ...Object.fromEntries(GAMES.filter((g) => g !== 'boutique').map((g) => [`/static/casino-${g}.webp`, [path.join(__dirname, 'public', `casino-${g}.webp`), 'image/webp']])),
  ...Object.fromEntries(arena.SITE_GAMES.map((g) => `arene-${g}.webp`).concat('arene-pieces.webp', 'arene-mains.webp').map((f) => [`/static/${f}`, [path.join(__dirname, 'public', f), 'image/webp']])),
  ...Object.fromEntries(require('../src/chaos').EMOJI_KEYS.map((k) => [`/static/arene/${k.slice(3)}.svg`, [path.join(__dirname, '..', 'assets', 'arene-emojis', `${k}.svg`), 'image/svg+xml']])),
  ...Object.fromEntries(['arene.svg', 'arene-logo.svg'].map((f) => [`/static/${f}`, [path.join(__dirname, 'public', f), 'image/svg+xml']])),
  '/static/fonts/jakarta-variable.woff2': [path.join(__dirname, 'public', 'fonts', 'jakarta-variable.woff2'), 'font/woff2'],
};
const PAGES = /^\/(?:|login|logout|moi|casino(?:\/(?:api|flux))?|arene|royaume|classement|membres(?:\/\d{5,30})?|fiches(?:\/\d{5,30})?|hall-of-fame(?:\/\d{5,30})?|guide|admin(?:\/logs(?:\/feed)?|\/casino)?|auth\/(?:login|callback|demo))$/;
const RETURN_PAGES = /^\/(?:|moi|casino|arene|royaume|classement|membres(?:\/\d{5,30})?|fiches(?:\/\d{5,30})?|hall-of-fame(?:\/\d{5,30})?|guide|admin(?:\/logs|\/casino)?)$/;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': `default-src 'self'; img-src 'self' ${MEDIA_ORIGINS}; media-src 'self' ${MEDIA_ORIGINS}; style-src 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; form-action 'self' https://discord.com; frame-ancestors 'none'`,
};

function readBody(req, max = 2048) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > max) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => resolve(s));
    req.on('error', reject);
  });
}

// Origin est toujours envoyé par un navigateur sur un POST ; derrière le proxy, seul l'hôte compte.
function sameOrigin(req) {
  try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}

function returnTo(value) {
  if (!value || value.length > 1024 || !value.startsWith('/') || value.startsWith('//') || /[\\\x00-\x1f]/.test(value)) return '/';
  const url = new URL(value, 'http://localhost');
  return url.origin === 'http://localhost' && RETURN_PAGES.test(url.pathname) ? url.pathname + url.search : '/';
}

function loginUrl(destination, error) {
  const q = new URLSearchParams();
  if (error) q.set('erreur', error);
  if (destination !== '/') q.set('retour', destination);
  return q.size ? `/login?${q}` : '/login';
}

function createSite({ dataDir, health = null, version = null, memberInfo = null, memberIds = null, demoMembers = [], viewerAccess = null, guestAccess = null,
  historyForGuild = null, contextFor = null, isPinnedChannel = null, adminIds = [], readLogs = null, readNames = null, readStats = null, readHealth = null,
  casino: casinoOn = false, discord = {}, log = () => {}, env = process.env } = {}) {
  const admins = new Set(adminIds.map(String));
  const auth = createAuth(env);
  const historyRanking = auth.configured && !auth.demo ? historyForGuild?.(auth.guildId) : null;
  const data = createData({ dataDir, health, version, memberInfo, memberIds, historyRanking, demo: auth.demo });

  // Seulement dans le processus qui fait tourner les parties et leurs minuteries (le pont, ou la démo).
  const casino = casinoOn ? createCasino({ person: data.person, players: data.players, discord, log }) : null;

  function sendJson(res, code, value) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    res.end(JSON.stringify(value));
  }
  function send(res, code, html, extra = {}) {
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra });
    res.end(html);
  }
  function redirect(res, to) { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', ...SECURITY_HEADERS }); res.end(); }

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url || '/', 'http://localhost'); } catch { return false; }
    const p = url.pathname;
    if (req.method === 'GET' && STATIC[p]) {
      const [file, type] = STATIC[p];
      // Adresse versionnée (?v=) : jamais redemandée. Le reste (images, police) sert la copie du navigateur, revue en arrière-plan.
      const cache = url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400, stale-while-revalidate=604800';
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, ...SECURITY_HEADERS });
        res.end(buf);
      });
      return true;
    }
    const demoAv = p.match(/^\/static\/demo-avatar\/(\d{5,30})\.svg$/);
    if (req.method === 'GET' && demoAv && auth.demo) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=300', ...SECURITY_HEADERS });
      res.end(demoAvatarSvg(demoAv[1], (demoMembers.find((m) => m.id === demoAv[1]) || {}).name));
      return true;
    }
    if (!PAGES.test(p)) return false;

    if (p === '/login') {
      // Déjà connecté : droit à la page demandée. Le navigateur intégré de Discord n'a pas la session ; « ouvrir dans Chrome » y
      // envoie cette page de connexion, qui redemandait de se connecter à qui l'était déjà (vidéo d'un membre, 1er janv. 2027).
      if (!url.searchParams.has('erreur') && auth.current(req)) return redirect(res, returnTo(url.searchParams.get('retour'))), true;
      send(res, 200, V.login({ auth, demoMembers, destination: returnTo(url.searchParams.get('retour')), error: url.searchParams.get('erreur') }));
      return true;
    }
    if (p === '/auth/login' && req.method === 'GET') {
      if (!auth.oauthReady || !auth.configured) return redirect(res, '/login'), true;
      auth.loginRedirect(res, returnTo(url.searchParams.get('retour')));
      return true;
    }
    if (p === '/auth/callback' && req.method === 'GET') {
      if (!auth.oauthReady || !auth.configured) return redirect(res, '/login'), true;
      let r;
      try { r = await auth.callback(req, url); } catch { r = { ok: false, reason: 'exchange' }; }
      auth.clearState(res);
      const destination = returnTo(r.returnTo);
      if (!r.ok) { log(`site login refused: ${r.reason}`); return redirect(res, loginUrl(destination, r.reason)), true; }
      auth.issue(res, r.user);
      redirect(res, destination);
      return true;
    }
    if (p === '/auth/demo' && req.method === 'POST') {
      if (!auth.demo) { send(res, 404, 'not found'); return true; }
      const form = new URLSearchParams(await readBody(req));
      const id = form.get('id');
      const m = demoMembers.find((x) => x.id === id);
      if (!m) return redirect(res, '/login'), true;
      auth.issue(res, { id: m.id, name: m.name, avatar: `/static/demo-avatar/${m.id}.svg` });
      redirect(res, returnTo(form.get('retour')));
      return true;
    }
    if (p === '/logout' && req.method === 'POST') {
      auth.logout(res);
      redirect(res, '/login');
      return true;
    }

    const casinoApi = p === '/casino/api';
    if ((p.startsWith('/casino') || p === '/arene') && !casino) { send(res, 404, 'not found'); return true; }
    if (req.method !== (casinoApi ? 'POST' : 'GET')) { send(res, 405, 'method not allowed'); return true; }
    if (!RETURN_PAGES.test(p) && !['/admin/logs/feed', '/casino/api', '/casino/flux'].includes(p)) { send(res, 404, 'not found'); return true; }
    // Lien venu du site Royaume Games : le casino, en passant par la connexion s'il le faut.
    if (p === '/' && casino && url.searchParams.get('redirect') === 'casino') return redirect(res, '/casino'), true;
    // Une demande du casino engage des ROY : elle doit venir d'une page du site (en plus du cookie SameSite).
    if (casinoApi && (!/^application\/json\b/i.test(req.headers['content-type'] || '') || !sameOrigin(req))) { send(res, 403, 'forbidden'); return true; }
    const destination = returnTo(p + url.search);
    const sessionUser = auth.current(req);
    if (!sessionUser) return redirect(res, loginUrl(destination)), true;
    // Admin pages: creator and SITE_ADMIN_IDS only, checked here (never just hidden in the nav).
    const user = { ...sessionUser, casino: Boolean(casino), admin: admins.has(String(sessionUser.id)) && !auth.demo,
      rail: (/(?:^|;\s*)cs_rail=(mini|full)(?:;|$)/.exec(req.headers.cookie || '') || [])[1] };
    const demo = auth.demo;
    let canRead;
    try {
      if (viewerAccess) canRead = await viewerAccess(user, auth.guildId);
      else if (demo) canRead = () => true;
      else throw new Error('membership unavailable');
      // Pas du Royaume, mais d'un serveur du casino : il n'a que le casino, sans rien lire du Royaume.
      if (!canRead && casino && guestAccess) {
        for (const gid of auth.casinoGuildIds) {
          if (!(await guestAccess(user, gid))) continue;
          user.guest = true;
          user.admin = false;
          canRead = () => false;
          break;
        }
      }
      // Casino ouvert à tous : quelqu'un d'aucun de nos serveurs n'a que le casino, sans les noms ni les classements.
      if (!canRead && casino && !onServer.home(user.id)) {
        user.guest = true;
        user.outsider = true;
        user.admin = false;
        canRead = () => false;
      }
    } catch {
      send(res, 503, V.accessUnavailable({ user, demo, destination }));
      return true;
    }
    if (!canRead) {
      auth.logout(res);
      return redirect(res, loginUrl(destination, 'membership')), true;
    }

    if (user.guest && !p.startsWith('/casino') && p !== '/arene') return redirect(res, '/casino'), true;
    // L'Arène (src/arena.js) : ses jeux n'ont qu'une adresse, celle du côté où ils vivent.
    if (p === '/arene' || p === '/casino') {
      const jeu = url.searchParams.get('jeu');
      const there = !casino || !arena.split() ? '/casino' : jeu ? (arena.SITE_GAMES.includes(jeu) ? '/arene' : '/casino') : p;
      if (there !== p) return redirect(res, there + url.search), true;
    }

    if (casinoApi) {
      let body = null;
      try { body = JSON.parse(await readBody(req)); } catch { /* demande illisible */ }
      if (body?.action === 'salle') { // tableau des parties et compteurs, relus par la page
        const salle = casino.salle(user);
        sendJson(res, 200, { ok: true, live: salle.live, bank: salle.bank, jackpots: salle.jackpots, ...V.casinoFeed(salle) });
        return true;
      }
      if (body?.action === 'defis') { // bandeau des défis reçus, relu par toutes les pages
        sendJson(res, 200, { ok: true, defis: casino.challenges(user), parties: casino.live(user) });
        return true;
      }
      const result = await casino.act(user, body);
      sendJson(res, result ? 200 : 400, result || { ok: false, error: 'Demande illisible.' });
      return true;
    }
    if (p === '/casino/flux') {
      casino.stream(user, res, { 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
      return true;
    }

    // Les autres jeux du Royaume changent aussi son solde. Une page changée sans rechargement (X-Navigation, site.js) n'attend pas
    // l'API : elle relit le solde une fois affichée.
    if (casino && (p === '/casino' || p === '/arene') && !req.headers['x-navigation']) await casino.fresh(user.id);
    if (casino) user.wallet = casino.wallet(user.id); // l'en-tête de toutes les pages
    const mentionFor = data.mentionLookup();
    const readPin = (channelId) => canRead(channelId) && (demo || isPinnedChannel?.(auth.guildId, channelId));
    if (p === '/royaume' && !arena.split()) {
      redirect(res, '/');
    } else if (p === '/' && casino && arena.split()) {
      send(res, 200, V.hub({ user, demo }));
    } else if (p === '/' || p === '/royaume') {
      const [clash] = data.hallOfFame(canRead, 1);
      const pin = clash ? null : data.pinnedJokes(readPin)[0];
      send(res, 200, V.home({ user, demo, status: data.status(), ov: data.overview(canRead), clash, pin,
        lb: data.leaderboard('7j', canRead), mentionFor, salle: casino && !arena.split() ? casino.salle(user) : null }));
    } else if (p === '/casino' || p === '/arene') {
      const jeu = url.searchParams.get('jeu');
      send(res, 200, GAMES.includes(jeu) ? V.casino({ user, demo, jeu, state: casino.state(user, jeu, { fresh: true }), rules: RULES, salle: casino.salle(user) })
        : p === '/arene' ? V.arenaHome({ user, demo, salle: casino.salle(user) })
        : V.casinoHome({ user, demo, ...casino.lobby(user), salle: casino.salle(user) }));
    } else if (p === '/classement') {
      const period = ['7j', '30j', 'tout'].includes(url.searchParams.get('periode')) ? url.searchParams.get('periode') : '7j';
      send(res, 200, V.ranking({ user, demo, period, lb: data.leaderboard(period, canRead), ov: data.overview(canRead) }));
    } else if (p === '/fiches' || p.startsWith('/fiches/')) {
      redirect(res, p.replace('/fiches', '/membres') + url.search);
    } else if (p === '/membres') {
      const sort = String(url.searchParams.get('tri') || 'activite');
      const bots = url.searchParams.get('type') === 'bots';
      send(res, 200, V.memberList({ user, demo, bots, members: data.members(canRead, bots), q: String(url.searchParams.get('q') || '').slice(0, 60), sort }));
    } else if (p === '/moi' || p.startsWith('/membres/')) {
      const id = p === '/moi' ? user.id : p.split('/')[2];
      const own = user.id === id;
      const prof = data.publicProfile(id, canRead);
      if (!prof) {
        // Au casino sans avoir écrit sur le serveur : pas de fiche, mais ses chiffres de casino.
        const record = /^\d{15,22}$/.test(id) ? casino?.record(user, id) : null;
        const who = record && (record.balance !== null || record.games.length) ? data.person(id) || (own ? user : null) : null;
        if (who) send(res, 200, V.memberPage({ user, demo, p: { id, name: who.name || 'Quelqu’un', avatar: who.avatar || null }, mem: null, own, record }));
        else send(res, own ? 200 : 404, own ? V.noProfile({ user, demo }) : V.notFound({ user, demo }));
        return true;
      }
      const mem = data.memoryFor(user.id, id, canRead);
      const filters = new URLSearchParams();
      const q = url.searchParams.get('q')?.slice(0, 60).trim();
      const sort = url.searchParams.get('tri');
      if (prof.bot) filters.set('type', 'bots');
      if (q) filters.set('q', q);
      if (['messages', 'clashs', 'nom'].includes(sort)) filters.set('tri', sort);
            const people = data.members(canRead, false).concat(data.members(canRead, true)).map((m) => ({ id: m.id, name: m.name }));
      send(res, 200, V.memberPage({ user, demo, p: prof, mem, fiche: data.ficheFor(id), own, filters, mentionFor, people, record: prof.bot ? null : casino?.record(user, id) }));
    } else if (p === '/hall-of-fame' || p.startsWith('/hall-of-fame/')) {
      if (p === '/hall-of-fame') {
        const hof = data.hallOfFame(canRead);
        const scoredIds = new Set(hof.map(({ id }) => id));
        const pinned = data.pinnedJokes(readPin).filter(({ id }) => !scoredIds.has(id)).slice(0, 50);
        send(res, 200, V.hallOfFame({ user, demo, hof, pinned, rules: { minPeople: HOF.MIN_PEOPLE, minScore: HOF.MIN_SCORE }, mentionFor }));
        return true;
      }

      const id = p.split('/').at(-1);
      const entry = data.hallOfFame(canRead, HOF.MAX_CANDIDATES).find((h) => h.id === id)
        || data.pinnedJokes(readPin).find((h) => h.id === id);
      if (!entry) {
        send(res, 404, V.notFound({ user, demo }));
        return true;
      }
      let context = null;
      try {
        const optout = require('../src/usermem').loadOptoutFresh();
        context = await contextFor?.({ guildId: auth.guildId, entry, canRead, optedOut: (authorId) => optout.has(authorId) });
      } catch {
        log('site Hall of Fame context unavailable');
      }
      send(res, 200, V.hallContext({ user, demo, entry, context, guildId: auth.guildId, mentionFor }));
    } else if (p === '/admin/casino') {
      if (!user.admin) { send(res, 404, V.notFound({ user, demo })); return true; }
      const pick = (name, list, other) => (Object.hasOwn(list, url.searchParams.get(name)) ? url.searchParams.get(name) : other);
      const periode = pick('periode', Stats.PERIODS, 'tout');
      const jeu = pick('jeu', Stats.STAT_GAMES, null);
      const vue = pick('vue', Stats.VIEWS, 'resume');
      const joueur = /^\d{5,30}$/.test(url.searchParams.get('joueur')) ? url.searchParams.get('joueur') : null;
      const eco = economy.overview();
      economy.syncGifts().catch(() => log('site gifts sync failed')); // sans attendre : la page se mettra à jour toute seule
      // La page ouverte redemande chaque seconde (site.js) : rien à recalculer tant que rien n'a changé.
      const rev = casinoLog.revision(eco);
      if (url.searchParams.get('v') === rev) { res.writeHead(204, { 'Cache-Control': 'no-store', ...SECURITY_HEADERS }); res.end(); return true; }
      const span = Stats.PERIODS[periode][1];
      const stats = casinoStats.compute({ entries: casinoLog.read(), gifts: casinoLog.readGifts(), bilans: eco.bilans, since: span ? Date.now() - span : 0, player: joueur, game: jeu });
      const name = (id) => data.person(id)?.name || 'Membre anonyme';
      send(res, 200, Stats.casinoStats({ user, demo, stats, money: eco, periode, jeu, joueur, vue, name, rev }));
    } else if (p === '/admin' || p === '/admin/logs' || p === '/admin/logs/feed') {
      if (!user.admin) { send(res, 404, V.notFound({ user, demo })); return true; }
      if (p === '/admin') return redirect(res, '/admin/logs'), true;
      const q = String(url.searchParams.get('q') || '').slice(0, 80).trim();
      const n = Number(url.searchParams.get('n'));
      const limit = [100, 300, 1000].includes(n) ? n : 300;
      const periods = { '1h': 3_600_000, '24h': 86_400_000 };
      const t = Object.hasOwn(periods, url.searchParams.get('t')) ? url.searchParams.get('t') : 'all';
      const since = t === 'all' ? 0 : Date.now() - periods[t];
      let lines;
      let stats = null;
      let health = null;
      try { health = readHealth ? readHealth() : null; } catch { /* ignore */ }
      try {
        lines = readLogs ? await readLogs({ limit, q, since }) : null;
        stats = readStats ? await readStats({ since }) : null;
      } catch { lines = []; log('site admin logs unreadable'); }
      let names = {};
      if (readNames && lines) {
        const ids = new Set();
        for (const line of lines) for (const m of line.matchAll(/\b\d{17,20}\b/g)) ids.add(m[0]);
        try { names = readNames([...ids].slice(0, 400)) || {}; } catch { /* ignore */ }
      }
      if (p === '/admin/logs/feed') {
        sendJson(res, 200, V.logFeed({ lines, stats, health, q, names }));
        return true;
      }
      send(res, 200, V.adminLogs({ user, demo, lines, q, limit, period: t, stats, health, names }));
    } else if (p === '/guide') {
      send(res, 200, V.guide({ user, demo }));
    } else {
      send(res, 404, V.notFound({ user, demo }));
    }
    return true;
  }

  return { handle, auth, data };
}

module.exports = { createSite };

if (require.main === module) {
  const demoMode = /^(1|on|true)$/i.test(String(process.env.SITE_DEMO || ''));
  let dataDir = process.env.SITE_DATA_DIR || process.env.DATA_DIR;
  let demoMembers = [];
  if (demoMode) {
    // Demo: build a throwaway folder of FAKE example data; never read the real one.
    const demo = require('./demo/make-demo-data').build();
    dataDir = demo.dir;
    demoMembers = demo.members;
    process.env.USERMEM_DIR = path.join(dataDir, 'users');
    // Casino de démo : caisse en mémoire, sans l'API des ROY, et la minuterie que le pont fournit d'habitude.
    for (const name of ['ECONOMY', 'BRAQUAGE', 'REWARDS']) process.env[`${name}_FILE`] = path.join(dataDir, `${name.toLowerCase()}.json`);
    require('../src/economy').useLocal({ bank: 135_000, players: demo.balances, luck: require('crypto').randomInt });
    const tables = GAMES.map((name) => require(`../src/${{ pfc: 'duel', boutique: 'pluie' }[name] || name}`));
    setInterval(() => { for (const t of tables) t.sweep(); }, 50);
  }
  if (!dataDir) { console.error('Set SITE_DATA_DIR (or SITE_DEMO=1 for the mockup).'); process.exit(1); }
  const site = createSite({ dataDir, demoMembers, casino: demoMode, version: demoMode ? (process.env.SITE_BOT_VERSION || 'v64 (démo)') : null, log: (m) => console.log(m) });
  const port = Number(process.env.PORT || 8090);
  http.createServer(async (req, res) => {
    try {
      if (!(await site.handle(req, res))) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); }
    } catch (err) {
      console.error(`site error: ${err && err.message}`);
      if (!res.headersSent) { res.writeHead(500); res.end('erreur interne'); }
    }
  }).listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`site listening on http://${process.env.HOST || '127.0.0.1'}:${port} (${demoMode ? 'DEMO, fake data' : 'live data'}, oauth=${site.auth.oauthReady ? 'on' : 'off'})`);
  });
}
