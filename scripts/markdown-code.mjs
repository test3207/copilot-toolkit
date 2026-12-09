// markdown-code.mjs -- where a Markdown document holds code: fenced code blocks and inline code spans.
//
// Three gates read code here: pr-review-assemble.mjs lint (Step 9.1b) and lint-links.mjs skip it when
// they look for links, and lint-recipes.mjs checks the shell fences. A fix to how fences, code spans or
// blocks are read lands in all three gates at once. The digest of earlier PR comments (rest-common.mjs,
// pr-review Step 2) also keeps the code it finds here as written.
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
//   Not read: indented code blocks, a fence inside a block quote, the blocks inside a quote or inside an
//   HTML block that ends at a blank line (<details>), table rows without a leading pipe, a fence opened
//   on a later line of a list item that never closes, and an HTML block in a list item that runs past
//   the item to its end marker.
//
// scanMarkdown(lines), for the lines of one document (a trailing \r on a line is fine), returns
//   prose       the lines with code blanked: '' for each line of a fenced block, fences included; in a
//               code span, a space for each character but a line break. Offsets and line numbers
//               still match the source.
//   fenceStart  for each line, the index of the opening fence of the fenced block that holds it, or -1.
//   blocks      the { first, last } line ranges of the prose blocks, in order. Fenced blocks, and
//               blank lines outside an HTML block that ends at a marker, belong to none.
//   fences      the { start, last, info, closed } of the fenced blocks, in order. start is the index of
//               the opening fence line, last the index of the last line the fence holds: its closing
//               fence, the last line before its list item ended it, or the document's last line. info
//               is the opening line after the fence run, trimmed, with no escape or entity decoded.
//               closed is true only when a closing fence ended it.

const fenceOpener = /^(?:(\s*(?:[-*+]|\d+[.)])\s+)|\s*)(`{3,}(?=[^`]*$)|~{3,})/;
const fenceCloser = /^\s*(`{3,}|~{3,})\s*$/;
const blankLine = /^[\s>]*$/;
const tableRow = /^\s*\|/;
const oneLineBlock = /^\s*(?:#{1,6}(?:\s|$)|=+\s*$|-+\s*$|([-*_])(?:\s*\1){2,}\s*$)/;
const blockQuote = /^\s*>/;
const listItem = /^\s*(?:[-*+]|\d+[.)])\s/;
// The GFM HTML blocks that can interrupt a paragraph: types 1 to 5, each with the marker that ends
// it, and type 6. Any other tag, such as <br> or <version>, and an autolink are inline.
const rawHtmlBlocks = [
  [/^\s*<(?:script|pre|style)(?:[\s>]|$)/i, /<\/(?:script|pre|style)>/i],
  [/^\s*<!--/, /-->/],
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

// Blank each code span in text, keeping line breaks.
function blankCodeSpans(text) {
  let out = '';
  let i = 0;
  const unclosed = new Set();
  while (i < text.length) {
    if (text[i] === '\\') { out += text.slice(i, i + 2); i += 2; continue; }
    if (text[i] !== '`') { out += text[i++]; continue; }
    let end = i;
    while (text[end] === '`') end++;
    const length = end - i;
    const close = closingRun(text, end, length, unclosed);
    if (close === -1) { out += text.slice(i, end); i = end; continue; }
    out += text.slice(i, close + length).replace(/[^\r\n]/g, ' ');
    i = close + length;
  }
  return out;
}

export function scanMarkdown(lines) {
  const prose = [...lines];
  const fenceStart = lines.map(() => -1);
  const blocks = [];
  const fences = [];
  let fence = null;
  let block = null;
  // The end marker of the raw HTML block (types 1 to 5) being read, or null.
  let rawEnd = null;
  const endBlock = () => {
    if (block) blocks.push(block);
    block = null;
    rawEnd = null;
  };
  lines.forEach((line, index) => {
    if (rawEnd) {
      block.last = index;
      if (rawEnd.test(line)) endBlock();
      return;
    }
    if (fence?.itemColumn && line.trim() && column(/^\s*/.exec(line)[0]) < fence.itemColumn) fence = null;
    if (fence) {
      fenceStart[index] = fence.start;
      prose[index] = '';
      fence.record.last = index;
      const closer = fenceCloser.exec(line);
      if (closer && closer[1][0] === fence.run[0] && closer[1].length >= fence.run.length) {
        fence.record.closed = true;
        fence = null;
      }
      return;
    }
    const opener = fenceOpener.exec(line);
    if (opener) {
      endBlock();
      const record = { start: index, last: index, info: line.slice(opener[0].length).trim(), closed: false };
      fences.push(record);
      fence = { run: opener[2], start: index, itemColumn: column(opener[1] ?? ''), record };
      fenceStart[index] = index;
      prose[index] = '';
      return;
    }
    if (blankLine.test(line)) { endBlock(); return; }
    const oneLine = tableRow.test(line) || oneLineBlock.test(line);
    const htmlEnd = rawHtmlEnd(line);
    const continues = block && !oneLine && !htmlEnd
      && (blockQuote.test(line) ? blockQuote.test(lines[block.first]) : !listItem.test(line) && !htmlBlock.test(line));
    if (continues) block.last = index;
    else { endBlock(); block = { first: index, last: index }; rawEnd = htmlEnd; }
    if (oneLine || rawEnd?.test(line)) endBlock();
  });
  endBlock();
  for (const { first, last } of blocks) {
    if (first === last && tableRow.test(lines[first])) {
      prose[first] = lines[first].split(/(?<!\\)\|/).map(blankCodeSpans).join('|');
    } else {
      blankCodeSpans(lines.slice(first, last + 1).join('\n')).split('\n').forEach((text, k) => { prose[first + k] = text; });
    }
  }
  return { prose, fenceStart, blocks, fences };
}
