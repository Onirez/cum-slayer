'use strict';
// /roy aide (demandée par le créateur le 1er janv. 2027, pour les nouveaux) : comment gagner des ROY, jouer et braquer, en trois
// onglets. Écrite par le code, sans modèle ; les chiffres viennent des modules des jeux.
const economy = require('./economy');
const braquage = require('./braquage');
const casse = require('./casse');
const ranked = require('./ranked');
const airdrop = require('./airdrop');

const BUTTON_RE = /^aide:(gagner|jouer|braquer):(\d{15,20})$/;
const TABS = [['gagner', 'Gagner', '💰'], ['jouer', 'Jouer', '🎮'], ['braquer', 'Braquer', '🔫']];

function page(tab) {
  const { fmt, UNIT } = economy;
  const cycle = airdrop.progress();
  const pct = (x) => `${Math.round(x * 100)} %`;
  if (tab === 'jouer') {
    return {
      title: '🎮 Jouer',
      description: 'Tape une commande avec ta **mise**. À **0**, tu joues pour le fun, même sans rien (sauf au poker).',
      fields: [
        { name: 'En solo', value: '`/blackjack` `/mines` `/pont` `/poulet`\n`/hilo` `/dice` `/cascade` `/slots`' },
        { name: 'À plusieurs', value: '`/crash` `/roulette` `/baccarat`\n`/poker` `/chaos`' },
        { name: 'Contre un membre', value: '`/pfc` `/echecs` `/puissance4`' },
        { name: 'Investir', value: '`/bourse` : le cours du CûmCoin monte et descend' },
      ],
      footer: { text: 'Le casino garde un petit avantage : ne mise que ce que tu veux bien perdre.' },
    };
  }
  if (tab === 'braquer') {
    return {
      title: '🔫 Braquer',
      description: 'Deux façons de prendre des ROY sans passer par le casino, à tes risques.',
      fields: [
        { name: '`/braquage membre`', value: [
          `**${pct(braquage.SUCCESS)}** de réussite : tu prends ${pct(braquage.SHARE)} du plus petit de vos deux soldes (${fmt(braquage.MAX_STAKE)} au plus)`,
          `Raté : tu lui paies ${braquage.FINE === 0.5 ? 'la moitié' : pct(braquage.FINE)} de cette somme en amende`,
          `Il faut ${fmt(braquage.MIN_BALANCE)} ${UNIT} chacun · un essai par heure · une victime braquée est à l'abri ${braquage.SHIELD_MS / 3_600_000} h`,
        ].join('\n') },
        { name: '`/casse mise role`', value: [
          `La banque du Royaume, en équipe de ${casse.MIN_TEAM} à 4, mise de ${fmt(casse.MIN_STAKE)} à ${fmt(casse.MAX_STAKE)} ${UNIT}`,
          'Repérage, coffre, fuite : réussi, vous partagez le butin (ou quelqu\'un trahit)',
          `Raté : mises perdues et ${casse.JAIL_MS / 3_600_000} h de prison`,
        ].join('\n') },
      ],
      footer: { text: '/roy solde dit si tu es braquable · classement : /roy braqueurs' },
    };
  }
  return {
    title: '💰 Gagner des ROY',
    description: 'Commence par `/roy quotidien`, puis regarde ton argent avec `/roy solde`.',
    fields: [
      { name: '🎁 Chaque jour', value: `**${fmt(economy.DAILY)}** ${UNIT}, plus ${fmt(economy.STREAK_STEP)} par jour de suite (jusqu'à +${fmt(economy.STREAK_MAX)})` },
      { name: '💬 En parlant', value: `Sur Le Royaume : ${fmt(economy.TALK)} ${UNIT} par message, une fois par minute, ${fmt(economy.TALK_DAILY_CAP)} par jour` },
      { name: '⚔️ En duel', value: `\`/pfc\` \`/echecs\` \`/puissance4\` : ${fmt(ranked.BASE.win)} ${UNIT} au gagnant, ${fmt(ranked.BASE.loss)} au perdant (${fmt(ranked.DAILY_CAP)} par jour au plus)` },
      { name: '🪂 Airdrop', value: `Dans le salon du casino, tous les 2 ou 3 jours. Il faut avoir misé ${fmt(airdrop.MIN_BET)} ${UNIT} dans les 3 jours avant.\n${cycle ? airdrop.gauge(cycle) : 'En cours, fonce !'}` },
      { name: '🏦 À sec ?', value: `Moins de ${fmt(economy.LOAN_UNDER)} ${UNIT} et quotidien déjà pris ? \`/roy pret\` : ${fmt(economy.LOAN)} ${UNIT}, ${fmt(economy.LOAN_DUE)} repris sur ton prochain quotidien` },
    ],
    footer: { text: 'Récompenses réservées au Royaume et à ROY Community. Elles baissent quand la banque est basse.' },
  };
}

function message(tab, ownerId) {
  const tabs = [{ type: 1, components: TABS.map(([key, label, emoji]) => ({ type: 2, style: key === tab ? 1 : 2, label, emoji: { name: emoji }, custom_id: `aide:${key}:${ownerId}` })) }];
  return { content: '', embeds: [{ color: 0xf5b400, ...page(tab) }], components: economy.siteRow(), allowed_mentions: { parse: [] }, ruled: true, tabs };
}

module.exports = { BUTTON_RE, TABS, message };
