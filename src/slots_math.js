'use strict';
// Les trois machines à sous de /slots (demandées par le créateur le 28 déc. 2026) : leurs symboles, leurs gains et leurs bonus.
// Créations originales. Un tour entier, bonus compris, est tiré d'un coup : il ne reste ensuite qu'à le montrer.
// play(machine, rand) → { mult (fois la mise), steps: [{ grid, note, … }] }. Ni argent ni Discord ici : voir src/slots.js.
// Les gains sont réglés pour rendre environ 96 % des mises (SCALE, vérifié par tests/test-slots.js).
const crypto = require('crypto');

const rnd = () => crypto.randomInt(0x100000000) / 0x100000000;
const MAX_WIN = 500; // fois la mise : plafond d'un tour
const round = (n) => Math.round(n * 100) / 100;

// Tirage pondéré : table = [[valeur, poids], …].
function weighted(table, rand) {
  let n = rand() * table.reduce((t, [, w]) => t + w, 0);
  for (const [value, w] of table) { n -= w; if (n < 0) return value; }
  return table[table.length - 1][0];
}
// Grille en colonnes (rouleaux), chaque case tirée à part.
const spin = (reels, rows, table, rand) => Array.from({ length: reels }, () => Array.from({ length: rows }, () => weighted(table, rand)));
const count = (grid, sym) => grid.reduce((n, col) => n + col.filter((s) => s === sym).length, 0);

// 243 chemins : un symbole paie s'il est présent sur 3, 4 ou 5 rouleaux de suite depuis la gauche (le joker le remplace),
// autant de fois qu'il y a de chemins.
function ways(grid, pays, wild) {
  const wins = [];
  for (const [sym, table] of Object.entries(pays)) {
    let paths = 1; let n = 0; const cells = [];
    for (let r = 0; r < grid.length; r++) {
      const rows = grid[r].flatMap((s, y) => (s === sym || s === wild ? [y] : []));
      if (!rows.length) break;
      paths *= rows.length; n++;
      for (const y of rows) cells.push([r, y]);
    }
    if (n >= 3) wins.push({ sym, n, paths, mult: table[n - 3] * paths, cells });
  }
  return wins;
}
const total = (wins) => wins.reduce((t, w) => t + w.mult, 0);

// ---------- 1. Les Trois Cochons ----------
const BRIQUE = {
  reels: 5, rows: 3, wild: 'porte',
  symbols: [['marteau', 16], ['truelle', 16], ['metre', 15], ['pomme', 13], ['navet', 13], ['rose', 9], ['bleu', 8], ['vert', 7], ['porte', 3], ['casque', 14.5], ['scie', 0]],
  pays: { marteau: [0.2, 0.5, 1.5], truelle: [0.2, 0.5, 1.5], metre: [0.2, 0.6, 2], pomme: [0.3, 0.8, 2.5], navet: [0.3, 0.8, 2.5], rose: [0.5, 2, 6], bleu: [0.8, 2.5, 8], vert: [1, 3, 10] },
  SAW_CHANCE: 0.17, // chance d'une scie sur chacun des rouleaux 1, 3 et 5 ; les trois lancent la roue
  HATS: 6, FREE: 6, FREE_MAX: 14, HAT_IN_BONUS: 0.13,
  // Ce que cache une maison soufflée par le loup, par niveau (paille, bois, brique, villa).
  houses: [
    [[0.2, 50], [0.4, 30], [0.6, 15], [1, 5]],
    [[1, 50], [1.5, 30], [2.5, 15], [4, 5]],
    [[4, 50], [6, 30], [10, 15], [20, 5]],
    [[20, 40], [25, 30], [50, 20], [100, 8], [500, 2]],
  ],
  wheel: [['x5', 26], ['x10', 20], ['x20', 10], ['casques', 24], ['villas', 8], ['mini', 7], ['mineur', 3.5], ['majeur', 1.2], ['grand', 0.3]],
  prizes: { x5: 5, x10: 10, x20: 20, mini: 25, mineur: 50, majeur: 100, grand: 500 },
};

// Tours gratuits des casques : chaque casque pose une maison de paille sur sa case, ou la fait monter d'un niveau (bois, brique,
// villa) ; 3 casques ou plus sur un tour en ajoutent un. À la fin le loup souffle et chaque maison donne ce qu'elle cachait.
function hats(start, rand, steps) {
  const houses = start.map((col) => [...col]); // 0 : rien, 1 à 4 : paille à villa
  let left = BRIQUE.FREE; let played = 0;
  while (left > 0) {
    left--; played++;
    const landed = [];
    for (let r = 0; r < BRIQUE.reels; r++) {
      for (let y = 0; y < BRIQUE.rows; y++) {
        if (rand() >= BRIQUE.HAT_IN_BONUS) continue;
        houses[r][y] = Math.min(4, houses[r][y] + 1); landed.push([r, y]);
      }
    }
    if (landed.length >= 3 && played + left < BRIQUE.FREE_MAX) left++;
    steps.push({ type: 'hats', houses: houses.map((col) => [...col]), landed, left });
  }
  const prizes = houses.map((col) => col.map((level) => (level ? weighted(BRIQUE.houses[level - 1], rand) : 0)));
  const mult = prizes.flat().reduce((t, v) => t + v, 0);
  steps.push({ type: 'blow', houses, prizes, mult: round(mult) });
  return mult;
}

function playBrique(rand) {
  const grid = spin(5, 3, BRIQUE.symbols, rand);
  for (const r of [0, 2, 4]) if (rand() < BRIQUE.SAW_CHANCE) grid[r][Math.floor(rand() * 3)] = 'scie';
  const wins = ways(grid, BRIQUE.pays, BRIQUE.wild);
  const steps = [{ type: 'spin', grid, wins, mult: round(total(wins)) }];
  let mult = total(wins);
  const start = grid.map((col) => col.map((s) => (s === 'casque' ? 1 : 0)));
  if (count(grid, 'casque') >= BRIQUE.HATS) {
    steps.push({ type: 'trigger', bonus: 'casques', houses: start });
    mult += hats(start, rand, steps);
  }
  if ([0, 2, 4].every((r) => grid[r].includes('scie'))) {
    const prize = weighted(BRIQUE.wheel, rand);
    steps.push({ type: 'wheel', prize, mult: BRIQUE.prizes[prize] || 0 });
    if (BRIQUE.prizes[prize]) mult += BRIQUE.prizes[prize];
    else {
      // « villas » : les casques démarrent avec six maisons de brique ; « casques » : avec six maisons de paille.
      const cells = Array.from({ length: 15 }, (_, i) => [i % 5, Math.floor(i / 5)]);
      const houses = Array.from({ length: 5 }, () => [0, 0, 0]);
      for (let i = 0; i < 6; i++) { const [[r, y]] = cells.splice(Math.floor(rand() * cells.length), 1); houses[r][y] = prize === 'villas' ? 3 : 1; }
      steps.push({ type: 'trigger', bonus: 'casques', houses });
      mult += hats(houses, rand, steps);
    }
  }
  return { mult, steps };
}

// ---------- 2. La Tournée de Minuit ----------
const MINUIT = {
  reels: 5, rows: 3, wild: 'etoile',
  symbols: [['sucre', 17], ['boule', 16], ['chaussette', 15], ['cloche', 13], ['biscuit', 12], ['renne', 9], ['lutin', 8], ['noel', 6], ['etoile', 3], ['cadeau', 4]],
  pays: { sucre: [0.1, 0.3, 1], boule: [0.1, 0.3, 1], chaussette: [0.15, 0.4, 1.2], cloche: [0.2, 0.5, 1.5], biscuit: [0.2, 0.5, 1.5], renne: [0.4, 1.2, 4], lutin: [0.5, 1.5, 5], noel: [0.8, 2.5, 10] },
  GIFTS: 3, SPINS: 3, PER_STAGE: 3, STAGES: [1, 2, 3, 5, 10],
  // La hotte : un tirage par tour.
  sack: [['rien', 58], ['cadeau', 34], ['double', 2.5], ['etage', 2]],
  gifts: [[0.5, 34], [1, 30], [2, 20], [5, 11], [10, 4], [25, 1]],
};

// La hotte : 3 tours, un cadeau les remet à 3 et s'ajoute au butin ; tous les 3 cadeaux, un palier de plus, qui multiplie tout.
function sack(extra, rand, steps) {
  let left = MINUIT.SPINS; let loot = 0; let gifts = extra; let bonus = 0;
  const stage = () => Math.min(MINUIT.STAGES.length, 1 + Math.floor(gifts / MINUIT.PER_STAGE) + bonus);
  for (let i = 0; left > 0 && i < 40; i++) {
    left--;
    const got = weighted(MINUIT.sack, rand);
    let value = 0;
    if (got === 'cadeau') { value = weighted(MINUIT.gifts, rand); loot += value; gifts++; left = MINUIT.SPINS; }
    else if (got === 'double') { loot *= 2; left = MINUIT.SPINS; }
    else if (got === 'etage') { bonus++; left = MINUIT.SPINS; }
    steps.push({ type: 'sack', got, value, loot: round(loot), stage: stage(), factor: MINUIT.STAGES[stage() - 1], gifts, left });
  }
  const mult = loot * MINUIT.STAGES[stage() - 1];
  steps.push({ type: 'delivery', loot: round(loot), stage: stage(), factor: MINUIT.STAGES[stage() - 1], mult: round(mult) });
  return mult;
}

function playMinuit(rand) {
  const grid = spin(5, 3, MINUIT.symbols, rand);
  const wins = ways(grid, MINUIT.pays, MINUIT.wild);
  const steps = [{ type: 'spin', grid, wins, mult: round(total(wins)) }];
  let mult = total(wins);
  const gifts = count(grid, 'cadeau');
  if (gifts >= MINUIT.GIFTS) {
    steps.push({ type: 'trigger', bonus: 'hotte', gifts });
    mult += sack(gifts - MINUIT.GIFTS, rand, steps);
  }
  return { mult, steps };
}

// ---------- 3. Le Trésor du Royaume ----------
const TRESOR = {
  reels: 6, rows: 5,
  symbols: [['rubis', 18], ['saphir', 17], ['emeraude', 16], ['amethyste', 15], ['bourse', 12], ['calice', 10], ['sceptre', 8], ['couronne', 6]],
  SEAL: 2.4, ORB: 1.2, // poids du sceau (tours gratuits) et de l'orbe (multiplicateur) face aux autres
  // Gains dès 8, 10 et 12 symboles identiques, n'importe où.
  pays: { rubis: [0.15, 0.4, 1.2], saphir: [0.2, 0.5, 1.5], emeraude: [0.25, 0.6, 2], amethyste: [0.3, 0.8, 2.5], bourse: [0.5, 1.2, 4], calice: [0.6, 1.5, 5], sceptre: [1, 2.5, 8], couronne: [1.5, 5, 15] },
  NEED: 8, SEALS: 4, FREE: 10, RETRIGGER: 3, FREE_MORE: 5, FREE_MAX: 30,
  orbs: [[2, 40], [3, 25], [5, 18], [10, 10], [25, 5], [50, 1.6], [100, 0.4]],
};

// Un tour : tant que des symboles gagnent, ils disparaissent et d'autres tombent. Les orbes restent ; à la fin, leur somme
// multiplie le gain du tour (pendant les tours gratuits, elles s'additionnent d'un tour à l'autre).
function tumble(rand, free, bank, steps) {
  const table = [...TRESOR.symbols, ['sceau', TRESOR.SEAL], ['orbe', free ? TRESOR.ORB * 1.6 : TRESOR.ORB]];
  const draw = () => { const s = weighted(table, rand); return s === 'orbe' ? `x${weighted(TRESOR.orbs, rand)}` : s; };
  let grid = Array.from({ length: 6 }, () => Array.from({ length: 5 }, draw));
  let won = 0;
  for (let i = 0; i < 30; i++) {
    const wins = [];
    for (const [sym, table2] of Object.entries(TRESOR.pays)) {
      const n = count(grid, sym);
      if (n >= TRESOR.NEED) wins.push({ sym, n, mult: table2[n >= 12 ? 2 : n >= 10 ? 1 : 0] });
    }
    steps.push({ type: 'tumble', grid: grid.map((c) => [...c]), wins, mult: round(total(wins)), free: Boolean(free) });
    if (!wins.length) break;
    won += total(wins);
    const gone = new Set(wins.map((w) => w.sym));
    grid = grid.map((col) => { const kept = col.filter((s) => !gone.has(s)); return [...Array.from({ length: col.length - kept.length }, draw), ...kept]; });
  }
  const orbs = grid.flat().filter((s) => s[0] === 'x').reduce((t, s) => t + Number(s.slice(1)), 0);
  const seals = count(grid, 'sceau');
  let factor = 1;
  if (won > 0 && orbs > 0) { if (free) { bank.value += orbs; factor = bank.value; } else factor = orbs; }
  const mult = won * factor;
  if (won > 0) steps.push({ type: 'total', won: round(won), factor, mult: round(mult), free: Boolean(free) });
  return { mult, seals };
}

function playTresor(rand) {
  const steps = [];
  const first = tumble(rand, false, null, steps);
  let { mult } = first;
  if (first.seals >= TRESOR.SEALS) {
    steps.push({ type: 'trigger', bonus: 'sceaux', seals: first.seals });
    const bank = { value: 0 };
    let left = TRESOR.FREE; let played = 0;
    while (left > 0 && mult < MAX_WIN * 3) {
      left--; played++;
      const res = tumble(rand, true, bank, steps);
      mult += res.mult;
      if (res.seals >= TRESOR.RETRIGGER) left += Math.max(0, Math.min(TRESOR.FREE_MORE, TRESOR.FREE_MAX - played - left));
      steps.push({ type: 'free', left, played, bank: bank.value, won: round(mult) });
    }
  }
  return { mult, steps };
}

// ---------- les machines ----------
// SCALE : tous les gains d'une machine sont multipliés par ce facteur, pour le taux de retour voulu.
const MACHINES = {
  cochons: { label: 'Les Trois Cochons', emoji: '🏠', play: playBrique, SCALE: 0.981, rules: BRIQUE },
  minuit: { label: 'La Tournée de Minuit', emoji: '🎁', play: playMinuit, SCALE: 0.808, rules: MINUIT },
  tresor: { label: 'Le Trésor du Royaume', emoji: '👑', play: playTresor, SCALE: 1.137, rules: TRESOR },
};

function play(machine, rand = rnd) {
  const m = MACHINES[machine];
  const res = m.play(rand);
  const raw = res.mult * m.SCALE;
  return { mult: round(Math.min(MAX_WIN, raw)), capped: raw > MAX_WIN, scale: m.SCALE, steps: res.steps };
}

module.exports = { MACHINES, MAX_WIN, play, ways };
