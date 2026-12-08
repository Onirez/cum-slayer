'use strict';
// Agent OpenRouter : boucle d'outils, gardes d'URL, génération d'image, repli. Hors-ligne, faux fetch.
const assert = require('node:assert/strict');
const { createAgent, cleanEmbedEcho, discordUrl, shrinkPayload, TOOLS, SCRIPTS } = require('../src/openrouter_agent');

let pass = 0;
const harnessLogs = (h) => h.logs;
const ok = (c, m) => { assert.ok(c, `FAIL ${m}`); pass += 1; console.log(`PASS ${m}`); };

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const payload = {
  trigger: 'mention', channel_id: 'C1', message_id: 'M1', author: { id: 'U1', display_name: 'A', bot: false },
  content: 'décris cette image', memory: 'm', users: { author: { recent: [] } }, guild: { owner_id: 'O', members: 'x'.repeat(100) },
};
const context = { content: 'décris cette image' };
const call = (name, args, id = 'call1') => ({ choices: [{ message: { content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], model: 'z-ai/glm-5.3-flash' });
const text = (content) => ({ choices: [{ message: { content } }], model: 'z-ai/glm-5.3-flash' });

// Faux fetch : script de réponses OpenRouter + téléchargements.
function harness({ steps, downloads = {} }) {
  const requests = [];
  const urls = [];
  const fetched = [];
  const queue = [...steps];
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes('openrouter.ai')) {
      const body = JSON.parse(opts.body);
      requests.push(body);
      urls.push(String(url));
      const next = queue.shift();
      if (next instanceof Error) throw next;
      if (typeof next === 'function') return next(body);
      return { ok: true, json: async () => next };
    }
    fetched.push(String(url));
    const data = downloads[url];
    if (!data) return { ok: false, status: 404, headers: new Headers() };
    return { ok: true, headers: new Headers(), arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.length) };
  };
  const tools = [];
  const acts = [];
  const logs = [];
  const agent = createAgent({
    apiKey: 'k', fetchImpl, log: (l) => logs.push(l),
    runTool: async (name, args, stdin) => { tools.push({ name, args, stdin }); return { status: 0, stdout: `sortie ${name}`, stderr: '' }; },
  });
  const sendAct = async (body) => { acts.push(body); return { status: 0, waitMs: 1, runMs: 2 }; };
  return { agent, requests, fetched, tools, acts, sendAct, fetchImpl, logs, urls };
}

async function main() {
  // --- act : ids forcés par le pont, jamais par le modèle ---
  let h = harness({ steps: [call('act', { channel_id: 'EVIL', message_id: 'EVIL', author_id: 'EVIL', reply: 'salut', react: '💀' })] });
  let out = await h.agent.run({ payload, context, models: ['z-ai/glm-5.3-flash'], sendAct: h.sendAct });
  ok(out.handled && h.acts.length === 1, 'act ends the loop with one send');
  ok(h.acts[0].channel_id === 'C1' && h.acts[0].message_id === 'M1' && h.acts[0].author_id === 'U1', 'channel, message and author come from the bridge, not the model');
  ok(h.requests[0].tools.length === TOOLS.length && h.requests[0].provider.require_parameters === true, 'the request carries tools and requires tool-capable providers');
  ok(h.requests[0].messages[0].content.includes('Transport outils OpenRouter'), 'the routine prompt is extended with the tool transport');

  // --- script : outil d'un script autorisé, puis act ---
  h = harness({ steps: [call('script', { name: 'context', args: ['C1', 'M1', '5'] }), call('act', { reply: 'ok', react: null })] });
  out = await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(h.tools.length === 1 && h.tools[0].name === 'context' && h.tools[0].args.join(',') === 'C1,M1,5', 'script runs the allowed tool with its arguments');
  ok(h.requests[1].messages.at(-1).role === 'tool' && h.requests[1].messages.at(-1).content === 'sortie context', 'the tool output goes back to the model');
  h = harness({ steps: [call('script', { name: 'roast_now', args: [] }), call('script', { name: 'act', args: [] }), call('act', { reply: 'ok', react: null })] });
  await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(h.tools.length === 0 && !SCRIPTS.includes('roast_now') && !SCRIPTS.includes('act'), 'unknown or privileged scripts are never run');

  // --- texte libre = réponse ---
  h = harness({ steps: [text('  tu rêves  ')] });
  out = await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(h.acts[0].reply === 'tu rêves' && h.acts[0].react === null, 'plain text becomes the reply');

  // --- silence ---
  h = harness({ steps: [call('act', { reply: null, react: null, memory_append: [], user_notes: [], actions: [] })] });
  out = await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(out.handled && out.silent && h.acts.length === 0, 'null reply and react without side effects stays silent');
  h = harness({ steps: [call('act', { reply: null, react: null, user_notes: [{ subject: 'U1', author: 'U1', text: 'aime le foot' }] })] });
  await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(h.acts.length === 1, 'a silent turn that writes a note is still sent to act');

  // --- images : CDN Discord seulement, envoyées en data URL ---
  ok(discordUrl('https://cdn.discordapp.com/a/b.png') && !discordUrl('http://cdn.discordapp.com/a.png') && !discordUrl('https://evil.test/a.png') && !discordUrl('https://cdn.discordapp.com.evil.test/a.png') && !discordUrl('https://u:p@cdn.discordapp.com/a.png') && !discordUrl('https://cdn.discordapp.com:8443/a.png'), 'only https Discord CDN URLs are accepted');
  h = harness({ steps: [call('view_image', { url: 'https://evil.test/a.png' }), call('view_image', { url: 'https://cdn.discordapp.com/a/b.png' }), call('act', { reply: 'une image', react: null })], downloads: { 'https://cdn.discordapp.com/a/b.png': PNG } });
  out = await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(h.fetched.length === 1 && h.fetched[0] === 'https://cdn.discordapp.com/a/b.png', 'a non-Discord URL is never downloaded');
  const media = h.requests.at(-1).messages.find((m) => Array.isArray(m.content));
  ok(media && media.content[1].image_url.url.startsWith('data:image/png;base64,') && !('__media' in media), 'the image reaches the model as a data URL without internal fields');

  // --- média illisible : on retire le média et on continue ---
  h = harness({
    steps: [call('view_image', { url: 'https://cdn.discordapp.com/a/b.png' }), new Error('boom'), call('act', { reply: 'sans image', react: null })],
    downloads: { 'https://cdn.discordapp.com/a/b.png': PNG },
  });
  out = await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(out.handled && h.acts[0].reply === 'sans image' && !h.requests.at(-1).messages.some((m) => Array.isArray(m.content)), 'a failing media request is retried once without the media');

  // --- fichier texte ---
  h = harness({ steps: [call('read_file', { url: 'https://cdn.discordapp.com/a/notes.txt' }), call('read_file', { url: 'https://cdn.discordapp.com/a/run.exe' }), call('act', { reply: 'lu', react: null })], downloads: { 'https://cdn.discordapp.com/a/notes.txt': Buffer.from('bonjour fichier') } });
  await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(h.requests[1].messages.at(-1).content === 'bonjour fichier', 'a text file is returned as the tool output');
  ok(h.requests[2].messages.at(-1).content.startsWith('type de fichier non pris en charge'), 'unsupported types are refused');

  // --- vidéo : seulement pour les modèles qui la lisent ---
  h = harness({ steps: [call('view_video', { url: 'https://cdn.discordapp.com/a/v.mp4' }), call('act', { reply: 'v', react: null })] });
  await h.agent.run({ payload, context, models: ['tencent/hy4-flash'], sendAct: h.sendAct });
  ok(h.requests[1].messages.at(-1).content.startsWith('ce modèle ne lit pas les vidéos'), 'video is refused for models that cannot read it');
  h = harness({ steps: [call('view_video', { url: 'https://cdn.discordapp.com/a/v.mp4' }), call('act', { reply: 'v', react: null })] });
  await h.agent.run({ payload, context, models: ['z-ai/glm-5.3-flash'], sendAct: h.sendAct });
  ok(h.requests[1].messages.some((m) => Array.isArray(m.content) && m.content[1].video_url.url === 'https://cdn.discordapp.com/a/v.mp4'), 'video-capable models get the video URL');

  // --- génération d'image jointe à la réponse ---
  h = harness({
    steps: [
      call('generate_image', { prompt: 'un chat' }),
      { data: [{ b64_json: PNG.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.007 } },
      call('act', { reply: 'voilà', react: null, files: [{ generated: 'img1' }, { generated: 'img9' }, { path: '/etc/passwd' }] }),
    ],
  });
  // L'ordre des requêtes : modèle (outil), modèle d'image, modèle (act).
  out = await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(h.requests[1].model === 'black-forest-labs/flux.2-pro' && h.requests[1].prompt === 'un chat' && h.requests[1].response_format === 'b64_json' && !h.requests[1].messages, 'the image model is called through the images endpoint');
  ok(h.urls[1] === 'https://openrouter.ai/api/v1/images' && h.urls[0].endsWith('/chat/completions'), 'images use /images, the agent keeps /chat/completions');
  ok(h.acts[0].files.length === 1 && h.acts[0].files[0].name === 'image.png' && h.acts[0].files[0].data === PNG.toString('base64'), 'a generated image is attached by id, never a model-provided path');
  ok(h.requests[2].messages.at(-1).content.includes('image_id=img1'), 'the model learns the image id');

  // --- panne : rien envoyé, l'appelant retombe sur Grok ---
  h = harness({ steps: [new Error('down')] });
  out = await h.agent.run({ payload, context, models: ['m'], sendAct: h.sendAct });
  ok(out.handled === false && h.acts.length === 0, 'a failing model is reported as not handled');
  h = harness({ steps: [new Error('down'), call('act', { reply: 'secours', react: null })] });
  out = await h.agent.run({ payload, context, models: ['a', 'b'], sendAct: h.sendAct });
  ok(out.handled && h.requests[1].model === 'b' && h.acts[0].reply === 'secours', 'the next model takes over after a failure');

  // --- effacement de données : la phrase du modèle devient l'intro de l'embed, un seul message ---
  h = harness({ steps: [call('act', { reply: 'Demande postée, le créateur doit valider.', react: null })] });
  out = await h.agent.run({ payload: { ...payload, content: 'oublie ma mémoire pour tester' }, context, models: ['m'], sendAct: h.sendAct });
  ok(h.tools.length === 1 && h.tools[0].name === 'user' && h.tools[0].args.join('|') === 'forget|U1|all|--channel|C1|--by|U1|--message|M1|--reply|Demande postée, le créateur doit valider.', 'a forget request starts user.sh forget with the real author, channel and the model sentence as embed intro');
  ok(out.handled && h.acts.length === 0, 'no second message is sent when the embed carries the reply');
  h = harness({ steps: [call('act', { reply: 'ok', react: '💀' })] });
  await h.agent.run({ payload: { ...payload, content: 'oublie-moi' }, context, models: ['m'], sendAct: h.sendAct });
  ok(h.acts.length === 1 && h.acts[0].reply === null && h.acts[0].react === '💀', 'a reaction can still be sent, without a text reply');
  // Le modèle n'a pas le droit de lancer lui-même l'effacement (sinon deux embeds).
  h = harness({ steps: [call('script', { name: 'user', args: ['forget', 'U1', 'all'] }), call('act', { reply: 'Demande postée.', react: null })] });
  await h.agent.run({ payload: { ...payload, content: 'oublie ma mémoire' }, context, models: ['m'], sendAct: h.sendAct });
  ok(h.tools.length === 1 && h.tools[0].args.includes('--reply'), 'a model calling user forget itself is refused: only the bridge starts the request (one embed)');
  h = harness({ steps: [call('script', { name: 'user', args: ['optout', 'U1'] }), call('act', { reply: 'ok', react: null })] });
  await h.agent.run({ payload: { ...payload, content: 'explique le vocal' }, context, models: ['m'], sendAct: h.sendAct });
  ok(h.tools.length === 0, 'user optout is never run by the model, even on an unrelated message');
  h = harness({ steps: [call('act', { reply: 'ok', react: null })] });
  await h.agent.run({ payload: { ...payload, content: 'explique le vocal' }, context, models: ['m'], sendAct: h.sendAct });
  ok(h.tools.length === 0, 'other messages never trigger a deletion request');
  h = harness({ steps: [call('act', { reply: 'ok', react: null })] });
  await h.agent.run({ payload: { ...payload, author: { id: 'B1', bot: true }, content: 'oublie ma mémoire' }, context, models: ['m'], sendAct: h.sendAct });
  ok(h.tools.length === 0, 'a bot author never starts a deletion request');

  // --- ordre de modération : pas de « plan posté » sans actions ---
  const banPayload = { ...payload, content: '@cûm slayer ban 264465246113103872 stp' };
  h = harness({ steps: [call('act', { reply: 'Plan posté, clique Confirmer.', react: null }), call('act', { reply: 'Plan posté.', react: null, actions: [{ type: 'ban', user_id: '264465246113103872' }] })] });
  out = await h.agent.run({ payload: banPayload, context, models: ['m'], sendAct: h.sendAct });
  ok(h.acts.length === 1 && h.acts[0].actions[0].type === 'ban', 'an act without actions for a ban order is sent back to the model, then sent with its actions');
  ok(h.requests[1].messages.at(-1).content.startsWith('refusé : cette demande est une action serveur'), 'the model is told no plan exists without actions');
  // Toujours sans actions après la relance : ce modèle est écarté, le suivant prend le relais.
  h = harness({ steps: [call('act', { reply: 'Plan posté.', react: null }), call('act', { reply: 'Plan posté.', react: null }), call('act', { reply: 'Plan posté.', react: null, actions: [{ type: 'ban', user_id: '264465246113103872' }] })] });
  out = await h.agent.run({ payload: banPayload, context, models: ['weak', 'strong'], sendAct: h.sendAct });
  ok(out.handled && h.acts.length === 1 && h.acts[0].actions[0].type === 'ban' && h.requests[2].model === 'strong', 'a model that keeps announcing a plan without actions is dropped for the next one');
  h = harness({ steps: [call('act', { reply: 'Plan posté.', react: null }), call('act', { reply: 'Plan posté.', react: null })] });
  out = await h.agent.run({ payload: banPayload, context, models: ['weak'], sendAct: h.sendAct });
  ok(out.handled === false && h.acts.length === 0, 'no model gives actions: nothing is sent and the caller falls back to Grok');
  ok(h.requests[0].tools[0].function.parameters.properties.actions.items.properties.type.enum.includes('ban'), 'the act schema lists the server action types');

  // --- recopie d'un embed du contexte dans l'intro ---
  const echo = ['Demande postée, clique Valider. 👑', '', '**Actions**', '**1.** Effacer pour <@1> :', '• les notes', 'forget all · 8cf647c5', '', '**Rien n’est supprimé tant qu’Onirez n’a pas cliqué sur Valider.**'].join('\n');
  ok(cleanEmbedEcho(echo) === 'Demande postée, clique Valider. 👑' && cleanEmbedEcho('Plan posté, clique Confirmer.') === 'Plan posté, clique Confirmer.', 'a pasted embed is cut from the intro, a normal sentence is kept');
  h = harness({ steps: [call('act', { reply: echo, react: null })] });
  await h.agent.run({ payload: { ...payload, content: 'oublie ma mémoire' }, context, models: ['m'], sendAct: h.sendAct });
  ok(h.tools[0].args.at(-1) === 'Demande postée, clique Valider. 👑', 'the deletion embed intro is one sentence');
  h = harness({ steps: [call('act', { reply: ['Plan posté.', '', '📋 Plan d’action', '**Actions**'].join('\n'), react: null, actions: [{ type: 'ban', user_id: '1' }] })] });
  await h.agent.run({ payload: { ...payload, content: 'ban 1' }, context, models: ['m'], sendAct: h.sendAct });
  ok(h.acts[0].reply === 'Plan posté.', 'a plan intro is cleaned the same way');

  // --- mode debug : arguments et sortie des outils dans les logs, seulement si demandé ---
  const debugLogs = [];
  const dh = harness({ steps: [call('script', { name: 'context', args: ['C1'] }), call('act', { reply: 'ok', react: null })] });
  const dbg = createAgent({ apiKey: 'k', fetchImpl: (url, opts) => dh.fetchImpl(url, opts), log: (l) => debugLogs.push(l), debug: true, runTool: async () => ({ status: 0, stdout: 'sortie', stderr: '' }) });
  await dbg.run({ payload, context, models: ['m'], sendAct: dh.sendAct });
  ok(debugLogs.some((l) => l.startsWith('agent debug tool=script') && l.includes('"sortie"')), 'debug mode logs tool arguments and output');
  ok(!harnessLogs(dh).some((l) => l.startsWith('agent debug')), 'no debug lines by default');

  // --- sans clé ---
  const noKey = createAgent({ apiKey: '', runTool: async () => ({}) });
  ok(!noKey.ready() && (await noKey.run({ payload, context, models: ['m'], sendAct: async () => ({}) })).handled === false, 'no API key: not ready');

  // --- taille du payload ---
  const big = { ...payload, guild: { owner_id: 'O', members: 'y'.repeat(200_000) }, users: { author: { recent: [] }, others: [{ a: 'z'.repeat(1000) }] } };
  ok(shrinkPayload(big).length <= 65_000 && !shrinkPayload(big).includes('yyyy'), 'a huge payload is shrunk before being sent');

  console.log(`\n${pass} passed`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
