'use strict';
// Garde-fou contre les fichiers abîmés par un script shell : caractères de contrôle (un `\b` devenu retour arrière,
// un `\n` ou `\t` littéral dans une regex…) et BOM. Ne détecte pas un backslash simplement disparu : les tests
// de regex s'en chargent.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', '.git', 'data']);
function walk(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : walk(rel);
    return /\.(js|sh|md|json|yml|css)$/.test(e.name) ? [rel] : [];
  });
}
const files = walk('');
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const bad = [];
for (const file of files) {
  let text;
  try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
  if (text.startsWith('﻿')) bad.push(`${file}: BOM`);
  text.split('\n').forEach((line, i) => {
    if (CONTROL.test(line)) bad.push(`${file}:${i + 1}: caractère de contrôle (backslash perdu ?)`);
  });
}
if (bad.length) {
  console.error(bad.join('\n'));
  process.exit(1);
}
console.log(`check-source ok (${files.length} fichiers)`);
