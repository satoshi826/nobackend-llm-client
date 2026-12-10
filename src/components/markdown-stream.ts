// Drawing an answer while it is written: what can no longer change is drawn once, and only the rest on each update.
// The last block is drawn whole once, then only what is added to it, when it is a code block (its code), a table (its
// rows) or a list (its items): a long one drawn whole on every update took seconds on a phone.
import type * as Renderer from '../lib/markdown/render';

/**
 * A code block still being written: where its code starts in the source, how much of it is drawn, the text node its
 * last lines are added to, and how many line ends that node holds
 */
type OpenCode = { at: number; len: number; tail: Text; lines: number };

/** A list's kind: ordered or not, and its bullet (or the character after its numbers) */
type ListMark = { ordered: boolean; mark: string };

/**
 * A table or a list still being written: where it starts in the source, and how much of it is drawn for good (all but
 * its last row or item, which may still change); what a row is drawn after (a table's header lines; nothing for a
 * list); what holds its rows or items, and how many of that one's nodes are drawn for good
 */
type OpenRows = { at: number; done: number; head: string; list: ListMark | null; body: Element; kept: number };

/**
 * What is drawn of an answer being written: the source drawn for good (see settledEnd), for these citations, and how
 * many child nodes it made; the last block, when it can grow
 */
export type Drawn = { src: string; cites: string[] | undefined; nodes: number; code: OpenCode | null; rows: OpenRows | null };

/**
 * Lines of a code block being written go into an element of their own once there are this many: the browser then lays
 * out again only the lines after the last such element as more comes, not the whole block. They show the same: a block
 * element ending in a line end adds no empty line
 */
const SETTLED_LINES = 16;

/** A list item's first line: one space after its bullet or number, then its text (or nothing yet) */
const ITEM = /^(?:([-*+])|\d{1,9}([.)])) (?! )/;
/** A link reference definition, which links text anywhere in the answer: a table or list with one is drawn whole */
const DEFINITION = /\[[^\]\n]*\]:/;

/** The mark of an item ITEM matched: its bullet, else the delimiter after its number (one of the two is always there) */
function markOf([, bullet, delimiter = '']: RegExpExecArray): ListMark {
  return { ordered: bullet === undefined, mark: bullet ?? delimiter };
}

function newlines(s: string): number {
  let n = 0;
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) n++;
  return n;
}

/** Remove the child nodes of `parent` after its first `keep`, from the last (runs on every update: no copy of the list) */
function removeFrom(parent: Node, keep: number) {
  for (let n = parent.lastChild; n && parent.childNodes.length > keep; n = parent.lastChild) n.remove();
}

/** Move the complete lines of the open code block's last text node into an element of their own, once there are enough */
function settleLines(o: OpenCode) {
  if (o.lines < SETTLED_LINES) return;
  const cut = o.tail.data.lastIndexOf('\n') + 1;
  const lines = document.createElement('span');
  lines.className = 'block';
  lines.textContent = o.tail.data.slice(0, cut);
  o.tail.before(lines);
  o.tail.deleteData(0, cut);
  o.lines = 0;
}

/**
 * Where each row of `src` starts: each line of a table's rows (which start with a pipe), each item of a tight list
 * (its lines after the first indented as its text is). null when a line is not one known to belong to it: a line
 * that could end the list or make it loose, or a row that does not start with a pipe
 */
function rowStarts(src: string, list: ListMark | null): number[] | null {
  const starts: number[] = [];
  let indent = '';
  for (let pos = 0; pos < src.length; ) {
    const nl = src.indexOf('\n', pos);
    const line = src.slice(pos, nl < 0 ? src.length : nl);
    const item = list && ITEM.exec(line);
    const mark = item && markOf(item);
    if (!list ? line[0] === '|' : mark && mark.mark === list.mark && mark.ordered === list.ordered) {
      starts.push(pos);
      indent = ' '.repeat(item ? item[0].length : 0);
    } else if (!list || !starts.length || !line.startsWith(indent) || (nl >= 0 && !line.trim())) return null;
    if (nl < 0) break;
    pos = nl + 1;
  }
  return starts;
}

/** The nodes of the one row a table or list drawn alone holds (the row and the line end after it), or null */
function rowNodes(frag: DocumentFragment, list: ListMark | null): ChildNode[] | null {
  const el = frag.firstElementChild;
  if (!el || frag.childElementCount !== 1) return null;
  const body = list ? (el.localName === (list.ordered ? 'ol' : 'ul') ? el : null) : el instanceof HTMLTableElement && el.tBodies.length === 1 ? el.tBodies[0] : null;
  const row = body?.childElementCount === 1 ? body.firstElementChild : null;
  if (!body || !row) return null;
  const nodes = [...body.childNodes];
  return nodes.slice(nodes.indexOf(row));
}

/**
 * The table or list that ends what `src` drew (`nodes`), when only rows can be added to it: where its source starts
 * in `src`, found as the first line from which the rest is all its rows, and checked by drawing what is before it
 * alone, which must draw the nodes before it
 */
function openRows(src: string, at: number, nodes: ChildNode[], render: (src: string) => DocumentFragment): OpenRows | null {
  const last = nodes.findLastIndex((n) => n.nodeType !== Node.TEXT_NODE || !!n.textContent?.trim());
  const el = nodes[last];
  const table = el instanceof HTMLTableElement;
  if (!(table || el instanceof HTMLUListElement || el instanceof HTMLOListElement) || /[\r\0]/.test(src) || DEFINITION.test(src)) return null;
  const body = table ? el.tBodies[0] : el;
  if (!body) return null;
  // The rows are not after a blank line (a list with one is loose; a table ends at one)
  const blank = src.lastIndexOf('\n\n');
  for (let from = blank < 0 ? 0 : blank + 2, tries = 0; from < src.length && tries < 8; from = src.indexOf('\n', from) + 1 || src.length, tries++) {
    let head = '';
    let rows = from;
    if (table) {
      const second = src.indexOf('\n', src.indexOf('\n', from) + 1);
      if (second < 0) return null;
      head = src.slice(from, second + 1);
      rows = second + 1;
    }
    const item = !table && ITEM.exec(src.slice(from));
    if (!table && !item) continue;
    const list = item ? markOf(item) : null;
    const starts = rowStarts(src.slice(rows), list);
    // Too many: what is before it taken as rows; too few: from a later line there are fewer still
    if (!starts || starts.length > body.childElementCount) continue;
    if (starts.length < body.childElementCount) return null;
    // The last row may still change: a list's last item, a table's last line until its line end
    const live = list || !src.endsWith('\n') ? starts.length - 1 : starts.length;
    const before = render(src.slice(0, from)).childNodes;
    if (before.length !== last || !nodes.slice(0, last).every((n, i) => n.isEqualNode(before.item(i)))) return null;
    const liveRow = live < starts.length ? body.children[live] : undefined;
    const kept = liveRow ? [...body.childNodes].indexOf(liveRow) : body.childNodes.length;
    return { at: at + from, done: rows - from + (starts[live] ?? src.length - rows), head, list, body, kept };
  }
  return null;
}

/**
 * Add the rows written since to the open table or list, each drawn alone as drawing the whole draws it. false when the
 * text no longer goes on as its rows: it is then drawn again whole
 */
function growRows(o: OpenRows, text: string, render: (src: string) => DocumentFragment): boolean {
  if (text.length < o.at + o.done) return false;
  const rest = text.slice(o.at + o.done);
  const starts = /[\r\0]/.test(rest) || DEFINITION.test(rest) ? null : rowStarts(rest, o.list);
  if (!starts || (o.list && starts[0] !== 0)) return false;
  const live = o.list || !rest.endsWith('\n') ? starts.length - 1 : starts.length;
  const row = (i: number) => rowNodes(render(o.head + rest.slice(starts[i], starts[i + 1])), o.list);
  removeFrom(o.body, o.kept);
  for (let i = 0; i < live; i++) {
    const nodes = row(i);
    if (!nodes) return false;
    o.body.append(...nodes);
  }
  o.kept = o.body.childNodes.length;
  o.done += starts[live] ?? rest.length;
  if (live < starts.length) {
    const nodes = row(live);
    if (!nodes) return false;
    o.body.append(...nodes);
  }
  return true;
}

/**
 * Draw `text`, an answer being written, into `el`, from what was drawn of it before (null at first); returns what is
 * drawn now. No highlighting while streaming (expensive, and the code is incomplete)
 */
export function drawStreaming(md: typeof Renderer, el: HTMLElement, text: string, citations: string[] | undefined, before: Drawn | null): Drawn {
  let s = before;
  if (!s || s.cites !== citations || !text.startsWith(s.src)) {
    el.textContent = '';
    s = { src: '', cites: citations, nodes: 0, code: null, rows: null };
  }
  const { end, code } = md.settledEnd(text, s.src.length);
  // Code is shown as it is, but for the last line end (a carriage return or a NUL is left to the parser)
  const codeEnd = text.endsWith('\n') ? -1 : undefined;
  // The code of a block still being written: the new code is added to what is drawn, not the block parsed again
  const o = s.code;
  const added = o && o.at === code && end === s.src.length ? text.slice(code + o.len, codeEnd) : null;
  if (o && added !== null && !/[\r\0]/.test(added)) {
    o.tail.appendData(added);
    o.len += added.length;
    o.lines += newlines(added);
    settleLines(o);
    return s;
  }
  const render = (src: string) => md.renderMarkdown(src, { highlight: false, citations });
  // The rows of a table or the items of a list still being written: added to what is drawn
  if (s.rows && end === s.src.length && growRows(s.rows, text, render)) return s;
  removeFrom(el, s.nodes);
  if (end > s.src.length) {
    el.append(render(text.slice(s.src.length, end)));
    s.src = text.slice(0, end);
    s.nodes = el.childNodes.length;
  }
  el.append(render(text.slice(end)));
  // The last block drawn here, ready for more (citations may change the text: not then)
  s.code = s.rows = null;
  if (citations?.length) return s;
  const shown = code >= 0 && el.lastElementChild?.matches('.code-block') ? el.lastElementChild.querySelector('code') : null;
  // Its code as one text node (none yet when it is empty)
  const tail = shown && shown.textContent === text.slice(code, codeEnd) && shown.childNodes.length <= 1 ? (shown.firstChild ?? shown.appendChild(new Text())) : null;
  if (tail instanceof Text) {
    s.code = { at: code, len: tail.length, tail, lines: newlines(tail.data) };
    settleLines(s.code);
  } else if (code < 0) s.rows = openRows(text.slice(end), end, [...el.childNodes].slice(s.nodes), render);
  return s;
}
