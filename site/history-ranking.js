'use strict';

// Independent index. Store per-channel totals and only 30 days of timestamps.
// This never writes the bot's memory files or stores message bodies.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const { MessageType } = require('discord.js');
const { discoverTargets, pageMessages, authorName } = require('../src/full_count');

const DAY = 86_400_000;
const SYNC_MS = 10 * 60_000;
// Les fils archivés changent peu : leur liste (3 appels par salon texte) n'est redemandée qu'une fois par heure.
const ARCHIVED_LIST_MS = 60 * 60_000;
const DIGITS = /^\d{5,30}$/;

function discordHistoryApi(rest) {
  return async (resource) => {
    const [route, query] = resource.split('?');
    await delay(120);
    try {
      const data = await rest.get(route, { query: new URLSearchParams(query) });
      return { ok: true, status: 200, data };
    } catch (error) {
      if (error.status === 403 || error.status === 404) return { ok: false, status: error.status };
      if (error.code === 50024) return { ok: false, status: 403 }; // Channel type doesn't support this endpoint.
      // Don't let an incomplete discovery replace the set of indexed channels.
      throw new Error('Discord history request failed', { cause: error });
    }
  };
}

function createHistoryRanking({ file, guildId, api, log = () => {}, now = Date.now }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA cache_size = -4096; PRAGMA temp_store = FILE;' +
    'CREATE TABLE IF NOT EXISTS channels (' +
      'id TEXT PRIMARY KEY, name TEXT NOT NULL, type INTEGER NOT NULL, parent_id TEXT,' +
      'present INTEGER NOT NULL DEFAULT 1, readable INTEGER NOT NULL DEFAULT 0,' +
      'head TEXT, cursor TEXT, pending_head TEXT, scanned_archive TEXT);' +
    'CREATE TABLE IF NOT EXISTS authors (id TEXT PRIMARY KEY, name TEXT NOT NULL, bot INTEGER NOT NULL, at INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS totals (channel TEXT, author TEXT, count INTEGER NOT NULL, PRIMARY KEY (channel, author)) WITHOUT ROWID;' +
    'CREATE TABLE IF NOT EXISTS recent (channel TEXT NOT NULL, author TEXT NOT NULL, at INTEGER NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS recent_at ON recent (at);' +
    'CREATE TABLE IF NOT EXISTS sync (id INTEGER PRIMARY KEY CHECK (id = 1), updated_at INTEGER NOT NULL);'
  );
  const targetUpsert = db.prepare(
    'INSERT INTO channels (id, name, type, parent_id) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, parent_id = excluded.parent_id, present = 1'
  );
  const targetRead = db.prepare('SELECT head, cursor, pending_head, readable, scanned_archive FROM channels WHERE id = ?');
  const targetSave = db.prepare('UPDATE channels SET head = ?, cursor = ?, pending_head = ?, scanned_archive = ?, readable = 1 WHERE id = ?');
  const targetHide = db.prepare('UPDATE channels SET readable = 0 WHERE id = ?');
  const authorUpsert = db.prepare(
    'INSERT INTO authors VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, bot = excluded.bot, at = excluded.at WHERE excluded.at >= authors.at'
  );
  const countUpsert = db.prepare('INSERT INTO totals VALUES (?, ?, ?) ON CONFLICT(channel, author) DO UPDATE SET count = count + excluded.count');
  const insertRecent = db.prepare('INSERT INTO recent VALUES (?, ?, ?)');
  const pruneRecent = db.prepare('DELETE FROM recent WHERE at < ?');
  const saveSync = db.prepare('INSERT INTO sync VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at');
  const invalidateSync = db.prepare('DELETE FROM sync WHERE id = 1');
  const readSync = db.prepare('SELECT updated_at FROM sync WHERE id = 1');
  const readChannels = db.prepare('SELECT id, name, type, parent_id FROM channels WHERE present = 1 AND readable = 1');
  const readTotals = db.prepare(
    'SELECT t.channel, t.author, t.count, a.name, a.bot FROM totals t JOIN authors a ON a.id = t.author ' +
    'WHERE t.channel IN (SELECT value FROM json_each(?))'
  );
  const readRecent = db.prepare(
    'SELECT r.channel, r.author, COUNT(*) AS count, a.name, a.bot FROM recent r JOIN authors a ON a.id = r.author ' +
    'WHERE r.at >= ? AND r.at <= ? AND r.channel IN (SELECT value FROM json_each(?)) GROUP BY r.channel, r.author'
  );

  let inFlight;
  let archivedListedAt = -Infinity;
  let reads = 0; // salons lus pendant la synchro en cours (journal)

  function transaction(apply) {
    db.exec('BEGIN');
    try {
      apply();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  // Old indexes may have published a date alongside partially updated totals.
  // Revalidate them on the next scan while keeping all counts and cursors.
  if (db.prepare('PRAGMA user_version').get().user_version === 0) {
    transaction(() => {
      invalidateSync.run();
      db.exec('PRAGMA user_version = 1');
    });
  }

  async function scanChannel({ id: channel, archivedAt = null, lastMessageId = null }, cutoff) {
    const state = targetRead.get(channel);
    if (archivedAt && state.readable && !state.cursor && archivedAt === state.scanned_archive) return;
    // Aucun message depuis la synchro précédente (le dernier message du salon est déjà compté) : rien à lire.
    if (lastMessageId && DIGITS.test(String(lastMessageId)) && state.readable && !state.cursor && state.head
      && BigInt(lastMessageId) <= BigInt(state.head)) return;
    const head = state.head ? BigInt(state.head) : null;
    let pendingHead = state.pending_head;
    let cursor = state.cursor;
    reads += 1;

    const result = await pageMessages(api, channel, (messages, hasMore) => {
      if (messages.some((msg) => !DIGITS.test(String(msg?.id)))) throw new Error('invalid Discord message ID');
      const oldest = messages.at(-1)?.id;
      if (oldest && cursor && BigInt(oldest) >= BigInt(cursor)) throw new Error('Discord history cursor did not advance');
      pendingHead ||= messages[0]?.id || null;
      const more = hasMore && (head === null || BigInt(oldest) > head);
      const counts = new Map();
      transaction(() => {
        for (const msg of messages) {
          if (head !== null && BigInt(msg.id) <= head) break;
          if (msg.type === MessageType.ThreadStarterMessage) continue;
          const author = String(msg.author?.id || msg.webhook_id || '');
          if (!DIGITS.test(author)) continue;
          const at = Date.parse(msg.timestamp);
          if (!Number.isFinite(at)) throw new Error('invalid Discord message timestamp');
          const previous = counts.get(author);
          if (previous) previous.count++;
          else counts.set(author, { count: 1, at, name: authorName(msg.author), bot: Number(Boolean(msg.author?.bot || msg.webhook_id)) });
          if (at >= cutoff) insertRecent.run(channel, author, at);
        }
        for (const [author, entry] of counts) {
          authorUpsert.run(author, entry.name, entry.bot, entry.at);
          countUpsert.run(channel, author, entry.count);
        }
        // The increment and cursor commit together, including during initial backfill.
        if (more) targetSave.run(state.head, oldest, pendingHead, state.scanned_archive, channel);
        else targetSave.run(pendingHead || state.head, null, null, state.cursor ? null : archivedAt, channel);
      });
      cursor = more ? oldest : null;
      return cursor !== null;
    }, cursor);

    if (result.noAccess || result.missing) targetHide.run(channel);
    else if (!result.ok) throw new Error('invalid Discord history response');
    // Finish a resumed batch before looking for messages above its saved head.
    else if (state.cursor) await scanChannel({ id: channel, archivedAt }, cutoff);
  }

  async function sync() {
    // Capture the lower bound once so a long first pass doesn't lose recent data.
    const startedAt = now();
    const cutoff = startedAt - 30 * DAY;
    const listArchived = startedAt - archivedListedAt >= ARCHIVED_LIST_MS;
    reads = 0;
    const { targets } = await discoverTargets(api, guildId, log, { archived: listArchived });
    const channels = targets.filter((target) => !target.skipMessages && DIGITS.test(target.id));
    transaction(() => {
      // Publish again only once every channel has been scanned successfully.
      invalidateSync.run();
      // Sans la liste des fils archivés, les fils déjà connus restent affichés jusqu'à la prochaine liste complète.
      db.exec(listArchived ? 'UPDATE channels SET present = 0' : 'UPDATE channels SET present = 0 WHERE type NOT IN (10, 11, 12)');
      for (const target of channels) targetUpsert.run(target.id, target.name, target.type, target.parentId || null);
    });
    for (const channel of channels) await scanChannel(channel, cutoff);
    const at = now();
    transaction(() => {
      pruneRecent.run(at - 30 * DAY);
      saveSync.run(at);
    });
    if (listArchived) archivedListedAt = startedAt;
    log(`site ranking history synchronized channels=${channels.length} read=${reads} archived=${listArchived ? 'listed' : 'kept'}`);
  }

  function refresh() {
    inFlight ||= sync().finally(() => { inFlight = null; });
    return inFlight;
  }

  function start(isReady) {
    async function tick() {
      const ready = isReady();
      let next = ready ? SYNC_MS : 30_000;
      try {
        if (ready) {
          const firstPass = !readSync.get();
          await refresh();
          if (firstPass) next = 30_000;
        }
      } catch {
        log('site ranking history synchronization failed, retry scheduled');
      } finally {
        setTimeout(tick, next).unref();
      }
    }
    setTimeout(tick, 5_000).unref();
  }

  function leaderboard(period, canRead, optout) {
    const updatedAt = readSync.get()?.updated_at ?? null;
    if (updatedAt === null) return null;
    const channels = new Map();
    for (const target of readChannels.iterate()) {
      if (canRead(target.id, { parentId: target.parent_id, type: target.type })) channels.set(target.id, target.name);
    }
    const selected = JSON.stringify([...channels.keys()]);
    const days = period === '7j' ? 7 : 30;
    const data = period === 'tout'
      ? readTotals.iterate(selected)
      : readRecent.iterate(updatedAt - days * DAY, updatedAt, selected);
    const rows = new Map();
    for (const { channel, author, count, name, bot } of data) {
      if (optout.has(author)) continue;
      const row = rows.get(author) || { id: author, name, bot: Boolean(bot), count: 0, top_channel: null, channelCount: 0 };
      row.count += count;
      if (count > row.channelCount) {
        row.channelCount = count;
        row.top_channel = '#' + channels.get(channel);
      }
      rows.set(author, row);
    }
    return {
      updatedAt,
      rows: [...rows.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'fr')).slice(0, 25),
    };
  }

  return { start, refresh, leaderboard, close: () => db.close() };
}

module.exports = { createHistoryRanking, discordHistoryApi };
