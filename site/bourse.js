'use strict';

/**
 * La bourse sur le site (demandée par le créateur le 27 déc. 2026) : le même cours et le même portefeuille que /bourse (src/bourse.js).
 * La page relit le marché toutes les quelques secondes ; elle n'envoie que des intentions (long ou short, fermer, ordres).
 */

const bourse = require('../src/bourse');
const economy = require('../src/economy');

const POINTS = 150; // points d'une courbe envoyée à la page
// Une courbe allégée, à pas de temps égal (les points récents sont plus serrés) : de chaque tranche le plus bas et le plus haut,
// pour ne rater aucun pic, plus le premier point et le cours du moment.
const thin = (list) => {
  if (list.length <= POINTS) return list;
  const step = (list[list.length - 1].t - list[0].t) / (POINTS / 2) || 1;
  const slots = new Map();
  for (const p of list) {
    const k = Math.floor((p.t - list[0].t) / step);
    const s = slots.get(k) || slots.set(k, [p, p]).get(k);
    if (p.balance < s[0].balance) s[0] = p;
    if (p.balance > s[1].balance) s[1] = p;
  }
  const keep = new Set([list[0], list[list.length - 1], ...[...slots.values()].flat()]);
  return list.filter((p) => keep.has(p));
};
const RULES = { minTrade: bourse.MIN_TRADE, maxTrade: bourse.MAX_TRADE, maxHeld: bourse.MAX_HELD, fee: bourse.FEE * 100 };

/** face(id) : voir site/casino.js. */
function createBourse({ face }) {
  function state(user) {
    const now = Date.now();
    const q = bourse.quote(now);
    return {
      now, game: null,
      market: { ...q, series: Object.fromEntries(['1h', '24h', '30j', 'tout'].map((s) => [s, thin(bourse.series(s, now))])) },
      life: bourse.lifetime(now),
      position: bourse.position(user.id),
      mood: bourse.sentiment(),
      news: bourse.newsPage(1),
      top: bourse.ranking().map((r) => ({ id: r.id, total: r.total, ...face(r.id), ...(r.id === user.id ? { name: user.name } : {}) })),
    };
  }
  async function act(user, b) {
    // Les pages plus anciennes de l'historique, demandées une à une.
    if (b.action === 'nouvelles') return { ok: true, extra: { older: bourse.newsPage(Number(b.page)) } };
    await economy.fresh(user.id, null); // les limites dépendent de la banque
    const order = (v) => bourse.parsePct(String(v ?? ''));
    let res; let note;
    const short = b.sens === 'short';
    if (b.action === 'acheter') {
      const amount = economy.parseBet(b.mise, economy.balance(user.id), bourse.MAX_TRADE) ?? -1;
      res = await economy.charge(user.id, 'Achat de CûmCoin', () => bourse.buy(user.id, amount, { take: order(b.take), stop: order(b.stop), short }));
      if (res.ok) note = bourse.boughtText(res);
    } else if (b.action === 'vendre') {
      res = bourse.sell(user.id, Number(b.part), Date.now(), null, short);
      if (res.ok) note = bourse.soldText(res);
    } else if (b.action === 'ordres') {
      res = bourse.setOrders(user.id, order(b.take), order(b.stop), short);
      if (res.ok) note = 'Ordres enregistrés.';
    } else return { ok: false, reason: 'cant' };
    // Sans la mise en forme Discord.
    return res.ok ? { ok: true, note: note.replace(/\*\*/g, '') } : { ...res, error: bourse.whyText(res).replace(/\*\*/g, '') };
  }
  return { state, act };
}

module.exports = { createBourse, RULES, thin, POINTS };
