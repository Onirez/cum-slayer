'use strict';
// Résumé des erreurs : la veille seulement, regroupée, sans identifiants, une fois, rien sans erreur.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erreurs-'));
process.env.DATA_DIR = tmp;
const report = require('../src/error_report');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const NOW = Date.parse('2027-01-02T09:30:00+01:00');
const at = (hhmm, text, day = '01') => `2027-01-${day}T${hhmm}:00.000+01:00 ${text}`;

fs.writeFileSync(path.join(tmp, 'current.log'), [
  at('10:00', 'roy api failed POST /bank/payments reason=timeout ms=4001'),
  at('11:00', 'roy api failed POST /bank/payments reason=timeout ms=4002'),
  at('12:00', 'voice-greet warn: audio join attempt 1/3 failed guild=1095123126746099834'),
  at('12:30', 'casse click refused user=123456789012345678 reason=not_host'),
  at('12:40', 'voice-greet prefetch complete failed=0'),
  at('12:50', 'slash /crash registered guild=1 (updated)'),
  at('12:55', 'casse done outcome=fail id=a1b2c3d4'),
  at('13:00', 'slots done id=a1b2c3d4 failed=0'),
  at('08:00', 'bank report warn: envoi', '02'),
].join('\n'));

ok(report.take(Date.parse('2027-01-02T08:59:00+01:00'), tmp) === null, 'pas avant 9 h');
const text = report.take(NOW, tmp);
ok(text && /Erreurs du 01\/01\/2027\*\* : 3/.test(text) && /2 × roy api failed/.test(text), 'la veille, regroupée');
ok(!/1095123126746099834|refused|envoi/.test(text), 'ni identifiant, ni refus normal, ni jour en cours');
ok(report.take(NOW + 60_000, tmp) === null, 'une fois');
fs.rmSync(report.file(), { force: true });
fs.writeFileSync(path.join(tmp, 'current.log'), at('10:00', 'ready logged in'));
ok(report.take(NOW, tmp) === null, 'rien les jours sans erreur');

fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
