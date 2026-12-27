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
    // Baromètre des traders : créé une fois, seules ses valeurs changent, pour que la jauge glisse.
    const camp = (side, label) => {
      const [part, who] = [h('b', {}), h('small', {})];
      return { part, who, face: h('img', { src: `/static/bourse/${side}.svg`, alt: '', width: '48', height: '48' }), head: h('p', { class: `bo-camp ${side}` }, h('span', {}, label), part, who) };
    };
    const [bulls, bears] = [camp('long', 'Long'), camp('short', 'Short')];
    const fill = [h('i', { class: 'long' }), h('i', { class: 'short' })];
    const verdict = h('p', { class: 'bo-verdict' });
    const meter = h('div', { class: 'bo-meter', role: 'img' }, ...fill);
    const gauge = h('section', { class: 'bo-baro', 'aria-label': 'Baromètre des traders' },
      bulls.face, bulls.head, verdict, bears.head, bears.face, meter);
    const mine = h('dl', { class: 'bo-mine' });
    const life = h('dl', { class: 'bo-mine bo-life' }); // avec « Tout »
    const news = h('ul', { class: 'bo-news' });
    // Historique des nouvelles : la page 1 suit le direct, les autres sont demandées au serveur.
    let page = 1; let older = null;
    const turn = (to) => { window.sfx.play('tap'); page = to; if (to > 1) room.act({ action: 'nouvelles', page: to }); else draw(); };
    const step = (label, name, to) => h('button', { type: 'button', 'aria-label': name, on: () => turn(to()) }, label);
    const where = h('span', {});
    const pager = h('nav', { class: 'bo-pager', 'aria-label': 'Pages des nouvelles' },
      step('«', 'Les plus récentes', () => 1), step('‹', 'Page plus récente', () => page - 1), where,
      step('›', 'Page plus ancienne', () => page + 1), step('»', 'Les plus anciennes', () => room.state.news.pages));
    const top = h('ol', { class: 'bo-top' });
    stage.replaceChildren(h('div', { class: 'bo-head' }, h('div', { class: 'bo-hero' }, h('img', { src: '/static/mascotte-bourse.webp', alt: '', width: 392, height: 315 }), h('div', {}, now, change)), tabs), chart, gauge, life, mine,
      h('div', { class: 'bo-lists' }, h('section', {}, h('h3', {}, 'Nouvelles'), news, pager), h('section', {}, h('h3', {}, 'Meilleurs traders'), top)));

    const room = follow(el, 'bourse', { draw, panel, pace: () => 4000 });
    const { act } = room;
    const money = purse(room.state.me, act);
    const amount = betBox(form, 'bourse', () => ({ min: rules.minTrade, max: rules.maxTrade, balance: room.state.me.balance }), () => { write(say, ''); panel(); });
    const field = (name) => form.elements.namedItem(name).value;

    const button = (label, on) => h('button', { type: 'button', class: 'cs-move', on }, label);
    // Fermer la part qu'on veut : une glissière (ou un raccourci), puis le bouton du côté à fermer.
    const slide = h('input', { type: 'range', min: '1', max: '100', value: '100', 'aria-label': 'Part à fermer, en %' });
    slide.addEventListener('input', () => panel());
    const shown100 = h('b', {});
    const pick = h('div', { class: 'bo-close' }, h('p', {}, h('span', {}, 'Part à fermer'), shown100), slide,
      h('div', { class: 'cs-chips' }, ...[25, 50, 75, 100].map((n) => h('button', { type: 'button', class: 'cs-chip', on: () => { slide.value = String(n); window.sfx.play('tap'); panel(); } }, `${n} %`))));
    const close = (sens) => button('', () => { const part = Number(slide.value) / 100; window.sfx.play(part === 1 ? 'cash' : 'coins'); act({ action: 'vendre', sens, part }); });
    const closeLong = close('long');
    const closeShort = close('short');
    const orders = button('Appliquer les ordres', () => { window.sfx.play('tap'); act({ action: 'ordres', sens: field('sens'), take: field('take'), stop: field('stop') }); });
    for (const b of [closeLong, closeShort, orders]) b.classList.add('wide');
    moves.replaceChildren(pick, closeLong, closeShort, orders);
    go.addEventListener('click', (e) => { e.preventDefault(); window.sfx.play('chip'); act({ action: 'acheter', sens: field('sens'), mise: field('mise'), take: field('take'), stop: field('stop') }); });
    form.addEventListener('change', () => panel());
    form.addEventListener('submit', (e) => e.preventDefault());

    function panel() {
      const { me, position } = room.state;
      const n = amount();
      go.disabled = room.busy || n === null || Boolean(me.closed) || me.jail > Date.now();
      const short = field('sens') === 'short';
      go.textContent = n === null && !me.closed ? broke(me) : me.closed ? 'Mises fermées' : `${short ? 'Short' : 'Long'} pour ${fmt(n)}`;
      moves.hidden = !position.units && !position.short.units;
      const part = Number(slide.value);
      shown100.textContent = `${part} %`;
      for (const [b, l, name] of [[closeLong, position, 'long'], [closeShort, position.short, 'short']]) {
        b.hidden = !l.units;
        b.textContent = `Fermer ${part === 100 ? 'tout' : `${part} %`} du ${name} · ${fmt(Math.floor((l.cash * part) / 100))} ROY`;
      }
      orders.hidden = !(short ? position.short : position).units;
      orders.textContent = `Appliquer les ordres au ${short ? 'short' : 'long'}`;
      for (const b of moves.querySelectorAll('button, input')) b.disabled = room.busy;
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

    // evens : les cours où tes positions ne gagnent ni ne perdent, frais de fermeture compris, avec leur nom.
    function curve(points, evens) {
      const values = points.map((p) => p.balance);
      const low = values.reduce((a, v) => Math.min(a, v)); const high = values.reduce((a, v) => Math.max(a, v));
      const floor = Math.min(low, ...evens.map((e) => e[1])); const ceil = Math.max(high, ...evens.map((e) => e[1]));
      const y = (v) => (ceil === floor ? 100 : 8 + ((ceil - v) * 184) / (ceil - floor));
      const start = points[0].t; const long = points[points.length - 1].t - start || 1;
      const line = points.map((p) => `${(((p.t - start) * 600) / long).toFixed(1)},${y(p.balance).toFixed(1)}`).join(' ');
      const when = (t) => new Date(t).toLocaleString('fr-FR', long < 2 * 86_400_000 ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' });
      shown = { points, start, long, y, when };
      chart.className = `bo-chart ${values[values.length - 1] < values[0] ? 'down' : 'up'}`;
      const mark = evens.map(([, v]) => `<line x1="0" x2="600" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`).join('');
      chart.innerHTML = `<div class="bo-plot"><svg viewBox="0 0 600 200" preserveAspectRatio="none" role="img" aria-label="Cours de ${price(low)} à ${price(high)} ROY"><polygon points="0,200 ${line} 600,200"/><polyline points="${line}"/>${mark}</svg>
        ${evens.map(([name, v, side]) => `<span class="bo-even ${side}" style="top:${y(v) / 2}%">${name} ${price(v)}</span>`).join('')}<i class="bo-cursor" hidden><b></b></i></div>
        <p><span>${when(start)}</span><span>bas ${price(low)} · haut ${price(high)}</span><span>${when(start + long)}</span></p>`;
      cursor();
    }
    function barometer(b) {
      const empty = b.part === null;
      gauge.classList.toggle('empty', empty);
      gauge.dataset.lead = empty || b.part === 50 ? '' : b.part > 50 ? 'long' : 'short';
      for (const [c, value, count, part] of [[bulls, b.long, b.longs, b.part], [bears, b.short, b.shorts, 100 - b.part]]) {
        c.part.textContent = empty ? '—' : `${part} %`;
        c.who.textContent = count ? `${fmt(count)} trader${count > 1 ? 's' : ''} · ${fmt(value)} ROY` : 'personne';
      }
      fill[0].style.flexGrow = empty ? '1' : String(b.part);
      fill[1].style.flexGrow = empty ? '1' : String(100 - b.part);
      fill[0].hidden = b.part === 0; fill[1].hidden = b.part === 100;
      verdict.textContent = empty ? 'Personne en position' : b.part === 50 ? 'Le Royaume est partagé' : `Le Royaume parie sur la ${b.part > 50 ? 'hausse' : 'baisse'}`;
      meter.setAttribute('aria-label', empty ? 'Aucune position' : `Long ${b.part} %, short ${100 - b.part} %`);
    }
    function draw() {
      const { market: m, position: p, top: best, me, life: l, mood } = room.state;
      if (fresh(gauge, mood)) barometer(mood);
      money.draw(me);
      now.replaceChildren(h('small', {}, '1 CûmCoin = '), `${price(m.price)} ROY`);
      change.replaceChildren(h('span', { class: way(flat(m.hour)) }, `1 h ${pct(m.hour)}`), h('span', { class: way(flat(m.day)) }, `24 h ${pct(m.day)}`), h('span', {}, `Marché ${m.mood}`));
      for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.span === span));
      const short = p.short;
      const evens = [
        ...(p.units ? [[short.units ? 'seuil long' : 'ton seuil', p.even, 'long']] : []),
        ...(short.units && short.even > 0 ? [['seuil short', short.even, 'short']] : []),
      ];
      if (fresh(chart, span, m.series[span], evens)) curve(m.series[span], evens);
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
        const coins = (u) => u.toLocaleString('fr-FR', { maximumFractionDigits: 4 });
        // Une case par sens : sa valeur et son gain en cours, puis le détail.
        const side = (name, l, details) => [name, [`${fmt(l.value)} ROY `, h('span', { class: way(l.latent) }, `${signed(l.latent)}${l.cost ? ` (${pct(l.latent / l.cost)})` : ''}`),
          ...[...details, [l.take && `gain auto à ${price(l.take)}`, l.stop && `stop à ${price(l.stop)}`].filter(Boolean).join(' · ')].filter(Boolean).map((t) => h('small', {}, t))], 'bo-side'];
        mine.replaceChildren(...[
          ...(p.units ? [side('Long', p, [`${coins(p.units)} CûmCoin`])] : []),
          ...(short.units ? [side('Short', short, [`${coins(short.units)} CûmCoin à découvert depuis ${price(short.entry)}`, `fermé d’office à ${price(short.liquidation)}`])] : []),
          ...(p.units || short.units ? [] : [['Tu détiens', 'Rien pour l’instant']]),
          ['Déjà encaissé', signed(p.realized), way(p.realized)],
        ].map(([k, v, c]) => h('div', { class: c === 'bo-side' ? c : null }, h('dt', {}, k), h('dd', { class: c === 'bo-side' ? null : c }, ...[v].flat()))));
      }
      if (room.state.older) older = room.state.older;
      const total = room.state.news.pages;
      page = Math.min(page, total);
      const view = page === 1 ? room.state.news : older?.page === page ? older : null;
      if (view && fresh(news, view.rows, page)) {
        const today = new Date().toDateString();
        const when = (t) => new Date(t).toLocaleString('fr-FR', new Date(t).toDateString() === today ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        news.replaceChildren(...(view.rows.length ? view.rows.map((n) => h('li', {}, h('span', {}, n.text), h('b', { class: way(n.pct) }, pct(n.pct)),
          h('time', {}, when(n.at)))) : [h('li', {}, 'Calme plat pour l’instant.')]));
      }
      where.textContent = `${page} / ${total}`;
      pager.hidden = total < 2;
      const [first, previous, , next, last] = pager.children;
      first.disabled = previous.disabled = room.busy || page <= 1;
      next.disabled = last.disabled = room.busy || page >= total;
      if (fresh(top, best)) top.replaceChildren(...(best.length ? best.map((r) => h('li', {}, face(r), h('span', {}, r.name || 'Quelqu’un'), h('b', { class: way(r.total) }, signed(r.total)))) : [h('li', {}, 'Personne n’a encore investi.')]));
      if (fresh(stats, p.cost, short.cost)) stats.replaceChildren(...[['Investi en cours', p.cost + short.cost ? fmt(p.cost + short.cost) : '—'], [`Frais`, `${rules.fee} %`], ['Au plus par membre', fmt(rules.maxHeld)]].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
      panel();
    }
    draw();
    room.plan();
    return { refresh: room.refresh, close() { room.close(); money.close(); } };
  };
})();
