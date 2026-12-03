import type { Document, Element } from '@xmldom/xmldom';
import { escapeHtml as e } from './html';
import { all, attr, children, first } from './office-xml';

type Box = { x: number; y: number; w: number; h: number };
const positive = (n: number) => Number.isFinite(n) && n > 0;
function box(shape: Element, scale: number): Box | undefined {
  const transform = first(shape, 'xfrm');
  if (!transform) return;
  const offset = first(transform, 'off');
  const extent = first(transform, 'ext');
  if (!offset || !extent) return;
  const x = Number(attr(offset, 'x')) * scale, y = Number(attr(offset, 'y')) * scale;
  const w = Number(attr(extent, 'cx')) * scale, h = Number(attr(extent, 'cy')) * scale;
  if ([x,y,w,h].every(Number.isFinite) && positive(w) && positive(h)) return {x,y,w,h};
  return undefined;
}

function solid(shape: Element | undefined): string | undefined {
  if (!shape) return;
  const fill = children(shape).find(el => el.localName === 'solidFill');
  const color = fill && attr(first(fill, 'srgbClr'), 'val');
  return color && /^[0-9a-f]{6}$/i.test(color) ? '#' + color : undefined;
}

const position = ({x,y,w,h}: Box) => `x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}"`;
function block(bounds: Box, content: string, className = ''): string {
  return '<foreignObject ' + position(bounds) + '><div xmlns="http://www.w3.org/1999/xhtml" class="slide-text ' + className + '">' + content + '</div></foreignObject>';
}
function page(width: number, height: number, shapes: string, label: string, background = '#ffffff'): string {
  return `<svg class="office-page" role="group" aria-label="${e(label)}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${background}"/>${shapes}</svg>`;
}

export function slide(doc: Document, layout: Document | undefined, master: Document | undefined, size: Element | undefined,
  image: (blip: Element) => string | undefined, label: string, paragraph: (p: Element) => string): string {
  const w = Number(attr(size, 'cx')) || 9144000, h = Number(attr(size, 'cy')) || 6858000;
  if (!positive(w) || !positive(h)) throw new Error('Invalid slide dimensions.');
  const scale = 960 / w, height = h * scale;
  const tree = all(doc, 'spTree')[0];
  if (!tree) return '';
  const layoutShapes = layout ? all(layout, 'sp') : [];
  const masterShapes = master ? all(master, 'sp') : [];
  const shapes: string[] = [], extra: string[] = [];
  for (const shape of children(tree)) {
    if (!['sp','pic','graphicFrame','grpSp','cxnSp'].includes(shape.localName ?? '')) continue;
    const placeholder = first(shape, 'ph');
    const idx = attr(placeholder,'idx') || '0';
    const fromLayout = placeholder && layoutShapes.find(el => {
      const ph = first(el,'ph');
      return ph && (attr(ph,'idx') || '0') === idx;
    });
    const type = attr(placeholder,'type') || (fromLayout && attr(first(fromLayout,'ph'),'type')) || 'body';
    const fromMaster = placeholder && masterShapes.find(el => attr(first(el,'ph'),'type') === type);
    const title = ['title','ctrTitle'].includes(type);
    const bounds = box(shape,scale) ?? (fromLayout && box(fromLayout,scale)) ?? (fromMaster && box(fromMaster,scale)) ??
      (placeholder ? { x:45, y:title ? 23 : 135, w:870, h:title ? 96 : height - 150 } : undefined);
    const content = all(shape,'p').map(paragraph).join('');
    if (!bounds || shape.localName === 'grpSp') { if (content) extra.push(content); continue; }
    const fill = solid(first(shape,'spPr'));
    if (fill) shapes.push('<rect ' + position(bounds) + ' fill="' + fill + '"/>');
    if (shape.localName === 'pic') {
      const blip = first(shape,'blip');
      const source = blip && image(blip);
      const prop = first(shape,'cNvPr');
      if (source) shapes.push('<image ' + position(bounds) + ' href="' + source + '"><title>' +
        e(attr(prop,'descr') || attr(prop,'name')) + '</title></image>');
    } else if (content) shapes.push(block(bounds,content,title ? 'slide-title' : ''));
  }
  const bg = all(doc,'bgPr')[0];
  return page(960,height,shapes.join(''),label,solid(bg)) + extra.join('');
}

const units: Record<string,number> = { cm:96/2.54, mm:96/25.4, in:96, pt:96/72, pc:16, px:1 };
function length(value: string): number {
  const match = /^(-?\d+(?:\.\d+)?)(cm|mm|in|pt|pc|px)$/.exec(value);
  return match ? Number(match[1]) * (units[match[2]!] ?? 1) : 0;
}

export function drawing(doc: Document, sheet: Element, label: string, plainText: (node: Element) => string): string {
  const styles = new Map(all(doc,'style').map(style => [attr(style,'name'),first(style,'graphic-properties')]));
  const shapes: string[] = [], extra: string[] = [];
  let width = 0, height = 0;
  for (const shape of children(sheet)) {
    const bounds = { x:length(attr(shape,'x')), y:length(attr(shape,'y')), w:length(attr(shape,'width')), h:length(attr(shape,'height')) };
    const content = all(shape, 'p').map(el => '<p>' + e(plainText(el)) + '</p>').join('');
    if (!positive(bounds.w) || !positive(bounds.h)) { if (content) extra.push(content); continue; }
    width = Math.max(width, bounds.x + bounds.w); height = Math.max(height, bounds.y + bounds.h);
    const color = attr(styles.get(attr(shape,'style-name')),'fill-color');
    const fill = /^#[0-9a-f]{6}$/i.test(color) ? color : '#ccd5d9';
    if (shape.localName === 'rect' || shape.localName === 'custom-shape') shapes.push('<rect ' + position(bounds) + ' fill="' + fill + '"/>');
    if (shape.localName === 'ellipse') shapes.push(`<ellipse cx="${bounds.x+bounds.w/2}" cy="${bounds.y+bounds.h/2}" rx="${bounds.w/2}" ry="${bounds.h/2}" fill="${fill}"/>`);
    if (content) shapes.push(block(bounds,content,'drawing-text'));
  }
  return (shapes.length ? page(width+16,height+16,shapes.join(''),label) : '') + extra.join('');
}
