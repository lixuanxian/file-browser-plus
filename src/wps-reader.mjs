import * as CFB from 'cfb';
import WordExtractor from 'word-extractor';
import * as XLSX from 'xlsx';
import { clipped, PreviewBudget } from './office-xml';
import { escapeHtml as e } from './html';

const invalid = () => new Error('The WPS presentation structure is incomplete or unsupported.');
function record(bytes, offset, limit = bytes.length) {
  if (!Number.isInteger(offset) || offset < 0 || offset + 8 > limit) throw invalid();
  const flags = bytes.readUInt16LE(offset);
  const start = offset + 8;
  const end = start + bytes.readUInt32LE(offset + 4);
  if (end > limit) throw invalid();
  return { type: bytes.readUInt16LE(offset + 2), version: flags & 15, instance: flags >>> 4, start, end };
}
function* children(bytes, parent) {
  for (let offset = parent.start; offset < parent.end;) {
    const child = record(bytes, offset, parent.end);
    yield child;
    offset = child.end;
  }
}
function textAtom(bytes, rec) {
  if (rec.type === 4000 || rec.type === 4008) {
    return bytes.toString(rec.type === 4000 ? 'utf16le' : 'latin1', rec.start, rec.end).replace(/[\x00-\x08\x0e-\x1f]/g,'');
  }
  return '';
}
function slideShapeText(bytes, slide) {
  const parts = [];
  const stack = [slide];
  while (stack.length) {
    const parent = stack.pop();
    const nested = [];
    for (const child of children(bytes, parent)) {
      const text = textAtom(bytes, child);
      if (text) parts.push(text);
      // OfficeArtClientTextbox contains PPT text records despite having an atom record header.
      else if (child.version === 15 || child.type === 0xf00d) nested.push(child);
    }
    stack.push(...nested.reverse());
  }
  return parts;
}
function slides(input, zh) {
  const container = CFB.read(input, { type: 'buffer' });
  const bytes = CFB.find(container, '/PowerPoint Document')?.content;
  const user = CFB.find(container, '/Current User')?.content;
  if (!bytes || !user || user.length < 20 || user.readUInt32LE(12) !== 0xe391c05f) throw invalid();
  const offsets = new Map();
  const visited = new Set();
  let current = user.readUInt32LE(16);
  let documentId;
  // Apply the newest persist-directory entries first. Old edits can contain deleted slides.
  do {
    if (visited.has(current) || visited.size >= 10000) throw invalid();
    visited.add(current);
    const edit = record(bytes, current);
    if (edit.type !== 4085 || edit.end - edit.start < 20) throw invalid();
    documentId ??= bytes.readUInt32LE(edit.start + 16);
    const directory = record(bytes, bytes.readUInt32LE(edit.start + 12));
    if (![6001,6002].includes(directory.type)) throw invalid();
    for (let p = directory.start; p < directory.end;) {
      const packed = bytes.readUInt32LE(p);
      const id = packed & 0xfffff;
      const count = packed >>> 20;
      p += 4;
      if (p + count * 4 > directory.end) throw invalid();
      for (let n=0; n<count; n++,p+=4) if (!offsets.has(id+n)) offsets.set(id+n, bytes.readUInt32LE(p));
    }
    current = bytes.readUInt32LE(edit.start + 8);
  } while (current);
  const document = record(bytes, offsets.get(documentId));
  if (document.type !== 1000) throw invalid();
  const groups = [];
  for (const list of children(bytes, document)) {
    if (list.type !== 4080 || list.instance !== 0) continue;
    let group;
    for (const rec of children(bytes, list)) {
      if (rec.type === 1011) {
        if (groups.length >= 100) break;
        group = { slide: record(bytes, offsets.get(bytes.readUInt32LE(rec.start))), outline: [] };
        if (group.slide.type !== 1006) throw invalid();
        groups.push(group);
      } else if (group) {
        const text = textAtom(bytes, rec);
        if (text) group.outline.push(text);
      }
    }
  }
  if (!groups.length) return '<p>' + (zh ? '演示文稿没有幻灯片。' : 'This presentation has no slides.') + '</p>';
  return groups.map((group,i) => {
    const texts = [...group.outline, ...slideShapeText(bytes, group.slide).filter(s => !group.outline.includes(s))];
    return '<section><h2>' + (zh ? '幻灯片 ' : 'Slide ') + (i+1) + '</h2>' +
      texts.flatMap(s => s.split(/[\r\n\v]+/)).map(s => '<p>' + e(s) + '</p>').join('') + '</section>';
  }).join('');
}

export async function renderNativeWps(input, kind, zh) {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (kind === 'presentation') return slides(bytes, zh);
  if (kind === 'word') {
    const document = await new WordExtractor().extract(bytes);
    return document.getBody().split(/[\r\n]+/).map(line => '<p>' + e(line) + '</p>').join('');
  }
  return renderBinaryWorkbook(bytes);
}

export function renderBinaryWorkbook(bytes) {
  const budget = new PreviewBudget();
  const workbook = XLSX.read(bytes, { type:'buffer', sheetRows:300, cellHTML:false, cellStyles:false, bookVBA:false });
  return workbook.SheetNames.slice(0,100).map(name => {
    const sheet = workbook.Sheets[name];
    const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
    range.e.r = Math.min(range.e.r, range.s.r+299);
    range.e.c = Math.min(range.e.c, range.s.c+63);
    const rows = [];
    for (let r=range.s.r; r<=range.e.r; r++) {
      const cells = [];
      for (let c=range.s.c; c<=range.e.c; c++) {
        const cell = sheet[XLSX.utils.encode_cell({r,c})];
        const html = '<td>' + e(clipped(cell?.w ?? String(cell?.v ?? ''))) + '</td>';
        budget.reserve(html.length);
        cells.push(html);
      }
      rows.push('<tr>' + cells.join('') + '</tr>');
    }
    return '<section><h2>' + e(name) + '</h2><div class="scroll"><table><tbody>' + rows.join('') + '</tbody></table></div></section>';
  }).join('');
}
