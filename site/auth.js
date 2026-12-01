'use strict';

/**
 * Discord OAuth2 login (scopes: identify guilds) + signed session cookie.
 *
 * Env (secrets come from env only, never logged):
 *   DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET  OAuth2 app credentials
 *   SITE_BASE_URL                             e.g. https://slayer.example.fr
 *                                             redirect = SITE_BASE_URL + /auth/callback
 *   SESSION_SECRET                            HMAC key for the session cookie
 *   SITE_GUILD_ID                             default 1095123126746099834 (Le Royaume)
 *   SITE_DEMO=1                               allow the fake demo login (mockup only)
 *
 * The Discord access token is used once (fetch user + guild list) and dropped;
 * only { id, name, avatar } go into the cookie.
 */

const crypto = require('crypto');

const COOKIE = 'cs_session';
const STATE_COOKIE = 'cs_oauth_state';
const SESSION_TTL_S = 7 * 24 * 3600;
const API = 'https://discord.com/api/v10';

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createAuth(env = process.env) {
  const clientId = env.DISCORD_CLIENT_ID || '';
  const clientSecret = env.DISCORD_CLIENT_SECRET || '';
  const baseUrl = (env.SITE_BASE_URL || '').replace(/\/$/, '');
  const guildId = env.SITE_GUILD_ID || '1095123126746099834';
  const oauthReady = Boolean(clientId && clientSecret && baseUrl);
  const demo = !oauthReady && /^(1|on|true)$/i.test(String(env.SITE_DEMO || ''));
  // A random per-process key is fine for the demo; production must set SESSION_SECRET.
  const secret = env.SESSION_SECRET || (demo ? crypto.randomBytes(32).toString('hex') : '');
  const secure = baseUrl.startsWith('https://');

  function sign(v) { return crypto.createHmac('sha256', secret).update(v).digest('base64url'); }

  function cookie(name, value, maxAge) {
    return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }

  function issue(res, user) {
    const body = b64u(JSON.stringify({ id: user.id, name: user.name, avatar: user.avatar || null, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_S }));
    res.setHeader('Set-Cookie', cookie(COOKIE, `${body}.${sign(body)}`, SESSION_TTL_S));
  }

  function current(req) {
    if (!secret) return null;
    const raw = parseCookies(req)[COOKIE];
    if (!raw || !raw.includes('.')) return null;
    const [body, sig] = raw.split('.');
    const want = sign(body);
    if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
    try {
      const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return s.exp > Date.now() / 1000 ? s : null;
    } catch { return null; }
  }

  function logout(res) { res.setHeader('Set-Cookie', cookie(COOKIE, '', 0)); }

  function loginRedirect(res) {
    const state = crypto.randomBytes(16).toString('hex');
    const q = new URLSearchParams({
      client_id: clientId, response_type: 'code', scope: 'identify guilds',
      redirect_uri: `${baseUrl}/auth/callback`, state, prompt: 'none',
    });
    res.setHeader('Set-Cookie', cookie(STATE_COOKIE, state, 600));
    res.writeHead(302, { Location: `https://discord.com/oauth2/authorize?${q}` });
    res.end();
  }

  /** Returns { ok, user } or { ok:false, reason: 'state'|'exchange'|'not_member' }. */
  async function callback(req, url, fetchImpl = fetch) {
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    if (!code || !state || state !== parseCookies(req)[STATE_COOKIE]) return { ok: false, reason: 'state' };
    const tok = await fetchImpl(`${API}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code',
        code, redirect_uri: `${baseUrl}/auth/callback`,
      }),
    });
    if (!tok.ok) return { ok: false, reason: 'exchange' };
    const { access_token: at } = await tok.json();
    const h = { Authorization: `Bearer ${at}` };
    const [meR, gR] = await Promise.all([fetchImpl(`${API}/users/@me`, { headers: h }), fetchImpl(`${API}/users/@me/guilds`, { headers: h })]);
    if (!meR.ok || !gR.ok) return { ok: false, reason: 'exchange' };
    const me = await meR.json();
    const guilds = await gR.json();
    if (!Array.isArray(guilds) || !guilds.some((g) => String(g.id) === guildId)) return { ok: false, reason: 'not_member' };
    return { ok: true, user: { id: String(me.id), name: me.global_name || me.username, avatar: me.avatar ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=128` : null } };
  }

  return { oauthReady, demo, configured: Boolean(secret) && (oauthReady || demo), issue, current, logout, loginRedirect, callback, guildId };
}

module.exports = { createAuth, parseCookies };
