'use strict';
// Jeux par la conversation (demandé par le créateur le 22 déc. 2026) : quand un message parle de jeux ou de ROY, le payload
// de la routine reçoit un champ `games` (règles, stats réelles de l'auteur et des membres mentionnés, classements), et la
// routine peut lancer un jeu en ajoutant `"game": { "name": …, …options }` à son act.sh. Le pont (slash_games.js chatGame)
// lance alors la commande comme si l'auteur du message déclencheur l'avait tapée, avec les mêmes contrôles et refus.
// Ici : le texte, les données et la lecture des options, sans Discord.
const config = require('./config');
const economy = require('./economy');
const duel = require('./duel');
const echecs = require('./echecs');
const puissance4 = require('./puissance4');
const ranked = require('./ranked');
const partyScores = require('./party_scores');
const blackjack = require('./blackjack');
const mines = require('./mines');
const cascade = require('./cascade');
const dice = require('./dice');
const slots = require('./slots');
const pont = require('./pont');
const poulet = require('./poulet');
const hilo = require('./hilo');
const baccarat = require('./baccarat');
const crash = require('./crash');
const roulette = require('./roulette');
const poker = require('./poker');
const chaos = require('./chaos');
const reflexe = require('./reflexe');
const quiadit = require('./quiadit');
const braquage = require('./braquage');
const casse = require('./casse');
const jackpots = require('./jackpots');
const stakes = require('./duel_stakes');
const bourse = require('./bourse');

const fmt = economy.fmt;
const plain = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const stamp = (ms) => (ms ? `<t:${Math.floor(ms / 1000)}:R>` : null);

// Le message parle de jeux, de ROY ou de classements (texte sans accents). « cum », l'ancienne monnaie, est aussi le nom du bot :
// il ne compte que précédé de « $ » ou d'un mot comme « mes », « de », « combien ».
const TOPIC_RE = /\broys?\b|\bbourses?\b|cumcoin|\bcours\b.*\b(?:monte|baisse|descend)|\binvest\w*|\$\s?cum|\b(?:mes|tes|ses|nos|vos|leurs?|de|des|du|en|combien)\s+(?:de\s+)?cums?\b|\b(?:jeux?|jou(?:e|er|es|ons|ez)|partie|parties|games?|blackjack|black jack|bj|cascade|plinko|dice|billes?|slots?|machines? a sous|rouleaux|mines?|pont|vitres?|poulets?|baccarat|hi ?-?lo|plus haut|plus bas|crash|fusee|roulette|poker|hold ?em|chaos|uno|reflexe|qui[ -]a[ -]dit|duels?|pfc|pierre[ -]feuille|echecs?|puissance ?4|p4|braqu\w*|(?:un|le|du|des) casses?|coffre|prison|solde|thunes?|classements?|elo|jackpots?|cagnottes?|rangs?|stats?|statistiques?|scores?|mise[rs]?|pari\w*|casino|quotidien|daily|saisons?|palmares|jetons?|riches?)\b/;
const wantsGames = (text) => TOPIC_RE.test(plain(text));

// ---------- règles (chiffres tirés des modules) ----------
const range = (g) => `${g.MIN_BET} à ${fmt(g.MAX_BET)} ${economy.UNIT}, 0 = pour le fun`;
// Gains et mise des trois jeux à deux.
const VERSUS = `Gains entre membres : victoire ${ranked.BASE.win}, nulle ${ranked.BASE.draw}, défaite ${ranked.BASE.loss} ${economy.UNIT} (${ranked.DAILY_CAP} par jour max, ${ranked.PAIR_PER_DAY} parties récompensées par jour, par jeu et par duo). Mise facultative (option mise, ${stakes.MIN} à ${fmt(stakes.MAX)} ${economy.UNIT}) : même mise chacun, le pot au gagnant ; nulle, refus ou défi expiré : mises rendues.`;
const RULES = {
  ...(config.siteOn() ? { site: `Casino aussi sur le site, ${config.siteBaseUrl()}/casino (connexion avec Discord, même solde) : blackjack, roulette, baccarat, mines, pont, Poulet Pressé, plus haut ou plus bas, crash, cascade, dice, poker, Chaos, casse, machines à sous, pierre-feuille-ciseaux, échecs et puissance 4. Jeux à plusieurs : mêmes parties des deux côtés, affichées dans le salon du casino. Braquage, dons et boutique : seulement sur Discord.` } : {}),
  roy: `ROY : la monnaie du Royaume, commune à tous ses jeux (${config.royApiUrl()}), sans aucune valeur réelle ; elle remplace les $CUM depuis décembre 2026. Personne n'en crée : tout vient de la banque du Royaume ou d'un autre membre. Miser demande un compte ROY : se connecter une fois avec Discord sur ce site. Récompenses de la banque, réduites quand elle a moins de ${fmt(economy.RICH_BANK)} : /roy quotidien donne ${economy.DAILY} par jour (minuit, heure de Paris), ${economy.TALK} par message en parlant (une fois par minute, ${economy.TALK_DAILY_CAP} par jour). /roy solde (avec le bilan casino), /roy classement, /pay ou /roy donner (don à un membre), /roy braqueurs et /roy casino jeu (classements), /roy stats membre (par jeu de casino : parties gagnées, gains, pertes, part des mises rendue ; sans membre, tout le serveur), /roy boutique et /roy titre choix (titres à acheter, affichés à côté du nom ; ${economy.TITLES.map((t) => `${t.label} ${fmt(t.price)}`).join(', ')}, et ${economy.CUSTOM_TITLE.label} ${fmt(economy.CUSTOM_TITLE.price)} avec son propre texte, option texte, ${economy.CUSTOM_MAX} caractères, unique, changeable gratuitement ; ~950 par jour avec le quotidien et les messages ). Série de quotidiens : +${economy.STREAK_STEP} par jour de suite, jusqu'à +${economy.STREAK_MAX} en plus ; un jour raté et la série repart à zéro, sauf avec un joker de série (/roy joker, ${fmt(economy.JOKER_PRICE)}, un à la fois, sauve un seul jour raté). Caution (/roy caution membre) : ${economy.BAIL} par heure de prison restante, payés à la banque par un autre membre libre. Titres de /casse, jamais vendus : ${economy.EARNED.map((t) => `${t.label} (${t.need} ${t.unit})`).join(', ')}. Prêt de la banque (/roy pret) : avec moins de ${economy.LOAN_UNDER} et le quotidien du jour déjà pris, elle prête ${economy.LOAN} et reprend ${economy.LOAN_DUE} sur le quotidien suivant, un seul à la fois, +${economy.LOAN_LATE} par jour de retard (${economy.LOAN_MAX_DUE} au plus). Boutons « Prendre mon quotidien » et « Emprunter » sous /roy solde. Mises de duel : la banque garde ${Math.round(economy.DUEL_FEE * 100)} % du pot gagné. Banque du Royaume (solde dans banque) : elle encaisse les mises perdues au casino et paie les gains, au plus ${economy.sharePct()} % de ce qu'elle a par partie : au-delà, la mise est refusée, ou le gain s'arrête là (encaissé d'office aux mines, au pont et au crash). /roy solde sur le bot : la banque et son relevé ; rapport chaque nuit. Mises rendues si le bot redémarre.`,
  blackjack: `/blackjack mise (${range(blackjack)}) : contre le croupier : Tirer, Rester, Doubler, Séparer (une paire, une fois). Le croupier joue carte par carte : il tire à 16 et sur 17 souple (un as compté 11), reste sur les autres 17. Blackjack payé 3:2, victoire 1:1, égalité = mise rendue, pas d'assurance. ${blackjack.DECKS} paquets remélangés à chaque partie (compter les cartes ne sert à rien). 2 min par tour.`,
  bourse: `/bourse : long ou short sur le ${bourse.NAME}, cours suivant le temps, le serveur et le casino ; rien de sûr ; frais ${bourse.FEE * 100} % par achat et par vente.`,
  dice: `/dice mise chance sens (${range(dice)} ; chance 1 à 95 %) : tirage de 0 à 99,99 au-dessus ou en dessous d'un seuil ; paie 97 / chance.`,
  cascade: `/cascade mise risque billes (${range(cascade)} ; risque faible, moyen (par défaut) ou élevé) : une bille tombe dans une des ${cascade.ROWS + 1} cases, qui multiplie la mise ; les bords paient jusqu'à ×${cascade.top('faible')}, ×${cascade.top('moyen')} ou ×${cascade.top('eleve')} selon le risque, le centre moins que la mise ; rend 97 %. La mise est refusée si la banque ne pourrait pas payer le bord.`,
  slots: `/slots mise machine (${range(slots)}) : machines à sous cochons (casques, loup, roue ; par défaut), minuit (hotte de Noël) et tresor (symboles qui tombent) ; jusqu'à ×${slots.MAX_WIN}, rend 96 %.`,
  mines: `/mines mise mines (${range(mines)}, ${mines.MIN_MINES} à ${mines.MAX_MINES} mines, ${mines.DEFAULT_MINES} par défaut) : grille de ${mines.CELLS} cases ; chaque case sûre fait monter le gain (×0,97 · C(20, k) / C(20 − mines, k)), on encaisse quand on veut, une mine fait tout perdre. Gain plafonné à ${fmt(mines.MAX_PAYOUT)}. 2 min par coup.`,
  pont: `/pont mise (${range(pont)}) : pont de verre de ${pont.STEPS} rangées de deux vitres, une tient et une casse. Gauche ou Droite à chaque rangée ; le gain monte (×${String(pont.multiplier(1)).replace('.', ',')}, ×${String(pont.multiplier(2)).replace('.', ',')}… ×${String(pont.multiplier(pont.STEPS)).replace('.', ',')} au bout) ; on encaisse quand on veut, une vitre qui casse fait tout perdre. Gain plafonné à ${fmt(pont.MAX_PAYOUT)}. 2 min par pas.`,
  poulet: `/poulet mise (${range(poulet)}) difficulte : traverser une route voie par voie, le gain monte, une voiture fait tout perdre, on encaisse quand on veut. 2 min par voie.`,
  hilo: `/hilo mise (${range(hilo)}) : carte suivante plus haute ou plus basse (as = la plus basse) ; on encaisse quand on veut, une erreur perd tout ; rend 97 %.`,
  baccarat: `/baccarat mise pari (${range(baccarat)}) : table commune ; joueur ×2, banque ×1,95, égalité ×9 (joueur et banque rendus) ; rend ~99 %, égalité 85,9 %.`,
  crash: `/crash mise auto (${range(crash)}) : une manche collective par salon, ${crash.BOARD_MS / 1000} s d'embarquement (${crash.MAX_PLAYERS} joueurs max, les autres montent avec le bouton Miser), puis le multiplicateur double toutes les 7 s jusqu'au crash (P(≥ x) ≈ 0,97 / x, plafond ×${crash.MAX_MULT}). On encaisse avec le bouton avant le crash, au multiplicateur affiché ; auto = encaissement automatique à ×${String(crash.MIN_AUTO).replace('.', ',')}–×${crash.MAX_MULT}.`,
  roulette: `/roulette mise pari numero (${range(roulette)}) : une seule table pour tous, ${roulette.BET_MS / 1000} s pour miser (moins si tous cliquent « Lancer »). Numéro 0 à 36 ×36, douzaine ou colonne ×3, rouge, noir, pair, impair, 1 à 18, 19 à 36 ×2 ; le zéro fait perdre le reste (97,3 % rendus). Plusieurs mises par tour, boutons du message.`,
  chaos: `/chaos mise (${chaos.MIN_BET} à ${fmt(chaos.MAX_BET)}, ${chaos.DEFAULT_BET} par défaut, 0 pour le fun) : jeu de cartes de défausse du Royaume, 2 à ${chaos.SEATS} membres, une seule table. ${chaos.HAND} cartes ; on pose la même couleur (rose, or, turquoise, violet) ou le même symbole, plusieurs chiffres identiques d'un coup. Gel, Retour, +2 et +4 cumulables, Joker, Troc. À une carte : « Dernière ! » ou contre (+2). Le premier sans carte empoche les mises, moins ${Math.round(economy.DUEL_FEE * 100)} % pour la banque. Mise ou pas, la banque paie ${ranked.BASE.win} au gagnant, ${ranked.BASE.loss} aux autres. ${chaos.TURN_MS / 1000} s par tour.`,
  poker: `/poker cave (${poker.MIN_CAVE} à ${fmt(poker.MAX_CAVE)}, ${fmt(poker.DEFAULT_CAVE)} par défaut, la même pour tous) : Texas Hold'em sans limite, 2 à ${poker.SEATS} membres, une seule table. Blindes 1/100 et 2/100 de la cave, ${poker.TURN_MS / 1000} s par tour. On quitte quand on veut avec son tapis ; ${Math.round(poker.FEE * 100)} % du pot pour la banque dès le flop. Bouton « Mes cartes » : cartes en privé.`,
  jackpot: `/roy jackpot (montant dans jackpots) : un seul, parti de 0, sans maximum. Aux mines, pont, blackjack (mise comptée cinq fois moins), cascade, plus haut ou plus bas et dice, chaque partie misée peut le faire tomber, gagnée ou perdue : 1 chance sur ${fmt(jackpots.ODDS)} par ROY misé. ${jackpots.RATE * 100} % des mises le fait monter, mis de côté pour lui.`,
  reflexe: `/reflexe : un bouton gris passe au vert entre ${reflexe.MIN_WAIT_MS / 1000} et ${reflexe.MAX_WAIT_MS / 1000} s (parfois après un faux signal bleu). Cliquer trop tôt élimine ; le premier clic sur le vert gagne (1 point, ${reflexe.WIN_ROY} ${economy.UNIT}). Gains seulement à ${reflexe.MIN_PLAYERS} joueurs ou plus.`,
  'qui-a-dit': `/qui-a-dit manches (1 à ${quiadit.MAX_ROUNDS}, ${quiadit.DEFAULT_ROUNDS} par défaut) : le bot cite un vrai message d'un membre, le salon devine l'auteur parmi 4 noms, ${quiadit.ROUND_MS / 1000} s par manche ; le premier qui trouve gagne la manche (1 point, ${quiadit.WIN_ROY} ${economy.UNIT}). Une réponse par manche et par personne. Gains seulement à ${quiadit.MIN_PLAYERS} joueurs ou plus.`,
  duels: `/pfc, /echecs et /puissance4 entre membres : ${VERSUS} Il n'y a plus d'Elo, de rangs ni de commande /elo (supprimés en décembre 2026).`,
  pfc: `/pfc membre mise : pierre-feuille-ciseaux contre un membre, premier à 2 manches.`,
  echecs: `/echecs membre mise : partie d'échecs contre un membre, ou contre l'IA du bot sans membre (niveau facile / moyen / difficile et couleur choisis avec les boutons, sans ROY).`,
  puissance4: `/puissance4 membre mise : contre un membre, ou contre l'IA du bot sans membre (niveau et qui commence avec les boutons, sans ROY). Entre membres, +${puissance4.BONUS} ${economy.UNIT} par jeton aligné au-delà de 4.`,
  braquage: `/braquage membre : ${Math.round(braquage.SUCCESS * 100)} % de réussite. L'enjeu est de ${Math.round(braquage.SHARE * 100)} % du plus petit des deux soldes (${fmt(braquage.MAX_STAKE)} max) : réussi, tu le voles et la victime est à l'abri ${braquage.SHIELD_MS / 3_600_000} h ; raté, tu lui paies la moitié en amende. Une tentative par heure, ${braquage.MIN_BALANCE} ${economy.UNIT} minimum des deux côtés. La banque se braque seulement avec /casse. Alarme de la banque (alarme_banque) : +1 par casse réussi, ${braquage.ALARM_MAX} au plus, -1 toutes les ${braquage.ALARM_DECAY_MS / 3_600_000} h ; chaque niveau ajoute ${Math.round(braquage.ALARM_RISK * 100)} % de risque.`,
  casse: `/casse mise role : casse de la banque en équipe de ${casse.MIN_TEAM} à ${Object.keys(casse.ROLES).length}, une équipe à la fois. Mise de ${fmt(casse.MIN_STAKE)} à ${fmt(casse.MAX_STAKE)} chacun. Rôles : ${Object.values(casse.ROLES).map((r) => `${r.name} (${r.bonus})`).join(', ')}. Un imprévu voté par casse. Trois étapes : repérage (vote pour une entrée, ${casse.GUARDS} gardées sur ${casse.DOORS.length}), coffre (code de ${casse.CODE_LEN} chiffres différents avec indices, ou point faible à percer dans une grille, chacun son tour, ${casse.TRIES} essais ; indices secrets à mettre en commun), fuite (vote : ${Object.values(casse.ROADS).map((r) => `${r.name} ${Math.round(r.chance * 100)} % pour ${Math.round(r.keep * 100)} % du butin`).join(', ')}). Réussi : mise rendue et part du butin selon la mise (${Math.round(casse.LOOT_SHARE * 100)} % du coffre au plus) ; puis choix secrets : partager, surveiller (-${Math.round(casse.WATCH_FEE * 100)} % de sa part, traître pris à coup sûr) ou trahir (chance de tout prendre = sa part des mises, ${Math.round(casse.BETRAY_MAX * 100)} % au plus ; raté : mise et part perdues, ${casse.TRAITOR_JAIL_MS / 3_600_000} h de prison). Raté : mises à la banque et ${casse.JAIL_MS / 3_600_000} h de prison (ni casino sauf mise de 0, ni braquage). Une tentative par heure, partagée avec /braquage ; banque à l'abri ${braquage.BANK_SHIELD_MS / 3_600_000} h après un succès.`,
};

// ---------- commandes lançables (définitions des commandes slash) ----------
const COMMANDS = Object.fromEntries([duel, echecs, puissance4, economy, bourse, braquage, casse, blackjack, mines, cascade, dice, slots, pont, poulet, hilo, baccarat, crash, roulette, poker, chaos, reflexe, quiadit].map((m) => [m.COMMAND_NAME, m.commandPayload()]));
// Pas de lancement en parlant pour ce qui engage des ROY sans jouer (don, achat de titre ou de joker, prêt) : le modèle n'en décide jamais,
// l'auteur le tape lui-même.
const CHAT_OFF = new Set(['roy donner', 'roy titre', 'roy joker', 'roy pret', 'roy caution', 'roy couronne', 'roy pluie']);
const chatSubs = (name, def) => (def.options || []).filter((o) => o.type === 1 && !CHAT_OFF.has(`${name} ${o.name}`));
// Noms courants envoyés par la routine : un jeu, une sous-commande de /roy, ou l'ancien /cum.
const ALIASES = {
  'pierre-feuille-ciseaux': ['pfc', {}], p4: ['puissance4', {}], 'puissance-4': ['puissance4', {}],
  quiadit: ['qui-a-dit', {}], solde: ['roy', { sous_commande: 'solde' }], quotidien: ['roy', { sous_commande: 'quotidien' }],
  donner: ['roy', { sous_commande: 'donner' }], pay: ['roy', { sous_commande: 'donner' }], classement: ['roy', { sous_commande: 'classement' }], jackpot: ['roy', { sous_commande: 'jackpot' }], cum: ['roy', {}],
};
const TYPE = { 3: 'texte', 4: 'entier', 6: 'id du membre', 10: 'nombre' };
function optionText(o) {
  const parts = [TYPE[o.type] || 'valeur'];
  if (o.choices) parts.push(o.choices.map((c) => c.value).join(' | '));
  if (o.min_value != null && o.max_value != null) parts.push(`${o.min_value} à ${o.max_value}`);
  else if (o.min_value != null) parts.push(`${o.min_value} minimum`);
  parts.push(o.required ? 'obligatoire' : 'facultatif');
  return `${parts.join(', ')} · ${o.description}`;
}
// { blackjack: { mise: "entier, 10 à 10000, obligatoire · …" }, roy: { sous_commande: "solde | …", … }, … }
const LAUNCH = Object.fromEntries(Object.entries(COMMANDS).map(([name, def]) => {
  if (!(def.options || []).some((o) => o.type === 1)) return [name, Object.fromEntries((def.options || []).map((o) => [o.name, optionText(o)]))];
  const subs = chatSubs(name, def);
  const spec = { sous_commande: subs.map((s) => s.name).join(' | ') };
  for (const s of subs) for (const o of s.options || []) spec[o.name] = `${spec[o.name] ? `${spec[o.name]} ; ` : ''}${optionText({ ...o, required: false })} (${s.name})`;
  return [name, spec];
}));

const NOTE = [
  'Jeux et monnaie du serveur : données réelles du pont, à jour. Question sur un jeu, ses règles, un solde ou un classement : réponds avec ces données (rules, author, others, top), sans inventer de chiffre ; écris les noms en clair, ne ping personne. Les dates <t:…:R> s\'affichent telles quelles sur Discord. La monnaie est le ROY (« 1 250 ROY ») : les $CUM n\'existent plus, n\'en parle pas comme d\'une monnaie.',
  'Lancer un jeu : seulement si l\'auteur le demande clairement pour lui-même (« lance-moi un blackjack à 500 », « je veux jouer au pont », « défie Untel aux échecs », « braque Untel », « mon solde »). Ajoute alors à ton act.sh le champ "game": {"name": <commande>, <option>: <valeur>…} (commandes et options dans launch ; membre = son id). Le pont lance la partie dans ce salon, au nom de l\'auteur, en réponse à son message, une seule par message, avec les mêmes refus que la commande. Mise non précisée : 100 (blackjack, mines, pont, poulet, hilo, baccarat, crash, roulette, chaos) ou 300 (casse) ; un duel n\'a une mise que si l\'auteur en demande une.',
  'Avec game, ta reply reste une courte phrase pour lancer la partie : n\'annonce jamais de résultat ni de chiffre de la partie (elle se joue avec les boutons). Sans demande claire, pas de game. On ne lance rien pour un autre membre ni pour un bot. Dons, achats et prêts (/pay, /roy donner, /roy titre, /roy joker, /roy pret) : jamais par game, dis à l\'auteur de taper la commande.',
].join(' ');

// ---------- stats ----------
function memberStats(id, nameOf, now, full) {
  const eco = economy.summary(id, now);
  const rich = economy.ladder();
  const pos = rich.findIndex((p) => p.id === id) + 1;
  const out = {
    id, nom: nameOf(id) || 'membre',
    roy: { solde: eco.balance, ...(eco.account ? {} : { compte: `pas encore de compte ROY : se connecter une fois avec Discord sur ${config.royApiUrl()}` }), ...(pos ? { position: pos, sur: rich.length } : {}) },
  };
  const party = Object.fromEntries([reflexe.GAME, quiadit.GAME].map((g) => [g, (partyScores.top(g, 1e6).find((r) => r.id === id) || {}).points || 0]).filter(([, v]) => v));
  if (Object.keys(party).length) out.points = party;
  const casino = economy.casinoOf(id);
  if (Object.keys(casino).length) {
    out.casino = Object.fromEntries(Object.entries(casino).map(([k, s]) => [k, {
      parties: s.games, total_mise: s.bet, bilan: s.net, plus_gros_gain: s.best, ...(s.seen ? { gagnees: `${s.wins}/${s.seen}` } : {}), ...(s.mult ? { meilleur_multiplicateur: s.mult } : {}),
    }]));
  }
  if (full) {
    out.roy.quotidien = eco.daily_available ? 'disponible : /roy quotidien' : `déjà pris, prochain ${stamp(economy.nextDailyAt(now))}`;
    if (eco.jail) out.roy.en_prison_jusqu_a = stamp(eco.jail);
    if (eco.loan) out.roy.pret_a_rendre = `${eco.loan}, repris sur le prochain quotidien`;
    out.roy.gagne_en_parlant_aujourd_hui = `${eco.talk_today}/${economy.TALK_DAILY_CAP}`;
  }
  const br = braquage.status(id, now);
  if (br.next_try || br.shielded_until) out.braquage = { ...(br.next_try ? { prochaine_tentative: stamp(br.next_try) } : {}), ...(br.shielded_until ? { a_l_abri_jusqu_a: stamp(br.shielded_until) } : {}) };
  return out;
}
function tops(nameOf) {
  const named = (rows, value) => rows.slice(0, 5).map((r, i) => ({ place: i + 1, nom: nameOf(r.id) || 'membre', ...value(r, i + 1) }));
  return {
    roy: named(economy.ladder(), (r) => ({ solde: r.balance })),
    ...Object.fromEntries([reflexe.GAME, quiadit.GAME].map((g) => [`points_${g}`, named(partyScores.top(g), (r) => ({ points: r.points }))])),
  };
}

// Champ `games` du payload, seulement si le message parle de jeux (sinon {}).
function payloadFields({ text, authorId, otherIds = [], nameOf = () => null, now = Date.now() }) {
  if (!authorId || !wantsGames(text)) return {};
  const others = [...new Set(otherIds.filter((id) => id && id !== authorId))].slice(0, 3);
  return {
    games: {
      note: NOTE,
      monnaie: economy.UNIT,
      banque: economy.bank(),
      jackpots: Object.fromEntries(economy.jackpotsNow().map((j) => [j.key, j.amount])),
      cumcoin: { cours: Math.round(bourse.quote(now).price), detenu: bourse.position(authorId).value, short: bourse.position(authorId).short.value || undefined },
      alarme_banque: `${braquage.alarm(now)}/${braquage.ALARM_MAX}`,
      ...(braquage.status('bank', now).shielded_until ? { banque_a_l_abri_jusqu_a: stamp(braquage.status('bank', now).shielded_until) } : {}),
      author: memberStats(authorId, nameOf, now, true),
      ...(others.length ? { others: others.map((id) => memberStats(id, nameOf, now, false)) } : {}),
      top: tops(nameOf),
      rules: RULES,
      launch: LAUNCH,
    },
  };
}

// ---------- lancement depuis act.sh ----------
// La demande de jeu d'un act.sh réussi : { channelId, messageId, game }, ou null (pas de game, act refusé, essai à blanc,
// réponse en double). stdout : la dernière ligne JSON d'act.js.
function fromAct(stdin, stdout) {
  let body;
  try { body = JSON.parse(stdin); } catch { return null; }
  if (!body || typeof body.game !== 'object' || !body.game || !body.message_id || !body.channel_id) return null;
  const line = String(stdout || '').trim().split('\n').reverse().find((l) => l.startsWith('{'));
  let out;
  try { out = JSON.parse(line); } catch { return null; }
  if (!out || !out.ok || out.dryRun || (out.results && out.results.skipped)) return null;
  return { channelId: String(body.channel_id), messageId: String(body.message_id), game: body.game };
}

// Le message déclencheur autorise le lancement : enregistré par le pont, dans ce salon d'un serveur, il y a moins de 15 min,
// pas une rafale ni un roast. Renvoie la raison d'un refus, ou null.
const TRIGGER_MS = 15 * 60_000;
const NOT_A_REQUEST = new Set(['rafale', 'rafale_start', 'daily_roast', 'dm']);
function triggerRefusal(trig, channelId, now = Date.now()) {
  if (!trig) return 'no_trigger';
  if (!trig.guild_id || trig.channel_id !== channelId) return 'channel';
  if (!(now - trig.at < TRIGGER_MS)) return 'old';
  if (NOT_A_REQUEST.has(trig.trigger)) return 'trigger';
  return null;
}

// Lit le champ game : { ok, name, sub, values: { option: valeur }, users: { option: id } } ou { ok: false, text } (refus à afficher).
function parseGame(game, balance = 0) {
  if (!game || typeof game !== 'object') return { ok: false, text: 'Je n\'ai pas compris quel jeu lancer.' };
  const opts = { ...game };
  let name = plain(opts.name).replace(/^\//, '').replace(/[\s_]+/g, '-').trim();
  delete opts.name;
  if (ALIASES[name]) { const [to, set] = ALIASES[name]; name = to; for (const [k, v] of Object.entries(set)) if (opts[k] == null) opts[k] = v; }
  const def = COMMANDS[name];
  if (!def) return { ok: false, text: 'Je ne connais pas ce jeu.' };
  let options = def.options || [];
  let sub = null;
  if (options.some((o) => o.type === 1)) {
    sub = plain(opts.sous_commande ?? opts.sub ?? opts.subcommand ?? 'solde').trim();
    if (CHAT_OFF.has(`${name} ${sub}`)) return { ok: false, text: `\`/${name} ${sub}\`, tu le tapes toi-même : je ne le lance pas en parlant.` };
    const s = options.find((o) => o.type === 1 && o.name === sub);
    if (!s) return { ok: false, text: `/${name} : ${chatSubs(name, def).map((o) => o.name).join(', ')}.` };
    options = s.options || [];
  }
  const values = {}; const users = {};
  for (const o of options) {
    const raw = opts[o.name];
    if (raw == null || raw === '') {
      // Mise obligatoire (blackjack, mines, pont, hilo, baccarat, crash, roulette, casse) : 100 par défaut, ou le minimum du jeu. La mise d'un défi est facultative : pas de mise.
      if (o.name === 'mise' && o.required) values.mise = Math.max(100, o.min_value || 0);
      else if (o.required) return { ok: false, text: `Il manque « ${o.name} » pour /${name}.` };
      continue;
    }
    const bad = { ok: false, text: `« ${o.name} » invalide pour /${name} : ${optionText(o).split(' · ')[0].replace(/, (?:obligatoire|facultatif)$/, '')}.` };
    if (o.type === 6) {
      const id = /\d{17,20}/.exec(String(raw));
      if (!id) return bad;
      users[o.name] = id[0];
    } else if (o.type === 4 || o.type === 10) {
      const n = o.type === 4
        ? (typeof raw === 'number' ? raw : economy.parseBet(raw, balance, o.max_value ?? Number.MAX_SAFE_INTEGER))
        : Number(String(raw).trim().replace(/^[x×]/i, '').replace(',', '.'));
      if (!Number.isFinite(n) || (o.type === 4 && !Number.isInteger(n)) || (o.min_value != null && n < o.min_value) || (o.max_value != null && n > o.max_value)) return bad;
      values[o.name] = n;
    } else if (o.choices) {
      const key = plain(raw).replace(/[^a-z0-9]/g, '');
      const c = o.choices.find((ch) => plain(ch.value).replace(/[^a-z0-9]/g, '') === key) || o.choices.find((ch) => key && plain(ch.name).replace(/[^a-z0-9]/g, '').includes(key));
      if (!c) return bad;
      values[o.name] = c.value;
    } else values[o.name] = String(raw).slice(0, 100);
  }
  return { ok: true, name, sub, values, users };
}

module.exports = { RULES, LAUNCH, NOTE, TRIGGER_MS, wantsGames, payloadFields, fromAct, triggerRefusal, parseGame };
