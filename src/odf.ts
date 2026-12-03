import type { Document, Element, Node } from '@xmldom/xmldom';
import { all as elements, children, attr, clipped, PreviewBudget } from './office-xml';
import { drawing } from './office-pages';
import { escapeHtml as e } from './html';

function repeat(node: Element, key: string, limit: number): number {
  return Math.min(limit, Math.max(1, Number.parseInt(attr(node, key), 10) || 1));
}
function text(node: Node): string {
  const stack = [node];
  const parts: string[] = [];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.nodeType === 3 || n.nodeType === 4) parts.push(n.nodeValue || '');
    else if (n.localName === 's') parts.push(' '.repeat(repeat(n as Element, 'c', 256)));
    else if (n.localName === 'tab') parts.push('\t');
    else if (n.localName === 'line-break') parts.push('\n');
    else for (let child = n.lastChild; child; child = child.previousSibling) stack.push(child);
  }
  return parts.join('');
}
function grid(sheet: Element, zh: boolean, budget: PreviewBudget): string {
  const rows: string[] = [];
  let cropped = false;
  for (const row of elements(sheet, 'table-row')) {
    const cells: string[] = [];
    for (const cell of children(row).filter(el => ['table-cell','covered-table-cell'].includes(el.localName ?? ''))) {
      if (cells.length >= 64) { cropped = true; break; }
      const value = elements(cell, 'p').map(text).join('\n') || attr(cell, 'string-value') || attr(cell, 'value') || attr(cell, 'date-value') || attr(cell, 'boolean-value');
      const n = repeat(cell, 'number-columns-repeated', 65);
      if (cells.length + n > 64) cropped = true;
      const html = '<td>' + e(clipped(value)) + '</td>';
      for (let j = 0; j < n && cells.length < 64; j++) cells.push(html);
    }
    const repeats = repeat(row, 'number-rows-repeated', 301);
    if (rows.length + repeats > 300) cropped = true;
    const html = '<tr>' + cells.join('') + '</tr>';
    budget.reserve(html.length * Math.min(repeats,300-rows.length));
    for (let j = 0; j < repeats && rows.length < 300; j++) rows.push(html);
    if (rows.length >= 300) break;
  }
  return (cropped ? '<p>' + (zh ? '最多显示 300 行和 64 列。' : 'Showing up to 300 rows and 64 columns.') + '</p>' : '') +
    '<div class="scroll"><table><tbody>' + rows.join('') + '</tbody></table></div>';
}
export function renderOdf(doc: Document, zh: boolean, budget: PreviewBudget): string {
  const body = elements(doc, 'body')[0];
  if (!body) throw new Error('The OpenDocument body is missing.');
  const root = children(body)[0];
  if (!root) throw new Error('The OpenDocument body is empty.');
  if (root.localName === 'spreadsheet') return elements(root, 'table').slice(0, 100).map(sheet =>
    '<section><h2>' + e(attr(sheet,'name')) + '</h2>' + grid(sheet, zh, budget) + '</section>').join('');
  if (root.localName === 'drawing') return elements(root,'page').slice(0,100).map((sheet,i) => {
    const name = attr(sheet,'name') || String(i+1);
    return '<section><h2>' + e(name) + '</h2>' + drawing(doc,sheet,name,text) + '</section>';
  }).join('');
  if (root.localName === 'presentation') return elements(root, 'page').slice(0, 100).map((page,i) =>
    '<section><h2>' + e(attr(page,'name') || String(i+1)) + '</h2>' + elements(page,'p').map(p => '<p>' + e(text(p)) + '</p>').join('') + '</section>').join('');
  if (root.localName !== 'text') throw new Error('Unsupported OpenDocument body.');
  const parts: string[] = [];
  const stack = children(root).reverse();
  while (stack.length) {
    const el = stack.pop()!;
    if (el.localName === 'h') parts.push('<h2>' + e(text(el)) + '</h2>');
    else if (el.localName === 'p') parts.push('<p>' + e(text(el)) + '</p>');
    else if (el.localName === 'table') parts.push(grid(el, zh, budget));
    else for (const child of children(el).reverse()) stack.push(child);
  }
  return parts.join('');
}
