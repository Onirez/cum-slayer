'use strict';
// Scénarios de bout en bout hors-ligne : model_switch + vrai agent, faux OpenRouter, faux scripts et faux envoi.
// Vérifie ce que Discord recevrait pour un ban, un effacement, une image et un « retenu ».
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createModelSwitch } = require('../src/model_switch');
const { createAgent, createImageQuota, unbackedClaim } = require('../src/openrouter_agent');

const CREATOR = 'creator';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const call = (name, args) => ({ choices: [{ message: { content: null, tool_calls: [{ id: `c-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], model: 'qwen/qwen3.7-flash', usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.0005 } });
const imageReply = { data: [{ b64_json: PNG.toString('base64') }], usage: { cost: 0.007 } };

async function scenario({ content, steps, quotaPerDay = 30 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-e2e-'));
  const logs = [];
  const sent = [];
  const tools = [];
  const queue = [...steps];
  const requests = [];
  const fetchImpl = async (url, opts) => {
    requests.push(JSON.parse(opts.body));
    return { ok: true, json: async () => queue.shift() };
  };
  const agent = createAgent({
    apiKey: 'k', fetchImpl, log: (l) => logs.push(l),
    runTool: async (name, args) => { tools.push({ name, args }); return { status: 0, stdout: 'ok', stderr: '' }; },
    imageQuota: createImageQuota({ file: path.join(dir, 'images.json'), perDay: quotaPerDay }),
  });
  const sw = createModelSwitch({
    creatorId: CREATOR, apiKey: 'k', agent, log: (l) => logs.push(l), fetchImpl,
    stateFile: path.join(dir, 'switch.json'),
    sendAct: async (body) => { sent.push(body); return { status: 0, waitMs: 1, runMs: 2 }; },
  });
  await sw.handleCommand({ guildId: 'g', user: { id: CREATOR }, options: { getString: (n) => (n === 'modele' ? 'auto-openrouter' : null) }, reply: (r) => r }, true);
  const payload = {
    guild_id: 'g', channel_id: 'C1', message_id: '123456', trigger: 'mention', simple: false, in_agents: true,
    author: { id: CREATOR, display_name: 'Onirez', bot: false }, content, recent: [],
  };
  const handled = await sw.tryReply(payload);
  return { handled, sent, tools, logs, requests, dir };
}

async function main() {
  // Ban : un premier act sans actions est renvoyé au modèle, le plan part avec ses actions.
  let r = await scenario({
    content: '<@1> ban 264465246113103872 stp',
    steps: [call('act', { reply: 'Plan posté.', react: null }), call('act', { reply: 'Plan posté.', react: null, actions: [{ type: 'ban', user_id: '264465246113103872' }] })],
  });
  assert.equal(r.handled, true);
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].actions[0].type, 'ban');
  assert.equal(r.sent[0].channel_id, 'C1');
  const line = r.logs.find((l) => l.startsWith('model-switch sent') && l.includes('agent=1'));
  assert.match(line, /tokens=2000\/200 cost=0\.001000 message=123456/, 'real usage and cost are logged on the sent line');

  // Effacement : lancé par le pont avec la réponse du modèle en intro, aucun second message.
  r = await scenario({ content: 'oublie ma mémoire', steps: [call('act', { reply: 'Demande postée, en attente du créateur.', react: null })] });
  assert.equal(r.sent.length, 0);
  assert.deepEqual(r.tools.map((t) => t.name), ['user']);
  assert.equal(r.tools[0].args[0], 'forget');
  assert.equal(r.tools[0].args.at(-1), 'Demande postée, en attente du créateur.');

  // Image : générée par le modèle d'images, jointe à la réponse ; le quota quotidien la bloque ensuite.
  r = await scenario({ content: 'génère une image de chat', steps: [call('generate_image', { prompt: 'un chat' }), imageReply, call('act', { reply: 'voilà', react: null, files: [{ generated: 'img1' }] })] });
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].files.length, 1);
  assert.equal(r.sent[0].files[0].data, PNG.toString('base64'));
  assert.match(r.logs.find((l) => l.includes('agent=1') && l.includes('model-switch sent')), /cost=0\.008000/, 'the image cost is added to the message cost');
  r = await scenario({ content: 'génère une image de chat', quotaPerDay: 1, steps: [call('generate_image', { prompt: 'un chat' }), imageReply, call('generate_image', { prompt: 'un chien' }), call('act', { reply: 'plus d’images', react: null })] });
  assert.equal(r.requests.length, 4);
  const quotaFile = JSON.parse(fs.readFileSync(path.join(r.dir, 'images.json'), 'utf8'));
  assert.equal(quotaFile.used, 1);
  assert.match(JSON.stringify(r.requests[3].messages.at(-1)), /quota quotidien/, 'the model is told the daily image quota is reached');

  // Commande act.sh recopiée en texte (après une image) : jamais envoyée, le modèle est relancé et l'image part avec l'act.
  const text = (content) => ({ choices: [{ message: { content } }], usage: { cost: 0.0005 } });
  r = await scenario({ content: 'génère une image de chat', steps: [call('generate_image', { prompt: 'un chat' }), imageReply, text("./scripts/act.sh << 'JSON'\n{\"reply\":\"voilà\"}\nJSON"), call('act', { reply: 'voilà', react: null, files: [{ generated: 'img1' }] })] });
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].reply, 'voilà');
  assert.equal(r.sent[0].files.length, 1);
  assert.match(r.requests[3].messages.at(-1).content, /Tu n’as pas de shell/);
  // Texte simple après une image : l'image est jointe automatiquement.
  r = await scenario({ content: 'génère une image de chat', steps: [call('generate_image', { prompt: 'un chat' }), imageReply, text('Tiens, ton chat.')] });
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].reply, 'Tiens, ton chat.');
  assert.equal(r.sent[0].files[0].data, PNG.toString('base64'));
  assert.ok(r.logs.includes('agent plain-text reply files=1 chars=16'), 'the plain-text path is logged with its attached files');
  // Toujours une commande après la relance : rien n'est envoyé.
  r = await scenario({ content: 'salut', steps: [text("./scripts/act.sh << 'JSON'\n{}\nJSON"), text("./scripts/act.sh << 'JSON'\n{}\nJSON")] });
  assert.equal(r.sent.length, 0);

  // « Retenu » sans memory_append : renvoyé au modèle, puis envoyé avec la mémoire.
  r = await scenario({
    content: 'retiens que j’aime le foot',
    steps: [call('act', { reply: 'Noté !', react: null }), call('act', { reply: 'Noté !', react: null, memory_append: [{ subject: CREATOR, text: 'aime le foot' }] })],
  });
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].memory_append.length, 1);
  assert.match(r.requests[1].messages.at(-1).content, /refusé : ta réponse dit que c’est enregistré/);

  // Détection des annonces.
  assert.equal(unbackedClaim({ reply: 'Noté !' }, false), 'mémoire');
  assert.equal(unbackedClaim({ reply: 'j’ai bien retenu ça' }, false), 'mémoire');
  assert.equal(unbackedClaim({ reply: 'Noté !', memory_append: [{}] }, false), null);
  assert.equal(unbackedClaim({ reply: 'Noté !' }, true), null);
  assert.equal(unbackedClaim({ reply: 'tu as noté 15/20 en maths' }, false), null, 'a plain use of the word is not a claim');
  assert.equal(unbackedClaim({ reply: 'La skill est créée.' }, false), 'skill');
  assert.equal(unbackedClaim({ reply: 'La skill est créée.', skill_create: { rule: 'x' } }, false), null);
  console.log('agent e2e ok');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
