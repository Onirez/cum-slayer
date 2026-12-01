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
const CH = [
  ['100000000000000901', 'général'],
  ['100000000000000902', 'memes'],
  ['100000000000000903', 'gaming'],
  ['100000000000000904', 'agent-1'],
];

// [id, name, weight, notes]
const MEMBERS = [
  ['100000000000000001', 'Exemple_Kévin', 9, ['Se dit « pro de Valorant », bloqué Fer 2 depuis 2 saisons', 'Répond toujours « ratio » quand il a perdu le débat']],
  ['100000000000000002', 'Exemple_Léa', 7, ['Fan de mangas, déteste qu\'on spoile One Piece', 'A juré de battre le bot en clash un jour']],
  ['100000000000000003', 'Exemple_Momo', 6, ['Toujours en retard aux soirées vocales', 'Cuisine des pâtes au ketchup et en est fier']],
  ['100000000000000004', 'Exemple_Sacha', 4, ['Parle de crypto à chaque phrase']],
  ['100000000000000005', 'Exemple_Inès', 3, ['Reine des memes, poste à 3 h du mat']],
  ['100000000000000006', 'Exemple_Tom', 2, []],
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
  fs.writeFileSync(path.join(users, '_optout.json'), JSON.stringify({ ids: ['100000000000000007'] }));
  const kinds = ['mention', 'mention', 'reply_to_bot', 'reply_to_bot', 'name', 'slash_fiche', 'daily_roast', 'dm'];
  fs.writeFileSync(path.join(dir, 'triggers.json'), JSON.stringify({
    triggers: Array.from({ length: 120 }, () => ({ trigger: kinds[Math.floor(rand() * kinds.length)], at: now - Math.floor(rand() * 30 * 86400000) })),
  }));
  fs.writeFileSync(path.join(dir, 'lifetime.json'), JSON.stringify({ messagesRead: 48213 }));
  fs.mkdirSync(path.join(dir, 'site'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'halloffame.example.json'), path.join(dir, 'site', 'halloffame.json'));
  return { dir, members: MEMBERS.filter(([id]) => id !== '100000000000000007').map(([id, name]) => ({ id, name })) };
}

module.exports = { build, BOT_ID };
if (require.main === module) console.log(build(process.argv[2]).dir);
