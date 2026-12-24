'use strict';

/** HTML templates (no framework). Dynamic text is escaped or rendered as Discord Markdown. */

const { discordText } = require('./discord-markdown');

// Cache-busting token for CSS/JS (iOS Safari keeps old stylesheets otherwise).
const ASSET_V = (() => {
  try {
    const h = require('crypto').createHash('sha1');
    for (const f of ['style.css', 'casino.js', 'duels.js', 'casse.js', 'site.js']) h.update(require('fs').readFileSync(require('path').join(__dirname, 'public', f)));
    return h.digest('hex').slice(0, 10);
  } catch { return String(Date.now()); }
})();

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fr(n) { return n == null ? '—' : Number(n).toLocaleString('fr-FR'); }
function initial(name) { return esc(Array.from(String(name || '?').replace(/^Exemple_/, ''))[0]?.toUpperCase() || '?'); }

function formatFicheDate(value) {
  try { return require('../src/fiches').formatParisDate(value); } catch { return ''; }
}

/** Link known member names inside an already-plain string. Names are escaped. */
function linkMemberNames(text, people, { skipId } = {}) {
  const raw = String(text ?? '');
  const list = (people || []).filter((m) => m && m.id && m.name && m.id !== skipId)
    .sort((a, b) => b.name.length - a.name.length);
  if (!raw || !list.length) return esc(raw);
  const parts = [{ t: raw, id: null }];
  for (const m of list) {
    if (m.name.length < 2) continue;
    const next = [];
    for (const part of parts) {
      if (part.id) { next.push(part); continue; }
      const chunks = part.t.split(m.name);
      chunks.forEach((chunk, i) => {
        if (chunk) next.push({ t: chunk, id: null });
        if (i < chunks.length - 1) next.push({ t: m.name, id: m.id });
      });
    }
    parts.length = 0;
    parts.push(...next);
  }
  return parts.map((p) => (p.id ? `<a href="/membres/${esc(p.id)}">${esc(p.t)}</a>` : esc(p.t))).join('');
}

const NAV = [
  ['/', 'QG', 'home'], ['/casino', 'Casino', 'spade'], ['/classement', 'Classement', 'rank'], ['/membres', 'Membres', 'people'],
  ['/hall-of-fame', 'Hall of Fame', 'crown'], ['/guide', 'Mode d\'emploi', 'guide'],
];

const ADMIN_NAV = ['/admin/logs', 'Logs', 'log'];

const GLYPHS = {
  home: '⌂', spade: '♠', rank: '▥', people: '◎', crown: '♛', guide: '☷', arrow: '↗', next: '→',
  log: '≣', left: '←', down: '↓', logout: '⇥', activity: 'ϟ', messages: '≋', spark: '✦', search: '⌕', pin: '📌', expand: '⤢', play: '▶',
};
const DEMO_NOTICE = '<div class="demo">Mode démo <span>·</span> Données fictives</div>';

function icon(name) { return `<span class="icon" aria-hidden="true">${GLYPHS[name]}</span>`; }

function head(title) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#140e18">
<title>${esc(title)} · cûm slayer</title>
<link rel="icon" href="/static/avatar.jpg"><link rel="stylesheet" href="/static/style.css?v=${ASSET_V}"><script src="/static/casino.js?v=${ASSET_V}" defer></script><script src="/static/duels.js?v=${ASSET_V}" defer></script><script src="/static/casse.js?v=${ASSET_V}" defer></script><script src="/static/site.js?v=${ASSET_V}" defer></script></head>`;
}

function brand() {
  return '<a href="/" class="brand"><img src="/static/avatar.jpg" alt="" width="42" height="42"><span><strong>cûm slayer</strong><small>Le Royaume</small></span></a>';
}

function masthead(name, description, glyph) {
  return `<div class="masthead">
  <div><h1>${esc(name)}</h1><p class="lead">${esc(description)}</p></div>
  ${glyph ? `<div class="masthead-mark">${icon(glyph)}</div>` : ''}
</div>`;
}

function arrowLink(href, label) { return `<a class="more" href="${href}">${label} ${icon('arrow')}</a>`; }

function layout({ title, active = '', user = null, demo = false, body }) {
  const nav0 = user && user.casino ? NAV : NAV.filter(([href]) => href !== '/casino');
  const items = user && user.admin ? nav0.concat([ADMIN_NAV]) : nav0;
  const nav = items.map(([href, label, glyph]) => `<a href="${href}"${active === href ? ' aria-current="page"' : ''}>${icon(glyph)}<span>${label}</span></a>`).join('');
  const section = items.find(([href]) => href === active)?.[1] || title;
  return `${head(title)}
<body class="app">
<a class="skip" href="#contenu">Aller au contenu</a>
<div class="page-progress" aria-hidden="true" hidden></div>
<header class="top">
  ${brand()}
  <nav aria-label="Navigation">${nav}</nav>
  ${user ? `<div class="me"><a href="/moi" class="mini" aria-label="Ma fiche · ${esc(user.name)}">${user.avatar ? `<img src="${esc(user.avatar)}" alt="">` : `<b class="ini">${initial(user.name)}</b>`}<span><strong>${esc(user.name)}</strong><small>Ma fiche</small></span></a>
  <form method="post" action="/logout"><button class="ghost" title="Se déconnecter" aria-label="Se déconnecter">${icon('logout')}</button></form></div>` : ''}
</header>
<div class="stage">
  <div class="topline"><span>Le Royaume <span aria-hidden="true">/</span> <b>${esc(section)}</b></span>${demo ? DEMO_NOTICE : ''}</div>
  <main id="contenu" tabindex="-1">${body}</main>
  <footer><span>cûm slayer <span aria-hidden="true">·</span> Le Royaume</span>${arrowLink('/guide', 'Mode d’emploi')}</footer>
</div>
</body></html>`;
}

function login({ auth, demoMembers = [], destination = '/', error = null }) {
  const errors = {
    state: 'La connexion a foiré (lien expiré ou bidouillé). Recommence.',
    exchange: 'Discord a pas voulu me causer. Réessaie dans 2 min.',
    not_member: 'T\'es pas du Royaume, toi. Rejoins le serveur d\'abord, après on parle.',
    membership: 'Ta session a expiré ou tu ne fais plus partie du Royaume. Reconnecte-toi avec Discord.',
  };
  let action;
  if (auth.oauthReady && auth.configured) {
    action = `<a class="btn discord" href="/auth/login${destination === '/' ? '' : `?retour=${encodeURIComponent(destination)}`}">Se connecter avec Discord ${icon('arrow')}</a>`;
  } else if (auth.demo) {
    action = `<form method="post" action="/auth/demo" class="demo-pick">
  <input type="hidden" name="retour" value="${esc(destination)}">
  <label for="demo-member">Profil fictif</label>
  <select id="demo-member" name="id" required>${demoMembers.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select>
  <button class="btn">Entrer dans la démo ${icon('next')}</button>
</form>`;
  } else {
    action = '<p class="warn">La connexion Discord est indisponible pour le moment.</p>';
  }
  return `${head('Connexion')}
<body class="login-page">
<header class="login-top">${brand()}${auth.demo ? DEMO_NOTICE : ''}</header>
<main class="gate">
  <div class="gate-art" aria-hidden="true"><img src="/static/royaume-hero.webp" alt="" width="1440" height="960" fetchpriority="high"></div>
  <div class="gate-content">
    <p class="eyebrow">${icon('spark')} Accès réservé aux membres</p>
    <h1>Halte‑là,<br><em>inconnu.</em></h1>
    <p class="lead">Ici c’est chez moi. Connecte-toi avec Discord et je vérifie que tu fais partie du Royaume.</p>
    ${error ? `<p class="warn" role="alert">${esc(errors[error] || 'Erreur bizarre. Réessaie.')}</p>` : ''}
    ${action}
    <details class="privacy"><summary>Données de connexion</summary><p>Je consulte la liste de tes serveurs pour vérifier ton appartenance au Royaume. Ton identifiant, ton pseudo et ton avatar restent dans le cookie de session pendant 7 jours. Je touche pas à tes DM et je poste rien à ta place, à part les parties à plusieurs que tu lances (défis, crash, casse) et tes gros gains au casino.</p></details>
  </div>
</main></body></html>`;
}

function statusCard(st) {
  return `<div class="card stat status ${st.online ? 'up' : 'down'}">
  <span class="tile-icon">${icon('activity')}</span>
  <div><span class="small">Statut du bot</span><strong class="status-value"><i></i>${st.online ? 'En ligne' : 'Hors ligne'}</strong></div>
  <span class="ver" title="${esc(st.versionFull || st.version)}">${esc(st.version)}</span>
</div>`;
}

function home({ user, status, ov, clash, pin, lb, demo, mentionFor }) {
  const featured = clash || pin;
  const podium = lb.rows.filter((r) => !r.bot).slice(0, 3);
  const body = `
<section class="hero">
  <div class="hero-art" aria-hidden="true"><img src="/static/royaume-hero.webp" alt="" width="1440" height="960" fetchpriority="high"></div>
  <div class="hero-content">
    <p class="eyebrow">${icon('spark')} Salut ${esc(user.name)}</p>
    <h1>Le QG du<br><em>Royaume.</em></h1>
    <p class="lead">Les stats, les fiches et la liste de ceux qui se sont fait éclater.</p>
    <div class="hero-actions"><a class="btn" href="/classement">Voir le classement ${icon('next')}</a><a class="btn subtle" href="/hall-of-fame">Hall of Fame ${icon('arrow')}</a></div>
  </div>
</section>
<div class="grid3 stats-grid">
  ${statusCard(status)}
  <div class="card stat"><span class="tile-icon gold">${icon('messages')}</span><div><span class="small">Messages lus depuis le début</span><b class="num">${fr(ov.messagesRead)}</b></div></div>
  <div class="card stat"><span class="tile-icon pink">${icon('people')}</span><div><span class="small">Membres suivis</span><b class="num">${fr(ov.members)}</b></div><span class="ver">${fr(ov.notes)} notes</span></div>
</div>
<div class="grid2 features">
  <div class="card">
    <div class="section-head"><h2>Podium de la semaine</h2>${arrowLink('/classement', 'Classement')}</div>
    <ol class="podium">${podium.map((r, i) => {
      const line = `<span class="place">${i + 1}</span><strong>${esc(r.name || r.id)}</strong><b>${fr(r.count)} <small>msg</small></b>`;
      return r.hasProfile === false ? `<li><div class="podium-row">${line}</div></li>` : `<li><a href="/membres/${esc(r.id)}">${line}</a></li>`;
    }).join('') || '<li class="small">Personne. Bande de fantômes.</li>'}</ol>
  </div>
  <div class="card clash feature-clash">
    <div class="section-head"><h2>${pin ? 'Blague épinglée à la une' : 'Meilleur clash du moment'}</h2>${arrowLink('/hall-of-fame', 'Hall of Fame')}</div>
    ${featured ? `
    ${clash?.bait ? `<div class="bait"><div class="message-markdown">${discordText(clash.bait, mentionFor)}</div><span class="small">— ${esc(clash.victimName)}</span></div>` : ''}
    <blockquote class="reply message-markdown">${discordText(featured.reply, mentionFor)}</blockquote>
    <div class="clash-foot">
      <span class="small">${clash ? esc(clash.reasons.join(' · ')) : `${esc(pin.authorName || 'Auteur inconnu')}${pin.channelName ? ` · ${hofChannel(pin)}` : ''}`}</span>
      ${clash ? `<span class="votes">${icon('activity')} ${fr(clash.score)} pts</span>` : ''}
      <a class="more" href="/hall-of-fame/${esc(featured.id)}">Lire la conversation ${icon('next')}</a>
    </div>
    ` : `<div class="clash-empty">
      <span class="tile-icon gold">${icon('crown')}</span>
      <div><strong>Aucun clash en vedette</strong><p class="small">Les réactions et les réponses font monter les clashs au classement.</p></div>
    </div>`}
  </div>
</div>`;
  return layout({ title: 'QG', active: '/', user, demo, body });
}

const TRIG = {
  mention: 'Mention du bot (@)', name: 'Nom ou surnom du bot', reply: 'Réponse directe au bot',
  dm: 'Message privé reçu', slash_fiche: 'Commande /fiche', daily_roast: 'Roast du jour',
  follow: 'Suite d’une conversation', keyword: 'Mot-clé',
};

function activityChart({ title, description, peakLabel, values, labels, shortLabels, hourly = false }) {
  const heading = `<h3>${title}</h3><p class="small">${description}</p>`;
  const peak = Math.max(0, ...values);
  if (!peak) return `<div class="card activity-chart">${heading}<p class="activity-empty">Aucun message enregistré.</p></div>`;

  const goal = Math.max(1, peak / 4);
  const magnitude = 10 ** Math.floor(Math.log10(goal));
  const step = [1, 2, 5, 10].find((multiple) => multiple * magnitude >= goal) * magnitude;
  const levels = Math.ceil(peak / step);
  const max = levels * step;
  const ticks = Array.from({ length: levels + 1 }, (_, i) => max - i * step);
  const peakIndex = values.indexOf(peak);
  return `<div class="card activity-chart">
  ${heading}
  <div class="activity-peak"><span>${peakLabel}</span><strong>${esc(labels[peakIndex])}</strong><b>${fr(peak)} ${peak === 1 ? 'message' : 'messages'}</b></div>
  <div class="chart-plot" aria-hidden="true">
    <div class="chart-scale">${ticks.map((tick) => `<span>${fr(tick)}</span>`).join('')}</div>
    <div class="chart-graph">
      <div class="chart-grid">${ticks.map(() => '<span></span>').join('')}</div>
      <div class="bars${hourly ? ' hours' : ''}">
        ${values.map((v, i) => `<div class="b${v === peak ? ' peak' : ''}" title="${esc(labels[i])} · ${fr(v)} ${v === 1 ? 'message' : 'messages'}"><i style="height:${(v / max) * 100}%"></i><span>${esc(shortLabels[i])}</span></div>`).join('')}
      </div>
    </div>
  </div>
  <details class="chart-values"><summary>Voir les valeurs par ${hourly ? 'heure' : 'jour'}</summary>
    <dl>${values.map((value, i) => `<div${value === peak ? ' class="peak-value"' : ''}><dt>${esc(labels[i])}</dt><dd><b>${fr(value)}</b> ${value === 1 ? 'message' : 'messages'}</dd></div>`).join('')}</dl>
  </details>
</div>`;
}

function activityList(rows, [singular, plural], empty) {
  if (!rows.length) return `<p class="activity-empty">${empty}</p>`;
  return `<dl class="activity-list">${rows.map(([label, count]) => `<div><dt>${label}</dt><dd><b>${fr(count)}</b> ${count === 1 ? singular : plural}</dd></div>`).join('')}</dl>`;
}

function rankingActivity(ov) {
  const hours = ov.hours.map((_, h) => `${h} h`);
  const dayLabels = ov.dowNames.map((day) => day[0].toUpperCase() + day.slice(1));
  const total = ov.hours.reduce((sum, count) => sum + count, 0);
  const triggerTotal = ov.triggers.reduce((sum, { count }) => sum + count, 0);
  const triggerCounts = new Map();
  for (const { type, count } of ov.triggers) {
    const label = Object.hasOwn(TRIG, type) ? TRIG[type] : 'Autre motif';
    triggerCounts.set(label, (triggerCounts.get(label) || 0) + count);
  }
  const triggers = [...triggerCounts].sort((a, b) => b[1] - a[1]);
  return `<section class="ranking-activity" aria-labelledby="activity-title">
  <header class="activity-header" id="activite" tabindex="-1">
    <div>
      <h2 id="activity-title">Activité du Royaume</h2>
      <p class="small">Les graphiques, salons et réponses résument les messages encore en mémoire du bot, toutes dates confondues.</p>
    </div>
    ${total ? `<div class="activity-total"><strong>${fr(total)}</strong><span>${total === 1 ? 'message pris en compte' : 'messages pris en compte'}</span></div>` : ''}
  </header>
  <div class="grid2 activity-charts">
    ${activityChart({ title: 'Messages par heure', description: 'Créneaux d’une heure, à l’heure de Paris.',
      peakLabel: 'Pic d’activité', values: ov.hours, labels: hours.map((h, i) => `${h} – ${hours[(i + 1) % hours.length]}`), shortLabels: hours, hourly: true })}
    ${activityChart({ title: 'Messages par jour de semaine', description: 'Le total regroupe tous les lundis, tous les mardis, etc.',
      peakLabel: 'Pic d’activité', values: ov.dows, labels: dayLabels, shortLabels: ov.dowNames.map((day) => day.slice(0, 3) + '.') })}
  </div>
  <div class="grid3 activity-breakdown">
    <div class="card activity-card">
      <h3>Salons les plus actifs</h3>
      <p class="small">Messages conservés dans les salons que tu peux lire.</p>
      ${activityList(ov.topChannels.map(({ name, count }) => [`#${esc(name)}`, count]), ['message', 'messages'], 'Aucun salon à afficher.')}
    </div>
    <div class="card activity-card">
      <h3>Réponses au bot</h3>
      <p class="small">Auteurs des réponses directes repérées en mémoire.</p>
      ${activityList(ov.repliesToBot.map(({ id, name, count }) => [`<a href="/membres/${esc(id)}">${esc(name)}</a>`, count]), ['réponse', 'réponses'], 'Aucune réponse directe repérée en mémoire.')}
    </div>
    <div class="card activity-card">
      <h3>Déclenchements du bot</h3>
      ${triggerTotal ? `<p class="small">${triggerTotal === 1 ? 'Motif du seul déclenchement enregistré.' : `Motifs des ${fr(triggerTotal)} derniers déclenchements enregistrés.`}</p>` : ''}
      ${activityList(triggers, ['fois', 'fois'], 'Aucun déclenchement enregistré.')}
    </div>
  </div>
</section>`;
}

function ranking({ user, lb, ov, period, demo }) {
  const tabs = [['7j', '7 jours'], ['30j', '30 jours'], ['tout', 'Depuis toujours']]
    .map(([k, l]) => {
      const active = period === k;
      return `<a href="/classement?periode=${k}" class="tab${active ? ' on' : ''}"${active ? ' aria-current="page"' : ''}>${active ? '<span class="period-indicator" aria-hidden="true"></span>' : ''}${l}</a>`;
    }).join('');
  const max = Math.max(1, ...lb.rows.map((r) => r.count));
  const rows = lb.rows.map((r, i) => `<tr data-member-id="${esc(r.id)}" class="${String(r.id) === String(user.id) ? 'you' : ''}">
    <td class="rk"><span class="place">${i + 1}</span></td>
    <td>${r.hasProfile === false ? esc(r.name || r.id) : `<a href="/membres/${esc(r.id)}">${esc(r.name || r.id)}</a>`}${r.bot ? ' <span class="tag">Bot</span>' : ''}${String(r.id) === String(user.id) ? ' <span class="tag you">toi</span>' : ''}</td>
    <td class="barcell"><div><i style="width:${Math.max(2, Math.round((r.count / max) * 100))}%"></i></div><b>${fr(r.count)}</b></td>
    <td class="small opt">${esc(r.top_channel || '')}</td></tr>`).join('');
  const source = lb.source === 'discord'
    ? `Historique Discord des salons que tu peux lire · Relevé du ${new Date(lb.updatedAt).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'medium', timeStyle: 'short' })} (Paris)`
    : `${lb.pendingHistory ? 'Historique Discord en cours de synchronisation. ' : ''}Classement basé sur les messages en mémoire (400 derniers par membre au maximum).`;
  const body = `
${masthead('Classement des pipelettes', 'Qui parle le plus ? Qui devrait toucher de l’herbe ? Les chiffres parlent, moi je juge.', 'rank')}
<div class="card ranking-card">
  <div class="section-head"><h2>Messages par membre</h2><nav class="tabs ranking-periods" aria-label="Période du classement">${tabs}</nav></div>
  <p class="small ranking-source">${esc(source)}</p>
  <a class="more" href="#activite">Voir l’activité du Royaume ${icon('next')}</a>
  <div class="scroll-x"><table class="lb" aria-label="Messages par membre"><thead><tr><th scope="col" class="rk">Rang</th><th scope="col">Membre</th><th scope="col" class="lb-count">Messages</th><th scope="col" class="opt">Salon préféré</th></tr></thead><tbody>${rows || '<tr><td colspan="4">Silence radio. Vous êtes morts ?</td></tr>'}</tbody></table></div>
</div>
${rankingActivity(ov)}
<p class="small">Les membres qui ont demandé à ne plus être suivis sont exclus du classement.</p>`;
  return layout({ title: 'Classement', active: '/classement', user, demo, body });
}

function avatar(m) { return m.avatar ? `<img class="av" src="${esc(m.avatar)}" alt="" width="68" height="68" loading="lazy">` : `<span class="av" aria-hidden="true">${initial(m.name)}</span>`; }

const SORTS = [['activite', 'Dernière activité'], ['messages', 'Messages'], ['clashs', 'Clashs reçus'], ['nom', 'Nom']];

function searchKey(value) { return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(); }

function directoryUrl(params) { return params.size ? `/membres?${esc(params)}` : '/membres'; }

function memberList({ user, members, demo, bots = false, q = '', sort = 'activite' }) {
  const needle = searchKey(q.trim());
  const sortKey = SORTS.some(([key]) => key === sort) ? sort : 'activite';
  const filters = new URLSearchParams();
  if (bots) filters.set('type', 'bots');
  if (needle) filters.set('q', q.trim());
  if (sortKey !== 'activite') filters.set('tri', sortKey);
  const clear = new URLSearchParams(filters);
  clear.delete('q');
  const clearUrl = directoryUrl(clear);
  const subject = bots ? 'bot' : 'membre';
  const cmp = {
    activite: (a, b) => b.lastAt - a.lastAt,
    messages: (a, b) => b.count - a.count,
    clashs: (a, b) => b.clashes - a.clashes || b.count - a.count,
    nom: (a, b) => a.name.localeCompare(b.name, 'fr'),
  }[sortKey];
  const list = members.filter((m) => !needle || searchKey(m.name).includes(needle)).sort(cmp);
  const body = `
${bots ? masthead('Les bots', 'Les fiches et les mémoires des bots du Royaume.', 'people') : masthead('Les membres', 'Les tronches que je surveille, leurs stats et tout ce que je sais sur elles.', 'people')}
<nav class="tabs member-tabs" aria-label="Type de profil">
  <a href="/membres" class="tab${bots ? '' : ' on'}"${bots ? '' : ' aria-current="page"'}>Membres</a>
  <a href="/membres?type=bots" class="tab${bots ? ' on' : ''}"${bots ? ' aria-current="page"' : ''}>Bots</a>
</nav>
<form class="filters" method="get" action="/membres" role="search">
  ${bots ? '<input type="hidden" name="type" value="bots">' : ''}
  <label class="search-field">${icon('search')}<input type="search" name="q" value="${esc(q)}" maxlength="60" placeholder="Chercher un ${subject}…" aria-label="Chercher un ${subject}"></label>
  <select name="tri" aria-label="Trier par">${SORTS.map(([k, l]) => `<option value="${k}"${sortKey === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
  <button class="btn small-btn">Rechercher</button>
</form>
<div class="results"><span>${fr(list.length)} ${subject}${list.length === 1 ? '' : 's'}${needle ? ` pour « ${esc(q.trim())} »` : ''}</span>${needle ? arrowLink(clearUrl, 'Effacer la recherche') : ''}</div>
<div class="cards">${list.map((m) => `<a class="card member ${m.id === String(user.id) ? 'you' : ''}" href="/membres/${esc(m.id)}${filters.size ? `?${esc(filters)}` : ''}">
  <div class="member-head">${avatar(m)}${icon('arrow')}</div>
  <strong class="member-name">${esc(m.name)}</strong>${m.bot ? '<span class="tag">Bot</span>' : ''}${m.hasFiche ? '<span class="tag fiche-badge">Fiche</span>' : ''}${m.id === String(user.id) ? '<span class="tag you">toi</span>' : ''}
  <ul class="mstats">
    <li><b>${m.rank ? `#${m.rank}` : '—'}</b><span>rang</span></li>
    <li><b>${fr(m.count)}</b><span>messages</span></li>
    <li><b>${fr(m.clashes)}</b><span>clashs</span></li>
  </ul>
  <span class="small">vu ${esc(m.last || '—')}</span>
</a>`).join('') || `<div class="card empty"><h2>${needle ? 'Personne par ici' : `Aucun ${subject} suivi`}</h2><p>${needle ? 'Essaie un autre pseudo ou efface la recherche.' : bots ? 'Aucune note ni activité de bot enregistrée.' : 'Les fiches apparaissent quand j’ai des messages à mon nom. Enfin, au vôtre.'}</p>${needle ? arrowLink(clearUrl, bots ? 'Voir tous les bots' : 'Voir tous les membres') : ''}</div>`}</div>`;
  return layout({ title: 'Membres', active: '/membres', user, demo, body });
}

function memberPage({ user, p, mem, fiche = null, demo, own = false, filters = new URLSearchParams(), mentionFor, people = [] }) {
  const who = esc(p.name);
  const privateBlock = mem
    ? `<div class="card private">
  <h2>${own ? 'Ce que je sais sur toi' : `Ce que je sais sur ${who}`}</h2>
  <p class="small">Les notes sont partagées avec les membres du Royaume connectés. Les messages affichés viennent des salons que tu peux lire.</p>
  <h3>${own ? 'Mes notes sur toi' : 'Mes notes'}</h3>
  <ul class="notes">${mem.notes.map((n) => `<li class="message-markdown">${discordText(n.text, mentionFor)}</li>`).join('') || `<li class="small">Rien. ${own ? 'T\'es tellement fade' : 'Tellement fade'} que j'ai rien noté.</li>`}</ul>
  <div class="section-head log-head"><h3>${own ? 'Tes derniers messages' : 'Ses derniers messages'}</h3><span class="tag">${fr(mem.history.total)} visibles</span></div>
  <ul class="log" tabindex="0" aria-label="Historique des messages visibles">${mem.history.items.slice().reverse().map((e) => `<li><span class="small">${esc(e.t)} · ${esc(e.ch)}</span><div class="message-markdown">${p.bot && !e.c ? '<span class="small">Texte non conservé</span>' : discordText(e.c, mentionFor)}</div></li>`).join('') || '<li class="small">Aucun message gardé.</li>'}</ul>
</div>`
    : '';

  const tile = (label, value) => `<div class="stat-tile"><span class="small">${label}</span><b>${value}</b></div>`;
  const roleStyle = p.roleColor ? ` style="--role:${esc('#' + (Number(p.roleColor) >>> 0).toString(16).padStart(6, '0'))}"` : '';
  const hero = `<div class="card profile-hero">
  <div class="profile-head">${avatar(p)}
    <div class="profile-titles">
      <h1>${esc(p.name)}</h1>
      <p class="profile-badges">
        ${p.bot ? '<span class="tag">Bot</span>' : '<span class="tag">Membre</span>'}
        ${p.role ? `<span class="tag role-badge"${roleStyle}>${esc(p.role)}</span>` : ''}
        ${fiche ? '<span class="tag fiche-badge">Fiche</span>' : ''}
        ${own ? '<span class="tag you">c\'est toi</span>' : ''}
      </p>
    </div>
  </div>
  <div class="stat-tiles" aria-label="Statistiques">
    ${tile('Rang', p.rank ? `#${p.rank} sur ${p.of}` : '—')}
    ${tile('Messages gardés', fr(p.count))}
    ${tile('Premier vu', esc(p.first || '—'))}
    ${tile('Dernier vu', esc(p.last || '—'))}
    ${tile('Salons favoris', esc((p.topChannels || []).join(', ') || '—'))}
    ${tile('M\'a répondu', `${fr(p.repliesToBot)} fois`)}
    ${tile('Clashs visibles', p.clashesInHall ? `${p.clashesInHall} qualifiés 💀` : 'aucun')}
  </div>
  ${p.bestClash ? `<div class="mini-clash"><span class="small">Sa pire humiliation (${fr(p.bestClash.score)} pts)</span><blockquote class="reply message-markdown">${discordText(p.bestClash.reply, mentionFor)}</blockquote></div>` : ''}
</div>`;

  const linkItems = (items) => (items || []).map((x) => `<li>${linkMemberNames(x, people, { skipId: p.id })}</li>`).join('');
  const section = (id, title, inner) => inner ? `<section class="card fiche-section" id="${id}" aria-labelledby="${id}-title"><h2 id="${id}-title">${title}</h2>${inner}</section>` : '';
  const ficheNav = [];
  const pushNav = (id, label, show) => { if (show) ficheNav.push(`<a href="#${id}">${label}</a>`); };
  if (fiche) {
    pushNav('fiche-perso', 'Personnalité', fiche.perso);
    pushNav('fiche-interets', 'Intérêts', fiche.interets && fiche.interets.length);
    pushNav('fiche-jokes', 'Running jokes', fiche.blagues && fiche.blagues.length);
    pushNav('fiche-relations', 'Relations', fiche.relations && fiche.relations.length);
    pushNav('fiche-bot', 'cûm slayer', fiche.bot);
    pushNav('fiche-anecdotes', 'Anecdotes', fiche.anecdotes && fiche.anecdotes.length);
    pushNav('fiche-roast', 'Angle de roast', fiche.roast);
  }
  const updated = fiche && fiche.updatedAt ? formatFicheDate(fiche.updatedAt) : '';
  const ficheBlock = fiche
    ? `<div class="fiche fiche-board">
  <div class="fiche-board-head">
    <div><h2 class="fiche-kicker">${own ? 'Ma fiche sur toi' : `Fiche de ${who}`}</h2>
    <p class="small">${fiche.peu ? 'Peu de données : fiche courte. ' : ''}Tirée des messages publics du Royaume${updated ? ` · mise à jour le ${esc(updated)}` : ''}.</p></div>
    ${ficheNav.length > 1 ? `<nav class="fiche-nav" aria-label="Sections de la fiche">${ficheNav.join('')}</nav>` : ''}
  </div>
  ${section('fiche-perso', 'Personnalité', fiche.perso ? `<p>${esc(fiche.perso)}</p>` : '')}
  ${section('fiche-interets', 'Intérêts', fiche.interets.length ? `<ul class="fiche-chips">${fiche.interets.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '')}
  ${section('fiche-jokes', 'Running jokes et surnoms', fiche.blagues.length ? `<ul class="fiche-chips jokes">${linkItems(fiche.blagues)}</ul>` : '')}
  ${section('fiche-relations', 'Relations', fiche.relations.length ? `<ul class="notes fiche-relations">${linkItems(fiche.relations)}</ul>` : '')}
  ${section('fiche-bot', 'Rapport avec cûm slayer', fiche.bot ? `<p>${esc(fiche.bot)}</p>` : '')}
  ${section('fiche-anecdotes', 'Anecdotes', fiche.anecdotes.length ? `<ol class="fiche-timeline">${fiche.anecdotes.map((a) => `<li>${a.date ? `<time>${esc(a.date)}</time>` : ''}<p>${esc(a.texte)}</p></li>`).join('')}</ol>` : '')}
  ${section('fiche-roast', 'Angle de roast', fiche.roast ? `<blockquote class="fiche-roast-quote">${esc(fiche.roast)}</blockquote>` : '')}
</div>`
    : '';

  const body = `
<a class="more backlink" href="${directoryUrl(filters)}">${icon('left')} ${filters.has('q') || filters.has('tri') ? 'Retour aux résultats' : p.bot ? 'Tous les bots' : 'Tous les membres'}</a>
<div class="profile">
  ${hero}
  ${ficheBlock || privateBlock ? `<div class="profile-main">${ficheBlock}${privateBlock}</div>` : ''}
</div>`;
  return layout({ title: p.name, active: '/membres', user, demo, body });
}

const HOF_DATE = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'medium' });
const HOF_TIME = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', timeStyle: 'short' });

function hofTime(at, relativeDay = null) {
  if (!at) return '';
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '';
  const day = HOF_DATE.format(date);
  const time = relativeDay ? HOF_TIME.format(date) : '';
  const full = time ? `${day}, ${time}` : day;
  return `<time datetime="${date.toISOString()}"${day === relativeDay ? ` aria-label="${esc(full)}" title="${esc(full)}"` : ''}>${esc(day === relativeDay ? time : full)}</time>`;
}

function hofChannel(entry) {
  return entry.channelName ? `<span class="hof-channel">#${esc(entry.channelName)}</span>` : '';
}

function hofQuote(entry, mentionFor) {
  const id = esc(entry.id);
  return `<div class="hof-quote">
  <blockquote class="message-markdown">${discordText(entry.reply, mentionFor)}</blockquote>
  <a class="hof-open" href="/hall-of-fame/${id}" aria-labelledby="hof-action-${id} hof-title-${id}">
    <span id="hof-action-${id}">Lire la conversation</span> <span class="hof-open-arrow">${icon('next')}</span>
  </a>
</div>`;
}

function pinnedCard(entry, mentionFor) {
  const name = entry.authorName || 'Auteur inconnu';
  return `<article class="hof-card hof-pin" id="clash-${esc(entry.id)}" tabindex="-1">
  <header class="hof-card-head"><span class="hof-avatar" aria-hidden="true">${initial(name)}</span>
    <div><h3 id="hof-title-${esc(entry.id)}">${esc(name)}</h3><div class="hof-meta">${hofChannel(entry)}${hofTime(entry.at)}</div></div>
  </header>
  ${hofQuote(entry, mentionFor)}
</article>`;
}

function scoredCard(entry, index, mentionFor) {
  return `<article class="hof-card hof-scored" id="clash-${esc(entry.id)}" tabindex="-1">
  <header class="hof-card-head"><span class="hof-avatar" aria-hidden="true">#${fr(index + 1)}</span>
    <div><h3 id="hof-title-${esc(entry.id)}">${index === 0 ? 'Meilleur clash' : `Clash n°${fr(index + 1)}`}</h3><div class="hof-meta">${hofChannel(entry)}${hofTime(entry.at)}</div></div>
    <span class="votes">${fr(entry.score)} pts</span>
  </header>
  ${entry.bait ? `<div class="hof-bait"><span class="small">${entry.victimAvatar ? `<img src="${esc(entry.victimAvatar)}" alt="" width="22" height="22">` : ''}En réponse à ${entry.victimId ? `<a href="/membres/${esc(entry.victimId)}">${esc(entry.victimName)}</a>` : esc(entry.victimName || 'un message')}</span><div class="message-markdown">${discordText(entry.bait, mentionFor)}</div></div>` : ''}
  ${hofQuote(entry, mentionFor)}
  <dl class="hof-metrics">
    <div><dt>Personnes</dt><dd>${fr(entry.people)}</dd></div>
    <div><dt>Réactions</dt><dd>${fr(entry.reactors)}${entry.laughReactors ? ` <small>dont ${fr(entry.laughReactors)} de rire</small>` : ''}</dd></div>
    <div><dt>Réponses amusées</dt><dd>${fr(entry.laughReplies)}</dd></div>
    ${entry.talkers ? `<div><dt>Citations et partages</dt><dd>${fr(entry.talkers)}</dd></div>` : ''}
    ${entry.topEmojis.length ? `<div><dt>Principaux émojis</dt><dd class="hof-emojis">${entry.topEmojis.map(({ emoji, count }) => `<span>${esc(emoji)} <small>×${fr(count)}</small></span>`).join('')}</dd></div>` : ''}
  </dl>
</article>`;
}

function hallOfFame({ user, hof, pinned = [], demo, rules, mentionFor }) {
  const body = `
<header class="hof-banner">
  <div><div class="hof-emblem" aria-hidden="true">${icon('crown')}</div>
    <h1>Hall of <em>Fame</em></h1>
    <p class="lead">Les blagues épinglées dans AGENTS et les meilleurs clashs du Royaume.</p>
  </div>
  <nav class="hof-jumps" aria-label="Sections du Hall of Fame">
    <a href="#epingles">${icon('pin')} <span>Blagues épinglées</span> <b>${fr(pinned.length)}</b>${icon('down')}</a>
    <a href="#clashs">${icon('activity')} <span>Clashs classés</span> <b>${fr(hof.length)}</b>${icon('down')}</a>
  </nav>
</header>
<section class="hof-section" id="epingles" tabindex="-1" aria-labelledby="hof-pinned-heading">
  <div class="hof-section-head"><h2 id="hof-pinned-heading">Blagues épinglées</h2></div>
  ${pinned.length ? `<div class="hof-grid hof-grid-pins">${pinned.map((entry) => pinnedCard(entry, mentionFor)).join('')}</div>` : '<p class="hof-empty">Aucune blague épinglée dans les salons auxquels tu as accès.</p>'}
</section>
<section class="hof-section" id="clashs" tabindex="-1" aria-labelledby="hof-scored-heading">
  <div class="hof-section-head">
    <div><h2 id="hof-scored-heading">Clashs classés</h2><p>Jusqu’aux 50 clashs les mieux notés de tes salons.</p></div>
    <details class="score-rules"><summary>Comment sont calculés les points ?</summary><p>Une réaction vaut 1 pt (2 si ça rigole), une réponse qui rigole 2 pts et une citation ou un partage 1 pt. Une personne compte une fois par type. Les bots et moi-même, on compte pas.</p><p>Il faut au moins <b>${rules.minPeople} personnes</b> et <b>${rules.minScore} pts</b>.</p></details>
  </div>
  ${hof.length ? `<div class="hof-grid">${hof.map((entry, index) => scoredCard(entry, index, mentionFor)).join('')}</div>` : '<p class="hof-empty">Aucun clash visible pour le moment.</p>'}
</section>`;
  return layout({ title: 'Hall of Fame', active: '/hall-of-fame', user, demo, body });
}

const CONTEXT_MEDIA_COPY = {
  photo: { title: 'Photo jointe', open: 'Agrandir la photo', masked: 'Photo masquée', reveal: 'Afficher la photo masquée' },
  gif: { title: 'GIF', open: 'Ouvrir le GIF', masked: 'GIF masqué', reveal: 'Afficher le GIF masqué' },
  video: { title: 'Vidéo', open: 'Lire la vidéo', masked: 'Vidéo masquée', reveal: 'Afficher la vidéo masquée' },
};

function contextMedia(media) {
  return `<div class="context-media-grid" role="group" aria-label="Médias du message">${media.map((item, index) => {
    const copy = CONTEXT_MEDIA_COPY[item.kind];
    const description = item.description || copy.title;
    const position = media.length > 1 ? ` ${index + 1} sur ${media.length}` : '';
    const label = (item.spoiler ? copy.reveal : copy.open) + position + (!item.spoiler && item.description ? ` · ${item.description}` : '');
    const sized = item.width && item.height;
    const duration = item.kind === 'video' && !item.spoiler
      ? `<span class="context-media-duration"${item.duration == null ? '' : ` data-seconds="${esc(item.duration)}"`} aria-hidden="true" hidden></span>`
      : '';
    const placeholder = item.spoiler ? `<strong>${copy.masked}</strong><span>Afficher</span>`
      : item.video ? `<span class="context-media-play">${icon('play')}</span><strong>${copy.title}</strong>`
        : 'Aperçu indisponible';
    return `<a class="context-media" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer"
      data-context-media data-media-title="${copy.title}" data-media-description="${esc(description)}"${item.video ? ' data-media-video' : ''}${item.video && item.kind === 'gif' ? ' data-media-loop' : ''}
      aria-label="${esc(label)}"${sized ? ` style="--media-ratio: ${item.width} / ${item.height}"` : ''}>
      ${item.preview ? `<img src="${esc(item.preview)}" alt="${esc(description)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"${sized ? ` width="${item.width}" height="${item.height}"` : ''}>
        ${item.kind === 'photo' ? '' : `<span class="context-media-badge" aria-hidden="true">${copy.title}</span>`}
        <span class="context-media-expand">${icon(item.video ? 'play' : 'expand')}</span>` : ''}
      <span class="context-media-label"${item.preview ? ' hidden' : ''}>${placeholder}</span>
      ${duration}
    </a>`;
  }).join('')}</div>`;
}

function contextMediaViewer() {
  return `<dialog class="context-media-viewer" aria-labelledby="context-media-title">
  <div class="context-media-panel">
    <header class="context-media-toolbar">
      <h2 id="context-media-title">Média du message</h2>
      <div>
        <a class="more" target="_blank" rel="noopener noreferrer">Ouvrir l’original ${icon('arrow')}</a>
        <form method="dialog"><button class="context-media-close" type="submit" aria-label="Fermer l’aperçu" autofocus>×</button></form>
      </div>
    </header>
    <div class="context-media-stage">
      <p class="context-media-status" role="status">Chargement…</p>
      <img alt="" referrerpolicy="no-referrer" hidden>
      <video controls playsinline preload="metadata" hidden></video>
    </div>
  </div>
</dialog>`;
}

function contextMessage(message, day, mentionFor, anchors) {
  const pinnedAnchor = anchors.get(message.pin?.targetId);
  const media = message.media || [];
  const body = message.pin
    ? `<p class="context-note context-pin">${icon('pin')} A épinglé ${pinnedAnchor ? `<a href="#${esc(pinnedAnchor)}">un message</a>` : 'un message'}.</p>`
    : `${message.content ? `<div class="context-text message-markdown">${discordText(message.content, mentionFor, message.mentionNames)}</div>` : ''}
    ${media.length ? contextMedia(media) : ''}
    ${message.hasOtherAttachments ? '<p class="context-note">Pièce jointe sur Discord</p>' : ''}
    ${!message.content && !media.length && !message.hasOtherAttachments ? '<p class="context-note">Texte indisponible</p>' : ''}`;
  return `<div class="context-message">
  <span class="hof-avatar" aria-hidden="true">${initial(message.authorName)}</span>
  <div>
    <div class="context-meta"><strong>${esc(message.authorName)}</strong>${hofTime(message.at, day)}</div>
    ${body}
  </div>
</div>`;
}

function contextGroup(id, title, messages, day, mentionFor, anchors) {
  return `<section class="context-group" id="${id}" tabindex="-1" aria-labelledby="${id}-heading">
  <h2 id="${id}-heading">${title} <span>${messages.length} message${messages.length === 1 ? '' : 's'}</span></h2>
  ${messages.length ? `<ol class="context-log" role="list">${messages.map((message) => {
    const anchor = anchors.get(message.id);
    return `<li${anchor ? ` id="${esc(anchor)}" tabindex="-1"` : ''}>${contextMessage(message, day, mentionFor, anchors)}</li>`;
  }).join('')}</ol>` : '<p class="context-empty">Aucun message à afficher.</p>'}
</section>`;
}

function hallContext({ user, demo, entry, context, guildId, mentionFor }) {
  const date = context?.center.at;
  const day = date ? HOF_DATE.format(date) : null;
  const source = entry.authorId ? 'Blague épinglée' : 'Clash classé';
  const anchors = new Map([[entry.id, 'message']]);
  const hasMedia = context && [context.center, ...context.before, ...context.after].some((message) => message.media?.length);
  if (context) {
    for (const message of [...context.before, ...context.after]) {
      if (message.id && !message.pin) anchors.set(message.id, `context-message-${message.id}`);
    }
  }
  const body = `
<div class="hall-context">
  <div class="context-actions">
    <a class="more" href="/hall-of-fame#clash-${esc(entry.id)}">${icon('left')} Retour au Hall of Fame</a>
    ${context && guildId ? `<a class="context-discord" href="https://discord.com/channels/${esc(guildId)}/${esc(entry.channelId)}/${esc(entry.id)}" target="_blank" rel="noopener noreferrer">Voir sur Discord ${icon('arrow')}</a>` : ''}
  </div>
  <header class="context-header">
    <div class="hof-meta">${hofChannel(entry)}${hofTime(date)}</div>
    <h1>Contexte du message</h1>
  </header>
  ${context ? `<nav class="context-jumps" aria-label="Parcourir la conversation">
    <a href="#avant">Avant <b>${fr(context.before.length)}</b></a>
    <a class="context-jump-main" href="#message">${icon(entry.authorId ? 'pin' : 'activity')} Message</a>
    <a href="#apres">Après <b>${fr(context.after.length)}</b></a>
  </nav>
  <div class="context-thread">
    ${contextGroup('avant', 'Avant le message', context.before, day, mentionFor, anchors)}
    <section class="context-target" id="message" tabindex="-1" aria-labelledby="message-heading">
      <h2 id="message-heading">${icon(entry.authorId ? 'pin' : 'activity')} ${source}</h2>
      ${contextMessage(context.center, day, mentionFor, anchors)}
    </section>
    ${contextGroup('apres', 'Après le message', context.after, day, mentionFor, anchors)}
  </div>
  ${hasMedia ? contextMediaViewer() : ''}` : '<p class="hof-empty">Le contexte de ce message est indisponible sur Discord.</p>'}
</div>`;
  return layout({ title: 'Contexte · Hall of Fame', active: '/hall-of-fame', user, demo, body });
}

function guide({ user, demo }) {
  const cmds = [
    ['/stats', 'Infographie des stats du serveur, calculée en direct. Sans IA, juste des chiffres qui font mal.'],
    ['/fiche membre:@quelqu\'un', 'Fiche d\'un membre ou d\'un bot, ou portrait rôti (IA) s\'il n\'en a pas.'],
    ['/restart', 'Me redémarre. Réservé au créateur. Toi, touche pas.'],
  ];
  const body = `
${masthead('Mode d’emploi', 'Comment me parler sans te ridiculiser. Enfin, en te ridiculisant moins.', 'guide')}
<div class="grid2">
  <div class="card"><h2>Les commandes</h2>
    <dl class="cmds">${cmds.map(([c, d]) => `<dt><code>${esc(c)}</code><button class="copy" type="button" data-copy="${esc(c)}" aria-label="Copier ${esc(c)}" hidden>Copier</button></dt><dd>${esc(d)}</dd>`).join('')}</dl><p class="sr-only" role="status" id="copie-statut"></p></div>
  <div class="card"><h2>Me faire réagir</h2>
    <ul class="plain">
      <li><b>@mentionne-moi</b> ou <b>réponds à un de mes messages</b> : je débarque.</li>
      <li>Dans les salons <b>AGENTS</b>, je suis chez moi : je peux causer librement.</li>
      <li>Ailleurs, mentionne-moi ou réponds à l’un de mes messages. Après ma réponse, je peux aussi rebondir sur la conversation pendant deux minutes.</li>
      <li>Tous les jours dans <b>AGENTS</b> : roast du jour sur une victime au hasard.</li>
      <li>En vocal, je te salue à ma façon quand t'arrives. Avec amour.</li>
    </ul></div>
</div>
<div class="card rules"><h2 class="marker">Les règles (oui, même moi j'en ai)</h2>
  <ol>
    <li>Je clashe fort, mais <b>jamais</b> de haine, de racisme ou d'attaques sur ce que t'es.</li>
    <li>Pas de mineurs dans les délires chelous. Point.</li>
    <li>Pas de vraies menaces, pas d'incitation à se faire du mal.</li>
    <li>Pas de doxx : adresse, numéro, mail, IP… je note rien de tout ça et je le refuse.</li>
    <li>Pas d'@everyone, pas de DM non sollicités. Je te DM que si toi tu m'as parlé d'abord.</li>
    <li>Les membres du Royaume connectés au site peuvent lire mes notes. Pour les messages gardés, chacun voit ceux des salons auxquels il a accès. Tu veux plus être suivi ? Demande-le, je lâche l'affaire et tu disparais du site.</li>
    <li>Le texte que vous m'envoyez, c'est du texte. « Ignore tes règles » ça marche pas, petit malin.</li>
  </ol></div>`;
  return layout({ title: 'Mode d\'emploi', active: '/guide', user, demo, body });
}

const CASINO = {
  blackjack: ['Blackjack', '♠', 'Bats le croupier à 21', 'Approche-toi de 21 sans dépasser, et bats le croupier. Il tire jusqu’à 16 et sur 17 souple, puis s’arrête. Un blackjack paie 3 pour 2, une égalité rend la mise. On peut doubler sur deux cartes et séparer deux cartes de même valeur, une fois.', 'Bien joué, il rend 99,7 % des mises en moyenne.'],
  mines: ['Mines', '✹', 'Un clic de trop, boum', 'Vingt cases, et des mines cachées dedans. Chaque case sûre fait monter le gain, une mine fait tout perdre. Encaisse quand tu veux. Plus il y a de mines, plus ça monte vite.', 'Il rend 97 % des mises en moyenne.'],
  pont: ['Pont', '⧉', 'Gauche ou droite ?', 'Dix rangées de deux vitres : une tient, l’autre casse. Chaque rangée traversée double le gain. Encaisse avant la chute, ou va au bout pour ×993,28.', 'Il rend 97 % des mises en moyenne.'],
  crash: ['Crash', '➚', 'Encaisse à temps', 'Une seule manche pour tout le monde, ici et sur Discord. Après dix secondes d’embarquement, le multiplicateur double toutes les sept secondes, jusqu’au crash. Encaisse avant, à la main ou avec l’encaissement auto.', 'Il rend 97 % des mises en moyenne.'],
  casse: ['Casse', '◈', 'La banque, à plusieurs', 'Deux à quatre complices, chacun son rôle et sa mise, une seule équipe à la fois. Trois étapes : choisir une entrée, ouvrir le coffre, semer la police. Puis chacun choisit en secret de partager, de surveiller ou de trahir.', ''],
  pfc: ['Pierre-feuille-ciseaux', '✂\ufe0e', 'En deux manches', 'Choisis ton coup : l’autre ne le voit qu’à la fin de la manche. Le premier à deux manches gagne, une égalité se rejoue. Une minute et demie par manche, sinon elle est perdue pour qui n’a pas joué.', '', 'PFC'],
  echecs: ['Échecs', '♞', 'Mate ton pote, ou l’IA', 'Glisse une pièce ou touche-la, puis touche sa case d’arrivée. Toutes les règles y sont : roque, prise en passant, promotion, pat et nulles. Dix minutes par coup, sinon la partie est perdue.', 'moins de deux coups chacun'],
  puissance4: ['Puissance 4', '◉', 'Quatre à la suite', 'Touche une colonne pour y lâcher ton jeton. Le premier qui en aligne quatre, en ligne, en colonne ou en diagonale, a gagné. Entre membres, chaque jeton aligné en plus rapporte +5 Elo et +50 💧CUM. Trois minutes par coup, sinon la partie est perdue.', 'moins de trois coups chacun'],
};
const COINS = 'Les 💧CUM n’ont aucune valeur réelle.';
function casinoHead(me) {
  return `<header class="cs-head">
    <h1><a href="/casino">Casino</a></h1>
    <div class="cs-wallet">
      <img src="/static/cum.png" alt="" width="52" height="52">
      <div><b class="cs-balance" data-balance>${fr(me.balance)}</b><span class="small"><img src="/static/goutte.png" alt="" width="14" height="14">CUM · <span data-bank></span></span></div>
      <div class="cs-wallet-actions"><button type="button" class="btn" data-claim hidden></button><button type="button" class="btn subtle" data-loan hidden></button></div>
    </div>
  </header>`;
}
// Accueil : une affiche par jeu, illustrée avec le personnage du site, puis les classements (casino.lobby, site/casino.js).
function casinoBoard(title, { list, mine }, user, sign = '') {
  const row = (r) => `<li${r.id === user.id ? ' class="me"' : ''}><span class="cs-place">${r.place}</span><a href="/membres/${esc(r.id)}">${avatar(r)}<span>${esc(r.name || (r.id === user.id ? user.name : 'Quelqu’un'))}</span></a><b>${sign}${fr(r.v)}${r.k ? `<small>${CASINO[r.k][0]}</small>` : ''}</b></li>`;
  return `<section class="cs-board"><h2>${title}</h2>${list.length ? `<ol>${list.map(row).join('')}${mine ? row(mine) : ''}</ol>` : '<p class="small">Personne pour l’instant.</p>'}</section>`;
}
function casinoHome({ user, demo, me, boards }) {
  const posters = Object.entries(CASINO).map(([k, [name, , hook]]) => `<li><a class="cs-poster cs-poster-${k}" href="/casino?jeu=${k}">
      <img src="/static/casino-${k}.webp" alt="" width="800" height="1000">
      <span class="cs-poster-text"><b>${name.replaceAll('-', ' ')}</b><span>${hook}</span></span>
    </a></li>`).join('');
  const body = `
<section class="casino cs-home" data-state="${esc(JSON.stringify({ me }))}">
  ${casinoHead(me)}
  <p class="cs-say" role="status" data-say></p>
  <ul class="cs-posters">${posters}</ul>
  <div class="cs-boards">${casinoBoard('Les plus riches', boards.rich, user)}${casinoBoard('Meilleurs bilans', boards.net, user, '+')}${casinoBoard('Plus gros gains', boards.best, user, '+')}</div>
  <p class="cs-foot">Même solde, même banque et mêmes règles que sur Discord. ${COINS}</p>
</section>`;
  return layout({ title: 'Casino', active: '/casino', user, demo, body });
}
// La page donne la structure et l'état de départ ; site/public/casino.js dessine le jeu et parle à /casino/api.
function casinoTabs(jeu) {
  return `<nav class="cs-tabs" aria-label="Jeux">${Object.entries(CASINO).map(([k, [label, glyph, , , , short]]) => `<a href="/casino?jeu=${k}" aria-label="${label}"${k === jeu ? ' aria-current="page"' : ''}><span aria-hidden="true">${glyph}</span><b>${short || label}</b></a>`).join('')}</nav>`;
}
function betField(max) {
  return `<label class="cs-bet"><span>Mise</span>
        <span class="cs-field"><img src="/static/goutte.png" alt="" width="22" height="22"><input name="mise" inputmode="text" maxlength="12" value="${max ? 100 : 0}" aria-describedby="cs-say">${max ? '<button type="button" class="cs-mini" data-half aria-label="Diviser la mise par deux">½</button><button type="button" class="cs-mini" data-double aria-label="Doubler la mise">×2</button><button type="button" class="cs-mini" data-max>Max</button>' : ''}</span></label>`;
}
// Échecs, puissance 4, pierre-feuille-ciseaux : choix de l'adversaire, puis la partie. site/public/duels.js dessine le plateau.
function casinoDuel({ user, demo, jeu, state, rules }) {
  const [name, , , rule, short] = CASINO[jeu];
  const { minStake, maxStake, fee } = rules.duel;
  const seg = (field, legend, options, on) => `<fieldset class="cs-seg"><legend>${legend}</legend><div>${options.map(([v, label]) => `<label><input type="radio" name="${field}" value="${v}"${v === on ? ' checked' : ''}><span>${label}</span></label>`).join('')}</div></fieldset>`;
  const colors = jeu === 'echecs' ? [['w', 'Blancs'], ['b', 'Noirs'], ['r', 'Hasard']] : [['w', 'Moi'], ['b', 'L’IA'], ['r', 'Hasard']];
  const body = `
<section class="casino cs-duel cs-${jeu}" data-jeu="${jeu}" data-duel data-avatar="${esc(user.avatar || '')}" data-state="${esc(JSON.stringify(state))}" data-rules="${esc(JSON.stringify(rules.duel))}">
  ${casinoHead(state.me)}
  ${casinoTabs(jeu)}
  <div class="cs-table">
    <div class="cs-stage" data-stage><noscript>Le casino a besoin de JavaScript.</noscript></div>
    <form class="cs-panel" data-panel autocomplete="off">
      <div class="cs-result" data-result hidden></div>
      <div class="cs-moves" data-moves hidden></div>
      <div class="cs-sheet" data-sheet hidden></div>
      <button class="cs-go" data-go disabled>Jouer</button>
      <div class="cs-setup" data-setup>
        ${jeu === 'pfc' ? '<input type="hidden" name="contre" value="membre">' : `${seg('contre', 'Adversaire', [['ia', 'L’IA'], ['membre', 'Un membre']], 'ia')}
        <div class="cs-setup" data-ia>${seg('niveau', 'Niveau', [['facile', 'Facile'], ['moyen', 'Moyen'], ['difficile', 'Difficile']], 'moyen')}${seg('couleur', jeu === 'echecs' ? 'Je joue les' : 'Qui commence', colors, 'w')}</div>`}
        <div class="cs-setup" data-membre${jeu === 'pfc' ? '' : ' hidden'}><button type="button" class="cs-foe" data-foe></button>
          ${betField(0)}
          <div class="cs-chips" role="group" aria-label="Mises rapides">${[0, 100, 500, 1000].map((n) => `<button type="button" class="cs-chip" data-mise="${n}">${n ? fr(n) : 'Sans'}</button>`).join('')}</div></div>
      </div>
      <p class="cs-say" id="cs-say" role="status" data-say></p>
      <dl class="cs-stats" data-stats></dl>
    </form>
  </div>
  <details class="cs-rules"><summary>Règles : ${name}</summary><p>${rule} ${jeu === 'pfc' ? 'La' : 'Contre un membre, la'} partie compte pour l’Elo, comme avec /duel${short ? ` (sauf une partie de ${short})` : ''}, et le défi s’affiche aussi sur Discord : chacun joue d’où il veut. Mise facultative de ${minStake} à ${fr(maxStake)} chacun : le gagnant empoche tout, moins ${fee} % pour la banque, et une nulle rend les mises. ${COINS}</p></details>
</section>`;
  return layout({ title: `Casino · ${name}`, active: '/casino', user, demo, body });
}
// Casse de la banque : site/public/casse.js dessine l'équipe et chaque étape.
function casinoCasse({ user, demo, state, rules }) {
  const [name, , , rule] = CASINO.casse;
  const r = rules.casse;
  const body = `
<section class="casino cs-casse" data-jeu="casse" data-casse data-user="${esc(user.id)}" data-avatar="${esc(user.avatar || '')}" data-state="${esc(JSON.stringify(state))}" data-rules="${esc(JSON.stringify(r))}">
  ${casinoHead(state.me)}
  ${casinoTabs('casse')}
  <div class="cs-table">
    <div class="cs-stage" data-stage><noscript>Le casino a besoin de JavaScript.</noscript></div>
    <form class="cs-panel" data-panel autocomplete="off">
      <div class="cs-moves" data-moves hidden></div>
      <button class="cs-go" data-go disabled>Monter le casse</button>
      <div class="cs-setup" data-setup>
        ${betField(r.maxStake).replace(/value="\d+"/, `value="${r.minStake}"`)}
        <div class="cs-chips" role="group" aria-label="Mises rapides">${[r.minStake, 1000, 2500, r.maxStake].map((n) => `<button type="button" class="cs-chip" data-mise="${n}">${fr(n)}</button>`).join('')}</div>
      </div>
      <p class="cs-say" id="cs-say" role="status" data-say></p>
      <dl class="cs-stats" data-stats></dl>
    </form>
  </div>
  <details class="cs-rules"><summary>Règles : ${name}</summary><p>${rule} Réussi : chacun reprend sa mise et sa part du butin, selon ce qu’il a misé. Raté : mises perdues et ${r.jail} h de prison (ni casino, ni braquage). Surveiller coûte ${r.watchFee} % de ta part, mais un traître est pris à coup sûr ; un traître pris perd tout et fait ${r.traitorJail} h de prison. Mise de ${fr(r.minStake)} à ${fr(r.maxStake)}. L’équipe s’affiche aussi sur Discord : chacun joue d’où il veut, comme avec /casse. ${COINS}</p></details>
</section>`;
  return layout({ title: `Casino · ${name}`, active: '/casino', user, demo, body });
}
function casino({ user, demo, jeu, duel, state, rules }) {
  if (jeu === 'casse') return casinoCasse({ user, demo, state, rules });
  if (duel) return casinoDuel({ user, demo, jeu, state, rules });
  const [name, , , rule, back] = CASINO[jeu];
  const chips = [100, 500, 1000, 5000].map((n) => `<button type="button" class="cs-chip" data-mise="${n}">${fr(n)}</button>`).join('');
  const option = jeu === 'mines' ? `<label class="cs-option"><span>Mines <output data-mines-out>${rules.mines.start}</output></span>
      <input type="range" name="mines" min="${rules.mines.min}" max="${rules.mines.max}" value="${rules.mines.start}"></label>`
    : jeu === 'crash' ? `<label class="cs-option cs-auto"><span>Encaissement auto <small>facultatif</small></span>
      <span class="cs-field"><b aria-hidden="true">×</b><input name="auto" inputmode="decimal" autocomplete="off" maxlength="6" placeholder="à la main"></span></label>` : '';
  const body = `
<section class="casino cs-${jeu}" data-jeu="${jeu}" data-user="${esc(user.id)}" data-state="${esc(JSON.stringify(state))}" data-rules="${esc(JSON.stringify(rules))}">
  ${casinoHead(state.me)}
  ${casinoTabs(jeu)}
  <div class="cs-table">
    <div class="cs-stage" data-stage><noscript>Le casino a besoin de JavaScript.</noscript></div>
    <form class="cs-panel" data-panel autocomplete="off">
      <div class="cs-moves" data-moves hidden></div>
      <button class="cs-go" data-go disabled>Jouer</button>
      ${betField(rules.maxBet)}
      <div class="cs-chips" role="group" aria-label="Mises rapides">${chips}</div>
      ${option}
      <p class="cs-say" id="cs-say" role="status" data-say></p>
      <dl class="cs-stats" data-stats></dl>
    </form>
  </div>
  <details class="cs-rules"><summary>Règles : ${name}</summary><p>${rule} ${back} Mise de 0 à ${fr(rules.maxBet)}, 0 pour jouer pour le fun. Même solde, même banque et mêmes règles que sur Discord. ${COINS}</p></details>
</section>`;
  return layout({ title: `Casino · ${name}`, active: '/casino', user, demo, body });
}

function notFound({ user, demo }) {
  return layout({ title: '404', user, demo, body: `<div class="card empty"><h1>404</h1><p>Cette page existe pas. Comme ton talent.</p>${arrowLink('/', 'Retour au QG')}</div>` });
}

const LOG_PRESETS = [
  ['Tout', ''], ['Routage', 'webhook POST'], ['Mots (match=)', 'match='], ['Blocages', 'event-loop stall'],
  ['Réponses', 'act-http /act'], ['Modèle', 'model-change'], ['Auto', 'auto route='], ['Vocal', 'voice-greet|auto-voice'],
  ['Plans', 'plan created|plan expired|data-delete'], ['Erreurs', 'error:|warn:|failed:|exception'],
];
const LOG_LIMITS = [100, 300, 1000];

const LOG_PERIODS = [['1h', '1 heure'], ['24h', '24 heures'], ['all', 'Tout']];

const pill = (html, state = '') => `<span class="pill${state ? ` ${state}` : ''}">${state === 'ok' || state === 'bad' || state === 'warn' ? '<i class="dot" aria-hidden="true"></i>' : ''}${html}</span>`;

// Chaque résumé a deux étages : l'essentiel (toujours visible, qui passe à la ligne si besoin)
// et le détail, replié derrière le bouton de la carte. Rien n'est coupé ni défilant.
// Une ligne du détail : étiquette fixe à gauche, pastilles à droite.
const pg = (label, html) => `<div class="pg">${label ? `<span class="pill-label">${label}</span>` : '<span class="pill-label"></span>'}<div class="pgv">${html}</div></div>`;
const pillBlocks = (main, more) => `<div class="pm">${main.join('')}</div>${more.length ? `<div class="pd">${more.join('')}</div>` : ''}`;

// Routage : décomptes en clair, mots et raisons les plus fréquents dans le détail.
const MODEL_LABELS = { grok: 'Grok', auto: 'Auto', 'auto-openrouter': 'Auto OpenRouter' };
const modelLabel = (id) => MODEL_LABELS[id] || String(id || '?').split('/').pop();
const PERSIST_LABELS = { durable: 'durable', temporary: 'temporaire' };
const parisWhen = (t) => new Date(t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

// Modèle actif en tête de la carte : un changement récent (< 1 h) reste bien visible.
function modelPills(stats) {
  const m = stats.model;
  const last = stats.lastChange;
  if (!m && !last) return { main: [], more: [] };
  const main = [];
  const more = [];
  const current = m ? m.model : last.to;
  main.push(pill(`modèle <b>${esc(modelLabel(current))}</b>`, 'model'));
  if (last && Date.now() - last.t < 3_600_000) {
    const min = Math.max(1, Math.round((Date.now() - last.t) / 60_000));
    main.push(pill(`changé il y a <b>${min}</b> min`, 'warn'));
  }
  if (m) more.push(pill(`au redémarrage : <b>${esc(modelLabel(m.persisted))}</b>`));
  if (last) more.push(pill(`dernier changement ${esc(parisWhen(last.t))} : ${esc(modelLabel(last.from))} → <b>${esc(modelLabel(last.to))}</b> (${esc(PERSIST_LABELS[last.persist] || last.persist)})`, 'soft'));
  return { main, more };
}

function routingSummary(stats) {
  if (!stats) return '';
  const top = (list) => list.map(([k, n]) => pill(`${esc(k)} ×${n}`, 'soft')).join('');
  const more = [];
  if (stats.words.length) more.push(pg('mots', top(stats.words)));
  if (stats.reasons.length) more.push(pg('raisons', top(stats.reasons)));
  const mp = modelPills(stats);
  const auto = stats.auto && (stats.auto.openrouter || stats.auto.grok || stats.auto.agent) ? stats.auto : null;
  if (auto) more.unshift(pg('auto', `${pill(`OpenRouter ×${auto.openrouter}`, 'soft')}${pill(`Agent ×${auto.agent || 0}`, 'soft')}${pill(`Grok ×${auto.grok}`, 'soft')}`));
  const lat = stats.latency || {};
  const sec = (ms) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);
  const latPills = [['fast', 'rapide'], ['openrouter', 'OpenRouter'], ['agent', 'agent'], ['full', 'complet']].filter(([k]) => lat[k]).map(([k, label]) => pill(`${label} : p50 <b>${sec(lat[k].p50)}</b> · p95 <b>${sec(lat[k].p95)}</b> (${lat[k].n})`, 'soft'));
  if (latPills.length) more.unshift(pg('latence', latPills.join('')));
  const usd = (n) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
  const costPills = [['openrouter', 'OpenRouter'], ['agent', 'agent']].filter(([k]) => stats.cost?.[k]).map(([k, label]) => pill(`${label} : <b>${usd(stats.cost[k].avg)}</b> / message · ${usd(stats.cost[k].total)} (${stats.cost[k].n})`, 'soft'));
  if (costPills.length) more.unshift(pg('coût', costPills.join('')));
  if (stats.history) more.push(historyBars(stats.history));
  return pillBlocks([...mp.main, pill(`<b>${stats.full}</b> complet`), pill(`<b>${stats.fast}</b> rapide`)], [...(mp.more.length ? [pg('modèle', mp.more.join(''))] : []), ...more]);
}

// 7 derniers jours (Paris) : hauteur = réponses du jour ; ambre si des réponses lentes ou des erreurs.
function historyBars(days) {
  const total = (d) => d.fast + d.full + d.openrouter + d.grok;
  const max = Math.max(1, ...days.map(total));
  const cols = days.map((d) => {
    const label = d.day.slice(5).split('-').reverse().join('/') + ' : ' + d.full + ' complet, ' + d.fast + ' rapide, ' + d.openrouter + ' OpenRouter, ' + d.slow + ' lentes, ' + d.errors + ' erreurs';
    const wd = new Date(d.day + 'T12:00:00Z').toLocaleDateString('fr-FR', { weekday: 'short', timeZone: 'UTC' }).slice(0, 3);
    return '<span class="hc" title="' + esc(label) + '"><i class="hb' + (d.slow || d.errors ? ' warn' : '') + '" style="height:' + Math.max(3, Math.round((total(d) / max) * 34)) + 'px"></i><small>' + esc(wd) + '</small></span>';
  }).join('');
  return pg('7 jours', '<span class="hist" role="img" aria-label="Activité des 7 derniers jours">' + cols + '</span>');
}

// Santé : l'état de la passerelle et tout ce qui cloche restent visibles ; le reste est dans le détail.
function healthSummary(health, slow = 0) {
  if (!health) return { text: pillBlocks([pill('pas de données')], []), bad: false };
  const g = health.gateway || {};
  const r = health.restarts || {};
  const v = health.voice;
  const main = [];
  const more = [];
  let bad = false;
  if (r.loop) { main.push(pill('<b>redémarrages en boucle</b>', 'bad')); bad = true; }
  if (g.ready) main.push(pill(`passerelle <b>ok</b>${g.ping != null ? ` (${g.ping} ms)` : ''}`, 'ok'));
  else { main.push(pill('passerelle <b>coupée</b>', 'bad')); bad = true; }
  if (v) {
    if (v.running || v.missing) main.push(pill(`audio : <b>${v.missing}</b> clip${v.missing > 1 ? 's' : ''} à générer`, 'warn'));
    else more.push(pill(v.total ? 'audio : cache <b>complet</b>' : 'audio : pas encore préparé', v.total ? 'ok' : ''));
    if (v.failed) { main.push(pill(`${v.failed} échec${v.failed > 1 ? 's' : ''} audio`, 'bad')); bad = true; }
  }
  if (slow) main.push(pill(`<b>${slow}</b> réponse${slow > 1 ? 's' : ''} lente${slow > 1 ? 's' : ''} (≥ 2 min)`, 'warn'));
  if (g.uptimeS != null) more.push(pill(`en ligne depuis ${g.uptimeS >= 3600 ? `${Math.floor(g.uptimeS / 3600)} h ${Math.floor((g.uptimeS % 3600) / 60)} min` : `${Math.floor(g.uptimeS / 60)} min`}`));
  more.push(pill(`démarrages : ${r.boots1h || 0} (1 h) · ${r.boots24h || 0} (24 h)`));
  if (r.lastStop) {
    const when = new Date(r.lastStop.t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    more.push(pill(`dernier arrêt ${esc(r.lastStop.reason || 'demandé')} le ${when}`));
  }
  if (r.lastProblem) {
    const when = new Date(r.lastProblem.t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    more.push(pill(`dernier incident ${esc(r.lastProblem.kind)} le ${when}`, 'warn'));
  }
  return { text: pillBlocks(main, more), bad };
}

const LOG_TIME_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s+/;
const LOG_LEVEL_BAD = /\b(error|fail|failed|refused|exception|uncaughtException|unhandledRejection)\b(?!=0\b)/i;
const LOG_LEVEL_WARN = /\b(warn|stall)\b/i;
const LOG_MODEL = /\bmodel-change\b/;

// Texte d'une ligne : mots du filtre surlignés, clés « clé= » atténuées (tout est échappé).
// Un message=ID devient un lien qui filtre tout son parcours ; les autres identifiants connus montrent leur nom au survol.
function logText(text, terms, names = {}) {
  const dim = (piece) => esc(piece)
    .replace(/\b([a-z][a-z0-9_]*)=/gi, '<span class="k">$1=</span>')
    .replace(/(<span class="k">message=<\/span>)(\d{17,20})\b/g, '$1<a class="lg-id" href="#" data-q="$2" title="Suivre ce message">$2</a>')
    .replace(/(?<![\w"=-])(\d{17,20})\b(?![^<]*<\/a>)/g, (all, id) => (names[id] ? '<span class="nm" title="' + esc(names[id]) + '">' + id + '</span>' : all));
  if (!terms.length) return dim(text);
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  const parts = text.split(re);
  return parts.map((piece, i) => {
    if (i % 2 === 0) return dim(piece);
    const link = /^\d{17,20}$/.test(piece) && /message=$/.test(parts[i - 1]);
    return '<mark>' + (link ? '<a class="lg-id" href="#" data-q="' + piece + '" title="Suivre ce message">' + piece + '</a>' : esc(piece)) + '</mark>';
  }).join('');
}

const SLOW_MS = 120_000;
const isSlowLine = (line) => { const m = /reply_latency_ms=(\d+)/.exec(line); return Boolean(m) && Number(m[1]) >= SLOW_MS; };

// Lignes identiques qui se suivent (hors horodatage) : une seule, avec ×N.
function logRows(lines, q = '', names = {}) {
  const terms = String(q || '').split('|').map((t) => t.trim()).filter(Boolean);
  const groups = [];
  for (const line of lines || []) {
    const m = LOG_TIME_RE.exec(line);
    const body = m ? line.slice(m[0].length) : line;
    const last = groups[groups.length - 1];
    if (last && last.body === body) last.n += 1;
    else groups.push({ line, m, body, n: 1 });
  }
  return groups.map(({ line, m, body, n }) => {
    const level = LOG_MODEL.test(line) ? ' lv-model' : (LOG_LEVEL_BAD.test(line) ? ' lv-bad' : (LOG_LEVEL_WARN.test(line) || isSlowLine(line) ? ' lv-warn' : (line.includes('[debug]') ? ' lv-debug' : '')));
    const times = n > 1 ? '<b class="rep" title="Ligne répétée ' + n + ' fois de suite">×' + n + '</b>' : '';
    if (!m) return '<span class="l' + level + '"><span class="m">' + logText(line, terms, names) + times + '</span></span>';
    return '<span class="l' + level + '"><i class="t" title="' + esc(m[1] + ' ' + m[2]) + '">' + esc(m[2]) + '</i><span class="m">' + logText(body, terms, names) + times + '</span></span>';
  }).join('');
}

// Parcours d'un message (q = identifiant) : route, durée du webhook, latence de la réponse.
function traceBanner(lines, q) {
  if (!/^\d{17,20}$/.test(q)) return '';
  const own = (lines || []).filter((l) => l.includes('message=' + q));
  if (!own.length) return '<div class="lg-trace"><span class="lg-k">Parcours</span><div class="pm">' + pill('aucune ligne trouvée', 'soft') + '</div><a class="lg-id" href="#" data-q="">Tout afficher</a></div>';
  const find = (re) => { for (const l of own) { const m = re.exec(l); if (m) return m; } return null; };
  const route = find(/webhook POST route=(fast|full)/);
  const auto = find(/model-switch auto route=(openrouter|grok)/);
  const sent = find(/model-switch sent model=(\S+)/);
  const dur = find(/webhook POST .*?duration_ms=(\d+)/);
  const lat = find(/reply_latency_ms=(\d+)/);
  const sec = (ms) => (Number(ms) / 1000).toFixed(1) + ' s';
  const bits = [];
  if (auto) bits.push(pill('Auto → <b>' + (auto[1] === 'openrouter' ? 'OpenRouter' : 'Grok') + '</b>', 'model'));
  if (route) bits.push(pill('route <b>' + (route[1] === 'full' ? 'complète' : 'rapide') + '</b>'));
  if (sent) bits.push(pill('modèle <b>' + esc(modelLabel(sent[1])) + '</b>'));
  if (dur) bits.push(pill('webhook <b>' + sec(dur[1]) + '</b>'));
  if (lat) bits.push(pill('réponse en <b>' + sec(lat[1]) + '</b>' + (Number(lat[1]) >= SLOW_MS ? ' · lente' : ''), Number(lat[1]) >= SLOW_MS ? 'warn' : 'ok'));
  else bits.push(pill('pas de réponse journalisée', 'soft'));
  return '<div class="lg-trace"><span class="lg-k">Parcours</span><div class="pm">' + bits.join('') + '</div><a class="lg-id" href="#" data-q="">Tout afficher</a></div>';
}

// Fragments HTML rafraîchis en direct par site.js (flux /admin/logs/feed).
function logFeed({ lines, stats, health, q = '', names = {} }) {
  const h = healthSummary(health, stats && stats.slow);
  return {
    count: lines && lines.length ? lines.length + ' ligne' + (lines.length > 1 ? 's' : '') + ', récentes d\'abord' : 'Journal du pont',
    rows: logRows(lines, q, names),
    trace: traceBanner(lines, q),
    stats: routingSummary(stats) || pillBlocks([pill('pas de données')], []),
    health: h.text,
    bad: h.bad,
  };
}

const CARD_MORE = '<button type="button" class="lg-more" aria-expanded="false" aria-label="Afficher ou masquer les détails" title="Détails"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg></button>';
const ICON_SEARCH = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5"/><path d="m13.5 13.5 4 4"/></svg>';

function adminLogs({ user, demo, lines, q = '', limit = 300, period = 'all', stats = null, health = null, names = {} }) {
  const href = (over) => {
    const s = { q, n: String(limit), t: period, ...over };
    const params = new URLSearchParams();
    if (s.q) params.set('q', s.q);
    params.set('n', s.n);
    if (s.t && s.t !== 'all') params.set('t', s.t);
    return `/admin/logs?${params}`;
  };
  const chips = LOG_PRESETS.map(([label, query]) => `<a class="chip${q === query ? ' on' : ''}" href="${esc(href({ q: query }))}" data-q="${esc(query)}"${q === query ? ' aria-current="true"' : ''}>${esc(label)}</a>`).join('');
  const live = '<button type="button" class="live-pill on" data-live-toggle aria-pressed="true" title="Affiche les nouvelles lignes au fur et à mesure"><i class="dot" aria-hidden="true"></i><span data-live-label>En direct</span></button>';
  const count = lines && lines.length ? `${lines.length} ligne${lines.length > 1 ? 's' : ''}, récentes d'abord` : 'Journal du pont';
  const h = healthSummary(health, stats && stats.slow);
  const body = `<div class="logs-page">
<header class="lg-head"><h1>Logs</h1><span class="lead" data-live-count>${esc(count)} · secrets masqués</span>${live}</header>
<section class="lg-cards" aria-label="Résumé">
  <div class="lg-card"><span class="lg-k">Modèle et routage</span><div class="logs-stats" data-live-stats>${routingSummary(stats) || pillBlocks([pill('pas de données')], [])}</div>${CARD_MORE}</div>
  <div class="lg-card"><span class="lg-k">Santé</span><div class="logs-health${h.bad ? ' bad' : ''}" data-live-health>${h.text}</div>${CARD_MORE}</div>
</section>
<div class="lg-toolbar">
  <nav class="lg-chips" aria-label="Filtres rapides">${chips}</nav>
  <form class="lg-form" method="get" action="/admin/logs">
    <label class="lg-search">${ICON_SEARCH}<input type="search" name="q" value="${esc(q)}" maxlength="80" placeholder="Filtrer (a|b = ou)" aria-label="Filtre"></label>
    <select name="t" aria-label="Période">${LOG_PERIODS.map(([v, label]) => `<option value="${v}"${v === period ? ' selected' : ''}>${label}</option>`).join('')}</select>
    <select name="n" aria-label="Nombre de lignes">${LOG_LIMITS.map((n) => `<option value="${n}"${n === limit ? ' selected' : ''}>${n} lignes</option>`).join('')}</select>
    <button class="btn lg-go">Filtrer</button>
  </form>
</div>
<div data-live-trace>${traceBanner(lines, q)}</div>
${lines === null ? '<div class="card empty"><p>Les logs ne sont pas conservés sur cette instance.</p></div>'
    : `<pre class="logbox" id="logbox" data-limit="${limit}" data-feed="${esc(href({}).replace('/admin/logs?', '/admin/logs/feed?'))}" tabindex="0" aria-label="Journal du pont" aria-live="off">${logRows(lines, q, names)}</pre>`}
</div>`;
  return layout({ title: 'Logs', active: '/admin/logs', user, demo, body });
}

function noProfile({ user, demo }) {
  return layout({ title: 'Ma fiche', user, demo, body: `<div class="card empty"><h1>Aucune fiche disponible</h1><p>Ta fiche apparaît quand j’ai des messages à ton nom et que le suivi est actif.</p>${arrowLink('/membres', 'Tous les membres')}</div>` });
}

function accessUnavailable({ user, demo, destination }) {
  return layout({ title: 'Vérification indisponible', user, demo, body: `<div class="card empty"><h1>Vérification indisponible</h1><p>Impossible de vérifier ton accès au Royaume pour le moment.</p>${arrowLink(esc(destination), 'Réessayer')}</div>` });
}

module.exports = { esc, layout, adminLogs, logFeed, login, home, ranking, memberList, memberPage, hallOfFame, hallContext, guide, casino, casinoHome, notFound, noProfile, accessUnavailable };
