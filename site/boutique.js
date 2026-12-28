'use strict';

/**
 * La boutique sur le site (demandée par le créateur le 28 déc. 2026) : couronnes, titres, joker de série et pluie de ROY, avec les
 * mêmes prix, le même solde et les mêmes refus que /roy. La page n'envoie que des intentions.
 */

const economy = require('../src/economy');
const braquage = require('../src/braquage');
const pluie = require('../src/pluie');

const SHOWN_MS = 2 * 60_000; // une pluie finie reste affichée ce temps

/** face(id) et post(jeu, partie) : voir site/casino.js. */
function createBoutique({ face, post, say, log = () => {} }) {
  function rain(user, now) {
    pluie.sweep(now);
    const g = pluie.current();
    if (!g || (g.state === 'done' && now - g.endedAt > SHOWN_MS)) return null;
    const who = (id) => ({ id, ...face(id), ...(id === user.id ? { name: user.name } : {}) });
    return {
      id: g.id, state: g.state, until: g.until, amount: g.amount, pot: pluie.potOf(g), share: g.result?.share ?? null,
      host: who(g.hostId), joiners: g.joiners.map(who), mine: g.hostId === user.id, in: g.joiners.includes(user.id),
    };
  }
  function state(user) {
    const now = Date.now();
    return {
      now, game: rain(user, now),
      shop: { ...economy.shopView(user.id, braquage.stats()[user.id]), amounts: economy.RAIN_AMOUNTS, cut: pluie.BANK_CUT * 100, open: pluie.OPEN_MS / 60_000, closed: economy.closedFor(user.id) },
    };
  }
  async function act(user, b) {
    const buy = (what, run) => economy.charge(user.id, what, run);
    let res; let note;
    if (b.action === 'couronne') {
      res = await buy('Couronne', () => economy.buyCrown(user.id));
      if (res.ok) {
        note = `${economy.crownName(res.level)} à toi !`;
        say?.(economy.crownMessage(user.id, res)).catch((err) => log(`site boutique couronne announce failed: ${err.message}`)); // annoncée dans le salon du casino
      }
      else if (res.reason === 'max') res.error = 'Tu portes déjà la dernière couronne.';
    } else if (b.action === 'titre') {
      res = await buy('Titre de la boutique', () => economy.chooseTitle(user.id, String(b.titre), typeof b.texte === 'string' ? b.texte : null));
      if (res.ok) note = res.action === 'none' ? 'Titre retiré.' : `Tu portes « ${res.title.label} ».`;
      else {
        res.error = {
          needtext: `Écris ton titre (${economy.CUSTOM_MAX} caractères au plus).`,
          text: `Texte refusé : ${economy.CUSTOM_MAX} caractères au plus, sans lien, mention ni mise en forme.`,
          locked: 'Ce titre ne s’achète pas, il se gagne au casse.',
          taken: 'Ce titre est déjà pris : un titre personnalisé est unique.',
          unknown: 'Titre inconnu.',
        }[res.reason];
      }
    } else if (b.action === 'joker') {
      res = await buy('Joker de série', () => economy.buyJoker(user.id));
      if (res.ok) note = 'Joker prêt : il sauvera ta série si tu rates un jour.';
      else if (res.reason === 'owned') res.error = 'Tu as déjà un joker de série.';
    } else if (b.action === 'pluie') {
      res = await buy('Pluie de ROY', () => pluie.start({ hostId: user.id, channelId: 'web', amount: Number(b.montant) }));
      if (res.ok) { post?.('pluie', res.game); note = 'Il pleut ! Les autres peuvent ramasser.'; } // publiée dans le salon du casino
      else res.error = { busy: 'Une pluie tombe déjà : attends qu’elle finisse.', closed: res.text, amount: 'Montant non proposé.' }[res.reason];
    } else if (b.action === 'ramasser') {
      res = pluie.click(String(b.id), user.id);
      if (res.ok) note = 'Tu es sous la pluie : ta part arrive à la fin.';
      else res.error = res.text || { host: 'C’est ta pluie : laisse les autres ramasser.', already: 'Tu es déjà dessous.' }[res.reason] || 'La pluie est finie.';
    } else return { ok: false, reason: 'cant' };
    if (res.ok && b.action !== 'ramasser') log(`site boutique ${b.action} user=${user.id}${res.price ? ` price=${res.price}` : ''}`);
    return res.ok ? { ok: true, note } : res;
  }
  return { state, act };
}

module.exports = { createBoutique };
