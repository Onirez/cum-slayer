'use strict';

// Plans à confirmer de mod.js : stockage, affichage (embed et boutons), création, confirmation, annulation, expiration.
// Extrait de mod.js sans changement de comportement.

const { CONSUMED_FILE, CREATOR_ID, GUILD_ID, PLANS_FILE, PLAN_TTL_MS, api, clean, modLog, readJson, resetCache } = require('./mod_api');
const { MAX_CONTENT, sanitizeMassMentions, allowedMentions } = require('./lib');
const scope = require('./scope');
const { handlers, verifyRequester } = require('./mod_handlers');
const { validateBatch } = require('./mod_prepare');

// ---------- plan storage ----------
function loadPlans() { return readJson(PLANS_FILE, { plans: [] }); }
function savePlans(doc) {
  const keep = (doc.plans || []).filter((p) => p.status === 'pending' || Date.now() - (p.created_at || 0) < 7 * 24 * 3600 * 1000).slice(-200);
  scope.writeJsonAtomic(PLANS_FILE, { plans: keep });
}
function updatePlan(id, fn) {
  return scope.withLock(PLANS_FILE, () => {
    const doc = loadPlans();
    const p = (doc.plans || []).find((x) => x.plan_id === id);
    const res = fn(p);
    savePlans(doc);
    return res;
  });
}
function storePendingPlan(plan) {
  return scope.withLock(CONSUMED_FILE, () => {
    const ids = (readJson(CONSUMED_FILE, { ids: [] }).ids || []).filter(Boolean);
    if (ids.includes(plan.source_message_id)) return false;
    scope.withLock(PLANS_FILE, () => {
      const doc = loadPlans();
      doc.plans = doc.plans || [];
      doc.plans.push(plan);
      savePlans(doc);
    });
    scope.writeJsonAtomic(CONSUMED_FILE, { ids: [...ids, plan.source_message_id].slice(-500) });
    return true;
  });
}
function getPlan(id) { return (loadPlans().plans || []).find((x) => x.plan_id === id) || null; }
function newPlanId() { return require('crypto').randomBytes(4).toString('hex'); }

const STATUS_LABEL = {
  pending: '⏳ En attente de confirmation',
  executing: '⚙️ Exécution…',
  done: '✅ Exécuté',
  partial: '⚠️ Exécuté partiellement',
  failed: '❌ Échec',
  refused: '⛔ Refusé à la re-vérification',
  cancelled: '🚫 Annulé',
  expired: '⌛ Expiré',
};

const PREVIEW_TOO_LONG = 'Le plan dépasse la taille affichable dans Discord. Demande moins d’actions.';

function renderPlan(p, { truncate = true } = {}) {
  const lines = [];
  if (p.intro) lines.push(clean(p.intro, 1200), '');
  lines.push(`📋 **Plan d'action \`${p.plan_id}\`** — demandé par <@${p.requester_id}>`);
  lines.push(`${STATUS_LABEL[p.status] || p.status}${p.status === 'pending' ? ` · expire <t:${Math.floor(p.expires_at / 1000)}:R>` : ''}`);
  lines.push('Requêtes Discord API à exécuter :');
  for (const [i, st] of p.steps.entries()) {
    const reqs = st.requests.map((r) => `\`${r.method} ${r.route}\` (${r.human})`).join(' puis ');
    const res = p.results ? p.results[i] : null;
    const mark = res ? (res.ok ? ' → ✅' : ` → ❌ ${clean(res.error, 120)}`) : '';
    lines.push(`${i + 1}. ${reqs}${mark}`);
  }
  if (p.status === 'pending') lines.push('Seul le demandeur peut confirmer. Rien ne sera fait sans clic sur **Confirmer**.');
  if (p.note) lines.push(`_${clean(p.note, 200)}_`);
  let out = sanitizeMassMentions(lines.join('\n'));
  if (truncate && out.length > MAX_CONTENT) out = `${out.slice(0, MAX_CONTENT - 10)}…`;
  return out;
}

function planComponents(p, disabled) {
  return [{ type: 1, components: [
    { type: 2, style: 3, label: 'Confirmer', custom_id: `plan:confirm:${p.plan_id}`, disabled: Boolean(disabled) },
    { type: 2, style: 4, label: 'Annuler', custom_id: `plan:cancel:${p.plan_id}`, disabled: Boolean(disabled) },
  ] }];
}

const PLAN_COLORS = { pending: 0x5865F2, executing: 0x5865F2, done: 0x57F287, partial: 0xFEE75C, failed: 0xED4245, refused: 0xED4245, cancelled: 0x99AAB5, expired: 0x99AAB5 };

// The plan is shown as an embed (the AI's reply text, if any, is its first lines).
function planEmbeds(p) {
  const desc = [];
  if (p.intro) desc.push(sanitizeMassMentions(clean(p.intro, 1200)), '');
  desc.push('**Actions**');
  for (const [i, st] of p.steps.entries()) {
    const res = p.results ? p.results[i] : null;
    const mark = res ? (res.ok ? ' ✅' : ` ❌ ${clean(res.error, 120)}`) : '';
    desc.push(`**${i + 1}.** ${sanitizeMassMentions(st.requests.map((r) => r.human).join(' puis '))}${mark}`);
    desc.push(`-# ${st.requests.map((r) => `\`${r.method} ${r.route}\``).join(' → ')}`);
  }
  if (p.note) desc.push('', `_${clean(p.note, 200)}_`);
  const pending = p.status === 'pending';
  // Discord renders <t:…:R> as a live countdown (updates client-side, no message edit needed).
  if (pending) desc.push('', `⏳ Expire <t:${Math.floor(p.expires_at / 1000)}:R>`);
  const fields = [
    { name: 'Demandé par', value: `<@${p.requester_id}>`, inline: true },
    { name: 'Statut', value: STATUS_LABEL[p.status] || p.status, inline: true },
  ];
  return [{
    title: '📋 Plan d’action',
    description: desc.join('\n').slice(0, 4000),
    color: PLAN_COLORS[p.status] || 0x5865F2,
    fields,
    footer: { text: pending ? `Plan ${p.plan_id} · Seul le demandeur peut confirmer, rien n’est fait sans clic sur Confirmer` : `Plan ${p.plan_id}` },
  }];
}

async function editPlanMessage(p) {
  if (!p.plan_message_id) return;
  await api('PATCH', `/channels/${p.channel_id}/messages/${p.plan_message_id}`, {
    body: { content: '', embeds: planEmbeds(p), components: planComponents(p, p.status !== 'pending'), allowed_mentions: allowedMentions() },
  });
}

/**
 * act.sh entry point for mutating actions. Verifies the trigger + requester,
 * validates every action, stores a pending plan and posts it with buttons.
 * Never executes the actions.
 */
async function createPlan({ actions, channelId, messageId, claimedAuthor, dryRun, intro = null }) {
  resetCache();
  const auth = await verifyRequester({ channelId, messageId, claimedAuthor, dryRun });
  if (auth.refuse) { modLog(`plan refused requester=${auth.realAuthor} claimed=${claimedAuthor || '-'} trigger=${messageId} ${auth.refuse}${dryRun ? ' (dry-run)' : ''}`); return { ok: false, error: `refused: ${auth.refuse}` }; }
  let steps;
  try { steps = await validateBatch(actions, auth.realAuthor, auth.isCreator); } catch (e) {
    modLog(`plan refused requester=${auth.realAuthor} trigger=${messageId} ${e.message}${dryRun ? ' (dry-run)' : ''}`);
    return { ok: false, error: e.message };
  }
  const now = Date.now();
  const plan = {
    plan_id: newPlanId(), requester_id: auth.realAuthor, guild_id: GUILD_ID, channel_id: channelId,
    source_message_id: messageId, actions: steps.map((s) => s.args), steps: steps.map(({ type, requests, need, permCh }) => ({ type, requests, need: need.map((g) => g.map(String)), perm_channel: permCh })),
    created_at: now, expires_at: now + PLAN_TTL_MS, status: 'pending', plan_message_id: null, results: null,
  };
  if (intro) plan.intro = String(intro);
  const preview = renderPlan(plan, { truncate: false });
  if (preview.length > MAX_CONTENT) return { ok: false, error: PREVIEW_TOO_LONG };
  if (dryRun) {
    console.log(`dry-run plan (not stored, not posted):\n${preview}`);
    modLog(`plan dry-run ${plan.plan_id} requester=${plan.requester_id} trigger=${messageId} actions=${plan.steps.map((s) => s.type).join(',')}`);
    return { ok: true, dryRun: true, plan_id: plan.plan_id, status: 'pending', plan };
  }
  if (!storePendingPlan(plan)) return { ok: false, error: 'refused: trigger already used for a plan' };
  const posted = await api('POST', `/channels/${channelId}/messages`, {
    body: { embeds: planEmbeds(plan), components: planComponents(plan, false), allowed_mentions: allowedMentions(), message_reference: { message_id: messageId, channel_id: channelId, fail_if_not_exists: false } },
  });
  const pmid = posted.data?.id || null;
  updatePlan(plan.plan_id, (p) => { if (p) p.plan_message_id = pmid; });
  modLog(`plan created ${plan.plan_id} requester=${plan.requester_id} channel=${channelId} trigger=${messageId} plan_msg=${pmid} actions=${plan.steps.map((s) => s.type).join(',')}`);
  return { ok: true, plan_id: plan.plan_id, plan_message_id: pmid, status: 'pending', expires_at: new Date(plan.expires_at).toISOString() };
}

/**
 * Called by bridge.js on a button click (never by the AI). clickerId comes
 * from the Discord interaction. Returns { ok, ephemeral?, plan? }.
 */
function claimPlan(planId, clickerId, messageId, decision) {
  return updatePlan(planId, (p) => {
    if (!p) return { ok: false, ephemeral: 'Plan introuvable.' };
    if (messageId && p.plan_message_id && p.plan_message_id !== messageId) return { ok: false, ephemeral: 'Ce bouton ne correspond pas à ce plan.' };
    if (clickerId !== p.requester_id) return { ok: false, ephemeral: 'Seul le demandeur de ce plan peut le confirmer ou l\'annuler.', foreign: true };
    if (p.status !== 'pending') return { ok: false, ephemeral: `Plan déjà traité (${p.status}).` };
    if (Date.now() > p.expires_at) { p.status = 'expired'; return { ok: false, ephemeral: 'Plan expiré (10 min). Redemande l\'action.', plan: { ...p }, expired: true }; }
    if (decision === 'confirm' && renderPlan(p, { truncate: false }).length > MAX_CONTENT) {
      p.status = 'refused'; p.note = PREVIEW_TOO_LONG;
      return { ok: false, ephemeral: PREVIEW_TOO_LONG, plan: { ...p } };
    }
    p.status = decision === 'confirm' ? 'executing' : 'cancelled';
    p.decided_at = Date.now(); p.decided_by = clickerId;
    return { ok: true, plan: JSON.parse(JSON.stringify(p)) };
  });
}

/** Mark pending plans past their TTL as expired and grey out their message (buttons disabled). */
async function sweepExpiredPlans({ now = Date.now() } = {}) {
  const expired = scope.withLock(PLANS_FILE, () => {
    const doc = loadPlans();
    const out = [];
    for (const p of doc.plans || []) {
      if (p.status === 'pending' && now > p.expires_at) { p.status = 'expired'; out.push(JSON.parse(JSON.stringify(p))); }
    }
    if (out.length) savePlans(doc);
    return out;
  });
  for (const p of expired) {
    modLog(`plan expired ${p.plan_id} requester=${p.requester_id}; nothing executed`);
    await editPlanMessage(p).catch((err) => modLog(`plan edit failed ${p.plan_id} ${err.message}`));
  }
  return expired.length;
}

async function cancelPlan(planId, clickerId, messageId) {
  const c = claimPlan(planId, clickerId, messageId, 'cancel');
  if (!c.ok) {
    modLog(`plan click refused ${planId} clicker=${clickerId} action=cancel ${c.ephemeral}`);
    if (c.expired && c.plan) await editPlanMessage(c.plan).catch(() => {});
    return c;
  }
  modLog(`plan cancelled ${planId} by=${clickerId}`);
  await editPlanMessage(c.plan);
  return c;
}

async function executePlan(planId, clickerId, messageId, { dryRun = false } = {}) {
  const c = claimPlan(planId, clickerId, messageId, 'confirm');
  if (!c.ok) {
    modLog(`plan click refused ${planId} clicker=${clickerId} action=confirm ${c.ephemeral}`);
    if (c.plan) await editPlanMessage(c.plan).catch(() => {});
    return c;
  }
  const p = c.plan;
  resetCache();
  // Re-verify deterministically with fresh Discord data before running anything.
  let steps;
  try {
    steps = await validateBatch(p.actions, p.requester_id, p.requester_id === CREATOR_ID);
  } catch (e) {
    p.status = 'refused'; p.note = e.message;
    updatePlan(planId, (x) => { if (x) { x.status = p.status; x.note = p.note; } });
    modLog(`plan re-verify refused ${planId} requester=${p.requester_id} ${e.message}`);
    await editPlanMessage(p).catch((err) => modLog(`plan edit failed ${planId} ${err.message}`));
    return { ok: false, plan: p, ephemeral: `Refusé à la re-vérification : ${e.message}` };
  }
  modLog(`plan confirmed ${planId} by=${clickerId} executing ${steps.length} action(s)${dryRun ? ' (dry-run)' : ''}`);
  const results = [];
  for (const [i, st] of steps.entries()) {
    const short = clean(st.args.reason || '', 120);
    const ctx = { dryRun, reason: `cûm slayer plan ${planId} (par ${p.requester_id})${short ? `: ${short}` : ''}` };
    try {
      const res = await handlers[st.type](st.args || {}, ctx);
      results.push({ ok: true, result: res });
      modLog(`ok plan=${planId} action#${i} ${st.type} requester=${p.requester_id} ${JSON.stringify(res).slice(0, 200)}${dryRun ? ' (dry-run)' : ''}`);
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      results.push({ ok: false, error: msg });
      modLog(`fail plan=${planId} action#${i} ${st.type} requester=${p.requester_id} ${msg}${dryRun ? ' (dry-run)' : ''}`);
    }
  }
  const okN = results.filter((r) => r.ok).length;
  p.results = results;
  p.status = okN === results.length ? 'done' : okN === 0 ? 'failed' : 'partial';
  p.executed_at = Date.now();
  updatePlan(planId, (x) => { if (x) { x.status = p.status; x.results = results; x.executed_at = p.executed_at; } });
  if (!dryRun) await editPlanMessage(p).catch((err) => modLog(`plan edit failed ${planId} ${err.message}`));
  return { ok: true, plan: p };
}


module.exports = {
  loadPlans, savePlans, updatePlan, storePendingPlan, getPlan, newPlanId, renderPlan, planComponents, planEmbeds, editPlanMessage, createPlan, claimPlan, sweepExpiredPlans, cancelPlan, executePlan,
};
