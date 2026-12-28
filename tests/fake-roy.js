'use strict';
// Faux serveur de l'API des ROY (https://roy.leroyaume.fun/), en mémoire : mêmes routes, mêmes réponses. Pour les tests seulement.
//
// api.change(id, solde) : un autre site du Royaume change un solde. api.streams : les flux des soldes ouverts. api.members : ceux qui
// n'ont pas encore de compte mais peuvent en ouvrir un. api.asked : chaque demande reçue.
// api.fail : pannes des prochains mouvements, une par demande : 'drop' (coupé avant d'être appliqué), 'lost' (appliqué, réponse perdue),
// 'slow' (appliqué, réponse trop tardive), 'late' (réponse tardive mais à temps : 600 ms) ou un code HTTP (rien n'est appliqué). api.down : plus rien ne répond.
const http = require('http');

const KEY = 'roy_cle-de-test';

async function start({ bank = 1_000_000, players = {} } = {}) {
  const api = { key: KEY, bank, players: new Map(Object.entries(players)), members: new Set(), moves: [], fail: [], down: false, calls: 0, asked: [], streams: new Set(), gifts: [] };
  const tell = (e) => { for (const res of api.streams) res.write(`data: ${JSON.stringify(e)}\n\n`); };
  const told = (id) => tell(id === 'bank' ? { type: 'bank.changed', balance: api.bank } : { type: 'balance.changed', discordID: id, balance: api.players.get(id) });
  const day = (ago) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  api.change = (id, n) => { api.players.set(id, n); told(id); };
  const done = new Set(); // transactionID déjà appliqués
  api.total = () => api.bank + [...api.players.values()].reduce((t, n) => t + n, 0);

  // Renvoie [code, corps].
  function move(path, b) {
    const amount = Number.isInteger(b.amount) && b.amount >= 1 ? b.amount : null;
    const isGift = path === 'gifts';
    const transactionID = isGift ? b.giftID : b.transactionID;
    const pair = isGift || path === 'transfers';
    if (!amount || !/^[0-9a-f-]{36}$/.test(transactionID) || (!isGift && (typeof b.reason !== 'string' || !b.reason.length || b.reason.length > 200))) return [400, { message: 'Requête invalide.' }];
    if (done.has(transactionID)) return [200, { status: 'duplicate', transactionID }];
    const who = pair ? [b.fromDiscordID, b.toDiscordID] : [b.discordID];
    if (who.some((id) => !api.players.has(id))) return [404, { message: 'Joueur inconnu.' }];
    const [from, to] = pair ? who : path === 'bank/payouts' ? ['bank', b.discordID] : [b.discordID, 'bank'];
    const have = from === 'bank' ? api.bank : api.players.get(from);
    if (have < amount) return [422, from === 'bank' ? { status: 'bank_insufficient_funds', transactionID, bankBalance: have } : { status: 'insufficient_funds', transactionID, balance: have }];
    for (const [k, n] of [[from, -amount], [to, amount]]) if (k === 'bank') api.bank += n; else api.players.set(k, api.players.get(k) + n);
    done.add(transactionID);
    api.moves.push({ path, from, to, amount, reason: b.reason });
    if (isGift) api.gifts.unshift({ giftID: transactionID, amount, createdAt: new Date().toISOString(), from: { discordID: from }, to: { discordID: to } });
    told(from); told(to);
    return [200, pair ? { status: 'applied', transactionID, fromBalance: api.players.get(from), toBalance: api.players.get(to) }
      : { status: 'applied', transactionID, balance: api.players.get(b.discordID), bankBalance: api.bank }];
  }

  const srv = http.createServer((req, res) => {
    api.calls += 1;
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      if (api.down) { req.socket.destroy(); return; }
      const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.headers.authorization !== `Bearer ${KEY}`) { send(401, { message: 'Clé absente ou désactivée.' }); return; }
      const path = req.url.slice(1);
      api.asked.push(`${req.method} ${path.replace(/\d{5,}/, ':id')}`);
      if (path === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"type":"resync"}\n\n');
        api.streams.add(res);
        res.on('close', () => api.streams.delete(res));
        return;
      }
      if (path === 'players' && req.method === 'POST') {
        const id = JSON.parse(text).discordID;
        if (!api.players.has(id) && api.members.has(id)) api.players.set(id, 0);
        if (api.players.has(id)) send(200, { discordID: id, balance: api.players.get(id) }); else send(404, { message: 'Pas un membre.' });
        return;
      }
      if (req.method === 'GET') {
        const one = /^players\/(\w+)$/.exec(path);
        const face = ([discordID, balance]) => ({ discordID, username: 'u', displayName: 'U', avatarURL: null, balance });
        const past = /^players\/(\w+)\/balance-history\?days=(\d+)$/.exec(path);
        if (path === 'gifts?limit=100') send(200, api.gifts);
        else if (past && api.players.has(past[1])) send(200, [{ day: day(1), balance: 10 }, { day: day(0), balance: api.players.get(past[1]) }]);
        else if (path === 'bank') send(200, { balance: api.bank });
        else if (path === 'stats') send(200, { bankBalance: api.bank, reservedBalance: 0, bankTotal: api.bank, playersBalance: 700, transactionCount: 12, exchangedToday: 340 });
        else if (path === 'players') send(200, [...api.players].map(face));
        else if (one && api.players.has(one[1])) send(200, face([one[1], api.players.get(one[1])]));
        else send(404, { message: 'Joueur inconnu.' });
        return;
      }
      const fail = api.fail.shift();
      if (fail === 'drop') { req.socket.destroy(); return; }
      if (typeof fail === 'number') { send(fail, { message: 'panne' }); return; }
      const [code, body] = move(path, JSON.parse(text));
      if (fail === 'lost') req.socket.destroy();
      else if (fail === 'slow') setTimeout(() => send(code, body), 1300);
      else if (fail === 'late') setTimeout(() => send(code, body), 600);
      else send(code, body);
    });
  });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  api.url = `http://127.0.0.1:${srv.address().port}`;
  api.close = () => { srv.closeAllConnections(); srv.close(); };
  return api;
}

module.exports = { start };
