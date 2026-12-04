import { partPath, rasterUrl } from './document-assets.mjs';
import { fromBufferPromise } from 'yauzl';
import PostalMime from 'postal-mime';
import MsgReaderModule from '@kenjiuno/msgreader';
import { decompressRTF } from '@kenjiuno/decompressrtf';
import { toMarkdown as rtfMarkdown } from '@mdgate/rtf';
import { PagesDocument, NumbersDocument, KeynoteDocument } from 'cupertino-files';
import MarkdownIt from 'markdown-it';
import sanitize from 'sanitize-html';
import UTIF from 'utif2';
import { PNG } from 'pngjs';
import { Parts } from './office';
import { attr, all, PreviewBudget } from './office-xml';
import { escapeHtml as e } from './html';
import { renderDrawio, renderVisio } from './diagram.mjs';
import { renderOfd } from './ofd.mjs';

const markdown = new MarkdownIt({ html: false, linkify: false });
const tags = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'p',
  'div',
  'span',
  'br',
  'hr',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'sup',
  'sub',
  'pre',
  'code',
  'blockquote',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
  'img',
  'a',
  'figure',
  'figcaption'
];
function cleanBody(html, image = () => '', link = () => '') {
  return sanitize(html, {
    allowedTags: tags,
    allowedAttributes: { img: ['src', 'alt'], a: ['href'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'] },
    allowedSchemes: [],
    allowedSchemesByTag: { img: ['data'] },
    allowProtocolRelative: false,
    transformTags: {
      img: (_, a) => ({ tagName: 'img', attribs: { src: image(a.src || '') || '', alt: a.alt || '' } }),
      a: (_, a) => ({ tagName: 'a', attribs: { href: link(a.href || '') || '' } })
    },
    exclusiveFilter: (f) => f.tag === 'img' && !f.attribs.src
  });
}

const section = (title, body, id = '') =>
  '<section' + (id ? ' id="' + id + '"' : '') + '><h2>' + e(title) + '</h2>' + body + '</section>';

async function epub(parts, zh) {
  const root = all(await parts.xml('META-INF/container.xml'), 'rootfile')[0];
  const file = attr(root, 'full-path');
  const opf = await parts.xml(file);
  const locate = (parent, href) => partPath(parent, decodeURIComponent(href.split('#')[0]));
  const items = new Map(all(opf, 'item').map((i) => [attr(i, 'id'), locate(file, attr(i, 'href'))]));
  const chapters = all(opf, 'itemref')
    .map((i) => items.get(attr(i, 'idref')))
    .filter(Boolean);
  if (!chapters.length) throw Error(zh ? '电子书缺少章节。' : 'The EPUB has no chapters.');
  const sections = [],
    toc = [],
    budget = new PreviewBudget();
  const indices = new Map(chapters.slice(0, 100).map((name, i) => [name, i]));
  for (const [index, name] of chapters.slice(0, 100).entries()) {
    const doc = await parts.xml(name, true);
    const body = all(doc, 'body')[0];
    if (!body) throw Error(zh ? '无法读取章节正文。' : 'Missing EPUB chapter body.');
    const title = (
      all(body, 'h1')[0]?.textContent ||
      all(doc, 'title')[0]?.textContent ||
      (zh ? '章节 ' : 'Chapter ') + (index + 1)
    ).trim();
    const images = new Map();
    for (const img of all(body, 'img')) {
      const src = attr(img, 'src');
      const target = locate(name, src);
      if (parts.has(target) && !images.has(src)) images.set(src, rasterUrl(await parts.read(target)));
    }
    const chapterText = body.toString();
    budget.reserve(chapterText.length);
    const html = cleanBody(
      chapterText,
      (src) => {
        const url = images.get(src);
        if (url) budget.reserve(url.length);
        return url;
      },
      (href) => {
        const dest = indices.get(href.startsWith('#') ? name : locate(name, href));
        return dest === undefined ? '' : '#chapter-' + dest;
      }
    );
    sections.push(section(title, html, 'chapter-' + index));
    toc.push('<li><a href="#chapter-' + index + '">' + e(title) + '</a></li>');
  }
  return (
    '<nav><details open><summary>' +
    (zh ? '目录' : 'Contents') +
    '</summary><ol>' +
    toc.join('') +
    '</ol></details></nav>' +
    sections.join('') +
    (chapters.length > 100 ? (zh ? '仅显示前 100 章。' : 'Showing the first 100 chapters.') : '')
  );
}

async function email(bytes, ext, zh) {
  let subject, from, to, cc, date, html, plain, files;
  const address = (a) => [a.name, a.address && '<' + a.address + '>'].filter(Boolean).join(' ');
  const inline = new Map();
  if (ext === 'eml') {
    const mail = await PostalMime.parse(bytes, { maxNestingDepth: 40 });
    subject = mail.subject;
    from = mail.from && address(mail.from);
    date = mail.date;
    to = mail.to?.map(address).join(', ');
    cc = mail.cc?.map(address).join(', ');
    html = mail.html;
    plain = mail.text;
    files = mail.attachments.map((f) => f.filename || f.mimeType);
    for (const f of mail.attachments) {
      if (f.contentId && f.mimeType.startsWith('image/'))
        inline.set('cid:' + f.contentId.replace(/^<|>$/g, ''), new Uint8Array(f.content));
    }
  } else {
    const Reader = MsgReaderModule.default ?? MsgReaderModule;
    const msg = new Reader(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).getFileData();
    if (msg.error || msg.dataType !== 'msg') throw Error(zh ? '无效的 Outlook 邮件。' : 'Invalid Outlook message.');
    subject = msg.subject;
    from = address({ name: msg.senderName, address: msg.senderSmtpAddress || msg.senderEmail });
    const recipients = (kind) =>
      msg.recipients
        ?.filter((r) => (r.recipType || 'to') === kind)
        .map((r) => address({ name: r.name, address: r.smtpAddress || r.email }))
        .join(', ');
    to = recipients('to');
    cc = recipients('cc');
    date = msg.messageDeliveryTime || msg.clientSubmitTime;
    html = msg.bodyHtml || (msg.html && new TextDecoder().decode(msg.html));
    plain = msg.body;
    if (!html && !plain && msg.compressedRtf) {
      const rtf = Buffer.from(msg.compressedRtf);
      if (rtf.length < 16 || rtf.readUInt32LE(0) + 4 > rtf.length || rtf.readUInt32LE(4) > 4 * 1024 * 1024)
        throw Error(zh ? '邮件正文大小无效。' : 'Invalid compressed message body size.');
      html = markdown.render(await rtfMarkdown(Uint8Array.from(decompressRTF(rtf))));
    }
    files = (msg.attachments || []).map((f) => f.fileName || f.fileNameShort || f.name || (zh ? '附件' : 'Attachment'));
  }
  const fields = [
    [zh ? '发件人' : 'From', from],
    [zh ? '收件人' : 'To', to],
    [zh ? '抄送' : 'Cc', cc],
    [zh ? '日期' : 'Date', date]
  ];
  const budget = new PreviewBudget();
  const body = html
    ? cleanBody(html, (src) => {
        const data = inline.get(src);
        if (!data) return '';
        budget.reserve(Math.ceil(data.byteLength / 3) * 4 + 40);
        return rasterUrl(data);
      })
    : '<pre>' + e(plain || '') + '</pre>';
  return (
    '<h2>' +
    e(subject || (zh ? '无主题' : 'No subject')) +
    '</h2><dl>' +
    fields
      .filter((f) => f[1])
      .map(([k, v]) => '<dt>' + k + '</dt><dd>' + e(v) + '</dd>')
      .join('') +
    '</dl>' +
    body +
    (files.length
      ? section(zh ? '附件' : 'Attachments', '<ul>' + files.map((f) => '<li>' + e(f) + '</li>').join('') + '</ul>')
      : '')
  );
}

function scans(bytes, zh, requested) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const invalid = () =>
    new Error(zh ? '无效或不支持的 TIFF 页面目录。' : 'Invalid or unsupported TIFF page directory.');
  const view = new DataView(buffer);
  const little = bytes[0] === 0x49;
  if (bytes.length < 8 || bytes[0] !== bytes[1] || (!little && bytes[0] !== 0x4d) || view.getUint16(2, little) !== 42)
    throw invalid();
  const seen = new Set();
  const fieldSizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
  for (let offset = view.getUint32(4, little); offset;) {
    if (seen.has(offset) || seen.size >= 12000 || offset + 2 > bytes.length) throw invalid();
    seen.add(offset);
    const count = view.getUint16(offset, little),
      end = offset + 2 + count * 12;
    if (end + 4 > bytes.length) throw invalid();
    for (let p = offset + 2; p < end; p += 12) {
      const width = fieldSizes[view.getUint16(p + 2, little)],
        length = view.getUint32(p + 4, little);
      if (!width || (length * width > 4 && view.getUint32(p + 8, little) + length * width > bytes.length))
        throw invalid();
    }
    offset = view.getUint32(end, little);
  }
  const pages = UTIF.decode(buffer, { parseMN: false }).filter((p) => p.t256 && p.t257 && !(p.t254?.[0] & 1));
  if (!pages.length) throw Error(zh ? '未找到扫描页面。' : 'No TIFF pages found.');
  const current = Math.min(Math.max(requested || 1, 1), pages.length);
  const page = pages[current - 1],
    area = page.t256[0] * page.t257[0];
  const tile = (page.t322?.[0] || 1) * (page.t323?.[0] || 1);
  const bits = (page.t258?.[0] || 1) * (page.t277?.[0] || 1);
  if (!Number.isSafeInteger(area) || area < 1 || area > 16_000_000 || tile > 16_000_000 || bits > 64)
    throw Error(zh ? '扫描件超出像素上限。' : 'Scan exceeds the pixel limit.');
  UTIF.decodeImage(buffer, page, pages);
  const png = PNG.sync.write({ width: page.width, height: page.height, data: Buffer.from(UTIF.toRGBA8(page)) });
  if (png.length > 16 * 1024 * 1024) throw Error(zh ? '扫描页超过显示上限。' : 'Scan page exceeds the display limit.');
  const title = (zh ? '页码 ' : 'Page ') + current + ' / ' + pages.length;
  const button = (page, label, disabled) =>
    '<button data-page="' + page + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
  return (
    '<nav class="reader-tools">' +
    button(current - 1, zh ? '上一页' : 'Previous', current === 1) +
    '<span>' +
    title +
    '</span>' +
    button(current + 1, zh ? '下一页' : 'Next', current === pages.length) +
    '</nav><img class="office-image" alt="' +
    e(title) +
    '" src="' +
    rasterUrl(png) +
    '">'
  );
}

export async function readDocument(bytes, ext, zh, page) {
  if (ext === 'eml' || ext === 'msg') return email(bytes, ext, zh);
  if (ext === 'tiff' || ext === 'tif') return scans(bytes, zh, page);
  if (ext === 'drawio') return renderDrawio(bytes, zh);
  if (ext === 'rtf' || ext === 'doc') return cleanBody(markdown.render(await rtfMarkdown(bytes)));
  const zip = await fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, autoClose: false });
  try {
    const parts = new Parts(zip);
    await parts.index(64 * 1024 * 1024);
    if (ext === 'epub') return await epub(parts, zh);
    if (ext === 'ofd') return await renderOfd(parts, zh);
    if (ext === 'vsdx') return await renderVisio(bytes);
    const reader = { pages: PagesDocument, key: KeynoteDocument, numbers: NumbersDocument }[ext];
    try {
      const text = reader.load(bytes).toMarkdown();
      if (text.trim()) return cleanBody(markdown.render(text));
    } catch (error) {
      if (!['preview.jpg', 'QuickLook/Thumbnail.jpg'].some((path) => parts.has(path))) throw error;
    }
    for (const path of ['preview.jpg', 'QuickLook/Thumbnail.jpg'])
      if (parts.has(path)) {
        const url = rasterUrl(await parts.read(path));
        if (url) return section(zh ? '内嵌缩略图' : 'Embedded thumbnail', '<img alt="" src="' + url + '">');
      }
    return '';
  } finally {
    zip.close();
  }
}
