'use strict';

/**
 * cûm slayer website.
 *
 *  - createSite(opts).handle(req, res) -> Promise<boolean>
 *      mountable inside src/act_http.js (returns false for paths it doesn't own,
 *      e.g. /health, /act, /run, so the bridge keeps handling them);
 *  - `node site/server.js` runs it standalone (PORT, default 8090).
 *
 * Owned paths: /, /login, /logout, /auth/*, /moi, /classement, /membres[/id] (/fiches redirects),
 * /hall-of-fame, /guide, /static/*. Every page except /login, /auth/*, /static/*
 * requires a Discord session.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { createAuth } = require('./auth');
const { createData } = require('./data');
const V = require('./views');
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
  '/static/site.js': [path.join(__dirname, 'public', 'site.js'), 'text/javascript; charset=utf-8'],
  '/static/avatar.jpg': [path.join(ROOT, 'assets', 'avatar.jpg'), 'image/jpeg'],
  '/static/banner.png': [path.join(ROOT, 'assets', 'banner_v2.png'), 'image/png'],
  '/static/fonts/PermanentMarker-Regular.ttf': [path.join(__dirname, 'public', 'fonts', 'PermanentMarker-Regular.ttf'), 'font/ttf'],
  '/static/fonts/ComicNeue-Regular.ttf': [path.join(__dirname, 'public', 'fonts', 'ComicNeue-Regular.ttf'), 'font/ttf'],
  '/static/fonts/ComicNeue-Bold.ttf': [path.join(__dirname, 'public', 'fonts', 'ComicNeue-Bold.ttf'), 'font/ttf'],
};
const PAGES = /^\/(?:|login|logout|moi|classement|membres(?:\/\d{5,30})?|fiches(?:\/\d{5,30})?|hall-of-fame|guide|auth\/(?:login|callback|demo))$/;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https://cdn.discordapp.com; style-src 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; form-action 'self' https://discord.com; frame-ancestors 'none'",
};

function readBody(req, max = 2048) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > max) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => resolve(s));
    req.on('error', reject);
  });
}

function createSite({ dataDir, health = null, version = null, memberInfo = null, demoMembers = [], log = () => {}, env = process.env } = {}) {
  const auth = createAuth(env);
  const data = createData({ dataDir, health, version, memberInfo, demo: auth.demo });

  function send(res, code, html, extra = {}) {
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra });
    res.end(html);
  }
  function redirect(res, to) { res.writeHead(302, { Location: to, ...SECURITY_HEADERS }); res.end(); }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const p = url.pathname;
    if (req.method === 'GET' && STATIC[p]) {
      const [file, type] = STATIC[p];
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=300', ...SECURITY_HEADERS });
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
      if (auth.current(req)) return redirect(res, '/'), true;
      send(res, 200, V.login({ auth, demoMembers, error: url.searchParams.get('erreur') }));
      return true;
    }
    if (p === '/auth/login' && req.method === 'GET') {
      if (!auth.oauthReady || !auth.configured) return redirect(res, '/login'), true;
      auth.loginRedirect(res);
      return true;
    }
    if (p === '/auth/callback' && req.method === 'GET') {
      if (!auth.oauthReady || !auth.configured) return redirect(res, '/login'), true;
      let r;
      try { r = await auth.callback(req, url); } catch { r = { ok: false, reason: 'exchange' }; }
      if (!r.ok) { log(`site login refused: ${r.reason}`); return redirect(res, `/login?erreur=${r.reason}`), true; }
      auth.issue(res, r.user);
      redirect(res, '/');
      return true;
    }
    if (p === '/auth/demo' && req.method === 'POST') {
      if (!auth.demo) { send(res, 404, 'not found'); return true; }
      const id = new URLSearchParams(await readBody(req)).get('id');
      const m = demoMembers.find((x) => x.id === id);
      if (!m) return redirect(res, '/login'), true;
      auth.issue(res, { id: m.id, name: m.name, avatar: `/static/demo-avatar/${m.id}.svg` });
      redirect(res, '/');
      return true;
    }
    if (p === '/logout' && req.method === 'POST') {
      auth.logout(res);
      redirect(res, '/login');
      return true;
    }

    const user = auth.current(req);
    if (!user) return redirect(res, '/login'), true;
    if (req.method !== 'GET') { send(res, 405, 'method not allowed'); return true; }
    const demo = auth.demo;

    if (p === '/') {
      send(res, 200, V.home({ user, demo, status: data.status(), ov: data.overview(), hof: data.hallOfFame(), lb: data.leaderboard('7j') }));
    } else if (p === '/classement') {
      const period = ['7j', '30j', 'tout'].includes(url.searchParams.get('periode')) ? url.searchParams.get('periode') : '7j';
      send(res, 200, V.ranking({ user, demo, period, lb: data.leaderboard(period), ov: data.overview() }));
    } else if (p === '/fiches' || p.startsWith('/fiches/')) {
      redirect(res, p.replace('/fiches', '/membres'));
    } else if (p === '/membres') {
      const sort = String(url.searchParams.get('tri') || 'activite');
      send(res, 200, V.memberList({ user, demo, members: data.members(), q: String(url.searchParams.get('q') || '').slice(0, 60), sort }));
    } else if (p === '/moi') {
      redirect(res, `/membres/${user.id}`);
    } else if (p.startsWith('/membres/')) {
      const id = p.split('/')[2];
      const prof = data.publicProfile(id);
      if (!prof) { send(res, 404, V.notFound({ user, demo })); return true; }
      // Private memory only for the owner of the profile; never for anyone else.
      const mem = String(user.id) === id ? data.privateMemory(user.id, id) : null;
      send(res, 200, V.memberPage({ user, demo, p: prof, mem }));
    } else if (p === '/hall-of-fame') {
      send(res, 200, V.hallOfFame({ user, demo, hof: data.hallOfFame(), rules: { minPeople: HOF.MIN_PEOPLE, minScore: HOF.MIN_SCORE } }));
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
  }
  if (!dataDir) { console.error('Set SITE_DATA_DIR (or SITE_DEMO=1 for the mockup).'); process.exit(1); }
  const site = createSite({ dataDir, demoMembers, version: demoMode ? (process.env.SITE_BOT_VERSION || 'v64 (démo)') : null, log: (m) => console.log(m) });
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
