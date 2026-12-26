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

function href({ periode, jeu, joueur }, over = {}) {
  const s = { periode, jeu, joueur, ...over };
  const q = new URLSearchParams();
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
const tiles = (list) => `<dl class="st-tiles">${list.map(([label, value, cls = '']) => `<div><dt>${label}</dt><dd class="${cls.trim()}">${value}</dd></div>`).join('')}</dl>`;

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

function casinoStats({ user, demo, stats, money: eco, periode, jeu, joueur, name, rev }) {
  const at = { periode, jeu, joueur };
  const who = (id) => `<a href="${esc(href(at, { joueur: id }))}">${esc(name(id))}</a>`;
  const player = (id) => c(who(id), name(id));
  const t = stats.total;
  const chip = (label, url, on) => `<a class="chip${on ? ' on' : ''}" href="${esc(url)}"${on ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
  const periods = `<nav class="chips" aria-label="Période">${Object.entries(PERIODS).map(([k, [label]]) => chip(label, href(at, { periode: k }), k === periode)).join('')}</nav>`;
  const games = `<nav class="chips" aria-label="Jeu">${chip('Tous les jeux', href(at, { jeu: null }), !jeu)}${Object.entries(STAT_GAMES).map(([k, label]) => chip(label, href(at, { jeu: k }), k === jeu)).join('')}</nav>`;
  const since = stats.journal.since ? `depuis le ${clock(stats.journal.since)}` : 'à partir de la prochaine partie';
  const scope = periode === 'tout'
    ? `Totaux depuis le début des bilans. Dates, heures, séries, records, plus grosses mises et pertes : ${since}. Casse et duels misés : ${since}.`
    : `Parties datées, gardées ${since}.`;

  const summary = tiles([
    [joueur ? 'Bilan du joueur' : 'Gain de la banque', signed(joueur ? -t.bank : t.bank), tone(joueur ? -t.bank : t.bank)],
    ['Total misé', fr(t.bet)], ['Parties', fr(t.games)], ...(joueur ? [] : [['Joueurs', fr(t.players)]]),
    ['Part rendue', pct(t.rtp)], ['Parties gagnées', pct(t.rate)], ['Mise moyenne', fr(t.avg)], ['Plus grosse mise', fr(t.maxBet)],
    ['Plus gros gain', signed(t.best), tone(t.best)], ['Plus grosse perte', signed(t.worst), tone(t.worst)], ['Meilleur multiplicateur', mult(t.mult)],
    ['Jackpots tombés', `${fr(t.jackpots)} · ${fr(t.jackpot)}`],
  ]);

  const perGame = table(['Jeu', 'Parties', 'Joueurs', 'Misé', 'Mise moy.', 'Banque', 'Rendu', 'Attendu', 'Gagnées', 'Perdues', 'Gagné', 'Perdu', 'Plus gros gain', 'Plus grosse perte', 'Plus grosse mise', 'Meilleur ×', 'Jackpots'],
    stats.games.map((g) => [
      c(`<a href="${esc(href(at, { jeu: g.game }))}">${esc(gameName(g.game))}</a>`, gameName(g.game)), n(g.games), n(g.players), n(g.bet), n(g.avg), money(g.bank),
      c(pct(g.rtp), g.rtp), c(economy.RETURNS[g.game] ? pct(economy.RETURNS[g.game] / 100) : '—', economy.RETURNS[g.game] || 0), c(pct(g.rate), g.rate), c(pct(g.rate == null ? null : 1 - g.rate), g.rate == null ? -1 : 1 - g.rate), n(g.won), n(g.lost),
      money(g.best), money(g.worst), n(g.maxBet), c(mult(g.mult), g.mult), c(g.jackpots ? `${fr(g.jackpots)} · ${fr(g.jackpot)}` : '—', g.jackpot),
    ]));

  const perPlayer = joueur ? '' : card('Par joueur', table(['Joueur', 'Solde', 'Parties', 'Misé', 'Mise moy.', 'Bilan', 'Rendu', 'Gagnées', 'Perdues', 'Gagné', 'Perdu', 'Plus gros gain', 'Plus grosse perte', 'Plus grosse mise', 'Meilleur ×', 'Victoires d’affilée', 'Défaites d’affilée', 'Jeu préféré', 'Jackpots', 'Série quotidien', 'Dernière partie'],
    stats.players.map((p) => [
      player(p.id), c(eco.balances[p.id] == null ? '—' : fr(eco.balances[p.id]), eco.balances[p.id] ?? -1), n(p.games), n(p.bet), n(p.avg), money(-p.bank),
      c(pct(p.rtp), p.rtp), c(pct(p.rate), p.rate), c(pct(p.rate == null ? null : 1 - p.rate), p.rate == null ? -1 : 1 - p.rate), n(p.won), n(p.lost), money(p.best), money(p.worst), n(p.maxBet), c(mult(p.mult), p.mult), n(p.winRun), n(p.lossRun),
      c(p.favorite ? esc(gameName(p.favorite)) : '—', p.favorite || ''), c(p.jackpots ? `${fr(p.jackpots)} · ${fr(p.jackpot)}` : '—', p.jackpot), n(eco.streaks[p.id] || 0), c(clock(p.last), p.last),
    ])), 'Touche un titre de colonne pour trier, un nom pour voir sa fiche.');

  const days = stats.days;
  const charts = stats.journal.games ? `<div class="st-grid">
${card(joueur ? 'Bilan du joueur par jour' : 'Gain de la banque par jour', bars(days.map((d) => ({ label: frDay(d.day), value: joueur ? -d.bank : d.bank, title: `${frDay(d.day)} : ${signed(joueur ? -d.bank : d.bank)} · ${fr(d.games)} parties · ${fr(d.bet)} misés` })), { sign: true }))}
${card('Parties par jour', bars(days.map((d) => ({ label: frDay(d.day), value: d.games, title: `${frDay(d.day)} : ${fr(d.games)} parties · ${fr(d.players)} joueurs · ${fr(d.bet)} misés` }))))}
${card('Parties par heure (Paris)', bars(stats.hours.map((h, i) => ({ label: `${i}h`, value: h.games, title: `${i} h : ${fr(h.games)} parties · ${fr(h.bet)} misés · banque ${signed(h.bank)}` }))))}
${card('Parties par jour de la semaine', bars(stats.weekdays.map((d) => ({ label: d.label, value: d.games, title: `${d.label} : ${fr(d.games)} parties · ${fr(d.bet)} misés · banque ${signed(d.bank)}` }))))}
</div>
${card('Par taille de mise', table(['Mise', 'Parties', 'Misé', 'Gain de la banque'], stats.bets.filter((b) => b.games).map((b) => [c(b.label), n(b.games), n(b.bet), money(b.bank)])))}
${card('Jour par jour', table(['Jour', 'Parties', 'Joueurs', 'Misé', joueur ? 'Bilan' : 'Gain de la banque'], [...days].reverse().filter((d) => d.games).map((d) => [c(frDay(d.day), d.day), n(d.games), n(d.players), n(d.bet), money(joueur ? -d.bank : d.bank)])))}` : '';

  const list = (entries) => table(['Joueur', 'Résultat', '×', 'Mise', 'Jeu', 'Quand'], entries.map((e) => [
    player(e.id), money(e.p - e.b), c(mult(e.m), e.m || 0), n(e.b), c(esc(gameName(e.g)), e.g), c(clock(e.t), e.t),
  ]));
  const records = stats.journal.games ? `<div class="st-grid">
${card('Plus gros gains', list(stats.records.wins))}${card('Plus grosses pertes', list(stats.records.losses))}
${card('Plus grosses mises', list(stats.records.stakes))}${card('Meilleurs multiplicateurs', list(stats.records.mults))}</div>
${card(`Les ${stats.last.length} dernières parties`, list(stats.last))}` : '';

  const bank = joueur ? tiles([['Solde', eco.balances[joueur] == null ? '—' : fr(eco.balances[joueur])], ['Série quotidien', fr(eco.streaks[joueur] || 0)]]) : card('Argent du Royaume, maintenant', tiles([
    ['Banque', eco.known ? fr(eco.bank) : '—'], ['Chez les joueurs', eco.known ? fr(eco.money) : '—'], ['Comptes', fr(eco.accounts)], ['Mises en jeu', fr(eco.pending)],
    ['Encaissé aujourd’hui', signed(eco.day.in), tone(eco.day.in)], ['Payé aujourd’hui', signed(-eco.day.out), tone(-eco.day.out)], ['Dont récompenses', fr(eco.day.gifts)], ['Quotidiens pris', fr(eco.dailies)],
    ['Prêts en cours', `${fr(eco.loans)} · ${fr(eco.owed)}`], ['En prison', fr(eco.jailed)], ['Titres achetés', `${fr(eco.titles)} · ${fr(eco.titlesSpent)}`],
    ...eco.jackpots.map((j) => [esc(j.name), fr(j.amount)]),
  ]), 'Ces montants ne suivent pas les filtres.');
  const events = joueur || jeu ? '' : `<div class="st-grid">
${card('Derniers jackpots', table(['Quand', 'Joueur', 'Jeu', 'Montant'], eco.jackpotWins.map((w) => [c(clock(w.at), w.at), player(w.id), c(esc(gameName(w.game))), n(w.amount)]), 'Aucun jackpot tombé.'))}
${card('Derniers casses', table(['Quand', 'Chef', 'Équipe', 'Résultat'], eco.heists.map((h) => [c(clock(h.at), h.at), player(h.id), n(h.team), money(h.success ? h.amount : -h.amount)]), 'Aucun casse.'))}</div>`;

  const body = `<div class="st-page" data-rev="${esc(rev)}">
<header class="st-head"><h1>Stats du casino</h1>${adminTabs('casino')}</header>
${periods}${games}
${joueur ? `<p class="st-who"><strong>${esc(name(joueur))}</strong> <a href="${esc(href(at, { joueur: null }))}">Voir tout le monde</a></p>` : ''}
<p class="small">${esc(scope)}</p>
${summary}
${card('Parties, victoires et défaites par jeu', winLoss(t, stats.games, gameName), 'Une égalité au blackjack compte avec les perdues.')}
${card('Par jeu, en détail', perGame)}
${perPlayer}
${jeu ? '' : giftCards(stats.gifts, { who, player: joueur, only: Boolean(joueur) })}
${charts}
${records}
${bank}
${events}
</div>`;
  return layout({ title: 'Stats du casino', active: '/admin/logs', user, demo, body });
}

// Les deux pages du créateur : le journal du pont et les stats du casino.
function adminTabs(on) {
  return `<nav class="tabs st-tabs" aria-label="Pages d’administration">${[['logs', 'Journal'], ['casino', 'Stats du casino']].map(([k, label]) => `<a class="tab${k === on ? ' on' : ''}" href="/admin/${k}"${k === on ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
}

module.exports = { casinoStats, adminTabs, PERIODS, STAT_GAMES };
