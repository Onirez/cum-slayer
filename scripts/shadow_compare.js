#!/usr/bin/env node
'use strict';

/**
 * Join shadow-openrouter.jsonl with the bot's real Discord reply/reaction
 * (read-only Discord REST GETs, no gateway, never posts) and print a
 * side-by-side comparison.
 *   node shadow_compare.js <file.jsonl> [--last N] [--json]
 */

const fs = require('fs');

const API = 'https://discord.com/api/v10';
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a)) || 'shadow-openrouter.jsonl';
const lastIdx = args.indexOf('--last');
const LAST = lastIdx >= 0 ? Number(args[lastIdx + 1]) || 20 : 20;
const AS_JSON = args.includes('--json');
const token = process.env.DISCORD_BOT_TOKEN;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path) {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(API + path, { headers: { Authorization: `Bot ${token}` } });
    if (res.status === 429) {
      const j = await res.json().catch(() => ({}));
      await sleep(Math.ceil((j.retry_after || 1) * 1000) + 100);
      continue;
    }
    if (!res.ok) return null;
    return res.json();
  }
  return null;
}

function cut(s, n = 600) {
  if (s == null) return '∅';
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

(async () => {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean).slice(-LAST);
  if (!lines.length) { console.log('Aucune entrée shadow.'); return; }
  let botId = null;
  if (token) { const me = await get('/users/@me'); botId = me && me.id; }
  else console.error('warn: DISCORD_BOT_TOKEN absent, vraies réponses non récupérées');

  const out = [];
  for (const e of lines) {
    const row = { ...e, real_reply: null, real_react: null, real_reply_ms: null };
    if (botId && e.channel_id && e.message_id) {
      const after = await get(`/channels/${e.channel_id}/messages?after=${e.message_id}&limit=50`);
      if (Array.isArray(after)) {
        const mine = after
          .filter((m) => m.author && m.author.id === botId)
          .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
        const first = mine.find((m) => m.message_reference && m.message_reference.message_id === e.message_id);
        if (first) {
          // Include follow-up chunks posted right after (split long replies).
          const idx = mine.indexOf(first);
          const parts = [first.content];
          for (const m of mine.slice(idx + 1)) {
            if (m.message_reference) break;
            if (new Date(m.timestamp) - new Date(first.timestamp) > 5000) break;
            parts.push(m.content);
          }
          row.real_reply = parts.join('\n');
          const created = Number((BigInt(e.message_id) >> 22n) + 1420070400000n);
          row.real_reply_ms = new Date(first.timestamp) - created;
        }
      }
      const msg = await get(`/channels/${e.channel_id}/messages/${e.message_id}`);
      if (msg && Array.isArray(msg.reactions)) {
        const r = msg.reactions.filter((x) => x.me).map((x) => (x.emoji.id ? `:${x.emoji.name}:` : x.emoji.name));
        row.real_react = r.length ? r.join(' ') : null;
      }
    }
    out.push(row);
  }

  if (AS_JSON) { console.log(JSON.stringify(out, null, 2)); return; }
  let costSum = 0; let costN = 0; let latSum = 0; let latN = 0;
  for (const r of out) {
    if (typeof r.cost === 'number') { costSum += r.cost; costN++; }
    if (!r.error && typeof r.latency_ms === 'number') { latSum += r.latency_ms; latN++; }
    console.log('────────────────────────────────────────');
    console.log(`${new Date(r.ts).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })} (Paris)  [${r.routine}/${r.trigger}]  msg=${r.message_id}`);
    console.log(`👤 ${r.author_name || r.author_id}: ${cut(r.content, 300)}`);
    console.log(`🤖 VRAI     : ${cut(r.real_reply)}   | réaction: ${r.real_react || '∅'}${r.real_reply_ms != null ? `   | ${(r.real_reply_ms / 1000).toFixed(1)} s après le message` : ''}`);
    if (r.error) console.log(`🧪 OPENROUTER: ERREUR ${cut(r.error, 200)}`);
    else console.log(`🧪 OPENROUTER: ${r.parsed ? cut(r.reply) : `(non-JSON) ${cut(r.raw, 400)}`}   | réaction: ${r.react || '∅'}   | ${r.latency_ms} ms, ${r.tokens_in ?? '?'}/${r.tokens_out ?? '?'} tok, ${r.cost != null ? '$' + r.cost.toFixed(6) : 'coût ?'}`);
  }
  console.log('────────────────────────────────────────');
  console.log(`${out.length} entrées. Latence OpenRouter moyenne: ${latN ? Math.round(latSum / latN) : '?'} ms. Coût moyen: ${costN ? '$' + (costSum / costN).toFixed(6) : '?'} (total $${costSum.toFixed(5)}).`);
})().catch((e) => { console.error('error:', e.message); process.exit(1); });
