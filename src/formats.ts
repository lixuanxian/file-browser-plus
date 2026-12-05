import { posix } from 'node:path';

const formats = {
  audio: ['wav', 'mp3', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'weba', 'amr', 'awb', 'silk', 'slk', 'aud', 'caf', '3ga'],
  video: ['webm', 'mp4', 'ogv', 'mov', 'm4v', 'mkv', '3gp', '3g2', 'avi'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'],
  html: ['html', 'htm'],
  markdown: ['md', 'markdown', 'mdown'],
  json: ['json'],
  pdf: ['pdf', 'ai'],
  word: ['doc', 'docx', 'docm', 'dotx', 'dotm', 'wps', 'wpt'],
  workbook: ['xls', 'xlsx', 'xlsb', 'xlsm', 'xltx', 'xltm', 'et', 'ett'],
  presentation: ['ppt', 'pptx', 'pptm', 'potx', 'potm', 'ppsx', 'ppsm', 'dps', 'dpt'],
  email: ['eml', 'msg'],
  richText: ['rtf'],
  epub: ['epub'],
  ofd: ['ofd'],
  diagram: ['vsdx', 'drawio'],
  scan: ['tif', 'tiff'],
  iwork: ['pages', 'numbers', 'key'],
  template: ['ejs', 'hbs', 'handlebars', 'mustache'],
  opendocument: ['odt', 'ott', 'ods', 'ots', 'odp', 'otp', 'odg', 'otg'],
  delimited: ['csv', 'tsv'],
  parquet: ['parquet'],
  sqlite: ['sqlite', 'sqlite3', 'db'],
  photoshop: ['psd', 'psb'],
  designArchive: ['sketch', 'fig', 'xd'],
  archive: ['zip', '7z', 'rar', 'tar', 'gz', 'bz2', 'xz', 'zst', 'tgz', 'tbz', 'tbz2', 'txz', 'tzst'],
  model: ['glb', 'gltf', 'obj', 'stl', 'ply', 'fbx']
} as const;

export type PreviewKind = keyof typeof formats;
const extensions = new Map<string, PreviewKind>();
for (const [kind, suffixes] of Object.entries(formats)) {
  for (const suffix of suffixes) extensions.set(suffix, kind as PreviewKind);
}

for (const suffix of ['tar.gz', 'tar.bz2', 'tar.xz', 'tar.zst']) extensions.set(suffix, 'archive');
export const previewFormats = [...extensions.keys()];

export function fileFormat(path: string): string {
  return (/\.tar\.(?:gz|bz2|xz|zst)$/i.exec(path)?.[0] ?? posix.extname(path)).slice(1).toLowerCase();
}

export function previewKind(path: string, selectedFormat?: string): PreviewKind | undefined {
  if (selectedFormat === 'archive') return 'archive';
  return extensions.get(selectedFormat ?? fileFormat(path));
}
