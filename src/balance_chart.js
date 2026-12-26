'use strict';
// Courbe du solde d'un membre, en image (bouton sous /roy solde, demandé par le créateur le 26 déc. 2026). points : [{ t, balance, step }]
// dans l'ordre (src/economy.js history) ; step : le solde est resté le même jusqu'à ce point, tracé en escalier.
const { fontFiles } = require('./stats_render');

const W = 800; const H = 360; const L = 92; const R = 30; const T = 24; const B = 46;
const fr = (n) => Math.round(n).toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0');

function svg(list) {
  const points = list.length > 1 ? list : [list[0], list[0]];
  const values = points.map((p) => p.balance);
  const low = values.reduce((a, v) => Math.min(a, v)); const high = values.reduce((a, v) => Math.max(a, v));
  const pad = Math.max(10, (high - low) * 0.1);
  const min = Math.max(0, low - pad); const max = high + pad;
  const start = points[0].t; const span = points[points.length - 1].t - start || 1;
  const x = (t) => L + ((t - start) * (W - L - R)) / span;
  const y = (v) => T + ((max - v) * (H - T - B)) / (max - min);
  const xy = (px, v) => `${px.toFixed(1)},${y(v).toFixed(1)}`;
  const line = points.flatMap((p, i) => (p.step && i ? [xy(x(p.t), points[i - 1].balance), xy(x(p.t), p.balance)] : [xy(x(p.t), p.balance)])).join(' ');
  // Sur moins de deux jours, l'heure ; sinon la date.
  const label = (t) => new Date(t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', ...(span < 2 * 86_400_000 ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' }) });
  const text = (tx, ty, s, anchor = 'start') => `<text x="${tx}" y="${ty}" text-anchor="${anchor}" font-family="Noto Sans" font-size="16" fill="#a7a3b3">${s}</text>`;
  const grid = [0, 1, 2, 3].map((k) => {
    const v = min + ((max - min) * k) / 3;
    return `<line x1="${L}" y1="${y(v)}" x2="${W - R}" y2="${y(v)}" stroke="#34313f"/>${text(L - 12, y(v) + 5, fr(v), 'end')}`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<rect width="${W}" height="${H}" rx="14" fill="#1b1923"/>${grid}
<polygon points="${L},${H - B} ${line} ${W - R},${H - B}" fill="#d9467a" fill-opacity="0.18"/>
<polyline points="${line}" fill="none" stroke="#d9467a" stroke-width="${points.length > 200 ? 2 : 4}" stroke-linejoin="round" stroke-linecap="round"/>
<circle cx="${W - R}" cy="${y(values[values.length - 1])}" r="7" fill="#f5b400"/>
${text(L, H - 16, label(start))}${text((L + W - R) / 2, H - 16, label(start + span / 2), 'middle')}${text(W - R, H - 16, label(start + span), 'end')}</svg>`;
}
function png(points) {
  const { Resvg } = require('@resvg/resvg-js');
  return Buffer.from(new Resvg(svg(points), { font: { fontFiles: fontFiles(), loadSystemFonts: false, defaultFontFamily: 'Noto Sans' } }).render().asPng());
}

module.exports = { svg, png };
