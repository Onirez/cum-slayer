'use strict';
// Sondages : lecture (poll, reactions) dans le payload et context.sh, annotation d'un message vide,
// actions de lecture poll_info / poll_voters, et absence de toute action de vote. Hors ligne.
const assert = require('assert');
const { Collection } = require('@discordjs/collection');
const poll = require('../src/poll');
const images = require('../src/images');
const mod = require('../src/mod');

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log(`PASS ${m}`); };

const NOW = Date.parse('2026-12-12T17:00:00Z');
// JSON brut de l'API (message récupéré par REST)
const rawMsg = {
  id: '1581349275517067416',
  content: '',
  poll: {
    question: { text: 'Gislain garde-t-il son trône de Roi du 67 ?' },
    answers: [
      { answer_id: 1, poll_media: { text: 'Oui, vive le Roi du 67' } },
      { answer_id: 2, poll_media: { text: 'Non, destitution immédiate', emoji: { name: '🔥' } } },
      { answer_id: 3, poll_media: { text: '@everyone le trône aux IA', emoji: { id: '123456789012345678', name: 'couronne', animated: true } } },
    ],
    expiry: '2026-12-13T16:37:27.326304+00:00',
    allow_multiselect: false,
    layout_type: 1,
    results: { answer_counts: [{ id: 1, count: 3, me_voted: false }], is_finalized: false },
  },
};
const p = poll.collectPoll(rawMsg, { now: NOW });
ok(p.question === 'Gislain garde-t-il son trône de Roi du 67 ?', 'question lue');
ok(p.answers.length === 3 && p.answers[0].id === 1 && p.answers[0].votes === 3, 'option 1 : 3 votes');
ok(p.answers[1].votes === 0 && p.answers[2].votes === 0, 'option absente de answer_counts = 0 vote');
ok(p.answers[1].emoji === '🔥' && p.answers[2].emoji === '<a:couronne:123456789012345678>', 'emoji unicode et personnalisé');
ok(p.total_votes === 3 && p.allow_multiselect === false && p.finalized === false && p.ended === false, 'total, multiselect, finalized, ended');
ok(p.expiry === '2026-12-13T16:37:27.326Z', 'expiry en ISO');
ok(!/@everyone/.test(p.answers[2].text), '@everyone neutralisé dans une option');
ok(poll.collectPoll(rawMsg, { now: Date.parse('2026-12-14T00:00:00Z') }).ended === true, 'sondage expiré = ended');

// sans results : votes inconnus (null), jamais inventés
const noRes = poll.collectPoll({ poll: { question: { text: 'Q' }, answers: [{ answer_id: 1, poll_media: { text: 'A' } }], expiry: null } }, { now: NOW });
ok(noRes.answers[0].votes === null && noRes.total_votes === null, 'pas de results : votes null');

// objet discord.js (Poll avec Collection)
const djsMsg = {
  id: '2',
  content: '',
  poll: {
    question: { text: 'Pizza ?' },
    answers: new Collection([[1, { id: 1, text: 'Oui', emoji: null, voteCount: 5 }], [2, { id: 2, text: 'Non', emoji: { name: '❌' }, voteCount: 2 }]]),
    allowMultiselect: true,
    expiresTimestamp: NOW + 3600_000,
    resultsFinalized: false,
  },
};
const d = poll.collectPoll(djsMsg, { now: NOW });
ok(d.answers[1].votes === 2 && d.total_votes === 7 && d.allow_multiselect === true && d.ended === false, 'Poll discord.js (Collection, voteCount)');
const done = poll.collectPoll({ poll: { ...djsMsg.poll, resultsFinalized: true } }, { now: NOW });
ok(done.finalized === true && done.ended === true, 'finalized implique ended');

// payload : withMedia ajoute poll, et annote un message vide
const item = images.withMedia({ content: images.annotateEmptyContent('', rawMsg) }, rawMsg, true);
ok(item.poll && item.poll.answers.length === 3, 'withMedia expose poll');
ok(item.content.startsWith('[sondage ') && item.content.includes('1) Oui, vive le Roi du 67 (3)'), 'content vide annoté avec le sondage');
ok(images.annotateEmptyContent('salut', rawMsg) === 'salut', 'le texte existant n\'est pas remplacé');
const plain = images.withMedia({}, { id: '9', content: 'x' }, true);
ok(!('poll' in plain) && !('reactions' in plain), 'message sans sondage : aucun champ ajouté');

// réactions (sondage à réactions), API brute et discord.js
const reacted = images.withMedia({}, { id: '3', content: 'vote', reactions: [{ emoji: { name: '👍' }, count: 4, me: false }, { emoji: { id: '5', name: 'x' }, count: 1, me: true }] }, true);
ok(reacted.reactions.length === 2 && reacted.reactions[0].emoji === '👍' && reacted.reactions[0].count === 4 && reacted.reactions[1].me === true && reacted.reactions[1].emoji === '<:x:5>', 'reactions brutes');
const djsReact = poll.collectReactions({ reactions: { cache: new Collection([['a', { emoji: { name: '🎉' }, count: 2, me: false }]]) } });
ok(djsReact.length === 1 && djsReact[0].emoji === '🎉', 'reactions discord.js');

// actions : lecture seulement, aucun vote
ok(mod.classify('poll_info') === 'read' && mod.classify('poll_voters') === 'read', 'poll_info et poll_voters sont des lectures');
ok(mod.classify('poll_vote') === null && mod.classify('vote') === null && !mod.handlers.poll_vote && !mod.handlers.vote, 'aucune action de vote (Discord l\'interdit aux bots)');
(async () => {
  await assert.rejects(() => mod.handlers.poll_voters({ channel_id: 'abc', message_id: '1' }), /Discord ID/, 'poll_voters refuse un channel_id invalide');
  pass++; console.log('PASS poll_voters valide channel_id');
  console.log(`\n${pass} checks ok`);
})().catch((e) => { console.error(e); process.exit(1); });
