'use strict';
// Commandes slash (/stats, /fiche, /rafale, /protection, /restart), boutons de confirmation des plans et boutons de
// validation des demandes d'effacement. Extrait de bridge.js sans changement de comportement ; le pont fournit ses
// outils (client, log, webhook, silence…) dans `deps`.
const fs = require('fs');
const config = require('./config');
const mediaPrefetch = require('./media_prefetch');
const modelSwitchMod = require('./model_switch');
const modelProvenanceMod = require('./model_provenance');
const userMem = require('./usermem');
const dataDelete = require('./data_delete');
const restart = require('./restart');
const silenceMod = require('./silence');
const slash = require('./slash');
const lifetime = require('./lifetime');
const statsRender = require('./stats_render');
const rafaleMod = require('./rafale');
const webhookPayload = require('./webhook_payload');
const protegeMod = require('./protege');
const mesDonnees = require('./mesdonnees');
const duel = require('./duel');
const economy = require('./economy');
const blackjack = require('./blackjack');
const echecs = require('./echecs');
const elo = require('./elo');
const puissance4 = require('./puissance4');
const seasons = require('./seasons');

const CREATOR_USER_ID = config.CREATOR_ID;
const BOT_APP_ID = config.BOT_APP_ID;

function createSlash(deps) {
  const {
    client,
    log,
    healthLog,
    allowedGuilds,
    rafaleState,
    webhookConfigured,
    postWebhook,
    modelSwitch,
    channelInAgents,
    USERMEM_AUTHOR_LIMIT,
    USERMEM_OTHER_LIMIT,
    USERMEM_HINT,
    USERMEM_ENABLED,
    RECENT_LIMIT,
    toRecentItem,
    stopConversation,
    startTypingLoop,
    silence,
    shrinkPayload,
    readActiveSkills,
    modelProvenance,
    logPayload,
    localTs,
    loadActiveSkills,
    compactGuildInfo,
  } = deps;
  let lastRestartAt = 0;

  // ---- plan confirmation buttons (Discord Agent Rules, deterministic) ----
  // The AI never executes mutating actions: act.sh posts a plan with
  // Confirmer/Annuler buttons; only here, on a click by the original requester,
  // does the bridge re-verify permissions and execute exactly the stored plan.
  const PLAN_BUTTON_RE = /^plan:(confirm|cancel):([a-f0-9]{6,16})$/;
  let modLib = null;
  function mod() {
    if (!modLib) modLib = require('./mod');
    return modLib;
  }

  function slashAuthor(interaction) {
    return {
      id: interaction.user.id,
      username: interaction.user.username,
      display_name: interaction.member?.displayName || interaction.user.globalName || interaction.user.username,
      bot: Boolean(interaction.user.bot),
    };
  }

  function slashAllowed(interaction) {
    if (!interaction.guildId) return false;
    return allowedGuilds.has(interaction.guildId);
  }

  let statsRendering = false;

  async function handleStatsCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const userId = interaction.user.id;
    const now = Date.now();
    const cd = slash.checkCooldown(slash.STATS, userId, slash.STATS_COOLDOWN_MS, now);
    if (!cd.ok) {
      await interaction.reply({ content: slash.COOLDOWN_STATS, flags: 64 }).catch(() => {});
      return;
    }
    // One render at a time on the 256 MB machine: refuse instead of queueing.
    if (statsRendering) {
      await interaction.reply({ content: slash.STATS_BUSY, flags: 64 }).catch(() => {});
      return;
    }
    slash.markCooldown(slash.STATS, userId, now);
    statsRendering = true;
    const t0 = Date.now();
    try {
      await interaction.deferReply();
      try { lifetime.bumpStats(); } catch (err) { log(`warn: lifetime stats bump failed: ${err.message}`); }
      const out = await statsRender.renderFresh({ selfId: client.user?.id, now: Date.now() });
      const rss = (process.memoryUsage.rss() / 1048576).toFixed(1);
      log(`slash /stats user=${userId} bytes=${out.bytes} ms=${Date.now() - t0} messages=${out.stats.messages} rss_mb=${rss}`);
      await interaction.editReply({
        files: [{ attachment: out.buffer, name: 'cum-slayer-stats.png' }],
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      log(`slash /stats failed: ${err.message}`);
      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.deleteReply().catch(() => {});
          await interaction.followUp({ content: slash.STATS_ERROR, flags: 64 });
        } else {
          await interaction.reply({ content: slash.STATS_ERROR, flags: 64 });
        }
      } catch { /* ignore */ }
    } finally {
      statsRendering = false;
    }
  }

  // ---- /rafale: endless exchange with one bot (see src/rafale.js) ----
  async function rafaleAnnounce(channelId, text) {
    try {
      const ch = client.channels.cache.get(channelId) || await client.channels.fetch(channelId);
      if (ch && typeof ch.send === 'function') await ch.send({ content: text, allowedMentions: { parse: [] } });
    } catch (err) {
      log(`rafale announce failed channel=${channelId}: ${err.message}`);
    }
  }

  async function recentInChannel(channel, limit = RECENT_LIMIT) {
    if (!channel || typeof channel.messages?.fetch !== "function") return [];
    try {
      const fetched = await channel.messages.fetch({ limit });
      return [...fetched.values()]
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
        .map(toRecentItem);
    } catch (err) {
      log(`warn: failed to fetch recent messages for rafale_start in ${channel.id}: ${err.message}`);
      return [];
    }
  }

  async function fireRafaleStart(options) {
    try {
      return await fireRafaleStartOnce(options);
    } catch (err) {
      log(`rafale_start failed: ${err.message}`);
      return false;
    }
  }

  async function fireRafaleStartOnce({ record, guild, channel, requester, member, topic }) {
    if (rafaleState.get(record.channel_id) !== record) return false;
    if (!modelSwitch.isActive() && !webhookConfigured()) {
      log("skip rafale_start: no response provider configured");
      return false;
    }
    const startedAt = Date.now();
    if (channel) startTypingLoop(channel);
    const inAgents = Boolean(guild && channelInAgents(guild, record.channel_id));
    const recent = await recentInChannel(channel);
    const fetchedAt = Date.now();
    if (rafaleState.get(record.channel_id) !== record) return false;
    const display = member?.displayName || requester?.globalName || requester?.username || record.started_by_name || null;
    let users;
    if (USERMEM_ENABLED && requester?.id) {
      try {
        const author = userMem.contextFor(requester.id, { limit: USERMEM_AUTHOR_LIMIT, max: 220, role: "author" });
        const others = [];
        if (record.bot_id) {
          const botCtx = userMem.contextFor(record.bot_id, { limit: USERMEM_OTHER_LIMIT, max: 160, role: record.kind === rafaleMod.MASSACRE_NAME ? "massacre_target" : "rafale_bot" });
          if (botCtx.notes.length || botCtx.recent.length) others.push(botCtx);
        }
        users = { usage: USERMEM_HINT, author, others };
      } catch (err) {
        log(`warn: rafale_start user context failed: ${err.message}`);
      }
    }
    const payload = rafaleMod.assembleRafaleStartPayload({
      record,
      topic,
      inAgents,
      recent,
      guild: compactGuildInfo(guild?.id || [...allowedGuilds][0]),
      guildId: guild?.id || null,
      author: requester ? {
        id: requester.id,
        username: requester.username,
        display_name: display,
        bot: Boolean(requester.bot),
      } : undefined,
      skills: loadActiveSkills(),
      users,
    });
    Object.assign(payload, protegeMod.payloadFields({ authorId: requester?.id, targetIds: [record.bot_id] }));
    record.topic = payload.rafale?.topic;
    const outgoing = webhookPayload.prepareOutgoing(payload, {
      applyFlags: (p) => mediaPrefetch.applyPayloadFlags(p),
    });
    log(`trigger=rafale_start channel=${record.channel_id} bot=${record.bot_id} started_by=${record.started_by} in_agents=${inAgents}`);
    logPayload(outgoing, startedAt, fetchedAt);
    return postWebhook(outgoing, undefined, record);
  }

  async function handleProtegeCommand(interaction) {
    const sub = interaction.options.getSubcommand(false);
    const targetUser = sub === 'ajouter' || sub === 'retirer' ? interaction.options.getUser('membre') : null;
    const res = protegeMod.handle({
      userId: interaction.user.id,
      userBot: Boolean(interaction.user.bot),
      isGuildOwner: Boolean(interaction.guild && interaction.guild.ownerId === interaction.user.id),
      isAdmin: Boolean(interaction.memberPermissions?.has?.('Administrator')),
      guildAllowed: slashAllowed(interaction),
      sub,
      targetId: targetUser?.id || null,
      selfId: client.user?.id,
      creatorId: CREATOR_USER_ID,
      duree: sub === 'ajouter' ? interaction.options.getString('duree') : null,
      surnoms: sub === 'ajouter' ? interaction.options.getString('surnoms') : null,
      skills: sub === 'liste' ? readActiveSkills() : [],
    });
    log(`slash /protection ${sub} user=${interaction.user.id} target=${targetUser?.id || '-'} result=${res.reason || 'ok'} changed=${res.changed ? 'yes' : 'no'}`);
    await interaction.reply({
      content: res.reply,
      allowedMentions: { parse: [] },
      flags: 64,
    }).catch((err) => log(`slash /protection reply failed: ${err.message}`));
  }

  async function handleMesDonneesCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const userId = interaction.user.id;
    const cd = slash.checkCooldown(mesDonnees.COMMAND_NAME, userId, mesDonnees.COOLDOWN_MS);
    if (!cd.ok) {
      await interaction.reply({ content: 'Doucement, réessaie dans une minute.', flags: 64 }).catch(() => {});
      return;
    }
    slash.markCooldown(mesDonnees.COMMAND_NAME, userId);
    let exp;
    try { exp = mesDonnees.buildExport(userId); } catch (err) {
      log(`slash /mesdonnees failed user=${userId}: ${err.message}`);
      await interaction.reply({ content: 'Impossible de lire tes données pour le moment.', flags: 64 }).catch(() => {});
      return;
    }
    log(`slash /mesdonnees user=${userId} stored=${exp ? 'yes' : 'no'}${exp ? ` messages=${exp.entries} notes=${exp.notes} truncated=${exp.truncated}` : ''}`);
    if (!exp) {
      await interaction.reply({ content: "Je n'ai rien d'enregistré sur toi.", flags: 64 }).catch(() => {});
      return;
    }
    const cut = exp.truncated ? ` (fichier trop gros : les ${exp.truncated} plus anciens messages ne sont pas inclus)` : '';
    await interaction.reply({
      content: `Voilà tout ce que j'ai sur toi : ${exp.entries} message${exp.entries > 1 ? 's' : ''} et ${exp.notes} note${exp.notes > 1 ? 's' : ''}${cut}. Pour effacer, demande-le-moi, Onirez valide.`,
      files: [{ attachment: Buffer.from(exp.json, 'utf8'), name: `mes-donnees-${userId}.json` }],
      flags: 64,
    }).catch((err) => log(`slash /mesdonnees reply failed: ${err.message}`));
  }

  // ---- /duel : pierre-feuille-ciseaux classé (src/duel.js) ----
  // Les messages de duel.js sont au format API ; discord.js veut `allowedMentions`.
  const duelOpts = (m) => ({ content: m.content ?? '', embeds: m.embeds || [], components: m.components, allowedMentions: m.allowed_mentions });

  async function handleDuelCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const jeu = interaction.options.getString('jeu');
    if (jeu === 'echecs') { await handleEchecsCommand(interaction); return; }
    if (jeu === 'puissance4') { await handlePuissance4Command(interaction); return; }
    const userId = interaction.user.id;
    const target = interaction.options.getUser('membre');
    const refuse = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    if (!target) { await refuse('Choisis un membre à défier (l\'IA du bot n\'existe qu\'aux échecs).'); return; }
    if (target.id === userId) { await refuse('Te battre contre toi-même, très fort. Choisis quelqu\'un d\'autre.'); return; }
    if (target.bot) { await refuse('Je ne duelle pas contre les bots. Trouve un humain.'); return; }
    const cd = slash.checkCooldown(duel.COMMAND_NAME, userId, duel.COOLDOWN_MS);
    if (!cd.ok) { await refuse('Doucement, laisse-moi respirer entre deux duels.'); return; }
    const nameOf = (u, m) => String((m && m.displayName) || u.globalName || u.username).replace(/[*_`~|>\\]/g, '').slice(0, 32) || 'joueur';
    const names = { [userId]: nameOf(interaction.user, interaction.member), [target.id]: nameOf(target, interaction.options.getMember('membre')) };
    const res = duel.challenge({ channelId: interaction.channelId, a: userId, b: target.id, names });
    if (!res.ok) { await refuse('Toi ou lui avez déjà un duel en cours. Finissez-le d\'abord.'); return; }
    slash.markCooldown(duel.COMMAND_NAME, userId);
    log(`slash /duel pfc user=${userId} target=${target.id} channel=${interaction.channelId} id=${res.game.id}`);
    try {
      await interaction.reply(duelOpts(duel.challengeMessage(res.game)));
      res.game.message = await interaction.fetchReply();
    } catch (err) {
      log(`slash /duel reply failed: ${err.message}`);
    }
  }

  async function handleDuelButton(interaction, action, id, moveKey) {
    const clicker = interaction.user.id;
    const priv = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    const g = duel.get(id);
    if (!g) { await priv('Ce duel est terminé ou expiré.'); return; }
    if (action === 'acc' || action === 'ref') {
      if (clicker !== g.b) { await priv('Pas touche : seul le défié peut répondre.'); return; }
      if (action === 'ref') {
        duel.refuse(id, clicker);
        await interaction.update(duelOpts(duel.declinedMessage(g))).catch((err) => log(`duel refuse update failed: ${err.message}`));
        return;
      }
      const res = duel.accept(id, clicker);
      if (!res.ok) { await priv('Ce duel est terminé ou expiré.'); return; }
      log(`duel accepted id=${id} a=${g.a} b=${g.b}`);
      // Un seul message pour toute la partie : on le modifie à chaque étape (pas de suppression ni de nouveau message).
      await interaction.update(duelOpts(duel.roundMessage(g))).catch((err) => log(`duel accept update failed: ${err.message}`));
      g.message = interaction.message;
      return;
    }
    if (clicker !== g.a && clicker !== g.b) { await priv('Ce duel ne te concerne pas.'); return; }
    const res = duel.move(id, clicker, moveKey);
    if (!res.ok) { await priv(res.reason === 'already' ? 'Tu as déjà joué cette manche, attends l\'autre.' : 'Ce duel est terminé ou expiré.'); return; }
    if (res.status === 'waiting') {
      // Pas de message privé : le clic met simplement à jour la partie, le salon voit « ✅ a joué » à côté de ton nom, sans ton coup.
      await interaction.update(duelOpts(duel.roundMessage(g))).catch((err) => log(`duel status update failed: ${err.message}`));
      return;
    }
    if (res.status === 'done') log(`duel done id=${id} winner=${res.winner} ranked=${res.result && res.result.ranked ? 'yes' : 'no'}`);
    await interaction.update(duelOpts(duel.afterMove(res))).catch((err) => log(`duel update failed: ${err.message}`));
    g.message = interaction.message;
  }

  // Contrôle des délais toutes les 500 ms (la table des parties en cours est minuscule) : le message réagit dès la fin du décompte.
  setInterval(() => {
    for (const item of duel.sweep()) {
      log(`duel ${item.kind} id=${item.game.id}`);
      const m = item.game.message;
      if (m) m.edit(duelOpts(duel.sweepMessage(item))).catch((err) => log(`duel sweep edit failed: ${err.message}`));
    }
  }, 500).unref();

  // ---- /jetons et /blackjack (src/economy.js, src/blackjack.js) ----
  const refunded = economy.refundPending();
  if (refunded) log(`economy: ${refunded} mise(s) en cours remboursée(s) au démarrage`);

  async function handleJetonsCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const sub = interaction.options.getSubcommand();
    let m;
    if (sub === 'quotidien') {
      m = economy.dailyMessage(economy.claimDaily(interaction.user.id));
    } else if (sub === 'classement') {
      m = economy.leaderboardMessage();
    } else {
      const target = interaction.options.getUser('membre') || interaction.user;
      m = economy.balanceMessage(target.id, target.displayAvatarURL ? target.displayAvatarURL({ size: 128 }) : null);
    }
    await interaction.reply(duelOpts(m)).catch((err) => log(`slash /jetons ${sub} reply failed: ${err.message}`));
  }

  async function handleBlackjackCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const userId = interaction.user.id;
    const refuse = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    const cd = slash.checkCooldown(blackjack.COMMAND_NAME, userId, blackjack.COOLDOWN_MS);
    if (!cd.ok) { await refuse('Doucement, une partie à la fois.'); return; }
    const bet = interaction.options.getInteger('mise');
    const res = blackjack.start({ userId, channelId: interaction.channelId, bet });
    if (!res.ok) {
      if (res.reason === 'busy') await refuse('Tu as déjà une partie en cours : finis-la d\'abord.');
      else if (res.reason === 'funds') await refuse(`Pas assez de jetons : il t'en manque ${economy.fmt(bet - res.balance)} (solde ${economy.fmt(res.balance)}). \`/jetons quotidien\` te donne ${economy.DAILY} jetons par jour.`);
      else await refuse(`Mise entre ${blackjack.MIN_BET} et ${economy.fmt(blackjack.MAX_BET)} jetons.`);
      return;
    }
    slash.markCooldown(blackjack.COMMAND_NAME, userId);
    log(`slash /blackjack user=${userId} bet=${bet} channel=${interaction.channelId} id=${res.game.id}${res.game.state === 'done' ? ` instant=${res.game.result.outcome}` : ''}`);
    try {
      await interaction.reply(duelOpts(blackjack.gameMessage(res.game)));
      if (res.game.state === 'playing') res.game.message = await interaction.fetchReply();
    } catch (err) {
      log(`slash /blackjack reply failed: ${err.message}`);
    }
  }

  const BJ_WHY = { gone: 'Cette partie est terminée.', not_player: 'Pas touche : ce n\'est pas ta partie.', cant: 'Cette action n\'est pas possible maintenant.', funds: 'Pas assez de jetons pour ça.', busy: 'Tu as déjà une partie en cours : finis-la d\'abord.', bet: `Mise entre ${blackjack.MIN_BET} et ${economy.fmt(blackjack.MAX_BET)} jetons.` };
  // « Rejouer » / « Autre mise » : la nouvelle partie remplace le message de fin.
  async function replayBlackjack(interaction, id, bet) {
    const res = blackjack.replay(id, interaction.user.id, bet);
    if (!res.ok) {
      await interaction.reply({ content: BJ_WHY[res.reason] || 'Action impossible.', flags: 64 }).catch(() => {});
      return;
    }
    log(`blackjack replay user=${interaction.user.id} bet=${res.game.baseBet} id=${res.game.id}${res.game.state === 'done' ? ` instant=${res.game.result.outcome}` : ''}`);
    await interaction.update(duelOpts(blackjack.gameMessage(res.game))).catch((err) => log(`blackjack replay update failed: ${err.message}`));
    res.game.message = interaction.message;
  }
  async function handleBlackjackModal(interaction, id) {
    const bet = blackjack.parseBet(interaction.fields.getTextInputValue('bet'));
    await replayBlackjack(interaction, id, bet === null ? 0 : bet);
  }

  async function handleBlackjackButton(interaction, action, id) {
    const priv = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    if (action === 'again') { await replayBlackjack(interaction, id, null); return; }
    if (action === 'other') {
      const modal = blackjack.betModal(id, interaction.user.id);
      if (!modal) { await priv(BJ_WHY.not_player); return; }
      await interaction.showModal(modal).catch((err) => log(`blackjack modal failed: ${err.message}`));
      return;
    }
    const act = { hit: blackjack.hit, std: blackjack.stand, dbl: blackjack.double, spl: blackjack.split }[action];
    const res = act(id, interaction.user.id);
    if (!res.ok) {
      await priv(BJ_WHY[res.reason] || 'Action impossible.');
      return;
    }
    const g = res.game;
    if (g.state === 'done') log(`blackjack done id=${id} outcome=${g.result.outcome} net=${g.result.net}`);
    await interaction.update(duelOpts(blackjack.gameMessage(g))).catch((err) => log(`blackjack update failed: ${err.message}`));
    g.message = interaction.message;
  }

  // ---- saisons mensuelles (src/seasons.js) : vérifiées au démarrage puis chaque heure ----
  const checkSeason = () => {
    try {
      const closed = seasons.ensure();
      if (closed) log(`season closed ${closed.season} prizes=${closed.prizes.length}`);
    } catch (err) {
      log(`season check failed: ${err.message}`);
    }
  };
  checkSeason();
  setInterval(checkSeason, 60 * 60 * 1000).unref();

  // ---- /elo (src/elo.js) : l'Elo sur tous les jeux classés ----
  async function handleEloCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const board = interaction.options.getString('classement');
    const target = interaction.options.getUser('membre') || interaction.user;
    const m = board ? elo.leaderboardMessage(board) : elo.profileMessage(target.id, target.displayAvatarURL ? target.displayAvatarURL({ size: 128 }) : null);
    await interaction.reply(duelOpts(m)).catch((err) => log(`slash /elo reply failed: ${err.message}`));
  }

  // ---- échecs, lancés par /duel jeu:Échecs (src/echecs.js, src/echecs_ai.js) ----
  const ECHECS_WHY = {
    gone: 'Cette partie est terminée (ou le bot a redémarré).', not_player: 'Pas touche : tu ne joues pas cette partie.', not_turn: 'Ce n\'est pas ton tour.',
    thinking: 'L\'IA réfléchit, patience.', cant: 'Action impossible maintenant.', illegal: 'Coup impossible. Regarde les cases marquées ou utilise le menu.', not_target: 'Ce défi n\'est pas pour toi.',
  };
  const echecsReply = (interaction, content) => interaction.reply({ content, flags: 64 }).catch(() => {});
  // Affiche l'état de la partie en éditant le message cliqué ; si c'est à l'IA de jouer, elle calcule (message « réfléchit »)
  // puis le message est édité avec son coup.
  async function echecsShow(interaction, g, needAI) {
    const thinking = needAI ? echecs.aiMove(g.id) : null; // met la partie en « réflexion » tout de suite
    await echecsPush(g, () => interaction.update(duelOpts(echecs.gameMessage(g))), 'update');
    g.message = interaction.message;
    await echecsFinish(g, thinking);
  }
  // Envoie un état au message et note ce qui est affiché (si l'envoi échoue, le balayage le renverra).
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), ms).unref())]);
  async function echecsPush(g, send, what) {
    const sig = echecs.signature(g);
    g.inflight = (g.inflight || 0) + 1;
    try { await withTimeout(send(), 10_000); g.shown = sig; g.heals = 0; } catch (err) { log(`echecs ${what} failed id=${g.id}: ${err.message}`); } finally { g.inflight -= 1; }
  }
  async function echecsFinish(g, thinking) {
    try {
      const started = Date.now();
      const done = thinking ? await thinking : g;
      if (thinking) {
        log(`echecs ai id=${g.id} plies=${g.chess.history().length} ms=${Date.now() - started}`);
        if (g.message) await echecsPush(g, () => g.message.edit(duelOpts(echecs.gameMessage(done))), 'ai edit');
      }
      if (done.state === 'done') log(`echecs done id=${done.id} result=${done.result.kind}`);
    } catch (err) {
      log(`echecs ai failed: ${err.message}`);
    }
  }
  async function handleEchecsCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const userId = interaction.user.id;
    const target = interaction.options.getUser('membre');
    const vsAI = !target || target.id === client.user?.id;
    if (!vsAI && target.id === userId) { await echecsReply(interaction, 'Jouer contre toi-même : même ton cerveau ne veut pas. Choisis quelqu\'un d\'autre ou laisse vide pour affronter l\'IA.'); return; }
    if (!vsAI && target.bot) { await echecsReply(interaction, 'Je ne fais jouer que les humains (et moi-même). Laisse vide pour affronter mon IA.'); return; }
    const cd = slash.checkCooldown(echecs.COMMAND_NAME, userId, echecs.COOLDOWN_MS);
    if (!cd.ok) { await echecsReply(interaction, 'Doucement, une partie à la fois.'); return; }
    const res = vsAI
      ? echecs.startAI({ channelId: interaction.channelId, userId, level: interaction.options.getString('niveau') || 'moyen', color: interaction.options.getString('couleur') || 'w' })
      : echecs.challenge({ channelId: interaction.channelId, a: userId, b: target.id });
    if (!res.ok) { await echecsReply(interaction, 'Toi ou ton adversaire avez déjà une partie d\'échecs en cours. Finissez-la d\'abord.'); return; }
    slash.markCooldown(echecs.COMMAND_NAME, userId);
    const g = res.game;
    log(`slash /duel echecs user=${userId} ${vsAI ? `ia=${g.level}` : `target=${target.id}`} channel=${interaction.channelId} id=${g.id}`);
    const thinking = echecs.aiToMove(g) ? echecs.aiMove(g.id) : null; // humain aux noirs : l'IA ouvre
    try {
      await interaction.reply(duelOpts(echecs.gameMessage(g)));
      g.message = await interaction.fetchReply();
    } catch (err) {
      log(`slash /duel echecs reply failed: ${err.message}`);
    }
    if (g.message) g.shown = echecs.signature(g);
    await echecsFinish(g, thinking);
  }

  async function handleEchecsButton(interaction, action, id, idx) {
    const user = interaction.user.id;
    const fail = (res) => echecsReply(interaction, ECHECS_WHY[res.reason] || 'Action impossible.');
    let res;
    if (action === 'acc') res = echecs.accept(id, user);
    else if (action === 'ref') res = echecs.refuse(id, user);
    else if (action === 'sel') res = echecs.select(id, user, interaction.values[0]);
    else if (action === 'mv') {
      const v = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(interaction.values[0] || '');
      res = v ? echecs.play(id, user, { from: v[1], to: v[2], promotion: v[3] }) : { ok: false, reason: 'illegal' };
    } else if (action === 'clr') res = echecs.clear(id, user);
    else if (action === 'res') res = echecs.resign(id, user);
    else if (action === 'nul') res = echecs.offerDraw(id, user);
    else if (action === 'ok' || action === 'no') res = echecs.answerDraw(id, user, action === 'ok');
    else if (action === 'typ') {
      const c = echecs.checkTurn(id, user);
      if (!c.ok) { await fail(c); return; }
      await interaction.showModal(echecs.moveModal(id)).catch((err) => log(`echecs modal failed: ${err.message}`));
      return;
    }
    if (!res || !res.ok) { await fail(res || { reason: 'cant' }); return; }
    await echecsShow(interaction, res.game, Boolean(res.needAI));
  }
  async function handleEchecsModal(interaction, id) {
    const text = interaction.fields.getTextInputValue('coup');
    const res = echecs.playText(id, interaction.user.id, text);
    if (!res.ok) {
      await echecsReply(interaction, res.reason === 'illegal' ? `« ${String(text).slice(0, 20)} » n'est pas un coup légal ici. Exemples : e2e4, Cf3, O-O.` : (ECHECS_WHY[res.reason] || 'Action impossible.'));
      return;
    }
    await echecsShow(interaction, res.game, res.needAI);
  }

  setInterval(() => {
    for (const g of echecs.sweep()) {
      log(`echecs timeout id=${g.id} result=${g.result.kind}`);
      if (g.message) echecsPush(g, () => g.message.edit(duelOpts(echecs.gameMessage(g))), 'sweep edit');
    }
    // Un message resté sur un ancien état (modification perdue, « l'IA réfléchit » figé) est renvoyé à jour.
    for (const g of echecs.stale()) {
      g.heals = (g.heals || 0) + 1;
      log(`echecs resync id=${g.id} try=${g.heals}`);
      echecsPush(g, () => g.message.edit(duelOpts(echecs.gameMessage(g))), 'resync');
    }
  }, 1000).unref();

  // ---- puissance 4, lancé par /duel jeu:Puissance 4 (src/puissance4.js) ----
  const P4_WHY = { gone: 'Cette partie est terminée (ou le bot a redémarré).', not_player: 'Pas touche : tu ne joues pas cette partie.', not_turn: 'Ce n\'est pas ton tour.', full: 'Cette colonne est pleine.', not_target: 'Ce défi n\'est pas pour toi.' };
  async function handlePuissance4Command(interaction) {
    const userId = interaction.user.id;
    const target = interaction.options.getUser('membre');
    const vsAI = !target || target.id === client.user?.id;
    const refuse = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    if (!vsAI && target.id === userId) { await refuse('Jouer contre toi-même : même ton cerveau ne veut pas. Choisis quelqu\'un d\'autre ou laisse vide pour affronter l\'IA.'); return; }
    if (!vsAI && target.bot) { await refuse('Je ne fais jouer que les humains (et moi-même). Laisse vide pour affronter mon IA.'); return; }
    const cd = slash.checkCooldown(puissance4.COMMAND_NAME, userId, puissance4.COOLDOWN_MS);
    if (!cd.ok) { await refuse('Doucement, une partie à la fois.'); return; }
    const res = vsAI
      ? puissance4.startAI({ channelId: interaction.channelId, userId, level: interaction.options.getString('niveau') || 'moyen', color: interaction.options.getString('couleur') || 'w' })
      : puissance4.challenge({ channelId: interaction.channelId, a: userId, b: target.id });
    if (!res.ok) { await refuse('Toi ou ton adversaire avez déjà une partie de puissance 4 en cours. Finissez-la d\'abord.'); return; }
    slash.markCooldown(puissance4.COMMAND_NAME, userId);
    const g = res.game;
    log(`slash /duel puissance4 user=${userId} ${vsAI ? `ia=${g.level}` : `target=${target.id}`} channel=${interaction.channelId} id=${g.id}`);
    try {
      await interaction.reply(duelOpts(puissance4.gameMessage(g)));
      g.message = await interaction.fetchReply();
    } catch (err) {
      log(`slash /duel puissance4 reply failed: ${err.message}`);
    }
  }
  async function handlePuissance4Button(interaction, action, id, col) {
    const user = interaction.user.id;
    let res;
    if (action === 'acc') res = puissance4.accept(id, user);
    else if (action === 'ref') res = puissance4.refuse(id, user);
    else if (action === 'col') res = puissance4.play(id, user, Number(col));
    else res = puissance4.resign(id, user);
    if (!res.ok) {
      await interaction.reply({ content: P4_WHY[res.reason] || 'Action impossible.', flags: 64 }).catch(() => {});
      return;
    }
    const g = res.game;
    await interaction.update(duelOpts(puissance4.gameMessage(g))).catch((err) => log(`puissance4 update failed: ${err.message}`));
    g.message = interaction.message;
    if (g.state === 'done') log(`puissance4 done id=${g.id} result=${g.result.kind}`);
  }
  setInterval(() => {
    for (const g of puissance4.sweep()) {
      log(`puissance4 timeout id=${g.id} result=${g.result.kind}`);
      if (g.message) g.message.edit(duelOpts(puissance4.gameMessage(g))).catch((err) => log(`puissance4 sweep edit failed: ${err.message}`));
    }
  }, 1000).unref();

  setInterval(() => {
    for (const g of blackjack.sweep()) {
      log(`blackjack timeout id=${g.id} outcome=${g.result.outcome}`);
      if (g.message) g.message.edit(duelOpts(blackjack.gameMessage(g))).catch((err) => log(`blackjack sweep edit failed: ${err.message}`));
    }
  }, 1000).unref();

  async function handleRafaleCommand(interaction) {
    const group = interaction.options.getSubcommandGroup(false) || null;
    const sub = interaction.options.getSubcommand(false);
    const massacre = interaction.commandName === rafaleMod.MASSACRE_NAME;
    const botUser = sub === "on" ? interaction.options.getUser(massacre ? "membre" : "bot") : null;
    const topic = sub === "on" ? interaction.options.getString("sujet") : null;
    const targetUser = group === "whitelist" ? interaction.options.getUser("membre") : null;
    const chosen = (sub === "on" || sub === "off") ? interaction.options.getChannel("salon") : null;
    const channelId = chosen?.id || interaction.channelId;
    const channelGuild = chosen?.guildId || interaction.guildId;
    // Un membre protégé n'est jamais la cible d'une rafale lancée par quelqu'un d'autre.
    if (sub === 'on' && botUser && protegeMod.shouldRefuseTarget({ requesterId: interaction.user.id, targetId: botUser.id })) {
      log(`slash /${interaction.commandName} refused: protected target=${botUser.id} user=${interaction.user.id}`);
      await interaction.reply({ content: protegeMod.refusalLine(), allowedMentions: { parse: [] }, flags: 64 }).catch(() => {});
      return;
    }
    const res = rafaleState.handle({
      userId: interaction.user.id,
      group,
      sub,
      ...(massacre ? {
        kind: rafaleMod.MASSACRE_NAME,
        target: botUser ? { id: botUser.id, bot: Boolean(botUser.bot), name: botUser.globalName || botUser.username } : null,
        guildOwnerId: interaction.guild?.ownerId || null,
      } : {}),
      bot: botUser && !massacre ? { id: botUser.id, bot: Boolean(botUser.bot), name: botUser.globalName || botUser.username } : null,
      startedByName: interaction.member?.displayName || interaction.user.globalName || interaction.user.username,
      targetId: targetUser?.id || null,
      targetIsBot: Boolean(targetUser?.bot),
      channelId,
      selfId: client.user?.id,
      guildAllowed: slashAllowed(interaction) && allowedGuilds.has(channelGuild),
    });
    log(`slash /${interaction.commandName} ${group ? group + " " : ""}${sub} user=${interaction.user.id} channel=${channelId} started=${res.started ? "yes" : "no"}`);
    if (res.started) {
      silence.resume(channelId);
      const here = channelId === interaction.channelId;
      const reply = here ? res.reply : `C'est lancé dans <#${channelId}>. ${massacre ? 'Il va regretter.' : "J'arrive avec un sujet."}`;
      await interaction.reply({ content: reply, flags: 64, allowedMentions: { parse: [] } }).catch((err) => log(`slash /rafale reply failed: ${err.message}`));
      const ch = chosen || interaction.channel;
      const guild = (ch && ch.guild) || interaction.guild;
      const ok = await rafaleMod.postStartSafely(
        () => fireRafaleStart({ record: res.started, guild, channel: ch, requester: interaction.user, member: interaction.member, topic }),
        log,
      );
      log(`slash /${interaction.commandName} start ${ok ? "handled" : "failed"} channel=${channelId} bot=${res.started.bot_id}`);
      return;
    }
    const here = channelId === interaction.channelId;
    if (res.announce && !here) {
      await interaction.reply({ content: `Fait, dans <#${channelId}>.`, flags: 64 }).catch(() => {});
      await rafaleAnnounce(channelId, res.announce.text);
      return;
    }
    await interaction.reply({
      content: res.reply,
      allowedMentions: { parse: [] },
      ...(res.ephemeral ? { flags: 64 } : {}),
    }).catch((err) => log(`slash /rafale reply failed: ${err.message}`));
  }

  async function rafaleTick() {
    try {
      for (const st of rafaleState.tick()) {
        log(`rafale auto-stop channel=${st.record.channel_id} bot=${st.record.bot_id} reason=${st.reason} messages=${st.record.bot_messages}`);
      }
    } catch (err) {
      log(`rafale tick error: ${err.message}`);
    }
  }
  setInterval(rafaleTick, 30_000).unref();

  async function handleFicheCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const userId = interaction.user.id;
    const now = Date.now();
    const targetUser = interaction.options.getUser('membre');
    const targetMember = interaction.options.getMember('membre');
    // Fiche / portrait rôti : refusé sur un membre protégé, sauf par lui-même ou Onirez.
    if (targetUser && protegeMod.shouldRefuseTarget({ requesterId: userId, targetId: targetUser.id })) {
      log(`slash /fiche refused: protected target=${targetUser.id} user=${userId}`);
      await interaction.reply({ content: protegeMod.refusalLine(), allowedMentions: { parse: [] }, flags: 64 }).catch(() => {});
      return;
    }
    const memberInfo = slash.ficheMemberInfo(targetMember, targetUser);
    const target = targetUser ? {
      id: targetUser.id,
      username: targetUser.username,
      display_name: targetMember?.displayName || targetUser.globalName || targetUser.username,
      bot: Boolean(targetUser.bot),
    } : null;
    const context = (target && !userMem.isOptedOut(target.id))
      ? userMem.contextFor(target.id, { limit: USERMEM_AUTHOR_LIMIT, max: 220, role: 'target' })
      : undefined;
    let rank = null;
    if (target && slash.storedFicheReply(target.id, target.display_name)) {
      try {
        const board = userMem.leaderboard({ period: 'tout', limit: 200, selfId: client.user?.id });
        const idx = (board.rows || []).findIndex((r) => r.id === target.id);
        if (idx >= 0) rank = idx + 1;
      } catch { /* rank is optional */ }
    }
    const plan = slash.planFicheCommand({
      target,
      selfId: client.user?.id,
      isOptedOut: (id) => userMem.isOptedOut(id),
      stored: (id, name, opts) => slash.storedFicheReply(id, name, opts),
      member: memberInfo,
      context,
      rank,
      cooldown: slash.checkCooldown(slash.FICHE, userId, slash.FICHE_COOLDOWN_MS, now),
      hourly: slash.checkFicheHourly(now),
      webhookConfigured: webhookConfigured(),
    });
    // Instant stored fiche: no AI, no defer, no quota.
    if (plan.mode === 'stored') {
      log(`slash /fiche stored user=${userId} target=${target.id} bot=${target.bot ? 'yes' : 'no'}`);
      await interaction.reply(plan.reply).catch((err) => log(`slash /fiche stored reply failed: ${err.message}`));
      return;
    }
    if (plan.mode === 'local') {
      log(`slash /fiche local user=${userId} target=${target && target.id} reason=${plan.reason}`);
      await interaction.reply(plan.reply).catch(() => {});
      return;
    }

    // AI portrait path for members (and bots) without a stored fiche.
    // plan.pending is fully built by the planner — never reads a `present`
    // variable from the stored-fiche branch (v94 regression: "present is not defined").
    slash.markCooldown(slash.FICHE, userId, now);
    await interaction.deferReply();
    slash.markFicheHourly(now);
    const applicationId = interaction.applicationId || client.application?.id || BOT_APP_ID;
    slash.savePending({
      id: interaction.id,
      applicationId,
      token: interaction.token,
      channelId: interaction.channelId,
      guildId: interaction.guildId,
      userId,
      targetId: plan.pending.targetId,
      targetName: plan.pending.targetName,
      targetAvatar: plan.pending.targetAvatar,
      targetColor: plan.pending.targetColor,
      targetStats: plan.pending.targetStats,
      now,
    });
    const inAgents = channelInAgents(interaction.guild, interaction.channelId);
    const payload = slash.buildFichePayload({
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      inAgents,
      requester: slashAuthor(interaction),
      target,
      targetContext: plan.context,
      interactionId: interaction.id,
      member: memberInfo,
    });
    if (slash.payloadContainsSecret(payload, interaction.token)) {
      log('slash /fiche aborted: payload would have included the interaction token');
      try {
        await slash.followUpFiche({ applicationId, token: interaction.token, content: 'J\'ai merdé, réessaie.' });
      } catch (err) {
        log(`slash /fiche token-guard follow-up failed: ${err.message}`);
      }
      slash.deletePending(interaction.id);
      return;
    }
    log(`slash /fiche user=${userId} target=${target.id} bot=${target.bot ? 'yes' : 'no'} interaction=${interaction.id} in_agents=${inAgents}`);
    const ok = await postWebhook(shrinkPayload(payload) || payload);
    if (!ok) {
      log(`slash /fiche webhook failed interaction=${interaction.id}`);
      try {
        await slash.followUpFiche({ applicationId, token: interaction.token, content: 'J\'ai merdé, réessaie.' });
      } catch (err) {
        log(`slash /fiche failure follow-up failed: ${err.message}`);
      }
      slash.deletePending(interaction.id);
    }
  }

  async function handleRestartCommand(interaction) {
    const userId = interaction.user?.id;
    const decision = restart.decideRestart({
      userId,
      creatorId: CREATOR_USER_ID,
      now: Date.now(),
      lastAt: lastRestartAt,
    });
    // Never trust a username: only interaction.user.id is checked.
    if (!decision.ok) {
      log(`slash /restart refused user=${userId} reason=${decision.reason}`);
      await interaction.reply({ content: decision.reply, flags: 64 }).catch(() => {});
      return;
    }
    lastRestartAt = Date.now();
    healthLog.record('stop', `/restart par ${userId}`);
    await interaction.reply({ content: decision.reply, flags: 64 }).catch((err) => {
      log(`slash /restart reply failed: ${err.message}`);
    });
    setTimeout(() => process.exit(1), 3000).unref();
    await restart.performRestart({
      userId,
      log,
      destroy: () => client.destroy(),
      exit: (code) => process.exit(code),
    });
  }

  // ---- data-protection confirmation (src/data_delete.js) ----
  // forget / optout never run on a chat ask or a routine call: they post an embed
  // that mentions the creator. Only a click by the creator executes the request.
  async function handleDataDeleteButton(interaction, decision, requestId) {
    const clicker = interaction.user.id;
    if (interaction.guildId && !allowedGuilds.has(interaction.guildId)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    if (clicker !== config.CREATOR_ID) {
      log(`data-delete click refused request=${requestId} clicker=${clicker} reason=not creator`);
      dataDelete.handleButton({ requestId, decision, clickerId: clicker, messageId: interaction.message?.id }).catch(() => {});
      await interaction.reply({ content: 'Seul Onirez peut valider ou refuser cette demande.', flags: 64 }).catch(() => {});
      return;
    }
    await interaction.deferUpdate();
    log(`data-delete click request=${requestId} decision=${decision} clicker=${clicker}`);
    const res = await dataDelete.handleButton({ requestId, decision, clickerId: clicker, messageId: interaction.message?.id });
    if (!res.ok && res.ephemeral) await interaction.followUp({ content: res.ephemeral, flags: 64 }).catch(() => {});
    log(`data-delete result request=${requestId} decision=${decision} status=${res.request?.status || 'n/a'} ok=${res.ok}`);
  }

  setInterval(() => {
    dataDelete.sweepExpired().catch((err) => log(`data-delete sweep error: ${err.message}`));
  }, 30_000).unref();
  setTimeout(() => { dataDelete.sweepExpired().catch(() => {}); }, 10_000).unref();
  // Same for action plans: grey out the embed and disable the buttons when the countdown ends.
  setInterval(() => {
    require('./mod').sweepExpiredPlans().catch((err) => log(`plan sweep error: ${err.message}`));
  }, 30_000).unref();

  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) {
        const name = interaction.commandName;
        if (name === restart.COMMAND_NAME) {
          await handleRestartCommand(interaction);
          return;
        }
        if (name === silenceMod.COMMAND_NAME) {
          await silenceMod.handleCommand(interaction, { guildAllowed: slashAllowed(interaction), creatorId: CREATOR_USER_ID, stop: stopConversation });
          return;
        }
        if (name === protegeMod.COMMAND_NAME) {
          await handleProtegeCommand(interaction);
          return;
        }
        if (name === economy.COMMAND_NAME) {
          await handleJetonsCommand(interaction);
          return;
        }
        if (name === blackjack.COMMAND_NAME) {
          await handleBlackjackCommand(interaction);
          return;
        }
        if (name === elo.COMMAND_NAME) {
          await handleEloCommand(interaction);
          return;
        }
        if (name === duel.COMMAND_NAME) {
          await handleDuelCommand(interaction);
          return;
        }
        if (name === mesDonnees.COMMAND_NAME) {
          await handleMesDonneesCommand(interaction);
          return;
        }
        if (name === slash.STATS) {
          await handleStatsCommand(interaction);
          return;
        }
        if (name === slash.FICHE) {
          await handleFicheCommand(interaction);
          return;
        }
        if (name === rafaleMod.COMMAND_NAME || name === rafaleMod.MASSACRE_NAME) {
          await handleRafaleCommand(interaction);
          return;
        }
        if (name === modelSwitchMod.COMMAND_NAME) {
          await modelSwitch.handleCommand(interaction, slashAllowed(interaction));
          return;
        }
        if (name === modelProvenanceMod.COMMAND_NAME) {
          await modelProvenance.handleCommand(interaction, slashAllowed(interaction));
          return;
        }
      }
      if (interaction.isModalSubmit && interaction.isModalSubmit()) {
        const mod = blackjack.MODAL_RE.exec(interaction.customId || '');
        if (mod) { await handleBlackjackModal(interaction, mod[1]); return; }
        const em = echecs.MODAL_RE.exec(interaction.customId || '');
        if (em) await handleEchecsModal(interaction, em[1]);
        return;
      }
      if ((interaction.isButton() || (interaction.isStringSelectMenu && interaction.isStringSelectMenu())) && echecs.BUTTON_RE.test(interaction.customId || '')) {
        const ec = echecs.BUTTON_RE.exec(interaction.customId);
        await handleEchecsButton(interaction, ec[1], ec[2], ec[3]);
        return;
      }
      if (!interaction.isButton()) return;
      const p4 = puissance4.BUTTON_RE.exec(interaction.customId || '');
      if (p4) {
        await handlePuissance4Button(interaction, p4[1], p4[2], p4[3]);
        return;
      }
      const bj = blackjack.BUTTON_RE.exec(interaction.customId || '');
      if (bj) {
        await handleBlackjackButton(interaction, bj[1], bj[2]);
        return;
      }
      const dl = duel.BUTTON_RE.exec(interaction.customId || '');
      if (dl) {
        await handleDuelButton(interaction, dl[1], dl[2], dl[3]);
        return;
      }
      const dd = dataDelete.BUTTON_RE.exec(interaction.customId || '');
      if (dd) {
        await handleDataDeleteButton(interaction, dd[1], dd[2]);
        return;
      }
      const m = PLAN_BUTTON_RE.exec(interaction.customId || '');
      if (!m) return;
      const [, decision, planId] = m;
      const clicker = interaction.user.id;
      const inAllowed = interaction.guildId ? allowedGuilds.has(interaction.guildId) : true;
      if (!inAllowed) {
        await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
        return;
      }
      const plan = mod().getPlan(planId);
      if (!plan) {
        await interaction.reply({ content: 'Plan introuvable.', flags: 64 }).catch(() => {});
        return;
      }
      if (plan.requester_id !== clicker) {
        log(`plan click refused plan=${planId} clicker=${clicker} reason=not requester`);
        try { fs.appendFileSync(config.MOD_LOG, `${localTs().slice(0, 19)} plan click refused ${planId} clicker=${clicker} action=${decision} not the requester\n`); } catch { /* journal facultatif */ }
        await interaction.reply({ content: 'Pas touche : seul le demandeur de ce plan peut le confirmer ou l\'annuler.', flags: 64 }).catch(() => {});
        return;
      }
      await interaction.deferUpdate();
      log(`plan click plan=${planId} decision=${decision} clicker=${clicker}`);
      const res = decision === 'confirm'
        ? await mod().executePlan(planId, clicker, interaction.message?.id)
        : await mod().cancelPlan(planId, clicker, interaction.message?.id);
      if (!res.ok && res.ephemeral) {
        await interaction.followUp({ content: res.ephemeral, flags: 64 }).catch(() => {});
      }
      log(`plan result plan=${planId} decision=${decision} status=${res.plan?.status || 'n/a'} ok=${res.ok}`);
    } catch (err) {
      log(`interactionCreate error: ${err.message}`);
      try {
        const msg = interaction.isChatInputCommand?.() ? 'Erreur pendant la commande.' : 'Erreur pendant le traitement du plan.';
        if (interaction.deferred || interaction.replied) await interaction.followUp({ content: msg, flags: 64 });
        else await interaction.reply({ content: msg, flags: 64 });
      } catch { /* ignore */ }
    }
  });
}

module.exports = { createSlash };
