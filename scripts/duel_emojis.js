#!/usr/bin/env node
'use strict';
// Publie les emojis d'application du /duel, du /blackjack, des /echecs, du puissance 4, du /pont, de la /roulette, du /chaos, de la /bourse, des classements et de la pièce des ROY (assets/duel-emojis, assets/board-emojis, assets/cascade-emojis,
// assets/cards, assets/chess-emojis, assets/p4-emojis, assets/pont-emojis, assets/roulette-emojis, assets/chaos-emojis, assets/bourse-emojis) sur l'application Discord du bot.
// À lancer à la main, une fois (sur la box : flyctl ssh console -C "node scripts/duel_emojis.js"). Les emojis déjà publiés
// sont laissés tels quels ; --force supprime puis recrée ceux qui existent (changement de design). Des noms en argument
// limitent l'opération à ces emojis : node scripts/duel_emojis.js --force duel_pierre duel_feuille.
// --arene (avec le jeton de L'Arène) : les dessins d'assets/arene-emojis remplacent ceux du casino qui ont le même nom.
// Le jeton vient de DISCORD_BOT_TOKEN et n'est jamais affiché.
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const duel = require('../src/duel');
const blackjack = require('../src/blackjack');
const economy = require('../src/economy');
const cascade = require('../src/cascade');
const echecs = require('../src/echecs');
const puissance4 = require('../src/puissance4');
const pont = require('../src/pont');
const poulet = require('../src/poulet');
const roulette = require('../src/roulette');
const chaos = require('../src/chaos');
const bourse = require('../src/bourse');
const pluie = require('../src/pluie');
const slots = require('../src/slots');
const crash = require('../src/crash');
const dice = require('../src/dice');
const mines = require('../src/mines');

// Emojis du /duel (assets/duel-emojis), cartes du /blackjack, pièce des ROY (assets/cards).
const ASSETS = path.join(__dirname, '..', 'assets');
const SETS = [['duel-emojis', duel.EMOJI_KEYS], ['cards', blackjack.EMOJI_KEYS], ['cards', economy.EMOJI_KEYS], ['chess-emojis', echecs.EMOJI_KEYS], ['p4-emojis', puissance4.EMOJI_KEYS], ['pont-emojis', pont.EMOJI_KEYS], ['roulette-emojis', roulette.EMOJI_KEYS], ['chaos-emojis', chaos.EMOJI_KEYS], ['bourse-emojis', bourse.EMOJI_KEYS], ['crown-emojis', economy.CROWN_KEYS], ['crown-emojis', economy.CROWN_UP_KEYS], ['pluie-emojis', pluie.EMOJI_KEYS], ['slot-emojis', slots.EMOJI_KEYS], ['board-emojis', economy.BOARD_KEYS], ['cascade-emojis', cascade.EMOJI_KEYS], ['mines-emojis', mines.EMOJI_KEYS], ['crash-emojis', crash.EMOJI_KEYS], ['dice-emojis', dice.EMOJI_KEYS], ['poulet-emojis', poulet.EMOJI_KEYS]];
const API = 'https://discord.com/api/v10';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, route, body) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${API}${route}`, {
      method,
      headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) { const j = await res.json().catch(() => ({})); await sleep(((j.retry_after || 1) + 0.2) * 1000); continue; }
    if (!res.ok) throw new Error(`${method} ${route.replace(/\d{5,}/g, '…')} → HTTP ${res.status} ${String(await res.text()).slice(0, 160)}`);
    return res.status === 204 ? null : res.json();
  }
  throw new Error('trop de tentatives (rate limit)');
}

async function main() {
  if (!process.env.DISCORD_BOT_TOKEN) throw new Error('DISCORD_BOT_TOKEN manquant');
  const force = process.argv.includes('--force');
  const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const arene = process.argv.includes('--arene');
  const app = arene ? (await call('GET', '/oauth2/applications/@me')).id : config.BOT_APP_ID;
  const existing = new Map(((await call('GET', `/applications/${app}/emojis`)).items || []).map((e) => [e.name, e]));
  for (const [dir, key] of SETS.flatMap(([d, keys]) => keys.filter((k) => !only.length || only.includes(k)).map((k) => [d, k]))) {
    const file = (arene ? ['arene-emojis', dir] : [dir]).flatMap((d) => ['png', 'gif'].map((ext) => path.join(ASSETS, d, `${key}.${ext}`))).find((f) => fs.existsSync(f)); // gif : emoji animé
    if (!file) { console.log(`manquant   ${key} (pas de fichier)`); continue; }
    if (existing.has(key) && !force) { console.log(`déjà là    ${key}`); continue; }
    if (existing.has(key)) await call('DELETE', `/applications/${app}/emojis/${existing.get(key).id}`);
    const image = `data:image/${path.extname(file).slice(1)};base64,${fs.readFileSync(file).toString('base64')}`;
    const made = await call('POST', `/applications/${app}/emojis`, { name: key, image });
    console.log(`créé       ${key} → ${made.id}`);
    await sleep(500);
  }
}

main().catch((err) => { console.error(`erreur : ${err.message}`); process.exit(1); });
