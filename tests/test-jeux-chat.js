'use strict';
// Jeux par la conversation (src/jeux_chat.js) : détection du sujet, stats du payload, lecture du champ game d'act.sh,
// message déclencheur exigé.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jeux-chat-'));
process.env.DATA_DIR = tmp;
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
process.env.BRAQUAGE_FILE = path.join(tmp, 'braquage.json');
const eco = require('../src/economy');
const ranked = require('../src/ranked');
const braquage = require('../src/braquage');
const j = require('../src/jeux_chat');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const A = '111111111111111111'; const B = '222222222222222222';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const names = { [A]: 'Alice', [B]: 'Bob' };
const nameOf = (id) => names[id] || null;

// ---- sujet ----
ok(['combien de cum j\'ai ?', 'mon $CUM', 'lance un blackjack', 'on joue ?', 'c\'est quoi mon elo', 'les règles du pont', 'échecs contre toi', 'je veux braquer Bob', 'puissance 4 ?', 'mes stats'].every(j.wantsGames), 'sujet : jeux, $CUM, stats, classements');
ok(!['salut cum', 'cum t\'es où', 'tu fais quoi', 'je mange des pâtes', 'cûm slayer réveille-toi'].some(j.wantsGames), 'sujet : « cum » seul (le nom du bot) et la discussion ordinaire ne comptent pas');

// ---- stats ----
eco.credit(A, 0); eco.debit(A, 200); // Alice : 800
eco.credit(B, 500); // Bob : 1500
eco.claimDaily(A, NOW);
eco.talk(A, NOW);
ranked.record('duel', A, B, { now: NOW });
braquage.rob({ thiefId: A, targetId: B, now: NOW, rand: () => 0 });
eco.recordCasino(A, 'mines', 100, 300, 3);
ok(Object.keys(j.payloadFields({ text: 'salut', authorId: A, nameOf, now: NOW })).length === 0, 'pas de champ games hors sujet');
const f = j.payloadFields({ text: 'mon solde et mon elo ? et celui de <@222222222222222222>', authorId: A, otherIds: [B, A], nameOf, now: NOW }).games;
ok(f && /sans inventer/.test(f.note) && /"game"/.test(f.note) && /ne ping personne/.test(f.note), 'consigne : données réelles, pas de ping, champ game');
ok(f.author.nom === 'Alice' && f.author.cum.solde === eco.balance(A) && f.author.cum.position && /déjà pris/.test(f.author.cum.quotidien) && f.author.cum.gagne_en_parlant_aujourd_hui === `${eco.TALK}/${eco.TALK_DAILY_CAP}`, 'auteur : solde, place, récompense du jour, gains en parlant');
const pfc = f.author.elo.find((e) => e.jeu === 'Pierre-feuille-ciseaux');
ok(pfc && pfc.victoires === 1 && pfc.defaites === 0 && pfc.position === 1 && f.author.elo.some((e) => e.jeu === 'Général'), 'auteur : Elo par jeu et général');
ok(/<t:\d+:R>/.test(f.author.braquage.prochaine_tentative), 'auteur : prochaine tentative de braquage');
ok(f.others.length === 1 && f.others[0].nom === 'Bob' && /<t:\d+:R>/.test(f.others[0].braquage.a_l_abri_jusqu_a) && !f.others[0].cum.quotidien, 'membre mentionné : ses stats, sans les détails privés du jour');
const richest = eco.balance(A) > eco.balance(B) ? 'Alice' : 'Bob';
ok(f.top.cum[0].nom === richest && f.top.cum[0].place === 1 && f.top.cum[0].solde === Math.max(eco.balance(A), eco.balance(B)) && f.top.elo_general[0].nom === 'Alice' && Array.isArray(f.top.elo_echecs), 'classements : $CUM, Elo général, par jeu');
ok(/carte par carte/.test(f.rules.blackjack) && /tire à 16 et sur 17 souple/.test(f.rules.blackjack) && /×993,28/.test(f.rules.pont) && /40 %/.test(f.rules.braquage) && /ne repartent jamais de zéro/.test(f.rules.elo) && !('saison' in f), 'règles des jeux, sans saisons');
ok(/\b0 à 10000/.test(f.launch.blackjack.mise) && /pfc \| echecs \| puissance4/.test(f.launch.duel.jeu) && !/donner|retirer/.test(f.launch.cum.sous_commande) && /classement/.test(f.launch.cum.sous_commande) && 'manches' in f.launch['qui-a-dit'], 'options de lancement tirées des commandes');
ok(f.author.casino && f.author.casino.mines.bilan === 200 && f.author.casino.mines.meilleur_multiplicateur === 3 && !f.others[0].casino, 'bilan casino de l\'auteur');
ok(/le gagnant empoche/.test(f.launch.duel.mise) && !/ajouter|retirer/.test(f.launch.cum.sous_commande) && /mises rendues/.test(f.rules.duel), 'mise de duel dans les options, plus de /cum ajouter ni de /cum retirer');
ok(JSON.stringify(f).length < 13_500, `champ games compact (${JSON.stringify(f).length} caractères)`);

// ---- champ game d'act.sh ----
const stdin = (game, extra = {}) => JSON.stringify({ channel_id: 'c1', message_id: 'm1', reply: 'Allez.', game, ...extra });
const OUT = 'reply_latency_ms=120\n{"ok":true,"dryRun":false,"results":{"reply":{"ok":true}}}';
ok(JSON.stringify(j.fromAct(stdin({ name: 'pont', mise: 50 }), OUT)) === JSON.stringify({ channelId: 'c1', messageId: 'm1', game: { name: 'pont', mise: 50 } }), 'act.sh : demande de jeu lue');
ok(j.fromAct(JSON.stringify({ channel_id: 'c1', message_id: 'm1', reply: 'x' }), OUT) === null, 'act.sh sans game : rien');
ok(j.fromAct(stdin({ name: 'pont' }), '{"ok":true,"dryRun":false,"results":{"skipped":"duplicate_reply"}}') === null, 'réponse en double : pas de jeu');
ok(j.fromAct(stdin({ name: 'pont' }), '{"ok":true,"dryRun":true,"results":{}}') === null, 'essai à blanc : pas de jeu');
ok(j.fromAct(stdin({ name: 'pont' }, { message_id: undefined }), OUT) === null && j.fromAct('pas du json', OUT) === null, 'sans message déclencheur ou JSON invalide : rien');

// ---- message déclencheur ----
const trig = { message_id: 'm1', channel_id: 'c1', guild_id: '1', author_id: A, trigger: 'mention', at: NOW };
ok(j.triggerRefusal(trig, 'c1', NOW + 1000) === null, 'déclencheur valide');
ok(j.triggerRefusal(null, 'c1', NOW) === 'no_trigger' && j.triggerRefusal(trig, 'c2', NOW) === 'channel' && j.triggerRefusal({ ...trig, guild_id: null }, 'c1', NOW) === 'channel', 'déclencheur inconnu, autre salon ou DM refusés');
ok(j.triggerRefusal(trig, 'c1', NOW + j.TRIGGER_MS) === 'old' && j.triggerRefusal({ ...trig, trigger: 'rafale' }, 'c1', NOW) === 'trigger' && j.triggerRefusal({ ...trig, trigger: 'daily_roast' }, 'c1', NOW) === 'trigger', 'déclencheur trop vieux, rafale ou roast refusés');

// ---- options ----
const p = (g, bal = 3000) => j.parseGame(g, bal);
ok(JSON.stringify(p({ name: 'blackjack', mise: '2k' })) === JSON.stringify({ ok: true, name: 'blackjack', sub: null, values: { mise: 2000 }, users: {} }), 'mise « 2k »');
ok(p({ name: '/Blackjack', mise: 'max' }).values.mise === 3000 && p({ name: 'pont' }).values.mise === 100, 'mise « max » (solde) et mise par défaut à 100');
ok(!('mise' in p({ name: 'echecs' }).values) && !('mise' in p({ name: 'pfc', membre: '123456789012345678' }).values) && p({ name: 'duel', membre: '123456789012345678', mise: 300 }).values.mise === 300, 'duel : pas de mise par défaut, seulement si demandée');
ok(p({ name: 'mines', mise: -5 }).ok === false && /invalide/.test(p({ name: 'mines', mise: -5 }).text) && p({ name: 'mines', mise: 100, mines: 16 }).ok === false, 'mise ou nombre de mines hors limites refusés');
ok(p({ name: 'echecs', niveau: 'Difficile' }).name === 'duel' && p({ name: 'echecs', niveau: 'Difficile' }).values.jeu === 'echecs' && p({ name: 'echecs', niveau: 'Difficile' }).values.niveau === 'difficile', 'alias échecs → /duel jeu:echecs, niveau');
ok(p({ name: 'duel', jeu: 'Puissance 4', membre: '<@222222222222222222>' }).values.jeu === 'puissance4' && p({ name: 'duel', jeu: 'Puissance 4', membre: '<@222222222222222222>' }).users.membre === B, 'jeu « Puissance 4 », membre en mention');
ok(p({ name: 'crash', mise: 100, auto: 'x2,5' }).values.auto === 2.5 && p({ name: 'crash', mise: 100, auto: 500 }).ok === false, 'encaissement auto « x2,5 », hors limites refusé');
ok(p({ name: 'braquage' }).ok === false && /membre/.test(p({ name: 'braquage' }).text), 'braquage sans membre refusé');
ok(!p({ name: 'pay', membre: B, montant: 50 }).ok && /tapes toi-même/.test(p({ name: 'pay', membre: B, montant: 50 }).text) && p({ name: 'cum', sous_commande: 'stats' }).ok && /\(solde\) ; .*\(stats\)/.test(f.launch.cum.membre) && f.author.casino.mines.gagnees === '1/1', '/pay jamais lancé en parlant ; /cum stats et victoires connus');
const give = p({ name: 'cum', sous_commande: 'donner', membre: B, montant: 50 });
ok(!give.ok && /cum donner/.test(give.text) && !p({ name: 'donner', membre: B, montant: 50 }).ok && !p({ name: 'cum', sous_commande: 'retirer', montant: 50 }).ok, '/cum donner et /cum retirer : jamais lancés en parlant');
ok(!p({ name: 'cum', sous_commande: 'titre', choix: 'baron' }).ok && p({ name: 'cum', sous_commande: 'boutique' }).ok && p({ name: 'cum', sous_commande: 'casino', jeu: 'crash' }).ok && !/titre/.test(f.launch.cum.sous_commande), 'achat de titre jamais lancé en parlant ; boutique et classement casino lançables');
ok(!p({ name: 'cum', sous_commande: 'joker' }).ok && !/joker/.test(f.launch.cum.sous_commande), 'achat de joker jamais lancé en parlant');
ok(!p({ name: 'cum', sous_commande: 'pret' }).ok && !/pret/.test(f.launch.cum.sous_commande) && /\/cum pret/.test(f.rules.cum), 'prêt jamais lancé en parlant, mais expliqué');
ok(p({ name: 'casse' }).values.mise === 300 && p({ name: 'casse', mise: 1000, role: 'hacker' }).values.role === 'hacker' && /\/casse/.test(f.rules.casse) && /^\d\/5$/.test(f.alarme_banque) && j.wantsGames('on fait un casse ?') && !j.wantsGames('tu me casses les pieds'), 'casse : lancé en parlant, règles et alarme dans le payload');
ok(!p({ name: 'cum', sous_commande: 'ajouter', montant: 50 }).ok && /plus de \/cum ajouter/.test(f.rules.cum) && /Banque cûm slayer/.test(f.rules.cum) && Number.isInteger(f.banque) && f.monnaie === '💧CUM' && /monnaie/.test(f.note), '/cum ajouter n\'existe plus ; banque et monnaie dans le payload');
ok(p({ name: 'solde' }).sub === 'solde' && p({ name: 'cum' }).sub === 'solde' && p({ name: 'elo', classement: 'Général' }).values.classement === 'general', 'solde, /cum par défaut, classement Elo');
ok(p({ name: 'loto' }).ok === false && p(null).ok === false && p({ name: 'duel', jeu: 'tarot' }).ok === false, 'jeu ou choix inconnus refusés');

fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} échec(s)`); process.exit(1); }
console.log('jeux chat: ok');
