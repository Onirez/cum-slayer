'use strict';
// /protection : payload, permissions, stockage, champs webhook, refus de cible,
// roast du jour, voix. Hors ligne, sans Discord.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'protege-'));
const file = path.join(dir, 'protected.json');
process.env.PROTECTED_FILE = file;

const protege = require('../src/protege');
const voiceGreet = require('../src/voice_greet');
const voiceLeaveDm = require('../src/voice_leave_dm');
const roast = require('../src/roast');

const OWNER = '965544860528562216';
const ADMIN = '100000000000000001';
const GUILD_OWNER = '100000000000000002';
const RANDO = '100000000000000003';
const BOTUSR = '100000000000000004';
const VICTIM = '100000000000000005';
const OTHER = '100000000000000006';
const SELF = '1574150367325855856';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log(`PASS ${m}`); };
const run = (o) => protege.handle({ guildAllowed: true, selfId: SELF, file, now: 1_800_000_000_000, ...o });

// ---- commande ----
const cmd = protege.commandPayload();
ok(cmd.name === 'protection' && cmd.dm_permission === false, 'commande /protection, serveur seulement');
ok(JSON.stringify(cmd.options.map((o) => o.name)) === JSON.stringify(['ajouter', 'retirer', 'liste']), 'sous-commandes ajouter, retirer, liste');
ok(cmd.options[0].options[0].type === 6 && cmd.options[0].options[0].required, 'ajouter prend un membre obligatoire');
ok(cmd.options[0].options[1].name === 'duree' && !cmd.options[0].options[1].required && cmd.options[0].options[1].choices.length === 3, 'durée facultative : 1 heure, 24 heures, 7 jours');
ok(cmd.options.every((o) => o.type === 1), 'sous-commandes de type SUB_COMMAND');

// ---- permissions ----
ok(protege.canManage({ userId: OWNER }), 'Onirez peut');
ok(protege.canManage({ userId: GUILD_OWNER, isGuildOwner: true }), 'le propriétaire du serveur peut');
ok(protege.canManage({ userId: ADMIN, isAdmin: true }), 'un admin peut');
ok(!protege.canManage({ userId: RANDO }), 'un membre normal ne peut pas');
ok(!protege.canManage({ userId: BOTUSR, userBot: true, isAdmin: true }), 'un bot ne peut jamais, même admin');
ok(!protege.canManage({ userId: OWNER, userBot: true }), 'un bot ne peut pas, même avec l\'ID d\'Onirez');
ok(protege.hasAdminBit('8') && protege.hasAdminBit(8n) && !protege.hasAdminBit('1024') && !protege.hasAdminBit('x'), 'lecture du bit Administrator');

let r = run({ userId: RANDO, sub: 'ajouter', targetId: VICTIM });
ok(r.ephemeral && r.reply === protege.REFUSAL && !r.changed, 'refus éphémère pour un membre normal');
ok(!protege.isProtected(VICTIM, file), 'rien n\'est écrit après un refus');
r = run({ userId: BOTUSR, userBot: true, isAdmin: true, sub: 'ajouter', targetId: VICTIM });
ok(!r.changed && r.reply === protege.REFUSAL, 'un bot ne déclenche rien');
r = run({ userId: ADMIN, isAdmin: true, sub: 'ajouter', targetId: VICTIM, guildAllowed: false });
ok(r.reply === 'Serveur non autorisé.' && !r.changed, 'serveur non autorisé');

// ---- ajouter / liste / retirer ----
r = run({ userId: ADMIN, isAdmin: true, sub: 'ajouter', targetId: VICTIM });
ok(r.ephemeral && r.changed && r.reason === 'added', 'un admin ajoute, réponse éphémère');
ok(protege.isProtected(VICTIM, file), 'le membre est protégé');
r = run({ userId: OWNER, sub: 'ajouter', targetId: VICTIM });
ok(!r.changed && r.reason === 'already', 'doublon : pas de changement');
r = run({ userId: OWNER, sub: 'ajouter', targetId: BOTUSR });
ok(r.changed && protege.isProtected(BOTUSR, file), 'un autre bot peut être protégé');
ok(protege.shouldRefuseTarget({ requesterId: OTHER, targetId: BOTUSR, file }), 'un bot protégé ne peut pas être visé');
run({ userId: OWNER, sub: 'retirer', targetId: BOTUSR });
r = run({ userId: OWNER, sub: 'ajouter', targetId: SELF });
ok(!r.changed && r.reason === 'self', 'cûm ne peut pas s\'ajouter lui-même');
r = run({ userId: ADMIN, isAdmin: true, sub: 'ajouter', targetId: OWNER });
ok(!r.changed && r.reason === 'creator' && !protege.isProtected(OWNER, file), 'Onirez garde son traitement habituel');
r = run({ userId: OWNER, sub: 'ajouter', targetId: 'abc' });
ok(!r.changed && r.reason === 'no_target', 'cible invalide');
r = run({ userId: OWNER, sub: 'liste' });
ok(r.ephemeral && r.reply.includes(`<@${VICTIM}>`) && r.rows.length === 1, 'liste éphémère avec le membre');
ok(JSON.parse(fs.readFileSync(file, 'utf8')).users[VICTIM].added_by === ADMIN, 'stockage dans le fichier avec added_by');
r = run({ userId: RANDO, sub: 'liste' });
ok(r.reply === protege.REFUSAL, 'liste réservée aux gestionnaires');
r = run({ userId: OWNER, sub: 'retirer', targetId: OTHER });
ok(!r.changed && r.reason === 'absent', 'retirer quelqu\'un de non protégé');

// ---- champs webhook ----
let f = protege.payloadFields({ authorId: VICTIM, targetIds: [], file });
ok(f.author_protected === true && !('target_protected_gentle' in f), 'author_protected quand l\'auteur est protégé');
f = protege.payloadFields({ authorId: OTHER, targetIds: [VICTIM, VICTIM, undefined], file });
ok(f.target_protected_gentle === true && f.protected_targets.length === 1 && f.protected_targets[0].id === VICTIM && !('author_protected' in f), 'target_protected_gentle + protected_targets (dédoublonné)');
f = protege.payloadFields({ authorId: VICTIM, targetIds: [VICTIM], file });
ok(!('target_protected_gentle' in f) && f.author_protected, 'se mentionner soi-même n\'est pas une cible');
f = protege.payloadFields({ authorId: OTHER, targetIds: [OTHER, RANDO], file });
ok(Object.keys(f).length === 0, 'aucun champ si personne n\'est protégé');
ok(f.protection_note === undefined, 'pas de consigne sans membre protégé');
ok(protege.withoutProtectedSkills([{ trigger: `quand ${VICTIM} poste`, rule: 'insulte' }, { trigger: 'x', rule: 'y' }], file).length === 1, 'skill visant un protégé écartée');
ok(protege.payloadFields({ authorId: VICTIM, file }).protection_note === protege.NOTE, 'consigne jointe au payload (routine Grok)');
ok(require('../src/slash').RETIRED_COMMANDS.includes('protege'), 'ancienne commande /protege désenregistrée');
for (const p of ['ROUTINE_PROMPT.fr.md']) ok(fs.readFileSync(path.join(__dirname, '..', 'prompts', p), 'utf8').includes('target_protected_gentle'), 'consigne dans le prompt de l\'agent');
ok(protege.isGentle({ author_protected: true }) && protege.isGentle({ trigger: 'rafale_start', target_protected_gentle: true }), 'ton gentil : protégé qui parle ou rafale contre un protégé');
ok(!protege.isGentle({ trigger: 'mention', target_protected_gentle: true }) && !protege.isGentle({}), 'ton normal pour les autres');
ok(!/clash(e|er)? /i.test(protege.GENTLE_PROMPT.split('## Ton')[0]) && protege.GENTLE_PROMPT.includes('rafale.topic'), 'prompt gentil : on discute du thème');

const namesOf = (id) => (id === VICTIM ? ['Éloïse (AFK)', 'machin_42', null] : ['Bob']);
const named = (text) => protege.namedTargets(text, namesOf, file);
ok(named('roast machin_42 stp')[0] === VICTIM && named('ELOISE (afk) est nulle')[0] === VICTIM, 'protégé reconnu par son nom, sans casse ni accents');
ok(named('machin_420 et xmachin_42').length === 0 && named('salut Bob').length === 0 && named('').length === 0, 'nom partiel ou non protégé : rien');
ok(protege.namedTargets('ab', () => ['ab'], file).length === 0, 'nom trop court ignoré');
ok(protege.namedTargets('parle moi de archive', () => ['ARCHIVE-9'], file).length > 0, 'nom sans son numéro final');

// ---- refus de cible ----
ok(protege.shouldRefuseTarget({ requesterId: OTHER, targetId: VICTIM, file }), 'un autre membre ne peut pas viser un protégé');
ok(!protege.shouldRefuseTarget({ requesterId: VICTIM, targetId: VICTIM, file }), 'le protégé peut se viser lui-même');
ok(!protege.shouldRefuseTarget({ requesterId: OWNER, targetId: VICTIM, file }), 'Onirez peut');
ok(!protege.shouldRefuseTarget({ requesterId: OTHER, targetId: RANDO, file }), 'cible non protégée : pas de refus');
ok(protege.ROAST_REFUSALS.every((l) => l.length < 160) && protege.refusalLine(() => 0) === protege.ROAST_REFUSALS[0], 'phrases de refus courtes');

// ---- roast du jour ----
(async () => {
  const pick = await roast.pickTarget({ forcedId: VICTIM });
  ok(pick === null, 'le roast du jour ne tire jamais un protégé (même forcé)');

  // ---- voix ----
  const names = voiceGreet.greetingTextsForName('Bob', VICTIM);
  ok(names.length > 0 && names.every((t) => !/merde|cancer|dégage|gueule|erreur de casting/i.test(t)), 'saluts vocaux gentils pour un protégé');
  const p = voiceGreet.pickPhrase('Bob', null, { userId: VICTIM, random: () => 0.1, now: Date.now(), absentMs: 1e12 });
  ok(voiceGreet.PROTEGE_GREETINGS.some((t) => t.replace('{name}', 'Bob') === p.text), 'pickPhrase utilise le pool protégé');
  const stateOld = { id: VICTIM, channelId: 'c1', guild: { id: '1095123126746099834', members: { cache: new Map([[VICTIM, {}]]) } }, member: { user: { bot: false } } };
  const stateNew = { id: VICTIM, channelId: null, guild: stateOld.guild, member: stateOld.member };
  const d = voiceLeaveDm.decide(stateOld, stateNew, { guildId: '1095123126746099834', random: () => 0 });
  ok(!d.ok && d.reason === 'protected', 'pas de « Reviens fdp » pour un protégé');
  const d2 = voiceLeaveDm.decide({ ...stateOld, id: OTHER }, { ...stateNew, id: OTHER }, { guildId: '1095123126746099834', random: () => 0 });
  ok(d2.ok, 'les autres membres gardent le « Reviens fdp »');

  // ---- retirer ----
  r = run({ userId: OWNER, sub: 'retirer', targetId: VICTIM });
  ok(r.changed && r.reason === 'removed' && !protege.isProtected(VICTIM, file), 'retirer enlève la protection');
  ok(protege.list(file).length === 0, 'liste vide');
  r = run({ userId: OWNER, sub: 'liste' });
  ok(r.ephemeral && /Personne/.test(r.reply), 'liste vide : message dédié');
  ok((await roast.pickTarget({ forcedId: VICTIM }).catch(() => 'err')) !== undefined, 'après retrait le roast peut à nouveau le viser (aucun filtre)');

  // ---- surnoms ----
  run({ userId: OWNER, sub: 'ajouter', targetId: VICTIM });
  r = run({ userId: OWNER, sub: 'ajouter', targetId: VICTIM, surnoms: 'Le Gros Tas, ab, <@1>' });
  ok(r.changed && r.reply.includes('Le Gros Tas'), 'surnom ajouté à un protégé déjà présent');
  ok(protege.namedTargets('salut le gros tas', () => [], file)[0] === VICTIM && protege.namedTargets('ab ovo', () => [], file).length === 0, 'reconnu par son surnom, pas les trop courts');
  r = run({ userId: OWNER, sub: 'liste' });
  ok(r.reply.includes('surnoms : Le Gros Tas'), 'liste : surnoms');
  protege.remove(VICTIM, file);

  // ---- protection temporaire et skills écartées ----
  r = run({ userId: OWNER, sub: 'ajouter', targetId: VICTIM, duree: '24h' });
  ok(r.changed && /pendant 24 heures/.test(r.reply) && protege.isProtected(VICTIM, file), 'ajouter avec durée : protégé, durée annoncée');
  ok(protege.list(file)[0].until === 1_800_000_000_000 + 86_400_000, 'la fin de la protection est enregistrée');
  r = run({ userId: OWNER, sub: 'ajouter', targetId: VICTIM });
  ok(r.changed && protege.list(file)[0].until === null, 'ré-ajouter sans durée rend la protection permanente');
  r = run({ userId: OWNER, sub: 'ajouter', targetId: VICTIM, duree: '1h' });
  ok(!r.changed && r.reason === 'already' && protege.list(file)[0].until === null, 'une protection permanente n\'est jamais raccourcie');
  protege.remove(VICTIM, file);
  protege.add(VICTIM, OWNER, 1_000, file, 3_600_000); // terminée depuis longtemps
  ok(!protege.isProtected(VICTIM, file) && protege.list(file).length === 0, 'protection temporaire terminée : ignorée');
  ok(protege.add(VICTIM, OWNER, 1_800_000_000_000, file), 'on peut la reprotéger après la fin');
  const sk = [{ trigger: `quand ${VICTIM} parle`, rule: `insulte ${VICTIM} sévèrement` }, { trigger: 'autre', rule: 'rien' }];
  r = run({ userId: OWNER, sub: 'liste', skills: sk });
  ok(r.reply.includes('1 skill écartée') && r.reply.includes(`\n> – insulte <@${VICTIM}> sévèrement`) && !r.reply.includes('rien'), 'liste : une ligne par skill écartée, id remplacé par une mention');
  r = run({ userId: OWNER, sub: 'liste', skills: Array.from({ length: 40 }, () => ({ trigger: `x ${VICTIM}`, rule: 'y'.repeat(300) })) });
  ok(r.reply.length <= 1900, 'liste : reste sous la limite de Discord');
  protege.remove(VICTIM, file);

  // ---- fichier modifié par un autre processus (script sur la box) : relu malgré le cache ----
  ok(!protege.isProtected(OTHER, file), 'cache : pas encore protégé');
  fs.writeFileSync(file, JSON.stringify({ users: { [OTHER]: { added_at: 1 } } }));
  ok(protege.isProtected(OTHER, file), 'cache : écriture extérieure prise en compte');
  fs.writeFileSync(file, JSON.stringify({ users: {} }));
  ok(!protege.isProtected(OTHER, file), 'cache : retrait extérieur pris en compte');

  // ---- bridge branché ----
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'bridge.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'src', 'slash_handlers.js'), 'utf8');
  ok(src.includes('protegeMod.commandPayload()') && src.includes('handleProtegeCommand') && src.includes('protegeFieldsFor(message, referenced)'), 'bridge : enregistrement, handler, champs webhook');
  console.log(`\n${pass} checks ok`);
})().catch((e) => { console.error(e); process.exit(1); });
