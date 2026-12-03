import MarkdownIt from 'markdown-it';
import sanitizeHtml from 'sanitize-html';
import { markdownHighlighter } from './syntax';
import { escapeHtml } from './html';

export type LocalAsset = (segments: string[]) => string;

export function localAsset(value: string | undefined, resolve: LocalAsset): string | undefined {
  if (!value) return undefined;
  try {
    const path = decodeURIComponent(value.split(/[?#]/, 1)[0]!).trim();
    if (!path || /^[a-z][\w+.-]*:|^[/\\]|[\\\u0000-\u001f]/i.test(path)) return undefined;
    const parts: string[] = [];
    for (const piece of path.split('/')) {
      if (piece === '..') {
        if (!parts.length) return undefined;
        parts.pop();
      } else if (piece && piece !== '.') parts.push(piece);
    }
    return parts.length ? resolve(parts) : undefined;
  } catch { return undefined; }
}

const docTags = ['article','aside','header','footer','main','nav','section','figure','figcaption','details','summary',
  'p','div','span','br','hr','h1','h2','h3','h4','h5','h6','blockquote','pre','code','kbd','samp','b','strong',
  'i','em','u','s','del','ins','mark','small','sub','sup','a','img','ul','ol','li','dl','dt','dd','table','caption',
  'thead','tbody','tfoot','tr','th','td','colgroup','col','time','abbr','address','cite','style','link'];

function clean(html: string, resolve: LocalAsset, css: boolean, registerLink?: LocalAsset): string {
  const player = (tagName: string, attrs: Record<string,string>) => {
    const attribs: Record<string,string> = { controls:'', preload:'metadata' };
    const url = localAsset(attrs.src,resolve);
    const poster = tagName === 'video' && localAsset(attrs.poster,resolve);
    if (url) attribs.src = url;
    if (poster) attribs.poster = poster;
    return {tagName,attribs};
  };
  return sanitizeHtml(html, {
    allowedTags: css ? docTags.concat('audio','video','source','track') : docTags.filter(tag => tag !== 'style' && tag !== 'link').concat('input'),
    allowVulnerableTags: true, parseStyleAttributes: false,
    nonTextTags: ['script','textarea','option','noscript','title'],
    allowedAttributes: {
      '*': css ? ['title','lang','dir','id','class','style'] : ['title','lang','dir','id','class'],
      audio:['controls','preload','src'], video:['controls','preload','src','poster'], source:['src','type'],
      track:['src','kind','srclang','label','default'], input: ['type','disabled','checked'], img: ['src','alt','width','height'], a: ['href','data-local-link'], link: ['rel','href'], th: ['scope','colspan','rowspan'],
      td: ['colspan','rowspan'], ol: ['start'], li: ['value'], details: ['open']
    },
    // All resource URLs below are constructed by the extension.
    allowedSchemes: ['https','vscode-resource','vscode-webview-resource'],
    transformTags: {
      audio: player, video: player,
      source: (tagName,attrs) => ({tagName,attribs:{src:localAsset(attrs.src,resolve) ?? '',type:attrs.type ?? ''}}),
      track: (tagName,attrs) => ({tagName,attribs:{...attrs,src:localAsset(attrs.src,resolve) ?? ''}}),
      img: (_tag, attrs) => ({ tagName: 'img', attribs: { ...attrs, src: localAsset(attrs.src, resolve) ?? '' } }),
      a: (_tag, attrs) => {
        if (attrs.href?.startsWith('#')) return { tagName: 'a', attribs: { href: attrs.href } };
        const index = registerLink && localAsset(attrs.href,registerLink);
        const attribs: Record<string,string> = index === undefined ? {} : { href:'#', 'data-local-link':index };
        return {tagName:'a',attribs};
      },
      link: (_tag, attrs) => ({ tagName: 'link', attribs: {
        rel: 'stylesheet', href: attrs.rel?.toLowerCase() === 'stylesheet' ? localAsset(attrs.href, resolve) ?? '' : ''
      } })
    },
    exclusiveFilter: frame => (frame.tag === 'link' && !frame.attribs.href) || (['img','source','track'].includes(frame.tag) && !frame.attribs.src)
  });
}

export function renderHtml(source: string, resolve: LocalAsset): string {
  return clean(source, resolve, true);
}

export function renderMarkdown(source: string, resolve: LocalAsset, contents: string, registerLink?: LocalAsset): string {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false, highlight: markdownHighlighter() });
  md.renderer.rules.list_item_open = (list, index, options, _env, renderer) => {
    const tag = renderer.renderToken(list,index,options);
    const task = list[index]?.meta?.task;
    return task === undefined ? tag : tag + '<input type="checkbox" disabled' + (task ? ' checked' : '') + '> ';
  };
  const tokens = md.parse(source, {});
  const headings: string[] = [];
  const ids = new Set<string>();
  const nextSuffix = new Map<string,number>();
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'list_item_open' && tokens[index+1]?.type === 'paragraph_open') {
      const initial = tokens[index+2]?.children?.[0];
      const marker = initial?.type === 'text' && /^\[([ xX])\]\s+/.exec(initial.content);
      if (initial && marker) {
        token.meta = { task: marker[1] !== ' ' };
        token.attrJoin('class','task-item');
        initial.content = initial.content.slice(marker[0].length);
      }
    }
    if (token.type !== 'heading_open') continue;
    const label = tokens[index + 1]?.content ?? '';
    const base = label.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-') || 'section';
    let id = base;
    let suffix = nextSuffix.get(base) ?? 1;
    while (ids.has(id)) id = base + '-' + suffix++;
    nextSuffix.set(base,suffix);
    ids.add(id);
    token.attrSet('id', id);
    headings.push('<li><a href="#' + escapeHtml(id) + '">' + escapeHtml(label) + '</a></li>');
  }
  const outline = headings.length > 1 ? '<details><summary>' + escapeHtml(contents) + '</summary><ul>' + headings.join('') + '</ul></details>' : '';
  return outline + clean(md.renderer.render(tokens, md.options, {}), resolve, false, registerLink);
}
