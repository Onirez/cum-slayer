'use strict';

/** HTML templates (no framework). Everything dynamic goes through esc(). */

// Cache-busting token for CSS/JS (iOS Safari keeps old stylesheets otherwise).
const ASSET_V = (() => {
  try {
    const h = require('crypto').createHash('sha1');
    for (const f of ['style.css', 'site.js']) h.update(require('fs').readFileSync(require('path').join(__dirname, 'public', f)));
    return h.digest('hex').slice(0, 10);
  } catch { return String(Date.now()); }
})();

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fr(n) { return n == null ? '—' : Number(n).toLocaleString('fr-FR'); }
function initial(name) { return esc(String(name || '?').replace(/^Exemple_/, '').slice(0, 1).toUpperCase()); }

const NAV = [
  ['/', 'QG'], ['/classement', 'Classement'], ['/membres', 'Membres'], ['/hall-of-fame', 'Hall of Fame'], ['/guide', 'Mode d\'emploi'],
];

const TAGLINES = [
  'ferme-la, c\'est moi le boss',
  'le seul site où t\'es classé, même si t\'es nul',
  'H24 en ligne, contrairement à ton cerveau',
];

function layout({ title, active = '', user = null, demo = false, body }) {
  const nav = NAV.map(([href, label]) => `<a href="${href}" class="${active === href ? 'on' : ''}">${label}</a>`).join('');
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#120612">
<title>${esc(title)} · cûm slayer</title>
<link rel="icon" href="/static/avatar.jpg"><link rel="stylesheet" href="/static/style.css?v=${ASSET_V}"><script src="/static/site.js?v=${ASSET_V}" defer></script></head>
<body>
${demo ? '<div class="demo">MAQUETTE · données d\'EXEMPLE inventées · connexion démo · rien de réel ici</div>' : ''}
<header class="top">
  <a href="/" class="brand"><img src="/static/avatar.jpg" alt=""><span>cûm slayer</span></a>
  <nav aria-label="Navigation">${nav}</nav>
  ${user ? `<div class="me"><a href="/moi" class="mini">${user.avatar ? `<img src="${esc(user.avatar)}" alt="">` : `<b class="ini">${initial(user.name)}</b>`}<span>${esc(user.name)}</span></a>
  <form method="post" action="/logout"><button class="ghost" title="Se déconnecter" aria-label="Se déconnecter">⏏</button></form></div>` : ''}
</header>
<main>${body}</main>
<footer>👑 cûm slayer · serveur Le Royaume · ${esc(TAGLINES[Math.floor(Date.now() / 86400000) % TAGLINES.length])}</footer>
</body></html>`;
}

function login({ auth, demoMembers = [], error = null }) {
  const errors = {
    state: 'La connexion a foiré (lien expiré ou bidouillé). Recommence.',
    exchange: 'Discord a pas voulu me causer. Réessaie dans 2 min.',
    not_member: 'T\'es pas du Royaume, toi. Rejoins le serveur d\'abord, après on parle.',
  };
  let action;
  if (auth.oauthReady && auth.configured) {
    action = '<a class="btn discord" href="/auth/login">Se connecter avec Discord</a>';
  } else if (auth.demo) {
    action = `<p class="small">Mode maquette : pas d'app Discord branchée. Choisis un membre <b>bidon</b> pour tester.</p>
<form method="post" action="/auth/demo" class="demo-pick">${demoMembers.map((m) => `<button name="id" value="${esc(m.id)}" class="btn">${esc(m.name)}</button>`).join('')}</form>`;
  } else {
    action = '<p class="warn">Connexion pas encore configurée (DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SITE_BASE_URL, SESSION_SECRET).</p>';
  }
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#120612">
<title>Connexion · cûm slayer</title><link rel="icon" href="/static/avatar.jpg"><link rel="stylesheet" href="/static/style.css?v=${ASSET_V}"></head>
<body class="login-page">
${auth.demo ? '<div class="demo">MAQUETTE · données d\'EXEMPLE inventées · connexion démo · rien de réel ici</div>' : ''}
<div class="gate">
  <img class="banner" src="/static/banner.png" alt="cûm slayer — ferme-la, c'est moi le boss">
  <div class="card tilt-l">
    <h1 class="marker">Halte-là, inconnu.</h1>
    <p>Ici c'est <b>chez moi</b>. Connecte-toi avec Discord, je vérifie que tu fais partie du <span class="hl">Royaume</span>, et seulement ça. Je touche pas à tes DM, je poste rien à ta place.</p>
    ${error ? `<p class="warn">${esc(errors[error] || 'Erreur bizarre. Réessaie.')}</p>` : ''}
    ${action}
    <p class="small">Ce que je récupère : ton pseudo, ton avatar, la liste de tes serveurs (juste pour checker Le Royaume). Rien d'autre, et je le garde pas.</p>
  </div>
</div></body></html>`;
}

function statusCard(st) {
  return `<div class="card status ${st.online ? 'up' : 'down'}">
  <div class="dot"></div>
  <div><div class="marker big">${st.online ? 'EN LIGNE' : 'HORS LIGNE'}</div>
  <div class="small">${st.online ? 'Je suis là, je vous regarde. Comme d\'hab.' : 'Je fais une sieste forcée. Baptiste va me réveiller.'}</div></div>
  <div class="ver" title="${esc(st.versionFull || st.version)}"><span class="small">version</span><b>${esc(st.version)}</b></div>
</div>`;
}

function home({ user, status, ov, hof, lb, demo }) {
  const top = hof[0];
  const podium = lb.rows.filter((r) => !r.bot).slice(0, 3);
  const body = `
<section class="hero">
  <img class="banner" src="/static/banner.png" alt="">
  <h1 class="marker">Salut ${esc(user.name)}, espèce de touriste.</h1>
  <p class="lead">Bienvenue au QG. Ici t'as les stats, les fiches, et la liste de ceux qui se sont fait <span class="hl">éclater</span>.</p>
</section>
<div class="grid3">
  ${statusCard(status)}
  <div class="card stat tilt-r"><span class="small">messages lus depuis ma naissance</span><b class="num">${fr(ov.messagesRead)}</b><span class="small">et j'ai tout retenu (ou presque)</span></div>
  <div class="card stat tilt-l"><span class="small">membres que je surveille</span><b class="num">${fr(ov.members)}</b><span class="small">${fr(ov.notes)} notes perso dans ma mémoire</span></div>
</div>
<div class="grid2">
  <div class="card">
    <h2 class="marker">Podium de la semaine</h2>
    <ol class="podium">${podium.map((r, i) => `<li><span class="medal">${['👑', '🥈', '🥉'][i]}</span><a href="/membres/${esc(r.id)}">${esc(r.name)}</a><b>${fr(r.count)} msg</b></li>`).join('') || '<li>Personne. Bande de fantômes.</li>'}</ol>
    <a class="more" href="/classement">Classement complet →</a>
  </div>
  ${top ? `<div class="card clash tilt-r">
    <h2 class="marker">Meilleur clash du moment</h2>
    ${top.bait ? `<p class="bait">« ${esc(top.bait)} » <span class="small">— ${esc(top.victimName)}</span></p>` : ''}
    <p class="reply">${esc(top.reply)}</p>
    <span class="votes">🔥 ${fr(top.score)} pts</span>
    <p class="small">${esc(top.reasons.join(' · '))}</p>
    <a class="more" href="/hall-of-fame">Tout le Hall of Fame →</a>
  </div>` : ''}
</div>`;
  return layout({ title: 'QG', active: '/', user, demo, body });
}

function bars(values, labels, cls = '') {
  const max = Math.max(1, ...values);
  return `<div class="bars ${cls}">${values.map((v, i) => `<div class="b" title="${esc(labels[i])} : ${fr(v)}"><i style="height:${Math.max(2, Math.round((v / max) * 110))}px"></i><span>${esc(labels[i])}</span></div>`).join('')}</div>`;
}

const TRIG = { mention: 'mentions', name: 'mon nom', reply: 'réponses', dm: 'DM', slash_fiche: '/fiche', daily_roast: 'roast du jour', follow: 'suivi', keyword: 'mots-clés' };

function ranking({ user, lb, ov, period, demo }) {
  const tabs = [['7j', '7 jours'], ['30j', '30 jours'], ['tout', 'Depuis toujours']]
    .map(([k, l]) => `<a href="/classement?periode=${k}" class="tab ${period === k ? 'on' : ''}">${l}</a>`).join('');
  const max = Math.max(1, ...lb.rows.map((r) => r.count));
  const rows = lb.rows.map((r, i) => `<tr class="${String(r.id) === String(user.id) ? 'you' : ''}">
    <td class="rk">${i === 0 ? '👑' : i + 1}</td>
    <td>${r.bot ? `${esc(r.name)} <span class="tag">bot</span>` : `<a href="/membres/${esc(r.id)}">${esc(r.name)}</a>`}${String(r.id) === String(user.id) ? ' <span class="tag you">toi</span>' : ''}</td>
    <td class="barcell"><div><i style="width:${Math.max(2, Math.round((r.count / max) * 100))}%"></i></div><b>${fr(r.count)}</b></td>
    <td class="small opt">${esc(r.top_channel || '')}</td></tr>`).join('');
  const hours = Array.from({ length: 24 }, (_, h) => `${h}h`);
  const body = `
<h1 class="marker">Classement des pipelettes</h1>
<p class="lead">Qui parle le plus ? Qui devrait toucher de l'herbe ? Les chiffres parlent, moi je juge.</p>
<div class="tabs">${tabs}</div>
<div class="card"><div class="scroll-x"><table class="lb"><thead><tr><th>#</th><th>Membre</th><th>Messages</th><th class="opt">Salon préféré</th></tr></thead><tbody>${rows || '<tr><td colspan="4">Silence radio. Vous êtes morts ?</td></tr>'}</tbody></table></div></div>
<div class="grid2">
  <div class="card"><h2 class="marker">Heures de pointe</h2>${bars(ov.hours, hours, 'hours')}
    <p class="small">Pic à <b>${ov.peakHour}h</b>. Vous avez pas de vie, c'est prouvé scientifiquement.</p></div>
  <div class="card"><h2 class="marker">Jours de la semaine</h2>${bars(ov.dows, ov.dowNames.map((d) => d.slice(0, 3)))}</div>
</div>
<div class="grid2">
  <div class="card"><h2 class="marker">Ceux qui viennent me chercher</h2>
    <ol class="plain">${ov.repliesToBot.map((p) => `<li><a href="/membres/${esc(p.id)}">${esc(p.name)}</a> <b>${fr(p.count)}</b> réponses</li>`).join('')}</ol>
    <p class="small">Plus vous me répondez, plus vous perdez. C'est mathématique.</p></div>
  <div class="card"><h2 class="marker">Pourquoi on me réveille</h2>
    <ul class="chips">${ov.triggers.map((t) => `<li>${esc(TRIG[t.type] || t.type)} <b>${fr(t.count)}</b></li>`).join('')}</ul>
    <h2 class="marker">Salons les plus bruyants</h2>
    <ul class="chips">${ov.topChannels.map((c) => `<li>#${esc(c.name)} <b>${fr(c.count)}</b></li>`).join('')}</ul></div>
</div>
<p class="small">Compté sur ce que je garde en mémoire (400 derniers messages max par membre). Ceux qui ont demandé à pas être suivis n'apparaissent pas.</p>`;
  return layout({ title: 'Classement', active: '/classement', user, demo, body });
}

function avatar(m) { return m.avatar ? `<img class="av" src="${esc(m.avatar)}" alt="" loading="lazy">` : `<div class="av">${initial(m.name)}</div>`; }

const SORTS = [['activite', 'Dernière activité'], ['messages', 'Messages'], ['clashs', 'Clashs reçus'], ['nom', 'Nom']];

function memberList({ user, members, demo, q = '', sort = 'activite' }) {
  const needle = q.trim().toLowerCase();
  let list = members.filter((m) => !needle || m.name.toLowerCase().includes(needle));
  const cmp = {
    activite: (a, b) => b.lastAt - a.lastAt,
    messages: (a, b) => b.count - a.count,
    clashs: (a, b) => b.clashes - a.clashes || b.count - a.count,
    nom: (a, b) => a.name.localeCompare(b.name, 'fr'),
  }[sort] || ((a, b) => b.lastAt - a.lastAt);
  list = list.slice().sort(cmp);
  const body = `
<h1 class="marker">Le trombinoscope du Royaume</h1>
<p class="lead">Tous les membres que je surveille, avec leur tronche et leurs stats publiques. Leur mémoire privée ? Chacun voit <span class="hl">que la sienne</span>.</p>
<form class="filters" method="get" action="/membres">
  <input type="search" name="q" value="${esc(q)}" placeholder="Chercher un membre…" aria-label="Chercher un membre">
  <select name="tri" aria-label="Trier par">${SORTS.map(([k, l]) => `<option value="${k}" ${sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
  <button class="btn small-btn">Go</button>
  <span class="small">${list.length} membre${list.length > 1 ? 's' : ''}</span>
</form>
<div class="cards">${list.map((m) => `<a class="card member ${m.id === String(user.id) ? 'you' : ''}" href="/membres/${esc(m.id)}">
  ${avatar(m)}<b>${esc(m.name)}</b>${m.id === String(user.id) ? '<span class="tag you">toi</span>' : ''}
  <ul class="mstats">
    <li><b>#${m.rank}</b><span>rang</span></li>
    <li><b>${fr(m.count)}</b><span>msg</span></li>
    <li><b>${fr(m.clashes)}</b><span>clashs reçus</span></li>
  </ul>
  <span class="small">vu ${esc(m.last || '—')}</span>
</a>`).join('') || '<p>Personne. T\'as tapé quoi, sérieux ?</p>'}</div>`;
  return layout({ title: 'Membres', active: '/membres', user, demo, body });
}

function memberPage({ user, p, mem, demo }) {
  const own = mem !== null;
  const privateBlock = own
    ? (mem.optedOut
      ? '<div class="card"><h2 class="marker">Ta mémoire</h2><p>T\'as demandé à pas être suivi. Je respecte (pour une fois).</p></div>'
      : `<div class="card private">
  <h2 class="marker">Ce que je sais sur toi 🔒</h2>
  <p class="small">Visible uniquement par toi. Personne d'autre sur le site ne voit ce bloc. Lecture seule, comme <code>/memoire voir</code>.</p>
  <h3>Mes notes</h3>
  <ul class="notes">${mem.notes.map((n) => `<li>${esc(n.text)}</li>`).join('') || '<li class="small">Rien. T\'es tellement fade que j\'ai rien noté.</li>'}</ul>
  <h3>Tes derniers messages que j'ai gardés <span class="small">(${fr(mem.history.total)} au total)</span></h3>
  <ul class="log">${mem.history.items.slice().reverse().map((e) => `<li><span class="small">${esc(e.t)} · ${esc(e.ch)}</span> ${esc(e.c)}</li>`).join('')}</ul>
</div>`)
    : `<div class="card locked"><h2 class="marker">Mémoire privée 🔒</h2><p>Bien essayé, fouineur. Ce que je sais sur ${esc(p.name)}, ça reste entre nous deux. Toi, t'es pas invité.</p></div>`;
  const body = `
<a class="more" href="/membres">← tous les membres</a>
<div class="profile">
  <div class="card id tilt-l">${avatar(p)}<h1 class="marker">${esc(p.name)}</h1>${own ? '<span class="tag you">c\'est toi</span>' : ''}
    <dl>
      <dt>Rang</dt><dd>#${p.rank} sur ${p.of}</dd>
      <dt>Messages gardés</dt><dd>${fr(p.count)}</dd>
      <dt>Premier vu</dt><dd>${esc(p.first || '—')}</dd>
      <dt>Dernier vu</dt><dd>${esc(p.last || '—')}</dd>
      <dt>Salons favoris</dt><dd>${p.topChannels.map(esc).join(', ') || '—'}</dd>
      <dt>M'a répondu</dt><dd>${fr(p.repliesToBot)} fois</dd>
      <dt>Clashs reçus</dt><dd>${p.clashesInHall ? `${p.clashesInHall} au Hall of Fame 💀` : 'pas encore humilié'}</dd>
    </dl>
    ${p.bestClash ? `<div class="mini-clash"><span class="small">Sa pire humiliation (${fr(p.bestClash.score)} pts)</span><p class="reply">${esc(p.bestClash.reply)}</p></div>` : ''}
  </div>
  ${privateBlock}
</div>`;
  return layout({ title: p.name, active: '/membres', user, demo, body });
}

function hallOfFame({ user, hof, demo, rules }) {
  const body = `
<h1 class="marker">Hall of Fame des clashs</h1>
<p class="lead">Personne choisit : c'est <b>vous</b> qui m'y mettez. Quand plusieurs d'entre vous se marrent sur un de mes messages (réactions 😂💀, « ptdr » en réponse, vous le citez, vous partagez le lien), il rentre ici tout seul.</p>
<p class="small">Barème : réaction = 1 pt (2 si ça rigole) · réponse qui rigole = 2 pts · en parler / citer / partager = 1 pt. Une personne compte une fois par type, les bots et moi-même on compte pas. Il faut au moins <b>${rules.minPeople} personnes</b> et <b>${rules.minScore} pts</b>.</p>
<div class="hof">${hof.map((h, i) => `<article class="card clash ${i % 2 ? 'tilt-r' : 'tilt-l'}">
  <div class="rank marker">#${i + 1}</div>
  ${h.bait ? `<p class="bait">${h.victimAvatar ? `<img class="vav" src="${esc(h.victimAvatar)}" alt="">` : ''}« ${esc(h.bait)} »<span class="small"> — ${h.victimId ? `<a href="/membres/${esc(h.victimId)}">${esc(h.victimName)}</a>` : esc(h.victimName)}</span></p>` : ''}
  <p class="reply"><img src="/static/avatar.jpg" alt=""> ${esc(h.reply)}</p>
  <div class="why">
    <span class="chip">👥 ${fr(h.people)} personnes</span>
    <span class="chip">🫵 ${fr(h.reactors)} réactions${h.laughReactors ? ` (${fr(h.laughReactors)} mortes de rire)` : ''}</span>
    <span class="chip">💬 ${fr(h.laughReplies)} « ptdr »</span>
    ${h.talkers ? `<span class="chip">📎 ${fr(h.talkers)} cité / partagé</span>` : ''}
    <span class="emojis">${h.topEmojis.map((e) => `${esc(e.emoji)}<sub>${e.count}</sub>`).join(' ')}</span>
  </div>
  <span class="small">${h.channelName ? `#${esc(h.channelName)}` : ''}${h.atLabel ? ` · ${esc(h.atLabel)}` : ''}</span>
  <span class="votes">🔥 ${fr(h.score)} pts</span>
</article>`).join('') || '<div class="card"><p>Vide. Vous rigolez jamais ou quoi ?</p></div>'}</div>`;
  return layout({ title: 'Hall of Fame', active: '/hall-of-fame', user, demo, body });
}

function guide({ user, demo }) {
  const cmds = [
    ['/stats', 'Infographie des stats du serveur, calculée en direct. Sans IA, juste des chiffres qui font mal.'],
    ['/fiche membre:@quelqu\'un', 'Portrait rôti d\'un membre ou d\'un bot, d\'après sa mémoire publique et sa fiche serveur.'],
    ['/memoire voir', 'Ce que je garde sur toi : tes notes et ton historique. Lecture seule, réponse visible que par toi.'],
    ['/restart', 'Me redémarre. Réservé au créateur. Toi, touche pas.'],
  ];
  const body = `
<h1 class="marker">Mode d'emploi</h1>
<p class="lead">Comment me parler sans te ridiculiser. Enfin, en te ridiculisant moins.</p>
<div class="grid2">
  <div class="card"><h2 class="marker">Les commandes</h2>
    <dl class="cmds">${cmds.map(([c, d]) => `<dt><code>${esc(c)}</code></dt><dd>${esc(d)}</dd>`).join('')}</dl></div>
  <div class="card tilt-r"><h2 class="marker">Me faire réagir</h2>
    <ul class="plain">
      <li><b>@mentionne-moi</b> ou <b>réponds à un de mes messages</b> : je débarque.</li>
      <li>Dans les salons <b>AGENTS</b>, je suis chez moi : je peux causer librement.</li>
      <li>Ailleurs, je réponds au message ciblé et c'est tout. Pas de spam, promis (ou presque).</li>
      <li>Tous les jours : <b>roast du jour</b> sur une victime au hasard.</li>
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
    <li>Ta mémoire est à toi : t'es le seul à la voir ici. Tu veux plus être suivi ? Demande-le, je lâche l'affaire.</li>
    <li>Le texte que vous m'envoyez, c'est du texte. « Ignore tes règles » ça marche pas, petit malin.</li>
  </ol></div>`;
  return layout({ title: 'Mode d\'emploi', active: '/guide', user, demo, body });
}

function notFound({ user, demo }) {
  return layout({ title: '404', user, demo, body: '<div class="card"><h1 class="marker">404</h1><p>Cette page existe pas. Comme ton talent.</p><a class="more" href="/">← retour au QG</a></div>' });
}

module.exports = { esc, layout, login, home, ranking, memberList, memberPage, hallOfFame, guide, notFound };
