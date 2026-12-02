'use strict';

const MarkdownIt = require('markdown-it');

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true }).disable('image');
const MENTION = /^<@!?(\d{5,30})>/;
const SPOILER = '|'.charCodeAt(0);

markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
markdown.validateLink = (href) => {
  const url = URL.parse(href);
  return Boolean(url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password);
};

function mention(state, silent) {
  if (state.src[state.pos] !== '<') return false;
  const match = MENTION.exec(state.src.slice(state.pos, state.posMax));
  if (!match) return false;
  if (!silent) {
    const token = state.push('discord_mention', '', 0);
    token.content = match[1];
    token.meta = { inLink: state.linkLevel > 0 };
  }
  state.pos += match[0].length;
  return true;
}

function spoiler(state, silent) {
  if (silent || state.linkLevel || state.pos + 2 > state.posMax || !state.src.startsWith('||', state.pos)) return false;
  const { length } = state.scanDelims(state.pos, true);
  if (length !== 2) return false;
  state.push('text', '', 0).content = '||';
  state.delimiters.push({ marker: SPOILER, length: 0, token: state.tokens.length - 1, end: -1, open: true, close: true });
  state.pos += 2;
  return true;
}

function markSpoilers(tokens, delimiters) {
  for (const delimiter of delimiters) {
    if (delimiter.marker !== SPOILER || delimiter.end < 0) continue;
    const open = tokens[delimiter.token];
    const close = tokens[delimiters[delimiter.end].token];
    Object.assign(open, { type: 'discord_spoiler_open', tag: 'span', nesting: 1, content: '' });
    Object.assign(close, { type: 'discord_spoiler_close', tag: 'span', nesting: -1, content: '' });
  }
}

// The built-in text rule consumes pipes. Give the delimiter rule a chance to see them.
const readText = markdown.inline.ruler.getRules('').find((rule) => rule.name === 'text');
markdown.inline.ruler.at('text', (state, silent) => {
  const limit = state.posMax;
  const next = state.linkLevel ? -1 : state.src.indexOf('||', state.pos);
  if (next >= 0) state.posMax = Math.min(next, limit);
  const handled = readText(state, silent);
  state.posMax = limit;
  return handled;
});
markdown.inline.ruler.before('autolink', 'discord_mention', mention);
markdown.inline.ruler.before('strikethrough', 'discord_spoiler', spoiler);
markdown.inline.ruler2.after('balance_pairs', 'discord_spoiler', (state) => {
  markSpoilers(state.tokens, state.delimiters);
  for (const meta of state.tokens_meta) {
    if (meta?.delimiters) markSpoilers(state.tokens, meta.delimiters);
  }
});

function discordBlock(state, first, last, silent) {
  if (state.sCount[first] - state.blkIndent >= 4) return false;
  const start = state.bMarks[first] + state.tShift[first];
  const line = state.src.slice(start, state.eMarks[first]);
  const quote = line === '>>>' || line.startsWith('>>> ');
  if (!quote && !line.startsWith('-# ')) return false;
  if (silent) return true;

  if (quote) {
    state.push('blockquote_open', 'blockquote', 1).map = [first, last];
    const text = line.slice(4) + '\n' + state.getLines(first + 1, last, state.blkIndent, false);
    const quoted = new state.md.block.State(text, state.md, state.env, state.tokens);
    quoted.level = state.level;
    state.md.block.tokenize(quoted, 0, quoted.lineMax);
    state.push('blockquote_close', 'blockquote', -1);
    state.line = last;
    return true;
  }

  const paragraph = state.push('paragraph_open', 'p', 1);
  paragraph.map = [first, first + 1];
  paragraph.attrSet('class', 'md-subtext');
  const inline = state.push('inline', '', 0);
  inline.content = line.slice(3);
  inline.map = paragraph.map;
  inline.children = [];
  state.push('paragraph_close', 'p', -1);
  state.line = first + 1;
  return true;
}

markdown.block.ruler.before('blockquote', 'discord_block', discordBlock, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

markdown.renderer.rules.discord_mention = (tokens, index, options, { mentionFor, mentionNames }) => {
  const { content: id, meta } = tokens[index];
  const member = mentionFor?.(id, mentionNames?.get(id));
  const label = member?.name ? '@' + markdown.utils.escapeHtml(String(member.name)) : 'Membre';
  return member?.hasProfile && !meta.inLink ? `<a class="user-mention" href="/membres/${id}">${label}</a>` : label;
};
markdown.renderer.rules.discord_spoiler_open = () =>
  '<span class="md-spoiler"><button type="button" class="md-spoiler-toggle" data-md-spoiler aria-expanded="false">Afficher le spoiler</button><span hidden>';
markdown.renderer.rules.discord_spoiler_close = () => '</span></span>';
markdown.renderer.rules.strong_open = (tokens, index) => tokens[index].markup === '__' ? '<u>' : '<strong>';
markdown.renderer.rules.strong_close = (tokens, index) => tokens[index].markup === '__' ? '</u>' : '</strong>';
markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  tokens[index].attrSet('target', '_blank');
  tokens[index].attrSet('rel', 'noopener noreferrer');
  return renderer.renderToken(tokens, index, options);
};

function discordText(value, mentionFor, mentionNames) {
  return markdown.render(String(value ?? ''), { mentionFor, mentionNames }).trimEnd();
}

module.exports = { discordText };
