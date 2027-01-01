'use strict';
// /roy aide : trois onglets convertis en bloc V2, boutons reconnus, sans ping.
const os = require('os');
const path = require('path');
const fs = require('fs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aide-'));
process.env.ECONOMY_FILE = path.join(tmp, 'economy.json');
const economy = require('../src/economy');
const aide = require('../src/aide');
const v2 = require('../src/v2');

let fail = 0;
const ok = (c, m) => { if (c) console.log(`PASS ${m}`); else { fail++; console.log(`FAIL ${m}`); } };
const OWNER = '1'.repeat(18);

for (const [tab] of aide.TABS) {
  const m = aide.message(tab, OWNER);
  const shown = v2.fromEmbed(m);
  const text = JSON.stringify(shown.components);
  ok(shown.flags & v2.FLAG && !/undefined|NaN/.test(text) && text.length < 4000 && !m.allowed_mentions.parse.length, `${tab} : bloc complet, sans ping`);
  ok(m.tabs[0].components.every((b) => aide.BUTTON_RE.exec(b.custom_id)?.[2] === OWNER), `${tab} : onglets reconnus`);
}
ok(economy.commandPayload().options.some((o) => o.name === 'aide'), 'commande /roy aide');

fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
