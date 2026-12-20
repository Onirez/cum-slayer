'use strict';

/**
 * Discord server tools (REST v10) with authorization enforced in code.
 * Used by act.js (actions array) and by mod.sh (read helpers only).
 * DISCORD_BOT_TOKEN is read from the environment and never logged.
 *
 * Authorization model:
 *  - The trigger message is fetched from Discord; its real author.id is the
 *    requester. The JSON author_id must match it.
 *  - The trigger must be recorded by bridge.js in data/triggers.json and be
 *    recent (TRIGGER_MAX_AGE_MS), so an old creator message can't be replayed.
 *  - Admin actions require requester === CREATOR_ID. Read helpers are open.
 *    Pin/unpin, create_thread and disconnect_voice require Discord permissions.
 *  - Discord Agent Rules (AGENTS.md): EVERY mutating action is validated
 *    (requester's real Discord permissions from roles + channel overwrites,
 *    role/member hierarchy, hard limits), stored as a pending plan in
 *    data/pending_plans.json and posted with Confirmer/Annuler buttons.
 *    Only bridge.js executes it, after the requester clicks Confirmer, and it
 *    re-verifies everything first. act.sh never executes mutating actions.
 *  - Hard rules (even for the creator): never target the creator/owner with
 *    kick/ban/timeout/role removal/voice disconnect, never grant Administrator,
 *    never @everyone/@here, no guild delete, no webhooks/integrations.
 */

// Point d'entrée : les morceaux vivent dans mod_api (REST et lectures), mod_handlers (actions), mod_prepare (permissions)
// et mod_plans (plans à confirmer). Ce fichier les réunit et porte la CLI de lecture (mod.sh).
const { READ_ACTIONS, GUILD_ID, CREATOR_ID, PLANS_FILE, resetCache, classify, guild, roles, member, channel, api } = require('./mod_api');
const { handlers, verifyRequester, runActions } = require('./mod_handlers');
const { prepare, validateBatch } = require('./mod_prepare');
const {
  createPlan, executePlan, cancelPlan, sweepExpiredPlans, renderPlan, planComponents, editPlanMessage, getPlan, updatePlan,
} = require('./mod_plans');

module.exports = {
  runActions, handlers, classify, READ_ACTIONS, GUILD_ID, CREATOR_ID,
  createPlan, executePlan, cancelPlan, sweepExpiredPlans, prepare, validateBatch, renderPlan, planComponents, editPlanMessage,
  getPlan, updatePlan, resetCache, verifyRequester, PLANS_FILE,
  _internal: { guild, roles, member, channel, api },
};

// CLI: read helpers only. mod.sh <list_roles|list_channels|list_members|member_info|list_bans|audit_log|list_emojis> ['{"json":"args"}']
if (require.main === module) {
  (async () => {
    const type = process.argv[2];
    if (type === 'voice_disconnect') {
      console.error('Utilise l’action confirmée disconnect_voice via act.sh. Il faut le message source et son auteur.');
      process.exit(2);
    }
    if (!type || !READ_ACTIONS.has(type)) {
      console.error(`Usage: mod.sh <${[...READ_ACTIONS].join('|')}> ['{json args}']  (mutating actions only via act.sh)`);
      process.exit(2);
    }
    let args = {};
    if (process.argv[3]) args = JSON.parse(process.argv[3]);
    const res = await handlers[type](args, { dryRun: true });
    console.log(JSON.stringify(res));
  })().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
}
