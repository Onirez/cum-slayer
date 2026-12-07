'use strict';

// Temps de Paris et tirages à graine, utilisés par la présence quotidienne et le roast du jour.

const PRESENCE_TZ = 'Europe/Paris';

function parisParts(date) {
  const dtf = new Intl.DateTimeFormat('en-GB', {
    timeZone: PRESENCE_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const p of dtf.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  return parts;
}

function parisDateKey(date = new Date()) {
  const p = parisParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

function zonedTimeToUtc(year, month, day, hour = 0, minute = 0, second = 0) {
  let utc = Date.UTC(year, month - 1, day, hour, minute, second);
  for (let i = 0; i < 4; i++) {
    const p = parisParts(new Date(utc));
    const asUtc = Date.UTC(
      Number(p.year),
      Number(p.month) - 1,
      Number(p.day),
      Number(p.hour),
      Number(p.minute),
      Number(p.second),
    );
    const target = Date.UTC(year, month - 1, day, hour, minute, second);
    const diff = target - asUtc;
    if (diff === 0) break;
    utc += diff;
  }
  return utc;
}

function parisDayNumber(date = new Date()) {
  const key = parisDateKey(date);
  const [y, m, d] = key.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d, 12, 0, 0) / 86_400_000);
}

function msUntilNextParisMidnight(now = Date.now()) {
  const key = parisDateKey(new Date(now));
  const [y, m, d] = key.split('-').map(Number);
  const todayMidnight = zonedTimeToUtc(y, m, d, 0, 0, 0);
  const nextKey = parisDateKey(new Date(todayMidnight + 36 * 60 * 60 * 1000));
  const [ny, nm, nd] = nextKey.split('-').map(Number);
  let next = zonedTimeToUtc(ny, nm, nd, 0, 0, 0);
  if (next <= now) {
    const laterKey = parisDateKey(new Date(next + 36 * 60 * 60 * 1000));
    const [ly, lm, ld] = laterKey.split('-').map(Number);
    next = zonedTimeToUtc(ly, lm, ld, 0, 0, 0);
  }
  return Math.max(1_000, next - now);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(items, seed) {
  const arr = items.slice();
  const rand = mulberry32(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickOnlineStatus(dayNum) {
  // 8/10 online, 1/10 dnd, 1/10 idle — mostly online, sometimes dnd
  const bucket = ((dayNum * 1103515245 + 12345) >>> 0) % 10;
  if (bucket === 7) return 'dnd';
  if (bucket === 3) return 'idle';
  return 'online';
}

module.exports = { PRESENCE_TZ, parisParts, parisDateKey, zonedTimeToUtc, parisDayNumber, msUntilNextParisMidnight, mulberry32, seededShuffle, pickOnlineStatus };
