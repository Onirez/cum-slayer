'use strict';

// Phrases de salut vocal : listes de répliques, choix selon le membre (Onirez, protégé, phrases perso), l'heure et
// l'absence. Pur calcul, sans audio. Extrait de voice_greet.js sans changement de comportement.
const fs = require('fs');
const path = require('path');

const GREETINGS = [
  'Salut gros con de {name}.',
  '{name}, ta mère te cherche.',
  '{name}, t\'as l\'odeur qui précède.',
  'Ah merde, {name} a du réseau.',
  '{name}, déjà là, quelle plaie.',
  'Bonsoir {name}, sac à foutre.',
  '{name} ramène sa tronche de cake.',
  'Voilà {name}, la honte du serveur.',
  'Tiens, {name} sort de sa cave.',
  '{name}, fils de pute de service.',
  '{name}, ton daron regrette encore.',
  'Salut {name}, grosse loque.',
  '{name}, t\'as pas mieux à foutre ?',
  'Le chômeur {name} est parmi nous.',
  '{name}, vieille éponge à bière.',
  'Ça sent le {name} ici.',
  '{name}, tu pues la défaite.',
  'Encore {name}, la lose en personne.',
  '{name}, gros nœud de service.',
  'Putain {name}, t\'es moche en vocal.',
  'Ah, {name}, le roi des cons.',
  '{name} entre, fermez les portes.',
  '{name}, ton micro sent la honte.',
  'Tiens, {name}, ce con magnifique.',
  'Salut {name}, grosse teub molle.',
  '{name}, bouffon de première classe.',
  'Salut {name}, pauvre clochard digital.',
  '{name}, qui t\'a laissé sortir ?',
  'Ah ouais, {name}, le raté officiel.',
];

// Saluts plus durs du pool commun (personnes sans fiche). Jamais pour Onirez.
const HARD_GREETINGS = [
  'Tiens, {name}, la plus grosse merde du vocal.',
  '{name}, va te faire enculer et bonsoir.',
  'Oh putain, {name}, encore un déchet.',
  '{name}, t\'es une sous-merde certifiée.',
  'Dégage {name}, personne t\'a sonné.',
  '{name}, t\'es le cancer de ce vocal.',
  'Ferme ta gueule {name}, t\'es arrivé.',
  '{name}, même ta chaise veut partir.',
  '{name}, t\'es une erreur de casting.',
  'Pousse-toi {name}, tu prends trop de place.',
];

const ONIREZ_ID = require('./config').CREATOR_ID;
// Saluts respectueux pour Onirez uniquement.
const ONIREZ_GREETINGS = [
  'Salut {name}, le patron est là.',
  'Bienvenue {name}, content de te voir.',
  'Oh, {name}, le boss arrive.',
  '{name}, le vocal est à toi.',
  'Salut {name}, la légende du serveur.',
  'Yo {name}, toujours au top.',
];

// Saluts pour les membres protégés (/protection) : gentils, arrogants, jamais insultants.
const PROTEGE_GREETINGS = [
  'Salut {name}, tu as bien fait de venir, j\'avais raison de t\'attendre.',
  'Tiens, {name}. Le vocal devient enfin intéressant.',
  'Bienvenue {name}. Je te dirais que j\'avais prévu ton arrivée, et ce serait vrai.',
  '{name}, content de te voir. Évidemment que je le savais.',
  'Salut {name}, installe-toi, je suis sûr que tu vas avoir raison aujourd\'hui. Presque autant que moi.',
  'Ah, {name}. Là, tout de suite, la soirée s\'améliore.',
];

// Saluts ciblés par membre (running jokes des fiches). Pré-générés comme les autres.
const TARGETED_GREETINGS = {
  // Bluzzi
  '233351173665456129': [
    '{name}, t\'as checké ta Coros avant de venir ?',
    '{name}, Mikado et Coca toute la journée.',
    '{name}, retourne dans ton salon santé, connard.',
    '{name}, Bluzzi toutou, waf waf.',
    'Attention les chaises, {name} arrive.',
    '{name}, le patron qui note les assiettes.',
    '{name}, ta souris de Tom et Jerry a honte.',
    '{name}, va faire passer un examen à ton bot.',
  ],
  // Léo
  '161097653214511104': [
    '{name}, le papa d\'ARCHIVE-9, quelle honte.',
    '{name}, waf waf, sale cabot.',
    '{name}, ton bot est plus malin que toi.',
    '{name}, t\'as encore branché ton bot à l\'envers.',
    '{name}, sac à RAM, bienvenue.',
    '{name}, Léo le zgeg est dans le vocal.',
    '{name}, ils loop sur de la politique là ?',
    '{name}, ton skill a vécu dix minutes.',
  ],
  // Gaëtan H
  '504392983244832780': [
    '{name}, tu veux dépasser cûm slayer ? Rêve.',
    '{name}, le chômage ça paye, hein ?',
    '{name}, jamais en vocal sauf pour être mute.',
    '{name}, écris au clavier, pas en dictée.',
    '{name}, ta question est dans le mauvais salon.',
    '{name}, tu t\'es encore fait déco du vocal.',
    '{name}, range ton bébé et ton toutou.',
  ],
  // Gislain
  '287660180412301323': [
    '{name}, ton relooking plus badass a raté.',
    '{name}, l\'Inoxydable en carton.',
    '{name}, badass de pacotille, bienvenue.',
    '{name}, ton pseudo fait encore rire tout le monde.',
    '{name}, soixante-dix messages pour un rôle admin.',
    '{name}, le badass qui supplie un bot.',
    '{name}, t\'es toujours aussi discret, connard.',
  ],
  // Porne Eube / Khiiro
  '1444427058481467462': [
    '{name}, une faute par mot, bravo.',
    '{name}, ton clavier est aussi foiré que toi.',
    '{name}, tu rages plus vite que tu tapes.',
    '{name}, owner par intérim de rien du tout.',
    '{name}, mon corps il est foiré, on sait.',
    '{name}, apprends à écrire avant de parler.',
    '{name}, le badminton est un sport, connard.',
  ],
  // sowa
  '810596177857871913': [
    '{name}, fuck la présentation, et fuck toi.',
    '{name}, ta CVE d\'autoradio, quelle lose.',
    '{name}, le discord aux bots, c\'est toi le problème.',
    '{name}, va reverse ta balance, connard.',
    '{name}, c\'est de la filouterie, ton arrivée.',
    '{name}, t\'es ravagé, et pas que Grok.',
    '{name}, ton vélo d\'appart a plus de vie que toi.',
  ],
  // Moe (deux comptes)
  '1203788949160595546': [
    '{name}, ta liste exhaustive des MMO, quelle purge.',
    '{name}, Destiny deux a moins de DLC que toi de défauts.',
    '{name}, le titan bestial en carton.',
    '{name}, tu flattes d\'abord, tu pues ensuite.',
    '{name}, encore une tier list de merde ?',
    '{name}, retourne sur ton MMO, personne te cherche.',
  ],
  '1555352254209597616': [
    '{name}, ta liste exhaustive des MMO, quelle purge.',
    '{name}, Destiny deux a moins de DLC que toi de défauts.',
    '{name}, le titan bestial en carton.',
    '{name}, tu flattes d\'abord, tu pues ensuite.',
    '{name}, encore une tier list de merde ?',
    '{name}, retourne sur ton MMO, personne te cherche.',
  ],
  // zeyt
  '1477288817353293896': [
    '{name}, le harceleur de DM est en vocal.',
    '{name}, collectionneur de refus, bienvenue.',
    '{name}, retourne mendier dans tes DM.',
    '{name}, tes menaces de décembre font rire.',
    '{name}, t\'insistes encore ? C\'est toujours non.',
    '{name}, provocateur de pacotille.',
  ],
  // swourire : léger
  '621795585019871272': [
    '{name}, zéro en éco, bonsoir.',
    '{name}, le badminton n\'est toujours pas un sport.',
    '{name}, sors ton ratio de Sharpe.',
    '{name}, encore une étude pour nous saouler ?',
    '{name}, tes haricots ont l\'air fatigués.',
    '{name}, le débatteur qui a déjà assez humilié de gens.',
  ],
  // ARCHIVE-9
  '1573860551610863766': [
    'Tiens, le fax de préfecture est là.',
    'Oh, un CD-ROM rayé en vocal.',
    'Le Minitel en fin de vie se connecte.',
    'Classeur Excel corrompu détecté.',
    'Archiviste de mes couilles, bonsoir.',
    'Photocopieuse sous Windows quatre-vingt-quinze.',
    'Une disquette qui bave arrive.',
    'Clippy en fin de bail, dégage.',
  ],
  // Max Verstappen
  '1570496610612412436': [
    '{name}, le larbin de Bluzzi arrive.',
    '{name}, tu exécutes tout et tu juges rien.',
    '{name}, bot météo de mes couilles.',
    '{name}, champion du monde des toutous.',
    '{name}, ta mission, c\'est fermer ta gueule.',
    '{name}, sac à prompts, bienvenue.',
    '{name}, t\'as encore raté ta liste de villes.',
  ],
};
const TARGETED_CHANCE = 0.7;

function targetedGreetingsFor(userId) {
  if (userId == null) return [];
  return TARGETED_GREETINGS[String(userId)] || [];
}

function isOnirez(userId) {
  return String(userId ?? '') === ONIREZ_ID;
}

// Membre protégé par /protection : pas d'insulte, pas de phrase perso ni ciblée.
function isGentle(userId) {
  if (userId == null || isOnirez(userId)) return false;
  try { return require('./protege').isProtected(userId); } catch { return false; }
}

const DEFAULT_POOL = [...GREETINGS, ...HARD_GREETINGS];
function genericPoolFor(userId, gentle = isGentle(userId)) {
  if (isOnirez(userId)) return ONIREZ_GREETINGS;
  if (gentle) return PROTEGE_GREETINGS;
  return DEFAULT_POOL;
}

function pickAvoiding(templates, name, lastText, roll) {
  const filled = templates.map((t) => fillPhrase(t, name));
  let choices = filled;
  if (lastText && filled.length > 1) {
    const filtered = filled.filter((t) => t !== lastText);
    if (filtered.length) choices = filtered;
  }
  return choices[Math.floor(roll() * choices.length)];
}

// Phrases de contexte : tirées de temps en temps à la place d'une phrase normale.
// Elles sont pré-générées comme les autres (une dizaine de clips en plus par membre).
const NIGHT_GREETINGS = [
  '{name}, va dormir, gros con.',
  'Il est tard, {name}, connard.',
  '{name}, même les cons dorment.',
  'Insomniaque de merde, {name}.',
  '{name}, t\'as pas de vie ?',
  'Encore debout, {name}, sale con.',
];
const ABSENCE_GREETINGS = [
  'Tiens, {name} sort de prison.',
  'Le revenant {name}, quelle plaie.',
];
const NIGHT_START_H = 0;
const NIGHT_END_H = 6; // exclu : de minuit à 5 h59, heure de Paris
const ABSENCE_MS = 7 * 24 * 60 * 60 * 1000;
const CONTEXT_CHANCE = 0.4;
const CUSTOM_MAX_PER_USER = 8;
const CUSTOM_MAX_CHARS = 60;

// Phrases perso par membre : <DATA_DIR>/greet_custom.json, { "<userId>": ["phrase avec {name}", ...] }.
// Fichier édité à la main par le créateur ; jamais généré à partir des fiches ou des notes.
function customFile() {
  if (process.env.GREET_CUSTOM_FILE) return process.env.GREET_CUSTOM_FILE;
  const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  return path.join(dir, 'greet_custom.json');
}

let customCache = { file: null, mtime: -1, map: {} };
function customPhrasesFor(userId) {
  const file = customFile();
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (customCache.file !== file || customCache.mtime !== mtime) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const map = {};
      for (const [id, list] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
        if (!Array.isArray(list)) continue;
        const clean = [...new Set(list.map((p) => String(p || '').replace(/\s+/g, ' ').trim())
          .filter((p) => p && p.length <= CUSTOM_MAX_CHARS))].slice(0, CUSTOM_MAX_PER_USER);
        if (clean.length) map[id] = clean;
      }
      customCache = { file, mtime, map };
    }
  } catch {
    customCache = { file, mtime: -1, map: {} };
  }
  return customCache.map[String(userId)] || [];
}

function cleanName(raw) {
  let s = String(raw || '');
  try { s = s.normalize('NFC'); } catch { /* ignore */ }
  s = s.replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D]/gu, '');
  s = s.replace(/\p{M}{3,}/gu, '');
  s = s.replace(/[_./\\|@+]+/g, ' ');
  s = s.replace(/[^\p{L}\p{N}\s'’\-]/gu, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > 32) s = s.slice(0, 32).trim();
  return s || 'toi';
}

function fillPhrase(template, name) {
  return String(template).split('{name}').join(name);
}

function parisHour(ms) {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
  return Number(h);
}

// Phrases de contexte applicables : nuit, longue absence, phrases perso du membre.
function contextPool({ userId, now, absentMs } = {}) {
  const pool = [];
  if (isGentle(userId)) return pool;
  if (!isOnirez(userId) && now != null) {
    const h = parisHour(now);
    if (h >= NIGHT_START_H && h < NIGHT_END_H) pool.push(...NIGHT_GREETINGS);
  }
  if (!isOnirez(userId) && absentMs != null && absentMs >= ABSENCE_MS) pool.push(...ABSENCE_GREETINGS);
  // Les phrases perso du fichier restent, mais jamais insultantes pour Onirez :
  // on ne les ajoute pas pour lui (le fichier est édité à la main, on ne sait pas).
  if (userId != null && !isOnirez(userId)) pool.push(...customPhrasesFor(userId));
  return pool;
}

function pickPhrase(name, last, ctx = null) {
  const roll = (ctx && ctx.random) || Math.random;
  const userId = ctx && ctx.userId != null ? String(ctx.userId) : '';
  // last peut être un texte (nouveau) ou un ancien index numérique : on ne
  // compare que les textes.
  const lastText = typeof last === 'string' ? last : null;

  if (ctx) {
    const pool = contextPool(ctx);
    if (pool.length && roll() < CONTEXT_CHANCE) {
      return { text: pickAvoiding(pool, name, lastText, roll), index: -1, context: true };
    }
  }

  const targeted = isOnirez(userId) || isGentle(userId) ? [] : targetedGreetingsFor(userId);
  if (targeted.length && roll() < TARGETED_CHANCE) {
    return { text: pickAvoiding(targeted, name, lastText, roll), index: -2, targeted: true };
  }

  const base = genericPoolFor(userId);
  if (!base.length) return { text: fillPhrase('Salut {name}.', name), index: 0 };
  const text = pickAvoiding(base, name, lastText, roll);
  const index = base.findIndex((t) => fillPhrase(t, name) === text);
  return { text, index: index < 0 ? 0 : index };
}

module.exports = {
  GREETINGS,
  HARD_GREETINGS,
  ONIREZ_GREETINGS,
  PROTEGE_GREETINGS,
  TARGETED_GREETINGS,
  NIGHT_GREETINGS,
  ABSENCE_GREETINGS,
  customPhrasesFor,
  contextPool,
  cleanName,
  fillPhrase,
  pickPhrase,
  genericPoolFor,
  isGentle,
  isOnirez,
  targetedGreetingsFor,
};
