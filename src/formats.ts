import { posix } from 'node:path';

const formats = {
  audio: ['wav', 'mp3', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'weba', 'amr', 'awb', 'silk', 'slk', 'aud', 'caf', '3ga'],
  video: ['webm', 'mp4', 'ogv', 'mov', 'm4v', 'mkv', '3gp', '3g2', 'avi'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'],
  html: ['html', 'htm'],
  markdown: ['md', 'markdown', 'mdown'],
  json: ['json'],
  pdf: ['pdf', 'ai'],
  word: ['docx', 'docm', 'dotx', 'dotm', 'wps', 'wpt'],
  workbook: ['xlsx', 'xlsb', 'xlsm', 'xltx', 'xltm', 'et', 'ett'],
  presentation: ['pptx', 'pptm', 'potx', 'potm', 'ppsx', 'ppsm', 'dps', 'dpt'],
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

export function previewKind(path: string): PreviewKind | undefined {
  return extensions.get(posix.extname(path).slice(1).toLowerCase());
}
