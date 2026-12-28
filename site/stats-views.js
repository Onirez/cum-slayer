'use strict';

/**
 * Page des stats du casino (/admin/casino, créateur et admins du site ; demandée par le créateur le 25 déc. 2026). Les calculs sont
 * dans src/casino_stats.js ; ici, seulement l'affichage. Tout texte variable est échappé.
 */

const economy = require('../src/economy');
const { GAMES, esc, fr, layout } = require('./shell');

const PERIODS = { '24h': ['24 h', 86_400_000], '7j': ['7 jours', 7 * 86_400_000], '30j': ['30 jours', 30 * 86_400_000], tout: ['Tout', 0] };
const STAT_GAMES = { ...Object.fromEntries(Object.keys(economy.CASINO).map((k) => [k, GAMES[k][0]])), casse: 'Casse', duel: 'Duels misés' };
const gameName = (g) => STAT_GAMES[g] || g;

const signed = (n) => (n > 0 ? `+${fr(n)}` : n < 0 ? `−${fr(-n)}` : '0');
const tone = (n) => (n > 0 ? ' up' : n < 0 ? ' down' : '');
const pct = (x) => (x == null ? '—' : `${(x * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
const mult = (m) => (m ? `×${m.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}` : '—');
const clock = (t) => (t ? new Date(t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const frDay = (day) => day.slice(5).split('-').reverse().join('/');

// Les vues de la page, une à la fois (refonte demandée par le créateur le 28 déc. 2026).
const VIEWS = { resume: 'Résumé', jeux: 'Jeux', joueurs: 'Joueurs', activite: 'Activité', records: 'Records', dons: 'Dons', royaume: 'Royaume' };
const TOP = 6;

function href({ vue, periode, jeu, joueur }, over = {}) {
  const s = { vue, periode, jeu, joueur, ...over };
  const q = new URLSearchParams();
  if (s.vue && s.vue !== 'resume') q.set('vue', s.vue);
  if (s.periode && s.periode !== 'tout') q.set('periode', s.periode);
  if (s.jeu) q.set('jeu', s.jeu);
  if (s.joueur) q.set('joueur', s.joueur);
  return `/admin/casino${q.size ? `?${q}` : ''}`;
}

// Cellule : texte affiché, et la valeur qui sert au tri.
const c = (text, value = null, cls = '') => ({ text, value, cls });
const n = (v) => c(fr(v), v);
const money = (v) => c(signed(v), v, tone(v));
// Table triable au clic sur un titre (site/public/site.js) ; elle défile dans son cadre, pas la page.
function table(heads, rows, empty = 'Rien sur cette période.') {
  if (!rows.length) return `<p class="small">${empty}</p>`;
  return `<div class="st-scroll"><table class="tab-list st-table" data-sortable>
<thead><tr>${heads.map((h) => `<th scope="col"><button type="button">${h}</button></th>`).join('')}</tr></thead>
<tbody>${rows.map((r) => `<tr>${r.map((cell) => `<td class="${cell.cls.trim()}"${cell.value == null ? '' : ` data-v="${esc(cell.value)}"`}>${cell.text}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const card = (title, body, note = '') => `<section class="card st-card"><h2>${title}</h2>${note ? `<p class="small">${note}</p>` : ''}${body}</section>`;
const tiles = (list, cls = '') => `<dl class="st-tiles${cls}">${list.map(([label, value, cls = '']) => `<div><dt>${label}</dt><dd class="${cls.trim()}">${value}</dd></div>`).join('')}</dl>`;

// Détail replié : ouvert, il le reste quand la page se met à jour (site.js).
const more = (title, body) => `<details class="st-more"><summary>${title}</summary>${body}</details>`;
// Classement en barres horizontales : [{ name (HTML), value, text, cls }].
function ranking(rows, empty = 'Personne sur cette période.') {
  if (!rows.length) return `<p class="small">${empty}</p>`;
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  return `<ol class="st-rank">${rows.map((r) => `<li><span>${r.name}</span><b class="${r.cls.trim()}">${r.text}</b><i class="${r.cls.trim()}" style="width:${Math.max(2, Math.round((Math.abs(r.value) / max) * 100))}%"></i></li>`).join('')}</ol>`;
}

// Barres verticales d'une seule mesure. signe : au-dessus de la ligne ce que la banque gagne, en dessous ce qu'elle perd.
function bars(items, { sign = false } = {}) {
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
  const cols = items.map((i) => {
    const size = i.value ? Math.max(2, Math.round((Math.abs(i.value) / max) * 100)) : 0;
    const bar = `<i style="height:${size}%"></i>`;
    return `<li title="${esc(i.title)}"><span class="st-up">${sign && i.value < 0 ? '' : bar}</span>${sign ? `<span class="st-down">${i.value < 0 ? bar : ''}</span>` : ''}<small>${esc(i.label)}</small></li>`;
  }).join('');
  return `<ol class="st-bars${sign ? ' signed' : ''}${items.length <= 10 ? ' few' : ''}" aria-label="Maximum ${fr(max)}">${cols}</ol><p class="small st-max">Plus haute barre : ${fr(max)}</p>`;
}

// Parties, gagnées et perdues de chaque jeu, en barre. Le % porte sur les parties dont l'issue est gardée (seen).
function winLoss(total, games, label) {
  const row = (name, s) => {
    const lost = s.seen - s.wins;
    const bar = s.seen ? `<span class="st-wl" aria-hidden="true"><i class="w" style="flex-grow:${s.wins}"></i><i class="l" style="flex-grow:${lost}"></i></span>
<p><b class="up">${pct(s.rate)} gagnées</b> (${fr(s.wins)}) · <b class="down">${pct(1 - s.rate)} perdues</b> (${fr(lost)})</p>` : '<p class="small">Issue pas encore comptée.</p>';
    return `<li><p><strong>${name}</strong><span>${fr(s.games)} partie${s.games > 1 ? 's' : ''}</span></p>${bar}</li>`;
  };
  if (!total.games) return '<p class="small">Rien sur cette période.</p>';
  return `<ul class="st-wls">${games.length > 1 ? row('Tous les jeux', total) : ''}${games.map((g) => row(label(g.game), g)).join('')}</ul>`;
}
// Dons entre membres : /roy donner et /pay.
function giftCards(gifts, { who, player, only }) {
  if (!gifts.count) return card('Dons de ROY', '<p class="small">Aucun don sur cette période.</p>');
  const c2 = (id) => c(who(id), id);
  const rank = (rows, key, head) => table([head, 'Total', 'Dons', 'Plus gros'], rows.map((r) => [c2(r[key]), n(r.total), n(r.count), n(r.max)]));
  const summary = tiles(only ? [['Donné', fr(gifts.given)], ['Reçu', fr(gifts.received)], ['Nombre de dons', fr(gifts.count)], ['Plus gros don', fr(gifts.biggest)]]
    : [['Total donné', fr(gifts.total)], ['Nombre de dons', fr(gifts.count)], ['Don moyen', fr(gifts.avg)], ['Plus gros don', fr(gifts.biggest)]]);
  return `${card('Dons de ROY', summary, `Dons du Royaume (ici avec /roy donner et /pay, et sur les autres sites), depuis le ${clock(gifts.since)}.${player ? ' Ceux de ce joueur, donnés ou reçus.' : ''}`)}
<div class="st-grid">${card('Ceux qui donnent le plus', rank(gifts.givers, 'from', 'Donneur'))}${card('Ceux qui reçoivent le plus', rank(gifts.receivers, 'to', 'Receveur'))}
${card('De qui à qui', table(['Donneur', 'Receveur', 'Total', 'Dons'], gifts.pairs.map((r) => [c2(r.from), c2(r.to), n(r.total), n(r.count)])))}
${card('Derniers dons', table(['Donneur', 'Receveur', 'Montant', 'Quand'], gifts.last.map((g) => [c2(g.from), c2(g.to), n(g.n), c(clock(g.t), g.t)])))}</div>`;
}

// Une carte par jeu : ce que la banque y gagne d'abord, puis le volume et la part rendue face à l'attendue.
function gameCards(games, at) {
  if (!games.length) return '<p class="small">Rien sur cette période.</p>';
  return `<ul class="st-games">${games.map((g) => {
    const want = economy.RETURNS[g.game];
    const line = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
    return `<li><a href="${esc(href(at, { jeu: g.game, vue: 'resume' }))}"><span class="st-game"><strong>${esc(gameName(g.game))}</strong><small>${fr(g.games)} partie${g.games > 1 ? 's' : ''} · ${fr(g.players)} joueur${g.players > 1 ? 's' : ''}</small></span>
<b class="st-big${tone(g.bank)}">${signed(g.bank)}</b><small>pour la banque</small>
<dl>${line('Misé', fr(g.bet))}${line('Rendu', `${pct(g.rtp)}${want ? ` <small>attendu ${pct(want / 100)}</small>` : ''}`)}${line('Gagnées', pct(g.rate))}${line('Meilleur ×', mult(g.mult))}</dl></a></li>`;
  }).join('')}</ul>`;
}

function casinoStats({ user, demo, stats, money: eco, periode, jeu, joueur, vue, name, rev }) {
  // Le Royaume ne se filtre pas par joueur, les dons pas par jeu : ces vues disparaissent alors.
  const views = Object.entries(VIEWS).filter(([k]) => !(k === 'royaume' && joueur) && !(k === 'dons' && jeu) && !(k === 'joueurs' && joueur));
  const view = views.some(([k]) => k === vue) ? vue : 'resume';
  const at = { vue: view, periode, jeu, joueur };
  const who = (id) => `<a href="${esc(href(at, { joueur: id, vue: 'resume' }))}">${esc(name(id))}</a>`;
  const player = (id) => c(who(id), name(id));
  const t = stats.total;
  const days = stats.days;
  const chip = (label, url, on) => `<a class="chip${on ? ' on' : ''}" href="${esc(url)}"${on ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
  const periods = `<nav class="chips st-row" aria-label="Période">${Object.entries(PERIODS).map(([k, [label]]) => chip(label, href(at, { periode: k }), k === periode)).join('')}</nav>`;
  const games = `<nav class="chips st-row" aria-label="Jeu">${chip('Tous les jeux', href(at, { jeu: null }), !jeu)}${Object.entries(STAT_GAMES).map(([k, label]) => chip(label, href(at, { jeu: k }), k === jeu)).join('')}</nav>`;
  const tabs = `<nav class="tabs st-views" aria-label="Vues">${views.map(([k, label]) => `<a class="tab${k === view ? ' on' : ''}" href="${esc(href(at, { vue: k }))}"${k === view ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  const since = stats.journal.since ? `depuis le ${clock(stats.journal.since)}` : 'à partir de la prochaine partie';
  const scope = periode === 'tout'
    ? `Totaux depuis le début des bilans. Dates, heures, séries, records, plus grosses mises et pertes : ${since}. Casse et duels misés : ${since}.`
    : `Parties datées, gardées ${since}.`;
  const dated = (body) => (stats.journal.games ? body : '<p class="small">Aucune partie datée sur cette période.</p>');
  const bankDays = () => card(joueur ? 'Bilan du joueur par jour' : 'Gain de la banque par jour', dated(bars(days.map((d) => ({ label: frDay(d.day), value: joueur ? -d.bank : d.bank, title: `${frDay(d.day)} : ${signed(joueur ? -d.bank : d.bank)} · ${fr(d.games)} parties · ${fr(d.bet)} misés` })), { sign: true })));

  const hero = joueur ? -t.bank : t.bank;
  const summary = () => {
    const main = `<div class="st-hero">
<div class="st-main${tone(hero)}"><span>${joueur ? 'Bilan du joueur' : 'Gain de la banque'}</span><strong>${signed(hero)}</strong></div>
${tiles([['Total misé', fr(t.bet)], ['Parties', fr(t.games)], ...(joueur ? [['Solde', eco.balances[joueur] == null ? '—' : fr(eco.balances[joueur])], ['Série quotidien', fr(eco.streaks[joueur] || 0)]] : [['Joueurs', fr(t.players)], ['Part rendue', pct(t.rtp)]])])}</div>`;
    const detail = tiles([
      ...(joueur ? [['Part rendue', pct(t.rtp)]] : []), ['Parties gagnées', pct(t.rate)], ['Mise moyenne', fr(t.avg)], ['Plus grosse mise', fr(t.maxBet)],
      ['Plus gros gain', signed(t.best), tone(t.best)], ['Plus grosse perte', signed(t.worst), tone(t.worst)], ['Meilleur multiplicateur', mult(t.mult)],
      ['Jackpots tombés', `${fr(t.jackpots)} · ${fr(t.jackpot)}`],
    ], ' st-flow'); // la dernière tuile ne reste pas seule sur sa ligne
    // Qui gagne, qui perd : le bilan de chaque joueur, côté joueur.
    const net = (list) => ranking(list.map((p) => ({ name: who(p.id), value: -p.bank, text: signed(-p.bank), cls: tone(-p.bank) })));
    const sides = joueur ? '' : `<div class="st-grid">
${card('Ceux qui gagnent', net(stats.players.filter((p) => p.bank < 0).sort((a, b) => a.bank - b.bank).slice(0, TOP)))}
${card('Ceux qui perdent', net(stats.players.filter((p) => p.bank > 0).sort((a, b) => b.bank - a.bank).slice(0, TOP)))}</div>`;
    return `${main}${detail}${bankDays()}${sides}
${card('Victoires et défaites par jeu', winLoss(t, stats.games, gameName), 'Une égalité au blackjack compte avec les perdues.')}`;
  };

  const perGame = () => table(['Jeu', 'Parties', 'Joueurs', 'Misé', 'Mise moy.', 'Banque', 'Rendu', 'Attendu', 'Gagnées', 'Perdues', 'Gagné', 'Perdu', 'Plus gros gain', 'Plus grosse perte', 'Plus grosse mise', 'Meilleur ×', 'Jackpots'],
    stats.games.map((g) => [
      c(`<a href="${esc(href(at, { jeu: g.game, vue: 'resume' }))}">${esc(gameName(g.game))}</a>`, gameName(g.game)), n(g.games), n(g.players), n(g.bet), n(g.avg), money(g.bank),
      c(pct(g.rtp), g.rtp), c(economy.RETURNS[g.game] ? pct(economy.RETURNS[g.game] / 100) : '—', economy.RETURNS[g.game] || 0), c(pct(g.rate), g.rate), c(pct(g.rate == null ? null : 1 - g.rate), g.rate == null ? -1 : 1 - g.rate), n(g.won), n(g.lost),
      money(g.best), money(g.worst), n(g.maxBet), c(mult(g.mult), g.mult), c(g.jackpots ? `${fr(g.jackpots)} · ${fr(g.jackpot)}` : '—', g.jackpot),
    ]));

  const perPlayer = () => {
    const balance = (p) => c(eco.balances[p.id] == null ? '—' : fr(eco.balances[p.id]), eco.balances[p.id] ?? -1);
    const short = table(['Joueur', 'Bilan', 'Solde', 'Parties', 'Misé', 'Rendu', 'Jeu préféré', 'Dernière partie'],
      stats.players.map((p) => [player(p.id), money(-p.bank), balance(p), n(p.games), n(p.bet), c(pct(p.rtp), p.rtp), c(p.favorite ? esc(gameName(p.favorite)) : '—', p.favorite || ''), c(clock(p.last), p.last)]));
    const all = table(['Joueur', 'Mise moy.', 'Gagnées', 'Perdues', 'Gagné', 'Perdu', 'Plus gros gain', 'Plus grosse perte', 'Plus grosse mise', 'Meilleur ×', 'Victoires d’affilée', 'Défaites d’affilée', 'Jackpots', 'Série quotidien'],
      stats.players.map((p) => [
        player(p.id), n(p.avg), c(pct(p.rate), p.rate), c(pct(p.rate == null ? null : 1 - p.rate), p.rate == null ? -1 : 1 - p.rate), n(p.won), n(p.lost), money(p.best), money(p.worst), n(p.maxBet), c(mult(p.mult), p.mult), n(p.winRun), n(p.lossRun),
        c(p.jackpots ? `${fr(p.jackpots)} · ${fr(p.jackpot)}` : '—', p.jackpot), n(eco.streaks[p.id] || 0),
      ]));
    return card('Par joueur', `${short}${stats.players.length ? more('Toutes les statistiques', all) : ''}`, 'Touche un titre de colonne pour trier, un nom pour voir sa fiche.');
  };

  const activity = () => dated(`${bankDays()}<div class="st-grid">
${card('Parties par jour', bars(days.map((d) => ({ label: frDay(d.day), value: d.games, title: `${frDay(d.day)} : ${fr(d.games)} parties · ${fr(d.players)} joueurs · ${fr(d.bet)} misés` }))))}
${card('Parties par heure (Paris)', bars(stats.hours.map((h, i) => ({ label: `${i}h`, value: h.games, title: `${i} h : ${fr(h.games)} parties · ${fr(h.bet)} misés · banque ${signed(h.bank)}` }))))}
${card('Parties par jour de la semaine', bars(stats.weekdays.map((d) => ({ label: d.label, value: d.games, title: `${d.label} : ${fr(d.games)} parties · ${fr(d.bet)} misés · banque ${signed(d.bank)}` }))))}
${card('Par taille de mise', table(['Mise', 'Parties', 'Misé', 'Banque'], stats.bets.filter((b) => b.games).map((b) => [c(b.label), n(b.games), n(b.bet), money(b.bank)])))}
</div>
${card('Jour par jour', table(['Jour', 'Parties', 'Joueurs', 'Misé', joueur ? 'Bilan' : 'Gain de la banque'], [...days].reverse().filter((d) => d.games).map((d) => [c(frDay(d.day), d.day), n(d.games), n(d.players), n(d.bet), money(joueur ? -d.bank : d.bank)])))}`);

  const list = (entries) => table(['Joueur', 'Résultat', '×', 'Mise', 'Jeu', 'Quand'], entries.map((e) => [
    player(e.id), money(e.p - e.b), c(mult(e.m), e.m || 0), n(e.b), c(esc(gameName(e.g)), e.g), c(clock(e.t), e.t),
  ]));
  const records = () => dated(`<div class="st-grid">
${card('Plus gros gains', list(stats.records.wins))}${card('Plus grosses pertes', list(stats.records.losses))}
${card('Plus grosses mises', list(stats.records.stakes))}${card('Meilleurs multiplicateurs', list(stats.records.mults))}</div>
${card(`Les ${stats.last.length} dernières parties`, list(stats.last))}`);

  const realm = () => `<p class="small">Ces montants sont ceux de maintenant : ils ne suivent pas les filtres.</p>
${card('L’argent', tiles([['Banque', eco.known ? fr(eco.bank) : '—'], ['Chez les joueurs', eco.known ? fr(eco.money) : '—'], ['Comptes', fr(eco.accounts)], ['Mises en jeu', fr(eco.pending)], ...eco.jackpots.map((j) => [esc(j.name), fr(j.amount)])]))}
${card('Aujourd’hui', tiles([['Encaissé', signed(eco.day.in), tone(eco.day.in)], ['Payé', signed(-eco.day.out), tone(-eco.day.out)], ['Dont récompenses', fr(eco.day.gifts)], ['Quotidiens pris', fr(eco.dailies)]]))}
${card('Prêts, prison et boutique', tiles([['Prêts en cours', `${fr(eco.loans)} · ${fr(eco.owed)}`], ['En prison', fr(eco.jailed)], ['Titres achetés', `${fr(eco.titles)} · ${fr(eco.titlesSpent)}`]]))}
<div class="st-grid">
${card('Derniers jackpots', table(['Quand', 'Joueur', 'Jeu', 'Montant'], eco.jackpotWins.map((w) => [c(clock(w.at), w.at), player(w.id), c(esc(gameName(w.game))), n(w.amount)]), 'Aucun jackpot tombé.'))}
${card('Derniers casses', table(['Quand', 'Chef', 'Équipe', 'Résultat'], eco.heists.map((h) => [c(clock(h.at), h.at), player(h.id), n(h.team), money(h.success ? h.amount : -h.amount)]), 'Aucun casse.'))}</div>`;

  const content = {
    resume: summary,
    jeux: () => `${gameCards(stats.games, at)}${stats.games.length ? card('En détail', more('Toutes les colonnes', perGame())) : ''}`,
    joueurs: perPlayer,
    activite: activity,
    records,
    dons: () => giftCards(stats.gifts, { who, player: joueur, only: Boolean(joueur) }),
    royaume: realm,
  }[view]();

  const body = `<div class="st-page" data-rev="${esc(rev)}">
<header class="st-head"><h1>Stats du casino</h1>${adminTabs('casino')}</header>
<div class="st-filters">${periods}${games}</div>
${joueur ? `<p class="st-who"><strong>${esc(name(joueur))}</strong> <a href="${esc(href(at, { joueur: null }))}">✕ Voir tout le monde</a></p>` : ''}
${tabs}
${content}
<p class="small st-scope">${esc(scope)}</p>
</div>`;
  return layout({ title: 'Stats du casino', active: '/admin/logs', user, demo, body });
}

// Les deux pages du créateur : le journal du pont et les stats du casino.
function adminTabs(on) {
  return `<nav class="tabs st-tabs" aria-label="Pages d’administration">${[['logs', 'Journal'], ['casino', 'Stats du casino']].map(([k, label]) => `<a class="tab${k === on ? ' on' : ''}" href="/admin/${k}"${k === on ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
}

module.exports = { casinoStats, adminTabs, PERIODS, STAT_GAMES, VIEWS };
