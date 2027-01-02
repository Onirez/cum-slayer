'use strict';
// Commandes et boutons des jeux : /pfc, /echecs, /puissance4, /roy, /braquage, /casse, /blackjack, /mines, /pont, /hilo, /crash, /roulette,
// /baccarat, /poker, /chaos, /reflexe, /qui-a-dit, avec une minuterie commune pour les délais. Extrait de slash_handlers.js ;
// le pont fournit client, log et slashAllowed. Aucun modèle, aucune modification Discord. chatGame lance aussi ces commandes
// depuis la conversation (src/jeux_chat.js).
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const slash = require('./slash');
const duel = require('./duel');
const economy = require('./economy');
const v2 = require('./v2');
const onServer = require('./on_server');
const blackjack = require('./blackjack');
const echecs = require('./echecs');
const puissance4 = require('./puissance4');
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
const pluie = require('./pluie');
const { newId } = require('./game_table');
const quiadit = require('./quiadit');
const braquage = require('./braquage');
const balanceChart = require('./balance_chart');
const bourse = require('./bourse');
const airdrop = require('./airdrop');
const cadeau = require('./cadeau');
const aide = require('./aide');
const replay = require('./replay');
const casse = require('./casse');
const stakes = require('./duel_stakes');
const scope = require('./scope');
const jeuxChat = require('./jeux_chat');
const arena = require('./arena');
const config = require('./config');

// Refus venus de la caisse (src/economy.js) : pas assez de ROY, pas de compte, banque muette.
const MONEY = new Set(['funds', 'account', 'api']);
// Refus d'une mise de duel (src/duel_stakes.js) : montant hors limites, ou refus de la caisse.
const stakeText = (res, mine = true) => economy.moneyWhy(res) || (res.reason === 'stake'
  ? `Mise entre ${stakes.MIN} et ${economy.fmt(stakes.MAX)} ${economy.UNIT}.`
  : `Pas assez de ${economy.UNIT} pour ${mine ? 'cette mise' : 'suivre la mise'} : il t'en manque ${economy.fmt(res.need - res.balance)} (solde ${economy.money(res.balance, false)}).`);
const fundsText = (bet, balance) => `Pas assez de ${economy.UNIT} : il t'en manque ${economy.fmt(bet - balance)} (solde ${economy.money(balance, false)}). \`/roy quotidien\` t'en donne ${economy.DAILY} par jour${balance < economy.LOAN_UNDER ? `, et une fois pris, \`/roy pret\` t'en avance ${economy.LOAN}` : ''}.`;
const whoOf = (u, m) => ({ name: m?.displayName || u.displayName || u.username || 'Membre', avatar: u.displayAvatarURL ? u.displayAvatarURL({ size: 64 }) : null });
const nameOf = (u, m) => String((m && m.displayName) || u.globalName || u.username).replace(/[*_`~|>\\]/g, '').slice(0, 32) || 'joueur';
// « Qui a dit ça ? » ne cite que des salons que @everyone peut lire (ni NSFW, ni fil privé).
function everyoneReads(guild) {
  return (channelId) => {
    const ch = guild && guild.channels.cache.get(channelId);
    if (!ch || ch.type === ChannelType.PrivateThread || ch.nsfw || (ch.parent && ch.parent.nsfw)) return false;
    const perms = ch.permissionsFor(guild.roles.everyone);
    return Boolean(perms && perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]));
  };
}

function createGames({ client, log, slashAllowed }) {
  // Le bot qui porte ce jeu : celui du casino, ou celui de L'Arène (src/arena.js).
  const isMe = (id) => id === client.user?.id || id === arena.botId();

  // ---- paiement d'une mise : l'API des ROY peut traîner, et Discord n'attend que 3 s ----
  const SLOW_CHARGE_MS = 1_200;
  // Comme economy.charge ; s'il traîne, on accuse réception en attendant. La suite du code répond comme d'habitude.
  async function paying(interaction, what, action) {
    let ack = null;
    // Une partie lancée en parlant n'a pas de délai à tenir.
    const late = typeof interaction.deferReply === 'function' ? setTimeout(() => { ack = answerLater(interaction); }, SLOW_CHARGE_MS) : null;
    try { return await economy.charge(interaction.user.id, what, action); } finally { clearTimeout(late); if (ack) await ack; }
  }
  // Accuse réception, puis fait passer reply / update par la réponse différée. Un bouton ou la fenêtre d'un message : rien ne
  // s'affiche en attendant. Une commande : « réfléchit… », retiré avant un refus pour qu'il reste privé.
  function answerLater(interaction) {
    const onMessage = Boolean(interaction.message);
    const failed = (err) => log(`slow charge ack failed: ${err.message}`);
    const ack = (onMessage ? interaction.deferUpdate() : interaction.deferReply()).catch(failed);
    const edit = interaction.editReply.bind(interaction);
    Object.assign(interaction, {
      deferUpdate: () => ack,
      update: edit,
      reply: async (o) => {
        if (!onMessage && !(o.flags & 64)) return edit(o);
        if (!onMessage) await interaction.deleteReply().catch(failed);
        return interaction.followUp(o);
      },
    });
    return ack;
  }

  // ---- partie jamais affichée ----
  // Discord a refusé le premier message d'une partie : elle est annulée et la mise rendue tout de suite (demandé par le créateur
  // le 26 déc. 2026). Jamais si la partie a déjà un message ailleurs : les autres la voient et la jouent.
  const DROP = {
    blackjack: (id, user) => blackjack.abort(id, user), mines: (id, user) => mines.abort(id, user), pont: (id, user) => pont.abort(id, user), poulet: (id, user) => poulet.abort(id, user),
    hilo: (id, user) => hilo.abort(id, user), baccarat: (id, user) => baccarat.clear(id, user),
    crash: (id, user) => crash.abort(id, user), roulette: (id, user) => roulette.clear(id, user), casse: (id, user) => casse.quit(id, user),
    poker: (id, user) => poker.quit(id, user), chaos: (id, user) => chaos.quit(id, user),
    pluie: (id, user) => pluie.abort(id, user),
    pfc: (id, user) => duel.refuse(id, user), echecs: (id, user) => echecs.refuse(id, user), puissance4: (id, user) => puissance4.refuse(id, user),
  };
  async function unseen(interaction, g, name) {
    if (g.message || g.state === 'done' || !DROP[name](g.id, interaction.user.id).ok) return;
    log(`${name} unseen game cancelled user=${interaction.user.id} id=${g.id}`);
    await interaction.reply({ content: 'La partie n’a pas pu s’afficher : elle est annulée et ta mise est rendue.', flags: 64 }).catch(() => {});
  }

  // ---- /pfc : pierre-feuille-ciseaux (src/duel.js) ----
  // Les messages de duel.js sont au format API ; discord.js veut `allowedMentions`.
  const duelOpts = (message) => {
    const m = v2.fromEmbed(economy.coins(economy.crowned(message, client.user?.id)));
    // Components V2 : ni content ni embeds, et null / [] pour les retirer d'un message qui en avait.
    if (m.flags & v2.FLAG) return { content: null, embeds: [], components: m.components, flags: m.flags, allowedMentions: m.allowed_mentions };
    return { content: m.content ?? '', embeds: m.embeds || [], components: m.components, allowedMentions: m.allowed_mentions };
  };

  async function handlePfcCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const userId = interaction.user.id;
    const target = interaction.options.getUser('membre');
    const refuse = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    if (!target) { await refuse('Choisis un membre à défier. Contre mon IA : `/echecs` ou `/puissance4` sans membre.'); return; }
    if (target.id === userId) { await refuse('Te battre contre toi-même, très fort. Choisis quelqu\'un d\'autre.'); return; }
    if (target.bot) { await refuse('Au pierre-feuille-ciseaux, je ne duelle pas contre les bots. Contre mon IA : `/echecs` ou `/puissance4`.'); return; }
    const cd = slash.checkCooldown(duel.COMMAND_NAME, userId, duel.COOLDOWN_MS);
    if (!cd.ok) { await refuse('Doucement, laisse-moi respirer entre deux duels.'); return; }
    const names = { [userId]: nameOf(interaction.user, interaction.member), [target.id]: nameOf(target, interaction.options.getMember('membre')) };
    const stake = interaction.options.getInteger('mise') || 0;
    const res = await paying(interaction, 'duel', () => duel.challenge({ channelId: interaction.channelId, a: userId, b: target.id, names, stake }));
    if (!res.ok) { await refuse(res.reason === 'busy' ? 'Toi ou lui avez déjà un duel en cours. Finissez-le d\'abord.' : stakeText(res)); return; }
    slash.markCooldown(duel.COMMAND_NAME, userId);
    log(`slash /pfc user=${userId} target=${target.id}${stake ? ` stake=${stake}` : ''} channel=${interaction.channelId} id=${res.game.id}`);
    try {
      await interaction.reply(duelOpts(duel.challengeMessage(res.game)));
    } catch (err) {
      log(`slash /pfc reply failed: ${err.message}`);
      await unseen(interaction, res.game, 'pfc');
      return;
    }
    res.game.message = await interaction.fetchReply().catch((err) => { log(`slash /pfc fetch failed: ${err.message}`); return null; });
  }

  async function handleDuelButton(interaction, action, id, moveKey) {
    const clicker = interaction.user.id;
    const priv = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    if (action === 'again') {
      // « Rejouer » : un nouveau défi dans un nouveau message (pour notifier l'adversaire), le résultat reste affiché sans le bouton.
      if (!slash.checkCooldown(duel.COMMAND_NAME, clicker, duel.COOLDOWN_MS).ok) { await priv('Doucement, laisse-moi respirer entre deux duels.'); return; }
      const res = await paying(interaction, 'duel', () => duel.rematch(id, clicker));
      if (!res.ok) {
        await priv({ gone: 'Ce duel est trop vieux : relance avec `/pfc`.', not_player: 'Seuls les deux joueurs de ce duel peuvent rejouer.', busy: 'Toi ou ton adversaire avez déjà un duel en cours.' }[res.reason] || stakeText(res));
        return;
      }
      slash.markCooldown(duel.COMMAND_NAME, clicker);
      log(`duel rematch user=${clicker} id=${res.game.id} from=${id}`);
      // Le bouton seul : le bloc est fait de composants, les retirer tous viderait le message (refusé par Discord).
      const rows = v2.mapButtons(interaction.message.components.map((r) => (r.toJSON ? r.toJSON() : r)), (buttons) => buttons.filter((b) => b.custom_id !== `duel:again:${id}`));
      await interaction.update({ components: rows }).catch((err) => log(`duel rematch update failed: ${err.message}`));
      res.game.message = await interaction.followUp(duelOpts(duel.challengeMessage(res.game))).catch((err) => { log(`duel rematch reply failed: ${err.message}`); return null; });
      await unseen(interaction, res.game, 'pfc');
      return;
    }
    const g = duel.get(id);
    if (!g) { await priv('Ce duel est terminé ou expiré.'); return; }
    if (action === 'ref' && (clicker === g.a || clicker === g.b)) {
      // Le défié refuse, ou le défieur retire son défi.
      const res = duel.refuse(id, clicker);
      if (!res.ok) { await priv('Ce duel a déjà commencé : finis-le.'); return; }
      await interaction.update(duelOpts(duel.declinedMessage(g, Math.random, res.cancelled))).catch((err) => log(`duel refuse update failed: ${err.message}`));
      return;
    }
    if (action === 'acc' || action === 'ref') {
      if (clicker !== g.b) { await priv('Pas touche : seul le défié peut répondre.'); return; }
      const res = await paying(interaction, 'duel', () => duel.accept(id, clicker));
      if (!res.ok) { await priv(MONEY.has(res.reason) ? stakeText(res, false) : 'Ce duel est terminé ou expiré.'); return; }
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
    if (res.status === 'done') log(`duel done id=${id} winner=${res.winner} paid=${res.result && res.result.paid ? 'yes' : 'no'}`);
    await interaction.update(duelOpts(duel.afterMove(res))).catch((err) => log(`duel update failed: ${err.message}`));
    g.message = interaction.message;
  }

  function sweepDuel() {
    for (const item of duel.sweep()) {
      log(`duel ${item.kind} id=${item.game.id}`);
      const m = item.game.message;
      if (m) m.edit(duelOpts(duel.sweepMessage(item))).catch((err) => log(`duel sweep edit failed: ${err.message}`));
    }
  }

  // ---- /roy et /blackjack (src/economy.js, src/blackjack.js) ----
  const refunded = economy.open(log);
  if (refunded) log(`economy: ${refunded} mise(s) en cours rendue(s) au démarrage`);

  // Don : /roy donner, ou /pay en plus court. Refus en privé.
  async function handleGiveCommand(interaction) {
    if (!(await allowed(interaction))) return;
    const target = interaction.options.getUser('membre');
    const amount = interaction.options.getInteger('montant');
    if (target.bot) { await priv(interaction, `Les bots n'ont pas de ${economy.UNIT}.`); return; }
    if (!interaction.options.getMember('membre')) { await priv(interaction, 'Ce membre n\'est plus sur le serveur.'); return; }
    const res = await economy.give(interaction.user.id, target.id, amount);
    if (!res.ok) {
      await priv(interaction, economy.moneyWhy(res) || {
        self: 'Te donner à toi-même, ça s\'appelle ne rien faire.', amount: 'Montant invalide.', funds: `Tu n'as que ${economy.money(res.balance ?? 0, false)}.`,
        noaccount: `Cette personne n'a pas encore de compte ROY : il lui suffit de se connecter une fois avec Discord sur ${config.royApiUrl()}.`,
      }[res.reason] || 'Don refusé par la banque du Royaume.');
      return;
    }
    log(`slash /${interaction.commandName} donner user=${interaction.user.id} target=${target.id} amount=${amount}`);
    await interaction.reply(duelOpts(economy.giveMessage(interaction.user.id, target.id, res))).catch((err) => log(`slash /${interaction.commandName} donner reply failed: ${err.message}`));
  }

  const loanWhy = (res) => economy.moneyWhy(res) || ({
    owed: `Tu as déjà un prêt : la banque reprend ${economy.money(economy.LOAN_DUE, false)} sur ton prochain quotidien, ensuite tu pourras réemprunter.`,
    rich: `La banque prête seulement à ceux qui ont moins de ${economy.money(economy.LOAN_UNDER, false)} : tu as ${economy.money(res.balance, false)}.`,
    daily: `Ton quotidien est prêt : prends-le d'abord avec \`/roy quotidien\`, rien à rendre.`,
    bank: 'La banque est à sec elle aussi : elle ne peut pas te prêter pour le moment.',
  }[res.reason]);

  async function handleBankCommand(interaction) {
    const failed = (err) => log(`slash /roy banque failed: ${err.message}`);
    await interaction.deferReply().catch(failed); // l'API et le dessin peuvent dépasser les 3 s
    const { points, ...m } = await economy.bankView(undefined, [`${casse.openText()}\n${braquage.alarmText(braquage.alarm())}`]);
    let files = [];
    if (points.length) {
      try { files = [{ attachment: balanceChart.png(points), name: 'banque.png' }]; } catch (err) { failed(err); delete m.embeds[0].image; }
    }
    await interaction.editReply({ ...duelOpts(m), files }).catch(failed);
  }

  async function handleRoyCommand(interaction) {
    if (!slashAllowed(interaction)) {
      await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
      return;
    }
    const sub = interaction.options.getSubcommand();
    let m;
    if (['classement', 'casino', 'braqueurs', 'stats'].includes(sub) && !onServer.home(interaction.user.id)) { await priv(interaction, 'Les classements et les stats sont réservés aux membres du Royaume et de ROY Community.'); return; }
    if (sub === 'donner') { await handleGiveCommand(interaction); return; }
    if (sub === 'banque') { await handleBankCommand(interaction); return; }
    if (sub === 'quotidien') {
      await economy.fresh(interaction.user.id);
      const res = economy.claimDaily(interaction.user.id);
      if (res.reason) { await priv(interaction, economy.moneyWhy(res)); return; }
      m = economy.dailyMessage(res);
    } else if (sub === 'classement') {
      await economy.fresh(null); // tout le monde
      m = await board(interaction, 'riches');
      watchBoard(interaction.user.id, interaction, m);
    } else if (sub === 'casino') {
      m = await board(interaction, 'casino', interaction.options.getString('jeu'));
    } else if (sub === 'stats') {
      const target = interaction.options.getUser('membre');
      m = economy.statsMessage(target?.id, target ? whoOf(target, interaction.options.getMember('membre')) : null, null, interaction.user.id);
    } else if (sub === 'jackpot') {
      await economy.fresh(null); // les montants dépendent aussi de la banque
      m = economy.jackpotMessage('pot', interaction.user.id);
    } else if (sub === 'aide') {
      m = aide.message('gagner', interaction.user.id);
    } else if (sub === 'braqueurs') {
      m = await board(interaction, 'braqueurs');
    } else if (sub === 'boutique') {
      m = await linked(shopOf(interaction.user.id), interaction.guildId);
    } else if (sub === 'titre') {
      await pickTitle(interaction, interaction.options.getString('choix'), interaction.options.getString('texte'));
      return;
    } else if (sub === 'joker') {
      await askJoker(interaction);
      return;
    } else if (sub === 'pluie') {
      // Pluie de ROY : la somme est prélevée, le message ramasse les inscrits pendant 10 min ; refus en privé.
      const res = await paying(interaction, 'Pluie de ROY', () => pluie.start({ hostId: interaction.user.id, channelId: interaction.channelId, amount: interaction.options.getInteger('montant') }));
      if (!res.ok) {
        await priv(interaction, economy.moneyWhy(res) || { busy: 'Une pluie tombe déjà : attends qu’elle finisse.', closed: res.text, funds: `Il te faut ${economy.money(res.need, false)} : tu n'as que ${economy.money(res.balance, false)}.` }[res.reason] || 'Montant non proposé.');
        return;
      }
      log(`slash /roy pluie user=${interaction.user.id} amount=${res.game.amount} id=${res.game.id}`);
      await replyGame(interaction, res.game, pluie.gameMessage, 'pluie');
      return;
    } else if (sub === 'couronne') {
      await askCrown(interaction);
      return;
    } else if (sub === 'caution') {
      // Caution : sortir un autre membre de prison, l'argent va à la banque ; refus en privé.
      const target = interaction.options.getUser('membre');
      const res = await paying(interaction, 'Caution d\'un membre', () => economy.bail(interaction.user.id, target.id));
      if (!res.ok) {
        await priv(interaction, economy.moneyWhy(res) || {
          self: 'Payer sa propre caution, ça ne marche pas : demande à un pote.',
          free: `<@${target.id}> n'est pas en prison.`,
          jail: '🚔 Tu es en prison aussi : quelqu\'un de libre doit payer.',
          funds: `La caution coûte ${economy.money(res.price ?? 0, false)} : tu n'as que ${economy.money(res.balance ?? 0, false)}.`,
        }[res.reason]);
        return;
      }
      log(`slash /roy caution user=${interaction.user.id} target=${target.id} price=${res.price}`);
      m = economy.bailMessage(interaction.user.id, target.id, res);
    } else if (sub === 'pret') {
      // Prêt de la banque, repris sur le quotidien suivant ; refus en privé.
      await economy.fresh(interaction.user.id);
      const res = economy.borrow(interaction.user.id);
      if (!res.ok) {
        await priv(interaction, loanWhy(res));
        return;
      }
      log(`slash /roy pret user=${interaction.user.id} amount=${economy.LOAN}`);
      m = economy.loanMessage(interaction.user.id, res);
    } else {
      const target = interaction.options.getUser('membre') || interaction.user;
      // Le bot lui-même : la banque du Royaume.
      if (target.bot && target.id !== client.user?.id) { await interaction.reply({ content: `Les bots n'ont pas de ${economy.UNIT}.`, flags: 64 }).catch(() => {}); return; }
      const member = interaction.options.getMember?.('membre') || (target.id === interaction.user.id ? interaction.member : null);
      await economy.fresh(target.bot ? null : target.id);
      m = target.bot ? economy.bankMessage(undefined, [`${casse.openText()}\n${braquage.alarmText(braquage.alarm())}`]) : economy.balanceMessage(target.id, whoOf(target, member));
      if (!target.bot) { watch(target.id, interaction, whoOf(target, member)); m = await linked(m, interaction.guildId); }
    }
    await interaction.reply(duelOpts(m)).catch((err) => log(`slash /roy ${sub} reply failed: ${err.message}`));
  }

  // ---- /replay : revoir une partie, coup par coup ----
  const NO_REPLAY = 'Pas de partie à ce numéro : mines, pont et Chaos seulement, et les plus vieilles s\'oublient.';
  async function handleReplayCommand(interaction) {
    if (!(await allowed(interaction))) return;
    const m = replay.message(interaction.options.getInteger('numero'), interaction.user.id);
    if (!m) { await priv(interaction, NO_REPLAY); return; }
    await interaction.reply(duelOpts(m)).catch((err) => log(`slash /replay reply failed: ${err.message}`));
  }
  async function handleReplayButton(interaction, no, step) {
    if (!(await allowed(interaction))) return;
    const m = replay.message(no, interaction.user.id, step);
    if (!m) { await priv(interaction, NO_REPLAY); return; }
    await interaction.update(duelOpts(m)).catch((err) => log(`replay button failed: ${err.message}`));
  }

  // « Ouvrir mon cadeau » (src/cadeau.js).
  async function handleGiftButton(interaction) {
    if (!(await allowed(interaction))) return;
    const userId = interaction.user.id;
    await economy.fresh(userId);
    const res = cadeau.claim(userId, interaction.member?.joinedTimestamp);
    if (!res.ok) { await priv(interaction, res.text); return; }
    log(`cadeau open user=${userId}`);
    await interaction.update(duelOpts(res.message)).catch((err) => log(`cadeau update failed: ${err.message}`));
  }

  // « Attraper » sous un airdrop : le message montre qui est sur le coup, les refus sont privés.
  async function handleAirdropButton(interaction, dropId) {
    if (!(await allowed(interaction))) return;
    const userId = interaction.user.id;
    await economy.fresh(userId);
    const res = airdrop.grab(dropId, userId);
    if (!res.ok) { await priv(interaction, res.text); return; }
    log(`airdrop grab user=${userId}`);
    await interaction.update(duelOpts(res.message)).catch((err) => log(`airdrop grab update failed: ${err.message}`));
  }

  // Stats instantanées (demandé par le créateur le 28 déc. 2026) : le dernier /roy solde affiché d'un membre suit ses changements de
  // solde et de bilan, tant que Discord laisse modifier la réponse (15 min). Une modification au plus toutes les 2 s.
  const WATCH_MS = 14 * 60_000;
  const watched = new Map(); // membre -> { interaction, who, until, timer }
  function watch(id, interaction, who, claimed = null, tab = 'solde') { // claimed : la ligne du quotidien ou du prêt pris à l'instant, gardée ; tab : l'onglet affiché
    clearTimeout(watched.get(id)?.timer);
    watched.set(id, { interaction, who, claimed, tab, until: Date.now() + WATCH_MS, timer: null });
    if (watched.size > 200) watched.delete(watched.keys().next().value);
  }
  const unwatch = (id) => { clearTimeout(watched.get(id)?.timer); watched.delete(id); };
  // Le classement des riches suit de même les soldes (demandé par le créateur le 30 déc. 2026) : le dernier affiché par chaque membre,
  // modifié seulement quand ce qu'il montre change.
  const boards = new Map(); // membre qui l'a demandé -> { interaction, shown, until, timer }
  const unwatchBoard = (id) => { clearTimeout(boards.get(id)?.timer); boards.delete(id); };
  function watchBoard(ownerId, interaction, message) {
    unwatchBoard(ownerId);
    boards.set(ownerId, { interaction, shown: JSON.stringify(duelOpts(message)), until: Date.now() + WATCH_MS, timer: null });
    if (boards.size > 50) unwatchBoard(boards.keys().next().value);
  }
  function refreshBoards() {
    for (const [ownerId, w] of boards) {
      if (w.timer) continue;
      if (Date.now() > w.until) { unwatchBoard(ownerId); continue; }
      w.timer = setTimeout(() => {
        w.timer = null;
        if (boards.get(ownerId) !== w) return;
        const o = duelOpts(economy.leaderboardMessage(undefined, ownerId));
        const shown = JSON.stringify(o);
        if (shown === w.shown) return;
        w.shown = shown;
        w.interaction.editReply(o).catch(() => unwatchBoard(ownerId));
      }, 2000);
      w.timer.unref?.();
    }
  }
  economy.onBalance((id) => {
    refreshBoards();
    const w = watched.get(id);
    if (!w || w.timer) return;
    if (Date.now() > w.until) { unwatch(id); return; }
    w.timer = setTimeout(() => {
      w.timer = null;
      if (watched.get(id) !== w) return;
      balanceOpts(w.interaction.guildId, id, w.who, w.claimed, w.tab).then((o) => w.interaction.editReply(o)).catch(() => unwatch(id));
    }, 2000);
    w.timer.unref?.();
  });

  // « Prendre mon quotidien » : sous son propre solde, le message se met à jour ; ailleurs (rapport de minuit, solde d'un autre),
  // réponse publique sans ping. Déjà pris : refus privé.
  async function handleDailyButton(interaction, ownerId) {
    if (!(await allowed(interaction))) return;
    const userId = interaction.user.id;
    await economy.fresh(userId);
    const res = economy.claimDaily(userId);
    if (res.reason) { await priv(interaction, economy.moneyWhy(res)); return; }
    if (res.ok) log(`roy daily button user=${userId} amount=${res.amount}`);
    const failed = (err) => log(`roy daily button failed: ${err.message}`);
    if (ownerId === userId) {
      await interaction.update(await balanceOpts(interaction.guildId, userId, whoOf(interaction.user, interaction.member), res.ok ? res : null)).catch(failed);
      watch(userId, interaction, whoOf(interaction.user, interaction.member), res.ok ? res : null);
    }
    else if (res.ok) await interaction.reply(duelOpts(economy.dailyMessage(res, undefined, userId))).catch(failed);
    else await priv(interaction, `Tu as déjà pris ton quotidien : prochain ${economy.nextDaily()}.`);
  }

  // Dans un message V2, les commandes entre accents graves deviennent cliquables (les identifiants changent d'un serveur à l'autre).
  const commandIds = new Map(); // serveur -> Map(nom -> identifiant)
  async function linked(message, guildId) {
    if (!guildId || !(message.flags & v2.FLAG)) return message;
    if (!commandIds.has(guildId)) {
      const list = await client.application?.commands.fetch({ guildId }).catch((err) => { log(`command ids failed: ${err.message}`); return null; });
      if (list?.size) commandIds.set(guildId, new Map([...list.values()].map((c) => [c.name, c.id])));
    }
    const ids = commandIds.get(guildId);
    if (!ids) return message;
    const link = (t) => t.replace(/`\/([a-z0-9-]+)( [a-z-]+)?`/g, (all, name, sub = '') => (ids.has(name) ? `</${name}${sub}:${ids.get(name)}>` : all));
    return { ...message, components: v2.mapText(message.components, link) };
  }
  const balanceOpts = async (guildId, id, who, claimed = null, tab = 'solde') => duelOpts(await linked(economy.balanceMessage(id, who, undefined, claimed, tab), guildId));

  // « Boutique » sous un solde : la boutique de qui clique, en privé.
  async function handleShopButton(interaction) {
    if (!(await allowed(interaction))) return;
    await economy.fresh(interaction.user.id);
    const shop = duelOpts(await linked(shopOf(interaction.user.id), interaction.guildId));
    await interaction.reply({ ...shop, flags: shop.flags | 64 }).catch((err) => log(`roy shop button failed: ${err.message}`));
  }

  // « Courbe » sous un solde : le message laisse place aux 30 derniers jours de ce membre, « Retour » le ramène. Seuls ce membre et la
  // personne qui a demandé le solde changent le message ; les autres le voient en privé.
  const memberOf = async (interaction, id) => {
    if (id === interaction.user.id) return whoOf(interaction.user, interaction.member);
    const user = await client.users?.fetch(id).catch(() => null);
    return whoOf(user || {}, interaction.guild?.members.cache.get(id)); // Discord muet : « Membre »
  };
  const holds = (interaction, ownerId) => [ownerId, interaction.message?.interaction?.user?.id].includes(interaction.user.id);
  async function handleCurveButton(interaction, ownerId) {
    if (!(await allowed(interaction))) return;
    const failed = (err) => log(`roy curve button failed: ${err.message}`);
    const mine = holds(interaction, ownerId);
    if (mine) unwatch(ownerId); // la courbe prend la place du solde
    await (mine ? interaction.deferUpdate() : interaction.deferReply({ flags: 64 })).catch(failed); // l'API et le dessin peuvent dépasser les 3 s
    const sorry = (content) => (mine ? interaction.followUp({ content, flags: 64 }) : interaction.editReply({ content })).catch(failed);
    try {
      const res = await economy.history(ownerId);
      if (!res.ok) { await sorry(economy.moneyWhy(res) || 'Pas encore d\'historique pour ce membre.'); return; }
      const m = economy.curveMessage(ownerId, res, await memberOf(interaction, ownerId));
      // En privé, sans « Retour ».
      const shown = duelOpts(mine ? m : { ...m, components: v2.mapButtons(m.components, () => []) });
      await interaction.editReply({ ...shown, attachments: [], files: [{ attachment: balanceChart.png(res.points), name: 'courbe.png' }] });
    } catch (err) { failed(err); await sorry('Courbe indisponible pour l\'instant.'); }
  }
  // Les onglets sous un solde (et « Retour » depuis la courbe) changent le message ; les autres voient l'onglet en privé.
  async function handleTabButton(interaction, tab, ownerId) {
    if (!(await allowed(interaction))) return;
    const mine = holds(interaction, ownerId);
    await economy.fresh(ownerId);
    const who = await memberOf(interaction, ownerId);
    const shown = await balanceOpts(interaction.guildId, ownerId, who, null, tab);
    const failed = (err) => log(`roy tab button failed: ${err.message}`);
    if (!mine) { await interaction.reply({ ...shown, components: v2.mapButtons(shown.components, (list) => list.filter((x) => x.style === 5 || /^cum:courbe:/.test(x.custom_id || ''))), flags: shown.flags | 64 }).catch(failed); return; }
    await interaction.update({ ...shown, attachments: [] }).catch(failed);
    watch(ownerId, interaction, who, null, tab);
  }

  // ---- /bourse (src/bourse.js) : un seul message public, dont les boutons changent la vue ; seuls les refus sont privés ----
  bourse.setLog(log);
  const chartFile = (span) => [{ attachment: balanceChart.png(bourse.series(span)), name: 'bourse.png' }];
  const marketOpts = () => ({ ...duelOpts(bourse.marketMessage()), files: chartFile('24h') });
  // Remplace la vue du message, image comprise.
  const show = (interaction, opts) => interaction.update({ ...opts, attachments: [] }).catch((err) => log(`bourse view failed: ${err.message}`));
  const showWallet = (interaction, note = null) => show(interaction, duelOpts(bourse.walletMessage(interaction.user.id, { name: nameOf(interaction.user, interaction.member), note })));
  async function handleBourseCommand(interaction) {
    if (!(await allowed(interaction))) return;
    await economy.fresh(null); // les limites dépendent de la banque
    await interaction.reply(marketOpts()).catch((err) => log(`slash /bourse reply failed: ${err.message}`));
  }
  async function handleBourseButton(interaction, action, ownerId) {
    if (!(await allowed(interaction))) return;
    const userId = interaction.user.id;
    if (ownerId && ownerId !== userId) { await priv(interaction, 'Ce portefeuille n\'est pas le tien : « Retour », puis « Mon portefeuille ».'); return; }
    // « Fermer » ouvre la fenêtre qui va avec les positions de qui clique. half, all… : boutons des portefeuilles déjà affichés.
    const closing = ['sell', 'part', 'spart', 'half', 'all', 'shalf', 'sall'].includes(action);
    const kind = closing ? bourse.closeKind(userId) : ['buy', 'short', 'orders', 'sorders'].includes(action) ? action : null;
    if (closing && !kind) { await priv(interaction, 'Tu n\'as aucune position à fermer.'); return; }
    if (kind) { await interaction.showModal(bourse.modal(kind)).catch((err) => log(`bourse modal ${kind} failed: ${err.message}`)); return; }
    if (action === 'refresh' || action === 'market') { await show(interaction, marketOpts()); return; }
    if (action === 'news') { await show(interaction, duelOpts(bourse.newsMessage())); return; }
    if (action === 'life') { await show(interaction, { ...duelOpts(bourse.lifeMessage()), files: chartFile('tout') }); return; }
    if (action === 'top') { await show(interaction, duelOpts(bourse.topMessage())); return; }
    await economy.fresh(userId, null);
    if (action === 'me') await showWallet(interaction);
  }
  async function handleBourseModal(interaction, kind) {
    if (!(await allowed(interaction))) return;
    const userId = interaction.user.id;
    const field = (name) => interaction.fields.getTextInputValue(name);
    await economy.fresh(userId, null);
    let res; let done;
    if (kind === 'buy' || kind === 'short') {
      const amount = economy.parseBet(field('amount'), economy.balance(userId), bourse.MAX_TRADE) ?? -1;
      const auto = { take: bourse.parsePct(field('take')), stop: bourse.parsePct(field('stop')), short: kind === 'short' };
      res = await paying(interaction, 'Achat de CûmCoin', () => bourse.buy(userId, amount, auto));
      done = bourse.boughtText;
    } else if (kind === 'sell' || kind === 'cover') { res = bourse.sell(userId, bourse.parsePart(field('part')), Date.now(), null, kind === 'cover'); done = bourse.soldText; }
    else if (kind === 'close') { res = bourse.closeBoth(userId, field('long'), field('short')); done = (r) => r.note; }
    else { res = bourse.setOrders(userId, bourse.parsePct(field('take')), bourse.parsePct(field('stop')), kind === 'sorders'); done = () => '🤖 Ordres enregistrés.'; }
    if (!res.ok) { await interaction.reply({ content: bourse.whyText(res), flags: 64 }).catch(() => {}); return; }
    await showWallet(interaction, done(res));
  }

  // « Emprunter » : comme /roy pret pour qui clique. Sous son solde, le message se met à jour ; à la fin de sa partie, le bouton
  // s'en va, « Rejouer » se réactive et le prêt s'affiche à part ; ailleurs, réponse publique sans ping. Refus privé.
  async function handleLoanButton(interaction, where, ownerId) {
    if (!(await allowed(interaction))) return;
    const userId = interaction.user.id;
    await economy.fresh(userId);
    const res = economy.borrow(userId);
    if (!res.ok) { await priv(interaction, loanWhy(res)); return; }
    log(`roy loan button user=${userId} from=${where || 'refus'} amount=${economy.LOAN}`);
    const failed = (err) => log(`roy loan button failed: ${err.message}`);
    const done = duelOpts(economy.loanMessage(userId, res));
    if (ownerId !== userId) { await interaction.reply(done).catch(failed); return; }
    if (where === 'solde') { await interaction.update(await balanceOpts(interaction.guildId, userId, whoOf(interaction.user, interaction.member), { loan: true })).catch(failed); watch(userId, interaction, whoOf(interaction.user, interaction.member), { loan: true }); return; }
    const rows = v2.mapButtons(interaction.message.components.map((r) => (r.toJSON ? r.toJSON() : r)),
      (buttons) => buttons.filter((b) => b.custom_id !== interaction.customId).map((b) => (/^\w+:again:/.test(b.custom_id || '') ? { ...b, disabled: false } : b)));
    await interaction.update({ components: rows }).catch(failed);
    await interaction.followUp(done).catch(failed);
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
    const res = await paying(interaction, blackjack.COMMAND_NAME, () => blackjack.start({ userId, channelId: interaction.channelId, bet }));
    if (!res.ok) { await refuseGame(interaction, res, BJ_WHY[res.reason]); return; }
    slash.markCooldown(blackjack.COMMAND_NAME, userId);
    log(`slash /blackjack user=${userId} bet=${bet} channel=${interaction.channelId} id=${res.game.id}${res.game.state === 'done' ? ` instant=${res.game.result.outcome}` : ''}`);
    try {
      await interaction.reply(duelOpts(blackjack.gameMessage(res.game)));
    } catch (err) {
      log(`slash /blackjack reply failed: ${err.message}`);
      await unseen(interaction, res.game, 'blackjack');
      return;
    }
    if (res.game.state === 'playing') res.game.message = await interaction.fetchReply().catch((err) => { log(`slash /blackjack fetch failed: ${err.message}`); return null; });
  }

  const BJ_WHY = { gone: 'Cette partie est terminée.', not_player: 'Pas touche : ce n\'est pas ta partie.', cant: 'Cette action n\'est pas possible maintenant.', busy: 'Tu as déjà une partie en cours, ici ou sur le site : finis-la d\'abord.', dealer: 'Le croupier joue, patience.', bank: economy.bankShort(), jail: economy.JAIL_TEXT, bet: `Mise entre ${blackjack.MIN_BET} et ${economy.fmt(blackjack.MAX_BET)}.` };
  // « Rejouer » / « Autre mise » : la nouvelle partie remplace le message de fin.
  async function replayBlackjack(interaction, id, bet) {
    const res = await paying(interaction, blackjack.COMMAND_NAME, () => blackjack.replay(id, interaction.user.id, bet));
    if (!res.ok) { await refuseGame(interaction, res, BJ_WHY[res.reason]); return; }
    log(`blackjack replay user=${interaction.user.id} bet=${res.game.baseBet} id=${res.game.id}${res.game.state === 'done' ? ` instant=${res.game.result.outcome}` : ''}`);
    try {
      await interaction.update(duelOpts(blackjack.gameMessage(res.game)));
    } catch (err) {
      log(`blackjack replay update failed: ${err.message}`);
      await unseen(interaction, res.game, 'blackjack');
      return;
    }
    res.game.message = interaction.message;
  }
  async function handleBlackjackModal(interaction, id) {
    const bet = blackjack.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id));
    await replayBlackjack(interaction, id, bet ?? -1); // illisible : refusé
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
    const res = await paying(interaction, blackjack.COMMAND_NAME, () => act(id, interaction.user.id));
    if (!res.ok) { await refuseGame(interaction, res, BJ_WHY[res.reason]); return; }
    const g = res.game;
    if (g.state === 'done') { g.logged = true; log(`blackjack done id=${id} outcome=${g.result.outcome} net=${g.result.net}`); }
    // Le croupier joue ensuite au rythme de la minuterie (pushLive) : ses gestes attendent la fin de cette mise à jour.
    g.message = interaction.message;
    g.pushing = true;
    await interaction.update(duelOpts(blackjack.gameMessage(g))).catch((err) => log(`blackjack update failed: ${err.message}`));
    g.pushing = false;
    if (g.dirty) pushLive(g, blackjack.gameMessage, 'blackjack');
  }

  // ---- /braquage (src/braquage.js) : refus en privé, résultat public qui ne notifie que la victime ----
  async function handleBraquageCommand(interaction) {
    if (!(await allowed(interaction))) return;
    const target = interaction.options.getUser('membre');
    const refuse = (content) => priv(interaction, content);
    // Le bot lui-même : sa banque se braque en équipe, avec la mise minimale (/casse pour choisir mise et rôle).
    if (target.bot && target.id === client.user?.id) { await openCasse(interaction, casse.MIN_STAKE, undefined, true); return; }
    if (target.bot) { await refuse(`On ne braque pas les bots : ils n'ont pas de ${economy.UNIT}. Le bot, lui, garde la banque.`); return; }
    if (!interaction.options.getMember('membre')) { await refuse('Ce membre n\'est plus sur le serveur.'); return; }
    const res = await braquage.rob({ thiefId: interaction.user.id, targetId: target.id });
    if (!res.ok) {
      const at = (t) => `<t:${Math.ceil(t / 1000)}:R>`;
      await refuse(economy.moneyWhy(res) || {
        self: 'Te braquer toi-même ? Même toi tu vaux mieux que ça.',
        cooldown: `Tu sors d'un braquage. Prochaine tentative ${res.until ? at(res.until) : 'dans un moment'}.`,
        shield: res.until && braquage.shieldText(res.until),
        jail: `🚔 Tu es en prison : pas de braquage avant ta sortie ${at(economy.jailedUntil(interaction.user.id) || Date.now())}.`,
        poor: `Il te faut au moins ${economy.money(braquage.MIN_BALANCE, false)} pour payer l'amende si ça rate.`,
        broke: `Ce membre a moins de ${economy.money(braquage.MIN_BALANCE, false)} : rien à voler.`,
      }[res.reason] || 'Braquage impossible.');
      return;
    }
    log(`slash /braquage user=${interaction.user.id} target=${target.id} success=${res.success ? 'yes' : 'no'} amount=${res.amount}`);
    await interaction.reply(duelOpts(braquage.resultMessage(interaction.user.id, target.id, res))).catch((err) => log(`slash /braquage reply failed: ${err.message}`));
  }

  // ---- échecs, /echecs (src/echecs.js, src/echecs_ai.js) ----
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
        log(`echecs ai id=${g.id} plies=${g.log.length} ms=${Date.now() - started}`);
        if (g.message) await echecsPush(g, () => g.message.edit(duelOpts(echecs.gameMessage(done))), 'ai edit');
      }
      if (done.state === 'done') log(`echecs done id=${done.id} result=${done.result.kind}`);
    } catch (err) {
      log(`echecs ai failed: ${err.message}`);
    }
  }
  // Échecs et puissance 4 se lancent pareil : un membre = défi ; sans membre (ou le bot lui-même) = le panneau contre l'IA.
  // Renvoie le défi créé, ou null après un refus privé ou l'envoi du panneau.
  async function startVersus(interaction, game, name, label) {
    if (!(await allowed(interaction))) return null;
    const userId = interaction.user.id;
    const target = interaction.options.getUser('membre');
    const refuse = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    const stake = interaction.options.getInteger('mise') || 0;
    if (!target || isMe(target.id)) {
      if (stake) { await refuse('La mise se joue entre deux membres : contre mon IA, c\'est pour l\'honneur.'); return null; }
      await interaction.reply(duelOpts(duel.aiPanel(name, userId))).catch((err) => log(`slash /${name} panel failed: ${err.message}`));
      return null;
    }
    if (target.id === userId) { await refuse('Jouer contre toi-même : même ton cerveau ne veut pas. Choisis quelqu\'un d\'autre ou laisse vide pour affronter l\'IA.'); return null; }
    if (target.bot) { await refuse('Je ne fais jouer que les humains (et moi-même). Laisse vide pour affronter mon IA.'); return null; }
    const cd = slash.checkCooldown(game.COMMAND_NAME, userId, game.COOLDOWN_MS);
    if (!cd.ok) { await refuse('Doucement, une partie à la fois.'); return null; }
    const res = await paying(interaction, 'duel', () => game.challenge({ channelId: interaction.channelId, a: userId, b: target.id, stake }));
    if (!res.ok) { await refuse(res.reason === 'busy' ? `Toi ou ton adversaire avez déjà une partie ${label} en cours, ici ou sur le site. Finissez-la d'abord.` : stakeText(res)); return null; }
    slash.markCooldown(game.COMMAND_NAME, userId);
    log(`slash /${name} user=${userId} target=${target.id}${stake ? ` stake=${stake}` : ''} channel=${interaction.channelId} id=${res.game.id}`);
    return res.game;
  }
  // Boutons du panneau contre l'IA : réservés à qui l'a ouvert ; « Jouer » remplace le panneau par le plateau.
  async function handleAIPanel(interaction, name, ownerId, kind, level, color) {
    if (!(await allowed(interaction))) return;
    const userId = interaction.user.id;
    const refuse = (content) => interaction.reply({ content, flags: 64 }).catch(() => {});
    if (userId !== ownerId) { await refuse(`Ce panneau n'est pas à toi : tape \`/${name}\`.`); return; }
    if (kind !== 'go') { await interaction.update(duelOpts(duel.aiPanel(name, userId, level, color))).catch((err) => log(`${name} panel update failed: ${err.message}`)); return; }
    const game = name === 'echecs' ? echecs : puissance4;
    if (!slash.checkCooldown(game.COMMAND_NAME, userId, game.COOLDOWN_MS).ok) { await refuse('Doucement, une partie à la fois.'); return; }
    const res = game.startAI({ channelId: interaction.channelId, userId, level, color });
    if (!res.ok) { await refuse('Tu as déjà une partie de ce jeu en cours, ici ou sur le site. Finis-la d\'abord.'); return; }
    slash.markCooldown(game.COMMAND_NAME, userId);
    const g = res.game;
    log(`slash /${name} user=${userId} ia=${g.level} channel=${interaction.channelId} id=${g.id}`);
    const thinking = game === echecs && echecs.aiToMove(g) ? echecs.aiMove(g.id) : null; // humain aux noirs : l'IA ouvre
    try {
      await interaction.update(duelOpts(game.gameMessage(g)));
      g.message = interaction.message;
    } catch (err) {
      log(`slash /${name} update failed: ${err.message}`);
      await unseen(interaction, g, name);
    }
    if (game !== echecs) return;
    if (g.message) g.shown = echecs.signature(g);
    await echecsFinish(g, thinking);
  }
  // Abandon en deux temps (échecs, puissance 4) : le bouton ouvre une confirmation privée ; « Oui, j'abandonne » termine la
  // partie et met à jour son message. Un clic de travers (au puissance 4, le bouton touche la colonne 7) ne coûte plus la partie.
  const RESIGNED = { content: '🏳️ Partie abandonnée.', components: [] };
  function resignPrompt(interaction, prefix, id) {
    return interaction.reply({
      content: '🏳️ **Abandonner la partie ?** Ton adversaire gagne. Ignore ce message pour continuer.',
      components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Oui, j\'abandonne', emoji: { name: '🏳️' }, custom_id: `${prefix}:rok:${id}` }] }],
      flags: 64,
    }).catch((err) => log(`${prefix} resign prompt failed: ${err.message}`));
  }

  async function handleEchecsCommand(interaction) {
    const g = await startVersus(interaction, echecs, 'echecs', 'd\'échecs');
    if (!g) return;
    try {
      await interaction.reply(duelOpts(echecs.gameMessage(g)));
      g.message = await interaction.fetchReply().catch((err) => { log(`slash /echecs fetch failed: ${err.message}`); return null; });
    } catch (err) {
      log(`slash /echecs reply failed: ${err.message}`);
      await unseen(interaction, g, 'echecs'); // défi annulé, mise rendue
    }
    if (g.message) g.shown = echecs.signature(g);
  }

  async function handleEchecsButton(interaction, action, id) {
    const user = interaction.user.id;
    const fail = (res) => echecsReply(interaction, MONEY.has(res.reason) ? stakeText(res, false) : ECHECS_WHY[res.reason] || 'Action impossible.');
    let res;
    if (action === 'acc') res = await paying(interaction, 'duel', () => echecs.accept(id, user));
    else if (action === 'ref') res = echecs.refuse(id, user);
    else if (action === 'sel') res = echecs.select(id, user, interaction.values[0]);
    else if (action === 'mv') {
      const v = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(interaction.values[0] || '');
      res = v ? echecs.play(id, user, { from: v[1], to: v[2], promotion: v[3] }) : { ok: false, reason: 'illegal' };
    } else if (action === 'clr') res = echecs.clear(id, user);
    else if (action === 'res') {
      const c = echecs.checkPlayer(id, user);
      if (!c.ok) { await fail(c); return; }
      await resignPrompt(interaction, 'ch', id);
      return;
    } else if (action === 'rok') res = echecs.resign(id, user);
    else if (action === 'nul') res = echecs.offerDraw(id, user);
    else if (action === 'ok' || action === 'no') res = echecs.answerDraw(id, user, action === 'ok');
    else if (action === 'typ') {
      const c = echecs.checkTurn(id, user);
      if (!c.ok) { await fail(c); return; }
      await interaction.showModal(echecs.moveModal(id)).catch((err) => log(`echecs modal failed: ${err.message}`));
      return;
    }
    if (!res || !res.ok) { await fail(res || { reason: 'cant' }); return; }
    if (action === 'rok') {
      // Le clic vient de la confirmation privée : on la ferme et on met à jour le message de la partie.
      const g = res.game;
      await interaction.update(RESIGNED).catch(() => {});
      if (g.message) await echecsPush(g, () => g.message.edit(duelOpts(echecs.gameMessage(g))), 'resign edit');
      log(`echecs done id=${g.id} result=${g.result.kind}`);
      return;
    }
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

  function sweepEchecs() {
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
  }

  // ---- puissance 4, /puissance4 (src/puissance4.js) ----
  const P4_WHY = { gone: 'Cette partie est terminée (ou le bot a redémarré).', not_player: 'Pas touche : tu ne joues pas cette partie.', not_turn: 'Ce n\'est pas ton tour.', full: 'Cette colonne est pleine.', not_target: 'Ce défi n\'est pas pour toi.' };
  async function handlePuissance4Command(interaction) {
    const g = await startVersus(interaction, puissance4, 'puissance4', 'de puissance 4');
    if (!g) return;
    try {
      await interaction.reply(duelOpts(puissance4.gameMessage(g)));
    } catch (err) {
      log(`slash /puissance4 reply failed: ${err.message}`);
      await unseen(interaction, g, 'puissance4');
      return;
    }
    g.message = await interaction.fetchReply().catch((err) => { log(`slash /puissance4 fetch failed: ${err.message}`); return null; });
  }
  async function handlePuissance4Button(interaction, action, id, col) {
    const user = interaction.user.id;
    const fail = (r) => interaction.reply({ content: MONEY.has(r.reason) ? stakeText(r, false) : P4_WHY[r.reason] || 'Action impossible.', flags: 64 }).catch(() => {});
    if (action === 'res') {
      const c = puissance4.checkPlayer(id, user);
      if (!c.ok) { await fail(c); return; }
      await resignPrompt(interaction, 'p4', id);
      return;
    }
    let res;
    if (action === 'acc') res = await paying(interaction, 'duel', () => puissance4.accept(id, user));
    else if (action === 'ref') res = puissance4.refuse(id, user);
    else if (action === 'col') res = puissance4.play(id, user, Number(col));
    else res = puissance4.resign(id, user);
    if (!res.ok) { await fail(res); return; }
    const g = res.game;
    if (action === 'rok') {
      await interaction.update(RESIGNED).catch(() => {});
      if (g.message) await g.message.edit(duelOpts(puissance4.gameMessage(g))).catch((err) => log(`puissance4 resign edit failed: ${err.message}`));
      log(`puissance4 done id=${g.id} result=${g.result.kind}`);
      return;
    }
    await interaction.update(duelOpts(puissance4.gameMessage(g))).catch((err) => log(`puissance4 update failed: ${err.message}`));
    g.message = interaction.message;
    if (g.state === 'done') log(`puissance4 done id=${g.id} result=${g.result.kind}`);
  }
  function sweepPuissance4() {
    for (const g of puissance4.sweep()) {
      log(`puissance4 timeout id=${g.id} result=${g.result.kind}`);
      if (g.message) g.message.edit(duelOpts(puissance4.gameMessage(g))).catch((err) => log(`puissance4 sweep edit failed: ${err.message}`));
    }
  }

  // ---- jeux à plusieurs joués depuis le site (site/) : même partie, même message dans le salon ----
  // Tout jeu à plusieurs lancé sur le site est publié dans le salon du casino (demandé par le créateur le 24 déc. 2026) : défis (seul
  // le défié est notifié, comme avec /pfc), manches de crash, casses, tours de roulette et de baccarat, tables de poker et de Chaos, avec leurs boutons. post : ce premier message, envoyé par
  // send(corps, message à reprendre). sync : une action faite sur le site met à jour le message, s'il y en a un.
  const pfcMessage = (g) => ({ pending: duel.challengeMessage, playing: duel.roundMessage }[g.state]?.(g) || g.end);
  const RENDER = { echecs: echecs.gameMessage, puissance4: puissance4.gameMessage, pfc: pfcMessage, crash: crash.render, casse: casse.gameMessage, roulette: roulette.gameMessage, baccarat: baccarat.gameMessage, poker: poker.gameMessage, chaos: chaos.gameMessage, pluie: pluie.gameMessage };
  function syncSite(name, g, res = {}) {
    if (name === 'casse') casseLog(g);
    if (name === 'poker') { pokerLog(g); showHands(g); }
    if (name === 'chaos') { chaosLog(g); showChaosHands(g); }
    if (name === 'pfc' && res.status && res.status !== 'waiting') g.end = duel.afterMove(res); // note de la manche, ou fin du duel
    else if (name === 'pfc' && 'cancelled' in res) g.end = duel.declinedMessage(g, Math.random, res.cancelled);
    if (!g.message) return;
    if (name === 'echecs') echecsPush(g, () => g.message.edit(duelOpts(echecs.gameMessage(g))), 'site edit');
    else pushLive(g, RENDER[name], name);
  }
  const memberName = (id) => { for (const guild of client.guilds?.cache?.values() || []) { const m = guild.members.cache.get(id); if (m) return nameOf(m.user, m); } return null; };
  const siteLast = { crash: null, roulette: null, baccarat: null }; // message de la dernière manche de ces jeux lancée sur le site
  async function postSite(name, g, send) {
    const { state } = g;
    if (name === 'pfc') g.names = { [g.a]: memberName(g.a), [g.b]: memberName(g.b) };
    try {
      const body = RENDER[name](g);
      const { view } = g;
      // Crash et roulette : tant que personne n'a écrit après elle, la manche précédente laisse sa place, comme en rejouant sur Discord.
      const m = await send(body, siteLast[name] || null);
      const taken = name === 'crash' ? !crash.publish(g, m) : Boolean(g.message);
      if (name in siteLast) siteLast[name] = taken ? null : m;
      if (taken) { await m.delete().catch(() => {}); return; } // affichée entre-temps par quelqu'un avec la commande
      g.message = m;
      if (name === 'crash') { g.shownAt = Date.now(); showed(view, m); } else if (['casse', 'roulette', 'baccarat', 'poker', 'chaos'].includes(name)) g.channelId = m.channelId;
      log(`site ${name} posted id=${g.id} channel=${m.channelId}`);
      if (g.state !== state) syncSite(name, g); // accepté, retiré ou décollé pendant l'envoi
    } catch (err) {
      log(`site ${name} post failed id=${g.id}: ${err.message}`);
    }
  }

  // ---- jeux en direct (crash, réflexe, qui a dit ça ?) : un seul envoi à la fois par message, le dernier état part toujours ----
  const SLOW_EDIT_MS = 2_000; // au-delà, Discord (ou la limite de débit) retarde l'affichage : noté au journal
  // click : interaction pas encore acquittée, dont la réponse est cette mise à jour (un aller-retour de moins qu'un accusé puis un envoi).
  function pushLive(g, render, name, click = null) {
    if (!g.message || g.pushing) { g.dirty = true; return; }
    g.pushing = true; g.dirty = false; g.shownAt = Date.now();
    const at = g.shownAt;
    const body = duelOpts(render(g));
    const { view, route } = g;
    const fast = Boolean(route) && route.id === g.message.id && at < route.until;
    withTimeout(click ? click.update(body) : fast ? route.edit(body) : g.message.edit(body), 10_000)
      .then((m) => { showed(view, m); if (click) setRoute(g, click); })
      .catch((err) => {
        g.editFails = (g.editFails || 0) + 1; log(`${name} edit failed id=${g.id} state=${g.state} via=${click ? 'click' : fast ? 'interaction' : 'message'} code=${err.code ?? 'none'}: ${err.message}`);
        if (click) g.dirty = true; else if (fast && g.route === route) { g.route = null; g.dirty = true; } // on recommence par la voie ordinaire
      })
      .finally(() => {
        const ms = Date.now() - at;
        g.edits = (g.edits || 0) + 1; g.editMax = Math.max(g.editMax || 0, ms); g.editSum = (g.editSum || 0) + ms;
        if (ms >= SLOW_EDIT_MS) log(`${name} edit slow id=${g.id} state=${g.state} ms=${ms}`);
        g.pushing = false;
        if (g.dirty) pushLive(g, render, name); else if (name === 'crash') sweepCrash(); // prévoit l'image suivante
      });
  }
  // Voie rapide : modifier un message par l'interaction qui l'a posé (valable 15 min) est plus rapide que par le salon, et Discord
  // y accepte 5 modifications en 2 s au lieu de 5 en 5 s. Absente pour une partie lancée en parlant (pas d'interaction).
  const ROUTE_MS = 14 * 60_000;
  function setRoute(g, interaction) {
    g.route = g.message && typeof interaction.editReply === 'function' ? { id: g.message.id, until: Date.now() + ROUTE_MS, edit: (o) => interaction.editReply(o) } : null;
  }
  // Crash : heure de Discord où l'image s'est affichée (à défaut, celle de la confirmation).
  function showed(view, m) {
    if (!view) return;
    const at = m && m.editedTimestamp;
    view.at = at && Math.abs(Date.now() - at) < 10_000 ? at : Date.now();
  }
  const allowed = async (interaction) => {
    if (slashAllowed(interaction)) return true;
    await interaction.reply({ content: 'Serveur non autorisé.', flags: 64 }).catch(() => {});
    return false;
  };
  const priv = (interaction, content, components = []) => interaction.reply({ ...economy.coins({ content }), components, flags: 64 }).catch(() => {});
  // Partie refusée : la caisse d'abord (pas assez de ROY : avec le bouton « Emprunter » si la banque peut prêter), sinon la raison du jeu.
  const refuseGame = (interaction, res, why) => (res.reason === 'funds'
    ? priv(interaction, fundsText(res.need, res.balance), economy.loanRow(interaction.user.id))
    : priv(interaction, economy.moneyWhy(res) || why || 'Action impossible.'));
  // Commande d'un jeu : serveur autorisé et délai entre deux lancements.
  async function ready(interaction, game, wait) {
    if (!(await allowed(interaction))) return false;
    if (slash.checkCooldown(game.COMMAND_NAME, interaction.user.id, game.COOLDOWN_MS).ok) return true;
    await priv(interaction, wait);
    return false;
  }
  // Premier message d'une partie : la réponse à la commande.
  async function replyGame(interaction, g, render, name) {
    slash.markCooldown(name, interaction.user.id);
    const { view } = g;
    try {
      await interaction.reply(duelOpts(render(g)));
    } catch (err) {
      log(`slash /${name} reply failed: ${err.message}`);
      await unseen(interaction, g, name);
      return;
    }
    try {
      g.message = await interaction.fetchReply();
      g.shownAt = Date.now();
      setRoute(g, interaction); showed(view);
    } catch (err) {
      log(`slash /${name} fetch failed: ${err.message}`);
    }
  }
  // « Rejouer » : la nouvelle partie remplace le message de fin.
  async function replaceGame(interaction, g, render, name) {
    const body = duelOpts(render(g));
    const { view } = g;
    try {
      await interaction.update(body);
    } catch (err) {
      log(`${name} replay update failed: ${err.message}`);
      await unseen(interaction, g, name);
      return;
    }
    showed(view);
    g.message = interaction.message;
    g.shownAt = Date.now();
    setRoute(g, interaction);
  }

  // ---- /mines (src/mines.js) ----
  const MINES_WHY = {
    gone: 'Cette partie est terminée.', not_player: 'Pas touche : ce n\'est pas ta partie.', cant: 'Action impossible maintenant.',
    busy: 'Tu as déjà une partie de mines en cours, ici ou sur le site : finis-la d\'abord.', bank: economy.bankShort(), jail: economy.JAIL_TEXT,
    bet: `Mise entre ${mines.MIN_BET} et ${economy.fmt(mines.MAX_BET)}.`, mines: `Entre ${mines.MIN_MINES} et ${mines.MAX_MINES} mines.`,
  };
  async function handleMinesCommand(interaction) {
    if (!(await ready(interaction, mines, 'Doucement, une partie à la fois.'))) return;
    const bet = interaction.options.getInteger('mise');
    const count = interaction.options.getInteger('mines') ?? mines.DEFAULT_MINES;
    const res = await paying(interaction, mines.COMMAND_NAME, () => mines.start({ userId: interaction.user.id, channelId: interaction.channelId, bet, mines: count }));
    if (!res.ok) { await refuseGame(interaction, res, MINES_WHY[res.reason]); return; }
    log(`slash /mines user=${interaction.user.id} bet=${bet} mines=${count} channel=${interaction.channelId} id=${res.game.id}`);
    await replyGame(interaction, res.game, mines.gameMessage, mines.COMMAND_NAME);
  }
  async function replayMines(interaction, id, bet, count) {
    const res = await paying(interaction, mines.COMMAND_NAME, () => mines.replay(id, interaction.user.id, bet, count));
    if (!res.ok) { await refuseGame(interaction, res, MINES_WHY[res.reason]); return; }
    log(`mines replay user=${interaction.user.id} bet=${res.game.bet} mines=${res.game.mines} id=${res.game.id}`);
    await replaceGame(interaction, res.game, mines.gameMessage, 'mines');
  }
  async function handleMinesModal(interaction, id) {
    const bet = mines.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id));
    const count = Number(String(interaction.fields.getTextInputValue('mines')).trim());
    await replayMines(interaction, id, bet ?? -1, Number.isInteger(count) ? count : 0);
  }
  async function handleMinesButton(interaction, action, id, cellIdx) {
    if (action === 'again') { await replayMines(interaction, id, null, null); return; }
    if (action === 'other') {
      const modal = mines.betModal(id, interaction.user.id);
      if (!modal) { await priv(interaction, MINES_WHY.not_player); return; }
      await interaction.showModal(modal).catch((err) => log(`mines modal failed: ${err.message}`));
      return;
    }
    const res = action === 'cash' ? mines.cashOut(id, interaction.user.id) : mines.reveal(id, interaction.user.id, Number(cellIdx));
    if (!res.ok) { await priv(interaction, MINES_WHY[res.reason] || 'Action impossible.'); return; }
    const g = res.game;
    if (g.state === 'done') log(`mines done id=${id} outcome=${g.result.outcome} picks=${g.picks.length} net=${g.result.net}`);
    await interaction.update(duelOpts(mines.gameMessage(g))).catch((err) => log(`mines update failed: ${err.message}`));
    g.message = interaction.message;
  }
  // ---- /slots (src/slots.js) ----
  // Le tour est déjà réglé : le message montre les rouleaux qui tournent, les grands moments, puis le résultat.
  const SLOT_STEP_MS = 1_100;
  const SLOT_STOP_MS = 700; // entre deux rouleaux qui s'arrêtent
  const slotsWhy = (res) => (res.reason === 'bank' && res.max > 0
    ? `🏦 La banque du Royaume ne suit pas plus de ${economy.fmt(res.max)} de mise aux machines à sous en ce moment : mise moins, ou joue avec 0.`
    : { gone: 'Cette partie est trop vieille : relance avec `/slots`.', not_player: 'Seul le joueur de cette partie peut la relancer. Lance la tienne avec `/slots`.', bank: economy.bankShort(), jail: economy.JAIL_TEXT, bet: `Mise entre ${slots.MIN_BET} et ${economy.fmt(slots.MAX_BET)}.`, machine: 'Machine : cochons, minuit ou trésor.' }[res.reason]);
  async function showSlots(interaction, g, first) {
    try {
      await interaction[first](duelOpts(slots.spinning(g)));
    } catch (err) {
      log(`slots show failed: ${err.message}`);
      return;
    }
    const bodies = [...slots.frames(g).map((scene) => slots.frameMessage(g, scene)), slots.gameMessage(g)];
    for (const [i, body] of bodies.entries()) {
      await new Promise((done) => { setTimeout(done, i < 3 ? SLOT_STOP_MS : SLOT_STEP_MS); });
      await interaction.editReply(duelOpts(body)).catch((err) => log(`slots edit failed: ${err.message}`));
    }
  }
  async function handleSlotsCommand(interaction) {
    if (!(await ready(interaction, slots, 'Doucement, les rouleaux tournent encore.'))) return;
    const bet = interaction.options.getInteger('mise');
    const machine = interaction.options.getString('machine') || slots.DEFAULT_MACHINE;
    const res = await paying(interaction, slots.COMMAND_NAME, () => slots.start({ userId: interaction.user.id, channelId: interaction.channelId, bet, machine }));
    if (!res.ok) { await refuseGame(interaction, res, slotsWhy(res)); return; }
    log(`slash /slots user=${interaction.user.id} bet=${bet} machine=${machine} channel=${interaction.channelId} id=${res.game.id} net=${res.game.result.net}`);
    slash.markCooldown(slots.COMMAND_NAME, interaction.user.id);
    await showSlots(interaction, res.game, 'reply');
  }
  async function replaySlots(interaction, id, bet, machine) {
    if (!(await ready(interaction, slots, 'Doucement, les rouleaux tournent encore.'))) return;
    const res = await paying(interaction, slots.COMMAND_NAME, () => slots.replay(id, interaction.user.id, bet, machine));
    if (!res.ok) { await refuseGame(interaction, res, slotsWhy(res)); return; }
    log(`slots replay user=${interaction.user.id} bet=${res.game.bet} machine=${res.game.machine} id=${res.game.id} net=${res.game.result.net}`);
    slash.markCooldown(slots.COMMAND_NAME, interaction.user.id);
    await showSlots(interaction, res.game, 'update');
  }
  async function handleSlotsModal(interaction, id) {
    const bet = slots.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id));
    await replaySlots(interaction, id, bet ?? -1, slots.parseMachine(interaction.fields.getTextInputValue('machine')) ?? '');
  }
  async function handleSlotsButton(interaction, action, id) {
    if (action === 'again') { await replaySlots(interaction, id, null, null); return; }
    const modal = slots.betModal(id, interaction.user.id);
    if (!modal) { await priv(interaction, slotsWhy({ reason: 'not_player' })); return; }
    await interaction.showModal(modal).catch((err) => log(`slots modal failed: ${err.message}`));
  }

  // ---- /cascade (src/cascade.js) ----
  const cascadeWhy = (res) => (res.reason === 'balls' ? `De 1 à ${cascade.MAX_BALLS} billes.` : res.reason === 'bank' && res.max > 0
    ? `🏦 À ce risque, la banque du Royaume ne suit pas plus de ${economy.fmt(res.max)} de mise par bille en ce moment : mise moins, lâche moins de billes, baisse le risque, ou joue avec 0.`
    : { gone: 'Cette partie est trop vieille : relance avec `/cascade`.', not_player: 'Seul le joueur de cette partie peut la rejouer. Lance la tienne avec `/cascade`.', bank: economy.bankShort(), jail: economy.JAIL_TEXT, bet: `Mise entre ${cascade.MIN_BET} et ${economy.fmt(cascade.MAX_BET)}.`, risk: 'Risque : faible, moyen ou élevé.' }[res.reason]);
  async function handleCascadeCommand(interaction) {
    if (!(await ready(interaction, cascade, 'Doucement, une bille à la fois.'))) return;
    const bet = interaction.options.getInteger('mise');
    const risk = interaction.options.getString('risque') || cascade.DEFAULT_RISK;
    const balls = interaction.options.getInteger('billes') || 1;
    const res = await paying(interaction, cascade.COMMAND_NAME, () => cascade.start({ userId: interaction.user.id, channelId: interaction.channelId, bet, risk, balls }));
    if (!res.ok) { await refuseGame(interaction, res, cascadeWhy(res)); return; }
    log(`slash /cascade user=${interaction.user.id} bet=${bet} risk=${risk} balls=${balls} channel=${interaction.channelId} id=${res.game.id} net=${res.game.result.net}`);
    await replyGame(interaction, res.game, cascade.gameMessage, cascade.COMMAND_NAME);
  }
  async function replayCascade(interaction, id, bet, risk, balls = null) {
    const res = await paying(interaction, cascade.COMMAND_NAME, () => cascade.replay(id, interaction.user.id, bet, risk, balls));
    if (!res.ok) { await refuseGame(interaction, res, cascadeWhy(res)); return; }
    log(`cascade replay user=${interaction.user.id} bet=${res.game.bet} risk=${res.game.risk} id=${res.game.id} net=${res.game.result.net}`);
    await replaceGame(interaction, res.game, cascade.gameMessage, 'cascade');
  }
  async function handleCascadeModal(interaction, id) {
    const bet = cascade.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id));
    const risk = cascade.parseRisk(interaction.fields.getTextInputValue('risk'));
    await replayCascade(interaction, id, bet ?? -1, risk ?? '', Number(interaction.fields.getTextInputValue('balls').trim()));
  }
  async function handleCascadeButton(interaction, action, id) {
    if (action === 'again') { await replayCascade(interaction, id, null, null); return; }
    const modal = cascade.betModal(id, interaction.user.id);
    if (!modal) { await priv(interaction, cascadeWhy({ reason: 'not_player' })); return; }
    await interaction.showModal(modal).catch((err) => log(`cascade modal failed: ${err.message}`));
  }

  // ---- /dice (src/dice.js) ----
  const DICE_ROLL_MS = 650; // le dé roule avant de se poser
  const diceWhy = (res) => (res.reason === 'bank' && res.max > 0
    ? `🏦 À cette chance, la banque du Royaume ne suit pas plus de ${economy.fmt(res.max)} de mise en ce moment : mise moins, augmente ta chance, ou joue avec 0.`
    : { gone: 'Cette partie est trop vieille : relance avec `/dice`.', not_player: 'Ce n\'est pas ton dé. Lance le tien avec `/dice`.', bank: economy.bankShort(), jail: economy.JAIL_TEXT, bet: `Mise entre ${dice.MIN_BET} et ${economy.fmt(dice.MAX_BET)}.`, chance: 'Chance entre 1 et 95 %.', side: 'Écris « au-dessus » ou « en dessous ».' }[res.reason]);
  // La partie est déjà réglée : le dé roule, puis se pose.
  async function showDice(interaction, g, first) {
    slash.markCooldown(dice.COMMAND_NAME, interaction.user.id);
    try {
      await interaction[first](duelOpts(dice.rollingMessage(g)));
    } catch (err) {
      log(`dice show failed: ${err.message}`);
      return;
    }
    await new Promise((done) => { setTimeout(done, DICE_ROLL_MS); });
    await interaction.editReply(duelOpts(dice.gameMessage(g))).catch((err) => log(`dice edit failed: ${err.message}`));
  }
  async function handleDiceCommand(interaction) {
    if (!(await ready(interaction, dice, 'Doucement, le dé roule encore.'))) return;
    const bet = interaction.options.getInteger('mise');
    const chance = Math.round((interaction.options.getNumber('chance') ?? dice.DEFAULT_CHANCE / 100) * 100);
    const over = interaction.options.getString('sens') !== 'dessous';
    const res = await paying(interaction, dice.COMMAND_NAME, () => dice.start({ userId: interaction.user.id, channelId: interaction.channelId, bet, chance, over }));
    if (!res.ok) { await refuseGame(interaction, res, diceWhy(res)); return; }
    log(`slash /dice user=${interaction.user.id} bet=${bet} chance=${chance} over=${over} channel=${interaction.channelId} id=${res.game.id} net=${res.game.result.net}`);
    await showDice(interaction, res.game, 'reply');
  }
  // Un réglage change le message sur place, sans rien miser.
  async function tuneDice(interaction, res) {
    if (!res.ok) { await priv(interaction, diceWhy(res)); return; }
    await interaction.update(duelOpts(dice.gameMessage(res.game))).catch((err) => log(`dice update failed: ${err.message}`));
  }
  async function handleDiceModal(interaction, id) {
    const field = (name) => interaction.fields.getTextInputValue(name);
    const chance = dice.parseChance(field('chance'));
    const over = dice.parseSide(field('side'));
    if (over === null) { await priv(interaction, diceWhy({ reason: 'side' })); return; }
    await tuneDice(interaction, dice.adjust(id, interaction.user.id, { bet: dice.parseBet(field('bet'), economy.balance(interaction.user.id)) ?? -1, chance: chance ?? -1, over }));
  }
  async function handleDiceButton(interaction, action, id) {
    const g = dice.get(id);
    const user = interaction.user.id;
    if (!g || g.userId !== user) { await priv(interaction, diceWhy({ reason: g ? 'not_player' : 'gone' })); return; }
    if (action === 'roll') {
      if (!(await ready(interaction, dice, 'Doucement, le dé roule encore.'))) return;
      const res = await paying(interaction, dice.COMMAND_NAME, () => dice.replay(id, user));
      if (!res.ok) { await refuseGame(interaction, res, diceWhy(res)); return; }
      log(`dice replay user=${user} bet=${res.game.bet} chance=${res.game.chance} over=${res.game.over} id=${res.game.id} net=${res.game.result.net}`);
      await showDice(interaction, res.game, 'update');
      return;
    }
    if (action === 'edit') { await interaction.showModal(dice.settingsModal(id, user)).catch((err) => log(`dice modal failed: ${err.message}`)); return; }
    const change = action === 'half' ? { bet: Math.max(1, Math.floor(g.bet / 2)) }
      : action === 'double' ? { bet: Math.min(dice.MAX_BET, g.bet * 2) }
        : action === 'flip' ? { over: !g.over }
          : { chance: Number(interaction.values?.[0]) };
    await tuneDice(interaction, dice.adjust(id, user, change));
  }

  function sweepMines() {
    for (const g of mines.sweep()) {
      log(`mines timeout id=${g.id} outcome=${g.result.outcome} net=${g.result.net}`);
      if (g.message) g.message.edit(duelOpts(mines.gameMessage(g))).catch((err) => log(`mines sweep edit failed: ${err.message}`));
    }
  }

  // ---- /pont (src/pont.js) : pont de verre, une vitre sur deux casse ----
  const PONT_WHY = {
    gone: 'Cette partie est terminée.', not_player: 'Pas touche : ce n\'est pas ta partie.', cant: 'Action impossible maintenant.',
    busy: 'Tu es déjà sur un pont, ici ou sur le site : finis ta partie d\'abord.', bet: `Mise entre ${pont.MIN_BET} et ${economy.fmt(pont.MAX_BET)}.`,
    bank: economy.bankShort(), jail: economy.JAIL_TEXT,
  };
  async function handlePontCommand(interaction) {
    if (!(await ready(interaction, pont, 'Doucement, une partie à la fois.'))) return;
    const bet = interaction.options.getInteger('mise');
    const res = await paying(interaction, pont.COMMAND_NAME, () => pont.start({ userId: interaction.user.id, channelId: interaction.channelId, bet }));
    if (!res.ok) { await refuseGame(interaction, res, PONT_WHY[res.reason]); return; }
    log(`slash /pont user=${interaction.user.id} bet=${bet} channel=${interaction.channelId} id=${res.game.id}`);
    await replyGame(interaction, res.game, pont.gameMessage, pont.COMMAND_NAME);
  }
  async function replayPont(interaction, id, bet) {
    const res = await paying(interaction, pont.COMMAND_NAME, () => pont.replay(id, interaction.user.id, bet));
    if (!res.ok) { await refuseGame(interaction, res, PONT_WHY[res.reason]); return; }
    log(`pont replay user=${interaction.user.id} bet=${res.game.bet} id=${res.game.id}`);
    await replaceGame(interaction, res.game, pont.gameMessage, 'pont');
  }
  async function handlePontButton(interaction, action, id) {
    if (action === 'again') { await replayPont(interaction, id, null); return; }
    if (action === 'other') {
      const modal = pont.betModal(id, interaction.user.id);
      if (!modal) { await priv(interaction, PONT_WHY.not_player); return; }
      await interaction.showModal(modal).catch((err) => log(`pont modal failed: ${err.message}`));
      return;
    }
    const res = action === 'cash' ? pont.cashOut(id, interaction.user.id) : pont.step(id, interaction.user.id, action);
    if (!res.ok) { await priv(interaction, PONT_WHY[res.reason] || 'Action impossible.'); return; }
    const g = res.game;
    if (g.state === 'done') log(`pont done id=${id} outcome=${g.result.outcome} steps=${g.steps.length} net=${g.result.net}`);
    await interaction.update(duelOpts(pont.gameMessage(g))).catch((err) => log(`pont update failed: ${err.message}`));
    g.message = interaction.message;
  }
  function sweepPont() {
    for (const g of pont.sweep()) {
      log(`pont timeout id=${g.id} outcome=${g.result.outcome} net=${g.result.net}`);
      if (g.message) g.message.edit(duelOpts(pont.gameMessage(g))).catch((err) => log(`pont sweep edit failed: ${err.message}`));
    }
  }

  // ---- /poulet (src/poulet.js) : Poulet Pressé, une route à traverser voie par voie ----
  const POULET_WHY = {
    gone: 'Cette partie est terminée.', not_player: 'Pas touche : ce n\'est pas ton poulet.', cant: 'Action impossible maintenant.',
    busy: 'Ton poulet est déjà sur la route, ici ou sur le site : finis ta partie d\'abord.', bet: `Mise entre ${poulet.MIN_BET} et ${economy.fmt(poulet.MAX_BET)}.`,
    level: 'Difficulté : facile, moyen, difficile ou extrême.', bank: economy.bankShort(), jail: economy.JAIL_TEXT,
  };
  async function handlePouletCommand(interaction) {
    if (!(await ready(interaction, poulet, 'Doucement, une partie à la fois.'))) return;
    const bet = interaction.options.getInteger('mise');
    const level = interaction.options.getString('difficulte') ?? poulet.DEFAULT_LEVEL;
    const res = await paying(interaction, poulet.COMMAND_NAME, () => poulet.start({ userId: interaction.user.id, channelId: interaction.channelId, bet, level }));
    if (!res.ok) { await refuseGame(interaction, res, POULET_WHY[res.reason]); return; }
    log(`slash /poulet user=${interaction.user.id} bet=${bet} level=${level} channel=${interaction.channelId} id=${res.game.id}`);
    await replyGame(interaction, res.game, poulet.gameMessage, poulet.COMMAND_NAME);
  }
  async function replayPoulet(interaction, id, bet, level) {
    const res = await paying(interaction, poulet.COMMAND_NAME, () => poulet.replay(id, interaction.user.id, bet, level));
    if (!res.ok) { await refuseGame(interaction, res, POULET_WHY[res.reason]); return; }
    log(`poulet replay user=${interaction.user.id} bet=${res.game.bet} level=${res.game.level} id=${res.game.id}`);
    await replaceGame(interaction, res.game, poulet.gameMessage, 'poulet');
  }
  async function handlePouletButton(interaction, action, id) {
    if (action === 'again') { await replayPoulet(interaction, id, null, null); return; }
    if (action === 'other') {
      const modal = poulet.betModal(id, interaction.user.id);
      if (!modal) { await priv(interaction, POULET_WHY.not_player); return; }
      await interaction.showModal(modal).catch((err) => log(`poulet modal failed: ${err.message}`));
      return;
    }
    const res = action === 'cash' ? poulet.cashOut(id, interaction.user.id) : poulet.step(id, interaction.user.id);
    if (!res.ok) { await priv(interaction, POULET_WHY[res.reason] || 'Action impossible.'); return; }
    const g = res.game;
    if (g.state === 'done') log(`poulet done id=${id} outcome=${g.result.outcome} level=${g.level} steps=${g.steps} net=${g.result.net}`);
    await interaction.update(duelOpts(poulet.gameMessage(g))).catch((err) => log(`poulet update failed: ${err.message}`));
    g.message = interaction.message;
  }
  function sweepPoulet() {
    for (const g of poulet.sweep()) {
      log(`poulet timeout id=${g.id} outcome=${g.result.outcome} net=${g.result.net}`);
      if (g.message) g.message.edit(duelOpts(poulet.gameMessage(g))).catch((err) => log(`poulet sweep edit failed: ${err.message}`));
    }
  }

  // ---- /hilo (src/hilo.js) : la carte suivante, plus haute ou plus basse ----
  const hiloWhy = (res) => ({
    gone: 'Cette partie est terminée depuis trop longtemps : relance avec `/hilo`.', not_player: 'Seul le joueur de cette partie peut jouer. Lance la tienne avec `/hilo`.',
    busy: 'Tu as déjà une partie de « plus haut ou plus bas », ici ou sur le site : finis-la d\'abord.', bet: `Mise entre ${hilo.MIN_BET} et ${economy.fmt(hilo.MAX_BET)}.`,
    cant: 'Devine au moins une carte avant d\'encaisser.', bank: economy.bankShort(), jail: economy.JAIL_TEXT,
  }[res.reason]);
  async function handleHiloCommand(interaction) {
    if (!(await ready(interaction, hilo, 'Doucement, une partie à la fois.'))) return;
    const bet = interaction.options.getInteger('mise');
    const res = await paying(interaction, hilo.COMMAND_NAME, () => hilo.start({ userId: interaction.user.id, channelId: interaction.channelId, bet }));
    if (!res.ok) { await refuseGame(interaction, res, hiloWhy(res)); return; }
    log(`slash /hilo user=${interaction.user.id} bet=${bet} channel=${interaction.channelId} id=${res.game.id}`);
    await replyGame(interaction, res.game, hilo.gameMessage, hilo.COMMAND_NAME);
  }
  async function replayHilo(interaction, id, bet) {
    const res = await paying(interaction, hilo.COMMAND_NAME, () => hilo.replay(id, interaction.user.id, bet));
    if (!res.ok) { await refuseGame(interaction, res, hiloWhy(res)); return; }
    log(`hilo replay user=${interaction.user.id} bet=${res.game.bet} id=${res.game.id}`);
    await replaceGame(interaction, res.game, hilo.gameMessage, 'hilo');
  }
  async function handleHiloButton(interaction, action, id) {
    if (action === 'again') { await replayHilo(interaction, id, null); return; }
    if (action === 'other') {
      const modal = hilo.betModal(id, interaction.user.id);
      if (!modal) { await priv(interaction, hiloWhy({ reason: 'gone' })); return; }
      await interaction.showModal(modal).catch((err) => log(`hilo modal failed: ${err.message}`));
      return;
    }
    const res = action === 'cash' ? hilo.cashOut(id, interaction.user.id) : hilo.guess(id, interaction.user.id, action);
    if (!res.ok) { await priv(interaction, hiloWhy(res)); return; }
    const g = res.game;
    if (g.state === 'done') log(`hilo done id=${id} outcome=${g.result.outcome} steps=${g.picks.length} net=${g.result.net}`);
    await interaction.update(duelOpts(hilo.gameMessage(g))).catch((err) => log(`hilo update failed: ${err.message}`));
  }
  function sweepHilo() {
    for (const g of hilo.sweep()) {
      log(`hilo timeout id=${g.id} outcome=${g.result.outcome} net=${g.result.net}`);
      if (g.message) g.message.edit(duelOpts(hilo.gameMessage(g))).catch((err) => log(`hilo sweep edit failed: ${err.message}`));
    }
  }

  // ---- /crash (src/crash.js) : une manche collective par salon ----
  const CRASH_WHY = {
    gone: 'Cette manche est terminée depuis trop longtemps : relance avec `/crash`.', bet: `Mise entre ${crash.MIN_BET} et ${economy.fmt(crash.MAX_BET)}.`,
    joined: 'Tu es déjà à bord de cette manche.', bank: economy.bankShort(), jail: economy.JAIL_TEXT, busy: 'Tu es déjà dans une manche de crash, ici, dans un autre salon ou sur le site.',
    flying: 'Une manche est en vol dans ce salon : attends le crash pour monter à bord.', full: `La fusée est pleine (${crash.MAX_PLAYERS} joueurs).`,
    not_player: 'Tu n\'as pas misé sur cette manche.', boarding: 'On n\'a pas encore décollé !', crashed: '💥 Trop tard, ça a crashé.', already: 'Tu as déjà encaissé.',
    auto: `Encaissement auto entre ×${String(crash.MIN_AUTO).replace('.', ',')} et ×${crash.MAX_MULT} (ex. 2 ou 1,5), ou vide pour encaisser à la main.`,
  };
  // Une manche (crash, roulette) ou une table (poker) s'affiche là où le joueur la regarde : sa commande, ou le message dont il a
  // cliqué le bouton. Son ancien message est supprimé (une manche relancée plus haut dans le salon restait invisible).
  async function showHere(interaction, g, name) {
    const old = g.message;
    if (interaction.isChatInputCommand()) await replyGame(interaction, g, RENDER[name], name);
    else await replaceGame(interaction, g, RENDER[name], name);
    if (old && g.message && old.id !== g.message.id) old.delete().catch((err) => log(`${name} old message delete failed: ${err.message}`));
  }
  // Mise prise dans une fenêtre : si c'est le message de la manche, il se met à jour, sans message privé. Sinon (message de fin, manche
  // affichée ailleurs), la manche vient s'afficher dans le message cliqué.
  async function showJoined(interaction, g, name) {
    if (!(interaction.message && g.message && interaction.message.id === g.message.id)) { await showHere(interaction, g, name); return; }
    // Le message change avec l'accusé de réception du clic. Si un envoi est déjà en cours, le dernier état part juste après lui.
    if (!g.pushing) { pushLive(g, RENDER[name], name, interaction); return; }
    await interaction.deferUpdate().then(() => setRoute(g, interaction)).catch(() => {});
    pushLive(g, RENDER[name], name);
  }
  async function handleCrashCommand(interaction) {
    if (!(await ready(interaction, crash, 'Doucement, laisse la fusée respirer.'))) return;
    const bet = interaction.options.getInteger('mise');
    const auto = interaction.options.getNumber('auto');
    const res = await paying(interaction, crash.COMMAND_NAME, () => crash.open({ channelId: interaction.channelId, userId: interaction.user.id, bet, auto }));
    if (!res.ok && res.reason === 'joined') { await showHere(interaction, res.game, 'crash'); return; } // déjà à bord : la manche revient ici
    if (!res.ok) { await refuseGame(interaction, res, CRASH_WHY[res.reason]); return; }
    log(`slash /crash user=${interaction.user.id} bet=${bet}${auto ? ` auto=${auto}` : ''} channel=${interaction.channelId} id=${res.game.id}${res.created ? ' new' : ''}`);
    await showHere(interaction, res.game, 'crash');
  }
  async function handleCrashModal(interaction, id) {
    const bet = crash.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id)) ?? -1;
    const auto = crash.parseAuto(interaction.fields.getTextInputValue('auto'));
    const res = await paying(interaction, crash.COMMAND_NAME, () => crash.join(id, interaction.user.id, bet, auto));
    if (!res.ok) {
      log(`crash join refused user=${interaction.user.id} bet=${bet} reason=${res.reason} from=${id}`);
      await refuseGame(interaction, res, CRASH_WHY[res.reason]);
      return;
    }
    log(`crash join user=${interaction.user.id} bet=${bet}${auto ? ` auto=${auto}` : ''} id=${res.game.id}${res.created ? ' new' : ''}`);
    await showJoined(interaction, res.game, 'crash');
  }
  async function handleCrashButton(interaction, action, id) {
    const user = interaction.user.id;
    if (action === 'bet') {
      if (crash.busy(user)) { await priv(interaction, CRASH_WHY.busy); return; }
      const modal = crash.betModal(id, user);
      if (!modal) { await priv(interaction, CRASH_WHY.gone); return; }
      await interaction.showModal(modal).catch((err) => log(`crash modal failed: ${err.message}`));
      return;
    }
    // Pas de message privé : l'encaissement s'affiche dans le message de la manche, un clic refusé (trop tard, déjà encaissé,
    // pas à bord) est simplement ignoré.
    // Au journal (demandé par le créateur le 23 déc. 2026) : chaque clic, accepté ou refusé, son retard (lag_ms, du clic chez
    // Discord à son arrivée ici) et l'accusé de réception s'il échoue (« Échec de l'interaction » chez le joueur). Un joueur qui
    // voit cette erreur sans ligne « crash cash » a cliqué sur un bouton que Discord avait déjà retiré : le clic n'est pas arrivé.
    const now = Date.now();
    const lag = now - interaction.createdTimestamp;
    const res = crash.cash(id, user, now, interaction.createdTimestamp);
    const g = crash.get(id);
    log(`crash cash user=${user} id=${id} result=${res.ok ? (res.late ? 'ok_late' : 'ok') : res.reason}${res.ok ? ` mult=${res.player.cashed} paid=${res.player.payout}` : ''} state=${g ? g.state : 'gone'}${g && g.crashAt ? ` before_crash_ms=${Math.round(g.crashAt - interaction.createdTimestamp)}` : ''}${g && g.over && g.over.at < Infinity ? ` after_shown_ms=${interaction.createdTimestamp - g.over.at}` : ''} lag_ms=${lag}`);
    const ack = interaction.deferUpdate().then(() => true, (err) => log(`crash ack failed user=${user} id=${id} code=${err.code ?? 'none'} lag_ms=${lag} ack_ms=${Date.now() - now}: ${err.message}`));
    if (res.ok) pushLive(res.game, crash.render, 'crash'); // sans attendre l'accusé de réception
    // Une manche lancée sur le site est posée sans interaction : le premier clic sur son message lui donne la voie rapide.
    if ((await ack) && g?.message && interaction.message?.id === g.message.id) setRoute(g, interaction);
    if (res.ok) logDone(res.game, 'crash', crashDone); // manche finie par ce clic : la minuterie ne la revoit pas
  }

  // ---- /roulette (src/roulette.js) : une seule table, le tapis est fait de boutons ----
  const rouletteWhy = (res) => ({
    spot: 'Choisis sur quoi tu mises : l\'option `pari` (rouge, noir, douzaine…) ou `numero` (0 à 36).', bet: `Mise entre ${roulette.MIN_BET} et ${economy.fmt(roulette.MAX_BET)}.`,
    max: `${economy.fmt(roulette.MAX_BET)} au plus par tour, toutes tes mises réunies : il te reste ${economy.fmt(res.left)}.`, spots: `${roulette.MAX_SPOTS} cases différentes au plus par tour.`,
    bank: `🏦 La banque ne pourrait pas payer cette mise${res.room > 0 ? ` : ${economy.fmt(res.room)} au plus sur cette case pour ce tour` : ' : mise moins, ou sur une autre case'}.`,
    spinning: 'Rien ne va plus : attends que la bille s\'arrête.', full: `La table est pleine (${roulette.MAX_PLAYERS} joueurs).`, jail: economy.JAIL_TEXT,
    not_player: 'Tu n\'as pas de mise à ce tour.', gone: 'Ce tour est terminé : mise sur une case pour relancer.',
  }[res.reason]);
  const refuseRoulette = (interaction, res) => refuseGame(interaction, res, rouletteWhy(res));
  const rouletteLog = (interaction, res, bets) => log(`roulette bet user=${interaction.user.id} bets=${bets.map(([k, n]) => `${k}:${n}`).join(',')} channel=${interaction.channelId} id=${res.game.id}${res.created ? ' new' : ''}`);
  const placeRoulette = (interaction, bets) => paying(interaction, roulette.COMMAND_NAME, () => roulette.place({ channelId: interaction.channelId, userId: interaction.user.id, bets }));
  async function handleRouletteCommand(interaction) {
    if (!(await ready(interaction, roulette, 'Doucement, laisse la bille s\'arrêter.'))) return;
    const bets = [[roulette.spotOf(interaction.options.getString('pari'), interaction.options.getInteger('numero')), interaction.options.getInteger('mise')]];
    const res = await placeRoulette(interaction, bets);
    if (!res.ok) { await refuseRoulette(interaction, res); return; }
    rouletteLog(interaction, res, bets);
    await showHere(interaction, res.game, 'roulette');
  }
  async function handleRouletteModal(interaction, id, spot) {
    const field = (k) => interaction.fields.getTextInputValue(k);
    const n = spot === 'num' ? String(field('numero')).trim() : null;
    const bets = [[n === null ? spot : /^\d{1,2}$/.test(n) ? `n${Number(n)}` : null, roulette.parseBet(field('bet'), economy.balance(interaction.user.id)) ?? -1]];
    const res = await placeRoulette(interaction, bets);
    if (!res.ok) { await (n !== null && res.reason === 'spot' ? priv(interaction, 'Un numéro de 0 à 36.') : refuseRoulette(interaction, res)); return; }
    rouletteLog(interaction, res, bets);
    await showJoined(interaction, res.game, 'roulette');
  }
  async function handleRouletteButton(interaction, action, id, spot) {
    const user = interaction.user.id;
    if (action === 'bet') {
      const modal = roulette.betModal(id, spot, user);
      if (!modal) { await priv(interaction, 'Ce tapis est trop vieux : relance avec `/roulette`.'); return; }
      await interaction.showModal(modal).catch((err) => log(`roulette modal failed: ${err.message}`));
      return;
    }
    const res = action === 'again' ? await paying(interaction, roulette.COMMAND_NAME, () => roulette.again(id, user, { channelId: interaction.channelId })) : action === 'go' ? roulette.ready(id, user) : roulette.clear(id, user);
    if (!res.ok) { await refuseRoulette(interaction, res); return; }
    if (action === 'again') rouletteLog(interaction, res, [...res.game.players.get(user).bets]);
    await showJoined(interaction, res.game, 'roulette');
  }

  // ---- /poker (src/poker.js) : une seule table, un seul message ; les cartes de chacun en réponse privée ----
  const pokerWhy = (res) => ({
    cave: `Cave entre ${poker.MIN_CAVE} et ${economy.fmt(poker.MAX_CAVE)}.`, other_cave: `La table ouverte se joue à ${economy.fmt(res.game?.cave)} de cave : tape \`/poker\` sans montant, ou clique « S'asseoir ».`,
    seated: 'Tu es déjà à table.', full: `La table est complète (${poker.SEATS} joueurs).`, jail: '🚔 Tu es en prison : pas de poker avant ta sortie (`/roy solde` pour la date).',
    not_player: 'Tu n\'es pas à cette table.', no_raise: 'Tu ne peux pas relancer là : suis ou couche-toi.', raise: `Relance entre ${economy.fmt(res.min)} et ${economy.fmt(res.max)}.`,
    not_turn: 'Ce n\'est plus ton tour.', gone: 'Cette main est terminée.',
  }[res.reason]);
  const refusePoker = (interaction, res) => refuseGame(interaction, res, pokerWhy(res));
  const sitDown = (interaction, cave = null) => paying(interaction, poker.COMMAND_NAME, () => poker.sit({ channelId: interaction.channelId, userId: interaction.user.id, cave }));
  const pokerLog = (g) => { for (const line of poker.takeLog(g)) log(`poker ${line} id=${g.id}`); };
  // Cartes demandées avec « Mes cartes » : le message privé suit la main du joueur tant que Discord laisse le modifier.
  const hands = new Map(); // membre -> { id: table, interaction, until, shown }
  function showHands(g) {
    for (const [user, h] of hands) {
      if (h.id !== g.id || g.state === 'done' || Date.now() > h.until) { hands.delete(user); continue; }
      const m = poker.handMessage(g.id, user);
      if (!m || m.content === h.shown) continue;
      h.shown = m.content;
      h.interaction.editReply(m).catch((err) => { hands.delete(user); log(`poker hand edit failed user=${user}: ${err.message}`); });
    }
  }
  async function showPoker(interaction, g) {
    pokerLog(g);
    await showClicked(interaction, g, 'poker');
    showHands(g);
  }
  async function handlePokerCommand(interaction) {
    if (!(await ready(interaction, poker, 'Doucement, laisse le temps de battre les cartes.'))) return;
    const res = await sitDown(interaction, interaction.options.getInteger('cave'));
    if (!res.ok && res.reason !== 'seated') { await refusePoker(interaction, res); return; } // déjà à table : elle revient ici
    log(`slash /poker user=${interaction.user.id} cave=${res.game.cave} channel=${interaction.channelId} id=${res.game.id}${res.created ? ' new' : ''}`);
    pokerLog(res.game);
    await showHere(interaction, res.game, 'poker');
  }
  async function handlePokerModal(interaction, id) {
    const res = poker.act(id, interaction.user.id, 'raise', poker.parseRaise(id, interaction.fields.getTextInputValue('to')));
    if (!res.ok) { await refusePoker(interaction, res); return; }
    await showPoker(interaction, res.game);
  }
  async function handlePokerButton(interaction, action, id) {
    const user = interaction.user.id;
    if (action === 'cards') {
      const m = poker.handMessage(id, user);
      if (!m) { await priv(interaction, 'Tu n\'as pas de cartes dans cette main.'); return; }
      hands.set(user, { id, interaction, until: Date.now() + ROUTE_MS, shown: m.content });
      await priv(interaction, m.content);
      return;
    }
    if (action === 'raise') {
      const modal = poker.raiseModal(id, user);
      if (modal) await interaction.showModal(modal).catch((err) => log(`poker modal failed: ${err.message}`)); else await interaction.deferUpdate().catch(() => {});
      return;
    }
    const table = action === 'sit' || action === 'quit';
    const cur = poker.current();
    const res = action === 'quit' ? poker.quit(id, user) : !table ? poker.act(id, user, action)
      : cur && cur.id === id ? await sitDown(interaction) : { ok: false, reason: 'gone' };
    // Pendant une main, un clic d'un spectateur ou hors de son tour est ignoré : le message dit déjà à qui de jouer.
    if (!res.ok) { if (table) await refusePoker(interaction, res); else await interaction.deferUpdate().catch(() => {}); return; }
    await showPoker(interaction, res.game);
  }
  function sweepPoker() {
    for (const g of poker.sweep()) { pokerLog(g); pushLive(g, poker.gameMessage, 'poker'); showHands(g); }
  }

  // ---- /chaos (src/chaos.js) : une seule table, un seul message ; la main de chacun en réponse privée, avec ses cartes en boutons ----
  const chaosWhy = (res) => ({
    stake: `Mise de ${chaos.MIN_BET} à ${economy.fmt(chaos.MAX_BET)}, ou 0 pour le fun.`, other_stake: `La table ouverte se joue à ${economy.fmt(res.game?.stake)} : tape \`/chaos\` sans montant, ou clique « Rejoindre ».`,
    seated: 'Tu es déjà à table.', started: 'La partie a commencé : attends la suivante.', full: `La table est complète (${chaos.SEATS} joueurs).`, jail: economy.JAIL_TEXT,
    early: 'Trop tôt ! « Dernière ! » est bloqué 5 s.', locked: '« Dernière ! » est encore bloqué quelques secondes.',
    not_host: 'Seul celui qui a ouvert la table peut lancer.', alone: 'Il faut être au moins deux.', not_player: 'Tu ne joues pas cette partie.', not_turn: 'Ce n\'est pas ton tour.',
    card: 'Tu ne peux pas poser cette carte.', gone: 'Cette partie est terminée.',
  }[res.reason]);
  const refuseChaos = (interaction, res) => refuseGame(interaction, res, chaosWhy(res));
  const chaosJoin = (interaction, stake = null) => paying(interaction, chaos.COMMAND_NAME, () => chaos.join({ channelId: interaction.channelId, userId: interaction.user.id, stake }));
  const chaosLog = (g) => { for (const line of chaos.takeLog(g)) log(`chaos ${line} id=${g.id}`); };
  // La main ouverte avec « Mes cartes » se met à jour toute seule tant que Discord laisse modifier le message.
  const chaosHands = new Map(); // membre -> { id: table, interaction, until, shown }
  const handOf = (id, user, ask) => chaos.handMessage(id, user, { ask, nameOf: memberName });
  const keepHand = (interaction, id, m) => chaosHands.set(interaction.user.id, { id, interaction, until: Date.now() + ROUTE_MS, shown: JSON.stringify(m) });
  function showChaosHands(g) {
    for (const [user, h] of chaosHands) {
      if (h.id !== g.id) continue;
      if (g.state !== 'play' || Date.now() > h.until) chaosHands.delete(user);
      const m = handOf(g.id, user) || { content: g.state === 'done' ? '🏁 Partie finie : le résultat est dans le salon.' : 'Tu ne joues plus cette partie.', embeds: [], components: [] };
      if (JSON.stringify(m) === h.shown) continue;
      h.shown = JSON.stringify(m);
      h.interaction.editReply(m).catch((err) => { chaosHands.delete(user); log(`chaos hand edit failed user=${user}: ${err.message}`); });
    }
  }
  async function handleChaosCommand(interaction) {
    if (!(await ready(interaction, chaos, 'Doucement, laisse le temps de mélanger.'))) return;
    const res = await chaosJoin(interaction, interaction.options.getInteger('mise'));
    if (!res.ok && res.reason !== 'seated') { await refuseChaos(interaction, res); return; } // déjà à table : elle revient ici
    log(`slash /chaos user=${interaction.user.id} stake=${res.game.stake} channel=${interaction.channelId} id=${res.game.id}${res.created ? ' new' : ''}`);
    chaosLog(res.game);
    await showHere(interaction, res.game, 'chaos');
  }
  // pick : famille (joker, bombe) ou joueur visé (troc), après le premier clic sur la carte.
  async function handleChaosButton(interaction, action, id, card, pick) {
    const user = interaction.user.id;
    if (action === 'hand') {
      const m = handOf(id, user);
      if (!m) { await priv(interaction, 'Tu n\'as pas de cartes dans cette partie.'); return; }
      // Depuis la table : nouveau message privé ; depuis la main (« Retour à mes cartes ») : elle se redessine.
      if (interaction.message?.flags?.has?.(64)) await interaction.update(m).catch((err) => log(`chaos hand update failed: ${err.message}`));
      else await interaction.reply({ ...m, flags: 64 }).catch((err) => log(`chaos hand failed: ${err.message}`));
      keepHand(interaction, id, m);
      return;
    }
    if (action === 'play' || action === 'all' || action === 'draw' || action === 'pass') {
      if ((card === 'joker' || card === 'bombe' || card === 'troc') && !pick) {
        const ask = handOf(id, user, card);
        if (ask && !(card === 'troc' && chaos.seatOf(chaos.get(id), user).hand.length === 1)) { await interaction.update(ask).catch((err) => log(`chaos ask failed: ${err.message}`)); keepHand(interaction, id, ask); return; }
      }
      const res = action === 'draw' ? chaos.draw(id, user) : action === 'pass' ? chaos.pass(id, user) : chaos.play(id, user, card, { pick, all: action === 'all' });
      const m = handOf(id, user) || { content: res.ok ? '🏁 Posé : le résultat est dans le salon.' : chaosWhy(res), embeds: [], components: [] };
      await interaction.update(m).catch((err) => log(`chaos move failed: ${err.message}`));
      keepHand(interaction, id, m);
      if (!res.ok) return;
      chaosLog(res.game);
      pushLive(res.game, chaos.gameMessage, 'chaos');
      showChaosHands(res.game);
      return;
    }
    // Abandon en partie : d'abord une confirmation privée (un clic par erreur coûtait la mise).
    if (action === 'quit' && chaos.get(id)?.state === 'play') {
      const g = chaos.get(id);
      if (chaos.seatOf(g, user)) await interaction.reply({ ...chaos.quitMessage(g), flags: 64 }).catch((err) => log(`chaos quit ask failed: ${err.message}`));
      else await interaction.deferUpdate().catch(() => {});
      return;
    }
    if (action === 'leave' || action === 'stay') {
      const res = action === 'leave' ? chaos.quit(id, user) : { ok: false };
      const content = res.ok ? 'Tu as quitté la table.' : action === 'stay' ? 'La partie continue.' : 'Tu n’es plus à cette table.';
      await interaction.update({ content, embeds: [], components: [] }).catch((err) => log(`chaos quit failed: ${err.message}`));
      if (!res.ok) return;
      chaosHands.delete(user);
      chaosLog(res.game);
      pushLive(res.game, chaos.gameMessage, 'chaos');
      showChaosHands(res.game);
      return;
    }
    // « Dernière ! » depuis la main privée : elle se redessine, et la table suit.
    if (action === 'shout' && interaction.message?.flags?.has?.(64)) {
      const res = chaos.shout(id, user);
      const m = handOf(id, user) || { content: chaosWhy({ reason: 'gone' }), embeds: [], components: [] };
      if (res.reason === 'early' || res.reason === 'locked') m.content += `\n⛔ ${chaosWhy(res)}`;
      await interaction.update(m).catch((err) => log(`chaos shout failed: ${err.message}`));
      keepHand(interaction, id, m);
      if (!res.ok) return;
      chaosLog(res.game);
      pushLive(res.game, chaos.gameMessage, 'chaos');
      showChaosHands(res.game);
      return;
    }
    const cur = chaos.current();
    const res = action === 'join' ? (cur && cur.id === id ? await chaosJoin(interaction) : { ok: false, reason: 'gone' })
      : action === 'start' ? chaos.start(id, user) : action === 'quit' ? chaos.quit(id, user) : chaos.shout(id, user);
    // Un clic de spectateur pendant la partie est ignoré : pas de message privé pour ça.
    if (!res.ok) { if (action === 'join' || action === 'start' || res.reason === 'early' || res.reason === 'locked') await refuseChaos(interaction, res); else await interaction.deferUpdate().catch(() => {}); return; }
    chaosLog(res.game);
    await showClicked(interaction, res.game, 'chaos');
    showChaosHands(res.game);
  }
  function sweepChaos() {
    for (const g of chaos.sweep()) { chaosLog(g); g.dirty = false; pushLive(g, chaos.gameMessage, 'chaos'); showChaosHands(g); }
  }

  // ---- pluie de ROY (src/pluie.js) ----
  async function handleRainButton(interaction, id) {
    const res = pluie.click(id, interaction.user.id);
    if (!res.ok) {
      await priv(interaction, res.text || { host: 'C’est ta pluie : laisse les autres ramasser.', already: 'Tu es déjà dessous, ta part arrive à la fin.' }[res.reason] || 'La pluie est finie.');
      return;
    }
    if (!res.game.pushing) { pushLive(res.game, pluie.gameMessage, 'pluie', interaction); return; }
    await interaction.deferUpdate().catch(() => {});
    pushLive(res.game, pluie.gameMessage, 'pluie');
  }

  // ---- /reflexe (src/reflexe.js) ----
  const REFLEXE_WHY = { busy: 'Une manche de réflexe est déjà en cours dans ce salon.' };
  async function handleReflexeCommand(interaction) {
    if (!(await ready(interaction, reflexe, 'Doucement, une manche à la fois.'))) return;
    const res = reflexe.start({ channelId: interaction.channelId, hostId: interaction.user.id });
    if (!res.ok) { await priv(interaction, REFLEXE_WHY[res.reason]); return; }
    log(`slash /reflexe user=${interaction.user.id} channel=${interaction.channelId} id=${res.game.id}`);
    await replyGame(interaction, res.game, reflexe.gameMessage, reflexe.COMMAND_NAME);
  }
  async function handleReflexeButton(interaction, action, id) {
    if (action === 'again') {
      const res = reflexe.again(id, interaction.user.id);
      if (!res.ok) { await priv(interaction, res.reason === 'busy' ? REFLEXE_WHY.busy : 'Cette manche est trop vieille : relance avec `/reflexe`.'); return; }
      log(`reflexe replay user=${interaction.user.id} id=${res.game.id}`);
      await replaceGame(interaction, res.game, reflexe.gameMessage, 'reflexe');
      return;
    }
    // Pas de message privé : les éliminés s'affichent dans le message de la manche, les temps dans le podium de fin.
    const res = reflexe.click(id, interaction.user.id, action);
    await interaction.deferUpdate().catch(() => {});
    if (res.ok && res.early) pushLive(res.game, reflexe.gameMessage, 'reflexe');
  }

  // ---- /qui-a-dit (src/quiadit.js) ----
  const QUIADIT_WHY = {
    gone: 'Cette partie est terminée.', busy: 'Une partie de « Qui a dit ça ? » est déjà en cours dans ce salon.',
    few: 'Pas assez de membres à citer pour l\'instant.', empty: 'Je n\'ai trouvé aucune citation utilisable pour l\'instant.',
  };
  // Humains présents sur le serveur (sans le bot) et salons citables : le module ne voit pas Discord.
  const quoteSource = (interaction) => {
    // Les membres sont ceux que voit le bot du casino : celui de L'Arène ne demande pas la liste.
    const guild = client.guilds?.cache?.get(interaction.guildId) || interaction.guild;
    const members = guild ? [...guild.members.cache.values()].filter((m) => !m.user.bot && m.id !== client.user?.id).map((m) => ({ id: m.id, name: nameOf(m.user, m) })) : [];
    return { members, canQuote: everyoneReads(guild) };
  };
  async function handleQuiaditCommand(interaction) {
    if (!(await ready(interaction, quiadit, 'Doucement, une partie à la fois.'))) return;
    const res = quiadit.start({ channelId: interaction.channelId, hostId: interaction.user.id, rounds: interaction.options.getInteger('manches') ?? quiadit.DEFAULT_ROUNDS, ...quoteSource(interaction) });
    if (!res.ok) { await priv(interaction, QUIADIT_WHY[res.reason]); return; }
    log(`slash /qui-a-dit user=${interaction.user.id} rounds=${res.game.rounds.length} channel=${interaction.channelId} id=${res.game.id}`);
    await replyGame(interaction, res.game, quiadit.gameMessage, quiadit.COMMAND_NAME);
  }
  async function handleQuiaditButton(interaction, action, id, round, choice) {
    if (action === 'again') {
      const res = quiadit.again(id, interaction.user.id, quoteSource(interaction));
      if (!res.ok) { await priv(interaction, QUIADIT_WHY[res.reason] || 'Cette partie est trop vieille : relance avec `/qui-a-dit`.'); return; }
      log(`qui-a-dit replay user=${interaction.user.id} rounds=${res.game.rounds.length} id=${res.game.id}`);
      await replaceGame(interaction, res.game, quiadit.gameMessage, 'qui-a-dit');
      return;
    }
    // Pas de réponse privée : un raté s'affiche dans le message de la partie, un clic refusé (manche finie, deuxième réponse,
    // auteur de la citation) est simplement ignoré.
    const res = quiadit.answer(id, interaction.user.id, Number(round), Number(choice));
    await interaction.deferUpdate().catch(() => {});
    if (res.ok) pushLive(res.game, quiadit.gameMessage, 'qui-a-dit');
  }

  // ---- /casse (src/casse.js) : casse de la banque en équipe, un seul message mis à jour à chaque clic ----
  function casseWhy(res) {
    const at = (t) => `<t:${Math.ceil(t / 1000)}:R>`;
    return {
      running: () => `Un casse est déjà en cours ${casse.place(res.game)} : une seule équipe à la fois.`,
      jail: () => `🚔 Tu es en prison : pas de casse avant ta sortie ${at(res.until)}.`,
      cooldown: () => `Tu sors d'un braquage. Prochaine tentative ${at(res.until)}.`,
      shield: () => `La banque vient de se faire braquer : la sécurité est renforcée, retente ${at(res.until)}.`,
      bank: () => `La banque a moins de ${economy.money(casse.MIN_BANK, false)} : le coffre ne vaut pas le déplacement.`,
      stake: () => `Mise entre ${economy.fmt(casse.MIN_STAKE)} et ${economy.fmt(casse.MAX_STAKE)} ${economy.UNIT}.`,
      taken: () => 'Ce rôle est déjà pris : choisis-en un autre.',
      not_host: () => 'Seul celui qui a monté le casse peut le lancer.',
      alone: () => `Il faut être au moins ${casse.MIN_TEAM} pour lancer le casse.`,
      not_player: () => 'Tu ne fais pas partie de cette équipe.',
      gone: () => 'Ce casse est déjà parti, ou terminé.',
    }[res.reason]?.() || 'Action impossible.';
  }
  const casseLog = (g) => { for (const line of casse.takeLog(g)) log(`casse ${line} id=${g.id}`); };
  // Le message de la partie (casse, poker) répond au clic ; si une mise à jour est déjà en route, le dernier état part juste après.
  async function showClicked(interaction, g, name) {
    if (g.pushing) { g.dirty = true; await interaction.deferUpdate().catch((err) => log(`${name} ack failed id=${g.id}: ${err.message}`)); return; }
    g.pushing = true; g.dirty = false; g.message = interaction.message;
    await interaction.update(duelOpts(RENDER[name](g))).catch((err) => log(`${name} update failed id=${g.id} state=${g.state} code=${err.code ?? 'none'}: ${err.message}`));
    g.pushing = false;
    if (g.dirty) pushLive(g, RENDER[name], name);
  }
  const showCasse = (interaction, g) => { casseLog(g); return showClicked(interaction, g, 'casse'); };
  async function handleCasseCommand(interaction) {
    if (!(await ready(interaction, casse, 'Doucement, un casse, ça se prépare.'))) return;
    await openCasse(interaction, interaction.options.getInteger('mise'), interaction.options.getString('role') || undefined);
  }
  // viaBraquage : ouvert avec /braquage sur le bot, le message rappelle la commande /casse, plus rapide.
  async function openCasse(interaction, stake, role, viaBraquage = false) {
    const res = await paying(interaction, casse.COMMAND_NAME, () => casse.open({ channelId: interaction.channelId, userId: interaction.user.id, stake, role }));
    if (!res.ok) { await refuseGame(interaction, res, casseWhy(res)); return; }
    res.game.viaBraquage = viaBraquage;
    log(`slash /casse user=${interaction.user.id} stake=${stake} role=${res.game.players.get(interaction.user.id).role} safe=${res.game.kind} channel=${interaction.channelId} id=${res.game.id}`);
    await replyGame(interaction, res.game, casse.gameMessage, casse.COMMAND_NAME);
  }
  async function handleCasseModal(interaction, id, role) {
    const stake = casse.parseStake(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id)) ?? -1;
    const res = await paying(interaction, casse.COMMAND_NAME, () => casse.join(id, interaction.user.id, role, stake));
    if (!res.ok) { await refuseGame(interaction, res, casseWhy(res)); return; }
    log(`casse join user=${interaction.user.id} role=${role} stake=${stake} id=${id}`);
    await showCasse(interaction, res.game);
  }
  async function handleCasseButton(interaction, action, id, arg) {
    const user = interaction.user.id;
    if (action === 'clue') { // indice secret : réponse privée ; un spectateur est ignoré
      const text = casse.clueText(id, user);
      log(`casse clue user=${user} id=${id} result=${text ? 'ok' : 'none'}`);
      if (text) await priv(interaction, text); else await interaction.deferUpdate().catch(() => {});
      return;
    }
    const lobby = { role: () => casse.pickRole(id, user, arg), go: () => casse.launch(id, user), quit: () => casse.quit(id, user) }[action];
    const res = lobby ? lobby() : casse.play(id, user, action, arg);
    if (!res.ok) {
      log(`casse click refused user=${user} id=${id} action=${action} reason=${res.reason}`);
      // Pendant le casse, un clic d'un spectateur ou hors de son tour est ignoré : le message dit déjà à qui de jouer.
      if (lobby) await priv(interaction, casseWhy(res)); else await interaction.deferUpdate().catch(() => {});
      return;
    }
    if (res.ask) { await interaction.showModal(casse.stakeModal(res.game, arg)).catch((err) => log(`casse modal failed: ${err.message}`)); return; }
    await showCasse(interaction, res.game);
  }
  function sweepCasse() {
    for (const g of casse.sweep()) { casseLog(g); pushLive(g, casse.gameMessage, 'casse'); }
  }

  // Minuterie des jeux en direct : messages à mettre à jour, et une ligne de journal en fin de partie.
  function logDone(g, name, done) {
    if (g.state === 'done' && g.closed !== false && !g.logged) { g.logged = true; log(`${name} done id=${g.id} ${done(g)}`); }
  }
  const liveSweep = (game, name, done) => () => {
    for (const g of game.sweep()) {
      pushLive(g, game.render || game.gameMessage, name);
      logDone(g, name, done);
    }
  };
  const editStats = (g) => `via=${g.route ? 'interaction' : 'message'} edits=${g.edits || 0} edit_avg_ms=${Math.round((g.editSum || 0) / (g.edits || 1))} edit_max_ms=${g.editMax || 0} edit_fails=${g.editFails || 0}`;
  // settle_ms : retard de la fin de manche sur l'heure prévue du crash (0 si tout le monde a encaissé avant). shown_ms : temps mis
  // par le crash pour s'afficher. late : clics payés après le crash, parce qu'il n'était pas encore affiché. Notée quand la manche
  // n'attend plus de clic.
  const crashDone = (g) => {
    const all = [...g.players.values()];
    return `crash=${g.result.crash} players=${all.length} cashed=${all.filter((p) => p.cashed !== null).length} late=${all.filter((p) => p.late).length} bet=${all.reduce((t, p) => t + p.bet, 0)} paid=${all.reduce((t, p) => t + p.payout, 0)} settle_ms=${Math.max(0, Math.round(g.endedAt - g.crashAt))} ${g.over && g.over.at < Infinity && !g.result.early ? `shown_ms=${Math.round(g.over.at - g.crashAt)} ` : ''}${editStats(g)}`;
  };
  const crashTick = liveSweep(crash, 'crash', crashDone);
  // Décollage et crash, départ, images et arrivée de la bille, à la milliseconde près : une minuterie sur le prochain événement, en plus
  // du passage toutes les 500 ms.
  function precise(game, tick) {
    let timer = null;
    let due = Infinity;
    return function run() {
      tick();
      const at = game.nextEvent();
      if (at === null || at >= due) return;
      clearTimeout(timer);
      due = at;
      timer = setTimeout(() => { timer = null; due = Infinity; run(); }, Math.max(0, at - Date.now()) + 1);
      timer.unref();
    };
  }
  const crashClock = precise(crash, crashTick);
  function sweepCrash() { crashClock(); }
  const sweepPluie = liveSweep(pluie, 'pluie', (g) => `players=${g.joiners.length} amount=${g.amount} share=${g.result.share}`);
  const sweepReflexe = liveSweep(reflexe, 'reflexe', (g) => `winner=${g.result.winner ? g.result.winner.id : 'none'} players=${g.result.players}`);
  const sweepQuiadit = liveSweep(quiadit, 'qui-a-dit', (g) => `players=${g.result.players} counted=${g.result.counted ? 'yes' : 'no'}`);
  const rouletteClock = precise(roulette, liveSweep(roulette, 'roulette', (g) => {
    const all = [...g.players.values()];
    return g.result.cancelled ? 'cancelled' : `n=${g.n} players=${all.length} bet=${all.reduce((t, p) => t + p.stake, 0)} paid=${all.reduce((t, p) => t + p.payout, 0)} ${editStats(g)}`;
  }));
  function sweepRoulette() { rouletteClock(); }
  // ---- /baccarat (src/baccarat.js) : une seule table, les cartes sortent une à une ----
  const baccaratWhy = (res) => ({
    spot: 'Choisis sur qui tu mises : joueur, banque ou égalité.', bet: `Mise entre ${baccarat.MIN_BET} et ${economy.fmt(baccarat.MAX_BET)}.`,
    max: `${economy.fmt(baccarat.MAX_BET)} au plus par tour, toutes tes mises réunies : il te reste ${economy.fmt(res.left)}.`,
    bank: res.room > 0 ? `La banque du Royaume ne pourrait pas payer : ${economy.fmt(res.room)} au plus sur ce camp.` : economy.bankShort(),
    dealing: 'Les cartes sortent : attends la fin du coup.', full: `La table est pleine (${baccarat.MAX_PLAYERS} joueurs).`, jail: economy.JAIL_TEXT,
    gone: 'Ce tour est fini depuis trop longtemps : relance avec `/baccarat`.', not_player: 'Tu n\'as pas misé sur ce tour.',
  }[res.reason]);
  const refuseBaccarat = (interaction, res) => refuseGame(interaction, res, baccaratWhy(res));
  const baccaratLog = (interaction, res, bets) => log(`baccarat bet user=${interaction.user.id} bets=${bets.map(([k, n]) => `${k}:${n}`).join(',')} channel=${interaction.channelId} id=${res.game.id}${res.created ? ' new' : ''}`);
  const placeBaccarat = (interaction, bets) => paying(interaction, baccarat.COMMAND_NAME, () => baccarat.place({ channelId: interaction.channelId, userId: interaction.user.id, bets }));
  async function handleBaccaratCommand(interaction) {
    if (!(await ready(interaction, baccarat, 'Doucement, laisse le croupier distribuer.'))) return;
    const bets = [[interaction.options.getString('pari'), interaction.options.getInteger('mise')]];
    const res = await placeBaccarat(interaction, bets);
    if (!res.ok) { await refuseBaccarat(interaction, res); return; }
    baccaratLog(interaction, res, bets);
    await showHere(interaction, res.game, 'baccarat');
  }
  async function handleBaccaratModal(interaction, id, spot) {
    const bets = [[spot, baccarat.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id)) ?? -1]];
    const res = await placeBaccarat(interaction, bets);
    if (!res.ok) { await refuseBaccarat(interaction, res); return; }
    baccaratLog(interaction, res, bets);
    await showJoined(interaction, res.game, 'baccarat');
  }
  async function handleBaccaratButton(interaction, action, id, spot) {
    const user = interaction.user.id;
    if (action === 'bet') {
      const modal = baccarat.betModal(id, spot, user);
      if (!modal) { await priv(interaction, baccaratWhy({ reason: 'gone' })); return; }
      await interaction.showModal(modal).catch((err) => log(`baccarat modal failed: ${err.message}`));
      return;
    }
    const res = action === 'again' ? await paying(interaction, baccarat.COMMAND_NAME, () => baccarat.again(id, user, { channelId: interaction.channelId })) : action === 'go' ? baccarat.ready(id, user) : baccarat.clear(id, user);
    if (!res.ok) { await refuseBaccarat(interaction, res); return; }
    if (action === 'again') baccaratLog(interaction, res, [...res.game.players.get(user).bets]);
    await showJoined(interaction, res.game, 'baccarat');
  }
  const baccaratClock = precise(baccarat, liveSweep(baccarat, 'baccarat', (g) => {
    const all = [...g.players.values()];
    return g.result.cancelled ? 'cancelled' : `winner=${g.winner} players=${all.length} bet=${all.reduce((t, p) => t + p.stake, 0)} paid=${all.reduce((t, p) => t + p.payout, 0)} ${editStats(g)}`;
  }));
  function sweepBaccarat() { baccaratClock(); }
  // Blackjack : le croupier tire carte par carte, et un tour trop long le fait jouer.
  const sweepBlackjack = liveSweep(blackjack, 'blackjack', (g) => `outcome=${g.result.outcome} net=${g.result.net}${g.result.timeout ? ' timeout' : ''}`);

  // ---- minuterie commune : délais du duel et jeux en direct toutes les 500 ms (le message réagit dès la fin du décompte),
  // délais des autres jeux chaque seconde. Les tables des parties en cours sont minuscules.
  let ticks = 0;
  setInterval(() => {
    ticks += 1;
    for (const job of [bourse.sweep, cascade.sweep, dice.sweep, slots.sweep, sweepDuel, sweepCrash, sweepPluie, sweepReflexe, sweepQuiadit, sweepBlackjack, sweepCasse, sweepRoulette, sweepBaccarat, sweepPoker, sweepChaos, ...(ticks % 2 ? [] : [sweepEchecs, sweepPuissance4, sweepMines, sweepPont, sweepPoulet, sweepHilo])]) {
      try { job(); } catch (err) { log(`${job.name} error: ${err.message}`); }
    }
  }, 500).unref();

  const COMMANDS = {
    [duel.COMMAND_NAME]: handlePfcCommand,
    [echecs.COMMAND_NAME]: handleEchecsCommand,
    [puissance4.COMMAND_NAME]: handlePuissance4Command,
    [bourse.COMMAND_NAME]: handleBourseCommand,
    [economy.COMMAND_NAME]: handleRoyCommand,
    [economy.PAY_NAME]: handleGiveCommand,
    [braquage.COMMAND_NAME]: handleBraquageCommand,
    [casse.COMMAND_NAME]: handleCasseCommand,
    [blackjack.COMMAND_NAME]: handleBlackjackCommand,
    [mines.COMMAND_NAME]: handleMinesCommand,
    [cascade.COMMAND_NAME]: handleCascadeCommand,
    [slots.COMMAND_NAME]: handleSlotsCommand,
    [dice.COMMAND_NAME]: handleDiceCommand,
    [pont.COMMAND_NAME]: handlePontCommand,
    [poulet.COMMAND_NAME]: handlePouletCommand,
    [hilo.COMMAND_NAME]: handleHiloCommand,
    [baccarat.COMMAND_NAME]: handleBaccaratCommand,
    [crash.COMMAND_NAME]: handleCrashCommand,
    [roulette.COMMAND_NAME]: handleRouletteCommand,
    [poker.COMMAND_NAME]: handlePokerCommand,
    [chaos.COMMAND_NAME]: handleChaosCommand,
    [reflexe.COMMAND_NAME]: handleReflexeCommand,
    [replay.COMMAND_NAME]: handleReplayCommand,
    [quiadit.COMMAND_NAME]: handleQuiaditCommand,
  };
  // Commande slash d'un jeu : vrai si elle est traitée ici.
  async function command(interaction) {
    const handle = COMMANDS[interaction.commandName];
    if (!handle) return false;
    await handle(interaction);
    return true;
  }
  // Fenêtre, menu ou bouton d'un jeu : vrai s'il est traité ici.
  // Achats de la boutique à confirmer (couronne, titre, joker) : rien n'est prélevé avant « Confirmer », un seul essai par
  // demande. En mémoire : après un redémarrage ou 15 min, on relance la commande.
  const buys = new Map();
  const BUY_MS = 15 * 60_000;
  const titleRefusal = (res) => economy.moneyWhy(res) || ({
    funds: () => `**${res.title.label}** coûte ${economy.money(res.title.price, false)} : tu n'as que ${economy.money(res.balance, false)}.`,
    needtext: () => `Donne ton titre avec l'option \`texte\` (${economy.CUSTOM_MAX} caractères au plus).`,
    text: () => `Texte refusé : ${economy.CUSTOM_MAX} caractères au plus, sans lien, mention ni mise en forme.`,
    locked: () => `**${res.title.label}** ne s'achète pas : il faut ${res.title.need} ${res.title.unit}. Ton avancée est dans \`/roy boutique\`.`,
    taken: () => `**${res.text}** est déjà pris : un titre personnalisé est unique. Choisis un autre texte.`,
  }[res.reason]?.() || 'Titre inconnu : `/roy boutique` pour la liste.');
  async function askBuy(interaction, { what, price }, label, run, refusal, message) {
    for (const [id, b] of buys) if (Date.now() > b.until) buys.delete(id);
    const id = newId();
    buys.set(id, { label, run, refusal, message, until: Date.now() + BUY_MS });
    await interaction.reply({ ...economy.coins(economy.buyAskMessage(interaction.user.id, id, what, price)), flags: 64 }).catch((err) => log(`buy ask failed: ${err.message}`));
  }
  // Achats de la boutique, par commande ou par ses boutons : à confirmer, l'argent va à la banque ; refus en privé.
  const shopOf = (id, tab) => economy.shopPage(id, braquage.stats()[id], tab);
  async function pickTitle(interaction, key, text = null) {
    // Acheter un titre : à confirmer. Porter ou retirer le sien ne prélève rien.
    const run = () => economy.chooseTitle(interaction.user.id, key, text);
    const bought = (res) => {
      if (res.action === 'buy') log(`slash /roy titre user=${interaction.user.id} buy=${res.title.key} price=${res.title.price}`);
      return economy.titleMessage(interaction.user.id, res);
    };
    const quote = economy.titleQuote(interaction.user.id, key, text);
    if (quote) { await askBuy(interaction, quote, 'Titre de la boutique', run, titleRefusal, bought); return; }
    const res = await paying(interaction, 'Titre de la boutique', run);
    if (!res.ok) { await priv(interaction, titleRefusal(res)); return; }
    await interaction.reply(duelOpts(bought(res))).catch((err) => log(`slash /roy titre reply failed: ${err.message}`));
  }
  async function askJoker(interaction) {
    const refusal = (res) => economy.moneyWhy(res) || (res.reason === 'owned' ? 'Tu as déjà un joker de série : il sert la prochaine fois que tu rates un jour.' : `Le joker coûte ${economy.money(economy.JOKER_PRICE, false)} : tu n'as que ${economy.money(res.balance, false)}.`);
    if (economy.shopView(interaction.user.id).joker.owned) { await priv(interaction, refusal({ reason: 'owned' })); return; }
    await askBuy(interaction, { what: 'Acheter un joker de série', price: economy.JOKER_PRICE }, 'Joker de série', () => economy.buyJoker(interaction.user.id), refusal, (res) => {
      log(`slash /roy joker user=${interaction.user.id} price=${economy.JOKER_PRICE}`);
      return economy.jokerMessage(interaction.user.id, res);
    });
  }
  async function askCrown(interaction) {
    // Le rang visé est retenu : deux demandes confirmées n'en achètent pas deux.
    const userId = interaction.user.id;
    const quote = economy.crownQuote(userId);
    if (!quote) { await priv(interaction, 'Tu portes déjà la dernière couronne.'); return; }
    await askBuy(interaction, quote, 'Couronne', () => (economy.crownsOf(userId) + 1 === quote.level ? economy.buyCrown(userId) : { ok: false, reason: 'stale' }),
      (res) => economy.moneyWhy(res) || (res.reason === 'funds' ? `La couronne niveau ${res.level} coûte ${economy.money(res.need, false)} : tu n'as que ${economy.money(res.balance, false)}.` : 'Déjà fait : relance `/roy couronne` pour le rang suivant.'),
      (res) => { log(`slash /roy couronne user=${userId} level=${res.level} price=${res.price}`); return economy.crownMessage(userId, res); });
  }
  // Onglets et boutons de la boutique : sur la sienne ; sur celle d'un autre, la sienne s'ouvre en privé.
  async function handleShopView(interaction, action, tab, ownerId) {
    if (!(await allowed(interaction))) return;
    const userId = interaction.user.id;
    await economy.fresh(userId);
    const failed = (err) => log(`roy shop view failed: ${err.message}`);
    if (userId !== ownerId) {
      const shop = duelOpts(await linked(shopOf(userId, tab || undefined), interaction.guildId));
      await interaction.reply({ ...shop, flags: shop.flags | 64 }).catch(failed);
      return;
    }
    if (action === 'tab') { await interaction.update(duelOpts(await linked(shopOf(userId, tab), interaction.guildId))).catch(failed); return; }
    if (action === 'crown') { await askCrown(interaction); return; }
    if (action === 'joker') { await askJoker(interaction); return; }
    const key = interaction.values[0];
    if (economy.needsText(userId, key)) { await interaction.showModal(economy.titleModal(userId)).catch(failed); return; }
    await pickTitle(interaction, key);
  }
  // Les classements : onglets et menu à celui qui a demandé, les autres en privé.
  async function board(interaction, tab, game = null) {
    const userId = interaction.user.id;
    if (tab === 'casino') return economy.casinoBoardMessage(game, userId);
    if (tab === 'braqueurs') return braquage.boardMessage(userId);
    await economy.fresh(null); // tout le monde
    return economy.leaderboardMessage(undefined, userId);
  }
  async function handleBoardView(interaction, action, tab, ownerId) {
    if (!(await allowed(interaction))) return;
    if (!onServer.home(interaction.user.id)) { await priv(interaction, 'Les classements sont réservés aux membres du Royaume et de ROY Community.'); return; }
    const picked = action === 'game' ? interaction.values[0] : null;
    const message = await board(interaction, action === 'game' ? 'casino' : tab, picked === 'all' ? null : picked);
    const shown = duelOpts(message);
    const failed = (err) => log(`roy board view failed: ${err.message}`);
    if (interaction.user.id !== ownerId) { await interaction.reply({ ...shown, flags: shown.flags | 64 }).catch(failed); return; }
    // Seul l'onglet des riches suit les soldes.
    if (action === 'tab' && tab === 'riches') watchBoard(ownerId, interaction, message); else unwatchBoard(ownerId);
    await interaction.update(shown).catch(failed);
  }
  // Menu de /roy stats : le jeu choisi remplace la vue ; le menu d'un autre répond en privé.
  async function handleStatsView(interaction, ownerId, member) {
    if (!(await allowed(interaction))) return;
    if (!onServer.home(interaction.user.id)) { await priv(interaction, 'Les stats sont réservées aux membres du Royaume et de ROY Community.'); return; }
    const picked = interaction.values[0];
    const id = member === 'all' ? null : member;
    const user = id && (client.users?.cache.get(id) || (id === interaction.user.id ? interaction.user : null));
    const who = user ? whoOf(user, interaction.guild?.members?.cache.get(id)) : null;
    const shown = duelOpts(economy.statsMessage(id, who, picked === 'all' ? null : picked, interaction.user.id));
    const failed = (err) => log(`roy stats view failed: ${err.message}`);
    if (interaction.user.id !== ownerId) await interaction.reply({ ...shown, flags: shown.flags | 64 }).catch(failed);
    else await interaction.update(shown).catch(failed);
  }
  // Onglets de /roy jackpot, sur le même message ; ceux d'un autre répondent en privé.
  async function handleJackpotView(interaction, tab, ownerId) {
    if (!(await allowed(interaction))) return;
    await economy.fresh(null);
    const shown = duelOpts(economy.jackpotMessage(tab, interaction.user.id));
    const failed = (err) => log(`roy jackpot view failed: ${err.message}`);
    if (interaction.user.id !== ownerId) await interaction.reply({ ...shown, flags: shown.flags | 64 }).catch(failed);
    else await interaction.update(shown).catch(failed);
  }
  // Onglets de /roy aide (src/aide.js), sur le même message ; ceux d'un autre répondent en privé.
  async function handleHelpView(interaction, tab, ownerId) {
    if (!(await allowed(interaction))) return;
    const shown = duelOpts(aide.message(tab, interaction.user.id));
    const failed = (err) => log(`roy help view failed: ${err.message}`);
    if (interaction.user.id !== ownerId) await interaction.reply({ ...shown, flags: shown.flags | 64 }).catch(failed);
    else await interaction.update(shown).catch(failed);
  }
  async function handleBuyButton(interaction, verb, id, ownerId) {
    if (interaction.user.id !== ownerId) return;
    const close = (content) => interaction.update({ content, components: [] }).catch((err) => log(`buy button failed: ${err.message}`));
    const buy = buys.get(id);
    buys.delete(id);
    if (verb === 'no') { await close('Achat annulé, rien n’est prélevé.'); return; }
    if (!buy || Date.now() > buy.until) { await close('Demande expirée ou déjà traitée : relance la commande.'); return; }
    const res = await paying(interaction, buy.label, buy.run);
    if (!res.ok) { await close(buy.refusal(res)); return; }
    await close('Acheté !');
    await interaction.followUp(duelOpts(buy.message(res))).catch((err) => log(`buy announce failed: ${err.message}`));
  }

  async function component(interaction) {
    const id = interaction.customId || '';
    if (interaction.isModalSubmit && interaction.isModalSubmit()) {
      if (economy.SHOP_MODAL_RE.test(id)) { if (await allowed(interaction)) await pickTitle(interaction, 'perso', interaction.fields.getTextInputValue('texte')); return true; }
      const bo = bourse.MODAL_RE.exec(id);
      if (bo) { await handleBourseModal(interaction, bo[1]); return true; }
      const bm = blackjack.MODAL_RE.exec(id);
      if (bm) { await handleBlackjackModal(interaction, bm[1]); return true; }
      const em = echecs.MODAL_RE.exec(id);
      if (em) { await handleEchecsModal(interaction, em[1]); return true; }
      const slm = slots.MODAL_RE.exec(id);
      if (slm) { await handleSlotsModal(interaction, slm[1]); return true; }
      const dcm = dice.MODAL_RE.exec(id);
      if (dcm) { await handleDiceModal(interaction, dcm[1]); return true; }
      const cam = cascade.MODAL_RE.exec(id);
      if (cam) { await handleCascadeModal(interaction, cam[1]); return true; }
      const mm = mines.MODAL_RE.exec(id);
      if (mm) { await handleMinesModal(interaction, mm[1]); return true; }
      const qm = poulet.MODAL_RE.exec(id);
      if (qm) {
        const level = poulet.parseLevel(interaction.fields.getTextInputValue('level'));
        await replayPoulet(interaction, qm[1], poulet.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id)) ?? -1, level ?? 'aucune');
        return true;
      }
      const pm = pont.MODAL_RE.exec(id);
      if (pm) { await replayPont(interaction, pm[1], pont.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id)) ?? -1); return true; }
      const hm = hilo.MODAL_RE.exec(id);
      if (hm) { await replayHilo(interaction, hm[1], hilo.parseBet(interaction.fields.getTextInputValue('bet'), economy.balance(interaction.user.id)) ?? -1); return true; }
      const bam = baccarat.MODAL_RE.exec(id);
      if (bam) { await handleBaccaratModal(interaction, bam[1], bam[2]); return true; }
      const ks = casse.MODAL_RE.exec(id);
      if (ks) { await handleCasseModal(interaction, ks[1], ks[2]); return true; }
      const cm = crash.MODAL_RE.exec(id);
      if (cm) { await handleCrashModal(interaction, cm[1]); return true; }
      const rm = roulette.MODAL_RE.exec(id);
      if (rm) { await handleRouletteModal(interaction, rm[1], rm[2]); return true; }
      const pk = poker.MODAL_RE.exec(id);
      if (pk) { await handlePokerModal(interaction, pk[1]); return true; }
      return false;
    }
    const ia = duel.AI_RE.exec(id);
    if (ia && interaction.isButton()) { await handleAIPanel(interaction, ...ia.slice(1)); return true; }
    const ec = echecs.BUTTON_RE.exec(id);
    if (ec && (interaction.isButton() || (interaction.isStringSelectMenu && interaction.isStringSelectMenu()))) {
      await handleEchecsButton(interaction, ec[1], ec[2]);
      return true;
    }
    const sh = economy.SHOP_RE.exec(id); // boutons et menu des titres
    if (sh && (interaction.isButton() || interaction.isStringSelectMenu?.())) { await handleShopView(interaction, sh[1], sh[2], sh[3]); return true; }
    const bd = economy.BOARD_RE.exec(id); // onglets et menu des classements
    if (bd && (interaction.isButton() || interaction.isStringSelectMenu?.())) { await handleBoardView(interaction, bd[1], bd[2], bd[3]); return true; }
    const st = economy.STATS_RE.exec(id); // menu de /roy stats
    if (st && interaction.isStringSelectMenu?.()) { await handleStatsView(interaction, st[1], st[2]); return true; }
    const rs = roulette.BUTTON_RE.exec(id); // menu des paris de la roulette
    if (rs && interaction.isStringSelectMenu?.()) { await handleRouletteButton(interaction, 'bet', rs[2], interaction.values[0]); return true; }
    const dc = dice.BUTTON_RE.exec(id);
    if (dc && (interaction.isButton() || interaction.isStringSelectMenu?.())) { await handleDiceButton(interaction, dc[1], dc[2]); return true; }
    if (!interaction.isButton()) return false;
    const help = aide.BUTTON_RE.exec(id);
    if (help) { await handleHelpView(interaction, help[1], help[2]); return true; }
    const jk = economy.JACKPOT_RE.exec(id);
    if (jk) { await handleJackpotView(interaction, jk[1], jk[2]); return true; }
    const bb = bourse.BUTTON_RE.exec(id);
    if (bb) { await handleBourseButton(interaction, bb[1], bb[2]); return true; }
    const rp = replay.BUTTON_RE.exec(id);
    if (rp) { await handleReplayButton(interaction, Number(rp[1]), Number(rp[2])); return true; }
    if (id === cadeau.BUTTON_ID) { await handleGiftButton(interaction); return true; }
    const ad = airdrop.BUTTON_RE.exec(id);
    if (ad) { await handleAirdropButton(interaction, ad[1]); return true; }
    const by = economy.BUY_BUTTON_RE.exec(id);
    if (by) { await handleBuyButton(interaction, by[1], by[2], by[3]); return true; }
    const dy = economy.BUTTON_RE.exec(id);
    if (dy) { await handleDailyButton(interaction, dy[1]); return true; }
    if (economy.SHOP_BUTTON_RE.test(id)) { await handleShopButton(interaction); return true; }
    const cv = economy.CURVE_BUTTON_RE.exec(id);
    if (cv) { await handleCurveButton(interaction, cv[1]); return true; }
    const bk = economy.BACK_BUTTON_RE.exec(id);
    if (bk) { await handleTabButton(interaction, 'solde', bk[1]); return true; }
    const tb = economy.TAB_BUTTON_RE.exec(id);
    if (tb) { await handleTabButton(interaction, tb[1], tb[2]); return true; }
    const ln = economy.LOAN_BUTTON_RE.exec(id);
    if (ln) { await handleLoanButton(interaction, ln[1], ln[2]); return true; }
    const p4 = puissance4.BUTTON_RE.exec(id);
    if (p4) { await handlePuissance4Button(interaction, p4[1], p4[2], p4[3]); return true; }
    const bj = blackjack.BUTTON_RE.exec(id);
    if (bj) { await handleBlackjackButton(interaction, bj[1], bj[2]); return true; }
    const sl = slots.BUTTON_RE.exec(id);
    if (sl) { await handleSlotsButton(interaction, sl[1], sl[2]); return true; }
    const cd = cascade.BUTTON_RE.exec(id);
    if (cd) { await handleCascadeButton(interaction, cd[1], cd[2]); return true; }
    const mn = mines.BUTTON_RE.exec(id);
    if (mn) { await handleMinesButton(interaction, mn[1], mn[2], mn[3]); return true; }
    const pq = poulet.BUTTON_RE.exec(id);
    if (pq) { await handlePouletButton(interaction, pq[1], pq[2]); return true; }
    const pt = pont.BUTTON_RE.exec(id);
    if (pt) { await handlePontButton(interaction, pt[1], pt[2]); return true; }
    const hl = hilo.BUTTON_RE.exec(id);
    if (hl) { await handleHiloButton(interaction, hl[1], hl[2]); return true; }
    const bc = baccarat.BUTTON_RE.exec(id);
    if (bc) { await handleBaccaratButton(interaction, bc[1], bc[2], bc[3]); return true; }
    const cs = casse.BUTTON_RE.exec(id);
    if (cs) { await handleCasseButton(interaction, cs[1], cs[2], cs[3]); return true; }
    const cr = crash.BUTTON_RE.exec(id);
    if (cr) { await handleCrashButton(interaction, cr[1], cr[2]); return true; }
    const ro = roulette.BUTTON_RE.exec(id);
    if (ro) { await handleRouletteButton(interaction, ro[1], ro[2], ro[3]); return true; }
    const cx = chaos.BUTTON_RE.exec(id);
    if (cx) { await handleChaosButton(interaction, cx[1], cx[2], cx[3], cx[4]); return true; }
    const pk = poker.BUTTON_RE.exec(id);
    if (pk) { await handlePokerButton(interaction, pk[1], pk[2]); return true; }
    const pl = pluie.BUTTON_RE.exec(id);
    if (pl) { await handleRainButton(interaction, pl[1]); return true; }
    const rx = reflexe.BUTTON_RE.exec(id);
    if (rx) { await handleReflexeButton(interaction, rx[1], rx[2]); return true; }
    const qd = quiadit.BUTTON_RE.exec(id);
    if (qd) { await handleQuiaditButton(interaction, qd[1], qd[2], qd[3], qd[4]); return true; }
    const dl = duel.BUTTON_RE.exec(id);
    if (dl) { await handleDuelButton(interaction, dl[1], dl[2], dl[3]); return true; }
    return false;
  }

  // ---- jeux lancés en parlant au bot (src/jeux_chat.js) ----
  // La routine ajoute "game" à son act.sh ; une fois la réponse postée, la commande est lancée comme si l'auteur du message
  // déclencheur l'avait tapée : même salon, mêmes contrôles et refus, affichés en réponse à son message (pas de message privé).
  // Le joueur est toujours l'auteur du déclencheur, jamais un membre choisi par le modèle ; un seul jeu par message.
  const chatUsed = new Set();
  function chatInteraction(channel, messageId, member, name, sub, values, users) {
    let sent = null;
    const send = async (opts) => {
      const o = typeof opts === 'string' ? { content: opts } : { ...opts };
      o.flags = o.flags & v2.FLAG || undefined; // « privé » n'existe pas pour un message ordinaire
      o.allowedMentions = { ...(o.allowedMentions || { parse: [] }), repliedUser: false };
      sent = await channel.send({ ...o, reply: { messageReference: messageId, failIfNotExists: false } });
      return sent;
    };
    return {
      commandName: name, user: member.user, member, guild: channel.guild, guildId: channel.guildId, channelId: channel.id, channel,
      createdTimestamp: Date.now(), isChatInputCommand: () => true, isModalSubmit: () => false, isButton: () => false,
      options: {
        getInteger: (k) => values[k] ?? null, getNumber: (k) => values[k] ?? null, getString: (k) => values[k] ?? null,
        getUser: (k) => (users[k] ? users[k].user : null), getMember: (k) => (users[k] ? users[k].member : null), getSubcommand: () => sub,
      },
      reply: send, followUp: send, fetchReply: async () => sent,
      editReply: async (o) => sent?.edit(o), // /slots anime son message
    };
  }
  async function chatGame(stdin, stdout, now = Date.now()) {
    const req = jeuxChat.fromAct(stdin, stdout);
    if (!req) return null;
    const trig = scope.triggerRecord(req.messageId);
    const why = jeuxChat.triggerRefusal(trig, req.channelId, now) || (chatUsed.has(req.messageId) ? 'used' : null);
    if (why) { log(`chat game refused message=${req.messageId} reason=${why}`); return { ok: false, reason: why }; }
    chatUsed.add(req.messageId);
    if (chatUsed.size > 500) chatUsed.delete(chatUsed.values().next().value);
    const channel = await client.channels.fetch(req.channelId).catch(() => null);
    const member = channel && channel.guild ? await channel.guild.members.fetch(trig.author_id).catch(() => null) : null;
    if (!member || member.user.bot) { log(`chat game refused message=${req.messageId} reason=author`); return { ok: false, reason: 'author' }; }
    const spec = jeuxChat.parseGame(req.game, economy.balance(member.id));
    const resolved = {};
    let text = spec.ok ? null : spec.text;
    for (const [k, id] of Object.entries(spec.ok ? spec.users : {})) {
      const m = await channel.guild.members.fetch(id).catch(() => null);
      const user = m ? m.user : await client.users.fetch(id).catch(() => null);
      if (!user) { text = 'Je ne trouve pas ce membre.'; break; }
      resolved[k] = { user, member: m };
    }
    const interaction = chatInteraction(channel, req.messageId, member, spec.name, spec.sub, spec.values || {}, resolved);
    if (text) {
      log(`chat game refused message=${req.messageId} reason=options`);
      await interaction.reply({ content: text }).catch((err) => log(`chat game reply failed: ${err.message}`));
      return { ok: false, reason: 'options' };
    }
    log(`chat game /${spec.name}${spec.sub ? ` ${spec.sub}` : ''} user=${member.id} channel=${req.channelId} message=${req.messageId}`);
    await COMMANDS[spec.name](interaction);
    return { ok: true, name: spec.name };
  }

  return { command, component, chatGame, site: { post: postSite, sync: syncSite } };

}

module.exports = { createGames };
