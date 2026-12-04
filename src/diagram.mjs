import { inflateRawSync } from 'node:zlib';
import { DOMParser, onErrorStopParsing } from '@xmldom/xmldom';
import { parseVsdx } from 'visio-core';
import sanitize from 'sanitize-html';
import { all, attr, first, children, PreviewBudget } from './office-xml';
import { escapeHtml as e } from './html';
import { rasterUrl } from './document-assets.mjs';

const num = (v) => (Number.isFinite(+v) ? +v : 0);
const color = (v, fallback) => (/^(?:#[\da-f]{3,8}|none)$/i.test(v) ? v : fallback);
function canvas(box, shapes) {
  return (
    '<svg class="office-page" role="img" viewBox="' +
    box.map(num).join(' ') +
    '"><rect x="' +
    box[0] +
    '" y="' +
    box[1] +
    '" width="' +
    box[2] +
    '" height="' +
    box[3] +
    '" fill="white"/>' +
    shapes +
    '</svg>'
  );
}
function textLabel(value, x, y, size = 14, fill = '#17212b') {
  const lines = value.split(/\r?\n/);
  return (
    '<text x="' +
    x +
    '" y="' +
    (y - (lines.length - 1) * size * 0.55) +
    '" text-anchor="middle" dominant-baseline="central" font-size="' +
    size +
    '" fill="' +
    fill +
    '">' +
    lines.map((s, i) => '<tspan x="' + x + '" dy="' + (i ? size * 1.1 : 0) + '">' + e(s) + '</tspan>').join('') +
    '</text>'
  );
}

export async function renderVisio(bytes) {
  const doc = await parseVsdx(bytes, { limits: { maxXmlHeapBytes: 96 * 1024 * 1024 } });
  const budget = new PreviewBudget();
  function shape(s) {
    if (s.hidden) return '';
    const paint = s.style;
    const paths = s.geometry.map(
      (g) =>
        '<path d="' +
        e(g.path) +
        '" fill="' +
        (g.fill ? color(paint.fill, 'none') : 'none') +
        '" stroke="' +
        (g.stroke ? color(paint.lineColor, '#444') : 'none') +
        '" stroke-width="' +
        num(paint.lineWidth ?? 0.012) +
        '"/>'
    );
    if (s.image) {
      budget.reserve(Math.ceil(s.image.bytes.length / 3) * 4);
      const src = rasterUrl(s.image.bytes);
      if (src)
        paths.push(
          '<image transform="translate(0 ' +
            s.height +
            ') scale(1 -1)" width="' +
            s.width +
            '" height="' +
            s.height +
            '" href="' +
            src +
            '"/>'
        );
    }
    if (s.text.plainText)
      paths.push(
        '<g transform="matrix(' +
          s.text.transform.map(num).join(' ') +
          ') scale(1 -1)">' +
          textLabel(
            s.text.plainText,
            s.text.width / 2,
            -s.text.height / 2,
            s.text.fontSize || 0.14,
            color(s.text.color, '#222')
          ) +
          '</g>'
      );
    return (
      '<g transform="matrix(' +
      s.transform.map(num).join(' ') +
      ')">' +
      paths.join('') +
      s.children.map(shape).join('') +
      '</g>'
    );
  }
  return doc.pages
    .map(
      (p) =>
        '<section><h2>' +
        e(p.name) +
        '</h2>' +
        canvas(
          [0, 0, p.width, p.height],
          '<g transform="translate(0 ' + p.height + ') scale(1 -1)">' + p.shapes.map(shape).join('') + '</g>'
        ) +
        '</section>'
    )
    .join('');
}

function xml(text) {
  if (/<!DOCTYPE/i.test(text)) throw Error('Unsupported diagram document type.');
  return new DOMParser({ onError: onErrorStopParsing }).parseFromString(text, 'application/xml');
}
function drawPage(model) {
  const nodes = new Map(),
    edges = [];
  for (const cell of all(model, 'mxCell')) {
    const geom = first(cell, 'mxGeometry');
    if (!geom) continue;
    if (attr(cell, 'edge') === '1') {
      edges.push(cell);
      continue;
    }
    const wrapper = cell.parentNode;
    const id = attr(cell, 'id') || attr(wrapper, 'id');
    const style = new Map(
      attr(cell, 'style')
        .split(';')
        .filter(Boolean)
        .map((s) => s.split('='))
    );
    const raw = attr(cell, 'value') || (wrapper.nodeType === 1 && attr(wrapper, 'label')) || '';
    const value =
      style.get('html') === '1'
        ? sanitize(raw.replace(/<br\s*\/?>/gi, '\n'), { allowedTags: [], allowedAttributes: {} })
        : e(raw);
    nodes.set(id, {
      id,
      parent: attr(cell, 'parent'),
      x: num(attr(geom, 'x')),
      y: num(attr(geom, 'y')),
      w: num(attr(geom, 'width')),
      h: num(attr(geom, 'height')),
      style,
      value
    });
  }
  const bounds = [0, 0, 1, 1];
  function point(x, y) {
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
    return [x, y];
  }
  const shapes = [];
  for (const n of nodes.values()) {
    let x = n.x,
      y = n.y,
      parent = n.parent;
    const seen = new Set([n.id]);
    while (nodes.has(parent) && !seen.has(parent)) {
      const p = nodes.get(parent);
      seen.add(parent);
      x += p.x;
      y += p.y;
      parent = p.parent;
    }
    n.cx = x + n.w / 2;
    n.cy = y + n.h / 2;
    point(x, y);
    point(x + n.w, y + n.h);
    const fill = color(n.style.get('fillColor'), '#eef3f6'),
      stroke = color(n.style.get('strokeColor'), '#45576a');
    const paint = ' fill="' + fill + '" stroke="' + stroke + '"';
    if (n.style.has('ellipse') || n.style.get('shape') === 'ellipse') {
      shapes.push(
        '<ellipse cx="' + n.cx + '" cy="' + n.cy + '" rx="' + n.w / 2 + '" ry="' + n.h / 2 + '"' + paint + '/>'
      );
    } else if (n.style.has('rhombus') || n.style.get('shape') === 'rhombus') {
      shapes.push(
        '<polygon points="' +
          [
            [n.cx, y],
            [x + n.w, n.cy],
            [n.cx, y + n.h],
            [x, n.cy]
          ]
            .map((p) => p.join(','))
            .join(' ') +
          '"' +
          paint +
          '/>'
      );
    } else if (!n.style.has('text')) {
      shapes.push(
        '<rect x="' +
          x +
          '" y="' +
          y +
          '" width="' +
          n.w +
          '" height="' +
          n.h +
          '" rx="' +
          (n.style.get('rounded') === '1' ? 6 : 0) +
          '"' +
          paint +
          '/>'
      );
    }
    // sanitize-html has already escaped the label; keep only inert line breaks.
    if (n.value)
      shapes.push(
        '<foreignObject x="' +
          x +
          '" y="' +
          y +
          '" width="' +
          n.w +
          '" height="' +
          n.h +
          '"><div xmlns="http://www.w3.org/1999/xhtml" class="diagram-label">' +
          n.value.replace(/\n/g, '<br>') +
          '</div></foreignObject>'
      );
  }
  const lines = [];
  for (const edge of edges) {
    const geom = first(edge, 'mxGeometry'),
      pts = all(geom, 'mxPoint');
    const endpoint = (id, as) => {
      const n = nodes.get(attr(edge, id)),
        p = pts.find((el) => attr(el, 'as') === as);
      return n ? [n.cx, n.cy] : p && point(num(attr(p, 'x')), num(attr(p, 'y')));
    };
    const start = endpoint('source', 'sourcePoint'),
      end = endpoint('target', 'targetPoint');
    if (start && end) {
      const bends = pts.filter((el) => !attr(el, 'as')).map((el) => point(num(attr(el, 'x')), num(attr(el, 'y'))));
      const clip = (node, center, toward) => {
        if (!node) return center;
        const dx = toward[0] - center[0],
          dy = toward[1] - center[1];
        const factor = Math.min(
          dx ? node.w / 2 / Math.abs(dx) : Infinity,
          dy ? node.h / 2 / Math.abs(dy) : Infinity,
          1
        );
        return [center[0] + dx * factor, center[1] + dy * factor];
      };
      const source = clip(nodes.get(attr(edge, 'source')), start, bends[0] || end);
      const target = clip(nodes.get(attr(edge, 'target')), end, bends.at(-1) || start);
      lines.push(
        '<polyline points="' +
          [source, ...bends, target].map((p) => p.join(',')).join(' ') +
          '" fill="none" stroke="#495c70" stroke-width="2"' +
          (/(?:^|;)endArrow=none(?:;|$)/.test(attr(edge, 'style')) ? '' : ' marker-end="url(#diagram-arrow)"') +
          '/>'
      );
      const name = attr(edge, 'value');
      if (name) shapes.push(textLabel(name, (start[0] + end[0]) / 2, (start[1] + end[1]) / 2 - 8, 12));
    }
  }
  const marker =
    '<defs><marker id="diagram-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10 Z" fill="#495c70"/></marker></defs>';
  return canvas(
    [bounds[0] - 12, bounds[1] - 12, bounds[2] - bounds[0] + 24, bounds[3] - bounds[1] + 24],
    marker + lines.join('') + shapes.join('')
  );
}

export function renderDrawio(bytes, zh) {
  const doc = xml(new TextDecoder().decode(bytes));
  if (doc.documentElement.localName === 'mxGraphModel') return drawPage(doc);
  const pages = all(doc, 'diagram'),
    budget = new PreviewBudget();
  if (!pages.length) throw Error(zh ? '未找到流程图页面。' : 'No diagram pages found.');
  return pages
    .map((p, i) => {
      let model = children(p).find((el) => el.localName === 'mxGraphModel');
      if (!model) {
        const encoded = p.textContent.trim();
        const data = encoded.startsWith('<')
          ? encoded
          : decodeURIComponent(
              inflateRawSync(Buffer.from(encoded, 'base64'), { maxOutputLength: 4 * 1024 * 1024 }).toString()
            );
        model = xml(data);
      }
      const html = drawPage(model);
      budget.reserve(html.length);
      return '<section><h2>' + e(attr(p, 'name') || (zh ? '页码 ' : 'Page ') + (i + 1)) + '</h2>' + html + '</section>';
    })
    .join('');
}
