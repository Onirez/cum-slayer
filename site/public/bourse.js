'use strict';
// Bourse : le cours, sa courbe, les nouvelles, ton portefeuille et les meilleurs traders. Le serveur (site/bourse.js) décide de
// tout ; la page relit le marché à intervalle court.
(() => {
  const { h, fmt, signed, write, purse, broke, fresh, face, follow, betBox } = window.casinoKit;
  const SPANS = [['1h', '1 h'], ['24h', '24 h'], ['30j', '30 j'], ['tout', 'Tout']];
  const flat = (v) => (Math.abs(v) < 0.0005 ? 0 : v); // arrondi à 0,0 % : ni signe ni couleur
  const pct = (v) => `${flat(v) > 0 ? '+' : flat(v) < 0 ? '−' : ''}${Math.abs(v * 100).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
  const way = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : null);
  const price = (v) => fmt(Math.round(v));

  window.openBourse = (el) => {
    const $ = (s) => el.querySelector(s);
    const rules = JSON.parse(el.dataset.rules);
    const form = $('[data-panel]');
    const [go, moves, say, stats, stage] = ['go', 'moves', 'say', 'stats', 'stage'].map((n) => $(`[data-${n}]`));
    let span = '24h';

    const now = h('b', { class: 'bo-price' });
    const change = h('p', { class: 'bo-change' });
    const tabs = h('div', { class: 'bo-spans', role: 'group', 'aria-label': 'Durée de la courbe' },
      ...SPANS.map(([k, label]) => h('button', { type: 'button', 'data-span': k, on: () => { span = k; draw(); } }, label)));
    const chart = h('figure', { class: 'bo-chart' });
    const mine = h('dl', { class: 'bo-mine' });
    const life = h('dl', { class: 'bo-mine bo-life' }); // avec « Tout »
    const news = h('ul', { class: 'bo-news' });
    const top = h('ol', { class: 'bo-top' });
    stage.replaceChildren(h('div', { class: 'bo-head' }, h('div', {}, now, change), tabs), chart, life, mine,
      h('div', { class: 'bo-lists' }, h('section', {}, h('h3', {}, 'Nouvelles'), news), h('section', {}, h('h3', {}, 'Meilleurs traders'), top)));

    const room = follow(el, 'bourse', { draw, panel, pace: () => 4000 });
    const { act } = room;
    const money = purse(room.state.me, act);
    const amount = betBox(form, 'bourse', () => ({ min: rules.minTrade, max: rules.maxTrade, balance: room.state.me.balance }), () => { write(say, ''); panel(); });
    const field = (name) => form.elements.namedItem(name).value;

    const button = (label, on) => h('button', { type: 'button', class: 'cs-move', on }, label);
    const half = button('Vendre la moitié', () => { window.sfx.play('coins'); act({ action: 'vendre', part: 0.5 }); });
    const all = button('Tout vendre', () => { window.sfx.play('cash'); act({ action: 'vendre', part: 1 }); });
    const orders = button('Appliquer les ordres', () => { window.sfx.play('tap'); act({ action: 'ordres', take: field('take'), stop: field('stop') }); });
    moves.replaceChildren(half, all, orders);
    go.addEventListener('click', (e) => { e.preventDefault(); window.sfx.play('chip'); act({ action: 'acheter', mise: field('mise'), take: field('take'), stop: field('stop') }); });
    form.addEventListener('submit', (e) => e.preventDefault());

    function panel() {
      const { me, position } = room.state;
      const n = amount();
      go.disabled = room.busy || n === null || Boolean(me.closed) || me.jail > Date.now();
      go.textContent = n === null && !me.closed ? broke(me) : me.closed ? 'Mises fermées' : `Acheter pour ${fmt(n)}`;
      moves.hidden = !position.units;
      for (const b of [half, all, orders]) b.disabled = room.busy;
    }
    // Le doigt ou la souris sur la courbe : le cours et l'heure du point le plus proche. at : sa place, de 0 à 1.
    let shown = null; let at = null;
    function cursor() {
      const plot = chart.querySelector('.bo-plot');
      if (!plot) return;
      const mark = plot.querySelector('.bo-cursor');
      mark.hidden = at === null;
      if (at === null) return;
      const { points, start, long, y, when } = shown;
      const t = start + at * long;
      const p = points.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
      const x = ((p.t - start) * 100) / long;
      mark.style.left = `${x}%`;
      mark.style.setProperty('--y', `${y(p.balance) / 2}%`);
      const tip = mark.querySelector('b');
      tip.textContent = `${price(p.balance)} ROY · ${when(p.t)}`;
      tip.style.transform = `translateX(-${x}%)`; // reste dans la courbe, d'un bord à l'autre
    }
    const touch = (e) => {
      const box = chart.querySelector('.bo-plot')?.getBoundingClientRect();
      if (!box?.width) return;
      at = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
      cursor();
    };
    chart.addEventListener('pointerdown', touch);
    chart.addEventListener('pointermove', touch);
    for (const type of ['pointerleave', 'pointercancel']) chart.addEventListener(type, () => { at = null; cursor(); });

    // even : le cours où ta position ne gagne ni ne perd, frais de vente compris (0 : rien en portefeuille).
    function curve(points, even) {
      const values = points.map((p) => p.balance);
      const low = values.reduce((a, v) => Math.min(a, v)); const high = values.reduce((a, v) => Math.max(a, v));
      const floor = even ? Math.min(low, even) : low; const ceil = even ? Math.max(high, even) : high;
      const y = (v) => (ceil === floor ? 100 : 8 + ((ceil - v) * 184) / (ceil - floor));
      const start = points[0].t; const long = points[points.length - 1].t - start || 1;
      const line = points.map((p) => `${(((p.t - start) * 600) / long).toFixed(1)},${y(p.balance).toFixed(1)}`).join(' ');
      const when = (t) => new Date(t).toLocaleString('fr-FR', long < 2 * 86_400_000 ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' });
      shown = { points, start, long, y, when };
      chart.className = `bo-chart ${values[values.length - 1] < values[0] ? 'down' : 'up'}`;
      const mark = even ? `<line x1="0" x2="600" y1="${y(even).toFixed(1)}" y2="${y(even).toFixed(1)}"/>` : '';
      chart.innerHTML = `<div class="bo-plot"><svg viewBox="0 0 600 200" preserveAspectRatio="none" role="img" aria-label="Cours de ${price(low)} à ${price(high)} ROY"><polygon points="0,200 ${line} 600,200"/><polyline points="${line}"/>${mark}</svg>
        ${even ? `<span class="bo-even" style="top:${y(even) / 2}%">ton seuil ${price(even)}</span>` : ''}<i class="bo-cursor" hidden><b></b></i></div>
        <p><span>${when(start)}</span><span>bas ${price(low)} · haut ${price(high)}</span><span>${when(start + long)}</span></p>`;
      cursor();
    }
    function draw() {
      const { market: m, position: p, top: best, me, life: l } = room.state;
      money.draw(me);
      now.replaceChildren(h('small', {}, '1 CûmCoin = '), `${price(m.price)} ROY`);
      change.replaceChildren(h('span', { class: way(flat(m.hour)) }, `1 h ${pct(m.hour)}`), h('span', { class: way(flat(m.day)) }, `24 h ${pct(m.day)}`), h('span', {}, `Marché ${m.mood}`));
      for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.span === span));
      const even = p.units ? p.cost / (p.units * (1 - rules.fee / 100)) : 0;
      if (fresh(chart, span, m.series[span], even)) curve(m.series[span], even);
      life.hidden = span !== 'tout';
      const day = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
      if (fresh(life, l)) {
        life.replaceChildren(...[
          [`Depuis le ${day(l.from)}`, pct(l.change), way(flat(l.change))],
          [`Record, le ${day(l.highAt)}`, price(l.high)],
          [`Plus bas, le ${day(l.lowAt)}`, price(l.low)],
          ['Plus fortes secousses', `${pct(l.up)} · ${pct(l.down)}`],
          [`Achats (${fmt(l.buys)})`, fmt(l.bought)],
          [`Ventes (${fmt(l.sells)})`, fmt(l.sold)],
          ['Traders', `${fmt(l.traders)}, dont ${fmt(l.holders)} en position`],
          ['Frais à la banque', fmt(l.fees)],
        ].map(([k, v, c]) => h('div', {}, h('dt', {}, k), h('dd', { class: c }, v))));
      }
      if (fresh(mine, p)) {
        mine.replaceChildren(...[
          ['Tu détiens', p.units ? [p.units.toLocaleString('fr-FR', { maximumFractionDigits: 4 }), h('small', {}, 'CûmCoin'), h('small', {}, `= ${fmt(p.value)} ROY`)] : 'Rien pour l’instant'],
          ['En cours', p.units ? `${signed(p.latent)}${p.cost ? ` (${pct(p.latent / p.cost)})` : ''}` : '—', way(p.latent)],
          ['Déjà encaissé', signed(p.realized), way(p.realized)],
          ['Vente auto', p.take ? `à ${price(p.take)}` : '—'],
          ['Stop', p.stop ? `à ${price(p.stop)}` : '—'],
        ].map(([k, v, c]) => h('div', {}, h('dt', {}, k), h('dd', { class: c }, ...[v].flat()))));
      }
      if (fresh(news, m.news)) {
        news.replaceChildren(...(m.news.length ? m.news.map((n) => h('li', {}, h('span', {}, n.text), h('b', { class: way(n.pct) }, pct(n.pct)),
          h('time', {}, new Date(n.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })))) : [h('li', {}, 'Calme plat pour l’instant.')]));
      }
      if (fresh(top, best)) top.replaceChildren(...(best.length ? best.map((r) => h('li', {}, face(r), h('span', {}, r.name || 'Quelqu’un'), h('b', { class: way(r.total) }, signed(r.total)))) : [h('li', {}, 'Personne n’a encore investi.')]));
      if (fresh(stats, p.cost, p.units)) stats.replaceChildren(...[['Investi en cours', p.cost ? fmt(p.cost) : '—'], [`Frais`, `${rules.fee} %`], ['Au plus par membre', fmt(rules.maxHeld)]].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
      panel();
    }
    draw();
    room.plan();
    return { refresh: room.refresh, close() { room.close(); money.close(); } };
  };
})();
