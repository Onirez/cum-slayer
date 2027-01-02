'use strict';
// L'Arène du Royaume (demandée par le créateur le 1er janv. 2027) : les jeux de duel et de société, sortis du casino avec leur
// propre bot Discord et leur propre visage sur le site. Même programme (le serveur n'a pas la mémoire pour un second), mêmes ROY,
// mêmes moteurs, mêmes parties. Rien ne démarre sans ARENA_BOT_TOKEN ; le casino ne cède ses commandes qu'avec ARENA_SPLIT=on.
const config = require('./config');
const appEmojis = require('./app_emojis');

const NAME = 'L’Arène du Royaume';
const SITE_GAMES = ['echecs', 'puissance4', 'pfc', 'chaos']; // ceux qui ont une page ; /reflexe et /qui-a-dit restent sur Discord
const MODULES = ['./duel', './echecs', './puissance4', './chaos', './reflexe', './quiadit'];
const commands = () => MODULES.map((m) => require(m).commandPayload());
const commandNames = () => commands().map((c) => c.name);
// /reflexe et /qui-a-dit restent au Royaume, comme au casino : la citation vient de ses messages.
const HOME_ONLY = ['reflexe', 'qui-a-dit'];
const commandsFor = (guildId) => commands().filter((c) => config.ALLOWED_GUILDS.includes(guildId) || !HOME_ONLY.includes(c.name));

const split = () => Boolean(config.arenaToken()) && config.arenaSplit();
let bot = null; // le client Discord, une fois connecté
const botId = () => bot?.user?.id || null;

// Les couleurs du casino dans les messages (vert d'échiquier, bleu Discord) deviennent la braise de L'Arène ; celles qui disent
// quelque chose (gagné, perdu, couleur du tour) restent.
const COLORS = new Map([[0x769656, 0xff7a2f], [0x5865f2, 0xff7a2f]]);
const tint = (key, v) => ((key === 'accent_color' || key === 'color') && COLORS.has(v) ? COLORS.get(v) : v);
// Un emoji d'application ne sert qu'à son application : les identifiants du casino, écrits par les jeux, sont remplacés par ceux
// des mêmes dessins publiés sur L'Arène (scripts/duel_emojis.js avec son jeton), juste avant l'envoi.
function swapIds(body, mine) {
  const ids = new Map();
  for (const e of appEmojis.all()) if (mine.has(e.name)) ids.set(e.id, mine.get(e.name));
  return JSON.parse(JSON.stringify(body).replace(/\d{17,20}/g, (d) => ids.get(d) || d), tint);
}

function createArena({ games, log }) {
  const mine = new Map(); // nom d'emoji -> identifiant chez L'Arène
  async function register(client, guildId) {
    await client.application.commands.set(commandsFor(guildId), guildId)
      .then(() => log(`arena commands set guild=${guildId}`), (err) => log(`arena commands failed guild=${guildId}: ${err.message}`));
  }
  async function loadEmojis(client) {
    try {
      for (const e of (await client.application.emojis.fetch()).values()) mine.set(e.name, e.id);
      const missing = appEmojis.all().filter((e) => !mine.has(e.name)).length;
      log(`arena emojis loaded=${mine.size} missing=${missing}`);
    } catch (err) { log(`arena emojis failed: ${err.message}`); }
  }
  // Vrai une fois connecté et les commandes posées : le casino peut alors céder les siennes.
  async function start() {
    if (!config.arenaToken()) return false;
    const { Client, GatewayIntentBits } = require('discord.js');
    const client = new Client({ intents: [GatewayIntentBits.Guilds], sweepers: { messages: { interval: 300, lifetime: 1800 } } });
    const send = client.rest.request.bind(client.rest);
    client.rest.request = (o) => send(o.body ? { ...o, body: swapIds(o.body, mine) } : o);
    client.on('interactionCreate', (interaction) => {
      Promise.resolve(interaction.isChatInputCommand() ? games.command(interaction) : games.component(interaction))
        .catch((err) => log(`arena interaction failed: ${err.message}`));
    });
    client.on('guildCreate', (guild) => register(client, guild.id));
    client.on('error', (err) => log(`arena client error: ${err.message}`));
    try {
      const ready = new Promise((res) => client.once('clientReady', res));
      await client.login(config.arenaToken());
      await ready;
      bot = client;
      await loadEmojis(client);
      setInterval(() => loadEmojis(client), 30 * 60_000).unref();
      for (const id of client.guilds.cache.keys()) await register(client, id);
      log(`arena ready app=${client.application.id} guilds=${client.guilds.cache.size} split=${split() ? 'on' : 'off'}`);
      return true;
    } catch (err) {
      log(`arena login failed: ${err.message}`);
      return false;
    }
  }
  // Salon où publier les parties lancées sur le site ; null tant que L'Arène ne peut pas le faire.
  const channel = () => (bot && split() && config.arenaChannelId() ? { client: bot, id: config.arenaChannelId() } : null);
  return { start, channel };
}

module.exports = { NAME, SITE_GAMES, commands, commandNames, commandsFor, split, botId, swapIds, createArena };
