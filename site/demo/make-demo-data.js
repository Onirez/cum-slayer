'use strict';

/**
 * EXEMPLE / FAKE DATA ONLY.
 * Builds a throwaway data dir in the bridge's own formats (usermem logs,
 * notes, opt-out, triggers) so the site can run without any real member data.
 * Every name, id and message below is invented. Ids are fake snowflakes
 * starting with 1000000000000000 so they can never match a real account.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const BOT_ID = '1574150367325855856';
const EXAMPLE_BOT_ID = '100000000000000080';
const NOTES_BOT_ID = '100000000000000081';
const CH = [
  ['100000000000000901', '💬┃général'],
  ['100000000000000902', '😂┃memes-et-shitpost-de-qualité'],
  ['100000000000000903', '🎮┃gaming'],
  ['100000000000000904', '🧠┃agent-1'],
  ['100000000000000905', '📝┃reviews'],
  ['100000000000000906', '🧑‍💻┃tech'],
];

// [id, name, weight, notes]
const MEMBERS = [
  ['100000000000000001', 'Exemple_Kévin', 9, ['Se dit « pro de Valorant », bloqué Fer 2 depuis 2 saisons', 'Répond toujours « ratio » quand il a perdu le débat']],
  ['100000000000000002', 'Exemple_Léa', 7, ['Fan de mangas, déteste qu\'on spoile One Piece', 'A juré de battre le bot en clash un jour']],
  ['100000000000000003', 'Exemple_Momo', 6, ['Toujours en retard aux soirées vocales', 'Cuisine des pâtes au ketchup et en est fier']],
  ['100000000000000004', 'Exemple_Sacha', 4, ['Parle de crypto à chaque phrase']],
  ['100000000000000005', 'Exemple_Inès', 3, ['Reine des memes, poste à 3 h du mat']],
  ['100000000000000006', 'Exemple_Tom', 2, []],
  ['100000000000000008', 'Exemple_Yanis', 5, ['Vend ses skins Fortnite pour « investir »']],
  ['100000000000000010', 'Exemple_Chloé', 4, ['Organise les soirées ciné, choisit toujours le pire film']],
  ['100000000000000011', 'Exemple_Nathan', 3, []],
  ['100000000000000012', 'Exemple_Jade', 3, ['Dit « frr » à chaque message']],
  ['100000000000000013', 'Exemple_Hugo', 2, []],
  ['100000000000000014', 'Exemple_Sarah', 2, []],
  ['100000000000000015', 'Exemple_Lucas', 1, []],
  ['100000000000000016', 'Exemple_Emma', 1, []],
  ['100000000000000017', '🦊 Exemple Renard (le vrai)', 3, []],
  ['100000000000000018', 'ＸxExemple_DarkSasuke_93xX', 2, []],
  ['100000000000000019', 'Exemple 🍆 Aubergine 🍆', 2, []],
  ['100000000000000020', 'Exemple_TrèsTrèsLongPseudoQuiNeFinitJamais', 1, []],
  ['100000000000000021', '(Exemple) Bot-Like Humain', 1, []],
  ['100000000000000022', 'Exemple_Zoé 🌸', 1, []],
  ['100000000000000023', 'Exemple_Kylian', 1, []],
  ['100000000000000024', 'Exemple_Manon', 1, []],
  ['100000000000000007', 'Exemple_Discret', 2, []], // opted out: must never appear
];

const LINES = [
  'quelqu\'un pour une game ce soir ?', 'mdr t\'es nul', 'cum slayer t\'es qu\'un script', 'je suis le meilleur du serveur',
  'qui a mangé mes chips', 'ratio', 'gg wp', 'le bot il a raison pour une fois', 'je reviens dans 5 min',
  'c\'est quoi ce meme 💀', 'demain je me mets au sport', 'slayer dis bonjour', 'je vais te clasher',
];
const BOT_LINES = [
  'Ferme-la, c\'est moi le boss 👑', 'T\'as cru que t\'allais me clasher avec ça ? 🗿',
  'Retourne jouer en Fer, champion.', 'Même ton micro a honte de toi.',
];

function rng(seed) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }

function build(dir = path.join(os.tmpdir(), 'cum-slayer-site-demo')) {
  const users = path.join(dir, 'users');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(users, { recursive: true });
  const rand = rng(42);
  const now = Date.now();
  let mid = 200000000000000000n;
  const botLog = [];
  for (const [id, name, w, notes] of MEMBERS) {
    const n = w * 14 + Math.floor(rand() * 10);
    const log = [];
    for (let i = 0; i < n; i++) {
      const t = now - Math.floor(rand() * 40 * 86400000);
      const [ch, cn] = CH[Math.floor(rand() * CH.length)];
      const e = { m: String(mid++), t, ch, cn, n: name, c: LINES[Math.floor(rand() * LINES.length)] };
      if (rand() < 0.2) { e.r = '1'; e.ru = BOT_ID; }
      log.push(e);
      if (rand() < 0.15) botLog.push({ m: String(mid++), t: t + 4000, ch, cn, n: 'cûm slayer', b: 1, c: BOT_LINES[Math.floor(rand() * BOT_LINES.length)] });
    }
    log.sort((a, b) => a.t - b.t);
    fs.writeFileSync(path.join(users, `${id}.log.jsonl`), log.map((e) => JSON.stringify(e)).join('\n') + '\n');
    if (notes.length) {
      fs.writeFileSync(path.join(users, `${id}.notes.json`), JSON.stringify({
        userId: id, updatedAt: new Date(now).toISOString(),
        notes: notes.map((text, i) => ({ id: i + 1, text, at: new Date(now - i * 86400000).toISOString() })),
      }, null, 1));
    }
  }
  botLog.sort((a, b) => a.t - b.t);
  fs.writeFileSync(path.join(users, `${BOT_ID}.log.jsonl`), botLog.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const [ch, cn] = CH[0];
  const [restrictedCh, restrictedName] = CH[3];
  const sampleBotLog = [
    { m: String(mid++), t: now - 60_000, ch, cn, n: 'Exemple_Automate', b: 1, c: 'Rappel de démo pour le tournoi.' },
    { m: String(mid++), t: now - 30_000, ch: restrictedCh, cn: restrictedName, n: 'Exemple_Automate', b: 1, c: 'Message de démo du salon restreint.' },
    { m: String(mid), t: now, ch, cn, n: 'Exemple_Automate', b: 1 },
  ];
  fs.writeFileSync(path.join(users, `${EXAMPLE_BOT_ID}.log.jsonl`), sampleBotLog.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  fs.writeFileSync(path.join(users, `${NOTES_BOT_ID}.notes.json`), JSON.stringify({
    userId: NOTES_BOT_ID, notes: [{ id: 1, text: 'Note de démo pour le bot des calendriers.', at: new Date(now).toISOString() }],
  }));
  fs.writeFileSync(path.join(users, '_optout.json'), JSON.stringify({ ids: ['100000000000000007'] }));
  const kinds = ['mention', 'mention', 'reply_to_bot', 'reply_to_bot', 'name', 'slash_fiche', 'daily_roast', 'dm'];
  fs.writeFileSync(path.join(dir, 'triggers.json'), JSON.stringify({
    triggers: Array.from({ length: 120 }, () => ({ trigger: kinds[Math.floor(rand() * kinds.length)], at: now - Math.floor(rand() * 30 * 86400000) })),
  }));
  fs.writeFileSync(path.join(dir, 'lifetime.json'), JSON.stringify({ messagesRead: 1234567 }));
  // Casino : soldes et bilans inventés, pour les classements de l'accueil (le n° 7, en opt-out, ne doit pas s'y voir).
  const casino = (k, games, net, best, mult) => ({ casino: { [k]: { games, bet: games * 200, net, best, ...(mult ? { mult } : {}) } } });
  const players = {
    3: { balance: 18_420, ...casino('crash', 61, 9_240, 7_850, 24.1) }, 4: { balance: 12_075, ...casino('mines', 88, 4_310, 5_600, 12.4) },
    5: { balance: 9_310, ...casino('blackjack', 140, 1_150, 3_000) }, 6: { balance: 640, ...casino('pont', 45, -6_200, 1_840, 15.52) },
    7: { balance: 15_000, ...casino('pont', 12, 6_000, 6_000, 31.04) }, 8: { balance: 7_760, ...casino('crash', 30, 820, 2_100, 6.2) },
    9: { balance: 5_020, ...casino('mines', 19, -430, 900, 4.1) }, 10: { balance: 3_300, ...casino('blackjack', 52, 310, 1_500) },
  };
  const each = (pick) => Object.fromEntries(Object.entries(players).map(([n, p]) => [String(100000000000000000n + BigInt(n)), pick(p)]));
  // Journal des parties inventé, pour la page des stats du casino.
  const played = Array.from({ length: 900 }, (_, i) => {
    const b = [10, 50, 100, 200, 500, 1000, 5000][Math.floor(rand() * rand() * 7)];
    const m = rand() < 0.44 ? Math.round((1.2 + rand() * rand() * 6) * 100) / 100 : 0;
    return JSON.stringify({ t: now - Math.floor((900 - i) * 1_900_000), id: String(100000000000000000n + BigInt(3 + Math.floor(rand() * 7 * rand() + rand()))),
      g: ['crash', 'mines', 'blackjack', 'roulette', 'pont', 'casse', 'duel'][Math.floor(rand() * 7)], b, p: Math.floor(b * m), ...(m ? { m } : {}) });
  });
  fs.writeFileSync(path.join(dir, 'casino_games.jsonl'), `${played.join('\n')}\n`);
  const who = () => String(100000000000000000n + BigInt(3 + Math.floor(rand() * 5)));
  const gifts = Array.from({ length: 25 }, (_, i) => ({ t: now - (25 - i) * 9_000_000, from: who(), to: who(), n: [50, 100, 500, 1000][Math.floor(rand() * 4)] })).filter((g) => g.from !== g.to);
  fs.writeFileSync(path.join(dir, 'casino_gifts.jsonl'), `${gifts.map((g) => JSON.stringify(g)).join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'economy.json'), JSON.stringify({
    players: each((p) => ({ casino: p.casino })), jackpots: { mega: 1_122_000, petit: 91_400 }, // 6 610 et 557
    jackpotWins: [{ id: '100000000000000004', key: 'petit', amount: 684, game: 'mines', at: now - 5 * 3_600_000 }],
  }));
  // Member directory cache (what the bridge's SITE_MEMBERS_EXPORT would write). No real avatars: demo placeholders.
  fs.mkdirSync(path.join(dir, 'site'), { recursive: true });
  const dirMembers = {};
  for (const [id, name] of MEMBERS) dirMembers[id] = { name, avatar: null, demo: true, role: id === '100000000000000001' ? 'Capitaine' : null, roleColor: id === '100000000000000001' ? 0xff91c6 : null };
  dirMembers[EXAMPLE_BOT_ID] = { name: 'Exemple_Automate', bot: true, demo: true };
  dirMembers[NOTES_BOT_ID] = { name: 'Exemple_Calendrier', bot: true, demo: true };
  fs.writeFileSync(path.join(dir, 'site', 'members.json'), JSON.stringify({ updatedAt: new Date(now).toISOString(), members: dirMembers }));
  buildHallOfFame(path.join(dir, 'halloffame.json'), rand, now);
  return { dir, balances: each((p) => p.balance), members: MEMBERS.filter(([id]) => id !== '100000000000000007').map(([id, name]) => ({ id, name })) };
}

// Fake clashes fed through the REAL scoring module (src/halloffame.js), exactly
// like the bridge would: bot message, then reactions / replies / links / quotes.
const CLASHES = [
  ['100000000000000001', 'slayer t\'es qu\'un script python mal codé', 'Un script ? Moi au moins je tourne H24. Toi tu plantes dès que tu sors de Fer 2, champion 🗿', [9, 4, 3, 1]],
  ['100000000000000002', 'un jour je te clash et tu pleures', 'Prends un ticket, la file d\'attente pour me clasher commence derrière la poubelle. Bonne chance ma grande 👑', [7, 3, 2, 1]],
  ['100000000000000003', 'j\'arrive dans 5 min promis', 'Tes « 5 min » c\'est une unité de mesure géologique. Les dinosaures attendent encore ton arrivée en voc.', [6, 4, 1, 1]],
  ['100000000000000004', 'achetez du $MOON avant que ça pump', 'Le seul truc qui pump ici c\'est mon ego. Ton portefeuille, lui, il fait de la spéléo 📉', [5, 2, 2, 0]],
  ['100000000000000008', 'je vends mes skins pour investir', 'Investir dans quoi, ta propre faillite ? Même la Banque de France te rendrait la monnaie en Kinder.', [4, 2, 1, 1]],
  ['100000000000000010', 'ce soir film : Sharknado 4', 'Sharknado 4. T\'as choisi un film où même les requins ont honte d\'être là.', [3, 2, 1, 0]],
  ['100000000000000012', 'frr t\'es pas drôle frr', 'Frr, t\'as dit « frr » deux fois en six mots. C\'est pas un tic, c\'est un appel au secours.', [2, 1, 0, 0]],
  ['100000000000000005', 'slayer note mon meme sur 10', '3/10. Le point bonus c\'est parce que t\'as réussi à l\'uploader.', [1, 0, 0, 0]],
];
const LAUGH = ['😂', '💀', '🤣', '😭'];
const OTHER = ['🔥', '👑', '😳', '👀'];
const LAUGH_REPLIES = ['PTDR', 'mdrrr il l\'a fumé', 'xptdr 💀', 'jsuis mort', 'lol'];
function buildHallOfFame(file, rand, now) {
  const { createHallOfFame } = require('../../src/halloffame');
  const hof = createHallOfFame({ file, selfId: BOT_ID, saveDelayMs: 1e9, optedOut: (id) => id === '100000000000000007', now: () => now });
  const ids = MEMBERS.map(([id]) => id);
  CLASHES.forEach(([victim, bait, reply, [reactors, laughReplies, talkers, quotes]], i) => {
    const msgId = String(300000000000000000n + BigInt(i));
    const victimName = MEMBERS.find(([id]) => id === victim)[1];
    hof.noteBotMessage({ id: msgId, channelId: CH[i % CH.length][0], channelName: CH[i % CH.length][1], content: reply, at: now - (i + 1) * 86400000 * 1.7, bait: { id: victim, name: victimName, content: bait } });
    const crowd = ids.filter((id) => id !== victim).sort(() => rand() - 0.5);
    let k = 0;
    for (let r = 0; r < reactors; r++) {
      const u = crowd[k++ % crowd.length];
      hof.addReaction({ messageId: msgId, userId: u, emoji: rand() < 0.75 ? LAUGH[Math.floor(rand() * LAUGH.length)] : OTHER[Math.floor(rand() * OTHER.length)] });
    }
    hof.addReaction({ messageId: msgId, userId: BOT_ID, emoji: '😂' }); // ignored: the bot itself
    for (let r = 0; r < laughReplies; r++) hof.handleMessage({ authorId: crowd[k++ % crowd.length], content: LAUGH_REPLIES[r % LAUGH_REPLIES.length], channelId: CH[i % CH.length][0], replyToId: msgId, replyToAuthorId: BOT_ID });
    for (let r = 0; r < talkers; r++) hof.handleMessage({ authorId: crowd[k++ % crowd.length], content: `regardez ça https://discord.com/channels/1095123126746099834/${CH[i % CH.length][0]}/${msgId}`, channelId: '100000000000000902' });
    for (let r = 0; r < quotes; r++) hof.handleMessage({ authorId: crowd[k++ % crowd.length], content: `> ${reply.slice(0, 30)}\nil a pas tort`, channelId: CH[i % CH.length][0] });
  });
  hof.flush();
}

module.exports = { build, BOT_ID, EXAMPLE_BOT_ID, NOTES_BOT_ID };
if (require.main === module) console.log(build(process.argv[2]).dir);
