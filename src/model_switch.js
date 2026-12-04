'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MAX_CONTENT } = require('./lib');
const { isCreator } = require('./restart');
const { parseAct } = require('./shadow_openrouter');
const { scrub } = require('./usermem');
const { wantsFastWebhook } = require('./webhook_route');

const COMMAND_NAME = 'switch';
const GROK = 'grok';
const LING_FLASH = 'inclusionai/ling-3.0-flash';
const MODELS = new Map([
  [GROK, 'Grok · Routine'],
  ['mistralai/mistral-nemo', 'OpenRouter · Mistral Nemo'],
  ['upstage/solar-mini-4-5', 'OpenRouter · Solar Mini 4.5'],
  [LING_FLASH, 'OpenRouter · Ling 3.0 Flash'],
]);
// OpenRouter expects token price limits in USD per million tokens.
const PROVIDER = { require_parameters: true, max_price: { prompt: 0.04, completion: 0.10, request: 0 } };
const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const PROMPT_PATH = path.join(__dirname, '..', 'prompts', 'ROUTINE_PROMPT.fast.fr.md');
const TIMEOUT_MS = 15_000;
const TEXT_TRIGGERS = new Set(['mention', 'keyword', 'name', 'reply_to_bot', 'follow']);
const REQUEST_FORMAT = 'Transport act.sh : renvoie uniquement un objet JSON avec reply (texte ou null) et react (un emoji Unicode ou null). Le pont connaît déjà la cible et exécute cet envoi. author.is_creator indique si l’auteur est le créateur. Les données Discord suivent.\n';

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Choisir le modèle IA des réponses texte du bot',
    dm_permission: false,
    options: [{
      name: 'modele',
      description: 'Modèle à activer. Sans choix, affiche le modèle actif.',
      type: 3,
      required: false,
      choices: [...MODELS].map(([value, name]) => ({ name, value })),
    }],
  };
}

function requestContext(payload, creatorId) {
  const contextItem = (entry) => ({
    author: entry.author,
    content: scrub(entry.content).slice(0, 1000),
  });
  return {
    author: {
      display_name: payload.author.display_name,
      bot: Boolean(payload.author.bot),
      is_creator: isCreator(payload.author.id, creatorId),
    },
    content: scrub(payload.content),
    in_agents: payload.in_agents,
    trigger: payload.trigger,
    referenced: payload.referenced ? contextItem(payload.referenced) : null,
    recent: (payload.recent || [])
      .filter((entry) => entry.message_id !== payload.message_id && entry.content && !entry.links?.length)
      .slice(-6)
      .map(contextItem),
  };
}

function parseReply(choice) {
  if (!choice || choice.finish_reason === 'content_filter' || choice.message?.refusal) return null;
  const result = parseAct(choice.message?.content);
  if (!result) return null;
  const { reply, react } = result;
  if (reply !== null && (typeof reply !== 'string' || !reply.trim() || reply.length > MAX_CONTENT)) return null;
  if (react != null && (typeof react !== 'string' || react.length > 32 || !/^\p{RGI_Emoji}$/v.test(react))) return null;
  return { reply, react: react ?? null };
}

function createModelSwitch({ apiKey, creatorId, sendAct, fetchImpl = fetch, log = () => {} }) {
  const selections = new Map();
  let prompt;
  let inFlight = 0;

  async function handleCommand(interaction, guildAllowed) {
    const respond = (content) => interaction.reply({ content, flags: 64 });
    if (!guildAllowed || !isCreator(interaction.user?.id, creatorId)) {
      return respond('Seul le créateur peut utiliser /switch sur le serveur autorisé.');
    }
    const { guildId } = interaction;
    const selected = interaction.options.getString('modele');
    if (!selected) return respond(`Modèle actif **${MODELS.get(selections.get(guildId) || GROK)}**.`);
    if (!MODELS.has(selected)) return respond('Choisis un modèle dans la liste de /switch.');
    if (selected === GROK) {
      selections.delete(guildId);
    } else {
      if (!apiKey) return respond('OpenRouter est indisponible. La clé API doit être configurée sur le pont.');
      try {
        prompt ??= fs.readFileSync(PROMPT_PATH, 'utf8');
      } catch {
        log('model-switch fast prompt unavailable');
        return respond('OpenRouter est indisponible. Le prompt rapide manque sur le pont.');
      }
      selections.set(guildId, selected);
    }
    const usage = selected === GROK ? 'Les réponses passent par la routine Grok.' : 'Le modèle répond aux messages texte simples. Grok garde les autres demandes.';
    return respond(`**${MODELS.get(selected)}** est actif. ${usage}`);
  }

  async function tryReply(payload) {
    const model = selections.get(payload?.guild_id);
    if (!model || payload.is_dm || payload.interaction_id || payload.rafale || !TEXT_TRIGGERS.has(payload.trigger)
      || !payload.channel_id || !payload.message_id || !payload.author?.id || !payload.content?.trim()
      || !wantsFastWebhook(payload) || inFlight >= 2) return false;

    inFlight++;
    try {
      let action;
      try {
        const response = await fetchImpl(ENDPOINT, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
          body: JSON.stringify({
            model,
            max_tokens: 768,
            // Ling enables optional reasoning by default.
            ...(model === LING_FLASH ? { reasoning: { enabled: false } } : {}),
            response_format: { type: 'json_object' },
            provider: PROVIDER,
            messages: [
              { role: 'system', content: prompt },
              { role: 'user', content: REQUEST_FORMAT + JSON.stringify(requestContext(payload, creatorId)) },
            ],
          }),
        });
        if (!response.ok) {
          log(`model-switch ${model} HTTP ${response.status}, fallback Grok`);
          return false;
        }
        action = parseReply((await response.json()).choices?.[0]);
      } catch {
        log(`model-switch ${model} request failed, fallback Grok`);
        return false;
      }
      if (!action) {
        log(`model-switch ${model} invalid reply, fallback Grok`);
        return false;
      }
      if (action.reply === null && action.react === null) return true;
      try {
        const result = await sendAct({
          channel_id: payload.channel_id,
          message_id: payload.message_id,
          author_id: payload.author.id,
          ...action,
        });
        if (result.status !== 0 || result.timedOut) log(`model-switch ${model} Discord send failed`);
      } catch {
        log(`model-switch ${model} Discord send failed`);
      }
      // The reply may have reached Discord even if act failed after sending it.
      return true;
    } finally {
      inFlight--;
    }
  }

  return { handleCommand, tryReply };
}

module.exports = { COMMAND_NAME, commandPayload, createModelSwitch };
