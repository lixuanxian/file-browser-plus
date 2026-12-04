import { posix } from 'node:path';
import { all, attr, first, children, PreviewBudget } from './office-xml';
import { escapeHtml as e } from './html';
import { partPath, rasterUrl } from './document-assets.mjs';

const values = (s) => (s || '').trim().split(/\s+/).map(Number);
const number = (s, fallback = 0) => (s !== '' && Number.isFinite(Number(s)) ? Number(s) : fallback);
function paint(node, tag, fallback) {
  const v = attr(first(node, tag), 'Value');
  if (!v) return fallback;
  const c = values(v).map((x) => Math.min(255, Math.max(0, number(x))));
  if (c.length === 1) return 'rgb(' + [c[0], c[0], c[0]].join(',') + ')';
  return c.length === 3 ? 'rgb(' + c.join(',') + ')' : fallback;
}
// A "g count value" run repeats a character advance in OFD TextCode.
function positions(code, axis, limit) {
  const start = number(attr(code, axis)),
    deltas = attr(code, 'Delta' + axis).trim();
  if (!deltas) return String(start);
  const tokens = deltas.split(/\s+/),
    result = [start];
  let current = start;
  for (let i = 0; i < tokens.length && result.length < limit; i++) {
    let count = 1;
    if (tokens[i] === 'g') count = Math.min(limit, number(tokens[++i]));
    const delta = number(tokens[i]);
    while (count-- > 0 && result.length < limit) result.push((current += delta));
  }
  return result.join(' ');
}
function transform(el) {
  const [x, y] = values(attr(el, 'Boundary'));
  const matrix = values(attr(el, 'CTM'));
  return (
    'translate(' +
    number(x) +
    ' ' +
    number(y) +
    ')' +
    (matrix.length === 6 && matrix.every(Number.isFinite) ? ' matrix(' + matrix.join(' ') + ')' : '')
  );
}

export async function renderOfd(parts, zh) {
  const root = await parts.xml('OFD.xml'),
    sections = [],
    budget = new PreviewBudget();
  for (const docRoot of all(root, 'DocRoot')) {
    const main = partPath('OFD.xml', docRoot.textContent.trim());
    const doc = await parts.xml(main),
      images = new Map(),
      fonts = new Map(),
      templates = new Map(),
      loaded = new Map();
    for (const t of all(doc, 'TemplatePage')) templates.set(attr(t, 'ID'), partPath(main, attr(t, 'BaseLoc')));
    for (const type of ['PublicRes', 'DocumentRes'])
      for (const ref of all(doc, type)) {
        const path = partPath(main, ref.textContent.trim()),
          res = await parts.xml(path);
        const base = attr(res.documentElement, 'BaseLoc') || '.';
        for (const media of all(res, 'MultiMedia')) {
          const file = first(media, 'MediaFile')?.textContent.trim();
          if (file) images.set(attr(media, 'ID'), partPath(path, posix.join(base, file)));
        }
        for (const font of all(res, 'Font'))
          fonts.set(attr(font, 'ID'), attr(font, 'FamilyName') || attr(font, 'FontName'));
      }
    async function objects(parent) {
      const fragments = [];
      for (const obj of children(parent)) {
        let markup = '';
        if (obj.localName === 'TextObject') {
          const size = number(attr(obj, 'Size'), 3.5),
            fill = paint(obj, 'FillColor', '#161616');
          for (const c of all(obj, 'TextCode')) {
            const text = c.textContent || '',
              length = Array.from(text).length;
            markup +=
              '<text xml:space="preserve" x="' +
              positions(c, 'X', length) +
              '" y="' +
              positions(c, 'Y', length) +
              '" font-size="' +
              size +
              '" font-family="' +
              e(fonts.get(attr(obj, 'Font')) || 'sans-serif') +
              '" fill="' +
              fill +
              '">' +
              e(text) +
              '</text>';
          }
        } else if (obj.localName === 'PathObject') {
          const path = (first(obj, 'AbbreviatedData')?.textContent || '').trim();
          if (/^[MLBQACZ\d\s+e.,-]+$/i.test(path)) {
            const d = path.replace(/C/g, 'Z').replace(/B/g, 'C');
            markup =
              '<path d="' +
              e(d) +
              '" fill="' +
              (attr(obj, 'Fill') === 'true' ? paint(obj, 'FillColor', '#000') : 'none') +
              '" stroke="' +
              (attr(obj, 'Stroke') === 'false' ? 'none' : paint(obj, 'StrokeColor', '#222')) +
              '" stroke-width="' +
              number(attr(obj, 'LineWidth'), 0.35) +
              '"/>';
          }
        } else if (obj.localName === 'ImageObject') {
          const path = images.get(attr(obj, 'ResourceID'));
          if (path && parts.has(path)) {
            if (!loaded.has(path)) loaded.set(path, rasterUrl(await parts.read(path)));
            const url = loaded.get(path),
              bounds = values(attr(obj, 'Boundary')),
              matrix = attr(obj, 'CTM');
            if (url) {
              budget.reserve(url.length);
              markup =
                '<image width="' +
                (matrix ? 1 : number(bounds[2], 1)) +
                '" height="' +
                (matrix ? 1 : number(bounds[3], 1)) +
                '" preserveAspectRatio="none" href="' +
                url +
                '"/>';
            }
          }
        } else if (['Layer', 'Content', 'PageBlock'].includes(obj.localName)) {
          markup = await objects(obj);
        }
        if (markup) fragments.push('<g transform="' + transform(obj) + '">' + markup + '</g>');
      }
      return fragments.join('');
    }
    const cached = new Map();
    for (const ref of all(doc, 'Page')) {
      if (sections.length >= 100)
        throw Error(zh ? 'OFD 超过 100 页预览上限。' : 'OFD exceeds the 100-page preview limit.');
      const page = await parts.xml(partPath(main, attr(ref, 'BaseLoc')));
      const bounds = values((all(page, 'PhysicalBox')[0] || all(doc, 'PhysicalBox')[0])?.textContent);
      if (bounds.length !== 4 || !bounds.every(Number.isFinite) || bounds[2] <= 0 || bounds[3] <= 0)
        throw Error(zh ? '无效的 OFD 页面尺寸。' : 'Invalid OFD page size.');
      let before = '',
        after = '';
      for (const t of all(page, 'Template')) {
        const path = templates.get(attr(t, 'TemplateID'));
        if (!path) continue;
        if (!cached.has(path)) cached.set(path, await objects((await parts.xml(path)).documentElement));
        const layer = cached.get(path);
        budget.reserve(layer.length);
        if (attr(t, 'ZOrder') === 'Foreground') after += layer;
        else before += layer;
      }
      const title = (zh ? '页码 ' : 'Page ') + (sections.length + 1);
      const body = await objects(page.documentElement);
      budget.reserve(body.length);
      sections.push(
        '<section><h2>' +
          title +
          '</h2><svg class="office-page" viewBox="' +
          bounds.join(' ') +
          '"><rect x="' +
          bounds[0] +
          '" y="' +
          bounds[1] +
          '" width="' +
          bounds[2] +
          '" height="' +
          bounds[3] +
          '" fill="white"/>' +
          before +
          body +
          after +
          '</svg></section>'
      );
    }
  }
  if (!sections.length) throw Error(zh ? '未找到 OFD 页面。' : 'No OFD pages found.');
  return sections.join('');
}
