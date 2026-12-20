'use strict';
// Statut Discord du bot : un statut par jour (cycle déterministe, minuit Europe/Paris), ou le statut forcé de
// data/status_override.json. Extrait de bridge.js sans changement de comportement.
const { ActivityType } = require('discord.js');
const config = require('./config');
const dataIo = require('./data_io');
const { PRESENCE_TZ, parisDateKey, parisDayNumber, msUntilNextParisMidnight, seededShuffle, pickOnlineStatus } = require('./paris_time');

const STATUSES_FILE = config.STATUSES_FILE;
const STATUS_OVERRIDE_FILE = config.STATUS_OVERRIDE_FILE;
const PRESENCE_SEED = 0xC0451A11;
const PRESENCE_TYPES = new Set(['Playing', 'Listening', 'Watching', 'Competing', 'Custom']);
const PRESENCE_LABELS = {
  Playing: 'Joue à',
  Listening: 'Écoute',
  Watching: 'Regarde',
  Competing: 'Participe à',
  Custom: 'Statut',
};

function createPresence({ client, log }) {
  let presenceTimer = null;

  function loadStatusList() {
    try {
      if (!dataIo.exists(STATUSES_FILE)) {
        log('warn: statuses.json missing');
        return [];
      }
      const doc = dataIo.readJson(STATUSES_FILE, { statuses: [] });
      const list = Array.isArray(doc.statuses) ? doc.statuses : [];
      return list
        .filter((s) => {
          if (!s || !PRESENCE_TYPES.has(s.type)) return false;
          const text = String(s.text || '').trim();
          return text.length > 0 && text.length <= 120;
        })
        .map((s) => ({ type: s.type, text: String(s.text).trim() }));
    } catch (err) {
      log(`warn: failed to read statuses.json: ${err.message}`);
      return [];
    }
  }

  function loadStatusOverride() {
    try {
      if (!dataIo.exists(STATUS_OVERRIDE_FILE)) return null;
      const doc = dataIo.readJson(STATUS_OVERRIDE_FILE, null);
      if (!doc || !String(doc.text || '').trim()) return null;
      const text = String(doc.text).trim().slice(0, 120);
      const type = PRESENCE_TYPES.has(doc.type) ? doc.type : 'Custom';
      if (doc.until) {
        const until = Date.parse(doc.until);
        if (!Number.isFinite(until)) {
          log(`warn: status_override.json has invalid until=${doc.until}`);
          return null;
        }
        if (until <= Date.now()) return null;
      }
      return { type, text, until: doc.until || null, override: true };
    } catch (err) {
      log(`warn: failed to read status_override.json: ${err.message}`);
      return null;
    }
  }

  function pickDailyEntry(now = new Date()) {
    const override = loadStatusOverride();
    if (override) return { ...override, index: null, total: null, date: parisDateKey(now) };
    const list = loadStatusList();
    if (!list.length) return null;
    const cycle = seededShuffle(list, PRESENCE_SEED);
    const dayNum = parisDayNumber(now);
    const index = ((dayNum % cycle.length) + cycle.length) % cycle.length;
    return { ...cycle[index], index, total: cycle.length, date: parisDateKey(now), override: false };
  }

  function toActivity(entry) {
    const type = ActivityType[entry.type] ?? ActivityType.Custom;
    if (type === ActivityType.Custom) {
      return { name: 'Custom Status', type, state: entry.text };
    }
    return { name: entry.text, type };
  }

  function describeActivity(activity) {
    if (!activity) return 'none';
    const typeName = ActivityType[activity.type] || String(activity.type);
    const text = activity.type === ActivityType.Custom ? (activity.state || activity.name) : activity.name;
    return `${typeName}:${text}`;
  }

  function apply(reason) {
    if (!client.user) return;
    const picked = pickDailyEntry();
    if (!picked) {
      log(`presence skip reason=${reason}: no statuses`);
      return;
    }
    const status = pickOnlineStatus(parisDayNumber());
    const activity = toActivity(picked);
    try {
      client.user.setPresence({ activities: [activity], status });
      const gw = client.user.presence?.activities?.[0];
      const label = PRESENCE_LABELS[picked.type] || picked.type;
      const src = picked.override
        ? `override until=${picked.until || 'until-removed'}`
        : `day=${picked.date} index=${picked.index + 1}/${picked.total}`;
      log(
        `presence set reason=${reason} ${src} status=${status} type=${picked.type} label="${label}" text=${JSON.stringify(picked.text)} gateway=${describeActivity(gw)}`,
      );
    } catch (err) {
      log(`presence error reason=${reason}: ${err.message}`);
    }
  }

  function arm() {
    if (presenceTimer) clearTimeout(presenceTimer);
    const delay = msUntilNextParisMidnight();
    const when = new Date(Date.now() + delay);
    presenceTimer = setTimeout(() => {
      try {
        apply('midnight');
      } catch (err) {
        log(`presence midnight error: ${err.message}`);
      }
      arm();
    }, delay);
    if (typeof presenceTimer.unref === 'function') presenceTimer.unref();
    log(`presence armed next_midnight=${parisDateKey(when)}T00:00:00 ${PRESENCE_TZ} in=${Math.round(delay / 1000)}s`);
  }

  function stop() {
    if (presenceTimer) {
      clearTimeout(presenceTimer);
      presenceTimer = null;
    }
  }

  return { apply, arm, stop };
}

module.exports = { createPresence };
