'use strict';
// Courbe du solde d'un membre, en image (bouton sous /roy solde, demandé par le créateur le 26 déc. 2026). days : [{ day, balance }],
// du plus ancien au plus récent, donnés par l'API des ROY.
const { fontFiles } = require('./stats_render');

const W = 800; const H = 360; const L = 92; const R = 30; const T = 24; const B = 46;
const fr = (n) => Math.round(n).toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0');
const dayLabel = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function svg(days) {
  const points = days.length > 1 ? days : [days[0], days[0]];
  const values = points.map((p) => p.balance);
  const low = Math.min(...values); const high = Math.max(...values);
  const pad = Math.max(10, (high - low) * 0.1);
  const min = Math.max(0, low - pad); const max = high + pad;
  const x = (i) => L + (i * (W - L - R)) / (points.length - 1);
  const y = (v) => T + ((max - v) * (H - T - B)) / (max - min);
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.balance).toFixed(1)}`).join(' ');
  const text = (tx, ty, s, anchor = 'start') => `<text x="${tx}" y="${ty}" text-anchor="${anchor}" font-family="Noto Sans" font-size="16" fill="#a7a3b3">${s}</text>`;
  const grid = [0, 1, 2, 3].map((k) => {
    const v = min + ((max - min) * k) / 3;
    return `<line x1="${L}" y1="${y(v)}" x2="${W - R}" y2="${y(v)}" stroke="#34313f"/>${text(L - 12, y(v) + 5, fr(v), 'end')}`;
  }).join('');
  const last = points.length - 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<rect width="${W}" height="${H}" rx="14" fill="#1b1923"/>${grid}
<polygon points="${L},${H - B} ${line} ${W - R},${H - B}" fill="#d9467a" fill-opacity="0.18"/>
<polyline points="${line}" fill="none" stroke="#d9467a" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>
<circle cx="${x(last)}" cy="${y(points[last].balance)}" r="7" fill="#f5b400"/>
${text(L, H - 16, dayLabel(points[0].day))}${text((L + W - R) / 2, H - 16, dayLabel(points[Math.floor(last / 2)].day), 'middle')}${text(W - R, H - 16, dayLabel(points[last].day), 'end')}</svg>`;
}
function png(days) {
  const { Resvg } = require('@resvg/resvg-js');
  return Buffer.from(new Resvg(svg(days), { font: { fontFiles: fontFiles(), loadSystemFonts: false, defaultFontFamily: 'Noto Sans' } }).render().asPng());
}

module.exports = { svg, png };
