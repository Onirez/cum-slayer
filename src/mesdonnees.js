'use strict';
// /mesdonnees : chacun récupère, en privé, ce que le bot a enregistré sur lui (messages gardés + notes + statut opt-out).
// Aucune donnée d'un autre membre, réponse éphémère, aucun DM.
const userMem = require('./usermem');

const COMMAND_NAME = 'mesdonnees';
const COOLDOWN_MS = 60_000;
const MAX_BYTES = 8 * 1024 * 1024; // sous la limite Discord de 10 Mio par fichier

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Recevoir en privé les données que le bot a enregistrées sur toi',
    dm_permission: false,
  };
}

// Retourne null si rien n'est stocké, sinon { json, entries, notes, truncated }.
function buildExport(userId, { now = Date.now(), maxBytes = MAX_BYTES } = {}) {
  const id = userMem.assertId(userId);
  let entries = userMem.readLog(id);
  const notes = userMem.readNotes(id).notes;
  const optout = userMem.isOptedOut(id);
  if (!entries.length && !notes.length && !optout) return null;
  const doc = () => ({
    exporte_le: new Date(now).toISOString(),
    utilisateur: id,
    opt_out: optout,
    notes,
    messages: entries,
  });
  let json = JSON.stringify(doc(), null, 2);
  let truncated = 0;
  // Trop gros : on garde les messages les plus récents.
  while (Buffer.byteLength(json) > maxBytes && entries.length > 1) {
    const drop = Math.ceil(entries.length / 4);
    entries = entries.slice(drop);
    truncated += drop;
    json = JSON.stringify(doc(), null, 2);
  }
  return { json, entries: entries.length, notes: notes.length, truncated };
}

module.exports = { COMMAND_NAME, COOLDOWN_MS, MAX_BYTES, commandPayload, buildExport };
