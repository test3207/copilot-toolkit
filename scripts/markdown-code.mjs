// markdown-code.mjs -- find fenced code blocks, inline code spans and HTML comments.
//
// pr-review-assemble.mjs lint (Step 9.1b) and lint-links.mjs skip code and HTML comments when they
// look for Markdown links. lint-recipes.mjs checks shell fences; the digest of earlier PR comments
// (rest-common.mjs, pr-review Step 2) preserves the code it finds here. pr-review-assemble.mjs
// patterns (Step 5) reads a provider's auto-link table outside code and comments, with its cells.
//
// It follows CommonMark and GFM line by line, without parsing containers:
//   - A fence is a run of three or more backticks or tildes, at any indent or right after a list
//     marker (- ```js). A backtick fence's info string cannot hold a backtick, so ```x``` on one line
//     is inline code. The fence closes at a run of the same character, at least as long, with only
//     blanks around it. A fence opened on a list item's first line also ends with that item: at the
//     first non-blank line indented less than the item's content (a tab stops every four columns).
//     A fence that never closes runs to the end.
//   - A code span opens at a backtick run that no backslash escapes and closes at the next run of the
//     same length; a run with no closer is literal. Inside a span, backslashes are literal.
//   - A span can wrap within its block. A blank line (also > alone, in a quote) or a fence ends a
//     block. A list item or an HTML block that can interrupt a paragraph (<details>, </div>, <!--, but
//     not <br> or an autolink) begins a new block, and so does a block quote line unless the block
//     began with one. An HTML block that ends at a marker (<pre>, <script>, <style>, <!--, <?, <!X,
//     <![CDATA[) runs to the line that holds it, blank and fence lines included. An ATX heading,
//     setext underline, thematic break or table row is a block of one line; GitHub splits a table
//     row at each unescaped pipe before it reads code spans, so each cell is read alone.
//   - An inline comment needs a closer in its block or cell. Only a comment that opens an HTML
//     block can run to EOF. Comment markers in code, HTML attributes, link destinations and titles are literal.
//   Not read: indented code blocks, a fence inside a block quote, the blocks inside a quote or inside an
//   HTML block that ends at a blank line (<details>), table rows without a leading pipe, a fence opened
//   on a later line of a list item that never closes, and an HTML block in a list item that runs past
//   the item to its end marker.
//
// scanMarkdown(lines), for the lines of one document (a trailing \r on a line is fine), returns
//   prose       '' for each fenced block line, fences included. Elsewhere, HTML comments and code
//               spans are replaced with spaces, preserving offsets and line breaks. With the
//               option maskComments: false, comments are left as written and only code is masked.
//   fenceStart  for each line, the index of the opening fence of the fenced block that holds it, or -1.
//   blocks      the { first, last } line ranges of the prose blocks, in order. Fenced blocks, and
//               blank lines outside an HTML block that ends at a marker, belong to none.
//   fences      the { start, last, info, closed } of the fenced blocks, in order. start is the index of
//               the opening fence line, last the index of the last line the fence holds: its closing
//               fence, the last line before its list item ended it, or the document's last line. info
//               is the opening line after the fence run, trimmed, with no escape or entity decoded.
//               closed is true only when a closing fence ended it.
//
// firstCodeSpan(text), for one line of inline text such as a table cell, returns the content of its
// first code span by the rules above (a backtick in an HTML comment opens none), with one leading and
// one trailing space removed when both are there and the content is not all spaces, or null when the
// text has no code span.
//
// tableRow matches a line that is a table row (one with a leading pipe), and tableCells(text) splits
// one at each unescaped pipe, as GitHub does before it reads code spans. Cells keep their blanks,
// their \| escapes, and the empty strings before a leading and after a trailing pipe.

const fenceOpener = /^(?:(\s*(?:[-*+]|\d+[.)])\s+)|\s*)(`{3,}(?=[^`]*$)|~{3,})/;
const fenceCloser = /^\s*(`{3,}|~{3,})\s*$/;
const blankLine = /^[\s>]*$/;
export const tableRow = /^\s*\|/;
export const tableCells = (text) => text.split(/(?<!\\)\|/);
const oneLineBlock = /^\s*(?:#{1,6}(?:\s|$)|=+\s*$|-+\s*$|([-*_])(?:\s*\1){2,}\s*$)/;
const blockQuote = /^\s*>/;
const listItem = /^\s*(?:[-*+]|\d+[.)])\s/;
// The GFM HTML blocks that can interrupt a paragraph: types 1 to 5, each with the marker that ends
// it, and type 6. Any other tag, such as <br> or <version>, and an autolink are inline.
const commentBlock = /^\s*<!--/;
const rawHtmlBlocks = [
  [/^\s*<(?:script|pre|style)(?:[\s>]|$)/i, /<\/(?:script|pre|style)>/i],
  [commentBlock, /-->/],
  [/^\s*<\?/, /\?>/],
  [/^\s*<!\[CDATA\[/, /\]\]>/],
  [/^\s*<![A-Z]/, />/],
];
const htmlBlockTags = 'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
const htmlBlock = new RegExp(String.raw`^\s*<\/?(?:${htmlBlockTags})(?:[\s>]|\/>|$)`, 'i');
const rawHtmlEnd = (line) => rawHtmlBlocks.find(([start]) => start.test(line))?.[1] ?? null;
// The column a run of leading blanks reaches, with tab stops of four.
const column = (blanks) => [...blanks].reduce((at, ch) => (ch === '\t' ? at + 4 - (at % 4) : at + 1), 0);

// The index of the first backtick run of exactly length at or after from, or -1. A length with no such
// run after one position has none after any later position either, so unclosed remembers it.
function closingRun(text, from, length, unclosed) {
  if (unclosed.has(length)) return -1;
  const runs = /`+/g;
  runs.lastIndex = from;
  for (let run = runs.exec(text); run; run = runs.exec(text)) {
    if (run[0].length === length) return run.index;
  }
  unclosed.add(length);
  return -1;
}

const htmlTag = /<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/y;
const linkDestination = /\]\(\s*(?:<[^>\n]*>|(?:[^\s()\\]|\\.|\([^()]*\))*)(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?\s*\)/y;
const mask = (text) => text.replace(/[^\r\n]/g, ' ');

function scanInline(text, maskComments, blockComment = false) {
  let out = '';
  let i = 0;
  let openLabels = 0;
  const unclosed = new Set();
  while (i < text.length) {
    if (text.startsWith('<!--', i)) {
      const close = text.indexOf('-->', i + 2);
      if (close !== -1 || blockComment) {
        const end = close === -1 ? text.length : close + 3;
        const comment = text.slice(i, end);
        out += maskComments ? mask(comment) : comment;
        i = end;
        blockComment = false;
        continue;
      }
    }
    let token = text[i] === '<' ? htmlTag : null;
    if (text[i] === '[') openLabels++;
    if (text[i] === ']' && openLabels > 0) {
      openLabels--;
      token = linkDestination;
    }
    if (token) {
      token.lastIndex = i;
      const literal = token.exec(text);
      if (literal) { out += literal[0]; i = token.lastIndex; continue; }
    }
    if (text[i] !== '`') {
      const literal = text.slice(i, i + (text[i] === '\\' ? 2 : 1));
      out += literal;
      i += literal.length;
      continue;
    }
    let end = i;
    while (text[end] === '`') end++;
    const length = end - i;
    const close = closingRun(text, end, length, unclosed);
    if (close === -1) { out += text.slice(i, end); i = end; continue; }
    out += mask(text.slice(i, close + length));
    i = close + length;
  }
  return out;
}

function endBlock(block, lines, prose, blocks, maskComments) {
  if (!block) return;
  blocks.push(block);
  const { first, last } = block;
  const text = lines.slice(first, last + 1).join('\n');
  const scanned = first === last && tableRow.test(text)
    ? tableCells(text).map((cell) => scanInline(cell, maskComments)).join('|')
    : scanInline(text, maskComments, commentBlock.test(text));
  scanned.split('\n').forEach((value, k) => { prose[first + k] = value; });
}

// scanInline masks only the code spans when comments are kept, and each span starts with its opening
// run, so the first masked backtick opens the first span.
export function firstCodeSpan(text) {
  const masked = scanInline(text, false);
  let open = 0;
  while (open < text.length && !(text[open] === '`' && masked[open] === ' ')) open++;
  if (open === text.length) return null;
  let end = open;
  while (text[end] === '`') end++;
  const content = text.slice(end, closingRun(text, end, end - open, new Set()));
  return /^ [^]* $/.test(content) && /[^ ]/.test(content) ? content.slice(1, -1) : content;
}

function addFenceLine(fence, line, index, prose, fenceStart) {
  const { record, run } = fence;
  fenceStart[index] = record.start;
  prose[index] = '';
  record.last = index;
  const closer = fenceCloser.exec(line);
  if (closer && closer[1][0] === run[0] && closer[1].length >= run.length) {
    record.closed = true;
    return null;
  }
  return fence;
}

export function scanMarkdown(lines, { maskComments = true } = {}) {
  const prose = [...lines];
  const fenceStart = lines.map(() => -1);
  const blocks = [];
  const fences = [];
  let fence = null;
  let block = null;
  // The end marker of the raw HTML block (types 1 to 5) being read, or null.
  let rawEnd = null;
  const flush = () => {
    endBlock(block, lines, prose, blocks, maskComments);
    block = rawEnd = null;
  };
  lines.forEach((line, index) => {
    if (rawEnd) {
      block.last = index;
      if (rawEnd.test(line)) flush();
      return;
    }
    if (fence?.itemColumn && line.trim() && column(/^\s*/.exec(line)[0]) < fence.itemColumn) fence = null;
    if (fence) {
      fence = addFenceLine(fence, line, index, prose, fenceStart);
      return;
    }
    const oneLine = tableRow.test(line) || oneLineBlock.test(line);
    const htmlEnd = rawHtmlEnd(line);
    const opener = fenceOpener.exec(line);
    const continues = block && !opener && !blankLine.test(line) && !oneLine && !htmlEnd
      && (blockQuote.test(line) ? blockQuote.test(lines[block.first]) : !listItem.test(line) && !htmlBlock.test(line));
    if (continues) { block.last = index; return; }
    flush();
    if (opener) {
      const record = { start: index, last: index, info: line.slice(opener[0].length).trim(), closed: false };
      fences.push(record);
      fence = { run: opener[2], itemColumn: column(opener[1] ?? ''), record };
      fenceStart[index] = index;
      prose[index] = '';
      return;
    }
    if (blankLine.test(line)) return;
    block = { first: index, last: index };
    rawEnd = htmlEnd;
    if (oneLine || rawEnd?.test(line)) flush();
  });
  flush();
  return { prose, fenceStart, blocks, fences };
}
