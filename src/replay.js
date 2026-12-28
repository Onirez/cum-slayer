'use strict';
// /replay numero : revoir une partie finie de mines, de pont de verre ou de Chaos, coup par coup (demandé par le créateur le
// 28 déc. 2026). Ici, l'affichage ; src/replay_log.js garde les parties.
const replayLog = require('./replay_log');
const usermem = require('./usermem');
const economy = require('./economy');
const mines = require('./mines');
const pont = require('./pont');
const chaos = require('./chaos');

const COMMAND_NAME = 'replay';
const BUTTON_RE = /^rp:(\d{1,9}):(\d{1,4}):[a-d]$/;
const HAND_SHOWN = 14;
const NAMES = { mines: '💣 Mines', pont: '🌉 Pont de verre', chaos: '🃏 Chaos' };
const { fmt } = economy;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '±0');
const stakeLine = (r) => `<@${r.u}> · mise **${fmt(r.b)}** ${economy.UNIT}`;

// Nombre de vues : le départ, une par coup, et pour mines et pont la fin dévoilée.
const length = (r) => (r.g === 'chaos' ? r.frames.length : (r.g === 'mines' ? r.picks.length : r.steps.length) + 2);

function minesView(r, step) {
  const end = step === length(r) - 1;
  const seen = r.picks.slice(0, step);
  const board = new Set(r.board);
  const cell = (i) => {
    if (end && i === r.hit) return '💥';
    if (seen.includes(i)) return '💎';
    if (end && board.has(i)) return '💣';
    return '⬛';
  };
  const rows = [];
  for (let at = 0; at < mines.CELLS; at += mines.COLS) rows.push(Array.from({ length: mines.COLS }, (_, c) => cell(at + c)).join(''));
  const said = end ? `**Fin** · ${r.o === 'boom' ? 'une mine' : 'encaissé'} · **${signed(r.p - r.b)}** ${economy.UNIT}`
    : step ? `Case ${step} sur ${r.picks.length} · ×${String(mines.multiplier(r.mines, step)).replace('.', ',')}` : 'Départ';
  return [stakeLine(r), `${r.mines} mine${r.mines > 1 ? 's' : ''}`, '', rows.join('\n'), '', said];
}
function pontView(r, step) {
  const end = step === length(r) - 1;
  const g = { state: end ? 'done' : 'playing', steps: r.steps.slice(0, step), solid: r.solid, result: { fell: r.fell } };
  const said = end ? `**Fin** · ${r.o === 'fall' ? 'la vitre casse' : r.o === 'cross' ? 'pont traversé' : 'encaissé'} · **${signed(r.p - r.b)}** ${economy.UNIT}`
    : step ? `Rangée ${step} sur ${r.steps.length}` : 'Départ';
  return [stakeLine(r), '', pont.bridge(g), '', said];
}
function chaosView(r, step) {
  const f = r.frames[step];
  const hands = f.h.map(([id, cards]) => `<@${id}> (${cards.length})\n${cards.slice(0, HAND_SHOWN).map(chaos.icon).join(' ') || '🏁'}${cards.length > HAND_SHOWN ? ` +${cards.length - HAND_SHOWN}` : ''}`);
  const end = step === r.frames.length - 1;
  return [
    r.stake ? `Mise **${fmt(r.stake)}** ${economy.UNIT} chacun` : 'Partie pour le fun',
    `${f.c ? `Sur la table : ${chaos.icon(f.c)} **${chaos.label(f.c)}**` : ''}`,
    f.s ? `-# ${f.s}` : null, '',
    ...hands, '',
    end && r.winner ? `🏆 <@${r.winner}> gagne${r.pot ? ` **${fmt(r.pot)}** ${economy.UNIT}` : ''}` : `Coup ${step} sur ${r.frames.length - 1}`,
  ];
}
const VIEWS = { mines: minesView, pont: pontView, chaos: chaosView };

// Les parties d'un membre en opt-out ne se revoient que par ses joueurs.
function visible(r, viewer) {
  const players = r.g === 'chaos' ? r.players : [r.u];
  if (players.includes(viewer)) return true;
  const hidden = usermem.loadOptoutFresh();
  return !players.some((id) => hidden.has(id));
}

// null : numéro inconnu, partie oubliée ou privée.
function message(n, viewer, step = 0) {
  const r = replayLog.get(n);
  if (!r || !VIEWS[r.g] || !visible(r, viewer)) return null;
  const total = length(r);
  const at = Math.max(0, Math.min(total - 1, step));
  const button = (emoji, to, slot, off) => ({ type: 2, style: 2, emoji: { name: emoji }, custom_id: `rp:${n}:${Math.max(0, Math.min(total - 1, to))}:${slot}`, disabled: off });
  return {
    content: '',
    embeds: [{
      color: 0x8b5cf6,
      title: `${NAMES[r.g]} · replay n° ${n}`,
      description: VIEWS[r.g](r, at).filter((l) => l !== null).join('\n').slice(0, 4096),
      timestamp: new Date(r.t).toISOString(),
    }],
    components: [{ type: 1, components: [
      button('⏮️', 0, 'a', at === 0), button('◀️', at - 1, 'b', at === 0),
      button('▶️', at + 1, 'c', at === total - 1), button('⏭️', total - 1, 'd', at === total - 1),
    ] }],
    allowed_mentions: { parse: [] },
  };
}

function commandPayload() {
  return {
    name: COMMAND_NAME,
    description: 'Revoir une partie de mines, de pont ou de Chaos, coup par coup',
    dm_permission: false,
    options: [{ type: 4, name: 'numero', description: 'Le numéro affiché à la fin de la partie', required: true, min_value: 1, max_value: 999_999_999 }],
  };
}

module.exports = { COMMAND_NAME, BUTTON_RE, message, commandPayload };
