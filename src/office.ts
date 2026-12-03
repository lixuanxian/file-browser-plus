import { posix } from 'node:path';
import { DOMParser, onErrorStopParsing, type Document, type Element } from '@xmldom/xmldom';
import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl';
import { all, attr, children, clipped, first, PreviewBudget } from './office-xml';
import { slide } from './office-pages';
import { SSF } from 'xlsx';
import { renderOdf } from './odf';
import { escapeHtml as esc } from './html';

export type OfficeKind = 'word' | 'workbook' | 'presentation' | 'opendocument';
const MiB = 1024 * 1024;
const maxRows = 300;
const maxColumns = 64;
const maxSections = 100;
const runs = (element: Element) => all(element, 't').map(run => run.textContent).join('');
const numbered = (number: number) => String(number + 1);

class Parts {
  private totalBytes = 0;
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly zip: ZipFile) {}

  async index(): Promise<void> {
    if (this.zip.entryCount > 12000) throw new Error('This document has too many archive entries.');
    for await (const entry of this.zip.eachEntry()) this.entries.set(entry.fileName, entry);
  }

  has(name: string): boolean { return this.entries.has(name); }

  async read(name: string): Promise<Buffer> {
    const entry = this.entries.get(name);
    if (!entry || entry.isEncrypted()) throw new Error(`Missing or encrypted document part: ${name}`);
    if (entry.uncompressedSize > 8 * MiB || this.totalBytes + entry.uncompressedSize > 32 * MiB) {
      throw new Error('The expanded document exceeds the Office preview limit.');
    }
    const stream = await this.zip.openReadStreamPromise(entry);
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of stream) {
      length += chunk.length;
      if (length > entry.uncompressedSize) throw new Error('Invalid document part length.');
      chunks.push(chunk);
    }
    this.totalBytes += length;
    return Buffer.concat(chunks);
  }

  async xml(name: string): Promise<Document> {
    const bytes = await this.read(name);
    const charset = bytes[0] === 0xff ? 'utf-16le' : bytes[0] === 0xfe ? 'utf-16be' : 'utf-8';
    const xml = new TextDecoder(charset, { fatal: true }).decode(bytes);
    if (/<!DOCTYPE/i.test(xml)) throw new Error('Document type declarations are unsupported.');
    return new DOMParser({ onError: onErrorStopParsing }).parseFromString(xml, 'application/xml');
  }

  async relationships(source: string): Promise<Map<string, { path: string; type: string }>> {
    const directory = posix.dirname(source);
    const rels = posix.join(directory, '_rels', posix.basename(source) + '.rels');
    const result = new Map<string, { path: string; type: string }>();
    if (!this.has(rels)) return result;
    for (const rel of all(await this.xml(rels), 'Relationship')) {
      const target = attr(rel, 'Target');
      if (!target || attr(rel, 'TargetMode') === 'External' || /[\\?#]|^[a-z]+:/i.test(target)) continue;
      const path = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(directory, target));
      if (this.has(path)) result.set(attr(rel, 'Id'), { path, type: attr(rel, 'Type').split('/').pop() ?? '' });
    }
    return result;
  }
}

type ImageSource = (blip: Element) => string | undefined;

async function embeddedImages(parts: Parts, source: string, doc: Document, budget: PreviewBudget): Promise<ImageSource> {
  const urls = new Map<string, string>();
  const blips = all(doc, 'blip');
  if (blips.length) {
    const links = await parts.relationships(source);
    for (const blip of blips) {
      const id = attr(blip, 'embed');
      const link = links.get(id);
      if (!link || link.type !== 'image' || urls.has(id)) continue;
      const bytes = await parts.read(link.path);
      const type = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'png' :
        bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'jpeg' : undefined;
      if (type) urls.set(id,'data:image/' + type + ';base64,' + bytes.toString('base64'));
    }
  }
  return blip => {
    const url = urls.get(attr(blip,'embed'));
    if (url) budget.reserve(url.length);
    return url;
  };
}

function paragraph(p: Element, image?: ImageSource): string {
  const style = first(p, 'pStyle');
  const heading = style && /^Heading([1-6])$/i.exec(attr(style, 'val'));
  const tag = heading ? 'h' + heading[1] : 'p';
  const fragments = all(p, '*').map(el => {
    if (el.localName === 'br') return '<br>';
    if (el.localName === 'tab') return '    ';
    if (el.localName === 'blip') {
      const url = image?.(el);
      const description = attr(first(p, 'docPr'), 'descr');
      return url ? '<img class="office-image" alt="' + esc(description) + '" src="' + url + '">' : '';
    }
    if (el.localName !== 't') return '';
    let value = esc(el.textContent ?? '');
    const run = el.parentNode;
    if (run?.nodeType !== 1) return value;
    const props = children(run as Element).find(child => child.localName === 'rPr');
    if (!props) return value;
    for (const [flag, tag] of [['b','strong'],['i','em'],['u','u']] as const) {
      const property = first(props, flag);
      const setting = property ? attr(property,'val') || '1' : attr(props,flag);
      if (setting && !['0','false','off','none'].includes(setting)) value = '<' + tag + '>' + value + '</' + tag + '>';
    }
    return value;
  });
  return '<' + tag + '>' + fragments.join('') + '</' + tag + '>';
}

function word(doc: Document, image: ImageSource): string {
  const body = all(doc, 'body')[0];
  if (!body) throw new Error('Word document body is missing.');
  const paragraphs = (el: Element) => all(el, 'p').map(p => paragraph(p,image)).join('');
  function table(tbl: Element): string {
    return '<div class="scroll"><table><tbody>' + children(tbl).filter(el => el.localName === 'tr').map(row =>
      '<tr>' + children(row).filter(el => el.localName === 'tc').map(cell =>
        '<td>' + paragraphs(cell) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  return children(body).map(el => el.localName === 'p' ? paragraph(el,image) : el.localName === 'tbl' ? table(el) : paragraphs(el)).join('');
}

function columnIndex(reference: string): number {
  const letters = /^([A-Z]{1,3})[1-9]\d*$/i.exec(reference)?.[1];
  if (!letters) return -1;
  return [...letters.toUpperCase()].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function columnName(index: number): string {
  let name = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + (value - 1) % 26) + name;
  }
  return name;
}

function worksheetFormats(styles: Document | undefined, workbook: Document): (value: string, style: string) => string {
  const codes = new Map<number, string>();
  if (styles) for (const item of all(styles,'numFmt')) {
    const code = attr(item,'formatCode');
    if (code.length <= 512) codes.set(Number(attr(item,'numFmtId')),code);
  }
  const xfs = styles && all(styles,'cellXfs')[0];
  const formats = xfs ? children(xfs).map(xf => {
    const id = Number(attr(xf,'numFmtId'));
    return codes.get(id) ?? id;
  }) : [];
  const date1904 = ['1','true'].includes(attr(all(workbook,'workbookPr')[0],'date1904'));
  return (value, style) => {
    const format = formats[Number(style)];
    if (!value || !format || !Number.isFinite(Number(value))) return value;
    try { return SSF.format(format,Number(value),{ date1904 }); }
    catch { return value; }
  };
}

function worksheet(doc: Document, strings: string[], zh: boolean, budget: PreviewBudget, format: (value: string, style: string) => string): string {
  const rows = all(doc, 'row');
  const grid: Array<{ number: string; cells: string[] }> = [];
  let cropped = rows.length > maxRows;
  let width = 0;
  for (const [rowIndex, row] of rows.slice(0, maxRows).entries()) {
    const cells: string[] = [];
    for (const cell of children(row).filter(el => el.localName === 'c')) {
      const reference = columnIndex(attr(cell, 'r'));
      const col = reference === -1 ? cells.length : reference;
      if (col >= maxColumns) { cropped = true; continue; }
      const v = all(cell, 'v')[0]?.textContent ?? '';
      const formula = all(cell, 'f')[0]?.textContent;
      switch (attr(cell, 't')) {
        case 's': cells[col] = strings[Number(v)] ?? ''; break;
        case 'inlineStr': cells[col] = runs(cell); break;
        case 'b': cells[col] = v === '1' ? 'TRUE' : 'FALSE'; break;
        case 'n': case '': cells[col] = v ? format(v,attr(cell,'s')) : formula ? '=' + formula : ''; break;
        default: cells[col] = v || (formula ? '=' + formula : '');
      }
      cells[col] = esc(clipped(cells[col] ?? ''));
      budget.reserve(cells[col]!.length + 9);
    }
    grid.push({ number: attr(row, 'r') || numbered(rowIndex), cells });
    width = Math.max(width, cells.length);
  }
  const limit = cropped ? '<p>' + (zh ? '最多显示前 300 个数据行和前 64 列。' : 'Showing up to 300 stored rows and the first 64 columns.') + '</p>' : '';
  return limit + '<div class="scroll"><table><thead><tr><th>#</th>' + Array.from({ length: width }, (_, i) =>
    '<th scope="col">' + columnName(i) + '</th>').join('') + '</tr></thead><tbody>' + grid.map(row =>
    '<tr><th scope="row">' + esc(row.number) + '</th>' + Array.from({ length: width }, (_, col) =>
      '<td>' + (row.cells[col] ?? '') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}

export async function renderOffice(bytes: Uint8Array, kind: OfficeKind, zh = false): Promise<string> {
  const zip = await fromBufferPromise(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { lazyEntries: true, autoClose: false });
  try {
    const parts = new Parts(zip);
    await parts.index();
    const budget = new PreviewBudget();
    if (kind === 'opendocument') return renderOdf(await parts.xml('content.xml'), zh, budget);
    const main = [...(await parts.relationships('')).values()].find(rel => rel.type === 'officeDocument')?.path;
    if (!main) throw new Error('The archive has no Office document relationship.');
    const doc = await parts.xml(main);
    if (kind === 'word') return word(doc, await embeddedImages(parts, main, doc, budget));
    const rels = await parts.relationships(main);
    const sheets = kind === 'workbook';
    const elements = all(doc, sheets ? 'sheet' : 'sldId');
    if (!elements.length) throw new Error('No sheets or slides found in this document.');
    const shared = [...rels.values()].find(rel => rel.type === 'sharedStrings');
    const style = sheets && [...rels.values()].find(rel => rel.type === 'styles');
    const format = worksheetFormats(style ? await parts.xml(style.path) : undefined,doc);
    const strings = sheets && shared ? all(await parts.xml(shared.path), 'si').map(runs) : [];
    const sections: string[] = [];
    const templates = new Map<string, Document>();
    const parents = new Map<string, string>();
    async function template(source: string, type: string): Promise<[string, Document] | undefined> {
      let path = parents.get(source);
      if (path === undefined) {
        path = [...(await parts.relationships(source)).values()].find(link => link.type === type)?.path ?? '';
        parents.set(source, path);
      }
      if (!path) return;
      let template = templates.get(path);
      if (!template) { template = await parts.xml(path); templates.set(path,template); }
      return [path, template];
    }
    const size = all(doc, 'sldSz')[0];
    for (const [index, el] of elements.slice(0, maxSections).entries()) {
      // Presentations have both a numeric id and a namespaced relationship id.
      const id = Array.from(el.attributes).find(a => a.localName === 'id' && a.namespaceURI?.endsWith('/relationships'))?.value;
      const rel = id && rels.get(id);
      if (!rel || rel.type !== (sheets ? 'worksheet' : 'slide')) continue;
      const section = await parts.xml(rel.path);
      const title = sheets ? attr(el, 'name') : (zh ? '幻灯片 ' : 'Slide ') + numbered(index);
      let content: string;
      if (sheets) content = worksheet(section, strings, zh, budget, format);
      else {
        const layout = await template(rel.path, 'slideLayout');
        const master = layout && await template(layout[0], 'slideMaster');
        const image = await embeddedImages(parts, rel.path, section, budget);
        content = slide(section,layout?.[1],master?.[1],size,image,title,paragraph);
      }
      sections.push('<section><h2>' + esc(title) + '</h2>' + content + '</section>');
    }
    if (!sections.length) throw new Error('No supported sheets or slides found.');
    if (elements.length > maxSections) sections.push('<p>' + (zh ? '显示前 100 项。' : 'Showing the first 100 sections.') + '</p>');
    return sections.join('');
  } finally { zip.close(); }
}

export async function renderDesignArchive(bytes: Uint8Array, ext: string, zh: boolean): Promise<string> {
  const zip = await fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, autoClose: false });
  try {
    const parts = new Parts(zip);
    await parts.index();
    const paths = ext === 'sketch' ? ['previews/preview.png'] : ext === 'fig' ? ['thumbnail.png'] :
      ['preview.png', 'renditions/image512.png', 'renditions/image1024.png', 'renditions/image256.png'];
    const path = paths.find(name => parts.has(name));
    if (!path) throw new Error(zh ? '文件未包含可显示的内嵌预览图。' : 'This file has no embedded preview image.');
    const image = await parts.read(path);
    if (image.length < 24 || !image.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Invalid embedded PNG.');
    const description = zh ? '文件内嵌的设计预览图' : 'Embedded design preview';
    return '<figure><img alt="' + description + '" src="data:image/png;base64,' + image.toString('base64') + '"><figcaption>' + description + '</figcaption></figure>';
  } finally { zip.close(); }
}
