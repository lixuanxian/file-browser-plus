import * as vscode from 'vscode';
import { posix } from 'node:path';
import { t } from './text';

export async function templatePartials(uri: vscode.Uri, source: string, ext: string, signal: AbortSignal) {
  const directory = vscode.Uri.joinPath(uri, '..');
  const files: Record<string, string> = Object.create(null);
  const dependencies = new Set<string>();
  let bytes = 0;
  async function visit(text: string, parent: string): Promise<void> {
    const references = ext === 'ejs' ? /<%[-=]?\s*include\(\s*['"]([^'"]+)['"]/g : /{{~?>\s*([\w./-]+)/g;
    for (const match of text.matchAll(references)) {
      signal.throwIfAborted();
      const ref = match[1]!;
      if (!/^[\w./ -]+$/.test(ref) || ref.startsWith('/')) continue;
      const name = posix.join(ext === 'ejs' ? posix.dirname(parent) : '.', ref + (posix.extname(ref) ? '' : '.' + ext));
      if (name.startsWith('../') || posix.extname(name) !== '.' + ext || Object.hasOwn(files, name)) continue;
      if (Object.keys(files).length >= 40) throw Error(t('Too many template partials.', '引用的子模板过多。'));
      const path = vscode.Uri.joinPath(directory, ...name.split('/'));
      dependencies.add(path.toString());
      try {
        let current = directory;
        for (const segment of name.split('/')) {
          current = vscode.Uri.joinPath(current, segment);
          if ((await vscode.workspace.fs.stat(current)).type & vscode.FileType.SymbolicLink)
            throw Error(t('Linked template paths are unsupported.', '不支持符号链接模板路径。'));
        }
        const stat = await vscode.workspace.fs.stat(path);
        if (stat.type !== vscode.FileType.File) continue;
        const tooLarge = () => new Error(t('Template partials exceed 1 MiB.', '子模板超过 1 MiB 上限。'));
        if (bytes + stat.size > 1024 * 1024) throw tooLarge();
        const data = await vscode.workspace.fs.readFile(path);
        bytes += data.byteLength;
        if (bytes > 1024 * 1024) throw tooLarge();
        files[name] = new TextDecoder().decode(data);
        await visit(files[name], name);
      } catch (error) {
        if (!(error instanceof vscode.FileSystemError && error.code === 'FileNotFound')) throw error;
      }
    }
  }
  await visit(source, '');
  return { files, dependencies };
}
