'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SOURCES = new Set(['discord', 'openrouter', 'grok', 'tool']);

function optionalText(value) {
  return typeof value === 'string' && value !== '' ? value : null;
}

function optionalCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function memoryStore() {
  const entries = new Map();
  return {
    get(id) {
      const current = entries.get(id);
      return current ? { ...current } : null;
    },
    save(id, entry) {
      const current = entries.get(id);
      if (!current || (current.channelId === entry.channelId && (
        (current.source === 'discord' && entry.source !== 'discord')
        || (current.source === 'tool' && entry.source === 'grok')
      ))) {
        entries.set(id, entry);
      }
    },
  };
}

function sqliteStore(file) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS model_provenance (
      id TEXT PRIMARY KEY NOT NULL,
      channelId TEXT NOT NULL,
      source TEXT NOT NULL,
      requestedModel TEXT,
      model TEXT,
      provider TEXT,
      inputTokens INTEGER,
      outputTokens INTEGER,
      route TEXT,
      createdAt INTEGER NOT NULL
    );
  `);
  const find = db.prepare(`
    SELECT channelId, source, requestedModel, model, provider, inputTokens, outputTokens, route, createdAt
    FROM model_provenance WHERE id = ?
  `);
  const save = db.prepare(`
    INSERT INTO model_provenance (id, channelId, source, requestedModel, model, provider, inputTokens, outputTokens, route, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      source = excluded.source, requestedModel = excluded.requestedModel, model = excluded.model,
      provider = excluded.provider, inputTokens = excluded.inputTokens, outputTokens = excluded.outputTokens,
      route = excluded.route, createdAt = excluded.createdAt
    WHERE model_provenance.channelId = excluded.channelId
      AND ((model_provenance.source = 'discord' AND excluded.source <> 'discord')
        OR (model_provenance.source = 'tool' AND excluded.source = 'grok'))
  `);
  return {
    get(id) {
      const current = find.get(id);
      return current ? { ...current } : null;
    },
    save(id, entry) {
      save.run(id, entry.channelId, entry.source, entry.requestedModel, entry.model,
        entry.provider, entry.inputTokens, entry.outputTokens, entry.route, entry.createdAt);
    },
    close() { db.close(); },
  };
}

function createModelProvenanceStore({ file } = {}) {
  const store = file ? sqliteStore(file) : memoryStore();
  return {
    get(id) {
      return typeof id === 'string' && id ? store.get(id) : null;
    },
    save(id, entry) {
      if (typeof id !== 'string' || !id || typeof entry?.channelId !== 'string' || !entry.channelId
        || !SOURCES.has(entry.source)) return;
      store.save(id, {
        channelId: entry.channelId,
        source: entry.source,
        requestedModel: optionalText(entry.requestedModel),
        model: optionalText(entry.model),
        provider: optionalText(entry.provider),
        inputTokens: optionalCount(entry.inputTokens),
        outputTokens: optionalCount(entry.outputTokens),
        route: optionalText(entry.route),
        createdAt: Number.isSafeInteger(entry.createdAt) ? entry.createdAt : Date.now(),
      });
    },
    close() { store.close?.(); },
  };
}

module.exports = { createModelProvenanceStore };
